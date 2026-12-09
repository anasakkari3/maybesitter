import { useClarityStage, useReplayEvent } from '../../clarity/ClarityProvider';
import { DEFAULT_CADENCE_DRAFT, HabitCadencePicker, cadenceOf, perWeekOf, type CadenceDraft } from '../product/HabitCadencePicker';
import React from 'react';
import { TextInput, View } from 'react-native';
import {
  useCommitment,
  useConfirmGoalSelections,
  useCreateMemory,
  useGoalExecution,
  useGoalPlan,
  useHabits,
  useIntelligenceDecided,
  useMemory,
  usePatchMemory,
  useRegenerateGoalExecution,
  useUnlinkGoalNode,
} from '../../api/queries';
import { FeatureUnavailableError } from '../../api/errors';
import type { GoalConfirmationSelection } from '../../api/endpoints/goals';
import type { GoalGraph } from '../../api/schemas/goals';
import { QueryBoundary } from '../../api/ui/QueryBoundary';
import { forbiddenReason, markErrorShown, userFacingMessage } from '../../api/ui/userFacingMessage';
import { useFeatures } from '../settings/featureSettings';
import { purchaseStore } from '../../purchases/purchases';
import { isolateAuto } from '../../i18n/bidi';
import { formatNumber } from '../../i18n/format';
import { fill } from '../../i18n/strings';
import { useTimeZone } from '../../i18n/timezone';
import { useApp } from '../../state/AppContext';
import { Card, Pill, Txt } from '../../ui/primitives';
import { LiveRegion } from '../../ui/liveRegion';
import { ProductActions, ProductPage, ProductRow, ProductSection } from '../../ui/product';
import { PlanFlowView } from '../goalPlan/PlanFlow';
import { usePlanPathAvailable } from '../goalPlan/planAvailability';
import type { PlanRecovery } from '../goalPlan/planFailures';
import { useGoalPlanFlow } from '../goalPlan/useGoalPlanFlow';
import { currentGoalProgressPeriod } from './progressPeriod';
import { IntelligencePanel } from './IntelligencePanel';
import { ChatEntryButton, ChatEntryPlaceholder } from '../capture/ChatEntryButton';
import { useCaptureKinds } from '../capture/useCaptureKinds';
import { GoalDeleteSheet, useDeleteGoalWithUndo, useHiddenGoals } from './goalDelete';

/** The refusals a purchase lifts. */
const LOCKED_REASONS: ReadonlySet<string> = new Set(['not_entitled', 'budget_spent', 'free_cap_spent']);

type LinkedNode = Extract<GoalGraph['nodes'][number], { kind: 'linked_commitment' | 'linked_habit' }>;
type ProposalNode = Extract<GoalGraph['nodes'][number], { kind: 'milestone_proposal' | 'decomposition_step_proposal' }>;
type DraftSelection = { as: 'commitment' } | { as: 'habit'; cadence: CadenceDraft; durationMinutes: number };
type Notice = 'saved' | 'partial' | 'stale' | 'refused' | 'unlinked';

/**
 * Whether a step may become a habit (audit 2026-10-03, #12): a step the goal
 * planner marked `commitment` is a one-off, and offering to repeat it weekly
 * is offering nonsense. Unmarked steps and milestones keep the choice.
 */
export function canBecomeHabit(node: ProposalNode): boolean {
  return !(node.kind === 'decomposition_step_proposal' && node.suggestedAs === 'commitment');
}

/** What the goal screen can do for a plan failure: leave for capture or thoughts, show what was saved, go back, open the new goal. */
const GOAL_RECOVERIES: readonly PlanRecovery[] = ['capture', 'thoughts', 'see_saved', 'back_to_goals', 'open_new_goal'];

