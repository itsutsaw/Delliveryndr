import { config } from './config.ts';

export interface Db { query<T = any>(sql: string, params?: unknown[]): Promise<T[]>; close(): Promise<void> }

const SCHEMA = [
  `create table if not exists accounts (id text primary key, api_key text not null)`,
  `create table if not exists conversations (
    id text primary key,
    account text not null references accounts(id),
    ndr_id text not null,
    awb text not null,
    shipment jsonb not null,
    state jsonb not null,
    status text not null,
    takeover boolean not null default false,
    attempted_at timestamptz not null,
    created_at timestamptz not null,
    updated_at timestamptz not null,
    customer_replied_at timestamptz,
    next_check_at timestamptz,
    reminded_at timestamptz,
    resolved_at timestamptz,
    outcome text,
    rescued boolean not null default false,
    proactive_messages int not null default 0)`,
  // The feed repeats open NDRs on every sweep: one conversation per NDR.
  `create unique index if not exists one_per_ndr on conversations(ndr_id) where account = 'main'`,
  `create index if not exists by_status on conversations(account, status, updated_at desc)`,
  // Append-only timeline: messages, TMS writes, takeovers.
  `create table if not exists events (
    id bigint generated always as identity primary key,
    conversation_id text not null references conversations(id),
    at timestamptz not null,
    type text not null,
    actor text not null,
    data jsonb not null)`,
  `create index if not exists events_by_conversation on events(conversation_id, id)`,
  // Outbox: a write is stored before it is sent, and re-sent with the same key after a crash.
  `create table if not exists writes (
    id bigint generated always as identity primary key,
    key text not null unique,
    conversation_id text not null references conversations(id),
    account text not null,
    awb text not null,
    action jsonb not null,
    status text not null,
    error text,
    created_at timestamptz not null)`,
  `create index if not exists writes_pending on writes(status) where status = 'pending'`,
  `create table if not exists opt_outs (phone text primary key, at timestamptz not null)`,
  // Supabase serves the public schema over a web API. With row-level security on and
  // no policies, that API sees nothing; this app connects as the owner and is unaffected.
  ...['accounts', 'conversations', 'events', 'writes', 'opt_outs'].map((t) => `alter table ${t} enable row level security`),
];

/** Remote databases always use TLS with a verified certificate; only localhost may go without. */
function connection(url: string, ca: string) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  u.searchParams.delete('sslmode'); // it would override the settings below
  return { connectionString: u.toString(), ssl: ca || !local ? { ca: ca || undefined, rejectUnauthorized: true } : undefined };
}

/** Real Postgres when DATABASE_URL is set; otherwise Postgres compiled to WASM (local runs and tests). */
export async function openDb(url = config.databaseUrl, dir?: string): Promise<Db> {
  let db: Db;
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ ...connection(url, config.databaseCa), max: 8 });
    pool.on('error', () => { /* an idle connection dropped; the pool opens a new one */ });
    db = { query: async (sql, params) => (await pool.query(sql, params as any[])).rows, close: () => pool.end() };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = await PGlite.create(dir);
    db = { query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any[], close: () => lite.close() };
  }
  for (const statement of SCHEMA) await db.query(statement);
  return db;
}
