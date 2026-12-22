import { createHash, randomUUID } from 'node:crypto';
import { afterWrite, handle, start, type Context, type Turn } from './core/agent.ts';
import * as R from './core/replies.ts';
import type { Action, Reason, Shipment, State } from './core/types.ts';
import { bookableDates, dateProblem } from './core/dates.ts';
import type { Db } from './db.ts';
import { log } from './log.ts';
import { TmsClient, TmsError, type NdrEvent } from './tms/client.ts';

// The orchestrator: connects TMS, conversation engine, storage and the desk.

export type Status = 'waiting' | 'in_progress' | 'needs_desk' | 'resolved' | 'closed' | 'opted_out';
export interface Conversation {
  id: string; account: string; ndr_id: string; awb: string; shipment: Shipment; state: State; status: Status;
  takeover: boolean; attempted_at: Date; created_at: Date; updated_at: Date; customer_replied_at: Date | null;
  next_check_at: Date | null; reminded_at: Date | null; resolved_at: Date | null; outcome: string | null;
  rescued: boolean; proactive_messages: number;
}
export class UserError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

const MAIN = 'main';
const RESCUES = ['reattempt', 'address_update', 'prepaid'];
// First digits of the pincode, for the ten pilot cities.
const CITY_BY_PIN: Record<string, string> = {
  400: 'Mumbai', 110: 'Delhi', 411: 'Pune', 226: 'Lucknow', 500: 'Hyderabad',
  560: 'Bengaluru', 600: 'Chennai', 641: 'Coimbatore', 800: 'Patna', 302: 'Jaipur',
};
const PIN_CACHE_MS = 24 * 3_600_000;

export function toShipment(e: NdrEvent): Shipment {
  const lang = e.customer.preferred_language;
  return {
    awb: e.awb, brand: e.brand, reason: e.reason_code as Reason, remark: e.courier_remark, codAmount: e.cod_amount,
    item: e.items?.[0]?.name ?? 'parcel', customerName: e.customer.name, phone: e.customer.phone,
    preferredLanguage: lang === 'en' || lang === 'hi' || lang === 'ta' ? lang : null,
    address: { line1: e.address.line1, city: e.address.city, pincode: e.address.pincode },
  };
}

export interface ServiceOptions { tmsUrl: string; reminderMinutes: number; now?: () => Date; makeClient?: (key: string) => TmsClient }

export class Service {
  private db: Db; private o: ServiceOptions;
  private clients = new Map<string, TmsClient>();
  private locks = new Map<string, Promise<unknown>>();
  private pins = new Map<string, { ok: boolean; at: number }>();
  constructor(db: Db, o: ServiceOptions) { this.db = db; this.o = o; }
  private now() { return this.o.now?.() ?? new Date(); }

  // ---- accounts: our own TMS key, plus one per eval key -------------------
  async addAccount(id: string, key: string): Promise<void> {
    await this.db.query('insert into accounts values ($1,$2) on conflict (id) do update set api_key = $2', [id, key]);
    if (id === MAIN) this.clients.delete(MAIN);
  }
  async client(account: string): Promise<TmsClient> {
    const known = this.clients.get(account);
    if (known) return known;
    const [row] = await this.db.query('select api_key from accounts where id = $1', [account]);
    if (!row) throw new UserError(503, 'TMS key is not configured');
    // Checked again: two requests may have been waiting for the same row, and
    // two clients on one key would each spend the full rate limit.
    const c = this.clients.get(account) ?? this.o.makeClient?.(row.api_key) ?? new TmsClient(this.o.tmsUrl, row.api_key);
    this.clients.set(account, c);
    return c;
  }

  /** Runs jobs for one conversation strictly one after another. */
  private lock<T>(id: string, job: () => Promise<T>): Promise<T> {
    const run = (this.locks.get(id) ?? Promise.resolve()).then(job, job);
    const tail = run.catch(() => {}).finally(() => { if (this.locks.get(id) === tail) this.locks.delete(id); });
    this.locks.set(id, tail);
    return run;
  }