export function GoalExecutionScreen() {
  const { t, p, rtl, lang, actions, s } = useApp();
  const memory = useMemory();
  const decided = useIntelligenceDecided();
  const create = useCreateMemory();
  const kinds = useCaptureKinds();
  const [draft, setDraft] = React.useState('');
  // A goal whose delete is in its undo window is already gone from the list (V3-F22-12).
  const hiddenGoals = useHiddenGoals();
  const goals = memory.data?.items.filter(item => item.kind === 'goal' && !hiddenGoals.has(item.id)) ?? [];
  // The open goal is a step in the navigation history, not local state, so the
  // header back, the in-page back and Android's back all close it first (L6).
  const openGoal = s.goalId ? { id: s.goalId, title: goals.find(goal => goal.id === s.goalId)?.content ?? '' } : null;
  useClarityStage(openGoal ? null : 'goal_list');

  // No subtitle: the owner struck «أهدافك، من الاقتراح لخطوات بتأكدها بنفسك.»
  // (audit 2026-10-06, image 8); each card explains itself behind its arrow.
  return <ProductPage id="goals" title={t.xGoals}>
    {openGoal ? <GoalDetail key={openGoal.id} goalId={openGoal.id} title={openGoal.title} onBack={actions.backToGoals} /> : forbiddenReason(memory.error) === 'feature_disabled' ? (
      // Goals are kept in memory. With memory switched off on the server there
      // is nowhere to save one, so the screen says so once instead of offering
      // an input whose save can only fail.
      <ProductSection title={t.xAddGoal} body={t.errorsFeatureDisabled} icon="goal" />
    ) : <>
      {/* M3b (D4, R004): with the chat offering goals, this page has one entry,
          «ضيف هدف», and the panel lives on «يتابع لك» only. While the probe is
          out, neither path is drawn; any other answer keeps today's page. */}
      {kinds.pending ? <ChatEntryPlaceholder testID="goals-add-pending" /> : kinds.entries.includes('goal') ? (
        <View style={{ paddingHorizontal: 4 }}><ChatEntryButton entry="goal" testID="goals-add" /></View>
      ) : <>
      <IntelligencePanel onChanged={decided} />
      <ProductSection title={t.xAddGoal} why={{ id: 'goal-add', body: t.xAddGoalBody }} icon="goal">
        <TextInput
          testID="goal-add-input"
          accessibilityLabel={t.xAddGoal}
          value={draft}
          onChangeText={setDraft}
          placeholder={t.xGoalPlaceholder}
          placeholderTextColor={p.mu}
          maxLength={200}
          multiline
          style={{ color: p.tx, backgroundColor: p.bg, padding: 14, minHeight: 60, borderRadius: 14, fontSize: 17, textAlign: rtl ? 'right' : 'left' }}
        />
        {create.error ? <Txt role="supporting" color={p.wm}>{userFacingMessage(create.error, t)}</Txt> : null}
        <Pill testID="goal-add-save" label={t.memorySave} disabled={create.isPending || !draft.trim()} onPress={() => {
          create.mutate({ kind: 'goal', content: draft.trim(), language: lang }, { onSuccess: () => setDraft('') });
        }} />
      </ProductSection>
      </>}
      <QueryBoundary isPending={memory.isPending} error={memory.error} onRetry={() => void memory.refetch()}>
        <ProductSection title={t.xGoalSaved} body={goals.length === 0 ? t.xNoGoals : undefined} icon="goal">
          {goals.map(goal => <ProductRow
            key={goal.id}
            id={`goal-open-${goal.id}`}
            title={isolateAuto(goal.content)}
            body={t.xGoalOpen}
            icon="goal"
            onPress={() => actions.openGoal(goal.id)}
          />)}
          <Pill label={t.memoryScreenTitle} kind="outline" onPress={() => actions.go('knows')} />
        </ProductSection>
      </QueryBoundary>
      <Pill label={t.xLinkedHabits} kind="outline" onPress={() => actions.go('habitDetail')} />
    </>}
  </ProductPage>;
}

