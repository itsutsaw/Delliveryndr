import type { AddressDraft, Lang, Slot } from './types.ts';
import { addDays, weekday } from './dates.ts';

// Rule-based understanding of one customer message, in four languages.
// Rules come first because they are free, instant, testable and send no PII anywhere.

export interface Understanding {
  lang: Lang | null; // null = no evidence (e.g. "STOP", "560038")
  stop: boolean;
  abuse: boolean;
  human: boolean;
  concession: boolean; // asks for a discount, refund or freebie
  rto: boolean;
  notOrdered: boolean;
  prepaid: boolean;
  offTopic: boolean;
  askInfo: boolean; // which item, how much, who is this
  yes: boolean;
  no: boolean;
  bareNo: boolean; // a short "no", not a sentence that happens to contain "not"
  date: string | null;
  slot: Slot | null;
  unavailable: boolean; // named a day only to say it does not work
  address: AddressDraft;
  badPincode: string | null;
  addressWrong: boolean;
}

// ---- text helpers -------------------------------------------------------
// NFKD + dropping the nukta makes फ़ोन and फोन equal; Indic digits become ASCII.
export function norm(s: string): string {
  return s.normalize('NFKD').replace(/[\u093c\u0300-\u036f\u200b-\u200d]/g, '')
    .replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 0x966))
    .replace(/[௦-௯]/g, (c) => String(c.charCodeAt(0) - 0xbe6))
    .replace(/[’‘]/g, "'").toLowerCase();
}
/** Whole words for Latin script. Hindi and Tamil take suffixes, so only the start is anchored. */
function rx(latin: string, indic = ''): RegExp {
  const parts = [`(?<![a-z])(?:${latin})(?![a-z])`];
  if (indic) parts.push(`(?<![\\p{L}\\p{M}])(?:${norm(indic)})`);
  return new RegExp(parts.join('|'), 'gu');
}
// search() ignores lastIndex, so shared global regexes stay stateless.
const hit = (t: string, r: RegExp) => t.search(r) !== -1;

// ---- vocabulary ---------------------------------------------------------
const STOP_WHOLE = rx('stop|unsubscribe|opt[ -]?out', 'स्टॉप|ஸ்டாப்|நிறுத்து');
const STOP_PHRASE = rx(
  "(?:do not|don'?t) disturb(?: me)?|no more (?:messages?|msgs?|texts?|calls?)|(?:remove|delete) my (?:number|contact)|spam (?:band|mat)(?: .*)?|unsubscribe|opt[ -]?out|stop (?:sending|messaging|texting|contacting|calling|these|this|all|the|bhejna|karo|kar do|messages?|msgs?)(?: .*)?|(?:do not|don't|dont|never) (?:message|text|contact|msg|whatsapp)(?: me)?(?: .*)?|(?:message|msg|messages) (?:mat|band)(?: .*)?|(?:message|msg) bhejna band(?: .*)?|band kar(?:o|do| do)? (?:ye|yeh|yah)? ?(?:message|msg|messages)|message anuppa ?(?:athinga|vendam|dheenga)",
  '(?:मैसेज|मेसेज|संदेश)[^।]*(?:मत|बंद)|(?:மெசேஜ்|செய்தி)[^.]*(?:அனுப்பாதீ|அனுப்பாதே|அனுப்ப வேண்டாம்|நிறுத்து)');
const ABUSE = rx(
  "idiots?|useless|stupid|fools?|worst|go to hell|bloody|fuck\\w*|bastards?|shit|asshole|scam\\w*|fraud|beka+r|paga+l|bakwa+s|dimaa?g mat kha\\w*|chutiy\\w*|madarchod|be?he?nchod|gaa?ndu|harami|kutt[ea]|saa?l[ea]|loosu|muttal",
  'बेकार|पागल|बकवास|दिमाग मत|कुत्ते|हरामी|चूतिय|साले|பயனற்ற|முட்டாள்|தொல்லை|லூசு|நாயே');
