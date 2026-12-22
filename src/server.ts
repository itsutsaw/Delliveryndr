import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { config } from './config.ts';
import { openDb } from './db.ts';
import { log } from './log.ts';
import { Service, UserError, type Conversation } from './service.ts';
import { TmsError } from './tms/client.ts';
import { bookableDates, istDate } from './core/dates.ts';
import type { Action } from './core/types.ts';

const page = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url));
const PAGES = { console: page('console.html'), chat: page('chat.html') };

// ---- small HTTP helpers ---------------------------------------------------
async function readJson(req: IncomingMessage): Promise<any> {
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new UserError(415, 'Send JSON');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20_000) throw new UserError(413, 'Too large');
  }
  try { return JSON.parse(raw || '{}') ?? {}; } catch { throw new UserError(400, 'Invalid JSON'); }
}
function send(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}
const html = (res: ServerResponse, body: Buffer) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }); res.end(body); };
function text(v: unknown, name: string, max = 1000): string {
  if (typeof v !== 'string' || !v.trim()) throw new UserError(400, `"${name}" is required`);
  return v.trim().slice(0, max);
}

// ---- ops login: a signed cookie, valid for 12 hours -----------------------
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const sign = (until: string) => createHmac('sha256', config.opsPassword).update(until).digest('hex');
function loggedIn(req: IncomingMessage): boolean {
  const [until, mac] = /(?:^|; )ops=([^;]+)/.exec(req.headers.cookie ?? '')?.[1].split('.') ?? [];
  return Boolean(config.opsPassword && until && mac && same(mac, sign(until)) && Number(until) > Date.now());
}

const forConsole = (c: Conversation) => ({
  id: c.id, awb: c.awb, status: c.status, takeover: c.takeover, lang: c.state.lang, outcome: c.outcome, rescued: c.rescued,
  attempted_at: c.attempted_at, created_at: c.created_at, updated_at: c.updated_at, resolved_at: c.resolved_at,
  customer: c.shipment.customerName, phone: '••••••' + c.shipment.phone.slice(-4), brand: c.shipment.brand, reason: c.shipment.reason,
  remark: c.shipment.remark, item: c.shipment.item, cod: c.shipment.codAmount, address: c.shipment.address,
});

function toAction(b: any): Action {
  if (b.type === 'reattempt' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && ['morning', 'afternoon', 'evening'].includes(b.slot)) return { type: 'reattempt', date: b.date, slot: b.slot };
  if (b.type === 'prepaid') return { type: 'prepaid' };
  if (b.type === 'rto') return { type: 'rto', reason: 'customer_refused' };
  if (b.type === 'address_update') {
    if (!/^[1-9]\d{5}$/.test(b.pincode)) throw new UserError(400, 'The pincode needs 6 digits');
    return { type: 'address_update', line1: text(b.line1, 'line1', 200), landmark: typeof b.landmark === 'string' ? b.landmark.slice(0, 200) : '', pincode: b.pincode };
  }
  throw new UserError(400, 'Unknown or incomplete action');
}

