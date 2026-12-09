import { z } from 'zod';
import { Platform } from 'react-native';
import { apiBaseUrl } from '../config/env';
import { getAuthRepository, getIdToken, holdRevoked, refreshIdToken, signOutExpired, signOutForbidden } from './auth';
import {
  AccountChangedError,
  IcsFeedRefusedError,
  GoogleRefusedError,
  WeeklyBlockRefusedError,
  GoalPlanRefusedError,
  GOAL_PLAN_REASONS,
  type GoalPlanReason,
  PlanBuildRefusedError,
  ConfirmationRequiredError,
  ConflictError,
  ProposalChangedError,
  CurrencyRequiredError,
  DeviceCalendarLinkConflictError,
  WeekConflictError,
  ContractError,
  ForbiddenError,
  InvalidTransitionError,
  RecentLoginRequiredError,
  NetworkError,
  NotFoundError,
  ConversationNotFoundError,
  SuggestionUnavailableError,
  FeatureUnavailableError,
  CaptureConfirmRefusedError,
  CAPTURE_CONFIRM_CONFLICT_REASONS,
  CAPTURE_CONFIRM_FAILURE_CODES,
  PlanEditRefusedError,
  PlanProposalRefusedError,
  WeekEmptyDayError,
  ServerError,
  ServiceUnavailableError,
  ApiError,
  QuotaExceededError,
  InputTooLargeError,
  type QuotaScope,
  StaleCommitmentError,
  SuggestionScheduleChangedError,
  TimeoutError,
  UnauthorizedError,
  UnsupportedShareError,
  UploadTooLargeError,
  ValidationError,
  HeldChangedError,
  M5A_REFUSALS,
  M5aRefusedError,
  IcsItemChangedError,
  SlotRefusedError,
} from './errors';
import { mockResponseFor } from './mockAdapter';
import { commitmentSchema } from './schemas/common';
import { captureConfirmationSchema, captureProposalSchema, proposalChangedChatSchema, proposalChangedProposalSchema } from './schemas/capture';
import { planEditRejectedSchema, planProposalRejectedSchema, weekConflictSchema, weekEmptyDaySchema } from './schemas/plan';
import { icsFeedRefusalSchema, icsItemChangedSchema } from './schemas/icsFeeds';
import { googleRefusalSchema } from './schemas/google';
import { heldChangedSchema, slotRefusedSchema } from './schemas/m4b';
import { goalPlanSchema, goalPlanTimesSchema } from './schemas/goalPlan';

/**
 * One function every screen's data goes through.
 *
 * `fetch` with an `AbortController`, not axios: the platform already has an
 * HTTP client, and the only thing it lacks — a timeout — is four lines.
 *
 * ── Nothing here is logged ───────────────────────────────────────
 *
 * Not the token, not the body, not the response. A commitment title is the
 * most personal thing this app handles, and a `console.log` left in a client
 * puts it in the device log where any other process can read it. The rule is
 * blanket rather than careful, and `noLogging.test.ts` enforces it.
 */

