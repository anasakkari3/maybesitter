/**
 * The dialect markers that Arabic written *by* the server must not contain.
 *
 * Since the owner decision of 2026-12-08 the app's Arabic is simplified
 * Modern Standard Arabic (`mobile/src/i18n/ARABIC_STYLE_GUIDE.md`), and
 * `mobile/src/i18n/__tests__/arabicRegister.test.ts` refuses dialect in the
 * app bundle. The server writes Arabic too: chat replies, pushes, plan notes,
 * learned-pattern sentences, goal steps. These are the same markers, so both
 * halves of the product are held to one line:
 *
 *   - `tests/i18n/serverArabicRegister.test.ts` runs every server template
 *     through `arabicDialectMarkers`;
 *   - goal steps a model writes are asked for again when they come back in
 *     dialect (`hasDialectArabic`, `lib/services/mobile/goalStepModel.ts`).
 *
 * This is about output only. What people type is read in any dialect, and the
 * parsers and lexicons that read it (`src/extraction/**`, the chat's clause
 * and time readers) keep their Levantine words on purpose.
 *
 * Kept in step with the mobile test by hand: the lists are copied from it.
 * Diacritics are stripped before matching, so «بدّك» and «بدك» are one word.
 */

/** Names that follow «عم» as "uncle", so «عم أحمد» is not the progressive «عم». */
const UNCLE_NAMES: readonly string[] = Object.freeze([
  'أحمد', 'احمد', 'أسامة', 'اسامة', 'أكرم', 'أنس', 'أيمن', 'أمين', 'إبراهيم', 'ابراهيم', 'يوسف', 'يحيى', 'يزن', 'ياسر', 'يعقوب',
  'تامر', 'توفيق', 'نبيل', 'نادر', 'ناصر', 'نزار', 'نعيم', 'بسام', 'باسم', 'بشير', 'بلال',
]);

/** Arabic letters, without the harakat (those are stripped first). */
const L = '\\u0621-\\u063A\\u0641-\\u064A';
const DIACRITICS = /[ً-ْٰ]/g;

/** A whole word, with an optional و-/ف- in front: «ومش», «فبدك». */
const word = (alternatives: readonly string[]): RegExp =>
  new RegExp(`(?<![${L}])[وف]?(${alternatives.join('|')})(?![${L}])`);

/** Levantine words with no place in MSA copy (written without harakat). */
export const DIALECT_WORDS: readonly string[] = Object.freeze([
  'إشي', 'اشي', 'إشيين', 'هلق', 'هلأ', 'شو', 'شوي', 'شوية', 'مش', 'هاد', 'هاي', 'هدول', 'هيك', 'هيدا', 'هيدي',
  'بدك', 'بدي', 'بده', 'بدها', 'بدنا', 'بدكم', 'لسا', 'لسه', 'كمان', 'بعدين', 'هون', 'ليش', 'إمتى', 'امتى',
  'اللي', 'يلي', 'بكرا', 'بكرة', 'مبارح', 'عشان', 'منشان', 'زي', 'متل', 'لحد', 'كتير', 'كتار', 'منيح', 'منيحة',
  'فاضي', 'فاضية', 'رح', 'إنت', 'انت', 'إلك', 'تاني', 'تانية', 'كيفك', 'شغلة', 'بضل', 'زبط', 'بزبط', 'مرق',
  'خلي', 'خليه', 'خليها', 'شيل', 'شيلها', 'بس', 'ياه', 'ياها', 'احكي', 'بحكي', 'يلا',
  // Beyond the mobile list: the server's old Levantine templates used these.
  'إيمتى', 'ايمتى', 'إشيا', 'احكيلي', 'بالزبط', 'عالساعة', 'ونص', 'ضل', 'ضلوا', 'لحال', 'أكتر', 'الجاي',
  // …and the goal-step answers recorded in Levantine (CL3, 2026-09-26).
  'بلش', 'حدا', 'حلو', 'حلوة',
  // …and the parts of the day and the card the old replies said («الصبح ولا المسا», «من الكرت»).
  // Whole words: «المساء» and «الصباح» are MSA and do not match.
  'الصبح', 'بالصبح', 'المسا', 'بالمسا', 'كرت', 'الكرت', 'بالكرت', 'كروت', 'الكروت',
]);

/** b-prefixed present tense («بتقدر», «بنحفظ»). */
export const B_PRESENT: readonly string[] = Object.freeze([
  'بتقدر', 'بنقدر', 'بيقدر', 'بيفتح', 'بتفتح', 'بيرجع', 'بترجع', 'بنرجع', 'بيبين', 'بتبين', 'بيضل', 'بتضل',
  'بيصير', 'بتصير', 'بنحفظ', 'بينحفظ', 'بتنحفظ', 'بنضيف', 'بيضيف', 'بتضيف', 'بنشوف', 'بيشوف', 'بتشوفه',
  'بيعرف', 'بنعرفه', 'بيمسح', 'بيحذف', 'بينحذف', 'بنرسل', 'بنبعت', 'بيوصل', 'بيسأل', 'بيسألك', 'بتحكي',
  'بتحكيه', 'بتكتب', 'بتكتبه', 'بتختار', 'بتختاره', 'بتعمل', 'بيعمله', 'بتحب', 'بيفهم', 'بنفهم', 'بنفهمها',
  'بيقرا', 'بنقرا', 'بتقرا', 'بيستنى', 'بتستنى', 'بيطلع', 'بتطلع', 'بياخد', 'بتاخد', 'بيجي', 'بتيجي', 'بنحط',
  'بيحط', 'بنخلي', 'بتخلي', 'بيتذكر', 'بيتذكره', 'بيلاقي', 'بتلاقي', 'بيناسبك', 'بناسبك', 'بيهمك', 'بتهمك',
  'بيزعجك', 'بيرن', 'بيروح', 'بتروح', 'بتنحسب', 'بيرتب', 'بيرتبه', 'بيذكرك', 'بنذكرك', 'بيقترح', 'بنقترح',
  'بيلغي', 'بنلغي', 'بيستعمل', 'بتستعمل', 'بنستعمل', 'بيوقف', 'بنوقف', 'بيمسك',
  // Beyond the mobile list: the server's old Levantine templates used these.
  'بيتعارض', 'بيقول', 'بتتابعه', 'بتخلص', 'بتأجل', 'بتأجله', 'بيزبط', 'بتحتاجه', 'بتعرف', 'بيخلص', 'بتشتغل',
]);