function GoalDetail({ goalId, title, onBack }: { goalId: string; title: string; onBack: () => void }) {
  const { t, p, rtl, lang, actions, s } = useApp();
  const zone = useTimeZone();
  const period = React.useMemo(() => currentGoalProgressPeriod(new Date(), zone, lang), [lang, zone]);
  const replayEvent = useReplayEvent();
  const [notice, setNotice] = React.useState<Notice | null>(null);
  const [unlinking, setUnlinking] = React.useState<string | null>(null);
  // The execution graph's own review (#526), for when the plan path is off.
  // `generation` is the reading on screen; a regenerated reading replaces it.
  const [generation, setGeneration] = React.useState(1);
  const [proposalGraph, setProposalGraph] = React.useState<GoalGraph | null>(null);
  const [selections, setSelections] = React.useState<Record<string, DraftSelection>>({});
  const query = useGoalExecution(goalId, generation, period);
  const unlink = useUnlinkGoalNode(goalId);
  const regenerate = useRegenerateGoalExecution(goalId);
  const confirm = useConfirmGoalSelections(goalId);
  const planView = useGoalPlan(goalId);
  const pathOn = usePlanPathAvailable();
  const flow = useGoalPlanFlow();
  // V3-F22-11: the goal's own page edits its words and stops it.
  const patch = usePatchMemory();
  const deleteGoal = useDeleteGoalWithUndo();
  const [editing, setEditing] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);
  useClarityStage(flow.state.stage.kind === 'result' ? 'goal_saved'
    : flow.state.busy ? 'goal_generating'
      : flow.state.goalId ? 'goal_review' : 'goal_detail');
  const canonicalGraph = query.data?.graph;
  const linked = canonicalGraph?.nodes.filter((node): node is LinkedNode => node.kind === 'linked_commitment' || node.kind === 'linked_habit') ?? [];
  const habits = useHabits(linked.some(node => node.kind === 'linked_habit'));
  const progress = query.data?.progress;
  // The plan path (M3a) replaced the card-by-card review: one entry, which
  // opens the whole plan. A confirmed plan is not regenerated (S1): its work is
  // ordinary commitments and habits now, and the goal shows its progress.
  const planOff = planView.error instanceof FeatureUnavailableError;
  const draft = planView.data?.draft ?? null;
  const confirmedPlan = planView.data?.confirmed ?? null;
  const showEntry = !planOff && (pathOn || planView.isSuccess) && !confirmedPlan && !flow.state.goalId;

  // CXA7.1: the plan path is pinned off outside staging, and it had replaced
  // the only place a goal's proposed steps were shown — so a new goal showed
  // progress and nothing to do. With it off, the steps the execution read
  // already carries are reviewed here, and confirmed through execution/confirm.
  // The read never calls a model; only «اقترح غيرهم» (regenerate) may.
  const reviewGraph = planOff ? proposalGraph ?? canonicalGraph ?? null : null;
  const proposals = reviewGraph?.nodes.filter((node): node is ProposalNode =>
    (node.kind === 'milestone_proposal' || node.kind === 'decomposition_step_proposal') && node.status === 'proposed') ?? [];
  const checkpoints = reviewGraph?.nodes.filter(node => node.kind === 'checkpoint') ?? [];
  const showReview = reviewGraph !== null && (proposals.length > 0 || proposalGraph !== null || linked.length === 0);

  const beginReview = (graph: GoalGraph) => {
    setGeneration(graph.generation);
    setProposalGraph(graph);
    setSelections({});
    setNotice(null);
  };
  // A step the planner suggested as a habit starts as one; the rhythm is still
  // the person's to pick before anything is saved.
  const toggle = (node: ProposalNode) => setSelections(current => {
    if (current[node.nodeId]) {
      const next = { ...current };
      delete next[node.nodeId];
      return next;
    }
    const suggestedHabit = node.kind === 'decomposition_step_proposal' && node.suggestedAs === 'habit';
    return { ...current, [node.nodeId]: suggestedHabit ? { as: 'habit', cadence: DEFAULT_CADENCE_DRAFT, durationMinutes: 30 } : { as: 'commitment' } };
  });
  const chooseKind = (nodeId: string, as: 'commitment' | 'habit') => setSelections(current => ({
    ...current,
    [nodeId]: as === 'commitment' ? { as } : { as, cadence: DEFAULT_CADENCE_DRAFT, durationMinutes: 30 },
  }));
  const updateHabit = (nodeId: string, update: Partial<Extract<DraftSelection, { as: 'habit' }>>) => setSelections(current => {
    const value = current[nodeId];
    if (!value || value.as !== 'habit') return current;
    return { ...current, [nodeId]: { ...value, ...update } };
  });
  const confirmationSelections: GoalConfirmationSelection[] = Object.entries(selections).map(([nodeId, value]) => value.as === 'commitment'
    ? { nodeId, as: 'commitment' }
    : {
      nodeId,
      as: 'habit',
      habit: {
        cadence: cadenceOf(value.cadence),
        durationMinutes: value.durationMinutes,
        preferredWindows: [],
        minimumOccurrences: perWeekOf(value.cadence),
        maximumOccurrences: perWeekOf(value.cadence),
        flexibility: 'flexible',
        recoveryPolicy: 'skip',
      },
    });
  const onConfirm = (graph: GoalGraph) => confirm.mutate({ generation: graph.generation, selections: confirmationSelections }, { onError: markErrorShown, onSuccess: result => {
    const stale = result.refused.some(item => item.code === 'unknown_node');
    setSelections({});
    setGeneration(result.graph.generation);
    void query.refetch();
    if (result.refused.length === 0) {
      setProposalGraph(null);
      setNotice('saved');
      replayEvent('goal_confirmed');
      return;
    }
    setProposalGraph(result.graph);
    setNotice(stale ? 'stale' : result.created.length + result.replayed.length > 0 ? 'partial' : 'refused');
  } });

  // «اعمللي خطة» from a capture's saved line (M3b, R3-006, R4-003): taken once.
  // The flag leaves the navigation entry before anything starts, so a remount
  // or a back navigation cannot start it again; then, once the goal's plan is
  // known — a draft opens, nothing at all generates, a confirmed plan only
  // shows its progress, and with the plan path off nothing starts.
  // A ref, not state: nothing is drawn from it; it only remembers, across the
  // flag's removal, that this page still owes one start.
  const pendingStart = React.useRef(s.startPlan);
  React.useEffect(() => {
    if (s.startPlan) actions.clearStartPlan();
  }, [s.startPlan, actions]);
  React.useEffect(() => {
    if (!pendingStart.current || planView.isPending || flow.state.goalId) return;
    pendingStart.current = false;
    if (planOff || !planView.isSuccess || confirmedPlan) return;
    flow.openGoal(goalId, draft);
  }, [planView.isPending, planView.isSuccess, planOff, confirmedPlan, draft, goalId, flow]);

  const onRecover = (recovery: PlanRecovery | 'open_today', detail: { currentGoalId?: string | undefined }) => {
    switch (recovery) {
      case 'capture': return actions.go('capture');
      case 'thoughts': return actions.go('seeds');
      case 'open_today': return actions.go('today');
      case 'open_new_goal': flow.reset(); return detail.currentGoalId ? actions.openGoal(detail.currentGoalId) : onBack();
      case 'back_to_goals': flow.reset(); return onBack();
      default:
        flow.reset();
        void planView.refetch();
        return undefined;
    }
  };

  return <View style={{ gap: 16 }}>
    <Pill testID="goal-back-list" label={t.xGoalBackToGoals} kind="ghost" onPress={onBack} />
    <Card style={{ gap: 12 }}>
      {editing === null ? <>
        <Txt role="section">{isolateAuto(title)}</Txt>
        <ProductActions>
          <Pill testID="goal-edit" label={t.goalEdit} kind="outline" onPress={() => setEditing(title)} />
          <Pill testID="goal-stop" label={t.goalStop} kind="warm" onPress={() => setAsking(true)} />
        </ProductActions>
      </> : <>
        <TextInput
          testID="goal-edit-input"
          accessibilityLabel={t.goalEdit}
          value={editing}
          onChangeText={setEditing}
          maxLength={200}
          multiline
          autoFocus
          style={{ color: p.tx, backgroundColor: p.bg, padding: 14, minHeight: 60, borderRadius: 14, fontSize: 17, textAlign: rtl ? 'right' : 'left' }}
        />
        {patch.error ? <Txt role="supporting" color={p.wm}>{userFacingMessage(patch.error, t)}</Txt> : null}
        <ProductActions>
          <Pill testID="goal-edit-save" label={t.memorySave} disabled={patch.isPending || !editing.trim() || editing.trim() === title} onPress={() => {
            patch.mutate({ id: goalId, content: editing.trim() }, {
              onError: markErrorShown,
              onSuccess: result => {
                setEditing(null);
                // An edit is stored as a new record with a new id; the page follows it.
                const next = (result as { memory?: { id?: string } } | undefined)?.memory?.id;
                if (next && next !== goalId) { actions.backToGoals(); actions.openGoal(next); }
              },
            });
          }} />
          <Pill testID="goal-edit-cancel" label={t.cancel} kind="ghost" onPress={() => setEditing(null)} />
        </ProductActions>
      </>}
    </Card>
    <GoalDeleteSheet
      goalId={goalId}
      title={title}
      visible={asking}
      onClose={() => setAsking(false)}
      onConfirm={keepHabits => {
        setAsking(false);
        onBack();
        deleteGoal(goalId, keepHabits);
      }}
    />
    <QueryBoundary isPending={query.isPending} error={query.error} onRetry={() => void query.refetch()}>
      {query.data ? <>
        {notice ? <NoticeCard notice={notice} /> : null}
        <ProductSection title={t.xGoalProgress} body={progress?.period
          ? fill(t.xGoalProgressCount, {
            completed: formatNumber(progress.completedCount, { locale: lang }),
            confirmed: formatNumber(progress.confirmedCount, { locale: lang }),
          })
          : t.xGoalProgressUnscoped} icon="check">
          <ProductActions>
            <Pill testID="goal-refresh" label={query.isFetching ? t.xGoalRefreshing : t.xGoalRefresh} kind="outline" disabled={query.isFetching} onPress={() => void query.refetch()} />
          </ProductActions>
        </ProductSection>

        {confirmedPlan ? <View testID="goal-plan-progress">
          <ProductSection title={t.xPlanProgressTitle} body={t.xPlanProgressBody} icon="spark" />
        </View> : null}

        {linked.length > 0 ? <ProductSection title={t.xGoalCanonicalWork} body={t.xGoalCanonicalWorkBody} icon="link">
          {linked.map(node => <LinkedWorkRow
            key={node.nodeId}
            node={node}
            progress={progress?.nodes.find(entry => entry.entityId === (node.kind === 'linked_commitment' ? node.commitmentId : node.habitId))}
            habit={node.kind === 'linked_habit' ? habits.data?.find(item => item.habitId === node.habitId) : undefined}
            habitPending={node.kind === 'linked_habit' && habits.isPending}
            unlinking={unlinking === node.nodeId}
            busy={unlink.isPending}
            onAskUnlink={() => setUnlinking(node.nodeId)}
            onCancelUnlink={() => setUnlinking(null)}
            onUnlink={() => unlink.mutate(node.nodeId, { onSuccess: () => {
              setUnlinking(null);
              setNotice('unlinked');
              void query.refetch();
            } })}
          />)}
        </ProductSection> : null}

        {showReview && reviewGraph ? <ProposalReview
          graph={reviewGraph}
          proposals={proposals}
          checkpoints={checkpoints}
          selections={selections}
          busy={confirm.isPending || regenerate.isPending}
          error={confirm.error}
          regenerateError={regenerate.error}
          onRegenerate={() => regenerate.mutate(reviewGraph.generation, { onSuccess: beginReview, onError: markErrorShown })}
          onToggle={toggle}
          onChooseKind={chooseKind}
          onUpdateHabit={updateHabit}
          onConfirm={() => onConfirm(reviewGraph)}
        /> : null}

        {showEntry ? <ProductSection title={t.xPlanEntryTitle} why={{ id: 'goal-plan', body: t.xPlanEntryWhy }} icon="spark">
          <Pill testID="goal-plan-open" label={draft ? t.xPlanOpenDraft : t.xPlanOpen} onPress={() => flow.openGoal(goalId, draft)} />
        </ProductSection> : null}
        {flow.state.goalId ? <PlanFlowView
          flow={flow}
          onRecover={onRecover}
          hostRecoveries={GOAL_RECOVERIES}
          linkedWork={linked.length > 0 ? <LinkedWorkNote nodes={linked} /> : null}
        /> : null}
        {unlink.error ? <Txt role="supporting" color={p.wm}>{userFacingMessage(unlink.error, t)}</Txt> : null}
      </> : null}
    </QueryBoundary>
  </View>;
}