export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * How long an upload may take (UC-3.0, #183).
 *
 * Sixty seconds, not fifteen. A JSON request is a few hundred bytes and
 * fifteen seconds of silence means the server is not going to answer; a share
 * can be a 15 MB PDF, and on a slow mobile connection that is a minute of a
 * perfectly healthy request. Timing it out at fifteen would make the app
 * unusable on exactly the network where sharing is most likely — and the user
 * would see "no connection" while their upload was two thirds done.
 */
export const UPLOAD_TIMEOUT_MS = 60_000;

// `PUT` joined in UC-2.1 (#161) and UC-2.7a (#167): a consent answer and a
// routine profile are both whole-resource writes, and both have to be safe
// to send twice — which is what lets #167 re-send after a failed sync
// without a replay queue.
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions<T> {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  schema: z.ZodType<T>;
  /** Expected success status from the route; creation routes commonly answer 201. */
  expectStatus?: number;
  signal?: AbortSignal;
  /**
   * The `ETag` a previous read returned, sent back as `If-Match` (#148).
   *
   * The server refuses with 409 `stale_commitment` when the commitment has
   * moved since. This is **echoed, never constructed**: the validator is
   * `updatedAt` plus a digest of the commitment, because two changes inside
   * one millisecond share an `updatedAt` and a stale write would slip through.
   * Its shape is the server's to change, so the client only ever repeats it.
   */
  ifMatch?: string;
  /**
   * Send only as this account (M4a, M4A-R2-REV-002). The bearer is fetched
   * asynchronously, so a request that started for account A could otherwise
   * go out with B's token after a switch. The signed-in uid is checked before
   * the token, after it, and after a 401 refresh; any other account and the
   * request is never sent (`AccountChangedError`).
   */
  asUid?: string;
  /**
   * How long to wait, when fifteen seconds is the wrong answer.
   *
   * For a request that does work on the server rather than a lookup: the
   * Gmail scan (up to twenty messages fetched, then the model) and the Drive
   * import (a file downloaded, then the model) take as long as a share upload
   * does, so they use `UPLOAD_TIMEOUT_MS` (CL6a review I2). Timing them out at
   * fifteen would show "no connection" for a read that was about to answer.
   */
  timeoutMs?: number;
  /**
   * Extra request headers. Only for headers a route requires beyond the
   * defaults — today the phone source secret (M5a R1.1b), which must never be
   * logged and is never put in a query or a body.
   */
  headers?: Record<string, string>;
}

/** Sent on every request by this build (M5a R1.1b). */
export const CALENDAR_CHOICE_HEADER = 'X-MaybeSitter-Calendar-Choice';

/**
 * This build can show a re-add as a guess to confirm (M5b-2b-2 REV-005). An
 * older build never says so, and the server then leaves re-add markers and
 * the suggestions they back out of every read and refuses them in claims —
 * so it goes on every request, the reads and the claims alike.
 *
 * `trial`: this build reads the first-month trial on the features list
 * (`trial` in `featureCapabilitiesSchema`). An older build's schema is strict
 * and would reject the key, so the server sends it only when asked.
 */
export const CLIENT_FEATURES_HEADER = 'X-MaybeSitter-Client-Features';
export const CLIENT_FEATURES = 'readd,gmail-scan-daily-limit,gmail-scan-bulk,gmail-scan-unanalysed,trial';

function url(path: string, query: RequestOptions<unknown>['query']): string {
  const base = (apiBaseUrl() ?? '').replace(/\/+$/, '');
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) search.set(key, String(value));
  }
  const suffix = search.toString();
  return `${base}${path}${suffix ? `?${suffix}` : ''}`;
}

interface RawResponse {
  status: number;
  body: unknown;
  /** The commitment's validator, for a later conditional write. */
  etag: string | null;
}