  // ---- starting -----------------------------------------------------------
  async pollOnce(): Promise<number> {
    let started = 0;
    for await (const page of (await this.client(MAIN)).openNdrs()) {
      const known = new Set((await this.db.query('select ndr_id from conversations where account = $1 and ndr_id = any($2)', [MAIN, page.map((e) => e.ndr_id)])).map((r) => r.ndr_id));
      for (const e of page) if (!known.has(e.ndr_id) && (await this.open(MAIN, e))) started++;
    }
    log('poll_done', { started });
    return started;
  }

  /** The webhook body is only a hint; the event itself is read from the TMS. */
  async startMain(awb: string): Promise<Conversation | null> {
    const e = await (await this.client(MAIN)).ndrByAwb(awb);
    if (!e) return null;
    await this.open(MAIN, e);
    const [c] = await this.db.query<Conversation>('select * from conversations where account = $1 and ndr_id = $2', [MAIN, e.ndr_id]);
    return c ?? null;
  }

  async startEval(awb: string, key: string): Promise<{ id: string; messages: string[] }> {
    const account = 'eval-' + createHash('sha256').update(key).digest('hex').slice(0, 24);
    await this.addAccount(account, key);
    const tms = await this.client(account);
    const [e, s] = await Promise.all([tms.ndrByAwb(awb), tms.shipment(awb)]);
    if (!e) throw new UserError(404, 'No NDR for this AWB');
    const c = await this.open(account, e, { optedOut: s.opted_out, status: s.status });
    return { id: c!.id, messages: await this.agentMessages(c!.id, 0) };
  }

  /** Creates the conversation and sends the first message. Null if this NDR already has one. */
  private async open(account: string, e: NdrEvent, live?: { optedOut: boolean; status: string }, isTest = false): Promise<Conversation | null> {
    const shipment = toShipment(e);
    const now = this.now();
    const turn = start(this.context(account, shipment));
    // Sandbox test NDRs all share one phone number, so eval relies on the TMS flag instead.
    const blocked = live?.optedOut || (account === MAIN && !isTest && (await this.db.query('select 1 from opt_outs where phone = $1', [shipment.phone])).length > 0);
    if (blocked) turn.state.stage = 'opted_out';
    if (live?.status === 'REATTEMPT_SCHEDULED') turn.state.completed.push('reattempt');
    if (live?.status === 'RTO_CONFIRMED') turn.state.completed.push('rto');
    const id = randomUUID();
    const [row] = await this.db.query<Conversation>(
      `insert into conversations (id, account, ndr_id, awb, shipment, state, status, attempted_at, created_at, updated_at, next_check_at, proactive_messages)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11) on conflict do nothing returning *`,
      [id, account, e.ndr_id, e.awb, JSON.stringify(shipment), JSON.stringify(turn.state), blocked ? 'opted_out' : 'waiting', e.attempted_at, now,
        blocked ? null : this.inMinutes(this.o.reminderMinutes), blocked ? 0 : 1]);
    if (!row) return null;
    await this.event(id, 'ndr_received', 'tms', { reason: e.reason_code, remark: e.courier_remark, attempt: e.attempt_no });
    if (!blocked) await this.say(id, 'agent', turn.replies);
    return row;
  }

  private context(account: string, shipment: Shipment): Context {
    return {
      shipment, now: this.now(),
      checkPincode: async (pin) => {
        const hit = this.pins.get(pin);
        if (hit && Date.now() - hit.at < PIN_CACHE_MS) return hit.ok;
        try {
          const r = await (await this.client(account)).pincode(pin);
          this.pins.set(pin, { ok: r.valid && r.serviceable, at: Date.now() });
          return r.valid && r.serviceable;
        } catch (e) {
          log('pincode_check_failed', { code: e instanceof TmsError ? e.code : 'ERROR' });
          return null;
        }
      },
    };
  }

