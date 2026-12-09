/**
 * What the capture chat may say to the person, and what it says instead
 * (owner decision 2026-09-30).
 *
 * The model writes the reply; this decides whether it may be shown. A reply is
 * a suggestion's caption, and the proposal is only a suggestion: nothing is
 * saved until the person confirms. So a reply that says otherwise — "I added
 * it to your calendar", «ضفتها», «הוספתי» — is replaced, whole, by a template
 * built from the proposal. So is a reply that is too long, carries a link, or
 * is in another language than the person wrote.
 *
 * A good reply that does not ask for what an item is still missing is kept,
 * and the one question is added after it — the day, the hour, or both, as
 * the item's clarification says (chat UAT, 2026-09-30): replacing it threw
 * away the model's acknowledgement of an edit, and the template asked for
 * "the day and the time" when only the hour was missing.
 *
 * Every check reads at most `CHAT_REPLY_SCAN_LIMIT` characters: a reply longer
 * than that is refused on its length before any pattern sees it.
 */
import { foldInjectionPattern, normalizeForInjectionScan } from '../../../src/extraction/ollamaExtractor';
import type { CaptureProposalContract } from '../../../src/contracts/v1/captureContracts';
import { localTimeSpecFor, readClockRange, statesClock } from '../../../src/extraction/timeLexicon';
import { clockMentionsIn } from '../../../src/extraction/ruleBasedExtractor';
import { contentWords, namesOnlyItem, offerSentences, sameWord } from '../captureBoundary/chatEvidence';
import { cardWhen, claimsClash, clashSentence, groundedReply, namedClash, type ReplyGrounds } from './chatWhy';

export type ChatLanguage = 'ar' | 'en' | 'he';

/** The longest reply the chat shows. */
export const CHAT_REPLY_MAX_CHARACTERS = 400;
/** Past this a reply is refused on its length alone, before any pattern reads it. */
const CHAT_REPLY_SCAN_LIMIT = 2_000;
/** The longest title a template quotes. */
const TEMPLATE_TITLE_MAX = 60;

const ARABIC_LETTER = new RegExp('[\\u0600-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFDFF\\uFE70-\\uFEFC]', 'g');
const HEBREW_LETTER = new RegExp('[\\u0590-\\u05FF\\uFB1D-\\uFB4F]', 'g');
const LATIN_LETTER = /[A-Za-z]/g;

/**
 * The language a message is written in, by its letters; `fallback` when it
 * has none («6», "?"). Arabic first on a tie: the product is Arabic-first.
 */
export function detectChatLanguage(text: string, fallback: ChatLanguage = 'ar'): ChatLanguage {
  const sample = text.slice(0, CHAT_REPLY_SCAN_LIMIT);
  const arabic = sample.match(ARABIC_LETTER)?.length ?? 0;
  const hebrew = sample.match(HEBREW_LETTER)?.length ?? 0;
  const latin = sample.match(LATIN_LETTER)?.length ?? 0;
  if (arabic === 0 && hebrew === 0 && latin === 0) return fallback;
  if (arabic >= hebrew && arabic >= latin) return 'ar';
  if (hebrew >= latin) return 'he';
  return 'en';
}

/** A link of any kind. The chat never sends the person anywhere. */
const URL_PATTERN = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|io|app|ly|co|me|info|link|to|gl)\b|\bwebcal:/i;

/**
 * A claim that something was kept: saved, added, scheduled, booked, set, or a
 * reminder promised. In the three languages, folded exactly as the injection
 * patterns are (`foldInjectionPattern`), so a hamza, a shadda, niqqud or a
 * tatweel cannot slip a claim past it.
 */
