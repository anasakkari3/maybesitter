import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useMutationState, useQueries, useQuery, useQueryClient, type MutationState, type QueryClient } from '@tanstack/react-query';
import type { CaptureConfirmation } from './schemas/capture';
import * as Crypto from 'expo-crypto';
import { useTimeZone } from '../i18n/timezone';
import { apiLocale } from '../i18n/locale';
import { searchCommitments } from './endpoints/m6';
import { useAuth } from '../auth/AuthProvider';
import { chatCapture, clarifyCapture, confirmCapture, proposeCapture, type CaptureChatInput } from './endpoints/capture';
import { proposeFromShare } from './endpoints/share';
import { prepareMeeting } from './endpoints/meetings';
import type { UploadFile } from './client';
import {
  actOnCommitment,
  deleteCommitment,
  dismissUnhandled,
  getCommitment,
  listToday,
  listUnhandled,
  listUpcoming,
  patchCommitment,
  type CommitmentAction,
  type CommitmentPatch,
} from './endpoints/commitments';
import { getWeeklySummary, listActivity } from './endpoints/activity';
import { getCategoryPreferences, putCategoryPreferences } from './endpoints/categories';
import type { CategoryPreferences } from './schemas/categories';
import {
  acceptWeekDay,
  actOnPlan,
  buildPlan,
  getPlan,
  getPlanSettings,
  getSavedWeek,
  proposeWeek,
  putPlanSettings,
  regeneratePlan,
  type PlanEdit,
  type WeekDecisions,
} from './endpoints/plans';
import { getNextStep, recordNextStepDecision, requestSmallStep } from './endpoints/nextStep';
import { getGoalPlan, listUpcomingPlans } from './endpoints/goalPlan';
import { getTrust, reportPilotIncident, updateTrust } from './endpoints/trust';
import { flagAlphaFeedback, getFeedbackHistory, revokeFeedback } from './endpoints/feedback';
import { recordAnalyticsEvent } from './endpoints/analytics';
import { putCalendarWriteTarget } from './endpoints/calendar';
import {
  createWeeklyBlock,
  deleteWeeklyBlock,
  listWeeklyBlockOccurrences,
  listWeeklyBlocks,
  patchWeeklyBlock,
  type NewWeeklyBlock,
  type WeeklyBlockPatch,
} from './endpoints/weeklyBlocks';
import type { CalendarWriteTarget } from './schemas/calendar';
import { dismissFixture, getFootballSettings, putFollowedClubs } from './endpoints/football';
import type { FootballSettingsResponse } from './schemas/football';
import {
  getConsents,
  putPersonalizationConsent,
  putRecommendationConsent,
  type ConsentAnswer,
} from './endpoints/consents';
import type { ConsentsView } from './schemas/consents';
import { getReminderSettings, putReminderSettings, type ReminderSettingsPatch } from './endpoints/reminders';
import {
  deleteSeed,
  keepProposedSeed,
  listSeeds,
  patchSeed,
  promoteSeed,
} from './endpoints/seeds';
import type { SeedStatus } from './schemas/seeds';
import { getReadiness, postNativeReadiness, putSubjectiveEnergy } from './endpoints/readiness';
import {
  connectFinancialSource,
  deleteFinancialField,
  deleteFinancialObligation,
  disconnectFinancialSource,
  getFinancialConnection,
  getFinancialContext,
  getFinancialManual,
  putFinancialField,
  putFinancialObligation,
} from './endpoints/financial';
import {
  confirmProfileSuggestions,
  describeProfile,
  createMemory,
  deleteAllMemory,
  deleteMemory,
  dismissMemorySuggestion,
  keepMemorySuggestion,
  getProfile,
  listMemory,
  patchMemory,
  putRoutine,
  importAiContext,
  confirmAiContextImport,
} from './endpoints/profile';
import type { ImportAssistant } from './schemas/aiContextImport';
import type { RoutineProfilePayload } from '../features/routine/routineProfile';
import { applyEditLocally } from '../features/plan/optimisticEdit';
import type { DailyPlan } from './schemas/plan';
import type { NextStepDecisionKind, NextStepRecommendation, SmallStep, SmallStepResponse } from './schemas/nextStep';
import type { PilotIncidentInput, TrustAction, TrustResponse } from './schemas/trust';
import type { MemoryItem, MemorySuggestion } from './schemas/profile';
import type { AlphaFeedbackCategory } from './schemas/feedback';
import type { AnalyticsProperties, ClientReportableEvent } from './schemas/analytics';
import {
  AccountChangedError,
  ConflictError,
  ForbiddenError,
  InputTooLargeError,
  QuotaExceededError,
  RecentLoginRequiredError,
  UnauthorizedError,
  ValidationError,
  InvalidTransitionError,
  PlanEditRefusedError,
  PlanProposalRefusedError,
  StaleCommitmentError,
  WeekConflictError, WeekEmptyDayError,
  IcsItemChangedError,
  NotFoundError,
  FeatureUnavailableError,
} from './errors';
import { icsFeedsEnabled, safeCommitmentPatchEnabled } from '../config/env';
import {
  createIcsFeed,
  decideIcsDeadline,
  deleteIcsFeed,
  listIcsFeeds,
  refreshIcsFeed,
  updateIcsFeed,
} from './endpoints/icsFeeds';
import { icsDeadlineSchema, type IcsDeadlineAction, type IcsFeedList } from './schemas/icsFeeds';
import {
  confirmGoalCommitments,
  confirmGoalSelections,
  generateGoalExecution,
  getGoalExecution,
  regenerateGoalExecution,
  unlinkGoalNode,
} from './endpoints/goals';
import type { GoalConfirmationSelection } from './endpoints/goals';
import { getMemorySummary } from './endpoints/m5b';
import type { MemorySummary } from './schemas/m5b';
import type { GoalProgressPeriod } from './schemas/goals';
import { createHabit, decideHabitOccurrence, deleteHabit, listHabits, listHabitsToday, setHabitCadence, setHabitStatus, undoHabitOccurrence } from './endpoints/habits';
import type { Habit, HabitOccurrenceDecision, HabitOccurrenceRef, NewHabitInput } from './schemas/habits';

/**
 * The hooks screens use, and the invalidation rules that keep them honest.
 *
 * Every key is scoped by uid. That is not tidiness: it is what makes it
 * impossible for account B to be shown a list cached for account A, even for
 * one frame, however the two sessions overlapped (#148). The cache is also
 * cleared outright on a uid change — see `useClearCacheOnUserChange` — so the
 * scoping is a second line rather than the only one.
 */


/**
 * A write the person did not press: its failure is not said by
 * `MutationFailureToasts` (A3 review). Everything else that fails for want of
 * a connection is said, by its screen or by that bridge.
 */
const QUIET_FAILURE = { quietFailure: true } as const;

export const queryKeys = {
  consents: (uid: string) => ['user', uid, 'consents'] as const,
  today: (uid: string, timezone: string) => ['user', uid, 'commitments', 'today', timezone] as const,
  upcoming: (uid: string, timezone: string) => ['user', uid, 'commitments', 'upcoming', timezone] as const,
  commitment: (uid: string, id: string) => ['user', uid, 'commitment', id] as const,
  /** «ما اتصرّفت فيها» (lane E2). Under `commitments`, so every commitment change refreshes it. */
  unhandled: (uid: string) => ['user', uid, 'commitments', 'unhandled'] as const,
  nextStep: (uid: string, locale: string) => ['user', uid, 'nextStep', locale] as const,
  /** Steps the person put off with «مش هلّق», by commitment id → until (V3-F11-04). Memory only. */
  nextStepDeferred: (uid: string) => ['user', uid, 'nextStepDeferred'] as const,
  /**
   * The small step asked for one commitment (owner decision 2026-12-10). Not
   * under `nextStep`: every decision invalidates that, and asking again would
   * call the model again. Keyed by the title too, so a renamed commitment
   * never keeps the step written for its old words.
   */
  smallStep: (uid: string, locale: string, commitmentId: string, title: string) => ['user', uid, 'smallStep', commitmentId, locale, title] as const,
  trust: (uid: string) => ['user', uid, 'trust'] as const,
  feedbackHistory: (uid: string) => ['user', uid, 'feedbackHistory'] as const,
  profile: (uid: string) => ['user', uid, 'profile'] as const,
  memory: (uid: string) => ['user', uid, 'memory'] as const,
  activity: (uid: string) => ['user', uid, 'activity'] as const,
  activitySummary: (uid: string, weekStart: string) => ['user', uid, 'activitySummary', weekStart] as const,
  football: (uid: string) => ['user', uid, 'football'] as const,
  /**
   * One day's plan (UC-3.10b, #195).
   *
   * Keyed by date as well as uid, so tomorrow's plan never renders under
   * today's heading and a push for one date cannot show another's.
   */
  plan: (uid: string, date: string) => ['user', uid, 'plan', date] as const,
  /**
   * The week's proposals (CL5b), keyed by the decisions they were composed
   * under: a move is a different week, not an edit of the cached one. Under
   * `plan`, so everything that invalidates plans invalidates the week too.
   */
  week: (uid: string, decisions: string) => ['user', uid, 'plan', 'week', decisions] as const,
  /** The saved week days of the next seven (CL5b, I4), for the Calendar strip. Under `plan` too. */
  savedWeek: (uid: string) => ['user', uid, 'plan', 'savedWeek'] as const,
  planSettings: (uid: string) => ['user', uid, 'planSettings'] as const,
  reminderSettings: (uid: string) => ['user', uid, 'reminderSettings'] as const,
  readiness: (uid: string) => ['user', uid, 'readiness'] as const,
  financialContext: (uid: string) => ['user', uid, 'financialContext'] as const,
  financialManual: (uid: string) => ['user', uid, 'financialManual'] as const,
  financialConnection: (uid: string) => ['user', uid, 'financialConnection'] as const,
  categoryPreferences: (uid: string) => ['user', uid, 'categoryPreferences'] as const,
  /** Subscribed calendar feeds and the deadlines they propose (UC-3.4, #188). Never a URL. */
  icsFeeds: (uid: string) => ['user', uid, 'icsFeeds'] as const,
  /** Things the person is considering or waiting on (#519). */
  seeds: (uid: string) => ['user', uid, 'seeds'] as const,
  goalExecution: (uid: string, goalId: string, generation: number, period?: GoalProgressPeriod) => [
    'user', uid, 'goalExecution', goalId, generation, period?.fromLocalDate ?? null, period?.toLocalDate ?? null,
  ] as const,
  habits: (uid: string) => ['user', uid, 'habits'] as const,
  /** The goal's plan (M3a): its draft, its confirmed progress and the work already linked to it. */
  goalPlan: (uid: string, goalId: string) => ['user', uid, 'goalPlan', goalId] as const,
  /** Later weeks whose time has come, across every goal (M3A-033). Under `goalPlan`, so one invalidation covers both. */
  upcomingPlans: (uid: string) => ['user', uid, 'goalPlan', 'upcoming'] as const,
  /** Weekly fixed blocks («ثابت أسبوعي»), paused ones included. */
  weeklyBlocks: (uid: string) => ['user', uid, 'weeklyBlocks'] as const,
  /** Their occurrences in `[from, to)`. Under `weeklyBlocks`, so one invalidation covers both. */
  weeklyBlockOccurrences: (uid: string, from: string, to: string) => ['user', uid, 'weeklyBlocks', 'occurrences', from, to] as const,
};

/** The signed-in uid, or the one value that can never collide with one. */
export function useUid(): string {
  return useAuth().user?.uid ?? 'signed-out';
}

/**
 * The validators the screens are holding, keyed by commitment id (#148).
 *
 * In memory, not in the query cache: an `ETag` is a fact about the request
 * that produced it, not user data, and it must not outlive the process. A
 * mutation reads the validator for the commitment it is changing and sends it
 * as `If-Match`, so an edit from a screen that has gone stale is refused
 * rather than silently overwriting a newer change from another device.
 *
 * Cleared on a uid change along with everything else — see `ApiProvider`.
 */
const validators = new Map<string, string>();

export function rememberValidator(id: string, etag: string | null): void {
  if (etag) validators.set(id, etag);
}

export function validatorFor(id: string): string | undefined {
  return validators.get(id);
}

export function forgetValidators(): void {
  validators.clear();
}

/**
 * Everything a commitment change can affect. Both lists, the item itself, and
 * the next step — which is derived from the commitments and is wrong the
 * moment one of them moves.
 */
export function invalidateCommitments(client: QueryClient, uid: string, id?: string): void {
  void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
  void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
  // The day's plan places these same commitments (Round 2, Phase C). A thing
  // finished on Today was still a scheduled plan item until the plan happened
  // to refetch, and Today's plan row counted it. One truth: a commitment that
  // moves moves the plan too.
  void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
  if (id) void client.invalidateQueries({ queryKey: queryKeys.commitment(uid, id) });
  // Anything that moves a commitment is, by definition, something that just
  // happened — so the history and the week's counts are both out of date
  // (UC-3.15, #201). Both keys are invalidated rather than refetched: Activity
  // is usually not mounted, and refetching a screen nobody is looking at is a
  // request for nothing.
  void client.invalidateQueries({ queryKey: queryKeys.activity(uid) });
  void client.invalidateQueries({ queryKey: ['user', uid, 'activitySummary'] });
}

/**
 * A proactive suggestion accepted or answered (review of 2026-10-03): an
 * action became a commitment, a goal became memory. Today, «أشيائي» and the
 * plan read those, so they are told — accepting on «يتابع لك» used to leave
 * them showing the day before the tap.
 */
/**
 * What a proactive action changed (M5b-2b-1, APP-READ-006): `memory: false`
 * for one that writes no memory — a suggestion dismissed, a warning
 * acknowledged — so the memory revision is not bumped and no holder reads
 * its inbox again for it. Absent means it may have (the safe default).
 */
export type IntelligenceChange = { memory?: boolean };

export function useIntelligenceDecided(): (change?: IntelligenceChange) => void {
  const client = useQueryClient();
  const uid = useUid();
  return useCallback((change?: IntelligenceChange) => {
    invalidateCommitments(client, uid);
    void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution'] });
    // An accepted goal or an answer is memory now.
    if (change?.memory !== false) settleMemoryWrite(client, uid);
  }, [client, uid]);
}

/**
 * Everything a weekly block change can move: the blocks and their occurrences,
 * the plans that keep their hours free, and the next step — which is silent
 * while one is under way.
 */
function invalidateWeeklyBlocks(client: QueryClient, uid: string): void {
  void client.invalidateQueries({ queryKey: queryKeys.weeklyBlocks(uid) });
  void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
  void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
}

/** The account's weekly fixed blocks («ثابت أسبوعي»). */
export function useWeeklyBlocks() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.weeklyBlocks(uid),
    queryFn: listWeeklyBlocks,
    enabled: uid !== 'signed-out',
  });
}

/**
 * The blocks' occurrences in `[from, to)` — what Today and the Calendar draw
 * as fixed time. `from`/`to` are ISO instants the caller derives from day
 * keys, so the key is stable for a whole day rather than moving every render.
 */
export function useWeeklyBlockOccurrences(from: string, to: string) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.weeklyBlockOccurrences(uid, from, to),
    queryFn: () => listWeeklyBlockOccurrences({ from, to }),
    enabled: uid !== 'signed-out',
  });
}

function useWeeklyBlockMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({ mutationFn, onSuccess: () => invalidateWeeklyBlocks(client, uid) });
}

