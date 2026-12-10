import {
  addedPageSchema,
  addedRemovedSchema,
  busyIntentSchema,
  busyRefusalSchema,
  calendarChoiceEnrolSchema,
  calendarChoiceProbeSchema,
  emailScanOverviewSchema,
  emailScanPostSchema,
  m5aCapabilitiesSchema,
  phoneSourcesSchema,
  sourceRegisteredSchema,
} from '../schemas/m5a';
import {
  aiContextImportConfirmedSchema,
  aiContextImportProposalSchema,
} from '../schemas/aiContextImport';
import { describe, expect, it } from '@jest/globals';
import { readdirSync, readFileSync } from 'fs';
import { heldChangedSchema, heldItemsSchema, m4bCapabilitiesSchema, postponeSlotsSchema, slotRefusedSchema } from '../schemas/m4b';
import { rescheduleDecisionSchema, rescheduleListSchema, rescheduleRefusedSchema } from '../schemas/reschedule';
import { join } from 'path';
import { z } from 'zod';
import type { CalendarBusyUpload } from '../endpoints/calendar';
import { commitmentListSchema, commitmentSchema, errorBodySchema, importanceOf, timeSpecSchema } from '../schemas/common';
import {
  commitmentActionResultSchema,
  commitmentDeleteResultSchema,
  invalidTransitionSchema,
  notUnhandledSchema,
  staleCommitmentSchema,
  unhandledDismissResultSchema,
  unhandledListSchema,
} from '../schemas/commitments';
import {
  captureChatRefusalSchema,
  captureChatSchema,
  captureConfirmationSchema,
  captureKindsSchema,
  captureProposalSchema,
  proposalChangedChatSchema,
} from '../schemas/capture';
import { shareProposalSchema } from '../schemas/share';
import {
  intelligenceAnalyzeSchema, intelligenceGenerateSchema, intelligenceGmailMonitorSchema,
  intelligenceGmailScanSchema, intelligenceInboxSchema, intelligenceObservationReviewSchema,
} from '../schemas/intelligence';
import { meetingPrepResponseSchema } from '../schemas/meetings';
import { nextStepDecisionResponseSchema, nextStepResponseSchema } from '../schemas/nextStep';
import { linksConsentOf, pilotIncidentResponseSchema, trustResponseSchema } from '../schemas/trust';
import { habitChangedSchema } from '../schemas/habits';
import {
  weeklyBlockChangedSchema,
  weeklyBlockDeletedSchema,
  weeklyBlockListSchema,
  weeklyBlockOccurrencesSchema,
} from '../schemas/weeklyBlocks';
import {
  goalConfirmResponseSchema,
  goalExecutionResponseSchema,
  goalGraphResponseSchema,
  goalUnlinkResponseSchema,
} from '../schemas/goals';
import { alphaFeedbackSchema, feedbackHistorySchema, feedbackRevokeSchema } from '../schemas/feedback';
import { activityPageSchema, weeklySummarySchema } from '../schemas/activity';
import { analyticsAckSchema } from '../schemas/analytics';
import {
  aiConsentUpdatedSchema,
  consentsViewSchema,
  personalizationConsentUpdatedSchema,
  recommendationConsentUpdatedSchema,
} from '../schemas/consents';
import {
  profileConfirmedSchema,
  profileProposalSchema,
  memoryCreatedSchema,
  memoryDeletedSchema,
  memoryListSchema,
  memorySuggestionDismissedSchema,
  memorySuggestionKeptSchema,
  profileResponseSchema,
  routineSavedSchema,
} from '../schemas/profile';
import { backgroundActivityHistorySchema, backgroundActivitySchema } from '../schemas/backgroundActivity';
import { footballSettingsResponseSchema, heldFixtureDecidedSchema } from '../schemas/football';
import {
  planCauseResponseSchema,
  planEditRejectedSchema,
  planProposalRejectedSchema,
  planOpenedSchema,
  planResponseSchema,
  planSettingsResponseSchema,
  weekAcceptResponseSchema,
  weekConflictSchema,
  weekEmptyDaySchema,
  savedWeekResponseSchema,
  weekResponseSchema,
} from '../schemas/plan';
import {
  calendarBusyDeletedSchema,
  manualCalendarDeletedSchema,
  manualCalendarListSchema,
  manualCalendarStoredSchema,
  calendarBusyStoredSchema,
  serverBusyResponseSchema,
  calendarSettingsResponseSchema,
  deviceCalendarLinkConflictSchema,
  deviceCalendarLinkRemovedSchema,
  deviceCalendarLinkResponseSchema,
} from '../schemas/calendar';
import { reminderSettingsResponseSchema, hardReceiptsResponseSchema } from '../schemas/reminders';
import { readinessResponseSchema, readinessSavedSchema } from '../schemas/readiness';
import { m5bCapabilitiesSchema, memorySummaryResponseSchema } from '../schemas/m5b';
import { commitmentSearchSchema, m6CapabilitiesSchema, m6bCapabilitiesSchema, memoryTranslationSchema } from '../schemas/m6';
import { featureCapabilitiesSchema } from '../schemas/features';
import { watcherChangedSchema, watcherListSchema, watcherProposalDecidedSchema, watcherProposalListSchema } from '../schemas/watchers';
import {
  financialConnectionSchema,
  financialContextResponseSchema,
  financialManualResponseSchema,
  financialManualSavedSchema,
} from '../schemas/financial';
import { deviceForgottenSchema, deviceRegisteredSchema } from '../schemas/devices';
import { accountExportSchema } from '../schemas/accountExport';
import {
  goalPlanApproveResponseSchema,
  goalPlanBatchTimesResponseSchema,
  goalPlanConfirmResponseSchema,
  goalPlanResponseSchema,
  goalPlanTimesResponseSchema,
  goalPlanTimesSchema,
  goalPlanViewSchema,
  laterWeekTimesResponseSchema,
  statementAcceptResponseSchema,
  statementPreviewResponseSchema,
  upcomingPlansResponseSchema,
} from '../schemas/goalPlan';
import { CAPTURE_CONFIRM_CONFLICT_REASONS, GOAL_PLAN_REASONS } from '../errors';
import {
  icsDeadlineDecidedSchema,
  icsFeedCreatedSchema,
  icsFeedDeletedSchema,
  icsFeedListSchema,
  icsItemChangedSchema,
  icsFeedRefreshedSchema,
  icsFeedRefusalSchema,
  icsFeedUpdatedSchema,
} from '../schemas/icsFeeds';
import {
  googleCalendarBlocksSchema,
  googleCalendarSyncedSchema,
  googleConnectStartedSchema,
  googleDisconnectedSchema,
  googlePickerTicketSchema,
  googleRefusalSchema,
  googleStatusResponseSchema,
} from '../schemas/google';

/**
 * The drift detector.
 *
 * Fixtures in `../__fixtures__/` come from the backend route handlers, either
 * through `tests/mobile/exportMobileApiFixtures.test.ts` or an authenticated
 * local emulator response. Their parsed shapes are checked before a screen
 * consumes them.
 *
 * The last case is the one that makes the rest hold: every fixture must be
 * claimed by a schema. A new endpoint whose fixture nobody parses would
 * otherwise sit there looking like coverage.
 */

