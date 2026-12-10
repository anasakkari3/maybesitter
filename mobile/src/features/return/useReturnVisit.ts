import { useCallback, useSyncExternalStore } from 'react';
import { useOptionalAuth } from '../../auth/AuthProvider';
import type { ReturnVisit } from './returnVisit';
import { dismissVisit, isWorking, peekVisit, subscribe } from './returnVisitStore';

/**
 * Whether this person just came back after days away (launch lane `return`).
 *
 * `showing` is true while the return card is on Today: from the first use
 * after three full days until an action or the end of that day. Today reads
 * it to put the pending-review entry and the reschedule proposal lower while
 * it is — lower, never gone. False with nobody signed in.
 */
export function useReturnVisit(): { showing: boolean; visit: ReturnVisit | null; working: boolean; dismiss: () => void } {
  const uid = useOptionalAuth()?.user?.uid ?? null;
  const visit = useSyncExternalStore(subscribe, () => peekVisit(uid));
  const working = useSyncExternalStore(subscribe, () => isWorking(uid));
  const dismiss = useCallback(() => { if (uid) void dismissVisit(uid); }, [uid]);
  return { showing: visit !== null, visit, working, dismiss };
}