/** Creating one by hand. The caller passes the moment the person confirmed it. */
export function useCreateWeeklyBlock() {
  return useWeeklyBlockMutation((input: NewWeeklyBlock) => createWeeklyBlock(input));
}

export function usePatchWeeklyBlock() {
  return useWeeklyBlockMutation((input: { id: string; patch: WeeklyBlockPatch }) => patchWeeklyBlock(input.id, input.patch));
}

export function useDeleteWeeklyBlock() {
  return useWeeklyBlockMutation((id: string) => deleteWeeklyBlock(id));
}

/**
 * Today's commitments. `referenceTime` pins the read to one instant (M4a,
 * M4A-R2-008): the Plan tab asks Today and Upcoming at the same instant, so a
 * pair of requests either side of local midnight cannot drop or double a
 * commitment. Its key carries the instant; every other screen's read is the
 * same as before.
 */
export function useToday(options: { referenceTime?: string; includeDropped?: boolean } = {}) {
  const uid = useUid();
  const timezone = useTimeZone();
  const { referenceTime, includeDropped } = options;
  // A key of its own under Today's (sim-1120 D): every write that refreshes
  // Today refreshes it too, and Today's own read never holds a dropped item.
  const base = includeDropped ? [...queryKeys.today(uid, timezone), 'dropped'] as const : queryKeys.today(uid, timezone);
  return useQuery({
    queryKey: referenceTime ? [...base, referenceTime] : base,
    queryFn: () => listToday({ timezone, ...(referenceTime ? { referenceTime } : {}), ...(includeDropped ? { includeDropped } : {}) }),
    enabled: uid !== 'signed-out',
    ...(referenceTime ? { placeholderData: keepSameAccountData(uid) } : {}),
  });
}

/**
 * Which categories this account uses, and whether its lists are split (#415).
 *
 * No `retry` override and no error surface: a screen calls this to decide
 * whether to draw a filter bar, and a preference that will not load means the
 * ordinary one-list app rather than an error the user has to dismiss. The
 * caller reads `data?.categoryPreferences` and falls back to "off", so a
 * failure and a user who never turned it on look the same — which is correct,
 * because they *are* the same to the person holding the phone.
 */
export function useCategoryPreferences() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.categoryPreferences(uid),
    queryFn: () => getCategoryPreferences(),
    enabled: uid !== 'signed-out',
  });
}

/** The days ahead. `referenceTime` as for `useToday`. */
export function useUpcoming(options: { referenceTime?: string } = {}) {
  const uid = useUid();
  const timezone = useTimeZone();
  const { referenceTime } = options;
  return useQuery({
    queryKey: referenceTime ? [...queryKeys.upcoming(uid, timezone), referenceTime] : queryKeys.upcoming(uid, timezone),
    queryFn: () => listUpcoming(referenceTime ? { timezone, referenceTime } : { timezone }),
    enabled: uid !== 'signed-out',
    ...(referenceTime ? { placeholderData: keepSameAccountData(uid) } : {}),
  });
}

/**
 * «ما اتصرّفت فيها» (lane E2): what Today's quiet entry counts and the place's
 * screen lists. Done, a new date and «إلغاء عن قصد» are `useCommitmentAction`.
 */
export function useUnhandled() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.unhandled(uid),
    // The phone's own "now", as Today sends it, so an appointment that ended
    // a minute ago is in the place on the same clock that took it off Today.
    queryFn: () => listUnhandled({ referenceTime: new Date().toISOString() }),
    enabled: uid !== 'signed-out',
    // Time alone moves items in: back in the foreground, ask again.
    refetchOnWindowFocus: 'always',
  });
}

/**
 * Refetches the place. The screen calls it after every answer, whatever the
 * outcome: an item answered or deleted on another device must not stay stuck
 * in the list behind an error.
 */
export function useRefreshUnhandled(): () => void {
  const client = useQueryClient();
  const uid = useUid();
  return () => { void client.invalidateQueries({ queryKey: queryKeys.unhandled(uid) }); };
}

/**
 * «لا تسألني عنها». Settled either way: a 409 means the item already left the
 * place (done or moved on another device), so the list is refetched rather than
 * the press reported as a failure.
 */
export function useDismissUnhandled() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (commitmentId: string) => dismissUnhandled(commitmentId),
    onSettled: () => { void client.invalidateQueries({ queryKey: queryKeys.unhandled(uid) }); },
  });
}

export function useCommitment(id: string | null) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.commitment(uid, id ?? ''),
    queryFn: async () => {
      const result = await getCommitment(id as string);
      // Kept so an edit from this screen can be conditional.
      rememberValidator(result.data.id, result.etag);
      return result.data;
    },
    enabled: uid !== 'signed-out' && id !== null,
  });
}

export function useNextStep() {
  const uid = useUid();
  const locale = apiLocale();
  return useQuery({
    queryKey: queryKeys.nextStep(uid, locale),
    queryFn: () => getNextStep(locale),
    enabled: uid !== 'signed-out',
  });
}

/**
 * Several commitments by id, each under the same cache entry `useCommitment`
 * reads (V3-F22-12: a goal's delete question names its open steps).
 */
export function useCommitmentsById(ids: readonly string[]) {
  const uid = useUid();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.commitment(uid, id),
      queryFn: async () => {
        const result = await getCommitment(id);
        rememberValidator(result.data.id, result.etag);
        return result.data;
      },
      enabled: uid !== 'signed-out',
    })),
  });
}

export function useGoalExecution(goalId: string, generation = 1, period?: GoalProgressPeriod) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.goalExecution(uid, goalId, generation, period),
    queryFn: () => getGoalExecution(goalId, generation, period),
    enabled: uid !== 'signed-out' && goalId !== '',
  });
}

/** The goal's plan (M3a). Off when the module is: the read answers `FeatureUnavailableError`. */
export function useGoalPlan(goalId: string) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.goalPlan(uid, goalId),
    queryFn: () => getGoalPlan(goalId),
    enabled: uid !== 'signed-out' && goalId !== '',
    retry: false,
  });
}

/**
 * Later weeks to place now, across every goal (M3A-033), and whether the plan
 * path is on at all: the app has no other way to ask, and the entries hide on
 * the same `FeatureUnavailableError` every gated feature uses.
 */
export function useUpcomingPlans() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.upcomingPlans(uid),
    queryFn: listUpcomingPlans,
    enabled: uid !== 'signed-out',
    retry: false,
  });
}

/**
 * After the plan path wrote something: a confirm puts work on Today, the Plan,
 * the habits and the goal; a statement accepted as a goal puts it in the goals
 * list, which reads memory (inspection A2-002).
 */
export function useInvalidateAfterPlanConfirm(): () => void {
  const client = useQueryClient();
  const uid = useUid();
  return useCallback(() => {
    invalidateCommitments(client, uid);
    void client.invalidateQueries({ queryKey: queryKeys.habits(uid) });
    void client.invalidateQueries({ queryKey: ['user', uid, 'goalPlan'] });
    void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution'] });
    // A confirmed plan's goal is memory.
    settleMemoryWrite(client, uid);
  }, [client, uid]);
}

function useGoalMutation<TInput, TData>(goalId: string, mutationFn: (input: TInput) => Promise<TData>) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution', goalId] });
      invalidateCommitments(client, uid);
      void client.invalidateQueries({ queryKey: queryKeys.habits(uid) });
    },
  });
}

export function useGenerateGoalExecution(goalId: string) {
  return useGoalMutation(goalId, () => generateGoalExecution(goalId));
}

export function useRegenerateGoalExecution(goalId: string) {
  return useGoalMutation(goalId, (generation: number) => regenerateGoalExecution(goalId, generation));
}

export function useConfirmGoalCommitments(goalId: string) {
  return useGoalMutation(goalId, (input: { generation: number; nodeIds: readonly string[] }) =>
    confirmGoalCommitments(goalId, input.generation, input.nodeIds));
}

export function useConfirmGoalSelections(goalId: string) {
  return useGoalMutation(goalId, (input: { generation: number; selections: readonly GoalConfirmationSelection[] }) =>
    confirmGoalSelections(goalId, input.generation, input.selections));
}

export function useUnlinkGoalNode(goalId: string) {
  return useGoalMutation(goalId, (nodeId: string) => unlinkGoalNode(goalId, nodeId));
}

export function useHabits(enabled = true) {
  const uid = useUid();
  return useQuery({ queryKey: queryKeys.habits(uid), queryFn: listHabits, enabled: uid !== 'signed-out' && enabled });
}

function useHabitMutation<TInput, TData = unknown>(mutationFn: (input: TInput) => Promise<TData>) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.habits(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
      void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution'] });
    },
  });
}

export function useSetHabitStatus() {
  const timezone = useTimeZone();
  return useHabitMutation((input: { id: string; status: Habit['status'] }) => setHabitStatus(input.id, input.status, timezone));
}

export function useSetHabitCadence() {
  const timezone = useTimeZone();
  return useHabitMutation((input: { id: string; cadence: NewHabitInput['cadence'] }) => setHabitCadence(input.id, input.cadence, timezone));
}

export function useCreateHabit() {
  const timezone = useTimeZone();
  return useHabitMutation((input: NewHabitInput) => createHabit(input, timezone));
}

export function useDeleteHabit() {
  return useHabitMutation((id: string) => deleteHabit(id));
}

/**
 * Today's habit occurrences (CA5.4), under the habits key so every habit
 * write refreshes them too. The zone is in the key: "today" is the caller's.
 */
export function useHabitsToday(enabled = true) {
  const uid = useUid();
  const timezone = useTimeZone();
  return useQuery({
    queryKey: [...queryKeys.habits(uid), 'today', timezone] as const,
    queryFn: () => listHabitsToday(timezone),
    enabled: uid !== 'signed-out' && enabled,
  });
}

/** «تمّت» / «مش اليوم» on today's occurrence; the plan and goal progress read it too. */
export function useDecideHabitOccurrence() {
  const timezone = useTimeZone();
  return useHabitMutation((decision: HabitOccurrenceDecision) => decideHabitOccurrence(decision, timezone));
}

/** «تراجع» on a decided day (V3-F23-02); refreshes the habits, so today's row reopens. */
export function useUndoHabitOccurrence() {
  const timezone = useTimeZone();
  return useHabitMutation((ref: HabitOccurrenceRef) => undoHabitOccurrence(ref, timezone));
}

/**
 * The account's calendar consent, as one place holds it (Codex M6B-R4-001,
 * R5-001/002, R6-001…003). Per query client and account, outside any screen
 * and any one mutation observer:
 *
 * - a switch-off counts from the tap: `calendarConsentEffective` is false
 *   while one is on its way, synchronously, and the cached value is set off;
 * - a trust read that could not have seen a confirmed switch-off — fetched
 *   while one was pending, or begun before it was confirmed — reads calendar
 *   consent as off; nothing else in a trust answer is touched;
 * - a confirmed switch-on is written into the cache from the server's answer,
 *   unless a switch-off began after it;
 * - `calendarConsentWritePending` says a write in either direction is on its
 *   way, so every switch for it can stay locked until it is answered.
 */
let trustSequence = 0;
interface CalendarConsentState {
  revoking: number;
  granting: number;
  /** The sequence at which the last switch-off was confirmed (0: none to honour). */
  confirmedOffAt: number;
  /** The sequence at which the last switch-off began. */
  lastRevokeAt: number;
  /** The sequence of the newest calendar-consent write: only its answer decides (R7-002). */
  latestWrite: number;
  /** Calendar-consent writes go to the server one after another, in tap order. */
  chain: Promise<unknown>;
  /** Writes reserved and not yet settled. */
  inFlight: number;
  /** The consent the server last confirmed, which a failed newest write falls back to (R8-002). */
  confirmed: boolean | undefined;
  /** The whole trust answer of the last confirmed write, for that fallback (R11-003). */
  confirmedResponse: TrustResponse | undefined;
  /** Longer calendar operations (a disconnect) that hold every consent control (R8-003). */
  operations: number;
  /** Each trust write's reserved turn, in tap order; its request takes the first (R12-003). */
  queue: TrustTurn[];
}

interface TrustTurn {
  readonly turn: Promise<unknown>;
  readonly release: () => void;
}
const consentStatesByClient = new WeakMap<QueryClient, Map<string, CalendarConsentState>>();
const consentListeners = new Set<() => void>();

function consentStateOf(client: QueryClient, uid: string): CalendarConsentState {
  let states = consentStatesByClient.get(client);
  if (!states) {
    states = new Map();
    consentStatesByClient.set(client, states);
  }
  let state = states.get(uid);
  if (!state) {
    state = {
      revoking: 0, granting: 0, confirmedOffAt: 0, lastRevokeAt: 0, latestWrite: 0, chain: Promise.resolve(),
      inFlight: 0, confirmed: undefined, confirmedResponse: undefined, operations: 0, queue: [],
    };
    states.set(uid, state);
  }
  return state;
}

function consentChanged(): void {
  for (const listener of consentListeners) listener();
}

/** The calendar consent as the app may act on it now: the cache, and no switch-off on its way. */
export function calendarConsentEffective(client: QueryClient, uid: string): boolean {
  const state = consentStateOf(client, uid);
  // A switch-off on its way, or a disconnect still clearing (Codex M6B-R10-001).
  if (state.revoking > 0 || state.operations > 0) return false;
  return client.getQueryData<TrustResponse>(queryKeys.trust(uid))?.trust?.calendarConsent === true;
}

/** Whether a calendar-consent write for this account is on its way, in either direction. */
export function calendarConsentWritePending(client: QueryClient, uid: string): boolean {
  const state = consentStateOf(client, uid);
  return state.revoking + state.granting + state.operations > 0;
}

/**
 * Holds every calendar-consent control for the account from now until the
 * returned release is called: a disconnect, from its confirmation to its last
 * step, so no other screen can start a write it would overtake (Codex M6B-R8-003).
 */
export function beginCalendarConsentOperation(client: QueryClient, uid: string): () => void {
  const state = consentStateOf(client, uid);
  state.operations += 1;
  consentChanged();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.operations = Math.max(0, state.operations - 1);
    consentChanged();
  };
}



/** `calendarConsentWritePending`, for a render: every screen sees the same answer. */
export function useCalendarConsentWritePending(): boolean {
  const client = useQueryClient();
  const uid = useUid();
  return useSyncExternalStore(
    (listener) => {
      consentListeners.add(listener);
      return () => { consentListeners.delete(listener); };
    },
    () => uid !== 'signed-out' && calendarConsentWritePending(client, uid),
  );
}

/** Both projections of the calendar consent, kept equal as the server keeps them (Codex M6B-R11-002). */
function withCalendarConsent(response: TrustResponse, granted: boolean): TrustResponse {
  return {
    ...response,
    trust: { ...response.trust, calendarConsent: granted },
    whatKnows: { ...response.whatKnows, calendarConnected: granted },
  };
}

async function readTrustFor(client: QueryClient, uid: string): Promise<TrustResponse> {
  trustSequence += 1;
  const startedAt = trustSequence;
  const response = await getTrust();
  const state = consentStateOf(client, uid);
  if (state.revoking > 0 || state.confirmedOffAt >= startedAt) return withCalendarConsent(response, false);
  return response;
}

export function useTrust() {
  const client = useQueryClient();
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.trust(uid),
    queryFn: () => readTrustFor(client, uid),
    enabled: uid !== 'signed-out',
  });
}