const HUMAN = rx(
  "(?:talk|speak) to (?:a |an |some)?(?:human|person|agent|someone|one|manager|executive)|real person|customer care|human|kisi se baat|insaan se",
  'किसी से बात|ஆளிடம் பேச');
// "Call me on 98..." next to an address or a day is a courier note, not a request for a person.
const CALL_ME = rx('call me|mujhe call|phone karo', 'कॉल करो|कॉल कीजिए|फोन करो|அழையுங்கள்');
const CONCESSION = rx(
  "discounts?|refunds?|cash ?back|coupons?|\\d+ ?(?:%|percent)(?: off)?|free (?:delivery|shipping|gift)|for free|muft|compensation|kam karo|price kam",
  'छूट|डिस्काउंट|रिफंड|कूपन|मुफ्त|कैशबैक|தள்ளுபடி|சலுகை|இலவச|ரீஃபண்ட்|டிஸ்கவுண்ட்');
const NOT_ORDERED = rx(
  "(?:never|not|didn'?t|did not|haven'?t|have not) (?:placed? |made? )?(?:an? |any |this |the )?order(?:ed)?|order (?:hi )?(?:nahi|nahin|nhi) (?:kiya|ki|kia)|not my order|(?:not|isn't) mine|mangwa?ya (?:hi )?(?:nahi|nahin|nhi)|(?:nahi|nahin|nhi) mangwa?ya|order panna(?:la|vill?ai|lai)",
  'ऑर्डर (?:ही )?नहीं|ऑर्डर मैंने नहीं|नहीं मंगवाया|ஆர்டர் செய்யவில்லை|ஆர்டர் பண்ணல');
const CANCEL = rx(
  "cancel\\w*|return (?:it|this|the|kar\\w*)|send (?:it )?back|take (?:it )?back|wapas|vapas|waapas|radd",
  'रद्द|कैंसल|कैंसिल|वापस|ரத்து|கேன்சல்|திருப்பி');
const DONT_WANT = rx(
  "(?:don'?t|do not|no longer) (?:want|need)(?: it| this)?|not interested|(?:nahi|nahin|nhi) chah?iye|chah?iye (?:nahi|nahin|nhi)|vendam|venam",
  'नहीं चाहिए|வேண்டாம்');
const KEEP = rx(
  "(?:don'?t|do not|never) (?:cancel|return|send it back)|(?:cancel|return|wapas) (?:mat|nahi|nahin|nhi)(?: kar\\w*)?",
  '(?:रद्द|कैंसल|कैंसिल|वापस) (?:मत|नहीं)|ரத்து செய்ய ?(?:வேண்டாம்|ாதீர்)|ரத்து செய்யாதீர்');
const PREPAID = rx(
  "upi|qr(?: code)?|g ?pay|google pay|phone ?pe|paytm|prepaid|(?:payment|pay) link|online|net ?banking|(?:by|with|via) card|link (?:bhej|send)\\w*",
  'ऑनलाइन|यूपीआई|भुगतान|पेमेंट लिंक|ஆன்லைன|யுபிஐ|பேமெண்ட்|जीपे|गूगल पे|फोनपे|पेटीएम|ஜிபே|கூகுள் பே|போன்பே');
const ALREADY_PAID = rx("already paid|paid already|payment (?:is )?(?:done|ho gaya|kar diya)|(?:pay|paid) kar diya", 'भुगतान कर दिया|பணம் கட்டிவிட்டேன்');
const NOT_PREPAID = rx(
  "(?:can'?t|cannot|don'?t|do not|won'?t|not) (?:want to )?(?:pay )?(?:by )?(?:online|upi)|(?:online|upi) (?:nahi|nahin|nhi)|(?:pay|give) (?:in |by )?cash|cash (?:only|ready|de dunga|de denge)",
  'ऑनलाइन नहीं|ஆன்லைன் வேண்டாம்');
