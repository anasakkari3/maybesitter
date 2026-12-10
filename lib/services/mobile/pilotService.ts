import { weeklyBlockCovering } from '../../weeklyBlocks/weeklyBlockService';
import { randomUUID } from 'node:crypto';
import { AccountUnavailableError, accountUnavailableResponse } from '../../account/accountLiveness';
import { safeErrorMessage } from './response';
import { analyticsContextFrom } from '../../analytics/analyticsContext';
import { appendAnalyticsEvent } from '../../analytics/eventStore';
import { isClientReportableEvent, recordClientEvent, recordFirstValueReached } from '../../analytics/loopAnalytics';
import { resolveNextStepArm } from '../../experiments/experimentControls';
import {
  buildWhatMaybeSitterKnows,
  createPilotAuditEvent,
  createPilotTrustIncident,
  requirePilotParticipantId,
  type PilotTrustAction,
  type PilotTrustIncident,
  type PilotTrustState,
} from '../../pilot/closedPilotControls';
import { exposureFor, resolveUserAccess } from '../../pilot/pilotAccess';
import {
  isSilentRefusal,
  resolveNextStepAccess,
  stillRecordsDecision,
  type NextStepAccess,
} from './nextStepAccess';
import {
  appendNextStepDecision,
  deferredCommitments,
  hiddenCommitmentIds,
  listRecentNextStepDecisions,
  preparationKey,
  resolveDeferUntil,
} from './nextStepDecisionLog';
import { completeCommitment, patchCommitment } from './commitmentService';
import { readRoutineProfile } from './routineProfileService';
import { appendAudit, appendIncident, applyTrustAction, listAuditEvents, readTrust } from '../../pilot/pilotTrustStore';
import { getLiveNextStep, getLiveNextStepWithMetadata, prepareLiveNextStepDecision, type LiveContext } from '../nextStepLiveService';
import {
  findParticipantDecision,
  getParticipantStateSnapshot,
  readParticipantState,
  replayOrRecordParticipantDecision,
} from './participantState';
import {
  smallStepForCard,
  StaleSmallStepError,
  takeSmallStep,
  type SmallStepOptions,
  type TakeSmallStepInput,
} from './smallStepService';
import {
  NEXT_STEP_CONTRACT_VERSION,
  type NextStepDecision,
  type NextStepLocale,
  type NextStepRecommendationContract,
  type SmallStepAnswerContract,
} from '../../../src/contracts/v1/nextStepContracts';
import { resolveMemoryLearning } from '../../release/m5bCapabilities';
import { resolveFreshReadiness } from '../../integrations/readiness/freshReadiness';
import { storedReadinessContext } from '../../userState/userStateService';
import { getStorage } from '../../storage';
import { userDoc } from '../../storage/paths';
import {
  RECOMMENDATION_CONSENT_VERSION,
  setRecommendationConsent,
  setRecommendationConsentWhile,
} from '../../consents/recommendationConsentService';
import {
  PERSONALIZATION_CONSENT_VERSION,
  PersonalizationConsentNotRecordedError,
  PersonalizationWithdrawalBusyError,
  PersonalizationWithdrawalSupersededError,
  setPersonalizationConsent,
} from '../../consents/personalizationConsentService';

type MobilePilotSource = Record<string, unknown>;

type MobileTrustAction =
  | { type: 'grant_recommendation_consent' }
  | { type: 'set_recommendation_consent'; granted?: unknown }
  | { type: 'set_analytics_consent'; granted?: unknown }
  | { type: 'set_calendar_consent'; granted?: unknown; keepLinks?: unknown }
  | { type: 'set_ics_consent'; granted?: unknown }
  | { type: 'set_quiet_mode'; enabled?: unknown }
  | { type: 'revoke' }
  | { type: 'delete' };

export class MobilePilotError extends Error {
  constructor(message: string, readonly status = 400, readonly reason?: string) {
    super(message);
  }
}

export function mobilePilotErrorResponse(error: unknown): Response {
  // A write the account deletion fence refused (#772), or a trust record the
  // store refused to create behind a deletion (#794): the same 403 `deleted`
  // the auth guard answers, not a 400.
  if (error instanceof AccountUnavailableError) return accountUnavailableResponse();
  if (error instanceof MobilePilotError) {
    return Response.json(
      { success: false, error: error.message, ...(error.reason ? { reason: error.reason } : {}) },
      { status: error.status },
    );
  }
  const message = error instanceof Error ? error.message : 'mobile pilot request failed';
  // `not allowlisted` and the allowlist-configuration 503 are gone with the
  // roster (UC-1.0e, #144). What is left are refusals about this user's own
  // trust record and the operator's runtime controls.
  const status = /not admitted|wrong_instance|consent_required|quiet_mode|revoked|deleted|feature_disabled|kill_switch_active/.test(message)
    ? 403
    : 400;
  // The status reads the raw message; the body carries only what
  // `safeErrorMessage` lets through (a storage error must not reach the phone).
  return Response.json({ success: false, error: safeErrorMessage(error, 'mobile pilot request failed') }, { status });
}

function stringValue(source: MobilePilotSource, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value.trim() : '';
}

