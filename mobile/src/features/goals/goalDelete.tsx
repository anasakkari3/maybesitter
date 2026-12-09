import React, { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { onlineManager } from '@tanstack/react-query';
import { useCommitmentsById, useDeleteMemory, useGoalExecution, useHabits } from '../../api/queries';
import { AccountChangedError, NotFoundError } from '../../api/errors';
import { markErrorShown, userFacingMessage } from '../../api/ui/userFacingMessage';
import type { GoalGraph } from '../../api/schemas/goals';
import { isolateAuto } from '../../i18n/bidi';
import { useApp } from '../../state/AppContext';
import { deferWithUndo } from '../../state/undoWindow';
import { BottomSheet, SheetHeader } from '../../ui/bottomSheet';
import { Pill, Txt } from '../../ui/primitives';

/**
 * Deleting a goal asks once (QA v3 V3-F22-12, owner decision D).
 *
 * The question names what goes with the goal — the steps of its plan that are
 * still open, and its habits — and says the finished steps stay. The server
 * (`retireGoalWork`) takes exactly those: commitments still draft, active,
 * deferred or missed, and the goal's habits unless «keep the habits» was
 * chosen. Then the delete waits behind the app's standard undo toast.
 */

/** The statuses the server's goal delete takes with the goal; anything else stays in history. */
const OPEN_STEP_STATUSES: ReadonlySet<string> = new Set(['draft', 'active', 'deferred', 'missed']);

type LinkedNode = Extract<GoalGraph['nodes'][number], { kind: 'linked_commitment' | 'linked_habit' }>;

// Goals whose delete is held in the undo window, or sent and not refused:
// hidden from every goal list until the server's answer, so a list re-read in
// the window cannot draw a goal the person just deleted.
const hidden = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();
function publish() {
  snapshot = new Set(hidden);
  for (const listener of listeners) listener();
}
function hide(id: string) { hidden.add(id); publish(); }
function show(id: string) { if (hidden.delete(id)) publish(); }
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Forgets every hidden goal (tests start from an empty set). */
export function forgetHiddenGoals() {
  hidden.clear();
  publish();
}

/** The goals a held or sent delete is taking away. */
export function useHiddenGoals(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/**
 * Hides the goal at once, shows «حذفنا الهدف.» with the undo, and sends the
 * delete when the window closes. With no signal it is sent now, as every
 * other undoable press is (CX3.5).
 */
export function useDeleteGoalWithUndo() {
  const { t, actions } = useApp();
  const remove = useDeleteMemory();
  const removeRef = useRef(remove);
  useEffect(() => { removeRef.current = remove; });

  return useCallback((goalId: string, keepHabits: boolean) => {
    hide(goalId);
    const refused = (error: unknown) => {
      show(goalId);
      // Another account is signed in by now: nothing of this one is said on its screen.
      if (error instanceof AccountChangedError) return;
      markErrorShown(error);
      actions.toast(userFacingMessage(error, t));
    };
    const send = () => removeRef.current.mutateAsync({ id: goalId, keepHabits });
    if (!onlineManager.isOnline()) {
      send().then(() => actions.toast(t.toastGoalDeleted), refused);
      return;
    }
    // Sent early — the app went to the background — the delete has nothing
    // left to take back, so its «استرجاع» goes with the toast rather than
    // staying up as a button that does nothing (review of #904).
    let toastId: number | null = null;
    const undo = deferWithUndo(() => {
      if (toastId !== null) actions.dismissToast(toastId);
      return send().catch(refused);
    });
    toastId = actions.toast(t.toastGoalDeleted, () => { if (undo()) show(goalId); });
  }, [actions, t]);
}

/** The one question before a goal goes. */
export function GoalDeleteSheet({ goalId, title, visible, onClose, onConfirm }: {
  goalId: string;
  title: string;
  visible: boolean;
  onClose: () => void;
  onConfirm: (keepHabits: boolean) => void;
}) {
  return <BottomSheet visible={visible} onClose={onClose} testID="goal-delete-sheet">
    {visible ? <GoalDeleteBody goalId={goalId} title={title} onClose={onClose} onConfirm={onConfirm} /> : null}
  </BottomSheet>;
}

function GoalDeleteBody({ goalId, title, onClose, onConfirm }: {
  goalId: string;
  title: string;
  onClose: () => void;
  onConfirm: (keepHabits: boolean) => void;
}) {
  const { t, p } = useApp();
  const execution = useGoalExecution(goalId);
  const linked = execution.data?.graph.nodes.filter((node): node is LinkedNode => node.kind === 'linked_commitment' || node.kind === 'linked_habit') ?? [];
  const commitmentIds = linked.flatMap(node => (node.kind === 'linked_commitment' ? [node.commitmentId] : []));
  const habitIds = new Set(linked.flatMap(node => (node.kind === 'linked_habit' ? [node.habitId] : [])));
  const commitments = useCommitmentsById(commitmentIds);
  const habits = useHabits(habitIds.size > 0);

  // The question is only asked with its answer in hand (review of #904):
  // until every list is read, or when one cannot be, the sheet does not claim
  // that nothing else goes and neither delete can be pressed — a delete then
  // would take the habits without offering to keep them. A disabled habits
  // query reads as pending in TanStack, so it counts only when it runs.
  // A linked step that answers 404 was deleted since it was linked: the
  // link outlives it, nothing of it goes with the goal, and the server's
  // delete skips it. It is an answer, not a failure (review of #904).
  const reads = [execution, ...commitments, ...(habitIds.size > 0 ? [habits] : [])];
  const unread = reads.filter(query => query.isError && !(query.error instanceof NotFoundError));
  const failed = unread.length > 0;
  const loading = !failed && reads.some(query => query.isPending);
  const ready = !failed && !loading;
  const retry = () => { for (const query of unread) void query.refetch(); };

  const openSteps = commitments.flatMap(query => (query.data && OPEN_STEP_STATUSES.has(query.data.status) ? [{ id: query.data.id, title: query.data.title }] : []));
  const goalHabits = (habits.data ?? []).filter(habit => habitIds.has(habit.habitId) && habit.status !== 'archived')
    .map(habit => ({ id: habit.habitId, title: habit.title }));
  const going = [...openSteps, ...goalHabits];

  return <>
    <SheetHeader title={t.goalDeleteTitle} icon="alert" tone="attention" onClose={onClose} closeTestID="goal-delete-close" />
    <Txt role="section">{isolateAuto(title)}</Txt>
    {failed ? <View style={{ gap: 10, alignItems: 'flex-start' }}>
      <Txt size={15} color={p.mu} testID="goal-delete-load-failed">{t.goalDeleteLoadFailed}</Txt>
      <Pill testID="goal-delete-retry" label={t.errorsRetry} kind="outline" onPress={retry} />
    </View>
      : loading ? <Txt size={15} color={p.mu} testID="goal-delete-loading">{t.goalDeleteLoading}</Txt>
        : going.length > 0 ? <View style={{ gap: 6 }} testID="goal-delete-goes">
          <Txt size={15}>{t.goalDeleteGoes}</Txt>
          {going.map(item => <Txt key={item.id} testID={`goal-delete-item-${item.id}`} size={15} color={p.mu}>{`• ${isolateAuto(item.title)}`}</Txt>)}
        </View> : <Txt size={15} color={p.mu}>{t.goalDeleteNothing}</Txt>}
    <Txt size={13} color={p.mu} lh={1.5}>{t.goalDeleteDoneStays}</Txt>
    <View style={{ gap: 10 }}>
      <Pill testID="goal-delete-confirm" label={t.goalDeleteConfirm} kind="warmSolid" disabled={!ready} onPress={() => onConfirm(false)} />
      {ready && goalHabits.length > 0 ? <Pill testID="goal-delete-keep-habits" label={t.goalDeleteKeepHabits} kind="outline" onPress={() => onConfirm(true)} /> : null}
      <Pill testID="goal-delete-cancel" label={t.cancel} kind="ghost" onPress={onClose} />
    </View>
  </>;
}
