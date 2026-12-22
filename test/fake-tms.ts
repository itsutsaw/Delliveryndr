import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// An in-memory TMS that behaves like the sandbox we probed, with failures on demand.
export class FakeTms {
  server!: Server; url = '';
  ndrs: any[] = [];
  shipments = new Map<string, any>();
  replays = new Map<string, any>();
  bookings: string[] = []; // every reattempt that really took effect
  requests: { method: string; path: string; key?: string }[] = [];
  /** Next responses to break: '500' = fails before acting, 'lost' = acts, then drops the connection, '429'. */
  faults: ('500' | 'lost' | '429')[] = [];

  add(awb: string, reason = 'CUSTOMER_NOT_REACHABLE', over: any = {}) {
    this.ndrs.push({
      ndr_id: 'N' + awb, awb, brand: 'Plum', reason_code: reason, courier_remark: '', attempt_no: 1, attempted_at: new Date().toISOString(),
      payment_mode: 'COD', cod_amount: 749, customer: { name: 'Kavya Sharma', phone: '90000' + String(this.ndrs.length).padStart(5, '0'), preferred_language: 'en' },
      address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' }, items: [{ name: 'Kurta', qty: 1 }], ...over,
    });
    this.shipments.set(awb, { awb, status: 'NDR', payment_mode: 'COD', next_attempt: null, opted_out: false, address: {}, payment_link: null });
  }
  async start() {
    this.server = createServer(async (req, res) => {
      let raw = ''; for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url!, 'http://x');
      const key = req.headers['idempotency-key'] as string | undefined;
      this.requests.push({ method: req.method!, path: url.pathname, key });
      const send = (status: number, data: unknown, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
      const err = (status: number, code: string, headers = {}) => send(status, { error: { code, message: code } }, headers);
      const fault = this.faults.shift();
      if (fault === '500') return err(500, 'INTERNAL');
      if (fault === '429') return err(429, 'RATE_LIMITED', { 'retry-after': '1' });
      const reply = (data: unknown) => (fault === 'lost' ? void res.destroy() : send(200, data));

      if (url.pathname === '/v1/ndr') {
        const awb = url.searchParams.get('awb');
        const all = this.ndrs.filter((n) => (awb ? n.awb === awb : this.shipments.get(n.awb).status === 'NDR'));
        const page = Number(url.searchParams.get('page') ?? 1);
        return reply({ data: all.slice((page - 1) * 50, page * 50), next_page: page * 50 < all.length ? page + 1 : null });
      }
      const pin = /^\/v1\/pincodes\/(\d+)$/.exec(url.pathname);
      if (pin) return reply({ valid: pin[1].length === 6, serviceable: pin[1].length === 6 && pin[1] !== '999999' });
      const m = /^\/v1\/shipments\/([^/]+)(?:\/(.+))?$/.exec(url.pathname);
      const s = m && this.shipments.get(m[1]);
      if (!s) return err(404, 'NOT_FOUND');
      if (!m[2]) return reply(s);
      if (key && this.replays.has(key)) return reply(this.replays.get(key));
      if (s.opted_out && m[2] !== 'opt-out') return err(409, 'OPTED_OUT');
      if (m[2] === 'reattempt') { s.status = 'REATTEMPT_SCHEDULED'; s.next_attempt = { date: body.date, slot: body.slot }; this.bookings.push(`${m[1]} ${body.date} ${body.slot}`); }
      if (m[2] === 'address') s.address = body;
      if (m[2] === 'payment-mode') { s.payment_mode = 'PREPAID_PENDING'; s.payment_link = 'https://pay.example/' + m[1]; }
      if (m[2] === 'rto') s.status = 'RTO_CONFIRMED';
      if (m[2] === 'opt-out') s.opted_out = true;
      if (key) this.replays.set(key, structuredClone(s));
      return reply(s);
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop() { this.server.closeAllConnections(); this.server.close(); }
}
