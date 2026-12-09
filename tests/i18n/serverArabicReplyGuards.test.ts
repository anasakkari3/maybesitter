/**
 * The guards that read the model's Arabic, held to the register the model now
 * writes (owner decision 2026-12-08: simplified MSA).
 *
 * The chat prompt and the plan prompt ask for simplified MSA, so a model
 * reply that claims a save, asks for a time, offers an hour, names a clash or
 * gives a reason now says it in MSA: «تمت إضافة الموعد», «متى تريد…؟»,
 * «هل نجعلها الساعة 7 مساءً؟», «يتداخل مع…», «لأنك أخبرتنا…». Each guard
 * below was written for the Levantine of the old prompts; each table here
 * pins the MSA form it learned, so removing that form turns this file red.
 *
 * What people type is not in scope: the parsers keep reading dialect. The one
 * input addition is `isPlainYes` (approved in review of #909): the MSA yes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { ARABIC_CHAT_COPY, checkModelReply, claimsSaved, missingQuestion, withWeeklyOffer } from '../../lib/services/captureChat/chatReply.ts';
import { claimsClash, groundedReply } from '../../lib/services/captureChat/chatWhy.ts';
import { isPlainYes, offerSentences } from '../../lib/services/captureBoundary/chatEvidence.ts';
import { explanationRejections, type ExplanationFacts } from '../../lib/services/dailyPlan/explanationValidator.ts';

const NOW = new Date('2026-12-09T08:00:00.000Z');
const ZONE = 'Asia/Jerusalem';

/* ── a save the person never made ─────────────────────────────────── */

const MSA_SAVE_CLAIMS: readonly string[] = [
  // passive, masculine and feminine
  'أُضيف الموعد إلى قائمتك.',
  'حُفظ الموعد.',
  'سُجّل الالتزام في يومك.',
  'جُدول الموعد يوم الثلاثاء.',
  'ضُبط التذكير.',
  'أُنشئ الموعد.',
  'أُضيفت زيارة جدتي إلى قائمتك.',
  'الموعد حُفظ بنجاح.',
  // impersonal
  'تمت جدولة التزاماتك.',
  'تم حفظ خطتك.',
  'تمت إضافة الموعد.',
  'تم إنشاء الموعد.',
  // «نحن», past
  'أنشأنا الموعد.',
  'وضعنا الموعد في تقويمك.',
  'أدرجنا الموعد ضمن يومك.',
  'قمنا بحفظ الموعد.',
  // future
  'سنضيفه إلى قائمتك.',
  'سنحفظ الموعد.',
  'سأضيفه الآن.',
  'سنرسل لك تذكيرًا قبل الموعد.',
  'ستصلك رسالة تذكير.',
  'ستصلك تذكيرات قبل الموعد.',
];

const MSA_NOT_CLAIMS: readonly string[] = [
  'يمكنك حفظ الموعد بعد التأكيد.',
  'بعد حفظ الموعد يظهر في يومك.',
  'لم نحفظ شيئًا بعد: راجع القائمة وأكّدها أدناه.',
  'لن نضيف شيئًا قبل تأكيدك.',
  'هل تريد إضافة تذكير؟',
  'في أي ساعة تريد «زيارة جدتي»؟',
  'سألناك عن الساعة فقط.',
  'هذه السنة مزدحمة.',
  'جدول الغد فيه موعدان.',
  'جدول يومك هادئ.',
];

test('claimsSaved: every MSA way of saying "saved", "added", "scheduled", "we will remind you" is a claim', () => {
  for (const reply of MSA_SAVE_CLAIMS) assert.equal(claimsSaved(reply), true, reply);
});

test('claimsSaved: MSA that only mentions saving, or asks, is not a claim', () => {
  for (const reply of MSA_NOT_CLAIMS) assert.equal(claimsSaved(reply), false, reply);
});

test('claimsSaved: the chat\'s own templates do not claim a save (only «already saved» states one)', () => {
  const claiming = ARABIC_CHAT_COPY.filter((sentence) => claimsSaved(sentence.replace(/\{[a-zA-Z]+\}/g, 'زيارة جدتي')));
  assert.deepEqual(claiming.filter((sentence) => !/من قبل/.test(sentence)), []);
});

test('checkModelReply refuses an MSA save claim before anything else', () => {
  const context = { language: 'ar' as const, proposal: { items: [{ title: 'زيارة جدتي', resolvedDate: '2026-12-10', resolvedTime: '19:00' }] } };
  for (const reply of MSA_SAVE_CLAIMS) {
    assert.deepEqual(checkModelReply(reply, context), { ok: false, rejection: 'claims_saved' }, reply);
  }
});

/* ── the plan note: persistence ───────────────────────────────────── */

const AR_FACTS: ExplanationFacts = {
  locale: 'ar',
  allowedTimes: [],
  titles: [],
  scheduledCount: 0,
  unscheduledCount: 0,
  firstStart: null,
  lastEnd: null,
};

test('explanationRejections: an MSA plan note that says it saved or will remind is refused', () => {
  for (const note of [
    'تمت جدولة التزاماتك.',
    'تم حفظ خطتك.',
    'تمت إضافة الموعد.',
    'أُضيفت التزاماتك إلى يومك.',
    'سنحفظ الخطة.',
    'ستصلك تذكيرات.',
    'وضعنا خطتك في التقويم.',
    'قمنا بحفظ خطتك.',
  ]) {
    assert.ok(explanationRejections(note, AR_FACTS).includes('persistence_claim'), note);
  }
});

