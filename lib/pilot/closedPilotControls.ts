/**
 * Trust, consent and exposure for one user.
 *
 * ── The allowlist is gone (UC-1.0e, #144) ────────────────────────
 *
 * This module used to own the closed-pilot size bounds and the parser for
 * them: a 25–40 entry roster of hand-minted ids that
 * decided who was admitted at all. Identity is a Firebase account now and
 * anyone who signs in is a user, so membership is not a question this file
 * answers any more. What survives is everything that was always about the
 * person rather than the roster: their trust record, their consents, and the
 * exposure decision those imply.
 */
import { requireUserId } from '../storage/paths';

export type PilotStopReason =
  // No exposure decision produces `not_allowlisted` any more — the membership
  // branch that did is gone. The member survives because the staged-exposure
  // layer (`lib/release/exposure`) still refuses a participant outside the
  // *stage cohort* with that word, and both sides of that seam are pinned
  // against this union at compile time.
  | 'not_allowlisted'
  | 'wrong_instance'
  | 'consent_required'
  | 'quiet_mode'
  | 'revoked'
  | 'deleted'
  | 'feature_disabled'
  | 'kill_switch_active';

export interface PilotTrustState {
  version: 'v1';
  participantId: string;
  recommendationConsent: boolean;
  analyticsConsent: boolean;
  calendarConsent: boolean;
  /**
   * The shared calendar links (ICS feeds), a switch of their own since the
   * owner decision of 2026-12-08 (QA v3 V3-F19-04): until then the one
   * `calendarConsent` answered for the phone's calendar and the links alike.
   * Absent or null until the links are answered apart, and then they follow
   * `calendarConsent` (`icsConsentOf`): that is what every installed app,
   * which knows one calendar switch and sends `set_calendar_consent`, means by
   * it. Written only by an explicit `set_ics_consent`, or by the two-switch
   * app's `set_calendar_consent` with `keepLinks`; cleared back to null
   * (`clear_ics_consent`) by a disconnect, a revoke, a resume and a delete,
   * and from `true` by `set_calendar_consent` off without `keepLinks`.
   * Null rather than a missing key: Firestore merges nested maps, so a key
   * left out of a write would keep its old value.
   */
  icsConsent?: boolean | null;
  firstValueAt: string | null;
  quietMode: boolean;
  revokedAt: string | null;
  /**
   * Who stopped the account, when it was the operator (`scripts/revoke-user.ts`,
   * docs/operations/V03_PILOT_OPERATIONAL_DEPLOYMENT.md «Participant Revoke»).
   * Absent otherwise — never written as null — so every record that already
   * exists, and every answer the phone already parses, keeps its shape. An
   * operator's stop is an end of access the account cannot lift
   * (`resume` refuses it); the person's own old «وقّف» carried no mark.
   */
  revokedBy?: 'operator';
  deletedAt: string | null;
  updatedAt: string;
}

export type PilotTrustAction =
  | { type: 'grant_recommendation_consent'; at: string }
  | { type: 'set_recommendation_consent'; granted: boolean; at: string }
  | { type: 'set_analytics_consent'; granted: boolean; at: string }
  | { type: 'record_first_value'; at: string }
  /**
   * `keepLinks` is sent by the two-switch app only: the links' answer is
   * written down as it stands, in the same write, so the phone switch does not
   * move them. Every installed app sends no flag, and the links follow.
   */
  | { type: 'set_calendar_consent'; granted: boolean; at: string; keepLinks?: boolean }
  /** The shared calendar links' own switch (owner decision 2026-12-08). */
  | { type: 'set_ics_consent'; granted: boolean; at: string }
  /** Server-side only (calendar disconnect): the links follow the calendar again. */
  | { type: 'clear_ics_consent'; at: string }
  | { type: 'set_quiet_mode'; enabled: boolean; at: string }
  /** `by: 'operator'` only from `revokeAccountAsOperator` (lib/pilot/operatorRevoke.ts). */
  | { type: 'revoke'; at: string; by?: 'operator' }
  /**
   * «رجّع حسابي» (QA v3): clears a `revokedAt` stamped by the old «وقّف»
   * (before #873). Never reachable from `POST /api/mobile/pilot/trust`; only
   * `POST /api/mobile/account/resume` sends it, for the caller's own account.
   * `quietMode`: what quiet mode was before that stop forced it on (owner
   * decision 2026-12-08); unknown is off.
   */
  | { type: 'resume'; at: string; quietMode?: boolean }
  | { type: 'delete'; at: string };

export interface PilotExposureDecision {
  allowed: boolean;
  reason: 'authorized' | PilotStopReason;
}

export interface WhatMaybeSitterKnows {
  version: 'v1';
  participantId: string;
  confirmedCommitmentCount: number;
  recommendationConsent: boolean;
  analyticsConsent: boolean;
  calendarConnected: boolean;
  privateMessageIngestion: false;
  sensitiveInference: false;
  medicalProfile: false;
}