const FIXTURES = join(__dirname, '..', '__fixtures__');

/** M5a's refusals the app reads by code: `edited` on a removal, a 404 where a route answers for nothing. */
const m5aEditedSchema = z.object({ success: z.literal(false), error: z.literal('edited') }).strict();
const m5aNotFoundSchema = z.object({ success: z.literal(false), error: z.literal('not_found') }).strict();

/** A plan route's refusal (M3a): one of the reasons the client keeps (`GoalPlanRefusedError`). */
const goalPlanRefusalSchema = z.object({
  success: z.literal(false),
  reason: z.enum(GOAL_PLAN_REASONS),
}).passthrough();

/** The capture confirm's own 409 refusals (M3b, R2-010): the reasons `CaptureConfirmRefusedError` keeps. */
const captureConfirmConflictSchema = z.object({
  success: z.literal(false),
  reason: z.enum(CAPTURE_CONFIRM_CONFLICT_REASONS as unknown as [string, ...string[]]),
}).passthrough();

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
}

/** `POST /api/mobile/recommendations/next-step/small-step` (launch 2026-12-10). */
const smallStepAnswerSchema = z.object({
  success: z.literal(true),
  smallStep: z.object({ id: z.string(), title: z.string(), minutes: z.number().optional() }).nullable(),
  reason: z.enum(['already_small', 'not_eligible', 'unavailable', 'smallest', 'no_more']).nullable(),
});