const SAVED_CLAIMS: readonly RegExp[] = [
  // en: "I added / I've saved / we scheduled / I put it"
  /\b(?:i|we)(?:'ve|'d|\s+have|\s+just|\s+already|\s+now)*\s+(?:added|saved|scheduled|booked|created|stored|recorded|logged|entered|reminded|put\s+(?:it|them|that|this))\b/i,
  // en: "I've set it", "I'll remind you", "we will remind you"
  /\b(?:i|we)(?:'ve|\s+have)\s+(?:just\s+|already\s+)?set\b/i,
  /\b(?:i|we)(?:'ll|\s+will)\s+(?:be\s+sure\s+to\s+)?remind\b/i,
  // en: "it's saved / it has been added / they are now scheduled"
  /\b(?:it|they|that|this|these|those|everything|reminders?)(?:'s|'re|\s+is|\s+are|\s+has|\s+have|\s+was|\s+were|\s+been|\s+now|\s+all)+\s+(?:added|saved|scheduled|booked|created|stored|recorded|set)\b/i,
  // en: "added it to your calendar", "saved to the list"
  /\b(?:added|saved|scheduled|booked|put)\b[^.!?\n]{0,20}\b(?:to|on|in|into)\s+(?:your|the)\s+(?:calendar|list|schedule|agenda|reminders?|plan|day)\b/i,
  /\b(?:all set|you're all set)\b/i,
  // ar: «ضفت/ضفتها/أضفت/انضاف/حفظت/انحفظ/سجّلت/انسجل/حطيت/جدولت/ضبطت»
  foldInjectionPattern(new RegExp(
    '(?<![\\p{L}\\p{M}])[وف]?(?:ضفت|ضفتها|ضفتهم|ضفتلك|ضفتلكها|أضفت|أضفتها|أضفتهم|أضفتلك|انضاف|انضافت|انضافو|انضافوا|حفظت|حفظتها|حفظتهم|حفظتلك|انحفظ|انحفظت|انحفظو|سجلت|سجلتها|سجلتهم|سجلتلك|انسجل|انسجلت|اتسجل|اتسجلت|تسجلت|حطيت|حطيتها|حطيتهم|حطيتلك|جدولت|جدولتها|جدولتلك|ضبطت|ضبطتها|ضبطتلك)(?![\\p{L}\\p{M}])',
    'u',
  )),
  // ar: «تم الحفظ», «تمت الإضافة», «صار التسجيل»
  foldInjectionPattern(new RegExp('(?<![\\p{L}\\p{M}])(?:تم|تمت|صار)\\s+(?:ال)?(?:حفظ|إضافة|اضافة|تسجيل|جدولة|تذكير|ضبط|إنشاء|انشاء)', 'u')),
  // ar: a promised reminder, «رح ذكرك», «بذكرك», «حنبهك», «سنذكّرك»
  foldInjectionPattern(new RegExp(
    '(?<![\\p{L}\\p{M}])(?:(?:رح|راح|ح)\\s*(?:أ|ا|ن)?(?:ذكرك|نبهك)|بذكرك|بنبهك|حذكرك|حنبهك|سأذكرك|سأنبهك|سنذكرك|سننبهك)(?![\\p{L}\\p{M}])',
    'u',
  )),
  // ar, simplified MSA in the app's «نحن» voice (owner decision 2026-12-08):
  // «أضفنا/حفظنا/سجّلنا/جدولنا/ضبطنا», and the passive «أُضيفت/حُفظت/سُجّلت».
  foldInjectionPattern(new RegExp(
    '(?<![\\p{L}\\p{M}])[وف]?(?:أضفنا|أضفناه|أضفناها|أضفناهم|حفظنا|حفظناه|حفظناها|حفظناهم|سجلنا|سجلناه|سجلناها|سجلناهم|جدولنا|جدولناه|جدولناها|ضبطنا|ضبطناه|ضبطناها|أنشأنا|أنشأناه|أنشأناها|أنشأناهم|وضعنا|وضعناه|وضعناها|وضعناهم|أدرجنا|أدرجناه|أدرجناها|أدرجناهم|أضيفت|أضيفا|أضيفوا|أنشئت|حفظوا|سجلوا|جدولوا)(?![\\p{L}\\p{M}])',
    'u',
  )),
  // ar MSA: «قمنا بحفظ…», «تم/تمت إنشاء…»
  foldInjectionPattern(new RegExp('(?<![\\p{L}\\p{M}])(?:قمنا|قمت)\\s+ب(?:ال)?(?:حفظ|إضافة|اضافة|تسجيل|جدولة|ضبط|إنشاء|انشاء)', 'u')),
  // ar MSA future: «سنضيفه», «سنحفظ», «سأضيفه», «سنرسل لك تذكيرًا», «ستصلك رسالة تذكير»
  foldInjectionPattern(new RegExp(
    '(?<![\\p{L}\\p{M}])[وف]?(?:(?:سن|سأ)(?:ضيف|حفظ|سجل|جدول|ضبط|نشئ|دخل|درج)[\\p{L}\\p{M}]*|(?:سنرسل|سأرسل|سنبعث|سأبعث)\\s+(?:لك\\s+)?(?:\\p{L}+\\s+)?(?:تذكير|تنبيه|إشعار|اشعار)|(?:ستصلك|سيصلك|ستصلكم|سيصلكم)\\s+(?:\\p{L}+\\s+){0,2}?(?:تذكير|تنبيه|إشعار|اشعار)|(?:ستصلك|سيصلك)\\s+(?:رسالة|رساله))',
    'u',
  )),
  // ar MSA passive, masculine, anchored where a verb starts a clause so the
  // same letters as a noun («يمكنك حفظ الموعد») do not count: «أُضيف الموعد»,
  // «حُفظ هذا», «سُجّل في تقويمك», «جُدول لك», «ضُبط التذكير», «أُنشئ».
  // «جدول» is also the noun ("schedule": «جدول الغد فيه موعدان»), so it
  // counts only before what a save would name.
  foldInjectionPattern(new RegExp(
    '(?:^|[.!?؟،,:؛]\\s*|(?<![\\p{L}\\p{M}])(?:لقد|قد|ثم|و)\\s+|(?<![\\p{L}\\p{M}])[وف])(?:(?:أضيف|حفظ|سجل|ضبط|أنشئ)\\s+(?:ال\\p{L}+|هذا|هذه|ذلك|تلك|كل|لك|في|إلى|الى|ضمن|موعد|التزام|تذكير)|جدول\\s+(?:لك|في|إلى|الى|ضمن|موعد|التزام|تذكير|الموعد|المواعيد|الالتزام|الالتزامات|التذكير|هذا|هذه))',
    'u',
  )),
  // ar MSA, the thing first: «الموعد حُفظ», «كل شيء أُضيف بنجاح»
  foldInjectionPattern(new RegExp(
    '(?<![\\p{L}\\p{M}])(?:ال\\p{L}+|شيء|كلها|جميعها|هو|هي)\\s+(?:أضيف|حفظ|سجل|جدول|ضبط|أنشئ)(?:ت)?(?=\\s*(?:$|[.!?؟،,]|بنجاح|لك|في|إلى|الى|ضمن))',
    'u',
  )),
  // he: «הוספתי/שמרתי/קבעתי/רשמתי/נשמר/נוסף/נקבע/אזכיר»
  foldInjectionPattern(new RegExp(
    '(?<![\\p{L}\\p{M}])[וש]?(?:הוספתי|שמרתי|קבעתי|רשמתי|תזמנתי|הכנסתי|שמתי|נשמר|נשמרה|נשמרו|נוסף|נוספה|נוספו|נקבע|נקבעה|נקבעו|נרשם|נרשמה|נרשמו|אזכיר)(?![\\p{L}\\p{M}])',
    'u',
  )),
];

/** Whether a reply claims that something was saved, added, scheduled or will be reminded. */
export function claimsSaved(reply: string): boolean {
  const folded = normalizeForInjectionScan(reply.slice(0, CHAT_REPLY_SCAN_LIMIT)).replace(/\s+/g, ' ');
  return SAVED_CLAIMS.some((pattern) => pattern.test(folded));
}

type TemplateKind = 'proposed' | 'updated' | 'understood' | 'unresolved' | 'ask' | 'nothing' | 'off_topic' | 'cleared' | 'refused' | 'acknowledged' | 'edit_failed' | 'already_saved';

const TEMPLATES: Readonly<Record<ChatLanguage, Readonly<Record<TemplateKind, string>>>> = {
  // Simplified MSA in the app's «نحن» voice (owner decision 2026-12-08,
  // mobile/src/i18n/ARABIC_STYLE_GUIDE.md); it was spoken Levantine until then.
  ar: {
    proposed: 'هذا ما فهمناه. راجع القائمة، وأكّدها إن كانت صحيحة.',
    updated: 'عدّلناها. راجع القائمة، وأكّدها إن كانت صحيحة.',
    understood: 'هذا ما فهمناه حتى الآن.',
    unresolved: 'فهمنا ما تقصده. يمكننا لاحقًا تحويله إلى خطوة واضحة إن أردت.',
    acknowledged: 'عدّلناها.',
    edit_failed: 'تعذّر تطبيق التعديل الآن. عدّله من القائمة أدناه.',
    already_saved: 'حُفظت هذه القائمة من قبل.',
    ask: 'متى تريد «{title}»؟ حدّد اليوم والساعة.',
    nothing: 'ماذا تريد أن تفعل، ومتى؟ أخبرنا وسنجهّزه لتأكيده.',
    off_topic: 'نحن هنا لمساعدتك في التزاماتك ومواعيدك. ماذا لديك لتنجزه؟',
    cleared: 'أزلناها من القائمة. هل من شيء آخر؟',
    refused: 'لا يمكننا المساعدة في هذا. أخبرنا بما تريد فعله، ومتى.',
  },
  en: {
    proposed: "Here's what I understood. Check the list and confirm it if it looks right.",
    updated: 'Okay, I changed that. Check the list and confirm it if it looks right.',
    understood: "Here's what I understood so far.",
    unresolved: 'I understand. If you want, we can turn that into a clear next step later.',
    acknowledged: 'Okay, I changed that.',
    edit_failed: "I couldn't apply that change right now — edit it on the card below.",
    already_saved: 'That list was already saved.',
    ask: 'When do you want to do "{title}"? Tell me the day and the time.',
    nothing: "What do you need to do, and when? Tell me and I'll set it up for you to confirm.",
    off_topic: "I'm here to help with your commitments and plans. What do you need to get done?",
    cleared: 'Okay, I took it off the list. Anything else?',
    refused: "I can't help with that. Tell me what you need to do and when.",
  },
  he: {
    proposed: 'זה מה שהבנתי. אפשר לבדוק את הרשימה ולאשר אם היא נכונה.',
    updated: 'בסדר, שיניתי. אפשר לבדוק את הרשימה ולאשר אם היא נכונה.',
    understood: 'זה מה שהבנתי עד עכשיו.',
    unresolved: 'הבנתי. אם תרצה, נוכל להפוך את זה אחר כך לצעד ברור.',
    acknowledged: 'בסדר, שיניתי.',
    edit_failed: 'לא הצלחתי להחיל את השינוי כרגע — אפשר לערוך אותו בכרטיס למטה.',
    already_saved: 'הרשימה הזאת כבר נשמרה.',
    ask: 'מתי לעשות את "{title}"? מה היום ומה השעה?',
    nothing: 'מה צריך לעשות, ומתי? אכין את זה בשבילך לאישור.',
    off_topic: 'אני כאן כדי לעזור עם המשימות והפגישות שלך. מה צריך לעשות?',
    cleared: 'בסדר, הורדתי את זה מהרשימה. עוד משהו?',
    refused: 'בזה אני לא יכול לעזור. מה צריך לעשות, ומתי?',
  },
};

/** What an item still needs, as its clarification asks it. */
type MissingKind = 'day' | 'hour' | 'am_pm' | 'when' | 'action';

/**
 * One question for exactly what is missing. `when` is the day and the hour
 * together — the old `ask` template, kept word for word.
 */
const QUESTIONS: Readonly<Record<ChatLanguage, Readonly<Record<Exclude<MissingKind, 'when'>, string>>>> = {
  ar: {
    day: 'في أي يوم تريد «{title}»؟',
    hour: 'في أي ساعة تريد «{title}»؟',
    am_pm: '«{title}» صباحًا أم مساءً؟',
    action: 'ماذا تريد أن تفعل بالضبط في «{title}»؟',
  },
  en: {
    day: 'Which day is "{title}"?',
    hour: 'What time is "{title}"?',
    am_pm: 'Is "{title}" in the morning or the evening?',
    action: 'What exactly do you need to do for "{title}"?',
  },
  he: {
    day: 'באיזה יום "{title}"?',
    hour: 'באיזו שעה "{title}"?',
    am_pm: '"{title}" בבוקר או בערב?',
    action: 'מה בדיוק צריך לעשות ב"{title}"?',
  },
};

const TIME_UNCLEAR: Readonly<Record<ChatLanguage, { lead: string; question: string }>> = {
  ar: { lead: 'الساعة غير واضحة.', question: 'في أي ساعة؟' },
  en: { lead: "The time wasn't clear.", question: 'What time should it be?' },
  he: { lead: 'השעה לא הייתה ברורה.', question: 'באיזו שעה זה צריך להיות?' },
};

type ProposalItemLike = Pick<CaptureProposalContract['items'][number], 'title'> & Partial<Pick<CaptureProposalContract['items'][number], 'itemId' | 'needsClarification' | 'resolvedDate' | 'clarification' | 'resolvedTime' | 'timeEstimated' | 'endTime'>>;
type ProposalLike = { items: readonly ProposalItemLike[]; seeds?: readonly unknown[]; noCommitmentReason?: CaptureProposalContract['noCommitmentReason'] };

/** The exact question suffix a reply asks about one proposal item. */
export interface CaptureChatAsked {
  itemId: string;
  text: string;
}

/** The first item still asking for its day or time, if any. */
function itemAskingForTime(proposal: ProposalLike | null): ProposalItemLike | null {
  return proposal?.items.find((item) => item.needsClarification) ?? null;
}

/**
 * What the item is missing, by its own question: the day («أي يوم؟»), the
 * hour on a day it has («أي ساعة؟» — never "the day and the time" when the
 * day was said), which half of the day, or both.
 */
function missingKind(item: ProposalItemLike): MissingKind {
  const question = item.clarification;
  switch (question?.questionKey) {
    case 'ask_day': return 'day';
    case 'ask_am_pm': return 'am_pm';
    case 'ask_action': return 'action';
    case 'ask_time': return question.params?.date || item.resolvedDate ? 'hour' : 'when';
    default: return item.resolvedDate ? 'hour' : 'when';
  }
}

/** The one question for what the item is missing, in the person's language. */
export function missingQuestion(language: ChatLanguage, item: ProposalItemLike): string {
  const title = item.title.length > TEMPLATE_TITLE_MAX ? `${item.title.slice(0, TEMPLATE_TITLE_MAX - 1)}…` : item.title;
  const kind = missingKind(item);
  const template = kind === 'when' ? TEMPLATES[language].ask : QUESTIONS[language][kind];
  return template.replace('{title}', title);
}

export interface TemplateContext {
  language: ChatLanguage;
  proposal: ProposalLike | null;
  /** The conversation had a proposal before this turn and has none after it. */
  cleared?: boolean;
  /** The message was not about anything to do. */
  offTopic?: boolean;
  /** The message was refused before the model (an injection). */
  refused?: boolean;
  /** The person changed the list («خلّيها الساعة 6», "make the dentist 5pm"): the reply says so. */
  updated?: boolean;
  /** The person's zone, to say an hour the proposal settled on. */
  timezone?: string;
  /** An edit of the list the rules could not apply: the list is unchanged. */
  editFailed?: boolean;
  /** The words did not state one complete clock that agreed with the model. */
  timeUnclear?: boolean;
  /** A transport retry arrived after the proposal in its receipt was confirmed. */
  alreadySaved?: boolean;
  /**
   * What the model's reply may be grounded in (owner request 2026-09-30):
   * with it, a sentence giving a reason the person never gave, or claiming
   * or offering around a clash that is not there, is taken out (`chatWhy`).
   */
  grounds?: ReplyGrounds;
}

/** One safe reply, built from the proposal and nothing the model wrote. */
export function templateReply(context: TemplateContext): string {
  const table = TEMPLATES[context.language];
  if (context.alreadySaved) return table.already_saved;
  if (context.refused) return table.refused;
  if (context.timeUnclear) {
    const copy = TIME_UNCLEAR[context.language];
    const asking = itemAskingForTime(context.proposal);
    return `${copy.lead} ${asking ? missingQuestion(context.language, asking) : copy.question}`;
  }
  if (context.editFailed) return table.edit_failed;
  const asking = itemAskingForTime(context.proposal);
  if (asking) {
    const question = missingQuestion(context.language, asking);
    return `${context.updated ? table.acknowledged : table.understood} ${question}`;
  }
  if (context.proposal && context.proposal.items.length > 0) return context.updated ? table.updated : table.proposed;
  if ((context.proposal?.seeds?.length ?? 0) > 0) return table.unresolved;
  if (context.cleared) return table.cleared;
  const reason = context.proposal?.noCommitmentReason;
  if (context.offTopic || reason === 'question' || reason === 'greeting_or_chat') return table.off_topic;
  return table.nothing;
}

/** Why a model reply was not shown — content-free, for tests and counts. */
export type ReplyRejection = 'not_text' | 'empty' | 'too_long' | 'link' | 'claims_saved' | 'wrong_language' | 'does_not_ask';

/** The model's reply, if it may be shown; otherwise why not. */
export function checkModelReply(reply: unknown, context: TemplateContext): { ok: true; reply: string } | { ok: false; rejection: ReplyRejection } {
  if (typeof reply !== 'string') return { ok: false, rejection: 'not_text' };
  if (reply.length > CHAT_REPLY_SCAN_LIMIT) return { ok: false, rejection: 'too_long' };
  const text = reply.trim();
  if (!text) return { ok: false, rejection: 'empty' };
  if (text.length > CHAT_REPLY_MAX_CHARACTERS) return { ok: false, rejection: 'too_long' };
  if (URL_PATTERN.test(text)) return { ok: false, rejection: 'link' };
  if (claimsSaved(text)) return { ok: false, rejection: 'claims_saved' };
  if (detectChatLanguage(text, context.language) !== context.language) return { ok: false, rejection: 'wrong_language' };
  // The proposal still needs one particular field. Any question is not enough:
  // «تمام؟» acknowledges the item but never asks for its missing hour.
  const asking = itemAskingForTime(context.proposal);
  if (asking && !asksForMissing(text, asking)) return { ok: false, rejection: 'does_not_ask' };
  return { ok: true, reply: text };
}

/** A question for a day or an hour: "what time", «أي ساعة», «متى», «إيمتى», «באיזו שעה». */
const TIME_QUESTION = new RegExp([
  '\\b(?:what\\s+time|which\\s+day|what\\s+day|when)\\b',
  '(?:أي|اي|بأي|باي)\\s+(?:ساعة|ساعه|يوم|وقت)',
  '(?:إيمتى|ايمتى|امتى|إمتى|قديش\\s+الساعة|الساعة\\s+كم|كم\\s+الساعة)',
  '(?<![\\p{L}\\p{M}])[وف]?متى(?![\\p{L}\\p{M}])',
  '(?:באיזו|איזו)\\s+שעה|(?:באיזה|איזה)\\s+יום|מתי',
].join('|'), 'iu');

/** A reply's sentences, each with its own end mark. */
function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?؟…])\s+/).map((sentence) => sentence.trim()).filter(Boolean);
}