/** م(ن)-prefixed first person plural («منعمل», «منحفظ»). */
export const MN_PRESENT: readonly string[] = Object.freeze([
  'منعمل', 'منعملها', 'منحفظ', 'منحطه', 'منحط', 'منبلش', 'منرتب', 'منرتبلك', 'منعرف', 'منقدر', 'منعطيك',
  'منستعمل', 'منخلي', 'منكمل', 'منبعت', 'منبعتلك', 'منسأل', 'منقرأ', 'منشوف', 'منرجع', 'منضيف',
]);

const DIALECT: readonly { name: string; re: RegExp }[] = Object.freeze([
  { name: 'dialect word', re: word(DIALECT_WORDS) },
  { name: 'b- present tense', re: word(B_PRESENT) },
  { name: 'mn- first person plural', re: word(MN_PRESENT) },
  // «عم بسمعك», «عم نجهّز»: the progressive particle before a present verb.
  // Not «عم أحمد» (an uncle): a name after «عم» is not a verb.
  { name: '«عم» + verb', re: new RegExp(`(?<![${L}])عم\\s+(?!(?:${UNCLE_NAMES.join('|')})(?![${L}]))[بيتنأ][${L}]{2,}`) },
  // «نص ساعة»: MSA says «نصف ساعة». Only before «ساعة»: «النصّ» (the text) is MSA.
  { name: '«نص» (half)', re: new RegExp(`(?<![${L}])[وب]?نص\\s+ساع[ةه](?![${L}])`) },
  // «من تحت»: MSA says «أدناه». Only the phrase: «تحت» alone is MSA.
  { name: '«من تحت»', re: new RegExp(`(?<![${L}])من\\s+تحت(?![${L}])`) },
  // «هالأسبوع», «بهالجلسة»: the spoken demonstrative prefix («هالة» is a word).
  { name: '«هال-» demonstrative', re: new RegExp(`(?<![${L}])[وفبل]?هال(?!ة(?![${L}])|ك(?![${L}]))[${L}]{2,}`) },
  // «تشوفه», «نشوف», «شوف»: the spoken verb for "see"; MSA copy says «ترى»/«اعرض».
  { name: '«شاف» (see)', re: new RegExp(`(?<![${L}])[وف]?[تينأب]?شوف[${L}]{0,3}(?![${L}])`) },
  // «التلفون», «إيميلك»: spoken loanwords; the glossary says «الهاتف», «البريد الإلكتروني».
  { name: 'spoken loanword', re: new RegExp(`(?<![${L}])[وفبل]?(?:ال)?(?:تلفون|[إا]يميل|موبايل)[${L}]{0,3}(?![${L}])`) },
]);

/**
 * Every dialect marker in a text, as `kind «word»`; empty for MSA. Text in
 * other scripts and anything inside «…» quotes that came from the person
 * (a title) is the caller's to leave out.
 */
export function arabicDialectMarkers(text: string): string[] {
  const plain = text.replace(DIACRITICS, '');
  return DIALECT.flatMap(({ name, re }) => {
    const match = plain.match(re);
    return match ? [`${name} «${match[0].trim()}»`] : [];
  });
}

/**
 * The app's voice (ARABIC_STYLE_GUIDE.md): «نحن» when the app acts, impersonal
 * otherwise, never the first person singular («أنا هنا», «سأضيفه»). Kept apart
 * from the dialect markers because it is not dialect: a goal step the model
 * writes is not asked for again for it.
 */
const SINGULAR_VOICE: readonly { name: string; re: RegExp }[] = Object.freeze([
  { name: 'first person «أنا»', re: new RegExp(`(?<![${L}])[وف]?[أا]نا(?![${L}])`) },
  // Not «سأل» (to ask: «سألناك»).
  { name: 'first person future «سأ-»', re: new RegExp(`(?<![${L}])[وف]?سأ(?!ل)[${L}]{2,}`) },
  { name: 'first person «لا أستطيع»', re: new RegExp(`(?<![${L}])(?:لا|لن)\\s+(?:أستطيع|أقدر|أتمكن)(?![${L}])`) },
]);

/** Every first-person-singular marker in a text the app writes; empty in the app's voice. */
export function arabicVoiceMarkers(text: string): string[] {
  const plain = text.replace(DIACRITICS, '');
  return SINGULAR_VOICE.flatMap(({ name, re }) => {
    const match = plain.match(re);
    return match ? [`${name} «${match[0].trim()}»`] : [];
  });
}

/** True when Arabic text reads as spoken dialect rather than simplified MSA. */
export function hasDialectArabic(text: string): boolean {
  return arabicDialectMarkers(text).length > 0;
}