const CASES: [string, z.ZodType][] = [
  // The one plan path (M3a), generated from the real handlers by Task B.
  // Free times on a capture (M4a R002), and the answer when one stopped being free.
  ['capture.freeSlots', captureProposalSchema],
  ['capture.notFree', captureProposalSchema],
  ['goalPlan.generatedTemplate', goalPlanResponseSchema],
  ['goalPlan.edited', goalPlanResponseSchema],
  ['goalPlan.approved', goalPlanApproveResponseSchema],
  ['goalPlan.timeRemoved', goalPlanTimesResponseSchema],
  ['goalPlan.laterTimes', laterWeekTimesResponseSchema],
  ['goalPlan.confirmed', goalPlanConfirmResponseSchema],
  ['goalPlan.read', goalPlanViewSchema],
  ['goalPlan.upcoming', upcomingPlansResponseSchema],
  ['goalPlan.statementPreview', statementPreviewResponseSchema],
  ['goalPlan.statementAccepted', statementAcceptResponseSchema],
  ['goalPlan.intelligenceRoute', intelligenceAnalyzeSchema],
  // «غيّر كل الأوقات» (M4a R005): the new times with the steps that found no
  // room, and the batch's three refusals; `times_changed` carries times.
  ['goalPlan.batchTimes', goalPlanBatchTimesResponseSchema],
  ['goalPlan.batchChanged', goalPlanRefusalSchema.extend({ times: goalPlanTimesSchema })],
  ['goalPlan.batchConsumed', goalPlanRefusalSchema],
  ['goalPlan.batchInvalidPreference', goalPlanRefusalSchema],
  ['goalPlan.refusedExistingDraft', goalPlanRefusalSchema],
  ['goalPlan.refusedInvalidEdit', goalPlanRefusalSchema],
  ['goalPlan.refusedStatementEvent', goalPlanRefusalSchema],
  ['goalPlan.refusedStatementTooLong', goalPlanRefusalSchema],
  ['goalPlan.regenerateModelUnavailable', goalPlanRefusalSchema],
  ['goalPlan.regeneratedTemplate', goalPlanResponseSchema],
  ['capture.proposal', captureProposalSchema],
  // Both are the same shape: the clarify endpoint answers with the whole
  // updated proposal, not an acknowledgement (#165).
  ['capture.needsClarification', captureProposalSchema],
  ['capture.clarified', captureProposalSchema],
  // The owner's «سجّل موعد دكتور يوم الأحد» (L4): a guessed day on an item
  // still waiting on its hour, then the same item answered.
  ['capture.guessedWeekday', captureProposalSchema],
  ['capture.guessedWeekdayClarified', captureProposalSchema],
  // «… اليوم المسا …» (UAT round 6, D2): an hour we picked for a part of the
  // day, marked `timeEstimated`.
  ['capture.guessedHour', captureProposalSchema],
  // «قبل آخر الشهر» (FX3): a settled item with a day and no hour, and its
  // confirmation as an all-day deadline.
  ['capture.appointmentNoTimeClarified', captureProposalSchema],
  ['capture.appointmentNoTimeConfirmation', captureConfirmationSchema],
  // M3b (contract v8): the probe, a chat answer with a habit, a goal and a timed
  // thought, a confirm with the three persisted families, and every refusal.
  ['capture.kinds', captureKindsSchema],
  ['capture.chatKinds', captureChatSchema],
  ['capture.kindsConfirmation', captureConfirmationSchema],
  ['capture.confirmTooManyWrites', captureConfirmationSchema],
  ['capture.confirmHabitInvalid', captureConfirmationSchema],
  ['capture.confirmGoalInvalid', captureConfirmationSchema],
  ['capture.confirmSeedInvalid', captureConfirmationSchema],
  ['capture.confirmKindsUnavailable', captureConfirmConflictSchema],
  ['capture.confirmGoalsUnavailable', captureConfirmConflictSchema],
  ['capture.confirmKeyReused', captureConfirmConflictSchema],
  ['account.captureKindsExport', accountExportSchema],
  ['capture.allDayDeadline', captureProposalSchema],
  ['capture.allDayDeadlineConfirmation', captureConfirmationSchema],
  // «كل سبت من 10 لـ 4» (FIX-R8-CAPTURE): the optional weekly hint.
  ['capture.weeklyRange', captureProposalSchema],
  ['capture.weeklyRangeConfirmation', captureConfirmationSchema],
  // Weekly fixed blocks («ثابت أسبوعي»): the capture confirm that creates one,
  // and the /weekly-blocks routes.
  ['capture.weeklyBlockConfirmation', captureConfirmationSchema],
  ['weeklyBlocks.created', weeklyBlockChangedSchema],
  ['weeklyBlocks.list', weeklyBlockListSchema],
  ['weeklyBlocks.occurrences', weeklyBlockOccurrencesSchema],
  ['weeklyBlocks.paused', weeklyBlockChangedSchema],
  ['weeklyBlocks.overnightRefused', errorBodySchema],
  ['weeklyBlocks.deleted', weeklyBlockDeletedSchema],
  // The same schema again, over a proposal the model answered (#338). Without
  // it every recorded proposal says `rule-based` and the engine enum has
  // nothing to be wrong about.
  ['capture.geminiProposal', captureProposalSchema],
  // «حضّرني» (CL5a): the rules-only answer, the one a model gave, and the
  // refusal for a meeting that is about to start.
  ['meetings.prepared', meetingPrepResponseSchema],
  ['meetings.preparedGemini', meetingPrepResponseSchema],
  ['meetings.preparedNoReminder', meetingPrepResponseSchema],
  ['meetings.tooSoon', errorBodySchema],
  // The share proposal is the capture proposal plus an envelope, and it is
  // parsed with its own schema rather than with `captureProposalSchema`, so
  // that a missing `share` block fails here instead of being ignored (#183).
  ['capture.shareProposal', shareProposalSchema],
  ['capture.confirmation', captureConfirmationSchema],
  ['capture.confirmationFailed', captureConfirmationSchema],
  // The capture chat «احكيها» (owner decision 2026-09-30): a first message
  // on the model, a follow-up that changes the list, the rules' answer when no
  // model is available, and the two refusals the flow acts on.
  ['capture.chatProposal', captureChatSchema],
  ['capture.chatUpdated', captureChatSchema],
  ['capture.chatConflict', captureChatSchema],
  // The goal link kept at confirm (audit 2026-10-03 #6).
  ['capture.chatGoalLinkConfirmation', captureConfirmationSchema],
  ['capture.chatRules', captureChatSchema],
  // CA3.10: the rules' answer once the day's model allowance is spent.
  ['capture.chatDailyLimit', captureChatSchema],
  ['capture.chatQuestion', captureChatSchema],
  ['capture.chatFollowUp', captureChatSchema],
  ['capture.chatUnderstoodMany', captureChatSchema],
  ['capture.chatConsideration', captureChatSchema],
  ['capture.chatGoalStatement', captureChatSchema],
  ['capture.chatRange', captureChatSchema],
  // M2b: structured edits, a dictation correction, and the 409 an edit gets.
  ['capture.chatEditKind', captureChatSchema],
  ['capture.chatEditTime', captureChatSchema],
  ['capture.chatEditWords', captureChatSchema],
  ['capture.chatCorrection', captureChatSchema],
  ['capture.chatEditStale', proposalChangedChatSchema],
  // Contract v5: a protected point a later message removed, and bringing it back.
  ['capture.chatRemovedLocked', captureChatSchema],
  ['capture.chatEditRestore', captureChatSchema],
  ['capture.chatNotFound', captureChatRefusalSchema],
  ['capture.chatTooLong', captureChatRefusalSchema],
  ['commitments.today', commitmentListSchema],
  ['commitments.todayWithDropped', commitmentListSchema],
  ['commitments.upcoming', commitmentListSchema],
  ['commitments.one', commitmentSchema],
  ['commitments.patched', commitmentSchema],
  ['commitments.placeReminder', commitmentSchema],
  ['commitments.action', commitmentActionResultSchema],
  ['commitments.deleted', commitmentDeleteResultSchema],
  ['commitments.notFound', errorBodySchema],
  ['commitments.stale', staleCommitmentSchema],
  ['commitments.invalidTransition', invalidTransitionSchema],
  // «ما اتصرّفت فيها» (lane E2): the list, «لا تسألني عنها», its replay, and the refusal.
  ['commitments.unhandled', unhandledListSchema],
  ['commitments.unhandledDismissed', unhandledDismissResultSchema],
  ['commitments.unhandledReplayed', unhandledDismissResultSchema],
  ['commitments.unhandledNotHere', notUnhandledSchema],
  // "Export my data" (#174 step 7): the envelope the share sheet is handed.
  ['account.export', accountExportSchema],
  // «رجّع حسابي» (QA v3): the revoked screen's way back answers the trust shape.
  ['account.resumed', trustResponseSchema],
  // Health → energy: the POST the energy screen sends from HealthKit, and the
  // read after it, whose source is now the device's summary.
  ['readiness.healthSaved', readinessSavedSchema],
  ['readiness.fromHealth', readinessResponseSchema],
  ['consents.unanswered', consentsViewSchema],
  ['consents.answered', consentsViewSchema],
  ['consents.aiRecorded', aiConsentUpdatedSchema],
  ['consents.recommendationsRecorded', recommendationConsentUpdatedSchema],
  ['consents.unsupportedVersion', errorBodySchema],
  ['consents.onboardingRecorded', z.object({ success: z.literal(true), onboardingCompleted: z.literal(true) })],
  ['profile.empty', profileResponseSchema],
  ['profile.one', profileResponseSchema],
  ['profile.saved', routineSavedSchema],
  ['profile.described', profileProposalSchema],
  ['profile.describeConfirmed', profileConfirmedSchema],
  ['profile.describeExpired', errorBodySchema],
  ['profile.imported', aiContextImportProposalSchema],
  ['profile.importConfirmed', aiContextImportConfirmedSchema],
  ['profile.importTooLong', errorBodySchema],
  ['profile.importExpired', errorBodySchema],
  ['memory.list', memoryListSchema],
  ['memory.created', memoryCreatedSchema],
  ['memory.patched', memoryCreatedSchema],
  ['memory.deleted', memoryDeletedSchema],
  ['memory.deletedAll', memoryDeletedSchema],
  ['memory.notFound', errorBodySchema],
  ['consents.personalizationRecorded', personalizationConsentUpdatedSchema],
  ['memory.withSuggestion', memoryListSchema],
  ['memory.suggestionKept', memorySuggestionKeptSchema],
  ['memory.suggestionDismissed', memorySuggestionDismissedSchema],
  ['memory.suggestionStale', errorBodySchema],
  ['memory.withDeferSuggestion', memoryListSchema],
  ['memory.deferSuggestionKept', memorySuggestionKeptSchema],
  // R3 (#533): the plan-open habit, suggested and kept.
  ['memory.withPlanTimeSuggestion', memoryListSchema],
  ['memory.planTimeSuggestionKept', memorySuggestionKeptSchema],
  ['nextStep.recommendation', nextStepResponseSchema],
  ['nextStep.quietHours', nextStepResponseSchema],
  // The small step (launch 2026-12-10): on the card, and the answer to asking.
  ['nextStep.withSmallStep', nextStepResponseSchema],
  ['nextStep.smallStep', smallStepAnswerSchema],
  ['nextStep.smallStep.unavailable', smallStepAnswerSchema],
  ['nextStep.decision', nextStepDecisionResponseSchema],
  ['trust.state', trustResponseSchema],
  ['trust.updated', trustResponseSchema],
  ['backgroundActivity.history', backgroundActivityHistorySchema],
  // Closure CL7: a followed club whose last fetch failed says "retrying".
  ['backgroundActivity.footballRetrying', backgroundActivitySchema],
  ['pilot.incident', pilotIncidentResponseSchema],
  ['feedback.history', feedbackHistorySchema],
  ['feedback.revoked', feedbackRevokeSchema],
  ['alphaFeedback.flag', alphaFeedbackSchema],
  ['analytics.ack', analyticsAckSchema],
  ['consents.view', consentsViewSchema],
  // The daily plan (#194). GET, the accept/dismiss/edit action and regenerate
  // all answer the same `{ success, plan }` envelope, at three points in the
  // plan's life; the refusals differ, so they do not share a schema.
  ['plan.today', planResponseSchema],
  ['plan.accepted', planResponseSchema],
  ['plan.regenerated', planResponseSchema],
  // The one plan fixture that actually carries a protection (#522). Every
  // other one answers `protections: []`, so without this the five-field
  // protection schema is never parsed against anything a handler produced.
  ['plan.protected', planResponseSchema],
  ['plan.withProposal', planResponseSchema],
  // M5b-2a (R2): the kept focus window by record and window, and the changed notice.
  ['plan.memoryBasis', planResponseSchema],
  ['plan.memoryBasisChanged', planResponseSchema],
  ['plan.built', planResponseSchema],
  ['plan.refreshedWithFixed', planResponseSchema],
  ['plan.cause', planCauseResponseSchema],
  // "The plan was put on screen" (#533): the acknowledgement carries nothing
  // back; the append to the plan ledger is the point of the call.
  ['plan.opened', planOpenedSchema],
  ['plan.notFound', errorBodySchema],
  ['plan.editRejected', planEditRejectedSchema],
  // The refusals of an offer (#611): no `itemId`, so the edit schema above
  // cannot read them. Recorded from the real handler in both states it
  // refuses — nothing pending, and an offer whose base generation moved on.
  ['plan.proposal.none', planProposalRejectedSchema],
  ['plan.proposal.stale', planProposalRejectedSchema],
  ['plan.settingsDefault', planSettingsResponseSchema],
  ['plan.settingsSaved', planSettingsResponseSchema],
  // Weekly planning mode (CL5b): the week, a day saved from it, and the 409.
  ['plan.week', weekResponseSchema],
  ['plan.weekAccepted', weekAcceptResponseSchema],
  ['plan.weekAlreadyPlanned', weekConflictSchema],
  ['plan.weekChanged', weekConflictSchema],
  ['plan.weekEmptyDay', weekEmptyDaySchema],
  ['plan.weekSaved', savedWeekResponseSchema],
  // The device calendar (UC-3.1, #185). `commitments.one` above is a commitment
  // with no link and `commitments.oneLinked` the same read once one exists, so
  // both halves of the nullable field are parsed from a real response.
  ['commitments.oneLinked', commitmentSchema],
  ['calendar.settingsDefault', calendarSettingsResponseSchema],
  ['calendar.settingsSaved', calendarSettingsResponseSchema],
  ['calendar.linkStored', deviceCalendarLinkResponseSchema],
  ['calendar.linkConflict', deviceCalendarLinkConflictSchema],
  ['calendar.linkRemoved', deviceCalendarLinkRemovedSchema],
  // Busy time (UC-3.2, #186). What is worth reading in these two fixtures is
  // what is *not* in them: a count and a window, and not one interval. The app
  // already knows what it sent, and an echo would be the only place in this
  // feature where busy times travelled back over the network.
  ['calendar.busyStored', calendarBusyStoredSchema],
  // The server's busy read, which is also the free-time probe (M4a): its 200,
  // and the 404 that keeps the Plan tab as it was.
  ['calendar.busyRead', serverBusyResponseSchema],
  ['calendar.busyUnavailable', z.object({ success: z.literal(false), reason: z.literal('feature_unavailable') })],
  ['calendar.busyDeleted', calendarBusyDeletedSchema],
  // Lecture times added by hand (review of QA wave B8): the list Settings →
  // Calendar draws and the removal it sends.
  ['calendar.manualStored', manualCalendarStoredSchema],
  ['calendar.manualList', manualCalendarListSchema],
  ['calendar.manualDeleted', manualCalendarDeletedSchema],
  ['errors.unauthorized', errorBodySchema],
  ['activity.list', activityPageSchema],
  ['activity.summary', weeklySummarySchema],
  // An accepted plan read back through the history: the plan ledger (#194)
  // merged into the activity route, with the day it was for and a live cursor.
  ['activity.planAccepted', activityPageSchema],
  // An accepted change to a plan (#587), read back the same way: the ledger's
  // decision entry, shown once although the acceptance wrote two rows.
  ['activity.planProposalAccepted', activityPageSchema],
  // Gentle reminders (#196). The quiet hours on this response come from the
  // routine profile, which is the one place they are stored — so a change that
  // moved them somewhere else would rewrite this fixture and fail here.
  ['reminders.settingsDefault', reminderSettingsResponseSchema],
  ['reminders.settingsSaved', reminderSettingsResponseSchema],
  ['reminders.receiptsRecorded', hardReceiptsResponseSchema],
  // The financial context (#financial-v1). The context fixture is recorded
  // connected, corrected and overdrawn on purpose: an empty state is all
  // nulls, which every schema here accepts and none of them proves.
  ['financial.context', financialContextResponseSchema],
  ['financial.manual', financialManualResponseSchema],
  ['financial.manualSaved', financialManualSavedSchema],
  ['financial.connected', financialConnectionSchema],
  ['financial.connectionOff', financialConnectionSchema],
  ['habit.created', habitChangedSchema],
  ['goal.generated', goalGraphResponseSchema],
  ['goal.geminiGenerated', goalGraphResponseSchema],
  ['goal.execution', goalExecutionResponseSchema],
  ['goal.confirmed', goalConfirmResponseSchema],
  ['goal.regenerated', goalGraphResponseSchema],
  ['goal.unlinked', goalUnlinkResponseSchema],
  // Both states the energy screen meets, from the route (#readiness): a new
  // account's `freshness: 'missing'` and the snapshot's string `version`
  // were what the old hand-written fixture got wrong.
  ['readiness.current', readinessResponseSchema],
  // M5b-1: the probe, the paragraph, and the optional fields on plan / readiness / next step.
  ['capabilities.m5b', m5bCapabilitiesSchema],
  ['memory.summary', memorySummaryResponseSchema],
  // Staging 2026-11-20: the minute cap answers with its reason.
  ['memory.summary.busy', memorySummaryResponseSchema],
  ['plan.m5b', planResponseSchema],
  ['readiness.m5b', readinessResponseSchema],
  ['next-step.m5b', nextStepResponseSchema],
  // M6a-1: the probe and the commitment search.
  ['capabilities.m6', m6CapabilitiesSchema],
  ['commitments.search', commitmentSearchSchema],
  // M6a-2: its own capability probe, and the translation proposal both ways.
  ['capabilities.m6b', m6bCapabilitiesSchema],
  ['memory.translation.ready', memoryTranslationSchema],
  ['memory.translation.unavailable', memoryTranslationSchema],
  ['readiness.missing', readinessResponseSchema],
  ['readiness.saved', readinessSavedSchema],
  // "تابعلي" (#525). `label: null` is what the route sends for a watcher
  // nobody named; the schema refused it and every create looked failed.
  ['watchers.created', watcherChangedSchema],
  ['watchers.paused', watcherChangedSchema],
  ['watchers.resumed', watcherChangedSchema],
  ['watchers.list', watcherListSchema],
  // QA CA6.1: a watcher's «اقترح التزام», listed and decided.
  ['watchers.proposals', watcherProposalListSchema],
  ['watchers.proposal.accepted', watcherProposalDecidedSchema],
  ['watchers.proposal.dismissed', watcherProposalDecidedSchema],
  // Closure CL7: football as a watcher source, gated on the server's key.
  ['watchers.football.created', watcherChangedSchema],
  ['football.settings', footballSettingsResponseSchema],
  ['football.settings.configured', footballSettingsResponseSchema],
  // M4b, generated from the real handlers by Task B (WIRE-M4b).
  ['capabilities.m4b', m4bCapabilitiesSchema],
  // M5a, generated from the real handlers by Task B (PLAN-M5a §Wire).
  ['capabilities.m5a.on', m5aCapabilitiesSchema],
  ['capabilities.m5a.off', m5aCapabilitiesSchema],
  // Core and add-on features: the gate off, enforcing, and the answer to a switch.
  ['capabilities.features.off', featureCapabilitiesSchema],
  ['capabilities.features.enforce', featureCapabilitiesSchema],
  ['capabilities.features.switched', featureCapabilitiesSchema],
  // The first-month trial, running and ended (owner decision, 2026-12-09).
  ['capabilities.features.trial', featureCapabilitiesSchema],
  ['capabilities.features.trialEnded', featureCapabilitiesSchema],
  ['purchases.localStore.synced', featureCapabilitiesSchema],
  ['calendar.choice.post.active', calendarChoiceEnrolSchema],
  ['calendar.choice.post.purging', calendarChoiceEnrolSchema],
  ['calendar.choice.enrolled', calendarChoiceProbeSchema],
  ['calendar.choice.revoked', calendarChoiceProbeSchema],
  ['calendar.choice.null', calendarChoiceProbeSchema],
  ['calendar.register.ok', sourceRegisteredSchema],
  ['calendar.register.too-many-phones', busyRefusalSchema],
  ['calendar.register.source-revoked', busyRefusalSchema],
  ['calendar.register.revoke', calendarBusyDeletedSchema],
  ['calendar.intent.ok', busyIntentSchema],
  ['calendar.intent.clear', busyIntentSchema],
  ['calendar.intent.selection-stale', busyRefusalSchema],
  ['calendar.upload.continuation', calendarBusyStoredSchema],
  ['calendar.clear.continuation', calendarBusyDeletedSchema],
  ['calendar.sources.registered', phoneSourcesSchema],
  ['calendar.sources.uploading', phoneSourcesSchema],
  ['calendar.sources.active', phoneSourcesSchema],
  ['calendar.sources.clearing', phoneSourcesSchema],
  ['calendar.sources.retiring', phoneSourcesSchema],
  ['intelligence.scan.running', emailScanOverviewSchema],
  ['intelligence.scan.complete', emailScanOverviewSchema],
  ['intelligence.scan.queued', emailScanOverviewSchema],
  ['intelligence.scan.daily-held', emailScanOverviewSchema],
  ['intelligence.scan.failed.reconnect_needed', emailScanOverviewSchema],
  ['intelligence.scan.failed.source_unavailable', emailScanOverviewSchema],
  ['intelligence.scan.failed.analysis_unavailable', emailScanOverviewSchema],
  ['intelligence.scan.failed.monitoring_off', emailScanOverviewSchema],
  ['intelligence.scan.failed.daily_limit', emailScanOverviewSchema],
  ['intelligence.scan.post.new', emailScanPostSchema],
  ['intelligence.scan.post.resume', emailScanPostSchema],
  ['intelligence.scan.post.stale-resume', emailScanPostSchema],
  ['intelligence.gmailScanUnavailable', m5aNotFoundSchema],
  ['intelligence.added', addedPageSchema],
  ['intelligence.added.items-page-one', addedPageSchema],
  ['intelligence.added.items-page-two', addedPageSchema],
  ['intelligence.added.delete-ok', addedRemovedSchema],
  ['intelligence.added.delete-edited', m5aEditedSchema],
  ['intelligence.addedMissing', m5aNotFoundSchema],
  ['intelligence.monitor.get', intelligenceGmailMonitorSchema],
  ['intelligence.monitor.post', intelligenceGmailMonitorSchema],
  ['intelligence.monitor.wait.daily', intelligenceGmailMonitorSchema],
  ['intelligence.monitor.wait.rate', intelligenceGmailMonitorSchema],
  ['commitment.added-from', commitmentSchema.extend({ addedFrom: commitmentSchema.shape.addedFrom.unwrap() })],
  ['football.held', footballSettingsResponseSchema],
  ['football.fixture.clash-unknown', footballSettingsResponseSchema],
  ['football.held.add', heldFixtureDecidedSchema],
  ['football.held.dismiss', heldFixtureDecidedSchema],
  ['football.held.changed', heldChangedSchema],
  ['held-items', heldItemsSchema],
  ['calendar.ics.held', icsFeedListSchema],
  ['calendar.ics.item-changed', icsItemChangedSchema],
  // A chat answer whose proposal carries the evening impact (the line before «حاضر؟»).
  ['capture.impact.evening', captureChatSchema],
  ['capture.impact.prep', captureProposalSchema],
  ['capture.impact.noslot', captureProposalSchema],
  ['postpone-slots', postponeSlotsSchema],
  // Missed work's new plan (lane E4).
  ['reschedule', rescheduleListSchema],
  ['reschedule.accepted', rescheduleListSchema],
  ['reschedule.empty', rescheduleListSchema],
  ['reschedule.decision.accept', rescheduleDecisionSchema],
  ['reschedule.decision.dismiss', rescheduleDecisionSchema],
  ['reschedule.decision.undo', rescheduleDecisionSchema],
  ['reschedule.stale', rescheduleRefusedSchema],
  ['reschedule.undo-unavailable', rescheduleRefusedSchema],
  ['postpone-slots.incomplete', postponeSlotsSchema],
  ['commitment.postpone.slot-taken', slotRefusedSchema],
  ['commitment.postpone.slot-unverified', slotRefusedSchema],
  ['commitment.postpone.slot-stale', slotRefusedSchema],
  ['watchers.create.deferred', watcherChangedSchema],
  ['devices.registered', deviceRegisteredSchema],
  ['devices.forgotten', deviceForgottenSchema],
  // Subscribed calendar feeds (UC-3.4, #188). The schemas are strict: a
  // response that ever carried the feed URL, its host or a host hash would
  // fail here, in CI, before a phone could cache it.
  ['icsFeeds.created', icsFeedCreatedSchema],
  ['icsFeeds.list', icsFeedListSchema],
  ['icsFeeds.updated', icsFeedUpdatedSchema],
  ['icsFeeds.refreshed', icsFeedRefreshedSchema],
  ['icsFeeds.deadlineAccepted', icsDeadlineDecidedSchema],
  ['icsFeeds.deleted', icsFeedDeletedSchema],
  ['icsFeeds.invalidUrl', icsFeedRefusalSchema],
  ['icsFeeds.refreshTooSoon', icsFeedRefusalSchema],
  // A server with ICS_FEEDS_ENABLED unset (every deploy until 2026-09-29).
  ['icsFeeds.disabled', icsFeedRefusalSchema],
  // The Google connection (CL6a), recorded from the routes against a fake
  // Google. `google.notConfigured` is what every build gets until the owner
  // adds the OAuth client; the Gmail scan and the Drive import are the share
  // proposal, read by the same review screen.
  ['google.notConfigured', googleStatusResponseSchema],
  ['google.notConnected', googleStatusResponseSchema],
  ['google.connected', googleStatusResponseSchema],
  ['google.status', googleStatusResponseSchema],
  ['google.needsReauth', googleStatusResponseSchema],
  ['google.connectStarted', googleConnectStartedSchema],
  ['google.disconnected', googleDisconnectedSchema],
  ['google.calendarSynced', googleCalendarSyncedSchema],
  ['google.calendarBlocks', googleCalendarBlocksSchema],
  ['google.drivePicker', googlePickerTicketSchema],
  ['google.gmailScan', shareProposalSchema],
  ['google.gmailScanNotRead', shareProposalSchema],
  ['intelligence.analyzed', intelligenceAnalyzeSchema],
  ['intelligence.generated', intelligenceGenerateSchema],
  ['intelligence.gmailMonitor', intelligenceGmailMonitorSchema],
  ['intelligence.gmailMonitorSet', intelligenceGmailMonitorSchema],
  ['intelligence.gmailScanComplete', intelligenceGmailScanSchema],
  ['intelligence.inbox', intelligenceInboxSchema],
  ['intelligence.observationReviewed', intelligenceObservationReviewSchema],
  // M5b-2a (R1): behaviour outcomes with their parsed signal and title.
  ['intelligence.outcomes', intelligenceInboxSchema],
  // M5b-2b-2 (R2): re-add markers with their live projection.
  ['intelligence.readd', intelligenceInboxSchema],
  ['google.gmailScanPartial', shareProposalSchema],
  ['google.gmailScanPartialEmpty', shareProposalSchema],
  ['google.gmailScanBudget', shareProposalSchema],
  ['google.gmailScanBudgetEmpty', shareProposalSchema],
  ['google.driveImport', shareProposalSchema],
  ['google.refusedNotConfigured', googleRefusalSchema],
  ['google.refusedDenied', googleRefusalSchema],
  ['google.refusedReauth', googleRefusalSchema],
];

