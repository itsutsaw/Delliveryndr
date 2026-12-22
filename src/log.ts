import { maskPII } from './core/pii.ts';

/** One JSON line per event. Everything passes through the PII mask; keys are never passed in. */
export function log(event: string, fields: Record<string, unknown> = {}): void {
  if (process.env.LOG === 'off') return;
  console.log(maskPII(JSON.stringify({ at: new Date().toISOString(), event, ...fields })));
}