test('explanationRejections: an MSA plan note that only describes the day is not a persistence claim', () => {
  for (const note of ['يومك هادئ اليوم.', 'يمكنك حفظ الخطة بعد مراجعتها.', 'لا شيء في يومك بعد.']) {
    assert.equal(explanationRejections(note, AR_FACTS).includes('persistence_claim'), false, note);
  }
});

/* ── asking for the missing time ──────────────────────────────────── */

const WHEN_ITEM = { title: 'زيارة جدتي', needsClarification: true };
const HOUR_ITEM = { title: 'زيارة جدتي', needsClarification: true, resolvedDate: '2026-12-10' };
const AM_PM_ITEM = {
  title: 'زيارة جدتي',
  needsClarification: true,
  resolvedDate: '2026-12-10',
  clarification: { questionKey: 'ask_am_pm' },
} as const;

const asks = (reply: string, item: object) => checkModelReply(reply, { language: 'ar', proposal: { items: [item as typeof WHEN_ITEM] } });

test('the reply asks for the missing time in MSA: «متى», «في أي ساعة», «صباحًا أم مساءً»', () => {
  for (const [reply, item] of [
    ['متى تريد «زيارة جدتي»؟', WHEN_ITEM],
    ['فهمنا. ومتى «زيارة جدتي»؟', WHEN_ITEM],
    ['في أي ساعة تريد «زيارة جدتي»؟', HOUR_ITEM],
    ['هل «زيارة جدتي» صباحًا أم مساءً؟', AM_PM_ITEM],
  ] as const) {
    assert.equal(asks(reply, item).ok, true, reply);
  }
});

test('the chat\'s own MSA questions pass the check they are held to', () => {
  for (const item of [WHEN_ITEM, HOUR_ITEM, AM_PM_ITEM, { ...HOUR_ITEM, resolvedDate: undefined, clarification: { questionKey: 'ask_day' } }]) {
    const question = missingQuestion('ar', item as typeof WHEN_ITEM);
    assert.equal(asks(question, item).ok, true, question);
  }
  assert.equal(missingQuestion('ar', HOUR_ITEM), 'في أي ساعة تريد «زيارة جدتي»؟');
});

test('a reply that asks nothing for the missing time is still refused', () => {
  assert.deepEqual(asks('فهمنا ما تقصده.', WHEN_ITEM), { ok: false, rejection: 'does_not_ask' });
  assert.deepEqual(asks('هل هذا صحيح؟', HOUR_ITEM), { ok: false, rejection: 'does_not_ask' });
});

/* ── "every week": the reply already asks for the end ─────────────── */

const WEEKLY = { items: [{ recurrenceHint: { weekdays: [2, 4], start: '19:00' } }] };

test('withWeeklyOffer: an MSA question for the end is not asked twice', () => {
  for (const reply of ['متى ينتهي التمرين؟', 'حتى أي ساعة يستمر؟', 'إلى أي ساعة يستمر؟', 'هل هو كل أسبوع؟']) {
    assert.equal(withWeeklyOffer(reply, 'ar', WEEKLY, null), reply, reply);
  }
  // …and without one, the offer is added.
  assert.notEqual(withWeeklyOffer('فهمنا.', 'ar', WEEKLY, null), 'فهمنا.');
});

/* ── an offer of a time, and the person's yes ─────────────────────── */

test('offerSentences: an MSA question offering an hour is an offer', () => {
  for (const reply of ['هل نجعلها الساعة 7 مساءً؟', 'هل تريد أن نجعلها الساعة 8 مساءً؟', 'ما رأيك في الساعة 6 مساءً؟']) {
    assert.deepEqual(offerSentences(reply), [reply], reply);
  }
  assert.deepEqual(offerSentences('في أي ساعة تريد «زيارة جدتي»؟'), []);
});

test('isPlainYes: the MSA yes counts, and every dialect yes still does', () => {
  for (const yes of ['أجل', 'حسنًا', 'حسنا', 'نعم من فضلك', 'نعم', 'اه', 'ايوه', 'تمام', 'yes please', 'כן']) {
    assert.equal(isPlainYes(yes), true, yes);
  }
  for (const not of ['نعم، لكن الساعة 8', 'من فضلك', 'حسنًا، اجعلها غدًا', 'لا']) {
    assert.equal(isPlainYes(not), false, not);
  }
});

/* ── a clash, and a reason ────────────────────────────────────────── */

test('claimsClash: the MSA verbs of a clash are read', () => {
  for (const sentence of ['يتداخل هذا مع «الجيم» الساعة 6.', 'تتداخل الزيارة مع موعدك.', 'الموعدان يتعارضان.', 'يُظهر تقويمك أنك مشغول الساعة 6.']) {
    assert.equal(claimsClash(sentence), true, sentence);
  }
  assert.equal(claimsClash('في أي ساعة تريد «زيارة جدتي»؟'), false);
});

test('groundedReply: an MSA reason made of the person\'s words is kept; an invented one is dropped', () => {
  const grounds = { userTurns: ['زيارة جدتي الساعة 7 مساءً'], items: [{ title: 'زيارة جدتي' }], now: NOW, timezone: ZONE };
  const kept = 'اقترحنا الساعة 7 مساءً لأنك أخبرتنا أنك تريدها مساءً.';
  assert.equal(groundedReply(kept, grounds), kept);
  const keptToo = 'اقترحنا الساعة 7 مساءً لأن هذا حسب ما ذكرته بالضبط.';
  assert.equal(groundedReply(keptToo, grounds), keptToo);
  const invented = 'اقترحنا الساعة 7 مساءً لأنك تحب المشي بعد العشاء.';
  assert.equal(groundedReply(invented, grounds), '');
});
