/**
 * When Today's small question was last asked here, per account (2026-12):
 * local dates, a count, and the names of the questions answered — never an
 * answer. The rule is in `features/dailyQuestion/schedule.ts`.
 *
 * Two ways to fail, and neither asks anything today: storage that cannot be
 * read gives no record at all, and a record that cannot be understood starts
 * again from its first day.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { startedOn, type DailyQuestionRecord } from '../../features/dailyQuestion/schedule';
import { ROUTINE_QUESTIONS, type RoutineQuestion } from '../../features/routine/routineProfile';

const keyFor = (uid: string) => `dailyQuestion.v1:${uid}`;
const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

function parse(raw: string | null): DailyQuestionRecord | null {
  if (!raw) return null;
  try {
    const { firstDay, doneDay, dismissals, pausedUntil, answered } = JSON.parse(raw) as Partial<DailyQuestionRecord>;
    if (!isDay(firstDay) || !Array.isArray(answered) || !Number.isInteger(dismissals)) return null;
    if ((doneDay !== null && !isDay(doneDay)) || (pausedUntil !== null && !isDay(pausedUntil))) return null;
    return {
      firstDay, doneDay, pausedUntil, dismissals: dismissals!,
      answered: answered.filter((question): question is RoutineQuestion => ROUTINE_QUESTIONS.includes(question)),
    };
  } catch {
    return null;
  }
}

/** The record, started today if there is none. Null when this phone cannot say. */
export async function loadDailyQuestion(uid: string, today: string): Promise<DailyQuestionRecord | null> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(keyFor(uid));
  } catch {
    return null;
  }
  const record = parse(raw);
  if (record) return record;
  const started = startedOn(today);
  await saveDailyQuestion(uid, started);
  return started;
}

export async function saveDailyQuestion(uid: string, record: DailyQuestionRecord): Promise<void> {
  try {
    await AsyncStorage.setItem(keyFor(uid), JSON.stringify(record));
  } catch {
    // Best effort: a question asked twice in a day, at worst.
  }
}
