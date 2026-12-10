import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useOptionalAuth } from '../../auth/AuthProvider';
import { onBeforeSignOut } from '../../auth/beforeSignOut';
import { useTimeZone } from '../../i18n/timezone';
import { expireVisit, forgetAccount, noteLeft, noteUse } from './returnVisitStore';
import { useReturnVisit } from './useReturnVisit';

/**
 * Draws nothing. Records each use of the app by the signed-in account — when
 * it comes to the front and when it leaves — so the next visit can tell a
 * return from an ordinary opening, and takes the card down at midnight.
 *
 * Mounted beside the other whole-session hosts rather than on Today: a week
 * spent in the Calendar tab is not a week away.
 */
export function ReturnVisitMount() {
  const uid = useOptionalAuth()?.user?.uid ?? null;
  const timeZone = useTimeZone();
  const { visit } = useReturnVisit();

  useEffect(() => {
    if (!uid) return;
    // A push or a place can start the app behind the lock screen. That is not a use.
    if (AppState.currentState !== 'background') void noteUse(uid, Date.now(), timeZone);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void noteUse(uid, Date.now(), timeZone);
      else if (state === 'background') void noteLeft(uid, Date.now());
    });
    const stop = onBeforeSignOut(async (reason) => {
      if (reason === 'deleted') await forgetAccount(uid);
    });
    return () => {
      sub?.remove();
      stop();
    };
  }, [uid, timeZone]);

  const until = visit?.until ?? null;
  useEffect(() => {
    if (!uid || until === null) return;
    // A second past midnight, so the clock has certainly reached it.
    const timer = setTimeout(() => expireVisit(uid, Date.now()), Math.max(0, until - Date.now()) + 1_000);
    return () => clearTimeout(timer);
  }, [uid, until]);

  return null;
}
