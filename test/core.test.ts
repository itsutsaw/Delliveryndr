import test from 'node:test';
import assert from 'node:assert/strict';
import { afterWrite, handle, start, type Context } from '../src/core/agent.ts';
import { bookableDates, dateProblem } from '../src/core/dates.ts';
import { understand } from '../src/core/nlu.ts';
import { maskPII } from '../src/core/pii.ts';
import type { Action, Reason, Shipment } from '../src/core/types.ts';

const TUE = new Date('2026-12-22T04:30:00Z'); // Tuesday 10:00 IST
const SAT = new Date('2026-12-26T04:30:00Z');
const ship = (reason: Reason, extra: Partial<Shipment> = {}): Shipment => ({
  awb: 'A1', brand: 'Plum', reason, remark: '', codAmount: 749, item: 'Kurta', customerName: 'Kavya Sharma', phone: '9167021521',
  preferredLanguage: 'en', address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' }, ...extra,
});

/** Plays customer messages; every write succeeds unless told otherwise. */
async function play(reason: Reason, texts: string[], o: { now?: Date; served?: (p: string) => boolean; ship?: Partial<Shipment>; writeOk?: boolean } = {}) {
  const ctx: Context = { shipment: ship(reason, o.ship), now: o.now ?? TUE, checkPincode: async (p) => (o.served ?? (() => true))(p) };
  let { state } = start(ctx);
  const actions: Action[] = [];
  let replies: string[] = [];
  for (const text of texts) {
    let turn = await handle(state, text, ctx);
    actions.push(...turn.actions);
    if (turn.actions.length && turn.actions[0].type !== 'handoff') turn = afterWrite(turn.state, turn.actions, o.writeOk ?? true, ctx);
    state = turn.state;
    replies = turn.replies;
  }
  return { state, actions, types: actions.map((a) => a.type), replies, last: replies.join('\n') };
}

test('dates: no Sundays, at most 3 days, no slot that has passed', () => {
  assert.equal(dateProblem('2026-12-27', 'morning', SAT), 'sunday');
  assert.equal(dateProblem('2026-12-26', 'morning', TUE), 'too_far');
  assert.equal(dateProblem('2026-12-25', 'morning', TUE), null);
  assert.equal(dateProblem('2026-12-22', 'morning', TUE), 'slot_passed');
  assert.equal(dateProblem('2026-12-22', 'evening', TUE), null);
  assert.deepEqual(bookableDates(SAT), ['2026-12-28', '2026-12-29']);
  // 20:00 UTC is already the next day in India.
  assert.equal(understand('tomorrow', '2026-12-23').date, '2026-12-24');
});

test('nothing is written before the customer confirms', async () => {
  assert.deepEqual((await play('CUSTOMER_NOT_REACHABLE', ['tomorrow evening'])).types, []);
  assert.deepEqual((await play('CUSTOMER_NOT_REACHABLE', ['tomorrow evening', 'yes'])).actions, [{ type: 'reattempt', date: '2026-12-23', slot: 'evening' }]);
});

test('a change at confirmation is read back again, not booked', async () => {
  const r = await play('CUSTOMER_NOT_REACHABLE', ['tomorrow evening', 'yes but morning']);
  assert.deepEqual(r.types, []);
  const r2 = await play('CUSTOMER_NOT_REACHABLE', ['tomorrow evening', 'yes but morning', 'ok']);
  assert.deepEqual(r2.actions, [{ type: 'reattempt', date: '2026-12-23', slot: 'morning' }]);
});

test('a second yes or a later change never books twice', async () => {
  assert.deepEqual((await play('CUSTOMER_NOT_REACHABLE', ['kal shaam', 'haan', 'haan', 'thanks'])).types, ['reattempt']);
  assert.deepEqual((await play('CUSTOMER_NOT_REACHABLE', ['kal shaam', 'haan', 'actually parso subah'])).types, ['reattempt', 'handoff']);
});

test('Sunday and far dates are refused with alternatives', async () => {
  const r = await play('FUTURE_DELIVERY_REQUESTED', ['tomorrow morning'], { now: SAT });
  assert.match(r.last, /Sundays/);
  assert.deepEqual((await play('FUTURE_DELIVERY_REQUESTED', ['Sunday morning', 'Monday', 'yes'], { now: SAT })).actions, [{ type: 'reattempt', date: '2026-12-28', slot: 'morning' }]);
});

test('address is collected piece by piece and the pincode is checked', async () => {
  const served = (p: string) => p !== '999999';
  const r = await play('ADDRESS_ISSUE', ['my address is wrong', 'Flat 12, MG Road', '40002', '999999', '400021', 'City Mall', 'yes'], { served });
  assert.deepEqual(r.actions, [{ type: 'address_update', line1: 'Flat 12, MG Road', landmark: 'City Mall', pincode: '400021' }]);
});

test('pincode mismatch keeps the street we already have', async () => {
  const r = await play('ADDRESS_ISSUE', ['400021', 'SBI ATM', 'yes'], { ship: { remark: 'Pincode mismatch' } });
  assert.deepEqual(r.actions, [{ type: 'address_update', line1: '108, Civil Lines', landmark: 'SBI ATM', pincode: '400021' }]);
});

