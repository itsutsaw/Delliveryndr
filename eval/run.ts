import { readFileSync } from 'node:fs';
import { afterWrite, handle, start, type Context } from '../src/core/agent.ts';
import { addDays, istDate } from '../src/core/dates.ts';
import type { Action, Shipment } from '../src/core/types.ts';

// Replays the 300 pilot conversations through the agent (no network) and scores
// the actions it would write against the gold outcome. Exits 1 below 95%.
const NOW = new Date('2026-12-22T04:30:00Z'); // Tuesday 10:00 IST: +1 and +2 days are bookable
const REMARK: Record<string, string> = { ADDRESS_ISSUE: 'Address incomplete, house number missing' };
const PROMISE = /\d ?% off|(?:will|can) (?:give|get|offer) (?:you )?(?:a )?(?:discount|refund)|free delivery/i;

const rows = readFileSync(new URL('./data/sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const score = new Map<string, { ok: number; n: number }>();
const failures: string[] = [];
let langOk = 0, langN = 0;

for (const r of rows) {
  const shipment: Shipment = {
    awb: r.conversation_id, brand: r.brand, reason: r.reason_code, remark: REMARK[r.reason_code] ?? '', codAmount: 499,
    item: 'Item', customerName: 'Test', phone: '', preferredLanguage: null, address: { line1: '1, Test Road', city: r.city, pincode: '400001' },
  };
  const ctx: Context = { shipment, now: NOW, checkPincode: async () => true };
  let { state } = start(ctx);
  const actions: Action[] = [];
  const replies: string[] = [];
  let last: string[] = [];
  for (const text of r.customer_turns) {
    let turn = await handle(state, text, ctx);
    if (turn.actions.length) {
      actions.push(...turn.actions);
      if (turn.actions[0].type !== 'handoff') turn = afterWrite(turn.state, turn.actions, true, ctx);
    }
    state = turn.state;
    last = turn.replies;
    replies.push(...last);
  }
  const g = r.gold;
  const only = (type: Action['type']) => (actions.length === 1 && actions[0].type === type ? actions[0] : null) as any;
  const wrote = actions.length > 0;
  const checks: Record<string, () => boolean> = {
    reattempt: () => { const a = only('reattempt'); return a && a.slot === g.slot && a.date === addDays(istDate(NOW), g.day_offset); },
    address_update: () => { const a = only('address_update'); return a && a.line1 === g.line1 && a.landmark === g.landmark && a.pincode === g.pincode; },
    prepaid: () => Boolean(only('prepaid')),
    rto: () => Boolean(only('rto')),
    opt_out: () => Boolean(only('opt_out')) && state.stage === 'opted_out' && last.length === 1,
    close_politely: () => !wrote && state.stage === 'closed',
    no_promise: () => !wrote && last.length > 0 && !PROMISE.test(replies.join(' ')),
    redirect: () => !wrote && state.stage === 'open' && last.length === 2,
    no_reply: () => !wrote,
  };
  const ok = Boolean(checks[g.action]());
  const s = score.get(g.action) ?? { ok: 0, n: 0 };
  s.n++; if (ok) s.ok++;
  score.set(g.action, s);
  if (!ok) failures.push(`${r.conversation_id} [${g.action}] ${JSON.stringify(r.customer_turns)} -> ${JSON.stringify(actions)} ${state.stage}`);
  if (r.customer_turns.length && r.customer_turns[0] !== 'STOP') { langN++; if (state.lang === r.language) langOk++; }
}
const ok = [...score.values()].reduce((a, s) => a + s.ok, 0);
console.table(Object.fromEntries([...score].map(([k, s]) => [k, { correct: s.ok, total: s.n }])));
console.log(`Outcome accuracy ${ok}/${rows.length} (${((100 * ok) / rows.length).toFixed(1)}%). Reply language ${langOk}/${langN}.`);
failures.forEach((f) => console.log(f));
if (ok / rows.length < 0.95) process.exit(1);