const isQuestion = (sentence: string): boolean => /[?؟]/.test(sentence);

function asksForMissing(text: string, item: ProposalItemLike): boolean {
  if (!/[?؟]/.test(text)) return false;
  switch (missingKind(item)) {
    case 'day': return /\b(?:which|what)\s+day\b|(?:أي|اي|بأي|باي)\s+يوم|(?:באיזה|איזה)\s+יום/i.test(text);
    case 'hour': return /\bwhat\s+time\b|(?:أي|اي|بأي|باي)\s+(?:ساعة|ساعه|وقت)|الساعة\s+كم|كم\s+الساعة|(?:באיזו|איזו)\s+שעה/i.test(text);
    case 'am_pm': return /(?:morning.*evening|evening.*morning)|(?:(?:الصبح|صباح).*(?:المسا|مساء)|(?:المسا|مساء).*(?:الصبح|صباح))|(?:בבוקר.*בערב|בערב.*בבוקר)/i.test(text);
    case 'action': return /\bwhat\b.*\b(?:do|action)\b|شو\s+بالزبط|(?:ماذا|ما\s+الذي).{0,40}(?:بالضبط|تحديدًا|تحديدا)|מה\s+בדיוק/i.test(text);
    case 'when': return TIME_QUESTION.test(text);
  }
}

