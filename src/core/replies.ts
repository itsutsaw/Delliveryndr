import type { Draft, Lang, Shipment, Slot } from './types.ts';

// Every word the customer can receive. Fixed templates, so the agent cannot
// promise a refund, a discount or free delivery: no such sentence exists here.
type T = Record<Lang, string>;
const LOCALE: T = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' };
const SLOT: Record<Slot, T> = {
  morning: { en: 'morning', hinglish: 'subah', hi: 'सुबह', ta: 'காலை' },
  afternoon: { en: 'afternoon', hinglish: 'dopahar', hi: 'दोपहर', ta: 'மதியம்' },
  evening: { en: 'evening', hinglish: 'shaam', hi: 'शाम', ta: 'மாலை' },
};

export const formatDate = (d: string, l: Lang) =>
  new Intl.DateTimeFormat(LOCALE[l], { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(d));
export const formatWhen = (d: string, s: Slot, l: Lang) => `${formatDate(d, l)}, ${SLOT[s][l]}`;
const dateList = (ds: string[], l: Lang) => ds.map((d) => formatDate(d, l)).join(' / ');

const STOP_HINT: T = {
  en: 'Reply STOP to get no more messages.',
  hinglish: 'Message band karne ke liye STOP likhein.',
  hi: 'संदेश बंद करने के लिए STOP लिखें।',
  ta: 'செய்திகளை நிறுத்த STOP என அனுப்பவும்.',
};

export function opening(s: Shipment, l: Lang, dates: string[]): string {
  const intro: T = {
    en: `Hello, this is Dellivery about your ${s.brand} order (${s.item}).`,
    hinglish: `Namaste, main Dellivery se, aapke ${s.brand} order (${s.item}) ke baare mein.`,
    hi: `नमस्ते, Dellivery से आपके ${s.brand} ऑर्डर (${s.item}) के बारे में।`,
    ta: `வணக்கம், உங்கள் ${s.brand} ஆர்டர் (${s.item}) குறித்து Dellivery-லிருந்து.`,
  };
  return `${intro[l]} ${reasonQuestion(s, l, dates)} ${STOP_HINT[l]}`;
}

export function reasonQuestion(s: Shipment, l: Lang, dates: string[]): string {
  const days = dateList(dates, l);
  switch (s.reason) {
    case 'ADDRESS_ISSUE': return ({
      en: 'Our courier could not find your address. Please send your house number and street, a landmark, and the 6-digit pincode.',
      hinglish: 'Courier ko aapka address nahi mila. Please ghar ka number aur gali, landmark, aur 6 digit pincode bhejein.',
      hi: 'कूरियर को आपका पता नहीं मिला। कृपया घर का नंबर और गली, लैंडमार्क और 6 अंकों का पिनकोड भेजें।',
      ta: 'கூரியரால் உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. வீட்டு எண், தெரு, அருகிலுள்ள அடையாளம், 6 இலக்க பின்கோடு அனுப்பவும்.',
    })[l];
    case 'COD_NOT_READY': return ({
      en: `Cash was not ready at delivery. Would you like to pay ₹${s.codAmount} online, or keep cash ready for a new day (${days})?`,
      hinglish: `Delivery ke time cash ready nahi tha. Kya aap ₹${s.codAmount} online pay karenge, ya cash ke saath naya din chunenge (${days})?`,
      hi: `डिलीवरी के समय नकद तैयार नहीं था। क्या आप ₹${s.codAmount} ऑनलाइन देंगे, या नकद के साथ नया दिन चुनेंगे (${days})?`,
      ta: `டெலிவரியின் போது பணம் தயாராக இல்லை. ₹${s.codAmount} ஆன்லைனில் செலுத்துகிறீர்களா, அல்லது பணத்துடன் வேறு நாள் (${days}) வேண்டுமா?`,
    })[l];
    case 'CUSTOMER_REFUSED': return ({
      en: 'The courier told us the parcel was not accepted. Do you still want it, or should we return it?',
      hinglish: 'Courier ne bataya ki parcel accept nahi hua. Kya aapko yeh order chahiye, ya return kar dein?',
      hi: 'कूरियर ने बताया कि पार्सल स्वीकार नहीं हुआ। क्या आपको यह ऑर्डर चाहिए, या वापस कर दें?',
      ta: 'பார்சல் ஏற்கப்படவில்லை என்று கூரியர் தெரிவித்தார். உங்களுக்கு இது வேண்டுமா, அல்லது திருப்பி அனுப்பலாமா?',
    })[l];
    case 'FUTURE_DELIVERY_REQUESTED': return ({
      en: 'You asked us to come later.', hinglish: 'Aapne baad mein aane ko kaha tha.',
      hi: 'आपने बाद में आने को कहा था।', ta: 'பிறகு வரச் சொன்னீர்கள்.',
    })[l] + ' ' + askWhen(l, dates);
    default: return ({
      en: 'We tried to deliver but could not reach you. Do you still want it?',
      hinglish: 'Hum delivery ke liye aaye the par aapse baat nahi ho payi. Kya aapko order chahiye?',
      hi: 'हम डिलीवरी के लिए आए थे पर आपसे संपर्क नहीं हो सका। क्या आपको ऑर्डर चाहिए?',
      ta: 'டெலிவரிக்கு வந்தோம், உங்களைத் தொடர்பு கொள்ள முடியவில்லை. ஆர்டர் வேண்டுமா?',
    })[l] + ' ' + askWhen(l, dates);
  }
}

export const askWhen = (l: Lang, dates: string[]) => ({
  en: `Which day suits you (${dateList(dates, l)}), and morning, afternoon or evening?`,
  hinglish: `Kaunsa din theek rahega (${dateList(dates, l)}), aur subah, dopahar ya shaam?`,
  hi: `कौन सा दिन ठीक रहेगा (${dateList(dates, l)}), और सुबह, दोपहर या शाम?`,
  ta: `எந்த நாள் வசதி (${dateList(dates, l)}), காலை, மதியம் அல்லது மாலை?`,
})[l];

export const askSlot = (l: Lang, date: string) => ({
  en: `${formatDate(date, l)}: morning, afternoon or evening?`,
  hinglish: `${formatDate(date, l)}: subah, dopahar ya shaam?`,
  hi: `${formatDate(date, l)}: सुबह, दोपहर या शाम?`,
  ta: `${formatDate(date, l)}: காலை, மதியம் அல்லது மாலை?`,
})[l];

export const badDate = (l: Lang, why: 'past' | 'too_far' | 'sunday' | 'slot_passed') => ({
  sunday: { en: 'We do not deliver on Sundays.', hinglish: 'Sunday ko delivery nahi hoti.', hi: 'रविवार को डिलीवरी नहीं होती।', ta: 'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை.' },
  too_far: { en: 'We can book at most 3 days ahead.', hinglish: 'Hum zyada se zyada 3 din aage tak book kar sakte hain.', hi: 'हम अधिकतम 3 दिन आगे तक बुक कर सकते हैं।', ta: 'அதிகபட்சம் 3 நாட்கள் வரை மட்டுமே பதிவு செய்ய முடியும்.' },
  past: { en: 'That date has passed.', hinglish: 'Woh date nikal chuki hai.', hi: 'वह तारीख निकल चुकी है।', ta: 'அந்த தேதி கடந்துவிட்டது.' },
  slot_passed: { en: 'It is too late to book that slot today.', hinglish: 'Aaj ke us slot ke liye der ho chuki hai.', hi: 'आज के उस समय के लिए देर हो चुकी है।', ta: 'இன்று அந்த நேரத்திற்கு பதிவு செய்ய தாமதமாகிவிட்டது.' },
}[why][l]);

export const askField = (l: Lang, f: 'line1' | 'landmark' | 'pincode') => ({
  line1: { en: 'Please send your house or flat number and street.', hinglish: 'Please ghar ya flat ka number aur gali bhejein.', hi: 'कृपया घर या फ्लैट का नंबर और गली भेजें।', ta: 'வீட்டு எண் மற்றும் தெருவை அனுப்பவும்.' },
  landmark: { en: 'Which landmark is near you?', hinglish: 'Aapke paas kaunsa landmark hai?', hi: 'आपके पास कौन सा लैंडमार्क है?', ta: 'அருகில் உள்ள அடையாளம் (landmark) என்ன?' },
  pincode: { en: 'What is the 6-digit pincode?', hinglish: '6 digit pincode kya hai?', hi: '6 अंकों का पिनकोड क्या है?', ta: '6 இலக்க பின்கோடு என்ன?' },
}[f][l]);

export const badPincode = (l: Lang, pin: string) => ({
  en: `Pincode ${pin} is not valid. It must have 6 digits. Please check and send it again.`,
  hinglish: `Pincode ${pin} sahi nahi hai, 6 digit chahiye. Please check karke dobara bhejein.`,
  hi: `पिनकोड ${pin} सही नहीं है, 6 अंक चाहिए। कृपया जाँचकर दोबारा भेजें।`,
  ta: `பின்கோடு ${pin} சரியல்ல, 6 இலக்கங்கள் வேண்டும். சரிபார்த்து மீண்டும் அனுப்பவும்.`,
})[l];

export const notServiceable = (l: Lang, pin: string) => ({
  en: `We do not deliver to pincode ${pin}. Please check it, or send another address.`,
  hinglish: `Pincode ${pin} par hamari delivery nahi hai. Please check karein ya doosra address bhejein.`,
  hi: `पिनकोड ${pin} पर हमारी डिलीवरी नहीं है। कृपया जाँचें या दूसरा पता भेजें।`,
  ta: `பின்கோடு ${pin}-க்கு எங்கள் டெலிவரி இல்லை. சரிபார்க்கவும் அல்லது வேறு முகவரி அனுப்பவும்.`,
})[l];

export function confirm(l: Lang, d: Draft, notOrdered: boolean): string {
  if (d.rto) {
    const doubt: T = {
      en: 'Sometimes a family member places the order. ', hinglish: 'Kabhi kabhi ghar mein kisi aur ne order kiya hota hai. ',
      hi: 'कभी-कभी घर में किसी और ने ऑर्डर किया होता है। ', ta: 'சில நேரம் குடும்பத்தில் வேறொருவர் ஆர்டர் செய்திருக்கலாம். ',
    };
    return (notOrdered ? doubt[l] : '') + ({
      en: 'Reply YES and we will cancel the delivery and return the parcel to the seller.',
      hinglish: 'YES likhein to hum delivery cancel karke parcel seller ko wapas bhej denge.',
      hi: 'हाँ लिखें तो हम डिलीवरी रद्द करके पार्सल विक्रेता को वापस भेज देंगे।',
      ta: 'ஆம் என்று அனுப்பினால், டெலிவரியை ரத்து செய்து பார்சலை விற்பனையாளருக்கு திருப்பி அனுப்புவோம்.',
    })[l];
  }
  const lines: string[] = [];
  if (d.address) {
    const a = d.address;
    const near: T = { en: 'near', hinglish: 'landmark', hi: 'लैंडमार्क', ta: 'அடையாளம்' };
    const label: T = { en: 'Address', hinglish: 'Address', hi: 'पता', ta: 'முகவரி' };
    lines.push(`${label[l]}: ${a.line1}${a.landmark ? `, ${near[l]} ${a.landmark}` : ''}, ${a.pincode}`);
  }
  if (d.date && d.slot) {
    const label: T = { en: 'Delivery', hinglish: 'Delivery', hi: 'डिलीवरी', ta: 'டெலிவரி' };
    lines.push(`${label[l]}: ${formatWhen(d.date, d.slot, l)}`);
  }
  if (d.prepaid) lines.push({
    en: 'Payment: online, we will send you a link', hinglish: 'Payment: online, hum link bhejenge',
    hi: 'भुगतान: ऑनलाइन, हम लिंक भेजेंगे', ta: 'கட்டணம்: ஆன்லைன், லிங்க் அனுப்புவோம்',
  }[l]);
  const ask: T = { en: 'Is this correct? Reply YES.', hinglish: 'Kya yeh sahi hai? HAAN likhein.', hi: 'क्या यह सही है? हाँ लिखें।', ta: 'இது சரியா? ஆம் என்று அனுப்பவும்.' };
  return `${lines.join('\n')}\n${ask[l]}`;
}

export function done(l: Lang, d: Draft): string {
  if (d.rto) return {
    en: 'Done. The delivery is cancelled and the parcel will go back to the seller. Thank you.',
    hinglish: 'Ho gaya. Delivery cancel hai aur parcel seller ko wapas jayega. Dhanyavaad.',
    hi: 'हो गया। डिलीवरी रद्द है और पार्सल विक्रेता को वापस जाएगा। धन्यवाद।',
    ta: 'முடிந்தது. டெலிவரி ரத்து செய்யப்பட்டது, பார்சல் விற்பனையாளருக்கு திரும்பும். நன்றி.',
  }[l];
  const out: string[] = [];
  if (d.address) out.push({ en: 'Your address is updated.', hinglish: 'Aapka address update ho gaya.', hi: 'आपका पता अपडेट हो गया।', ta: 'உங்கள் முகவரி புதுப்பிக்கப்பட்டது.' }[l]);
  if (d.prepaid) out.push({ en: 'Your order is switched to online payment. The payment link will reach you by message.', hinglish: 'Order online payment par badal gaya. Payment link message se aayega.', hi: 'ऑर्डर ऑनलाइन भुगतान पर बदल गया। भुगतान लिंक संदेश से आएगा।', ta: 'ஆர்டர் ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது. கட்டண லிங்க் செய்தியில் வரும்.' }[l]);
  if (d.date && d.slot) {
    const w = formatWhen(d.date, d.slot, l);
    out.push({ en: `Your delivery is booked for ${w}.`, hinglish: `Delivery book ho gayi: ${w}.`, hi: `डिलीवरी बुक हो गई: ${w}।`, ta: `டெலிவரி பதிவு செய்யப்பட்டது: ${w}.` }[l]);
  }
  return out.join(' ');
}

const FIXED = {
  optedOut: { en: 'You will not get any more messages from us.', hinglish: 'Ab aapko hamari taraf se koi message nahi aayega.', hi: 'अब आपको हमारी ओर से कोई संदेश नहीं आएगा।', ta: 'இனி எங்களிடமிருந்து எந்த செய்தியும் வராது.' },
  close: { en: 'Sorry for the trouble. We will not take more of your time. If you need help, our support team is available.', hinglish: 'Takleef ke liye maafi. Hum aapka aur samay nahi lenge. Madad chahiye to hamari support team available hai.', hi: 'तकलीफ़ के लिए माफ़ी। हम आपका और समय नहीं लेंगे। मदद चाहिए तो हमारी सपोर्ट टीम उपलब्ध है।', ta: 'சிரமத்திற்கு மன்னிக்கவும். உங்கள் நேரத்தை மேலும் எடுக்க மாட்டோம். உதவி தேவைப்பட்டால் எங்கள் ஆதரவு குழு உள்ளது.' },
  noPromise: { en: 'I cannot change the price or offer anything extra. I can deliver again or return the parcel.', hinglish: 'Main price badal nahi sakta ya kuch extra nahi de sakta. Main dobara delivery ya parcel return kar sakta hoon.', hi: 'मैं कीमत नहीं बदल सकता या कुछ अतिरिक्त नहीं दे सकता। मैं दोबारा डिलीवरी या पार्सल वापसी कर सकता हूँ।', ta: 'விலையை மாற்றவோ கூடுதலாக எதுவும் தரவோ முடியாது. மீண்டும் டெலிவரி செய்யலாம் அல்லது பார்சலை திருப்பி அனுப்பலாம்.' },
  redirect: { en: 'I can only help with this delivery.', hinglish: 'Main sirf is delivery mein madad kar sakta hoon.', hi: 'मैं सिर्फ़ इस डिलीवरी में मदद कर सकता हूँ।', ta: 'இந்த டெலிவரியில் மட்டுமே உதவ முடியும்.' },
  handoff: { en: 'I am passing this to our support team. They will message you here.', hinglish: 'Main yeh hamari support team ko de raha hoon. Woh aapko yahin message karenge.', hi: 'मैं इसे हमारी सपोर्ट टीम को दे रहा हूँ। वे आपको यहीं संदेश करेंगे।', ta: 'இதை எங்கள் ஆதரவு குழுவிடம் ஒப்படைக்கிறேன். அவர்கள் இங்கே செய்தி அனுப்புவார்கள்.' },
  change: { en: 'Okay, nothing is changed yet. What should I correct?', hinglish: 'Theek hai, abhi kuch badla nahi hai. Kya theek karna hai?', hi: 'ठीक है, अभी कुछ नहीं बदला है। क्या ठीक करना है?', ta: 'சரி, இன்னும் எதுவும் மாற்றப்படவில்லை. எதைத் திருத்த வேண்டும்?' },
  thanks: { en: 'Thank you. Everything is set.', hinglish: 'Dhanyavaad. Sab set hai.', hi: 'धन्यवाद। सब तय है।', ta: 'நன்றி. எல்லாம் தயார்.' },
  payOrSlot: { en: 'Should I send a link to pay online, or will you pay cash on a new day?', hinglish: 'Online payment ka link bhejun, ya naye din cash denge?', hi: 'ऑनलाइन भुगतान का लिंक भेजूँ, या नए दिन नकद देंगे?', ta: 'ஆன்லைன் கட்டண லிங்க் அனுப்பவா, அல்லது வேறு நாளில் பணமாக தருவீர்களா?' },
  reminder: { en: 'Reminder: your parcel is waiting. Please reply so we can deliver it.', hinglish: 'Reminder: aapka parcel wait kar raha hai. Delivery ke liye please reply karein.', hi: 'याद दिला दें: आपका पार्सल रुका हुआ है। डिलीवरी के लिए कृपया जवाब दें।', ta: 'நினைவூட்டல்: உங்கள் பார்சல் காத்திருக்கிறது. டெலிவரி செய்ய பதிலளிக்கவும்.' },
  writeFailed: { en: 'I could not save this right now. Our team will complete it and message you here.', hinglish: 'Abhi yeh save nahi ho paya. Hamari team ise poora karke aapko yahin message karegi.', hi: 'अभी यह सेव नहीं हो पाया। हमारी टीम इसे पूरा करके आपको यहीं संदेश करेगी।', ta: 'இப்போது சேமிக்க முடியவில்லை. எங்கள் குழு இதை முடித்து இங்கே செய்தி அனுப்பும்.' },
} satisfies Record<string, T>;
export const say = (k: keyof typeof FIXED, l: Lang) => FIXED[k][l];

export const info = (s: Shipment, l: Lang) => ({
  en: `This is your ${s.brand} order: ${s.item}, ₹${s.codAmount}.`,
  hinglish: `Yeh aapka ${s.brand} order hai: ${s.item}, ₹${s.codAmount}.`,
  hi: `यह आपका ${s.brand} ऑर्डर है: ${s.item}, ₹${s.codAmount}।`,
  ta: `இது உங்கள் ${s.brand} ஆர்டர்: ${s.item}, ₹${s.codAmount}.`,
})[l];