/** «محفوظ من قبل»: what this goal already has, above a new plan, so a repeat can be removed before approving (S1). */
function LinkedWorkNote({ nodes }: { nodes: readonly LinkedNode[] }) {
  const { t } = useApp();
  return <View testID="plan-linked-work">
    <ProductSection title={t.xPlanLinkedWork} why={{ id: 'plan-linked-work', body: t.xPlanLinkedWorkWhy }} icon="link">
      {nodes.map(node => <LinkedTitle key={node.nodeId} node={node} />)}
    </ProductSection>
  </View>;
}

function LinkedTitle({ node }: { node: LinkedNode }) {
  const { p } = useApp();
  const commitment = useCommitment(node.kind === 'linked_commitment' ? node.commitmentId : null);
  const habits = useHabits(node.kind === 'linked_habit');
  const title = node.kind === 'linked_commitment' ? commitment.data?.title : habits.data?.find(item => item.habitId === node.habitId)?.title;
  return title ? <Txt role="supporting" color={p.mu}>{isolateAuto(title)}</Txt> : null;
}

function NoticeCard({ notice }: { notice: Notice }) {
  const { t, p } = useApp();
  const copy = notice === 'saved' ? t.xGoalConfirmSuccess
    : notice === 'partial' ? t.xGoalConfirmPartial
      : notice === 'stale' ? t.xGoalStale
        : notice === 'unlinked' ? t.xGoalUnlinkDone
          : t.xGoalConfirmRefused;
  return <Card testID={`goal-notice-${notice}`} style={{ gap: 6 }}><Txt role="supporting" color={notice === 'saved' || notice === 'unlinked' ? p.success : p.wm}>{copy}</Txt></Card>;
}