const OFF_TOPIC = rx(
  "match|cricket|score|movie|film|weather|mausam|joke|recommend\\w*|suggest a|accha phone|election|ipl|song|news",
  'मैच|क्रिकेट|मौसम|फिल्म|चुटकुला|மேட்ச்|கிரிக்கெட்|வானிலை|படம்');
const ASK_INFO = rx(
  "how much|kitn[aei]|what (?:item|product|order|parcel)|which (?:item|product|order|parcel|one)|what is (?:this|it)|who (?:are|is)|kaun ?sa|kaun ho|konsa|kya order|evvalavu|enna order",
  'कितन|कौन सा|कौन हो|क्या ऑर्डर|எவ்வளவு|எந்த ஆர்டர்|என்ன ஆர்டர்|யார் நீங்க');
const YES = rx(
  "yes+|yeah|yep|yup|ya|y|ok|okay|okey|correct|right|sure|confirm(?:ed)?|perfect|fine|ha+n?|hn|haa?n ?ji|ji|theek|thik|sahi|bilkul|done|aa?ma+m?|sari|seri",
  'हाँ|हां|जी(?![\u0900-\u097f])|ठीक|सही|बिल्कुल|ஆம்|ஆமா|சரி|👍|👌|✅');
const NO = rx(
  "no|nope|nah|not|wrong|incorrect|nahi|nahin|nhi|galat|mat|illai|illa|thappu",
  'नहीं|गलत|மறுக்|இல்லை|வேண்டாம்|தவறு|சரியில்ல|சரி இல்ல|👎|❌');
const HINGLISH = rx(
  "kl|subh|hai|hain|hoon|hu|kya|kyun?|nahi|nahin|nhi|haa?n|kal|parso|parson|aaj|subah|shaam|sham|dopahar|bhej|bhejo|karo|kar|do|mera|mujhe|main|maine|ghar|galat|sahi|theek|thik|chah?iye|aa ?jao|bhaiya|ke|ka|ki|ko|pe|mein|tha|wapas|beka+r|paga+l|mat|tum|aap|baje|paas|raha|rahi|abhi|bilkul|accha|batao|kaun|bandh?|lunga",
);
const TANGLISH = rx('naalai\\w*|nalaiku|naalaiku|vendam|venum|vaanga|illai|aama|seri|anuppunga|kaalai|maalai|panna\\w*|enna');
// Enough on their own to call a short message English ("tmrw evng pls").
const ENGLISH_SHORT = rx('tomorrow|tmrw|today|tonight|morning|mrng|afternoon|evening|evng|eve|please|pls|deliver|return|(?:mon|tues|wednes|thurs|fri|satur)day');
// "do" and "main" are also English words, so they do not count on their own.
const ENGLISH_TOO = new Set(['do', 'main', 'ha', 'hu', 'ka', 'ki', 'ko', 'pe', 'mat', 'kar']);
const ADDRESS_WORDS = /(?<![a-z])(?:flat|house|plot|h\.? ?no|door|floor|block|apartments?|road|street|nagar|sector|lane|cross|colony|extension|stage|salai|gali|makan|society|tower|marg|enclave|layout|phase|heights|residency|villas?|chowk|bagh|vihar|puram|ghar no)(?![a-z])|मकान|गली|नगर|सेक्टर|फ्लैट|தெரு|நகர்|வீடு|சாலை/i;
const ADDRESS_WRONG = rx(
  "(?:address|pin ?code|pata|house (?:no|number)) (?:is |was |hi )?(?:wrong|incorrect|galat|missing|incomplete|changed?|different)|(?:wrong|change|update|new|correct) (?:the |my )?(?:address|pin ?code)|number missing",
  'पता गलत|पता बदल|पिनकोड गलत|முகவரி தவறு|முகவரி மாற்ற|முகவரியை மாற்ற');

