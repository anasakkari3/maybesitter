import { describe, expect, it } from '@jest/globals';
import { tFor } from '../index';

// Arabic has six plural categories and Hebrew three. The old `fill()` copy
// («تأكيد {n} التزامات») was right for 3–10 and wrong everywhere else. Each row
// below is a count that used to read as broken Arabic.

const ARABIC_INDIC = /[٠-٩۰-۹]/;

describe('confirmN', () => {
  const arabic: Record<number, string> = {
    0: 'لا يوجد ما يُؤكَّد',
    1: 'تأكيد التزام واحد',
    2: 'تأكيد التزامين',
    3: 'تأكيد 3 التزامات',
    11: 'تأكيد 11 التزامًا',
    100: 'تأكيد 100 التزام',
  };
  const hebrew: Record<number, string> = {
    0: 'אין מה לאשר',
    1: 'אישור התחייבות אחת',
    2: 'אישור שתי התחייבויות',
    3: 'אישור 3 התחייבויות',
    11: 'אישור 11 התחייבויות',
    100: 'אישור 100 התחייבויות',
  };

  const t = { ar: tFor('ar'), he: tFor('he'), en: tFor('en') };

  for (const [n, expected] of Object.entries(arabic)) {
    it(`renders Arabic for n=${n}`, () => {
      expect(t.ar('confirmN', { n: Number(n) })).toBe(expected);
    });
  }

  for (const [n, expected] of Object.entries(hebrew)) {
    it(`renders Hebrew for n=${n}`, () => {
      expect(t.he('confirmN', { n: Number(n) })).toBe(expected);
    });
  }

  it('uses Latin digits in Arabic', () => {
    for (const n of [3, 11, 100]) expect(t.ar('confirmN', { n })).not.toMatch(ARABIC_INDIC);
    expect(t.ar('confirmN', { n: 11 })).toContain('11');
  });

  it('uses Latin digits in Hebrew too, and reaches the two-form for n=2', () => {
    // Hebrew's `two` is a different word, not a number with a plural noun:
    // «שתי התחייבויות» rather than «2 התחייבויות». A build whose ICU parser
    // lost the locale renders `other` for every count and still looks like
    // Hebrew, so the pair below is what tells them apart.
    expect(t.he('confirmN', { n: 2 })).not.toMatch(/2/);
    expect(t.he('confirmN', { n: 3 })).toContain('3');
    for (const n of [3, 11, 100]) expect(t.he('confirmN', { n })).not.toMatch(ARABIC_INDIC);
  });

  it('still reads as English', () => {
    expect(t.en('confirmN', { n: 0 })).toBe('Nothing to confirm');
    expect(t.en('confirmN', { n: 1 })).toBe('Confirm 1 commitment');
    expect(t.en('confirmN', { n: 7 })).toBe('Confirm 7 commitments');
  });
});

describe('the other two count messages', () => {
  const ar = tFor('ar');
  const he = tFor('he');

  it('inflects lockedTitle for the Arabic dual and for n>=11', () => {
    expect(ar('lockedTitle', { n: 1 })).toBe('اليوم، عنصر واحد');
    expect(ar('lockedTitle', { n: 2 })).toBe('اليوم، عنصران');
    expect(ar('lockedTitle', { n: 3 })).toBe('اليوم، 3 عناصر');
    expect(ar('lockedTitle', { n: 11 })).toBe('اليوم، 11 عنصرًا');
  });

  it('inflects progressWords', () => {
    expect(ar('progressWords', { d: 0, n: 3 })).toBe('لم يكتمل شيء من 3 بعد');
    expect(ar('progressWords', { d: 1, n: 3 })).toBe('أنجزت 1 من 3');
    expect(ar('progressWords', { d: 2, n: 3 })).toBe('أنجزت 2 من 3');
    expect(ar('progressWords', { d: 3, n: 3 })).toBe('أنجزت 3 من 3');
    expect(he('progressWords', { d: 2, n: 5 })).toBe('הושלמו שניים מתוך 5');
  });
});

describe('verification resend cooldown', () => {
  const ar = tFor('ar');

  it.each<[number, string]>([
    [0, 'إعادة الإرسال'],
    [1, 'إعادة الإرسال بعد ثانية'],
    [2, 'إعادة الإرسال بعد ثانيتين'],
    [3, 'إعادة الإرسال بعد 3 ثوانٍ'],
    [11, 'إعادة الإرسال بعد 11 ثانية'],
  ])('inflects Arabic seconds for s=%s', (s, expected) => {
    expect(ar('authVerifyCooldown', { s })).toBe(expected);
  });
});

describe('Arabic duration and lookback counts', () => {
  const ar = tFor('ar');

  it('inflects minutes at the dual, few, and many boundaries', () => {
    expect(ar('xMinutes', { count: 2 })).toBe('دقيقتان');
    expect(ar('xMinutes', { count: 5 })).toBe('5 دقائق');
    expect(ar('xMinutes', { count: 11 })).toBe('11 دقيقة');
    expect(ar('evidenceEffort', { minutes: 2 })).toBe('حوالي دقيقتين');
    expect(ar('evidenceEffort', { minutes: 5 })).toBe('حوالي 5 دقائق');
    expect(ar('evidenceEffort', { minutes: 11 })).toBe('حوالي 11 دقيقة');
  });

  it('inflects hours and fallback minutes', () => {
    expect(ar('memoryDurationHours', { count: 3 })).toBe('3 ساعات');
    expect(ar('memoryDurationHours', { count: 11 })).toBe('11 ساعة');
    expect(ar('memoryDurationMinutes', { count: 5 })).toBe('5 دقائق');
  });

  it('inflects the suggestion lookback without losing its other counts', () => {
    expect(ar('memorySuggestionEvidence', { days: 2, total: 4, matching: 3 }))
      .toBe('أشياء أنجزتها في آخر يومين: 4. في هذه الساعات: 3.');
    expect(ar('memorySuggestionEvidence', { days: 5, total: 4, matching: 3 }))
      .toBe('أشياء أنجزتها في آخر 5 أيام: 4. في هذه الساعات: 3.');
    expect(ar('memorySuggestionEvidence', { days: 11, total: 4, matching: 3 }))
      .toBe('أشياء أنجزتها في آخر 11 يومًا: 4. في هذه الساعات: 3.');
  });
});
