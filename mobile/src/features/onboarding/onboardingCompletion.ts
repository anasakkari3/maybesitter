import { useEffect } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthProvider';
import { postOnboardingCompleted } from '../../api/endpoints/consents';
import {
  clearCompletionPending,
  isCompletionPending,
  markCompletionPending,
} from '../../lib/deviceSettings/onboardingCompletion';

/**
 * Telling the account that the first run is over (2026-12).
 *
 * Quietly, and never in anybody's way: the person is already in the app. A
 * send that fails leaves the note where it is, and it goes again on the next
 * launch or when the phone comes back online. There is nothing to show and
 * nothing to ask, so no failure here reaches the screen.
 */
let marking: Promise<void> = Promise.resolve();
const sending = new Set<string>();

/** Start was pressed: the note is kept; `OnboardingCompletionMount` delivers it. */
export function completeOnboarding(uid: string): void {
  marking = markCompletionPending(uid);
}

async function deliver(uid: string): Promise<void> {
  await marking;
  if (sending.has(uid) || !(await isCompletionPending(uid)) || sending.has(uid)) return;
  sending.add(uid);
  try {
    await postOnboardingCompleted({ asUid: uid });
    await clearCompletionPending(uid);
  } catch {
    // Kept for the next try.
  } finally {
    sending.delete(uid);
  }
}

/** Delivers a note that is waiting: once when the app opens, then on each reconnect. */
export function OnboardingCompletionMount(): null {
  const uid = useAuth().user?.uid ?? null;
  useEffect(() => {
    if (!uid) return;
    void deliver(uid);
    return onlineManager.subscribe(online => { if (online) void deliver(uid); });
  }, [uid]);
  return null;
}

export function resetCompletionForTests(): void {
  sending.clear();
  marking = Promise.resolve();
}
