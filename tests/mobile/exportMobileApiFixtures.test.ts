/**
 * The mobile client's contract, taken from the routes themselves.
 *
 * UC-1.R4 (#157) needs Zod schemas for every `/api/mobile` call the React
 * Native app makes. Written by hand from the issue's tables, those schemas
 * would be a second, drifting description of the backend — and the issue's own
 * tables are already stale in places (the next-step decision takes a whole
 * `proposal` object, not a bare `proposalId`).
 *
 * So this file does not describe the contract. It *invokes* each route handler
 * in-process, exactly as `mobileApiRoutes.test.ts` does, and writes what comes
 * back to `mobile/src/api/__fixtures__/*.json`. The RN Jest suite then parses
 * every fixture with the schema the app ships. A backend change that alters a
 * response makes this file rewrite a fixture, and the mobile suite fails until
 * the schema follows — which is the only way schema drift can be caught by CI
 * rather than by a user.
 *
 * It asserts as well as writes: a fixture that came back empty, or from an
 * error path, would otherwise be recorded as the contract.
 *
 * ── Why the values are normalised ────────────────────────────────
 *
 * Every response carries a fresh uuid and a `new Date()`, so a raw dump
 * rewrites all nineteen files on every run. That would make the diff pure
 * noise and hide the one thing this file exists to surface: a *shape* that
 * changed. `stabilise` replaces ids and instants with deterministic stand-ins
 * of the same form, so a fixture only changes when the contract does.
 *
 * Nothing here changes backend behaviour. It only reads it.
 */
import { seedLiveAccount } from '../support/liveAccount.ts';
import { MAX_IMPORT_LENGTH } from '../../src/profile/aiContextImportContracts.ts';
import { instantFromLocal } from '../../src/extraction/timeLexicon.ts';
import { compareByCodePoint } from '../../lib/planning/shared/compare.ts';
import { saveReminderSettings } from '../../lib/services/mobile/reminderSettingsService.ts';
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTrustAction, getOrCreateTrust } from '../../lib/pilot/pilotTrustStore.ts';
import { createPilotAuditEvent } from '../../lib/pilot/closedPilotControls.ts';
import { setRecommendationConsent } from '../../lib/consents/recommendationConsentService.ts';
import { createStorageFeedbackEventStore } from '../../lib/feedback/feedbackEventStore.ts';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { getStorage, resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { COMMITMENTS, EVENTS, docIdForKey, footballClubSyncStateDoc, userDoc, userSubDoc, WATCHER_EVENTS, WATCHER_PROPOSALS, WATCHERS, ICS_FEEDS, ICS_FEED_ITEMS } from '../../lib/storage/paths.ts';
import { setPersonalizationConsent } from '../../lib/consents/personalizationConsentService.ts';
import { POST as memorySuggestionPost } from '../../src/app/api/mobile/memory/suggestions/[ruleId]/route.ts';
import { GET as financialContextGet } from '../../src/app/api/mobile/financial/context/route.ts';
import {
  GET as financialManualGet,
  PUT as financialManualPut,
} from '../../src/app/api/mobile/financial/manual/route.ts';
import {
  GET as financialConnectionGet,
  POST as financialConnectionPost,
} from '../../src/app/api/mobile/financial/connection/route.ts';
import { PUT as personalizationConsentPut } from '../../src/app/api/mobile/consents/personalization/route.ts';
import { installFakeAuth, tokenFor, uidFor, type FakeAuthControls } from '../support/fakeAuth.ts';
import { configureCommandService } from '../../lib/services/commandService.ts';
import { applyCommand as applyDomainCommand, createEmptyDomainState, type Command } from '../../src/domain/stateMachine.ts';
import { applyParticipantCommands, persistParticipantState, readParticipantState } from '../../lib/services/mobile/participantState.ts';
import { POST as capturePost } from '../../src/app/api/mobile/capture/route.ts';
import { POST as confirmPost } from '../../src/app/api/mobile/capture/confirm/route.ts';
import { GET as captureKindsGet } from '../../src/app/api/mobile/capture/kinds/route.ts';
import { createManualMemory } from '../../lib/services/mobile/memoryService.ts';
import { POST as clarifyPost } from '../../src/app/api/mobile/capture/clarify/route.ts';
import { POST as sharePost } from '../../src/app/api/mobile/capture/share/route.ts';
import { POST as chatPost } from '../../src/app/api/mobile/capture/chat/route.ts';
import { createStorageCaptureProposalStore } from '../../lib/services/captureBoundary/proposalStore.ts';
import { createWeeklyBlock } from '../../lib/weeklyBlocks/weeklyBlockService.ts';
import { GET as todayGet } from '../../src/app/api/mobile/commitments/today/route.ts';
import { GET as upcomingGet } from '../../src/app/api/mobile/commitments/upcoming/route.ts';
import {
  DELETE as commitmentDelete,
  GET as commitmentGet,
  PATCH as commitmentPatch,
} from '../../src/app/api/mobile/commitments/[id]/route.ts';
import { POST as actionPost } from '../../src/app/api/mobile/commitments/[id]/actions/route.ts';
import { GET as unhandledGet, POST as unhandledPost } from '../../src/app/api/mobile/commitments/unhandled/route.ts';
import { commitmentValidator } from '../../lib/services/mobile/commitmentValidator.ts';
import { GET as activityGet } from '../../src/app/api/mobile/activity/route.ts';
import { GET as activitySummaryGet } from '../../src/app/api/mobile/activity/summary/route.ts';
import { GET as nextStepGet } from '../../src/app/api/mobile/recommendations/next-step/route.ts';
import { POST as nextStepActionPost } from '../../src/app/api/mobile/recommendations/next-step/actions/route.ts';
import { POST as smallStepPost } from '../../src/app/api/mobile/recommendations/next-step/small-step/route.ts';
import { takeSmallStep } from '../../lib/services/mobile/smallStepService.ts';
import { GET as trustGet, POST as trustPost } from '../../src/app/api/mobile/pilot/trust/route.ts';
import { GET as backgroundActivityHistoryGet } from '../../src/app/api/mobile/trust/background-activity/history/route.ts';
import { GET as feedbackHistoryGet } from '../../src/app/api/mobile/feedback/history/route.ts';
import { POST as feedbackRevokePost } from '../../src/app/api/mobile/feedback/[id]/revoke/route.ts';
import { POST as alphaFeedbackPost } from '../../src/app/api/mobile/alpha/feedback/route.ts';
import { POST as analyticsPost } from '../../src/app/api/mobile/analytics/route.ts';
import { GET as consentsGet, POST as consentsPost } from '../../src/app/api/mobile/consents/route.ts';
import { PUT as aiConsentPut } from '../../src/app/api/mobile/consents/ai-processing/route.ts';
import { PUT as recommendationConsentPut } from '../../src/app/api/mobile/consents/recommendations/route.ts';
import { GET as profileGet } from '../../src/app/api/mobile/profile/route.ts';
import { PUT as routinePut } from '../../src/app/api/mobile/profile/routine/route.ts';
import { POST as describePost } from '../../src/app/api/mobile/profile/describe/route.ts';
import { POST as describeConfirmPost } from '../../src/app/api/mobile/profile/describe/confirm/route.ts';
import { POST as importPost } from '../../src/app/api/mobile/profile/import/route.ts';
import { POST as importConfirmPost } from '../../src/app/api/mobile/profile/import/confirm/route.ts';
import { POST as meetingPreparePost } from '../../src/app/api/mobile/meetings/prepare/route.ts';
import {
  DELETE as memoryDeleteAll,
  GET as memoryGet,
  POST as memoryPost,
} from '../../src/app/api/mobile/memory/route.ts';
import {
  DELETE as memoryDelete,
  PATCH as memoryPatch,
} from '../../src/app/api/mobile/memory/[id]/route.ts';
import {
  AI_CONSENT_VERSION,
  MEMORY_TRANSLATION_DISCLOSURE_VERSION,
  PERSONALIZATION_CONSENT_VERSION,
  RECOMMENDATION_CONSENT_VERSION,
} from '../../src/contracts/v1/consentContracts.ts';
import { setMemoryTranslationDependenciesForTests } from '../../lib/services/mobile/memoryTranslation.ts';
import { GET as planGet } from '../../src/app/api/mobile/plans/[date]/route.ts';
import { GET as planCauseGet } from '../../src/app/api/mobile/plans/[date]/cause/route.ts';
import { POST as planActionPost } from '../../src/app/api/mobile/plans/[date]/actions/route.ts';
import { POST as planRegeneratePost } from '../../src/app/api/mobile/plans/[date]/regenerate/route.ts';
import { POST as planBuildPost } from '../../src/app/api/mobile/plans/[date]/build/route.ts';
import { POST as planOpenedPost } from '../../src/app/api/mobile/plans/[date]/opened/route.ts';
import { GET as planWeekGet, POST as planWeekPost } from '../../src/app/api/mobile/plans/week/route.ts';
import { POST as planWeekAcceptPost } from '../../src/app/api/mobile/plans/week/accept/route.ts';
import type { WatcherFireEvent } from '../../src/contracts/v1/watcherContracts.ts';
import { GET as goalExecutionGet } from '../../src/app/api/mobile/goals/[goalId]/execution/route.ts';
import { POST as goalGeneratePost } from '../../src/app/api/mobile/goals/[goalId]/execution/generate/route.ts';
import { POST as goalConfirmPost } from '../../src/app/api/mobile/goals/[goalId]/execution/confirm/route.ts';
import { POST as goalRegeneratePost } from '../../src/app/api/mobile/goals/[goalId]/execution/regenerate/route.ts';
import { PATCH as goalNodePatch } from '../../src/app/api/mobile/goals/[goalId]/execution/nodes/[nodeId]/route.ts';
import { POST as goalPlanGeneratePost } from '../../src/app/api/mobile/goals/[goalId]/plan/generate/route.ts';
import { POST as goalPlanRegeneratePost } from '../../src/app/api/mobile/goals/[goalId]/plan/regenerate/route.ts';
import { GET as goalPlanGet } from '../../src/app/api/mobile/goals/[goalId]/plan/route.ts';
import { PATCH as goalPlanEditPatch } from '../../src/app/api/mobile/goals/[goalId]/plans/[planId]/route.ts';
import { POST as goalPlanApprovePost } from '../../src/app/api/mobile/goals/[goalId]/plans/[planId]/approve/route.ts';
import { PATCH as goalPlanTimePatch } from '../../src/app/api/mobile/goals/[goalId]/plans/[planId]/times/[stepId]/route.ts';
import { POST as goalPlanConfirmPost } from '../../src/app/api/mobile/goals/[goalId]/plans/[planId]/confirm/route.ts';
import { POST as goalPlanTimesBatchPost } from '../../src/app/api/mobile/goals/[goalId]/plans/[planId]/times/batch/route.ts';
import { POST as goalPlanLaterPost } from '../../src/app/api/mobile/goals/[goalId]/plans/[planId]/later/[weekIndex]/times/route.ts';
import { GET as goalPlansUpcomingGet } from '../../src/app/api/mobile/goals/plans/upcoming/route.ts';
import { POST as goalStatementPreviewPost } from '../../src/app/api/mobile/goals/from-statement/preview/route.ts';
import { POST as goalStatementAcceptPost } from '../../src/app/api/mobile/goals/from-statement/accept/route.ts';
import { RECORDED_GOAL_STEPS_G1, seedGoal, SPLITTABLE_GOAL, UAT_GOAL } from '../goalGraph/goalGraphSupport.ts';
import { GET as planSettingsGet, PUT as planSettingsPut } from '../../src/app/api/mobile/settings/plan/route.ts';
import { GET as calendarSettingsGet, PUT as calendarSettingsPut } from '../../src/app/api/mobile/settings/calendar/route.ts';
import {
  DELETE as calendarLinkDelete,
  PUT as calendarLinkPut,
} from '../../src/app/api/mobile/commitments/[id]/device-calendar-link/route.ts';
import {
  DELETE as calendarBusyDelete,
  GET as calendarBusyGet,
  POST as calendarBusyPost,
} from '../../src/app/api/mobile/calendar/busy/route.ts';
import {
  DELETE as calendarManualDelete,
  GET as calendarManualGet,
  POST as calendarManualPost,
} from '../../src/app/api/mobile/calendar/manual/route.ts';
import { busyBlockId, replaceBusyBlocks } from '../../lib/calendar/busyBlocks.ts';
import {
  handleCreateFeed,
  handleDeadlineDecision,
  handleDeleteFeed,
  handleListFeeds,
  handleRefreshFeed,
  handleUpdateFeed,
} from '../../lib/calendar/icsFeedRoutes.ts';
import { createInMemoryKms } from '../../lib/security/inMemoryKms.ts';
import {
  GET as reminderSettingsGet,
  PUT as reminderSettingsPut,
} from '../../src/app/api/mobile/settings/reminders/route.ts';
import { POST as hardReceiptsPost } from '../../src/app/api/mobile/reminders/receipts/route.ts';
import { POST as devicesPost } from '../../src/app/api/mobile/devices/route.ts';
import { DELETE as deviceDelete } from '../../src/app/api/mobile/devices/[installationId]/route.ts';
import { GET as accountExportGet } from '../../src/app/api/mobile/account/export/route.ts';
import { POST as accountResumePost } from '../../src/app/api/mobile/account/resume/route.ts';
import { GET as googleStatusGet } from '../../src/app/api/mobile/integrations/google/route.ts';
import { POST as googleConnectPost } from '../../src/app/api/mobile/integrations/google/connect/route.ts';
import { POST as googleCallbackPost } from '../../src/app/api/mobile/integrations/google/callback/route.ts';
import { POST as googleDisconnectPost } from '../../src/app/api/mobile/integrations/google/disconnect/route.ts';
import {
  GET as googleCalendarGet,
  POST as googleCalendarPost,
} from '../../src/app/api/mobile/integrations/google/calendar/route.ts';
import { POST as googleGmailScanPost } from '../../src/app/api/mobile/integrations/google/gmail/scan/route.ts';
import { GET as intelligenceInboxGet, POST as intelligenceStatementPost } from '../../src/app/api/mobile/intelligence/route.ts';
import { POST as intelligenceGeneratePost } from '../../src/app/api/mobile/intelligence/generate/route.ts';
import { POST as intelligenceObservationPost } from '../../src/app/api/mobile/intelligence/observations/[id]/route.ts';
import { GET as intelligenceMonitorGet, POST as intelligenceMonitorPost } from '../../src/app/api/mobile/intelligence/sources/gmail/monitor/route.ts';
import { GET as intelligenceGmailScanGet, POST as intelligenceGmailScanPost } from '../../src/app/api/mobile/intelligence/sources/gmail/scan/route.ts';
import { GET as intelligenceAddedGet } from '../../src/app/api/mobile/intelligence/added/route.ts';
import { DELETE as intelligenceAddedDelete } from '../../src/app/api/mobile/intelligence/added/[autoAddId]/route.ts';
import { semanticPrompt } from '../../lib/intelligence/semantic.ts';
import { POST as googleDrivePickerPost } from '../../src/app/api/mobile/integrations/google/drive/picker/route.ts';
import { POST as googleDriveImportPost } from '../../src/app/api/mobile/integrations/google/drive/import/route.ts';
import { googleRuntime, resetGoogleRuntimeForTests, setGoogleRuntimeForTests } from '../../lib/integrations/google/googleRuntime.ts';
import { shareLlmProvider } from '../../lib/llm/shareProvider.ts';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_PICKER_KEY, FAKE_REDIRECT, FakeGoogle } from '../support/fakeGoogle.ts';
import { EMAIL_BATCH_SYSTEM_INSTRUCTION, EMAIL_SYSTEM_INSTRUCTION } from '../../lib/services/share/prompts/emailPrompt.ts';
import { DOCUMENT_SYSTEM_INSTRUCTION } from '../../lib/services/share/prompts/documentPrompt.ts';
import {
  GET as readinessHealthGet,
  POST as readinessHealthPost,
} from '../../src/app/api/mobile/readiness/route.ts';
import { buildHealthKitReadinessSnapshot } from '../../lib/integrations/readiness/healthkit.ts';
import { LLMUnavailableError, resetProviderForTests } from '../../src/extraction/llm/index.ts';
import { setCaptureChatDependenciesForTests } from '../../lib/services/captureChat/captureChatService.ts';
import {
  buildAndStoreDailyPlan,
  claimDueDelivery,
  savePlanSettings,
} from '../../lib/services/dailyPlan/dailyPlanService.ts';
import { appendPlanEvent, planPath, readStoredPlan, storePlanProposal } from '../../lib/services/dailyPlan/planStore.ts';
import { diffPlans } from '../../lib/planning/scheduler/index.ts';
import { GET as readinessGet, PUT as readinessPut } from '../../src/app/api/mobile/readiness/route.ts';
import { GET as watchersGet, POST as watchersPost } from '../../src/app/api/mobile/watchers/route.ts';
import { GET as footballGet } from '../../src/app/api/mobile/football/route.ts';
import { GET as backgroundActivityGet } from '../../src/app/api/mobile/trust/background-activity/route.ts';
import { POST as watcherPausePost } from '../../src/app/api/mobile/watchers/[id]/pause/route.ts';
import { GET as watcherProposalsGet } from '../../src/app/api/mobile/watchers/proposals/route.ts';
import { POST as watcherProposalDecide } from '../../src/app/api/mobile/watchers/proposals/[id]/route.ts';
import { GET as weeklyBlocksGet, POST as weeklyBlocksPost } from '../../src/app/api/mobile/weekly-blocks/route.ts';
import { DELETE as weeklyBlockDelete, PATCH as weeklyBlockPatch } from '../../src/app/api/mobile/weekly-blocks/[id]/route.ts';
import { GET as weeklyOccurrencesGet } from '../../src/app/api/mobile/weekly-blocks/occurrences/route.ts';
import {
  addCommitment as addM4bCommitment,
  addDeviceBusy as addM4bDeviceBusy,
  addEvent as addM4bEvent,
  at as atM4b,
  begin as beginM4b,
  call as callM4b,
  end as endM4b,
  readerSeam as m4bReaderSeam,
  fixture as m4bFixture,
  follow as followM4b,
  kickoff as m4bKickoff,
  moveCommitment as moveM4bCommitment,
  plusMinutes as plusM4bMinutes,
  project as projectM4b,
  putFixtures as putM4bFixtures,
  say as sayM4b,
  TODAY as M4B_TODAY,
} from '../acceptance/m4b/support.ts';
import {
  CHOICE_HEADER as M5A_CHOICE_HEADER,
  begin as beginM5a,
  beginGoogle as beginM5aGoogle,
  callWith as callM5a,
  connectGoogle as connectM5aGoogle,
  currentStorage as m5aStorage,
  end as endM5a,
  grantCalendarConsent as grantM5aCalendarConsent,
  semanticModel as m5aSemanticModel,
  setM5aSwitches,
} from '../acceptance/m5a/support.ts';
import {
  addCommitment as addM5bCommitment,
  addRows as addM5bRows,
  begin as beginM5b,
  call as callM5b,
  checkInOk as checkInM5b,
  currentStorage as m5bStorage,
  end as endM5b,
  grantRecommendations as grantM5bRecommendations,
  plusMinutes as plusM5bMinutes,
  scriptedModel as m5bModel,
  useSummaryModel as useM5bSummaryModel,
} from '../acceptance/m5b/support.ts';
import {
  addCommitment as addM6Commitment,
  begin as beginM6,
  call as callM6,
  end as endM6,
} from '../acceptance/m6/support.ts';
import { commitmentBaselineFingerprint } from '../../lib/intelligence/autoAdds.ts';
import { createStorageRuntimeMemoryStore } from '../../lib/runtimeMemory/runtimeMemoryStore.ts';
import { deleteMemory } from '../../lib/services/mobile/memoryService.ts';
import { reserveCall as reserveM5bCall } from '../../lib/llm/usageGuard.ts';
import {
  NOW as M5B2A_NOW,
  TODAY as M5B2A_TODAY,
  acceptPlanRoute as acceptM5b2aPlan,
  begin as beginM5b2a,
  call as callM5b2a,
  currentStorage as m5b2aStorage,
  end as endM5b2a,
  grantPersonalization as grantM5b2aPersonalization,
  outcomeObservation as addM5b2aOutcome,
  threeTasks as addM5b2aTasks,
} from '../acceptance/m5b2a/support.ts';
import {
  begin as beginM5b2b2,
  callWith as callM5b2b2,
  droppedThenReadded as addM5b2b2Readd,
  end as endM5b2b2,
  scan as scanM5b2b2,
} from '../acceptance/m5b2b2/support.ts';

const BASE = 'http://127.0.0.1:4321';
const REFERENCE_TIME = '2026-08-09T08:00:00.000Z';
/**
 * The clock the goal-plan and chat-edit fixtures are recorded at. Those routes
 * read the server clock (`new Date()`) rather than a `referenceTime`, so a
 * day-of-week or a calendar date in their output follows the day the export
 * runs. Pinning them to the Saturday the committed fixtures were recorded on
 * keeps every date and weekday fixed, so only real changes move the files.
 */
const FIXTURE_NOW = '2026-10-24T12:00:00.000Z';

/**
 * The due date the PATCH fixture is recorded with (#352).
 *
 * Every other time here is handed to a route as `referenceTime`, so a literal
 * is safe. PATCH reads the real clock and refuses a past `dueDate`, so this
 * one is an offset from a reference taken at load. `stabilise` rewrites it to
 * `STABLE_INSTANT` before it is written, so the recorded contract stays
 * byte-identical between runs — a clock-relative input, a deterministic file.
 */
const WALL_CLOCK = new Date();
const PATCHED_DUE_DATE = new Date(WALL_CLOCK.getTime() + 72 * 3_600_000).toISOString();
const USER = uidFor('FixtureUser');
const GOAL_USER = uidFor('GoalFixtureUser');
/**
 * «حضّرني» (CL5a) records under its own account, so its proposals and its
 * daily counter change no other fixture — the account export in particular.
 */
const MEETING_USER = uidFor('MeetingFixtureUser');
/** The all-day deadline (FX3) records under its own account, so no list or count fixture moves. */
const DEADLINE_USER = uidFor('DeadlineFixtureUser');
const WEEKLY_USER = uidFor('WeeklyFixtureUser');
/** Weekly fixed blocks («ثابت أسبوعي») record under their own account, so no list, count or export fixture moves. */
const WEEKLY_BLOCK_USER = uidFor('WeeklyBlockFixtureUser');
/** The capture chat «احكيها» (2026-09-30) records under its own account, so no list, count or export fixture moves. */
const CHAT_USER = uidFor('ChatFixtureUser');
/** Contract-v8 records use their own account so their new canonical rows do not move legacy fixtures. */
const CAPTURE_KINDS_USER = uidFor('CaptureKindsFixtureUser');
/** «ما اتصرّفت فيها» (lane E2): its own account, so no other fixture reads its items. */
const UNHANDLED_USER = uidFor('UnhandledFixtureUser');
/** «الكل» (sim-1120 D): an account with one open commitment and one dropped today. */
const DROPPED_LIST_USER = uidFor('DroppedListFixtureUser');

/**
 * An appointment that ended and a deadline that passed before `REFERENCE_TIME`,
 * plus an undated task that is never in the place. Fixed instants, so the
 * fixtures move only when the shape does.
 */
function unhandledFixtureState() {
  const state = createEmptyDomainState();
  const base = {
    kind: 'task', description: null, person: null, status: 'active',
    priority: { level: 'normal', source: 'default', pressureAllowed: false, pressureLevel: 'none' },
    category: null, categorySource: 'inferred', currentAckState: 'not_seen', postponedUntil: null,
    createdAt: '2026-08-01T08:00:00.000Z', updatedAt: '2026-08-01T08:00:00.000Z',
    confirmedAt: '2026-08-01T08:00:00.000Z', completedAt: null, droppedAt: null,
  } as const;
  const timeSpec = { endAt: null, remindAt: null, allDay: false, timezone: 'Asia/Jerusalem' } as const;
  state.commitments['fixture-unhandled-meeting'] = {
    ...base, id: 'fixture-unhandled-meeting', title: 'Meeting with Sami',
    timeSpec: { ...timeSpec, kind: 'scheduled_event', dueAt: '2026-08-08T07:00:00.000Z', endAt: '2026-08-08T08:00:00.000Z', itemKind: 'event' },
  } as never;
  state.commitments['fixture-unhandled-deadline'] = {
    ...base, id: 'fixture-unhandled-deadline', title: 'Hand in the report',
    timeSpec: { ...timeSpec, kind: 'due_by', dueAt: '2026-08-07T15:00:00.000Z', deadline: 'explicit' },
  } as never;
  state.commitments['fixture-unhandled-task'] = {
    ...base, id: 'fixture-unhandled-task', title: 'Buy milk',
    timeSpec: { ...timeSpec, kind: 'unscheduled', dueAt: null },
  } as never;
  return state;
}
/** A chat proposal that lands on a weekly block (owner request 2026-09-30), under its own account for the same reason. */
const CHAT_CONFLICT_USER = uidFor('ChatConflictFixtureUser');
/** M4a fixtures stay isolated from the existing goal and capture histories. */
const M4A_GOAL_USER = uidFor('M4aGoalFixtureUser');
const M4A_CAPTURE_USER = uidFor('M4aCaptureFixtureUser');

/**
 * A block's `startsOn` is a local date derived from the real clock (the first
 * of its weekdays on or after today), so it is pinned to the reference day —
 * by key, and only there.
 */
function pinStartsOn(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pinStartsOn);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      key === 'startsOn' && typeof item === 'string' ? STABLE_DAY : pinStartsOn(item),
    ]));
  }
  return value;
}
const pinWeekly = (body: Record<string, unknown>) => pinStartsOn(body) as Record<string, unknown>;

/** Keep `understood` references pointing at the ids stabilise assigned to their item/seed. */
function pinCaptureUnderstanding(live: Record<string, unknown>, stable: Record<string, unknown>): Record<string, unknown> {
  type Entity = { pointId?: string };
  type Proposal = {
    items?: Array<Entity & { itemId: string }>;
    seeds?: Array<Entity & { seedItemId: string }>;
    habits?: Array<Entity & { habitItemId: string }>;
    goals?: Array<Entity & { goalItemId: string }>;
    understood?: Array<Record<string, unknown>>;
  };
  const pin = (liveProposal: Proposal | null | undefined, stableProposal: Proposal | null | undefined): Proposal | null | undefined => {
    if (!liveProposal || !stableProposal || !Array.isArray(liveProposal.understood)) return stableProposal;
    const itemIds = new Map((liveProposal.items ?? []).map((item, index) => [item.itemId, stableProposal.items?.[index]?.itemId]));
    const seedIds = new Map((liveProposal.seeds ?? []).map((seed, index) => [seed.seedItemId, stableProposal.seeds?.[index]?.seedItemId]));
    const habitIds = new Map((liveProposal.habits ?? []).map((habit, index) => [habit.habitItemId, stableProposal.habits?.[index]?.habitItemId]));
    const goalIds = new Map((liveProposal.goals ?? []).map((goal, index) => [goal.goalItemId, stableProposal.goals?.[index]?.goalItemId]));
    const pointIds = new Map([
      ...(liveProposal.items ?? []).map((item, index) => [item.pointId, stableProposal.items?.[index]?.pointId] as const),
      ...(liveProposal.seeds ?? []).map((seed, index) => [seed.pointId, stableProposal.seeds?.[index]?.pointId] as const),
      ...(liveProposal.habits ?? []).map((habit, index) => [habit.pointId, stableProposal.habits?.[index]?.pointId] as const),
      ...(liveProposal.goals ?? []).map((goal, index) => [goal.pointId, stableProposal.goals?.[index]?.pointId] as const),
    ].filter((entry): entry is [string, string] => typeof entry[0] === 'string' && typeof entry[1] === 'string'));
    return {
      ...stableProposal,
      understood: liveProposal.understood.map((livePoint) => {
        const point = typeof livePoint.pointId === 'string'
          ? { ...livePoint, pointId: pointIds.get(livePoint.pointId) }
          : { ...livePoint };
        if (typeof livePoint?.itemId === 'string') return { ...point, itemId: itemIds.get(livePoint.itemId) };
        if (typeof livePoint?.seedItemId === 'string') return { ...point, seedItemId: seedIds.get(livePoint.seedItemId) };
        if (typeof livePoint?.habitItemId === 'string') return { ...point, habitItemId: habitIds.get(livePoint.habitItemId) };
        if (typeof livePoint?.goalItemId === 'string') return { ...point, goalItemId: goalIds.get(livePoint.goalItemId) };
        return point;
      }),
    };
  };
  const topLevel = pin(live as Proposal, stable as Proposal) as Record<string, unknown>;
  if (!live.proposal || !stable.proposal) return topLevel;
  return { ...topLevel, proposal: pin(live.proposal as Proposal, stable.proposal as Proposal) };
}

/** Stabilise ids without counting their repeated references in `understood` as new ids. */
function withoutCaptureUnderstanding(body: Record<string, unknown>): Record<string, unknown> {
  const topLevel = Array.isArray(body.understood)
    ? Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'understood'))
    : body;
  if (!body.proposal || typeof body.proposal !== 'object' || Array.isArray(body.proposal)) return topLevel;
  const nested = body.proposal as Record<string, unknown>;
  const proposal = Array.isArray(nested.understood)
    ? Object.fromEntries(Object.entries(nested).filter(([key]) => key !== 'understood'))
    : nested;
  return { ...topLevel, proposal };
}
const APPOINTMENT_DAY_USER = uidFor('AppointmentDayFixtureUser');
/** A block three hours from the real clock: the route refuses one that has started. */
function meetingBlock(): { startAt: string; endAt: string } {
  const start = Date.now() + 3 * 3_600_000;
  return { startAt: new Date(start).toISOString(), endAt: new Date(start + 45 * 60_000).toISOString() };
}
/** The live run's note (CL5a-live-run-round1b.txt): a day for the follow-up, and no clock time. */
const MEETING_NOTE = 'اجتماع بكرا مع مدير القسم عن ميزانية الربع الجاي، وبدو يشوف ليش المصاريف زادت.\nبدي أراجع جدول المصاريف تبع آخر ٣ شهور وأطبع التقرير قبل ما أفوت.\nبعد الاجتماع لازم أبعت الملخص لسامي يوم الأحد الصبح.';

/** The local day `days` after an instant, in Jerusalem. */
function jerusalemDay(instant: string, days = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.parse(instant) + days * 86_400_000));
}

/**
 * Keeps what a meeting-prep response says about itself (CL5a M-5).
 *
 * `stabilise` renumbers every uuid it meets and collapses every instant to one
 * value, which records a response the server never sends: `prep.itemId` stops
 * naming the first item, and the prep step's reminder, its due time and the
 * meeting's start all read as the same instant. Here the relations are put
 * back: the id, and every instant and day as an offset from the stable start.
 */