/**
 * The per-account audit stream's event types.
 *
 * Named once, because the interface and `createPilotAuditEvent`'s runtime check
 * used to carry the same list twice and nothing stopped them drifting apart.
 *
 * `profile_updated` and `memory_deleted` joined in UC-2.7a (#167). This stream
 * — not the domain event log — is where a non-domain record belongs: `events`
 * is replayed to rebuild commitments, and a routine answer has no business in
 * that replay. It is the same reasoning, and the same stream, that UC-2.1
 * (#161) records consent changes in.
 */
export const PILOT_AUDIT_EVENT_TYPES = [
  'exposure_checked',
  'consent_changed',
  'quiet_mode_changed',
  'revoked',
  'data_deleted',
  'support_reported',
  'profile_updated',
  'memory_deleted',
] as const;

export type PilotAuditEventType = (typeof PILOT_AUDIT_EVENT_TYPES)[number];

export interface PilotAuditEvent {
  version: 'v1';
  eventType: PilotAuditEventType;
  participantId: string;
  occurredAt: string;
  outcome: 'allowed' | 'blocked' | 'recorded';
  reasonCode: string;
}

export interface PilotTrustIncident {
  version: 'v1';
  incidentId: string;
  participantId: string;
  occurredAt: string;
  surface: 'capture' | 'recommendation' | 'calendar' | 'analytics' | 'account';
  category: 'reliability' | 'privacy' | 'safety' | 'consent' | 'other';
  severity: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'contained' | 'resolved';
  ownerId: string;
  containmentCode: string;
  resolutionCode: string | null;
}

const SAFE_CODE = /^[a-z0-9][a-z0-9_-]{1,63}$/;

function requireIsoTime(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) {
    throw new Error('timestamp must be UTC ISO time');
  }
}

/**
 * A participant id, which since UC-1.0e (#144) is a Firebase uid.
 *
 * This used to be `/^[a-z0-9][a-z0-9_-]{2,63}$/` — lowercase only, because the
 * ids were ours and we minted them in that shape. A Firebase uid is 28 mixed-
 * case characters, so that pattern rejected every real account. It delegates
 * to `requireUserId` (UC-1.0b, #141) instead, which is the same check the
 * storage layer applies to the path the record is written at: one definition
 * of "a usable id", not two that can disagree.
 *
 * It is a shape check, never an authorisation check. Admission is
 * `requireMobileUser`'s, and it is a signature.
 */
export function requirePilotParticipantId(value: string): string {
  return requireUserId(value);
}

/**
 * Whether the shared calendar links may be read and counted. A record written
 * before the links had their own switch answers with the calendar's.
 */
export function icsConsentOf(trust: { readonly calendarConsent?: unknown; readonly icsConsent?: unknown } | null | undefined): boolean {
  if (!trust) return false;
  return typeof trust.icsConsent === 'boolean' ? trust.icsConsent : trust.calendarConsent === true;
}

export function createPilotTrustState(participantId: string, at: string): PilotTrustState {
  requirePilotParticipantId(participantId);
  requireIsoTime(at);
  return {
    version: 'v1', participantId, recommendationConsent: false, analyticsConsent: false,
    calendarConsent: false, firstValueAt: null, quietMode: false, revokedAt: null,
    deletedAt: null, updatedAt: at,
  };
}

export function requirePilotTrustState(value: unknown): PilotTrustState {
  if (!value || typeof value !== 'object') throw new Error('pilot trust state must be an object');
  const state = value as PilotTrustState;
  if (state.version !== 'v1') throw new Error('unsupported pilot trust state version');
  requirePilotParticipantId(state.participantId);
  for (const field of ['recommendationConsent', 'analyticsConsent', 'calendarConsent', 'quietMode'] as const) {
    if (typeof state[field] !== 'boolean') throw new Error(`${field} must be boolean`);
  }
  for (const field of ['firstValueAt', 'revokedAt', 'deletedAt'] as const) {
    if (state[field] !== null) requireIsoTime(state[field]);
  }
  requireIsoTime(state.updatedAt);
  if (state.revokedBy !== undefined && state.revokedBy !== 'operator') throw new Error('revokedBy must be operator when present');
  if (state.icsConsent !== undefined && state.icsConsent !== null && typeof state.icsConsent !== 'boolean') throw new Error('icsConsent must be boolean or null when present');
  return {
    version: 'v1', participantId: state.participantId,
    recommendationConsent: state.recommendationConsent, analyticsConsent: state.analyticsConsent,
    calendarConsent: state.calendarConsent, ...(state.icsConsent !== undefined ? { icsConsent: state.icsConsent } : {}),
    firstValueAt: state.firstValueAt,
    quietMode: state.quietMode, revokedAt: state.revokedAt,
    ...(state.revokedBy === 'operator' ? { revokedBy: 'operator' as const } : {}),
    deletedAt: state.deletedAt,
    updatedAt: state.updatedAt,
  };
}

