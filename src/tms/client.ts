import { log } from '../log.ts';

export interface NdrEvent {
  ndr_id: string; awb: string; brand: string; reason_code: string; courier_remark: string;
  attempt_no: number; attempted_at: string; payment_mode: string; cod_amount: number;
  customer: { name: string; phone: string; preferred_language: string | null };
  address: { line1: string; city: string; pincode: string };
  items: { name: string; qty: number }[]; status?: string;
}
export interface TmsShipment {
  awb: string; status: string; payment_mode: string; opted_out: boolean; payment_link?: string | null;
  next_attempt: { date: string; slot: string } | null;
  address: { line1: string; landmark?: string; city: string; pincode: string };
}

export class TmsError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
  /** Retrying later may work. A 4xx is a decision, not a glitch. */
  get transient() { return this.status === 0 || this.status === 429 || this.status >= 500; }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Sliding window over the last minute. Customer-facing calls overtake polling. */
export class RateLimiter {
  private sent: number[] = [];
  private queue: { priority: number; go: () => void }[] = [];
  private timer: NodeJS.Timeout | null = null;
  private pausedUntil = 0;
  private max: number; private windowMs: number; private reserve: number;
  /** `reserve` requests per window are kept free for customer-facing calls. */
  constructor(max = 28, windowMs = 60_000, reserve = 10) { this.max = max; this.windowMs = windowMs; this.reserve = reserve; }

  take(priority: number): Promise<void> {
    return new Promise((go) => {
      this.queue.push({ priority, go });
      this.queue.sort((a, b) => a.priority - b.priority); // stable: first come, first served within a priority
      this.pump();
    });
  }
  /** The server said 429: stop everything on this key until then. */
  pause(ms: number): void { this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms); }

  private pump(): void {
    const now = Date.now();
    this.sent = this.sent.filter((t) => now - t < this.windowMs);
    while (this.queue.length && now >= this.pausedUntil) {
      const limit = this.queue[0].priority === 0 ? this.max : this.max - this.reserve;
      if (this.sent.length >= limit) break;
      this.sent.push(now);
      this.queue.shift()!.go();
    }
    if (this.queue.length && !this.timer) {
      const wait = Math.max(this.pausedUntil - now, Math.min(1000, (this.sent[0] ?? now) + this.windowMs - now), 20);
      this.timer = setTimeout(() => { this.timer = null; this.pump(); }, wait);
    }
  }
}

export interface ClientOptions { limiter?: RateLimiter; attempts?: number; backoffMs?: number; timeoutMs?: number }

export class TmsClient {
  private base: string; private key: string; private limiter: RateLimiter;
  private attempts: number; private backoffMs: number; private timeoutMs: number;
  constructor(base: string, key: string, o: ClientOptions = {}) {
    this.base = base; this.key = key;
    this.limiter = o.limiter ?? new RateLimiter();
    this.attempts = o.attempts ?? 6; this.backoffMs = o.backoffMs ?? 300; this.timeoutMs = o.timeoutMs ?? 8000;
  }

  /**
   * Retries 5xx, 429, timeouts and dropped connections. A write carries the same
   * Idempotency-Key on every try, so a retry after a lost response cannot act twice.
   */
  private async request<T>(method: string, path: string, o: { body?: unknown; key?: string; priority?: number } = {}): Promise<T> {
    let last = new TmsError(0, 'NETWORK', 'no response');
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      await this.limiter.take(o.priority ?? 0);
      try {
        const res = await fetch(this.base + path, {
          method,
          headers: {
            authorization: `Bearer ${this.key}`,
            ...(o.body ? { 'content-type': 'application/json' } : {}),
            ...(o.key ? { 'idempotency-key': o.key } : {}),
          },
          body: o.body ? JSON.stringify(o.body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text();
        if (res.ok) return JSON.parse(text) as T;
        let error: { code?: string; message?: string } = {};
        try { error = JSON.parse(text).error ?? {}; } catch { /* not JSON */ }
        last = new TmsError(res.status, error.code ?? 'HTTP', error.message ?? `HTTP ${res.status}`);
        if (res.status === 429) this.limiter.pause((Number(res.headers.get('retry-after')) || 5) * 1000);
      } catch (e) {
        last = new TmsError(0, 'NETWORK', e instanceof Error ? e.name : 'network');
      }
      if (!last.transient) throw last;
      log('tms_retry', { method, path, attempt, status: last.status, code: last.code });
      // The limiter already waits out a 429.
      if (last.status !== 429 && attempt < this.attempts) await sleep(this.backoffMs * 2 ** (attempt - 1) * (0.5 + Math.random() / 2));
    }
    throw last;
  }

  async *openNdrs(): AsyncGenerator<NdrEvent[]> {
    for (let page: number | null = 1; page !== null;) {
      const r: { data: NdrEvent[]; next_page: number | null } =
        await this.request('GET', `/v1/ndr?status=open&page=${page}&per_page=50`, { priority: 1 });
      yield r.data;
      page = r.next_page;
    }
  }
  async ndrByAwb(awb: string): Promise<NdrEvent | null> {
    const r = await this.request<{ data: NdrEvent[] }>('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    return r.data[0] ?? null;
  }
  shipment(awb: string) { return this.request<TmsShipment>('GET', `/v1/shipments/${encodeURIComponent(awb)}`); }
  pincode(pin: string) { return this.request<{ valid: boolean; serviceable: boolean }>('GET', `/v1/pincodes/${encodeURIComponent(pin)}`); }
  write(awb: string, path: string, body: object, key: string) {
    return this.request<TmsShipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/${path}`, { body, key });
  }
  registerWebhook(url: string) { return this.request('POST', '/v1/webhooks', { body: { url }, priority: 1 }); }
  createTestNdr(reason_code: string, language: string, customer_name: string) {
    return this.request<NdrEvent>('POST', '/v1/sandbox/ndr', { body: { reason_code, language, customer_name } });
  }
}