export function useFeedbackHistory() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.feedbackHistory(uid),
    queryFn: () => getFeedbackHistory(),
    enabled: uid !== 'signed-out',
  });
}

/**
 * This account's history, a page at a time (UC-3.15, #201).
 *
 * The cursor is the server's own and is only ever echoed. `initialPageParam`
 * is null — "start at the beginning" — and a page whose `nextCursor` is null
 * ends the list, which is what stops the infinite scroll rather than a count
 * the client keeps.
 */
export function useActivity() {
  const uid = useUid();
  return useInfiniteQuery({
    queryKey: queryKeys.activity(uid),
    queryFn: ({ pageParam }) => listActivity({ cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor,
    enabled: uid !== 'signed-out',
  });
}

/**
 * The week's summary. `weekStart` omitted means "the week the server says it
 * is", which is the only answer two devices in two timezones can agree on.
 */
export function useWeeklySummary(weekStart?: string) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.activitySummary(uid, weekStart ?? 'current'),
    queryFn: () => getWeeklySummary(weekStart),
    enabled: uid !== 'signed-out',
  });
}

/**
 * What this account has agreed to.
 *
 * The trust centre and onboarding read the recommendation and personalization
 * answers from this. (AI processing is in it too, and always reads granted:
 * it can no longer be declined, owner decision 2026-09-30.) It is a query
 * rather than context so that a revocation made elsewhere arrives on the next
 * refetch; `staleTime` is the layer's default, and the answer is cheap.
 */
export function useConsents(options: { enabled?: boolean } = {}) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.consents(uid),
    queryFn: () => getConsents(),
    enabled: uid !== 'signed-out' && options.enabled !== false,
    // Never from a cache. Somebody who revoked on another device has to see it
    // revoked here on the next look, and a toggle rendered from a stale answer
    // is a toggle that lies about what the server will actually do — which is
    // also why UC-2.R1 (#171)'s consent screen renders straight off this.
    staleTime: 0,
  });
}

export function useCapture() {
  const timezone = useTimeZone();
  return useMutation({
    // The app's language at the moment of sending (owner request 2026-09-30):
    // the model titles what it proposes in it.
    mutationFn: (text: string) => proposeCapture({ text, timezone, locale: apiLocale() }),
  });
}

/**
 * One message to the capture chat «احكيها» (owner decision 2026-09-30).
 *
 * `retry: false` explicitly, beside the client-wide default: a message is the
 * person's words, and a replay would put them in the conversation twice.
 */
export function useCaptureChat() {
  const timezone = useTimeZone();
  return useMutation({
    retry: false,
    mutationFn: (input: CaptureChatInput) => chatCapture({ ...input, timezone, locale: apiLocale() }),
  });
}

/**
 * «حضّرني» (CL5a): notes about one busy block, read into a capture proposal.
 *
 * `retry: false`, as the share analyze has it: each attempt spends one of the
 * day's preps, and the person is on the sheet to press it again.
 */
export function usePrepareMeeting() {
  const timezone = useTimeZone();
  return useMutation({
    retry: false,
    mutationFn: (input: { notes: string; startAt: string; endAt: string | null; commitmentId?: string }) => prepareMeeting({ ...input, timezone, locale: apiLocale() }),
  });
}

/**
 * Analyze what another app handed us (UC-3.0, #183).
 *
 * The one mutation in this file that uploads. It is the same shape as
 * `useCapture` on purpose: what comes back is the ordinary capture proposal
 * plus an envelope of counts, so the review, clarify, edit and confirm hooks
 * below read it unchanged and share needed none of its own.
 *
 * `retry: false` is spelled out rather than inherited. An upload that may or
 * may not have arrived is the request #157 forbids replaying, and here a replay
 * also costs the user a second slice of their thirty-a-day and a second upload
 * on their data plan. `apiUpload` still refreshes once on a 401, which is a
 * request the server explicitly told us it did not process.
 */
export function useProposeFromShare() {
  const timezone = useTimeZone();
  return useMutation({
    retry: false,
    mutationFn: (input: {
      text?: string | undefined;
      files?: readonly UploadFile[];
      sourceHint?: 'whatsapp' | 'email' | 'unknown';
      signal?: AbortSignal;
    }) => proposeFromShare({ ...input, timezone, locale: apiLocale() }),
  });
}

/**
 * Answers one clarification (UC-2.5, #165).
 *
 * Not retried, like the confirm: an answer is a decision about a commitment,
 * and replaying one the user is no longer looking at is the failure #157 names.
 */
export function useClarifyCapture() {
  const timezone = useTimeZone();
  return useMutation({
    mutationFn: (input: { proposalId: string; itemId: string; questionId: string; optionId?: string; freeText?: string; revision?: number }) =>
      clarifyCapture({ ...input, timezone }),
  });
}

type ConfirmInput = {
  proposalId: string;
  itemIds: string[];
  edits?: { itemId: string; title?: string; resolvedTime?: string | null; priority?: 'high' | 'normal' | 'low' }[];
  /** The items kept as a weekly block («كل أسبوع»); see `confirmCapture`. */
  weeklyBlockItemIds?: string[];
  /**
   * The items whose goal link the person kept; see `confirmCapture`. Part of
   * the intent since M3b (R6-001): the server stores the kept links with the
   * key and refuses the same key with another choice (`key_reused`), so a
   * changed link choice after a timed-out press needs its own key.
   */
  goalLinkItemIds?: string[];
  /** The proposal revision confirmed (M2b). Part of the intent: another revision is another request. */
  revision?: number;
  /** The other families saved by the same confirm (M3b), each part of the intent (R3-002). */
  selectedHabitItemIds?: string[];
  selectedGoalItemIds?: string[];
  selectedSeedItemIds?: string[];
};

/**
 * What one confirm *means*: the proposal, the selection and the edits, in an
 * order that does not depend on how the screen collected them.
 */
export function confirmIntent(input: ConfirmInput): string {
  const edits = [...(input.edits ?? [])]
    .sort((a, b) => a.itemId.localeCompare(b.itemId))
    .map(edit => [edit.itemId, edit.title ?? null, edit.resolvedTime === undefined ? '∅' : edit.resolvedTime, edit.priority ?? null]);
  // Weekly-or-once is part of what the confirm means: switching an item from
  // «كل أسبوع» to «مرة وحدة بس» after a timed-out press is a different request,
  // and must not be answered with the first one's stored result. Appended only
  // when present, so a confirm without it keeps the key it always had.
  const weekly = [...(input.weeklyBlockItemIds ?? [])].sort();
  const base = weekly.length > 0
    ? [input.proposalId, [...input.itemIds].sort(), edits, weekly]
    : [input.proposalId, [...input.itemIds].sort(), edits];
  // The revision too (M2b), appended only when present so an older intent keeps its key.
  const withRevision = input.revision !== undefined ? [...base, { revision: input.revision }] : base;
  // M3b: the other families and the kept goal links, appended only when one is
  // present — a commitment-only confirm with no link keeps the key it always had.
  const sorted = (ids?: string[]) => [...(ids ?? [])].sort();
  const more = {
    habits: sorted(input.selectedHabitItemIds), goals: sorted(input.selectedGoalItemIds),
    seeds: sorted(input.selectedSeedItemIds), goalLinks: sorted(input.goalLinkItemIds),
  };
  const anyMore = more.habits.length + more.goals.length + more.seeds.length + more.goalLinks.length > 0;
  return JSON.stringify(anyMore ? [...withRevision, more] : withRevision);
}

/**
 * What a capture confirm changed, invalidated by family (M3b, R3-005): back on
 * the page the chat was opened from, the new habit, goal or thought is there.
 * Shared by a confirm's success and by a recovered confirm (R4-001).
 */
export function invalidateAfterCapture(client: QueryClient, uid: string, confirmation: CaptureConfirmation): void {
  invalidateCommitments(client, uid);
  // A confirm that kept a weekly block changed the blocks and their busy time.
  if ((confirmation.weeklyBlocks?.length ?? 0) > 0) invalidateWeeklyBlocks(client, uid);
  // A kept goal link changed that goal's progress (audit 2026-10-03 #6).
  if ((confirmation.goalLinks?.length ?? 0) > 0) void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution'] });
  if ((confirmation.habitsPersisted?.length ?? 0) > 0) {
    void client.invalidateQueries({ queryKey: queryKeys.habits(uid) });
    void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
    void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution'] });
  }
  if ((confirmation.goalsPersisted?.length ?? 0) > 0) {
    // A kept goal is a memory record.
    settleMemoryWrite(client, uid);
    void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution'] });
    void client.invalidateQueries({ queryKey: ['user', uid, 'goalPlan'] });
  }
  if ((confirmation.seedsPersisted?.length ?? 0) > 0) void client.invalidateQueries({ queryKey: queryKeys.seeds(uid) });
}

/**
 * The confirm.
 *
 * The idempotency key is minted from `expo-crypto` once per *intent*, not per
 * press. A confirm the server committed but whose answer never arrived (a
 * client timeout) is pressed again by the person; a new key made that second
 * press a different request, and the server — which had already recorded the
 * first — refused it, so a save that worked was reported as failed. The same
 * proposal, selection and edits reuse the key and get the first result back;
 * a changed selection or edit is a new intent and gets a new key (#164).
 *
 * It is still never retried automatically and never queued: see
 * `queryClient.ts` for why. The key only makes the person's own retry safe.
 */
export function useConfirmCapture() {
  const client = useQueryClient();
  const uid = useUid();
  const keys = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: (input: ConfirmInput) => {
      const intent = confirmIntent(input);
      let idempotencyKey = keys.current.get(intent);
      if (!idempotencyKey) {
        idempotencyKey = Crypto.randomUUID();
        keys.current.set(intent, idempotencyKey);
      }
      return confirmCapture({ ...input, idempotencyKey });
    },
    onSuccess: (confirmation) => invalidateAfterCapture(client, uid, confirmation),
  });
}

/**
 * Edits one commitment, when this build is allowed to (UC-2.R3, #173).
 *
 * The flag is consulted **here**, inside the mutation, rather than on the
 * screen. `DetailsScreen` also hides the Edit control when it is off, but a
 * hidden button is a fact about one screen; this is the single place every
 * PATCH this app can make is built, so "no PATCH is ever sent" is a claim the
 * code can actually keep however the mutation is reached.
 *
 * It fails as a `feature_disabled` 403 would. That is a state `QueryBoundary`
 * and `userFacingMessage` already have words and a screen for, and inventing a
 * second vocabulary for the same situation is how two disabled features start
 * telling the user two different stories.
 */
export function usePatchCommitment() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    // `patch` is spread from `buildTimePatch`, so a plain move carries only
    // `dueDate` and the server keeps the reminder lead the user set. The
    // validator makes the write conditional (#148).
    mutationFn: async (input: { id: string; patch: CommitmentPatch }) => {
      // Before the request is built, not after: nothing leaves the device.
      if (!safeCommitmentPatchEnabled()) {
        throw new ForbiddenError('commitment editing is off in this build', 'feature_disabled');
      }
      const result = await patchCommitment(input.id, input.patch, validatorFor(input.id));
      rememberValidator(input.id, result.etag);
      return result.data;
    },
    onSuccess: (_result, input) => invalidateCommitments(client, uid, input.id),
    onError: (error, input) => adoptNewerCommitment(client, uid, input.id, error),
  });
}

/**
 * What to do when the server says another device moved first (#148).
 *
 * On `stale_commitment` the newer commitment arrives in the error, so it is
 * written straight into the cache: the user sees the current version
 * immediately rather than a spinner followed by a surprise. On
 * `invalid_transition` there is no payload, so the item is refetched.
 *
 * Nothing is resubmitted either way. Replaying an edit against a state the
 * user has not seen is how one device silently undoes another.
 */
function adoptNewerCommitment(client: QueryClient, uid: string, id: string, error: unknown): void {
  if (error instanceof StaleCommitmentError) {
    client.setQueryData(queryKeys.commitment(uid, id), error.current);
    // The validator is gone: the next attempt must read a fresh one rather
    // than retry with the one the server just rejected.
    validators.delete(id);
  }
  if (error instanceof StaleCommitmentError || error instanceof InvalidTransitionError) {
    invalidateCommitments(client, uid, id);
  }
}

export function useCommitmentAction() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: async (input: { id: string; action: CommitmentAction; postponedUntil?: string; slotToken?: string }) => {
      const result = await actOnCommitment(input.id, input.action, {
        ...(input.postponedUntil ? { postponedUntil: input.postponedUntil } : {}),
        // Sent only as the account the tap began in (M4B-A-R2-012, R3-001):
        // a postpone decided after a probe must not land on another account.
        ...(input.slotToken ? { slotToken: input.slotToken } : {}),
        ...(uid !== 'signed-out' ? { asUid: uid } : {}),
        ...(validatorFor(input.id) ? { ifMatch: validatorFor(input.id) as string } : {}),
      });
      rememberValidator(input.id, result.etag);
      return result.data;
    },
    onSuccess: (_result, input) => invalidateCommitments(client, uid, input.id),
    onError: (error, input) => adoptNewerCommitment(client, uid, input.id, error),
  });
}

/**
 * «تمّت» while its «رجّعها» window is open (CX3.1): the lists show the item
 * finished at once, from the cache only. Nothing is sent from here; the
 * completion itself is sent when the window closes. `restore` reads the lists
 * again, which is what the server still holds after an undo.
 */
export function useLocalCompletion() {
  const client = useQueryClient();
  const uid = useUid();
  const change = (id: string, fields: Record<string, unknown>) => {
    client.setQueriesData({ queryKey: ['user', uid, 'commitments'] }, (data: unknown) => {
      if (!data || typeof data !== 'object' || !Array.isArray((data as { items?: unknown }).items)) return data;
      const list = data as { items: { id?: unknown }[] };
      return { ...list, items: list.items.map((item) => (item && item.id === id ? { ...item, ...fields } : item)) };
    });
  };
  return {
    mark: (id: string, now: Date = new Date()) => change(id, { status: 'completed', completedAt: now.toISOString() }),
    // The same window for a drop and a postpone (QA v3 V3-F12-01, V3-F11-02).
    markDropped: (id: string, now: Date = new Date()) => change(id, { status: 'dropped', droppedAt: now.toISOString() }),
    markPostponed: (id: string, until: string) => change(id, { currentAckState: 'postponed', postponedUntil: until }),
    restore: (id: string) => invalidateCommitments(client, uid, id),
  };
}

export function useDeleteCommitment() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (id: string) => deleteCommitment(id, validatorFor(id)),
    // The lists move; the item itself is gone and now answers 404 (CA2.3).
    // Its query is marked stale but not refetched: refetching it while the
    // Details screen is still on its way out flashed «gone» over it.
    onSuccess: (_result, id) => {
      invalidateCommitments(client, uid);
      void client.invalidateQueries({ queryKey: queryKeys.commitment(uid, id), refetchType: 'none' });
    },
    onError: (error, id) => adoptNewerCommitment(client, uid, id, error),
  });
}

/**
 * Records a decision on the next step.
 *
 * A 409 means the proposal went stale — the commitments moved under it — and
 * the only correct response is to show the user the current one rather than
 * silently apply their tap to something else. The refetch happens on error as
 * well as success for exactly that reason.
 */