function pinMeetingPrep(live: Record<string, unknown>, stable: Record<string, unknown>): Record<string, unknown> {
  const liveProposal = live.proposal as { items: Array<{ resolvedTime: string | null; resolvedDate?: string }> };
  const liveStart = Date.parse((live.prep as { startAt: string }).startAt);
  const stableStart = Date.parse(STABLE_INSTANT);
  const shift = (instant: string | null) => (instant === null ? null : new Date(stableStart + Date.parse(instant) - liveStart).toISOString());
  const startDay = jerusalemDay(new Date(liveStart).toISOString());
  const shiftDay = (day: string) => jerusalemDay(STABLE_INSTANT, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${startDay}T00:00:00Z`)) / 86_400_000));
  const proposal = stable.proposal as { items: Array<Record<string, unknown>> };
  const prep = live.prep as Record<string, string | null>;
  return {
    ...stable,
    proposal: {
      ...proposal,
      items: proposal.items.map((item, index) => ({
        ...item,
        resolvedTime: shift(liveProposal.items[index]!.resolvedTime),
        ...(liveProposal.items[index]!.resolvedDate ? { resolvedDate: shiftDay(liveProposal.items[index]!.resolvedDate!) } : {}),
      })),
    },
    prep: {
      ...(stable.prep as Record<string, unknown>),
      itemId: proposal.items[0]!.itemId,
      remindAt: shift(prep.remindAt),
      dueAt: shift(prep.dueAt),
      startAt: shift(prep.startAt),
      endAt: shift(prep.endAt),
    },
  };
}

// The reproducibility test points this at a scratch directory so it can export
// twice without touching the tracked files.
const FIXTURES = process.env.MAYBESITTER_FIXTURE_DIR ?? join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'mobile',
  'src',
  'api',
  '__fixtures__',
);
mkdirSync(FIXTURES, { recursive: true });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED_ID = /^(next-step|fbk|incident|flag)[-_][0-9a-f]+$/i;
/** `mem_<uuid>` — a runtime memory id (#167). Keeps its prefix and its shape. */
const MEMORY_ID = /^mem_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * `wtc_<uuid>` — a watcher id (#525). Keeps its prefix and its shape; an id
 * this file already wrote as a stable literal is left exactly as it is.
 */
const WATCHER_ID = /^wtc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STABLE_WATCHER_ID = /^wtc_00000000-0000-4000-8000-\d{12}$/;
/**
 * `device:<uuid>` — a calendar source id minted per registration with
 * `randomUUID()` (lib/calendar/calendarChoice.ts). Keeps its prefix and shape.
 */
const DEVICE_SOURCE_ID = /^device:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const STABLE_INSTANT = '2026-08-09T09:00:00.000Z';
/**
 * A daily-action counter in the export (`users/{uid}/usage/<action>-<yyyy-mm-dd>`,
 * written by the export route's own rate limit, `reserveDailyAction`). Its id
 * and its `date` field carry the real day the test ran, so they are pinned to
 * the reference day — and only they: see `stabiliseDailyCounters`.
 */
const DAILY_COUNTER_ID = /^([a-z][a-z0-9_]*)-(\d{4}-\d{2}-\d{2})$/;
const STABLE_DAY = '2026-08-09';

/**
 * Pins the day in the export's daily usage counters, by shape and by place.
 *
 * Only documents in `collections.usage` whose id is `<action>-<yyyy-mm-dd>`
 * are touched: the id's day, and a `date` field equal to that same day. Every
 * other string in the export — including one that happens to be today's date —
 * is recorded as the route returned it. Keyed on the id's own day rather than
 * on "today", so a run that crosses midnight records the same file.
 */
function stabiliseDailyCounters(body: Record<string, unknown>): Record<string, unknown> {
  const collections = body.collections as Record<string, unknown> | undefined;
  const usage = collections?.usage;
  if (!Array.isArray(usage)) return body;
  const pinned = usage.map((doc: { id?: unknown; data?: Record<string, unknown> }) => {
    const match = typeof doc?.id === 'string' ? DAILY_COUNTER_ID.exec(doc.id) : null;
    if (!match) return doc;
    const day = match[2]!;
    const data = doc.data && doc.data.date === day ? { ...doc.data, date: STABLE_DAY } : doc.data;
    return { ...doc, id: `${match[1]}-${STABLE_DAY}`, data };
  });
  return { ...body, collections: { ...collections, usage: pinned } };
}

/**
 * M3b writes several proposals under random UUID paths before exporting them.
 * Sort those collections by their stable meaning, and pin UUIDs used as map
 * keys (which the value-only `stabilise` walk cannot see).
 */
function pinCaptureKindsExport(body: Record<string, unknown>): Record<string, unknown> {
  type ExportDoc = { data?: Record<string, unknown> };
  const pinned = stabiliseDailyCounters(body);
  const collections = pinned.collections as Record<string, unknown> | undefined;
  if (!collections) return pinned;
  const proposalKey = (doc: ExportDoc): string => {
    const contract = doc.data?.contract as Record<string, unknown> | undefined;
    const titles = (name: string, field: string) => (
      Array.isArray(contract?.[name])
        ? (contract[name] as Array<Record<string, unknown>>).map((item) => item[field] ?? '')
        : []
    );
    const order = contract?.entry === 'habit'
      ? 0
      : doc.data?.confirmedResult
        ? 1
        : titles('habits', 'title').length > 0
          ? 2
          : 3;
    return JSON.stringify([
      order, contract?.entry ?? '', contract?.status ?? '', contract?.revision ?? -1,
      titles('items', 'title'), titles('seeds', 'summary'), titles('habits', 'title'), titles('goals', 'title'),
      Boolean(doc.data?.confirmedResult), Boolean(doc.data?.editReceipt),
    ]);
  };
  const conversationKey = (doc: ExportDoc): string => JSON.stringify([
    doc.data?.entry === 'thought' ? 0 : 1, doc.data?.entry ?? '',
    Array.isArray(doc.data?.turns)
      ? (doc.data.turns as Array<Record<string, unknown>>).map((turn) => [turn.role ?? '', turn.text ?? ''])
      : [],
  ]);
  const sortDocs = (value: unknown, key: (doc: ExportDoc) => string): unknown => (
    Array.isArray(value)
      ? [...value].sort((left, right) => compareByCodePoint(key(left as ExportDoc), key(right as ExportDoc)))
      : value
  );
  const ordered = {
    ...pinned,
    collections: {
      ...collections,
      captureProposals: sortDocs(collections.captureProposals, proposalKey),
      captureConversations: sortDocs(collections.captureConversations, conversationKey),
    },
  };
  const keys = new Map<string, string>();
  const counters = new Map<string, number>();
  const pinKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(pinKeys);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => {
      if (!UUID.test(key)) return [key, pinKeys(item)];
      let stable = keys.get(key);
      if (!stable) {
        stable = stableId('10000000-0000-4000-8000-', 12, counters);
        keys.set(key, stable);
      }
      return [stable, pinKeys(item)];
    }));
  };
  return pinKeys(ordered) as Record<string, unknown>;
}
/**
 * A plan's `inputDigest` (#194): sha256 hex over the planning request, so it
 * moves with the capture's random commitment ids and would otherwise rewrite
 * the plan fixtures on every run.
 */
const DIGEST = /^[0-9a-f]{64}$/;
const STABLE_DIGEST = '0'.repeat(64);
/** M3b goal ids wrap a sha256 digest, while habit occurrences suffix one. */
const SHA_MEMORY_ID = /^mem_[0-9a-f]{64}$/i;
const SHA_HABIT_OCCURRENCE_ID = /^[0-9a-f]{64}(\.\d{4}-\d{2}-\d{2}\.\d+)$/i;

/** Stabilise the derived ids carried only by M3b's confirmation and export fixtures. */
function pinCaptureKindsDerivedIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pinCaptureKindsDerivedIds);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, pinCaptureKindsDerivedIds(item)]),
    );
  }
  if (typeof value !== 'string') return value;
  if (SHA_MEMORY_ID.test(value)) return `mem_${STABLE_DIGEST}`;
  const habitOccurrence = SHA_HABIT_OCCURRENCE_ID.exec(value);
  return habitOccurrence ? `${STABLE_DIGEST}${habitOccurrence[1]}` : value;
}

const pinCaptureKindsIds = (_live: Record<string, unknown>, stable: Record<string, unknown>): Record<string, unknown> => (
  pinCaptureKindsDerivedIds(stable) as Record<string, unknown>
);

/**
 * Replaces the values that differ between two identical runs, and only those.
 * An id keeps its shape — a uuid stays uuid-shaped — because the schemas and
 * the client both treat shape as part of the contract.
 */
function stabilise(value: unknown, counters: Map<string, number>, stableUuids = new Map<string, string>()): unknown {
  if (Array.isArray(value)) return value.map(item => stabilise(item, counters, stableUuids));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, stabilise(item, counters, stableUuids)]),
    );
  }
  if (typeof value !== 'string') return value;
  const stableUuid = (uuid: string): string => {
    // Keep consuming the legacy sequence for every occurrence so fixing a
    // repeated reference does not renumber unrelated ids later in the body.
    const next = stableId('00000000-0000-4000-8000-', 12, counters);
    const known = stableUuids.get(uuid);
    if (known) return known;
    stableUuids.set(uuid, next);
    return next;
  };
  if (INSTANT.test(value)) return value === REFERENCE_TIME ? value : STABLE_INSTANT;
  // An activity cursor names a record, `<instant>|<id>` (#201). Opaque to the
  // client, but it carries a real clock and a fresh id.
  const cursor = /^([^|]+)\|([^|]+)$/.exec(value);
  if (cursor && INSTANT.test(cursor[1]!) && UUID.test(cursor[2]!)) {
    return `${STABLE_INSTANT}|${stableUuid(cursor[2]!)}`;
  }
  if (DIGEST.test(value)) return STABLE_DIGEST;
  if (MEMORY_ID.test(value)) return `mem_${stableUuid(value.slice(4))}`;
  if (WATCHER_ID.test(value) && !STABLE_WATCHER_ID.test(value)) return `wtc_${stableUuid(value.slice(4))}`;
  if (DEVICE_SOURCE_ID.test(value)) return `device:${stableUuid(value.slice('device:'.length))}`;
  if (UUID.test(value)) return stableUuid(value);
  const prefixed = PREFIXED_ID.exec(value);
  if (prefixed) return `${prefixed[1]}${value.includes('_') ? '_' : '-'}${'0'.repeat(16)}`;
  return value;
}

/** A uuid-shaped id that is the same on every run, and unique within a run. */
function stableId(prefix: string, width: number, counters: Map<string, number>): string {
  const next = (counters.get(prefix) ?? 0) + 1;
  counters.set(prefix, next);
  return `${prefix}${String(next).padStart(width, '0')}`;
}

function request(path: string, options: { method?: string; body?: unknown; uid?: string } = {}): Request {
  const headers = new Headers({ authorization: `Bearer ${tokenFor(options.uid ?? USER)}` });
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`${BASE}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

/**
 * Ten things finished in Jerusalem, seven of them between 09:00 and 12:00,
 * spread over the last ten days of the real clock (the memory route reads it),
 * with personalization consent on. Each instant is found by asking `Intl` what
 * the wall clock read rather than by assuming an offset.
 */
async function seedFocusHabit(uid: string): Promise<void> {
  const nowMs = Date.now();
  const at = (daysAgo: number, hour: number, minute: number): string => {
    const base = new Date(nowMs - daysAgo * 86_400_000);
    for (let utcShift = -14; utcShift <= 14; utcShift += 1) {
      const candidate = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour - utcShift, minute));
      const shown = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hourCycle: 'h23' })
        .formatToParts(candidate).find(part => part.type === 'hour')!.value;
      if (Number(shown) === hour && candidate.getTime() < nowMs) return candidate.toISOString();
    }
    throw new Error('no instant');
  };
  await getStorage().set(userDoc(uid), { uid, timezone: 'Asia/Jerusalem' });
  await seedLiveAccount(uid); // the trust record this fixture's overwrite dropped (#772)
  const times: Array<[number, number, number]> = [
    [1, 9, 15], [2, 9, 40], [3, 10, 0], [5, 10, 30], [6, 11, 0], [8, 11, 20], [9, 11, 45],
    [4, 19, 5], [7, 20, 5], [10, 21, 5],
  ];
  for (let index = 0; index < times.length; index += 1) {
    const [daysAgo, hour, minute] = times[index]!;
    const id = `ev_growth_${index}`;
    await getStorage().set(userSubDoc(uid, EVENTS, id), {
      id, type: 'commitment_completed', at: at(daysAgo, hour, minute), aggregateId: `c_growth_${index}`, payload: {},
    });
  }
  await setPersonalizationConsent(uid, {
    state: 'granted',
    version: PERSONALIZATION_CONSENT_VERSION,
    at: new Date(nowMs - 60_000),
  });
}

/**
 * Six "Later"s, four of them an hour long — the shape R2 reads (UC-3.14,
 * #532). A defer's length is the gap between two instants, so unlike the focus
 * habit above this needs no wall clock and no zone.
 */
async function seedDeferHabit(uid: string): Promise<void> {
  const nowMs = Date.now();
  await getStorage().set(userDoc(uid), { uid, timezone: 'Asia/Jerusalem' });
  await seedLiveAccount(uid); // the trust record this fixture's overwrite dropped (#772)
  const durations = [60, 60, 180, 60, 180, 60];
  for (let index = 0; index < durations.length; index += 1) {
    const at = new Date(nowMs - (index + 1) * 86_400_000);
    const id = `ev_defer_${index}`;
    await getStorage().set(userSubDoc(uid, EVENTS, id), {
      id,
      type: 'commitment_postponed',
      at: at.toISOString(),
      aggregateId: `c_defer_${index}`,
      payload: { postponedUntil: new Date(at.getTime() + durations[index]! * 60_000).toISOString() },
    });
  }
  await setPersonalizationConsent(uid, {
    state: 'granted',
    version: PERSONALIZATION_CONSENT_VERSION,
    at: new Date(nowMs - 60_000),
  });
}

/**
 * Seven plan days, five of them opened in the 08:00 half-hour and two in the
 * evening — the shape R3 reads (#533). The opens are appended to the plan
 * ledger the way the route appends them; no planSettings row, so the delivery
 * time defaults to 07:30 and the delivery exclusion has nothing to take. The
 * plan documents themselves do not exist: R3 reads the ledger, not the plans.
 */
async function seedPlanOpenHabit(uid: string): Promise<void> {
  const nowMs = Date.now();
  const at = (daysAgo: number, hour: number, minute: number): string => {
    const base = new Date(nowMs - daysAgo * 86_400_000);
    for (let utcShift = -14; utcShift <= 14; utcShift += 1) {
      const candidate = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour - utcShift, minute));
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(candidate);
      const shownHour = Number(parts.find(part => part.type === 'hour')!.value);
      if (shownHour === hour && candidate.getTime() < nowMs) return candidate.toISOString();
    }
    throw new Error('no instant');
  };
  const date = (daysAgo: number): string => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(nowMs - daysAgo * 86_400_000));
    const part = (type: string) => parts.find(entry => entry.type === type)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  };
  await getStorage().set(userDoc(uid), { uid, timezone: 'Asia/Jerusalem' });
  await seedLiveAccount(uid); // the trust record this fixture's overwrite dropped (#772)
  const opens: Array<[number, number, number]> = [
    [1, 8, 12], [2, 8, 26], [3, 21, 5], [4, 8, 4], [5, 21, 40], [6, 8, 29], [7, 8, 0],
  ];
  for (const [daysAgo, hour, minute] of opens) {
    await appendPlanEvent(uid, {
      type: 'plan_opened',
      date: date(daysAgo),
      at: at(daysAgo, hour, minute),
      generation: 1,
      inputDigest: 'digest',
    });
  }
  await setPersonalizationConsent(uid, {
    state: 'granted',
    version: PERSONALIZATION_CONSENT_VERSION,
    at: new Date(nowMs - 60_000),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function dateParams(date: string): { params: Promise<{ date: string }> } {
  return { params: Promise.resolve({ date }) };
}

/**
 * The one route that does not take JSON (UC-3.0, #183).
 *
 * Built here rather than with `request()` so the fixture is generated from a
 * real `multipart/form-data` body — the same thing `apiUpload` sends — instead
 * of from a shape this file invented.
 */
function shareRequest(text: string): Request {
  const form = new FormData();
  form.set('text', text);
  form.set('timezone', 'Asia/Jerusalem');
  form.set('referenceTime', REFERENCE_TIME);
  form.set('sourceHint', 'unknown');
  return new Request(`${BASE}/api/mobile/capture/share`, {
    method: 'POST',
    headers: new Headers({ authorization: `Bearer ${tokenFor(USER)}` }),
    body: form,
  });
}

/**
 * Records one response as a fixture, after checking it is the response the
 * client will actually see. A 500 written to disk would be a schema the app
 * then validates against forever.
 */
async function record(
  name: string,
  expectedStatus: number,
  response: Response,
  pin: (body: Record<string, unknown>) => Record<string, unknown> = (body) => body,
  after: (live: Record<string, unknown>, stable: Record<string, unknown>) => Record<string, unknown> = (_live, stable) => stable,
): Promise<Record<string, unknown>> {
  const body = await response.json() as Record<string, unknown>;
  assert.equal(
    response.status,
    expectedStatus,
    `${name}: expected ${expectedStatus}, got ${response.status} — ${JSON.stringify(body)}`,
  );
  const pinned = pin(body);
  const normalised = stabilise(withoutCaptureUnderstanding(pinned), new Map()) as Record<string, unknown>;
  const stable = after(body, pinCaptureUnderstanding(pinned, normalised));
  writeFileSync(join(FIXTURES, `${name}.json`), `${JSON.stringify(stable, null, 2)}\n`, 'utf8');
  // The live body is returned, not the normalised one: the rest of this test
  // chains real ids into the next call.
  return body;
}

function setup(): () => void {
  const directory = mkdtempSync(join(tmpdir(), 'maybesitter-fixtures-'));
  const previous: Record<string, string | undefined> = {
    MAYBESITTER_DATA_DIR: process.env.MAYBESITTER_DATA_DIR,
    MAYBESITTER_FEATURE_RECOMMENDATION: process.env.MAYBESITTER_FEATURE_RECOMMENDATION,
    MAYBESITTER_KILL_SWITCH_RECOMMENDATION: process.env.MAYBESITTER_KILL_SWITCH_RECOMMENDATION,
    MAYBESITTER_EXPERIMENT_NEXT_STEP_ARMS: process.env.MAYBESITTER_EXPERIMENT_NEXT_STEP_ARMS,
    MAYBESITTER_ALPHA_FEEDBACK_ENABLED: process.env.MAYBESITTER_ALPHA_FEEDBACK_ENABLED,
    MAYBESITTER_FEATURE_MEMORY: process.env.MAYBESITTER_FEATURE_MEMORY,
    MAYBESITTER_FEATURE_PRIORITY: process.env.MAYBESITTER_FEATURE_PRIORITY,
    MAYBESITTER_KILL_SWITCH_MEMORY: process.env.MAYBESITTER_KILL_SWITCH_MEMORY,
    SHARE_INTAKE_ENABLED: process.env.SHARE_INTAKE_ENABLED,
    MAYBESITTER_ENV: process.env.MAYBESITTER_ENV,
    MAYBESITTER_FEATURE_GOAL_PLAN: process.env.MAYBESITTER_FEATURE_GOAL_PLAN,
    MAYBESITTER_KILL_SWITCH_GOAL_PLAN: process.env.MAYBESITTER_KILL_SWITCH_GOAL_PLAN,
    MAYBESITTER_FEATURE_CAPTURE_KINDS: process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS,
    MAYBESITTER_KILL_SWITCH_CAPTURE_KINDS: process.env.MAYBESITTER_KILL_SWITCH_CAPTURE_KINDS,
    MAYBESITTER_FEATURE_FREE_SLOTS: process.env.MAYBESITTER_FEATURE_FREE_SLOTS,
    MAYBESITTER_KILL_SWITCH_FREE_SLOTS: process.env.MAYBESITTER_KILL_SWITCH_FREE_SLOTS,
  };
  process.env.MAYBESITTER_DATA_DIR = directory;
  process.env.MAYBESITTER_FEATURE_RECOMMENDATION = 'true';
  process.env.MAYBESITTER_KILL_SWITCH_RECOMMENDATION = 'false';
  process.env.MAYBESITTER_EXPERIMENT_NEXT_STEP_ARMS = 'true';
  process.env.MAYBESITTER_ALPHA_FEEDBACK_ENABLED = 'true';
  process.env.MAYBESITTER_FEATURE_MEMORY = 'true';
  // On, so the fixtures carry `rank` and `reasonCodes` and the client
  // schema is checked against a response that has them (#169).
  process.env.MAYBESITTER_FEATURE_PRIORITY = 'true';
  process.env.MAYBESITTER_KILL_SWITCH_MEMORY = 'false';
  // On, so the share fixture is the shape the client parses when the feature is
  // available. Its 404 shape is `errors.unauthorized`-style and needs no fixture
  // of its own: the client treats a 404 as "this build has no share route".
  process.env.SHARE_INTAKE_ENABLED = 'true';
  process.env.MAYBESITTER_ENV = 'staging';
  process.env.MAYBESITTER_FEATURE_GOAL_PLAN = 'true';
  process.env.MAYBESITTER_KILL_SWITCH_GOAL_PLAN = 'false';
  // Legacy fixtures exercise the off-wire contract. M3b's dedicated block
  // turns this on only around the new fixtures.
  process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS = 'false';
  process.env.MAYBESITTER_KILL_SWITCH_CAPTURE_KINDS = 'false';
  process.env.MAYBESITTER_FEATURE_FREE_SLOTS = 'false';
  process.env.MAYBESITTER_KILL_SWITCH_FREE_SLOTS = 'false';
  configureCommandService({ initialState: createEmptyDomainState(), schedulerStore: null });
  setStorageForTests(createMemoryStorage());
  mkdirSync(FIXTURES, { recursive: true });
  const auth: FakeAuthControls = installFakeAuth();
  return () => {
    auth.restore();
    resetStorageForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  };
}

async function recordM4b(
  name: string,
  expectedStatus: number,
  result: { status: number; body: Record<string, unknown> },
  assertStable: (body: Record<string, unknown>) => void = () => {},
): Promise<Record<string, unknown>> {
  assert.equal(result.status, expectedStatus, `${name}: ${JSON.stringify(result.body)}`);
  const stable = stabilise(result.body, new Map()) as Record<string, unknown>;
  assertStable(stable);
  writeFileSync(join(FIXTURES, `${name}.json`), `${JSON.stringify(stable, null, 2)}\n`, 'utf8');
  return result.body;
}

function assertImpactPrepReferences(body: Record<string, unknown>): void {
  const items = body.items as Array<Record<string, unknown>>;
  const source = items.find((item) => Array.isArray(item.impacts))!;
  const impact = (source.impacts as Array<Record<string, unknown>>).find((item) => item.prep)!;
  const prep = impact.prep as Record<string, unknown>;
  const generated = items.find((item) => item.itemId === prep.itemId)!;
  assert.ok(generated, 'prep.itemId does not name the generated prep item');
  assert.equal((generated.generated as Record<string, unknown>).sourceItemId, source.itemId,
    'generated.sourceItemId does not name the impacted source item');
}

/** M4b's dedicated responses, generated with only its three switches enabled for these cases. */
test('exports the M4b mobile fixtures from the real handlers', async () => {
  const previousIcs = process.env.ICS_FEEDS_ENABLED;
  const previousFootballKey = process.env.FOOTBALL_DATA_API_KEY;
  process.env.ICS_FEEDS_ENABLED = 'true';
  process.env.FOOTBALL_DATA_API_KEY = 'fixture-test-key';
  const scenario = async (run: (uid: string) => Promise<void>) => {
    const uid = beginM4b();
    try { await run(uid); } finally { endM4b(); }
  };
  const postSlot = (uid: string, id: string, slot: any) => callM4b(uid, 'commitments/[id]/actions', 'POST', {
    params: { id }, body: { action: 'postpone', postponedUntil: slot.startsAt, fromSlot: true, slotToken: slot.slotToken },
  });
  try {
    await scenario(async (uid) => {
      await recordM4b('capabilities.m4b', 200, await callM4b(uid, 'capabilities/m4b', 'GET'));
    });

    await scenario(async (uid) => {
      const kickoff = m4bKickoff(3, '21:00');
      await addM4bEvent(uid, 'عشا العيلة', plusM4bMinutes(kickoff, -30), plusM4bMinutes(kickoff, 60));
      await followM4b(uid);
      await putM4bFixtures(m4bFixture('fixture-held', kickoff));
      await projectM4b(uid);
      await recordM4b('football.held', 200, await callM4b(uid, 'football', 'GET'));

      const feedId = '11111111-1111-4111-8111-111111111111';
      const itemKey = 'a'.repeat(64);
      const now = new Date().toISOString();
      // A subscribed feed exists only under calendar consent; without it the
      // listing reads paused (NAPI-A10.1).
      await applyTrustAction(uid, { type: 'record_first_value', at: now });
      await applyTrustAction(uid, { type: 'set_calendar_consent', granted: true, at: now });
      await getStorage().set(userSubDoc(uid, ICS_FEEDS, feedId), {
        feedId, label: 'Study calendar', encryptedUrl: {}, hostHash: 'fixture', autoAcceptDeadlines: true,
        status: 'ok', consecutiveFailures: 0, lastErrorCode: null, etag: null, lastModified: null,
        lastFetchedAt: now, lastFullFetchAt: now, lastManualRefreshAt: null, nextFetchAt: plusM4bMinutes(now, 30),
        createdAt: now, busyBlocks: 0,
      });
      await getStorage().set(userSubDoc(uid, ICS_FEED_ITEMS, itemKey), {
        itemKey, feedId, recurrenceId: null, sequence: 0, dtstamp: null, title: 'Essay due', dueAt: m4bKickoff(2, '10:00'),
        allDay: false, state: 'pending', notice: null, proposedDueAt: null,
        held: { reason: 'clash', clashes: [{ title: 'محاضرة', startsAt: m4bKickoff(2, '09:45'), endsAt: m4bKickoff(2, '10:45'), kind: 'commitment' }] },
        commitmentId: null, autoAccepted: false, reappeared: false, firstSeenAt: now, updatedAt: now,
      });
      await recordM4b('calendar.ics.held', 200, await callM4b(uid, 'calendar/ics', 'GET'));
      await recordM4b('held-items', 200, await callM4b(uid, 'held-items', 'GET'));

    });

    await scenario(async (uid) => {
      const kickoff = m4bKickoff(3, '21:00');
      await addM4bEvent(uid, 'عشا العيلة', plusM4bMinutes(kickoff, -30), plusM4bMinutes(kickoff, 60));
      await followM4b(uid); await putM4bFixtures(m4bFixture('1', kickoff)); await projectM4b(uid);
      const held = ((await callM4b(uid, 'football', 'GET')).body.held as any[])[0]!;
      await recordM4b('football.held.add', 200, await callM4b(uid, 'football/held/[fixtureId]', 'POST', {
        params: { fixtureId: held.fixtureId }, body: { action: 'add', expectedHeldVersion: held.heldVersion, clientActionId: '70000000-0000-4000-8000-000000000001' },
      }));
    });

    await scenario(async (uid) => {
      const kickoff = m4bKickoff(3, '21:00');
      await addM4bEvent(uid, 'عشا العيلة', plusM4bMinutes(kickoff, -30), plusM4bMinutes(kickoff, 60));
      await followM4b(uid); await putM4bFixtures(m4bFixture('fixture-dismiss', kickoff)); await projectM4b(uid);
      const held = ((await callM4b(uid, 'football', 'GET')).body.held as any[])[0]!;
      await recordM4b('football.held.dismiss', 200, await callM4b(uid, 'football/held/[fixtureId]', 'POST', {
        params: { fixtureId: held.fixtureId }, body: { action: 'dismiss', expectedHeldVersion: held.heldVersion, clientActionId: '70000000-0000-4000-8000-000000000002' },
      }));
    });

    await scenario(async (uid) => {
      const kickoff = m4bKickoff(3, '21:00');
      await addM4bEvent(uid, 'عشا العيلة', plusM4bMinutes(kickoff, -30), plusM4bMinutes(kickoff, 60));
      await followM4b(uid); await putM4bFixtures(m4bFixture('fixture-changed', kickoff)); await projectM4b(uid);
      const held = ((await callM4b(uid, 'football', 'GET')).body.held as any[])[0]!;
      await addM4bEvent(uid, 'اجتماع', plusM4bMinutes(kickoff, 65), plusM4bMinutes(kickoff, 100));
      await recordM4b('football.held.changed', 409, await callM4b(uid, 'football/held/[fixtureId]', 'POST', {
        params: { fixtureId: held.fixtureId }, body: { action: 'add', expectedHeldVersion: held.heldVersion, clientActionId: '70000000-0000-4000-8000-000000000003' },
      }));
    });

    await scenario(async (uid) => {
      const kickoff = m4bKickoff(3, '21:00');
      await followM4b(uid); await putM4bFixtures(m4bFixture('fixture-unknown', kickoff)); await projectM4b(uid);
      await addM4bDeviceBusy(uid, [], { startsAt: atM4b(M4B_TODAY, '00:00'), endsAt: atM4b(M4B_TODAY, '12:00') });
      await putM4bFixtures(m4bFixture('fixture-unknown', plusM4bMinutes(kickoff, 60), { sequence: 1 } as any));
      await projectM4b(uid);
      await recordM4b('football.fixture.clash-unknown', 200, await callM4b(uid, 'football', 'GET'));
    });

    await scenario(async (uid) => {
      await addM4bEvent(uid, 'امتحان رياضيات', atM4b('2026-10-09', '09:00'), atM4b('2026-10-09', '11:00'));
      const answer = await sayM4b(uid, 'سهرة الخميس الساعة 9 بالليل');
      await recordM4b('capture.impact.evening', 200, { status: 200, body: answer as unknown as Record<string, unknown> });
      const proposal = answer.proposal!;
      const evening = proposal.items.find((item: any) => item.title.includes('سهرة'))!;
      await recordM4b('capture.impact.prep', 200, await callM4b(uid, 'capture/impact', 'POST', { body: {
        proposalId: proposal.proposalId, revision: proposal.revision ?? 0, itemId: evening.itemId, readiness: 'not_ready',
      } }), assertImpactPrepReferences);
    });

    await scenario(async (uid) => {
      await addM4bEvent(uid, 'شغل', atM4b(M4B_TODAY, '10:30'), atM4b(M4B_TODAY, '22:00'));
      await addM4bEvent(uid, 'شغل', atM4b('2026-10-08', '07:00'), atM4b('2026-10-08', '21:00'));
      await addM4bEvent(uid, 'امتحان رياضيات', atM4b('2026-10-09', '09:00'), atM4b('2026-10-09', '11:00'));
      const answer = await sayM4b(uid, 'سهرة الخميس الساعة 9 بالليل');
      const proposal = answer.proposal!; const evening = proposal.items.find((item: any) => item.title.includes('سهرة'))!;
      await recordM4b('capture.impact.noslot', 200, await callM4b(uid, 'capture/impact', 'POST', { body: {
        proposalId: proposal.proposalId, revision: proposal.revision ?? 0, itemId: evening.itemId, readiness: 'not_ready',
      } }));
    });

    await scenario(async (uid) => {
      const id = await addM4bEvent(uid, 'ورشة', atM4b('2026-10-08', '10:00'), atM4b('2026-10-08', '11:00'));
      await recordM4b('postpone-slots', 200, await callM4b(uid, 'commitments/[id]/postpone-slots', 'GET', { params: { id } }));
    });
    await scenario(async (uid) => {
      await addM4bDeviceBusy(uid, [], { startsAt: atM4b(M4B_TODAY, '00:00'), endsAt: atM4b(M4B_TODAY, '12:00') });
      const id = await addM4bEvent(uid, 'ورشة', atM4b('2026-10-08', '10:00'), atM4b('2026-10-08', '11:00'));
      await recordM4b('postpone-slots.incomplete', 200, await callM4b(uid, 'commitments/[id]/postpone-slots', 'GET', { params: { id } }));
    });
    await scenario(async (uid) => {
      const id = await addM4bEvent(uid, 'ورشة', atM4b('2026-10-08', '10:00'), atM4b('2026-10-08', '11:00'));
      const offered = await callM4b(uid, 'commitments/[id]/postpone-slots', 'GET', { params: { id } }); const slot = (offered.body.slots as any[])[0]!;
      await addM4bEvent(uid, 'اجتماع', slot.startsAt, slot.endsAt);
      await recordM4b('commitment.postpone.slot-taken', 409, await postSlot(uid, id, slot));
    });
    await scenario(async (uid) => {
      await addM4bDeviceBusy(uid, []);
      const id = await addM4bEvent(uid, 'ورشة', atM4b('2026-10-08', '10:00'), atM4b('2026-10-08', '11:00'));
      const offered = await callM4b(uid, 'commitments/[id]/postpone-slots', 'GET', { params: { id } }); const slot = (offered.body.slots as any[])[0]!;
      await addM4bDeviceBusy(uid, [], { startsAt: atM4b(M4B_TODAY, '00:00'), endsAt: atM4b(M4B_TODAY, '12:00') });
      await recordM4b('commitment.postpone.slot-unverified', 409, await postSlot(uid, id, slot));
    });
    await scenario(async (uid) => {
      const id = await addM4bEvent(uid, 'ورشة', atM4b('2026-10-08', '10:00'), atM4b('2026-10-08', '10:30'));
      const offered = await callM4b(uid, 'commitments/[id]/postpone-slots', 'GET', { params: { id } }); const slot = (offered.body.slots as any[])[0]!;
      await moveM4bCommitment(uid, id, atM4b('2026-10-08', '10:00'), atM4b('2026-10-08', '12:00'));
      await recordM4b('commitment.postpone.slot-stale', 409, await postSlot(uid, id, slot));
    });

    await scenario(async (uid) => {
      const feedId = '22222222-2222-4222-8222-222222222222'; const itemKey = 'b'.repeat(64); const now = new Date().toISOString();
      await getStorage().set(userSubDoc(uid, ICS_FEEDS, feedId), { feedId, label: null, encryptedUrl: {}, hostHash: 'fixture', autoAcceptDeadlines: true,
        status: 'ok', consecutiveFailures: 0, lastErrorCode: null, etag: null, lastModified: null, lastFetchedAt: now, lastFullFetchAt: now,
        lastManualRefreshAt: null, nextFetchAt: plusM4bMinutes(now, 30), createdAt: now, busyBlocks: 0 });
      await getStorage().set(userSubDoc(uid, ICS_FEED_ITEMS, itemKey), { itemKey, feedId, recurrenceId: null, sequence: 1, dtstamp: null,
        title: 'Essay due', dueAt: m4bKickoff(2, '10:00'), allDay: false, state: 'pending', notice: null, proposedDueAt: null,
        held: { reason: 'clash', clashes: [] }, commitmentId: null, autoAccepted: false, reappeared: false, firstSeenAt: now, updatedAt: now });
      await applyTrustAction(uid, { type: 'record_first_value', at: now });
      await applyTrustAction(uid, { type: 'set_calendar_consent', granted: true, at: now });
      await recordM4b('calendar.ics.item-changed', 409, await callM4b(uid, 'calendar/ics/[feedId]/deadlines/[itemKey]', 'POST', {
        params: { feedId, itemKey }, body: { action: 'accept', expectedDecisionVersion: 'stale-version' },
      }));
    });

    await scenario(async (uid) => {
      const kickoff = m4bKickoff(3, '21:00');
      await putM4bFixtures(m4bFixture('fixture-watcher', kickoff));
      const failure = await m4bReaderSeam(); failure(() => async () => { throw new Error('fixture schedule read failed'); });
      try {
        await recordM4b('watchers.create.deferred', 201, await callM4b(uid, 'watchers', 'POST', { body: {
          enabled: true, label: 'Barcelona', source: { provider: 'football_data', connectionId: null, signalKind: 'football_team', subjectRef: 'barcelona' },
          condition: { kind: 'digest_changed' }, effect: 'replan_if_impacted', createdBy: 'user',
        } }));
      } finally { failure(null); }
    });
  } finally {
    if (previousIcs === undefined) delete process.env.ICS_FEEDS_ENABLED; else process.env.ICS_FEEDS_ENABLED = previousIcs;
    if (previousFootballKey === undefined) delete process.env.FOOTBALL_DATA_API_KEY; else process.env.FOOTBALL_DATA_API_KEY = previousFootballKey;
  }
});


/** Lane E4: missed work's new plan, from the real handlers on the M4b harness (clock pinned). */
test('exports the missed-work reschedule fixtures from the real handlers', async () => {
  const keys = ['MAYBESITTER_FEATURE_MISSED_RESCHEDULE', 'MAYBESITTER_KILL_SWITCH_MISSED_RESCHEDULE'] as const;
  const previous = keys.map((key) => process.env[key]);
  const scenario = async (run: (uid: string, id: string) => Promise<void>) => {
    const uid = beginM4b();
    process.env.MAYBESITTER_FEATURE_MISSED_RESCHEDULE = 'true';
    process.env.MAYBESITTER_KILL_SWITCH_MISSED_RESCHEDULE = 'false';
    try {
      await seedLiveAccount(uid);
      const user = await getStorage().get<Record<string, unknown>>(userDoc(uid));
      await getStorage().set(userDoc(uid), { ...user, timezone: 'Asia/Jerusalem' });
      const id = await addM4bCommitment(uid, 'أدرس رياضيات', {
        kind: 'scheduled_event', dueAt: atM4b('2026-10-06', '18:00'), endAt: atM4b('2026-10-06', '19:00'), allDay: false, itemKind: 'task',
      });
      await run(uid, id);
    } finally { endM4b(); }
  };
  const decide = (uid: string, id: string, body: Record<string, unknown>) =>
    callM4b(uid, 'reschedule/[commitmentId]', 'POST', { params: { commitmentId: id }, body });
  try {
    await scenario(async (uid, id) => {
      const listed = await recordM4b('reschedule', 200, await callM4b(uid, 'reschedule', 'GET'));
      const proposal = listed.proposal as { proposalId: string };
      await recordM4b('reschedule.decision.accept', 200, await decide(uid, id, {
        action: 'accept', proposalId: proposal.proposalId, clientActionId: '7e000000-0000-4000-8000-0000000000a1',
      }));
      await recordM4b('reschedule.accepted', 200, await callM4b(uid, 'reschedule', 'GET'));
      await recordM4b('reschedule.decision.undo', 200, await decide(uid, id, { action: 'undo', clientActionId: '7e000000-0000-4000-8000-0000000000a2' }));
      await recordM4b('reschedule.undo-unavailable', 409, await decide(uid, id, { action: 'undo', clientActionId: '7e000000-0000-4000-8000-0000000000a3' }));
    });
    await scenario(async (uid, id) => {
      await recordM4b('reschedule.decision.dismiss', 200, await decide(uid, id, { action: 'dismiss', clientActionId: '7e000000-0000-4000-8000-0000000000a4' }));
      await recordM4b('reschedule.empty', 200, await callM4b(uid, 'reschedule', 'GET'));
    });
    await scenario(async (uid, id) => {
      const proposal = (await callM4b(uid, 'reschedule', 'GET')).body.proposal as { sessions: Array<{ startsAt: string; endsAt: string }>; proposalId: string };
      await addM4bEvent(uid, 'عشا', proposal.sessions[0]!.startsAt, proposal.sessions[0]!.endsAt);
      await recordM4b('reschedule.stale', 409, await decide(uid, id, {
        action: 'accept', proposalId: proposal.proposalId, clientActionId: '7e000000-0000-4000-8000-0000000000a5',
      }));
    });
  } finally {
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
  }
});

/**
 * ── The Gemini fixture, without a Gemini bill (#338) ─────────────
 *
 * `provenance.executedEngine` is a `z.enum(['gemini','ollama','rule-based'])`
 * on the client. Every fixture recorded above says `rule-based`, because no
 * model is configured in this suite — so the enum had nothing to be wrong
 * about, and a client that dropped the Gemini case would have gone unnoticed.
 *
 * The honest way to record the Gemini shape is to run the real route with a
 * real Gemini provider. #330 is the paid run that does that; it has not
 * happened, and a hand-written JSON file would be a second description of the
 * contract — exactly what this whole file exists to avoid.
 *
 * So everything runs except the network. The stub below replaces the
 * `@google/genai` SDK module — the last hop, the one `geminiProvider.ts`
 * reaches by `await import()` — and nothing else. The capture route, the
 * consent gate, the cost guard, the call log, the prompt split, the provider's
 * own response handling, the schema validator, the capture boundary and the
 * proposal store all execute for real, and `llmEngine: 'gemini'` is decided by
 * `configuredProviderName()` reading the environment, not by this file saying
 * so. What is recorded is what the handler returns.
 *
 * The one thing it cannot prove is that Gemini itself answers in this shape.
 * That is #330's job, and it is why the payload is the extractor's documented
 * schema rather than something invented for the occasion.
 */
const GENAI_STUB_URL = 'maybesitter-fixture:google-genai';

/**
 * The SDK surface `resolveGenerate` touches, and no more: a constructor and
 * `models.generateContent`. The answer comes from a global so this module's
 * source stays a constant while the payload stays readable below.
 */
const GENAI_STUB_SOURCE = `
export class GoogleGenAI {
  constructor(options) {
    this.options = options;
    globalThis.__maybesitterVertexClientOptions = options;
  }
  get models() {
    return { generateContent: async (input) => globalThis.__maybesitterVertexGenerate(input) };
  }
}
`;

type VertexStub = (input: { model: string; contents: unknown; config: Record<string, unknown> }) => Promise<{
  text?: string;
  modelVersion?: string;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}>;

type StubGlobals = typeof globalThis & {
  __maybesitterVertexGenerate?: VertexStub;
  __maybesitterVertexClientOptions?: { location?: string };
};


/** Redirects `@google/genai`, and only that specifier, to the stub above. */
function installVertexStub(generate: VertexStub): () => void {
  (globalThis as StubGlobals).__maybesitterVertexGenerate = generate;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@google/genai') return { url: GENAI_STUB_URL, shortCircuit: true };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === GENAI_STUB_URL) return { format: 'module', source: GENAI_STUB_SOURCE, shortCircuit: true };
      return nextLoad(url, context);
    },
  });
  return () => {
    hooks.deregister();
    delete (globalThis as StubGlobals).__maybesitterVertexGenerate;
  };
}

