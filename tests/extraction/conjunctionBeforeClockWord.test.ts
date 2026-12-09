/**
 * «و»/«ف» fused to the clock word (small decisions 2026-12-08, item 8).
 *
 * «الاجتماع بكرا وعالساعة 8 المسا» was titled «الاجتماع وعالساعة», and
 * «الاجتماع بكرا وعلى الساعة 5» «الاجتماع وعلى»: the clock word's own
 * lookbehind refused a clock word with a conjunction in front of it, so the
 * hour went and the conjunction with its clock word stayed in the title.
 * Deterministic lexicon only: no model is asked anything here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { proposeMobileCapture } from '../../lib/services/mobile/mobileCaptureService.ts';
import { extract } from '../../src/extraction/ruleBasedExtractor.ts';
import { localTimeSpecFor } from '../../src/extraction/timeLexicon.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

const TZ = 'Asia/Jerusalem';
/** Tuesday 8 Dec 2026, 12:00 in Jerusalem. */
const NOW = new Date('2026-12-08T10:00:00.000Z');

const CASES: ReadonlyArray<readonly [string, string, string]> = [
  ['الاجتماع بكرا وعالساعة 8 المسا', 'الاجتماع', '20:00'],
  ['الاجتماع بكرا وعالساعة ٨ المسا', 'الاجتماع', '20:00'],
  ['الاجتماع بكرا فعالساعة 8 المسا', 'الاجتماع', '20:00'],
  ['الاجتماع بكرا وعلى الساعة 5 المسا', 'الاجتماع', '17:00'],
  // Without the conjunction it was already right; it must stay right.
  ['الاجتماع بكرا عالساعة 8 المسا', 'الاجتماع', '20:00'],
  ['الاجتماع بكرا الساعة 8 المسا', 'الاجتماع', '20:00'],
];

test('a conjunction fused to the clock word leaves the title with it (rules)', () => {
  for (const [text, title, time] of CASES) {
    const result = extract(text, { now: NOW, timezone: TZ });
    assert.equal(result.title, title, text);
    assert.equal(result.localTimeSpec?.time, time, text);
    assert.equal(result.localTimeSpec?.date, '2026-12-09', text);
  }
});

test('the bare «وعلى الساعة 5» keeps the title whole too', () => {
  const result = extract('الاجتماع بكرا وعلى الساعة 5', { now: NOW, timezone: TZ });
  assert.equal(result.title, 'الاجتماع');
});

test('a word that only starts with و or ف keeps its letters (no clock word in it)', () => {
  // «وعد» and «فعالية» begin like «و/ف + ع…» but are no clock word.
  assert.equal(extract('فعالية المدرسة بكرا الساعة 8 المسا', { now: NOW, timezone: TZ }).title, 'فعالية المدرسة');
  assert.equal(extract('وعد سامي بكرا الساعة 8 المسا', { now: NOW, timezone: TZ }).title, 'وعد سامي');
});

test('the capture proposal carries the clean title end to end (rules, no AI consent)', async () => {
  const uid = 'small-decisions-1208-conj';
  await seedLiveAccount(uid);
  const proposal = await proposeMobileCapture(
    { text: 'الاجتماع بكرا وعالساعة 8 المسا', timezone: TZ, referenceTime: NOW.toISOString() },
    { participantId: uid },
  );
  const items = proposal.items as Array<{ title: string; resolvedTime: string | null }>;
  assert.equal(items.length, 1);
  assert.equal(items[0]!.title, 'الاجتماع');
  assert.equal(localTimeSpecFor(new Date(items[0]!.resolvedTime!), TZ)?.time, '20:00');
});

test('«فعال» / «وعال» with no «الساعة» after them are title words, not a clock word (PR 902 review)', () => {
  // The conjunction belongs only to a full clock word. Before the review fix,
  // «فعال 3» / «وعال 2» were read as «ف + عال 3», cut from the title, and gave
  // no time either: text lost for nothing.
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['تمرين فعال 3 مرات بكرا', 'تمرين فعال 3 مرات'],
    ['اشتري 5 فعال 3 بكرا', 'اشتري 5 فعال 3'],
    ['شراء وعال 2 كيلو بكرا', 'شراء وعال 2 كيلو'],
  ];
  for (const [text, title] of cases) {
    const result = extract(text, { now: NOW, timezone: TZ });
    assert.equal(result.title, title, text);
  }
});