  // ---- customer messages --------------------------------------------------
  /** Handles one customer message, including TMS writes, and returns the agent's replies. */
  receive(id: string, text: string): Promise<string[]> {
    return this.lock(id, async () => {
      const c = await this.get(id);
      const mark = await this.event(id, 'message', 'customer', { text });
      c.customer_replied_at ??= this.now();
      c.next_check_at = null;
      if (c.status === 'waiting') c.status = 'in_progress';
      const ctx = this.context(c.account, c.shipment);
      const turn = await handle(c.state, text, ctx);
      // With a person in charge the agent stays quiet, but STOP always works.
      if (c.takeover && !turn.actions.some((a) => a.type === 'opt_out')) {
        await this.save(c);
        return [];
      }
      await this.act(c, turn, ctx);
      return this.agentMessages(id, mark);
    });
  }

  private async act(c: Conversation, turn: Turn, ctx: Context): Promise<void> {
    c.state = turn.state;
    const handoff = turn.actions.find((a) => a.type === 'handoff');
    const writes = turn.actions.filter((a) => a.type !== 'handoff');
    if (writes.length) {
      if (writes[0].type === 'opt_out') await this.rememberOptOut(c);
      await this.save(c); // the confirmed draft survives a crash during the write
      for (const a of writes) await this.queueWrite(c, a);
      const result = await this.flush(c);
      if (result === 'opted_out') {
        // They opted out through another channel: say nothing at all.
        c.state.stage = 'opted_out';
        turn = { state: c.state, replies: [], actions: [] };
      } else {
        turn = afterWrite(c.state, writes, result === 'ok', ctx);
        c.state = turn.state;
        if (result === 'ok') this.recordOutcome(c, writes);
      }
    }
    if (handoff?.type === 'handoff') await this.event(c.id, 'handed_to_desk', 'agent', { reason: handoff.reason });
    this.setStatus(c);
    await this.save(c);
    await this.say(c.id, 'agent', turn.replies);
  }

  private async rememberOptOut(c: Conversation): Promise<void> {
    if (c.account === MAIN) await this.db.query('insert into opt_outs values ($1,$2) on conflict do nothing', [c.shipment.phone, this.now()]);
  }

  private setStatus(c: Conversation): void {
    const byStage: Record<State['stage'], Status> = {
      open: 'in_progress', confirm: 'in_progress', done: 'resolved', closed: 'closed', handoff: 'needs_desk', opted_out: 'opted_out',
    };
    const next = byStage[c.state.stage];
    // A case stays in the desk's queue until it is settled, even if the customer keeps chatting.
    if (c.status === 'needs_desk' && next === 'in_progress') return;
    c.status = next;
  }

  private recordOutcome(c: Conversation, actions: Action[]): void {
    const types = actions.map((a) => a.type);
    c.outcome = [...new Set([...(c.outcome?.split('+') ?? []), ...types])].join('+');
    if (types.some((t) => RESCUES.includes(t))) c.rescued = true;
    if (types.includes('rto')) c.rescued = false;
    if (!types.includes('opt_out')) c.resolved_at ??= this.now();
  }

  // ---- TMS writes ---------------------------------------------------------
  private toRequest(c: Conversation, a: Action): { path: string; body: object } {
    switch (a.type) {
      case 'reattempt': return { path: 'reattempt', body: { date: a.date, slot: a.slot, note: 'Confirmed by customer on chat' } };
      case 'address_update': return { path: 'address', body: { line1: a.line1, landmark: a.landmark, city: CITY_BY_PIN[a.pincode.slice(0, 3)] ?? c.shipment.address.city, pincode: a.pincode } };
      case 'prepaid': return { path: 'payment-mode', body: { mode: 'prepaid' } };
      case 'rto': return { path: 'rto', body: { reason: a.reason } };
      case 'opt_out': return { path: 'opt-out', body: {} };
      case 'handoff': throw new Error('handoff is not a TMS write');
    }
  }

