import { useCallback, useEffect, useRef } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { useCommitmentAction, useLocalCompletion } from '../../api/queries';
import { AccountChangedError } from '../../api/errors';
import { markErrorShown, userFacingMessage } from '../../api/ui/userFacingMessage';
import { formatRelativeDay, formatTime } from '../../i18n/format';
import { fill, ltr } from '../../i18n/strings';
import { useTimeZone } from '../../i18n/timezone';
import { useApp } from '../../state/AppContext';
import { deferWithUndo } from '../../state/undoWindow';

export type UndoableCommitmentAction =
  | { id: string; action: 'complete' }
  | { id: string; action: 'cancel' }
  | { id: string; action: 'postpone'; postponedUntil: string };

export interface UndoableOptions {
  /** Runs at the press, before the toast (a sheet closing, Details going back). */
  before?: () => void;
  /** With no signal the press is sent at once; this hears its failure (a sheet says it inline). */
  onOfflineError?: (error: unknown) => void;
  /** With no signal, after the send landed. */
  onOfflineSuccess?: () => void;
}

/**
 * One undo pattern everywhere (QA v3, owner decision A; Details' «تمّت», CX3.1).
 *
 * Done, drop and postpone from any surface: the lists show the change at
 * once, the toast says what happened — a postpone says the new time
 * (V3-F11-02) — and offers «استرجاع» for its five seconds, and the request is
 * sent only when the window closes. «استرجاع» inside the window sends nothing.
 * After it — the app went to the background and the held press was sent — a
 * done or a drop is reopened on the server (V3-F12-01); a postpone that was
 * already sent has nothing to go back to, so the button only closes.
 *
 * With no signal it is tried now and fails now (CX3.5), as in Details.
 */
export function useUndoableAction() {
  const { t, lang, actions } = useApp();
  const timezone = useTimeZone();
  const act = useCommitmentAction();
  const local = useLocalCompletion();
  const sendReopen = useSendReopen();

  return useCallback((input: UndoableCommitmentAction, options: UndoableOptions = {}) => {
    const message = input.action === 'complete' ? t.toastDone
      : input.action === 'cancel' ? t.toastDrop
        : fill(t.toastPostponedTo, { when: whenLine(input.postponedUntil, lang, timezone) });

    if (!onlineManager.isOnline()) {
      act.mutate(input, {
        onSuccess: () => { options.before?.(); options.onOfflineSuccess?.(); actions.toast(message); },
        onError: (error) => (options.onOfflineError ? options.onOfflineError(error) : actions.toast(userFacingMessage(error, t))),
      });
      return;
    }

    options.before?.();
    if (input.action === 'complete') local.mark(input.id);
    else if (input.action === 'cancel') local.markDropped(input.id);
    else local.markPostponed(input.id, input.postponedUntil);

    // The send, once the window let it go: true when the server took it.
    let landed: Promise<boolean> | null = null;
    let toastId: number | null = null;
    const undo = deferWithUndo(() => {
      // A postpone already sent has no way back, so its «استرجاع» goes with
      // the toast rather than staying as a button that does nothing (review
      // of #904). A done or a drop keeps it: that one reopens.
      if (input.action === 'postpone' && toastId !== null) actions.dismissToast(toastId);
      landed = act.mutateAsync(input).then(() => true, (error: unknown) => {
        // Another account is signed in by now: nothing of this one is said
        // on its screen, and its lists are not this one's to restore.
        if (error instanceof AccountChangedError) return false;
        local.restore(input.id);
        actions.toast(userFacingMessage(error, t));
        return false;
      });
      return landed;
    });
    toastId = actions.toast(message, () => {
      if (undo()) { local.restore(input.id); return; }
      if (!landed || input.action === 'postpone') return;
      // Tapped after the window let the send go but before it landed: the
      // reopen waits for it, so the two never race (review of #904), and is
      // not sent at all when the done or drop itself was refused.
      void landed.then((ok) => { if (ok) sendReopen(input.id); });
    });
  }, [t, lang, timezone, act, local, actions, sendReopen]);
}

/**
 * «استرجاع» for a done or a drop already sent (QA v3 V3-F12-01): the server
 * reopens it. For the surfaces that send at once because they own the answer
 * to a 409 (the unhandled list, the chat's follow-up). `after` runs once the
 * reopen landed, to read those lists again.
 */
export function useReopen() {
  const sendReopen = useSendReopen();
  return useCallback((id: string, after?: () => void) => () => { sendReopen(id, after); }, [sendReopen]);
}

/**
 * Sends a reopen and says so when it is refused — also after the screen that
 * offered it is gone (review of #904). `mutate`'s own callbacks run only
 * while its observer is mounted, and Details goes back on the tap; the
 * promise of `mutateAsync` settles either way, and the toast is the app's.
 */
function useSendReopen() {
  const { t, actions } = useApp();
  const act = useCommitmentAction();
  const actRef = useRef(act);
  useEffect(() => { actRef.current = act; });
  return useCallback((id: string, after?: () => void) => {
    actRef.current.mutateAsync({ id, action: 'reopen' }).then(() => after?.(), (error: unknown) => {
      if (error instanceof AccountChangedError) return;
      markErrorShown(error);
      actions.toast(userFacingMessage(error, t));
    });
  }, [actions, t]);
}

/** "today 18:00", "tomorrow 09:00": the day in words, the time as one LTR unit. */
export function whenLine(iso: string, lang: Parameters<typeof formatTime>[1]['locale'], timeZone: string): string {
  const at = new Date(iso);
  return `${formatRelativeDay(at, { locale: lang, timeZone })} ${ltr(formatTime(at, { locale: lang, timeZone }))}`;
}
