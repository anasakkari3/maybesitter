/**
 * No string the app or a push can say blames the person (launch lane
 * `return`).
 *
 * Somebody who comes back after days away is at the moment people give up on
 * an app, and «فاتك أكثر من مرة» is the sentence that does it. So the words
 * that keep score — missed, failed, late, "you didn't" — are refused in all
 * three languages, over every string in the bundles, nested ones included.
 * `tests/mobile/latenessCopy.test.ts` guards the one word "overdue"; this is
 * its wider sibling.
 *
 * An exemption is a key and a reason, and must still contain the word, so one
 * that has gone stale fails rather than widening the hole.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import ar from '../locales/ar.json';
import en from '../locales/en.json';
import he from '../locales/he.json';

type Lang = 'ar' | 'en' | 'he';
const BUNDLES: Record<Lang, unknown> = { ar, en, he };

/** Arabic harakat, which spell the same word two ways. */
const bare = (text: string) => text.replace(/[ً-ْ]/g, '');
const A = '\\u0621-\\u064A';

const BLAME: Record<Lang, RegExp> = {
  // «فات» as a verb of the person's: not «ملفات» or «إضافات», which end in the
  // same letters; and the late, the failed, the neglected, the not-done-by-you.
  ar: new RegExp(`(?<![${A}])[وف]?(فات(ك|كم|ته|تك|تها)?|فائت(ة|ك)?|متاخر(ا|ة)?|متأخر(ا|ة)?|تأخرت|تاخرت|فشل(ت)?|أهملت|قصرت|نسيت|تجاهلت)(?![${A}])|(?<![${A}])لم (تنجز|تكمل|تفعل|تنه|تتصرف|تلتزم|تقم)(?![${A}])`),
  en: /\b(miss(ed|es)|overdue|fail(ed|s|ure|ing)?|late|neglect\w*|f[ae]ll(en|ing)? behind|behind schedule|you (did ?n[o'’]t|never|forgot|have ?n[o'’]t (done|finished|started|completed)|should have))\b/i,
  he: /התפספס|יתפספס|פספס|באיחור|מאוחר|איחרת|נכשל|כישלון|הזנחת|שכחת|התעלמת(?!י)|לא (עשית|סיימת|טיפלת|השלמת|התחלת)/,
};

const EXEMPT: Record<Lang, Record<string, string>> = {
  ar: {
    obWelcomeCard2: 'the promise itself: it quotes the word to deny it',
    obRoutineSleepLate: 'a bedtime',
    dropHint: 'says it is not one',
    confirmDropBody: 'says it is not one',
    authForgotPassword: 'a password',
  },
  en: {
    obWelcomeCard2: 'the promise itself: it quotes the word to deny it',
    obRoutineSleepLate: 'a bedtime',
    obSetupDayChip2: 'the person’s own words about when their day starts',
    zImpactEvening: 'a late evening, about the night before an event',
    notifExactDenied: 'Android’s delivery, not the person',
    trustReportCategory_reliability: 'a fault of the app, reported by the person',
    dropHint: 'says it is not one',
    confirmDropBody: 'says it is not one',
  },
  he: {
    obWelcomeCard2: 'the promise itself: it quotes the word to deny it',
    obRoutineSleepLate: 'a bedtime',
    obSetupDayChip2: 'the person’s own words about when their day starts',
    zImpactEvening: 'a late evening, about the night before an event',
    trustReportCategory_reliability: 'a fault of the app, reported by the person',
    dropHint: 'says it is not one',
    confirmDropBody: 'says it is not one',
    authForgotPassword: 'a password',
    aiServiceUnavailable: '"later", about when to try again',
    obAboutReviewNone: '"later", about when to add more',
    icsFeedsErrUnavailable: '"later", about when to try again',
    xSortEarliest: 'a sort order',
    xSortLatest: 'a sort order',
    m5MonitorInfo: 'what the app promises not to miss',
  },
};

function strings(value: unknown, path = '', out: Record<string, string> = {}): Record<string, string> {
  if (typeof value === 'string') out[path] = value;
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) strings(child, path ? `${path}.${key}` : key, out);
  }
  return out;
}

describe.each(['ar', 'en', 'he'] as const)('%s', (lang) => {
  const all = strings(BUNDLES[lang]);

  it('says nothing that blames the person', () => {
    expect(Object.keys(all).length).toBeGreaterThan(500);
    const blaming = Object.entries(all)
      .filter(([key, text]) => !(key in EXEMPT[lang]) && BLAME[lang].test(bare(text)))
      .map(([key, text]) => `${key}: ${text}`);
    expect(blaming).toEqual([]);
  });

  it('exempts nothing that no longer needs it', () => {
    const stale = Object.keys(EXEMPT[lang]).filter((key) => !BLAME[lang].test(bare(all[key] ?? '')));
    expect(stale).toEqual([]);
  });
});

describe('the words it refuses', () => {
  it.each([
    ['ar', 'فاتك أكثر من مرة في المساء'], ['ar', 'إذا فاتتك مرّة'], ['ar', 'لم تُنجز شيئًا بعد'], ['ar', 'أنت متأخّر'], ['ar', 'وفاتتك'],
    ['en', 'You missed it'], ['en', 'You didn’t finish'], ['en', "You didn't start"], ['en', 'You fell behind'], ['en', "You haven't started"], ['en', 'It is late'],
    ['he', 'זה התפספס'], ['he', 'דברים שלא טיפלת בהם'], ['he', 'עדיין לא סיימת כלום'],
  ] as [Lang, string][])('%s: %s', (lang, text) => {
    expect(BLAME[lang].test(bare(text))).toBe(true);
  });

  it.each([
    ['ar', 'ملفات كثيرة'], ['ar', 'الإضافات'], ['ar', 'اقترب موعد تسليمه'],
    ['en', 'Translate'], ['en', 'Its deadline is close'], ['en', 'Later today'],
    ['he', 'המועד האחרון קרוב'],
  ] as [Lang, string][])('and leaves alone %s: %s', (lang, text) => {
    expect(BLAME[lang].test(bare(text))).toBe(false);
  });
});

/** The lines the server words for the phone's lock screen. */
it.each(['push/watcherAlert.ts', 'push/pushService.ts', 'services/dailyPlan/planReadyPush.ts', 'services/reminders/hardReminderJob.ts'])(
  'a push from lib/%s blames nobody',
  (file) => {
    const source = readFileSync(join(__dirname, '../../../../lib', file), 'utf8');
    const said = (source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/console\.\w+\([^\n]*/g, '').match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) ?? [])
      // Sentences, not codes and paths: something with a space in it.
      .filter((text) => /\s/.test(text));
    for (const text of said) for (const lang of ['ar', 'he', 'en'] as const) {
      expect([text, BLAME[lang].test(bare(text))]).toEqual([text, false]);
    }
  },
);

it('the entry on Today carries no count: it is a door, not a debt', () => {
  for (const bundle of [ar, en, he]) expect(bundle.unhandledEntry).not.toMatch(/[{}\d#]/);
});
