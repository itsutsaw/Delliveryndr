import type { Action, AddressDraft, Draft, Lang, Shipment, State } from './types.ts';
import { bookableDates, dateProblem, istDate } from './dates.ts';
import { understand, type Understanding } from './nlu.ts';
import * as R from './replies.ts';

// The conversation state machine. Pure apart from the injected pincode check:
// it returns the TMS actions to perform, and the caller performs them and then
// calls afterWrite(). The customer is told "booked" only once the TMS said so.

export interface Context {
  shipment: Shipment;
  now: Date;
  /** null means the check itself failed; we then hand over rather than guess. */
  checkPincode: (pin: string) => Promise<boolean | null>;
}
export interface Turn { state: State; replies: string[]; actions: Action[] }

const MAX_MISSES = 3;

/** TMS preference first; otherwise the usual language of the city (kick-off call). */
export function startLanguage(s: Shipment): Lang {
  if (s.preferredLanguage) return s.preferredLanguage;
  const byCity: Record<string, Lang> = {
    Chennai: 'ta', Coimbatore: 'ta', Lucknow: 'hi', Patna: 'hi', Delhi: 'hinglish', Jaipur: 'hinglish',
  };
  return byCity[s.address.city] ?? 'en';
}

export function start(ctx: Context): Turn {
  const lang = startLanguage(ctx.shipment);
  const state: State = {
    lang, stage: 'open', draft: {}, misses: 0, notOrdered: false, completed: [], saving: false,
    asking: ['CUSTOMER_REFUSED', 'CUSTOMER_NOT_REACHABLE'].includes(ctx.shipment.reason) ? 'want' : null,
  };
  return { state, replies: [R.opening(ctx.shipment, lang, bookableDates(ctx.now))], actions: [] };
}

export async function handle(prev: State, text: string, ctx: Context): Promise<Turn> {
  const state = structuredClone(prev);
  const reply = (...replies: string[]): Turn => ({ state, replies, actions: [] });
  if (state.stage === 'opted_out') return reply();

  const u = understand(text, istDate(ctx.now));
  if (u.stop) {
    state.stage = 'opted_out';
    state.draft = {};
    return { state, replies: [], actions: [{ type: 'opt_out' }] };
  }
  if (u.lang) state.lang = u.lang;
  // "Who won the match today?" names a day but asks for nothing.
  if (u.offTopic && !u.slot) u.date = null;
  const l = state.lang;
  fillAskedField(state, text, u);

  // "Come near the bus stop" is a note to the courier unless the address is the problem.
  const onlyLandmark = u.address.landmark !== undefined && !u.address.line1 && !u.address.pincode && !u.badPincode;
  if (onlyLandmark && ctx.shipment.reason !== 'ADDRESS_ISSUE' && !state.draft.address) u.address = {};
  const hasAddress = Object.keys(u.address).length > 0 || u.badPincode !== null;
  const actionable = Boolean(u.date || u.slot || u.prepaid || u.rto || u.unavailable || hasAddress);
  const confirming = state.stage === 'confirm';

  if (u.abuse && !actionable && !(confirming && u.yes)) {
    state.stage = 'closed';
    state.draft = {};
    return reply(R.say('close', l));
  }
  // With the desk: keep helping if the customer asks for something concrete.
  if (state.stage === 'handoff' && (state.saving || !actionable)) return reply(R.say('handoff', l));
  if (u.human) return handoff(state, 'customer asked for a person');

  if (state.completed.length && !canStillAdd(state, u)) {
    if (actionable) return handoff(state, 'customer wants to change a saved outcome');
    return reply(R.say('thanks', l));
  }

  const before = JSON.stringify(state.draft);
  mergeIntoDraft(state, u, ctx.shipment);
  const changed = JSON.stringify(state.draft) !== before;

  if (u.concession) {
    const next = await nextStep(state, u, ctx, changed);
    return { ...next, replies: [R.say('noPromise', l), ...next.replies] };
  }
  if (confirming && !changed && !u.badPincode && !u.unavailable) {
    // Repeating the same request counts as a yes ("I said cancel it").
    const insists = state.draft.rto ? u.rto : actionable && !u.no;
    if (u.yes || insists) return { state, replies: [], actions: toActions(state) };
    if (u.no) {
      const wasRto = state.draft.rto;
      state.draft = {};
      state.stage = 'open';
      state.asking = null;
      return reply(wasRto ? R.askWhen(l, bookableDates(ctx.now)) : R.say('change', l));
    }
  }
  return nextStep(state, u, ctx, changed);
}