function localeFrom(value: unknown): NextStepLocale {
  return value === 'ar' || value === 'he' ? value : 'en';
}

/**
 * «التزامات أكّدتها»: confirmed, and not deleted by the person (`archived`,
 * «احذفها»). Finished and dropped ones were confirmed and still count; a
 * deleted one is gone from «أشيائي» and is not counted here either (QA v3
 * V3-F35-08).
 */
async function confirmedCommitmentCount(participantId: string): Promise<number> {
  return Object.values((await readParticipantState(participantId)).commitments)
    .filter((commitment) => Boolean(commitment.confirmedAt) && commitment.status !== 'archived').length;
}

function trustAction(value: unknown, at: string): PilotTrustAction {
  if (!value || typeof value !== 'object') throw new Error('action is required');
  const action = value as MobileTrustAction;
  switch (action.type) {
    case 'grant_recommendation_consent':
      return { type: action.type, at };
    case 'set_recommendation_consent':
      if (typeof action.granted !== 'boolean') throw new Error('granted must be boolean');
      return { type: action.type, granted: action.granted, at };
    case 'set_analytics_consent':
      if (typeof action.granted !== 'boolean') throw new Error('granted must be boolean');
      return { type: action.type, granted: action.granted, at };
    case 'set_calendar_consent':
      if (typeof action.granted !== 'boolean') throw new Error('granted must be boolean');
      // Only the two-switch app sends `keepLinks`; anything but `true` is no flag.
      return { type: action.type, granted: action.granted, at, ...(action.keepLinks === true ? { keepLinks: true } : {}) };
    case 'set_ics_consent':
      if (typeof action.granted !== 'boolean') throw new Error('granted must be boolean');
      return { type: action.type, granted: action.granted, at };
    case 'set_quiet_mode':
      if (typeof action.enabled !== 'boolean') throw new Error('enabled must be boolean');
      return { type: action.type, enabled: action.enabled, at };
    case 'revoke':
      return { type: action.type, at };
    case 'delete':
      // Retired by UC-1.5 (#149). This used to delete the participant's domain
      // state and nothing else — not the Firebase user, not the top-level
      // records, no receipt — while a client calling it could reasonably
      // believe the account was gone. Two meanings of "delete my data" is one
      // too many, and the dangerous one is the half that leaves the account
      // signed in.
      throw new MobilePilotError('use account deletion', 400, 'use_account_deletion');
    default:
      throw new Error('unsupported pilot trust action');
  }
}

type AllowedAccess = Awaited<ReturnType<typeof resolveUserAccess>> & { trust: PilotTrustState };

async function assertAccess(participantId: string, at: string): Promise<AllowedAccess> {
  const access = await resolveUserAccess(participantId, at);
  if (!access.decision.allowed || !access.trust) {
    throw new MobilePilotError(
      'closed pilot recommendation unavailable',
      403,
      access.decision.reason,
    );
  }
  return access as AllowedAccess;
}

/**
 * The next step's own gate (UC-2.9, #170).
 *
 * ── The consent it reads was the whole bug ───────────────────────
 *
 * `decidePilotExposure` refuses unless `trust.recommendationConsent` is true.
 * That is the *closed pilot's* admission flag: it is created `false`, and the
 * only thing that ever sets it is the Trust centre's
 * `grant_recommendation_consent` action.
 *
 * Onboarding (#171) does not call that. It records the launch consent, in
 * `users/{uid}.consents.recommendations`, versioned against the words the user
 * was actually shown. So every user who agreed to next steps during onboarding
 * was refused with 403 `consent_required` for as long as they never went and
 * found the Trust switch — which is to say, the feature was off for everyone
 * who used the product as designed.
 *
 * `resolveNextStepAccess` reads the launch consent. Nothing else about the
 * order changed: deleted and revoked still come before any flag.
 *
 * The audit event stays, because `resolveUserAccess` used to write one and an
 * exposure decision that leaves no record is not an improvement.
 */
async function nextStepAccessFor(participantId: string, at: string): Promise<NextStepAccess> {
  const access = await resolveNextStepAccess(participantId, new Date(at));
  await appendAudit(createPilotAuditEvent({
    version: 'v1',
    eventType: 'exposure_checked',
    participantId,
    occurredAt: at,
    outcome: access.allowed ? 'allowed' : 'blocked',
    reasonCode: access.reason,
  }));
  return access;
}

/**
 * The commitments the next step is currently not offering (UC-2.9, #170).
 *
 * Deferred, or dismissed within the last day. They are excluded as
 * *candidates* and changed in no other way: a deferred commitment keeps its
 * due time and its place on Today, Upcoming and Details, because "not this
 * one" is an answer about the suggestion and not an edit to the thing.
 */
async function hiddenFor(participantId: string, now: Date): Promise<Set<string>> {
  return hiddenCommitmentIds(await listRecentNextStepDecisions(participantId, now), now);
}

/**
 * The hours this person keeps, for the arm that reasons about time.
 *
 * Absent for an account that skipped the routine questions, and the arm then
 * falls back to a 22:00-07:00 guess. That fallback is fine as a guess; what was
 * not fine was telling the user it was "outside your usual hours" as though it
 * were a fact about them.
 */