export function useNextStepDecision() {
  const client = useQueryClient();
  const uid = useUid();
  const locale = apiLocale();
  return useMutation({
    mutationFn: (input: {
      decision: NextStepDecisionKind;
      proposal: NextStepRecommendation;
      editedTitle?: string;
      deferUntil?: string;
    }) =>
      recordNextStepDecision({
        locale,
        decision: input.decision,
        proposal: input.proposal,
        idempotencyKey: Crypto.randomUUID(),
        ...(input.editedTitle ? { editedTitle: input.editedTitle } : {}),
        ...(input.deferUntil ? { deferUntil: input.deferUntil } : {}),
      }),
    /**
     * `done` and `edit` change the commitment itself (UC-2.9, #170), so the
     * lists showing it are stale too. Before those decisions had effects only
     * the proposal needed refreshing; now a completed item would keep sitting
     * on Today until something else happened to invalidate it.
     */
    /**
     * A step put off (QA v3 V3-F11-04). The server hides the suggestion until
     * then, but Today's fallback card — the list's own top item — knew nothing
     * of it and drew the same item as «خطوتك التالية» minutes later. Kept here,
     * in memory and per account, for `composeToday`. Not a preparation: that
     * defers the preparation, never the event (review of audit #2).
     */
    onSuccess: (_result, input) => {
      const id = input.proposal.primaryStep?.commitmentId;
      if (input.decision !== 'defer' || !input.deferUntil || !id || input.proposal.primaryStep?.purpose === 'prepare') return;
      recordDeferredNextStep(client, uid, id, input.deferUntil);
    },
    onSettled: (_result, _error, input) => {
      if (input.decision === 'done' || input.decision === 'edit') {
        const id = input.proposal.primaryStep?.commitmentId;
        // This route moves the commitment's updatedAt and answers with no
        // validator, so the one held from an earlier read is known stale
        // (review of #904): the reopen offered after a done would be refused
        // with it. Gone, the next write is unconditional, as a first write
        // is (`preconditions.ts`), and the next read remembers a fresh one.
        if (id) validators.delete(id);
        invalidateCommitments(client, uid, id);
      } else {
        void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
      }
    },
  });
}

/**
 * The small step to show for the recommended commitment (owner decision
 * 2026-12-10), or null when there is none.
 *
 * What the next-step read says wins. When it says nothing (`undefined`: none
 * was written yet) it is asked for, once: a query rather than an effect, so
 * two mounts share one request, it belongs to the account, and it goes with
 * the cache on an account change. `staleTime: Infinity` and no retry — a
 * refusal or a failure leaves the card as it was, and is not asked again and
 * again while the person looks at it.
 */
export function useSmallStep(
  step: { commitmentId: string; title: string; smallStep?: SmallStep | null | undefined },
  eligible: boolean,
): { step: SmallStep | null; asking: boolean } {
  const client = useQueryClient();
  const uid = useUid();
  const locale = apiLocale();
  const unknown = step.smallStep === undefined;
  const asked = useQuery({
    queryKey: queryKeys.smallStep(uid, locale, step.commitmentId, step.title),
    queryFn: () => requestSmallStep({ commitmentId: step.commitmentId, action: 'ensure', locale }).catch((error: unknown) => {
      rereadMovedNextStep(client, uid, error);
      throw error;
    }),
    enabled: uid !== 'signed-out' && eligible && unknown,
    staleTime: Infinity,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  if (!eligible) return { step: null, asking: false };
  if (!unknown) return { step: step.smallStep ?? null, asking: false };
  return { step: asked.data?.smallStep ?? null, asking: asked.isFetching };
}

/** A 409 (the commitment or its step moved) or a 403 (suggestions went off): the card is read again. */
function rereadMovedNextStep(client: QueryClient, uid: string, error: unknown): void {
  if (!(error instanceof ConflictError) && !(error instanceof ForbiddenError)) return;
  void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
}

/**
 * «تمّت الخطوة» and «خطوة أصغر» on the small step. Never the commitment itself.
 *
 * What comes back is put where `useSmallStep` reads it, so no second read is
 * needed and the card moves once. `smaller` with nothing back keeps the step
 * on screen (`unavailable`); `done` with nothing back clears it. A 409 means
 * the step moved under the tap: what was held is dropped and read again.
 */
export function useSmallStepAction() {
  const client = useQueryClient();
  const uid = useUid();
  const locale = apiLocale();
  return useMutation({
    retry: false,
    mutationFn: (input: { commitmentId: string; action: 'smaller' | 'done'; stepId: string }) =>
      requestSmallStep({ ...input, locale }),
    onSuccess: async (result, input) => {
      if (input.action === 'smaller' && result.smallStep === null && result.reason !== 'not_eligible') return;
      // A read already on its way was answered before this one: landing after,
      // it would put the finished step back.
      // By prefix, not by this render's locale: the stored language can arrive
      // between the draw and the press.
      const reads = { queryKey: ['user', uid, 'nextStep'] };
      await client.cancelQueries(reads);
      client.setQueriesData<Awaited<ReturnType<typeof getNextStep>>>(reads, (held) => {
        const primary = held?.recommendation.primaryStep;
        if (!held || !primary || primary.commitmentId !== input.commitmentId) return held;
        return { ...held, recommendation: { ...held.recommendation, primaryStep: { ...primary, smallStep: result.smallStep } } };
      });
      client.setQueriesData<SmallStepResponse>(
        { queryKey: ['user', uid, 'smallStep', input.commitmentId] },
        (held) => (held ? { ...held, smallStep: result.smallStep } : held),
      );
    },
    onError: (error, input) => {
      if (error instanceof ConflictError) client.removeQueries({ queryKey: ['user', uid, 'smallStep', input.commitmentId] });
      rereadMovedNextStep(client, uid, error);
    },
  });
}

/**
 * Kept while the account is (review of #874): with the default gcTime the
 * record went five minutes after Today unmounted — another tab — and the
 * fallback card brought the item back while the server still hid it. It is
 * still memory only, and `ApiProvider` clears it with the rest of the cache
 * on an account change.
 */
const DEFERRED_KEEP = { gcTime: Infinity, staleTime: Infinity } as const;

/** Remembers a step put off until `until`, for this account (V3-F11-04). */
export function recordDeferredNextStep(client: QueryClient, uid: string, commitmentId: string, until: string): void {
  const key = queryKeys.nextStepDeferred(uid);
  // Built with its own gcTime before the write: a query `setQueryData` builds
  // takes the 5-minute default, whatever the hook that reads it later says.
  // Not `setQueryDefaults`: `clear()` on an account change leaves defaults
  // behind, one per account (review 2 of #874); the query itself goes.
  client.getQueryCache().build(client, { queryKey: key, ...DEFERRED_KEEP });
  client.setQueryData<Record<string, string>>(key, (held) => ({ ...held, [commitmentId]: until }));
}

/**
 * The steps put off with «مش هلّق», commitment id → until (V3-F11-04). Never
 * fetched: only `useNextStepDecision` writes it, and it goes with the cache on
 * an account change.
 */
export function useDeferredNextSteps(): ReadonlyMap<string, string> {
  const client = useQueryClient();
  const uid = useUid();
  const key = queryKeys.nextStepDeferred(uid);
  const query = useQuery({
    queryKey: key,
    queryFn: () => client.getQueryData<Record<string, string>>(key) ?? {},
    initialData: {} as Record<string, string>,
    ...DEFERRED_KEEP,
  });
  return useMemo(() => new Map(Object.entries(query.data)), [query.data]);
}

/**
 * Today's plan (UC-3.10b, #195).
 *
 * `null` is data, not an absence: the route answers 404 when no plan was built
 * for that date, `getPlan` turns that into null, and the screen says "no plan
 * for today" instead of an error. So a `data === null` is a settled query, and
 * `data === undefined` is one that has not answered — which is what tells the
 * offline states apart.
 *
 * Nothing about it is persisted. `queryClient.ts` installs no persister and
 * `privacy.test.ts` asserts no module under `src/api` can import device
 * storage, so a plan lives exactly as long as the process does.
 */
/* ── M5b-2a: the plan's memory basis, decided at read time ────────── */

/**
 * Which remembered thing a plan was arranged around (`memoryBasis`) is hidden
 * the moment a correction to it begins, and stays hidden until a plan answer
 * that began after the correction succeeded is on screen (PLAN-M5b-2a R2,
 * M5B2A-020…026). Nothing in the cache is edited: every plan answer is
 * numbered when its request starts, and the rule is applied when a plan is
 * read for display. So no writer can bring a hidden line back — not a read
 * already on its way, not an action's answer, not a week day saved for a date
 * never shown — and a correction that fails gives the line back at once.
 */
let planSequence = 0;
/** The request-start number of each plan answer, by the answer object itself. */
const planStarts = new WeakMap<object, number>();

function nextPlanSequence(): number {
  planSequence += 1;
  return planSequence;
}

function stampPlan<T>(plan: T, startedAt: number): T {
  if (plan && typeof plan === 'object') planStarts.set(plan as object, startedAt);
  return plan;
}

/**
 * `keepPreviousData`, but never across accounts (M5B2A-R22-003): on a direct
 * A→B switch the screen stays mounted, and the new key would otherwise draw
 * A's rows under B until the cache reset runs. Keys are `['user', uid, …]`.
 */
function keepSameAccountData(uid: string) {
  return <T,>(previous: T | undefined, previousQuery?: { queryKey: readonly unknown[] }) => (
    previousQuery?.queryKey[1] === uid ? keepPreviousData(previous) : undefined
  );
}

/**
 * Binds a request to the account that made it (M5B2A-R8-001): an account
 * switch between the tap and the token never sends A's write under B's token.
 */
function asAccount(uid: string): { asUid?: string } {
  return uid === 'signed-out' ? {} : { asUid: uid };
}

/** The request-start numbers of plan requests still on their way, per client and account (M5B2A-R2-003). */
const plansInFlightByClient = new WeakMap<QueryClient, Map<string, Set<number>>>();

/**
 * Numbers a plan request and counts it as on its way; the returned `end` takes
 * it off again. `end` works on the set it was given, never a new one, and drops
 * an emptied account entry, so a request that settles after an account reset
 * leaves nothing of the old account behind (M5B2A-R3-004).
 */
function beginPlanRequest(client: QueryClient, uid: string): { startedAt: number; end: () => void } {
  const startedAt = nextPlanSequence();
  let byUid = plansInFlightByClient.get(client);
  if (!byUid) {
    byUid = new Map();
    plansInFlightByClient.set(client, byUid);
  }
  let set = byUid.get(uid);
  if (!set) {
    set = new Set();
    byUid.set(uid, set);
  }
  const owner = byUid;
  const mine = set;
  mine.add(startedAt);
  return {
    startedAt,
    end: () => {
      mine.delete(startedAt);
      if (mine.size === 0 && owner.get(uid) === mine) owner.delete(uid);
    },
  };
}

/** One correction: the memory it touches (or every one), and when it succeeded. */
interface BasisCorrection {
  readonly token: number;
  readonly target: string;
  succeededAt: number | null;
}
const basisCorrections = new WeakMap<QueryClient, Map<string, BasisCorrection[]>>();
const basisListeners = new Set<() => void>();
let basisVersion = 0;

/** The corrections held for `uid`, without creating an entry. */
function peekCorrections(client: QueryClient, uid: string): BasisCorrection[] | undefined {
  return basisCorrections.get(client)?.get(uid);
}

/** Clients whose cache already tells pruning when a plan answer leaves it. */
const prunedOnRemoval = new WeakSet<QueryClient>();

/**
 * A plan answer garbage-collected out of the cache may have been the last one
 * holding a succeeded correction (M5B2A-R4-004), so its removal prunes too.
 */
function pruneOnPlanRemoval(client: QueryClient): void {
  if (prunedOnRemoval.has(client)) return;
  prunedOnRemoval.add(client);
  client.getQueryCache().subscribe((event) => {
    const key = event.query.queryKey;
    if (event.type === 'removed' && key[0] === 'user' && key[2] === 'plan' && key.length === 4 && typeof key[1] === 'string') {
      pruneCorrections(client, key[1]);
    }
  });
}

function correctionsOf(client: QueryClient, uid: string): BasisCorrection[] {
  pruneOnPlanRemoval(client);
  let byUid = basisCorrections.get(client);
  if (!byUid) {
    byUid = new Map();
    basisCorrections.set(client, byUid);
  }
  let list = byUid.get(uid);
  if (!list) {
    list = [];
    byUid.set(uid, list);
  }
  return list;
}

function addCorrection(client: QueryClient, uid: string, target: string): BasisCorrection {
  const correction: BasisCorrection = { token: nextPlanSequence(), target, succeededAt: null };
  correctionsOf(client, uid).push(correction);
  basisChanged();
  return correction;
}

/** Takes back a correction that failed; after an account reset there is nothing to take back from. */
function dropCorrection(client: QueryClient, uid: string, correction: BasisCorrection): void {
  const list = peekCorrections(client, uid);
  const index = list ? list.indexOf(correction) : -1;
  if (!list || index < 0) return;
  list.splice(index, 1);
  if (list.length === 0) basisCorrections.get(client)?.delete(uid);
  basisChanged();
}

/**
 * Whether a failed write certainly changed nothing: the server refused the
 * request itself — what was sent, who sent it, or how much — before touching
 * any record. Everything else settles like a success (M5B2A-R6-001): a lost
 * answer, a timeout, a 5xx or an unreadable 200 may have committed first, and
 * a 404 or 409 says the record changed under the write (M5B2A-R7-002), so the
 * cached basis may name a memory that is gone.
 */
export function writeRefused(error: unknown): boolean {
  return error instanceof ValidationError
    || error instanceof UnauthorizedError
    || error instanceof RecentLoginRequiredError
    || error instanceof ForbiddenError
    || error instanceof InputTooLargeError
    || error instanceof QuotaExceededError
    || error instanceof AccountChangedError;
}

/**
 * Settles a correction once its write has an answer. Refused: nothing changed,
 * and the cached line is valid again with no refetch (M5B2A-021). Succeeded,
 * or unknown: from here only a plan answer that began after this shows the
 * basis, and every plan is read again; the correction is pruned once the
 * refetches it started are counted as on their way (R4-004).
 */
function settleCorrection(client: QueryClient, uid: string, correction: BasisCorrection, error: unknown): void {
  if (error !== null && writeRefused(error)) {
    dropCorrection(client, uid, correction);
    return;
  }
  correction.succeededAt = nextPlanSequence();
  recordCorrected(client, uid, correction.target, correction.succeededAt);
  basisChanged();
  void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
  setTimeout(() => pruneCorrections(client, uid), 0);
}

function basisChanged(): void {
  basisVersion += 1;
  for (const listener of basisListeners) listener();
}

/**
 * Forgets every correction this client holds. Called with `queryClient.clear()`
 * on an account change: the corrections are the previous account's memory ids,
 * and a paused one that never settles would otherwise hide a basis for good
 * (M5B2A-REV-002).
 */
export function resetBasisCorrections(client: QueryClient): void {
  basisCorrections.delete(client);
  correctedByClient.delete(client);
  // …and the previous account's plan requests: one still on its way ends on
  // the set it began in (M5B2A-R3-004).
  plansInFlightByClient.delete(client);
  basisChanged();
}

/**
 * Drops each succeeded correction that no cached plan answer, and no plan
 * request still on its way, began before: it can no longer hide anything
 * (M5B2A-REV-006). Pending corrections always stay.
 */
function pruneCorrections(client: QueryClient, uid: string): void {
  // Never creates: after a reset, an old request's cleanup finds nothing.
  const list = peekCorrections(client, uid);
  if (!list || list.length === 0) return;
  const starts: number[] = Array.from(plansInFlightByClient.get(client)?.get(uid) ?? []);
  // Daily plan answers only: the week and saved-week answers are never
  // stamped, and would hold every correction forever (M5B2A-R5-003).
  for (const query of client.getQueryCache().findAll({ queryKey: ['user', uid, 'plan'] })) {
    const day = query.queryKey[3];
    if (query.queryKey.length !== 4 || day === 'week' || day === 'savedWeek') continue;
    const data = query.state.data;
    if (data && typeof data === 'object') starts.push(planStarts.get(data as object) ?? 0);
  }
  const oldest = starts.length > 0 ? Math.min(...starts) : Number.POSITIVE_INFINITY;
  const kept = list.filter((correction) => correction.succeededAt === null || oldest < correction.succeededAt);
  if (kept.length === list.length) return;
  list.splice(0, list.length, ...kept);
  if (kept.length === 0) basisCorrections.get(client)?.delete(uid);
  basisChanged();
}

/**
 * When each memory (or `all`) was last corrected, per client and account
 * (M5b-2b-1, R3). Corrections are pruned once no cached *plan* began before
 * them; a suggestion read is not a plan, so its basis line asks this instead:
 * a line read before a correction succeeded stays hidden.
 */
const correctedByClient = new WeakMap<QueryClient, Map<string, Map<string, number>>>();

function recordCorrected(client: QueryClient, uid: string, target: string, at: number): void {
  let byUid = correctedByClient.get(client);
  if (!byUid) {
    byUid = new Map();
    correctedByClient.set(client, byUid);
  }
  let byTarget = byUid.get(uid);
  if (!byTarget) {
    byTarget = new Map();
    byUid.set(uid, byTarget);
  }
  byTarget.set(target, at);
}

/**
 * A number for a suggestion read, taken when it starts, on the same clock as
 * the corrections (M5b-2b-1): `useSuggestionBasisHidden` compares it with them.
 */
export function beginBasisRead(): number {
  return nextPlanSequence();
}

/** Whether a basis line naming `memoryId`, read at `readStartedAt`, must stay hidden. */
function suggestionBasisHidden(client: QueryClient, uid: string, memoryId: string, readStartedAt: number): boolean {
  const pending = (peekCorrections(client, uid) ?? []).some((correction) => (correction.target === 'all' || correction.target === memoryId)
    && (correction.succeededAt === null || readStartedAt < correction.succeededAt));
  if (pending) return true;
  const corrected = correctedByClient.get(client)?.get(uid);
  if (!corrected) return false;
  return readStartedAt < (corrected.get(memoryId) ?? 0) || readStartedAt < (corrected.get('all') ?? 0);
}

/**
 * M5b-2a's correction overlay, for a suggestion's basis line (M5b-2b-1, R3):
 * hidden from the moment a correction of that memory (or of every memory) is
 * called, and for any read that began before it succeeded. Re-rendered on
 * every correction change, as `usePlan`'s basis is.
 */
export function useSuggestionBasisHidden(): (memoryId: string, readStartedAt: number) => boolean {
  const client = useQueryClient();
  const uid = useUid();
  const version = useBasisVersion();
  return useCallback(
    (memoryId: string, readStartedAt: number) => suggestionBasisHidden(client, uid, memoryId, readStartedAt),
    // The rule depends on the corrections, which live outside React.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, uid, version],
  );
}

/**
 * The memory revision (M5b-2b-1, R6-002): a tiny account-scoped counter,
 * bumped after every memory write that succeeded or may have, so every
 * mounted holder of intelligence suggestions reads its inbox again.
 */
const memoryRevisions = new Map<string, number>();
const revisionListeners = new Set<() => void>();

export function bumpMemoryRevision(uid: string): void {
  if (uid === 'signed-out' || uid === '') return;
  memoryRevisions.set(uid, (memoryRevisions.get(uid) ?? 0) + 1);
  for (const listener of revisionListeners) listener();
}

/**
 * Every app operation that can create, supersede or delete memory settles
 * through here (M5b-2b-1, APP-REV-005): the memory list is read again and the
 * revision bumped, so every holder of intelligence suggestions rereads. On a
 * success, and on any failure that does not prove the server refused the
 * write before touching a record (`writeRefused`): a timeout or a 5xx may
 * have committed first.
 */
export function settleMemoryWrite(client: QueryClient, uid: string, error: unknown = null): void {
  if (error !== null && writeRefused(error)) return;
  void client.invalidateQueries({ queryKey: queryKeys.memory(uid) });
  bumpMemoryRevision(uid);
}

/** The revision now, outside a render. */
export function memoryRevisionOf(uid: string): number {
  return memoryRevisions.get(uid) ?? 0;
}

export function useMemoryRevision(uid: string): number {
  return useSyncExternalStore(
    (listener) => {
      revisionListeners.add(listener);
      return () => { revisionListeners.delete(listener); };
    },
    () => memoryRevisions.get(uid) ?? 0,
  );
}

/** For tests: how many corrections this client holds for `uid`. */
export function basisCorrectionCountForTests(client: QueryClient, uid: string): number {
  return peekCorrections(client, uid)?.length ?? 0;
}

/** For tests: whether this client holds any per-account basis state for `uid`. */
export function basisStateHeldForTests(client: QueryClient, uid: string): boolean {
  return basisCorrections.get(client)?.has(uid) === true || plansInFlightByClient.get(client)?.has(uid) === true;
}

/** Whether `plan`'s memory basis may be shown now. */
function basisVisible(client: QueryClient, uid: string, plan: DailyPlan): boolean {
  const basis = plan.memoryBasis;
  if (!basis) return true;
  const startedAt = planStarts.get(plan) ?? 0;
  return !(peekCorrections(client, uid) ?? []).some((correction) => (correction.target === 'all' || correction.target === basis.memoryId)
    && (correction.succeededAt === null || startedAt < correction.succeededAt));
}

function withVisibleBasis(client: QueryClient, uid: string, plan: DailyPlan | null | undefined): DailyPlan | null | undefined {
  if (!plan || basisVisible(client, uid, plan)) return plan;
  return { ...plan, memoryBasis: null };
}

function useBasisVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      basisListeners.add(listener);
      return () => { basisListeners.delete(listener); };
    },
    () => basisVersion,
  );
}