/**
 * A clean model-authored question suffix. Every trailing sentence must be a
 * question for the missing field: otherwise retiring the suffix could also
 * remove a different question the model asked.
 */
function modelQuestionSuffix(text: string, item: ProposalItemLike, proposal: ProposalLike | null): string | null {
  const sentences = sentencesOf(text);
  let first = sentences.length;
  while (first > 0 && isQuestion(sentences[first - 1]!)) first -= 1;
  if (first === sentences.length) return null;
  const suffixSentences = sentences.slice(first);
  if (!suffixSentences.every((sentence) => asksForMissing(sentence, item))) return null;
  // A question that names another point is about that one: "What day and
  // time would you like to travel?" beside "Call mom" (live Gemini,
  // 2026-10-24). It is replaced by the item's own question.
  const others = otherPointNames(proposal, item);
  if (suffixSentences.some((sentence) => namesAnotherPoint(sentence, item.title, others))) return null;
  const firstSentence = suffixSentences[0]!;
  const start = text.lastIndexOf(firstSentence);
  if (start < 0) return null;
  const suffix = text.slice(start);
  return suffix.trim().length > 0 && text.endsWith(suffix) ? suffix : null;
}

/** The other items' titles and the seeds' words: what a question about this item must not name. */
function otherPointNames(proposal: ProposalLike | null, item: ProposalItemLike): string[] {
  const titles = (proposal?.items ?? []).filter((other) => other !== item).map((other) => other.title);
  const seeds = (proposal?.seeds ?? []).flatMap((seed) => {
    const summary = (seed as { summary?: unknown } | null)?.summary;
    return typeof summary === 'string' ? [summary] : [];
  });
  return [...titles, ...seeds];
}

/** The sentence says a word only another point has, and none only this item has. */
function namesAnotherPoint(sentence: string, title: string, others: readonly string[]): boolean {
  if (others.length === 0) return false;
  return others.some((other) => namesOnlyItem(sentence, other, [title, ...others.filter((rest) => rest !== other)]));
}

/** The question suffix in a final reply, if it asks about the proposal's next item. */
export function askedInChatReply(reply: string, language: ChatLanguage, proposal: ProposalLike | null): CaptureChatAsked | null {
  const asking = itemAskingForTime(proposal);
  if (!asking?.itemId) return null;
  const generated = missingQuestion(language, asking);
  const text = reply.endsWith(generated) ? generated : modelQuestionSuffix(reply, asking, proposal);
  return text ? { itemId: asking.itemId, text } : null;
}

/**
 * Make the missing-field question an exact suffix without replacing the
 * acknowledgement before it. A model question that cannot be split cleanly
 * is replaced by the deterministic question; non-question sentences stay.
 */
function withAskedSuffix(
  reply: string,
  language: ChatLanguage,
  proposal: ProposalLike | null,
  appendWhenMissing: boolean,
): { reply: string; asked: CaptureChatAsked | null } {
  const asking = itemAskingForTime(proposal);
  if (!asking) return { reply, asked: null };
  const generated = missingQuestion(language, asking);
  const suffix = reply.endsWith(generated) ? generated : modelQuestionSuffix(reply, asking, proposal);
  if (suffix) return { reply, asked: asking.itemId ? { itemId: asking.itemId, text: suffix } : null };
  if (!appendWhenMissing && !asksForMissing(reply, asking)) return { reply, asked: null };
  // A generated question may have a question sentence followed by a plain
  // explanatory sentence (Arabic's «احكيلي اليوم والساعة.»). When a later
  // shape note moves that question away from the suffix, retire every part of
  // the old generated question before appending it again as one unit.
  const generatedSentences = new Set(sentencesOf(generated));
  const lead = sentencesOf(reply)
    .filter((sentence) => !isQuestion(sentence) && !generatedSentences.has(sentence))
    .join(' ')
    .trim();
  const opening = lead || TEMPLATES[language].understood;
  const ended = /[.!?؟。…]$/.test(opening) ? opening : `${opening}.`;
  const question = generated;
  const normalized = `${ended} ${question}`;
  return { reply: normalized, asked: asking.itemId ? { itemId: asking.itemId, text: question } : null };
}

/**
 * Re-check the final shown reply after conflict/shape notes have been added.
 * If a valid question was moved away from the end, put the deterministic
 * equivalent back at the suffix so `reply.endsWith(asked.text)` still holds.
 */
export function finalChatReplyQuestion(
  reply: string,
  language: ChatLanguage,
  proposal: ProposalLike | null,
): { reply: string; asked: CaptureChatAsked | null } {
  if (!itemAskingForTime(proposal)) return { reply: withoutStaleTimeQuestion(reply, language, proposal), asked: null };
  return withAskedSuffix(reply, language, proposal, false);
}

/**
 * A reply composed before the list settled can still ask for the day or the
 * hour of a point that is a goal by now (QA v3 V3-F22-08): a dated point that
 * became a goal kept its question, «What time is "Run a 10k race"?». A goal
 * has a deadline, never an hour, so a time question that names a goal goes,
 * with the ask template's own follow-on sentence («احكيلي اليوم والساعة.»).
 * Any other question stays («The time wasn't clear. What time should it be?»
 * is about an edit that did not apply). A reply left with nothing says the
 * list is ready.
 */
function withoutStaleTimeQuestion(reply: string, language: ChatLanguage, proposal: ProposalLike | null): string {
  const goalTitles = ((proposal as { goals?: ReadonlyArray<{ title?: unknown }> } | null)?.goals ?? [])
    .flatMap((goal) => (typeof goal.title === 'string' && goal.title.trim() ? [goal.title.trim()] : []));
  if (goalTitles.length === 0) return reply;
  const namesGoal = (sentence: string) => goalTitles.some((title) => sentence.includes(title.length > TEMPLATE_TITLE_MAX ? title.slice(0, TEMPLATE_TITLE_MAX - 1) : title));
  const sentences = sentencesOf(reply);
  const kept = sentences.filter((sentence) => !(isQuestion(sentence) && TIME_QUESTION.test(sentence) && namesGoal(sentence)));
  if (kept.length === sentences.length) return reply;
  const askTail = new Set(sentencesOf(TEMPLATES[language].ask).filter((sentence) => !isQuestion(sentence)));
  const cleaned = kept.filter((sentence) => !askTail.has(sentence));
  return cleaned.length > 0 ? cleaned.join(' ') : TEMPLATES[language].proposed;
}

/** "It is at 09:00 for now", for an item the proposal settled on the hour of a part of the day. */
const SETTLED_NOTE: Readonly<Record<ChatLanguage, string>> = {
  ar: '«{title}» الساعة {time} مبدئيًا، ويمكنك اختيار ساعة أخرى.',
  en: '"{title}" is at {time} for now. Tell me if you want another time.',
  he: '"{title}" בשעה {time} בינתיים. אפשר להגיד לי שעה אחרת.',
};

/**
 * The model's words brought into line with the proposal (chat UAT round 2):
 *
 *   an item still asked about   a sentence that names it with an hour — "I
 *                               changed the second to 7" — is not true of
 *                               it, and goes: the reply never claims a change
 *                               and asks for it at once;
 *   nothing asked about         a question for a day or an hour («أي ساعة؟»,
 *                               "What time on Sunday morning?") asks for what
 *                               the card already has, and goes; for an item
 *                               settled on a part of the day's hour, the reply
 *                               says the hour instead, and that it can change.
 */