async function routineFor(participantId: string): Promise<{
  quietHours?: { start: string; end: string } | null;
  focusWindows?: readonly { start: string; end: string }[];
} | undefined> {
  const profile = await readRoutineProfile(participantId);
  if (!profile) return undefined;
  return {
    quietHours: profile.quietHours ?? null,
    focusWindows: profile.focusWindows ?? [],
  };
}

function recommendationContext(input: MobilePilotSource, participantId: string, analyticsConsent: boolean, now: Date) {
  return {
    anonymousUserId: participantId,
    locale: localeFrom(input.locale),
    consent: analyticsConsent ? 'granted' as const : 'essential' as const,
    now,
    emit: appendAnalyticsEvent,
    timezone: stringValue(input, 'timezone') || 'UTC',
  };
}

interface MobileNextStepContext {
  readonly context: LiveContext;
  readonly energy?: {
    readonly band: 'low' | 'steady' | 'high' | null;
    readonly source: 'check_in' | 'health' | 'none';
    readonly level: 1 | 2 | 3 | 4 | 5 | null;
  };
}

/** One context builder for both the card read and its staleness revalidation. */
export async function nextStepContextFor(
  participantId: string,
  input: MobilePilotSource,
  access: NextStepAccess,
  now: Date,
  options: { readonly emitShown: boolean },
): Promise<MobileNextStepContext> {
  const base: LiveContext = {
    ...recommendationContext(input, participantId, access.trust.analyticsConsent, now),
    emitShown: options.emitShown,
    excludeCommitmentIds: await hiddenFor(participantId, now),
    routine: await routineFor(participantId),
  };
  if (!resolveMemoryLearning()) return { context: base };
  const user = await getStorage().get<Record<string, unknown>>(userDoc(participantId));
  const fresh = resolveFreshReadiness(storedReadinessContext(user?.readinessContext, participantId), now);
  const energy = { band: fresh.band, source: fresh.source, level: fresh.energy };
  return {
    context: {
      ...base,
      energy: fresh.source === 'none' ? null : {
        source: fresh.source,
        level: fresh.energy,
        band: fresh.band,
        observedAt: fresh.observedAt!,
      },
    },
    energy,
  };
}

/**
 * The next-step answer, with the steps the person put off (owner decision
 * 2026-12-08): «مش هلّق» lives on the server, so a killed app's fallback card
 * still knows what not to bring back. Every answer carries it, silent ones
 * too: the fallback card is drawn whatever the exposure says.
 */
export async function getMobileNextStep(participantId: string, input: MobilePilotSource) {
  const answer = await nextStepAnswer(participantId, input);
  const now = new Date();
  return { ...answer, deferredSteps: deferredCommitments(await listRecentNextStepDecisions(participantId, now), now) };
}

async function nextStepAnswer(participantId: string, input: MobilePilotSource) {
  const now = new Date();
  const at = now.toISOString();
  const access = await nextStepAccessFor(participantId, at);

  // Quiet hours and quiet mode are not refusals: the user asked not to be
  // spoken to right now, and nothing is wrong. A 403 there would make the
  // client draw an error on a screen where the correct rendering is silence,
  // so the answer is 200 with no card and an `exposure` that says why. The
  // state is `empty` and not something warmer on purpose — claiming the day is
  // empty would be a second lie, so the client reads `exposure`, not `state`.
  //
  // A thrown kill switch answers the same way (#170) for a different reason:
  // it is our decision about the feature, not a fault the user can act on, and
  // a 403 there drew "something went wrong" with a Retry button on the home
  // screen of every user, during an incident. The exposure still names it.
  if (!access.allowed) {
    if (!isSilentRefusal(access.reason)) {
      throw new MobilePilotError('next step unavailable', 403, access.reason);
    }
    return {
      success: true,
      participantId,
      recommendation: silentRecommendation(localeFrom(input.locale)),
      assignment: resolveNextStepArm(participantId),
      // When quiet hours end, so the card can say suggestions come back then
      // rather than calling it quiet mode (UAT round 3, N12).
      exposure: { allowed: false, reason: access.reason, ...(access.quietUntil ? { until: access.quietUntil } : {}) },
    };
  }

  // Inside a weekly fixed block («ثابت أسبوعي» — Saturday's 10:00–16:00
  // shift) the person is at the shift, and "start this now" is advice they
  // cannot take. Answered like quiet hours: no card, no error, and when it
  // ends so Today can say so. No proposal is computed, for the same reason.
  const hold = await weeklyBlockCovering(participantId, now);
  if (hold) {
    return {
      success: true,
      participantId,
      recommendation: silentRecommendation(localeFrom(input.locale)),
      assignment: resolveNextStepArm(participantId),
      exposure: { allowed: false, reason: 'weekly_block', until: hold.block.end },
    };
  }

  const built = await nextStepContextFor(participantId, input, access, now, { emitShown: true });
  const state = await readParticipantState(participantId);
  const { recommendation: proposed, changedPick } = await getLiveNextStepWithMetadata(state, built.context);
  const recommendation = await withSmallStep(participantId, proposed, state.commitments, localeFrom(input.locale));
  if (recommendation.state === 'ready' && !access.trust.firstValueAt) {
    await applyTrustAction(participantId, { type: 'record_first_value', at });
    await recordFirstValueReached(built.context, { surface: 'recommendation', reason: 'next_step_ready' });
  }
  const assignment = resolveNextStepArm(participantId);
  return {
    success: true,
    participantId,
    recommendation,
    assignment,
    exposure: { allowed: true, reason: access.reason },
    ...(built.energy ? { energy: { ...built.energy, changedPick } } : {}),
  };
}