  /**
   * The key is derived from what is being written, not from the attempt: the TMS
   * answers a reused key with the OLD booking even if the body differs.
   * `revision` lets the desk book A, then B, then A again.
   */
  private async queueWrite(c: Conversation, action: Action): Promise<void> {
    const done = await this.db.query(
      `select action from writes where account = $1 and awb = $2 and action->>'type' = $3 and status = 'ok' order by id desc`, [c.account, c.awb, action.type]);
    const fingerprint = (a: Action) => JSON.stringify(Object.entries(a).sort());
    if (done.length && fingerprint(done[0].action) === fingerprint(action)) return; // already saved
    const key = 'ndr-' + createHash('sha256').update([c.account, c.ndr_id, fingerprint(action), done.length].join('|')).digest('hex').slice(0, 40);
    await this.db.query(
      `insert into writes (key, conversation_id, account, awb, action, status, created_at) values ($1,$2,$3,$4,$5,'pending',$6)
       on conflict (key) do update set status = 'pending', conversation_id = $2`, [key, c.id, c.account, c.awb, JSON.stringify(action), this.now()]);
  }

  /** Sends this conversation's pending writes in order; 'ok' only if all are saved. */
  private async flush(c: Conversation): Promise<'ok' | 'failed' | 'opted_out'> {
    const rows = await this.db.query(`select * from writes where conversation_id = $1 and status = 'pending' order by id`, [c.id]);
    const tms = await this.client(c.account);
    for (const w of rows) {
      const { path, body } = this.toRequest(c, w.action);
      try {
        const r = await tms.write(c.awb, path, body, w.key);
        await this.db.query(`update writes set status = 'ok', error = null where id = $1`, [w.id]);
        await this.event(c.id, 'tms_saved', 'agent', { action: w.action, status: r.status, ...(r.payment_link && w.action.type === 'prepaid' ? { payment_link: r.payment_link } : {}) });
      } catch (e) {
        const err = e instanceof TmsError ? e : new TmsError(0, 'INTERNAL', String(e));
        // Transient: stays pending and tick() tries again with the same key.
        await this.db.query(`update writes set status = $2, error = $3 where id = $1`, [w.id, err.transient ? 'pending' : 'rejected', err.code]);
        await this.event(c.id, 'tms_failed', 'agent', { action: w.action, code: err.code, will_retry: err.transient });
        log('tms_write_failed', { type: w.action.type, code: err.code });
        return err.code === 'OPTED_OUT' ? 'opted_out' : 'failed';
      }
    }
    return 'ok';
  }

  // ---- background work ----------------------------------------------------
  /** Reminders, hand-over of silent customers, and unfinished writes. */
  async tick(): Promise<void> {
    const due = await this.db.query('select id from conversations where next_check_at <= $1 limit 200', [this.now()]);
    for (const { id } of due) await this.lock(id, () => this.followUp(id));
    const stuck = await this.db.query(`select distinct conversation_id as id from writes where status = 'pending' and created_at < $1 limit 20`, [new Date(this.now().getTime() - 60_000)]);
    for (const { id } of stuck) await this.lock(id, () => this.finishWrites(id));
  }

  private async followUp(id: string): Promise<void> {
    const c = await this.get(id);
    if (c.status !== 'waiting' || c.takeover) c.next_check_at = null;
    else if (!c.reminded_at) {
      c.reminded_at = this.now();
      c.next_check_at = this.inMinutes(this.o.reminderMinutes);
      c.proactive_messages++;
      await this.save(c); // saved first: a crash may lose a reminder but never sends two
      return this.say(id, 'agent', [R.say('reminder', c.state.lang)]);
    } else {
      c.next_check_at = null;
      c.status = 'needs_desk';
      await this.event(id, 'handed_to_desk', 'agent', { reason: 'no reply after one reminder' });
    }
    await this.save(c);
  }

