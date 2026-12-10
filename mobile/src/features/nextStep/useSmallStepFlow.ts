import { useRef, useState } from 'react';
import { useSmallStep, useSmallStepAction } from '../../api/queries';
import { AccountChangedError, ConflictError } from '../../api/errors';
import { markErrorShown } from '../../api/ui/userFacingMessage';
import type { NextStepRecommendation, SmallStep } from '../../api/schemas/nextStep';

/** What the card says after an answer about the small step; null when there is nothing to say. */
export type SmallStepNote = 'smallest' | 'notSmaller' | 'noMore' | 'recorded' | null;

/** After the words on the card change, how long it takes no press (see `justSwapped`). */
export const SWAP_GUARD_MS = 500;

const same = (a: SmallStep | null, b: SmallStep | null) => a?.id === b?.id && a?.title === b?.title;

/**
 * The small step on the next-step card (owner decision 2026-12-10): which one
 * to show, and the two answers to it.
 *
 * ── The words never change under a finger ────────────────────────
 *
 * The step comes back from a model seconds after the card is drawn. While a
 * finger is on the card (`touching`) it waits, and for half a second after
 * the words change every press is ignored (`justSwapped`): the second tap of
 * a double tap on «تمّت الخطوة» would otherwise land on the next step, or —
 * once there are no more — on the whole commitment's own «تمّت».
 */
export function useSmallStepFlow({ primary, eligible, touching, onStart, onDone, onStale, onFailed }: {
  primary: NonNullable<NextStepRecommendation['primaryStep']>;
  eligible: boolean;
  touching: boolean;
  /** An answer is being sent: the last one's line goes. */
  onStart: () => void;
  /** A small step was recorded as done. */
  onDone: () => void;
  onStale: () => void;
  onFailed: (error: unknown) => void;
}) {
  const { step: current, asking } = useSmallStep(primary, eligible);
  const answer = useSmallStepAction();
  const [shown, setShown] = useState(current);
  // How many times the words changed while the card was up: what a screen
  // reader is told about, and what the guard below counts from.
  const [arrivals, setArrivals] = useState(0);
  const [note, setNote] = useState<SmallStepNote>(null);
  const [smallest, setSmallest] = useState<string | null>(null);
  const [sending, setSending] = useState<'done' | 'smaller' | null>(null);
  const inFlight = useRef(false);
  const swap = useRef({ arrivals: 0, at: 0 });

  if (!touching && !same(shown, current)) {
    setShown(current);
    setArrivals(arrivals + 1);
  }

  /** True for a moment after the words changed. Read in a press, never while drawing. */
  const justSwapped = () => Date.now() - swap.current.at < SWAP_GUARD_MS;
  /** Called from an effect when `arrivals` moves. */
  const markSwap = () => {
    if (swap.current.arrivals === arrivals) return;
    swap.current = { arrivals, at: Date.now() };
  };

  const send = (action: 'done' | 'smaller') => {
    if (!shown || inFlight.current) return;
    if (action === 'smaller' && smallest === shown.id) { setNote('smallest'); return; }
    inFlight.current = true;
    setSending(action);
    setNote(null);
    onStart();
    answer.mutateAsync({ commitmentId: primary.commitmentId, action, stepId: shown.id }).then((result) => {
      if (action === 'done') {
        onDone();
        setNote(result.smallStep ? null : result.reason === 'no_more' ? 'noMore' : 'recorded');
      } else if (result.reason === 'smallest') {
        setSmallest(result.smallStep?.id ?? shown.id);
        setNote('smallest');
      } else if (!result.smallStep || result.reason === 'unavailable') {
        setNote('notSmaller');
      }
    }, (error: unknown) => {
      // Another account is signed in by now: nothing of this one is said.
      if (error instanceof AccountChangedError) return;
      markErrorShown(error);
      if (error instanceof ConflictError) onStale();
      else onFailed(error);
    }).finally(() => { inFlight.current = false; setSending(null); });
  };

  return { shown, asking, arrivals, note, sending, send, justSwapped, markSwap };
}
