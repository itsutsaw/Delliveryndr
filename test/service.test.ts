import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../src/db.ts';
import { Service } from '../src/service.ts';
import { RateLimiter, TmsClient } from '../src/tms/client.ts';
import { FakeTms } from './fake-tms.ts';
import { config } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import type { AddressInfo } from 'node:net';

process.env.LOG = 'off';
let tms: FakeTms, db: Db, svc: Service;
let now = new Date('2026-12-22T04:30:00Z'); // Tuesday 10:00 IST
const later = (min: number) => { now = new Date(now.getTime() + min * 60_000); };
let n = 0;

before(async () => {
  tms = await new FakeTms().start();
  db = await openDb(process.env.TEST_DATABASE_URL ?? '');
  svc = new Service(db, { tmsUrl: tms.url, reminderMinutes: 60, now: () => now, makeClient: (k) => new TmsClient(tms.url, k, { limiter: new RateLimiter(10_000), backoffMs: 1, attempts: 4 }) });
  await svc.addAccount('main', 'k');
});
after(async () => { tms.stop(); await db.close(); });

async function begin(reason?: string, over?: any) {
  const awb = 'A' + ++n;
  tms.add(awb, reason, over);
  const c = (await svc.startMain(awb))!;
  return { awb, id: c.id, ship: () => tms.shipments.get(awb), bookings: () => tms.bookings.filter((b) => b.startsWith(awb + ' ')) };
}
const messages = async (id: string, actor: string) => (await svc.timeline(id)).filter((e) => e.type === 'message' && e.actor === actor).map((e) => e.data.text);

test('a lost response to a successful write books once and tells the customer it worked', async () => {
  const c = await begin();
  await svc.receive(c.id, 'tomorrow evening');
  tms.faults = ['lost', '500', 'lost'];
  const replies = await svc.receive(c.id, 'yes');
  assert.match(replies.join(), /booked/);
  assert.deepEqual(c.bookings(), [`${c.awb} 2026-12-23 evening`]);
  const keys = tms.requests.filter((r) => r.path.includes(`${c.awb}/reattempt`)).map((r) => r.key);
  assert.equal(keys.length, 4);
  assert.equal(new Set(keys).size, 1);
});

test('two confirmations arriving together book once', async () => {
  const c = await begin();
  await svc.receive(c.id, 'tomorrow evening');
  await Promise.all([svc.receive(c.id, 'yes'), svc.receive(c.id, 'yes')]);
  assert.equal(c.bookings().length, 1);
});

test('a write that keeps failing goes to the desk, then finishes with the same key', async () => {
  const c = await begin();
  await svc.receive(c.id, 'tomorrow evening');
  tms.faults = ['lost', 'lost', 'lost', 'lost'];
  assert.match((await svc.receive(c.id, 'yes')).join(), /could not save/);
  assert.equal((await svc.get(c.id)).status, 'needs_desk');
  later(2);
  await svc.tick();
  assert.equal((await svc.get(c.id)).status, 'resolved');
  assert.equal(c.bookings().length, 1);
  assert.match((await messages(c.id, 'agent')).at(-1), /booked/);
});

test('address, payment and RTO reach the TMS', async () => {
  const a = await begin('ADDRESS_ISSUE');
  await svc.receive(a.id, 'House no is missing. Full address: B-17, Green Park Extension, landmark SBI ATM, 40002');
  await svc.receive(a.id, 'Sorry, it is 110016');
  await svc.receive(a.id, 'Yes, correct');
  assert.deepEqual(a.ship().address, { line1: 'B-17, Green Park Extension', landmark: 'SBI ATM', city: 'Delhi', pincode: '110016' });
  const p = await begin('COD_NOT_READY');
  await svc.receive(p.id, 'Send me a UPI link, I will pay now');
  assert.equal(p.ship().payment_mode, 'COD');
  await svc.receive(p.id, 'yes');
  assert.equal(p.ship().payment_mode, 'PREPAID_PENDING');
  const r = await begin('CUSTOMER_REFUSED');
  await svc.receive(r.id, 'Maine order hi nahi kiya. Cancel karo');
  await svc.receive(r.id, 'Haan sahi hai');
  assert.equal(r.ship().status, 'RTO_CONFIRMED');
});

test('STOP reaches the TMS, is confirmed once, and nothing follows', async () => {
  const c = await begin();
  tms.faults = ['500', 'lost'];
  assert.equal((await svc.receive(c.id, 'STOP')).length, 1);
  assert.equal(c.ship().opted_out, true);
  assert.deepEqual(await svc.receive(c.id, 'hello?'), []);
  await assert.rejects(svc.deskMessage(c.id, 'hi'), /opted out/);
  // Another parcel for the same person stays silent too.
  const phone = tms.ndrs.find((x) => x.awb === c.awb).customer.phone;
  const other = await begin(undefined, { customer: { name: 'Kavya Sharma', phone, preferred_language: 'en' } });
  assert.deepEqual(await messages(other.id, 'agent'), []);
});