/** After the TMS answered: tell the customer the truth and move the state on. */
export function afterWrite(prev: State, actions: Action[], ok: boolean, ctx: Context): Turn {
  const state = structuredClone(prev);
  const l = state.lang;
  if (actions.some((a) => a.type === 'opt_out')) return { state, replies: [R.say('optedOut', l)], actions: [] };
  if (!ok) {
    state.stage = 'handoff';
    state.saving = true;
    return { state, replies: [R.say('writeFailed', l)], actions: [] };
  }
  const draft = state.draft;
  state.saving = false;
  state.completed.push(...actions.map((a) => a.type));
  state.draft = {};
  state.asking = null;
  state.misses = 0;
  const replies = [R.done(l, draft)];
  if (draft.rto || state.completed.includes('reattempt')) state.stage = 'done';
  else {
    // Address or payment is fixed; a booked slot is what gets it delivered.
    state.stage = 'open';
    state.asking = 'slot';
    replies.push(R.askWhen(l, bookableDates(ctx.now)));
  }
  return { state, replies, actions: [] };
}

function handoff(state: State, reason: string): Turn {
  state.stage = 'handoff';
  return { state, replies: [R.say('handoff', state.lang)], actions: [{ type: 'handoff', reason }] };
}

/** A slot may follow a saved address or payment change; nothing may follow a booking or RTO. */
function canStillAdd(state: State, u: Understanding): boolean {
  if (state.completed.includes('rto') || state.completed.includes('reattempt')) return false;
  const repeatsAddress = state.completed.includes('address_update') && Object.keys(u.address).length > 0;
  return !repeatsAddress;
}

/** A bare "SBI ATM" is a landmark if we just asked for one. */
function fillAskedField(state: State, text: string, u: Understanding): void {
  const answer = text.trim().replace(/[.।]+$/, '');
  const otherIntent = u.abuse || u.human || u.concession || u.rto || u.offTopic || u.prepaid || u.date;
  if (otherIntent || !answer) return;
  if (state.asking === 'landmark' && !u.address.landmark && !u.address.pincode) {
    u.address = { landmark: u.no ? '' : answer };
    u.badPincode = null;
  } else if (state.asking === 'line1' && !u.address.line1 && !u.address.pincode && /\d/.test(answer)) {
    u.address = { ...u.address, line1: answer };
    u.badPincode = null;
  } else if (state.asking === 'pincode' && !u.address.pincode && /\d/.test(answer)) {
    u.badPincode = answer.replace(/\D/g, '');
  }
}

function mergeIntoDraft(state: State, u: Understanding, s: Shipment): void {
  const d = state.draft;
  const wantsDelivery = u.date || u.slot || u.prepaid || Object.keys(u.address).length > 0;
  if (u.rto && (u.notOrdered || !wantsDelivery)) {
    state.draft = { rto: true };
    state.notOrdered = u.notOrdered;
    return;
  }
  if (wantsDelivery) delete d.rto;
  if (u.date) d.date = u.date;
  if (u.slot) d.slot = u.slot;
  if (u.unavailable) delete d.date;
  if (u.prepaid) d.prepaid = true;
  if (Object.keys(u.address).length || u.badPincode) {
    const base = d.address ?? knownAddress(s);
    d.address = { ...base, ...u.address };
    // "No, flat 303" corrects the first part of the address, not the whole line.
    if (d.address.line1 && base.line1?.includes(',') && u.address.line1 && !u.address.line1.includes(',') && !u.address.pincode) {
      d.address.line1 = [u.address.line1, ...base.line1.split(', ').slice(1)].join(', ');
    }
    if (u.badPincode) delete d.address.pincode;
  }
}

