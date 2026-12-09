/**
 * The Arabic copy is simplified Modern Standard Arabic (owner decision
 * 2026-12-08, ARABIC_STYLE_GUIDE.md).
 *
 * Until then the bundle was spoken Levantine («إشي», «هلّق», «عم بسمعك», «شو»,
 * «بدك», «مش», «هاد», «منعمل»), and every Arabic speaker outside the Levant who
 * saw it said "this is not how we say things". This test used to refuse MSA;
 * it now refuses the dialect, so a single Levantine string put back in
 * `ar.json` fails here.
 *
 * Diacritics are stripped before matching, so «بدّك» and «بدك», «هلّق» and
 * «هلق», «لسّا» and «لسا» are one word each.
 */
import { describe, expect, it } from '@jest/globals';
import ar from '../locales/ar.json';
import en from '../locales/en.json';
import he from '../locales/he.json';

type Bundle = Record<string, unknown>;

/** Arabic letters, without the harakat (those are stripped first). */
const L = '\\u0621-\\u063A\\u0641-\\u064A';
const DIACRITICS = /[ً-ْٰ]/g;

/** A whole word, with an optional و-/ف- in front: «ومش», «فبدك». */
const word = (alternatives: readonly string[]) =>
  new RegExp(`(?<![${L}])[وف]?(${alternatives.join('|')})(?![${L}])`);

/** Levantine words with no place in MSA UI copy (written without harakat). */
const DIALECT_WORDS = [
  'إشي', 'اشي', 'إشيين', 'هلق', 'هلأ', 'شو', 'شوي', 'شوية', 'مش', 'هاد', 'هاي', 'هدول', 'هيك', 'هيدا', 'هيدي',
  'بدك', 'بدي', 'بده', 'بدها', 'بدنا', 'بدكم', 'لسا', 'لسه', 'كمان', 'بعدين', 'هون', 'ليش', 'إمتى', 'امتى',
  'اللي', 'يلي', 'بكرا', 'بكرة', 'مبارح', 'عشان', 'منشان', 'زي', 'متل', 'لحد', 'كتير', 'كتار', 'منيح', 'منيحة',
  'فاضي', 'فاضية', 'رح', 'إنت', 'انت', 'إلك', 'تاني', 'تانية', 'كيفك', 'شغلة', 'بضل', 'زبط', 'بزبط', 'مرق',
  'خلي', 'خليه', 'خليها', 'شيل', 'شيلها', 'بس', 'ياه', 'ياها', 'احكي', 'بحكي', 'يلا',
];

/** b-prefixed present tense («بتقدر», «بنحفظ»), the ones this bundle used. */
const B_PRESENT = [
  'بتقدر', 'بنقدر', 'بيقدر', 'بيفتح', 'بتفتح', 'بيرجع', 'بترجع', 'بنرجع', 'بيبين', 'بتبين', 'بيضل', 'بتضل',
  'بيصير', 'بتصير', 'بنحفظ', 'بينحفظ', 'بتنحفظ', 'بنضيف', 'بيضيف', 'بتضيف', 'بنشوف', 'بيشوف', 'بتشوفه',
  'بيعرف', 'بنعرفه', 'بيمسح', 'بيحذف', 'بينحذف', 'بنرسل', 'بنبعت', 'بيوصل', 'بيسأل', 'بيسألك', 'بتحكي',
  'بتحكيه', 'بتكتب', 'بتكتبه', 'بتختار', 'بتختاره', 'بتعمل', 'بيعمله', 'بتحب', 'بيفهم', 'بنفهم', 'بنفهمها',
  'بيقرا', 'بنقرا', 'بتقرا', 'بيستنى', 'بتستنى', 'بيطلع', 'بتطلع', 'بياخد', 'بتاخد', 'بيجي', 'بتيجي', 'بنحط',
  'بيحط', 'بنخلي', 'بتخلي', 'بيتذكر', 'بيتذكره', 'بيلاقي', 'بتلاقي', 'بيناسبك', 'بناسبك', 'بيهمك', 'بتهمك',
  'بيزعجك', 'بيرن', 'بيروح', 'بتروح', 'بتنحسب', 'بيرتب', 'بيرتبه', 'بيذكرك', 'بنذكرك', 'بيقترح', 'بنقترح',
  'بيلغي', 'بنلغي', 'بيستعمل', 'بتستعمل', 'بنستعمل', 'بيوقف', 'بنوقف', 'بيمسك',
];

/** م(ن)-prefixed first person plural («منعمل», «منحفظ»). */
const MN_PRESENT = [
  'منعمل', 'منعملها', 'منحفظ', 'منحطه', 'منحط', 'منبلش', 'منرتب', 'منرتبلك', 'منعرف', 'منقدر', 'منعطيك',
  'منستعمل', 'منخلي', 'منكمل', 'منبعت', 'منبعتلك', 'منسأل', 'منقرأ', 'منشوف', 'منرجع', 'منضيف',
];

const DIALECT: readonly { name: string; re: RegExp }[] = [
  { name: 'dialect word', re: word(DIALECT_WORDS) },
  { name: 'b- present tense', re: word(B_PRESENT) },
  { name: 'mn- first person plural', re: word(MN_PRESENT) },
  // «عم بسمعك», «عم نجهّز»: the progressive particle before a verb.
  { name: '«عم» + verb', re: new RegExp(`(?<![${L}])عم\\s+[بيتنأ][${L}]+`) },
  // «هالأسبوع», «بهالجلسة»: the spoken demonstrative prefix («هالة» is a word).
  { name: '«هال-» demonstrative', re: new RegExp(`(?<![${L}])[وفبل]?هال(?!ة(?![${L}])|ك(?![${L}]))[${L}]{2,}`) },
  // «تشوفه», «نشوف», «شوف»: the spoken verb for "see"; MSA copy says «ترى»/«اعرض».
  { name: '«شاف» (see)', re: new RegExp(`(?<![${L}])[وف]?[تينأب]?شوف[${L}]{0,3}(?![${L}])`) },
  // «التلفون», «إيميلك»: spoken loanwords; the glossary says «الهاتف», «البريد الإلكتروني».
  { name: 'spoken loanword', re: new RegExp(`(?<![${L}])[وفبل]?(?:ال)?(?:تلفون|[إا]يميل|موبايل)[${L}]{0,3}(?![${L}])`) },
];

