import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useAuth } from '../../auth/AuthProvider';
import { AuthGate } from '../../auth/AuthGate';
import { useConsents } from '../../api/queries';
import { useApp } from '../../state/AppContext';
import { FirstRunStep } from './FirstRunStep';
import { OnboardingCompletionMount, completeOnboarding } from './onboardingCompletion';
import { RoutineSyncMount } from '../routine/RoutineSyncMount';
import {
  clearOnboardingProgress,
  loadOnboardingProgress,
  resolveOnboardingGate,
  saveOnboardingProgress,
  type AccountOnboardingSignal,
  type OnboardingProgress,
} from '../../lib/deviceSettings/onboardingProgress';
import { isCompletionPending } from '../../lib/deviceSettings/onboardingCompletion';

/**
 * The invariant UC-1.7 (#151) protects, extended by UC-2.R1 (#171): a signed-in
 * user who has not read the first screen cannot reach the product.
 *
 * `AuthGate` already had the slot for this and rendered nothing in it. This
 * fills it, from three sources:
 *
 *  - **this install** — it finished here;
 *  - **the account** — `GET /api/mobile/consents` says it did, on any phone
 *    (audit 2026-10-03, #5);
 *  - **a note on this phone** — this account finished here and the server has
 *    not been told yet (`lib/deviceSettings/onboardingCompletion.ts`).
 *
 * `resolveOnboardingGate` holds the rule; read it there.
 *
 * ── Why it is read once, not watched ─────────────────────────────
 *
 * The stored value is read on mount and when the uid changes. It is not polled
 * and there is no listener: the only thing that finishes the first run is
 * `FirstRunStep` telling this component it did. A watcher would be a second
 * source of truth for a fact that already has one.
 *
 * ── Another person always gets the screen ────────────────────────
 *
 * Signing out clears this install's copy, and so does one account following
 * another without a sign-out between them: a shared phone must not hand the
 * next person somebody else's finished state. Their *account* answers for
 * them, and a brand-new one has answered nothing.
 */
/** How long the gate holds on the blank view for the account's answer. */
export const HOLD_MS = 3000;

export function OnboardingGate({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const { p, actions } = useApp();
  const uid = user?.uid ?? null;
  const [device, setDevice] = useState<OnboardingProgress | null>(null);
  const [finishedHere, setFinishedHere] = useState(false);
  const [fellBack, setFellBack] = useState(false);
  const [decision, setDecision] = useState<boolean | null>(null);
  // Asked only when the device has nothing to say: a finished install never
  // waits on the network to open.
  const consents = useConsents({ enabled: device === 'welcome' });

  // Adjusted during render, not in an effect: the lint refuses a synchronous
  // `setState` inside one, and this is exactly the case React documents it for
  // — state that has to change because another value did.
  const [seen, setSeen] = useState({ status, uid });
  if (seen.status !== status || seen.uid !== uid) {
    setSeen({ status, uid });
    setDevice(null);
    setFinishedHere(false);
    setFellBack(false);
    setDecision(null);
  }

  // The account the copy on this install belongs to, for as long as the app runs.
  const ownedBy = useRef<string | null>(null);
  useEffect(() => {
    // `loading` is not `signedOut`. Firebase answers a frame or two after
    // mount, and clearing here would wipe a returning user's finished state on
    // every single launch. Only an actual sign-out forgets.
    if (status === 'loading') return;
    if (status === 'signedOut') {
      ownedBy.current = null;
      void clearOnboardingProgress();
      return;
    }
    const followsSomebody = ownedBy.current !== null && ownedBy.current !== uid;
    ownedBy.current = uid;
    let live = true;
    void (async () => {
      if (followsSomebody) await clearOnboardingProgress();
      const [progress, finishedUntold] = await Promise.all([
        loadOnboardingProgress(),
        uid ? isCompletionPending(uid) : Promise.resolve(false),
      ]);
      if (finishedUntold && progress !== 'done') await saveOnboardingProgress('done');
      if (live) setDevice(finishedUntold ? 'done' : progress);
    })();
    return () => { live = false; };
  }, [status, uid]);

  // Unreachable is three things: an error, a failed attempt still retrying,
  // and a query TanStack has *paused* because the phone is offline — which
  // is pending with no failure at all, and held the blank view for as long as
  // there was no signal (review of #5).
  const failed = consents.isError || consents.failureCount > 0 || consents.fetchStatus === 'paused';
  // Latched. The first failure is enough to stop holding — the retries that
  // follow can take seconds. It has to stay stopped: the screen's own consent
  // query refetches on mount, a refetch with no data puts the query back to
  // `pending`, and un-latched the gate would hold again, unmount the screen, and
  // loop. An answer that arrives later still wins (below).
  if (failed && !fellBack) setFellBack(true);
  // And a slow server is not worth more than a few seconds of blank screen:
  // past `HOLD_MS` the gate falls back the same way.
  const waiting = device === 'welcome' && !consents.data && !failed && !fellBack;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setFellBack(true), HOLD_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const account: AccountOnboardingSignal = consents.data
    ? { kind: 'answered', onboarded: consents.data.onboardingCompleted === true || consents.data.recommendations.asked }
    : failed || fellBack
      ? { kind: 'unreachable' }
      : { kind: 'pending' };
  const live = resolveOnboardingGate(device, account);
  // Decided once per sign-in, then held: a refetch landing while the person is
  // reading must not take the screen away. The one decision that is not final
  // is the fallback taken while the server was unreachable: an answer that
  // lands afterwards replaces it.
  const provisional = live === false && account.kind === 'unreachable';
  if (decision === null && live !== null && !provisional) setDecision(live);
  const resolved = finishedHere ? true : decision ?? live;

  // The account said "already onboarded": remember it on this install, so the
  // next launch opens straight away instead of waiting on the server.
  const learnedFromAccount = resolved === true && device === 'welcome' && !finishedHere;
  useEffect(() => {
    if (learnedFromAccount) void saveOnboardingProgress('done');
  }, [learnedFromAccount]);

  // `actions` is a fresh object each render; what it calls is stable.
  const { startFirstRun } = actions;
  const onFinished = useCallback(() => {
    void saveOnboardingProgress('done');
    if (uid) completeOnboarding(uid);
    // Straight into the capture chat. Today is under it, so every way out of
    // the chat is a way into the app.
    startFirstRun();
    setFinishedHere(true);
  }, [startFirstRun, uid]);

  return (
    <AuthGate
      // `null` — still reading — counts as incomplete. Erring the other way
      // would flash the product at somebody who has not consented to anything.
      onboardingComplete={resolved === true}
      onboarding={resolved === null
        // Held on the plain background while the answer is read, for the same
        // reason AuthGate holds: flashing the welcome screen at somebody who
        // finished onboarding months ago is the defect this state prevents.
        ? <View testID="onboarding-loading" style={{ flex: 1, backgroundColor: p.bg }} />
        : <FirstRunStep onFinished={onFinished} />}
    >
      {/* These render nothing. This is the first point in the tree that is both
          signed in and past onboarding, which is exactly the lifetime the
          two of them should have. */}
      <RoutineSyncMount />
      <OnboardingCompletionMount />
      {children}
    </AuthGate>
  );
}