function suggestedWhenLabel(node: ProposalNode, t: { xGoalWhenToday: string; xGoalWhenThisWeek: string; xGoalWhenThisMonth: string }): string | null {
  if (node.kind !== 'decomposition_step_proposal') return null;
  return node.suggestedWhen === 'today' ? t.xGoalWhenToday
    : node.suggestedWhen === 'this_week' ? t.xGoalWhenThisWeek
      : node.suggestedWhen === 'this_month' ? t.xGoalWhenThisMonth
        : null;
}

/** The steps a goal's execution graph proposes, picked and confirmed one by one (#526, CXA7.1). */
function ProposalReview({ graph, proposals, checkpoints, selections, busy, error, regenerateError, onRegenerate, onToggle, onChooseKind, onUpdateHabit, onConfirm }: {
  graph: GoalGraph;
  proposals: readonly ProposalNode[];
  checkpoints: readonly Extract<GoalGraph['nodes'][number], { kind: 'checkpoint' }>[];
  selections: Record<string, DraftSelection>;
  busy: boolean;
  error: unknown;
  regenerateError: unknown;
  onRegenerate: () => void;
  onToggle: (node: ProposalNode) => void;
  onChooseKind: (nodeId: string, as: 'commitment' | 'habit') => void;
  onUpdateHabit: (nodeId: string, update: Partial<Extract<DraftSelection, { as: 'habit' }>>) => void;
  onConfirm: () => void;
}) {
  const { t, tr, p, lang, actions } = useApp();
  // «اقترح غيرهم» is regenerate, behind the goal_plans add-on: for someone it
  // is not on for, it could only answer 404, so it is not offered. `enabled`
  // is false when the route refuses; an unknown or `off` list keeps it. Past
  // the daily model limit (`daily_cap_reached`) it stays: its press answers
  // with the daily-limit words, which say when it comes back (QA v3 V3-F34-02).
  const features = useFeatures();
  const goalPlans = features.data?.features.find(feature => feature.id === 'goal_plans');
  const canSuggestOthers = goalPlans?.enabled !== false || goalPlans.reason === 'daily_cap_reached';
  // Refused because it is not bought or its month is spent: where this build
  // can buy (mock mode, the simulator's local store), say so and lead to the
  // offer in «الميزات» rather than leave the button silently missing.
  const goalPlansLocked = !canSuggestOthers && goalPlans !== undefined
    && LOCKED_REASONS.has(goalPlans.reason) && purchaseStore() !== null;
  return <ProductSection title={t.xGoalProposalTitle} body={t.xGoalProposalNotSaved} icon="spark">
    {proposals.length === 0 ? <Txt testID="goal-proposal-empty" role="supporting" color={p.mu}>{t.xGoalProposalEmpty}</Txt> : proposals.map(node => {
      const selected = selections[node.nodeId];
      return <Card key={node.nodeId} style={{ gap: 10 }}>
        <ProductRow
          id={`goal-proposal-${node.nodeId}`}
          title={isolateAuto(node.title)}
          body={[
            selected ? t.xGoalSelected : t.xGoalSelectStep,
            suggestedWhenLabel(node, t),
            !selected && node.kind === 'decomposition_step_proposal' && node.suggestedAs === 'habit' ? t.xGoalSuggestedHabit : null,
            node.statedTiming ? `${t.xGoalStatedTiming}: ${isolateAuto(node.statedTiming)}` : null,
          ].filter(Boolean).join(' · ')}
          icon={node.kind === 'milestone_proposal' ? 'goal' : 'check'}
          onPress={() => onToggle(node)}
        />
        {selected ? <>
          {canBecomeHabit(node) ? <ProductActions>
            <Pill testID={`goal-kind-commitment-${node.nodeId}`} label={t.xGoalAsCommitment} kind={selected.as === 'commitment' ? 'accent' : 'outline'} onPress={() => onChooseKind(node.nodeId, 'commitment')} />
            <Pill testID={`goal-kind-habit-${node.nodeId}`} label={t.xGoalAsHabit} kind={selected.as === 'habit' ? 'accent' : 'outline'} onPress={() => onChooseKind(node.nodeId, 'habit')} />
          </ProductActions> : null}
          {selected.as === 'habit' ? <>
            <Txt role="supporting" color={p.mu}>{t.xHabitConfirmationBody}</Txt>
            <HabitCadencePicker value={selected.cadence} onChange={cadence => onUpdateHabit(node.nodeId, { cadence })} testIDPrefix={`goal-${node.nodeId}`} />
            <ProductActions>{[15, 30, 45, 60].map(value => <Pill key={value} label={tr('xMinutes', { count: value })} kind={selected.durationMinutes === value ? 'accent' : 'outline'} onPress={() => onUpdateHabit(node.nodeId, { durationMinutes: value })} />)}</ProductActions>
          </> : null}
        </> : null}
      </Card>;
    })}
    {checkpoints.length > 0 ? <Card style={{ gap: 8 }}><Txt role="label">{t.xCheckpoints}</Txt>{checkpoints.map(node => <ProductRow key={node.nodeId} title={isolateAuto(node.title)} icon="goal" />)}</Card> : null}
    {error ? <Txt role="supporting" color={p.wm}>{userFacingMessage(error, t)}</Txt> : null}
    <LiveRegion alert testID="goal-generate-live">
      {regenerateError ? <View testID="goal-generate-failed" style={{ gap: 4 }}>
        <Txt role="supporting" color={p.wm}>{t.xGoalGenerateFailed}</Txt>
        <Txt role="metadata" color={p.mu}>{userFacingMessage(regenerateError, t)}</Txt>
      </View> : null}
    </LiveRegion>
    <ProductActions>
      <Pill testID="goal-confirm-selected" label={t.xGoalConfirmSelected} disabled={busy || Object.keys(selections).length === 0} onPress={onConfirm} />
      {canSuggestOthers ? <Pill testID="goal-review-regenerate" label={t.xGoalSuggestOthers} kind="outline" disabled={busy} onPress={onRegenerate} /> : null}
    </ProductActions>
    {goalPlansLocked ? <View testID="goal-plans-locked" style={{ gap: 6, alignItems: 'flex-start' }}>
      <Txt role="supporting" color={p.mu}>{t.purchaseGoalPlansLocked}</Txt>
      <Pill testID="goal-plans-see-subscription" label={t.purchaseSeeSubscription} kind="outline" onPress={() => actions.go('featuresSettings')} />
    </View> : null}
    <Txt role="metadata" color={p.mu}>{fill(t.xGoalGeneration, { count: formatNumber(graph.generation, { locale: lang }) })}</Txt>
  </ProductSection>;
}