  private async finishWrites(id: string): Promise<void> {
    const c = await this.get(id);
    const actions = (await this.db.query(`select action from writes where conversation_id = $1 and status = 'pending' order by id`, [id])).map((r) => r.action as Action);
    if (!actions.length || (await this.flush(c)) !== 'ok') return;
    this.recordOutcome(c, actions);
    if (actions[0].type !== 'opt_out') {
      const turn = afterWrite(c.state, actions, true, this.context(c.account, c.shipment));
      c.state = turn.state;
      this.setStatus(c);
      await this.save(c);
      await this.say(id, 'agent', turn.replies);
    } else await this.save(c);
  }

  // ---- the desk -----------------------------------------------------------
  takeover(id: string, on: boolean): Promise<void> {
    return this.lock(id, async () => {
      const c = await this.get(id);
      if (c.takeover === on) return;
      c.takeover = on;
      c.next_check_at = null;
      if (on) {
        // The person decides from here; an old unsent booking must not land later.
        await this.db.query(`update writes set status = 'cancelled' where conversation_id = $1 and status = 'pending' and action->>'type' <> 'opt_out'`, [id]);
        if (c.status !== 'opted_out') c.status = 'needs_desk';
      } else if (c.status !== 'opted_out') {
        if (c.state.stage === 'handoff') c.state.stage = 'open';
        c.state.misses = 0;
        c.state.saving = false;
        c.status = 'in_progress';
        this.setStatus(c);
      }
      await this.event(id, on ? 'desk_took_over' : 'desk_released', 'desk', {});
      await this.save(c);
    });
  }

  deskMessage(id: string, text: string): Promise<void> {
    return this.lock(id, async () => {
      const c = await this.get(id);
      if (c.status === 'opted_out') throw new UserError(409, 'The customer opted out and must not be messaged');
      if (!c.takeover) throw new UserError(409, 'Take over the conversation first');
      if (/discount|refund|cash ?back|free delivery|\d ?% off|छूट|रिफंड|தள்ளுபடி/i.test(text)) throw new UserError(422, 'Refunds, discounts and free delivery cannot be promised');
      await this.say(id, 'desk', [text]);
      await this.save(c);
    });
  }

  /** The desk books on the customer's behalf, through the same outbox. */
  deskAction(id: string, action: Action): Promise<void> {
    return this.lock(id, async () => {
      const c = await this.get(id);
      if (!c.takeover) throw new UserError(409, 'Take over the conversation first');
      if (c.status === 'opted_out') throw new UserError(409, 'The customer opted out');
      if (action.type === 'reattempt') {
        const problem = dateProblem(action.date, action.slot, this.now());
        if (problem) throw new UserError(422, `Date not allowed: ${problem}. Possible: ${bookableDates(this.now()).join(', ')}`);
      }
      await this.queueWrite(c, action);
      if ((await this.flush(c)) !== 'ok') {
        await this.db.query(`update writes set status = 'cancelled' where conversation_id = $1 and status = 'pending' and action->>'type' <> 'opt_out'`, [id]);
        throw new UserError(502, 'The TMS did not accept this. Check the timeline and the shipment before trying again.');
      }
      this.recordOutcome(c, [action]);
      c.state.completed.push(action.type);
      c.state.draft = {};
      c.state.stage = 'done';
      c.status = 'resolved';
      await this.save(c);
    });
  }

