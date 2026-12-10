/**
 * How often this account was offered reminders on this phone (2026-12): a
 * count and two local dates, never what was saved. The notification
 * permission is this phone's, so whether it was asked about is too. The rule
 * is in `features/reminders/remindOnSave.ts`.
 *
 * Unreadable counts as already asked. Losing this must not turn an offer made
 * at most twice into one made on every save; Settings → Notifications is
 * always there.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { EMPTY_REMIND_ASK, MAX_REMIND_ASKS, type RemindAskRecord } from '../../features/reminders/remindOnSave';

const keyFor = (uid: string) => `reminders.ask.v1:${uid}`;
const SPENT: RemindAskRecord = { ...EMPTY_REMIND_ASK, shown: MAX_REMIND_ASKS };
const isDay = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));

export async function loadRemindAsk(uid: string): Promise<RemindAskRecord> {
  try {
    const stored = await AsyncStorage.getItem(keyFor(uid));
    if (stored === null) return EMPTY_REMIND_ASK;
    const { shown, lastShown, declined } = JSON.parse(stored) as Partial<RemindAskRecord>;
    if (!Number.isInteger(shown) || !isDay(lastShown) || !isDay(declined)) return SPENT;
    return { shown: shown!, lastShown, declined };
  } catch {
    return SPENT;
  }
}

export async function saveRemindAsk(uid: string, record: RemindAskRecord): Promise<void> {
  try {
    await AsyncStorage.setItem(keyFor(uid), JSON.stringify(record));
  } catch {
    // Best effort: asked once more than it should be, at worst.
  }
}
