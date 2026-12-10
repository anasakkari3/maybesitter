import { shiftDayKey } from '../../i18n/format';
import type { NotificationPermission } from '../../notifications/permission';

/**
 * When the first saves ask «هل نذكّرك به في وقته؟» (2026-12).
 *
 * At most twice, ever, per account on this phone: the question is an offer,
 * and an offer made every time is nagging. The second one waits — until
 * another day when the first was simply left there, a week when it was
 * answered with «ليس الآن».
 */
export const MAX_REMIND_ASKS = 2;
export const REMIND_AGAIN_AFTER_DAYS = 7;

export interface RemindAskRecord {
  /** How many times the card has been on screen. */
  shown: number;
  /** The local day it was last shown, YYYY-MM-DD. */
  lastShown: string | null;
  /** The local day it was last answered with a no, on the card or to the phone. */
  declined: string | null;
}

export const EMPTY_REMIND_ASK: RemindAskRecord = { shown: 0, lastShown: null, declined: null };

export type RemindView =
  /** No card. */
  | 'none'
  /** The question, and the phone's own prompt on a yes. */
  | 'ask'
  /** The phone will not ask any more: the way to its settings. */
  | 'blocked';

/**
 * `permission` is the app's reading of it (`getNotificationPermission`):
 * Android 13's never-asked `denied` has already become `undetermined` there.
 */
export function remindView({ record, today, permission, wanted }: {
  record: RemindAskRecord;
  today: string;
  permission: NotificationPermission;
  /** The account's own reminders switch. Off means it was already answered. */
  wanted: boolean;
}): RemindView {
  if (!wanted) return 'none';
  if (permission === 'granted' || permission === 'provisional') return 'none';
  if (record.shown >= MAX_REMIND_ASKS) return 'none';
  if (record.declined !== null && today < shiftDayKey(record.declined, REMIND_AGAIN_AFTER_DAYS)) return 'none';
  if (record.lastShown !== null && today <= record.lastShown) return 'none';
  return permission === 'denied' ? 'blocked' : 'ask';
}