/**
 * What a Gemini extraction of "Call the dentist tomorrow at 3pm" looks like on
 * the wire, in the schema `ollamaExtractionSchema.ts` asks Vertex for.
 *
 * The instant is derived from the same `REFERENCE_TIME` the request carries,
 * not written as a bare literal: tomorrow, 15:00 in Asia/Jerusalem. `stabilise`
 * rewrites it before it is recorded, so the fixture on disk is the same bytes
 * on every run and on every day this is run (#382).
 */
function geminiExtraction(): string {
  const localDay = new Date(Date.parse(REFERENCE_TIME) + 86_400_000).toISOString().slice(0, 10);
  // Asia/Jerusalem is UTC+3 in August, so 15:00 local is 12:00Z.
  const instant = `${localDay}T12:00:00.000Z`;
  return JSON.stringify({
    type: 'task',
    action: 'Call the dentist',
    title: 'Call the dentist',
    person: null,
    dueAt: instant,
    remindAt: instant,
    localTimeSpec: { date: localDay, time: '15:00', timezone: 'Asia/Jerusalem' },
    priority: { level: 'normal', source: 'inferred', pressureAllowed: false, pressureImplied: false },
    flexibility: 'movable',
    confidence: { overall: 0.94, type: 0.96, action: 0.95, time: 0.93, priority: 0.7 },
    missingFields: [],
    ambiguityFlags: [],
    explicitReminderRequest: false,
    explicitPressureRequest: false,
  });
}

