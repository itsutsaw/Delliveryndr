// Shared vocabulary of the conversation engine. No I/O lives in src/core.
export type Lang = 'en' | 'hinglish' | 'hi' | 'ta';
export type Slot = 'morning' | 'afternoon' | 'evening';
export type Reason =
  | 'CUSTOMER_NOT_REACHABLE' | 'ADDRESS_ISSUE' | 'FUTURE_DELIVERY_REQUESTED'
  | 'CUSTOMER_REFUSED' | 'COD_NOT_READY';

export interface Shipment {
  awb: string;
  brand: string;
  reason: Reason;
  remark: string;
  codAmount: number;
  item: string;
  customerName: string;
  phone: string;
  preferredLanguage: 'en' | 'hi' | 'ta' | null;
  address: { line1: string; city: string; pincode: string };
}

export interface AddressDraft { line1?: string; landmark?: string; pincode?: string }

/** Everything the customer has asked for so far but not yet confirmed. */
export interface Draft {
  rto?: boolean;
  prepaid?: boolean;
  address?: AddressDraft;
  date?: string; // YYYY-MM-DD, India time
  slot?: Slot;
}

/** What the orchestrator must write to the TMS after a "yes". */
export type Action =
  | { type: 'reattempt'; date: string; slot: Slot }
  | { type: 'address_update'; line1: string; landmark: string; pincode: string }
  | { type: 'prepaid' }
  | { type: 'rto'; reason: string }
  | { type: 'opt_out' }
  | { type: 'handoff'; reason: string };

export type Stage = 'open' | 'confirm' | 'done' | 'closed' | 'handoff' | 'opted_out';

export interface State {
  lang: Lang;
  stage: Stage;
  draft: Draft;
  /** Field the last question asked for, so a bare answer can be understood. */
  asking: 'want' | 'line1' | 'landmark' | 'pincode' | 'slot' | null;
  misses: number;
  notOrdered: boolean;
  /** Writes already accepted by the TMS. Guards against a second booking. */
  completed: Action['type'][];
  /** A confirmed write is still being retried; accept nothing new until it settles. */
  saving: boolean;
}