async function send(
  method: HttpMethod,
  target: string,
  body: unknown,
  token: string | null,
  signal: AbortSignal | undefined,
  ifMatch: string | undefined,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
  extraHeaders?: Record<string, string>,
): Promise<RawResponse> {
  // A caller that gave up while the token was being fetched or refreshed
  // aborted before the listener below existed; nothing may be sent for it
  // (M6A2-APP-006). Same answer as a cancellation in flight.
  if (signal?.aborted) throw new TimeoutError('the request was cancelled before it was sent');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // The caller's own cancellation (a screen unmounting) must also reach fetch.
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort);

  /*
   * `X-App-Platform` is the denominator of crash-free sessions (UC-4.4, #180).
   *
   * A Cloud Logging metric counts these requests per platform per day, and the
   * numerator comes from Crashlytics. That is the whole reason there is no
   * analytics SDK: a header the backend already receives is enough, and it
   * carries no user id, no device id and nothing to join on.
   */
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-App-Platform': Platform.OS,
    // This build can choose calendars (M5a R1.1b, M5A-R10-001): without the
    // header an enrolled account answers as it would to an older build, which
    // must never read the phone's calendars.
    [CALENDAR_CHOICE_HEADER]: '1',
    [CLIENT_FEATURES_HEADER]: CLIENT_FEATURES,
    ...(extraHeaders ?? {}),
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (ifMatch) headers['If-Match'] = ifMatch;

  try {
    const response = await fetch(target, {
      method,
      headers,
      // Spread rather than `body: undefined`: the app compiles with
      // exactOptionalPropertyTypes, and `RequestInit.body` does not admit it.
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: unknown = null;
    if (text !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        // A non-JSON body from a JSON API is a broken contract, not a server
        // error the user can retry into working.
        throw new ContractError(target, ['response body was not JSON']);
      }
    }
    return { status: response.status, body: parsed, etag: response.headers?.get('etag') ?? null };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    // An abort is either our timeout or the caller's cancellation; both are a
    // request that produced no answer, and the user sees the same thing.
    if (controller.signal.aborted) throw new TimeoutError('the request timed out');
    throw new NetworkError('the request did not reach the server');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

/** `{ error, reason }` out of a refusal body, without trusting its shape. */
function refusal(body: unknown): { message: string; reason: string | undefined; byOperator: boolean } {
  if (body && typeof body === 'object') {
    const record = body as { error?: unknown; reason?: unknown; revokedBy?: unknown };
    return {
      message: typeof record.error === 'string' ? record.error : 'request refused',
      reason: typeof record.reason === 'string' ? record.reason : undefined,
      // A `revoked` the team made (review of #883): the revoked screen offers no way back.
      byOperator: record.revokedBy === 'operator',
    };
  }
  return { message: 'request refused', reason: undefined, byOperator: false };
}

/**
 * A 409 the client can act on (#148).
 *
 * `stale_commitment` carries `current` — the commitment as it actually is —
 * because "somebody else changed this, here it is" is a different screen from
 * "your edit was refused". `invalid_transition` carries no payload: the move
 * itself was impossible.
 */
function conflictFor(body: unknown): Error {
  if (body && typeof body === 'object') {
    const record = body as { reason?: unknown; code?: unknown; current?: unknown };
    if (record.reason === 'currency_required' || record.code === 'currency_required') return new CurrencyRequiredError();
    if (record.reason === 'stale_commitment') {
      const current = commitmentSchema.safeParse(record.current);
      // A stale response whose `current` will not parse is a contract
      // failure, not a conflict: the screen cannot show what it cannot read.
      if (!current.success) {
        return new ContractError('stale_commitment.current', current.error.issues.map(issue => issue.code));
      }
      return new StaleCommitmentError(current.data);
    }
    // A capture proposal moved on (M2b). Parsed, not trusted: a payload that
    // does not match is a contract failure, not a conflict — the screen cannot
    // show a current version it cannot read.
    if (record.reason === 'proposal_changed') {
      const chat = proposalChangedChatSchema.safeParse(body);
      if (chat.success) return new ProposalChangedError({ kind: 'chat', answer: chat.data.answer, ...(chat.data.state ? { state: chat.data.state } : {}) });
      const proposal = proposalChangedProposalSchema.safeParse(body);
      if (proposal.success) {
        // The original receipt rides along when the proposal was already
        // confirmed (R4-001). Parsed; a receipt that does not parse is left out
        // rather than trusted, and the screen falls back to "confirmed elsewhere".
        const receipt = captureConfirmationSchema.safeParse(proposal.data.confirmation);
        return new ProposalChangedError({
          kind: 'proposal', proposal: proposal.data.proposal, state: proposal.data.state,
          ...(receipt.success && receipt.data.success ? { confirmation: receipt.data } : {}),
        });
      }
      return new ContractError('proposal_changed', [...(chat.error?.issues ?? []), ...(proposal.error?.issues ?? [])].map(issue => issue.code));
    }
    if (record.reason === 'invalid_transition') return new InvalidTransitionError();
    if (record.reason === 'suggestion_schedule_changed') return new SuggestionScheduleChangedError();
    // The device-calendar link route (UC-3.1, #185). Both reasons are answers
    // the sync service acts on rather than failures it reports.
    if (record.reason === 'calendar_link_owned_elsewhere' || record.reason === 'calendar_link_detached') {
      return new DeviceCalendarLinkConflictError(record.reason);
    }
    // The week's save (CL5b): the refusal carries the week to redraw from.
    // Parsed, not trusted; a body that does not match is a plain conflict.
    if (record.reason === 'already_planned' || record.reason === 'week_changed') {
      const refused = weekConflictSchema.safeParse(body);
      if (refused.success) return new WeekConflictError(refused.data.reason, refused.data.week);
    }
  }
  return new ConflictError(refusal(body).message);
}

/**
 * A 422 the screen can render beside the item it is about (#194, #195).
 *
 * Only `/api/mobile/plans/[date]/actions` answers 422: an edit's refusal is
 * `{ success, error, reason, itemId }`, an offer's is `{ success, error, reason }`.
 * Parsed rather than trusted: a body that
 * does not match is a contract the client was not built against, and guessing a
 * reason code out of it would put a sentence under the wrong item. That case
 * falls back to the generic refusal, which says nothing specific.
 */
function planEditRefusal(body: unknown, message: string): Error {
  // The same route refuses an offer (`accept_proposal` / `reject_proposal`)
  // with a reason and no `itemId` (#523, #611). Its reasons are disjoint from
  // an edit's, and it is about the offer rather than a row, so it has its own
  // error; without it both reasons flattened into "check it and try again".
  const proposal = planProposalRejectedSchema.safeParse(body);
  if (proposal.success) return new PlanProposalRefusedError(proposal.data.reason);
  // The week's save refusing an empty day, with the week to redraw (review of #4).
  const emptyDay = weekEmptyDaySchema.safeParse(body);
  if (emptyDay.success) return new WeekEmptyDayError(emptyDay.data.week);
  const parsed = planEditRejectedSchema.safeParse(body);
  if (!parsed.success) return new ValidationError(message);
  return new PlanEditRefusedError(parsed.data.reason, parsed.data.itemId ?? null);
}

/** WIRE-M4b's impact redraw refusal, parsed strictly: the proposal must be readable. */
const impactProposalChangedSchema = z.object({ success: z.literal(false), error: z.literal('proposal_changed'), proposal: captureProposalSchema }).strict();

function m4bConflict(body: unknown, path?: string): Error | null {
  if (!body || typeof body !== 'object') return null;
  const code = (body as { error?: unknown }).error;
  if (code === 'held_changed') {
    const parsed = heldChangedSchema.safeParse(body);
    return parsed.success ? new HeldChangedError(parsed.data.held) : null;
  }
  if (code === 'item_changed') {
    const parsed = icsItemChangedSchema.safeParse(body);
    return parsed.success ? new IcsItemChangedError(parsed.data.row) : null;
  }
  if (code === 'slot_taken' || code === 'slot_unverified' || code === 'slot_stale') {
    const parsed = slotRefusedSchema.safeParse(body);
    return parsed.success ? new SlotRefusedError(parsed.data.error, parsed.data.slots, parsed.data.complete) : null;
  }
  // The readiness answer's refusal (R2.2): the proposal as it is now.
  if (code === 'proposal_changed' && path === '/api/mobile/capture/impact') {
    const parsed = impactProposalChangedSchema.safeParse(body);
    if (parsed.success) return new ProposalChangedError({ kind: 'proposal', proposal: parsed.data.proposal, state: 'open' });
  }
  return null;
}

/** The confirm route's refusal body — `success: false` and a known code — or null. */
function captureConfirmRefusal(status: number, body: unknown, path?: string): CaptureConfirmRefusedError | null {
  // The confirm route's own 409s (M3b): a switch moved before the save, or the
  // key came back with another choice. Scoped by path — every other 409 keeps
  // its class — and by a closed list of reasons.
  if (status === 409 && path === '/api/mobile/capture/confirm' && body && typeof body === 'object') {
    const reason = (body as { reason?: unknown }).reason;
    const code = CAPTURE_CONFIRM_CONFLICT_REASONS.find(candidate => candidate === reason);
    if (code) return new CaptureConfirmRefusedError(code);
  }
  if (status !== 400 && status !== 404) return null;
  if (!body || typeof body !== 'object') return null;
  const record = body as { success?: unknown; failureCode?: unknown };
  if (record.success !== false || typeof record.failureCode !== 'string') return null;
  const code = CAPTURE_CONFIRM_FAILURE_CODES.find(candidate => candidate === record.failureCode);
  return code ? new CaptureConfirmRefusedError(code) : null;
}

/** Every Google route (CL6a) sits under this path, and only they answer with `GoogleRefusedError`. */
const GOOGLE_ROUTES = '/api/mobile/integrations/google';

/** The weekly fixed-block routes («ثابت أسبوعي»), which refuse with a `code`. */
const WEEKLY_BLOCK_ROUTES = '/api/mobile/weekly-blocks';

/**
 * The plan path's routes (M3a): `/goals/:id/plan…`, `/goals/:id/plans/…`,
 * `/goals/plans/upcoming` and `/goals/from-statement/…`. Only these answer
 * with a `GoalPlanRefusedError`; the goal execution routes beside them keep
 * the generic classes they always had.
 */
function isGoalPlanPath(path: string): boolean {
  return /^\/api\/mobile\/goals\/(?:[^/]+\/plans?(?:\/|$)|plans\/|from-statement\/)/.test(path);
}

function goalPlanRefusal(status: number, body: unknown): GoalPlanRefusedError | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const reason = GOAL_PLAN_REASONS.find(candidate => candidate === record.reason) as GoalPlanReason | undefined;
  if (!reason) return null;
  // The payloads are what the screen redraws from, so they are parsed; one
  // that does not parse is dropped, and the screen reads the plan again.
  const plan = goalPlanSchema.safeParse(record.plan);
  const times = goalPlanTimesSchema.safeParse(record.times);
  const classification = record.classification === 'event' || record.classification === 'task' || record.classification === 'thought'
    ? record.classification : undefined;
  return new GoalPlanRefusedError(reason, status, {
    ...(plan.success ? { plan: plan.data } : {}),
    ...(times.success ? { times: times.data } : {}),
    ...(typeof record.question === 'string' ? { question: record.question } : {}),
    ...(classification ? { classification } : {}),
    ...(typeof record.recovery === 'string' ? { recovery: record.recovery } : {}),
    ...(typeof record.currentGoalId === 'string' ? { currentGoalId: record.currentGoalId } : {}),
  });
}

/** «اعمل خطة اليوم» (image 2): the build route answers a closed reason when it cannot finish. */
/** The build's own reasons. Anything else (`date_out_of_range` is a 400) keeps its ordinary class. */
const PLAN_BUILD_REASONS = new Set(['build_unavailable', 'nothing_to_plan', 'model_unavailable', 'daily_cap_reached', 'offline']);

function planBuildRefusal(status: number, body: unknown): PlanBuildRefusedError | null {
  if (status < 400 || !body || typeof body !== 'object') return null;
  const record = body as { reason?: unknown; retryable?: unknown };
  if (typeof record.reason !== 'string' || !PLAN_BUILD_REASONS.has(record.reason)) return null;
  return new PlanBuildRefusedError(record.reason, record.retryable === true);
}

/** M5a's 409s (PLAN-M5a), scoped to its routes so no other 409 changes class. */
function m5aConflict(body: unknown, path?: string): Error | null {
  if (path === undefined || !body || typeof body !== 'object') return null;
  if (!path.startsWith('/api/mobile/calendar/') && !path.startsWith('/api/mobile/intelligence/added/')) return null;
  const record = body as { error?: unknown; currentEpoch?: unknown };
  const code = M5A_REFUSALS.find(item => item === record.error);
  if (code === undefined) return null;
  const epoch = typeof record.currentEpoch === 'number' && Number.isSafeInteger(record.currentEpoch) ? record.currentEpoch : null;
  return new M5aRefusedError(code, epoch);
}

function errorForStatus(status: number, body: unknown, path?: string): Error {
  const { message, reason } = refusal(body);
  // A switched-off module stays a FeatureUnavailableError on every path, so
  // the plan entries hide the way every other gated feature does.
  if (path !== undefined && isGoalPlanPath(path) && reason !== 'feature_unavailable') {
    const planRefusal = goalPlanRefusal(status, body);
    if (planRefusal) return planRefusal;
  }
  if (path !== undefined && /^\/api\/mobile\/plans\/[^/]+\/build$/.test(path) && reason !== 'feature_unavailable') {
    const buildRefusal = planBuildRefusal(status, body);
    if (buildRefusal) return buildRefusal;
  }
  // The calendar feed routes (UC-3.4, #188) answer with their own reason at
  // several statuses; the reason is what the screen needs, so it is kept. The
  // body is parsed rather than trusted, like every other refusal here.
  const icsRefusal = icsFeedRefusalSchema.safeParse(body);
  if (icsRefusal.success) return new IcsFeedRefusedError(icsRefusal.data.reason, icsRefusal.data.detail ?? null);
  // The Google routes (CL6a), the same way: a closed reason at 400, 403, 409,
  // 422, 502 or 503, which the generic classes below would flatten. Scoped by
  // path, because `calendar_consent_required` is also what the calendar feed
  // routes answer with the same three keys, and theirs is a ForbiddenError.
  if (path !== undefined && (path === GOOGLE_ROUTES || path.startsWith(`${GOOGLE_ROUTES}/`))) {
    const googleRefusal = googleRefusalSchema.safeParse(body);
    if (googleRefusal.success) return new GoogleRefusedError(googleRefusal.data.reason);
  }
  // The weekly-block routes answer `{ success: false, error, code }` at 400;
  // the code is what the screen needs (`overnight_not_supported` is said in
  // the person's language), so it is kept rather than flattened. Scoped by
  // path, like Google's: `confirmation_required` is also the deletion route's
  // reason, and that one is a ConfirmationRequiredError.
  if (status === 400 && path !== undefined && (path === WEEKLY_BLOCK_ROUTES || path.startsWith(`${WEEKLY_BLOCK_ROUTES}/`))) {
    const code = (body as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && /^[a-z_]{1,64}$/.test(code)) return new WeeklyBlockRefusedError(code);
  }
  // M4b's 409s carry their code in `error` (WIRE-M4b) and a body to redraw
  // from. Parsed, not trusted: a body that does not match falls through to the
  // generic conflict below.
  if (status === 409) {
    const m4b = m4bConflict(body, path);
    if (m4b) return m4b;
    const m5a = m5aConflict(body, path);
    if (m5a) return m5a;
  }
  // The readiness answer on an expired proposal (WIRE-M4b 410 `proposal_expired`):
  // the confirm's own "expired, go back and send it again", not a server fault.
  if (status === 410 && path === '/api/mobile/capture/impact') return new CaptureConfirmRefusedError('proposal_not_found');
  // A refused capture confirm keeps its `failureCode` (#252): the reason is
  // the sentence the person needs, and the 404/400 classes below drop it.
  const confirmRefusal = captureConfirmRefusal(status, body, path);
  if (confirmRefusal) return confirmRefusal;
  switch (status) {
    case 400:
      // The deletion route's own refusal, so the screen can say what to do
      // rather than showing a generic validation message (#149).
      if (reason === 'confirmation_required') return new ConfirmationRequiredError();
      return new ValidationError(message, reason);
    case 401:
      return new UnauthorizedError(message, reason);
    case 403:
      return new ForbiddenError(message, reason);
    case 404:
      // A module the server has switched off (`moduleGate.ts`). Not "gone":
      // it was never on, and it reads as a disabled feature does.
      if (reason === 'feature_unavailable') return new FeatureUnavailableError(message);
      // The capture chat's conversation is gone (expired, or not this
      // account's). The flow starts a new one with the same message, once.
      if (reason === 'conversation_not_found') return new ConversationNotFoundError(message);
      // An intelligence suggestion that can no longer be acted on (M5b-2b-1,
      // R4-003). Scoped to the suggestion routes: any other 404 stays ordinary.
      if (reason === 'suggestion_unavailable' && path !== undefined && path.startsWith('/api/mobile/intelligence/suggestions/')) {
        return new SuggestionUnavailableError(message);
      }
      return new NotFoundError(message);
    case 409:
      return conflictFor(body);
    case 422:
      return planEditRefusal(body, message);
    case 413:
      return new InputTooLargeError(
        typeof (body as { maxCharacters?: unknown })?.maxCharacters === 'number'
          ? (body as { maxCharacters: number }).maxCharacters
          : 20_000,
      );
    case 429:
      return quotaFor(body, message);
    case 503:
      return new ServiceUnavailableError(message, reason);
    default:
      return new ServerError(message, status);
  }
}

/**
 * A 429 from the model quota, or a plain one if the body says nothing (#181).
 *
 * The scope is trusted only when it is one of the four the contract names; an
 * unrecognised value falls back to `user_daily`, which is the answer that asks
 * the user to wait rather than blaming the service for something it may not
 * have done.
 */
function quotaFor(body: unknown, message: string): ApiError {
  const refusalBody = body as { scope?: unknown; retryAfterSeconds?: unknown } | null;
  const scopes: QuotaScope[] = ['user_daily', 'user_minute', 'global_daily', 'user_monthly'];
  const scope = scopes.find(candidate => candidate === refusalBody?.scope) ?? 'user_daily';
  const retryAfter = typeof refusalBody?.retryAfterSeconds === 'number' && refusalBody.retryAfterSeconds > 0
    ? Math.ceil(refusalBody.retryAfterSeconds)
    : 60;
  return new QuotaExceededError(scope, retryAfter, message);
}

/**
 * One file, as React Native's `FormData` takes it (UC-3.0, #183).
 *
 * A `{ uri, name, type }` descriptor rather than bytes, deliberately. React
 * Native's networking layer streams the file from disk, so a 15 MB share never
 * exists as a string or a base64 blob in the JS heap — and this module never
 * holds the user's shared content at all, which is what keeps `src/api/`'s "no
 * user content here" rule true for the one route that carries files.
 */
export interface UploadFile {
  /** A `file://` or `content://` uri the OS gave us. */
  uri: string;
  /**
   * The name the part carries.
   *
   * The server reads it once to guess a source and then drops it; it is not
   * logged, traced or returned. Pass the real name so that guess can work.
   */
  name: string;
  /**
   * The type the OS claimed. The server sniffs the bytes and refuses a part
   * whose declaration names a different specific format, so this is a hint
   * that can be wrong, never an assertion that is believed.
   */
  type: string;
}

export interface UploadOptions<T> {
  /** Text fields. `undefined` values are left out rather than sent as "undefined". */
  fields?: Record<string, string | undefined>;
  /** Files, all under the same field name. */
  files?: readonly UploadFile[];
  /** The field name the files are appended under. */
  fileField?: string;
  schema: z.ZodType<T>;
  expectStatus?: number;
  signal?: AbortSignal;
}

function formDataFor<T>(options: UploadOptions<T>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(options.fields ?? {})) {
    if (value !== undefined) form.append(key, value);
  }
  const field = options.fileField ?? 'files';
  for (const file of options.files ?? []) {
    // The React Native cast. RN's FormData accepts this descriptor and streams
    // the file; the DOM lib's types only know about `Blob`, and there is no
    // Blob here on purpose — see `UploadFile`.
    form.append(field, { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
  }
  return form;
}

/**
 * The upload's two extra refusals, then the shared table (UC-3.0, #183).
 *
 * 413 and 415 mean something specific here that they do not mean on a JSON
 * route: too many bytes rather than too many characters, and a file format this
 * product does not read. Everything else is the same failure it is everywhere.
 */
function uploadErrorForStatus(status: number, body: unknown): Error {
  if (status === 413) {
    const max = (body as { maxBytes?: unknown } | null)?.maxBytes;
    return new UploadTooLargeError(typeof max === 'number' && max > 0 ? max : 25 * 1024 * 1024);
  }
  if (status === 415) {
    return new UnsupportedShareError(refusal(body).reason ?? 'unsupported_media_type');
  }
  return errorForStatus(status, body);
}

async function sendUpload(
  target: string,
  form: FormData,
  token: string | null,
  signal: AbortSignal | undefined,
): Promise<RawResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-App-Platform': Platform.OS,
    [CALENDAR_CHOICE_HEADER]: '1',
    [CLIENT_FEATURES_HEADER]: CLIENT_FEATURES,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  // No `Content-Type`. The multipart boundary is generated by the platform when
  // it serialises the FormData, and a header set here would name a boundary the
  // body does not use — which the server reads as a truncated form.

  try {
    const response = await fetch(target, { method: 'POST', headers, body: form, signal: controller.signal });
    const text = await response.text();
    let parsed: unknown = null;
    if (text !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new ContractError(target, ['response body was not JSON']);
      }
    }
    return { status: response.status, body: parsed, etag: null };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    if (controller.signal.aborted) throw new TimeoutError('the upload timed out');
    throw new NetworkError('the upload did not reach the server');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * A `multipart/form-data` POST, on the same terms as `apiRequest`
 * (UC-3.0, #183).
 *
 * Same bearer, same one-forced-refresh-per-401, same sign-out on the second,
 * same status→error table, same Zod check on the way out. What differs is the
 * body, the timeout and one thing worth stating plainly:
 *
 * **It is not retried beyond the 401 refresh.** An upload that may or may not
 * have arrived is exactly the request #157 forbids replaying without the user
 * present — the difference here is that a replayed share costs the user a
 * second slice of their daily allowance and a second upload on their data plan.
 * The 401 retry survives because it is a request the server explicitly told us
 * it did not process.
 *
 * A fresh `FormData` is built for the retry rather than the first one reused:
 * a body that has been handed to `fetch` once has been consumed, and re-sending
 * it would upload zero bytes and be answered with a refusal about an empty form.
 */
export async function apiUpload<T>(path: string, options: UploadOptions<T>): Promise<T> {
  const target = url(path, undefined);
  const expected = options.expectStatus ?? 200;

  // Development only, exactly as `apiRequestTagged` does it, so a share screen
  // can be built against the committed fixture before a backend is reachable.
  const mocked = mockResponseFor('POST', path);
  let response: RawResponse = mocked
    ? { status: mocked.status, body: mocked.body, etag: null }
    : await sendUpload(target, formDataFor(options), await getIdToken(), options.signal);

  if (response.status === 401 && !mocked) {
    const fresh = await refreshIdToken();
    if (fresh) response = await sendUpload(target, formDataFor(options), fresh, options.signal);
    if (response.status === 401) {
      await signOutExpired();
      throw errorForStatus(401, response.body);
    }
  }

  if (response.status === 403) {
    const { reason, byOperator } = refusal(response.body);
    // `revoked` keeps the session for the revoked screen (C12.1); see `apiRequest`.
    if (reason === 'revoked') await holdRevoked(undefined, byOperator);
    else if (reason === 'deleted') await signOutForbidden(reason);
    throw errorForStatus(403, response.body);
  }

  if (response.status !== expected) throw uploadErrorForStatus(response.status, response.body);

  const parsed = options.schema.safeParse(response.body);
  if (!parsed.success) {
    // Paths and field names only, as everywhere else in this file.
    throw new ContractError(
      path,
      parsed.error.issues.map(issue => `${issue.path.join('.') || '<root>'}: ${issue.code}`),
    );
  }
  return parsed.data;
}

/** A parsed body plus the validator to send back on a conditional write. */
export interface TaggedResult<T> {
  data: T;
  etag: string | null;
}

export async function apiRequest<T>(
  method: HttpMethod,
  path: string,
  options: RequestOptions<T>,
): Promise<T> {
  return (await apiRequestTagged(method, path, options)).data;
}

export async function apiRequestTagged<T>(
  method: HttpMethod,
  path: string,
  options: RequestOptions<T>,
): Promise<TaggedResult<T>> {
  const target = url(path, options.query);
  const expected = options.expectStatus ?? 200;

  // Development only, and impossible in a release build three times over
  // (see ./mockAdapter.ts). Placed here so every endpoint, error type and
  // schema check below is exercised exactly as it is against a real server.
  const mocked = mockResponseFor(method, path, options.body);
  const stillTheAccount = () => {
    if (options.asUid !== undefined && getAuthRepository()?.currentUser()?.uid !== options.asUid) {
      throw new AccountChangedError(`the request was for another account: ${path}`);
    }
  };
  stillTheAccount();
  let response: RawResponse;
  if (mocked) {
    response = { status: mocked.status, body: mocked.body, etag: null };
  } else {
    const token = await getIdToken();
    stillTheAccount();
    response = await send(method, target, options.body, token, options.signal, options.ifMatch, options.timeoutMs, options.headers);
    // A's answer, arriving after B signed in, is not read at all: a 401 or a
    // 403 for A must never sign B out (M4A-R3-REV-002).
    stillTheAccount();
  }

  if (response.status === 401 && refusal(response.body).reason === 'recent_login_required') {
    // Before the refresh, and before any sign-out (#149).
    //
    // This 401 does not mean the credential is bad — it means `auth_time` is
    // older than the server's window for a destructive action. Refreshing an
    // ID token does **not** change `auth_time`, so the generic path below
    // would retry into the identical 401 and then sign the user out: a valid
    // session destroyed, and the user thrown out of the flow they were in.
    //
    // The caller re-authenticates with the user's own provider and asks again.
    throw new RecentLoginRequiredError();
  }

  if (response.status === 401) {
    // Exactly one forced refresh and one retry. Concurrent 401s share the
    // refresh (see ./auth.ts), so three parallel calls cause one round trip.
    const fresh = await refreshIdToken();
    stillTheAccount();
    if (fresh) {
      response = await send(method, target, options.body, fresh, options.signal, options.ifMatch, options.timeoutMs, options.headers);
      stillTheAccount();
    }
    if (response.status === 401) {
      // The session is genuinely over. Signing out here rather than letting
      // each screen decide is what makes "Please sign in again" appear once,
      // on the sign-in screen, instead of an error toast on every tab.
      await signOutExpired(options.asUid);
      throw errorForStatus(401, response.body);
    }
  }

  if (response.status === 403) {
    const { reason, byOperator } = refusal(response.body);
    // Neither can be recovered by retrying. A deleted account returns to
    // sign-in with the reason the user will be shown. A revoked one keeps its
    // session (C12.1): it may still export and delete its data, so the app is
    // replaced by the revoked screen rather than signed out.
    if (reason === 'revoked') await holdRevoked(options.asUid, byOperator);
    else if (reason === 'deleted') await signOutForbidden(reason, options.asUid);
    throw errorForStatus(403, response.body, path);
  }

  if (response.status !== expected) throw errorForStatus(response.status, response.body, path);

  const parsed = options.schema.safeParse(response.body);
  if (!parsed.success) {
    // Paths and field names only. The payload itself never leaves this
    // function — it holds the user's commitments.
    throw new ContractError(
      path,
      parsed.error.issues.map(issue => `${issue.path.join('.') || '<root>'}: ${issue.code}`),
    );
  }
  return { data: parsed.data, etag: response.etag };
}