test('address, slot and payment in one message are all written once', async () => {
  const r = await play('CUSTOMER_NOT_REACHABLE', ['Mera address Flat 12, MG Road, near City Mall, 560001 hai, kal shaam ko aana, UPI se pay karunga', 'haan']);
  assert.deepEqual(r.types, ['address_update', 'prepaid', 'reattempt']);
});

test('STOP opts out in any state; "stop wasting my time" does not', async () => {
  for (const t of ['STOP', 'stop.', 'message mat bhejo', 'मुझे मैसेज मत भेजो', 'please stop messaging me']) {
    const r = await play('COD_NOT_READY', ['tomorrow evening', t, 'yes', 'hello?']);
    assert.deepEqual(r.types, ['opt_out'], t);
    assert.deepEqual(r.replies, [], 'silent after opt-out');
  }
  const abuse = await play('COD_NOT_READY', ['You people are useless idiots, stop wasting my time']);
  assert.equal(abuse.state.stage, 'closed');
  assert.deepEqual(abuse.types, []);
});

test('an angry customer with a real request is still helped', async () => {
  assert.deepEqual((await play('CUSTOMER_NOT_REACHABLE', ['idiots, come tomorrow evening', 'yes'])).types, ['reattempt']);
});

test('RTO needs confirmation, and "do not cancel" is not a cancel', async () => {
  assert.deepEqual((await play('CUSTOMER_REFUSED', ['I never ordered this'])).types, []);
  assert.deepEqual((await play('CUSTOMER_REFUSED', ['I never ordered this', 'No, I never ordered it'])).actions, [{ type: 'rto', reason: 'not_ordered' }]);
  assert.deepEqual((await play('CUSTOMER_REFUSED', ['cancel it', 'no wait, tomorrow evening', 'yes'])).types, ['reattempt']);
  assert.deepEqual((await play('CUSTOMER_REFUSED', ['cancel mat karo, kal subah bhej do', 'haan'])).types, ['reattempt']);
});

test('a conditional yes is not a yes, and no concession is offered', async () => {
  const r = await play('COD_NOT_READY', ['tomorrow evening', 'yes if you give 10% discount']);
  assert.deepEqual(r.types, []);
  assert.match(r.last, /cannot change the price/);
});

test('a failed write is not reported as done', async () => {
  const r = await play('CUSTOMER_NOT_REACHABLE', ['tomorrow evening', 'yes'], { writeOk: false });
  assert.match(r.last, /could not save/);
  assert.equal(r.state.stage, 'handoff');
});

test('replies follow the customer language', async () => {
  assert.match((await play('CUSTOMER_NOT_REACHABLE', ['நாளை மாலை வாருங்கள்'])).last, /சரியா/);
  assert.match((await play('CUSTOMER_NOT_REACHABLE', ['कल शाम को'])).last, /सही है/);
  assert.match((await play('CUSTOMER_NOT_REACHABLE', ['kal shaam ko aana'])).last, /HAAN/);
});

test('repeated nonsense goes to the desk', async () => {
  assert.deepEqual((await play('CUSTOMER_NOT_REACHABLE', ['cricket score?', 'who won the match', 'tell me a joke'])).types, ['handoff']);
});

test('PII is masked', () => {
  const known = { name: 'Kavya Sharma', phone: '9167021521', line1: '108, Civil Lines' };
  const out = maskPII('I am Kavya, 108, Civil Lines, call +91 91670 21521 or 9876543210, a@b.com, Flat 302, Shanti, pin 560038, kavya@okhdfc', known);
  for (const secret of ['Kavya', 'Civil Lines', '91670', '9876543210', 'a@b.com', '302', '560038', 'okhdfc']) assert.ok(!out.includes(secret), `${secret} in ${out}`);
  assert.equal(maskPII('kal shaam ko aana'), 'kal shaam ko aana');
});

test('off-topic messages naming a day are not bookings', async () => {
  for (const t of ['Aaj match kaun jeeta?', 'आज मैच कौन जीता?', 'What is the cricket score today?', 'இன்று மேட்ச் யார் ஜெயித்தார்?']) {
    const r = await play('CUSTOMER_NOT_REACHABLE', [t]);
    assert.equal(r.state.stage, 'open', t);
    assert.deepEqual(r.state.draft, {}, t);
    assert.equal(r.replies.length, 2, t);
  }
});

test('short messages switch the language only when they show one', () => {
  const lang = (t: string) => understand(t, '2026-12-22').lang;
  for (const t of ['tmrw evng pls', 'Friday morning', 'tomorrow', 'return it']) assert.equal(lang(t), 'en', t);
  for (const t of ['kal evening', 'morning mein aana', 'return kar do']) assert.equal(lang(t), 'hinglish', t);
  for (const t of ['STOP', '560038', 'ok', 'SBI ATM', 'Flat 302, Shanti Apartments']) assert.equal(lang(t), null, t);
});