export function applyPilotTrustAction(state: PilotTrustState, action: PilotTrustAction): PilotTrustState {
  requireIsoTime(action.at);
  if (state.deletedAt) throw new Error('deleted pilot state cannot be changed');
  // An operator's stop over the person's own: still the operator's, so the
  // mark is added and the first `revokedAt` kept.
  const operatorOverStop = action.type === 'revoke' && action.by === 'operator' && Boolean(state.revokedAt);
  if (state.revokedAt && action.type !== 'delete' && action.type !== 'resume' && !operatorOverStop) {
    throw new Error('revoked pilot state can only be deleted or resumed');
  }
  if (action.type === 'resume' && state.revokedBy === 'operator') {
    throw new Error('an operator revocation cannot be resumed by the account');
  }
  // Nothing to bring back: a second resume racing the first changes nothing.
  if (action.type === 'resume' && !state.revokedAt) return state;
  // Recording a first value that is already recorded changes nothing, so it is
  // not a backdated write — it is a no-op, and the caller asked for a state
  // that already holds.
  //
  // Two confirms racing on separate instances both read `firstValueAt: null`
  // and both send this action. One commits; the other arrives with the earlier
  // timestamp and used to be rejected as backdated, which threw out of a
  // confirm whose commitment was already persisted and returned HTTP 400 for a
  // capture that had in fact been saved. #153's staging run caught it: eight
  // captures accepted, seven commitments reported.
  //
  // The rule itself stays. It is what stops a delayed `grant` from undoing a
  // later `revoke`, and that ordering still matters for every action that
  // actually changes something.
  if (action.type === 'record_first_value' && state.firstValueAt) return state;
  if (Date.parse(action.at) < Date.parse(state.updatedAt)) throw new Error('pilot trust actions cannot be backdated');

  switch (action.type) {
    case 'grant_recommendation_consent':
      return { ...state, recommendationConsent: true, updatedAt: action.at };
    case 'set_recommendation_consent':
      return { ...state, recommendationConsent: action.granted, updatedAt: action.at };
    case 'set_analytics_consent':
      return { ...state, analyticsConsent: action.granted, updatedAt: action.at };
    case 'record_first_value':
      return { ...state, firstValueAt: state.firstValueAt || action.at, updatedAt: action.at };
    case 'set_calendar_consent':
      // No first-value gate (UAT round 3, N9). The closed pilot refused a grant
      // before the account's first value; that rule is about when the product
      // may *ask*, and this action is only ever the person's own tap in
      // Settings, Trust or the calendar-feed screen. Refusing it left a new
      // account unable to connect its calendar at all. The revoke/delete and
      // backdating guards above still order it.
      // Unanswered links follow this switch, so an installed app with one
      // calendar switch turns the links off and on with it. The two-switch app
      // asks to keep them (`keepLinks`): their answer as it stands is written
      // down in this same write, so no other write can land between the two.
      // Without `keepLinks`, "off" is an installed app's one switch, which
      // means the links too: links pinned on go back to following it, so they
      // stop now even if a two-switch app on another phone pinned them (delta
      // review of #900). Links pinned off stay off, and "on" never touches
      // the answer, so no switch brings back links the person turned off.
      return {
        ...state,
        ...(action.keepLinks === true && typeof state.icsConsent !== 'boolean' ? { icsConsent: icsConsentOf(state) } : {}),
        ...(action.keepLinks !== true && !action.granted && state.icsConsent === true ? { icsConsent: null } : {}),
        calendarConsent: action.granted, updatedAt: action.at,
      };
    case 'set_ics_consent':
      return { ...state, icsConsent: action.granted, updatedAt: action.at };
    case 'clear_ics_consent':
      return { ...state, icsConsent: null, updatedAt: action.at };
    case 'set_quiet_mode':
      return { ...state, quietMode: action.enabled, updatedAt: action.at };
    case 'revoke':
      return {
        ...state, recommendationConsent: false, analyticsConsent: false, calendarConsent: false, icsConsent: null,
        quietMode: true, revokedAt: state.revokedAt ?? action.at, updatedAt: action.at,
        ...(action.by === 'operator' ? { revokedBy: 'operator' as const } : {}),
      };
    case 'resume':
      // Back to a working account, with nothing switched on that the person
      // did not turn on again themselves: the consents stay off. Quiet mode
      // goes back to what it was before the old revoke forced it on (owner
      // decision 2026-12-08); unknown is off, because it is what silences the
      // reminders of the person's own commitments (pushAccess).
      return {
        ...state, recommendationConsent: false, analyticsConsent: false, calendarConsent: false, icsConsent: null,
        quietMode: action.quietMode ?? false, revokedAt: null, updatedAt: action.at,
      };
    case 'delete':
      return {
        ...state, recommendationConsent: false, analyticsConsent: false, calendarConsent: false, icsConsent: null,
        quietMode: true, deletedAt: action.at, updatedAt: action.at,
      };
  }
}

