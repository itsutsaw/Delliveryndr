// Masks personal data before text reaches a log line or an LLM prompt.
// Order matters: emails and UPI ids first (they may contain the name), then known values, then patterns.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function maskPII(text: string, known: { name?: string; phone?: string; line1?: string } = {}): string {
  let out = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]')
    .replace(/[\w.-]{2,}@[a-z]{2,}/gi, '[UPI]');
  if (known.line1) out = out.replace(new RegExp(escape(known.line1), 'gi'), '[ADDRESS]');
  if (known.name) {
    for (const part of [known.name, ...known.name.split(/\s+/)]) {
      if (part.length > 2) out = out.replace(new RegExp(`(?<!\\p{L})${escape(part)}(?!\\p{L})`, 'giu'), '[NAME]');
    }
  }
  return out
    .replace(/(?<!\d)(?:\+?91[\s-]?|0)?[6-9](?:[\s-]?\d){9}(?!\d)/g, '[PHONE]')
    // Door/plot/flat numbers and the words up to the next comma.
    .replace(/(?<![a-z])(?:flat|house|plot|door|h\.?\s?no|room|villa|makan|मकान|फ्लैट|வீடு)\s*(?:no\.?|number|नंबर|எண்)?\s*[:#-]?\s*[a-z]?-?\d+[^,.\n]*/gi, '[ADDRESS]')
    .replace(/(?<![\p{L}\d])[a-z]?-?\d+[a-z]?\s*,\s*[^,.\n]*(?:nagar|road|street|colony|lane|cross|sector|extension|stage|lines|salai|marg|enclave|vihar)[^,.\n]*/giu, '[ADDRESS]')
    .replace(/(?<!\d)[1-9]\d{2}\s?\d{3}(?!\d)/g, '[PINCODE]');
}