/**
 * Keys allowed a match, each with the reason. The product-contract words that
 * used to be dialect («لسّا») were replaced by the owner on 2026-12-08, and
 * «احكيها», the capture feature's name, matches nothing here. The Must push,
 * which the server sends with the same words (`notifHardTitle`/`notifHardBody`,
 * held equal by `tests/reminders/hardReminderJob.test.ts`), moved to MSA on
 * both sides. Empty, and the check below keeps any future entry honest.
 */
const ALLOWED: Readonly<Record<string, string>> = {};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : []);

function dialectIn(bundle: Bundle): string[] {
  return Object.entries(bundle).flatMap(([key, value]) => {
    if (key in ALLOWED) return [];
    return strings(value).flatMap((text) => {
      const plain = text.replace(DIACRITICS, '');
      return DIALECT.filter(({ re }) => re.test(plain)).map(({ name, re }) => `${key} (${name} «${plain.match(re)![0].trim()}»)`);
    });
  });
}

describe('Arabic register', () => {
  it('no Arabic string is written in spoken dialect', () => {
    expect(dialectIn(ar as Bundle)).toEqual([]);
  });

  it('allows only keys that still need it, so an exemption cannot outlive its reason', () => {
    const bundle = ar as Bundle;
    const stale = Object.keys(ALLOWED).filter((key) => {
      const plain = strings(bundle[key]).join(' ').replace(DIACRITICS, '');
      return !DIALECT.some(({ re }) => re.test(plain));
    });
    expect(stale).toEqual([]);
  });

  // The patterns themselves, so a refactor of this file cannot quietly turn
  // the check above into a no-op.
  it('refuses each kind of dialect marker and passes plain MSA', () => {
    const refused = [
      'لسّا ما في إشي.',
      'شو بدك تعمل هلّق؟',
      'هاد مش التزام.',
      'عم بسمعك.',
      'جرّب كمان مرّة بعدين.',
      'بيبيّن هون.',
      'منعمل خطة هالأسبوع.',
      'اللي بتكتبه بضل معك.',
      'افتح التطبيق تشوفه.',
      'من هذا التلفون ومن حسابك.',
      'وافقت عليه من إيميلك.',
    ];
    for (const text of refused) expect({ text, found: dialectIn({ k: text }).length > 0 }).toEqual({ text, found: true });

    const passed = [
      'لا شيء حتى الآن.',
      'ماذا تريد أن تفعل الآن؟',
      'هذا ليس التزامًا بعد.',
      'جارٍ الاستماع.',
      'حاول مرة أخرى لاحقًا.',
      'يظهر هنا.',
      'نعدّ خطة هذا الأسبوع.',
      'ما تكتبه يبقى معك.',
      'افتح التطبيق لتراه.',
      'من هذا الهاتف ومن بريدك الإلكتروني.',
      'وضع الهدوء مفعّل منذ منتصف الليل في المنزل.',
      'احكيها',
      'بيانات حسابك بتاريخ اليوم بين 9 و10.',
    ];
    for (const text of passed) expect({ text, found: dialectIn({ k: text }) }).toEqual({ text, found: [] });
  });
});

describe('explanatory bodies are one short line', () => {
  const sentences = (text: string) => text.split(/[.!?؟](\s|$)/).filter((part) => part && part.trim().length > 0).length;

  for (const [locale, bundle] of Object.entries({ ar, en, he }) as [string, Bundle][]) {
    for (const key of ['calendarReadBody', 'calendarWriteBody', 'calendarDisconnectBody', 'calendarDeclinedNote']) {
      it(`${locale}: ${key} is one sentence`, () => {
        expect({ key, sentences: sentences(String(bundle[key])) }).toEqual({ key, sentences: 1 });
      });
    }

    // UAT 2026-09-27 (#17): the second sentence of each of these restated the
    // title, the button under it, or a line elsewhere on the same screen.
    for (const key of ['obConsentLede', 'aiDisclosure', 'aiDisclosureKept', 'xModesBody', 'xNoContext', 'xNoLearning', 'planEmptyBodyReady']) {
      it(`${locale}: ${key} is one sentence`, () => {
        expect({ key, sentences: sentences(String(bundle[key])) }).toEqual({ key, sentences: 1 });
      });
    }

    // The title already asks what MaybeSitter may use; the lede said it back.
    it(`${locale}: the consent lede does not repeat the consent title`, () => {
      expect(String(bundle.obConsentTitle)).toContain('MaybeSitter');
      expect(String(bundle.obConsentLede)).not.toContain('MaybeSitter');
    });

    // A consent's words (personalizationConsentCopy.test.ts holds every claim);
    // the claims stay, the repetition goes. It was 228 characters in Arabic.
    it(`${locale}: trustPersonalizationBody says its claims and no more`, () => {
      const limit = locale === 'en' ? 200 : 150;
      expect(String(bundle.trustPersonalizationBody).length).toBeLessThanOrEqual(limit);
    });
  }
});