/**
 * The stored small step, on the step it belongs to (launch 2026-12-10).
 *
 * Added after the proposal was made and never part of it: `proposalId` is
 * what a decision is checked against, and a smaller wording of the same step
 * must not make the card's own buttons stale. One document read, no model.
 */
async function withSmallStep(
  participantId: string,
  recommendation: NextStepRecommendationContract,
  commitments: Awaited<ReturnType<typeof readParticipantState>>['commitments'],
  locale: NextStepLocale,
): Promise<NextStepRecommendationContract> {
  const { primaryStep } = recommendation;
  if (!primaryStep) return recommendation;
  const smallStep = await smallStepForCard(participantId, primaryStep, commitments[primaryStep.commitmentId] ?? null, locale);
  return smallStep === undefined ? recommendation : { ...recommendation, primaryStep: { ...primaryStep, smallStep } };
}

/**
 * `POST …/next-step/small-step`: the small step for the card, a smaller one,
 * or the one after it.
 *
 * The same gate as a decision: quiet hours that began while the card was on
 * screen do not refuse the tap, and a thrown kill switch does. It decides
 * nothing about the commitment itself.
 */
export async function requestMobileSmallStep(
  participantId: string,
  input: MobilePilotSource,
  options: SmallStepOptions = {},
): Promise<SmallStepAnswerContract> {
  const request = smallStepInput(input);
  const access = await nextStepAccessFor(participantId, new Date().toISOString());
  if (!access.allowed && !stillRecordsDecision(access.reason)) {
    throw new MobilePilotError('next step unavailable', 403, access.reason);
  }
  try {
    return await takeSmallStep(participantId, request, options);
  } catch (error) {
    if (error instanceof StaleSmallStepError) throw new MobilePilotError('small step is stale or invalid', 409);
    throw error;
  }
}

function smallStepInput(input: MobilePilotSource): TakeSmallStepInput {
  if (!input || typeof input !== 'object') throw new MobilePilotError('Invalid JSON request body', 400);
  const commitmentId = stringValue(input, 'commitmentId');
  if (!commitmentId || commitmentId.length > 200) throw new MobilePilotError('commitmentId is required', 400);
  const { action, locale } = input;
  if (action !== 'ensure' && action !== 'smaller' && action !== 'done') throw new MobilePilotError('action is invalid', 400);
  if (locale !== 'ar' && locale !== 'en' && locale !== 'he') throw new MobilePilotError('locale is invalid', 400);
  if (action === 'ensure') return { commitmentId, action, locale };
  const stepId = stringValue(input, 'stepId');
  if (!stepId) throw new MobilePilotError('stepId is required', 400);
  return { commitmentId, action, stepId, locale };
}

/**
 * The shape returned when there is to be no card.
 *
 * No proposal is computed at all — not computed and withheld. During quiet
 * hours the selector should not be reading the person's commitments to decide
 * something nobody will be shown, and with the kill switch thrown it must not
 * run at all: a switch that stopped the *rendering* while the engine kept
 * working would not be a kill switch.
 */
function silentRecommendation(locale: NextStepLocale): NextStepRecommendationContract {
  return {
    version: NEXT_STEP_CONTRACT_VERSION,
    proposalId: '',
    state: 'empty',
    locale,
    primaryStep: null,
    explanation: null,
    availableActions: [],
    persistence: { occurred: false, confirmationRequired: true },
  };
}

export async function recordMobilePilotLoopEvent(participantId: string, input: MobilePilotSource) {
  const now = new Date();
  const at = now.toISOString();
  const access = await resolveUserAccess(participantId, at, false);
  if (!access.trust) {
    throw new MobilePilotError(
      'participant is not admitted to this pilot instance',
      403,
      access.decision.reason,
    );
  }
  const eventName = input.eventName;
  if (!isClientReportableEvent(eventName)) {
    throw new MobilePilotError('eventName is not client reportable', 400);
  }
  const context = {
    anonymousUserId: participantId,
    consent: access.trust.analyticsConsent ? 'granted' as const : 'essential' as const,
    now,
    emit: appendAnalyticsEvent,
  };
  const properties = input.properties && typeof input.properties === 'object' && !Array.isArray(input.properties)
    ? input.properties as Record<string, string | number | boolean | null>
    : {};
  const event = await recordClientEvent(context, eventName, properties);
  return {
    success: true,
    participantId,
    recorded: event !== null,
    eventId: event?.eventId ?? null,
  };
}

function nextStepDecision(value: unknown): NextStepDecision {
  if (value === 'accept' || value === 'edit' || value === 'defer' || value === 'dismiss' || value === 'done') {
    return value;
  }
  throw new Error('decision must be accept, edit, defer, dismiss, or done');
}

