/**
 * The closure UAT's round-4 capture defects of 2026-09-28, and the minor items
 * the FY1/FZ1 reviews left open (lane POLISH-CAPTURE). The run was on Monday
 * 28 Sep in the morning, on a phone set to Asia/Hebron, with the Gemini path
 * consented.
 *
 *   N15 At 06:58, «أخلص التقرير قبل آخر الشهر بيومين» — two days before this
 *       month's end is Monday 28 Sep, today — was dated Thursday 29 or
 *       Friday 30 October (4 of 4): the model's next-month reading, kept
 *       because FY1 leaves any model day under an offset to the model. On the
 *       rules path the same sentence was nothing at all: «أخلص» was read as
 *       the past «خلص» ("it's over").
 *   N16 «…والخميس الساعة 6 المسا عندي عشا مع العيلة» was saved as «عندي
 *       عشا»: the model dropped «مع العيلة» from its title.
 *
 * And the review minors: «12 المسا» typed to the time question (FZ1 round 4),
 * a typed day ignored for an item that has a weekday (FY1 R2-M1), free text
 * to a question that takes none (FY1 R2-M2, which also closes FZ1 M3), the
 * confirm echo of a time cleared at confirm (FY1 R-M4), the other-day words
 * the move-back lacked (FZ1 N-M1) and «تقرير اليوم قبل آخر الشهر» read two
 * ways (FZ1 N-M3).
 *
 * The model answers for N15 and N16 are the ones Gemini actually gave
 * (`fixtures/uat-2026-09-28-round4-gemini.json`, recorded before the fix with
 * `scripts/live-capture-check.ts --only PC --record`). Rows that script a
 * model answer to reach an edge say so; the literal repro rows never do.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LLMUnavailableError } from '../../src/extraction/llm/llmProvider.ts';
import {
  answerClarification,
  MemoryCaptureProposalStore,
  proposeCapture,
  TransactionalCapturePersistenceAdapter,
} from '../../lib/services/captureBoundary/index.ts';
import { guardedMobileExtract } from '../../lib/services/mobile/safety.ts';
import { clarifyMobileCapture, confirmMobileCapture, proposeMobileCapture } from '../../lib/services/mobile/mobileCaptureService.ts';
import { getParticipantStateSnapshot } from '../../lib/services/mobile/participantState.ts';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { createEmptyDomainState } from '../../src/domain/stateMachine.ts';
import { localTimeSpecFor, rangeEndInstant } from '../../src/extraction/timeLexicon.ts';
import { validateExtractionResult } from '../../src/extraction/schemaValidator.ts';
import { finalizeUnderstood, type CaptureSourceOrdinals } from '../../lib/services/captureBoundary/understood.ts';
import { claimsSaved, templateReply } from '../../lib/services/captureChat/chatReply.ts';
import type { CaptureProposalContract, CaptureUnderstoodPoint } from '../../src/contracts/v1/captureContracts.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

const TZ = 'Asia/Hebron';
/** Monday 28 Sep 2026, 06:58 on the phone — when N15 was typed. */
const N15_NOW = new Date('2026-09-28T03:58:00.000Z');
/** 06:50 the same morning — the smoke capture that showed N16. */
const N16_NOW = new Date('2026-09-28T03:50:00.000Z');
/** Monday 28 Sep, 10:00. */
const MON_10 = new Date('2026-09-28T07:00:00.000Z');

const N15 = 'أخلص التقرير قبل آخر الشهر بيومين';
const N16 = 'بكرا العصرية بدي أروح عالسوق، والخميس الساعة 6 المسا عندي عشا مع العيلة';

const CALLS = (JSON.parse(readFileSync(new URL('./fixtures/uat-2026-09-28-round4-gemini.json', import.meta.url), 'utf8')) as {
  calls: Array<{ case: string; payload: string | string[]; answer: unknown }>;
}).calls;

function payloadOf(prompt: string): string | string[] {
  const lines = prompt.split('\n');
  return JSON.parse(lines[lines.indexOf('BEGIN_UNTRUSTED_USER_MESSAGE') + 1]!) as string | string[];
}

/** A model that answers each payload with its recording, or an override; anything else fails. */
function recordedModel(overrides: Record<string, unknown> = {}) {
  let calls = 0;
  const provider = async (prompt: string): Promise<string> => {
    calls += 1;
    const payload = payloadOf(prompt);
    const key = typeof payload === 'string' ? payload : JSON.stringify(payload);
    if (key in overrides) return JSON.stringify(overrides[key]);
    const hit = CALLS.find((call) => JSON.stringify(call.payload) === JSON.stringify(payload));
    if (hit) return JSON.stringify(hit.answer);
    throw new LLMUnavailableError('provider_error');
  };
  return { provider, calls: () => calls };
}

async function proposeModel(text: string, now: Date, provider: (prompt: string) => Promise<string>) {
  const store = new MemoryCaptureProposalStore();
  const persistence = new TransactionalCapturePersistenceAdapter(createEmptyDomainState());
  const contract = await proposeCapture(
    text,
    { now, timezone: TZ, scopeId: 'pc', requestedEngine: 'model' },
    { store, persistence, extractor: guardedMobileExtract, llmProvider: provider, llmEngine: 'gemini' },
  );
  return { contract, store };
}

function withMemoryStorage<T>(run: () => Promise<T>): Promise<T> {
  setStorageForTests(createMemoryStorage());
  // #772: an in-process capture with no participant files its proposal under
  // users/default, behind the account deletion fence.
  return seedLiveAccount('default').then(run).finally(() => resetStorageForTests());
}

async function proposeRules(text: string, now: Date) {
  return withMemoryStorage(() => proposeMobileCapture({ text, timezone: TZ, referenceTime: now.toISOString() }));
}

type Item = {
  title: string;
  resolvedDate?: string;
  resolvedTime: string | null;
  endTime?: string;
  needsClarification: boolean;
  clarification?: { field?: string; questionKey?: string } | null;
};
const line = (item: Item) => {
  const time = item.resolvedTime ? localTimeSpecFor(new Date(item.resolvedTime), TZ)?.time : null;
  return `${item.title} | ${item.resolvedDate ?? '-'} ${time ?? '-'} | ${item.needsClarification ? item.clarification?.questionKey ?? 'edit' : 'settled'}`;
};

/** Every option offered is still ahead of `now`, and «بدون وقت محدد» is one of them. */
function assertAskedAhead(item: { clarification?: { options: Array<{ optionId: string; value: { localDate?: string; localTime?: string } }> } | null }, now: Date) {
  const options = item.clarification?.options ?? [];
  assert.ok(options.some((option) => option.optionId === 'none'), 'the "no specific time" answer is offered');
  for (const option of options) {
    if (!option.value.localDate || !option.value.localTime) continue;
    const at = Date.parse(new Date(`${option.value.localDate}T${option.value.localTime}:00+03:00`).toISOString());
    assert.ok(at > now.getTime(), `${option.optionId} ${option.value.localDate} ${option.value.localTime} is not in the past`);
  }
}

/** A model answer for a report clause — scripted, to reach an edge the recording does not. */
function reportAnswer(date: string | null, title = 'أخلص التقرير', time: string | null = null) {
  return {
    type: 'task', action: title, title, person: null,
    dueAt: date ? new Date(`${date}T${time ?? '23:59'}:00+03:00`).toISOString() : null, remindAt: null,
    localTimeSpec: date ? { date, time: time ?? '23:59', timezone: TZ } : null,
    priority: { level: 'normal', source: 'default', pressureAllowed: false, pressureImplied: false },
    flexibility: 'movable', category: null, categoryConfidence: 0,
    confidence: { overall: 1, type: 1, action: 1, time: 1, priority: 1 },
    missingFields: [], ambiguityFlags: [], explicitReminderRequest: false, explicitPressureRequest: false,
  };
}

// ── N15: a counted day that is today, or has gone ────────────────────────