export function usePlan(date: string) {
  const client = useQueryClient();
  const uid = useUid();
  const version = useBasisVersion();
  const select = useCallback(
    (plan: DailyPlan | null) => withVisibleBasis(client, uid, plan) ?? null,
    // The rule depends on the corrections, which live outside the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, uid, version],
  );
  return useQuery({
    queryKey: queryKeys.plan(uid, date),
    queryFn: async () => {
      const request = beginPlanRequest(client, uid);
      try {
        return stampPlan(await getPlan(date, asAccount(uid)), request.startedAt);
      } finally {
        request.end();
        // After the cache holds this answer (cleanup only; never needed to hide).
        setTimeout(() => pruneCorrections(client, uid), 0);
      }
    },
    // A new answer is a new object, so its number is never lost to a kept,
    // structurally equal older one.
    structuralSharing: false,
    select,
    enabled: uid !== 'signed-out' && date !== '',
  });
}

/** A plan request, numbered when it starts (M5b-2a). */
async function numberedPlan<T extends { date: string }>(client: QueryClient, uid: string, request: () => Promise<T>): Promise<T> {
  const inFlight = beginPlanRequest(client, uid);
  try {
    return stampPlan(await request(), inFlight.startedAt);
  } finally {
    inFlight.end();
    // It may have been the last thing holding a succeeded correction (M5B2A-R15-003).
    setTimeout(() => pruneCorrections(client, uid), 0);
  }
}

/**
 * Everything a plan action changes.
 *
 * The answer *is* the new plan, so it is written straight into the cache rather
 * than invalidated: a refetch would put a spinner over a screen that already
 * knows the answer. The commitment lists are invalidated because an accepted or
 * regenerated plan is a thing that just happened to this account.
 */
function adoptPlan(client: QueryClient, uid: string, date: string, plan: DailyPlan): void {
  client.setQueryData(queryKeys.plan(uid, date), plan);
  pruneCorrections(client, uid);
  void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
  // The next step is derived from the same commitments the plan just moved
  // (Round 2, Phase C): accepting or editing a plan could leave the card
  // suggesting a thing the plan had just placed elsewhere.
  void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
  void client.invalidateQueries({ queryKey: queryKeys.activity(uid) });
  // An accepted plan is a day with a plan, and the first one a Moment
  // (#201) — both live in the week's summary, which is its own key.
  void client.invalidateQueries({ queryKey: ['user', uid, 'activitySummary'] });
}

/**
 * "Looks good" and "Not today".
 *
 * No optimistic update: both write a *status*, the screen renders that status,
 * and there is nothing under the user's finger that would snap back. The caller
 * guards against a second send — see `PlanScreen`, and `PlanScreen.test.tsx`,
 * which asserts two taps produce one request.
 */
export type PlanActionVariables =
  | 'accept'
  | 'dismiss'
  | { action: 'accept_proposal' | 'reject_proposal'; proposalId?: string };

export function usePlanAction(date: string) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (variables: PlanActionVariables) => numberedPlan(client, uid, () => actOnPlan(date, typeof variables === 'string' ? { action: variables } : variables, asAccount(uid))),
    onSuccess: plan => adoptPlan(client, uid, date, plan),
    // A refused offer (#611) means the offer on screen is not the one the
    // server holds: the day moved, a newer offer replaced it, or it is gone.
    // The refusal carries no plan, so the plan is re-read; left alone, the
    // screen would keep offering the same stale buttons.
    onError: error => {
      // …and so does a 409: the plan itself changed under the button — for
      // one, it was shaped by memory since withdrawn (M5B2A-R11-002).
      if (error instanceof PlanProposalRefusedError || error instanceof ConflictError || isDayOver(error)) {
        void client.invalidateQueries({ queryKey: queryKeys.plan(uid, date) });
      }
    },
  });
}

/**
 * The server refusing a plan whose day is over (CA4.7, CXA4.2): the screen
 * read it while the day was still on, so it is read again to show what the
 * server holds now.
 */
function isDayOver(error: unknown): boolean {
  return error instanceof PlanEditRefusedError && error.reason === 'day_over';
}

/**
 * Moving or removing one item, optimistically, with a real rollback.
 *
 * The plan the user was looking at is captured in `onMutate` and restored in
 * `onError`. That is the whole of the acceptance criterion "the item returns to
 * its old time": the 422 does not merely fail, it puts the screen back to the
 * state it was in before the drag.
 *
 * `cancelQueries` first, so a refetch already in flight cannot land on top of
 * the rollback with a copy of the plan from before either.
 */
export function usePlanEdit(date: string) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (edit: PlanEdit) => numberedPlan(client, uid, () => actOnPlan(date, { action: 'edit', ...edit }, asAccount(uid))),
    onMutate: async (edit: PlanEdit) => {
      const key = queryKeys.plan(uid, date);
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<DailyPlan | null>(key) ?? null;
      // The local copy keeps the answer's number (M5b-2a): it is the same plan
      // answer, edited, not a newer one.
      if (previous) client.setQueryData(key, stampPlan(applyEditLocally(previous, edit), planStarts.get(previous) ?? 0));
      return { previous };
    },
    onError: (_error, _edit, context) => {
      // `context` is undefined only if `onMutate` itself threw, in which case
      // nothing was written and there is nothing to put back.
      if (context) client.setQueryData(queryKeys.plan(uid, date), context.previous);
    },
    onSuccess: plan => adoptPlan(client, uid, date, plan),
  });
}

/**
 * "Build today's plan" (#477).
 *
 * The answer is written into the plan query, so the empty state is replaced by
 * the plan in place. Not optimistic, and not retried, for the reasons "New
 * plan" gives below; the server is idempotent, so a manual retry is safe.
 */
export function useBuildPlan(date: string) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (_: void) => numberedPlan(client, uid, () => buildPlan(date, asAccount(uid))),
    onSuccess: plan => adoptPlan(client, uid, date, plan),
  });
}

/**
 * "New plan".
 *
 * Not retried — mutations never are here — and deliberately not optimistic:
 * nobody can guess what the planner will produce, and showing the old plan
 * until the new one lands is the honest intermediate state.
 */
export function useRegeneratePlan(date: string) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (_: void) => numberedPlan(client, uid, () => regeneratePlan(date, asAccount(uid))),
    onSuccess: plan => adoptPlan(client, uid, date, plan),
    // A finished day is not rebuilt (CA4.7): read the plan again.
    onError: error => {
      if (isDayOver(error)) void client.invalidateQueries({ queryKey: queryKeys.plan(uid, date) });
    },
  });
}

/** One stable string per set of decisions, for the week's query key. */
export function weekDecisionsKey(decisions: WeekDecisions): string {
  const moves = [...decisions.moves].map(move => `${move.itemId}>${move.date}`).sort();
  const drops = [...decisions.drops].sort();
  return JSON.stringify({ moves, drops });
}

/**
 * The week's proposals under the person's decisions (CL5b).
 *
 * The previous week stays on screen while the next one is composed, so a move
 * redraws in place instead of flashing a skeleton over the whole week.
 */
export function useWeek(decisions: WeekDecisions) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.week(uid, weekDecisionsKey(decisions)),
    queryFn: ({ signal }) => proposeWeek(decisions, { ...asAccount(uid), signal }),
    enabled: uid !== 'signed-out',
    placeholderData: keepSameAccountData(uid),
  });
}

/**
 * A refused save (CL5b): the week on screen is stale. The 409 carries the
 * week as it is now, which replaces it without another call (I1); a conflict
 * without one reads the week again.
 */
export function adoptWeekConflict(client: QueryClient, uid: string, decisions: WeekDecisions, error: unknown): void {
  if (error instanceof WeekConflictError || error instanceof WeekEmptyDayError) {
    client.setQueryData(queryKeys.week(uid, weekDecisionsKey(decisions)), error.week);
    return;
  }
  if (error instanceof ConflictError) void client.invalidateQueries({ queryKey: ['user', uid, 'plan', 'week'] });
}

/** What "Save this day" sends: the day, and the steps its card showed (I1). */
export interface WeekDaySave {
  date: string;
  shown: readonly string[];
  /** The drawn card's digest when the server sent one (M5B1-014); echoed, never computed here. */
  layoutDigest?: string | undefined;
}

/**
 * "Save this day" (CL5b).
 *
 * The answer is the day's plan and the week after it: the plan goes into that
 * date's plan query exactly as "Looks good" would put it, the week into the
 * query for the decisions it was saved under, and the Calendar's saved week
 * is read again. Not retried, like every mutation here; a refusal (409) comes
 * back with the week, which is drawn in place of the stale one.
 */
export function useAcceptWeekDay(decisions: WeekDecisions) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: async ({ date, shown, layoutDigest }: WeekDaySave) => {
      const request = beginPlanRequest(client, uid);
      try {
        const answer = await acceptWeekDay(date, shown, decisions, layoutDigest, asAccount(uid));
        stampPlan(answer.plan, request.startedAt);
        return answer;
      } finally {
        request.end();
        setTimeout(() => pruneCorrections(client, uid), 0);
      }
    },
    onSuccess: ({ plan, week }) => {
      adoptPlan(client, uid, plan.date, plan);
      client.setQueryData(queryKeys.week(uid, weekDecisionsKey(decisions)), week);
      void client.invalidateQueries({ queryKey: queryKeys.savedWeek(uid) });
    },
    onError: error => adoptWeekConflict(client, uid, decisions, error),
  });
}

