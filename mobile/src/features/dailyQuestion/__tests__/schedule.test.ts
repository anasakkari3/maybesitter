/** Which question, and on which day (2026-12). Pure: every day is passed in. */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadDailyQuestion, saveDailyQuestion } from '../../../lib/deviceSettings/dailyQuestion';
import { EMPTY_ANSWERS, ROUTINE_QUESTIONS, toRoutinePayload, type RoutineAnswers, type RoutineQuestion } from '../../routine/routineProfile';
import { shiftDayKey } from '../../../i18n/format';
import { EMPTY_CACHE } from '../../../lib/deviceSettings/routineCache';
import { ASK_ORDER, afterAnswer, afterDismissal, dailyQuestionFor, payloadWith, standingAnswers, startedOn } from '../schedule';

const FIRST = '2026-12-10';
const day = (n: number) => shiftDayKey(FIRST, n);
const ask = (record = startedOn(FIRST), today = day(1), answers: RoutineAnswers = EMPTY_ANSWERS) =>
  dailyQuestionFor({ record, today, answers });

describe('when', () => {
  it('not on the first day, and from the second', () => {
    expect(ask(startedOn(FIRST), FIRST)).toBeNull();
    expect(ask(startedOn(FIRST), day(1))).toBe(ASK_ORDER[0]);
  });

  it('one a day, whether it was answered or put off', () => {
    const answered = afterAnswer(startedOn(FIRST), 'reminder', day(1));
    expect(ask(answered, day(1))).toBeNull();
    expect(ask(answered, day(2))).toBe('sleep');
    const putOff = afterDismissal(startedOn(FIRST), day(1));
    expect(ask(putOff, day(1))).toBeNull();
    expect(ask(putOff, day(2))).toBe('reminder');
  });

  it('two "not now" in a row: fourteen quiet days', () => {
    const twice = afterDismissal(afterDismissal(startedOn(FIRST), day(1)), day(2));
    for (let n = 2; n <= 16; n += 1) expect(ask(twice, day(n))).toBeNull();
    expect(ask(twice, day(17))).not.toBeNull();
    // And one more on its own does not start another silence.
    const third = afterDismissal(twice, day(17));
    expect(ask(third, day(18))).not.toBeNull();
  });

  it('an answer between them breaks the row', () => {
    const record = afterDismissal(afterAnswer(afterDismissal(startedOn(FIRST), day(1)), 'reminder', day(2)), day(3));
    expect(ask(record, day(4))).not.toBeNull();
  });

  it('days nobody opened it neither count nor break the row', () => {
    const twice = afterDismissal(afterDismissal(startedOn(FIRST), day(1)), day(9));
    expect(ask(twice, day(10))).toBeNull();
    expect(ask(twice, day(24))).not.toBeNull();
  });

  it('a phone whose date goes backwards is not asked again', () => {
    expect(ask(afterAnswer(startedOn(FIRST), 'reminder', day(5)), day(3))).toBeNull();
  });
});

describe('which', () => {
  it('every question once, then nothing for ever', () => {
    let record = startedOn(FIRST);
    const asked: RoutineQuestion[] = [];
    for (let n = 1; n <= 5; n += 1) {
      const question = ask(record, day(n))!;
      asked.push(question);
      record = afterAnswer(record, question, day(n));
    }
    expect([...asked].sort()).toEqual([...ROUTINE_QUESTIONS].sort());
    expect(ask(record, day(6))).toBeNull();
    expect(ask(record, day(400))).toBeNull();
  });

  it('only what the account has not said already', () => {
    const answers: RoutineAnswers = { ...EMPTY_ANSWERS, reminder: 'soft', sleep: 'late', quiet: 'none' };
    expect(ask(startedOn(FIRST), day(1), answers)).toBe('focus');
    expect(ask(startedOn(FIRST), day(1), { ...answers, focus: 'none', fixed: 'none' })).toBeNull();
  });

  it('the reminder question first: every save states one, so later it would read as answered', () => {
    expect(ASK_ORDER[0]).toBe('reminder');
    expect(toRoutinePayload({ ...EMPTY_ANSWERS, sleep: 'late' }, 'UTC').preferredReminderIntensity).toBe('softAwareness');
  });

  it('"no regular time" stays answered, though the account cannot say so', () => {
    const record = afterAnswer(startedOn(FIRST), 'focus', day(1));
    const answers: RoutineAnswers = { ...EMPTY_ANSWERS, reminder: 'soft', sleep: 'late', focus: null };
    expect(ask(record, day(2), answers)).toBe('fixed');
  });
});

