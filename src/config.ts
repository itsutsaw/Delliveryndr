const env = process.env;
const num = (name: string, fallback: number) => {
  const v = env[name] ? Number(env[name]) : fallback;
  if (!Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return v;
};

export const config = {
  port: num('PORT', 3000),
  databaseUrl: env.DATABASE_URL ?? '',
  /** PEM certificate of the database's own CA, needed for Supabase. */
  databaseCa: env.DATABASE_CA ?? '',
  tmsUrl: env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net',
  tmsKey: env.TMS_API_KEY ?? '',
  publicUrl: env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '',
  opsPassword: env.OPS_PASSWORD ?? '',
  evalHooks: env.EVAL_HOOKS === '1',
  pollMinutes: num('POLL_MINUTES', 5),
  reminderMinutes: num('REMINDER_MINUTES', 120),
  /** Assumed price of one business-initiated WhatsApp message. */
  messageCostInr: num('MESSAGE_COST_INR', 0.15),
};