/**
 * The days of the next seven saved from the week view (CL5b, I4): the
 * Calendar strip draws their steps on those dates. A failure here is not the
 * strip's failure; the strip then draws commitments where they are due.
 */
export function useSavedWeek() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.savedWeek(uid),
    queryFn: ({ signal }) => getSavedWeek({ ...asAccount(uid), signal }),
    enabled: uid !== 'signed-out',
  });
}

/**
 * Whether a plan is built each morning, and when.
 *
 * `staleTime: 0` for the same reason `useConsents` has it: this is a switch
 * somebody may have changed on another device, and a control rendered from a
 * stale answer is a control that lies about what the server will do.
 */
export function usePlanSettings() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.planSettings(uid),
    queryFn: getPlanSettings,
    enabled: uid !== 'signed-out',
    staleTime: 0,
  });
}

/**
 * Saves the morning-plan switch and hour.
 *
 * The response is the server's own record, including the `nextRunAt` it
 * computed, so it is adopted rather than assumed — the switch shows what was
 * stored, never what was tapped. `onSettled` invalidates as well, so a failed
 * write snaps the control back to the truth.
 */
export function useSavePlanSettings() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (input: { enabled?: boolean; deliveryLocalTime?: string; continuousReplanEnabled?: boolean }) =>
      putPlanSettings(input),
    onSuccess: settings => client.setQueryData(queryKeys.planSettings(uid), settings),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.planSettings(uid) });
    },
  });
}

/**
 * The financial context (#financial-v1).
 *
 * `staleTime: 0` for the same reason readiness has it: the answer is about a
 * moment — what is due before the next income, and how much is left after it —
 * and a cached copy from this morning is a different claim than the one it
 * looks like.
 */
export function useFinancialContext() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.financialContext(uid),
    queryFn: getFinancialContext,
    enabled: uid !== 'signed-out',
    staleTime: 0,
  });
}

export function useFinancialManual() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.financialManual(uid),
    queryFn: getFinancialManual,
    enabled: uid !== 'signed-out',
  });
}

export function useFinancialConnection() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.financialConnection(uid),
    queryFn: getFinancialConnection,
    enabled: uid !== 'signed-out',
  });
}

/**
 * Every financial write invalidates the context as well as its own list.
 *
 * A correction that did not refresh the context would leave the previous
 * number on screen beside a confirmation that it had been saved, which is the
 * one outcome the whole conflict design is trying to avoid.
 */
function useFinancialMutation<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.financialContext(uid) });
      void client.invalidateQueries({ queryKey: queryKeys.financialManual(uid) });
      void client.invalidateQueries({ queryKey: queryKeys.financialConnection(uid) });
    },
  });
}

export function useSaveFinancialField() {
  return useFinancialMutation(putFinancialField);
}

export function useSaveFinancialObligation() {
  return useFinancialMutation(putFinancialObligation);
}

export function useClearFinancialField() {
  return useFinancialMutation(deleteFinancialField);
}

export function useRemoveFinancialObligation() {
  return useFinancialMutation(deleteFinancialObligation);
}

export function useConnectFinancialSource() {
  return useFinancialMutation(() => connectFinancialSource());
}

export function useDisconnectFinancialSource() {
  return useFinancialMutation(() => disconnectFinancialSource());
}

export function useReadiness() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.readiness(uid),
    queryFn: getReadiness,
    enabled: uid !== 'signed-out',
    staleTime: 0,
  });
}

export function useSaveSubjectiveEnergy() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (input: { energy: 1 | 2 | 3 | 4 | 5; observedAt: string }) => putSubjectiveEnergy(input, { asUid: uid }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.readiness(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
      void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
    },
  });
}

/** Sends a HealthKit readiness summary, then re-reads what the plan can use. */
export function useSendNativeReadiness() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    // Sent by the app on its own, not by a press (A3 review).
    meta: QUIET_FAILURE,
    mutationFn: (snapshot: { readonly sourceKinds: readonly string[] }) => postNativeReadiness(snapshot),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.readiness(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
      void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
    },
  });
}

export function useTrustAction() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    // Bound to the account it was started for (M5A-R53-002). Every trust write
    // waits for the turn reserved at its tap, so the server applies them in tap
    // order, whichever screen or hook started them (Codex M6B-R7-002, R8-001,
    // R12-001). Turns are taken first-in, first-out: each call has its own,
    // whatever object it was called with (R12-003).
    mutationFn: async (action: TrustAction) => {
      // This app has a switch for the phone calendar and one for the shared
      // links: moving the first leaves the second where it is, in the same
      // server write (review of #900). An installed app sends no flag and the
      // links follow its one switch; a server that does not know it ignores it.
      const sent: TrustAction = action.type === 'set_calendar_consent' ? { ...action, keepLinks: true } : action;
      const send = () => updateTrust(sent, uid === 'signed-out' ? {} : { asUid: uid });
      if (uid === 'signed-out') return send();
      const reserved = consentStateOf(client, uid).queue.shift();
      if (reserved) await reserved.turn.catch(() => undefined);
      return send();
    },
    // Synchronous to its end: the turn is reserved and a switch-off counts
    // before anything else can run (R8-001).
    onMutate: (action) => {
      if (uid === 'signed-out') return { uid, kind: 'other' as const, startedAt: 0, reservation: null as TrustTurn | null };
      const state = consentStateOf(client, uid);
      if (state.inFlight === 0) {
        state.confirmed = client.getQueryData<TrustResponse>(queryKeys.trust(uid))?.trust.calendarConsent;
        state.confirmedResponse = undefined;
      }
      state.inFlight += 1;
      const turn = state.chain;
      let release = () => {};
      state.chain = new Promise<void>((resolve) => { release = resolve; });
      const reservation: TrustTurn = { turn, release };
      state.queue.push(reservation);
      // `revoke` and `delete` clear the calendar consent too
      // (`closedPilotControls`), so they are switch-offs here (R9-001).
      const granting = action.type === 'set_calendar_consent' && action.granted;
      const revoking = (action.type === 'set_calendar_consent' && !action.granted) || action.type === 'revoke' || action.type === 'delete';
      if (!granting && !revoking) return { uid, kind: 'other' as const, startedAt: 0, reservation };
      trustSequence += 1;
      const startedAt = trustSequence;
      state.latestWrite = startedAt;
      if (granting) {
        state.granting += 1;
      } else {
        // Off from here for every reader (`calendarConsentEffective`), and in
        // the cache; a read already on its way is read as off (`readTrustFor`).
        state.revoking += 1;
        state.lastRevokeAt = startedAt;
        void client.cancelQueries({ queryKey: queryKeys.trust(uid) });
        client.setQueryData<TrustResponse>(queryKeys.trust(uid), (current) => (current ? withCalendarConsent(current, false) : current));
      }
      consentChanged();
      return { uid, kind: granting ? 'grant' as const : 'revoke' as const, startedAt, reservation };
    },
    onError: (_error, _action, context) => {
      if (!context || context.reservation === null) return;
      const state = consentStateOf(client, context.uid);
      state.inFlight = Math.max(0, state.inFlight - 1);
      context.reservation.release();
      if (context.kind === 'other') return;
      if (context.kind === 'grant') state.granting = Math.max(0, state.granting - 1);
      else state.revoking = Math.max(0, state.revoking - 1);
      // The newest calendar write failed: the trust state is what the server
      // last confirmed — the whole answer of the last write that succeeded,
      // whatever it was (a revoke, a quiet-mode change), since every trust
      // write is answered in order (R8-002, R11-003, R12-001).
      if (context.startedAt === state.latestWrite && state.confirmed !== undefined) {
        const granted = state.confirmed;
        if (granted) state.confirmedOffAt = 0;
        const confirmedResponse = state.confirmedResponse;
        client.setQueryData<TrustResponse>(queryKeys.trust(context.uid), (current) => (
          confirmedResponse ?? (current ? withCalendarConsent(current, granted) : current)
        ));
      }
      consentChanged();
      void client.invalidateQueries({ queryKey: queryKeys.trust(context.uid) });
    },
    onSuccess: (response, action, context) => {
      const forUid = context?.uid ?? uid;
      if (context && context.reservation !== null) {
        const state = consentStateOf(client, forUid);
        state.inFlight = Math.max(0, state.inFlight - 1);
        context.reservation.release();
        // Every trust write is answered in the order it was sent: this is
        // what the server holds now, for every field (R12-001). An answer
        // without a trust record is not one to remember.
        const known = typeof response?.trust?.calendarConsent === 'boolean';
        const granted = known ? response.trust.calendarConsent : state.confirmed === true;
        if (known) {
          state.confirmed = granted;
          state.confirmedResponse = response;
        }
        if (context.kind !== 'other') {
          if (context.kind === 'grant') state.granting = Math.max(0, state.granting - 1);
          else state.revoking = Math.max(0, state.revoking - 1);
          trustSequence += 1;
          if (!granted) state.confirmedOffAt = trustSequence;
          // The newest calendar write's answer is the consent now, whichever
          // way it went, even when the refetch below fails (R6-003, R7-002).
          if (context.startedAt === state.latestWrite) {
            if (granted) state.confirmedOffAt = 0;
            // A revoke or a delete changes the whole trust state: its answer is
            // written as it is (R10-002). A consent switch touches its own fields.
            client.setQueryData<TrustResponse>(queryKeys.trust(forUid), (current) => (
              action.type === 'revoke' || action.type === 'delete'
                ? response
                : current ? withCalendarConsent(current, granted) : current
            ));
          }
          consentChanged();
        }
      }
      void client.invalidateQueries({ queryKey: queryKeys.trust(forUid) }, { cancelRefetch: true });
      void client.invalidateQueries({ queryKey: ['user', forUid, 'nextStep'] });
      // A calendar switch stops or restarts its busy time at once on the server
      // (owner decision 2026-12-08): the busy read, the links and the plan
      // built on them are stale from here.
      if (action.type === 'set_calendar_consent' || action.type === 'set_ics_consent') {
        void client.invalidateQueries({ queryKey: ['user', forUid, 'calendar', 'serverBusy'] });
        void client.invalidateQueries({ queryKey: queryKeys.icsFeeds(forUid) });
        void client.invalidateQueries({ queryKey: ['user', forUid, 'plan'] });
      }
    },
  });
}

export function useReportPilotIncident() {
  return useMutation({ mutationFn: (input: PilotIncidentInput) => reportPilotIncident(input) });
}

export function useRevokeFeedback() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (eventId: string) => revokeFeedback(eventId),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.feedbackHistory(uid) });
    },
  });
}

export function useAlphaFlag() {
  return useMutation({
    mutationFn: (input: { proposalId: string; category: AlphaFeedbackCategory; note?: string }) =>
      flagAlphaFeedback(input),
  });
}

export function useRecordAnalytics() {
  return useMutation({
    // Fire-and-forget, never pressed by the person: dropped quietly offline.
    meta: QUIET_FAILURE,
    mutationFn: (input: { eventName: ClientReportableEvent; properties?: AnalyticsProperties }) =>
      recordAnalyticsEvent(input.eventName, input.properties ?? {}),
  });
}

/**
 * Reads analytics consent, and only when something is about to be reported.
 *
 * Deliberately not `useTrust()`. This is called from the capture flow, which is
 * mounted for the whole session: a subscription there would fetch the trust
 * record on every app start for the sake of an event most sessions never send.
 * `fetchQuery` answers from the same cache `useTrust` fills, and goes to the
 * network only when nothing fresh is there.
 *
 * It fails closed. A signed-out user, or a read that did not land, is not a
 * user who consented, and the caller reports nothing — an event sent on a
 * guess about somebody's privacy setting is the wrong way round.
 */
export function useAnalyticsConsent(): () => Promise<boolean> {
  const client = useQueryClient();
  const uid = useUid();
  return useCallback(async () => {
    if (uid === 'signed-out') return false;
    const response = await client.fetchQuery({ queryKey: queryKeys.trust(uid), queryFn: () => readTrustFor(client, uid) });
    return response.trust.analyticsConsent === true;
  }, [client, uid]);
}

/**
 * Answers "notice patterns in when you finish things" (UC-3.16, #202).
 *
 * The memory list is invalidated too: granting it makes suggestions appear on
 * that screen and withdrawing it empties them, so a stale cache would show
 * the opposite of what the toggle just recorded.
 */
export function useSetPersonalizationConsent() {
  const client = useQueryClient();
  const uid = useUid();
  const base = useMutation({
    mutationFn: (write: { answer: ConsentAnswer; correction: BasisCorrection | null }) => putPersonalizationConsent(write.answer, asAccount(uid)),
    onError: (error, write) => {
      if (write.correction) settleCorrection(client, uid, write.correction, error);
    },
    onSuccess: (_saved, write) => {
      // Only a plan answer that began after the withdrawal names a basis again.
      if (write.correction) settleCorrection(client, uid, write.correction, null);
    },
    onSettled: (_saved, error) => {
      void client.invalidateQueries({ queryKey: queryKeys.consents(uid) });
      void client.invalidateQueries({ queryKey: queryKeys.memory(uid) });
      // A withdrawal changes which suggestions may stand (M5b-2b-1, R6-002).
      if (error === null || !writeRefused(error)) bumpMemoryRevision(uid);
    },
  });
  // A withdrawal hides every cached plan's memory basis from the tap
  // (M5B2A-R5-002), as a memory write does: the server no longer stands
  // behind it, and a plan left in the cache, or read offline, still names it.
  const begin = (answer: ConsentAnswer) => ({
    answer,
    correction: answer.state === 'declined' ? addCorrection(client, uid, 'all') : null,
  });
  return {
    ...base,
    variables: base.variables?.answer,
    mutateAsync: (answer: ConsentAnswer) => base.mutateAsync(begin(answer)),
    mutate: (answer: ConsentAnswer) => base.mutate(begin(answer)),
  };
}

export function useSetRecommendationConsent() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (answer: ConsentAnswer) => putRecommendationConsent(answer),
    onSuccess: (saved) => {
      // A failed/refused next-step refresh can retain its last successful
      // response. Publish the confirmed consent answer first so Today hides
      // that cached recommendation in the same session.
      client.setQueryData<ConsentsView>(queryKeys.consents(uid), current => current ? {
        ...current,
        recommendations: { ...saved.recommendations, asked: true },
      } : current);
    },
    onSettled: (saved) => {
      void client.invalidateQueries({ queryKey: queryKeys.consents(uid) });
      // The next step is gated on this answer, so it is wrong the moment it
      // changes.
      void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
      // So are a watcher's suggestion cards (owner decision 2026-12-08): after
      // «وقّف» they go at once, not at the next read.
      if (saved?.recommendations.state === 'declined') {
        client.setQueryData<{ success: true; proposals: unknown[] }>(['user', uid, 'watcherProposals'], (current) => (current ? { ...current, proposals: [] } : current));
      }
      void client.invalidateQueries({ queryKey: ['user', uid, 'watcherProposals'] });
    },
  });
}

/**
 * Sets where this account writes its commitments (UC-3.1, #185).
 *
 * No optimistic update, for the same reason the consent switches have none: the
 * toggle moves when the server says it moved. Showing "on" for the moment
 * before a failed write would be the app promising to put things in somebody's
 * calendar and then not doing it, and they would find out by looking at an
 * empty calendar rather than at a control that snapped back.
 *
 * Both keys are invalidated. The commitments carry `deviceCalendarLink`, and
 * what the reconcile pass does with those links is decided by the value this
 * mutation just changed.
 */