test('N15: the literal capture on the model path (Gemini said 29 Oct) is on today, Monday 28 Sep, the hour asked — never next month', async () => {
  const model = recordedModel();
  const { contract } = await proposeModel(N15, N15_NOW, model.provider);
  assert.equal(model.calls(), 1);
  assert.equal(contract.provenance.executedEngine, 'gemini');
  assert.equal(contract.status, 'needs_clarification');
  assert.deepEqual(contract.items.map(line), ['أخلص التقرير | 2026-09-28 - | ask_time']);
  assertAskedAhead(contract.items[0]!, N15_NOW);
  // The question names the day it is asking about: today.
  assert.equal((contract.items[0]!.clarification!.params as { date?: string }).date, '2026-09-28');
});

test('N15: the other UAT reading (Friday 30 Oct) and every other model day give way to the counted day too', async () => {
  // Scripted: the UAT saw 30 Oct as well; the rest are other days a model could give.
  for (const date of ['2026-10-30', '2026-10-28', '2026-09-30', '2026-09-29', null]) {
    const { contract } = await proposeModel(N15, N15_NOW, recordedModel({ [N15]: reportAnswer(date) }).provider);
    assert.deepEqual(contract.items.map(line), ['أخلص التقرير | 2026-09-28 - | ask_time'], String(date));
  }
});

test('N15: on the rules path the literal capture is a commitment on today, the hour asked — «أخلص» is not the past «خلص»', async () => {
  const proposal = await proposeRules(N15, N15_NOW);
  assert.equal(proposal.status, 'needs_clarification');
  assert.deepEqual(proposal.items.map(line), ['أخلص التقرير | 2026-09-28 - | ask_time']);
  assertAskedAhead(proposal.items[0]!, N15_NOW);
  // The same with «بدي», which the rules already read, and in English and Hebrew.
  for (const [text, title] of [
    ['بدي أخلص التقرير قبل آخر الشهر بيومين', 'أخلص التقرير'],
    ['submit the report two days before the end of the month', 'submit the report'],
    ['לשלם חשבון יומיים לפני סוף החודש', 'לשלם חשבון'],
  ] as const) {
    assert.deepEqual((await proposeRules(text, N15_NOW)).items.map(line), [`${title} | 2026-09-28 - | ask_time`], text);
    const { contract } = await proposeModel(text, N15_NOW, recordedModel({ [text]: reportAnswer('2026-10-29', title) }).provider);
    assert.deepEqual(contract.items.map(line), [`${title} | 2026-09-28 - | ask_time`], `model: ${text}`);
  }
  // A past narration with «خلص» is still nothing.
  for (const text of ['خلص الاجتماع', 'خلصت التقرير مبارح']) {
    assert.equal((await proposeRules(text, N15_NOW)).items.length, 0, text);
  }
});

test('N15: a counted day that has gone is asked about with no day, on both paths — never moved to next month', async () => {
  // A week before the month's end was Wednesday 23 Sep.
  const text = 'بدي أخلص التقرير قبل آخر الشهر بأسبوع';
  assert.deepEqual((await proposeRules(text, N15_NOW)).items.map(line), ['أخلص التقرير | - - | ask_time']);
  for (const date of ['2026-10-23', '2026-10-24', '2026-09-28', '2026-09-30', null]) {
    const { contract } = await proposeModel(text, N15_NOW, recordedModel({ [text]: reportAnswer(date) }).provider);
    assert.deepEqual(contract.items.map(line), ['أخلص التقرير | - - | ask_time'], `model ${date}`);
  }
});

test('N15: a stated hour on the counted day is kept on it, and a counted day still ahead is FX3\'s deadline there', async () => {
  const timed = 'بدي أخلص التقرير قبل آخر الشهر بيومين الساعة 5 المسا';
  assert.deepEqual((await proposeRules(timed, N15_NOW)).items.map(line), ['أخلص التقرير | 2026-09-28 17:00 | settled']);
  const model = await proposeModel(timed, N15_NOW, recordedModel({ [timed]: reportAnswer('2026-10-29', 'أخلص التقرير', '17:00') }).provider);
  assert.deepEqual(model.contract.items.map(line), ['أخلص التقرير | 2026-09-28 17:00 | settled']);
  // Thursday 10 Sep: the 28th is ahead, all day, settled (FZ1 round 2) — and a model next month gives way to it.
  const sep10 = new Date('2026-09-10T09:00:00.000Z');
  const ahead = 'بدي أخلص التقرير قبل آخر الشهر بيومين';
  assert.deepEqual((await proposeRules(ahead, sep10)).items.map(line), ['أخلص التقرير | 2026-09-28 - | settled']);
  const later = await proposeModel(ahead, sep10, recordedModel({ [ahead]: reportAnswer('2026-10-29') }).provider);
  assert.deepEqual(later.contract.items.map(line), ['أخلص التقرير | 2026-09-28 - | settled']);
});

// ── N16: who it is with stays in the title ───────────────────────────────

test('N16: on the model path the literal capture keeps «مع العيلة» in the dinner\'s title', async () => {
  const model = recordedModel();
  const { contract } = await proposeModel(N16, N16_NOW, model.provider);
  assert.equal(model.calls(), 1);
  assert.equal(contract.provenance.executedEngine, 'gemini');
  // Gemini's recorded 15:00 for «العصرية» is the model's hour for a part of
  // the day with no number: since UAT round 6 batch 4 the market is at the
  // product's 14:00 (`dayPartHour`), as on the rules path. The dinner's 6 is
  // the person's.
  assert.deepEqual(contract.items.map(line), [
    'أروح عالسوق | 2026-09-29 14:00 | settled',
    'عندي عشا مع العيلة | 2026-10-01 18:00 | settled',
  ]);
  const rules = await proposeRules(N16, N16_NOW);
  assert.deepEqual(rules.items.map(line), contract.items.map(line));
});

test('N16: the rules path keeps the company too, and «غدا» said with someone is lunch, not tomorrow', async () => {
  assert.deepEqual((await proposeRules(N16, N16_NOW)).items.map((item) => item.title), ['أروح عالسوق', 'عندي عشا مع العيلة']);
  assert.equal((await proposeRules('اجتماع بكرا الساعة 4', N16_NOW)).items[0]?.title, 'اجتماع', 'the clock marker consumed the final ع of اجتماع');
  const rows: Array<[string, string]> = [
    ['عندي غدا مع أمي بكرا', 'عندي غدا مع أمي | 2026-09-29 - | ask_time'],
    ['عندي غدا مع أمي يوم الخميس', 'عندي غدا مع أمي | 2026-10-01 - | ask_time'],
    ['اجتماع مع سامي بكرا الساعة 10', 'اجتماع مع سامي | 2026-09-29 10:00 | settled'],
    ['dinner with the family on Thursday at 6pm', 'dinner with the family | 2026-10-01 18:00 | settled'],
    ['ארוחה עם המשפחה ביום חמישי ב-18:00', 'ארוחה עם המשפחה | 2026-10-01 18:00 | settled'],
  ];
  for (const [text, expected] of rows) {
    assert.deepEqual((await proposeRules(text, N16_NOW)).items.map(line), [expected], text);
  }
  // «غدا» alone is still tomorrow.
  assert.deepEqual((await proposeRules('غدا بدي أتصل بأمي', N16_NOW)).items.map(line), ['أتصل بأمي | 2026-09-29 - | ask_time']);
});

test('N16: a model title that drops the company right after it gets it back; one that kept it, or said it elsewhere, is left alone', () => {
  // Scripted model titles, each the head of the person's words.
  const rows: Array<[string, string, string]> = [
    ['بكرا عندي غدا مع أمي الساعة 2', 'عندي غدا', 'عندي غدا مع أمي'],
    ['اجتماع مع سامي بكرا الساعة 10', 'اجتماع', 'اجتماع مع سامي'],
    ['dinner with the family on Thursday at 6pm', 'dinner', 'dinner with the family'],
    ['ארוחה עם המשפחה ביום חמישי ב-18:00', 'ארוחה', 'ארוחה עם המשפחה'],
    ['والخميس الساعة 6 المسا عندي عشا مع العيلة، وبكرا بدي أروح', 'عندي عشا', 'عندي عشا مع العيلة'],
    // Kept already, or the company is not right after the title: unchanged.
    ['عندي عشا مع العيلة الخميس', 'عندي عشا مع العيلة', 'عندي عشا مع العيلة'],
    ['مع العيلة عندي عشا الخميس', 'عندي عشا', 'عندي عشا'],
    ['بدي أحكي مع أحمد بكرا', 'أحكي مع أحمد', 'أحكي مع أحمد'],
  ];
  for (const [text, title, expected] of rows) {
    const result = validateExtractionResult({ ...reportAnswer('2026-10-01', title, '18:00'), action: title }, text, { now: N16_NOW, timezone: TZ });
    assert.equal(result.title, expected, text);
  }
});