function LinkedWorkRow({ node, progress, habit, habitPending, unlinking, busy, onAskUnlink, onCancelUnlink, onUnlink }: {
  node: LinkedNode;
  progress: { entityKind: 'commitment'; status: string; completed: boolean } | { entityKind: 'habit'; completedOccurrences: number; targetOccurrences: number; completed: boolean } | undefined;
  habit: { title: string; status: 'active' | 'paused' | 'archived' } | undefined;
  habitPending: boolean;
  unlinking: boolean;
  busy: boolean;
  onAskUnlink: () => void;
  onCancelUnlink: () => void;
  onUnlink: () => void;
}) {
  const { t, p, lang } = useApp();
  const commitment = useCommitment(node.kind === 'linked_commitment' ? node.commitmentId : null);
  const isCommitment = node.kind === 'linked_commitment';
  const title = isCommitment ? commitment.data?.title : habit?.title;
  const missing = isCommitment ? (!commitment.isPending && !commitment.data) : (!habitPending && !habit);
  const status = isCommitment
    ? commitmentStatus(commitment.data?.status, t)
    : habit?.status === 'paused' ? t.xPaused : habit?.status === 'archived' ? t.dropped : t.active;
  const progressCopy = progress?.entityKind === 'habit'
    ? fill(t.xGoalHabitProgress, {
      completed: formatNumber(progress.completedOccurrences, { locale: lang }),
      target: formatNumber(progress.targetOccurrences, { locale: lang }),
    })
    : progress?.entityKind === 'commitment' ? (progress.completed ? t.doneS : status) : t.xGoalProgressUnscoped;
  return <Card testID={`goal-linked-${node.nodeId}`} style={{ gap: 10 }}>
    {title ? <ProductRow title={isolateAuto(title)} body={progressCopy} icon={isCommitment ? 'check' : 'habit'} />
      : <Txt role="supporting" color={missing ? p.wm : p.mu}>{missing ? t.xGoalEntityMissing : t.todayLoading}</Txt>}
    {!unlinking ? <Pill label={t.xGoalUnlink} kind="outline" disabled={busy} onPress={onAskUnlink} /> : <Card style={{ gap: 10 }}>
      <Txt role="supporting">{t.xGoalUnlinkConfirm}</Txt>
      <Txt role="metadata" color={p.mu}>{t.xGoalUnlinkKeep}</Txt>
      <ProductActions><Pill testID={`goal-unlink-confirm-${node.nodeId}`} label={t.xGoalUnlink} kind="warmSolid" disabled={busy} onPress={onUnlink} /><Pill label={t.cancel} kind="outline" disabled={busy} onPress={onCancelUnlink} /></ProductActions>
    </Card>}
  </Card>;
}

function commitmentStatus(status: string | undefined, t: { doneS: string; dropped: string; statusPostponed: string; active: string }): string {
  if (status === 'completed') return t.doneS;
  if (status === 'dropped') return t.dropped;
  if (status === 'postponed') return t.statusPostponed;
  return t.active;
}