/** The bounds an edited next-step title must satisfy (UC-2.9, #170). */
export const NEXT_STEP_EDIT_TITLE_MAX = 120;

/**
 * The title an `edit` carries.
 *
 * Refused rather than trimmed to fit. `patchCommitment` takes any string, and
 * `cleanText(_, 120)` in the selector silently truncates — so an over-long
 * title would be accepted here and come back shortened, which reads to the
 * user as the product having quietly rewritten what they typed. A 400 says
 * what happened.
 *
 * An `editedTitle` sent with any other decision is ignored, not an error: it
 * is a client sending a field that does not apply, and refusing the whole
 * decision over it would lose an answer the user did give.
 */
function editedTitleFrom(value: unknown, decision: NextStepDecision): string | undefined {
  if (decision !== 'edit') return undefined;
  if (typeof value !== 'string') throw new MobilePilotError('editedTitle is required for an edit', 400);
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > NEXT_STEP_EDIT_TITLE_MAX) {
    throw new MobilePilotError(`editedTitle must be 1-${NEXT_STEP_EDIT_TITLE_MAX} characters`, 400);
  }
  return trimmed;
}

function proposalFrom(value: unknown): Pick<NextStepRecommendationContract, 'proposalId'> {
  if (!value || typeof value !== 'object') throw new Error('proposal is required');
  const proposal = value as Partial<NextStepRecommendationContract>;
  if (typeof proposal.proposalId !== 'string' || !proposal.proposalId) throw new Error('proposal.proposalId is required');
  return { proposalId: proposal.proposalId };
}

export function resetMobilePilotDecisionReplaysForTests(): void {
  // Replay records live under the participant's tree in durable storage. A
  // test gets a clean slate from `setStorageForTests(createMemoryStorage())`,
  // so there is no process-global state to reset here.
}

/**
 * ── Why the recorded decision is built in two halves ─────────────
 *
 * `replayOrRecordParticipantDecision` runs its callback inside a storage
 * transaction, and a transaction retries on contention. The callback therefore
 * has to be pure: the staleness read happens before it, and the analytics
 * event it implies is emitted after the transaction committed, once, and only
 * when this call is the one that recorded the decision. Emitting from inside
 * the callback would post one `recommendation_accepted` per attempt for a
 * single tap.
 */
export async function recordMobileNextStepDecision(participantId: string, input: MobilePilotSource) {
  const now = new Date();
  const at = now.toISOString();
  // The same gate as the read, with one difference: quiet does not block a
  // decision. Quiet hours can begin while a card is on screen, and refusing
  // the tap that follows would throw away a decision the user has already made
  // about a suggestion they were legitimately shown. It records what they
  // chose; it does not speak to them.
  //
  // `stillRecordsDecision` and not `isSilentRefusal`: a thrown kill switch is
  // silent on the read — no card, no error — but it must still refuse the
  // write. Recording a decision is exactly the work the switch was thrown to
  // stop, and `done` completes a commitment.
  const access = await nextStepAccessFor(participantId, at);
  if (!access.allowed && !stillRecordsDecision(access.reason)) {
    throw new MobilePilotError('next step unavailable', 403, access.reason);
  }
  const proposal = proposalFrom(input.proposal);
  const decision = nextStepDecision(input.decision ?? input.action);
  const editedTitle = editedTitleFrom(input.editedTitle, decision);
  const assignment = resolveNextStepArm(participantId);
  const fingerprint = JSON.stringify({
    participantId,
    proposalId: proposal.proposalId,
    decision,
    editedTitle: editedTitle ?? null,
  });
  const explicitKey = stringValue(input, 'idempotencyKey');

  // Before the staleness check, deliberately. A decision with effects changes
  // the world — `done` completes the commitment — so the proposal it was made
  // against is stale the instant it succeeds. Validating first would answer a
  // network retry with 409 and leave the client unable to tell whether its
  // decision landed, which is the one thing an idempotency key exists to
  // prevent.
  if (explicitKey) {
    const replayed = await findParticipantDecision<{ success: true }>(participantId, explicitKey, fingerprint)
      .catch((error: unknown) => {
        if (error instanceof Error && /idempotencyKey body mismatch/.test(error.message)) {
          throw new MobilePilotError(error.message, 409);
        }
        throw error;
      });
    if (replayed) return { ...replayed, replayed: true };
  }

  const { context } = await nextStepContextFor(participantId, input, access, now, { emitShown: false });

  // A read, so it belongs outside the transaction that records the decision.
  const canonicalProposal = await getLiveNextStep(await getParticipantStateSnapshot(participantId), context);
  if (canonicalProposal.state !== 'ready' || canonicalProposal.proposalId !== proposal.proposalId) {
    throw new MobilePilotError('proposal is stale or invalid', 409);
  }

  // A preparation step's decisions are about the preparation (review of
  // audit #2): recorded under its own key, so deferring it does not hide the
  // exam, and `done` never completes the exam.
  const preparing = canonicalProposal.primaryStep?.purpose === 'prepare';
  const commitmentId = canonicalProposal.primaryStep
    ? (preparing ? preparationKey(canonicalProposal.primaryStep.commitmentId) : canonicalProposal.primaryStep.commitmentId)
    : null;
  const deferUntil = decision === 'defer' ? resolveDeferUntil(input.deferUntil, now) : null;

  /**
   * What the decision actually does (UC-2.9, #170).
   *
   * Until now a decision emitted an analytics event and changed nothing:
   * "Already done" left the commitment active, "Change it" discarded the new
   * title, and "Later" brought the same item straight back on the next fetch.
   * The card asked five questions and acted on none of the answers.
   *
   * Ordering: the ledger entry is written first. It is the record that the
   * user decided, and it must survive a failing effect — a `done` whose
   * `Complete` is refused by the state machine still happened, and the history
   * has to say so. The effect follows, and its failure is not swallowed: the
   * caller gets a 500 and the client refetches, rather than a cheerful 200
   * over a commitment that never completed.
   */
  const applyDecision = async (): Promise<void> => {
    await appendNextStepDecision(participantId, {
      proposalId: canonicalProposal.proposalId,
      commitmentId,
      decision,
      arm: assignment.arm,
      evidenceCodes: (canonicalProposal.explanation?.evidenceCodes ?? []).map((item) => item.code),
      deferUntil,
      at,
    });
    if (!commitmentId || preparing) return;
    if (decision === 'done') {
      await completeCommitment(commitmentId, now, { participantId });
    }
    if (decision === 'edit' && editedTitle) {
      await patchCommitment(commitmentId, { title: editedTitle }, now, { participantId });
    }
    // `defer` and `dismiss` need no write beyond the ledger: the ledger *is*
    // the exclusion, and the commitment itself is deliberately untouched.
  };

  // Collected rather than assigned to a nullable, so a retry that re-runs the
  // callback cannot leave a half-applied effect behind.
  const pendingEmits: Array<() => Promise<void>> = [];
  const create = () => {
    const prepared = prepareLiveNextStepDecision(canonicalProposal, decision, context, editedTitle);
    pendingEmits.push(async () => {
      await applyDecision();
      await prepared.emit();
    });
    return {
      success: true as const,
      replayed: false,
      participantId,
      assignment,
      outcome: prepared.outcome,
    };
  };

  if (!explicitKey) {
    const response = create();
    await pendingEmits[pendingEmits.length - 1]?.();
    return response;
  }
  try {
    const result = await replayOrRecordParticipantDecision(participantId, explicitKey, fingerprint, create);
    // Exactly one emit, and only for the call that actually recorded it.
    if (!result.replayed) await pendingEmits[pendingEmits.length - 1]?.();
    return { ...result.response, replayed: result.replayed };
  } catch (error) {
    if (error instanceof Error && /idempotencyKey body mismatch/.test(error.message)) {
      throw new MobilePilotError(error.message, 409);
    }
    throw error;
  }
}