export function useSetCalendarWriteTarget() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    // Bound to an account (M5A-R21-001): the one the caller started for when it
    // says so, else the one signed in when this hook last rendered.
    mutationFn: (input: CalendarWriteTarget | { writeTarget: CalendarWriteTarget; asUid: string }) => (typeof input === 'string'
      ? putCalendarWriteTarget(input, uid === 'signed-out' ? {} : { asUid: uid })
      : putCalendarWriteTarget(input.writeTarget, { asUid: input.asUid })),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['user', uid, 'calendarSettings'] });
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
    },
  });
}

/**
 * The curated club list, this account's follows, and its currently-active
 * fixture commitments -- one read, one route (football fixtures MVP, Task 11).
 */
export function useFootballSettings() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.football(uid),
    queryFn: getFootballSettings,
    enabled: uid !== 'signed-out',
  });
}

/**
 * Follows or unfollows one club, saving the whole resulting list, which the
 * server projects immediately (see `putFollowedClubs`'s own header). No
 * optimistic update, for the same reason `useSetCalendarWriteTarget` has none:
 * an unknown club id is refused with a 400, and showing a club as followed for
 * the moment before that refusal arrives would be worse than the round-trip.
 *
 * ── One save at a time, each from the latest server answer ───────────────
 * The next list used to be built by the screen from the data it was showing,
 * so a second tap before the first save came back sent a list without the
 * first club and the server replaced one follow with the other. Saves now
 * share a mutation `scope`, which TanStack runs strictly one after another,
 * and each builds its list inside `mutationFn` from the cache as the previous
 * save left it -- `onSuccess` writes the server's answer straight into the
 * cache rather than invalidating it, so there is no refetch for a second save
 * to race. A failed save refetches, so the screen shows what is really saved.
 *
 * The two commitment lists are invalidated too: a save that just projected a
 * season opener is a save that just changed what Today and Upcoming show.
 */
export function useSetFollowedClubs() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    scope: { id: `football-follows:${uid}` },
    mutationFn: ({ clubId, locale }: { clubId: string; locale: 'ar' | 'he' | 'en' }) => {
      const current = client.getQueryData<FootballSettingsResponse>(queryKeys.football(uid))?.followedClubIds ?? [];
      const next = current.includes(clubId) ? current.filter((id) => id !== clubId) : [...current, clubId];
      return putFollowedClubs(next, locale);
    },
    onSuccess: (data) => {
      client.setQueryData(queryKeys.football(uid), data);
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: queryKeys.football(uid) });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
      // M4b (M4B-A-R3-003): a follow change can add or clear held matches either way.
      void client.invalidateQueries({ queryKey: ['user', uid, 'heldItems'] });
    },
  });
}

/**
 * "Not this one." Removes a single fixture commitment without touching the
 * follow that produced it -- see `dismissFixture`'s own header for what a
 * 404 here means.
 */
export function useDismissFixture() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    // The tap's account rides along (CA11.2): the request is sent after the
    // undo window, and must not land on whoever is signed in by then.
    mutationFn: (commitmentId: string) => dismissFixture(commitmentId, uid !== 'signed-out' ? { asUid: uid } : {}),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.football(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'heldItems'] }); // M4b: what «يتابع لك» counts
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
    },
  });
}

/**
 * Saving the category preference (#415).
 *
 * The lists are invalidated as well as the preference, because turning the
 * split on changes what Today draws and turning a category off changes which
 * chips it can draw. Invalidating only the preference would leave a filter bar
 * offering a category the next capture will no longer produce.
 */
export function useSetCategoryPreferences() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (preferences: CategoryPreferences) => putCategoryPreferences(preferences),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.categoryPreferences(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
    },
  });
}

/** The account's routine profile. `routine: null` means never answered. */
/** The routine profile. `enabled: false` reads nothing (M4a: not while free time is off). */
export function useProfile(options: { enabled?: boolean } = {}) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.profile(uid),
    queryFn: ({ signal }) => getProfile({ ...asAccount(uid), signal }),
    enabled: options.enabled ?? true,
  });
}

export function usePutRoutine(options: { background?: boolean } = {}) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    // The background sync retries on reconnect itself; nobody pressed it (A3 review).
    ...(options.background ? { meta: QUIET_FAILURE } : {}),
    mutationFn: (profile: RoutineProfilePayload) => putRoutine(profile, asAccount(uid)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.profile(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
    },
    // Saving the survey supersedes the facts derived from it — and a save
    // that timed out may have done so too.
    onSettled: (_saved, error) => settleMemoryWrite(client, uid, error),
  });
}

/* ── M5B2A-R32-003/004: delete-all, as every memory surface sees it ── */

/**
 * Memory list answers and memory writes share one counter, taken when a list
 * request *starts* and when a write is *called*. A list answer's number says
 * whether its request began after a write — what `dataUpdatedAt`, the moment
 * the answer arrived, cannot: a read begun before delete-all may land after it
 * was sent, with the rows it was erasing (M5B2A-R32-004).
 */
let memorySequence = 0;
/** The request-start number of each memory list answer, by the answer object itself. */
const memoryListStarts = new WeakMap<object, number>();

function nextMemorySequence(): number {
  memorySequence += 1;
  return memorySequence;
}

async function numberedMemoryList<T>(read: () => Promise<T>): Promise<T> {
  const startedAt = nextMemorySequence();
  const list = await read();
  if (list && typeof list === 'object') memoryListStarts.set(list as object, startedAt);
  return list;
}

/** Delete-all's mutation key, so every surface can see one on its way, wherever it was pressed (M5B2A-R32-003). */
const memoryPurgeKey = (uid: string) => [...queryKeys.memory(uid), 'deleteAll'] as const;

/**
 * Whether the memory on screen is one delete-all may be erasing. True while a
 * delete-all is on its way, from any screen (M5B2A-R32-003); and after one
 * whose outcome nobody can be sure of, until a list read that *began after it
 * was called* has answered (M5B2A-R30-002, R32-004). A definite refusal is
 * not purging: nothing was erased. `list` is the memory query's data.
 */
export function useMemoryPurging(list: unknown): boolean {
  const uid = useUid();
  const purges = useMutationState({
    filters: { mutationKey: memoryPurgeKey(uid) },
    select: (mutation) => mutation.state as MutationState<unknown, Error, MemoryWrite<void>, unknown>,
  });
  if (purges.some(state => state.status === 'pending')) return true;
  let last: MutationState<unknown, Error, MemoryWrite<void>, unknown> | undefined;
  for (const state of purges) {
    if (!last || (state.variables?.calledAt ?? 0) >= (last.variables?.calledAt ?? 0)) last = state;
  }
  if (!last || last.status !== 'error' || writeRefused(last.error)) return false;
  const listStartedAt = list && typeof list === 'object' ? memoryListStarts.get(list) ?? 0 : 0;
  return listStartedAt <= (last.variables?.calledAt ?? Number.POSITIVE_INFINITY);
}

/** `fresh`: asked again whenever the screen mounts, even over a fresh cache (M5B2A-R6-003). */
export function useMemory(options: { fresh?: boolean } = {}) {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.memory(uid),
    queryFn: ({ signal }) => numberedMemoryList(() => listMemory({ ...asAccount(uid), signal })),
    // A new answer is a new object, so its start number is never lost to a
    // kept, structurally equal older one (M5B2A-R32-004).
    structuralSharing: false,
    enabled: uid !== 'signed-out',
    ...(options.fresh ? { refetchOnMount: 'always' as const } : {}),
  });
}

/** How often an on-screen memory basis asks again whether it can still be opened. */
export const MEMORY_OPEN_RECHECK_MS = 60_000;

/**
 * Whether the memory a plan names can be opened and corrected now
 * (M5B2A-R2-002, M5B2A-R3-003). Read through the memory list itself — a killed
 * memory module answers 404 — and only while a plan has a basis to show. Open
 * only on an answer fetched since this screen mounted (a list cached before a
 * kill or another device's delete proves nothing) that still lists the named
 * memory; asked again on focus and every minute while the line is up, so a
 * runtime kill closes it. Unknown, failed or missing is closed.
 */
export function useMemoryOpen(memoryId: string | null | undefined, enabled: boolean): boolean {
  const uid = useUid();
  const on = enabled && memoryId != null && uid !== 'signed-out';
  const query = useQuery({
    queryKey: queryKeys.memory(uid),
    queryFn: ({ signal }) => numberedMemoryList(() => listMemory({ ...asAccount(uid), signal })),
    structuralSharing: false,
    enabled: on,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: on ? MEMORY_OPEN_RECHECK_MS : false,
  });
  return on
    && query.status === 'success'
    && query.isFetchedAfterMount
    && !query.isRefetchError
    && query.data.items.some((item) => item.id === memoryId);
}

function isMemoryListKey(key: readonly unknown[], uid: string): boolean {
  return key.length === 3 && key[0] === 'user' && key[1] === uid && key[2] === 'memory';
}

/**
 * The memory list a suggestion's basis line quotes (M5b-2b-1, R3): the same
 * query, rule and rechecks as `useMemoryOpen` — only an answer fetched since
 * this screen mounted counts, asked again on focus and every minute — as a
 * map by id, or null while that answer is not in hand; `settled` once it
 * answered or failed since mount.
 *
 * `onSettled` hears every settlement of that list after the first one this
 * holder saw (R7-003, R8-001, R10-002): a success with a changed or unchanged
 * id set, an unavailability or an error. It is given the number taken when
 * that fetch started (`beginBasisRead`'s clock), so a holder whose own read
 * began later can tell it already has something fresher.
 */
export function useFreshMemoryItems(
  enabled: boolean,
  onSettled?: (fetchStartedAt: number) => void,
): { items: ReadonlyMap<string, MemoryItem> | null; settled: boolean } {
  const client = useQueryClient();
  const uid = useUid();
  const on = enabled && uid !== 'signed-out';
  const query = useQuery({
    queryKey: queryKeys.memory(uid),
    queryFn: ({ signal }) => listMemory({ ...asAccount(uid), signal }),
    enabled: on,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: on ? MEMORY_OPEN_RECHECK_MS : false,
  });
  const listener = useRef(onSettled);
  useEffect(() => { listener.current = onSettled; });
  useEffect(() => {
    if (!on) return undefined;
    let seen = 0;
    let fetchStartedAt = 0;
    return client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || !isMemoryListKey(event.query.queryKey, uid)) return;
      if (event.action.type === 'fetch') {
        fetchStartedAt = beginBasisRead();
        return;
      }
      if (event.action.type !== 'success' && event.action.type !== 'error') return;
      seen += 1;
      // The first answer is the one this holder mounted with.
      if (seen === 1) return;
      listener.current?.(fetchStartedAt);
    });
  }, [client, uid, on]);
  const data = on && query.status === 'success' && query.isFetchedAfterMount && !query.isRefetchError ? query.data : null;
  const items = useMemo(() => (data ? new Map(data.items.map((item) => [item.id, item] as const)) : null), [data]);
  // Answered or failed since mount: a holder may draw what waited on it.
  return { items, settled: on && query.isFetchedAfterMount };
}

/**
 * The memory paragraph in one language (PLAN-M5b-1 R1.2). Keyed under the
 * memory prefix, so every memory write that invalidates the list invalidates
 * every language of the summary too (M5B1-003). Asked once per real change:
 * no retry, no refetch on mount, focus or reconnect (M5B1-013, M5B1-016) — a
 * failed summary is the list, not a request repeated in the background.
 * `enabled` waits for the disclosure to be on screen (M5B1-011).
 */
export function useMemorySummary(language: 'ar' | 'en' | 'he', enabled: boolean) {
  const uid = useUid();
  return useQuery({
    queryKey: [...queryKeys.memory(uid), 'summary', language] as const,
    queryFn: async () => (await getMemorySummary(language, { asUid: uid })).summary,
    enabled: enabled && uid !== 'signed-out',
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // A refusal with a reason (a cap, the add-on off) is not a final answer:
    // stale at once, so the next mount asks again once its disclosure is on
    // screen, which costs no model call while the cap holds. A paragraph, or
    // a bare unavailable, is kept until the memory changes (M5B1-016;
    // review of #885).
    staleTime: (query) => (refusalWithReason(query.state.data) ? 0 : Infinity),
  });
}

function refusalWithReason(summary: MemorySummary | undefined): boolean {
  return summary?.status === 'unavailable' && summary.reason !== undefined;
}

/** A memory write's input, with the correction it registered when it was called. */
interface MemoryWrite<TInput> {
  readonly input: TInput;
  readonly correction: BasisCorrection | null;
  /** The memory counter when the write was called: list reads numbered above it began after it (M5B2A-R32-004). */
  readonly calledAt: number;
}

type MemoryMutateOptions<TData, TInput> = {
  onSuccess?: (data: TData, input: TInput) => unknown;
  onError?: (error: Error, input: TInput) => unknown;
  onSettled?: (data: TData | undefined, error: Error | null, input: TInput) => unknown;
};

function useMemoryMutation<TInput, TData = unknown>(
  mutationFn: (input: TInput) => Promise<TData>,
  /** The memory a plan's basis may name that this changes, or `all`; null for none (M5b-2a). */
  basisTarget: (input: TInput) => string | null = () => null,
  /** Also on every outcome, refused or not (a memory suggestion: M5B2A-R30-005). */
  onAnySettled?: () => void,
  /** Lets other surfaces watch this write (delete-all: M5B2A-R32-003). */
  mutationKey?: readonly unknown[],
) {
  const client = useQueryClient();
  const uid = useUid();
  const base = useMutation({
    ...(mutationKey ? { mutationKey } : {}),
    mutationFn: (write: MemoryWrite<TInput>) => mutationFn(write.input),
    onError: (error, write) => {
      if (write.correction) settleCorrection(client, uid, write.correction, error);
      // A write that may have landed leaves the list unknown too.
      if (!writeRefused(error)) {
        void client.invalidateQueries({ queryKey: queryKeys.memory(uid) });
        bumpMemoryRevision(uid);
      }
    },
    onSuccess: (_data, write) => {
      if (write.correction) settleCorrection(client, uid, write.correction, null);
      void client.invalidateQueries({ queryKey: queryKeys.memory(uid) });
      // A routine fact edited by hand changes the profile the screen shows.
      void client.invalidateQueries({ queryKey: queryKeys.profile(uid) });
      // And the trust screen, whose "what it knows" counts include memory —
      // the same reason Keep/Dismiss invalidate it (UC-3.16, #202).
      void client.invalidateQueries({ queryKey: queryKeys.trust(uid) });
      // Last, after the list's refetch has started: a suggestion read begun
      // now is fresher than that refetch, so the two signals cost one read.
      bumpMemoryRevision(uid);
    },
    onSettled: () => { onAnySettled?.(); },
  });
  // Hidden from the moment the correction is *called* (M5B2A-020), not from
  // `onMutate`, which runs a microtask later: a screen that navigates right
  // after the call must not commit one frame of the old basis (M5B2A-R4-003).
  const begin = (input: TInput): MemoryWrite<TInput> => {
    const target = basisTarget(input);
    return { input, correction: target === null ? null : addCorrection(client, uid, target), calledAt: nextMemorySequence() };
  };
  const relay = (options?: MemoryMutateOptions<TData, TInput>) => {
    if (!options) return undefined;
    const { onSuccess, onError, onSettled } = options;
    return {
      ...(onSuccess ? { onSuccess: (data: TData, write: MemoryWrite<TInput>) => { onSuccess(data, write.input); } } : {}),
      ...(onError ? { onError: (error: Error, write: MemoryWrite<TInput>) => { onError(error, write.input); } } : {}),
      ...(onSettled ? {
        onSettled: (data: TData | undefined, error: Error | null, write: MemoryWrite<TInput>) => { onSettled(data, error, write.input); },
      } : {}),
    };
  };
  return {
    ...base,
    variables: base.variables?.input,
    mutate: (input: TInput, options?: MemoryMutateOptions<TData, TInput>) => base.mutate(begin(input), relay(options)),
    mutateAsync: (input: TInput, options?: MemoryMutateOptions<TData, TInput>) => base.mutateAsync(begin(input), relay(options)),
  };
}

