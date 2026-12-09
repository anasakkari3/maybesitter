/**
 * The Arabic the server writes is simplified Modern Standard Arabic (owner
 * decision 2026-12-08, `mobile/src/i18n/ARABIC_STYLE_GUIDE.md`), the same
 * register `mobile/src/i18n/__tests__/arabicRegister.test.ts` holds the app
 * bundle to. Until 2026-12-09 every sentence here was spoken Levantine
 * («هيك فهمت لحد هلّق.», «في إشي بتتابعه تغيّر»).
 *
 * Each fixed sentence the server can send is produced here — through the
 * function that builds it where it has slots, so counts and durations are
 * read in every form — and refused if it carries a dialect marker. Input is a
 * different matter: the parsers still read dialect, and nothing here touches
 * them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { arabicDialectMarkers, arabicVoiceMarkers, hasDialectArabic } from '../../lib/i18n/arabicRegister.ts';
import { ARABIC_CHAT_COPY } from '../../lib/services/captureChat/chatReply.ts';
import { cardWhen, clashSentence } from '../../lib/services/captureChat/chatWhy.ts';
import { EDIT_APPLIED_REPLY, editTurns } from '../../lib/services/captureBoundary/structuredEdit.ts';
import { UNDERSTOOD_FALLBACK } from '../../lib/services/captureBoundary/understood.ts';
import { WATCHER_ALERT_COPY } from '../../lib/push/watcherAlert.ts';
import { PLAN_READY_COPY } from '../../lib/services/dailyPlan/planReadyPush.ts';
import { templateExplanation } from '../../lib/services/dailyPlan/explanationValidator.ts';
import {
  deferDurationText,
  keptDeferDefaultContent,
  keptFocusWindowContent,
  keptPlanTimeContent,
} from '../../lib/memoryGrowth/templates.ts';
import { templateGoalSteps } from '../../lib/goalGraph/goalStepPlan.ts';
import { vagueGoalQuestion } from '../../lib/services/mobile/goalPlanService.ts';
import { GOAL_QUESTION_COPY } from '../../lib/intelligence/proposalEngine.ts';
import { habitExplanation } from '../../lib/services/mobile/mobileCaptureService.ts';

const NOW = new Date('2026-12-09T08:00:00.000Z');
const ZONE = 'Asia/Jerusalem';

function serverArabic(): Array<{ where: string; text: string }> {
  const out: Array<{ where: string; text: string }> = [];
  const add = (where: string, text: string) => out.push({ where, text });

  ARABIC_CHAT_COPY.forEach((text, index) => add(`chatReply #${index}`, text));
  for (const [kind, startsAt, endsAt, title] of [
    ['commitment', '2026-12-09T15:00:00.000Z', '2026-12-09T16:00:00.000Z', 'اجتماع الفريق'],
    ['weekly', '2026-12-10T15:00:00.000Z', '2026-12-10T17:00:00.000Z', 'درس السباحة'],
    ['calendar_busy', '2026-12-12T15:00:00.000Z', '2026-12-12T17:00:00.000Z', null],
  ] as const) {
    add(`chatWhy clash ${kind}`, clashSentence('ar', 'موعد الطبيب', { kind, startsAt, endsAt, title, inProposal: false } as never, NOW, ZONE));
  }
  for (const instant of ['2026-12-09T15:00:00.000Z', '2026-12-10T15:00:00.000Z', '2026-12-13T15:00:00.000Z']) {
    add(`chatWhy cardWhen ${instant}`, cardWhen('ar', instant, NOW, ZONE));
  }

  add('structuredEdit reply', EDIT_APPLIED_REPLY.ar);
  for (const change of [{ text: 'موعد جديد' }, { kind: 'habit' }, { rejectCorrectionIds: ['c1'] }]) {
    add(`structuredEdit user ${Object.keys(change)[0]}`, editTurns({ change } as never, 'موعد الطبيب', 'موعد جديد', 'ar').user);
  }
  add('understood fallback', UNDERSTOOD_FALLBACK.ar);

  add('watcher push title', WATCHER_ALERT_COPY.ar.title);
  add('watcher push body', WATCHER_ALERT_COPY.ar.body);
  add('plan-ready push title', PLAN_READY_COPY.ar.title);
  add('plan-ready push body', PLAN_READY_COPY.ar.body);

  for (const [placed, left] of [[1, 0], [2, 1], [3, 2], [11, 3], [0, 12], [120, 0]] as const) {
    const span = placed > 0;
    add(`plan explanation ${placed}/${left}`, templateExplanation({
      locale: 'ar', allowedTimes: [], titles: [], scheduledCount: placed, unscheduledCount: left,
      firstStart: span ? '09:00' : null, lastEnd: span ? '17:00' : null,
    }));
  }

  add('kept focus window', keptFocusWindowContent({ start: '09:00', end: '12:00' }, 'ar'));
  add('kept plan time', keptPlanTimeContent('08:30', 'ar'));
  for (const minutes of [10, 30, 45, 60, 90, 120, 150, 180, 210, 1440]) {
    add(`kept defer ${minutes}`, keptDeferDefaultContent(minutes, 'ar'));
    add(`defer duration ${minutes}`, deferDurationText(minutes, 'ar'));
  }

  for (const goal of ['إنهاء الرسالة قبل نهاية الشهر', 'تعلّم البيانو', 'كتابة رواية']) {
    for (const step of templateGoalSteps(goal, 'ar')) add(`goal step «${goal}»`, step.title);
  }
  add('vague goal question', vagueGoalQuestion('ar'));
  add('goal question title', GOAL_QUESTION_COPY.ar.title);
  add('goal question reason', GOAL_QUESTION_COPY.ar.reason);

  for (const count of [1, 2, 3, 7]) {
    for (const [durationMinutes, preferredWindow] of [[1, 'morning'], [2, 'afternoon'], [5, 'evening'], [30, { start: '18:00' }], [45, null]] as const) {
      const text = habitExplanation({ cadence: { kind: 'weekly_count', count }, durationMinutes, preferredWindow } as never, 'ar');
      if (text) add(`habit summary ${count}×${durationMinutes}`, text);
    }
  }
  return out;
}

test('every fixed Arabic sentence the server sends is simplified MSA, with no dialect marker', () => {
  const found = serverArabic()
    .map(({ where, text }) => ({ where, text, markers: arabicDialectMarkers(text) }))
    .filter(({ markers }) => markers.length > 0);
  assert.deepEqual(found, []);
});

test('every fixed Arabic sentence speaks as «نحن» or impersonally, never as «أنا»', () => {
  const found = serverArabic()
    .map(({ where, text }) => ({ where, text, markers: arabicVoiceMarkers(text) }))
    .filter(({ markers }) => markers.length > 0);
  assert.deepEqual(found, []);
});

test('the sentences are really read: the collection is not empty and holds Arabic', () => {
  const all = serverArabic();
  assert.ok(all.length > 60, `only ${all.length} sentences collected`);
  for (const { where, text } of all) assert.match(text, /[ء-ي]/, `${where} has no Arabic: ${text}`);
});

test('counts agree with the noun in the plan note and the habit summary', () => {
  const facts = (placed: number, left: number) => ({
    locale: 'ar' as const, allowedTimes: [], titles: [], scheduledCount: placed, unscheduledCount: left,
    firstStart: '09:00', lastEnd: '17:00',
  });
  assert.equal(templateExplanation(facts(1, 0)), 'رتّبنا التزامًا واحدًا بين 09:00 و17:00.');
  assert.equal(templateExplanation(facts(2, 1)), 'رتّبنا التزامين بين 09:00 و17:00. التزام واحد لم يتّسع له اليوم، ويبقى في قائمتك.');
  assert.equal(templateExplanation(facts(3, 2)), 'رتّبنا 3 التزامات بين 09:00 و17:00. التزامان لم يتّسع لهما اليوم، ويبقيان في قائمتك.');
  assert.equal(templateExplanation(facts(11, 4)), 'رتّبنا 11 التزامًا بين 09:00 و17:00. 4 التزامات لم يتّسع لها اليوم، وتبقى في قائمتك.');
  const habit = (count: number, durationMinutes: number) =>
    habitExplanation({ cadence: { kind: 'weekly_count', count }, durationMinutes, preferredWindow: 'morning' } as never, 'ar');
  assert.equal(habit(1, 30), 'مرة واحدة في الأسبوع، صباحًا، 30 دقيقة في كل مرة.');
  assert.equal(habit(2, 5), 'مرتين في الأسبوع، صباحًا، 5 دقائق في كل مرة.');
  assert.equal(habit(7, 30), '7 مرات في الأسبوع، صباحًا، 30 دقيقة في كل مرة.');
  assert.equal(deferDurationText(1440, 'ar'), '24 ساعة');
  assert.equal(deferDurationText(10, 'ar'), '10 دقائق');
});

// The patterns themselves, so a refactor cannot quietly make the check above
// a no-op. The same samples as the mobile bundle test, plus the server's own
// old sentences.
test('the marker check refuses each kind of dialect and passes plain MSA', () => {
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
    'هيك فهمت لحد هلّق.',
    'في إشي بتتابعه تغيّر',
    'إيمتى بدك «الطبيب»؟ احكيلي اليوم والساعة.',
    'غالباً بتخلّص أشغالك بين 09:00 و12:00.',
    'تقويمك بيقول إنك مشغول اليوم الساعة 17:00.',
    // review of #909: the parts of the day, the card, «من تحت», «نص ساعة»
    'الصبح ولا المسا؟',
    'بتلاقيه بالكرت.',
    'عدّله من تحت.',
    'خصّص نص ساعة.',
    'عم نجهّز القائمة.',
  ];
  for (const text of refused) assert.equal(hasDialectArabic(text), true, `not caught: ${text}`);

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
    // review of #909: MSA that shares letters with a marker
    'زيارة عم أحمد يوم الجمعة.',
    'اتصل بعم يوسف.',
    'تحت الطاولة كتاب.',
    'راجع النصّ أدناه.',
    'نصف ساعة صباحًا أو في المساء.',
    'الصباح هادئ.',
    'بطاقة الهوية.',
  ];
  for (const text of passed) assert.deepEqual(arabicDialectMarkers(text), [], `wrongly caught: ${text}`);
});

test('the voice check refuses the first person singular and passes «نحن» and the impersonal', () => {
  for (const text of ['أنا هنا.', 'انا هنا لمساعدتك.', 'سأضيفه الآن.', 'لا أستطيع المساعدة في هذا.']) {
    assert.notDeepEqual(arabicVoiceMarkers(text), [], `not caught: ${text}`);
  }
  for (const text of ['نحن هنا.', 'سنجهّزه لتأكيده.', 'لا يمكننا المساعدة في هذا.', 'يمكنك سؤالنا.', 'أنابيب المياه.', 'سألناك عن الساعة.']) {
    assert.deepEqual(arabicVoiceMarkers(text), [], `wrongly caught: ${text}`);
  }
  // Not dialect: a goal step the model writes is not asked for again for it.
  assert.equal(hasDialectArabic('سأضيفه الآن.'), false);
});