// ── «12 المسا» typed to the time question ───────────────────────────────

/** «سجّل موعد دكتور يوم الأحد» at Monday 10:00, answered by typing `freeText`. */
async function answerDoctor(freeText: string, engine: 'rules' | { reread: object } = 'rules') {
  const text = 'سجّل موعد دكتور يوم الأحد';
  if (engine !== 'rules') {
    let calls = 0;
    const store = new MemoryCaptureProposalStore();
    const persistence = new TransactionalCapturePersistenceAdapter(createEmptyDomainState());
    const contract = await proposeCapture(text, { now: MON_10, timezone: TZ, scopeId: 'pc-doc', requestedEngine: 'rules' }, { store, persistence });
    const item = contract.items[0]!;
    assert.equal(item.clarification?.questionKey, 'ask_time');
    const answer = (input: { freeText?: string; optionId?: string }) => answerClarification(
      { proposalId: contract.proposalId, itemId: item.itemId, questionId: item.clarification!.questionId, ...input },
      { now: MON_10, timezone: TZ, scopeId: 'pc-doc' },
      { store, recordEvent: () => undefined, extractor: guardedMobileExtract, llmEngine: 'gemini', llmProvider: async () => { calls += 1; return JSON.stringify(engine.reread); } },
    );
    try {
      return { line: line((await answer({ freeText })).items[0]!), calls };
    } catch (error) {
      const refused = (error as { failure?: string }).failure ?? String(error);
      return { line: `refused: ${refused}`, after: line((await answer({ optionId: 'evening' })).items[0]!), calls };
    }
  }
  const uid = 'pc-doctor';
  return withMemoryStorage(async () => {
    await seedLiveAccount(uid); // #772: the proposal is written behind the account deletion fence
    const proposal = await proposeMobileCapture({ text, timezone: TZ, referenceTime: MON_10.toISOString() }, { participantId: uid });
    const item = proposal.items[0]!;
    assert.equal(item.clarification?.questionKey, 'ask_time');
    assert.equal(item.resolvedDate, '2026-10-04');
    const answer = (input: { freeText?: string; optionId?: string }) => clarifyMobileCapture({
      proposalId: proposal.proposalId, itemId: item.itemId, questionId: item.clarification!.questionId, ...input,
      timezone: TZ, referenceTime: MON_10.toISOString(),
    }, { participantId: uid });
    try {
      return { line: line((await answer({ freeText })).items[0]!), calls: 0 };
    } catch (error) {
      const refused = (error as { failure?: string }).failure ?? String(error);
      // The round is kept after a refusal: a button still answers it.
      return { line: `refused: ${refused}`, after: line((await answer({ optionId: 'evening' })).items[0]!), calls: 0 };
    }
  });
}

test('«12 المسا» typed to the time question is ambiguous — not understood, and the buttons stay', async () => {
  for (const freeText of ['12 المسا', 'الساعة 12 المسا', 'ع 12 بالمسا', '١٢ المسا', '12 مساءً', '12 in the evening', 'at 12 in the evening', '12 בערב']) {
    assert.deepEqual(await answerDoctor(freeText), { line: 'refused: answer_not_understood', after: 'موعد دكتور | 2026-10-04 19:00 | settled', calls: 0 }, freeText);
  }
  // Noon said as noon, and midnight by the night's rule, still answer.
  assert.equal((await answerDoctor('12 الظهر')).line, 'موعد دكتور | 2026-10-04 12:00 | settled');
  assert.equal((await answerDoctor('12 pm')).line, 'موعد دكتور | 2026-10-04 12:00 | settled');
  assert.equal((await answerDoctor('الساعة 7 المسا')).line, 'موعد دكتور | 2026-10-04 19:00 | settled');
});

// ── A typed day moves an item that has a weekday ─────────────────────────