test('exports a fixture for every /api/mobile call the React Native client makes', async () => {
  const teardown = setup();
  try {
    process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS = 'true';
    await record('capture.kinds', 200, await captureKindsGet(request('/api/mobile/capture/kinds', { uid: CAPTURE_KINDS_USER })));
    process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS = 'false';

    // ── capture → confirm ──────────────────────────────────────────
    const proposal = await record('capture.proposal', 200, await capturePost(request('/api/mobile/capture', {
      body: { text: 'Call the dentist tomorrow at 3pm', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })));
    assert.equal(proposal.status, 'proposed');
    const items = proposal.items as Array<{ itemId: string }>;
    assert.ok(items.length > 0, 'the proposal must carry at least one item');

    const confirmation = await record('capture.confirmation', 200, await confirmPost(request('/api/mobile/capture/confirm', {
      body: { proposalId: proposal.proposalId, itemIds: [items[0]!.itemId] },
    })));
    assert.equal(confirmation.success, true);
    const persisted = confirmation.persisted as Array<{ commitmentId: string }>;
    const commitmentId = persisted[0]!.commitmentId;

    // ── saved Goal → reviewed work (#526) ─────────────────────────
    const { goal } = await seedGoal(SPLITTABLE_GOAL, { scopeId: GOAL_USER, storage: getStorage() });
    const goalContext = { params: Promise.resolve({ goalId: goal.id }) };
    const generatedGoal = await record('goal.generated', 200, await goalGeneratePost(
      request(`/api/mobile/goals/${goal.id}/execution/generate`, { body: {}, uid: GOAL_USER }),
      goalContext,
    ));
    const goalNodeId = (generatedGoal.graph as { nodes: Array<{ kind: string; nodeId: string }> }).nodes
      .find(node => node.kind === 'decomposition_step_proposal')!.nodeId;
    const confirmedGoal = await record('goal.confirmed', 200, await goalConfirmPost(
      request(`/api/mobile/goals/${goal.id}/execution/confirm`, {
        body: { generation: 1, selections: [{ nodeId: goalNodeId, as: 'commitment' }] }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: goal.id }) },
    ));
    await record('goal.execution', 200, await goalExecutionGet(
      request(`/api/mobile/goals/${goal.id}/execution?generation=1&fromLocalDate=2026-09-20&toLocalDate=2026-09-26`, { uid: GOAL_USER }),
      { params: Promise.resolve({ goalId: goal.id }) },
    ));
    const regeneratedGoal = await record('goal.regenerated', 200, await goalRegeneratePost(
      request(`/api/mobile/goals/${goal.id}/execution/regenerate`, { body: { fromGeneration: 1 }, uid: GOAL_USER }),
      { params: Promise.resolve({ goalId: goal.id }) },
    ));
    const linkedNodeId = (regeneratedGoal.graph as { nodes: Array<{ kind: string; nodeId: string }> }).nodes
      .find(node => node.kind === 'linked_commitment')!.nodeId;
    assert.equal((confirmedGoal.created as unknown[]).length, 1);
    await record('goal.unlinked', 200, await goalNodePatch(
      request(`/api/mobile/goals/${goal.id}/execution/nodes/${linkedNodeId}`, { method: 'PATCH', body: { action: 'unlink' }, uid: GOAL_USER }),
      { params: Promise.resolve({ goalId: goal.id, nodeId: linkedNodeId }) },
    ));

    // Goal-plan routes read the server clock (`new Date()`) to pick the
    // weekdays a habit can land on, and they take no referenceTime. Pin the
    // clock to the fixture reference so the chosen weekdays do not depend on
    // the day the export happens to run.
    mock.timers.enable({ apis: ['Date'], now: Date.parse(FIXTURE_NOW) });
    // ── editable Goal plan → proposed times → canonical work (M3a) ──
    // M4a's batch route has its own account so the established upcoming and
    // account-export fixtures below remain byte-for-byte stable.
    const { goal: batchGoal } = await seedGoal('I want to improve my mobility', {
      scopeId: M4A_GOAL_USER, language: 'en', storage: getStorage(),
    });
    const batchDrafted = await goalPlanGeneratePost(
      request(`/api/mobile/goals/${batchGoal.id}/plan/generate`, {
        body: { idempotencyKey: 'fixture-m4a-batch-generate', source: 'template' }, uid: M4A_GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: batchGoal.id }) },
    );
    const batchDraftBody = await batchDrafted.json() as { plan: { planId: string; revision: number } };
    assert.equal(batchDrafted.status, 200, JSON.stringify(batchDraftBody));
    const batchApprovedResponse = await goalPlanApprovePost(
      request(`/api/mobile/goals/${batchGoal.id}/plans/${batchDraftBody.plan.planId}/approve`, {
        body: { revision: batchDraftBody.plan.revision }, uid: M4A_GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: batchGoal.id, planId: batchDraftBody.plan.planId }) },
    );
    const batchApproved = await batchApprovedResponse.json() as { times: { timesId: string; timesRevision: number } };
    assert.equal(batchApprovedResponse.status, 200, JSON.stringify(batchApproved));
    const batchPath = `/api/mobile/goals/${batchGoal.id}/plans/${batchDraftBody.plan.planId}/times/batch`;
    const batchContext = { params: Promise.resolve({ goalId: batchGoal.id, planId: batchDraftBody.plan.planId }) };
    await record('goalPlan.batchInvalidPreference', 400, await goalPlanTimesBatchPost(
      request(batchPath, {
        body: { timesId: batchApproved.times.timesId, timesRevision: batchApproved.times.timesRevision, preference: {} }, uid: M4A_GOAL_USER,
      }), batchContext,
    ));
    const batchChanged = await record('goalPlan.batchTimes', 200, await goalPlanTimesBatchPost(
      request(batchPath, {
        body: { timesId: batchApproved.times.timesId, timesRevision: batchApproved.times.timesRevision, preference: { partOfDay: 'evening' } }, uid: M4A_GOAL_USER,
      }), batchContext,
    ));
    await record('goalPlan.batchChanged', 409, await goalPlanTimesBatchPost(
      request(batchPath, {
        body: { timesId: batchApproved.times.timesId, timesRevision: batchApproved.times.timesRevision, preference: { noTime: true } }, uid: M4A_GOAL_USER,
      }), batchContext,
    ));
    const currentBatchTimes = batchChanged.times as { timesId: string; timesRevision: number; planRevision: number };
    await goalPlanConfirmPost(
      request(`/api/mobile/goals/${batchGoal.id}/plans/${batchDraftBody.plan.planId}/confirm`, {
        body: { ...currentBatchTimes, idempotencyKey: 'fixture-m4a-batch-confirm' }, uid: M4A_GOAL_USER,
      }), batchContext,
    );
    await record('goalPlan.batchConsumed', 409, await goalPlanTimesBatchPost(
      request(batchPath, {
        body: { timesId: currentBatchTimes.timesId, timesRevision: currentBatchTimes.timesRevision, preference: { noTime: true } }, uid: M4A_GOAL_USER,
      }), batchContext,
    ));

    const { goal: plannedGoal } = await seedGoal('I want to run a 5k', { scopeId: GOAL_USER, language: 'en', storage: getStorage() });
    const planContext = { params: Promise.resolve({ goalId: plannedGoal.id }) };
    const drafted = await record('goalPlan.generatedTemplate', 200, await goalPlanGeneratePost(
      request(`/api/mobile/goals/${plannedGoal.id}/plan/generate`, {
        body: { idempotencyKey: 'fixture-plan-generate', source: 'template' }, uid: GOAL_USER,
      }),
      planContext,
    ));
    const draft = drafted.plan as { planId: string; revision: number; steps: Array<{ stepId: string }> };
    await record('goalPlan.refusedExistingDraft', 409, await goalPlanGeneratePost(
      request(`/api/mobile/goals/${plannedGoal.id}/plan/generate`, {
        body: { idempotencyKey: 'fixture-plan-generate-again', source: 'template' }, uid: GOAL_USER,
      }),
      planContext,
    ));
    await record('goalPlan.refusedInvalidEdit', 422, await goalPlanEditPatch(
      request(`/api/mobile/goals/${plannedGoal.id}/plans/${draft.planId}`, {
        method: 'PATCH', body: { revision: draft.revision, op: { op: 'update', stepId: draft.steps[0]!.stepId, fields: { durationMinutes: 1 } } }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: plannedGoal.id, planId: draft.planId }) },
    ));
    const edited = await record('goalPlan.edited', 200, await goalPlanEditPatch(
      request(`/api/mobile/goals/${plannedGoal.id}/plans/${draft.planId}`, {
        method: 'PATCH', body: { revision: draft.revision, op: { op: 'update', stepId: draft.steps[0]!.stepId, fields: { durationMinutes: 25 } } }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: plannedGoal.id, planId: draft.planId }) },
    ));
    const editedPlan = edited.plan as { planId: string; revision: number; steps: Array<{ stepId: string }> };
    const approvedPlan = await record('goalPlan.approved', 200, await goalPlanApprovePost(
      request(`/api/mobile/goals/${plannedGoal.id}/plans/${editedPlan.planId}/approve`, {
        body: { revision: editedPlan.revision }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: plannedGoal.id, planId: editedPlan.planId }) },
    ));
    const planTimes = approvedPlan.times as { timesId: string; timesRevision: number; planRevision: number; steps: Array<{ stepId: string; later?: { weekIndex: number } }> };
    const firstTimed = planTimes.steps.find((step) => !step.later)!;
    const changedTimes = await record('goalPlan.timeRemoved', 200, await goalPlanTimePatch(
      request(`/api/mobile/goals/${plannedGoal.id}/plans/${editedPlan.planId}/times/${firstTimed.stepId}`, {
        method: 'PATCH', body: { timesId: planTimes.timesId, timesRevision: planTimes.timesRevision, choice: { none: true } }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: plannedGoal.id, planId: editedPlan.planId, stepId: firstTimed.stepId }) },
    ));
    const acceptedTimes = changedTimes.times as typeof planTimes;
    await record('goalPlan.confirmed', 200, await goalPlanConfirmPost(
      request(`/api/mobile/goals/${plannedGoal.id}/plans/${editedPlan.planId}/confirm`, {
        body: { planRevision: acceptedTimes.planRevision, timesId: acceptedTimes.timesId, timesRevision: acceptedTimes.timesRevision, idempotencyKey: 'fixture-plan-confirm' }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: plannedGoal.id, planId: editedPlan.planId }) },
    ));
    await record('goalPlan.read', 200, await goalPlanGet(
      request(`/api/mobile/goals/${plannedGoal.id}/plan`, { uid: GOAL_USER }),
      planContext,
    ), (body) => ({
      ...body,
      // Link document ids contain generated step ids, so storage order is not
      // a wire guarantee. Pin only that order; the fixture still records every shape.
      linkedWork: [...(body.linkedWork as Array<Record<string, unknown>>)].sort((left, right) =>
        compareByCodePoint(String(left.entity), String(right.entity)) || compareByCodePoint(String(left.title), String(right.title))),
    }));
    const later = acceptedTimes.steps.find((step) => step.later);
    assert.ok(later, 'the template plan must retain a later week for its route fixture');
    await record('goalPlan.laterTimes', 200, await goalPlanLaterPost(
      request(`/api/mobile/goals/${plannedGoal.id}/plans/${editedPlan.planId}/later/${later.later!.weekIndex}/times`, {
        body: { idempotencyKey: 'fixture-plan-later' }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: plannedGoal.id, planId: editedPlan.planId, weekIndex: String(later.later!.weekIndex) }) },
    ));
    await record('goalPlan.upcoming', 200, await goalPlansUpcomingGet(
      request('/api/mobile/goals/plans/upcoming', { uid: GOAL_USER }),
    ));

    const statement = await record('goalPlan.statementPreview', 200, await goalStatementPreviewPost(
      request('/api/mobile/goals/from-statement/preview', { body: { statement: 'I want to learn Spanish', locale: 'en' }, uid: GOAL_USER }),
    ));
    await record('goalPlan.refusedStatementEvent', 422, await goalStatementPreviewPost(
      request('/api/mobile/goals/from-statement/preview', { body: { statement: 'doctor appointment tomorrow at 4', locale: 'en' }, uid: GOAL_USER }),
    ));
    // A goal past the 200 characters a goal memory holds (QA v3, after #879).
    await record('goalPlan.refusedStatementTooLong', 422, await goalStatementPreviewPost(
      request('/api/mobile/goals/from-statement/preview', { body: { statement: 'I want to learn Spanish '.repeat(9), locale: 'en' }, uid: GOAL_USER }),
    ));
    await record('goalPlan.statementAccepted', 200, await goalStatementAcceptPost(
      request('/api/mobile/goals/from-statement/accept', {
        body: { summaryId: statement.summaryId, revision: statement.revision, understood: statement.understood, idempotencyKey: 'fixture-statement-accept' }, uid: GOAL_USER,
      }),
    ));

    const { goal: regenerateGoal } = await seedGoal('I want a stronger routine', { scopeId: GOAL_USER, language: 'en', storage: getStorage() });
    const regenerateDraft = await goalPlanGeneratePost(
      request(`/api/mobile/goals/${regenerateGoal.id}/plan/generate`, {
        body: { idempotencyKey: 'fixture-regenerate-draft', source: 'template' }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: regenerateGoal.id }) },
    );
    const regenerateBody = await regenerateDraft.json() as { plan: { planId: string; revision: number } };
    await record('goalPlan.regenerateModelUnavailable', 503, await goalPlanRegeneratePost(
      request(`/api/mobile/goals/${regenerateGoal.id}/plan/regenerate`, {
        body: { currentPlanId: regenerateBody.plan.planId, revision: regenerateBody.plan.revision, idempotencyKey: 'fixture-regenerate' }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: regenerateGoal.id }) },
    ));
    // «خطة بسيطة» after that failure (#807): the old draft is still active, so
    // the simple plan replaces it through regenerate, not generate.
    const regeneratedTemplate = await record('goalPlan.regeneratedTemplate', 200, await goalPlanRegeneratePost(
      request(`/api/mobile/goals/${regenerateGoal.id}/plan/regenerate`, {
        body: { currentPlanId: regenerateBody.plan.planId, revision: regenerateBody.plan.revision, idempotencyKey: 'fixture-regenerate-template', source: 'template' }, uid: GOAL_USER,
      }),
      { params: Promise.resolve({ goalId: regenerateGoal.id }) },
    ));
    assert.equal((regeneratedTemplate.plan as { source?: string }).source, 'template');

    mock.timers.reset();
    // ── the one clarification (#165) ───────────────────────────────
    // A capture with an action and no time: the extractor cannot resolve it,
    // so the proposal carries a question and the app has a real shape to
    // render from keys.
    const ambiguous = await record('capture.needsClarification', 200, await capturePost(request('/api/mobile/capture', {
      body: { text: 'Remind me to call Dana', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })));
    const asking = (ambiguous.items as Array<{ itemId: string; clarification: { questionId: string; options: Array<{ optionId: string }> } | null }>)
      .find((item) => item.clarification);
    assert.ok(asking, 'expected an item carrying a clarification');
    await record('capture.clarified', 200, await clarifyPost(request('/api/mobile/capture/clarify', {
      body: {
        proposalId: ambiguous.proposalId,
        itemId: asking.itemId,
        questionId: asking.clarification!.questionId,
        optionId: asking.clarification!.options[0]!.optionId,
        referenceTime: REFERENCE_TIME,
        timezone: 'Asia/Jerusalem',
      },
    })));

    // M4a: a dated, untimed capture receives three concrete free choices.
    // Occupying the selected choice before the answer records the dedicated
    // `not_free` re-ask, including its top-level machine reason.
    process.env.MAYBESITTER_FEATURE_FREE_SLOTS = 'true';
    await getStorage().set(userDoc(M4A_CAPTURE_USER), { uid: M4A_CAPTURE_USER, timezone: 'Asia/Jerusalem' });
    const m4aReference = '2030-01-09T08:00:00.000Z';
    const freeSlotProposal = await record('capture.freeSlots', 200, await capturePost(request('/api/mobile/capture', {
      body: { text: 'Call Dana tomorrow', referenceTime: m4aReference, timezone: 'Asia/Jerusalem' },
      uid: M4A_CAPTURE_USER,
    })));
    const freeSlotItem = (freeSlotProposal.items as Array<{
      itemId: string;
      clarification: { questionId: string; options: Array<{ optionId: string; labelKey: string; value: { localDate?: string; localTime?: string } }> } | null;
    }>).find((item) => item.clarification?.options.some((option) => option.labelKey === 'freeSlot'));
    assert.ok(freeSlotItem?.clarification, 'the M4a capture fixture has no free-slot question');
    const selectedFreeSlot = freeSlotItem.clarification.options.find((option) => option.labelKey === 'freeSlot')!;
    assert.ok(selectedFreeSlot.value.localDate && selectedFreeSlot.value.localTime, 'the free-slot option has no local date/time');
    const slotStart = instantFromLocal(selectedFreeSlot.value.localDate, selectedFreeSlot.value.localTime, 'Asia/Jerusalem')!.toISOString();
    const slotEnd = new Date(Date.parse(slotStart) + 30 * 60_000).toISOString();
    await replaceBusyBlocks(M4A_CAPTURE_USER, 'manual:m4a-fixture', { startsAt: slotStart, endsAt: slotEnd }, [{
      blockId: 'm4a-fixture-busy', sourceId: 'manual:m4a-fixture', sourceKind: 'manual',
      startAt: slotStart, endAt: slotEnd, allDay: false,
    }], { platform: null, now: new Date(m4aReference) });
    await record('capture.notFree', 200, await clarifyPost(request('/api/mobile/capture/clarify', {
      body: {
        proposalId: freeSlotProposal.proposalId,
        itemId: freeSlotItem.itemId,
        questionId: freeSlotItem.clarification.questionId,
        optionId: selectedFreeSlot.optionId,
        revision: freeSlotProposal.revision,
        referenceTime: m4aReference,
        timezone: 'Asia/Jerusalem',
      },
      uid: M4A_CAPTURE_USER,
    })));
    process.env.MAYBESITTER_FEATURE_FREE_SLOTS = 'false';

    // ── the owner's first-run sentence (L4) ────────────────────────
    // «سجّل موعد دكتور يوم الأحد», literally, through the real route. The
    // reference time is a Sunday, so this is also the "not today" rule: the
    // answer is next Sunday, one item, `needs_clarification`, a Must we
    // guessed, a day we guessed, and an hour question that names that day.
    // Day keys are not normalised — only instants are — so `resolvedDate`
    // below is the real one, beside a `resolvedTime` the exporter rewrote.
    const doctor = await record('capture.guessedWeekday', 200, await capturePost(request('/api/mobile/capture', {
      body: { text: 'سجّل موعد دكتور يوم الأحد', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })));
    assert.equal(doctor.status, 'needs_clarification');
    const doctorItems = doctor.items as Array<{
      itemId: string; title: string; resolvedTime: string | null; resolvedDate?: string; dateEstimated?: boolean; priority?: string;
      clarification: { questionId: string; questionKey: string; params: Record<string, string>; options: Array<{ optionId: string }> } | null;
    }>;
    assert.equal(doctorItems.length, 1);
    const doctorItem = doctorItems[0]!;
    // «سجّل» was an instruction to the app, not part of the task (round 2).
    assert.equal(doctorItem.title, 'موعد دكتور');
    assert.equal(doctorItem.resolvedTime, null);
    assert.equal(doctorItem.resolvedDate, '2026-08-16');
    // The Sunday they named is theirs, not a guess (runtime UAT 2026-09-30).
    assert.equal(doctorItem.dateEstimated, false);
    assert.equal(doctorItem.priority, 'high');
    assert.equal(doctorItem.clarification?.questionKey, 'ask_time');
    assert.equal(doctorItem.clarification?.params.date, '2026-08-16');
    const morning = doctorItem.clarification!.options.find((option) => option.optionId === 'morning');
    assert.ok(morning, 'the hour question offers a morning on that Sunday');
    await record('capture.guessedWeekdayClarified', 200, await clarifyPost(request('/api/mobile/capture/clarify', {
      body: {
        proposalId: doctor.proposalId,
        itemId: doctorItem.itemId,
        questionId: doctorItem.clarification!.questionId,
        optionId: morning.optionId,
        referenceTime: REFERENCE_TIME,
        timezone: 'Asia/Jerusalem',
      },
    })));

    // ── a part of the day and no hour (UAT round 6, D2) ────────────
    // «… اليوم المسا …», literally, through the real route: the call keeps
    // the product's 18:00 and says it is our guess (`timeEstimated`); the
    // bread, with no time, does not. The phone's schema must keep the flag.
    const guessedHour = await record('capture.guessedHour', 200, await capturePost(request('/api/mobile/capture', {
      body: { text: 'لازم أتصل بأمي اليوم المسا وبعدين أشتري خبز', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })));
    const hourItems = guessedHour.items as Array<{ title: string; resolvedTime: string | null; timeEstimated?: boolean }>;
    assert.deepEqual(hourItems.map((item) => [item.title, item.resolvedTime !== null, item.timeEstimated]), [
      ['أتصل بأمي', true, true],
      ['أشتري خبز', false, false],
    ]);

    // ── an appointment answered "no specific time" (FY1 N4) ────────
    // The same doctor, answered «بدون وقت محدد»: settled on its Sunday with no
    // hour, and `allDayEvent` says it is *on* that day, not a deadline by it.
    // Its own account, so no other fixture's commitment list changes.
    const dayDoctor = await capturePost(request('/api/mobile/capture', {
      uid: APPOINTMENT_DAY_USER,
      body: { text: 'سجّل موعد دكتور يوم الأحد', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })).then((response) => response.json()) as { proposalId: string; items: typeof doctorItems };
    const dayDoctorItem = dayDoctor.items[0]!;
    const noTime = dayDoctorItem.clarification!.options.find((option) => option.optionId === 'none');
    assert.ok(noTime, 'the hour question offers "no specific time"');
    const dayClarified = await record('capture.appointmentNoTimeClarified', 200, await clarifyPost(request('/api/mobile/capture/clarify', {
      uid: APPOINTMENT_DAY_USER,
      body: {
        proposalId: dayDoctor.proposalId,
        itemId: dayDoctorItem.itemId,
        questionId: dayDoctorItem.clarification!.questionId,
        optionId: noTime.optionId,
        referenceTime: REFERENCE_TIME,
        timezone: 'Asia/Jerusalem',
      },
    })));
    const dayItems = dayClarified.items as Array<{ title: string; resolvedTime: string | null; resolvedDate?: string; needsClarification: boolean; allDayEvent?: boolean }>;
    assert.deepEqual(dayItems.map((item) => [item.title, item.resolvedTime, item.resolvedDate, item.needsClarification, item.allDayEvent]), [
      ['موعد دكتور', null, '2026-08-16', false, true],
    ]);
    const dayConfirmed = await record('capture.appointmentNoTimeConfirmation', 200, await confirmPost(request('/api/mobile/capture/confirm', {
      uid: APPOINTMENT_DAY_USER,
      body: { proposalId: dayDoctor.proposalId, itemIds: [dayDoctorItem.itemId], revision: dayClarified.revision },
    })));
    assert.equal(dayConfirmed.success, true);
    assert.deepEqual((dayConfirmed.persisted as Array<{ resolvedTime: string | null }>).map((item) => item.resolvedTime), [null]);

    // ── a deadline with a day and no hour (FX3) ────────────────────
    // «بدي أدفع فاتورة الكهربا قبل آخر الشهر», through the real route: one
    // settled item — the month's last day in `resolvedDate`, no `resolvedTime`,
    // no question — which confirms as an all-day `due_by`.
    const bill = await record('capture.allDayDeadline', 200, await capturePost(request('/api/mobile/capture', {
      uid: DEADLINE_USER,
      body: { text: 'بدي أدفع فاتورة الكهربا قبل آخر الشهر', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })));
    assert.equal(bill.status, 'proposed');
    const billItems = bill.items as Array<{ itemId: string; title: string; resolvedTime: string | null; resolvedDate?: string; dateEstimated?: boolean; needsClarification: boolean }>;
    assert.deepEqual(billItems.map((item) => [item.title, item.resolvedTime, item.resolvedDate, item.dateEstimated, item.needsClarification]), [
      ['أدفع فاتورة الكهربا', null, '2026-08-31', false, false],
    ]);
    const billConfirmed = await record('capture.allDayDeadlineConfirmation', 200, await confirmPost(request('/api/mobile/capture/confirm', {
      uid: DEADLINE_USER,
      body: { proposalId: bill.proposalId, itemIds: [billItems[0]!.itemId] },
    })));
    assert.equal(billConfirmed.success, true);
    // No hour was chosen, so none is reported back: the midnight in `dueAt`
    // is not a time to show on the saved screen.
    assert.deepEqual((billConfirmed.persisted as Array<{ resolvedTime: string | null }>).map((item) => item.resolvedTime), [null]);

    // «عندي تدريب كل سبت من الساعة 10 لـ 4» (FIX-R8-CAPTURE): a one-off on
    // the next Saturday, the day marked ours, with the weekly hint the
    // recurring-block lane will read; confirmed, an event with its end.
    const weekly = await record('capture.weeklyRange', 200, await capturePost(request('/api/mobile/capture', {
      uid: WEEKLY_USER,
      body: { text: 'عندي تدريب كل سبت من الساعة 10 لـ 4', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })), (body) => body, (live, stable) => {
      const liveItems = live.items as Array<{ resolvedTime: string | null; endTime?: string }>;
      const liveRange = liveItems.find((item) => item.endTime);
      assert.ok(liveRange?.resolvedTime && liveRange.endTime, 'capture.weeklyRange has no live start/end pair');
      const duration = Date.parse(liveRange.endTime) - Date.parse(liveRange.resolvedTime);
      assert.equal(duration, 6 * 3_600_000, 'capture.weeklyRange live duration drifted before fixture pinning');
      const stableItems = stable.items as Array<Record<string, unknown>>;
      return {
        ...stable,
        items: stableItems.map((item, index) => {
          const liveItem = liveItems[index];
          if (!liveItem?.endTime) return item;
          assert.equal(typeof item.resolvedTime, 'string', 'capture.weeklyRange stable start is missing');
          return {
            ...item,
            endTime: new Date(Date.parse(item.resolvedTime as string) + duration).toISOString(),
          };
        }),
      };
    });
    const weeklyItems = weekly.items as Array<{ itemId: string; title: string; resolvedDate?: string; dateEstimated?: boolean; recurrenceHint?: unknown }>;
    assert.deepEqual(weeklyItems.map((item) => [item.title, item.resolvedDate, item.dateEstimated, item.recurrenceHint]), [
      ['عندي تدريب كل سبت', '2026-08-15', false, { weekdays: [6], start: '10:00', end: '16:00' }],
    ]);
    assert.ok(weeklyItems[0], `the weekly-range fixture has no item: ${JSON.stringify(weekly)}`);
    const weeklyConfirmed = await record('capture.weeklyRangeConfirmation', 200, await confirmPost(request('/api/mobile/capture/confirm', {
      uid: WEEKLY_USER,
      body: { proposalId: weekly.proposalId, itemIds: [weeklyItems[0]!.itemId] },
    })));
    assert.equal(weeklyConfirmed.success, true);
    // The same item offers itself as a weekly block («كل سبت · 10:00–16:00»);
    // the confirm above did not name it, so it stayed the one-off it showed.
    assert.deepEqual((weekly.items as Array<{ weeklyBlock?: unknown }>)[0]!.weeklyBlock, {
      title: 'تدريب', weekdays: [6], start: '10:00', end: '16:00', timezone: 'Asia/Jerusalem',
    });
    assert.deepEqual(weeklyConfirmed.weeklyBlocks, []);

    // ── weekly fixed blocks («ثابت أسبوعي») ─────────────────────────
    // Confirmed from a capture: the item is named in `weeklyBlockItemIds`,
    // and the block (with its device-event fields) comes back instead of a
    // commitment.
    const weeklyOffer = await capturePost(request('/api/mobile/capture', {
      uid: WEEKLY_BLOCK_USER,
      body: { text: 'عندي تدريب كل سبت من الساعة 10 لـ 4', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    })).then((response) => response.json()) as { proposalId: string; items: Array<{ itemId: string }> };
    assert.ok(weeklyOffer.items[0], `the weekly-block fixture has no offer: ${JSON.stringify(weeklyOffer)}`);
    const weeklyItemId = weeklyOffer.items[0]!.itemId;
    const weeklyBlockConfirmed = await record('capture.weeklyBlockConfirmation', 200, await confirmPost(request('/api/mobile/capture/confirm', {
      uid: WEEKLY_BLOCK_USER,
      body: { proposalId: weeklyOffer.proposalId, itemIds: [weeklyItemId], weeklyBlockItemIds: [weeklyItemId] },
    })), pinWeekly);
    assert.deepEqual(weeklyBlockConfirmed.persisted, []);
    const confirmedBlocks = weeklyBlockConfirmed.weeklyBlocks as Array<{ itemId: string; block: { id: string; source: string; deviceEvent: { weekdays: number[] } } }>;
    assert.equal(confirmedBlocks.length, 1);
    assert.equal(confirmedBlocks[0]!.block.source, 'capture');
    assert.deepEqual(confirmedBlocks[0]!.block.deviceEvent.weekdays, [6]);

    // Created on the weekly-blocks screen: every day, so the occurrences
    // fixture has rows whatever day this runs.
    const weeklyCreated = await record('weeklyBlocks.created', 201, await weeklyBlocksPost(request('/api/mobile/weekly-blocks', {
      uid: WEEKLY_BLOCK_USER,
      body: {
        title: 'دوام', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '16:00', timezone: 'Asia/Jerusalem',
        confirmation: { confirmedByUserAt: REFERENCE_TIME },
      },
    })), pinWeekly);
    const weeklyBlockId = (weeklyCreated.block as { id: string }).id;
    const weeklyList = await record('weeklyBlocks.list', 200, await weeklyBlocksGet(request('/api/mobile/weekly-blocks', { uid: WEEKLY_BLOCK_USER })), pinWeekly);
    assert.equal((weeklyList.items as unknown[]).length, 2);
    // How many rows the next seven days hold, and which of two blocks starting
    // at the same minute sorts first, depend on the real clock and on random
    // ids. The first row of each block is recorded, ordered by title, so the
    // file changes only when the row's shape does.
    const onePerBlock = (body: Record<string, unknown>) => {
      const seen = new Set<string>();
      const items = (body.items as Array<{ weeklyBlockId: string; title: string }>)
        .filter((item) => !seen.has(item.weeklyBlockId) && Boolean(seen.add(item.weeklyBlockId)))
        .sort((left, right) => compareByCodePoint(left.title, right.title));
      return { ...body, items };
    };
    const occurrences = await record('weeklyBlocks.occurrences', 200, await weeklyOccurrencesGet(request('/api/mobile/weekly-blocks/occurrences', { uid: WEEKLY_BLOCK_USER })), onePerBlock);
    assert.ok((occurrences.items as Array<{ title: string }>).some((item) => item.title === 'دوام'), 'the occurrences fixture has no titled row');
    const weeklyPaused = await record('weeklyBlocks.paused', 200, await weeklyBlockPatch(request(`/api/mobile/weekly-blocks/${weeklyBlockId}`, {
      uid: WEEKLY_BLOCK_USER, method: 'PATCH', body: { status: 'paused' },
    }), { params: Promise.resolve({ id: weeklyBlockId }) }), pinWeekly);
    assert.equal((weeklyPaused.block as { deviceEvent: unknown }).deviceEvent, null);
    await record('weeklyBlocks.overnightRefused', 400, await weeklyBlocksPost(request('/api/mobile/weekly-blocks', {
      uid: WEEKLY_BLOCK_USER,
      body: {
        title: 'مناوبة', weekdays: [5], start: '22:00', end: '02:00', timezone: 'Asia/Jerusalem',
        confirmation: { confirmedByUserAt: REFERENCE_TIME },
      },
    })));
    await record('weeklyBlocks.deleted', 200, await weeklyBlockDelete(request(`/api/mobile/weekly-blocks/${weeklyBlockId}`, {
      uid: WEEKLY_BLOCK_USER, method: 'DELETE',
    }), { params: Promise.resolve({ id: weeklyBlockId }) }));

    // ── share intake (UC-3.0, #183) ────────────────────────────────
    // The same proposal shape as `capture.proposal`, plus the `share`
    // envelope. Generated from a real multipart body.
    const shared = await record('capture.shareProposal', 200, await sharePost(
      shareRequest('Call the dentist tomorrow at 3pm'),
    ));
    assert.equal(shared.status, 'proposed');
    assert.ok(Array.isArray(shared.items) && (shared.items as unknown[]).length > 0);
    const envelope = shared.share as {
      channel?: string;
      totalBytes?: number;
      evidence?: Array<{ itemId: string; sourceIndex: number | null; excerpt: string }>;
      evidenceDropped?: boolean;
      metrics?: Record<string, number>;
    };
    assert.equal(envelope.channel, 'plain-text');
    assert.equal(envelope.totalBytes, 0);
    // The evidence four lanes build on, generated by the real handler rather
    // than written into a fixture by hand: one entry per item, naming an item
    // that is actually in the proposal, `sourceIndex` null because this share
    // was text rather than a file (#183 step 7f).
    assert.equal(envelope.evidenceDropped, false);
    assert.equal(envelope.evidence?.length, (shared.items as unknown[]).length);
    assert.equal(envelope.evidence?.[0]?.sourceIndex, null);
    assert.ok((envelope.evidence?.[0]?.excerpt ?? '').length > 0);
    assert.ok((envelope.evidence?.[0]?.excerpt ?? '').length <= 140);
    // Numbers only, and actually populated — the field used to be dead.
    assert.ok(Object.values(envelope.metrics ?? {}).every((value) => typeof value === 'number'));
    assert.equal(envelope.metrics?.textSegments, 1);

    // The failure shape the client has to read since #252: a confirm that
    // persisted nothing answers 404, not 200, and names the items it refused.
    await record('capture.confirmationFailed', 404, await confirmPost(request('/api/mobile/capture/confirm', {
      body: { proposalId: 'proposal-that-does-not-exist', itemIds: ['item-1'] },
    })));

    // ── the capture chat «احكيها» (2026-09-30) ──────────────────────
    // No model is configured here, so this is the rules fallback the chat
    // answers with whenever the model cannot: `engine: 'rules'`, the rules'
    // proposal of the person's turns, and a template reply in their language.
    const chatRules = await record('capture.chatRules', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: { message: 'ذكرني بكرا الساعة 5 المسا أحكي مع الدكتور', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
      uid: CHAT_USER,
    })));
    assert.equal(chatRules.engine, 'rules');
    assert.equal((chatRules.proposal as { items: unknown[] }).items.length, 1);
    // CA3.10: the day's model allowance spent. The model is refused with the
    // daily cap (scripted, no network), the rules answer, and the answer says
    // so with `dailyAiLimitReached: true` — never which counter, never a number.
    const dailyLimitUser = uidFor('ChatDailyLimitFixture');
    await aiConsentPut(request('/api/mobile/consents/ai-processing', {
      method: 'PUT',
      body: { state: 'granted', version: AI_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
      uid: dailyLimitUser,
    }));
    setCaptureChatDependenciesForTests({
      llmProviderFor: () => async () => { throw new LLMUnavailableError('cost_cap:user_daily'); },
    });
    try {
      const chatDailyLimit = await record('capture.chatDailyLimit', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: { message: 'ذكرني بكرا الساعة 5 المسا أحكي مع الدكتور', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
        uid: dailyLimitUser,
      })));
      assert.equal(chatDailyLimit.engine, 'rules');
      assert.equal(chatDailyLimit.dailyAiLimitReached, true);
    } finally {
      setCaptureChatDependenciesForTests(null);
    }
    const chatQuestion = await record('capture.chatQuestion', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: { message: 'بدي روح عالبنك بكرا', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
      uid: uidFor('ChatQuestionFixture'),
    })));
    assert.ok(chatQuestion.asked && typeof chatQuestion.asked === 'object', 'capture.chatQuestion has no structured question');
    assert.ok(String(chatQuestion.reply).endsWith(String((chatQuestion.asked as { text: string }).text)));
    const understoodMany = await record('capture.chatUnderstoodMany', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: {
        message: 'لازم اتصل بأمي بكرا الساعة 5 المسا، وعم بفكر أسافر الصيف الجاي، وبدي أدفع فاتورة الكهربا يوم الخميس الساعة 10 الصبح، وحابب أنزل بالوزن، ومستني رد من المدير على الإجازة',
        timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar',
      },
      uid: CHAT_USER,
    })), (body) => body, pinCaptureUnderstanding);
    assert.equal((understoodMany.proposal as { understood: unknown[] }).understood.length, 5);
    const consideration = await record('capture.chatConsideration', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: { message: 'عم بفكر أسافر الصيف الجاي', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar' },
      uid: CHAT_USER,
    })), (body) => body, pinCaptureUnderstanding);
    assert.equal((consideration.proposal as { items: unknown[] }).items.length, 0);
    const goalStatement = await record('capture.chatGoalStatement', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: { message: 'حابب أنزل بالوزن', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar' },
      uid: CHAT_USER,
    })), (body) => body, pinCaptureUnderstanding);
    assert.equal((goalStatement.proposal as { items: unknown[] }).items.length, 0);
    const range = await record('capture.chatRange', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: { message: 'Meeting tomorrow from 4 to 8pm', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'en' },
      uid: CHAT_USER,
    })), (body) => body, (live, stable) => {
      const liveItems = (live.proposal as { items: Array<{ resolvedTime: string | null; endTime?: string }> }).items;
      const liveRange = liveItems.find((item) => item.endTime);
      assert.ok(liveRange?.resolvedTime && liveRange.endTime, 'capture.chatRange has no live start/end pair');
      assert.equal(
        Date.parse(liveRange.endTime) - Date.parse(liveRange.resolvedTime),
        4 * 3_600_000,
        'capture.chatRange live duration drifted before fixture pinning',
      );
      const pinned = pinCaptureUnderstanding(live, stable);
      const proposal = pinned.proposal as { items: Array<Record<string, unknown>> };
      return {
        ...pinned,
        proposal: {
          ...(pinned.proposal as Record<string, unknown>),
          items: proposal.items.map((item) => item.endTime ? { ...item, endTime: '2026-08-09T13:00:00.000Z' } : item),
        },
      };
    });
    assert.ok((range.proposal as { items: Array<{ endTime?: string }> }).items.some((item) => item.endTime));

    // M2b structured edits, through the real chat route. The first case makes
    // the consideration actionable and moves the original commitment to an
    // idea, so one fixture holds both kind directions and their stable ids.
    const kindFirstResponse = await chatPost(request('/api/mobile/capture/chat', {
      body: {
        message: 'لازم اتصل بأمي بكرا الساعة 5 المسا، وعم بفكر أسافر الصيف الجاي',
        timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar',
      },
      uid: CHAT_USER,
    }));
    assert.equal(kindFirstResponse.status, 200);
    const kindFirst = await kindFirstResponse.json() as Record<string, unknown>;
    const kindProposal = kindFirst.proposal as { proposalId: string; revision: number; items: Array<{ itemId: string }>; seeds: Array<{ seedItemId: string }> };
    const promotedResponse = await chatPost(request('/api/mobile/capture/chat', {
      body: {
        conversationId: kindFirst.conversationId,
        edit: { proposalId: kindProposal.proposalId, revision: kindProposal.revision, target: { seedItemId: kindProposal.seeds[0]!.seedItemId }, change: { kind: 'commitment' } },
        timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar',
      }, uid: CHAT_USER,
    }));
    assert.equal(promotedResponse.status, 200);
    const promoted = await promotedResponse.json() as Record<string, unknown>;
    const promotedProposal = promoted.proposal as { proposalId: string; revision: number };
    const kindEdited = await record('capture.chatEditKind', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: {
        conversationId: kindFirst.conversationId,
        edit: { proposalId: promotedProposal.proposalId, revision: promotedProposal.revision, target: { itemId: kindProposal.items[0]!.itemId }, change: { kind: 'idea' } },
        timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar',
      }, uid: CHAT_USER,
    })), (body) => body, pinCaptureUnderstanding);
    assert.ok((kindEdited.proposal as { items: unknown[] }).items.length > 0);
    assert.ok((kindEdited.proposal as { seeds: Array<{ kind: string }> }).seeds.some((seed) => seed.kind === 'idea'));

    const rangeProposal = range.proposal as { proposalId: string; revision: number; items: Array<{ itemId: string; resolvedTime: string; endTime?: string }> };
    const rangeItem = rangeProposal.items.find((item) => item.endTime)!;
    const rangeDuration = Date.parse(rangeItem.endTime!) - Date.parse(rangeItem.resolvedTime);
    // The edit's due instant is three days after the pinned clock, so it stays
    // in the future and its calendar date is the same on every run.
    const chatEditDue = new Date(Date.parse(FIXTURE_NOW) + 72 * 3_600_000).toISOString();
    mock.timers.enable({ apis: ['Date'], now: Date.parse(FIXTURE_NOW) });
    const movedRange = await record('capture.chatEditTime', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: {
        conversationId: range.conversationId,
        edit: { proposalId: rangeProposal.proposalId, revision: rangeProposal.revision, target: { itemId: rangeItem.itemId }, change: { time: { at: chatEditDue, timeZone: 'Asia/Jerusalem' } } },
        timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'en',
      }, uid: CHAT_USER,
    })), (body) => body, (live, stable) => {
      const pinned = pinCaptureUnderstanding(live, stable);
      const proposal = pinned.proposal as { items: Array<Record<string, unknown>> };
      return { ...pinned, proposal: { ...(pinned.proposal as Record<string, unknown>), items: proposal.items.map((item) => item.endTime ? { ...item, endTime: new Date(Date.parse(item.resolvedTime as string) + rangeDuration).toISOString() } : item) } };
    });
    mock.timers.reset();
    assert.ok((movedRange.proposal as { items: Array<{ endTime?: string }> }).items.some((item) => item.endTime));

    const wordsProposal = chatRules.proposal as { proposalId: string; revision: number; items: Array<{ itemId: string }> };
    const wordsEdit = { proposalId: wordsProposal.proposalId, revision: wordsProposal.revision, target: { itemId: wordsProposal.items[0]!.itemId }, change: { text: 'احكي مع طبيب الأسنان' } };
    const wordsEdited = await record('capture.chatEditWords', 200, await chatPost(request('/api/mobile/capture/chat', {
      body: { conversationId: chatRules.conversationId, edit: wordsEdit, timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar' }, uid: CHAT_USER,
    })), (body) => body, pinCaptureUnderstanding);
    const staleEdit = { ...wordsEdit, change: { text: 'احكي مع العيادة' } };
    await record('capture.chatEditStale', 409, await chatPost(request('/api/mobile/capture/chat', {
      body: { conversationId: chatRules.conversationId, edit: staleEdit, timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar' }, uid: CHAT_USER,
    })), (body) => body, (live, stable) => ({
      ...stable,
      answer: pinCaptureUnderstanding(live.answer as Record<string, unknown>, stable.answer as Record<string, unknown>),
    }));
    assert.equal((wordsEdited.proposal as { revision: number }).revision, 1);
    // Another account's id, an expired one and one that never existed are one answer.
    await record('capture.chatNotFound', 404, await chatPost(request('/api/mobile/capture/chat', {
      body: { conversationId: '00000000-0000-4000-8000-000000000999', message: 'make it 6', timezone: 'Asia/Jerusalem' },
      uid: CHAT_USER,
    })));
    // The capture's own 413, which the phone already maps to `aiInputTooLong`.
    await record('capture.chatTooLong', 413, await chatPost(request('/api/mobile/capture/chat', {
      body: { message: 'x'.repeat(2_001), timezone: 'Asia/Jerusalem' },
      uid: CHAT_USER,
    })));

    // ── contract-v8 capture kinds (M3b) ───────────────────────────
    // Build one thought-entry conversation with all three new persisted
    // families. Earlier turns are intentionally not fixtures: the final answer
    // is the client contract, while the live ids are chained into its edit and
    // confirm requests.
    process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS = 'true';
    mock.timers.enable({ apis: ['Date'], now: Date.parse(REFERENCE_TIME) });
    try {
    const kindsTurn = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const response = await chatPost(request('/api/mobile/capture/chat', { body, uid: CAPTURE_KINDS_USER }));
      const answer = await response.json() as Record<string, unknown>;
      assert.equal(response.status, 200, JSON.stringify(answer));
      return answer;
    };
    let kindsAnswer = await kindsTurn({
      message: 'عم بفكر أزور الطبيب بكرا الساعة 4 المسا', entry: 'thought', locale: 'ar',
      timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME,
    });
    kindsAnswer = await kindsTurn({
      conversationId: kindsAnswer.conversationId, message: 'وبدي أمشي نص ساعة كل يوم الصبح', locale: 'ar',
      timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME,
    });
    kindsAnswer = await kindsTurn({
      conversationId: kindsAnswer.conversationId, message: 'وحابب أنزل بالوزن', locale: 'ar',
      timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME,
    });
    const beforeGoal = kindsAnswer.proposal as {
      proposalId: string; revision: number;
      seeds: Array<{ seedItemId: string; kind: string; suggestedTime?: unknown }>;
    };
    const goalSeed = beforeGoal.seeds.find((seed) => seed.kind === 'possible_goal');
    assert.ok(goalSeed, 'the mixed capture has no goal seed to promote');
    const kindsEditedResponse = await chatPost(request('/api/mobile/capture/chat', {
      body: {
        conversationId: kindsAnswer.conversationId,
        edit: {
          proposalId: beforeGoal.proposalId, revision: beforeGoal.revision,
          target: { seedItemId: goalSeed.seedItemId }, change: { kind: 'goal' },
        },
        timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar',
      },
      uid: CAPTURE_KINDS_USER,
    }));
    kindsAnswer = await record('capture.chatKinds', 200, kindsEditedResponse, (body) => body, pinCaptureUnderstanding);
    const kindsProposal = kindsAnswer.proposal as {
      proposalId: string;
      habits: Array<{ habitItemId: string }>;
      goals: Array<{ goalItemId: string }>;
      seeds: Array<{ seedItemId: string; suggestedTime?: unknown }>;
    };
    assert.equal(kindsProposal.habits.length, 1);
    assert.equal(kindsProposal.goals.length, 1);
    assert.equal(kindsProposal.seeds.length, 1);
    assert.ok(kindsProposal.seeds[0]!.suggestedTime, 'the thought seed lost its suggested time');

    const mixedSelection = {
      proposalId: kindsProposal.proposalId,
      selectedItemIds: [],
      selectedHabitItemIds: kindsProposal.habits.map((habit) => habit.habitItemId),
      selectedGoalItemIds: kindsProposal.goals.map((goal) => goal.goalItemId),
      selectedSeedItemIds: kindsProposal.seeds.map((seed) => seed.seedItemId),
      idempotencyKey: 'fixture-capture-kinds-confirm',
    };
    await record('capture.confirmGoalInvalid', 400, await confirmPost(request('/api/mobile/capture/confirm', {
      body: { ...mixedSelection, selectedHabitItemIds: [], selectedGoalItemIds: ['goal-not-in-proposal'], selectedSeedItemIds: [], idempotencyKey: 'fixture-goal-invalid' },
      uid: CAPTURE_KINDS_USER,
    })));
    await record('capture.confirmSeedInvalid', 400, await confirmPost(request('/api/mobile/capture/confirm', {
      body: { ...mixedSelection, selectedHabitItemIds: [], selectedGoalItemIds: [], selectedSeedItemIds: ['seed-not-in-proposal'], idempotencyKey: 'fixture-seed-invalid' },
      uid: CAPTURE_KINDS_USER,
    })));

    const incompleteHabitAnswer = await kindsTurn({
      message: 'بدي أبلّش عادة المشي', entry: 'habit', locale: 'ar',
      timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME,
    });
    const incompleteHabit = (incompleteHabitAnswer.proposal as {
      proposalId: string; habits: Array<{ habitItemId: string }>;
    });
    await record('capture.confirmHabitInvalid', 400, await confirmPost(request('/api/mobile/capture/confirm', {
      body: {
        proposalId: incompleteHabit.proposalId, selectedItemIds: [],
        selectedHabitItemIds: incompleteHabit.habits.map((habit) => habit.habitItemId),
        selectedGoalItemIds: [], selectedSeedItemIds: [], idempotencyKey: 'fixture-habit-invalid',
      },
      uid: CAPTURE_KINDS_USER,
    })));
    // The public chat normally stays far below Firestore's atomic-write cap.
    // Inflate a throwaway, valid daily-habit proposal at the durable seam so
    // the client's typed refusal fixture still comes from the real route.
    const proposalStore = createStorageCaptureProposalStore();
    const oversized = await proposalStore.get(kindsProposal.proposalId);
    assert.ok(oversized, 'the mixed capture proposal was not stored');
    const originalHabit = oversized.contract.habits![0]!;
    const oversizedHabits = Array.from({ length: 16 }, (_, index) => ({
      ...originalHabit,
      habitItemId: `${originalHabit.habitItemId}-${index + 1}`,
      pointId: `${originalHabit.pointId}-${index + 1}`,
    }));
    oversized.contract = { ...oversized.contract, habits: oversizedHabits };
    await proposalStore.put(oversized);
    await record('capture.confirmTooManyWrites', 400, await confirmPost(request('/api/mobile/capture/confirm', {
      body: {
        proposalId: oversized.contract.proposalId,
        selectedItemIds: [],
        selectedHabitItemIds: oversizedHabits.map((habit) => habit.habitItemId),
        selectedGoalItemIds: [], selectedSeedItemIds: [], idempotencyKey: 'fixture-too-many-writes',
      },
      uid: CAPTURE_KINDS_USER,
    })));
    // Restore the mixed proposal used by the remaining gate/refusal fixtures.
    oversized.contract = { ...oversized.contract, habits: [originalHabit] };
    await proposalStore.put(oversized);
    process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS = 'false';
    await record('capture.confirmKindsUnavailable', 409, await confirmPost(request('/api/mobile/capture/confirm', {
      body: mixedSelection, uid: CAPTURE_KINDS_USER,
    })));
    process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS = 'true';
    process.env.MAYBESITTER_FEATURE_MEMORY = 'false';
    await record('capture.confirmGoalsUnavailable', 409, await confirmPost(request('/api/mobile/capture/confirm', {
      body: mixedSelection, uid: CAPTURE_KINDS_USER,
    })));
    process.env.MAYBESITTER_FEATURE_MEMORY = 'true';
    const kindsConfirmation = await record('capture.kindsConfirmation', 200, await confirmPost(request('/api/mobile/capture/confirm', {
      body: mixedSelection, uid: CAPTURE_KINDS_USER,
    })), (body) => body, pinCaptureKindsIds);
    assert.equal((kindsConfirmation.habitsPersisted as unknown[]).length, 1);
    assert.equal((kindsConfirmation.goalsPersisted as unknown[]).length, 1);
    assert.equal((kindsConfirmation.seedsPersisted as unknown[]).length, 1);
    const kindsExport = await record('account.captureKindsExport', 200, await accountExportGet(
      request('/api/mobile/account/export', { uid: CAPTURE_KINDS_USER }),
    ), pinCaptureKindsExport, pinCaptureKindsIds);
    const kindsCollections = kindsExport.collections as Record<string, unknown[]>;
    assert.equal(kindsCollections.habits.length, 1, 'the capture-created habit is absent from export');
    assert.ok(kindsCollections.habitOccurrences.length > 0, 'the capture-created habit occurrences are absent from export');
    assert.equal(kindsCollections.memory.length, 1, 'the capture-created goal is absent from export');
    assert.equal(kindsCollections.intentSeeds.length, 1, 'the capture-created seed is absent from export');
    await record('capture.confirmKeyReused', 409, await confirmPost(request('/api/mobile/capture/confirm', {
      body: { ...mixedSelection, selectedSeedItemIds: [] }, uid: CAPTURE_KINDS_USER,
    })));
    } finally {
      mock.timers.reset();
      process.env.MAYBESITTER_FEATURE_MEMORY = 'true';
      process.env.MAYBESITTER_FEATURE_CAPTURE_KINDS = 'false';
    }

    // ── commitments ────────────────────────────────────────────────
    const today = await record('commitments.today', 200, await todayGet(
      request(`/api/mobile/commitments/today?referenceTime=${REFERENCE_TIME}&timezone=Asia%2FJerusalem`),
    ));
    assert.ok(Array.isArray(today.items));

    await record('commitments.upcoming', 200, await upcomingGet(
      request(`/api/mobile/commitments/upcoming?referenceTime=${REFERENCE_TIME}&timezone=Asia%2FJerusalem`),
    ));

    await record('commitments.one', 200, await commitmentGet(
      request(`/api/mobile/commitments/${commitmentId}`),
      params(commitmentId),
    ));

    await record('commitments.patched', 200, await commitmentPatch(
      new Request(`${BASE}/api/mobile/commitments/${commitmentId}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${tokenFor(USER)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Call the dentist', dueDate: PATCHED_DUE_DATE }),
      }),
      params(commitmentId),
    ));

    // The place reminder (closure CL4): what the edit sheet sends, and the DTO
    // it gets back. Removed again straight away, so every later fixture reads
    // the commitment exactly as it did before this one was added.
    await record('commitments.placeReminder', 200, await commitmentPatch(
      new Request(`${BASE}/api/mobile/commitments/${commitmentId}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${tokenFor(USER)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ locationTrigger: { kind: 'arrive', placeId: 'place_home', label: 'Home' } }),
      }),
      params(commitmentId),
    ));
    const placeReminderCleared = await commitmentPatch(
      new Request(`${BASE}/api/mobile/commitments/${commitmentId}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${tokenFor(USER)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ locationTrigger: null }),
      }),
      params(commitmentId),
    );
    assert.equal(placeReminderCleared.status, 200);

    await record('commitments.action', 200, await actionPost(
      request(`/api/mobile/commitments/${commitmentId}/actions`, { body: { action: 'complete' } }),
      params(commitmentId),
    ));

    // ── «ما اتصرّفت فيها» (lane E2) ───────────────────────────────
    // The list, «لا تسألني عنها» once and again (a replay), and the refusal for
    // an item that is not in the place. Done, a new date and dropped on purpose
    // are `commitments.action` above: the same route, the same commands.
    await seedLiveAccount(UNHANDLED_USER);
    await persistParticipantState(UNHANDLED_USER, unhandledFixtureState());
    const unhandled = await record('commitments.unhandled', 200, await unhandledGet(
      request(`/api/mobile/commitments/unhandled?referenceTime=${REFERENCE_TIME}`, { uid: UNHANDLED_USER }),
    ));
    assert.equal((unhandled.items as unknown[]).length, 2);
    await record('commitments.unhandledDismissed', 200, await unhandledPost(request('/api/mobile/commitments/unhandled', {
      body: { action: 'dismiss', commitmentId: 'fixture-unhandled-deadline' }, uid: UNHANDLED_USER,
    })));
    await record('commitments.unhandledReplayed', 200, await unhandledPost(request('/api/mobile/commitments/unhandled', {
      body: { action: 'dismiss', commitmentId: 'fixture-unhandled-deadline' }, uid: UNHANDLED_USER,
    })));
    await record('commitments.unhandledNotHere', 409, await unhandledPost(request('/api/mobile/commitments/unhandled', {
      body: { action: 'dismiss', commitmentId: 'fixture-unhandled-task' }, uid: UNHANDLED_USER,
    })));

    // ── «الكل» with what was dropped today (sim-1120 D) ───────────
    // The commitments screen's one read of Today: the same list shape, a
    // dropped item in it, on the day it was dropped.
    await seedLiveAccount(DROPPED_LIST_USER);
    await applyParticipantCommands(DROPPED_LIST_USER, [
      { type: 'CreateDraft', now: '2026-08-08T08:00:00.000Z', commitment: { id: 'fixture-open', kind: 'task', title: 'Call the bank',
        timeSpec: { kind: 'unscheduled', dueAt: null, remindAt: null, timezone: 'Asia/Jerusalem' } }, draftStatus: 'pending_confirmation' },
      { type: 'ConfirmCommitment', commitmentId: 'fixture-open', now: '2026-08-08T08:01:00.000Z' },
      { type: 'CreateDraft', now: '2026-08-08T08:02:00.000Z', commitment: { id: 'fixture-dropped', kind: 'task', title: 'Sort the university papers',
        timeSpec: { kind: 'unscheduled', dueAt: null, remindAt: null, timezone: 'Asia/Jerusalem' } }, draftStatus: 'pending_confirmation' },
      { type: 'ConfirmCommitment', commitmentId: 'fixture-dropped', now: '2026-08-08T08:03:00.000Z' },
      { type: 'Drop', commitmentId: 'fixture-dropped', now: '2026-08-09T07:00:00.000Z' },
    ] as Command[]);
    const withDropped = await record('commitments.todayWithDropped', 200, await todayGet(
      request(`/api/mobile/commitments/today?referenceTime=${REFERENCE_TIME}&timezone=Asia%2FJerusalem&include=dropped`, { uid: DROPPED_LIST_USER }),
    ));
    assert.deepEqual((withDropped.items as { id: string; status: string }[]).map((item) => [item.id, item.status]).sort(),
      [['fixture-dropped', 'dropped'], ['fixture-open', 'active']]);

    // ── capture's gentle follow-up (lane E3) ──────────────────────
    // The same place under an account of its own, its newest item asked about on a
    // finished chat turn (the rules answer, no model) with the flag on.
    const followUpUser = uidFor('FollowUpFixtureUser');
    const previousFollowUp = process.env.MAYBESITTER_FEATURE_CAPTURE_FOLLOW_UP;
    process.env.MAYBESITTER_FEATURE_CAPTURE_FOLLOW_UP = 'true';
    try {
      await seedLiveAccount(followUpUser);
      await persistParticipantState(followUpUser, unhandledFixtureState());
      const followUp = await record('capture.chatFollowUp', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: { message: 'مرحبا', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar' },
        uid: followUpUser,
      })));
      assert.equal(((followUp.followUp as { items: unknown[] } | undefined)?.items ?? []).length, 1, 'capture.chatFollowUp asks about one item');
    } finally {
      if (previousFollowUp === undefined) delete process.env.MAYBESITTER_FEATURE_CAPTURE_FOLLOW_UP;
      else process.env.MAYBESITTER_FEATURE_CAPTURE_FOLLOW_UP = previousFollowUp;
    }

    // ── the device calendar (UC-3.1, #185) ─────────────────────────
    // Recorded in the order the app performs them: claim the link, read the
    // commitment back with it attached, watch a second installation be refused,
    // then forget it. `commitments.one` above is the same read with no link, so
    // both halves of the nullable field are a fixture rather than a belief.
    await record('calendar.settingsDefault', 200, await calendarSettingsGet(
      request('/api/mobile/settings/calendar'),
    ));
    await record('calendar.settingsSaved', 200, await calendarSettingsPut(
      request('/api/mobile/settings/calendar', { method: 'PUT', body: { writeTarget: 'device' } }),
    ));

    await record('calendar.linkStored', 200, await calendarLinkPut(
      request(`/api/mobile/commitments/${commitmentId}/device-calendar-link`, {
        method: 'PUT',
        body: {
          writerId: 'writer-phone',
          calendarId: 'calendar-1',
          eventId: 'event-1',
          contentHash: 'b1946ac92492d2347c6235b4d2611184',
          state: 'linked',
        },
      }),
      params(commitmentId),
    ));

    await record('commitments.oneLinked', 200, await commitmentGet(
      request(`/api/mobile/commitments/${commitmentId}`),
      params(commitmentId),
    ));

    await record('calendar.linkConflict', 409, await calendarLinkPut(
      request(`/api/mobile/commitments/${commitmentId}/device-calendar-link`, {
        method: 'PUT',
        body: {
          writerId: 'writer-tablet',
          calendarId: 'calendar-2',
          eventId: 'event-2',
          contentHash: 'b1946ac92492d2347c6235b4d2611184',
          state: 'linked',
        },
      }),
      params(commitmentId),
    ));

    await record('calendar.linkRemoved', 200, await calendarLinkDelete(
      request(`/api/mobile/commitments/${commitmentId}/device-calendar-link?writerId=writer-phone`, {
        method: 'DELETE',
      }),
      params(commitmentId),
    ));

    // ── busy time (UC-3.2, #186) ───────────────────────────────────
    // The one route somebody's calendar travels over. Recorded with two blocks
    // — one timed, one all-day — and then disconnected, so both the stored and
    // the deleted shape are a fixture the app's schemas are parsed against.
    // Note what is *not* in the response: no block, no id, nothing the user
    // would recognise. An echo would be the only place in this feature where
    // busy intervals came back over the network.
    // The trust store refuses a backdated action, so these two carry the wall
    // clock rather than the fixture's reference time. Nothing recorded below
    // depends on either value.
    const trustAt = new Date().toISOString();
    await applyTrustAction(USER, { type: 'record_first_value', at: trustAt });
    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: true, at: trustAt });

    const busySource = 'device:writer-phone';
    await record('calendar.busyStored', 200, await calendarBusyPost(
      request('/api/mobile/calendar/busy', {
        body: {
          sourceId: busySource,
          platform: 'ios',
          windowStart: '2026-08-09T00:00:00.000Z',
          windowEnd: '2026-09-06T00:00:00.000Z',
          blocks: [
            {
              blockId: busyBlockId(busySource, 'event-lecture', '2026-08-10T07:00:00.000Z'),
              startAt: '2026-08-10T07:00:00.000Z',
              endAt: '2026-08-10T09:00:00.000Z',
              allDay: false,
            },
            {
              blockId: busyBlockId(busySource, 'event-holiday', '2026-08-12T00:00:00.000Z'),
              startAt: '2026-08-12T00:00:00.000Z',
              endAt: '2026-08-13T00:00:00.000Z',
              allDay: true,
            },
          ],
        },
      }),
    ));

    const busyReadPath = '/api/mobile/calendar/busy?from=2026-08-09T00%3A00%3A00.000Z&to=2026-09-06T00%3A00%3A00.000Z';
    process.env.MAYBESITTER_FEATURE_FREE_SLOTS = 'false';
    await record('calendar.busyUnavailable', 404, await calendarBusyGet(request(busyReadPath)));
    process.env.MAYBESITTER_FEATURE_FREE_SLOTS = 'true';
    await record('calendar.busyRead', 200, await calendarBusyGet(request(busyReadPath)));
    process.env.MAYBESITTER_FEATURE_FREE_SLOTS = 'false';

    // Lecture times added by hand (review of QA wave B8): stored, listed for
    // Settings → Calendar, and removed again, so the busy read above and every
    // later fixture are unchanged.
    await record('calendar.manualStored', 200, await calendarManualPost(
      request('/api/mobile/calendar/manual', {
        body: {
          proposalId: 'fixture-syllabus',
          timezone: 'Asia/Jerusalem',
          referenceTime: '2026-08-09T09:00:00.000Z',
          sessions: [{ weekday: 1, start: '10:00', end: '12:00', label: null }],
        },
      }),
    ));
    await record('calendar.manualList', 200, await calendarManualGet(request('/api/mobile/calendar/manual')));
    await record('calendar.manualDeleted', 200, await calendarManualDelete(
      request('/api/mobile/calendar/manual?proposalId=fixture-syllabus', { method: 'DELETE' }),
    ));

    await record('calendar.busyDeleted', 200, await calendarBusyDelete(
      request(`/api/mobile/calendar/busy?sourceId=${encodeURIComponent(busySource)}`, { method: 'DELETE' }),
    ));
    // And switched back off, which is what "disconnect" means for the account
    // as well as for the phone. It also leaves the trust fixtures recorded
    // below saying what they said before this section existed: the calendar
    // consent they carry is the *unconsented* shape, which is the one the
    // Trust Center renders for everybody who has never turned it on.
    // ── subscribed calendar feeds (UC-3.4, #188) ───────────────────
    // Recorded through the handlers every `/calendar/ics` route file calls
    // once it has authenticated (lib/calendar/icsFeedRoutes). Two things are
    // injected, and only two: the network — a fetch that answers a small
    // Moodle-shaped calendar instead of dialling out — and the in-memory KMS
    // double, because the real key does not exist here. Everything else,
    // including the feature flag's own check, is the production path.
    // Its own account, so accepting a deadline here does not add a commitment
    // to the activity and trust fixtures recorded for FixtureUser.
    {
      const ICS_USER = uidFor('IcsFixtureUser');
      const icsConsentAt = new Date().toISOString();
      await applyTrustAction(ICS_USER, { type: 'record_first_value', at: icsConsentAt });
      await applyTrustAction(ICS_USER, { type: 'set_calendar_consent', granted: true, at: icsConsentAt });
      const icsKms = createInMemoryKms();
      const icsNow = new Date();
      const stamp = (hours: number) => new Date(icsNow.getTime() + hours * 3_600_000)
        .toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      const calendarBody = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Moodle Pty Ltd//NONSGML Moodle//EN',
        'BEGIN:VEVENT', 'UID:essay@moodle.example', 'SUMMARY:Essay 1 is due', 'DTSTAMP:20260915T080000Z',
        `DTSTART:${stamp(48)}`, `DTEND:${stamp(48)}`, 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:lecture@moodle.example', 'SUMMARY:CS101 Lecture', 'DTSTAMP:20260915T080000Z',
        `DTSTART:${stamp(5)}`, `DTEND:${stamp(7)}`, 'END:VEVENT',
        'END:VCALENDAR', '',
      ].join('\r\n');
      const icsDeps = {
        env: { NODE_ENV: 'test', ICS_FEEDS_ENABLED: 'true' } as NodeJS.ProcessEnv,
        encryption: { kms: icsKms, env: { NODE_ENV: 'test', MAYBESITTER_KMS_KEY_NAME: icsKms.keyName } as NodeJS.ProcessEnv },
        log: () => undefined,
        fetch: async () => ({ notModified: false as const, body: calendarBody, etag: null, lastModified: null }),
      };
      const feedUrl = 'https://moodle.example/calendar/export_execute.php?authtoken=FIXTURE';

      const created = await record('icsFeeds.created', 201, await handleCreateFeed(
        request('/api/mobile/calendar/ics', { body: { url: feedUrl, label: 'CS101', autoAcceptDeadlines: false }, uid: ICS_USER }),
        ICS_USER, icsDeps,
      ));
      const feedId = (created.feed as { feedId: string }).feedId;
      assert.ok(!JSON.stringify(created).includes('authtoken'), 'a feed response carried its URL');

      const listed = await record('icsFeeds.list', 200, await handleListFeeds(request('/api/mobile/calendar/ics', { uid: ICS_USER }), ICS_USER, icsDeps));
      const itemKey = (listed.deadlines as Array<{ itemKey: string }>)[0]!.itemKey;
      assert.equal((listed.deadlines as unknown[]).length, 1);

      await record('icsFeeds.updated', 200, await handleUpdateFeed(
        request(`/api/mobile/calendar/ics/${feedId}`, { method: 'PATCH', body: { label: 'CS101 Moodle' }, uid: ICS_USER }),
        ICS_USER, feedId, icsDeps,
      ));
      await record('icsFeeds.refreshed', 200, await handleRefreshFeed(
        request(`/api/mobile/calendar/ics/${feedId}/refresh`, { method: 'POST', uid: ICS_USER }),
        ICS_USER, feedId, icsDeps,
      ));
      await record('icsFeeds.refreshTooSoon', 429, await handleRefreshFeed(
        request(`/api/mobile/calendar/ics/${feedId}/refresh`, { method: 'POST', uid: ICS_USER }),
        ICS_USER, feedId, icsDeps,
      ));
      await record('icsFeeds.deadlineAccepted', 200, await handleDeadlineDecision(
        request(`/api/mobile/calendar/ics/${feedId}/deadlines/${itemKey}`, { body: { action: 'accept' }, uid: ICS_USER }),
        ICS_USER, feedId, itemKey, icsDeps,
      ));
      await record('icsFeeds.invalidUrl', 400, await handleCreateFeed(
        request('/api/mobile/calendar/ics', { body: { url: 'http://moodle.example/calendar.ics' }, uid: ICS_USER }),
        ICS_USER, icsDeps,
      ));
      await record('icsFeeds.deleted', 200, await handleDeleteFeed(
        request(`/api/mobile/calendar/ics/${feedId}`, { method: 'DELETE', uid: ICS_USER }),
        ICS_USER, feedId, icsDeps,
      ));
      // What every deployed server without ICS_FEEDS_ENABLED answers (owner's
      // phone, 2026-09-29): the app hides the entry on exactly this body.
      await record('icsFeeds.disabled', 404, await handleListFeeds(
        request('/api/mobile/calendar/ics', { uid: ICS_USER }),
        ICS_USER, { ...icsDeps, env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv },
      ));
    }

    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: false, at: new Date().toISOString() });

    // ── activity (#201) ────────────────────────────────────────────
    // Read here, after the complete above, so the log already holds a
    // captured / confirmed / completed entry for a real commitment.
    const activity = await record('activity.list', 200, await activityGet(
      request('/api/mobile/activity?limit=50'),
    ));
    assert.ok(Array.isArray(activity.items) && (activity.items as unknown[]).length > 0,
      'the activity fixture must carry at least one entry');

    /*
     * A fixed `weekStart`, and deliberately one with nothing in it.
     *
     * The counts have to be the same on every run, and every event above is
     * stamped with the real clock — so any week that contained them would
     * change with the calendar. This is also the state #201 cares most about
     * the client rendering: a quiet week, with the Moments still there.
     */
    const summary = await record('activity.summary', 200, await activitySummaryGet(
      request('/api/mobile/activity/summary?weekStart=2026-08-09'),
    ));
    assert.equal(summary.completedCount, 0);
    assert.ok(Array.isArray(summary.moments) && (summary.moments as unknown[]).length > 0,
      'the Moments come from the counter and must survive a week with nothing in it');

    await record('commitments.notFound', 404, await commitmentGet(
      request('/api/mobile/commitments/not-a-real-commitment'),
      params('not-a-real-commitment'),
    ));

    // ── the optimistic-concurrency refusals (#148) ──────────────────
    // A second device's stale edit. The client has to be able to render the
    // newer commitment, which is why `current` is in the body.
    const stale = await commitmentPatch(
      new Request(`${BASE}/api/mobile/commitments/${commitmentId}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${tokenFor(USER)}`,
          'content-type': 'application/json',
          'if-match': '"1999-01-01T00:00:00.000Z"',
        },
        body: JSON.stringify({ title: 'An edit from a screen that had gone stale' }),
      }),
      params(commitmentId),
    );
    await record('commitments.stale', 409, stale);


    // ── financial context (#financial-v1) ──────────────────────────
    //
    // Recorded connected and populated rather than empty. An empty state is
    // all nulls, which every schema accepts and nothing proves — the fixture
    // has to carry an amount, a provenance and a conflict, or the app's schema
    // is only ever validated against the shape of "nothing here yet".
    const financialDisconnected = await record(
      'financial.connectionOff', 200, await financialConnectionGet(request('/api/mobile/financial/connection')),
    );
    assert.equal(financialDisconnected.connected, false);

    await record('financial.connected', 201, await financialConnectionPost(
      request('/api/mobile/financial/connection', { method: 'POST' }),
    ));

    await record('financial.manualSaved', 200, await financialManualPut(
      request('/api/mobile/financial/manual', {
        method: 'PUT',
        body: { field: 'cash_available', kind: 'correction', value: 60_000 },
      }),
    ));
    await financialManualPut(request('/api/mobile/financial/manual', {
      method: 'PUT',
      body: {
        label: 'Semester B tuition', category: 'tuition',
        dueAt: '2026-08-20T00:00:00.000Z', amountMinorUnits: 200_000, currency: 'ILS',
      },
    }));

    const financialManual = await record(
      'financial.manual', 200, await financialManualGet(request('/api/mobile/financial/manual')),
    );
    assert.equal((financialManual.manual as { fields: unknown[] }).fields.length, 1);

    const financialContext = await record(
      'financial.context', 200, await financialContextGet(request(`/api/mobile/financial/context?referenceTime=${REFERENCE_TIME}`)),
    );
    const financialState = financialContext.state as {
      cashAvailable: unknown; conflicts: unknown[]; upcomingObligations: unknown[];
    };
    assert.ok(financialState.cashAvailable, 'the fixture recorded a state with no amount in it');
    assert.equal(financialState.conflicts.length, 1, 'the fixture recorded no conflict, so the app never renders one');
    assert.ok(financialState.upcomingObligations.length > 0);

    // ── trust ──────────────────────────────────────────────────────
    const trust = await record('trust.state', 200, await trustGet(request('/api/mobile/pilot/trust')));
    assert.equal(trust.success, true);

    await record('trust.updated', 200, await trustPost(request('/api/mobile/pilot/trust', {
      body: { action: { type: 'set_analytics_consent', granted: true } },
    })));

    // «رجّع حسابي» (QA v3): an account the old «وقّف» locked (before #873),
    // on its own uid so no other trust fixture moves. The answer is the trust
    // shape the revoked screen parses before it lets the app back in.
    // The lock and the audit line the old mobile «وقّف» wrote together: what
    // tells it apart from an operator's revoke, which the route refuses.
    const RESUME_USER = uidFor('ResumeFixtureUser');
    const resumeLockedAt = new Date(Date.now() - 1000).toISOString();
    await getOrCreateTrust(RESUME_USER, new Date(Date.now() - 2000).toISOString());
    await applyTrustAction(RESUME_USER, { type: 'revoke', at: resumeLockedAt }, {
      audit: createPilotAuditEvent({
        version: 'v1', eventType: 'revoked', participantId: RESUME_USER, occurredAt: resumeLockedAt, outcome: 'recorded', reasonCode: 'revoke',
      }),
    });
    const resumed = await record('account.resumed', 200, await accountResumePost(
      request('/api/mobile/account/resume', { uid: RESUME_USER, method: 'POST' }),
    ));
    assert.equal((resumed.trust as { revokedAt: unknown }).revokedAt, null, 'the resume fixture is still revoked');

    const causeWatcherId = 'wtc_00000000-0000-4000-8000-000000000001';
    const causeEventId = 'evt_0000000000000001';
    const causeChangeId = 'watcher:0000000000000000000000000000000000000000000000000000000000000001';

    await getStorage().set(userSubDoc(USER, WATCHERS, causeWatcherId), {
      definition: {
        version: 'v1',
        schemaVersion: 'watcher-v1',
        watcherId: causeWatcherId,
        scopeId: USER,
        enabled: true,
        label: 'Low recovery monitor',
        source: { provider: 'whoop', connectionId: null, signalKind: 'readiness', subjectRef: 'self' },
        condition: { kind: 'threshold', metric: 'recovery', operator: 'lt', value: 33 },
        effect: 'replan_if_impacted',
        createdBy: 'user',
        createdAt: REFERENCE_TIME,
        updatedAt: REFERENCE_TIME,
      },
      runtime: {
        watcherId: causeWatcherId,
        scopeId: USER,
        status: 'active',
        blockedReason: null,
        lastSignalId: 'sig_0000000000000001',
        lastDigest: null,
        lastMeasures: [{ metric: 'recovery', value: 25 }],
        lastObservedAt: REFERENCE_TIME,
        lastFiredAt: REFERENCE_TIME,
        fireCount: 1,
        updatedAt: REFERENCE_TIME,
      },
    });

    const fireEvent: WatcherFireEvent = {
      version: 'v1',
      schemaVersion: 'watcher-event-v1',
      eventId: causeEventId,
      watcherId: causeWatcherId,
      scopeId: USER,
      signalId: 'sig_0000000000000001',
      provider: 'whoop',
      signalKind: 'readiness',
      subjectRef: 'self',
      observedAt: REFERENCE_TIME,
      firedAt: REFERENCE_TIME,
      effect: 'replan_if_impacted',
      outcome: 'effected',
      reason: 'threshold_crossed',
      policyDecision: 'allowed',
      provenanceRef: 'signals/sig_0000000000000001',
      effectRef: causeChangeId,
    };
    await getStorage().set(userSubDoc(USER, WATCHER_EVENTS, causeEventId), fireEvent);

    const backgroundHistory = await record(
      'backgroundActivity.history',
      200,
      await backgroundActivityHistoryGet(request('/api/mobile/trust/background-activity/history')),
    );
    assert.ok(
      ((backgroundHistory.items as unknown[]).length) >= 1,
      'the background activity history fixture recorded no item',
    );

    // ── next step ──────────────────────────────────────────────────
    // Needs a confirmed commitment and recommendation consent, or the route
    // answers a blocked state rather than the shape the client renders.
    const second = await capturePost(request('/api/mobile/capture', {
      body: { text: 'Send the report to Sami on Thursday at 10am', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
    }));
    const secondProposal = await second.json() as { proposalId: string; items: Array<{ itemId: string }> };
    await confirmPost(request('/api/mobile/capture/confirm', {
      body: { proposalId: secondProposal.proposalId, itemIds: [secondProposal.items[0]!.itemId] },
    }));
    // Both consent reads happen here, before anything is granted.
    //
    // They exist to capture the shape a fresh account sees — declined, and
    // `asked: false` — and the next-step fixtures below need the launch consent
    // granted (#170). One fixture user cannot be both, so the order decides:
    // read the untouched state first, then consent.
    //
    // `consents.view` is the composer's "AI: off" chip (UC-2.R2 #172 step 4),
    // which has to get "never asked" right because it must not read as a
    // decision. `consents.unanswered` is the same shape for #161's schema.
    // Asked by an account of its own (launch 2026-12-10): this fixture user
    // turned analytics on earlier, so for it `onboardingCompleted` is true.
    const fresh = request('/api/mobile/consents', { uid: uidFor('FreshFixtureUser') });
    await record('consents.view', 200, await consentsGet(fresh.clone()));
    await record('consents.unanswered', 200, await consentsGet(fresh));

    await applyTrustAction(USER, { type: 'grant_recommendation_consent', at: new Date().toISOString() });
    // The launch consent too: onboarding writes this one, and since #170 it is
    // what the next step reads. Without it the fixture user is refused.
    await setRecommendationConsent(USER, { state: 'granted', version: RECOMMENDATION_CONSENT_VERSION });

    const nextStep = await record('nextStep.recommendation', 200, await nextStepGet(
      request('/api/mobile/recommendations/next-step?locale=en'),
    ));
    const recommendation = nextStep.recommendation as { state: string; proposalId: string };
    assert.equal(recommendation.state, 'ready', 'the fixture must capture a ready recommendation');

    // The small step (launch 2026-12-10). The one step is put there by a
    // scripted model; the route and the card then answer about it. With no
    // provider, a smaller one is what a cap or a kill switch gives: the same
    // step and `unavailable`.
    const stepped = (nextStep.recommendation as { primaryStep: { commitmentId: string } }).primaryStep.commitmentId;
    await takeSmallStep(USER, { commitmentId: stepped, action: 'ensure', locale: 'en' }, {
      model: async () => ({ kind: 'step', title: 'Open the file and write one line', minutes: 5 }),
    });
    const smallStepCall = (body: Record<string, unknown>) => smallStepPost(
      request('/api/mobile/recommendations/next-step/small-step', { body: { commitmentId: stepped, locale: 'en', ...body } }),
    );
    const small = await record('nextStep.smallStep', 200, await smallStepCall({ action: 'ensure' }));
    const smallStepId = (small.smallStep as { id: string } | null)?.id;
    assert.ok(smallStepId, 'the fixture must capture a small step');
    await record('nextStep.withSmallStep', 200, await nextStepGet(
      request('/api/mobile/recommendations/next-step?locale=en'),
    ));
    await record('nextStep.smallStep.unavailable', 200, await smallStepCall({ action: 'smaller', stepId: smallStepId }));

    // The whole proposal object, echoed. Sending a bare proposalId is the
    // regression this fixture exists to make impossible.
    await record('nextStep.decision', 200, await nextStepActionPost(request('/api/mobile/recommendations/next-step/actions', {
      body: { locale: 'en', decision: 'accept', proposal: recommendation, idempotencyKey: 'fixture-key-1' },
    })));

    // ── feedback history ───────────────────────────────────────────
    const history = await feedbackHistoryGet(request('/api/mobile/feedback/history')).then(r => r.json()) as Record<string, unknown>;
    assert.ok(Array.isArray(history.rows), 'history must answer with a rows array');

    // The mobile commitment routes do not themselves write behaviour events —
    // `agendaActionService` does, from the web agenda — so an event is appended
    // through the same store the route reads, purely to capture what a
    // populated history and a successful revoke look like on the wire. This
    // writes a row for this test's throwaway uid; it changes no behaviour.
    const seeded = await createStorageFeedbackEventStore().append(
      {
        scopeId: USER,
        outcome: 'complete',
        subjectId: commitmentId,
        actor: 'user',
        source: 'mobile_action',
        occurredAt: REFERENCE_TIME,
      },
      REFERENCE_TIME,
    );
    const populated = await record('feedback.history', 200, await feedbackHistoryGet(
      request('/api/mobile/feedback/history'),
    ));
    const rows = populated.rows as Array<{ id: string }>;
    assert.ok(rows.length > 0, 'the seeded event must be visible in history');

    await record('feedback.revoked', 200, await feedbackRevokePost(
      request(`/api/mobile/feedback/${seeded.id}/revoke`, { body: {} }),
      params(seeded.id),
    ));

    // ── alpha feedback ─────────────────────────────────────────────
    await record('alphaFeedback.flag', 201, await alphaFeedbackPost(request('/api/mobile/alpha/feedback', {
      body: { proposalId: recommendation.proposalId, category: 'not_useful', note: 'fixture note' },
    })));

    // ── analytics ──────────────────────────────────────────────────
    // `{ eventName, properties }`, not the Flutter `PilotLoopAnalyticsEvent`
    // shape #157's table names: the route validates `eventName` against
    // CLIENT_REPORTABLE_EVENTS and reads nothing else from the body.
    await record('analytics.ack', 200, await analyticsPost(request('/api/mobile/analytics', {
      // Each event name has its own allowed property list
      // (`EVENT_PROPERTIES` in lib/analytics/privacySafeEvents.ts); anything
      // else is refused, which is how raw content is kept out of analytics.
      body: { eventName: 'reason_opened', properties: { proposalId: recommendation.proposalId } },
    })));

    // ── the delete shape, last: it changes the commitment ──────────
    await record('commitments.deleted', 200, await commitmentDelete(
      new Request(`${BASE}/api/mobile/commitments/${commitmentId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenFor(USER)}` },
      }),
      params(commitmentId),
    ));

    // The state machine refusing the move — a different 409, and a different
    // thing to tell the user. Postponing a commitment that has been dropped;
    // completing an already-completed one is idempotent and answers 200.
    await record('commitments.invalidTransition', 409, await actionPost(
      request(`/api/mobile/commitments/${commitmentId}/actions`, {
        // Genuinely in the future: `postponeCommitment` refuses a past
        // instant with a 400 before the state machine ever sees the move.
        body: { action: 'postpone', postponedUntil: new Date(Date.now() + 86_400_000).toISOString() },
      }),
      params(commitmentId),
    ));

    // ── consents (#161, #170) ──────────────────────────────────────
    await record('consents.aiRecorded', 200, await aiConsentPut(request('/api/mobile/consents/ai-processing', {
      method: 'PUT',
      body: { state: 'granted', version: AI_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
    })));

    await record('consents.recommendationsRecorded', 200, await recommendationConsentPut(
      request('/api/mobile/consents/recommendations', {
        method: 'PUT',
        body: { state: 'granted', version: RECOMMENDATION_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
      }),
    ));

    await record('consents.answered', 200, await consentsGet(request('/api/mobile/consents')));

    // First run finished (launch 2026-12-10).
    await record('consents.onboardingRecorded', 200, await consentsPost(request('/api/mobile/consents', {
      body: { onboardingCompleted: true },
    })));

    // The refusal the onboarding screen has to be able to render: a version
    // this server does not know is not consent to anything.
    await record('consents.unsupportedVersion', 400, await recommendationConsentPut(
      request('/api/mobile/consents/recommendations', {
        method: 'PUT',
        body: { state: 'granted', version: 'rec-consent-v99' },
      }),
    ));

    // ── the routine profile and memory (#167) ──────────────────────
    await record('profile.empty', 200, await profileGet(request('/api/mobile/profile')));

    await record('profile.saved', 200, await routinePut(request('/api/mobile/profile/routine', {
      method: 'PUT',
      body: {
        timezone: 'Asia/Jerusalem',
        sleepWindow: { start: '23:30', end: '07:30' },
        focusWindows: [{ start: '09:00', end: '17:00', label: 'work_study' }],
        fixedCommitmentWindows: [],
        preferredReminderIntensity: 'followUp',
        quietHours: { start: '22:30', end: '07:30' },
        surveySkipped: false,
      },
    })));

    await record('profile.one', 200, await profileGet(request('/api/mobile/profile')));

    // UAT round 3, N12: the next step inside those quiet hours. The clock is
    // pinned to 00:30 in Jerusalem, inside 22:30–07:30, so the answer is the
    // quiet-hours one every run and carries the hour they end.
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-08-10T21:30:00.000Z') });
    try {
      const quiet = await record('nextStep.quietHours', 200, await nextStepGet(
        request('/api/mobile/recommendations/next-step?locale=ar'),
      ));
      assert.deepEqual(quiet.exposure, { allowed: false, reason: 'quiet_hours', until: '07:30' });
    } finally {
      mock.timers.reset();
    }

    // ── the self-description pair (#168) ───────────────────────────
    // No model is configured here, so the suggestion list comes back empty and
    // marked `degraded: true` (QA CXA1.4) — the shape the client must handle
    // anyway, and the honest record of what this handler returns without one.
    const described = await record('profile.described', 200, await describePost(request('/api/mobile/profile/describe', {
      body: { text: 'I am a nursing student and my thesis is due in March.' },
    })));
    assert.equal((described as { degraded?: unknown }).degraded, true, 'a model that never read the text must say so');

    await record('profile.describeConfirmed', 200, await describeConfirmPost(
      request('/api/mobile/profile/describe/confirm', {
        body: { proposalId: (described as { proposalId: string }).proposalId, accepted: [] },
      }),
    ));

    // The refusal the review screen has to render: a proposal that expired
    // while the user was reading it.
    await record('profile.describeExpired', 404, await describeConfirmPost(
      request('/api/mobile/profile/describe/confirm', {
        body: { proposalId: 'not-a-real-proposal', accepted: [] },
      }),
    ));

    // ── the AI context import pair ────────────────────────────────
    // No model here either, so the candidate list comes back empty and
    // `degraded: true` (QA CXA1.4, CA8.1) — again the shape the review screen
    // has to handle, and the honest record of this handler without one. What matters in the fixture is the fields around it:
    // the summary the screen reads before the user commits, and how many
    // existing records the comparison actually covered.
    const imported = await record('profile.imported', 200, await importPost(request('/api/mobile/profile/import', {
      body: { text: 'They are a nursing student who wants to run a 10k.', assistant: 'chatgpt' },
    })));
    assert.equal((imported as { degraded?: unknown }).degraded, true, 'a model that never read the paste must say so');

    await record('profile.importConfirmed', 200, await importConfirmPost(
      request('/api/mobile/profile/import/confirm', {
        body: { proposalId: (imported as { proposalId: string }).proposalId, accepted: [] },
      }),
    ));

    // The refusals the screen tells apart: a paste past the cap, which carries
    // the number it may show, and a proposal that expired while it was read.
    await record('profile.importTooLong', 413, await importPost(request('/api/mobile/profile/import', {
      body: { text: 'x'.repeat(MAX_IMPORT_LENGTH + 1), assistant: 'chatgpt' },
    })));

    await record('profile.importExpired', 404, await importConfirmPost(
      request('/api/mobile/profile/import/confirm', {
        body: { proposalId: 'not-a-real-proposal', accepted: [] },
      }),
    ));

    // ── meeting prep «حضّرني» (CL5a) ───────────────────────────────
    // No AI consent on this account, so this is the rules-only answer: one
    // prep step read off the notes' first action sentence, and no follow-ups.
    await record('meetings.prepared', 200, await meetingPreparePost(request('/api/mobile/meetings/prepare', {
      body: { notes: MEETING_NOTE, ...meetingBlock(), timezone: 'Asia/Jerusalem' },
      uid: MEETING_USER,
    })), undefined, pinMeetingPrep);
    // A meeting twenty minutes away with the account's reminders switched
    // off: nothing will ring, so the response claims no reminder and says why
    // (I-3). Since FX1's window (ruling R1) the prep step rings its own time
    // whatever the lead, so "too close" no longer silences it; the switch is
    // the real way a person hears nothing. Switched back on afterwards.
    // The clock is pinned: the short-notice prep instant is rounded up to a
    // five-minute step from *now*, so `leadMinutes` read the wall clock and
    // the fixture changed from one export to the next.
    mock.timers.enable({ apis: ['Date'], now: Date.parse(REFERENCE_TIME) });
    await saveReminderSettings(MEETING_USER, { softEnabled: false }, new Date().toISOString());
    await record('meetings.preparedNoReminder', 200, await meetingPreparePost(request('/api/mobile/meetings/prepare', {
      body: { notes: MEETING_NOTE, startAt: new Date(Date.now() + 20 * 60_000).toISOString(), timezone: 'Asia/Jerusalem' },
      uid: MEETING_USER,
    })).finally(() => mock.timers.reset()), undefined, pinMeetingPrep);
    await saveReminderSettings(MEETING_USER, { softEnabled: true }, new Date().toISOString());
    // The refusal the sheet renders when the meeting is about to start.
    await record('meetings.tooSoon', 400, await meetingPreparePost(request('/api/mobile/meetings/prepare', {
      body: { notes: MEETING_NOTE, startAt: new Date(Date.now() + 60_000).toISOString(), timezone: 'Asia/Jerusalem' },
      uid: MEETING_USER,
    })));

    // The survey's own facts, each with the provenance chip the screen renders.
    await record('memory.list', 200, await memoryGet(request('/api/mobile/memory')));

    const manual = await record('memory.created', 201, await memoryPost(request('/api/mobile/memory', {
      body: { kind: 'goal', content: 'Finish the thesis by March', language: 'en' },
    })));
    const manualId = (manual.memory as { id: string }).id;

    await record('memory.patched', 200, await memoryPatch(
      new Request(`${BASE}/api/mobile/memory/${manualId}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${tokenFor(USER)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Finish the thesis by April' }),
      }),
      params(manualId),
    ));

    const patchedId = ((await (await memoryGet(request('/api/mobile/memory'))).json() as {
      items: Array<{ id: string; content: string }>;
    }).items.find(item => item.content.includes('April'))!).id;

    await record('memory.deleted', 200, await memoryDelete(
      new Request(`${BASE}/api/mobile/memory/${patchedId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenFor(USER)}` },
      }),
      params(patchedId),
    ));

    await record('memory.notFound', 404, await memoryDelete(
      new Request(`${BASE}/api/mobile/memory/mem_00000000-0000-4000-8000-000000000000`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenFor(USER)}` },
      }),
      params('mem_00000000-0000-4000-8000-000000000000'),
    ));

    await record('memory.deletedAll', 200, await memoryDeleteAll(
      new Request(`${BASE}/api/mobile/memory`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenFor(USER)}` },
      }),
    ));

    await record('consents.personalizationRecorded', 200, await personalizationConsentPut(
      request('/api/mobile/consents/personalization', {
        method: 'PUT',
        body: { state: 'granted', version: PERSONALIZATION_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
      }),
    ));
    // Answered and withdrawn again, so the fixture set does not leave this
    // account personalizing while the rest of the run records other routes.
    await personalizationConsentPut(request('/api/mobile/consents/personalization', {
      method: 'PUT',
      body: { state: 'declined', version: PERSONALIZATION_CONSENT_VERSION },
    }));

    // ── memory growth (#202) ───────────────────────────────────────
    // Accounts of their own, so the capture flows above — whose completions
    // land at whatever hour this suite happens to run — cannot move the window
    // or the counts in these fixtures.
    const growthKeeper = uidFor('FixtureGrowthKeep');
    const growthDismisser = uidFor('FixtureGrowthDismiss');
    for (const uid of [growthKeeper, growthDismisser]) await seedFocusHabit(uid);

    const withSuggestion = await record('memory.withSuggestion', 200, await memoryGet(
      request('/api/mobile/memory', { uid: growthKeeper }),
    ));
    const fingerprint = (withSuggestion.suggestions as Array<{ fingerprint: string }>)[0]!.fingerprint;
    const suggestionRequest = (uid: string, body: unknown) => memorySuggestionPost(
      request('/api/mobile/memory/suggestions/R1_focus_window', { uid, body }),
      { params: Promise.resolve({ ruleId: 'R1_focus_window' }) },
    );
    await record('memory.suggestionKept', 201, await suggestionRequest(
      growthKeeper, { decision: 'keep', fingerprint, language: 'en' },
    ));
    await record('memory.suggestionStale', 409, await suggestionRequest(
      growthKeeper, { decision: 'keep', fingerprint, language: 'en' },
    ));
    await record('memory.suggestionDismissed', 200, await suggestionRequest(
      growthDismisser, { decision: 'dismiss', fingerprint },
    ));

    // R2 (#532), on an account that has only ever pushed things later, so the
    // recorded response carries the defer suggestion and nothing else.
    const growthDeferrer = uidFor('FixtureGrowthDefer');
    await seedDeferHabit(growthDeferrer);
    const withDeferSuggestion = await record('memory.withDeferSuggestion', 200, await memoryGet(
      request('/api/mobile/memory', { uid: growthDeferrer }),
    ));
    const deferFingerprint = (withDeferSuggestion.suggestions as Array<{ fingerprint: string }>)[0]!.fingerprint;
    await record('memory.deferSuggestionKept', 201, await memorySuggestionPost(
      request('/api/mobile/memory/suggestions/R2_defer_default', {
        uid: growthDeferrer,
        body: { decision: 'keep', fingerprint: deferFingerprint, language: 'en' },
      }),
      { params: Promise.resolve({ ruleId: 'R2_defer_default' }) },
    ));

    // R3 (#533), on an account that has only ever opened its plan, so the
    // recorded response carries the plan-time suggestion and nothing else.
    const growthPlanOpener = uidFor('FixtureGrowthPlanOpen');
    await seedPlanOpenHabit(growthPlanOpener);
    const withPlanTimeSuggestion = await record('memory.withPlanTimeSuggestion', 200, await memoryGet(
      request('/api/mobile/memory', { uid: growthPlanOpener }),
    ));
    assert.deepEqual(
      (withPlanTimeSuggestion.suggestions as Array<{ ruleId: string }>).map((suggestion) => suggestion.ruleId),
      ['R3_plan_time'],
      'the plan-open fixture carries a suggestion that is not R3, so the client schema it exists to pin is never exercised',
    );
    const planTimeFingerprintValue = (withPlanTimeSuggestion.suggestions as Array<{ fingerprint: string }>)[0]!.fingerprint;
    await record('memory.planTimeSuggestionKept', 201, await memorySuggestionPost(
      request('/api/mobile/memory/suggestions/R3_plan_time', {
        uid: growthPlanOpener,
        body: { decision: 'keep', fingerprint: planTimeFingerprintValue, language: 'en' },
      }),
      { params: Promise.resolve({ ruleId: 'R3_plan_time' }) },
    ));

    // ── the daily plan (#194), rendered by UC-3.10b (#195) ─────────
    // The settings pair first: `nextRunAt` is the server's own answer to "when
    // does my next plan arrive", which the screen shows rather than recomputing
    // a DST boundary on the phone.
    await record('plan.settingsDefault', 200, await planSettingsGet(request('/api/mobile/settings/plan')));
    await record('plan.settingsSaved', 200, await planSettingsPut(request('/api/mobile/settings/plan', {
      method: 'PUT',
      body: { enabled: true, deliveryLocalTime: '07:30' },
    })));

    // A real plan, built the way the morning job builds one: arm the delivery,
    // claim it, build it. No model is configured in this suite, so the
    // explanation is the deterministic template — which is also the shape the
    // client sees whenever a model call falls back.
    const PLAN_DATE = '2026-08-09';

    // Three undated commitments, written straight into the account's domain
    // state, purely so the plan below has something to place. The capture flow
    // above leaves this user with one dated commitment and one deleted one, and
    // a fixture whose `scheduled` array is empty would never exercise the item
    // schema the plan screen (#195) parses. Nothing about the backend changes;
    // this only gives the recorded response something to be about.
    const seedState = ['Write the summary', 'Call the bank', 'Book the train'].reduce(
      (state, title, index) => {
        const id = `plan_fixture_${index}`;
        const drafted = applyDomainCommand(state, {
          type: 'CreateDraft',
          now: REFERENCE_TIME,
          commitment: { id, kind: 'task', title, timeSpec: { kind: 'due_by', dueAt: null, remindAt: null, timezone: 'Asia/Jerusalem' } },
          draftStatus: 'pending_confirmation',
        }).newState;
        return applyDomainCommand(drafted, { type: 'ConfirmCommitment', commitmentId: id, now: REFERENCE_TIME, reminders: [] }).newState;
      },
      await readParticipantState(USER),
    );
    await persistParticipantState(USER, seedState);

    await savePlanSettings(USER, { enabled: true, deliveryLocalTime: '07:30' }, new Date('2026-08-08T12:00:00.000Z'));
    const claim = await claimDueDelivery(USER, new Date('2026-08-09T06:00:00.000Z'));
    assert.ok(claim, 'the fixture user was not due for a plan');
    assert.equal(claim.date, PLAN_DATE);
    await buildAndStoreDailyPlan(claim, { now: () => new Date(REFERENCE_TIME) });

    const plan = await record('plan.today', 200, await planGet(request(`/api/mobile/plans/${PLAN_DATE}`), dateParams(PLAN_DATE)));
    assert.ok(
      ((plan.plan as { scheduled: unknown[] }).scheduled).length > 0,
      'the plan fixture placed nothing, so the item schema it exists to pin is never exercised',
    );

    // A finished day is not accepted or rebuilt (CA4.7, CXA4.2), and the
    // handlers read the wall clock: pinned inside the plan's day, late enough
    // that the acceptance is still this account's newest event.
    const PLAN_DAY_AFTERNOON = Date.parse('2026-08-09T15:00:00.000Z');
    mock.timers.enable({ apis: ['Date'], now: PLAN_DAY_AFTERNOON });
    await record('plan.accepted', 200, await planActionPost(
      request(`/api/mobile/plans/${PLAN_DATE}/actions`, { body: { action: 'accept' } }),
      dateParams(PLAN_DATE),
    )).finally(() => mock.timers.reset());

    // "The plan was put on screen" (#533): the acknowledgement carries nothing
    // back — the append to the plan ledger is the point of the call.
    await record('plan.opened', 200, await planOpenedPost(
      request(`/api/mobile/plans/${PLAN_DATE}/opened`),
      dateParams(PLAN_DATE),
    ));

    // The acceptance, read back through the history (#201). It lives in the
    // plan ledger, not the domain log, so this is the fixture that proves the
    // activity route reads both. A page of one: the acceptance is the newest
    // thing this account did on the plan's day, and a full page also pins the
    // non-null cursor the client echoes back. The page starts just after the
    // acceptance because the acceptance is pinned inside its plan's day
    // (CXA4.2) while earlier flows here ran on the wall clock.
    const afterAcceptance = encodeURIComponent(`${new Date(PLAN_DAY_AFTERNOON + 1).toISOString()}|~`);
    const withPlan = await record('activity.planAccepted', 200, await activityGet(
      request(`/api/mobile/activity?limit=1&cursor=${afterAcceptance}`),
    ));
    assert.deepEqual(
      (withPlan.items as Array<{ kind: string; detail?: unknown }>).map((item) => [item.kind, item.detail]),
      [['plan_accepted', { planDate: PLAN_DATE }]],
    );
    assert.equal(typeof withPlan.nextCursor, 'string');

    // The 422 the plan screen has to render next to the item the user dragged:
    // a reason code and the item it is about, not a sentence.
    await record('plan.editRejected', 422, await planActionPost(
      request(`/api/mobile/plans/${PLAN_DATE}/actions`, {
        body: { action: 'edit', moves: [{ itemId: 'not-in-this-plan', startsAt: '2026-08-09T09:00:00.000Z' }] },
      }),
      dateParams(PLAN_DATE),
    ));

    // At the morning the plan was built, so the rebuild has the same day ahead of it.
    mock.timers.enable({ apis: ['Date'], now: Date.parse(REFERENCE_TIME) });
    await record('plan.regenerated', 200, await planRegeneratePost(
      request(`/api/mobile/plans/${PLAN_DATE}/regenerate`, { body: {} }),
      dateParams(PLAN_DATE),
    )).finally(() => mock.timers.reset());

    /*
     * A plan carrying an actual protection (#522).
     *
     * Recorded last on this date, so nothing above it shifts. Without it every
     * plan fixture answers `protections: []` and the client's
     * `blockProtectionSchema` — five fields, two of them nullable — is never
     * once parsed against something a real handler produced. That is the
     * defect #493 shipped: a schema checked only against the empty case is a
     * schema nobody has checked.
     *
     * The block id comes off the scheduled row rather than being derived here,
     * which is also the assertion that the row carries one at all: a client
     * with no `blockId` cannot make this call, and deriving the id in this
     * test would hide exactly that.
     */
    const protectable = (plan.plan as { scheduled: Array<{ blockId: string | null }> }).scheduled[0];
    assert.ok(
      protectable?.blockId,
      'a scheduled row carries no blockId, so the protect action is unreachable from the client',
    );
    const protectedPlan = await record('plan.protected', 200, await planActionPost(
      request(`/api/mobile/plans/${PLAN_DATE}/actions`, {
        body: {
          action: 'protect',
          blockId: protectable.blockId,
          ownership: 'protected_flexible',
          maxShiftMinutes: 30,
        },
      }),
      dateParams(PLAN_DATE),
    ));
    assert.equal(
      ((protectedPlan.plan as { protections: unknown[] }).protections).length,
      1,
      'the protected fixture carries no protection, so the schema it exists to pin is never exercised',
    );

    /*
     * A plan with a live continuous-replan proposal beside it (#523).
     *
     * Every other plan fixture answers `proposal: null`, so until this one the
     * client's `pendingPlanProposalSchema` — and `protections[].overridden`,
     * the field the review screen must disclose — had never been parsed
     * against anything a real handler produced. The patch is stored the way
     * the replan service stores one (`storePlanProposal`, a CAS on the base
     * generation) and read back through the real GET.
     *
     * It is built to exercise the two shapes the screen has to get right: the
     * whole day an hour later, which pushes the block protected above past its
     * 30-minute allowance (`overridden: true`), and the last item dropped into
     * `unscheduled` (a `removed` change). The reason is the one
     * `evaluateReplanPolicy` gives any diff with a removal (its rule 3 runs
     * before the churn rule), so the fixture is a state the server can
     * actually produce — and it is an internal code the screen must never show
     * raw.
     */
    const base = await readStoredPlan(USER, PLAN_DATE);
    assert.ok(base, 'the protected plan must still be stored');
    const hourLater = (interval: { startsAt: string; endsAt: string }) => ({
      startsAt: new Date(Date.parse(interval.startsAt) + 60 * 60_000).toISOString(),
      endsAt: new Date(Date.parse(interval.endsAt) + 60 * 60_000).toISOString(),
    });
    const dropped = base.plan.scheduled[base.plan.scheduled.length - 1]!;
    // The protected block is the first scheduled row, the dropped one the last.
    assert.ok(base.plan.scheduled.length >= 2, 'the proposal fixture needs a protected row and a different one to drop');
    const patched = {
      ...base.plan,
      scheduled: base.plan.scheduled
        .filter((item) => item.itemId !== dropped.itemId)
        .map((item) => ({ ...item, interval: hourLater(item.interval), reservedInterval: hourLater(item.reservedInterval) })),
      unscheduled: [
        ...base.plan.unscheduled,
        { itemId: dropped.itemId, reason: { code: 'NO_FEASIBLE_SLOT' as const, itemId: dropped.itemId, detail: 'fixture' } },
      ],
    };
    // As the replan service writes it now (M5B2A-R10-001): a memory-neutral
    // offer records the fence it was stored under. One with no provenance at
    // all is a legacy offer, refused once the fence has ever moved — and an
    // earlier fixture in this run withdraws personalization consent.
    const fenceEpoch = ((await getStorage().get<{ personalizationPurge?: { epoch?: number } }>(userDoc(USER)))?.personalizationPurge?.epoch) ?? 0;
    const offered = await storePlanProposal(USER, PLAN_DATE, {
      proposalId: 'prp_fixture',
      proposedAt: REFERENCE_TIME,
      baseGeneration: base.generation,
      baseInputDigest: base.inputDigest,
      plan: patched,
      solveInputs: { constraints: base.constraints, config: base.config },
      storedPurgeEpoch: fenceEpoch,
      diff: diffPlans(base.plan, patched),
      reason: 'contains_removals',
      userControlMode: 'automatic_time_only',
      causeChangeIds: ['chg_fixture_calendar'],
    });
    assert.ok(offered?.proposal, 'a patch of the current generation must be stored');
    // An offer expires with its plan's day (#611 guards), and the handlers
    // read the wall clock. Pinned to the reference morning, inside the plan's
    // day, for the read and for the acceptance below, as `plan.built` is.
    mock.timers.enable({ apis: ['Date'], now: Date.parse(REFERENCE_TIME) });
    const withProposal = await record('plan.withProposal', 200, await planGet(
      request(`/api/mobile/plans/${PLAN_DATE}`),
      dateParams(PLAN_DATE),
    )).finally(() => mock.timers.reset());
    const liveProposal = withProposal.proposal as { protections: Array<{ overridden: boolean }>; changes: Array<{ kind: string }> } | null;
    assert.ok(liveProposal, 'the proposal fixture carries no proposal');
    assert.ok(
      liveProposal.protections.some((protection) => protection.overridden),
      'the proposal fixture overrides no protection, so the disclosure it exists to pin is never exercised',
    );
    assert.ok(liveProposal.changes.some((change) => change.kind === 'removed'), 'the proposal fixture removes nothing');

    const stored = await readStoredPlan(USER, PLAN_DATE);
    assert.ok(stored, 'expected stored plan');
    await getStorage().set(planPath(USER, PLAN_DATE), {
      ...stored,
      causeChangeIds: [causeChangeId],
    });

    const planCause = await record('plan.cause', 200, await planCauseGet(
      request(`/api/mobile/plans/${PLAN_DATE}/cause`),
      dateParams(PLAN_DATE),
    ));
    assert.ok(
      ((planCause.cause as { attributions: unknown[] }).attributions).length >= 1,
      'the plan cause fixture recorded no attribution',
    );

    /*
     * The proposal above, accepted through the real action and read back
     * through the history (#587). The acceptance writes two ledger rows in one
     * commit — `plan_regenerated`, which the history never shows, and
     * `plan_proposal_accepted`, which it does — so a page of one pins both
     * that the new kind reaches the client and that it reaches it once, with
     * the day it was for.
     */
    // Accepted inside the plan's own day, since an offer expires with it
    // (#611 guards). A minute after the reference morning rather than on it,
    // so the entry's instant is normalised like every other one here.
    mock.timers.enable({ apis: ['Date'], now: Date.parse(REFERENCE_TIME) + 60_000 });
    const acceptedChange = await planActionPost(
      request(`/api/mobile/plans/${PLAN_DATE}/actions`, { body: { action: 'accept_proposal' } }),
      dateParams(PLAN_DATE),
    ).finally(() => mock.timers.reset());
    assert.equal(acceptedChange.status, 200, 'the fixture proposal could not be accepted');
    // That day is earlier than the real-clock actions recorded above, so the
    // acceptance is not the newest entry in the history. The page it is on is
    // reached the way the client reaches it: by echoing each cursor back.
    let acceptedPage: Response | null = null;
    let cursor: string | null = null;
    for (let page = 0; page < 50 && acceptedPage === null; page += 1) {
      const response = await activityGet(
        request(`/api/mobile/activity?limit=1${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`),
      );
      const body = await response.clone().json() as { items: Array<{ kind: string }>; nextCursor: string | null };
      if (body.items[0]?.kind === 'plan_proposal_accepted') acceptedPage = response;
      else cursor = body.nextCursor;
      assert.ok(acceptedPage !== null || cursor !== null, 'the acceptance never appeared in the history');
    }
    assert.ok(acceptedPage, 'the acceptance never appeared in the history');
    const withChange = await record('activity.planProposalAccepted', 200, acceptedPage);
    assert.deepEqual(
      (withChange.items as Array<{ kind: string; detail?: unknown }>).map((item) => [item.kind, item.detail]),
      [['plan_proposal_accepted', { planDate: PLAN_DATE }]],
    );

    /*
     * The two refusals the review screen has to say in words (#611). The
     * client once read both through the edit-refusal schema, which requires an
     * `itemId` this body never carries, and flattened them into "check it and
     * try again". Recorded here so the client's `planProposalRejectedSchema`
     * is checked against what the handler really sends, not against a shape
     * read out of the route's source.
     *
     * `plan.proposal.none`: the offer above was just accepted, and every
     * action clears `proposal`, so nothing is pending.
     */
    const nothingPending = await record('plan.proposal.none', 422, await planActionPost(
      request(`/api/mobile/plans/${PLAN_DATE}/actions`, { body: { action: 'accept_proposal' } }),
      dateParams(PLAN_DATE),
    ));
    assert.equal(nothingPending.reason, 'no_proposal');

    /*
     * `plan.proposal.stale`: the same offer, still on the document, after the
     * acceptance above moved the generation it was solved against. That is
     * the state `pendingProposalOf` withholds and accept refuses — an offer a
     * writer outside the actions route left behind a generation that moved on.
     * Written straight to the document rather than through
     * `storePlanProposal`, whose CAS would refuse a stale base and whose
     * `plan_proposed` entry would change the history fixtures recorded after
     * this one; the document is put back exactly as it was afterwards.
     */
    const beforeStale = await readStoredPlan(USER, PLAN_DATE);
    assert.ok(beforeStale, 'the accepted plan must still be stored');
    assert.equal(beforeStale.proposal ?? null, null, 'the acceptance must have cleared the offer');
    assert.notEqual(
      offered.proposal.baseGeneration,
      beforeStale.generation,
      'the acceptance must have moved the generation, or the offer is not stale',
    );
    await getStorage().set(planPath(USER, PLAN_DATE), { ...beforeStale, proposal: offered.proposal });
    const staleOffer = await record('plan.proposal.stale', 422, await planActionPost(
      request(`/api/mobile/plans/${PLAN_DATE}/actions`, { body: { action: 'accept_proposal' } }),
      dateParams(PLAN_DATE),
    ));
    assert.equal(staleOffer.reason, 'stale_proposal');
    await getStorage().set(planPath(USER, PLAN_DATE), beforeStale);

    await record('plan.notFound', 404, await planGet(
      request('/api/mobile/plans/2026-08-10'),
      dateParams('2026-08-10'),
    ));

    // #477: the plan screen building a day the morning job has not reached.
    // Same envelope as GET, generation 1, recorded from the real handler on the
    // date the 404 above was recorded for. A creating build is only allowed for
    // the account's today or tomorrow, so the handler's clock is pinned to the
    // reference morning, whose tomorrow that date is.
    mock.timers.enable({ apis: ['Date'], now: Date.parse(REFERENCE_TIME) });
    try {
      await record('plan.built', 200, await planBuildPost(
        request('/api/mobile/plans/2026-08-10/build', { body: {} }),
        dateParams('2026-08-10'),
      ));

      // L5: a commitment pinned to a time on that day, captured after the
      // plan was built. The plan is untouched, so reading it refreshes it (a
      // new generation that spends no rebuild), and the pinned commitment is
      // a `fixed` row rather than missing from the day. Recorded so the
      // client's `fixed` row schema is pinned by a real, non-empty answer.
      const pinned = applyDomainCommand(await readParticipantState(USER), {
        type: 'CreateDraft',
        now: REFERENCE_TIME,
        commitment: {
          id: 'plan_fixture_pinned',
          kind: 'task',
          title: 'Dentist',
          timeSpec: { kind: 'scheduled_event', dueAt: '2026-08-10T11:00:00.000Z', remindAt: '2026-08-10T11:00:00.000Z', timezone: 'Asia/Jerusalem' },
        },
        draftStatus: 'pending_confirmation',
      }).newState;
      await persistParticipantState(USER, applyDomainCommand(pinned, {
        type: 'ConfirmCommitment', commitmentId: 'plan_fixture_pinned', now: REFERENCE_TIME, reminders: [],
      }).newState);
      const refreshed = await record('plan.refreshedWithFixed', 200, await planGet(
        request('/api/mobile/plans/2026-08-10'),
        dateParams('2026-08-10'),
      ));
      const refreshedPlan = refreshed.plan as { generation: number; fixed: Array<{ itemId: string }>; rebuildsLeft: number };
      assert.equal(refreshedPlan.generation, 2, 'the stale, untouched plan was not refreshed on read');
      assert.deepEqual(refreshedPlan.fixed.map((row) => row.itemId), ['plan_fixture_pinned']);
      assert.equal(refreshedPlan.rebuildsLeft, 4, 'the automatic refresh was charged as a rebuild');

      // CL5b: weekly planning mode. Today and tomorrow already have plans
      // (above), which hold the three undated tasks, so two more commitments
      // give the proposal days something to be about: one undated, one due on
      // the 12th. The week is recorded, then one of its days is accepted, then
      // accepted again — the 409 the Week screen redraws from.
      const weekState = [
        { id: 'plan_fixture_week_open', title: 'Return the library books', dueAt: null },
        { id: 'plan_fixture_week_due', title: 'Renew the passport', dueAt: '2026-08-12T14:00:00.000Z' },
      ].reduce((state, { id, title, dueAt }) => {
        const drafted = applyDomainCommand(state, {
          type: 'CreateDraft',
          now: REFERENCE_TIME,
          commitment: { id, kind: 'task', title, timeSpec: { kind: 'due_by', dueAt, remindAt: null, timezone: 'Asia/Jerusalem' } },
          draftStatus: 'pending_confirmation',
        }).newState;
        return applyDomainCommand(drafted, { type: 'ConfirmCommitment', commitmentId: id, now: REFERENCE_TIME, reminders: [] }).newState;
      }, await readParticipantState(USER));
      // UAT round 3, N13: an appointment with no hour (FY1's all-day
      // `scheduled_event`) on the 13th, so the week's `allDay` rows are pinned
      // by a real, non-empty answer. Never a step: the planner leaves it out.
      const withAppointment = applyDomainCommand(applyDomainCommand(weekState, {
        type: 'CreateDraft',
        now: REFERENCE_TIME,
        commitment: {
          id: 'plan_fixture_week_all_day',
          kind: 'task',
          title: 'Dentist appointment',
          timeSpec: { kind: 'scheduled_event', dueAt: '2026-08-12T21:00:00.000Z', remindAt: null, allDay: true, timezone: 'Asia/Jerusalem' },
        },
        draftStatus: 'pending_confirmation',
      }).newState, { type: 'ConfirmCommitment', commitmentId: 'plan_fixture_week_all_day', now: REFERENCE_TIME, reminders: [] }).newState;
      await persistParticipantState(USER, withAppointment);
      const proposedWeek = await record('plan.week', 200, await planWeekPost(request('/api/mobile/plans/week', { body: {} })));
      const weekDays = (proposedWeek.week as { days: Array<{ date: string; state: string; items: unknown[]; fixed: unknown[]; allDay: Array<{ itemId: string }> }> }).days;
      assert.deepEqual(
        weekDays.filter((day) => day.allDay.length > 0).map((day) => [day.date, day.allDay.map((row) => row.itemId)]),
        [['2026-08-13', ['plan_fixture_week_all_day']]],
        'the week fixture does not show the all-day appointment on its day',
      );
      assert.deepEqual(weekDays.map((day) => day.state).slice(0, 2), ['planned', 'planned'], 'the week fixture does not show the stored days as plans');
      assert.ok(weekDays.some((day) => day.state === 'proposed' && day.items.length > 0), 'the week fixture proposes nothing, so the step schema it exists to pin is never exercised');
      assert.ok(weekDays.some((day) => day.fixed.length > 0), 'the week fixture has no fixed row');
      const shownOn11th = [...weekDays.find((day) => day.date === '2026-08-11')!.items]
        .map((item) => (item as { itemId: string }).itemId);
      // A card that no longer matches the week (I1): refused, with the week to redraw.
      await record('plan.weekChanged', 409, await planWeekAcceptPost(request('/api/mobile/plans/week/accept', { body: { date: '2026-08-11', shown: ['plan_fixture_not_on_this_day'] } })));
      // A day with nothing on it cannot be saved (audit 2026-10-03 #4): refused, with the week.
      const emptyDay = weekDays.find((day) => day.state === 'proposed' && day.items.length === 0);
      assert.ok(emptyDay, 'the week fixture has no empty proposed day to refuse');
      await record('plan.weekEmptyDay', 422, await planWeekAcceptPost(request('/api/mobile/plans/week/accept', { body: { date: emptyDay.date, shown: [] } })));
      await record('plan.weekAccepted', 200, await planWeekAcceptPost(request('/api/mobile/plans/week/accept', { body: { date: '2026-08-11', shown: shownOn11th } })));
      await record('plan.weekAlreadyPlanned', 409, await planWeekAcceptPost(request('/api/mobile/plans/week/accept', { body: { date: '2026-08-11', shown: shownOn11th } })));
      // The saved week days the Calendar strip draws (I4): the day just saved.
      const savedWeek = await record('plan.weekSaved', 200, await planWeekGet(request('/api/mobile/plans/week')));
      assert.deepEqual((savedWeek.saved as Array<{ date: string }>).map((day) => day.date), ['2026-08-11'], 'the saved-week fixture does not hold the day just saved');
    } finally {
      mock.timers.reset();
    }

    // ── reminders and devices (#196, #184) ─────────────────────────
    // The quiet hours on this response come from the routine profile, which is
    // the one place they are stored; the PUT writes them back through to it.
    await record('reminders.settingsDefault', 200, await reminderSettingsGet(
      request('/api/mobile/settings/reminders'),
    ));
    await record('reminders.settingsSaved', 200, await reminderSettingsPut(
      request('/api/mobile/settings/reminders', {
        method: 'PUT',
        body: {
          softEnabled: true,
          softLeadMinutes: 30,
          quietHours: { start: '22:00', end: '07:00', timezone: 'Asia/Jerusalem' },
        },
      }),
    ));

    // The Must-reminder receipts (#198). A commitment this account does not
    // have, so the recorded answer is the "nothing to stand down" shape — the
    // shape is what the app parses, and it is the same either way.
    await record('reminders.receiptsRecorded', 200, await hardReceiptsPost(request('/api/mobile/reminders/receipts', {
      body: {
        installationId: '44444444-4444-4444-8444-444444444444',
        receipts: [{ commitmentId: 'fixture-must', notificationId: 'fixture-must:strong', fireAt: '2026-08-09T09:50:00.000Z', exact: true }],
      },
    })));

    const INSTALLATION = '44444444-4444-4444-8444-444444444444';
    await record('devices.registered', 200, await devicesPost(request('/api/mobile/devices', {
      body: {
        installationId: INSTALLATION,
        fcmToken: 'fGh1JkL2mNo3PqR4sTu5Vw6Xy7Za8Bc9De0FgH1IjK2LmN3OpQ4RsT5U',
        platform: 'ios',
        appVersion: '1.0.0',
        locale: 'ar',
        timezone: 'Asia/Jerusalem',
        pushPermission: 'granted',
      },
    })));
    await record('devices.forgotten', 200, await deviceDelete(
      new Request(`${BASE}/api/mobile/devices/${INSTALLATION}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenFor(USER)}` },
      }),
      { params: Promise.resolve({ installationId: INSTALLATION }) },
    ));

    // ── "export my data" (#174 step 7) ─────────────────────────────
    // Its own account with one known document, so the fixture is the
    // envelope the phone parses and not a dump of everything above.
    const EXPORT_USER = uidFor('ExportFixtureUser');
    await getStorage().set(userDoc(EXPORT_USER), { uid: EXPORT_USER, timezone: 'Asia/Jerusalem' });
    await getStorage().set(userSubDoc(EXPORT_USER, COMMITMENTS, 'fixture-export-commitment'), {
      id: 'fixture-export-commitment', title: 'Call the bank', status: 'active',
    });
    const exported = await record(
      'account.export', 200,
      await accountExportGet(request('/api/mobile/account/export', { uid: EXPORT_USER })),
      stabiliseDailyCounters,
    );
    assert.equal((exported.account as { uid: string }).uid, EXPORT_USER);
    // The recorded file carries the pinned day, whatever day this ran on.
    const recordedExport = JSON.parse(readFileSync(join(FIXTURES, 'account.export.json'), 'utf8')) as {
      collections: { usage: Array<{ id: string; data: { date: string } }> };
    };
    assert.deepEqual(
      recordedExport.collections.usage.map(doc => [doc.id, doc.data.date]),
      [],
    );
    assert.equal((await getStorage().get<{ calls: number }>(
      `users/${EXPORT_USER}/usage/account_export-${new Date().toISOString().slice(0, 10)}`,
    ))?.calls, 1, 'the export count is committed after the archive is built');

    // ── Health → energy: the snapshot the phone sends (HealthKit) ──
    // Built by the same `buildHealthKitReadinessSnapshot` the phone's adapter
    // runs, then POSTed exactly as `postNativeReadiness` sends it, so the saved
    // answer and the read after it are the ones the energy screen meets.
    const HEALTH_USER = uidFor('HealthFixtureUser');
    await getStorage().set(userDoc(HEALTH_USER), { uid: HEALTH_USER, timezone: 'Asia/Jerusalem' });
    const healthNow = new Date();
    const healthSnapshot = buildHealthKitReadinessSnapshot({
      scopeId: 'device',
      computedAt: healthNow.toISOString(),
      windowStart: new Date(healthNow.getTime() - 24 * 3_600_000).toISOString(),
      windowEnd: healthNow.toISOString(),
      sleep: {
        observedAt: new Date(healthNow.getTime() - 3_600_000).toISOString(),
        sleepStart: new Date(healthNow.getTime() - 9 * 3_600_000).toISOString(),
        sleepEnd: new Date(healthNow.getTime() - 3_600_000).toISOString(),
        totalSleepMinutes: 450,
      },
      heart: { observedAt: new Date(healthNow.getTime() - 3_600_000).toISOString(), restingHeartRate: 58, hrvMilliseconds: 42 },
      activity: { observedAt: healthNow.toISOString(), stepCount: 4200 },
    });
    await record('readiness.healthSaved', 200, await readinessHealthPost(request('/api/mobile/readiness', {
      body: { snapshot: healthSnapshot },
      uid: HEALTH_USER,
    })));
    const fromHealth = await record('readiness.fromHealth', 200, await readinessHealthGet(request('/api/mobile/readiness', { uid: HEALTH_USER })));
    assert.equal(fromHealth.selectedSource, 'recent_readiness');
    assert.deepEqual((fromHealth.readiness as { sourceKinds: string[] }).sourceKinds, ['healthkit']);

    // ── the refusals every screen must be able to render ───────────
    const unauthenticated = await commitmentGet(
      new Request(`${BASE}/api/mobile/commitments/${commitmentId}`, { headers: new Headers() }),
      params(commitmentId),
    );
    await record('errors.unauthorized', 401, unauthenticated);

    // ── readiness (the energy screen) ──────────────────────────────
    // Recorded from the route for both states the screen meets: an account
    // that has never checked in, and the same account right after a check-in.
    // The hand-written fixture this replaces said `version: 1` and a freshness
    // of `none` — values the server never sends — so the client schema agreed
    // with it and refused every real answer.
    const READINESS_USER = uidFor('ReadinessFixtureUser');
    await getStorage().set(userDoc(READINESS_USER), { uid: READINESS_USER, timezone: 'Asia/Jerusalem' });
    const missing = await record('readiness.missing', 200, await readinessGet(request('/api/mobile/readiness', { uid: READINESS_USER })));
    assert.equal(missing.freshness, 'missing');
    assert.equal(missing.readiness, null);
    await record('readiness.saved', 200, await readinessPut(request('/api/mobile/readiness', {
      method: 'PUT',
      body: { energy: 4, observedAt: new Date().toISOString() },
      uid: READINESS_USER,
    })));
    const current = await record('readiness.current', 200, await readinessGet(request('/api/mobile/readiness', { uid: READINESS_USER })));
    assert.equal(current.freshness, 'fresh');
    assert.equal((current.readiness as { subjective?: { energy?: number } }).subjective?.energy, 4);

    // ── watchers ("تابعلي", #525) ─────────────────────────────────
    // Created with the exact body `createReadinessWatcher` sends, so the
    // fixture is the answer the phone actually gets — `label: null` included,
    // which the client schema refused, so every create looked failed and each
    // retry made another watcher.
    const WATCHER_USER = uidFor('WatcherFixtureUser');
    const created = await record('watchers.created', 201, await watchersPost(request('/api/mobile/watchers', {
      body: {
        enabled: true,
        source: { provider: 'maybesitter', connectionId: null, signalKind: 'readiness', subjectRef: 'self' },
        condition: { kind: 'digest_changed' },
        effect: 'notify',
        createdBy: 'user',
      },
      uid: WATCHER_USER,
    })));
    const watcherId = (created.watcher as { watcherId: string; label: unknown }).watcherId;
    assert.equal((created.watcher as { label: unknown }).label, null);
    await record('watchers.paused', 200, await watcherPausePost(
      request(`/api/mobile/watchers/${watcherId}/pause`, { body: { paused: true }, uid: WATCHER_USER }),
      params(watcherId),
    ));
    await record('watchers.resumed', 200, await watcherPausePost(
      request(`/api/mobile/watchers/${watcherId}/pause`, { body: { paused: false }, uid: WATCHER_USER }),
      params(watcherId),
    ));
    await record('watchers.list', 200, await watchersGet(request('/api/mobile/watchers', { uid: WATCHER_USER })));

    // ── a watcher's «اقترح التزام», shown and decided (QA CA6.1) ───
    // The document a `propose_commitment` firing writes, then the list the
    // Watching tab reads and the two answers it can send.
    const PROPOSAL_ID = `wpr_${'c'.repeat(64)}`;
    const DISMISSED_ID = `wpr_${'d'.repeat(64)}`;
    for (const proposalId of [PROPOSAL_ID, DISMISSED_ID]) {
      await getStorage().set(userSubDoc(WATCHER_USER, WATCHER_PROPOSALS, proposalId), {
        schemaVersion: 'watcher-proposal-v1', proposalId, watcherId, scopeId: WATCHER_USER, state: 'proposed',
        signalKind: 'readiness', subjectRef: 'self', reason: 'digest_changed',
        proposedAt: '2026-11-15T08:00:00.000Z', provenanceRef: 'userState/readiness',
      });
    }
    // The cards are suggestions: listed only while suggestions are on.
    await setRecommendationConsent(WATCHER_USER, { state: 'granted', version: RECOMMENDATION_CONSENT_VERSION });
    const proposals = await record('watchers.proposals', 200, await watcherProposalsGet(
      request('/api/mobile/watchers/proposals', { uid: WATCHER_USER }),
    ));
    assert.equal((proposals.proposals as unknown[]).length, 2);
    const accepted = await record('watchers.proposal.accepted', 200, await watcherProposalDecide(
      request(`/api/mobile/watchers/proposals/${PROPOSAL_ID}`, { body: { decision: 'accept', title: 'Take a short walk' }, uid: WATCHER_USER }),
      params(PROPOSAL_ID),
    ));
    assert.equal((accepted.proposal as { state: string }).state, 'accepted');
    await record('watchers.proposal.dismissed', 200, await watcherProposalDecide(
      request(`/api/mobile/watchers/proposals/${DISMISSED_ID}`, { body: { decision: 'dismiss' }, uid: WATCHER_USER }),
      params(DISMISSED_ID),
    ));

    // ── football as a watcher source (closure CL7) ──────────────────
    // Recorded twice: the server with no match data key (the real state of
    // staging and production today — the app must hide football) and with
    // one. A follow, and a followed club whose last fetch failed, are
    // recorded with the key, so the watcher screen's "retrying" state is a
    // value the server really emits.
    const FOOTBALL_USER = uidFor('FootballWatcherFixtureUser');
    const previousFootballKey = process.env.FOOTBALL_DATA_API_KEY;
    try {
      delete process.env.FOOTBALL_DATA_API_KEY;
      const off = await record('football.settings', 200, await footballGet(request('/api/mobile/football', { uid: FOOTBALL_USER })));
      assert.equal(off.providerConfigured, false);
      process.env.FOOTBALL_DATA_API_KEY = 'fixture-key';
      const on = await record('football.settings.configured', 200, await footballGet(request('/api/mobile/football', { uid: FOOTBALL_USER })));
      assert.equal(on.providerConfigured, true);
      const followed = await record('watchers.football.created', 201, await watchersPost(request('/api/mobile/watchers', {
        body: {
          enabled: true,
          label: 'برشلونة',
          source: { provider: 'football_data', connectionId: null, signalKind: 'football_team', subjectRef: 'barcelona' },
          condition: { kind: 'digest_changed' },
          effect: 'replan_if_impacted',
          createdBy: 'user',
        },
        uid: FOOTBALL_USER,
      })));
      assert.equal((followed.watcher as { source: { signalKind: string } }).source.signalKind, 'football_team');
      await getStorage().set(footballClubSyncStateDoc('barcelona'), {
        clubId: 'barcelona',
        lastSyncedAt: REFERENCE_TIME,
        lastOutcome: 'failed',
        failureKind: 'rate_limited',
        lastSucceededAt: null,
        changeDigest: null,
        lastChangedAt: null,
      });
      // `monitorId` is `mon_` + the watcher id; pinned to the stable spelling
      // the watcher id itself is normalised to, so the fixture never churns.
      const retrying = await record('backgroundActivity.footballRetrying', 200,
        await backgroundActivityGet(request('/api/mobile/trust/background-activity', { uid: FOOTBALL_USER })),
        (body) => ({
          ...body,
          monitors: (body.monitors as Array<Record<string, unknown>>).map((monitor) => ({
            ...monitor, monitorId: 'mon_wtc_00000000-0000-4000-8000-000000000001',
          })),
        }));
      assert.deepEqual((retrying.monitors as Array<{ status: string }>).map((monitor) => monitor.status), ['retrying']);
    } finally {
      if (previousFootballKey === undefined) delete process.env.FOOTBALL_DATA_API_KEY;
      else process.env.FOOTBALL_DATA_API_KEY = previousFootballKey;
    }

    // ── the Gemini capture (#160, #338) ────────────────────────────
    // Last, and with the environment restored straight afterwards, so every
    // fixture above is recorded by a server with no model configured — which
    // is what they all say, and what they have always said.
    //
    // AI consent was granted through the real route at `consents.aiRecorded`
    // above; without it `proposeMobileCapture` asks for rules and the engine
    // could never be `gemini` however the provider is configured.
    const previousProvider = process.env.MAYBESITTER_LLM_PROVIDER;
    const previousLocation = process.env.MAYBESITTER_VERTEX_LOCATION;
    let vertexCalls = 0;
    let meetingCalls = 0;
    let meetingFollowUpDay = '';
    const removeStub = installVertexStub(async (input) => {
      vertexCalls += 1;
      // The prompt is split at BEGIN_UNTRUSTED_USER_MESSAGE before it gets
      // here. If that ever stops happening the rules travel as user content,
      // which is the #162 defect — so the stub refuses to answer a request
      // that arrives without a system instruction.
      assert.equal(
        typeof (input.config as { systemInstruction?: unknown }).systemInstruction,
        'string',
        'the capture prompt reached the provider without a system instruction',
      );
      // The goal planner asks for `{ steps: [...] }`; everything else here is
      // the capture extraction. Answered with what Gemini really returned for
      // the UAT goal (CL3), so the goal fixture is the real shape: the MSA
      // recording since 2026-12-08, as a Levantine one is asked for again.
      const schema = (input.config as { responseSchema?: { properties?: Record<string, unknown> } }).responseSchema;
      if (schema?.properties && 'steps' in schema.properties) {
        return {
          text: RECORDED_GOAL_STEPS_G1,
          modelVersion: 'gemini-2.5-flash',
          usageMetadata: { promptTokenCount: 388, candidatesTokenCount: 132 },
        };
      }
      // Capture-chat contract v5 answers with ref operations. A first message
      // proposes the dentist at 17:00, and "make it 6pm" updates ref i1.
      if (schema?.properties && 'reply' in schema.properties) {
        const localDay = new Date(Date.parse(REFERENCE_TIME) + 86_400_000).toISOString().slice(0, 10);
        if (JSON.stringify(input.contents).includes('الطلع')) {
          return {
            text: JSON.stringify({
              reply: 'فهمت: اطلع عالسوق بكرا الساعة 5 المسا. أكّد من تحت.',
              action: 'propose',
              locked: [], open: [], added: [{
                ...(JSON.parse(geminiExtraction()) as Record<string, unknown>),
                action: 'اطلع عالسوق', title: 'اطلع عالسوق', appTitle: 'اطلع عالسوق',
                dueAt: `${localDay}T14:00:00.000Z`, remindAt: `${localDay}T14:00:00.000Z`,
                localTimeSpec: { date: localDay, time: '17:00', timezone: 'Asia/Jerusalem' },
                corrections: [{ from: 'الطلع', to: 'اطلع' }],
              }],
            }),
            modelVersion: 'gemini-2.5-flash',
            usageMetadata: { promptTokenCount: 1800, candidatesTokenCount: 150 },
          };
        }
        const contents = JSON.stringify(input.contents);
        const removingLocked = contents.includes('remove that call and buy bread too');
        if (removingLocked) {
          return {
            text: JSON.stringify({
              reply: 'I removed the call and added bread. Review the list and confirm below.',
              action: 'update',
              locked: [{ ref: 'i1', op: 'remove' }],
              open: [],
              added: [{
                ...(JSON.parse(geminiExtraction()) as Record<string, unknown>),
                action: 'Buy bread', title: 'Buy bread', appTitle: 'Buy bread',
                dueAt: `${localDay}T16:00:00.000Z`, remindAt: `${localDay}T16:00:00.000Z`,
                localTimeSpec: { date: localDay, time: '19:00', timezone: 'Asia/Jerusalem' },
              }],
            }),
            modelVersion: 'gemini-2.5-flash',
            usageMetadata: { promptTokenCount: 2250, candidatesTokenCount: 180 },
          };
        }
        const edited = contents.includes('make it 6pm');
        const time = edited ? '18:00' : '17:00';
        // Asia/Jerusalem is UTC+3 in August.
        const at = `${localDay}T${edited ? '15' : '14'}:00:00.000Z`;
        return {
          text: JSON.stringify({
            reply: edited ? 'Okay, 6pm instead. Check it and confirm if it looks right.' : 'Call the dentist tomorrow at 5pm. Check it and confirm if it looks right.',
            action: edited ? 'update' : 'propose',
            locked: [],
            open: edited ? [{ ref: 'i1', op: 'update', fields: {
              ...(JSON.parse(geminiExtraction()) as Record<string, unknown>),
              dueAt: at,
              remindAt: at,
              localTimeSpec: { date: localDay, time, timezone: 'Asia/Jerusalem' },
            } }] : [],
            added: edited ? [] : [{
              ...(JSON.parse(geminiExtraction()) as Record<string, unknown>),
              dueAt: at,
              remindAt: at,
              localTimeSpec: { date: localDay, time, timezone: 'Asia/Jerusalem' },
            }],
          }),
          modelVersion: 'gemini-2.5-flash',
          usageMetadata: { promptTokenCount: 2210, candidatesTokenCount: 180 },
        };
      }
      // The meeting prep prompt asks for its own shape (CL5a).
      if (String((input.config as { systemInstruction?: unknown }).systemInstruction).includes('get ready for one meeting')) {
        meetingCalls += 1;
        return {
          // The live run's answer (CL5a-live-run-round1b.txt), verbatim except
          // the day: there it was the Sunday after the meeting, here it is the
          // day a week after this run's block, so the fixture does not age.
          text: JSON.stringify({
            prepStep: { action: 'أراجع جدول المصاريف تبع آخر ٣ شهور وأطبع التقرير' },
            followUps: [{ action: 'أبعت الملخص لسامي', deadlineDate: meetingFollowUpDay, deadlineTime: null }],
          }),
          modelVersion: 'gemini-2.5-flash',
          usageMetadata: { promptTokenCount: 574, candidatesTokenCount: 65 },
        };
      }
      return {
        text: geminiExtraction(),
        modelVersion: 'gemini-2.5-flash',
        usageMetadata: { promptTokenCount: 1180, candidatesTokenCount: 96 },
      };
    });
    process.env.MAYBESITTER_LLM_PROVIDER = 'gemini';
    process.env.MAYBESITTER_VERTEX_LOCATION = 'europe-west1';
    resetProviderForTests();
    try {
      const gemini = await record('capture.geminiProposal', 200, await capturePost(request('/api/mobile/capture', {
        body: { text: 'Call the dentist tomorrow at 3pm', referenceTime: REFERENCE_TIME, timezone: 'Asia/Jerusalem' },
      })));
      // Each of these can go red on its own, and each says something different.
      assert.equal(vertexCalls, 1, 'the capture never reached the provider');
      assert.equal(
        (globalThis as StubGlobals).__maybesitterVertexClientOptions?.location,
        'europe-west1',
        'the capture text was sent somewhere other than the region the consent screen names',
      );
      const provenance = gemini.provenance as { requestedEngine: string; executedEngine: string; fallbackUsed: boolean };
      assert.equal(provenance.requestedEngine, 'model');
      assert.equal(provenance.executedEngine, 'gemini', 'the model answered but provenance does not say so');
      assert.equal(provenance.fallbackUsed, false);
      assert.equal(gemini.status, 'proposed');
      const geminiItems = gemini.items as Array<{ title: string; resolvedTime: string | null }>;
      assert.equal(geminiItems.length, 1);
      assert.equal(geminiItems[0]!.title, 'Call the dentist');
      assert.ok(geminiItems[0]!.resolvedTime, 'a Gemini proposal with no resolved time records nothing useful');

      // ── a goal's steps from the planner model (CL3) ────────────────
      // The same consented account as the capture above, so the model path
      // is the one a consented user gets, and the fixture carries
      // `suggestedAs` / `suggestedWhen` for the client schema to accept.
      const { goal: uatGoal } = await seedGoal(UAT_GOAL, { scopeId: USER, language: 'ar', storage: getStorage() });
      const geminiGoal = await record('goal.geminiGenerated', 200, await goalGeneratePost(
        request(`/api/mobile/goals/${uatGoal.id}/execution/generate`, { body: {} }),
        { params: Promise.resolve({ goalId: uatGoal.id }) },
      ));
      assert.equal(vertexCalls, 2, 'the goal never reached the provider');
      const geminiGraph = geminiGoal.graph as { provenance: { stepSource: string }; nodes: Array<{ kind: string; suggestedAs?: string }> };
      assert.equal(geminiGraph.provenance.stepSource, 'model');
      assert.equal(geminiGraph.nodes.filter((node) => node.kind === 'decomposition_step_proposal').length, 5);

      // «حضّرني» with consent and a model (CL5a): one prep step, one follow-up.
      await aiConsentPut(request('/api/mobile/consents/ai-processing', {
        method: 'PUT',
        body: { state: 'granted', version: AI_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
        uid: MEETING_USER,
      }));
      // Pinned: the follow-up now has an hour (09:00, M-3 round 3), and its
      // distance from the meeting's start — which is what the fixture keeps —
      // would otherwise follow the time of day the export ran at. Three hours
      // before the stable instant, so the block starts exactly on it and the
      // recorded times read as they were: Sunday 09:00 is 06:00Z.
      mock.timers.enable({ apis: ['Date'], now: Date.parse(STABLE_INSTANT) - 3 * 3_600_000 });
      const block = meetingBlock();
      meetingFollowUpDay = jerusalemDay(block.startAt, 7);
      const prepared = await record('meetings.preparedGemini', 200, await meetingPreparePost(request('/api/mobile/meetings/prepare', {
        body: { notes: MEETING_NOTE, ...block, timezone: 'Asia/Jerusalem' },
        uid: MEETING_USER,
      })).finally(() => mock.timers.reset()), undefined, pinMeetingPrep);
      assert.equal(meetingCalls, 1, 'the meeting prep never reached the provider');
      // Capture, the goal (CL3), then this prep (CL5a): one provider call each.
      assert.equal(vertexCalls, 3, 'the meeting prep reached the provider more than once, or not at all');
      const preparedProposal = prepared.proposal as { items: unknown[]; provenance: { executedEngine: string } };
      assert.equal(preparedProposal.provenance.executedEngine, 'gemini');
      assert.equal(preparedProposal.items.length, 2);
      // «يوم الأحد الصبح»: the model gave no hour and the notes write no clock
      // time, so it is that day at the product's morning hour, 09:00 — what
      // capture makes of the same words (M-3, round 3).
      const followUp = (prepared.proposal as { items: Array<{ resolvedTime: string | null; resolvedDate?: unknown }> }).items[1]!;
      assert.equal(followUp.resolvedDate, undefined);
      assert.equal(
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
          .format(new Date(followUp.resolvedTime!)),
        `${meetingFollowUpDay}, 09:00`,
      );

      // ── the capture chat on the model (2026-09-30) ─────────────────
      // A first message, then an edit by talk. Each proposal is the capture
      // route's own shape, and its proposalId is what clarify and confirm take.
      const chatFirst = await record('capture.chatProposal', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: { message: 'Remind me to call the dentist tomorrow at 5pm', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
        uid: CHAT_USER,
      })));
      assert.equal(chatFirst.engine, 'model');
      assert.equal(vertexCalls, 4, 'the chat message never reached the provider');
      const chatFirstProposal = chatFirst.proposal as { items: Array<{ resolvedTime: string | null; needsClarification: boolean }>; provenance: { executedEngine: string } };
      assert.equal(chatFirstProposal.provenance.executedEngine, 'gemini');
      assert.equal(chatFirstProposal.items[0]!.needsClarification, false);
      const chatEdited = await record('capture.chatUpdated', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: { conversationId: chatFirst.conversationId, message: 'make it 6pm', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
        uid: CHAT_USER,
      })));
      assert.equal(chatEdited.engine, 'model');
      assert.equal((chatEdited.turns as unknown[]).length, 4);
      const editedTime = (chatEdited.proposal as { items: Array<{ resolvedTime: string }> }).items[0]!.resolvedTime;
      assert.equal(new Date(editedTime).toISOString().slice(11, 16), '15:00', 'the edit did not move the dentist to 18:00 Jerusalem');

      const editable = chatEdited.proposal as { proposalId: string; revision: number; items: Array<{ itemId: string }> };
      const lockedResponse = await chatPost(request('/api/mobile/capture/chat', {
        body: {
          conversationId: chatEdited.conversationId,
          edit: {
            proposalId: editable.proposalId,
            revision: editable.revision,
            target: { itemId: editable.items[0]!.itemId },
            change: { text: 'Call the dentist about the results' },
          },
          timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'en',
        }, uid: CHAT_USER,
      }));
      assert.equal(lockedResponse.status, 200);
      const locked = await lockedResponse.json() as Record<string, unknown>;
      const removedLocked = await record('capture.chatRemovedLocked', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: {
          conversationId: chatEdited.conversationId,
          message: 'remove that call and buy bread too tomorrow at 7pm',
          timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'en',
        }, uid: CHAT_USER,
      })));
      const removedProposal = removedLocked.proposal as {
        proposalId: string;
        revision: number;
        removedItems: Array<{ itemId?: string; text: string }>;
      };
      assert.deepEqual(removedProposal.removedItems.map((item) => item.text), ['Call the dentist about the results']);
      const removedItemId = removedProposal.removedItems[0]!.itemId!;
      assert.equal(((locked.proposal as { items: Array<{ itemId: string }> }).items[0]!.itemId), removedItemId);
      await record('capture.chatEditRestore', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: {
          conversationId: chatEdited.conversationId,
          edit: {
            proposalId: removedProposal.proposalId,
            revision: removedProposal.revision,
            target: { itemId: removedItemId },
            change: { restore: true },
          },
          timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'en',
        }, uid: CHAT_USER,
      })));

      const corrected = await record('capture.chatCorrection', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: { message: 'لازم الطلع عالسوق بكرا الساعة 5 المسا', spoken: true, timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'ar' },
        uid: CHAT_USER,
      })), (body) => body, pinCaptureUnderstanding);
      assert.equal(((corrected.proposal as { items: Array<{ corrections?: unknown[] }> }).items[0]!.corrections ?? []).length, 1);

      // A clash at proposal time (owner request 2026-09-30): the same dentist
      // at 17:00 tomorrow, for a person whose weekly block «Gym» holds that
      // day 16:30–18:00. The item carries what it lands on (`conflicts`), and
      // the reply — the model's does not name it — says it in one sentence.
      const chatDay = new Date(Date.parse(REFERENCE_TIME) + 86_400_000).toISOString().slice(0, 10);
      await seedLiveAccount(CHAT_CONFLICT_USER); // #772: weekly block writers re-read a live account
      await createWeeklyBlock(CHAT_CONFLICT_USER, {
        title: 'Gym',
        weekdays: [new Date(`${chatDay}T12:00:00.000Z`).getUTCDay()],
        start: '16:30',
        end: '18:00',
        timezone: 'Asia/Jerusalem',
        confirmedAt: REFERENCE_TIME,
      }, { now: new Date(REFERENCE_TIME) });
      // A goal the person has (audit 2026-10-03 #6): the dentist call offers
      // to count toward it (`goalLink`), and the confirm below keeps it.
      const dentistGoal = await createManualMemory(CHAT_CONFLICT_USER, { kind: 'goal', content: 'Look after my teeth: see the dentist', language: 'en' }, REFERENCE_TIME);
      const chatClash = await record('capture.chatConflict', 200, await chatPost(request('/api/mobile/capture/chat', {
        body: { message: 'Remind me to call the dentist tomorrow at 5pm', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME, locale: 'en' },
        uid: CHAT_CONFLICT_USER,
      })));
      const clashItem = (chatClash.proposal as { items: Array<{ conflicts?: Array<{ kind: string; title: string | null }> }> }).items[0]!;
      assert.deepEqual(clashItem.conflicts?.map((conflict) => [conflict.kind, conflict.title]), [['weekly', 'Gym']]);
      assert.match(chatClash.reply as string, /clashes with "Gym"/);
      const linkedItem = (chatClash.proposal as { proposalId: string; items: Array<{ itemId: string; goalLink?: { goalId: string } }> });
      assert.equal(linkedItem.items[0]!.goalLink?.goalId, dentistGoal.id);
      const goalConfirmed = await record('capture.chatGoalLinkConfirmation', 200, await confirmPost(request('/api/mobile/capture/confirm', {
        body: { proposalId: linkedItem.proposalId, itemIds: [linkedItem.items[0]!.itemId], goalLinkItemIds: [linkedItem.items[0]!.itemId] },
        uid: CHAT_CONFLICT_USER,
      })));
      assert.equal((goalConfirmed.goalLinks as unknown[]).length, 1);
    } finally {
      removeStub();
      if (previousProvider === undefined) delete process.env.MAYBESITTER_LLM_PROVIDER;
      else process.env.MAYBESITTER_LLM_PROVIDER = previousProvider;
      if (previousLocation === undefined) delete process.env.MAYBESITTER_VERTEX_LOCATION;
      else process.env.MAYBESITTER_VERTEX_LOCATION = previousLocation;
      resetProviderForTests();
    }
  } finally {
    teardown();
  }
});