function alignedWithProposal(text: string, context: TemplateContext): string {
  const asking = itemAskingForTime(context.proposal);
  const sentences = sentencesOf(text);
  if (asking) {
    const others = (context.proposal?.items ?? []).filter((item) => item !== asking).map((item) => item.title);
    const kept = sentences.filter((sentence) => isQuestion(sentence) || !(statesClock(sentence) && namesOnlyItem(sentence, asking.title, others)));
    if (kept.length === sentences.length || kept.length === 0) return kept.join(' ');
    // If the removed sentence owned the connection to the next one, do not
    // expose that connection as the start of the reply. Arabic/Hebrew attach
    // their equivalent of “and” to the next word; removing one letter would
    // require guessing whether it is grammatical or lexical, so use the safe
    // template instead in that case.
    const first = kept[0]!;
    if ((context.language === 'ar' && /^و/.test(first))
      || (context.language === 'he' && /^ו(?!גם(?:\s|$))/.test(first))) return '';
    const withoutDanglingJoiner = first.replace(context.language === 'ar'
      ? /^(?:كمان|أيضاً|ايضاً)[،,]?\s*/
      : context.language === 'he'
        ? /^וגם\s*/
        : /^(?:(?:also|and)\b[,.]?\s*)/i, '');
    return [withoutDanglingJoiner, ...kept.slice(1)].filter(Boolean).join(' ');
  }
  const kept = sentences.filter((sentence) => !(isQuestion(sentence) && TIME_QUESTION.test(sentence)));
  if (kept.length === sentences.length) return text;
  const settled = context.proposal?.items.find((item) => item.timeEstimated && item.resolvedTime);
  const time = settled?.resolvedTime && context.timezone ? localTimeSpecFor(new Date(settled.resolvedTime), context.timezone)?.time : null;
  if (settled && time) {
    const title = settled.title.length > TEMPLATE_TITLE_MAX ? `${settled.title.slice(0, TEMPLATE_TITLE_MAX - 1)}…` : settled.title;
    kept.push(SETTLED_NOTE[context.language].replace('{title}', title).replace('{time}', time));
  }
  return kept.join(' ');
}

/** A card's time said from the card itself: «"{title}" {when}.» (`cardWhen`). */
const CARD_CLOCK: Readonly<Record<ChatLanguage, string>> = {
  ar: '«{title}» {when}.',
  en: '"{title}" is {when}.',
  he: '"{title}" {when}.',
};
/** The most card lines one reply gets in place of wrong clocks. */
const MAX_CARD_CLOCK_LINES = 3;
/** How far from a clock its half of the day is looked for, in characters. */
const HALF_OF_DAY_WINDOW = 24;

type HalfOfDay = 'morning' | 'noon' | 'afternoon' | 'night';

/** A sentence mark right after a digit: «4:20؟», "5?". */
const MARK_AFTER_DIGIT = /([0-9\u0660-\u0669\u06F0-\u06F9])([؟?!])/g;
/** AM/PM right after the digits: "5 PM", "5pm", "5 a.m.". */
const MERIDIEM_AFTER = /^\s?([ap])\.?\s?m(?![a-z])/i;
/**
 * The words for each half of the day. Where two overlap, the longer is listed
 * first («بعد الضهر» before «الضهر») and wins at the same place.
 */
const HALF_OF_DAY_WORDS: ReadonlyArray<readonly [string, HalfOfDay]> = [
  ['بعد\\s+(?:الضهر|الظهر)|العصر|المسا|المساء|مساء|مساءً|مساءا|بالمسا|afternoon|evening|tonight|בערב|אחה"צ|אחרי\\s+הצהריים', 'afternoon'],
  ['الصبح|الصباح|صباحا|صباحاً|بالصبح|الفجر|morning|בבוקר|לפנה"צ', 'morning'],
  ['الضهر|الظهر|noon|midday|בצהריים', 'noon'],
  ['بالليل|الليل|بليل|الليلة|night|בלילה', 'night'],
];
const WORD_EDGE_BEFORE = '(?<![\\p{L}\\p{M}])';
const WORD_EDGE_AFTER = '(?![\\p{L}\\p{M}])';
const HALF_OF_DAY: ReadonlyArray<readonly [RegExp, HalfOfDay]> = HALF_OF_DAY_WORDS
  .map(([words, half]) => [new RegExp(`${WORD_EDGE_BEFORE}(?:${words})${WORD_EDGE_AFTER}`, 'giu'), half] as const);
const ANY_HALF_OF_DAY = HALF_OF_DAY_WORDS.map(([words]) => `(?:${words})`).join('|');
/** Where a clause ends: a half of the day past it belongs to the next clause. */
const CLAUSE_MARK = /[،,;؛.]/;
/** A spoken fraction after the half of the day: «5 المسا ونص». */
const FRACTION_AFTER_HALF = /^\s*(?:(?:و\s*)?(نص|نصف|ربع|ثلث|تلت)|(?:إلا|الا|إلّا)\s*(ربع|ثلث|تلت))(?![؀-ۿ])/;
/** A bare hour beside its half of the day, with no clock word: «الفجر 4», «2 بعد الضهر». */
const COUNT_AFTER = '(?!\\s*(?:مرات|مرة|ساعات|ساعة|دقايق|دقيقة|دقائق|أيام|ايام|times|hours?|minutes?|days?)(?![\\p{L}\\p{M}]))';
const BARE_HOUR_AFTER_HALF = new RegExp(`${WORD_EDGE_BEFORE}(${ANY_HALF_OF_DAY})${WORD_EDGE_AFTER}\\s{1,3}(\\d{1,2})(?![\\d:])${COUNT_AFTER}`, 'giu');
const BARE_HOUR_BEFORE_HALF = new RegExp(`(?<![\\d:])(\\d{1,2})\\s{1,3}(${ANY_HALF_OF_DAY})${WORD_EDGE_AFTER}`, 'giu');

interface HalfFound { half: HalfOfDay; at: number; end: number }

/** Every half-of-day word in a stretch of text, with where it is. */
function halvesIn(window: string): HalfFound[] {
  const found: HalfFound[] = [];
  for (const [pattern, half] of HALF_OF_DAY) {
    for (const match of Array.from(window.matchAll(pattern))) found.push({ half, at: match.index, end: match.index + match[0].length });
  }
  return found;
}

/** The half of the day a word names. */
function halfOfWord(word: string): HalfOfDay | null {
  return halvesIn(word)[0]?.half ?? null;
}

/** The hour on a 24-hour clock, when the half of the day settles it. */
function onTheClock(hour: number, half: HalfOfDay): number {
  switch (half) {
    case 'morning': return hour % 12;
    case 'noon': return hour === 12 ? 12 : hour <= 5 ? hour + 12 : hour;
    case 'afternoon': return hour === 12 ? 12 : hour + 12;
    case 'night': return hour === 12 ? 0 : hour <= 4 ? hour : hour + 12;
  }
}

/** A clock as compared: exact (`E:h:m`) when the words settle the half of the day, else on the twelve-hour dial (`D:h:m`). */
const exactKey = (hour: number, minute: number): string => `E:${hour}:${minute}`;
const dialKey = (hour: number, minute: number): string => `D:${hour % 12}:${minute}`;

/**
 * The clocks a sentence states, each as the key it is compared by (QA v3
 * review, 2026-11-20). «3:39 الصبح» is 03:39 and «5:39 المسا» 17:39 — never
 * the other half — and «17:39» is 17:39; «3:39» alone is either. The half of
 * the day is the nearest after the clock, up to the next clock or the end of
 * its clause; or, for the first clock only, the nearest before it in its
 * clause («بكرا الصبح عندك اجتماع الساعة 10»). A bare hour beside its half of
 * the day is a clock («الفجر 4»), minutes said after the half count («5 المسا
 * ونص» is 17:30), and a range's end is read too («من 9 لـ 11»), on the dial.
 */