describe('what the account has said', () => {
  const SERVER = {
    schemaVersion: 1, updatedAt: '2026-12-09T10:00:00.000Z', timezone: 'UTC', surveySkipped: false,
    sleepWindow: { start: '23:30', end: '07:30' }, focusWindows: [], fixedCommitmentWindows: [],
    preferredReminderIntensity: 'followUp' as const, quietHours: { start: '22:17', end: '06:43' },
  };

  it('is the server\'s copy when it is the newer one', () => {
    const cache = { ...EMPTY_CACHE, updatedAt: '2026-12-01T00:00:00.000Z', answers: { ...EMPTY_ANSWERS, sleep: 'early' as const } };
    expect(standingAnswers(cache, SERVER)).toMatchObject({ sleep: 'standard', reminder: 'followUp', focus: null });
  });

  it('is this phone\'s when that is still to be sent', () => {
    const cache = { ...EMPTY_CACHE, pendingSync: true, updatedAt: '2026-12-01T00:00:00.000Z', answers: { ...EMPTY_ANSWERS, sleep: 'early' as const } };
    expect(standingAnswers(cache, SERVER)).toMatchObject({ sleep: 'early', reminder: null });
  });

  it('is nothing for somebody who skipped the survey', () => {
    expect(standingAnswers(null, { ...SERVER, surveySkipped: true, sleepWindow: null, quietHours: null, preferredReminderIntensity: 'softAwareness' }))
      .toEqual(EMPTY_ANSWERS);
    expect(standingAnswers(null, null)).toEqual(EMPTY_ANSWERS);
  });

  it('a saved answer leaves the others alone, hours no chip stands for included', () => {
    const answers = { ...standingAnswers(null, SERVER), focus: 'workday' as const };
    const payload = payloadWith('focus', answers, { routine: SERVER, pendingSync: false, timezone: 'Asia/Amman' });
    expect(payload).toEqual({
      timezone: 'Asia/Amman', surveySkipped: false,
      sleepWindow: { start: '23:30', end: '07:30' },
      focusWindows: [{ start: '09:00', end: '17:00', label: 'work_study' }],
      fixedCommitmentWindows: [],
      preferredReminderIntensity: 'followUp',
      quietHours: { start: '22:17', end: '06:43' },
    });
  });

  it('and those hours are not asked about', () => {
    const answers = { ...standingAnswers(null, SERVER), focus: 'none' as const, fixed: 'none' as const };
    expect(answers.quiet).toBeNull();
    expect(dailyQuestionFor({ record: startedOn(FIRST), today: day(1), answers, routine: SERVER })).toBeNull();
  });

  it('but the question\'s own answer replaces them', () => {
    const payload = payloadWith('quiet', { ...EMPTY_ANSWERS, quiet: 'none' }, { routine: SERVER, pendingSync: false, timezone: 'UTC' });
    expect(payload.quietHours).toBeNull();
  });
});

describe('what is remembered', () => {
  beforeEach(async () => { await AsyncStorage.clear(); });

  it('belongs to one account', async () => {
    const record = afterAnswer(startedOn(FIRST), 'sleep', day(1));
    await saveDailyQuestion('a', record);
    expect(await loadDailyQuestion('a', day(2))).toEqual(record);
    expect(await loadDailyQuestion('b', day(2))).toEqual(startedOn(day(2)));
  });

  it('starts counting the first time it is looked at', async () => {
    await loadDailyQuestion('a', FIRST);
    expect(await loadDailyQuestion('a', day(1))).toEqual(startedOn(FIRST));
  });

  it.each([['{'], ['{"firstDay":5}'], ['{"firstDay":"2026-12-10","doneDay":null,"dismissals":"x","pausedUntil":null,"answered":[]}']])(
    'starts again from something it cannot read (%s)', async (raw) => {
      await AsyncStorage.setItem('dailyQuestion.v1:a', raw);
      expect(await loadDailyQuestion('a', FIRST)).toEqual(startedOn(FIRST));
    });

  it('a phone with no storage asks nothing', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('no disk') as never);
    expect(await loadDailyQuestion('a', FIRST)).toBeNull();
  });

  it('never holds an answer', async () => {
    await saveDailyQuestion('a', afterAnswer(startedOn(FIRST), 'sleep', day(1)));
    expect(Object.keys(JSON.parse((await AsyncStorage.getItem('dailyQuestion.v1:a'))!)).sort())
      .toEqual(['answered', 'dismissals', 'doneDay', 'firstDay', 'pausedUntil']);
  });
});