// ---- routes ---------------------------------------------------------------
export function makeServer(svc: Service) {
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const at = `${req.method} ${url.pathname}`;
    const wrap = (texts: string[]) => texts.map((t) => ({ text: t }));
    let m: RegExpExecArray | null;

    if (at === 'GET /healthz') return send(res, 200, { ok: true });
    if (at === 'GET /') return html(res, PAGES.console);
    if (req.method === 'GET' && /^\/chat\/[\w-]+$/.test(url.pathname)) return html(res, PAGES.chat);

    // Test hooks for the automated evaluation.
    if (url.pathname.startsWith('/api/eval/')) {
      if (!config.evalHooks) throw new UserError(404, 'Not found');
      if (at === 'POST /api/eval/conversations') {
        const b = await readJson(req);
        const r = await svc.startEval(text(b.awb, 'awb', 60), text(b.tms_api_key, 'tms_api_key', 300));
        return send(res, 200, { conversation_id: r.id, messages: wrap(r.messages) });
      }
      if (req.method === 'POST' && (m = /^\/api\/eval\/conversations\/([\w-]+)\/messages$/.exec(url.pathname))) {
        const b = await readJson(req);
        if (!(await svc.get(m[1])).account.startsWith('eval-')) throw new UserError(404, 'Conversation not found');
        return send(res, 200, { messages: wrap(await svc.receive(m[1], text(b.text, 'text'))) });
      }
      throw new UserError(404, 'Not found');
    }

    // Customer chat. The random conversation id is the customer's secret link.
    if ((m = /^\/api\/chat\/([\w-]+)$/.exec(url.pathname))) {
      if (req.method === 'POST') {
        await svc.receive(m[1], text((await readJson(req)).text, 'text'));
        return send(res, 200, { ok: true });
      }
      const c = await svc.get(m[1]);
      const messages = (await svc.timeline(m[1])).filter((e) => e.type === 'message').map((e) => ({ id: Number(e.id), at: e.at, from: e.actor, text: e.data.text }));
      return send(res, 200, { brand: c.shipment.brand, messages });
    }

    if (at === 'POST /api/tms/webhook') {
      const b = await readJson(req);
      const awb = b.awb ?? b.data?.awb ?? b.ndr?.awb;
      if (typeof awb === 'string') svc.startMain(awb).catch((e) => log('webhook_failed', { message: String(e) }));
      return send(res, 202, { ok: true });
    }

    if (at === 'POST /api/login') {
      const b = await readJson(req);
      if (!config.opsPassword || !same(String(b.password ?? ''), config.opsPassword)) {
        await new Promise((r) => setTimeout(r, 500));
        throw new UserError(401, 'Wrong password');
      }
      const until = String(Date.now() + 12 * 3_600_000);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return send(res, 200, { ok: true }, { 'set-cookie': `ops=${until}.${sign(until)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${secure}` });
    }

    // Everything below is for the desk.
    if (!url.pathname.startsWith('/api/')) throw new UserError(404, 'Not found');
    if (!loggedIn(req)) throw new UserError(401, 'Please log in');
    const q = (k: string) => url.searchParams.get(k) ?? undefined;
    if (at === 'GET /api/metrics') return send(res, 200, await svc.metrics(config.messageCostInr));
    if (at === 'GET /api/conversations') {
      const r = await svc.list({ status: q('status'), reason: q('reason'), brand: q('brand'), lang: q('lang'), q: q('q'), page: Number(q('page')) || 1 });
      return send(res, 200, { ...r, rows: r.rows.map(forConsole) });
    }
    if (at === 'POST /api/test-ndr') {
      const b = await readJson(req);
      return send(res, 200, forConsole(await svc.createTestNdr(text(b.reason, 'reason', 40), text(b.language, 'language', 5))));
    }
    if ((m = /^\/api\/conversations\/([\w-]+)(?:\/(takeover|release|message|action))?$/.exec(url.pathname))) {
      const [, id, verb] = m;
      if (req.method === 'GET' && !verb) {
        const now = new Date();
        return send(res, 200, { ...forConsole(await svc.get(id)), timeline: await svc.timeline(id), dates: [istDate(now), ...bookableDates(now)] });
      }
      if (req.method === 'POST' && verb) {
        const b = await readJson(req);
        if (verb === 'takeover' || verb === 'release') await svc.takeover(id, verb === 'takeover');
        if (verb === 'message') await svc.deskMessage(id, text(b.text, 'text'));
        if (verb === 'action') await svc.deskAction(id, toAction(b));
        return send(res, 200, { ok: true });
      }
    }
    throw new UserError(404, 'Not found');
  }

  return createServer((req, res) => {
    route(req, res).catch((e) => {
      if (e instanceof UserError) return send(res, e.status, { error: e.message });
      if (e instanceof TmsError) {
        const status = e.status === 401 || e.status === 404 ? e.status : 502;
        return send(res, status, { error: `TMS: ${e.code}` });
      }
      log('request_failed', { path: req.url?.split('?')[0], message: e instanceof Error ? e.message : 'unknown' });
      send(res, 500, { error: 'Something went wrong' });
    });
  });
}

/** Runs a job again `ms` after it finishes, so runs never overlap. */
function every(ms: number, name: string, job: () => Promise<unknown>): void {
  const run = () => job().catch((e) => log('job_failed', { name, message: e instanceof Error ? e.message : 'unknown' })).finally(() => setTimeout(run, ms));
  run();
}

if (import.meta.main ?? process.argv[1]?.endsWith('server.ts')) {
  const db = await openDb(config.databaseUrl, process.env.LOCAL_DB_DIR);
  const svc = new Service(db, { tmsUrl: config.tmsUrl, reminderMinutes: config.reminderMinutes });
  makeServer(svc).listen(config.port, () => log('listening', { port: config.port, evalHooks: config.evalHooks }));
  every(15_000, 'tick', () => svc.tick());
  if (config.tmsKey) {
    await svc.addAccount('main', config.tmsKey);
    every(config.pollMinutes * 60_000, 'poll', () => svc.pollOnce());
    // The webhook only makes us faster; polling already guarantees we miss nothing.
    if (config.publicUrl) svc.client('main').then((c) => c.registerWebhook(`${config.publicUrl}/api/tms/webhook`)).catch(() => log('webhook_registration_failed'));
  }
}