export async function getMobilePilotTrust(participantId: string) {
  const at = new Date().toISOString();
  const access = await resolveUserAccess(participantId, at, false);
  if (!access.trust) throw new MobilePilotError('participant is not admitted to this pilot instance', 403, access.decision.reason);
  return {
    success: true,
    participantId,
    trust: access.trust,
    exposure: access.decision,
    whatKnows: buildWhatMaybeSitterKnows({
      trust: access.trust,
      confirmedCommitmentCount: await confirmedCommitmentCount(participantId),
    }),
  };
}

/**
 * «وقّف مشاركتك» — stop suggestions and learning (V3-F35-07).
 *
 * The card's words were always «MaybeSitter بيوقف يقترح ويوقف يتعلّم منك.
 * بياناتك بتضل», but the `revoke` it sent stamped `trust.revokedAt`, and
 * `requireMobileUser` then refused the account on every route: the app became
 * «هالحساب موقوف» with no way back. Owner decision 2026-11-19: it must not
 * lock the account, only stop suggestions and learning.
 *
 * So on this route `revoke` — which every installed build still sends —
 * declines the two launch consents those words name, the switches the product
 * already obeys: next-step and proactive suggestions read the recommendation
 * consent, outcome learning and memory growth read the personalization one.
 * Both are reversible from the same screen. The account stays live; deleting
 * it and exporting it are the account routes, unchanged.
 *
 * Suggestions first, then learning: a failure between the two leaves the
 * person with less switched on than before, never more. Each write is audited
 * and fenced against a deleted account by the consent service itself.
 * `trust.revokedAt` is no longer written by any mobile route; a record that
 * already carries one (an account locked before this fix) keeps the revoked
 * screen and its two data rights.
 */
async function stopSuggestionsAndLearning(participantId: string, at: string): Promise<void> {
  const when = new Date(at);
  await setRecommendationConsent(participantId, { state: 'declined', version: RECOMMENDATION_CONSENT_VERSION, at: when });
  try {
    await setPersonalizationConsent(participantId, { state: 'declined', version: PERSONALIZATION_CONSENT_VERSION, at: when });
  } catch (error) {
    if (error instanceof PersonalizationWithdrawalBusyError) {
      throw new MobilePilotError('a deletion is still running', 503, 'purge_running');
    }
    if (error instanceof PersonalizationConsentNotRecordedError) {
      throw new MobilePilotError('consent could not be recorded', 503, 'consent_not_recorded');
    }
    throw error;
  }
}