  // ---- storage helpers ----------------------------------------------------
  private inMinutes(m: number) { return new Date(this.now().getTime() + m * 60_000); }
  async get(id: string): Promise<Conversation> {
    const [c] = await this.db.query<Conversation>('select * from conversations where id = $1', [id]);
    if (!c) throw new UserError(404, 'Conversation not found');
    return c;
  }
  private async save(c: Conversation): Promise<void> {
    await this.db.query(
      `update conversations set state=$2, status=$3, takeover=$4, updated_at=$5, customer_replied_at=$6, next_check_at=$7,
       reminded_at=$8, resolved_at=$9, outcome=$10, rescued=$11, proactive_messages=$12 where id=$1`,
      [c.id, JSON.stringify(c.state), c.status, c.takeover, this.now(), c.customer_replied_at, c.next_check_at, c.reminded_at, c.resolved_at, c.outcome, c.rescued, c.proactive_messages]);
  }
  private async event(id: string, type: string, actor: string, data: object): Promise<number> {
    const [r] = await this.db.query('insert into events (conversation_id, at, type, actor, data) values ($1,$2,$3,$4,$5) returning id', [id, this.now(), type, actor, JSON.stringify(data)]);
    return Number(r.id);
  }
  private async say(id: string, actor: 'agent' | 'desk', texts: string[]): Promise<void> {
    for (const text of texts) await this.event(id, 'message', actor, { text });
  }
  private async agentMessages(id: string, after: number): Promise<string[]> {
    return (await this.db.query(`select data from events where conversation_id = $1 and id > $2 and type = 'message' and actor = 'agent' order by id`, [id, after])).map((r) => r.data.text);
  }
  timeline(id: string) { return this.db.query('select id, at, type, actor, data from events where conversation_id = $1 order by id', [id]); }

  async list(f: { status?: string; reason?: string; brand?: string; lang?: string; q?: string; page?: number }) {
    const params: unknown[] = [];
    const where = [`account = 'main'`];
    const add = (sql: string, v?: string) => { if (v) { params.push(v); where.push(sql.replace('?', `$${params.length}`)); } };
    add('status = ?', f.status);
    add(`shipment->>'reason' = ?`, f.reason);
    add(`shipment->>'brand' = ?`, f.brand);
    add(`state->>'lang' = ?`, f.lang);
    add(`position(lower(?) in lower(awb || ' ' || (shipment->>'customerName'))) > 0`, f.q);
    const sql = where.join(' and ');
    const [{ n }] = await this.db.query(`select count(*)::int as n from conversations where ${sql}`, params);
    const page = Math.max(1, f.page ?? 1);
    const rows = await this.db.query<Conversation>(
      `select * from conversations where ${sql} order by (customer_replied_at is not null) desc, updated_at desc, id limit 50 offset ${(page - 1) * 50}`, params);
    return { total: n as number, page, rows };
  }

  async metrics(messageCostInr: number) {
    const [m] = await this.db.query(
      `select count(*) filter (where proactive_messages > 0)::int as contacted,
        count(*) filter (where customer_replied_at is not null)::int as replied,
        count(*) filter (where resolved_at is not null)::int as resolved,
        count(*) filter (where rescued)::int as rescued,
        count(*) filter (where outcome like '%rto%')::int as rto,
        count(*) filter (where status = 'needs_desk')::int as needs_desk,
        count(*) filter (where status = 'opted_out')::int as opted_out,
        percentile_cont(0.5) within group (order by extract(epoch from resolved_at - created_at) / 60) filter (where resolved_at is not null) as median_minutes,
        coalesce(sum(proactive_messages), 0)::int as proactive
       from conversations where account = 'main'`);
    const cost = m.proactive * messageCostInr;
    return {
      ...m,
      rescued_pct_of_contacted: m.contacted ? (100 * m.rescued) / m.contacted : null,
      rescued_pct_of_replied: m.replied ? (100 * m.rescued) / m.replied : null,
      cost_inr: cost, cost_per_rescue_inr: m.rescued ? cost / m.rescued : null,
    };
  }

  async createTestNdr(reason: string, language: string): Promise<Conversation> {
    const e = await (await this.client(MAIN)).createTestNdr(reason, language, 'Test Customer');
    const c = await this.open(MAIN, e, undefined, true) ?? await this.startMain(e.awb);
    if (!c) throw new UserError(502, 'The TMS did not return the new NDR');
    return c;
  }
}