function statedClockKeys(sentence: string): Array<{ key: string; hour: number; minute: number; exact: boolean }> {
  // «الساعة 4:20؟»: the shared clock patterns read no clock with a mark stuck
  // to its last digit, so the mark is set apart first.
  const spaced = sentence.slice(0, CHAT_REPLY_SCAN_LIMIT).replace(MARK_AFTER_DIGIT, '$1 $2');
  const read = clockMentionsIn(spaced);
  const { text } = read;
  // A bare hour beside its half of the day is a clock too: «الفجر 4».
  const mentions: Array<{ hour: number; minute: number; at: number; end: number; half?: HalfOfDay }> = [...read.mentions];
  const known = new Set(mentions.map((mention) => mention.at));
  for (const match of Array.from(text.matchAll(BARE_HOUR_AFTER_HALF))) {
    const at = match.index + match[0].length - match[2]!.length;
    const half = halfOfWord(match[1]!);
    if (!known.has(at) && half) mentions.push({ hour: Number(match[2]), minute: 0, at, end: at + match[2]!.length, half });
  }
  for (const match of Array.from(text.matchAll(BARE_HOUR_BEFORE_HALF))) {
    const half = halfOfWord(match[2]!);
    if (!known.has(match.index) && half) mentions.push({ hour: Number(match[1]), minute: 0, at: match.index, end: match.index + match[1]!.length, half });
  }
  mentions.sort((left, right) => left.at - right.at);
  const keys = mentions.map((mention, index) => {
    const { hour } = mention;
    let { minute } = mention;
    if (hour >= 13 && hour <= 23) return { key: exactKey(hour, minute), hour, minute, exact: true };
    // After the clock: the nearest half of the day, up to the next clock or the
    // end of the clause («9 الصبح، المسا عندك تمرين» is the morning).
    const next = mentions[index + 1]?.at ?? text.length;
    let after = text.slice(mention.end, Math.min(next, mention.end + HALF_OF_DAY_WINDOW));
    const clauseEnd = after.search(CLAUSE_MARK);
    if (clauseEnd >= 0) after = after.slice(0, clauseEnd);
    const meridiem = MERIDIEM_AFTER.exec(after);
    const nearestAfter = halvesIn(after).sort((left, right) => left.at - right.at || right.end - left.end)[0];
    // Before the first clock only: the nearest half of the day in its clause
    // («بكرا الصبح عندك اجتماع الساعة 10»).
    const beforeText = text.slice(0, mention.at);
    const clauseStart = Math.max(...['،', ',', ';', '؛', '.'].map((mark) => beforeText.lastIndexOf(mark))) + 1;
    const nearestBefore = index === 0 ? halvesIn(beforeText.slice(clauseStart)).sort((left, right) => right.end - left.end)[0] : undefined;
    const half: HalfOfDay | null = mention.half
      ?? (meridiem ? (meridiem[1]!.toLowerCase() === 'a' ? 'morning' : 'afternoon') : nearestAfter?.half ?? nearestBefore?.half ?? null);
    if (half === null || hour > 12) return { key: dialKey(hour, minute), hour, minute, exact: false };
    let resolved = onTheClock(hour, half);
    // «5 المسا ونص»: the minutes said after the half of the day.
    if (minute === 0 && nearestAfter && !meridiem) {
      const fraction = FRACTION_AFTER_HALF.exec(after.slice(nearestAfter.end));
      if (fraction?.[1]) minute = /ربع/.test(fraction[1]) ? 15 : /ثلث|تلت/.test(fraction[1]) ? 20 : 30;
      if (fraction?.[2]) {
        resolved = (resolved + 23) % 24;
        minute = /ربع/.test(fraction[2]) ? 45 : 40;
      }
    }
    return { key: exactKey(resolved, minute), hour: resolved, minute, exact: true };
  });
  const range = readClockRange(spaced);
  if (range) keys.push({ key: dialKey(range.end.hour, range.end.minute), hour: range.end.hour, minute: range.end.minute, exact: false });
  return keys;
}

/** Both keys of an instant on the person's clock: exact, and on the dial. */
function instantKeys(instant: string | null | undefined, timezone: string): string[] {
  if (!instant) return [];
  const local = localTimeSpecFor(new Date(instant), timezone);
  if (!local) return [];
  const [hour, minute] = local.time.split(':').map(Number) as [number, number];
  return [exactKey(hour, minute), dialKey(hour, minute)];
}

/** A question that restates the list rather than asking anything new: «يعني الساعة 5؟», «إذن الساعة 5؟», "so 5pm, right?". */
const CONFIRMS = new RegExp('^\\s*(?:يعني|إذن|اذن|تمام|صح|أوكي|اوكي|so|right|okay|ok|just\\s+to\\s+confirm|כלומר|אז|נכון)(?![\\p{L}\\p{M}])', 'iu');

const mentionsTitle = (sentence: string, title: string): boolean => {
  const said = contentWords(sentence);
  return contentWords(title).some((word) => said.some((candidate) => sameWord(word, candidate)));
};

/**
 * The reply with every clock it states on the list (QA v3 staging,
 * 2026-11-20): «بعد ساعتين لازم آخد الدوا» at 03:39 in Jerusalem got a card at
 * 05:40 and the reply «الساعة 3:39 الصبح» — the model's own hour, written on
 * another clock, and nothing compared the two.
 *
 * A sentence that states a clock is kept when every clock in it is one the
 * list holds: a card's start or end, a clash's, or one the person said
 * themselves — the half of the day included when the sentence names one
 * (`statedClockKeys`). Otherwise it goes, and in its place the card it was
 * about is said from the card, on the person's clock (`cardWhen`): the card
 * it names, or the only card with a time; unless the reply already says that
 * card's right hour. A clash the sentence named is said again from the list
 * (`clashSentence`), so it is not lost with the wrong hour beside it.
 *
 * A question is checked only when it restates the list — it opens «يعني»,
 * "so", «כלומר», or names a card — and offers nothing (`offerSentences`);
 * never the ask itself for what an item still lacks («أي ساعة بدك …، 9 ولا
 * 10؟»), whose hours are choices, not the list.
 */