test('the Sunday doctor answered «بكرا المسا» / "tomorrow evening" moves to tomorrow evening — the typed day wins', async () => {
  const rows: Array<[string, string]> = [
    ['بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['tomorrow evening', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['מחר בערב', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['بكرا الساعة 5 المسا', 'موعد دكتور | 2026-09-29 17:00 | settled'],
    ['بعد بكرا الصبح', 'موعد دكتور | 2026-09-30 09:00 | settled'],
    ['tonight', 'موعد دكتور | 2026-09-28 20:00 | settled'],
    ['يوم الخميس الساعة 4 العصر', 'موعد دكتور | 2026-10-01 16:00 | settled'],
    // The item's own day named again, or no day: Sunday.
    ['الأحد المسا', 'موعد دكتور | 2026-10-04 19:00 | settled'],
    ['بالمسا', 'موعد دكتور | 2026-10-04 19:00 | settled'],
  ];
  for (const [freeText, expected] of rows) {
    assert.equal((await answerDoctor(freeText)).line, expected, freeText);
  }
});

test('a typed day whose hour has gone is not understood — never silently another day', async () => {
  // Monday 10:00: this morning's 09:00 has gone. Neither Sunday nor tomorrow is what was typed.
  for (const freeText of ['اليوم الصبح', 'this morning', 'היום בבוקר']) {
    const result = await answerDoctor(freeText);
    assert.deepEqual({ line: result.line, after: result.after }, { line: 'refused: answer_not_understood', after: 'موعد دكتور | 2026-10-04 19:00 | settled' }, freeText);
  }
});

test('on the model path too the typed day wins over the re-read\'s weekday', async () => {
  // Scripted re-reads of «سجّل موعد دكتور يوم الأحد» + the answer: a model
  // that keeps the sentence's Sunday, and one that reads the answer's day.
  const doctorOn = (date: string, time: string) => ({ ...reportAnswer(date, 'موعد دكتور', time), priority: { level: 'high', source: 'inferred', pressureAllowed: false, pressureImplied: false } });
  for (const reread of [doctorOn('2026-10-04', '19:00'), doctorOn('2026-09-29', '19:00')]) {
    const result = await answerDoctor('بكرا المسا', { reread });
    assert.equal(result.line, 'موعد دكتور | 2026-09-29 19:00 | settled', JSON.stringify(reread.localTimeSpec));
  }
  for (const reread of [doctorOn('2026-10-04', '17:00'), doctorOn('2026-09-29', '17:00')]) {
    assert.equal((await answerDoctor('بكرا الساعة 5 المسا', { reread })).line, 'موعد دكتور | 2026-09-29 17:00 | settled');
  }
});

// ── A question that takes no free text refuses it ────────────────────────

const BANK_AT_5 = 'بكرا الساعة 5 بدي أروح عالبنك';

async function answerAmPm(freeText: string, engine: 'rules' | 'model' = 'rules') {
  if (engine === 'model') {
    let calls = 0;
    const store = new MemoryCaptureProposalStore();
    const persistence = new TransactionalCapturePersistenceAdapter(createEmptyDomainState());
    const contract = await proposeCapture(BANK_AT_5, { now: MON_10, timezone: TZ, scopeId: 'pc-ampm', requestedEngine: 'rules' }, { store, persistence });
    const item = contract.items[0]!;
    assert.equal(item.clarification?.questionKey, 'ask_am_pm');
    assert.equal(item.clarification?.allowFreeText, false);
    const answer = (input: { freeText?: string; optionId?: string }) => answerClarification(
      { proposalId: contract.proposalId, itemId: item.itemId, questionId: item.clarification!.questionId, ...input },
      { now: MON_10, timezone: TZ, scopeId: 'pc-ampm' },
      { store, recordEvent: () => undefined, extractor: guardedMobileExtract, llmEngine: 'gemini', llmProvider: async () => { calls += 1; throw new LLMUnavailableError('provider_error'); } },
    );
    try {
      return { line: line((await answer({ freeText })).items[0]!), calls };
    } catch (error) {
      return { line: `refused: ${(error as { failure?: string }).failure ?? String(error)}`, after: line((await answer({ optionId: 'pm' })).items[0]!), calls };
    }
  }
  const uid = 'pc-ampm';
  return withMemoryStorage(async () => {
    await seedLiveAccount(uid); // #772: the proposal is written behind the account deletion fence
    const proposal = await proposeMobileCapture({ text: BANK_AT_5, timezone: TZ, referenceTime: MON_10.toISOString() }, { participantId: uid });
    const item = proposal.items[0]!;
    assert.equal(item.clarification?.questionKey, 'ask_am_pm');
    assert.equal(item.clarification?.allowFreeText, false);
    const answer = (input: { freeText?: string; optionId?: string }) => clarifyMobileCapture({
      proposalId: proposal.proposalId, itemId: item.itemId, questionId: item.clarification!.questionId, ...input,
      timezone: TZ, referenceTime: MON_10.toISOString(),
    }, { participantId: uid });
    try {
      return { line: line((await answer({ freeText })).items[0]!), calls: 0 };
    } catch (error) {
      return { line: `refused: ${(error as { failure?: string }).failure ?? String(error)}`, after: line((await answer({ optionId: 'pm' })).items[0]!), calls: 0 };
    }
  });
}

test('the am/pm question takes no free text: typed words are refused with free_text_not_allowed, never read as the morning', async () => {
  // FZ1 M3's rows: «بعد بكرا pm» and "I am not sure" were 05:00.
  for (const freeText of ['بعد بكرا pm', 'I am not sure', 'بعد بكرا م', 'المسا', 'pm', 'الساعة 7 المسا']) {
    for (const engine of ['rules', 'model'] as const) {
      assert.deepEqual(
        await answerAmPm(freeText, engine),
        { line: 'refused: free_text_not_allowed', after: 'أروح عالبنك | 2026-09-29 17:00 | settled', calls: 0 },
        `${engine}: ${freeText}`,
      );
    }
  }
  // A question that takes free text still reads it.
  assert.equal((await answerDoctor('الساعة 7 المسا')).line, 'موعد دكتور | 2026-10-04 19:00 | settled');
});

// ── The confirm echo of a time cleared at confirm ────────────────────────

test('a task cleared to no time at confirm echoes no time — the echo is what was stored', async () => {
  const uid = 'pc-echo';
  await withMemoryStorage(async () => {
    const text = 'لازم أشتري دوا من الصيدلية بكرا الساعة 5 المسا';
    await seedLiveAccount(uid); // #772: the proposal is written behind the account deletion fence
    const proposal = await proposeMobileCapture({ text, timezone: TZ, referenceTime: MON_10.toISOString() }, { participantId: uid });
    const item = proposal.items[0]!;
    assert.equal(line(item), 'أشتري دوا من الصيدلية | 2026-09-29 17:00 | settled');
    await seedLiveAccount(uid);
    const confirmed = await confirmMobileCapture({ proposalId: proposal.proposalId, itemIds: [item.itemId], edits: [{ itemId: item.itemId, resolvedTime: null }] }, { participantId: uid });
    assert.equal(confirmed.success, true, JSON.stringify(confirmed));
    const commitment = Object.values((await getParticipantStateSnapshot(uid)).commitments)[0]!;
    assert.equal(commitment.timeSpec.dueAt ?? null, null);
    assert.equal(commitment.timeSpec.remindAt ?? null, null);
    assert.deepEqual(confirmed.persisted.map((persisted) => persisted.resolvedTime), [null]);
  });
  // A time edited to another one echoes the new one. The mobile confirm checks
  // an edited time against the server's clock, not the proposal's reference
  // time, so a fixed instant here turned red the moment the real clock passed
  // it (2026-09-29 16:00Z). Two days ahead, on the hour, stays in the future.
  const later = new Date(Math.ceil((Date.now() + 2 * 86_400_000) / 3_600_000) * 3_600_000).toISOString();
  await withMemoryStorage(async () => {
    const text = 'لازم أشتري دوا من الصيدلية بكرا الساعة 5 المسا';
    await seedLiveAccount(uid); // #772: the proposal is written behind the account deletion fence
    const proposal = await proposeMobileCapture({ text, timezone: TZ, referenceTime: MON_10.toISOString() }, { participantId: uid });
    const item = proposal.items[0]!;
    await seedLiveAccount(uid);
    const confirmed = await confirmMobileCapture({ proposalId: proposal.proposalId, itemIds: [item.itemId], edits: [{ itemId: item.itemId, resolvedTime: later }] }, { participantId: uid });
    assert.deepEqual(confirmed.persisted.map((persisted) => persisted.resolvedTime), [later]);
  });
});

// ── Other-day words the move-back lacked ─────────────────────────────────

test('"the next day", «آخر الليل» and «الساعة 12 بالليل» name tomorrow: the model\'s tomorrow is kept, not moved back to today', () => {
  // Monday 22:00.
  const late = new Date('2026-09-28T19:00:00.000Z');
  const at = (text: string, date: string, time: string | null) => {
    const result = validateExtractionResult({ ...reportAnswer(date, 'x', time ?? '23:59'), localTimeSpec: { date, time, timezone: TZ } }, text, { now: late, timezone: TZ });
    return `${result.localTimeSpec?.date ?? '-'} ${result.localTimeSpec?.time ?? '-'}`;
  };
  const rows: Array<[string, string | null]> = [
    ['today I sort the files and send them the next day', null],
    ['اليوم آخر الليل الساعة 1 لازم أبعت الإيميل', '01:00'],
    ['اليوم الساعة 12 بالليل لازم أبعت الإيميل', '00:00'],
    ['اليوم نص الليل لازم أبعت الإيميل', '00:00'],
    ['send the email today at midnight', '00:00'],
  ];
  for (const [text, time] of rows) assert.equal(at(text, '2026-09-29', time), `2026-09-29 ${time ?? '-'}`, text);
  // Without them the move-back still asks on today (FZ1 N10).
  assert.equal(at('اليوم الساعة 2 بالليل لازم أبعت الإيميل', '2026-09-29', '02:00'), '2026-09-28 -');
});

// ── «تقرير اليوم قبل آخر الشهر» reads the same on both engines ────────────

test('«بدي أخلص تقرير اليوم قبل آخر الشهر»: both engines put it on today and ask the hour — the month\'s end is not picked silently', async () => {
  const text = 'بدي أخلص تقرير اليوم قبل آخر الشهر';
  const rules = (await proposeRules(text, MON_10)).items.map(line);
  assert.deepEqual(rules, ['أخلص تقرير قبل آخر الشهر | 2026-09-28 - | ask_time']);
  // Scripted: no day, and the month's end, the two readings that settled 30 Sep.
  // (The title is the model's own; the day and the question are what must agree.)
  for (const date of [null, '2026-09-30']) {
    const { contract } = await proposeModel(text, MON_10, recordedModel({ [text]: reportAnswer(date, 'أخلص تقرير') }).provider);
    assert.deepEqual(contract.items.map((item) => line(item).split(' | ').slice(1).join(' | ')), ['2026-09-28 - | ask_time'], `model ${date}`);
  }
  // Tomorrow said the same way: tomorrow, on both.
  const tomorrow = 'بدي أدفع الفاتورة بكرا قبل آخر الشهر';
  assert.deepEqual((await proposeRules(tomorrow, MON_10)).items.map((item) => item.resolvedDate), ['2026-09-29']);
  const model = await proposeModel(tomorrow, MON_10, recordedModel({ [tomorrow]: reportAnswer(null, 'أدفع الفاتورة') }).provider);
  assert.deepEqual(model.contract.items.map((item) => item.resolvedDate), ['2026-09-29']);
  // No day word: FX3's deadline on the 30th, unchanged.
  const plain = 'بدي أدفع الفاتورة قبل آخر الشهر';
  const fx3 = await proposeModel(plain, MON_10, recordedModel({ [plain]: reportAnswer(null, 'أدفع الفاتورة') }).provider);
  assert.deepEqual(fx3.contract.items.map(line), ['أدفع الفاتورة | 2026-09-30 - | settled']);
});

// ── Fix round (POLISH-CAPTURE-review.md) ─────────────────────────────────

test('fix I1: «غدا مع …» is tomorrow unless the sentence names another day — standard-Arabic "tomorrow with" keeps its day', async () => {
  const tomorrow: Array<[string, string | null]> = [
    ['اجتماع غدا مع العميل الساعة 11', '11:00'],
    ['عندي اجتماع غدا مع المدير الساعة 10', '10:00'],
    ['غدا مع المدير اجتماع الساعة 10', '10:00'],
    ['أراك غدا مع الفريق الساعة 9 صباحا', '09:00'],
    ['لدي اجتماع غدا مع مديري', null],
    ['سأتصل بأمي غدا مع الصباح', '09:00'],
  ];
  for (const [text, time] of tomorrow) {
    const item = (await proposeRules(text, MON_10)).items[0];
    assert.equal(item?.resolvedDate, '2026-09-29', text);
    if (time) assert.equal(localTimeSpecFor(new Date(item!.resolvedTime!), TZ)?.time, time, text);
  }
  // Another day named: «غدا» is the lunch, and stays in the title.
  assert.deepEqual((await proposeRules('عندي غدا مع أمي بكرا', MON_10)).items.map(line), ['عندي غدا مع أمي | 2026-09-29 - | ask_time']);
  assert.deepEqual((await proposeRules('يوم الخميس عندي غدا مع أمي', MON_10)).items.map((item) => [item.title, item.resolvedDate]), [['عندي غدا مع أمي', '2026-10-01']]);
});

test('fix I2: a past «خلص» after «و»/«ف» is still past narration; the first-person «أخلص»/«بخلص» are still commitments', async () => {
  for (const text of ['وخلص الاجتماع', 'وخلصت التقرير', 'والحمدلله وخلصنا المشروع', 'فخلص الموضوع', 'وخلصت الدورة اليوم', 'خلص الاجتماع', 'الاجتماع خلص', 'اليوم خلصت الدورة']) {
    const proposal = await proposeRules(text, MON_10);
    assert.equal(proposal.status, 'no_commitment', text);
    assert.equal(proposal.items.length, 0, text);
  }
  for (const text of ['أخلص التقرير بكرا', 'بخلص الشغل بكرا الساعة 5 المسا']) {
    assert.equal((await proposeRules(text, MON_10)).items.length, 1, text);
  }
});

test('fix I3: a typed answer that negates a day, offers two, or says "the next day" is not understood — never the day it said not to use', async () => {
  // (Round 3: an answer that rules one day out and names exactly one other is
  // clear, and takes that other day — see the next test. These stay refused.)
  for (const freeText of [
    'الخميس بدل بكرا المسا', 'بكرا أو الخميس المسا', 'tomorrow or Thursday evening', 'اليوم التاني المسا',
    // Each rule on its own: two days; an alternative; only a negated day.
    'بكرا الخميس المسا', 'بكرا أو بعد بكرا المسا', 'tomorrow or the day after tomorrow in the evening',
    'مش بكرا المسا', 'not tomorrow, in the evening', 'لا بكرا، مش الخميس المسا',
    // Undecided (round 3): a question, «ولا».
    'الخميس ولا بكرا؟ الخميس المسا', 'بكرا المسا ولا الصبح؟', 'بكرا ولا يهمك، المسا',
  ]) {
    assert.deepEqual(await answerDoctor(freeText), { line: 'refused: answer_not_understood', after: 'موعد دكتور | 2026-10-04 19:00 | settled', calls: 0 }, freeText);
  }
  // A plain day, or «لا،» as its own reply before one, still answers.
  assert.equal((await answerDoctor('بكرا المسا')).line, 'موعد دكتور | 2026-09-29 19:00 | settled');
  assert.equal((await answerDoctor('لا، بكرا المسا')).line, 'موعد دكتور | 2026-09-29 19:00 | settled');
  assert.equal((await answerDoctor('الخميس المسا')).line, 'موعد دكتور | 2026-10-01 19:00 | settled');
});

test('fix M1: company is only who it is with — no dangling preposition, no «مع السلامة», "with love" or «עם זאת»', () => {
  const rows: Array<[string, string, string]> = [
    ['بكرا بدي أطلع مع صحابي عالبحر مع العيلة', 'أطلع', 'أطلع مع صحابي'],
    ['بدي أتصل بسامي مع السلامة بكرا', 'أتصل بسامي', 'أتصل بسامي'],
    ['لازم أروح عالجيم مع إني تعبان بكرا', 'أروح عالجيم', 'أروح عالجيم'],
    ['לשלוח את הדוח עם זאת מחר', 'לשלוח את הדוח', 'לשלוח את הדוח'],
    ['send the card with love tomorrow', 'send the card', 'send the card'],
    ['I am done with it, tomorrow call Sami', 'I am done', 'I am done'],
    // Another «مع» ends the company: never «… مع سامي مع إني».
    ['بكرا بدي أحكي مع سامي مع إني تعبان', 'أحكي', 'أحكي مع سامي'],
    // Still restored.
    ['والخميس الساعة 6 المسا عندي عشا مع العيلة', 'عندي عشا', 'عندي عشا مع العيلة'],
    ['meeting with John tomorrow at 5', 'meeting', 'meeting with John'],
    ['dinner with the family on Thursday at 6pm', 'dinner', 'dinner with the family'],
  ];
  for (const [text, title, expected] of rows) {
    const result = validateExtractionResult({ ...reportAnswer('2026-10-01', title, '18:00'), action: title }, text, { now: N16_NOW, timezone: TZ });
    assert.equal(result.title, expected, text);
  }
});

test('fix M2: «12:30 المسا» typed to the time question is ambiguous too', async () => {
  for (const freeText of ['12:30 المسا', 'الساعة 12:30 المسا', '12:15 in the evening']) {
    assert.equal((await answerDoctor(freeText)).line, 'refused: answer_not_understood', freeText);
  }
});

test('fix M7: «الساعة 12 المسا» in the capture itself is asked on its day, on both engines — never 12:00 or 00:00 picked', async () => {
  const rows: Array<[string, string]> = [
    ['بكرا الساعة 12 المسا بدي أتصل بأمي', 'أتصل بأمي'],
    ['call mom tomorrow at 12 in the evening', 'call mom'],
    ['מחר ב-12 בערב להתקשר לאמא', 'להתקשר לאמא'],
  ];
  for (const [text, title] of rows) {
    const rules = (await proposeRules(text, MON_10)).items;
    assert.deepEqual(rules.map((item) => line(item).split(' | ').slice(1).join(' | ')), ['2026-09-29 - | ask_time'], `rules: ${text}`);
    for (const [date, time] of [['2026-09-29', '12:00'], ['2026-09-30', '00:00']] as const) {
      const { contract } = await proposeModel(text, MON_10, recordedModel({ [text]: reportAnswer(date, title, time) }).provider);
      assert.deepEqual(contract.items.map((item) => line(item).split(' | ').slice(1).join(' | ')), [`${date} - | ask_time`], `model ${date} ${time}: ${text}`);
    }
  }
  // Noon and midnight said as such are unchanged.
  assert.equal(line((await proposeRules('بكرا الساعة 12 الضهر بدي أتصل بأمي', MON_10)).items[0]!).split(' | ')[1], '2026-09-29 12:00');
  assert.equal(line((await proposeRules('بكرا الساعة 12 بالليل بدي أتصل بأمي', MON_10)).items[0]!).split(' | ')[1], '2026-09-29 00:00');
});

// ── Round 3 (re-review of the fix round) ──────────────────────────────────

test('round 3 N-I1: «غدا مع» is lunch only right after «عندي» — a day that belongs to something else does not make it lunch', async () => {
  const rows: Array<[string, string, string | null]> = [
    ['اجتماع غدا مع المدير بخصوص تقرير اليوم الساعة 11', '2026-09-29', '11:00'],
    ['موعد غدا مع الطبيب الساعة 4 بدل موعد اليوم', '2026-09-29', null],
    ['ذكرني اليوم إنه عندي اجتماع غدا مع المدير', '2026-09-29', null],
  ];
  for (const [text, date, time] of rows) {
    const item = (await proposeRules(text, MON_10)).items[0];
    assert.equal(item?.resolvedDate, date, text);
    if (time) assert.equal(localTimeSpecFor(new Date(item!.resolvedTime!), TZ)?.time, time, text);
  }
  // The pinned lunch rows are unchanged.
  assert.deepEqual((await proposeRules('عندي غدا مع أمي بكرا', MON_10)).items.map(line), ['عندي غدا مع أمي | 2026-09-29 - | ask_time']);
  assert.deepEqual((await proposeRules('يوم الخميس عندي غدا مع أمي', MON_10)).items.map((item) => [item.title, item.resolvedDate]), [['عندي غدا مع أمي', '2026-10-01']]);
  assert.deepEqual((await proposeRules('الخميس عنا غدا مع العيلة', MON_10)).items.map((item) => [item.title, item.resolvedDate]), [['عنا غدا مع العيلة', '2026-10-01']]);
});

test('round 3 (narrowed in round 4): an answer that rules a day out in a plain shape takes the other day — never the day ruled out', async () => {
  const rows: Array<[string, string]> = [
    ['لا بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['no, tomorrow evening', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['not today, tomorrow evening', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['not today but tomorrow evening', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['مش اليوم، بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['not tomorrow, Thursday evening', 'موعد دكتور | 2026-10-01 19:00 | settled'],
    ['مش بكرا، بعد بكرا المسا', 'موعد دكتور | 2026-09-30 19:00 | settled'],
    ['not tomorrow, the day after tomorrow in the evening', 'موعد دكتور | 2026-09-30 19:00 | settled'],
    ['مش بكرا، الأحد المسا', 'موعد دكتور | 2026-10-04 19:00 | settled'],
    ['لا بكرا، الخميس المسا', 'موعد دكتور | 2026-10-01 19:00 | settled'],
    ['لا، بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    // A leading «لا»/«לא» before one of two days rules that one out.
    ['לא מחר, ביום חמישי בערב', 'موعد دكتور | 2026-10-01 19:00 | settled'],
    ['לא היום, מחר בערב', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['لا اليوم، بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['לא מחר בערב', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    // One day, no negation: the whole answer is read, so the week after keeps its week.
    ['الأحد اللي بعد الجاي المسا', 'موعد دكتور | 2026-10-11 19:00 | settled'],
  ];
  for (const [freeText, expected] of rows) {
    assert.equal((await answerDoctor(freeText)).line, expected, freeText);
  }
});

// ── Round 4: default-refuse a negation outside the two plain shapes ───────

test('round 4 R3-I1: "not this weekday, that one a week on" is read with its week, and refused when the two are the same date', async () => {
  // The day left is read with the words after it: the week after.
  assert.equal((await answerDoctor('مش الأحد، الأحد اللي بعد الجاي المسا')).line, 'موعد دكتور | 2026-10-11 19:00 | settled');
  // Read with their words, these name the day they rule out: not understood, never that day.
  for (const freeText of ['مش الخميس، الخميس اللي بعده المسا', 'not Thursday, the Thursday after that, evening', 'not this Sunday, next Sunday evening', 'مش بكرا، بكرا المسا']) {
    assert.deepEqual(await answerDoctor(freeText), { line: 'refused: answer_not_understood', after: 'موعد دكتور | 2026-10-04 19:00 | settled', calls: 0 }, freeText);
  }
});

test('round 4 R3-I2: a negation or "can\'t" anywhere in the answer, outside the two plain shapes, is not understood', async () => {
  for (const freeText of [
    'ما بقدر بكرا المسا', 'مش فاضي بكرا المسا', 'مش راح أقدر بكرا المسا', 'مش هو بكرا المسا', 'بكرا؟ لا، المسا',
    "I can't tomorrow evening", "can't do tomorrow evening", 'not possible tomorrow evening', "I won't be free tomorrow evening",
    'I cannot tomorrow evening', 'לא יכול מחר בערב', 'אני לא יכול מחר בערב', 'אי אפשר מחר בערב',
    // Shapes the ruling does not whitelist: refused, the safe side.
    'بكرا لا، الخميس المسا', 'الأحد مش بكرا، المسا', 'بكرا، مش الخميس، المسا', 'بكرا لا، بعد بكرا المسا',
    'لا بكرا مش المسا', 'لا، المسا', 'not in the morning, the evening', '5 المسا مش الصبح',
    // Shape (b) only when X is nothing but a day, and Y opens with one day, carries no negation, alternative or second day.
    'مش أكيد بكرا، الخميس المسا', 'مش بكرا، الخميس مش المسا', 'not tomorrow, maybe Thursday evening', 'مش بكرا، يمكن الخميس المسا',
    'مش بكرا، الخميس المسا، الجمعة الصبح', 'not tomorrow, Thursday evening or later', 'مش بكرا، الخميس المسا أو بعدين',
  ]) {
    assert.deepEqual(await answerDoctor(freeText), { line: 'refused: answer_not_understood', after: 'موعد دكتور | 2026-10-04 19:00 | settled', calls: 0 }, freeText);
  }
  // Refused before anything is re-read: no model call is spent on it.
  const reread = reportAnswer('2026-09-29', 'موعد دكتور', '19:00');
  assert.deepEqual(await answerDoctor('ما بقدر بكرا المسا', { reread }), { line: 'refused: answer_not_understood', after: 'موعد دكتور | 2026-10-04 19:00 | settled', calls: 0 });
});

test('round 4: words that only look like a negation — «مش مشكلة», "no problem", «بعد ما», «ما بعد الضهر» — leave the answer readable', async () => {
  const rows: Array<[string, string]> = [
    ['مش مشكلة بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['ما في مشكلة، بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['no problem, tomorrow evening', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['אין בעיה, מחר בערב', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['بكرا بعد ما أخلص شغل المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['شو ما كان بكرا المسا', 'موعد دكتور | 2026-09-29 19:00 | settled'],
    ['بكرا ما بعد الضهر', 'موعد دكتور | 2026-09-29 14:00 | settled'],
  ];
  for (const [freeText, expected] of rows) {
    assert.equal((await answerDoctor(freeText)).line, expected, freeText);
  }
});

test('round 4 addendum: "busy", «مشغول», «עסוק», "nope", "nah", «لأ», «لاء», «أبداً» are refusals too — taken only in shape (a)/(b)', async () => {
  for (const freeText of [
    // («عندي شغل» is left out: "I have work" is not plainly "I can't" — coordinator ruling.)
    'busy tomorrow evening', "I'm busy tomorrow evening", 'مشغول بكرا المسا', 'مشغولة بكرا المسا',
    'עסוק מחר בערב', 'עסוקה מחר בערב', 'tomorrow evening? nope', 'tomorrow evening? nah', 'بكرا المسا لأ', 'بكرا لاء، المسا',
    'أبداً بكرا المسا', 'بكرا أبدا المسا', 'بكرا مشغول، الخميس المسا',
  ]) {
    assert.deepEqual(await answerDoctor(freeText), { line: 'refused: answer_not_understood', after: 'موعد دكتور | 2026-10-04 19:00 | settled', calls: 0 }, freeText);
  }
  // A leading one straight before one day is shape (a): that day.
  for (const freeText of ['nope, tomorrow evening', 'nah, tomorrow evening', 'لأ، بكرا المسا', 'لاء بكرا المسا']) {
    assert.equal((await answerDoctor(freeText)).line, 'موعد دكتور | 2026-09-29 19:00 | settled', freeText);
  }
  // In shape (b): «مش بكرا» is ruled out and the day after taken — unchanged.
  assert.equal((await answerDoctor('مش بكرا، الخميس المسا')).line, 'موعد دكتور | 2026-10-01 19:00 | settled');
});

// ── M2a understanding finalizer ────────────────────────────────────────

function understandingProposal(
  itemTitles: readonly string[],
  seeds: ReadonlyArray<{ id: string; kind: 'possible_goal' | 'consideration' | 'idea' | 'waiting_for'; summary: string }> = [],
  understood?: readonly CaptureUnderstoodPoint[],
): CaptureProposalContract {
  return {
    version: 'v1',
    proposalId: 'proposal-understanding',
    status: 'proposed',
    items: itemTitles.map((title, index) => ({
      itemId: `item-${index + 1}`,
      title,
      resolvedTime: null,
      needsClarification: false,
    })),
    seeds: seeds.map((seed) => ({ seedItemId: seed.id, kind: seed.kind, summary: seed.summary })),
    provenance: { requestedEngine: 'rules', executedEngine: 'rule-based', fallbackUsed: false },
    ...(understood ? { understood: [...understood] } : {}),
  } as CaptureProposalContract;
}

function understandingOrdinals(
  items: Record<string, number>,
  seeds: Record<string, number> = {},
): CaptureSourceOrdinals {
  return { items, seeds };
}

test('understood lines are the point itself: no repeated prefix, and mixed or other-language words stay intact', () => {
  const contract = understandingProposal(
    ['Zoom with دانا'],
    [{ id: 'seed-1', kind: 'consideration', summary: 'Thinking about السفر بالصيف' }],
  );
  const final = finalizeUnderstood(contract, 'ar', understandingOrdinals({ 'item-1': 0 }, { 'seed-1': 1 }));
  assert.deepEqual(final.understood?.map((point) => point.text), [
    'Zoom with دانا',
    'Thinking about السفر بالصيف',
  ]);
  for (const point of final.understood ?? []) {
    assert.ok(!/^(?:فهمت:|I understood:|הבנתי:)/.test(point.text), point.text);
  }
});

test('understood lines remove a URL run but keep the words around it, falling back only when nothing remains', () => {
  const contract = understandingProposal([
    'Call Dana at https://example.com/private tomorrow',
    'www.example.com/private',
  ]);
  const final = finalizeUnderstood(contract, 'en', understandingOrdinals({ 'item-1': 0, 'item-2': 1 }));
  assert.deepEqual(final.understood?.map((point) => point.text), [
    'Call Dana at tomorrow',
    'A point to review',
  ]);

  const bareDomain = finalizeUnderstood(
    understandingProposal(['Review notes.example.dev/private then call Dana']),
    'en',
    understandingOrdinals({ 'item-1': 0 }),
  );
  assert.equal(bareDomain.understood?.[0]?.text, 'Review then call Dana');
});

test('understood lines replace saved claims with a kind-neutral fallback in the proposal locale', () => {
  const english = finalizeUnderstood(
    understandingProposal(['I saved the dentist appointment']),
    'en',
    understandingOrdinals({ 'item-1': 0 }),
  );
  const arabic = finalizeUnderstood(
    understandingProposal(['حفظتلك موعد الدكتور']),
    'ar',
    understandingOrdinals({ 'item-1': 0 }),
  );
  assert.equal(english.understood?.[0]?.text, 'A point to review');
  assert.equal(arabic.understood?.[0]?.text, 'نقطة تحتاج إلى مراجعة');
});

test('understood lines match the client plain-text rule for links, saved claims, and kept words', () => {
  const cases = [
    { source: 'Meeting details at example.dev', expected: 'Meeting details at' },
    { source: 'Join on zoom.us/j/1 tomorrow', expected: 'Join on tomorrow' },
    { source: 'Join on zoom\u200B.us tomorrow', expected: 'Join on tomorrow' },
    { source: 'Join on zoom\u202E.us tomorrow', expected: 'Join on tomorrow' },
    { source: 'Join on zoـom.us tomorrow', expected: 'Join on tomorrow' },
    { source: 'Join on zoَom.us tomorrow', expected: 'Join on tomorrow' },
    { source: 'Open ftp://files.example.dev/private later', expected: 'Open later' },
    { source: 'Subscribe at webcal:team-calendar', expected: 'Subscribe at' },
    { source: 'Open ftp:// later', expected: 'Open later' },
    { source: 'Visit www. tomorrow', expected: 'Visit tomorrow' },
    { source: 'Subscribe at webcal: later', expected: 'Subscribe at later' },
    { source: "It's saved to your calendar", expected: 'A point to review' },
    { source: 'Dentist added to your list', expected: 'A point to review' },
    { source: 'حَفَظْتُ الموعد', expected: 'A point to review' },
    { source: 'حـفـظت الموعد', expected: 'A point to review' },
    { source: 'Xحفظت الموعد', expected: 'A point to review' },
    { source: 'تم الحفظ', expected: 'A point to review' },
    { source: 'رح ذكرك بكرا', expected: 'A point to review' },
    { source: 'ונשמר ביומן', expected: 'A point to review' },
    { source: 'Xנשמר ביומן', expected: 'A point to review' },
    { source: 'Pay 2.5 dinars for the bus', expected: 'Pay 2.5 dinars for the bus' },
    { source: 'Bring the forms, e.g. the passport', expected: 'Bring the forms, e.g. the passport' },
    { source: 'محفظة جديدة', expected: 'محفظة جديدة' },
    { source: 'Save money for the trip', expected: 'Save money for the trip' },
  ] as const;
  const contract = understandingProposal(cases.map(({ source }) => source));
  const ordinals = understandingOrdinals(Object.fromEntries(
    cases.map((_entry, index) => [`item-${index + 1}`, index]),
  ));
  const final = finalizeUnderstood(contract, 'en', ordinals);
  const lines = final.understood?.map((point) => point.text) ?? [];
  assert.deepEqual(lines, cases.map(({ expected }) => expected));

  // Fixed copies of the client's folding and link regexes. Root tests cannot
  // import mobile code; keep these aligned with mobile/src/api/schemas/understoodText.ts.
  const appFoldedAway = /[ً-ٰٟۖ-ۭ֑-ׇـ​-‏‪-‮⁠-⁩﻿]/g;
  const appLink = /(?<![a-z0-9-])(?:[a-z0-9.!#$%&'*+/=?^_{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}|[a-z][a-z0-9+.-]*:\/\/[^\s]*|www\.[^\s]*|webcal:[^\s]*|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?![a-z0-9-])(?:[/?#][^\s]*)?)/gi;
  const appFileExtension = /\.(?:pdf|doc|docx|xls|xlsx|ppt|pptx|txt|jpg|jpeg|png|heic|mp3|mp4|zip)$/i;
  const appHonorific = /^(?:Mr|Dr|Mrs|Ms)\.[A-Z][A-Za-z0-9-]*$/;
  const appFold = (text: string) => text
    .replace(appFoldedAway, '')
    .replace(/[آأإٱ]/g, 'ا')
    .replace(/\s+/g, ' ');
  const appHasLink = (text: string) => Array.from(appFold(text).matchAll(appLink)).some((match) => {
    const run = match[0];
    const lower = run.toLowerCase();
    if (run.includes('://') || lower.startsWith('www.') || lower.startsWith('webcal:')) return true;
    if (run.includes('@') || /[/?#]/.test(run)) return true;
    return !appFileExtension.test(run) && !appHonorific.test(match[0]);
  });

  for (const line of lines) {
    assert.equal(appHasLink(line), false, `client rejects link in: ${line}`);
    assert.equal(claimsSaved(line), false, `client rejects saved claim in: ${line}`);
  }
});

test('understood link stripping keeps file names and honorifics, but removes hosts and whole email addresses', () => {
  const fileExtensions = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'jpg', 'jpeg', 'png', 'heic', 'mp3', 'mp4', 'zip'];
  const cases = [
    ...fileExtensions.map((extension) => ({ source: `check report.${extension}`, expected: `check report.${extension}` })),
    { source: 'Read Mr.Smith notes', expected: 'Read Mr.Smith notes' },
    { source: 'Read Dr.Smith notes', expected: 'Read Dr.Smith notes' },
    { source: 'Read Mrs.Smith notes', expected: 'Read Mrs.Smith notes' },
    { source: 'Read Ms.Smith notes', expected: 'Read Ms.Smith notes' },
    { source: 'meet at cafe.de', expected: 'meet at' },
    { source: 'send it to bob@mail.co', expected: 'send it to' },
    { source: 'open report.pdf/private later', expected: 'open later' },
    { source: 'open https://files.example.pdf/private later', expected: 'open later' },
    { source: 'visit Dr.Smith.com tomorrow', expected: 'visit tomorrow' },
  ];
  const final = finalizeUnderstood(
    understandingProposal(cases.map(({ source }) => source)),
    'en',
    understandingOrdinals(Object.fromEntries(cases.map((_entry, index) => [`item-${index + 1}`, index]))),
  );
  assert.deepEqual(final.understood?.map((point) => point.text), cases.map(({ expected }) => expected));
  assert.ok(final.understood?.every((point) => !point.text.endsWith('@')));
});

test('understood lines remove controls and clip overlong text to 160 characters with an ellipsis', () => {
  const contract = understandingProposal(['Call\u0000Dana\nnow', 'x'.repeat(220)]);
  const final = finalizeUnderstood(contract, 'en', understandingOrdinals({ 'item-1': 0, 'item-2': 1 }));
  assert.equal(final.understood?.[0]?.text, 'Call Dana now');
  assert.equal(final.understood?.[1]?.text.length, 160);
  assert.ok(final.understood?.[1]?.text.endsWith('…'));
});

// Load pass F3 (2026-10-07) and Codex inspection F3-002: a joining «و» /
// "and" / «ו» is dropped once, where a follower clause's item or seed is
// made (`withoutClauseJoiner`, tests/mobile/captureJoinerTitle.test.ts). The
// summary shows the stored words as they are, so the line and the card can
// never say different words. These two tests said the opposite before: the
// line dropped the joiner while the seed kept it.
test('understood lines show a seed summary exactly as stored, joiner or not', () => {
  const seeds = [
    { id: 'seed-ar', kind: 'consideration' as const, summary: 'وعم بفكر أسافر الصيف الجاي' },
    { id: 'seed-en', kind: 'consideration' as const, summary: "and I'm thinking about travelling" },
    { id: 'seed-he', kind: 'consideration' as const, summary: 'ואני חושב על נסיעה' },
  ];
  const contract = understandingProposal(['Call Dana tomorrow'], seeds);
  const final = finalizeUnderstood(
    contract,
    'ar',
    understandingOrdinals({ 'item-1': 0 }, { 'seed-ar': 1, 'seed-en': 2, 'seed-he': 3 }),
  );

  assert.deepEqual(final.understood?.map((point) => point.text), ['Call Dana tomorrow', ...seeds.map((seed) => seed.summary)]);
  assert.deepEqual(final.seeds.map((seed) => seed.summary), seeds.map((seed) => seed.summary));
});

test('understood lines keep a leading conjunction when it was first or the remainder is not a recognised clause', () => {
  const seeds = [
    { id: 'seed-first', kind: 'consideration' as const, summary: 'وعم بفكر أسافر' },
    { id: 'seed-ar-word', kind: 'idea' as const, summary: 'وظيفة جديدة' },
    { id: 'seed-en-fragment', kind: 'idea' as const, summary: 'and Dana' },
    { id: 'seed-he-word', kind: 'idea' as const, summary: 'ויזה חדשה' },
  ];
  const final = finalizeUnderstood(
    understandingProposal([], seeds),
    'ar',
    understandingOrdinals({}, { 'seed-first': 0, 'seed-ar-word': 1, 'seed-en-fragment': 2, 'seed-he-word': 3 }),
  );

  assert.deepEqual(final.understood?.map((point) => point.text), seeds.map((seed) => seed.summary));
});

test('understood order follows interleaved source ordinals, then its stored order stays authoritative', () => {
  const contract = understandingProposal(
    ['First item', 'Second item'],
    [{ id: 'seed-1', kind: 'idea', summary: 'Middle idea' }],
  );
  const initial = finalizeUnderstood(
    contract,
    'en',
    understandingOrdinals({ 'item-1': 2, 'item-2': 0 }, { 'seed-1': 1 }),
  );
  assert.deepEqual(initial.understood?.map((point) => (
    point.kind === 'commitment' ? point.itemId : point.seedItemId
  )), ['item-2', 'seed-1', 'item-1']);

  const afterClarification = finalizeUnderstood(
    { ...initial, items: initial.items.map((item) => ({ ...item, title: `${item.title} updated` })) },
    'en',
    understandingOrdinals({ 'item-1': 0, 'item-2': 2 }, { 'seed-1': 1 }),
  );
  assert.deepEqual(afterClarification.understood?.map((point) => (
    point.kind === 'commitment' ? point.itemId : point.seedItemId
  )), ['item-2', 'seed-1', 'item-1']);
  assert.deepEqual(afterClarification.understood?.map((point) => point.text), [
    'Second item updated', 'Middle idea', 'First item updated',
  ]);
});

test('a legacy proposal without source ordinals gets no understood ordering', () => {
  const legacy = understandingProposal(
    ['First item'],
    [{ id: 'seed-1', kind: 'consideration', summary: 'A thought between old items' }],
  );
  assert.equal(finalizeUnderstood(legacy, 'en').understood, undefined);
});

// ── M2a round 4 mutation closures ───────────────────────────────────────

test('spelled Arabic count ranges never ask morning/evening or acquire an end', async () => {
  for (const unit of ['أشخاص', 'مرات', 'أيام', 'ساعات', 'دقايق']) {
    const text = `اجتماع من أربعة لثمانية ${unit}`;
    const proposal = await proposeRules(text, MON_10);
    const item = proposal.items[0];
    assert.ok(item, `${text}: no item`);
    assert.notEqual(item.clarification?.field, 'time_period', `${text}: count became an am/pm question`);
    assert.equal(item.endTime, undefined, `${text}: count acquired an end`);
    const reply = templateReply({ language: 'ar', proposal });
    assert.doesNotMatch(reply, /الصبح ولا المسا/, `${text}: ${reply}`);
  }
});

test('a repeated DST end clock chooses the earlier offset directly and through a captured range', async () => {
  assert.equal(
    rangeEndInstant('2026-10-25', '00:30', 'Asia/Jerusalem', 60)?.toISOString(),
    '2026-10-24T22:30:00.000Z',
  );

  const proposal = await withMemoryStorage(async () => {
    await seedLiveAccount('m2a-dst-range'); // #772: the proposal is written behind the account deletion fence
    return proposeMobileCapture({
      text: 'Meeting tomorrow from 12:30am to 1:30am',
      timezone: 'Asia/Jerusalem',
      referenceTime: '2026-10-24T07:00:00.000Z',
    }, { participantId: 'm2a-dst-range' });
  });
  assert.equal(proposal.items.length, 1, JSON.stringify(proposal.items));
  assert.equal(proposal.items[0]!.resolvedTime, '2026-10-24T21:30:00.000Z');
  assert.equal(proposal.items[0]!.endTime, '2026-10-24T22:30:00.000Z');
});

test('the words override a mismatched model start and invented ten-hour end', async () => {
  const text = 'اجتماع اليوم من 4 لـ 8 المسا';
  const modelResult = {
    ...reportAnswer('2026-09-28', 'اجتماع', '17:00'),
    timeAnchor: 'event',
    rangeMinutes: 600,
  };
  const { contract } = await proposeModel(
    text,
    N15_NOW,
    recordedModel({ [text]: modelResult }).provider,
  );

  assert.equal(contract.items.length, 1, JSON.stringify(contract.items));
  assert.equal(contract.items[0]!.resolvedTime, '2026-09-28T13:00:00.000Z');
  assert.equal(contract.items[0]!.endTime, '2026-09-28T17:00:00.000Z');
});