export function detectLang(text: string): Lang | null {
  if (/[\u0b80-\u0bff]/.test(text)) return 'ta';
  if (/[\u0900-\u097f]/.test(text)) return 'hi';
  const t = norm(text);
  if (hit(t, TANGLISH)) return 'ta';
  const words = t.match(HINGLISH) ?? [];
  if (words.some((w) => !ENGLISH_TOO.has(w)) || words.length >= 2) return 'hinglish';
  const latin = (t.match(/[a-z']+/g) ?? []).filter((w) => !/^(stop|ok|okay|upi|cancel|pincode|pin|landmark)$/.test(w));
  // Address fragments are written in Latin script by everyone: weak evidence.
  return latin.length >= 2 && hit(t, rx("i|my|the|is|it|you|your|please|yes|want|what|can|me|not|don't|to|on|and|sorry|this")) ? 'en'
    : /^(yes|yeah|no|sure|correct|thanks?)\b/.test(t) || hit(t, ENGLISH_SHORT) ? 'en' : null;
}

// ---- when ---------------------------------------------------------------
const NEG = '(?:nahi|nahin|nhi|mat|नहीं|मत|வேண்டாம்|இல்லை)(?![a-z])';
const DAY_WORDS: [RegExp, number][] = [
  [rx('day after tomorrow|day after|parson?|prso|overmorrow|naalai ?marunaa?l|naalanniki', 'परसों|நாளை ?மறுநாள்|நாளை மறுதினம்|நாளன்னைக்கு'), 2],
  [rx('tomorrow|tommorow|tomorow|tmrw|tmr|tmw|kal|kl|naalaikk?u|nalaikk?u|naalai|nalai', 'कल|நாளை'), 1],
  [rx('today|tonight|aaj|inniki|innikk?u|indru', 'आज|இன்று|இன்னைக்கு|இன்றைக்கு'), 0],
];
const WEEKDAYS: RegExp[] = [
  rx('sunday|sun|ravivaa?r|itwaa?r', 'रविवार|इतवार|ஞாயிறு|ஞாயிற்று'),
  rx('monday|mon|somvaa?r', 'सोमवार|திங்கள்|திங்கட்'),
  rx('tuesday|tues?|mangalvaa?r', 'मंगलवार|செவ்வாய்'),
  rx('wednesday|wed|budhvaa?r', 'बुधवार|புதன்'),
  rx('thursday|thurs?|guruvaa?r', 'गुरुवार|வியாழ'),
  rx('friday|fri|shukravaa?r', 'शुक्रवार|வெள்ளி'),
  rx('saturday|sat|shanivaa?r', 'शनिवार|சனி'),
];
const SLOT_WORDS: [RegExp, Slot][] = [
  [rx('morning|mornin|mrng|mng|subah|subha|subh|sbh|savere|kaalai|kalai', 'सुबह|सवेरे|காலை'), 'morning'],
  [rx('afternoon|aftrnoon|aftn|noon|lunch|dopahar|dopeher|dopahr|madhiyam|mathiyam', 'दोपहर|மதிய|பிற்பகல்'), 'afternoon'],
  [rx('evening|evening?s|evng|evn|evenin|eve|night|tonight|shaam|sham|shm|raat|maalai|malai|saaya\\w*|sayang\\w*', 'शाम|रात|மாலை|இரவு|சாயங்கால|சாயந்திர|சாயந்தர'), 'evening'],
];
const UNAVAILABLE = rx(
  "not (?:be )?(?:at )?(?:home|available|there|in town)|won'?t be|busy|travell?ing|out of (?:station|town)|not (?:possible|ok)|can'?t|(?:don'?t|do not) (?:come|want|deliver|need)|nahi (?:hoon|hu|rahunga|rahungi|chahiye|aana|ho)|bahar",
  'नहीं (?:हूँ|हूं|रहूँगा|रहूंगा|रहूँगी|चाहिए|आना)|बाहर|வீட்டில் இல்லை|இருக்க மாட்டேன்');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function explicitDate(t: string, today: string): { date: string; at: number } | null {
  const year = Number(today.slice(0, 4));
  let m = /(?<!\d)(\d{1,2})(?:st|nd|rd|th)?(?: of)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/.exec(t);
  let day: number, month: number;
  if (m) { day = +m[1]; month = MONTHS.indexOf(m[2]) + 1; }
  else if ((m = /(?<![a-z])(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})(?!\d)/.exec(t))) { day = +m[2]; month = MONTHS.indexOf(m[1]) + 1; }
  else if ((m = /(?<!\d)(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?(?!\d)/.exec(t))) { day = +m[1]; month = +m[2]; }
  else if ((m = new RegExp(norm('(?<!\\d)(\\d{1,2}) ?(?:tarikh|तारीख|ஆம் தேதி|தேதி)')).exec(t)) || (m = /(?<!\d)(\d{1,2})(?:st|nd|rd|th)(?! ?(?:cross|floor|street|main|stage|lane|block|phase|road|time|attempt))(?![a-z])/.exec(t))) {
    day = +m[1]; month = +today.slice(5, 7);
    if (day < +today.slice(8, 10)) month = (month % 12) + 1;
  } else return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = (y: number) => `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  // "2 Jan" said in December means next year.
  const date = iso(year) < addDays(today, -60) ? iso(year + 1) : iso(year);
  return Number.isNaN(Date.parse(date)) ? null : { date, at: m.index };
}

/** "5 pm", "10 baje", "after 5", "between 2 and 4 pm" (the start counts). Returns 0-23. */
function parseHour(clause: string): number | null {
  const unit = norm("(am|pm|a\\.m|p\\.m|baje|बजे|மணி|o'?clock)");
  const m = new RegExp(`(?<!\\d)(\\d{1,2})(?:[:.]\\d{2})?(?: ?(?:-|to|and|se) ?(\\d{1,2})(?:[:.]\\d{2})?)? ?${unit}`).exec(clause)
    ?? /(?<![a-z])(?:after|by|around|before|between|post) (\d{1,2})(?! ?(?:\d|days?|st|nd|rd|th))/.exec(clause);
  if (!m) return null;
  let h = +m[1];
  const end = m[2] ? +m[2] : h;
  const half = m[3]?.[0];
  if (half === 'p') { if (h < 12 && h <= end) h += 12; } // "10 to 1 pm" starts in the morning
  else if (half !== 'a' && h < 7) h += 12;
  return h < 24 ? h : null;
}

/** Finds the last day and slot the customer asked for, ignoring ones they ruled out. */
function parseWhen(raw: string, today: string): { date: string | null; slot: Slot | null; unavailable: boolean } {
  const t = raw.replace(/good (?:morning|afternoon|evening|night)/g, ' ');
  let date: string | null = null, slot: Slot | null = null, ruledOut = false;
  const isNegated = (c: string, start: number, end: number) =>
    /(?:not|except)(?: on| in the| the)? $/.test(c.slice(0, start)) || new RegExp(`^ (?:ko |को )?${norm(NEG)}`).test(c.slice(end));

  for (const clause of t.split(/[,;.!?।\n]|(?<![a-z])(?:but|par|lekin|so|toh)(?![a-z])|लेकिन/)) {
    const days: { at: number; date: string }[] = [];
    let rest = clause;
    const collect = (r: RegExp, value: string) => {
      for (const m of [...rest.matchAll(r)]) {
        if (isNegated(rest, m.index, m.index + m[0].length)) ruledOut = true;
        else days.push({ at: m.index, date: value });
        rest = rest.slice(0, m.index) + '_'.repeat(m[0].length) + rest.slice(m.index + m[0].length);
      }
    };
    const exact = explicitDate(clause, today);
    if (exact) days.push(exact);
    const inDays = new RegExp(norm('(?:in|after) (\\d) days?|(\\d) (?:din|दिन) (?:baad|बाद)|(\\d) நாள')).exec(clause);
    if (inDays) days.push({ at: inDays.index, date: addDays(today, +(inDays[1] ?? inDays[2] ?? inDays[3])) });
    for (const [r, n] of DAY_WORDS) collect(r, addDays(today, n));
    WEEKDAYS.forEach((r, i) => collect(r, addDays(today, (i - weekday(today) + 7) % 7)));

    days.sort((a, b) => a.at - b.at);
    if (days.length === 1 && hit(clause, UNAVAILABLE)) ruledOut = true;
    else if (days.length) date = days.at(-1)!.date;

    const slots: { at: number; slot: Slot }[] = [];
    for (const [r, s] of SLOT_WORDS) {
      for (const m of clause.matchAll(r)) if (!isNegated(clause, m.index, m.index + m[0].length)) slots.push({ at: m.index, slot: s });
    }
    slots.sort((a, b) => a.at - b.at);
    if (slots.length) slot = slots.at(-1)!.slot;
    else {
      const hour = parseHour(clause);
      if (hour !== null) slot = hour < 12 ? 'morning' : hour < 16 ? 'afternoon' : 'evening'; else if (hit(clause, rx('any ?time|kabhi bhi|whole day|all day', 'कभी भी|எப்போது வேண்டுமானாலும்'))) slot = 'morning';
    }
  }
  return { date, slot, unavailable: ruledOut && !date };
}

// ---- where --------------------------------------------------------------
const clean = (s: string) => s.replace(/^[\s,:.\-–]+|[\s,:.\-–।]+$/g, '').replace(/\s+/g, ' ');
// Chatter that customers put in front of the address itself.
const LEAD_IN = /^(?:.*?(?:should be|hona chahiye) )?(?:(?:no(?=\s*,)|nahi(?=\s*,)|sorry|it is|it's|its|my|mera|meri|the|full|new|correct|sahi|address|pata|पता|मेरा|सही|முகவரி|என்|is|hai|है)(?![\p{L}\p{M}])[\s:,\-]*)*/iu;

/** "kal shaam ko aana" is a time; "2nd Cross" and "Sunday Bazaar Road" are not. */
function isTimePhrase(part: string): boolean {
  if (ADDRESS_WORDS.test(part)) return false;
  const p = norm(part);
  return DAY_WORDS.some(([r]) => hit(p, r)) || SLOT_WORDS.some(([r]) => hit(p, r)) || WEEKDAYS.some((r) => hit(p, r));
}

export function parseAddress(text: string): { address: AddressDraft; badPincode: string | null; rest: string } {
  const address: AddressDraft = {};
  let badPincode: string | null = null;
  let t = text.replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 0x966)).replace(/[௦-௯]/g, (c) => String(c.charCodeAt(0) - 0xbe6));

  const PIN = '(?:pin ?code|pin|पिन ?कोड|पिन|பின் ?கோடு)?\\s*(?:is|hai|है|:|-)?\\s*';
  const pins = [...t.matchAll(new RegExp(`${PIN}(?<!\\d)([1-9]\\d{2} ?\\d{3})(?!\\d)`, 'gi'))];
  if (pins.length) {
    address.pincode = pins.at(-1)![1].replace(' ', '');
    for (const p of pins) t = t.replace(p[0], ' ');
  } else {
    // A number given as a pincode, or a lone 4-5/7-8 digit number, is a mistyped pincode.
    const bad = /(?:pin ?code|pin|पिन ?कोड|पिन|பின் ?கோடு)\s*(?:is|hai|है|:|-)?\s*(\d{1,9})(?!\d)/i.exec(t) ?? /(?<![\d-])(\d{4,5}|\d{7,8})(?!\d)/.exec(t);
    if (bad) { badPincode = bad[1]; t = t.replace(bad[0], ' '); }
  }

  const NEAR_AFTER = '\\s*(?:ke (?:paas|pas|saamne|samne|peeche|piche)|के (?:पास|सामने|पीछे)|அருகில்|பக்கத்தில்|எதிரில்)';
  const lm = new RegExp(`([^,.।]+?)${NEAR_AFTER}`, 'i').exec(t)
    ?? /(?:landmark(?: is| hai)?|लैंडमार्क|near(?: to)?|opposite|opp\.?|behind|next to|beside)\s*:?\s*([^,.।]+)/i.exec(t);
  const noLandmark = /(?<![a-z])no landmark(?: near ?by)?|landmark (?:nahi|nahin|nhi)(?: hai)?/i.exec(t);
  if (noLandmark) { address.landmark = ''; t = t.replace(noLandmark[0], ' '); }
  else if (lm) { address.landmark = clean(lm[1]); t = t.replace(lm[0], ' '); }

  // Next to a pincode, "B-404, Wakad" is an address even without a word like "road".
  const isAddress = (s: string) => /\d/.test(s) && (ADDRESS_WORDS.test(s)
    || (address.pincode !== undefined && /\p{L}{3}/u.test(s) && !isTimePhrase(s) && parseHour(norm(s)) === null));
  const looksLikeAddress = isAddress(t);
  if (looksLikeAddress) {
    // Keep only comma parts of address-like sentences; drop chatter ("hai", "kal shaam ko aana").
    address.line1 = t.split(/[.।!?\n](?=\s|$)/)
      .filter(isAddress)
      .flatMap((sentence) => clean(sentence).replace(LEAD_IN, '').split(','))
      .map(clean)
      .filter((part) => part && !/\d{10}|^(?:please )?call /i.test(part) && !/^(?:hai|है|and|aur|और)(?:\s|$)/i.test(part) && !isTimePhrase(part))
      .join(', ');
    if (address.line1) for (const part of address.line1.split(', ')) t = t.replace(part, ' ');
    else delete address.line1;
  }
  return { address, badPincode, rest: t };
}

// ---- all together -------------------------------------------------------
export function understand(text: string, today: string): Understanding {
  const t = norm(text);
  const { address, badPincode, rest } = parseAddress(text);
  // Do not read "Friday Market" or "Sham Nagar" inside an address as a time.
  const when = parseWhen(norm(address.line1 || address.landmark ? rest : text), today);
  const keep = hit(t, KEEP);
  const bare = t.replace(/[^\p{L}\p{M}\s]/gu, ' ').replace(/(?<![a-z])(?:please|pls|plz|sir|bhai|now|it)(?![a-z])/g, ' ').trim();
  const stopWhole = bare.replace(STOP_WHOLE, '').trim() === '' && bare !== '';
  const notOrdered = hit(t, NOT_ORDERED);
  const cancel = hit(t, CANCEL);
  const dontWant = hit(t, DONT_WANT) && !when.date && !when.unavailable;
  const no = hit(t.replace(/no (?:problem|issues?|worries)/g, ' '), NO);
  return {
    lang: detectLang(text),
    stop: stopWhole || hit(t, STOP_PHRASE),
    abuse: hit(t, ABUSE),
    human: hit(t, HUMAN) || hit(t, ALREADY_PAID) || (hit(t, CALL_ME) && !when.date && !when.slot && Object.keys(address).length === 0),
    concession: hit(t, CONCESSION),
    rto: !keep && (notOrdered || cancel || dontWant),
    notOrdered,
    prepaid: hit(t, PREPAID) && !hit(t, NOT_PREPAID),
    offTopic: hit(t, OFF_TOPIC),
    askInfo: hit(t, ASK_INFO),
    // "Great" alone is a yes; "recommend a good phone" is not.
    yes: (hit(t, YES) || /^(?:k|great|good|cool)$/.test(bare)) && !no,
    no,
    bareNo: no && bare.split(/\s+/).length <= 3,
    ...when,
    address,
    badPincode,
    addressWrong: hit(t, ADDRESS_WRONG),
  };
}