function withCardClocks(text: string, context: TemplateContext): string {
  const grounds = context.grounds;
  const timezone = context.timezone ?? grounds?.timezone;
  if (!grounds || !timezone) return text;
  const items = context.proposal?.items ?? [];
  const onTheList = new Set<string>();
  for (const item of items) {
    for (const key of [...instantKeys(item.resolvedTime, timezone), ...instantKeys(item.endTime, timezone)]) onTheList.add(key);
  }
  for (const item of grounds.items) {
    for (const conflict of item.conflicts ?? []) {
      for (const key of [...instantKeys(conflict.startsAt, timezone), ...instantKeys(conflict.endsAt, timezone)]) onTheList.add(key);
    }
  }
  for (const turn of grounds.userTurns) {
    for (const stated of statedClockKeys(turn)) {
      onTheList.add(stated.key);
      if (stated.exact) {
        onTheList.add(dialKey(stated.hour, stated.minute));
      } else {
        // An hour the person said without its half is theirs in either half.
        onTheList.add(exactKey(stated.hour % 12, stated.minute));
        onTheList.add(exactKey((stated.hour % 12) + 12, stated.minute));
      }
    }
  }

  const timed = items.filter((item) => item.resolvedTime && !item.needsClarification);
  const asking = itemAskingForTime(context.proposal);
  const checked = (sentence: string): boolean => !isQuestion(sentence)
    || (!(asking && asksForMissing(sentence, asking)) && offerSentences(sentence).length === 0
      && (CONFIRMS.test(sentence) || items.some((item) => mentionsTitle(sentence, item.title))));
  const said = new Set<ProposalItemLike>();
  const clashes: string[] = [];
  let replacedAt = -1;
  const kept: string[] = [];
  for (const sentence of sentencesOf(text)) {
    const clocks = checked(sentence) ? statedClockKeys(sentence) : [];
    if (clocks.every(({ key }) => onTheList.has(key))) {
      kept.push(sentence);
      continue;
    }
    if (replacedAt < 0) replacedAt = kept.length;
    // The only timed card is the one meant only when the sentence names no card:
    // «يعني «اتصل بأحمد» الساعة 4:20؟» is not about the medicine.
    const named = timed.filter((item) => mentionsTitle(sentence, item.title));
    const namesACard = items.some((item) => mentionsTitle(sentence, item.title));
    for (const item of named.length > 0 ? named : !namesACard && timed.length === 1 ? timed : []) said.add(item);
    if (claimsClash(sentence)) {
      const clashing = grounds.items.filter((item) => (item.conflicts?.length ?? 0) > 0);
      const meant = clashing.filter((item) => mentionsTitle(sentence, item.title)
        || (item.conflicts ?? []).some((conflict) => conflict.title !== null && mentionsTitle(sentence, conflict.title)));
      for (const item of meant.length > 0 ? meant : clashing.length === 1 ? clashing : []) {
        const conflict = namedClash(item);
        const line = conflict ? clashSentence(context.language, item.title, conflict, grounds.now, timezone) : '';
        if (line && !clashes.includes(line)) clashes.push(line);
      }
    }
  }
  if (replacedAt < 0) return text;
  const alreadySaid = (item: ProposalItemLike): boolean => {
    const keys = new Set(instantKeys(item.resolvedTime, timezone));
    return kept.some((sentence) => (timed.length === 1 || mentionsTitle(sentence, item.title))
      && statedClockKeys(sentence).some(({ key }) => keys.has(key)));
  };
  const lines = Array.from(said).filter((item) => !alreadySaid(item)).slice(0, MAX_CARD_CLOCK_LINES).flatMap((item) => {
    const when = cardWhen(context.language, item.resolvedTime!, grounds.now, timezone);
    if (!when) return [];
    const title = item.title.length > TEMPLATE_TITLE_MAX ? `${item.title.slice(0, TEMPLATE_TITLE_MAX - 1)}…` : item.title;
    return [CARD_CLOCK[context.language].replace('{title}', title).replace('{when}', when)];
  });
  return [...kept.slice(0, replacedAt), ...lines, ...clashes.slice(0, MAX_CARD_CLOCK_LINES), ...kept.slice(replacedAt)].join(' ');
}

/*
 * The month names the cards use (V3-F06-04, small decisions 2026-12-08). The
 * phone names a date with its Arabic locale («25 نوفمبر»); the model sometimes
 * wrote the Levantine names («25 تشرين الثاني»), so the reply and the card
 * named one day two ways. The reply's are rewritten to the card's.
 *
 * A two-word name and the unambiguous one-word names anywhere; «آب»/«اب»
 * (also a word for "father") and «أيار» only right after a day number.
 */