/**
 * The three Google rows (CL6a), from the routes, against a fake Google.
 *
 * No OAuth client secret exists, so the first thing recorded is the answer the
 * app gets today: `not_configured`, and the refusal a connect gets. Then the
 * same routes run configured — a fake Google behind `fetch`, an in-memory KMS
 * — so the connected, synced, scanned, picked and reconnect shapes the app
 * parses are the handlers' own, not a description of them.
 *
 * Gmail and Drive read through a model. The Vertex SDK is stubbed as the
 * Gemini fixture above does it, answering the email channel, the document
 * channel and the capture pipeline each with the shape its prompt asks for.
 */

/**
 * The proactive loop answers only in staging or production, with its feature
 * flag on and its kill switch off (`lib/intelligence/gate.ts`). Its fixtures
 * are recorded inside this, and nothing leaks into the other cases.
 */
async function withIntelligenceLoop<T>(run: () => Promise<T>): Promise<T> {
  const keys = ['MAYBESITTER_ENV', 'MAYBESITTER_FEATURE_PROACTIVE_LOOP', 'MAYBESITTER_KILL_SWITCH_PROACTIVE_LOOP'] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.MAYBESITTER_ENV = 'staging';
  process.env.MAYBESITTER_FEATURE_PROACTIVE_LOOP = 'true';
  process.env.MAYBESITTER_KILL_SWITCH_PROACTIVE_LOOP = 'false';
  try {
    return await run();
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test('exports the proactive-loop (intelligence) fixtures the Goals and Watching panels read', async () => {
  const teardown = setup();
  const previousProvider = process.env.MAYBESITTER_LLM_PROVIDER;
  // No model: a person's own sentence is read by the rules (semanticFallback).
  process.env.MAYBESITTER_LLM_PROVIDER = 'none';
  resetProviderForTests();
  try {
    await withIntelligenceLoop(async () => {
      await aiConsentPut(request('/api/mobile/consents/ai-processing', {
        method: 'PUT', body: { state: 'granted', version: AI_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
      }));
      await recommendationConsentPut(request('/api/mobile/consents/recommendations', {
        method: 'PUT', body: { state: 'granted', version: RECOMMENDATION_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
      }));
      const analyzed = await record('intelligence.analyzed', 201, await intelligenceStatementPost(request('/api/mobile/intelligence', {
        body: { text: 'I want to learn React' },
      })));
      assert.ok((analyzed.observations as unknown[]).length >= 1, 'the analyze fixture must carry an observation');
      await record('goalPlan.intelligenceRoute', 200, await intelligenceStatementPost(request('/api/mobile/intelligence', {
        body: { text: 'make me a plan to learn React' },
      })));
      await record('intelligence.generated', 200, await intelligenceGeneratePost(request('/api/mobile/intelligence/generate', { body: {} })));
      await record('intelligence.inbox', 200, await intelligenceInboxGet(request('/api/mobile/intelligence')));
      await record('intelligence.gmailMonitor', 200, await intelligenceMonitorGet(request('/api/mobile/intelligence/sources/gmail/monitor')));
      await record('intelligence.added', 200, await intelligenceAddedGet(request('/api/mobile/intelligence/added?limit=20')));
      await record('intelligence.addedMissing', 404, await intelligenceAddedDelete(
        request(`/api/mobile/intelligence/added/${'0'.repeat(64)}`, { method: 'DELETE' }),
        { params: Promise.resolve({ autoAddId: '0'.repeat(64) }) },
      ));
      await record('intelligence.gmailScanUnavailable', 404, await intelligenceGmailScanGet(
        request('/api/mobile/intelligence/sources/gmail/scan'),
      ));
      // «آه، هيك صح» on a card the panel shows.
      const observationId = (analyzed.observations as Array<{ id: string }>)[0]!.id;
      // The linked memory id is a content hash that differs run to run; pinned
      // so the fixture only changes when the shape does.
      await record('intelligence.observationReviewed', 200, await intelligenceObservationPost(
        request(`/api/mobile/intelligence/observations/${observationId}`, { body: { review: 'confirmed' } }),
        { params: Promise.resolve({ id: observationId }) },
      ), (body) => ({ ...body, observation: { ...(body.observation as Record<string, unknown>), linkedMemoryId: 'mem_fixture' } }));
    });
  } finally {
    if (previousProvider === undefined) delete process.env.MAYBESITTER_LLM_PROVIDER;
    else process.env.MAYBESITTER_LLM_PROVIDER = previousProvider;
    resetProviderForTests();
    teardown();
  }
});

test('exports the M5b fixtures from the real handlers', async () => {
  const uid = await beginM5b();
  try {
    await recordM4b('capabilities.m5b', 200, await callM5b(uid, 'capabilities/m5b', 'GET'));

    await addM5bRows(uid, [{ content: 'Likes tea' }]);
    await useM5bSummaryModel(m5bModel(() => ({ sentences: [{ text: 'Likes tea.', refs: ['r1'] }] })));
    await recordM4b('memory.summary', 200, await callM5b(uid, 'memory/summary', 'GET', { query: { language: 'en' } }));

    await addM5bCommitment(uid, 'Write the report', { kind: 'due_by', dueAt: null, endAt: null, allDay: false });
    await checkInM5b(uid, 2);
    await recordM4b('readiness.m5b', 200, await callM5b(uid, 'readiness', 'GET'));
    await recordM4b('plan.m5b', 200, await callM5b(uid, 'plans/[date]/build', 'POST', { params: { date: '2026-10-07' } }));

    await grantM5bRecommendations(uid);
    await addM5bCommitment(uid, 'Heavy work', {
      kind: 'due_by', dueAt: plusM5bMinutes(new Date().toISOString(), 240), endAt: plusM5bMinutes(new Date().toISOString(), 360), allDay: false,
    });
    await addM5bCommitment(uid, 'Light work', {
      kind: 'due_by', dueAt: plusM5bMinutes(new Date().toISOString(), 480), endAt: plusM5bMinutes(new Date().toISOString(), 510), allDay: false,
    });
    await recordM4b('next-step.m5b', 200, await callM5b(uid, 'recommendations/next-step', 'GET', { query: { locale: 'en', timezone: 'Asia/Jerusalem' } }));

    // Staging 2026-11-20: a refusal the person can act on says which one.
    // Last, so nothing above runs under the spent cap: the minute cap spent
    // by other features, asked in Hebrew so the kept English paragraph is not
    // the answer.
    for (let index = 0; index < 8; index += 1) await reserveM5bCall(uid, 'capture_extraction', { storage: m5bStorage() as any });
    await recordM4b('memory.summary.busy', 200, await callM5b(uid, 'memory/summary', 'GET', { query: { language: 'he' } }), (body) => {
      assert.deepEqual(body.summary, { status: 'unavailable', reason: 'busy_now' });
    });
  } finally {
    endM5b();
  }
});

test('exports the M5b-2a fixtures from the real handlers', async () => {
  const uid = await beginM5b2a();
  try {
    await grantM5b2aPersonalization(uid);
    await addM5b2aTasks(uid);
    const memory = await createStorageRuntimeMemoryStore(undefined, m5b2aStorage() as any).put({
      scopeId: uid,
      kind: 'preference',
      content: 'You often finish things between 09:00 and 12:00.',
      language: 'en',
      source: 'deterministic_rule',
      confidence: 0.7,
      observedAt: M5B2A_NOW(),
      evidenceIds: ['fixture-outcome-1', 'fixture-outcome-2'],
      provenance: { origin: 'behaviour_rule', originRef: 'R1_focus_window:09:00-12:00', confirmedByUserAt: M5B2A_NOW() },
    } as any, M5B2A_NOW());
    await recordM4b('plan.memoryBasis', 200, await callM5b2a(uid, 'plans/[date]/build', 'POST', {
      params: { date: M5B2A_TODAY },
    }));
    await acceptM5b2aPlan(uid);
    await deleteMemory(uid, (memory as any).id, M5B2A_NOW(), { storage: m5b2aStorage() as any } as any);
    await recordM4b('plan.memoryBasisChanged', 200, await callM5b2a(uid, 'plans/[date]', 'GET', {
      params: { date: M5B2A_TODAY },
    }));

    await addM5b2aOutcome(uid, 'Completed: Call the dentist', 'fixture-outcome-completed');
    await addM5b2aOutcome(uid, 'Postponed: Renew the passport', 'fixture-outcome-postponed');
    await addM5b2aOutcome(uid, 'Dropped: Clean the garage', 'fixture-outcome-dropped');
    await recordM4b('intelligence.outcomes', 200, await callM5b2a(uid, 'intelligence', 'GET'));
  } finally {
    endM5b2a();
  }
});

test('exports the M5b-2b-2 re-add fixture from the real intelligence inbox handler', async () => {
  const uid = await beginM5b2b2();
  try {
    // Re-adds observed in one scan share an observedAt, and the inbox then
    // orders them by their random commitment id. Observe each at its own
    // instant so the order is set by time. The begin helpers have already
    // pinned the clock, so move it rather than enabling it again.
    const readdFirst = Date.parse(FIXTURE_NOW);
    mock.timers.setTime(readdFirst);
    await addM5b2b2Readd(uid, 'Water the plants', { verb: 'completed' });
    await scanM5b2b2(uid);
    mock.timers.setTime(readdFirst + 60_000);
    await addM5b2b2Readd(uid, 'Call the dentist');
    await scanM5b2b2(uid);
    await recordM4b('intelligence.readd', 200, await callM5b2b2(uid, 'intelligence', 'GET', {
      headers: { 'X-MaybeSitter-Client-Features': 'readd' },
    }));
  } finally {
    endM5b2b2();
  }
});

test('exports the M6a-1 fixtures from the real handlers', async () => {
  const uid = await beginM6();
  const previousFeature = process.env.MAYBESITTER_FEATURE_MEMORY_TRANSLATION;
  const previousKill = process.env.MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION;
  try {
    process.env.MAYBESITTER_FEATURE_MEMORY_TRANSLATION = 'true';
    process.env.MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION = 'false';
    await recordM4b('capabilities.m6', 200, await callM6(uid, 'capabilities/m6', 'GET'));
    await recordM4b('capabilities.m6b', 200, await callM6(uid, 'capabilities/m6b', 'GET'));
    await addM6Commitment(uid, 'Dentist appointment', {
      kind: 'due_by', dueAt: '2026-10-09T09:00:00.000Z', endAt: null, allDay: false,
    });
    await recordM4b('commitments.search', 200, await callM6(uid, 'commitments/search', 'POST', {
      body: { q: 'dent' },
    }));

    const [memory] = await addM5bRows(uid, [{ content: 'Walks daily', language: 'en' }]);
    setMemoryTranslationDependenciesForTests({ provider: m5bModel(() => ({ text: 'بيمشي كل يوم' })) });
    await recordM4b('memory.translation.ready', 200, await callM6(uid, 'memory/[id]/translation', 'POST', {
      params: { id: memory!.id },
      body: { locale: 'ar', disclosureVersion: MEMORY_TRANSLATION_DISCLOSURE_VERSION },
    }));
    setMemoryTranslationDependenciesForTests(null);
    await recordM4b('memory.translation.unavailable', 200, await callM6(uid, 'memory/[id]/translation', 'POST', {
      params: { id: memory!.id },
      body: { locale: 'ar', disclosureVersion: MEMORY_TRANSLATION_DISCLOSURE_VERSION },
    }));
  } finally {
    setMemoryTranslationDependenciesForTests(null);
    if (previousFeature === undefined) delete process.env.MAYBESITTER_FEATURE_MEMORY_TRANSLATION;
    else process.env.MAYBESITTER_FEATURE_MEMORY_TRANSLATION = previousFeature;
    if (previousKill === undefined) delete process.env.MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION;
    else process.env.MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION = previousKill;
    endM6();
  }
});

test('exports the feature add-on fixtures from the real handlers', async () => {
  const uid = await beginM6();
  const previous = process.env.MAYBESITTER_ADDON_GATE_MODE;
  // The list holds only features this deployment can run; these fixtures show
  // the whole catalog, as staging does (every module on, the match-data key set).
  const moduleEnv = {
    MAYBESITTER_FEATURE_MEMORY_TRANSLATION: 'true',
    MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION: 'false',
    FOOTBALL_DATA_API_KEY: 'fixture-test-key',
  } as const;
  const previousModuleEnv = Object.fromEntries(Object.keys(moduleEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, moduleEnv);
  const [warn, error] = [console.warn, console.error];
  try {
    delete process.env.MAYBESITTER_ADDON_GATE_MODE;
    await recordM4b('capabilities.features.off', 200, await callM6(uid, 'capabilities/features', 'GET'));
    process.env.MAYBESITTER_ADDON_GATE_MODE = 'enforce';
    // The gate logs a content-free line for each refusal it decides.
    console.warn = () => {};
    console.error = () => {};
    await recordM4b('capabilities.features.enforce', 200, await callM6(uid, 'capabilities/features', 'GET'));
    await recordM4b('capabilities.features.switched', 200, await callM6(uid, 'capabilities/features/[id]', 'PUT', {
      params: { id: 'football' },
      body: { enabled: false },
    }));
  } finally {
    console.warn = warn;
    console.error = error;
    if (previous === undefined) delete process.env.MAYBESITTER_ADDON_GATE_MODE;
    else process.env.MAYBESITTER_ADDON_GATE_MODE = previous;
    for (const [key, value] of Object.entries(previousModuleEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    endM6();
  }
});

test('exports the first-month trial fixtures from the real handler', async () => {
  const uid = await beginM6();
  // First month free (owner decision, 2026-12-09): an eligible sign-in under
  // `enforce`, read by a build that says it reads `trial`. The account already
  // existed, so its first feature read starts it.
  installFakeAuth().setTrialEligibleEmail(uid, true);
  const keys = ['MAYBESITTER_ADDON_GATE_MODE', 'MAYBESITTER_FEATURE_MEMORY_TRANSLATION',
    'MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION', 'FOOTBALL_DATA_API_KEY'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, {
    MAYBESITTER_ADDON_GATE_MODE: 'enforce',
    MAYBESITTER_FEATURE_MEMORY_TRANSLATION: 'true',
    MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION: 'false',
    FOOTBALL_DATA_API_KEY: 'fixture-test-key',
  });
  const trialHeaders = { 'X-MaybeSitter-Client-Features': 'readd,trial' };
  const [warn, error] = [console.warn, console.error];
  const started = Date.now();
  try {
    console.warn = () => {};
    console.error = () => {};
    const active = await recordM4b('capabilities.features.trial', 200,
      await callM5b2b2(uid, 'capabilities/features', 'GET', { headers: trialHeaders }));
    assert.equal((active.trial as { active: boolean }).active, true);
    // Past the 30 days, on the server clock: inactive, and the add-ons lock again.
    mock.timers.setTime(started + 31 * 86_400_000);
    const ended = await recordM4b('capabilities.features.trialEnded', 200,
      await callM5b2b2(uid, 'capabilities/features', 'GET', { headers: trialHeaders }));
    assert.equal((ended.trial as { active: boolean }).active, false);
  } finally {
    mock.timers.setTime(started);
    console.warn = warn;
    console.error = error;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    endM6();
  }
});

test('exports the local-store purchase fixture from the real handler', async () => {
  const uid = await beginM6();
  // Staging with the development grant path on (payments lane, 2026-12-09):
  // the app reports a goal-plans purchase from its local store, and the answer
  // is the whole feature list with that add-on bought.
  const keys = ['MAYBESITTER_ADDON_GATE_MODE', 'MAYBESITTER_LOCAL_STORE_GRANTS', 'MAYBESITTER_FEATURE_MEMORY_TRANSLATION',
    'MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION', 'FOOTBALL_DATA_API_KEY'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, {
    MAYBESITTER_ADDON_GATE_MODE: 'enforce',
    MAYBESITTER_LOCAL_STORE_GRANTS: 'on',
    MAYBESITTER_FEATURE_MEMORY_TRANSLATION: 'true',
    MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION: 'false',
    FOOTBALL_DATA_API_KEY: 'fixture-test-key',
  });
  const [info, warn, error] = [console.info, console.warn, console.error];
  try {
    console.info = () => {};
    console.warn = () => {};
    console.error = () => {};
    await recordM4b('purchases.localStore.synced', 200, await callM6(uid, 'purchases/local-store', 'PUT', {
      body: { productIds: ['com.maybesitter.app.sub.goal_plans.monthly'] },
    }));
  } finally {
    console.info = info;
    console.warn = warn;
    console.error = error;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    endM6();
  }
});

test('exports the M5a fixtures from the real handlers', async () => {
  const scenario = async (run: (uid: string) => Promise<void>) => {
    const uid = await beginM5a();
    try { await run(uid); } finally { endM5a(); }
  };
  const activeChoice = { v: 1, generation: 1, state: 'active', enrolledAt: REFERENCE_TIME, purge: null };
  const secret = 'fixture-source-secret-fixture-source-secret';
  const register = (uid: string, installation = 'fixture-phone') => callM5a(uid, 'calendar/busy/register', 'POST', {
    body: { sourceInstallationId: installation, sourceSecret: secret, registrationId: `registration-${installation}` },
    headers: M5A_CHOICE_HEADER,
  });
  const intent = (uid: string, sourceId: string, operation: 'upload' | 'clear', intentId: string) => callM5a(uid, 'calendar/busy/intent', 'POST', {
    body: { sourceId, intentId, operation, selectionDigest: 'a'.repeat(64), choiceVersion: 1 },
    headers: { ...M5A_CHOICE_HEADER, 'X-MaybeSitter-Source-Secret': secret },
  });
  const sourcePath = (uid: string, sourceId: string) => `users/${uid}/calendarSources/${docIdForKey(sourceId)}`;
  const scanPath = (uid: string, kind: 'manualV2' | 'dailyV2' = 'manualV2') => `users/${uid}/intelligenceGmailScans/${kind}`;

  await scenario(async (uid) => {
    await recordM4b('capabilities.m5a.on', 200, await callM5a(uid, 'capabilities/m5a', 'GET'));
    setM5aSwitches({ calendarChoiceKilled: true, emailSourcesKilled: true });
    await recordM4b('capabilities.m5a.off', 200, await callM5a(uid, 'capabilities/m5a', 'GET'));
  });

  await scenario(async (uid) => {
    await recordM4b('calendar.choice.null', 200, await callM5a(uid, 'calendar/choice', 'GET'));
    await recordM4b('calendar.choice.post.active', 200, await callM5a(uid, 'calendar/choice', 'POST'));
    await recordM4b('calendar.choice.enrolled', 200, await callM5a(uid, 'calendar/choice', 'GET'));
  });

  await scenario(async (uid) => {
    await m5aStorage().set(`users/${uid}/calendarChoice/state`, {
      v: 1, generation: 1, state: 'purging', enrolledAt: REFERENCE_TIME,
      purge: { owner: 'other-fixture-runner', leaseUntil: '2099-01-01T00:00:00.000Z', cursor: null, version: 1 },
    });
    await recordM4b('calendar.choice.post.purging', 200, await callM5a(uid, 'calendar/choice', 'POST'));
  });

  await scenario(async (uid) => {
    await m5aStorage().set(`users/${uid}/calendarChoice/state`, activeChoice);
    await grantM5aCalendarConsent(uid);
    const registered = await recordM4b('calendar.register.ok', 200, await register(uid));
    const sourceId = registered.sourceId as string;
    await recordM4b('calendar.sources.registered', 200, await callM5a(uid, 'calendar/busy/sources', 'GET'));
    const uploadIntent = await recordM4b('calendar.intent.ok', 200, await intent(uid, sourceId, 'upload', 'intent-upload'));
    await recordM4b('calendar.sources.uploading', 200, await callM5a(uid, 'calendar/busy/sources', 'GET'));
    const uploadBody = { sourceId, platform: 'ios', windowStart: '2026-10-19T00:00:00.000Z', windowEnd: '2026-10-26T00:00:00.000Z',
      blocks: [], choiceVersion: 1, opId: uploadIntent.opId, epoch: uploadIntent.epoch };
    await recordM4b('calendar.upload.continuation', 200, await callM5a(uid, 'calendar/busy', 'POST', {
      body: uploadBody, headers: { ...M5A_CHOICE_HEADER, 'X-MaybeSitter-Source-Secret': secret },
    }));
    await recordM4b('calendar.sources.active', 200, await callM5a(uid, 'calendar/busy/sources', 'GET'));
    const registrationPath = `users/${uid}/registeredDeviceSources/${docIdForKey(sourceId)}`;
    const registration = await m5aStorage().get<Record<string, unknown>>(registrationPath);
    const source = await m5aStorage().get<Record<string, unknown>>(sourcePath(uid, sourceId));
    await m5aStorage().set(registrationPath, { ...registration, state: 'retiring' });
    await m5aStorage().set(sourcePath(uid, sourceId), { ...source, status: 'retiring' });
    await recordM4b('calendar.sources.retiring', 200, await callM5a(uid, 'calendar/busy/sources', 'GET'));
    await m5aStorage().set(registrationPath, { ...registration, state: 'active' });
    await m5aStorage().set(sourcePath(uid, sourceId), { ...source, status: 'active' });
    const staleIntent = await intent(uid, sourceId, 'upload', 'intent-stale');
    await intent(uid, sourceId, 'upload', 'intent-newer');
    await recordM4b('calendar.intent.selection-stale', 409, await callM5a(uid, 'calendar/busy', 'POST', {
      body: { ...uploadBody, opId: staleIntent.body.opId, epoch: staleIntent.body.epoch },
      headers: { ...M5A_CHOICE_HEADER, 'X-MaybeSitter-Source-Secret': secret },
    }));
    const clearIntent = await recordM4b('calendar.intent.clear', 200, await intent(uid, sourceId, 'clear', 'intent-clear'));
    await recordM4b('calendar.sources.clearing', 200, await callM5a(uid, 'calendar/busy/sources', 'GET'));
    await recordM4b('calendar.clear.continuation', 200, await callM5a(uid, 'calendar/busy', 'DELETE', {
      query: { sourceId, opId: clearIntent.opId as string, epoch: String(clearIntent.epoch) },
      headers: { ...M5A_CHOICE_HEADER, 'X-MaybeSitter-Source-Secret': secret },
    }));
    await recordM4b('calendar.register.revoke', 200, await callM5a(uid, 'calendar/busy', 'DELETE', {
      query: { sourceId, revoke: '1' }, headers: M5A_CHOICE_HEADER,
    }));
    await recordM4b('calendar.choice.revoked', 200, await callM5a(uid, 'calendar/choice', 'GET', { query: { sourceId } }));
    await recordM4b('calendar.register.source-revoked', 409, await register(uid));
  });

  await scenario(async (uid) => {
    await m5aStorage().set(`users/${uid}/calendarChoice/state`, activeChoice);
    for (let index = 0; index < 20; index += 1) await m5aStorage().set(
      `users/${uid}/registeredDeviceSources/fixture-${index}`,
      { sourceId: `device:fixture-${index}`, sourceInstallationId: `fixture-${index}`, secretHash: '0'.repeat(64),
        secretVersion: 1, state: 'active', registeredAt: REFERENCE_TIME },
    );
    await recordM4b('calendar.register.too-many-phones', 409, await register(uid, 'phone-21'));
  });

  const scanFeatureHeaders = { 'X-MaybeSitter-Client-Features': 'gmail-scan-daily-limit,gmail-scan-bulk,gmail-scan-unanalysed' };
  const scanRequest = (uid: string) => callM5a(uid, 'intelligence/sources/gmail/scan', 'GET', { headers: scanFeatureHeaders });
  const baseScan = (status: 'running' | 'complete' | 'failed', patch: Record<string, unknown> = {}) => ({
    scanId: 'fixture-scan', kind: 'manual', status, origin: 'manual', providerAccountId: 'fixture@example.com', emailEpoch: 0,
    query: 'after:1 before:2', from: '2026-10-12T10:00:00.000Z', until: REFERENCE_TIME, timezone: 'Asia/Jerusalem',
    startedAt: REFERENCE_TIME, finishedAt: status === 'complete' ? REFERENCE_TIME : null,
    failedAt: status === 'failed' ? REFERENCE_TIME : null, failure: status === 'failed' ? 'source_unavailable' : null,
    pageToken: null, page: null, leaseOwner: null, leaseUntil: null, queued: null, nextEligibleAt: REFERENCE_TIME,
    messagesRead: 2, messagesSkippedBulk: 1, messagesUnanalysed: 1, messagesUnavailable: 1, messagesTrimmed: 0, observationsFound: 1, addedFromEmail: 0,
    ...patch,
  });

  await scenario(async (uid) => {
    for (const status of ['running', 'complete'] as const) {
      await m5aStorage().set(scanPath(uid), baseScan(status));
      await recordM4b(`intelligence.scan.${status}`, 200, await scanRequest(uid));
    }
    for (const failure of ['reconnect_needed', 'source_unavailable', 'analysis_unavailable', 'monitoring_off']) {
      await m5aStorage().set(scanPath(uid), baseScan('failed', { failure }));
      await recordM4b(`intelligence.scan.failed.${failure}`, 200, await scanRequest(uid));
    }
    await m5aStorage().set(scanPath(uid), baseScan('failed', { failure: 'daily_limit' }));
    const legacyDailyLimit = await callM5a(uid, 'intelligence/sources/gmail/scan', 'GET');
    assert.equal((legacyDailyLimit.body.manual as { failure: string }).failure, 'analysis_unavailable',
      'a strict-enum older app received the new failure without announcing support');
    assert.equal('messagesSkippedBulk' in (legacyDailyLimit.body.manual as Record<string, unknown>), false,
      'a strict older app received the bulk counter without announcing support');
    assert.equal('messagesUnanalysed' in (legacyDailyLimit.body.manual as Record<string, unknown>), false,
      'a strict older app received the unanalysed counter without announcing support');
    await recordM4b('intelligence.scan.failed.daily_limit', 200, await scanRequest(uid));
    await m5aStorage().set(scanPath(uid), baseScan('running', { queued: {
      scanId: 'queued-fixture', origin: 'backfill', from: '2026-10-12T10:00:00.000Z', until: REFERENCE_TIME,
      acceptedAt: REFERENCE_TIME, timezone: 'Asia/Jerusalem', providerAccountId: 'fixture@example.com', emailEpoch: 0,
    } }));
    await recordM4b('intelligence.scan.queued', 200, await scanRequest(uid));
    await m5aStorage().set(scanPath(uid, 'dailyV2'), { ...baseScan('running'), status: 'held', day: '2026-10-18', heldAt: REFERENCE_TIME, reason: 'no_timezone' });
    await recordM4b('intelligence.scan.daily-held', 200, await scanRequest(uid));
  });

  await scenario(async (uid) => {
    beginM5aGoogle(m5aSemanticModel(() => []));
    await connectM5aGoogle(uid, 'gmail');
    const created = await recordM4b('intelligence.scan.post.new', 200, await callM5a(uid, 'intelligence/sources/gmail/scan', 'POST', {
      headers: scanFeatureHeaders, body: { m5: true, intent: 'new', timezone: 'Asia/Jerusalem' },
    }));
    const scanId = (created.scan as { scanId: string }).scanId;
    await m5aStorage().set(scanPath(uid), baseScan('failed', { scanId }));
    await recordM4b('intelligence.scan.post.resume', 200, await callM5a(uid, 'intelligence/sources/gmail/scan', 'POST', {
      headers: scanFeatureHeaders, body: { m5: true, intent: 'resume', expectedScanId: scanId, timezone: 'Asia/Jerusalem' },
    }));
    await recordM4b('intelligence.scan.post.stale-resume', 200, await callM5a(uid, 'intelligence/sources/gmail/scan', 'POST', {
      headers: scanFeatureHeaders, body: { m5: true, intent: 'resume', expectedScanId: 'stale-fixture-scan', timezone: 'Asia/Jerusalem' },
    }));
    await recordM4b('intelligence.monitor.get', 200, await callM5a(uid, 'intelligence/sources/gmail/monitor', 'GET'));
    await recordM4b('intelligence.monitor.post', 200, await callM5a(uid, 'intelligence/sources/gmail/monitor', 'POST', {
      body: { enabled: true, enrollM5: true, timezone: 'Asia/Jerusalem' },
    }));
    const monitor = await m5aStorage().get<any>(`users/${uid}/intelligenceMonitors/gmail`);
    await m5aStorage().set(`users/${uid}/intelligenceMonitors/gmail`, {
      ...monitor,
      liveWaiting: { reason: 'daily_ai_limit', resumesAt: '2026-10-20T00:00:00.000Z',
        generation: monitor.generation, providerAccountId: monitor.m5.providerAccountId },
    });
    await recordM4b('intelligence.monitor.wait.daily', 200, await callM5a(uid, 'intelligence/sources/gmail/monitor', 'GET'));
    await m5aStorage().set(`users/${uid}/intelligenceMonitors/gmail`, {
      ...monitor,
      proposalWaiting: { reason: 'rate_limit', resumesAt: '2026-10-19T10:01:00.000Z',
        generation: monitor.generation, providerAccountId: monitor.m5.providerAccountId },
    });
    await recordM4b('intelligence.monitor.wait.rate', 200, await callM5a(uid, 'intelligence/sources/gmail/monitor', 'GET'));
  });

  await scenario(async (uid) => {
    const statuses = ['active', 'completed', 'dropped', 'archived', 'active', 'active'] as const;
    for (let index = 0; index < statuses.length; index += 1) {
      const id = `fixture-commitment-${index}`;
      const autoAddId = String(index + 1).padStart(64, '0');
      const row = {
        id, kind: 'task', title: `Fixture email item ${index}`, description: null, person: null, status: statuses[index],
        priority: { level: 'normal', source: 'inferred', pressureAllowed: false, pressureLevel: 'none' },
        category: null, categorySource: 'inferred',
        timeSpec: { kind: 'due_by', dueAt: `2026-10-${20 + index}T08:00:00.000Z`, endAt: null, remindAt: null, allDay: false, timezone: 'UTC' },
        currentAckState: 'not_seen', postponedUntil: null, createdAt: REFERENCE_TIME, updatedAt: REFERENCE_TIME,
        confirmedAt: REFERENCE_TIME, completedAt: statuses[index] === 'completed' ? REFERENCE_TIME : null,
        droppedAt: statuses[index] === 'dropped' ? REFERENCE_TIME : null,
        addedFrom: { kind: 'email_self_reply', autoAddId },
      } as const;
      await m5aStorage().set(`users/${uid}/commitments/${id}`, row);
      await m5aStorage().set(`users/${uid}/intelligenceAutoAdds/${autoAddId}`, {
        autoAddId, providerAccountId: 'fixture@example.com', commitmentId: id, observationIds: [], evidence: `I will do fixture ${index}`,
        baseline: index === 4 ? 'edited-baseline' : commitmentBaselineFingerprint(row),
        at: new Date(Date.parse(REFERENCE_TIME) - index * 60_000).toISOString(), removedAt: null,
      });
    }
    const firstPage = await recordM4b('intelligence.added.items-page-one', 200,
      await callM5a(uid, 'intelligence/added', 'GET', { query: { limit: '5' } }));
    await recordM4b('intelligence.added.items-page-two', 200, await callM5a(uid, 'intelligence/added', 'GET', {
      query: { limit: '5', cursor: firstPage.nextCursor as string },
    }));
    await recordM4b('commitment.added-from', 200, await callM5a(uid, 'commitments/[id]', 'GET', { params: { id: 'fixture-commitment-0' } }));
    await recordM4b('intelligence.added.delete-ok', 200, await callM5a(uid, 'intelligence/added/[autoAddId]', 'DELETE', {
      params: { autoAddId: '1'.padStart(64, '0') },
    }));
    await recordM4b('intelligence.added.delete-edited', 409, await callM5a(uid, 'intelligence/added/[autoAddId]', 'DELETE', {
      params: { autoAddId: '5'.padStart(64, '0') },
    }));
  });
});

test('exports the Google connection fixtures', async () => {
  const teardown = setup();
  const google = new FakeGoogle();
  const kms = createInMemoryKms();
  const storage = getStorage();
  const runtime = (configured: boolean, now?: () => Date) => setGoogleRuntimeForTests({
    storage,
    env: (configured
      ? {
        // The Gmail scope is granted only where M5a or the monitor is on.
        MAYBESITTER_ENV: 'staging',
        MAYBESITTER_FEATURE_EMAIL_SOURCES: 'true',
        GOOGLE_OAUTH_CLIENT_ID: FAKE_CLIENT_ID,
        GOOGLE_OAUTH_CLIENT_SECRET: FAKE_CLIENT_SECRET,
        GOOGLE_OAUTH_REDIRECT_URI: FAKE_REDIRECT,
        GOOGLE_PICKER_API_KEY: FAKE_PICKER_KEY,
        MAYBESITTER_KMS_KEY_NAME: kms.keyName,
      }
      : { MAYBESITTER_KMS_KEY_NAME: kms.keyName }) as unknown as ReturnType<typeof googleRuntime>['env'],
    secrets: null,
    fetchImpl: google.fetch as typeof fetch,
    encryption: { kms, env: { MAYBESITTER_KMS_KEY_NAME: kms.keyName } as unknown as NodeJS.ProcessEnv },
    ...(now ? { now } : {}),
  });
  const GOOGLE_USER = uidFor('GoogleFixtureUser');
  const as = (path: string, options: { method?: string; body?: unknown } = {}) => request(path, { ...options, uid: GOOGLE_USER });
  const pinUrl = (key: string) => (body: Record<string, unknown>) => {
    const url = new URL(String(body[key]));
    for (const name of ['state', 'code_challenge', 'ticket']) if (url.searchParams.has(name)) url.searchParams.set(name, `fixture-${name}`);
    return { ...body, [key]: url.toString() };
  };

  const previousProvider = process.env.MAYBESITTER_LLM_PROVIDER;
  const previousLocation = process.env.MAYBESITTER_VERTEX_LOCATION;
  const extraction = (title: string) => {
    const localDay = new Date(Date.parse(REFERENCE_TIME) + 4 * 86_400_000).toISOString().slice(0, 10);
    const instant = `${localDay}T06:00:00.000Z`;
    return JSON.stringify({
      type: 'task', action: title, title, person: null, dueAt: instant, remindAt: instant,
      localTimeSpec: { date: localDay, time: '09:00', timezone: 'Asia/Jerusalem' },
      priority: { level: 'normal', source: 'inferred', pressureAllowed: false, pressureImplied: false },
      flexibility: 'movable',
      confidence: { overall: 0.92, type: 0.95, action: 0.93, time: 0.9, priority: 0.7 },
      missingFields: [], ambiguityFlags: [], explicitReminderRequest: false, explicitPressureRequest: false,
    });
  };
  const removeStub = installVertexStub(async (input) => {
    const system = (input.config as { systemInstruction?: unknown }).systemInstruction;
    const text = JSON.stringify(input.contents);
    let answer: string;
    if (system === semanticPrompt()) {
      // The week scan's reading of one message (proactive loop).
      answer = JSON.stringify({ observations: [{ kind: 'request', evidence: 'Please return the signed trip form by Friday.', confidence: 0.9 }] });
    } else if (system === EMAIL_SYSTEM_INSTRUCTION) {
      answer = JSON.stringify({ items: [{
        title: 'Return the signed trip form',
        evidenceSentence: 'Please return the signed trip form by Friday.',
        dueDayPhrase: 'by Friday',
      }] });
    } else if (system === EMAIL_BATCH_SYSTEM_INSTRUCTION) {
      // The mailbox scan asks about several messages at once (CL6a review I2).
      answer = JSON.stringify({ items: [{
        message: 1,
        title: 'Return the signed trip form',
        evidenceSentence: 'Please return the signed trip form by Friday.',
        dueDayPhrase: 'by Friday',
      }] });
    } else if (system === DOCUMENT_SYSTEM_INSTRUCTION) {
      answer = JSON.stringify({
        documentTitle: null, courseName: null, termYearHint: 2026,
        items: [{ title: 'Submit the lab report', kind: 'assignment', dueAt: '2026-08-13T09:00:00.000Z', dateText: 'Thursday 13 August', page: 1, confidence: 0.9 }],
        recurringSessions: [],
        transcriptSample: 'Submit the lab report by Thursday 13 August.',
      });
    } else if ((input.config as { responseSchema?: { properties?: Record<string, unknown> } }).responseSchema?.properties?.items) {
      // Since CL1 the clauses of one capture are read in one call: the
      // clauses arrive as an array and the answer is `{ items: [...] }`, each
      // object echoing its clause's position (GEMINI_BATCH_EXTRACTION_SCHEMA).
      const user = (input.contents as Array<{ parts: Array<{ text?: string }> }>).flatMap((content) => content.parts).map((part) => part.text ?? '').join('\n');
      const lines = user.split('\n');
      const clauses = JSON.parse(lines[lines.indexOf('BEGIN_UNTRUSTED_USER_MESSAGE') + 1]!) as string[];
      answer = JSON.stringify({ items: clauses.map((clause, clauseIndex) => ({
        clauseIndex,
        ...JSON.parse(extraction(clause.includes('lab report') ? 'Submit the lab report' : 'Return the signed trip form')) as Record<string, unknown>,
      })) });
    } else {
      answer = extraction(text.includes('lab report') ? 'Submit the lab report' : 'Return the signed trip form');
    }
    return { text: answer, modelVersion: 'gemini-2.5-flash', usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 80 } };
  });
  process.env.MAYBESITTER_LLM_PROVIDER = 'gemini';
  process.env.MAYBESITTER_VERTEX_LOCATION = 'europe-west1';
  resetProviderForTests();
  try {
    await getStorage().set(userDoc(GOOGLE_USER), { uid: GOOGLE_USER, timezone: 'Asia/Jerusalem' });

    // ── today: no client secret exists ────────────────────────────
    runtime(false);
    const unconfigured = await record('google.notConfigured', 200, await googleStatusGet(as('/api/mobile/integrations/google')));
    assert.equal((unconfigured.google as { status: string }).status, 'not_configured');
    await record('google.refusedNotConfigured', 503, await googleConnectPost(as('/api/mobile/integrations/google/connect', { body: { feature: 'calendar' } })));

    // ── configured: connect, then each feature ────────────────────
    runtime(true);
    await record('google.notConnected', 200, await googleStatusGet(as('/api/mobile/integrations/google')));
    const begun = await record('google.connectStarted', 200, await googleConnectPost(as('/api/mobile/integrations/google/connect', {
      body: { feature: 'calendar' },
    })), pinUrl('authorizationUrl'));
    const connected = await record('google.connected', 200, await googleCallbackPost(as('/api/mobile/integrations/google/callback', {
      body: google.consent(String(begun.authorizationUrl)),
    })));
    assert.equal((connected.google as { status: string }).status, 'connected');
    await record('google.refusedDenied', 400, await googleCallbackPost(as('/api/mobile/integrations/google/callback', {
      body: { error: 'access_denied' },
    })));

    const at = new Date().toISOString();
    await applyTrustAction(GOOGLE_USER, { type: 'record_first_value', at });
    await applyTrustAction(GOOGLE_USER, { type: 'set_calendar_consent', granted: true, at });
    const hour = 3_600_000;
    const start = Math.ceil(Date.now() / hour) * hour + 26 * hour;
    google.busy = [{ start: new Date(start).toISOString(), end: new Date(start + hour).toISOString() }];
    const synced = await record('google.calendarSynced', 200, await googleCalendarPost(as('/api/mobile/integrations/google/calendar', { method: 'POST' })));
    assert.equal(synced.blocks, 1);
    const blocks = await record('google.calendarBlocks', 200, await googleCalendarGet(as('/api/mobile/integrations/google/calendar')));
    assert.equal((blocks.blocks as unknown[]).length, 1);

    for (const feature of ['gmail', 'drive']) {
      const next = await googleConnectPost(as('/api/mobile/integrations/google/connect', { body: { feature } }));
      assert.equal(next.status, 200);
      const done = await googleCallbackPost(as('/api/mobile/integrations/google/callback', {
        body: google.consent(String((await next.json() as { authorizationUrl: string }).authorizationUrl)),
      }));
      assert.equal(done.status, 200);
    }
    const all = await record('google.status', 200, await googleStatusGet(as('/api/mobile/integrations/google')));
    assert.deepEqual((all.google as { features: unknown }).features, { calendar: true, gmail: true, drive: true });

    // `google.refusedAiConsent` is no longer recorded: AI processing is always
    // on since 2026-09-30 (`lib/consents/aiProcessingPolicy`), so no route can
    // answer `ai_consent_required` any more. The file stays as it was for the
    // mobile schema test until the mobile lane retires it.
    await aiConsentPut(request('/api/mobile/consents/ai-processing', {
      method: 'PUT',
      body: { state: 'granted', version: AI_CONSENT_VERSION, locale: 'ar', platform: 'ios' },
      uid: GOOGLE_USER,
    }));

    google.gmail.push({
      id: 'msg-trip-form',
      subject: 'Trip form',
      body: 'Hello,\n\nPlease return the signed trip form by Friday.\n\nThanks',
      receivedAt: new Date(Date.parse(REFERENCE_TIME) - 3 * hour).toISOString(),
    });
    const scanned = await record('google.gmailScan', 200, await googleGmailScanPost(as('/api/mobile/integrations/google/gmail/scan', {
      body: { timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
    })));
    // A date with no hour, so the item asks for one: the realistic answer.
    assert.ok((scanned.items as unknown[]).length >= 1, 'the scan fixture must carry an item, not the empty answer');
    assert.equal((scanned.share as { channel: string }).channel, 'email');

    // The proactive loop's week scan, walked to the end: the app loops until
    // `complete`, so the mock serves the terminal page.
    await withIntelligenceLoop(async () => {
      let page: Response;
      let guard = 0;
      for (;;) {
        page = await intelligenceGmailScanPost(as('/api/mobile/intelligence/sources/gmail/scan', { body: {} }));
        const peek = await page.clone().json() as { scan?: { status?: string } };
        if (peek.scan?.status !== 'running' || ++guard > 20) break;
      }
      const done = await record('intelligence.gmailScanComplete', 200, page);
      assert.equal((done.scan as { status: string }).status, 'complete');
      // The panel's «فعّل متابعة الإيميلات الجديدة» switch. Enabling reads
      // the loop's gate from the Google runtime's own env, so that env carries
      // the same flags for this one call.
      const base = googleRuntime();
      setGoogleRuntimeForTests({ ...base, env: { ...base.env, MAYBESITTER_ENV: 'staging', MAYBESITTER_FEATURE_PROACTIVE_LOOP: 'true' } as typeof base.env });
      const monitored = await record('intelligence.gmailMonitorSet', 200, await intelligenceMonitorPost(as('/api/mobile/intelligence/sources/gmail/monitor', {
        body: { enabled: true },
      })));
      assert.equal(monitored.enabled, true);
      setGoogleRuntimeForTests(base);
    });

    // The same scan with the model switched off: nothing was read, and the
    // envelope says how many were not — which the app shows instead of an
    // empty review (CL6a review I2).
    const previousAiDisabled = process.env.MAYBESITTER_AI_DISABLED;
    process.env.MAYBESITTER_AI_DISABLED = 'true';
    try {
      const unread = await record('google.gmailScanNotRead', 200, await googleGmailScanPost(as('/api/mobile/integrations/google/gmail/scan', {
        body: { timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
      })));
      const metrics = (unread.share as { metrics: Record<string, number> }).metrics;
      assert.equal(metrics.messagesRead, 0);
      assert.equal(metrics.messagesNotRead, 1);
      assert.equal((unread.items as unknown[]).length, 0);
    } finally {
      if (previousAiDisabled === undefined) delete process.env.MAYBESITTER_AI_DISABLED;
      else process.env.MAYBESITTER_AI_DISABLED = previousAiDisabled;
    }

    // Scans stopped part-way (CL6a round 2, N2/N4): twenty long messages,
    // three to a model call. Either the per-minute model cap stops the read
    // after one call (pressing again later can read more), or the three-call
    // budget stops it after nine (pressing again reads the same nine). Each
    // with and without something to find in the part that was read, because
    // the app says different things for all four. The real usage guard on its
    // own fresh counter, pinned to one minute, so nothing above can change
    // the counts and two calls cannot straddle a minute.
    const fullRuntime = googleRuntime();
    const partScan = async (name: string, options: { minuteCap?: number; asks: boolean }) => {
      setGoogleRuntimeForTests({
        ...fullRuntime,
        shareModel: shareLlmProvider(GOOGLE_USER, {
          consent: async () => 'granted',
          reserveOptions: {
            storage: createMemoryStorage(),
            now: new Date(REFERENCE_TIME),
            ...(options.minuteCap === undefined ? {} : { minuteCap: options.minuteCap }),
          },
        }),
      });
      google.gmail.length = 0;
      for (let index = 0; index < 20; index += 1) {
        google.gmail.push({
          id: `msg-long-${String(index).padStart(2, '0')}`,
          subject: `Trip form ${index}`,
          body: `Hello,\n\n${'The museum trip is on the calendar for the whole class. '.repeat(125)}${options.asks ? '\n\nPlease return the signed trip form by Friday.' : ''}\n\nThanks`,
          receivedAt: new Date(Date.parse(REFERENCE_TIME) - (3 + index) * hour).toISOString(),
        });
      }
      const scanned = await record(name, 200, await googleGmailScanPost(as('/api/mobile/integrations/google/gmail/scan', {
        body: { timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
      })));
      assert.equal((scanned.items as unknown[]).length > 0, options.asks, `${name}: items`);
      return (scanned.share as { metrics: Record<string, number> }).metrics;
    };
    for (const [name, asks] of [['google.gmailScanPartial', true], ['google.gmailScanPartialEmpty', false]] as const) {
      const metrics = await partScan(name, { minuteCap: 1, asks });
      assert.deepEqual(
        [metrics.messagesFound, metrics.messagesRead, metrics.messagesNotRead, metrics.modelUnavailable, metrics.modelCalls],
        [20, 3, 17, 17, 2],
        `${name}: one call read three; the cap refused the second`,
      );
    }
    for (const [name, asks] of [['google.gmailScanBudget', true], ['google.gmailScanBudgetEmpty', false]] as const) {
      const metrics = await partScan(name, { asks });
      assert.deepEqual(
        [metrics.messagesFound, metrics.messagesRead, metrics.messagesNotRead, metrics.modelUnavailable, metrics.modelCalls],
        [20, 9, 11, 0, 3],
        `${name}: three calls read nine; the budget stopped the read, not the model`,
      );
    }
    runtime(true);

    const ticket = await record('google.drivePicker', 200, await googleDrivePickerPost(as('/api/mobile/integrations/google/drive/picker', { method: 'POST' })), pinUrl('pickerUrl'));
    assert.match(String(ticket.pickerUrl), /\/api\/oauth\/google\/picker\?ticket=/);
    google.drive.set('doc_fixture_12345', {
      id: 'doc_fixture_12345',
      mimeType: 'application/vnd.google-apps.document',
      content: 'Lab 3\nSubmit the lab report by Thursday 13 August.',
    });
    // `metrics.latencyMs` is the wall-clock time the stubbed model call took:
    // 0 ms on a quiet machine, 1 ms under load. It is pinned so the fixture
    // records the shape (a number), not how busy the machine was (FX3 review).
    const pinLatency = (body: Record<string, unknown>) => {
      const share = body.share as { metrics?: Record<string, unknown> } | undefined;
      return share?.metrics && 'latencyMs' in share.metrics
        ? { ...body, share: { ...share, metrics: { ...share.metrics, latencyMs: 0 } } }
        : body;
    };
    const imported = await record('google.driveImport', 200, await googleDriveImportPost(as('/api/mobile/integrations/google/drive/import', {
      body: { fileId: 'doc_fixture_12345', timezone: 'Asia/Jerusalem', referenceTime: REFERENCE_TIME },
    })), pinLatency);
    assert.ok((imported.items as unknown[]).length >= 1, 'the import fixture must carry an item, not the empty answer');
    assert.equal((imported.share as { channel: string }).channel, 'document');

    // ── day eight in Testing mode: «أعد الربط» ─────────────────────
    google.expireGrants();
    runtime(true, () => new Date(Date.now() + 2 * hour));
    await record('google.refusedReauth', 409, await googleCalendarPost(as('/api/mobile/integrations/google/calendar', { method: 'POST' })));
    const lapsed = await record('google.needsReauth', 200, await googleStatusGet(as('/api/mobile/integrations/google')));
    assert.equal((lapsed.google as { status: string }).status, 'needs_reauth');

    // ── disconnect ─────────────────────────────────────────────────
    google.refreshDead = false;
    const gone = await record('google.disconnected', 200, await googleDisconnectPost(as('/api/mobile/integrations/google/disconnect', { method: 'POST' })));
    assert.equal((gone.google as { status: string }).status, 'not_connected');
  } finally {
    removeStub();
    if (previousProvider === undefined) delete process.env.MAYBESITTER_LLM_PROVIDER;
    else process.env.MAYBESITTER_LLM_PROVIDER = previousProvider;
    if (previousLocation === undefined) delete process.env.MAYBESITTER_VERTEX_LOCATION;
    else process.env.MAYBESITTER_VERTEX_LOCATION = previousLocation;
    resetProviderForTests();
    resetGoogleRuntimeForTests();
    teardown();
  }
});

test('the export fixture pins only the daily usage counter\'s day, and pins it the same across a midnight', () => {
  const exportOn = (day: string) => ({
    exportedAt: `${day}T23:59:59.000Z`,
    collections: {
      usage: [
        { id: `account_export-${day}`, data: { calls: 1, date: day } },
        // Not a daily counter: no `<action>-<day>` id, so untouched.
        { id: 'llm-tokens', data: { calls: 3, date: day } },
      ],
      plans: [{ id: day, data: { date: day, title: `Trip ends ${day}`, ref: `plan-${day}` } }],
      stats: [{ id: 'activity', data: { lastDay: day } }],
    },
  });
  const before = stabiliseDailyCounters(exportOn('2026-09-25'));
  const after = stabiliseDailyCounters(exportOn('2026-09-26'));

  // The counter is pinned by its own day, not by "today": both sides of a
  // midnight record the same counter.
  const usageOf = (body: Record<string, unknown>) => (body.collections as { usage: unknown[] }).usage[0];
  assert.deepEqual(usageOf(before), { id: `account_export-${STABLE_DAY}`, data: { calls: 1, date: STABLE_DAY } });
  assert.deepEqual(usageOf(after), usageOf(before));

  // Everything else that happens to hold a day is recorded as the route sent it.
  const other = (body: Record<string, unknown>) => {
    const collections = body.collections as Record<string, unknown[]>;
    return { second: collections.usage[1], plans: collections.plans, stats: collections.stats, exportedAt: body.exportedAt };
  };
  const untouched = exportOn('2026-09-25');
  assert.deepEqual(other(before), {
    second: untouched.collections.usage[1],
    plans: untouched.collections.plans,
    stats: untouched.collections.stats,
    exportedAt: untouched.exportedAt,
  });
  // And the generic stabiliser no longer knows anything about days.
  assert.equal(stabilise('2026-09-25', new Map()), '2026-09-25');
  assert.equal(stabilise(`plan-${new Date().toISOString().slice(0, 10)}`, new Map()), `plan-${new Date().toISOString().slice(0, 10)}`);
});