test('opted out elsewhere: we notice at write time and stay silent', async () => {
  const c = await begin();
  await svc.receive(c.id, 'tomorrow evening');
  c.ship().opted_out = true;
  assert.deepEqual(await svc.receive(c.id, 'yes'), []);
  assert.equal((await svc.get(c.id)).status, 'opted_out');
});

test('no reply: exactly one reminder, then the desk', async () => {
  const c = await begin();
  for (let i = 0; i < 5; i++) { later(61); await svc.tick(); }
  assert.equal((await messages(c.id, 'agent')).length, 2);
  assert.equal((await svc.get(c.id)).status, 'needs_desk');
});

test('takeover silences the agent, blocks promises, and lets the desk book', async () => {
  const c = await begin();
  await svc.takeover(c.id, true);
  assert.deepEqual(await svc.receive(c.id, 'tomorrow evening'), []);
  await assert.rejects(svc.deskMessage(c.id, 'I can give 10% off'), /cannot be promised/);
  await svc.deskMessage(c.id, 'Hello, I will book it.');
  await svc.deskAction(c.id, { type: 'reattempt', date: '2026-12-23', slot: 'evening' });
  await svc.deskAction(c.id, { type: 'reattempt', date: '2026-12-23', slot: 'evening' });
  assert.equal(c.bookings().length, 1);
  // A, then B, then A again must really land on A.
  await svc.deskAction(c.id, { type: 'reattempt', date: '2026-12-24', slot: 'morning' });
  await svc.deskAction(c.id, { type: 'reattempt', date: '2026-12-23', slot: 'evening' });
  assert.deepEqual(c.ship().next_attempt, { date: '2026-12-23', slot: 'evening' });
  await assert.rejects(svc.deskAction(c.id, { type: 'reattempt', date: '2026-12-27', slot: 'evening' }), /too_far|sunday/);
});

test('polling reads every page and never opens an NDR twice', async () => {
  for (let i = 0; i < 120; i++) tms.add('P' + i);
  assert.equal(await svc.pollOnce(), 120);
  assert.equal(await svc.pollOnce(), 0);
});

test('eval: a fresh NDR for a phone that opted out before still starts', async () => {
  const customer = { name: 'Test', phone: '9167021521', preferred_language: 'ta' };
  tms.add('E1', 'CUSTOMER_NOT_REACHABLE', { customer }); tms.add('E2', 'CUSTOMER_NOT_REACHABLE', { customer });
  const one = await svc.startEval('E1', 'grader-key');
  await svc.receive(one.id, 'STOP');
  const two = await svc.startEval('E2', 'grader-key');
  assert.equal(two.messages.length, 1);
  assert.match(two.messages[0], /வணக்கம்/);
  assert.deepEqual((await svc.startEval('E1', 'grader-key')).messages, []);
});

test('the limiter keeps room for customers while polling, and obeys 429', async () => {
  const limiter = new RateLimiter(5, 400, 2);
  const order: string[] = [];
  const poll = Array.from({ length: 4 }, (_, i) => limiter.take(1).then(() => order.push('poll' + i)));
  await limiter.take(0).then(() => order.push('customer'));
  assert.deepEqual(order, ['poll0', 'poll1', 'poll2', 'customer']);
  await Promise.all(poll);
  tms.add('R1');
  tms.faults = ['429'];
  const t = Date.now();
  await new TmsClient(tms.url, 'k', { limiter: new RateLimiter(100) }).shipment('R1');
  assert.ok(Date.now() - t >= 950);
});

test('HTTP: eval hooks follow the contract and the desk API needs a login', async () => {
  Object.assign(config, { evalHooks: true, opsPassword: 'pw' });
  const server = makeServer(svc);
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    tms.add('H1');
    const started = await (await post('/api/eval/conversations', { awb: 'H1', tms_api_key: 'grader' })).json();
    assert.deepEqual(Object.keys(started).sort(), ['conversation_id', 'messages']);
    await post(`/api/eval/conversations/${started.conversation_id}/messages`, { text: 'kal shaam' });
    const r = await (await post(`/api/eval/conversations/${started.conversation_id}/messages`, { text: 'haan' })).json();
    assert.equal(typeof r.messages[0].text, 'string');
    assert.equal(tms.shipments.get('H1').status, 'REATTEMPT_SCHEDULED');
    assert.equal((await post('/api/eval/conversations', { awb: 'nope', tms_api_key: 'grader' })).status, 404);
    assert.equal((await fetch(base + '/api/conversations')).status, 401);
    assert.equal((await fetch(base + '/api/metrics', { headers: { cookie: 'ops=9999999999999.bad' } })).status, 401);
    const cookie = (await post('/api/login', { password: 'pw' })).headers.get('set-cookie')!.split(';')[0];
    assert.equal((await fetch(base + '/api/conversations?q=H1', { headers: { cookie } })).status, 200);
    config.evalHooks = false;
    assert.equal((await post('/api/eval/conversations', { awb: 'H1', tms_api_key: 'grader' })).status, 404);
  } finally { server.closeAllConnections(); server.close(); }
});