const CARD_MONTHS: ReadonlyArray<readonly [RegExp, string]> = [
  ['كانون\\s+الثاني', 'يناير'], ['كانون\\s+الأول|كانون\\s+الاول', 'ديسمبر'],
  ['تشرين\\s+الأول|تشرين\\s+الاول', 'أكتوبر'], ['تشرين\\s+الثاني', 'نوفمبر'],
  ['شباط', 'فبراير'], ['آذار|اذار', 'مارس'], ['نيسان', 'أبريل'], ['حزيران', 'يونيو'],
  ['تموز', 'يوليو'], ['أيلول|ايلول', 'سبتمبر'],
].map(([words, card]) => [new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})(?![\\p{L}\\p{M}])`, 'gu'), card] as const);
const AFTER_DAY_NUMBER: ReadonlyArray<readonly [RegExp, string]> = [
  ['أيار|ايار', 'مايو'], ['آب|اب', 'أغسطس'],
].map(([words, card]) => [new RegExp(`(?<=[0-9٠-٩]\\s*)(?:${words})(?![\\p{L}\\p{M}])`, 'gu'), card] as const);

export function withCardMonthNames(text: string, language: ChatLanguage): string {
  if (language !== 'ar') return text;
  let named = text;
  for (const [pattern, card] of [...CARD_MONTHS, ...AFTER_DAY_NUMBER]) named = named.replace(pattern, card);
  return named;
}

/**
 * The reply the person sees: the model's when it passes, brought into line
 * with the proposal (`alignedWithProposal`) and its clocks with the cards
 * (`withCardClocks`), its month names with the cards' (`withCardMonthNames`);
 * with the missing question added when that is all it lacks; the template
 * otherwise.
 */
export function safeChatReply(reply: unknown, context: TemplateContext): { reply: string; replaced: boolean; asked: CaptureChatAsked | null } {
  const checked = checkModelReply(reply, context);
  const usable = checked.ok || checked.rejection === 'does_not_ask';
  if (!usable || typeof reply !== 'string') {
    const safe = withAskedSuffix(templateReply(context), context.language, context.proposal, false);
    return { ...safe, replaced: true };
  }
  const aligned = alignedWithProposal(reply.trim(), context).trim();
  let text = withCardMonthNames(withCardClocks(context.grounds ? groundedReply(aligned, context.grounds).trim() : aligned, context).trim(), context.language);
  if (!text) {
    const safe = withAskedSuffix(templateReply(context), context.language, context.proposal, false);
    return { ...safe, replaced: true };
  }
  const asking = itemAskingForTime(context.proposal);
  if (asking && asksForMissing(text, asking) && isQuestion(sentencesOf(text)[0] ?? '')) {
    text = `${TEMPLATES[context.language].understood} ${text}`;
  }
  const safe = withAskedSuffix(text, context.language, context.proposal, true);
  return { ...safe, replaced: checked.ok === false };
}

/* ── the reply after the proposal's shape (audit 2026-10-03 #1, #6) ── */

const SHAPE_NOTES: Readonly<Record<ChatLanguage, { goalSeed: string; goalLinkOne: string; goalLinkMany: string }>> = {
  ar: {
    goalSeed: '«{title}» أقرب إلى هدف منه إلى موعد، لذلك يظهر وحده أدناه، ويمكنك الاحتفاظ به.',
    goalLinkOne: 'اقترحنا أن يُحتسب ضمن هدفك «{goal}»، ويمكنك إزالة الربط من القائمة أدناه.',
    goalLinkMany: 'اقترحنا أن تُحتسب ضمن هدفك «{goal}»، ويمكنك إزالة الربط من القائمة أدناه.',
  },
  en: {
    goalSeed: '"{title}" sounds like a goal rather than an appointment, so it is below on its own: keep it if you want.',
    goalLinkOne: 'I suggested counting it toward your goal "{goal}" — you can remove that on the card.',
    goalLinkMany: 'I suggested counting them toward your goal "{goal}" — you can remove that on the cards.',
  },
  he: {
    goalSeed: '"{title}" נשמע כמו מטרה ולא כמו פגישה, אז הוא מופיע למטה בנפרד: אפשר לשמור אותו.',
    goalLinkOne: 'הצעתי לספור את זה למטרה "{goal}" — אפשר להסיר את זה בכרטיס.',
    goalLinkMany: 'הצעתי לספור אותם למטרה "{goal}" — אפשר להסיר את זה בכרטיסים.',
  },
};

const QUOTED_TITLE = /«([^»]{1,120})»|"([^"]{1,120})"|“([^”]{1,120})”/g;

function clippedTitle(title: string): string {
  return title.length > TEMPLATE_TITLE_MAX ? `${title.slice(0, TEMPLATE_TITLE_MAX - 1)}…` : title;
}

type ShapeProposal = {
  items: ReadonlyArray<ProposalItemLike & { goalLink?: { title: string } }>;
  seeds?: ReadonlyArray<{ kind: string; summary: string }>;
  noCommitmentReason?: CaptureProposalContract['noCommitmentReason'];
};

export interface ShapeContext {
  language: ChatLanguage;
  /** What the model returned, before the boundary read it: its titles only are read. */
  modelItems: readonly unknown[];
  proposal: ShapeProposal | null;
  /** The list the person saw before this message, so a note already given is not given again. */
  previous: ShapeProposal | null;
  updated?: boolean;
}

/**
 * The reply brought into line with the list the boundary actually proposes
 * (`proposalShape`): a sentence naming, in quotes, something of the model's
 * that is no longer a card — "learn React" taken off the timed list — goes;
 * and what was done instead is said once, from the proposal, never from the
 * model: the goal offered below on its own, the goal the items may count
 * toward. A reply left with nothing is the template.
 */
export function withShapeNoted(reply: string, context: ShapeContext): string {
  const cards = (context.proposal?.items ?? []).map((item) => contentWords(item.title));
  const offTheList = context.modelItems.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const titles = [record.title, record.appTitle].filter((title): title is string => typeof title === 'string' && title.trim().length > 0);
    const kept = titles.some((title) => contentWords(title).some((word) => cards.some((card) => card.some((candidate) => sameWord(word, candidate)))));
    return kept ? [] : titles.map((title) => contentWords(title));
  });
  const namesOffTheList = (sentence: string) => Array.from(sentence.slice(0, CHAT_REPLY_SCAN_LIMIT).matchAll(QUOTED_TITLE)).some((match) => {
    const words = contentWords(match[1] ?? match[2] ?? match[3] ?? '');
    return words.length > 0 && offTheList.some((title) => words.some((word) => title.some((candidate) => sameWord(word, candidate))))
      && !cards.some((card) => words.some((word) => card.some((candidate) => sameWord(word, candidate))));
  });
  const seedTitles = (context.proposal?.seeds ?? []).map((seed) => contentWords(seed.summary));
  const namesSeedAsTimed = (sentence: string) => statesClock(sentence)
    && Array.from(sentence.slice(0, CHAT_REPLY_SCAN_LIMIT).matchAll(QUOTED_TITLE)).some((match) => {
      const words = contentWords(match[1] ?? match[2] ?? match[3] ?? '');
      return words.length > 0 && seedTitles.some((title) => words.some((word) => title.some((candidate) => sameWord(word, candidate))));
    });
  const sentences = sentencesOf(reply);
  const remaining = sentences.filter((sentence) => !namesSeedAsTimed(sentence)
    && (offTheList.length === 0 || !namesOffTheList(sentence)));
  // What is left after a sentence went names no card («أكّد من تحت.» alone):
  // the template says the list instead.
  const kept = remaining.length === sentences.length || new RegExp(QUOTED_TITLE.source).test(remaining.join(' '))
    ? remaining.join(' ')
    : '';

  const notes: string[] = [];
  const table = SHAPE_NOTES[context.language];
  const before = new Set((context.previous?.seeds ?? []).filter((seed) => seed.kind === 'possible_goal').map((seed) => seed.summary));
  for (const seed of context.proposal?.seeds ?? []) {
    if (seed.kind === 'possible_goal' && !before.has(seed.summary)) notes.push(table.goalSeed.replace('{title}', clippedTitle(seed.summary)));
  }
  const linkedBefore = new Set((context.previous?.items ?? []).flatMap((item) => (item.goalLink ? [item.goalLink.title] : [])));
  const linkedNow = Array.from(new Set((context.proposal?.items ?? []).flatMap((item) => (item.goalLink ? [item.goalLink.title] : []))));
  for (const goal of linkedNow) {
    if (linkedBefore.has(goal)) continue;
    const count = (context.proposal?.items ?? []).filter((item) => item.goalLink?.title === goal).length;
    notes.push((count > 1 ? table.goalLinkMany : table.goalLinkOne).replace('{goal}', clippedTitle(goal)));
  }

  const text = kept.trim() || (notes.length > 0 || remaining.length !== sentences.length
    ? templateReply({ language: context.language, proposal: context.proposal, ...(context.updated ? { updated: true } : {}) })
    : '');
  if (notes.length === 0) return text;
  const ended = /[.!?؟。…]$/.test(text) ? text : `${text}.`;
  return `${ended} ${notes.join(' ')}`.trim();
}

/* ── weekly, once the end is known (audit 2026-10-03 review, orchestrator's decision) ── */

const WEEKLY_OFFER: Readonly<Record<ChatLanguage, string>> = {
  ar: 'إن أردته كل أسبوع، فأخبرنا متى ينتهي.',
  en: 'If you want it every week, tell me what time it ends.',
  he: 'אם רוצים את זה כל שבוע, ספרו לי עד איזו שעה זה.',
};

type WeeklyLike = { items: ReadonlyArray<{ needsClarification?: boolean; recurrenceHint?: { weekdays?: number[]; start?: string; end?: string } | null; weeklyBlock?: unknown }> };

/**
 * Whether the list holds a repeat over several days that it cannot keep as
 * weekly yet — "every Tuesday and Thursday at 7 PM": an hour, no end, so no
 * weekly block to offer — and nothing on it is still being asked about.
 * One day ("every Friday at 8pm take out the trash") is a one-off the person
 * can keep weekly from its own card; it gets no line (round 2).
 */
function multiDayWithoutEnd(proposal: WeeklyLike | null): boolean {
  const items = proposal?.items ?? [];
  if (items.length === 0 || items.some((item) => item.needsClarification)) return false;
  const open = items.filter((item) => Boolean(item.recurrenceHint?.start) && !item.recurrenceHint?.end && !item.weeklyBlock);
  const byStart = new Map<string, number>();
  for (const item of open) byStart.set(item.recurrenceHint!.start!, (byStart.get(item.recurrenceHint!.start!) ?? 0) + 1);
  return open.some((item) => (item.recurrenceHint?.weekdays?.length ?? 0) > 1) || Array.from(byStart.values()).some((count) => count > 1);
}

/** The reply already asks for the end, or already talks of every week. */
const SAYS_WEEKLY = new RegExp([
  '\\b(?:until|till|ends?|ending|finish(?:es)?|every\\s+week|weekly)\\b',
  'بتخلص|بيخلص|بتخلّص|بيخلّص|لأي ساعة|لاي ساعة|لحد أي|لحد اي|كل أسبوع|كل اسبوع|أسبوعي|اسبوعي',
  'متى\\s+ينتهي|متى\\s+تنتهي|حتى\\s+(?:أي|اي)\\s+ساعة|إلى\\s+(?:أي|اي)\\s+ساعة',
  'עד איזו|מתי זה נגמר|מתי נגמר|כל שבוע|שבועי',
].join('|'), 'iu');

/**
 * "Every Tuesday and Thursday at 7 PM" is this week's sessions — a weekly
 * block needs an end, and none is ever invented. So the reply says, once,
 * what makes it weekly: the hour it ends. Not when the reply already asks,
 * not while anything on the list is still asked about, and said again only
 * when the list it applied to is gone.
 */
export function withWeeklyOffer(
  reply: string,
  language: ChatLanguage,
  proposal: WeeklyLike | null,
  previous: WeeklyLike | null,
  alreadySaid = '',
): string {
  if (!multiDayWithoutEnd(proposal) || multiDayWithoutEnd(previous)
    || SAYS_WEEKLY.test(`${reply}\n${alreadySaid}`.slice(0, CHAT_REPLY_SCAN_LIMIT))) return reply;
  const offer = WEEKLY_OFFER[language];
  const text = reply.trim();
  if (!text) return offer;
  const sentences = sentencesOf(text);
  const last = sentences[sentences.length - 1];
  // Before a closing question, so the question stays the last thing said.
  if (last && isQuestion(last)) return [...sentences.slice(0, -1), offer, last].join(' ');
  return `${/[.!?؟。…]$/.test(text) ? text : `${text}.`} ${offer}`;
}

/**
 * Every fixed Arabic sentence this module writes, with its slots unfilled:
 * what `tests/i18n/serverArabicRegister.test.ts` holds to simplified MSA
 * (owner decision 2026-12-08). The model's own replies are steered by
 * `chatPrompt`, not by this list.
 */
export const ARABIC_CHAT_COPY: readonly string[] = Object.freeze([
  ...Object.values(TEMPLATES.ar),
  ...Object.values(QUESTIONS.ar),
  TIME_UNCLEAR.ar.lead,
  TIME_UNCLEAR.ar.question,
  SETTLED_NOTE.ar,
  ...Object.values(SHAPE_NOTES.ar),
  WEEKLY_OFFER.ar,
]);