export async function updateMobilePilotTrust(participantId: string, input: MobilePilotSource) {
  const at = new Date().toISOString();
  const access = await resolveUserAccess(participantId, at, false);
  if (!access.trust) throw new MobilePilotError('participant is not admitted to this pilot instance', 403, access.decision.reason);
  const action = trustAction(input.action, at);
  if (action.type === 'revoke') {
    await stopSuggestionsAndLearning(participantId, at);
    // Owner decision 2026-12-08: the stop also turns the anonymous usage
    // analytics off — never the account, the plan, quiet mode or reminders.
    // After the two consents, so a failure here leaves less switched on.
    const trust = await applyTrustAction(participantId, { type: 'set_analytics_consent', granted: false, at }, {
      stampAtApply: true,
      audit: createPilotAuditEvent({
        version: 'v1', eventType: 'consent_changed', participantId, occurredAt: at, outcome: 'recorded', reasonCode: 'stop_sharing',
      }),
    });
    return {
      success: true,
      participantId,
      trust,
      exposure: exposureFor(trust),
      whatKnows: buildWhatMaybeSitterKnows({
        trust,
        confirmedCommitmentCount: await confirmedCommitmentCount(participantId),
      }),
    };
  }
  // No `data_deleted` branch: `delete` is refused when the action is parsed
  // (#149), so it cannot reach here. Account deletion writes its own audit.
  // No `revoked` branch either: `revoke` is answered above and never stamps
  // the trust record (V3-F35-07).
  const eventType = action.type === 'set_quiet_mode' ? 'quiet_mode_changed' : 'consent_changed';
  // The change and its audit line in one transaction that requires a live
  // account (#772, Q772C-002): an append after the commit could re-create the
  // audit collection under an account deleted in between, and still answer
  // success.
  const trust = await applyTrustAction(participantId, action, {
    stampAtApply: true,
    audit: createPilotAuditEvent({
      version: 'v1',
      eventType,
      participantId,
      occurredAt: at,
      outcome: 'recorded',
      reasonCode: action.type,
    }),
  });
  // From the record just written, not through `resolveUserAccess`: its
  // `getOrCreateTrust` would re-create `users/{uid}` had the account been
  // swept since the change committed (#772, Q772C-002).
  const exposure = exposureFor(trust);
  return {
    success: true,
    participantId,
    trust,
    exposure,
    whatKnows: buildWhatMaybeSitterKnows({
      trust,
      confirmedCommitmentCount: await confirmedCommitmentCount(participantId),
    }),
  };
}

/**
 * How close the old «وقّف»'s audit line sits to the lock it wrote. The mobile
 * route wrote both in one request — one transaction since #772, the line
 * straight after before it — so they are milliseconds apart; ten minutes only
 * absorbs a slow transaction, and is far from any later, separate revoke.
 */
const SELF_STOP_LINE_WINDOW_MS = 10 * 60_000;

/**
 * Whether an unmarked lock was the person's own «وقّف» (review of #883).
 *
 * Before the operator mark existed, `scripts/revoke-user.ts` and the old
 * mobile «وقّف» stamped the same `revokedAt`. What tells them apart is the
 * audit trail: since d7c8007d (2026-08-09) the mobile route always wrote
 * `revoked` / `revoke` with its lock, and the operator script never wrote a
 * line. So a lock is the person's only with that line beside it; with none
 * (or a line from another time) it is treated as the operator's, which only
 * ever errs towards keeping a stop in place.
 */
async function stoppedByTheAccount(participantId: string, revokedAt: string): Promise<boolean> {
  const lockedAt = Date.parse(revokedAt);
  return (await listAuditEvents(participantId)).some((event) => event.eventType === 'revoked'
    && event.reasonCode === 'revoke'
    && Math.abs(lockedAt - Date.parse(event.occurredAt)) <= SELF_STOP_LINE_WINDOW_MS);
}

/**
 * Quiet mode as it was before the old «وقّف» forced it on (owner decision
 * 2026-12-08). The trust record kept no copy, but every switch of quiet mode
 * wrote one `quiet_mode_changed` line and the switch only ever sends the
 * opposite of what it shows, from off at creation: an odd count of lines
 * before the lock means it was on. Unknown (no line) is off.
 */
async function quietModeBeforeLock(participantId: string, revokedAt: string): Promise<boolean> {
  const lockedAt = Date.parse(revokedAt);
  const switches = (await listAuditEvents(participantId)).filter((event) => event.eventType === 'quiet_mode_changed'
    && Date.parse(event.occurredAt) <= lockedAt).length;
  return switches % 2 === 1;
}

function operatorRevoked(): MobilePilotError {
  return new MobilePilotError('this account was stopped by an operator', 403, 'operator_revoked');
}

/** The answer once another request changed the account first. */
async function settledAfterRace(participantId: string) {
  const now = await readTrust(participantId);
  if (!now || now.deletedAt) throw new MobilePilotError('this account was deleted', 403, 'deleted');
  if (now.revokedBy === 'operator') throw operatorRevoked();
  return getMobilePilotTrust(participantId);
}

export interface ResumeRevokedAccountOptions {
  /** Test seam: runs after the lock was read, before anything is written. */
  readonly afterRead?: () => Promise<void>;
  /** Test seam: runs after suggestions were declined, before learning is. */
  readonly beforeLearning?: () => Promise<void>;
}

