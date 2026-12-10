import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../../state/AppContext';
import { useAuth } from '../../auth/AuthProvider';
import { useConfirmProfileSuggestions, useDescribeProfile } from '../../api/queries';
import { NotFoundError } from '../../api/errors';
import type { ProfileSuggestion, SuggestionCategory } from '../../api/schemas/profile';
import {
  SETUP_CACHE_VERSION,
  clearSetupChatCache,
  loadSetupChatCache,
  saveSetupChatCache,
} from '../../lib/deviceSettings/setupChatCache';
import { AboutYouReviewStep } from './AboutYouReviewStep';
import { AiImportFlowStep } from './AiImportFlowStep';
import { SetupChatStep } from './SetupChatStep';
import type { AcceptedSuggestion } from './aboutYou';
import { EMPTY_SETUP_ANSWERS, SETUP_QUESTIONS, composeDescription, type SetupAnswers } from './setupChat';
import { remainingQuestions } from './setupGaps';

/**
 * "Tell me about your life": the guided setup, its review, and the import
 * detour (UC-2.7b #168, UC-3.17 #469).
 *
 * It used to be a step of onboarding. The first run is one screen now
 * (2026-12), so it opens from Settings → Your day, as the routine survey
 * always has. What it does is unchanged: the answers are a draft on this
 * phone until «Read my answers», and nothing is saved without a tick on the
 * review.
 *
 * Every way out — saved, saved nothing, skipped, back — calls `onClose`.
 */
export function AboutYouFlow({ onClose }: { onClose: () => void }) {
  const accountId = useAuth().user?.uid ?? null;
  const { t } = useApp();

  // `proposal === null` means there are no suggestions yet, so the questions
  // show; once there are, the review replaces them. A reload mid-review comes
  // back to the questions rather than to a stale proposal, which expires in
  // thirty minutes anyway.
  const [proposal, setProposal] = useState<{ id: string; suggestions: ProfileSuggestion[]; degraded: boolean } | null>(null);
  /** The import detour, and what it turned out to have covered. */
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<readonly SuggestionCategory[] | null>(null);
  const [describeFailed, setDescribeFailed] = useState(false);
  const [confirmFailure, setConfirmFailure] = useState<unknown>(undefined);
  const describe = useDescribeProfile();
  const confirmSuggestions = useConfirmProfileSuggestions();

  // The draft: five answers and the question the user is on. It reaches the
  // account only through the review, and is cleared when this ends.
  const [setup, setSetup] = useState<{ answers: SetupAnswers; index: number }>({
    answers: EMPTY_SETUP_ANSWERS,
    index: 0,
  });
  // Flipped once the stored draft has been read, so the write-through below
  // cannot overwrite a real draft with the empty one it starts from.
  const draftLoaded = useRef(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      const draft = accountId ? await loadSetupChatCache(accountId) : null;
      if (!live) return;
      draftLoaded.current = true;
      if (draft) setSetup({ answers: draft.answers, index: draft.index });
    })();
    return () => { live = false; };
  }, [accountId]);

  // Every change to the draft is written through, fire-and-forget:
  // backgrounding the app mid-chat must not start it over, and a write that
  // did not land costs a draft, not the screen.
  useEffect(() => {
    if (!accountId || !draftLoaded.current) return;
    void saveSetupChatCache(accountId, {
      version: SETUP_CACHE_VERSION,
      answers: setup.answers,
      index: setup.index,
      updatedAt: new Date().toISOString(),
    });
  }, [accountId, setup]);

  const readDescription = useCallback(async (text: string) => {
    setDescribeFailed(false);
    try {
      const result = await describe.mutateAsync(text);
      setProposal({ id: result.proposalId, suggestions: result.suggestions, degraded: result.degraded === true });
    } catch {
      // Includes a model that is simply off. Either way there is nothing to
      // show, and nothing was written.
      setDescribeFailed(true);
    }
  }, [describe]);

  /** It is over: saved, saved nothing, or skipped. The draft goes. */
  const finish = useCallback(async () => {
    draftLoaded.current = false;
    if (accountId) await clearSetupChatCache(accountId);
    onClose();
  }, [accountId, onClose]);

  const saveSuggestions = useCallback(async (proposalId: string, accepted: AcceptedSuggestion[]) => {
    // An empty list is a real answer — "none of these are right" — and is sent
    // rather than skipped, so the proposal is cleaned up server-side too.
    setConfirmFailure(undefined);
    try {
      await confirmSuggestions.mutateAsync({ proposalId, accepted });
    } catch (error) {
      // Only one failure means "there is nothing left to save": the route
      // answers 404 `proposal_not_found` once the thirty minutes are up or the
      // proposal has already been consumed. Nothing can bring it back, so
      // moving on beats trapping somebody on a checklist that cannot commit.
      //
      // Every other failure — no signal, a timeout, a 5xx, a refused body —
      // means the ticks did not land and nobody has been told. Closing there
      // is the same false save this app has already shipped once: the screen
      // stays, says what happened in `userFacingMessage`'s words, and the
      // primary button re-sends the very same ticks.
      if (!(error instanceof NotFoundError)) {
        setConfirmFailure(error);
        return;
      }
    }
    await finish();
  }, [confirmSuggestions, finish]);

  // What is still worth asking. `remainingQuestions([])` is the full five and
  // the identical array, so an account that skipped the import is byte-for-byte
  // where it was before that feature existed.
  const questions = remainingQuestions(imported ?? []);

  if (importing) {
    return (
      <AiImportFlowStep
        onDone={(categories) => { setImported(categories); setImporting(false); }}
        onCancel={() => setImporting(false)}
      />
    );
  }
  if (proposal) {
    return (
      <AboutYouReviewStep
        suggestions={proposal.suggestions}
        degraded={proposal.degraded}
        saving={confirmSuggestions.isPending}
        failure={confirmFailure}
        onBack={() => { setProposal(null); setDescribeFailed(false); setConfirmFailure(undefined); }}
        onSave={(accepted) => void saveSuggestions(proposal.id, accepted)}
      />
    );
  }
  return (
    <SetupChatStep
      answers={setup.answers}
      index={setup.index}
      questions={questions}
      gapCount={SETUP_QUESTIONS.length - questions.length}
      {...(imported === null ? { onImport: () => setImporting(true) } : {})}
      onChange={(update) => setSetup(previous => ({ ...previous, answers: update(previous.answers) }))}
      onIndexChange={(index) => setSetup(previous => ({ ...previous, index }))}
      onRead={() => void readDescription(composeDescription(setup.answers, t, questions))}
      onSkip={() => void finish()}
      onBack={onClose}
      reading={describe.isPending}
      failed={describeFailed}
    />
  );
}