/**
 * What this user may currently see.
 *
 * The `allowlist` parameter and its `not_allowlisted` branch are gone
 * (UC-1.0e, #144): every caller is an authenticated account, so there is no
 * roster left to be outside of. Order is unchanged, and it is deliberate —
 * `deleted` outranks `revoked`, an operator stop outranks a consent question,
 * and `consent_required` is last so that a user who simply has not been asked
 * yet is told that rather than something more alarming.
 */
export function decidePilotExposure(input: {
  trust: PilotTrustState;
  featureEnabled: boolean;
  killSwitchActive: boolean;
}): PilotExposureDecision {
  if (input.trust.deletedAt) return { allowed: false, reason: 'deleted' };
  if (input.trust.revokedAt) return { allowed: false, reason: 'revoked' };
  if (input.killSwitchActive) return { allowed: false, reason: 'kill_switch_active' };
  if (!input.featureEnabled) return { allowed: false, reason: 'feature_disabled' };
  if (input.trust.quietMode) return { allowed: false, reason: 'quiet_mode' };
  if (!input.trust.recommendationConsent) return { allowed: false, reason: 'consent_required' };
  return { allowed: true, reason: 'authorized' };
}

export function buildWhatMaybeSitterKnows(input: {
  trust: PilotTrustState;
  confirmedCommitmentCount: number;
}): WhatMaybeSitterKnows {
  if (!Number.isInteger(input.confirmedCommitmentCount) || input.confirmedCommitmentCount < 0) {
    throw new Error('confirmedCommitmentCount must be a non-negative integer');
  }
  return {
    version: 'v1', participantId: input.trust.participantId,
    confirmedCommitmentCount: input.confirmedCommitmentCount,
    recommendationConsent: input.trust.recommendationConsent,
    analyticsConsent: input.trust.analyticsConsent,
    calendarConnected: input.trust.calendarConsent,
    privateMessageIngestion: false, sensitiveInference: false, medicalProfile: false,
  };
}

export function createPilotAuditEvent(input: PilotAuditEvent): PilotAuditEvent {
  requireIsoTime(input.occurredAt);
  requirePilotParticipantId(input.participantId);
  if (!SAFE_CODE.test(input.reasonCode)) throw new Error('reasonCode must be a safe code');
  if (!(PILOT_AUDIT_EVENT_TYPES as readonly string[]).includes(input.eventType)) {
    throw new Error('unsupported pilot audit event type');
  }
  if (!['allowed', 'blocked', 'recorded'].includes(input.outcome)) throw new Error('unsupported pilot audit outcome');
  return {
    version: 'v1', eventType: input.eventType, participantId: input.participantId,
    occurredAt: input.occurredAt, outcome: input.outcome, reasonCode: input.reasonCode,
  };
}

export function createPilotTrustIncident(input: PilotTrustIncident): PilotTrustIncident {
  requireIsoTime(input.occurredAt);
  requirePilotParticipantId(input.participantId);
  for (const [name, value] of [
    ['incidentId', input.incidentId],
    ['ownerId', input.ownerId],
    ['containmentCode', input.containmentCode],
  ] as const) {
    if (!SAFE_CODE.test(value)) throw new Error(`${name} must be a safe code`);
  }
  if (input.resolutionCode !== null && !SAFE_CODE.test(input.resolutionCode)) {
    throw new Error('resolutionCode must be a safe code');
  }
  if (input.status === 'resolved' && input.resolutionCode === null) {
    throw new Error('resolved incidents require a resolutionCode');
  }
  if (!['capture', 'recommendation', 'calendar', 'analytics', 'account'].includes(input.surface)) {
    throw new Error('unsupported incident surface');
  }
  if (!['reliability', 'privacy', 'safety', 'consent', 'other'].includes(input.category)) {
    throw new Error('unsupported incident category');
  }
  if (!['low', 'medium', 'high', 'critical'].includes(input.severity)) throw new Error('unsupported incident severity');
  if (!['open', 'contained', 'resolved'].includes(input.status)) throw new Error('unsupported incident status');
  return {
    version: 'v1', incidentId: input.incidentId, participantId: input.participantId,
    occurredAt: input.occurredAt, surface: input.surface, category: input.category,
    severity: input.severity, status: input.status, ownerId: input.ownerId,
    containmentCode: input.containmentCode, resolutionCode: input.resolutionCode,
  };
}