/**
 * «رجّع حسابي» — the way back for an account the old «وقّف» locked (QA v3).
 *
 * Before #873 the stop card sent `revoke`, which stamped `trust.revokedAt`, and
 * every route but export and deletion has refused the account since. No mobile
 * route stamps it any more, so this only ever undoes that old lock — never an
 * operator's (`revokedBy: 'operator'`, or an unmarked lock without the old
 * «وقّف»'s audit line): those answer 403 `operator_revoked`.
 *
 * The account comes back the way today's «وقّف» leaves one: the next-step and
 * pattern-learning consents are declined first (a yes given before the lock is
 * not silently back), then the stamp is cleared with its audit line in one
 * transaction that requires a live account. A failure before the clear leaves
 * the account locked and less switched on, never more.
 *
 * Each decline is written only while the account is still under the same
 * lock, checked in the transaction that writes it: a second press that read
 * the lock and lost the race to the first never turns off what the person
 * turned on once the account was live again.
 *
 * Deleted is not revoked: a deleted record is refused here, by the transaction
 * fence, and by `applyPilotTrustAction`. An account that is not revoked is
 * answered with its current state and nothing is written.
 */
export async function resumeRevokedAccount(participantId: string, options: ResumeRevokedAccountOptions = {}) {
  requirePilotParticipantId(participantId);
  const current = await readTrust(participantId);
  if (!current || current.deletedAt) throw new MobilePilotError('this account was deleted', 403, 'deleted');
  if (!current.revokedAt) return getMobilePilotTrust(participantId);
  if (current.revokedBy === 'operator' || !(await stoppedByTheAccount(participantId, current.revokedAt))) {
    throw operatorRevoked();
  }
  await options.afterRead?.();
  const lockedAt = current.revokedAt;
  const stillLocked = (user: unknown): boolean => {
    const trust = (user as { trust?: Partial<PilotTrustState> } | null)?.trust;
    return trust?.revokedAt === lockedAt && trust.revokedBy !== 'operator' && !trust.deletedAt;
  };
  const at = new Date().toISOString();
  const when = new Date(at);
  const declined = await setRecommendationConsentWhile(participantId, {
    state: 'declined', version: RECOMMENDATION_CONSENT_VERSION, at: when,
  }, stillLocked);
  if (!declined) return settledAfterRace(participantId);
  await options.beforeLearning?.();
  try {
    await setPersonalizationConsent(participantId, {
      state: 'declined', version: PERSONALIZATION_CONSENT_VERSION, at: when,
    }, { onlyWhile: stillLocked });
  } catch (error) {
    if (error instanceof PersonalizationWithdrawalSupersededError) return settledAfterRace(participantId);
    if (error instanceof PersonalizationWithdrawalBusyError) {
      throw new MobilePilotError('a deletion is still running', 503, 'purge_running');
    }
    if (error instanceof PersonalizationConsentNotRecordedError) {
      throw new MobilePilotError('consent could not be recorded', 503, 'consent_not_recorded');
    }
    throw error;
  }
  let trust: PilotTrustState;
  try {
    trust = await applyTrustAction(participantId, { type: 'resume', at, quietMode: await quietModeBeforeLock(participantId, lockedAt) }, {
      stampAtApply: true,
      audit: createPilotAuditEvent({
        version: 'v1',
        eventType: 'consent_changed',
        participantId,
        occurredAt: at,
        outcome: 'recorded',
        reasonCode: 'resume_account',
      }),
    });
  } catch (error) {
    if (error instanceof Error && /operator revocation/.test(error.message)) throw operatorRevoked();
    throw error;
  }
  return {
    success: true,
    participantId,
    trust,
    exposure: exposureFor(trust),
    whatKnows: buildWhatMaybeSitterKnows({
      trust,
      confirmedCommitmentCount: await confirmedCommitmentCount(participantId),
    }),
  };
}

export async function reportMobilePilotIncident(participantId: string, input: MobilePilotSource) {
  requirePilotParticipantId(participantId);
  const access = await resolveUserAccess(participantId, new Date().toISOString(), false);
  if (!access.trust) throw new MobilePilotError('participant is not admitted to this pilot instance', 403, access.decision.reason);
  const at = new Date().toISOString();
  const incident = createPilotTrustIncident({
    version: 'v1',
    incidentId: `incident-${randomUUID()}`,
    participantId,
    occurredAt: at,
    surface: input.surface as PilotTrustIncident['surface'],
    category: input.category as PilotTrustIncident['category'],
    severity: 'medium',
    status: 'open',
    ownerId: process.env.MAYBESITTER_PILOT_INCIDENT_OWNER_ID || 'pilot_owner',
    containmentCode: 'reported_for_review',
    resolutionCode: null,
  });
  await appendIncident(incident);
  await appendAudit(createPilotAuditEvent({
    version: 'v1',
    eventType: 'support_reported',
    participantId,
    occurredAt: at,
    outcome: 'recorded',
    reasonCode: incident.category,
  }));
  return {
    success: true,
    incidentId: incident.incidentId,
    status: incident.status,
  };
}