/** Parts of the address on file we may trust, given what the courier complained about. */
function knownAddress(s: Shipment): AddressDraft {
  if (s.reason !== 'ADDRESS_ISSUE') return {};
  if (/landmark/i.test(s.remark)) return { line1: s.address.line1, pincode: s.address.pincode };
  if (/pincode/i.test(s.remark)) return { line1: s.address.line1 };
  return {};
}

/** Decides what is still missing, asks for it, or reads everything back. */
async function nextStep(state: State, u: Understanding, ctx: Context, changed: boolean): Promise<Turn> {
  const { lang: l, draft: d } = state;
  const s = ctx.shipment;
  const dates = bookableDates(ctx.now);
  const ask = (asking: State['asking'], ...replies: string[]): Turn => {
    state.stage = 'open';
    state.asking = asking;
    return { state, replies, actions: [] };
  };
  if (changed) state.misses = 0;

  if (!d.rto && d.address) {
    if (u.badPincode) return ask('pincode', R.badPincode(l, u.badPincode));
    if (!d.address.line1) return ask('line1', R.askField(l, 'line1'));
    if (!d.address.pincode) return ask('pincode', R.askField(l, 'pincode'));
    const pin = d.address.pincode;
    const served = await ctx.checkPincode(pin);
    if (served === null) return handoff(state, 'pincode check unavailable');
    if (!served) {
      delete d.address.pincode;
      return ask('pincode', R.notServiceable(l, pin));
    }
    if (d.address.landmark === undefined) return ask('landmark', R.askField(l, 'landmark'));
  }
  if (!d.rto && d.date) {
    const problem = dateProblem(d.date, d.slot, ctx.now);
    if (problem) {
      delete d.date;
      return ask('slot', R.badDate(l, problem), R.askWhen(l, dates));
    }
    if (!d.slot) return ask('slot', R.askSlot(l, d.date));
  }
  if (!d.rto && (d.slot || u.unavailable) && !d.date) return ask('slot', R.askWhen(l, dates));

  if (d.rto || d.address || d.prepaid || d.date) {
    if (!changed && ++state.misses >= MAX_MISSES) return handoff(state, 'could not understand the customer');
    state.stage = 'confirm';
    state.asking = null;
    return { state, replies: [R.confirm(l, d, state.notOrdered)], actions: [] };
  }
  return askAgain(state, u, s, dates, ask);
}

/** Nothing usable in the message: answer what we can and return to the question. */
function askAgain(
  state: State, u: Understanding, s: Shipment, dates: string[],
  ask: (asking: State['asking'], ...replies: string[]) => Turn,
): Turn {
  const l = state.lang;
  if (state.asking === 'want' && u.bareNo && !u.offTopic) {
    state.draft = { rto: true };
    state.stage = 'confirm';
    state.asking = null;
    return { state, replies: [R.confirm(l, state.draft, false)], actions: [] };
  }
  const question = state.asking === 'slot' ? R.askWhen(l, dates) : R.reasonQuestion(s, l, dates);
  if (u.askInfo) return ask(state.asking, R.info(s, l), question);
  if (u.addressWrong) return ask('line1', R.askField(l, 'line1'));
  if (u.yes) return s.reason === 'COD_NOT_READY' && state.asking !== 'slot' ? ask(null, R.say('payOrSlot', l)) : ask('slot', R.askWhen(l, dates));
  if (u.concession) return ask(state.asking, question);
  if (++state.misses >= MAX_MISSES) return handoff(state, 'could not understand the customer');
  return ask(state.asking, R.say('redirect', l), question);
}

function toActions(state: State): Action[] {
  const d: Draft = state.draft;
  if (d.rto) return [{ type: 'rto', reason: state.notOrdered ? 'not_ordered' : 'customer_refused' }];
  const out: Action[] = [];
  // Address and payment first, so the courier sees them before the new run.
  if (d.address) out.push({ type: 'address_update', line1: d.address.line1!, landmark: d.address.landmark ?? '', pincode: d.address.pincode! });
  if (d.prepaid) out.push({ type: 'prepaid' });
  if (d.date && d.slot) out.push({ type: 'reattempt', date: d.date, slot: d.slot });
  return out;
}