/**
 * The upload body, checked against the route's own allowlist (UC-3.2, #186).
 *
 * The response fixtures above prove what comes back. This proves what goes:
 * `parseBusyUpload` on the server refuses a block with a fifth key, so the
 * client's type having exactly four is not a style choice, it is the request
 * succeeding. Asserted as a key set rather than as "no title", because a test
 * for the field somebody remembered passes for the one they did not.
 */
describe('what the busy upload is allowed to carry', () => {
  it('has four keys per block, and five on the envelope', () => {
    const body: CalendarBusyUpload = {
      sourceId: 'device:w1',
      platform: 'ios',
      windowStart: '2026-08-09T00:00:00.000Z',
      windowEnd: '2026-09-06T00:00:00.000Z',
      blocks: [{ blockId: 'a'.repeat(64), startAt: '2026-08-10T07:00:00.000Z', endAt: '2026-08-10T09:00:00.000Z', allDay: false }],
    };
    expect(Object.keys(body).sort()).toEqual(['blocks', 'platform', 'sourceId', 'windowEnd', 'windowStart']);
    expect(Object.keys(body.blocks[0]!).sort()).toEqual(['allDay', 'blockId', 'endAt', 'startAt']);
  });
});

describe('every response the client parses', () => {
  it.each(CASES)('%s matches its schema', (name, schema) => {
    const result = schema.safeParse(fixture(name));
    expect(result.success ? [] : result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`)).toEqual([]);
  });

  it('has a schema for every fixture on disk', () => {
    const onDisk = readdirSync(FIXTURES)
      .filter(name => name.endsWith('.json'))
      .map(name => name.replace(/\.json$/, ''))
      .sort();
    expect(onDisk).toEqual(CASES.map(([name]) => name).sort());
  });
});

describe('a protected block, as the plan screen reads it (#522)', () => {
  it('carries the block the protect action names, and the bound it was given', () => {
    const plan = planResponseSchema.parse(fixture('plan.protected')).plan;
    expect(plan.protections).toHaveLength(1);
    const protection = plan.protections[0]!;
    expect(protection.ownership).toBe('protected_flexible');
    expect(protection.maxShiftMinutes).toBe(30);
    expect(protection.preferredInterval).not.toBeNull();

    // The row and the protection name the same block. This is what makes the
    // mutation reachable: a screen protects the row it is looking at, and
    // without `blockId` on the row it would have nothing to send.
    const row = plan.scheduled.find(item => item.itemId === protection.itemId);
    expect(row?.blockId).toBe(protection.blockId);
  });

  it('gives every ordinary row a blockId too, so a first protection can be made', () => {
    const plan = planResponseSchema.parse(fixture('plan.today')).plan;
    expect(plan.protections).toEqual([]);
    expect(plan.scheduled.length).toBeGreaterThan(0);
    for (const row of plan.scheduled) expect(typeof row.blockId).toBe('string');
  });
});

describe('what the schemas assert about the shape', () => {
  /**
   * Absent and null are different answers (UC-3.1, #185).
   *
   * `commitments.one` has no link and says `deviceCalendarLink: null` — the
   * server looked and there is none. A 409 conflict body carries a commitment
   * and *no* such key, because a refusal is not a source of sync state. Reading
   * the second as the first is how a refused write becomes a duplicate event,
   * so the fixtures are asserted to differ rather than both merely parsing.
   */
  it('tells "there is no link" from "this response did not say"', () => {
    const unlinked = commitmentSchema.parse(fixture('commitments.one'));
    expect(unlinked.deviceCalendarLink).toBeNull();

    const linked = commitmentSchema.parse(fixture('commitments.oneLinked'));
    expect(linked.deviceCalendarLink?.state).toBe('linked');
    expect(linked.deviceCalendarLink?.writerId).toBe('writer-phone');

    const refused = staleCommitmentSchema.parse(fixture('commitments.stale'));
    expect('deviceCalendarLink' in refused.current).toBe(false);
  });

  /**
   * The calendar mapper decides between an all-day entry, a range and a short
   * block by reading these two. A backend that stopped sending one must fail
   * here rather than have the mapper read the absence as "no end, not all-day"
   * and write a thirty-minute block over somebody's day off.
   */
  it('requires an end and an all-day flag on every time spec', () => {
    const commitment = fixture('commitments.one') as { timeSpec: Record<string, unknown> };
    expect(commitment.timeSpec.endAt).toBeNull();
    expect(commitment.timeSpec.allDay).toBe(false);

    for (const field of ['endAt', 'allDay']) {
      const { [field]: _removed, ...rest } = commitment.timeSpec;
      const without = { ...commitment, timeSpec: rest };
      expect(`${field}:${commitmentSchema.safeParse(without).success}`).toBe(`${field}:false`);
    }
  });

  it('reads a confirmation failure from the body as well as the status', () => {
    const failed = captureConfirmationSchema.parse(fixture('capture.confirmationFailed'));
    // Before #252 this exact body came back with HTTP 200 and `success` was
    // the only signal — and the client did not read it. Both are checked now.
    expect(failed.success).toBe(false);
    expect(failed.failureCode).toBe('proposal_not_found');
    expect(failed.persisted).toEqual([]);
    expect(failed.failed[0]?.reason).toBe('proposal_not_found');
  });

  it('refuses an extraction engine the contract does not declare', () => {
    // UC-2.0 (#160) asks the app to fail on an unknown engine. `executedEngine`
    // was `z.string()`, so a server that started answering `"gpt-5"` — or a typo
    // in a fallback path — parsed clean and rendered as if nothing was odd. The
    // contract declares exactly three (src/contracts/v1/captureContracts.ts:167).
    const proposal = fixture('capture.proposal') as { provenance?: { executedEngine?: string } };
    expect(proposal.provenance?.executedEngine).toBe('rule-based');

    for (const engine of ['gemini', 'ollama', 'rule-based']) {
      const ok = { ...proposal, provenance: { ...proposal.provenance, executedEngine: engine } };
      expect(() => captureProposalSchema.parse(ok)).not.toThrow();
    }

    for (const engine of ['gpt-5', 'Gemini', 'rulebased', '', 'rule_based']) {
      const bad = { ...proposal, provenance: { ...proposal.provenance, executedEngine: engine } };
      expect(() => captureProposalSchema.parse(bad)).toThrow();
    }
  });

  /**
   * The half the case above could not do (#338).
   *
   * Every value it checks is one the test wrote: it edits `executedEngine` by
   * hand and then asks the schema what it thinks. That catches a narrowed
   * enum, and nothing else — it passes exactly as well on a backend that has
   * never once answered `gemini`, and until now none of the recorded responses
   * had, because no model is configured in the fixture run. So `gemini` was a
   * member of the enum with no evidence behind it that any server emits it.
   *
   * `capture.geminiProposal` is recorded from the real capture route with the
   * `@google/genai` module stubbed and nothing else replaced, so this reads a
   * value the server produced rather than one the test wrote. It fails if the
   * recorded engine stops being `gemini`, if the recording falls back to the
   * rules, or if the schema stops accepting the model's own name.
   */
  it('has recorded a proposal the model actually answered', () => {
    const recorded = captureProposalSchema.parse(fixture('capture.geminiProposal'));
    expect(recorded.provenance?.requestedEngine).toBe('model');
    expect(recorded.provenance?.executedEngine).toBe('gemini');
    // A model that answered and then fell back is a different recording; this
    // one exists to be the un-fallen-back case.
    expect(recorded.provenance?.fallbackUsed).toBe(false);
    expect(recorded.status).toBe('proposed');
    expect(recorded.items).toHaveLength(1);

    // Between the fixtures, every engine the contract declares is now a value
    // some recorded response really carries — except `ollama`, which is a
    // model on a developer's laptop and has no server to record from.
    const engines = ['capture.proposal', 'capture.clarified', 'capture.geminiProposal']
      .map(name => (fixture(name) as { provenance?: { executedEngine?: string } }).provenance?.executedEngine);
    expect(new Set(engines)).toEqual(new Set(['rule-based', 'gemini']));
  });

  it('keeps the whole recommendation, because the decision endpoint echoes it', () => {
    const response = nextStepResponseSchema.parse(fixture('nextStep.recommendation'));
    // A client that kept only the id could not satisfy `proposalFrom` in
    // pilotService, which reads `input.proposal` as an object.
    expect(typeof response.recommendation).toBe('object');
    expect(response.recommendation.proposalId).toEqual(expect.any(String));
    expect(response.recommendation.state).toBe('ready');
  });

  it('keeps the fields UAT round 3 added, from the real routes (N11, N12, N13)', () => {
    // Zod drops keys a schema does not name, so a field the server sends and
    // the schema forgot is silently gone on the phone.
    const clarified = captureProposalSchema.parse(fixture('capture.appointmentNoTimeClarified'));
    expect(clarified.items[0]!.eventOnDay).toBe(true);
    const quiet = nextStepResponseSchema.parse(fixture('nextStep.quietHours'));
    expect(quiet.exposure).toEqual({ allowed: false, reason: 'quiet_hours', until: '07:30' });
    const week = weekResponseSchema.parse(fixture('plan.week'));
    expect(week.week.days.flatMap(day => day.allDay.map(row => row.itemId))).toEqual(['plan_fixture_week_all_day']);
  });

  it('carries the newer commitment in a stale-edit refusal', () => {
    const stale = staleCommitmentSchema.parse(fixture('commitments.stale'));
    // The point of the 409: the client can show what the other device did,
    // rather than only that its own edit was refused.
    expect(stale.current.id).toEqual(expect.any(String));
    expect(stale.current.status).toBe('completed');
  });

  it('does not describe the conflicts with errorBodySchema', () => {
    // These refusals carry `reason` and no `error`, unlike every other one.
    // A schema that claimed otherwise would fail on the wire, not in CI.
    expect(errorBodySchema.safeParse(fixture('commitments.stale')).success).toBe(false);
    expect(errorBodySchema.safeParse(fixture('commitments.invalidTransition')).success).toBe(false);
  });

  it('maps server priority levels onto the design three', () => {
    const commitment = commitmentSchema.parse(fixture('commitments.one'));
    expect(importanceOf(commitment)).toBe('should');
    expect(importanceOf({ ...commitment, priority: { ...commitment.priority, level: 'high' } })).toBe('must');
    expect(importanceOf({ ...commitment, priority: { ...commitment.priority, level: 'low' } })).toBe('nice');
  });

  it('keeps the item a refused plan edit was about', () => {
    // The 422 is rendered next to the item the user dragged, not as a
    // page-level error, so `itemId` is the load-bearing half. `errorBodySchema`
    // parses this body too and throws that half away.
    const rejected = planEditRejectedSchema.parse(fixture('plan.editRejected'));
    expect(rejected.reason).toBe('unknown_item');
    expect(rejected.itemId).toEqual(expect.any(String));
  });

  it('reads a placed item whose commitment has since gone', () => {
    // planDto joins titles from the commitments at read time and answers null
    // for one that was deleted after the plan was built. A schema that required
    // a string would fail only on that user's device.
    const today = fixture('plan.today') as { plan: { scheduled: unknown[] } };
    const orphaned = {
      ...today,
      plan: { ...today.plan, scheduled: [{ ...(today.plan.scheduled[0] as object), title: null }] },
    };
    expect(planResponseSchema.safeParse(orphaned).success).toBe(true);
  });

  it('refuses a response that lost a field', () => {
    const { items, ...withoutItems } = fixture('commitments.today') as { items: unknown };
    expect(commitmentListSchema.safeParse(withoutItems).success).toBe(false);
    expect(items).toBeDefined();
  });

  /**
   * The other half of the calendar contract (UC-3.1, #185).
   *
   * The sync *deletes* what appears in `calendarOrphans`, so absent has to stay
   * readable as "this response did not look" — which means Today's recorded
   * response must carry the key even when it is empty. A backend that stopped
   * computing the join would regenerate this fixture without it, and the
   * optional schema would go on parsing happily; this is what goes red instead.
   */
  it('has Today say it looked for events with no commitment left', () => {
    const today = fixture('commitments.today') as Record<string, unknown>;
    expect('calendarOrphans' in today).toBe(true);
    expect(commitmentListSchema.parse(today).calendarOrphans).toEqual([]);

    // Upcoming deliberately does not answer, so one deletion is never asked
    // for twice.
    expect('calendarOrphans' in (fixture('commitments.upcoming') as object)).toBe(false);
  });

  it('accepts a response that gained one, so an older client keeps working', () => {
    const extended = { ...(fixture('commitments.one') as object), somethingNew: true };
    expect(commitmentSchema.safeParse(extended).success).toBe(true);
  });
});

describe('the next-step states that are not a suggestion', () => {
  /**
   * `nextStepReviewService` returns `explanation: null` and `primaryStep: null`
   * for both `empty` and `insufficient_evidence`. The fixture only ever covers
   * `ready`, because the fixture user always has a commitment — so these two
   * shapes have no other test, and a schema that rejects them would fail only
   * on a real device belonging to a user with an empty day.
   */
  const base = {
    success: true,
    participantId: 'user-1',
    recommendation: {
      version: 'v1',
      proposalId: 'p-1',
      locale: 'en',
      primaryStep: null,
      explanation: null,
      availableActions: [],
      persistence: { occurred: false, confirmationRequired: true },
    },
  };

  it('parses an empty day', () => {
    const parsed = nextStepResponseSchema.parse({
      ...base, recommendation: { ...base.recommendation, state: 'empty' },
    });
    expect(parsed.recommendation.explanation).toBeNull();
  });

  it('parses a day with too little to go on', () => {
    expect(() => nextStepResponseSchema.parse({
      ...base, recommendation: { ...base.recommendation, state: 'insufficient_evidence' },
    })).not.toThrow();
  });
});

describe('the feed schemas refuse a URL', () => {
  it('fails a feed or a created response that carries url, host or hostHash', () => {
    const created = fixture('icsFeeds.created') as { feed: Record<string, unknown> };
    for (const key of ['url', 'host', 'hostHash', 'encryptedUrl']) {
      expect(icsFeedCreatedSchema.safeParse({ ...created, feed: { ...created.feed, [key]: 'x' } }).success).toBe(false);
      expect(icsFeedCreatedSchema.safeParse({ ...created, [key]: 'x' }).success).toBe(false);
    }
  });
});

// Lane E3: the follow-up rides the answer; a malformed one goes, the answer stays.
describe('capture chat follow-up', () => {
  const fixture = JSON.parse(readFileSync(join(__dirname, '..', '__fixtures__', 'capture.chatFollowUp.json'), 'utf8'));

  it('keeps a follow-up of one item', () => {
    const parsed = captureChatSchema.parse(fixture);
    expect(parsed.followUp?.items.map((item) => item.reason)).toEqual(['event_ended']);
  });

  it('drops a follow-up that is malformed or asks about more than one, and still parses', () => {
    const two = { items: [...fixture.followUp.items, { ...fixture.followUp.items[0], commitmentId: 'second' }] };
    for (const followUp of [two, { items: [] }, { items: [{ commitmentId: 'x', reason: 'late' }] }, 'yes']) {
      const parsed = captureChatSchema.parse({ ...fixture, followUp });
      expect(parsed).not.toHaveProperty('followUp');
      expect(parsed.reply).toBe(fixture.reply);
    }
  });

  it('an answer without one has none', () => {
    const { followUp: _gone, ...older } = fixture;
    expect(captureChatSchema.parse(older)).not.toHaveProperty('followUp');
  });
});

// #802: `asked` only decides what the reply's bubble stops showing. One that
// is not the end of its reply is dropped; the answer still parses, so the
// chat never fails to load over it.
describe('capture chat asked', () => {
  const fixture = JSON.parse(readFileSync(join(__dirname, '..', '__fixtures__', 'capture.chatQuestion.json'), 'utf8'));
  const last = fixture.turns.length - 1;

  it('keeps an asked that ends its reply, on the answer and the turn', () => {
    const parsed = captureChatSchema.parse(fixture);
    expect(parsed.asked).toEqual(fixture.asked);
    expect(parsed.turns[last]?.asked).toEqual(fixture.asked);
  });

  it('drops an asked that does not end its reply, or is malformed, and still parses', () => {
    const wrong = { itemId: fixture.asked.itemId, text: 'not the end of the reply' };
    const turns = fixture.turns.map((turn: object, index: number) => (index === last ? { ...turn, asked: wrong } : turn));
    const parsed = captureChatSchema.parse({ ...fixture, asked: { itemId: '', text: 7 }, turns });
    expect(parsed.asked).toBeUndefined();
    expect(parsed.turns[last]).not.toHaveProperty('asked');
    expect(parsed.reply).toBe(fixture.reply);
  });

  // Q802-REV-002: the answer and its newest assistant turn are one unit.
  it('drops both when the mirror names another item for the same words, or null against a question', () => {
    const otherItem = captureChatSchema.parse({ ...fixture, asked: { ...fixture.asked, itemId: 'another-item' } });
    expect(otherItem).not.toHaveProperty('asked');
    expect(otherItem.turns[last]).not.toHaveProperty('asked');
    const nullMirror = captureChatSchema.parse({ ...fixture, asked: null });
    expect(nullMirror).not.toHaveProperty('asked');
    expect(nullMirror.turns[last]).not.toHaveProperty('asked');
    const turns = fixture.turns.map((turn: object, index: number) => (index === last ? { ...turn, asked: null } : turn));
    const questionMirror = captureChatSchema.parse({ ...fixture, turns });
    expect(questionMirror).not.toHaveProperty('asked');
    expect(questionMirror.turns[last]).not.toHaveProperty('asked');
  });

  it('an answer without a mirror keeps the turn\'s own asked', () => {
    const { asked: _asked, ...noMirror } = fixture;
    expect(captureChatSchema.parse(noMirror).turns[last]?.asked).toEqual(fixture.asked);
  });

  it('keeps null as nothing asked, and an older answer without it parses unchanged', () => {
    const turnsNull = fixture.turns.map((turn: object, index: number) => (index === last ? { ...turn, asked: null } : turn));
    expect(captureChatSchema.parse({ ...fixture, asked: null, turns: turnsNull }).asked).toBeNull();
    const { asked: _asked, ...older } = fixture;
    const olderTurns = older.turns.map(({ asked: _a, ...turn }: { asked?: unknown }) => turn);
    const parsed = captureChatSchema.parse({ ...older, turns: olderTurns });
    expect(parsed).not.toHaveProperty('asked');
    expect(parsed.turns[last]).not.toHaveProperty('asked');
  });
});

describe('timeSpec.deadline (owner decision 2026-11-19)', () => {
  const base = { kind: 'due_by', dueAt: '2026-11-18T22:00:00.000Z', endAt: null, remindAt: null, allDay: true, timezone: 'Asia/Jerusalem' };
  it('keeps a limit the person named', () => {
    expect(timeSpecSchema.parse({ ...base, deadline: 'explicit' }).deadline).toBe('explicit');
  });
  it('reads a value this build does not know, or none, as no limit — never as an unparseable row', () => {
    expect(timeSpecSchema.parse({ ...base, deadline: 'soft' }).deadline).toBeUndefined();
    expect(timeSpecSchema.parse(base).deadline).toBeUndefined();
  });
});

describe('trust.icsConsent (delta review of #900)', () => {
  // The server stores null for links that follow the calendar again, and
  // answers a boolean. A route that forgets the conversion must not blank the
  // screen: null parses, and reads as following the calendar's answer.
  it('parses a null links answer and reads it as following the calendar', () => {
    const state = fixture('trust.state') as { trust: Record<string, unknown> };
    const parsed = trustResponseSchema.parse({ ...state, trust: { ...state.trust, calendarConsent: true, icsConsent: null } });
    expect(parsed.trust.icsConsent).toBeNull();
    expect(linksConsentOf(parsed.trust)).toBe(true);
    expect(linksConsentOf({ ...parsed.trust, calendarConsent: false })).toBe(false);
  });
});