export function useCreateMemory() {
  const uid = useUid();
  return useMemoryMutation((input: { kind: 'fact' | 'preference' | 'goal'; content: string; language: 'ar' | 'he' | 'en' | 'mixed' }) =>
    createMemory(input, asAccount(uid)));
}

export function usePatchMemory() {
  const uid = useUid();
  return useMemoryMutation((input: { id: string; content: string }) =>
    patchMemory(input.id, input.content, asAccount(uid)), (input) => input.id);
}

/**
 * A goal's delete also takes its plan's open steps and habits (V3-F22-12), so
 * the lists that show them are read again after it.
 */
export function useDeleteMemory() {
  const client = useQueryClient();
  const uid = useUid();
  return useMemoryMutation(async (input: string | { id: string; keepHabits?: boolean }) => {
    const target = typeof input === 'string' ? { id: input } : input;
    const result = await deleteMemory(target.id, { ...asAccount(uid), ...(target.keepHabits ? { keepHabits: true } : {}) });
    invalidateCommitments(client, uid);
    void client.invalidateQueries({ queryKey: queryKeys.habits(uid) });
    void client.invalidateQueries({ queryKey: ['user', uid, 'plan'] });
    void client.invalidateQueries({ queryKey: ['user', uid, 'goalExecution'] });
    return result;
  }, (input) => (typeof input === 'string' ? input : input.id));
}

export function useDeleteAllMemory() {
  const client = useQueryClient();
  const uid = useUid();
  const base = useMemoryMutation((_: void) => deleteAllMemory(asAccount(uid)), () => 'all', undefined, memoryPurgeKey(uid));
  // A delete-all that succeeded empties the list at once (M5B2A-R30-002): the
  // re-read may be slow, paused or fail, and the erased rows must not come
  // back from the old cache meanwhile.
  const emptied = (options?: MemoryMutateOptions<unknown, void>): MemoryMutateOptions<unknown, void> => ({
    ...options,
    onSuccess: (data, input) => {
      client.setQueryData(queryKeys.memory(uid), (old: unknown) => (old && typeof old === 'object'
        ? { ...(old as Record<string, unknown>), items: [], suggestions: [], adaptive: null }
        : old));
      options?.onSuccess?.(data, input);
    },
  });
  return {
    ...base,
    mutate: (input: void, options?: MemoryMutateOptions<unknown, void>) => base.mutate(input, emptied(options)),
    mutateAsync: (input: void, options?: MemoryMutateOptions<unknown, void>) => base.mutateAsync(input, emptied(options)),
  };
}

/**
 * Keep or dismiss a suggestion (UC-3.16, #202). Both refresh the list — a kept
 * one moves into it, a dismissed one leaves the suggestions — and the trust
 * screen, whose "what it knows" counts include memory.
 */
export function useMemorySuggestion() {
  const client = useQueryClient();
  const uid = useUid();
  // Through `useMemoryMutation`, so keeping a focus window — which replaces the
  // one plans were arranged around (M5b-2a) — hides every basis line from the
  // moment the call is made, not a microtask later in `onMutate` (M5B2A-R29-002).
  // Both outcomes re-read the list (a 409 means the suggestion is gone).
  return useMemoryMutation(
    (input: { suggestion: MemorySuggestion; decision: 'keep' | 'dismiss'; language: 'ar' | 'he' | 'en' }) =>
      (input.decision === 'keep'
        ? keepMemorySuggestion(input.suggestion, input.language, asAccount(uid))
        : dismissMemorySuggestion(input.suggestion, asAccount(uid))),
    (input) => (input.decision === 'keep' && input.suggestion.fingerprint.startsWith('R1_focus_window') ? 'all' : null),
    // Refused or not: a 403 (consent withdrawn elsewhere) or a 409 (the
    // suggestion is gone) means the list on screen is stale (R30-005).
    () => {
      void client.invalidateQueries({ queryKey: queryKeys.memory(uid) });
      void client.invalidateQueries({ queryKey: queryKeys.trust(uid) });
    },
  );
}

/**
 * Reads a self-description (UC-2.7b, #168).
 *
 * A mutation rather than a query: it costs a model call and must happen once,
 * when the user presses the button, never on a refetch or a remount.
 */
/** Search page size: what the server returns by default (R3-009). */
export const SEARCH_LIMIT = 30;

/**
 * The server's commitment search (D54-1), under the commitments prefix so every
 * commitment write refreshes it (M6A-R4-004). `enabled` is the caller's: a
 * debounced, folded, searchable needle with the capability on. TanStack hands
 * the query its own `signal`, so a needle that moved on cancels the request.
 */
export function useCommitmentSearch(foldedQuery: string, rawQuery: string, enabled: boolean) {
  const uid = useUid();
  return useQuery({
    queryKey: ['user', uid, 'commitments', 'search', foldedQuery, SEARCH_LIMIT] as const,
    queryFn: ({ signal }) => searchCommitments(rawQuery, SEARCH_LIMIT, { asUid: uid, signal }),
    enabled: enabled && uid !== 'signed-out',
    retry: false,
    staleTime: 30_000,
  });
}

export function useDescribeProfile() {
  const uid = useUid();
  return useMutation({
    mutationFn: (text: string) => describeProfile(text, apiLocale(), asAccount(uid)),
  });
}

/**
 * Reads an imported profile. No retry: a second attempt is a second model call
 * against a daily cap of three, and the user can press the button again.
 */
export function useImportAiContext() {
  const uid = useUid();
  return useMutation({
    mutationFn: (input: { text: string; assistant: ImportAssistant }) =>
      importAiContext(input.text, input.assistant, apiLocale(), asAccount(uid)),
    retry: false,
  });
}

export function useConfirmAiContextImport() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (input: {
      proposalId: string;
      accepted: { index: number; content?: string; resolve?: 'replace' | 'keep_both' }[];
    }) => confirmAiContextImport(input.proposalId, input.accepted, asAccount(uid)),
    onSuccess: () => {
      // The Settings row that says when context was last brought over lives
      // on the profile.
      void client.invalidateQueries({ queryKey: queryKeys.profile(uid) });
    },
    // The kept rows are memory now (some may replace older ones), even when
    // the answer was lost after the commit.
    onSettled: (_result, error) => settleMemoryWrite(client, uid, error),
  });
}

export function useConfirmProfileSuggestions() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (input: { proposalId: string; accepted: { index: number; content?: string }[] }) =>
      confirmProfileSuggestions(input.proposalId, input.accepted, asAccount(uid)),
    // The confirmed facts are memory now, so the "what it knows" screen is
    // out of date the moment this returns — or times out after the commit.
    onSettled: (_result, error) => settleMemoryWrite(client, uid, error),
  });
}

/**
 * Gentle reminders: the switch, the lead time and the quiet hours (UC-3.11, #196).
 *
 * `staleTime: 0`, like the consents query and for a related reason: these
 * settings decide whether the phone schedules anything at all, and a stale
 * "on" would have the engine keep scheduling for somebody who turned it off on
 * another device. The answer is one small document.
 */
export function useReminderSettings() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.reminderSettings(uid),
    queryFn: getReminderSettings,
    enabled: uid !== 'signed-out',
    staleTime: 0,
  });
}

/**
 * Saves the three controls.
 *
 * No optimistic update: the switch moves when the server says it moved, for
 * the same reason the consent toggles do not move early. A control that
 * claimed reminders were on before the save landed would be a promise about
 * somebody's evening that the app had not yet made.
 *
 * Quiet hours saved here are stored on the routine profile, so the profile and
 * the memory it derives are both out of date the moment this returns.
 */
export function useSaveReminderSettings() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (patch: ReminderSettingsPatch) => putReminderSettings(patch),
    onSettled: (_result, error, patch) => {
      void client.invalidateQueries({ queryKey: queryKeys.reminderSettings(uid) });
      if (patch.quietHours !== undefined) {
        void client.invalidateQueries({ queryKey: queryKeys.profile(uid) });
        // Quiet hours are kept as a routine fact in memory.
        if (error === null || !writeRefused(error)) settleMemoryWrite(client, uid);
        else void client.invalidateQueries({ queryKey: queryKeys.memory(uid) });
        // The next step is gated on the same window.
        void client.invalidateQueries({ queryKey: ['user', uid, 'nextStep'] });
      }
    },
  });
}

/* ── Subscribed calendar feeds (UC-3.4, #188) ───────────────────────── */

/**
 * The feeds and the deadlines waiting on the user. Disabled outright when the
 * build's flag is off, so a build without the feature never calls the routes.
 */
export function useIcsFeeds() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.icsFeeds(uid),
    queryFn: listIcsFeeds,
    enabled: uid !== 'signed-out' && icsFeedsEnabled(),
  });
}

/**
 * Subscribing. The URL goes into the request and nowhere else: this mutation
 * has no `onMutate`, no optimistic entry and no `meta`, and TanStack keeps
 * `variables` only on the mutation object the screen holds — which the screen
 * resets the moment the call settles (see `CalendarFeedsScreen`).
 */
export function useCreateIcsFeed() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (input: { url: string; label: string | null; autoAcceptDeadlines: boolean }) => createIcsFeed(input),
    // Kept out of the mutation cache's history once it settles, so no copy of
    // the variables outlives the call.
    gcTime: 0,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.icsFeeds(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'heldItems'] }); // M4b: what «يتابع لك» counts
      // A new feed's lectures are busy time in «الخطة» (CA10.11).
      void client.invalidateQueries({ queryKey: ['user', uid, 'calendar', 'serverBusy'] });
    },
  });
}

export function useUpdateIcsFeed() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (input: { feedId: string; autoAcceptDeadlines?: boolean; label?: string | null }) => {
      const { feedId, ...changes } = input;
      return updateIcsFeed(feedId, changes);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.icsFeeds(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'heldItems'] }); // M4b: what «يتابع لك» counts
    },
  });
}

export function useRefreshIcsFeed() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (feedId: string) => refreshIcsFeed(feedId),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.icsFeeds(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'heldItems'] }); // M4b: what «يتابع لك» counts
      // Lectures are busy time, and busy time shapes the plan and the lists.
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
      // «الخطة» reads the server's busy time under its own key (CA10.11).
      void client.invalidateQueries({ queryKey: ['user', uid, 'calendar', 'serverBusy'] });
    },
  });
}

export function useDeleteIcsFeed() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (feedId: string) => deleteIcsFeed(feedId),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.icsFeeds(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'heldItems'] }); // M4b: what «يتابع لك» counts
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
      // The removed feed's lectures leave «الخطة» now, not at the next probe (CA10.11).
      void client.invalidateQueries({ queryKey: ['user', uid, 'calendar', 'serverBusy'] });
    },
  });
}

export function useDecideIcsDeadline() {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: (input: { feedId: string; itemKey: string; action: IcsDeadlineAction; decisionVersion?: string }) =>
      (input.decisionVersion !== undefined
        ? decideIcsDeadline(input.feedId, input.itemKey, input.action, input.decisionVersion)
        : decideIcsDeadline(input.feedId, input.itemKey, input.action)),
    // M4b R1.4: a row that changed since it was shown comes back with the
    // refusal; it replaces the row in place, and nothing is resubmitted.
    onError: (error) => {
      if (!(error instanceof IcsItemChangedError)) return;
      const row = icsDeadlineSchema.safeParse(error.row);
      if (!row.success) return;
      client.setQueryData<IcsFeedList>(queryKeys.icsFeeds(uid), (current) => current
        ? { ...current, deadlines: current.deadlines.map((entry) => (entry.feedId === row.data.feedId && entry.itemKey === row.data.itemKey ? row.data : entry)) }
        : current);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.icsFeeds(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'heldItems'] }); // M4b: what «يتابع لك» counts
      // Accept, undo and apply-move change commitments.
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
      void client.invalidateQueries({ queryKey: queryKeys.activity(uid) });
    },
  });
}


/**
 * The "Considering / Waiting" list (#519).
 *
 * Not keyed by timezone, unlike Today and Upcoming: a seed names no time, so
 * there is no local day for it to be grouped into. That is not an oversight —
 * it is the same fact as "a seed does not enter the Daily Plan", showing up in
 * the cache key.
 */
export function useSeeds() {
  const uid = useUid();
  return useQuery({
    queryKey: queryKeys.seeds(uid),
    queryFn: listSeeds,
    enabled: uid !== 'signed-out',
  });
}

/**
 * Every seed mutation invalidates the same three things, and the third is the
 * one that is easy to forget: promoting a seed writes a commitment or a goal,
 * so Today, Upcoming and the memory list are all now out of date. A screen
 * that showed the seed as promoted while Today still had nothing on it would
 * be the app disagreeing with itself about what just happened.
 */
/**
 * The seed was settled or removed elsewhere (CA5.5): a 409 `seed_resolved`, or
 * a 404 for the seed itself — not a module that is off, which is a 404 too.
 */
export function isSeedGoneElsewhere(error: unknown): boolean {
  return error instanceof ConflictError || (error instanceof NotFoundError && !(error instanceof FeatureUnavailableError));
}

function useSeedMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const client = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.seeds(uid) });
      void client.invalidateQueries({ queryKey: ['user', uid, 'commitments'] });
    },
    // The list on screen is stale: re-read it, so the card leaves instead of
    // failing the same way on every retry (CA5.5).
    onError: error => {
      if (isSeedGoneElsewhere(error)) void client.invalidateQueries({ queryKey: queryKeys.seeds(uid) });
    },
    // A seed promoted to a goal is a memory record.
    onSettled: (_result, error) => settleMemoryWrite(client, uid, error),
  });
}

/**
 * Keeps a seed the person picked in Review.
 *
 * Unlike the capture confirm, this one *is* safe to retry: the server derives
 * the document id from the request, so a second POST replays the first seed
 * rather than writing a twin. #157's "confirm is never retried" rule is about
 * writing somebody's commitments without them present, which this is not.
 */
export function useKeepSeed() {
  return useSeedMutation((input: { proposalId: string; seedItemId: string; revision?: number }) => keepProposedSeed(input));
}

export function usePatchSeed() {
  return useSeedMutation((input: { id: string; status?: SeedStatus; revisitAt?: string | null; summary?: string }) => {
    const { id, ...patch } = input;
    return patchSeed(id, patch);
  });
}

export function usePromoteSeed() {
  return useSeedMutation((input: { id: string; target: 'commitment' | 'goal' }) =>
    promoteSeed(input.id, input.target));
}

export function useDeleteSeed() {
  return useSeedMutation((id: string) => deleteSeed(id));
}
