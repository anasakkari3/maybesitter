import { retryAfterSecondsFor } from '../../llm/usageGuard';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  GOAL_PLAN_CONFIRM_MAX_WRITES,
  type GoalPlan,
  type GoalPlanConfirmOutcome,
  type GoalPlanEdit,
  type GoalPlanKind,
  type GoalPlanPhase,
  type GoalPlanRhythm,
  type GoalPlanSlot,
  type GoalPlanSource,
  type GoalPlanSourceSpan,
  type GoalPlanStep,
  type GoalPlanTimes,
  type GoalPlanTimesStep,
  type GoalPlanWeeklyTiming,
  type StoredGoalPlanStatus,
} from '../../../src/contracts/v1/goalPlanContracts';
import { buildHabitDefinition, parseHabitDefinitionInput, type HabitDefinition, type HabitOccurrence } from '../../../src/contracts/v1/habitContracts';
import { GOAL_GRAPH_LINK_SCHEMA_VERSION, type GoalNodeLink } from '../../../src/contracts/v1/goalGraphContracts';
import { applyCommand, createEmptyDomainState, type Command, type DomainEvent, type DomainState } from '../../../src/domain/stateMachine';
import { toVertexSchema } from '../../../src/extraction/llm';
import { mapExtractionToCommand } from '../../../src/extraction/mapExtractionToCommand';
import type { ExtractionResult } from '../../../src/extraction/extractionTypes';
import { namesADate, goalStepLanguageOf, scriptFits, templateGoalSteps, type GoalStepLanguage } from '../../goalGraph/goalStepPlan';
import { ARABIC_STEP_EXAMPLES, LANGUAGE_NAMES } from './goalStepModel';
import { goalNodeLinkIdFor } from '../../goalGraph/linkStore';
import { shareLlmProvider } from '../../llm/shareProvider';
import { wrapUntrustedShared } from '../share/shareTypes';
import { planningInputDigest } from '../../planning/scheduler';
import type { TimeInterval } from '../../../src/contracts/v1/planningContracts';
import { addCivilDays } from '../dailyPlan/dailyPlanService';
import { atLocal, candidateMinutes, commitmentCandidates, dayContexts, exactSlot, type DayContext } from '../../planning/freeSlots';
import { localDateOf } from '../dailyPlan/planSettings';
import { readCurrentPlan } from '../dailyPlan/planRefresh';
import { DEFAULT_MOBILE_TIMEZONE } from './time';
import { readOwnedMemory, createManualMemoryIdempotent, MemoryNotFoundError, MAX_MEMORY_CONTENT_LENGTH } from './memoryService';
import { loadDomainState, writeDomainDiff } from './participantState';
import {
  COMMITMENTS,
  GOAL_GRAPH_LINKS,
  GOAL_LINEAGES,
  GOAL_PLAN_CLAIMS,
  GOAL_PLAN_OUTCOMES,
  GOAL_PLANS,
  GOAL_PLAN_TIMES,
  GOAL_STATEMENT_ACCEPTS,
  GOAL_STATEMENT_PREVIEWS,
  HABITS,
  HABIT_OCCURRENCES,
  MEMORY,
  docIdForKey,
  getStorage,
  requireDocId,
  userCol,
  userDoc,
  userSubDoc,
  type StorageAdapter,
  type StorageReader,
  type StorageTransaction,
} from '../../storage';
import type { UserDocument } from '../../storage/userDocument';
import { liveAccount, requireLiveAccount } from '../../account/accountLiveness';
import { createHabitServices, removeHabitWithOccurrences } from '../habits/habitService';

/**
 * The account deletion fence (#772), read first in every transaction here that
 * writes under `users/{uid}`: a goal plan, its times, its claim or a statement
 * preview written after account deletion would re-create the person's goal
 * under an account they deleted. Throws `AccountUnavailableError`, which the
 * goal routes answer 403 `deleted`.
 */
const fence = (tx: StorageTransaction, uid: string): Promise<unknown> => requireLiveAccount(tx, uid);

const CLAIM_LEASE_MS = 120_000;
const PREVIEW_TTL_MS = 30 * 60_000;
const MAX_EDITS = 60;
const MAX_REMOVED = 20;
const MAX_STEPS = 12;
const INITIAL_MODEL_MAX_STEPS = 10;

type StoredInstant = string | Date | { toDate(): Date };

/** Firestore returns a Timestamp for Date fields; memory storage keeps a Date/string. */
function storedInstantMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') return Date.parse(value);
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    try { return (value as { toDate(): Date }).toDate().getTime(); } catch { return Number.NaN; }
  }
  return Number.NaN;
}

export class GoalPlanApiError extends Error {
  constructor(readonly status: number, readonly reason: string, readonly extra: Record<string, unknown> = {}) {
    super(reason);
    this.name = 'GoalPlanApiError';
  }
}

interface InternalStep extends GoalPlanStep {
  sourceSpans: GoalPlanSourceSpan[];
  inferred: boolean;
}

interface RemovedInternal {
  step: InternalStep;
  priorOrder: number;
}

interface StoredGoalPlan {
  schemaVersion: 'goal-plan-v1';
  planId: string;
  lineageId: string;
  goalId: string;
  revision: number;
  status: StoredGoalPlanStatus;
  source: GoalPlanSource;
  horizon: 'days' | 'weeks';
  language: GoalPlan['language'];
  summary: { goalText: string };
  steps: InternalStep[];
  removed: RemovedInternal[];
  editCount: number;
  anchor?: { localDate: string; timezone: string };
  pendingLaterSteps: Array<{ weekIndex: number; stepIds: string[]; weekStartsAt: string }>;
  pendingWeekStartsAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface GoalLineage {
  lineageId: string;
  state: 'active' | 'deleting';
  currentGoalId: string;
  activeDraftPlanId: string | null;
  latestConfirmedPlanId: string | null;
  updatedAt: string;
}

interface GenerationClaim {
  claimId: string;
  lineageId: string;
  goalId: string;
  idempotencyKey: string;
  replacesPlanId?: string;
  state: 'claimed' | 'done' | 'lost';
  reservedUntil: StoredInstant;
  planId?: string;
  reason?: string;
}

interface StoredTimes extends GoalPlanTimes {
  lineageId: string;
  goalId: string;
  inputsDigest: string;
  invalidated: boolean;
  weekIndex?: number;
  createdAt: string;
  updatedAt: string;
}

interface StoredOutcome extends Omit<GoalPlanConfirmOutcome, 'receipt'> {
  outcomeId: string;
  lineageId: string;
  goalId: string;
  requestDigest: string;
  planId: string;
  projection: 'pending' | 'complete';
  affectedDates: string[];
  createdAt: string;
}

interface StatementPreview {
  summaryId: string;
  revision: number;
  understood: { goalText: string };
  locale: string;
  expiresAt: StoredInstant;
}

interface StatementAcceptReceipt {
  fingerprint: string;
  goalId: string;
  createdAt: string;
}

function path(uid: string, collection: string, id: string): string {
  return userSubDoc(uid, collection, requireDocId(id));
}

function linePath(uid: string, goalId: string): string {
  return path(uid, GOAL_LINEAGES, docIdForKey(`goal-lineage:${goalId}`));
}

function planPath(uid: string, planId: string): string { return path(uid, GOAL_PLANS, planId); }
function timesPath(uid: string, timesId: string): string { return path(uid, GOAL_PLAN_TIMES, timesId); }
function optionalTimesPath(uid: string, timesId: string): string | null {
  try { return timesPath(uid, timesId); } catch { return null; }
}
function outcomePath(uid: string, key: string): string { return path(uid, GOAL_PLAN_OUTCOMES, docIdForKey(`goal-plan-outcome:${key}`)); }
function claimPath(uid: string, lineageId: string): string { return path(uid, GOAL_PLAN_CLAIMS, docIdForKey(`goal-plan-claim:${lineageId}`)); }

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function apiError(status: number, reason: string, extra: Record<string, unknown> = {}): never {
  throw new GoalPlanApiError(status, reason, extra);
}

function publicPlan(stored: StoredGoalPlan): GoalPlan {
  if (stored.status === 'superseded') throw new Error('a superseded goal plan cannot be returned on the wire');
  return {
    planId: stored.planId,
    goalId: stored.goalId,
    revision: stored.revision,
    status: stored.status,
    source: stored.source,
    horizon: stored.horizon,
    language: stored.language,
    summary: stored.summary,
    steps: stored.steps.map(({ sourceSpans: _sourceSpans, inferred: _inferred, ...step }) => step),
    removedSteps: stored.removed.map(({ step }) => ({ stepId: step.stepId, title: step.title })),
  };
}

function phaseRank(phase: GoalPlanPhase): number {
  return (phase.unit === 'day' ? 0 : 10_000) + phase.index;
}

function normalizeSteps(steps: InternalStep[], previous: InternalStep[]): InternalStep[] {
  const predecessor = new Map(previous.map((step, index) => [step.stepId, previous[index - 1]?.stepId ?? null]));
  return [...steps]
    .sort((a, b) => phaseRank(a.phase) - phaseRank(b.phase) || a.order - b.order)
    .map((step, index, sorted) => ({
      ...step,
      order: index + 1,
      buildsOn: index === 0 || predecessor.get(step.stepId) !== (sorted[index - 1]?.stepId ?? null) ? null : step.buildsOn,
    }));
}

function validatePhase(value: unknown, horizon: 'days' | 'weeks'): GoalPlanPhase | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const unit = horizon === 'days' ? 'day' : 'week';
  return raw.unit === unit && Number.isInteger(raw.index) && (raw.index as number) >= 1
    ? { unit, index: raw.index as number } : null;
}

function validateRhythm(value: unknown): GoalPlanRhythm | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (!Number.isInteger(raw.timesPerWeek) || (raw.timesPerWeek as number) < 1 || (raw.timesPerWeek as number) > 7) return undefined;
  if (raw.timeOfDay !== undefined && !['morning', 'afternoon', 'evening'].includes(String(raw.timeOfDay))) return undefined;
  return { timesPerWeek: raw.timesPerWeek as number, ...(raw.timeOfDay ? { timeOfDay: raw.timeOfDay as GoalPlanRhythm['timeOfDay'] } : {}) };
}

function namesUnstatedPerson(title: string, goalText: string): boolean {
  const captures = [/(?:مع|لـ|اسأل|احكي مع)\s+([\u0621-\u064A]{2,})/g, /\b(?:with|ask|call)\s+([A-Z][a-z]{1,30})\b/g, /(?:עם|שאל(?:י)? את)\s+([\u05D0-\u05EA]{2,})/g];
  for (const pattern of captures) {
    for (const match of Array.from(title.matchAll(pattern))) if (!goalText.includes(match[1]!)) return true;
  }
  return false;
}

/**
 * The model's plan, kept to what may be shown. A step in another language than
 * the goal's is dropped, and an explanation in one is left out (live Gemini,
 * 2026-10-24: every step of an Arabic goal came back in English). `wrongLanguage`
 * says the plan fell short only because of that — the template, not "rephrase".
 */
function validateModelPlan(raw: unknown, goalText: string, language: GoalStepLanguage): { horizon: 'days' | 'weeks'; steps: InternalStep[] } | { wrongLanguage: true } | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if ((value.horizon !== 'days' && value.horizon !== 'weeks') || !Array.isArray(value.steps)) return null;
  const horizon = value.horizon;
  const accepted: InternalStep[] = [];
  let droppedForLanguage = 0;
  for (const candidate of value.steps.slice(0, INITIAL_MODEL_MAX_STEPS)) {
    if (!candidate || typeof candidate !== 'object') continue;
    const item = candidate as Record<string, unknown>;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const phase = validatePhase(item.phase, horizon);
    const kind = item.kind;
    const durationMinutes = item.durationMinutes;
    if (!title || Array.from(title).length > 120 || namesADate(title) || namesUnstatedPerson(title, goalText)) continue;
    if ((kind !== 'commitment' && kind !== 'habit') || !phase || !Number.isInteger(durationMinutes)
      || (durationMinutes as number) < 5 || (durationMinutes as number) > 480) continue;
    const rhythm = kind === 'habit' ? validateRhythm(item.rhythm) : undefined;
    if (kind === 'habit' && !rhythm) continue;
    // Counted only for a step that would otherwise be kept: the 503 says the
    // plan fell short for its language alone (inspection GP-LANGUAGE-006).
    if (!scriptFits(title, language)) { droppedForLanguage += 1; continue; }
    const inLanguage = (text: unknown): string | null => (typeof text === 'string' && scriptFits(text, language) ? text : null);
    const buildsOn = inLanguage(item.buildsOn);
    const expectedOutcome = inLanguage(item.expectedOutcome);
    const spans = Array.isArray(item.sourceSpans) ? item.sourceSpans.flatMap((span): GoalPlanSourceSpan[] => {
      if (!span || typeof span !== 'object') return [];
      const s = span as Record<string, unknown>;
      return Number.isInteger(s.start) && Number.isInteger(s.end) && typeof s.text === 'string'
        && (s.start as number) >= 0 && (s.end as number) >= (s.start as number)
        && goalText.slice(s.start as number, s.end as number) === s.text
        ? [{ start: s.start as number, end: s.end as number, text: s.text }] : [];
    }) : [];
    accepted.push({
      stepId: randomUUID(), order: accepted.length + 1, phase, title, kind,
      // One sitting is at most two hours (V3-F22-03): the model proposed
      // 5–7 hour blocks. A longer step is offered as a two-hour session.
      durationMinutes: Math.min(durationMinutes as number, MAX_GOAL_SESSION_MINUTES), ...(rhythm ? { rhythm } : {}), buildsOn,
      expectedOutcome, origin: 'model', sourceSpans: spans, inferred: item.inferred === true,
    });
  }
  if (accepted.length < 3) return accepted.length + droppedForLanguage >= 3 ? { wrongLanguage: true } : null;
  return { horizon, steps: normalizeSteps(accepted, accepted) };
}

const MODEL_SCHEMA = {
  type: 'object', required: ['horizon', 'steps'], properties: {
    horizon: { type: 'string', enum: ['days', 'weeks'] },
    steps: { type: 'array', items: { type: 'object', required: ['title', 'kind', 'phase', 'durationMinutes', 'buildsOn', 'expectedOutcome', 'sourceSpans', 'inferred'], properties: {
      title: { type: 'string' }, kind: { type: 'string', enum: ['commitment', 'habit'] },
      phase: { type: 'object', required: ['unit', 'index'], properties: { unit: { type: 'string', enum: ['day', 'week'] }, index: { type: 'integer' } } },
      durationMinutes: { type: 'integer' }, rhythm: { type: 'object', properties: { timesPerWeek: { type: 'integer' }, timeOfDay: { type: 'string', enum: ['morning', 'afternoon', 'evening'] } } },
      buildsOn: { type: ['string', 'null'] }, expectedOutcome: { type: ['string', 'null'] },
      sourceSpans: { type: 'array', items: { type: 'object', required: ['start', 'end', 'text'], properties: { start: { type: 'integer' }, end: { type: 'integer' }, text: { type: 'string' } } } },
      inferred: { type: 'boolean' },
    } } },
  },
} as const;

/** The instructions, in the goal's own language (the model answered an Arabic goal in English when none was named). */
export function goalPlanSystemPrompt(language: GoalStepLanguage): string {
  return [
    'Turn the goal into 3 to 10 ordered concrete steps. Use relative day/week phases only. Never invent a calendar date or person. Return the requested JSON shape.',
    `Write every title, expectedOutcome and buildsOn in ${LANGUAGE_NAMES[language]}.`,
    ...(language === 'ar' ? [ARABIC_STEP_EXAMPLES] : []),
  ].join('\n');
}

async function modelPlan(uid: string, goalText: string, language: GoalStepLanguage): Promise<{ horizon: 'days' | 'weeks'; steps: InternalStep[] }> {
  try {
    const response = await shareLlmProvider(uid, { purpose: 'goal_decomposition' })({
      system: goalPlanSystemPrompt(language),
      parts: [wrapUntrustedShared(goalText)], responseSchema: toVertexSchema(MODEL_SCHEMA), maxOutputTokens: 2_048, retry: false,
    });
    const validated = validateModelPlan(JSON.parse(response.text), goalText, language);
    // Steps in another language are the model's failure, not the goal's: the
    // template is offered, never "say it differently".
    if (validated && 'wrongLanguage' in validated) apiError(503, 'model_unavailable', { recovery: 'template' });
    if (!validated) apiError(422, 'no_steps');
    return validated as { horizon: 'days' | 'weeks'; steps: InternalStep[] };
  } catch (error) {
    if (error instanceof GoalPlanApiError) throw error;
    const reason = (error as { reason?: unknown })?.reason;
    // A spent month says so, with the monthly scope the app's quota parser
    // trusts; every other cap keeps the daily answer it always had.
    if (reason === 'cost_cap:user_monthly') {
      apiError(429, 'monthly_cap_reached', { scope: 'user_monthly', retryAfterSeconds: retryAfterSecondsFor('user_monthly', new Date()) });
    }
    if (typeof reason === 'string' && reason.startsWith('cost_cap:')) apiError(429, 'daily_cap_reached');
    apiError(503, 'model_unavailable', { recovery: 'template' });
  }
}

function templatePlan(goalText: string, language: string): { horizon: 'weeks'; steps: InternalStep[] } {
  const steps = templateGoalSteps(goalText, goalStepLanguageOf(goalText, language)).slice(0, 3).map((step, index): InternalStep => ({
    stepId: randomUUID(), order: index + 1, phase: { unit: 'week', index: index + 1 }, title: step.title,
    kind: step.suggestedAs, durationMinutes: step.durationMinutes ?? (step.suggestedAs === 'habit' ? 30 : 20),
    ...(step.suggestedAs === 'habit' ? { rhythm: { timesPerWeek: 3 } } : {}),
    buildsOn: null, expectedOutcome: null, origin: 'template', sourceSpans: [], inferred: true,
  }));
  return { horizon: 'weeks', steps };
}

async function lineageFor(reader: StorageReader, uid: string, goalId: string): Promise<GoalLineage | null> {
  return reader.get<GoalLineage>(linePath(uid, goalId));
}

async function requireCurrentGoal(reader: StorageReader, uid: string, goalId: string): Promise<GoalLineage> {
  const lineage = await lineageFor(reader, uid, goalId);
  if (lineage?.state === 'deleting') apiError(410, 'gone');
  if (lineage && lineage.currentGoalId !== goalId) apiError(409, 'goal_superseded', { currentGoalId: lineage.currentGoalId });
  return lineage ?? { lineageId: goalId, state: 'active', currentGoalId: goalId, activeDraftPlanId: null, latestConfirmedPlanId: null, updatedAt: new Date().toISOString() };
}

async function ownedGoal(uid: string, goalId: string, storage: StorageAdapter) {
  try {
    const goal = await readOwnedMemory(uid, goalId, { storage });
    if (goal.kind !== 'goal' || goal.status !== 'active') apiError(410, 'gone');
    return goal;
  } catch (error) {
    if (error instanceof GoalPlanApiError) throw error;
    if (error instanceof MemoryNotFoundError) apiError(404, 'goal_not_found');
    throw error;
  }
}

async function waitForClaim(uid: string, lineageId: string, claimId: string, storage: StorageAdapter): Promise<StoredGoalPlan | null> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const claim = await storage.get<GenerationClaim>(claimPath(uid, lineageId));
    if (claim?.state === 'done' && claim.planId) return storage.get<StoredGoalPlan>(planPath(uid, claim.planId));
    await new Promise((resolve) => setImmediate(resolve));
  }
  return null;
}

export async function generateGoalPlan(uid: string, goalId: string, input: { idempotencyKey: string; source?: 'template' }, storage = getStorage()): Promise<GoalPlan> {
  const goal = await ownedGoal(uid, goalId, storage);
  const now = new Date();
  const nowIso = now.toISOString();
  const claim = await storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    const lineage = await requireCurrentGoal(tx, uid, goalId);
    const existing = await tx.get<GenerationClaim>(claimPath(uid, lineage.lineageId));
    // The same request again (a lost reply, QA v3 V3-F22-02): the plan this
    // key made is the answer, not a 409. A regenerate's claim names the plan
    // it replaced, so a generate key can never replay one.
    if (existing?.state === 'done' && existing.planId && !existing.replacesPlanId
      && existing.idempotencyKey === input.idempotencyKey) {
      const made = await tx.get<StoredGoalPlan>(planPath(uid, existing.planId));
      if (made) return { kind: 'replay' as const, plan: made };
    }
    if (lineage.activeDraftPlanId) {
      const current = await tx.get<StoredGoalPlan>(planPath(uid, lineage.activeDraftPlanId));
      if (current) return { kind: 'existing' as const, plan: current };
    }
    if (existing?.state === 'done' && existing.planId) {
      const current = await tx.get<StoredGoalPlan>(planPath(uid, existing.planId));
      if (current) return { kind: 'existing' as const, plan: current };
    }
    if (existing?.state === 'claimed' && storedInstantMs(existing.reservedUntil) > now.getTime()) {
      return { kind: 'waiting' as const, claimId: existing.claimId, lineageId: lineage.lineageId };
    }
    const claimId = randomUUID();
    tx.set<GenerationClaim>(claimPath(uid, lineage.lineageId), {
      claimId, lineageId: lineage.lineageId, goalId, idempotencyKey: input.idempotencyKey,
      state: 'claimed', reservedUntil: new Date(now.getTime() + CLAIM_LEASE_MS).toISOString(),
    });
    tx.set<GoalLineage>(linePath(uid, goalId), { ...lineage, updatedAt: nowIso });
    return { kind: 'claimed' as const, claimId, lineage };
  });
  if (claim.kind === 'replay') return publicPlan(claim.plan);
  if (claim.kind === 'existing') apiError(409, 'stale', { plan: publicPlan(claim.plan) });
  if (claim.kind === 'waiting') {
    const settled = await waitForClaim(uid, claim.lineageId, claim.claimId, storage);
    if (settled) return publicPlan(settled);
    apiError(409, 'stale');
  }
  let generated: { horizon: 'days' | 'weeks'; steps: InternalStep[] };
  let source: GoalPlanSource;
  try {
    if (input.source === 'template') { generated = templatePlan(goal.content, goal.language); source = 'template'; }
    else { generated = await modelPlan(uid, goal.content, goalStepLanguageOf(goal.content, goal.language)); source = 'model'; }
  } catch (error) {
    await storage.runTransaction(async (tx) => {
      await fence(tx, uid);
      const active = await tx.get<GenerationClaim>(claimPath(uid, claim.lineage.lineageId));
      if (active?.claimId === claim.claimId && active.state === 'claimed') {
        tx.set<GenerationClaim>(claimPath(uid, claim.lineage.lineageId), { ...active, state: 'lost', reservedUntil: nowIso });
      }
    });
    throw error;
  }
  const planId = randomUUID();
  const stored: StoredGoalPlan = {
    schemaVersion: 'goal-plan-v1', planId, lineageId: claim.lineage.lineageId, goalId, revision: 1,
    status: 'draft', source, horizon: generated.horizon, language: goal.language,
    summary: { goalText: goal.content }, steps: generated.steps, removed: [], editCount: 0,
    pendingLaterSteps: [], createdAt: nowIso, updatedAt: nowIso,
  };
  const result = await storage.runTransaction(async (tx) => {
    const [currentClaim, lineage] = await Promise.all([
      tx.get<GenerationClaim>(claimPath(uid, claim.lineage.lineageId)),
      requireCurrentGoal(tx, uid, goalId),
      fence(tx, uid),
    ]);
    if (!currentClaim || currentClaim.claimId !== claim.claimId || currentClaim.state !== 'claimed') return null;
    if (lineage.activeDraftPlanId) return tx.get<StoredGoalPlan>(planPath(uid, lineage.activeDraftPlanId));
    tx.set(planPath(uid, planId), stored);
    tx.set<GoalLineage>(linePath(uid, goalId), { ...lineage, activeDraftPlanId: planId, updatedAt: nowIso });
    tx.set<GenerationClaim>(claimPath(uid, lineage.lineageId), { ...currentClaim, state: 'done', planId });
    return stored;
  });
  if (!result) apiError(409, 'stale');
  return publicPlan(result!);
}

async function currentPlanForMutation(tx: StorageTransaction, uid: string, goalId: string, planId: string, allowConfirmed = false): Promise<{ lineage: GoalLineage; plan: StoredGoalPlan }> {
  const lineage = await requireCurrentGoal(tx, uid, goalId);
  const plan = await tx.get<StoredGoalPlan>(planPath(uid, planId));
  if (!plan) apiError(404, 'goal_not_found');
  if (plan.goalId !== lineage.currentGoalId) apiError(409, 'goal_superseded', { currentGoalId: lineage.currentGoalId });
  const active = lineage.activeDraftPlanId === planId || (allowConfirmed && lineage.latestConfirmedPlanId === planId);
  if (!active || plan.status === 'superseded') apiError(409, 'stale', { ...(lineage.activeDraftPlanId ? { plan: await tx.get(planPath(uid, lineage.activeDraftPlanId)) } : {}) });
  return { lineage, plan };
}

export async function readGoalPlan(uid: string, goalId: string, storage = getStorage()) {
  await ownedGoal(uid, goalId, storage);
  if (!await reconcilePendingGoalPlanProjections(uid, undefined, storage, goalId)) {
    apiError(503, 'projection_pending', { retryable: true });
  }
  const lineage = await requireCurrentGoal(storage, uid, goalId);
  const draft = lineage.activeDraftPlanId ? await storage.get<StoredGoalPlan>(planPath(uid, lineage.activeDraftPlanId)) : null;
  const confirmedPlan = lineage.latestConfirmedPlanId ? await storage.get<StoredGoalPlan>(planPath(uid, lineage.latestConfirmedPlanId)) : null;
  const links = (await storage.list<GoalNodeLink>(userCol(uid, GOAL_GRAPH_LINKS))).map((row) => row.data)
    .filter((link) => link.goalMemoryId === goalId && link.state === 'linked');
  const state = await loadDomainState(storage, uid);
  const habits = new Map((await storage.list<HabitDefinition>(userCol(uid, HABITS))).map((row) => [row.data.habitId, row.data]));
  const linkedWork = links.flatMap((link) => {
    const title = link.entityKind === 'commitment' ? state.commitments[link.entityId ?? '']?.title : habits.get(link.entityId ?? '')?.title;
    return link.entityId && title ? [{ entity: link.entityKind, id: link.entityId, title }] : [];
  });
  let confirmed = null;
  if (confirmedPlan) {
    const outcomes = (await storage.list<StoredOutcome>(userCol(uid, GOAL_PLAN_OUTCOMES))).map((row) => row.data)
      .filter((outcome) => outcome.planId === confirmedPlan.planId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    confirmed = {
      planId: confirmedPlan.planId,
      saved: outcomes.flatMap((outcome) => outcome.saved),
      pendingLater: confirmedPlan.pendingLaterSteps.map(({ weekIndex, stepIds }) => ({ weekIndex, stepIds })),
    };
  }
  return { draft: draft ? publicPlan(draft) : null, confirmed, linkedWork };
}

function validateEditableStep(step: InternalStep, horizon: 'days' | 'weeks'): boolean {
  return Array.from(step.title.trim()).length >= 1 && Array.from(step.title).length <= 120
    && Number.isInteger(step.durationMinutes) && step.durationMinutes >= 5 && step.durationMinutes <= 480
    && validatePhase(step.phase, horizon) !== null
    && (step.kind === 'commitment' || (step.kind === 'habit' && validateRhythm(step.rhythm) !== undefined));
}

export async function editGoalPlan(uid: string, goalId: string, planId: string, revision: number, op: GoalPlanEdit, storage = getStorage()): Promise<GoalPlan> {
  return storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    const { plan } = await currentPlanForMutation(tx, uid, goalId, planId);
    if (plan.revision !== revision) apiError(409, 'stale', { plan: publicPlan(plan) });
    if (plan.editCount >= MAX_EDITS) apiError(422, 'too_many_edits', { plan: publicPlan(plan) });
    if (plan.status !== 'draft') apiError(409, 'stale', { plan: publicPlan(plan) });
    let steps = plan.steps.map((step) => ({ ...step }));
    let removed = plan.removed.map((entry) => ({ ...entry, step: { ...entry.step } }));
    const index = 'stepId' in op ? steps.findIndex((step) => step.stepId === op.stepId) : -1;
    if (op.op === 'reorder') {
      if (index < 0 || !Number.isInteger(op.toOrder) || op.toOrder < 1 || op.toOrder > steps.length) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
      const [moved] = steps.splice(index, 1); steps.splice(op.toOrder - 1, 0, moved!); steps = steps.map((step, i) => ({ ...step, order: i + 1 }));
    } else if (op.op === 'remove') {
      if (index < 0 || steps.length === 1) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
      const [gone] = steps.splice(index, 1); removed = [...removed, { step: gone!, priorOrder: index + 1 }].slice(-MAX_REMOVED);
    } else if (op.op === 'restore') {
      const removedIndex = removed.findIndex((entry) => entry.step.stepId === op.stepId);
      if (removedIndex < 0 || steps.length >= MAX_STEPS) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
      const [entry] = removed.splice(removedIndex, 1); steps.splice(Math.min(entry!.priorOrder - 1, steps.length), 0, entry!.step);
    } else if (op.op === 'add') {
      if (steps.length >= MAX_STEPS) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
      const phase = validatePhase(op.step.phase, plan.horizon); const rhythm = op.step.kind === 'habit' ? validateRhythm(op.step.rhythm) : undefined;
      if (!phase || (op.step.kind === 'habit' && !rhythm)) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
      const added: InternalStep = { stepId: randomUUID(), order: 1, phase, title: op.step.title.trim(), kind: op.step.kind,
        durationMinutes: op.step.durationMinutes, ...(rhythm ? { rhythm } : {}), buildsOn: null, expectedOutcome: null,
        origin: 'person', sourceSpans: [], inferred: false };
      let insertion: number;
      if (op.afterStepId === null) {
        const phaseIndexes = steps.flatMap((step, stepIndex) => isDeepStrictEqual(step.phase, phase) ? [stepIndex] : []);
        insertion = phaseIndexes.length > 0
          ? phaseIndexes[phaseIndexes.length - 1]! + 1
          : steps.findIndex((step) => phaseRank(step.phase) > phaseRank(phase));
        if (insertion < 0) insertion = steps.length;
      } else {
        const after = steps.findIndex((step) => step.stepId === op.afterStepId);
        if (after < 0 || !isDeepStrictEqual(steps[after]!.phase, phase)) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
        insertion = after + 1;
      }
      steps.splice(insertion, 0, added);
      steps = steps.map((step, stepIndex) => ({ ...step, order: stepIndex + 1 }));
    } else if (op.op === 'update') {
      if (index < 0) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
      const current = steps[index]!;
      const nextKind = op.fields.kind ?? current.kind;
      const phase = op.fields.phase === undefined ? current.phase : validatePhase(op.fields.phase, plan.horizon);
      const rhythm = nextKind === 'habit' ? validateRhythm(op.fields.rhythm ?? current.rhythm) : undefined;
      if (!phase || (nextKind === 'habit' && !rhythm)) apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
      steps[index] = { ...current, ...op.fields, kind: nextKind, phase, ...(nextKind === 'habit' ? { rhythm } : { rhythm: undefined }) } as InternalStep;
    }
    steps = normalizeSteps(steps, plan.steps);
    if (steps.length < 1 || steps.length > MAX_STEPS || steps.some((step) => !validateEditableStep(step, plan.horizon))) {
      apiError(422, 'invalid_edit', { plan: publicPlan(plan) });
    }
    const next: StoredGoalPlan = { ...plan, steps, removed, revision: plan.revision + 1, editCount: plan.editCount + 1, updatedAt: new Date().toISOString() };
    tx.set(planPath(uid, planId), next);
    return publicPlan(next);
  });
}

/** The longest single session a goal plan proposes (small decisions 2026-12-08, V3-F22-03). */
export const MAX_GOAL_SESSION_MINUTES = 120;

function timezoneOf(user: Record<string, unknown> | null): string {
  return typeof user?.timezone === 'string' && user.timezone ? user.timezone : DEFAULT_MOBILE_TIMEZONE;
}

function phaseWeekOffset(step: InternalStep): number {
  return step.phase.unit === 'day'
    ? Math.floor((step.phase.index - 1) / 7) * 7
    : (step.phase.index - 1) * 7;
}

function datesFor(step: InternalStep, anchor: string): string[] {
  if (step.phase.unit === 'day') {
    if (step.kind === 'habit') {
      return Array.from({ length: 7 }, (_, index) => addCivilDays(anchor, phaseWeekOffset(step) + index));
    }
    return [addCivilDays(anchor, step.phase.index - 1)];
  }
  return Array.from({ length: 7 }, (_, index) => addCivilDays(anchor, phaseWeekOffset(step) + index));
}

function isLater(step: InternalStep): boolean {
  return step.phase.unit === 'day' ? step.phase.index > 14 : step.phase.index > 2;
}

function laterWeekIndex(step: InternalStep): number {
  return phaseWeekOffset(step) / 7 + 1;
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function weeklyCandidates(step: InternalStep, contexts: DayContext[], anchor: { timezone: string }, now: string, occupied: TimeInterval[]): GoalPlanWeeklyTiming[] {
  const needed = step.rhythm?.timesPerWeek ?? 1;
  const found: GoalPlanWeeklyTiming[] = [];
  const seedDate = contexts[0]?.date;
  if (!seedDate) return found;
  for (const minute of candidateMinutes(step, now, seedDate, anchor.timezone)) {
    const supporting = contexts.filter((context) => exactSlot(context, step, hhmm(minute), anchor.timezone, occupied) !== null);
    if (supporting.length < needed) continue;
    found.push({ weekdays: supporting.slice(0, needed).map((context) => new Date(`${context.date}T12:00:00Z`).getUTCDay()), start: hhmm(minute), end: hhmm(minute + step.durationMinutes) });
    if (found.length === 4) break;
  }
  return found;
}

async function inputsDigest(reader: StorageReader, uid: string, anchor: { localDate: string; timezone: string }, dates: string[], now: string): Promise<string> {
  const contexts = await dayContexts(reader, uid, anchor, dates, now);
  return hash(contexts.map((context) => ({ date: context.date, digest: planningInputDigest(context.constraints, context.config) })));
}

async function buildTimes(reader: StorageReader, uid: string, plan: StoredGoalPlan, anchor: { localDate: string; timezone: string }, selected: InternalStep[], now: string, weekIndex?: number): Promise<StoredTimes> {
  const allDates = selected.flatMap((step) => datesFor(step, anchor.localDate));
  const contexts = await dayContexts(reader, uid, anchor, allDates, now);
  const occupied: TimeInterval[] = [];
  const entries: GoalPlanTimesStep[] = [];
  for (const step of selected) {
    if (!weekIndex && isLater(step)) { entries.push({ stepId: step.stepId, kind: step.kind, later: { weekIndex: laterWeekIndex(step) } }); continue; }
    const own = contexts.filter((context) => datesFor(step, anchor.localDate).includes(context.date));
    if (step.kind === 'commitment') {
      const candidates = commitmentCandidates(step, own, anchor, now, occupied);
      const slot = candidates[0] ?? null;
      if (slot) occupied.push(slot);
      entries.push({ stepId: step.stepId, kind: 'commitment', slot, alternatives: [], ...(slot ? {} : { reason: 'no_free_time_in_phase' }), choice: 'proposed' });
    } else {
      const candidates = weeklyCandidates(step, own, anchor, now, occupied);
      const weekly = candidates[0] ?? null;
      if (weekly) {
        for (const context of own.filter((day) => weekly.weekdays.includes(new Date(`${day.date}T12:00:00Z`).getUTCDay()))) {
          const startsAt = atLocal(context.date, weekly.start, anchor.timezone)!;
          occupied.push({ startsAt, endsAt: new Date(Date.parse(startsAt) + step.durationMinutes * 60_000).toISOString() });
        }
      }
      entries.push({ stepId: step.stepId, kind: 'habit', weekly, alternatives: [], ...(weekly ? {} : { reason: 'no_free_time_in_phase' }), choice: 'proposed' });
    }
  }
  const withAlternatives = await recomputeAlternatives(reader, uid, plan, anchor, entries, now);
  const relevantDates = allDates.filter((date) => Date.parse(atLocal(date, '00:00', anchor.timezone)!) < Date.parse(atLocal(addCivilDays(anchor.localDate, 14), '00:00', anchor.timezone)!) || weekIndex !== undefined);
  const nowIso = new Date().toISOString();
  return { timesId: randomUUID(), timesRevision: 1, planId: plan.planId, planRevision: plan.revision, anchor, steps: withAlternatives,
    lineageId: plan.lineageId, goalId: plan.goalId, inputsDigest: await inputsDigest(reader, uid, anchor, relevantDates, now),
    invalidated: false, ...(weekIndex ? { weekIndex } : {}), createdAt: nowIso, updatedAt: nowIso };
}

export async function approveGoalPlan(uid: string, goalId: string, planId: string, revision: number, storage = getStorage()): Promise<{ plan: GoalPlan; times: GoalPlanTimes }> {
  const now = new Date().toISOString();
  const prepared = await storage.runTransaction(async (tx) => {
    const { plan } = await currentPlanForMutation(tx, uid, goalId, planId);
    if (plan.revision !== revision) apiError(409, 'stale', { plan: publicPlan(plan) });
    if (plan.status !== 'draft') apiError(409, 'stale', { plan: publicPlan(plan) });
    const user = await tx.get<Record<string, unknown>>(userDoc(uid));
    return { plan, anchor: { localDate: localDateOf(now, timezoneOf(user)), timezone: timezoneOf(user) } };
  });
  const times = await buildTimes(storage, uid, prepared.plan, prepared.anchor, prepared.plan.steps, now);
  return storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    const { plan } = await currentPlanForMutation(tx, uid, goalId, planId);
    if (plan.revision !== revision) apiError(409, 'stale', { plan: publicPlan(plan) });
    const approved: StoredGoalPlan = { ...plan, status: 'approved', anchor: prepared.anchor, updatedAt: now };
    tx.set(planPath(uid, planId), approved); tx.set(timesPath(uid, times.timesId), times);
    return { plan: publicPlan(approved), times: publicTimes(times) };
  });
}

function publicTimes(times: StoredTimes): GoalPlanTimes {
  const { lineageId: _lineage, goalId: _goal, inputsDigest: _digest, invalidated: _invalidated, weekIndex: _week, createdAt: _created, updatedAt: _updated, ...wire } = times;
  return wire;
}

function newestTimesForPlan(times: StoredTimes[], planId: string, weekIndex?: number): StoredTimes | undefined {
  return times
    .filter((candidate) => candidate.planId === planId && !candidate.invalidated
      && candidate.weekIndex === weekIndex)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.timesId.localeCompare(left.timesId))[0];
}

function newestTimesForRequest(times: StoredTimes[], planId: string, requested: StoredTimes | null): StoredTimes | undefined {
  return newestTimesForPlan(times, planId, requested?.planId === planId ? requested.weekIndex : undefined);
}

function staleTimes(current: StoredTimes | undefined): never {
  apiError(409, 'stale', current ? { times: publicTimes(current) } : {});
}

function assertTimesActionable(plan: StoredGoalPlan, times: StoredTimes): void {
  const actionable = times.weekIndex === undefined
    ? plan.status === 'approved'
    : plan.status === 'confirmed' && plan.pendingLaterSteps.some((pending) => pending.weekIndex === times.weekIndex);
  if (!actionable) apiError(409, 'times_consumed');
}

function chosenIntervalsFor(
  entries: readonly GoalPlanTimesStep[],
  plan: StoredGoalPlan,
  anchor: { localDate: string; timezone: string },
  excludedStepId?: string,
): TimeInterval[] {
  const byId = new Map(plan.steps.map((step) => [step.stepId, step]));
  const intervals: TimeInterval[] = [];
  for (const entry of entries) {
    if (entry.stepId === excludedStepId) continue;
    if ('slot' in entry && entry.slot) intervals.push(entry.slot);
    if ('weekly' in entry && entry.weekly) {
      const step = byId.get(entry.stepId); if (!step) continue;
      for (const date of datesFor(step, anchor.localDate)) {
        if (!entry.weekly.weekdays.includes(new Date(`${date}T12:00:00Z`).getUTCDay())) continue;
        const startsAt = atLocal(date, entry.weekly.start, anchor.timezone); if (!startsAt) continue;
        intervals.push({ startsAt, endsAt: new Date(Date.parse(startsAt) + step.durationMinutes * 60_000).toISOString() });
      }
    }
  }
  return intervals;
}

function chosenIntervals(times: StoredTimes, plan: StoredGoalPlan, excludedStepId?: string): TimeInterval[] {
  return chosenIntervalsFor(times.steps, plan, times.anchor, excludedStepId);
}

/**
 * Alternatives a person can actually choose between (V3-F22-03): they were
 * the chosen block shifted by 15, 30 and 45 minutes. Over a phase of several
 * days each one is on its own day, never the chosen slot's; within a phase of
 * one day they overlap neither the chosen slot nor each other. At most three.
 */
function spreadAlternatives(
  step: InternalStep,
  contexts: DayContext[],
  anchor: { timezone: string },
  now: string,
  occupied: TimeInterval[],
  chosen: GoalPlanSlot | null,
): GoalPlanSlot[] {
  const overlaps = (a: TimeInterval, b: TimeInterval) => Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);
  const multiDay = contexts.length > 1;
  const found: GoalPlanSlot[] = [];
  for (const context of contexts) {
    const dayStart = atLocal(context.date, '00:00', anchor.timezone);
    const nextStart = atLocal(addCivilDays(context.date, 1), '00:00', anchor.timezone);
    const holdsChosen = chosen !== null && dayStart !== null && nextStart !== null
      && Date.parse(chosen.startsAt) >= Date.parse(dayStart) && Date.parse(chosen.startsAt) < Date.parse(nextStart);
    if (multiDay && holdsChosen) continue;
    for (const minute of candidateMinutes(step, now, context.date, anchor.timezone)) {
      const startsAt = atLocal(context.date, hhmm(minute), anchor.timezone);
      if (!startsAt) continue;
      const interval = { startsAt, endsAt: new Date(Date.parse(startsAt) + step.durationMinutes * 60_000).toISOString() };
      if ((chosen && overlaps(interval, chosen)) || found.some((slot) => overlaps(slot, interval))) continue;
      const slot = exactSlot(context, step, hhmm(minute), anchor.timezone, occupied);
      if (!slot) continue;
      found.push(slot);
      if (found.length === 3) return found;
      if (multiDay) break;
    }
  }
  return found;
}

async function recomputeAlternatives(
  reader: StorageReader,
  uid: string,
  plan: StoredGoalPlan,
  anchor: { localDate: string; timezone: string },
  entries: readonly GoalPlanTimesStep[],
  now: string,
): Promise<GoalPlanTimesStep[]> {
  const byId = new Map(plan.steps.map((step) => [step.stepId, step]));
  const selected = entries.flatMap((entry) => {
    const step = byId.get(entry.stepId);
    return step && !('later' in entry) ? [step] : [];
  });
  const allDates = selected.flatMap((step) => datesFor(step, anchor.localDate));
  const contexts = await dayContexts(reader, uid, anchor, allDates, now);
  return entries.map((entry): GoalPlanTimesStep => {
    if ('later' in entry || entry.choice === 'none') return entry;
    const step = byId.get(entry.stepId);
    if (!step) return entry;
    const own = contexts.filter((context) => datesFor(step, anchor.localDate).includes(context.date));
    const occupied = chosenIntervalsFor(entries, plan, anchor, step.stepId);
    if (entry.kind === 'commitment') {
      return { ...entry, alternatives: spreadAlternatives(step, own, anchor, now, occupied, entry.slot) };
    }
    const alternatives = weeklyCandidates(step, own, anchor, now, occupied)
      .filter((candidate) => !entry.weekly || !isDeepStrictEqual(candidate, entry.weekly))
      .slice(0, 3);
    return { ...entry, alternatives };
  });
}

function minuteOfDay(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]); const minute = Number(match[2]);
  return hour >= 0 && hour < 24 && minute >= 0 && minute < 60 ? hour * 60 + minute : null;
}

export async function chooseGoalPlanTime(uid: string, goalId: string, planId: string, stepId: string, timesId: string, timesRevision: number, choice: Record<string, unknown>, storage = getStorage()): Promise<GoalPlanTimes> {
  const requestedPath = optionalTimesPath(uid, timesId);
  const [plan, times, current] = await Promise.all([
    storage.get<StoredGoalPlan>(planPath(uid, planId)),
    requestedPath ? storage.get<StoredTimes>(requestedPath) : Promise.resolve(null),
    storage.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES)),
  ]);
  if (!plan) apiError(404, 'goal_not_found');
  await requireCurrentGoal(storage, uid, goalId);
  const proposals = current.map((row) => row.data);
  const newest = newestTimesForRequest(proposals, planId, times);
  if (!times || times.timesId !== timesId || times.planId !== planId || times.invalidated
    || newest?.timesId !== timesId || times.timesRevision !== timesRevision) {
    staleTimes(newest);
  }
  assertTimesActionable(plan, times);
  const index = times.steps.findIndex((entry) => entry.stepId === stepId); const step = plan.steps.find((entry) => entry.stepId === stepId);
  if (index < 0 || !step) apiError(422, 'not_free', { times: publicTimes(times) });
  const now = new Date().toISOString();
  let replacement: GoalPlanTimesStep;
  if (choice.none === true) {
    replacement = step.kind === 'commitment' ? { stepId, kind: 'commitment', slot: null, alternatives: [], choice: 'none' }
      : { stepId, kind: 'habit', weekly: null, alternatives: [], choice: 'none' };
  } else if (step.kind === 'commitment' && choice.slot && typeof choice.slot === 'object') {
    const slot = choice.slot as GoalPlanSlot;
    if (Date.parse(slot.startsAt) <= Date.parse(now)) apiError(422, 'slot_in_past', { times: publicTimes(times) });
    const date = localDateOf(slot.startsAt, times.anchor.timezone);
    const contexts = await dayContexts(storage, uid, times.anchor, [date], now);
    const other = chosenIntervals(times, plan, stepId);
    const exact = contexts[0] && exactSlot(contexts[0], step, `${new Date(slot.startsAt).toLocaleTimeString('en-GB', { timeZone: times.anchor.timezone, hour: '2-digit', minute: '2-digit', hour12: false })}`, times.anchor.timezone, other);
    if (!exact || !isDeepStrictEqual(exact, slot)) apiError(422, 'not_free', { times: publicTimes(times) });
    replacement = { stepId, kind: 'commitment', slot, alternatives: [], choice: 'proposed' };
  } else if (step.kind === 'habit' && choice.weekly && typeof choice.weekly === 'object') {
    const weekly = choice.weekly as GoalPlanWeeklyTiming;
    const needed = step.rhythm?.timesPerWeek ?? 1;
    const uniqueWeekdays = Array.isArray(weekly.weekdays) ? new Set(weekly.weekdays) : new Set<number>();
    const startMinute = typeof weekly.start === 'string' ? minuteOfDay(weekly.start) : null;
    const endMinute = typeof weekly.end === 'string' ? minuteOfDay(weekly.end) : null;
    if (!Array.isArray(weekly.weekdays) || weekly.weekdays.length !== needed || uniqueWeekdays.size !== needed
      || !weekly.weekdays.every((weekday) => Number.isInteger(weekday) && weekday >= 0 && weekday <= 6)
      || startMinute === null || endMinute === null || endMinute !== startMinute + step.durationMinutes) {
      apiError(422, 'not_free', { times: publicTimes(times) });
    }
    const contexts = await dayContexts(storage, uid, times.anchor, datesFor(step, times.anchor.localDate), now);
    const selectedContexts = contexts.filter((context) => weekly.weekdays.includes(new Date(`${context.date}T12:00:00Z`).getUTCDay()));
    if (new Set(selectedContexts.map((context) => new Date(`${context.date}T12:00:00Z`).getUTCDay())).size !== needed) {
      apiError(422, 'not_free', { times: publicTimes(times) });
    }
    const firstStartsAt = selectedContexts[0] ? atLocal(selectedContexts[0].date, weekly.start, times.anchor.timezone) : null;
    if (firstStartsAt && Date.parse(firstStartsAt) <= Date.parse(now)) apiError(422, 'slot_in_past', { times: publicTimes(times) });
    const other = chosenIntervals(times, plan, stepId);
    const ok = selectedContexts.every((context) => exactSlot(context, step, weekly.start, times.anchor.timezone, other) !== null);
    if (!ok) apiError(422, 'not_free', { times: publicTimes(times) });
    replacement = { stepId, kind: 'habit', weekly, alternatives: [], choice: 'proposed' };
  } else apiError(422, 'not_free', { times: publicTimes(times) });
  const nextSteps = await recomputeAlternatives(
    storage,
    uid,
    plan,
    times.anchor,
    times.steps.map((entry) => entry.stepId === stepId ? replacement : entry),
    now,
  );
  return storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    const { plan: currentPlan } = await currentPlanForMutation(tx, uid, goalId, planId, true);
    const latest = await tx.get<StoredTimes>(timesPath(uid, timesId));
    const latestProposals = (await tx.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES))).map((row) => row.data);
    const latestNewest = newestTimesForRequest(latestProposals, planId, latest);
    if (!latest || latest.timesId !== timesId || latest.planId !== planId || latest.invalidated || latestNewest?.timesId !== timesId
      || latest.timesRevision !== timesRevision) {
      staleTimes(latestNewest);
    }
    assertTimesActionable(currentPlan, latest);
    const next: StoredTimes = { ...latest, timesRevision: latest.timesRevision + 1, steps: nextSteps, updatedAt: now };
    tx.set(timesPath(uid, next.timesId), next); return publicTimes(next);
  });
}

export interface GoalPlanBatchPreference {
  partOfDay?: 'morning' | 'afternoon' | 'evening';
  startFrom?: string;
  noTime?: true;
}

function civilDayDelta(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

function timesChanged(current: StoredTimes | undefined): never {
  apiError(409, 'times_changed', current ? { times: publicTimes(current) } : {});
}

function normalizeBatchMiss(entry: GoalPlanTimesStep): { entry: GoalPlanTimesStep; unplaced: boolean } {
  if ('slot' in entry && entry.slot === null) {
    return { entry: { stepId: entry.stepId, kind: 'commitment', slot: null, alternatives: [], choice: 'none' }, unplaced: true };
  }
  if ('weekly' in entry && entry.weekly === null) {
    return { entry: { stepId: entry.stepId, kind: 'habit', weekly: null, alternatives: [], choice: 'none' }, unplaced: true };
  }
  return { entry, unplaced: false };
}

/** Recomputes every currently placeable time in one CAS update. */
export async function batchGoalPlanTimes(
  uid: string,
  goalId: string,
  planId: string,
  timesId: string,
  timesRevision: number,
  preference: GoalPlanBatchPreference,
  storage = getStorage(),
): Promise<{ times: GoalPlanTimes; unplaced: string[] }> {
  const keys = Object.keys(preference);
  const validPart = preference.partOfDay === undefined || ['morning', 'afternoon', 'evening'].includes(preference.partOfDay);
  const validDate = preference.startFrom === undefined || /^\d{4}-\d{2}-\d{2}$/.test(preference.startFrom);
  if (!validPart || !validDate || keys.some((key) => !['partOfDay', 'startFrom', 'noTime'].includes(key))
    || preference.noTime === true && (preference.partOfDay !== undefined || preference.startFrom !== undefined)
    || preference.noTime !== true && preference.partOfDay === undefined && preference.startFrom === undefined) {
    apiError(400, 'invalid_preference');
  }

  const [plan, requested, rows] = await Promise.all([
    storage.get<StoredGoalPlan>(planPath(uid, planId)),
    optionalTimesPath(uid, timesId) ? storage.get<StoredTimes>(timesPath(uid, timesId)) : Promise.resolve(null),
    storage.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES)),
  ]);
  if (!plan) apiError(404, 'goal_not_found');
  await requireCurrentGoal(storage, uid, goalId);
  const newest = newestTimesForRequest(rows.map((row) => row.data), planId, requested);
  if (!requested || requested.planId !== planId || requested.invalidated || newest?.timesId !== timesId
    || requested.timesRevision !== timesRevision) timesChanged(newest);
  assertTimesActionable(plan, requested);

  const now = new Date().toISOString();
  let anchor = requested.anchor;
  const placeableIds = new Set(requested.steps.filter((entry) => !('later' in entry)).map((entry) => entry.stepId));
  const selected = plan.steps.filter((step) => placeableIds.has(step.stepId));
  if (preference.startFrom) {
    const today = localDateOf(now, requested.anchor.timezone);
    const ahead = civilDayDelta(today, preference.startFrom);
    if (ahead < 0 || ahead > 14) apiError(400, 'invalid_preference');
    const first = selected.flatMap((step) => datesFor(step, requested.anchor.localDate)).sort()[0];
    if (!first) apiError(400, 'invalid_preference');
    anchor = { ...requested.anchor, localDate: addCivilDays(requested.anchor.localDate, civilDayDelta(first, preference.startFrom)) };
  }

  let nextSteps: GoalPlanTimesStep[];
  let inputs: string;
  const unplaced: string[] = [];
  if (preference.noTime) {
    nextSteps = requested.steps.map((entry): GoalPlanTimesStep => {
      if ('later' in entry) return entry;
      return entry.kind === 'commitment'
        ? { stepId: entry.stepId, kind: 'commitment', slot: null, alternatives: [], choice: 'none' }
        : { stepId: entry.stepId, kind: 'habit', weekly: null, alternatives: [], choice: 'none' };
    });
    const dates = selected.flatMap((step) => datesFor(step, anchor.localDate));
    inputs = await inputsDigest(storage, uid, anchor, dates, now);
  } else {
    const adjusted = selected.map((step): InternalStep => preference.partOfDay
      ? { ...step, rhythm: { timesPerWeek: step.rhythm?.timesPerWeek ?? 1, timeOfDay: preference.partOfDay } }
      : step);
    const rebuilt = await buildTimes(storage, uid, plan, anchor, adjusted, now, requested.weekIndex);
    const rebuiltById = new Map(rebuilt.steps.map((entry) => [entry.stepId, entry] as const));
    nextSteps = requested.steps.map((original) => {
      if ('later' in original) return original;
      const replacement = rebuiltById.get(original.stepId) ?? original;
      const normalized = normalizeBatchMiss(replacement);
      if (normalized.unplaced) unplaced.push(original.stepId);
      return normalized.entry;
    });
    inputs = rebuilt.inputsDigest;
  }

  return storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    const { plan: currentPlan } = await currentPlanForMutation(tx, uid, goalId, planId, true);
    const latest = await tx.get<StoredTimes>(timesPath(uid, timesId));
    const proposals = (await tx.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES))).map((row) => row.data);
    const currentNewest = newestTimesForRequest(proposals, planId, latest);
    if (!latest || latest.invalidated || latest.timesId !== timesId || latest.timesRevision !== timesRevision
      || currentNewest?.timesId !== timesId) timesChanged(currentNewest);
    assertTimesActionable(currentPlan, latest);
    const next: StoredTimes = {
      ...latest,
      timesRevision: latest.timesRevision + 1,
      anchor,
      steps: nextSteps,
      inputsDigest: inputs,
      updatedAt: now,
    };
    tx.set(timesPath(uid, timesId), next);
    return { times: publicTimes(next), unplaced };
  });
}

function commitmentCommands(step: InternalStep, entry: GoalPlanTimesStep, id: string, now: string, timezone: string): Command[] {
  const result: ExtractionResult = { type: 'task', action: step.title, title: step.title, person: null, dueAt: null, remindAt: null,
    localTimeSpec: null, timeEvidence: 'none', priority: { level: 'normal', source: 'user_explicit', pressureAllowed: false, pressureImplied: false },
    flexibility: 'movable', category: null, categoryConfidence: 0, confidence: { overall: 1, type: 1, action: 1, time: 1, priority: 1 }, missingFields: [], ambiguityFlags: [],
    explicitReminderRequest: false, explicitPressureRequest: false, rawText: step.title, parserVersion: 'goal-plan-confirm-v1' };
  const mapped = mapExtractionToCommand(result, now);
  const draft = mapped.find((command): command is Extract<Command, { type: 'CreateDraft' }> => command.type === 'CreateDraft');
  if (!draft) throw new Error('goal-plan commitment did not map to a draft');
  const slot = 'slot' in entry ? entry.slot : null;
  const timeSpec = slot ? { kind: 'due_by' as const, dueAt: slot.startsAt, endAt: slot.endsAt, remindAt: slot.startsAt, allDay: false, timezone, windowRule: 'shift' as const }
    : { kind: 'unscheduled' as const, dueAt: null, endAt: null, remindAt: null, allDay: false, timezone };
  return [{ ...draft, commitment: { ...draft.commitment, id, timeSpec } }, { type: 'ConfirmCommitment', commitmentId: id, now }];
}

function habitFor(uid: string, goalId: string, step: InternalStep, entry: GoalPlanTimesStep, id: string, now: string, anchor: { localDate: string }, weekIndex?: number): HabitDefinition {
  const weekly = 'weekly' in entry ? entry.weekly : null;
  const habit = buildHabitDefinition(id, parseHabitDefinitionInput({ scopeId: uid, title: step.title,
    cadence: weekly ? { kind: 'weekdays', weekdays: weekly.weekdays }
      : { kind: 'weekly_count', count: step.rhythm?.timesPerWeek ?? 1 }, durationMinutes: step.durationMinutes,
    preferredWindows: weekly ? [{ start: weekly.start, end: weekly.end }] : [], flexibility: weekly ? 'protected_flexible' : 'flexible',
    recoveryPolicy: 'recover_within_period', source: 'goal_confirmed',
    confirmation: { confirmedByUserAt: now, sourceRef: goalId, acceptedSuggestedValues: true } }), now);
  // A habit whose week is later begins then (QA v3 V3-F22-09): the same
  // offset its occurrences are written from, so nothing earlier is asked for.
  const offset = weekIndex === undefined ? phaseWeekOffset(step) : (weekIndex - 1) * 7;
  return offset > 0 ? Object.freeze({ ...habit, startsOn: addCivilDays(anchor.localDate, offset) }) : habit;
}

function habitOccurrences(habit: HabitDefinition, step: InternalStep, entry: GoalPlanTimesStep, anchor: { localDate: string; timezone: string }, weekIndex?: number): Array<HabitOccurrence & { placement?: { startsAt: string; endsAt: string; origin: 'accepted' } }> {
  const weekly = 'weekly' in entry ? entry.weekly : null;
  const rows: Array<HabitOccurrence & { placement?: { startsAt: string; endsAt: string; origin: 'accepted' } }> = [];
  const offset = weekIndex === undefined ? phaseWeekOffset(step) : (weekIndex - 1) * 7;
  const count = weekIndex === undefined ? Math.max(0, 14 - offset) : 7;
  for (let index = 0; index < count; index += 1) {
    const localDate = addCivilDays(anchor.localDate, offset + index);
    const weekday = new Date(`${localDate}T12:00:00Z`).getUTCDay();
    if (habit.cadence.kind !== 'weekdays' || !habit.cadence.weekdays.includes(weekday)) continue;
    const occurrenceId = `${habit.habitId}.${localDate}.0`;
    const placement = weekly ? (() => { const startsAt = atLocal(localDate, weekly.start, anchor.timezone)!; return { startsAt, endsAt: new Date(Date.parse(startsAt) + habit.durationMinutes * 60_000).toISOString(), origin: 'accepted' as const }; })() : undefined;
    rows.push({ occurrenceId, habitId: habit.habitId, localDate, ordinal: 0, state: weekly ? 'scheduled' : 'pending', durationMinutes: habit.durationMinutes, recoveredFromOccurrenceId: null, ...(placement ? { placement } : {}) });
  }
  return rows;
}

async function completeProjection(uid: string, outcome: StoredOutcome, storage: StorageAdapter): Promise<boolean> {
  if (outcome.projection === 'complete') return true;
  for (const date of outcome.affectedDates) {
    let reconciled = false;
    for (let attempt = 0; attempt < 2 && !reconciled; attempt += 1) {
      try {
        const current = await readCurrentPlan(uid, date, { storage });
        void current;
        reconciled = true;
      } catch { /* retry once; the durable pending marker handles a persistent failure */ }
    }
    if (!reconciled) return false;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await storage.runTransaction(async (tx) => {
        const current = await tx.get<StoredOutcome>(outcomePath(uid, outcome.outcomeId));
        if (current) tx.set(outcomePath(uid, outcome.outcomeId), { ...current, projection: 'complete' });
      });
      return true;
    } catch { /* retry once; otherwise leave the outcome pending */ }
  }
  return false;
}

/** Finishes M3a projections before a Today or goal-plan read exposes success. */
export async function reconcilePendingGoalPlanProjections(
  uid: string,
  date: string | undefined,
  storage = getStorage(),
  goalId?: string,
): Promise<boolean> {
  const pending = (await storage.list<StoredOutcome>(userCol(uid, GOAL_PLAN_OUTCOMES))).map((row) => row.data)
    .filter((outcome) => outcome.projection === 'pending'
      && (!date || outcome.affectedDates.includes(date))
      && (!goalId || outcome.goalId === goalId));
  for (const outcome of pending) if (!await completeProjection(uid, outcome, storage)) return false;
  return true;
}

export async function confirmGoalPlan(uid: string, goalId: string, planId: string, input: { planRevision: number; timesId: string; timesRevision: number; idempotencyKey: string }, storage = getStorage()): Promise<GoalPlanConfirmOutcome> {
  const requestDigest = hash({ planRevision: input.planRevision, timesId: input.timesId, timesRevision: input.timesRevision });
  const ids = new Map<string, string>();
  const result = await storage.runTransaction(async (tx) => {
    const replay = await tx.get<StoredOutcome>(outcomePath(uid, input.idempotencyKey));
    if (replay) {
      if (replay.requestDigest !== requestDigest) apiError(409, 'key_reused');
      return { kind: 'outcome' as const, outcome: replay, replayed: true };
    }
    const { lineage, plan } = await currentPlanForMutation(tx, uid, goalId, planId, true);
    const times = await tx.get<StoredTimes>(timesPath(uid, input.timesId));
    if (!times || times.invalidated || times.planId !== planId || times.planRevision !== input.planRevision || times.timesRevision !== input.timesRevision || plan.revision !== input.planRevision) {
      apiError(409, 'stale', { plan: publicPlan(plan) });
    }
    assertTimesActionable(plan, times);
    const reviewedStepIds = new Set(times.steps.map((entry) => entry.stepId));
    const relevantSteps = times.weekIndex ? plan.steps.filter((step) => reviewedStepIds.has(step.stepId)) : plan.steps;
    const dates = relevantSteps.filter((step) => !isLater(step) || times.weekIndex !== undefined).flatMap((step) => datesFor(step, times.anchor.localDate));
    const currentDigest = await inputsDigest(tx, uid, times.anchor, dates, new Date().toISOString());
    if (currentDigest !== times.inputsDigest) return { kind: 'changed' as const, plan, times };
    for (const entry of times.steps) {
      if ('slot' in entry && entry.slot && Date.parse(entry.slot.startsAt) <= Date.now()) return { kind: 'past' as const, times };
    }
    const [user, before] = await Promise.all([tx.get<UserDocument>(userDoc(uid)), loadDomainState(tx, uid)]);
    let candidate: DomainState = before;
    const events: DomainEvent[] = [];
    const saved: GoalPlanConfirmOutcome['saved'] = [];
    const stayed: GoalPlanConfirmOutcome['stayed'] = [];
    const affectedDates = new Set<string>();
    let plannedWrites = 5;
    for (const removed of plan.removed) stayed.push({ stepId: removed.step.stepId, title: removed.step.title, why: { kind: 'removed' } });
    for (const step of relevantSteps) {
      const entry = times.steps.find((candidateEntry) => candidateEntry.stepId === step.stepId);
      if (!entry) continue;
      if ('later' in entry) { stayed.push({ stepId: step.stepId, title: step.title, why: { kind: 'later_week', weekIndex: entry.later.weekIndex } }); continue; }
      const noRoom = ('slot' in entry && entry.slot === null && entry.choice !== 'none' && entry.reason)
        || ('weekly' in entry && entry.weekly === null && entry.choice !== 'none' && entry.reason);
      if (noRoom) { stayed.push({ stepId: step.stepId, title: step.title, why: { kind: 'no_room', reason: entry.reason! } }); continue; }
      const entityId = ids.get(step.stepId) ?? randomUUID(); ids.set(step.stepId, entityId);
      if (step.kind === 'commitment') {
        for (const command of commitmentCommands(step, entry, entityId, new Date().toISOString(), times.anchor.timezone)) {
          const transition = applyCommand(candidate, command); candidate = transition.newState; events.push(...transition.events);
        }
        const when = 'slot' in entry && entry.slot ? { kind: 'slot' as const, ...entry.slot } : { kind: 'none' as const };
        saved.push({ stepId: step.stepId, entity: 'commitment', id: entityId, title: step.title, when });
        if (when.kind === 'slot') affectedDates.add(localDateOf(when.startsAt, times.anchor.timezone));
        plannedWrites += 1;
      } else {
        const habit = habitFor(uid, goalId, step, entry, entityId, new Date().toISOString(), times.anchor, times.weekIndex);
        const occurrences = habitOccurrences(habit, step, entry, times.anchor, times.weekIndex);
        tx.set(path(uid, HABITS, habit.habitId), habit);
        for (const occurrence of occurrences) { tx.set(path(uid, HABIT_OCCURRENCES, occurrence.occurrenceId), occurrence); affectedDates.add(occurrence.localDate); }
        const weekly = 'weekly' in entry ? entry.weekly : null;
        saved.push({ stepId: step.stepId, entity: 'habit', id: entityId, title: step.title,
          when: weekly ? { kind: 'weekly', weekdays: weekly.weekdays, start: weekly.start, end: weekly.end } : { kind: 'none' } });
        plannedWrites += 1 + occurrences.length;
      }
      const linkId = goalNodeLinkIdFor(goalId, `plan.${step.stepId}`);
      const link: GoalNodeLink = { schemaVersion: GOAL_GRAPH_LINK_SCHEMA_VERSION, linkId, scopeId: uid, goalMemoryId: goalId,
        nodeKey: `plan.${step.stepId}`, confirmedFromGeneration: plan.revision, entityKind: step.kind, entityId, state: 'linked',
        confirmedByUserAt: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      tx.set(path(uid, GOAL_GRAPH_LINKS, linkId), link); plannedWrites += 1;
    }
    if (plannedWrites > GOAL_PLAN_CONFIRM_MAX_WRITES || plannedWrites > 500) throw new Error(`goal-plan confirm write bound exceeded: ${plannedWrites}`);
    writeDomainDiff(tx, uid, before, candidate, events, user, new Date().toISOString());
    const pending = plan.pendingLaterSteps.filter((pendingWeek) => pendingWeek.weekIndex !== times.weekIndex);
    if (!times.weekIndex) {
      const grouped = new Map<number, string[]>();
      for (const entry of times.steps) if ('later' in entry) grouped.set(entry.later.weekIndex, [...(grouped.get(entry.later.weekIndex) ?? []), entry.stepId]);
      for (const [weekIndex, stepIds] of Array.from(grouped.entries())) pending.push({ weekIndex, stepIds, weekStartsAt: atLocal(addCivilDays(times.anchor.localDate, (weekIndex - 1) * 7), '00:00', times.anchor.timezone)! });
    }
    pending.sort((a, b) => a.weekStartsAt.localeCompare(b.weekStartsAt));
    const nextPlan: StoredGoalPlan = { ...plan, status: 'confirmed', removed: [], pendingLaterSteps: pending,
      ...(pending[0] ? { pendingWeekStartsAt: pending[0].weekStartsAt } : { pendingWeekStartsAt: undefined }), updatedAt: new Date().toISOString() };
    const outcomeId = input.idempotencyKey;
    const outcome: StoredOutcome = { outcomeId, lineageId: plan.lineageId, goalId, requestDigest, planId, saved, stayed,
      projection: 'pending', affectedDates: Array.from(affectedDates).sort(), createdAt: new Date().toISOString() };
    tx.set(planPath(uid, planId), nextPlan); tx.set(outcomePath(uid, input.idempotencyKey), outcome);
    tx.set<GoalLineage>(linePath(uid, goalId), { ...lineage, activeDraftPlanId: null, latestConfirmedPlanId: planId, updatedAt: new Date().toISOString() });
    return { kind: 'outcome' as const, outcome, replayed: false };
  });
  if (result.kind === 'changed') {
    const reviewedStepIds = new Set(result.times.steps.map((step) => step.stepId));
    const selected = result.times.weekIndex === undefined
      ? result.plan.steps
      : result.plan.steps.filter((step) => reviewedStepIds.has(step.stepId));
    const fresh = await buildTimes(storage, uid, result.plan, result.times.anchor, selected, new Date().toISOString(), result.times.weekIndex);
    await storage.runTransaction(async (tx) => {
      await fence(tx, uid);
      const proposals = await tx.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES));
      for (const row of proposals) {
        if (row.data.planId === result.plan.planId && row.data.weekIndex === result.times.weekIndex && !row.data.invalidated) {
          tx.set(timesPath(uid, row.id), { ...row.data, invalidated: true, updatedAt: fresh.createdAt });
        }
      }
      tx.set(timesPath(uid, fresh.timesId), fresh);
    });
    apiError(409, 'schedule_changed', { times: publicTimes(fresh) });
  }
  if (result.kind === 'past') apiError(422, 'slot_in_past', { times: publicTimes(result.times) });
  if (!await completeProjection(uid, result.outcome, storage)) {
    apiError(503, 'projection_pending', { retryable: true });
  }
  return { saved: result.outcome.saved, stayed: result.outcome.stayed, receipt: { outcomeId: result.outcome.outcomeId, replayed: result.replayed } };
}

/**
 * Replaces the active draft with a new one. `source: 'template'` (#807) makes
 * the replacement from the template instead of the model: after a failed
 * regenerate the old draft is still active, so generate would only answer
 * stale with it; the template recovery supersedes it here instead.
 */
export async function regenerateGoalPlan(uid: string, goalId: string, input: { currentPlanId: string; revision: number; idempotencyKey: string; source?: 'template' }, storage = getStorage()): Promise<GoalPlan> {
  const now = new Date(); const nowIso = now.toISOString();
  const claim = await storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    const lineage = await requireCurrentGoal(tx, uid, goalId);
    const existingClaim = await tx.get<GenerationClaim>(claimPath(uid, lineage.lineageId));
    if (existingClaim?.state === 'done' && existingClaim.idempotencyKey === input.idempotencyKey
      && existingClaim.replacesPlanId === input.currentPlanId && existingClaim.planId) {
      const replacement = await tx.get<StoredGoalPlan>(planPath(uid, existingClaim.planId));
      if (replacement) return { kind: 'existing' as const, plan: replacement };
    }
    if (existingClaim?.state === 'claimed' && storedInstantMs(existingClaim.reservedUntil) > now.getTime()) {
      return { kind: 'waiting' as const, claimId: existingClaim.claimId, lineageId: lineage.lineageId };
    }
    const plan = await tx.get<StoredGoalPlan>(planPath(uid, input.currentPlanId));
    if (!plan) apiError(409, 'stale');
    if (plan.goalId !== lineage.currentGoalId) apiError(409, 'goal_superseded', { currentGoalId: lineage.currentGoalId });
    if (plan.status === 'confirmed') apiError(409, 'plan_confirmed');
    if (lineage.activeDraftPlanId !== input.currentPlanId || plan.status === 'superseded' || plan.revision !== input.revision) {
      apiError(409, 'stale', { plan: publicPlan(plan) });
    }
    const claimId = randomUUID();
    tx.set<GenerationClaim>(claimPath(uid, lineage.lineageId), {
      claimId, lineageId: lineage.lineageId, goalId, idempotencyKey: input.idempotencyKey,
      replacesPlanId: input.currentPlanId, state: 'claimed', reservedUntil: new Date(now.getTime() + CLAIM_LEASE_MS).toISOString(),
    });
    return { kind: 'claimed' as const, claimId, lineage, plan };
  });
  if (claim.kind === 'existing') return publicPlan(claim.plan);
  if (claim.kind === 'waiting') {
    const settled = await waitForClaim(uid, claim.lineageId, claim.claimId, storage);
    if (settled) return publicPlan(settled);
    apiError(409, 'stale');
  }
  let generated: { horizon: 'days' | 'weeks'; steps: InternalStep[] };
  const source: GoalPlanSource = input.source === 'template' ? 'template' : 'model';
  try {
    generated = source === 'template'
      ? templatePlan(claim.plan.summary.goalText, claim.plan.language)
      : await modelPlan(uid, claim.plan.summary.goalText, goalStepLanguageOf(claim.plan.summary.goalText, claim.plan.language));
  } catch (error) {
    await storage.runTransaction(async (tx) => {
      await fence(tx, uid);
      const active = await tx.get<GenerationClaim>(claimPath(uid, claim.lineage.lineageId));
      if (active?.claimId === claim.claimId && active.state === 'claimed') {
        tx.set<GenerationClaim>(claimPath(uid, claim.lineage.lineageId), { ...active, state: 'lost', reservedUntil: nowIso });
      }
    });
    throw error;
  }
  const newId = randomUUID();
  const result = await storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    const currentClaim = await tx.get<GenerationClaim>(claimPath(uid, claim.lineage.lineageId));
    const lineage = await requireCurrentGoal(tx, uid, goalId);
    const plan = await tx.get<StoredGoalPlan>(planPath(uid, input.currentPlanId));
    const times = await tx.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES));
    if (!currentClaim || currentClaim.claimId !== claim.claimId || currentClaim.state !== 'claimed') return null;
    if (!plan || lineage.activeDraftPlanId !== input.currentPlanId || plan.status === 'superseded'
      || plan.status === 'confirmed' || plan.revision !== input.revision) return null;
    const replacement: StoredGoalPlan = { ...plan, planId: newId, revision: 1, status: 'draft', source, steps: generated.steps,
      horizon: generated.horizon, removed: [], editCount: 0, pendingLaterSteps: [], anchor: undefined, pendingWeekStartsAt: undefined, createdAt: nowIso, updatedAt: nowIso };
    tx.set(planPath(uid, plan.planId), { ...plan, status: 'superseded', updatedAt: nowIso });
    tx.set(planPath(uid, newId), replacement);
    for (const row of times.filter((row) => row.data.planId === plan.planId)) tx.set(timesPath(uid, row.id), { ...row.data, invalidated: true, updatedAt: nowIso });
    tx.set<GoalLineage>(linePath(uid, goalId), { ...lineage, activeDraftPlanId: newId, updatedAt: nowIso });
    tx.set<GenerationClaim>(claimPath(uid, lineage.lineageId), { ...currentClaim, state: 'done', planId: newId });
    return replacement;
  });
  if (!result) apiError(409, 'stale');
  return publicPlan(result);
}

export async function createLaterWeekTimes(uid: string, goalId: string, planId: string, weekIndex: number, storage = getStorage()): Promise<{ plan: GoalPlan; times: GoalPlanTimes }> {
  const plan = await storage.get<StoredGoalPlan>(planPath(uid, planId));
  const lineage = await requireCurrentGoal(storage, uid, goalId);
  if (!plan || plan.status !== 'confirmed' || lineage.latestConfirmedPlanId !== planId || plan.goalId !== goalId) apiError(409, 'stale');
  const pending = plan.pendingLaterSteps.find((entry) => entry.weekIndex === weekIndex);
  if (!pending || !plan.anchor) apiError(409, 'stale');
  const selected = plan.steps.filter((step) => pending.stepIds.includes(step.stepId));
  const times = await buildTimes(storage, uid, plan, plan.anchor, selected, new Date().toISOString(), weekIndex);
  return storage.runTransaction(async (tx) => {
    const [currentPlan, currentLineage, proposals] = await Promise.all([
      tx.get<StoredGoalPlan>(planPath(uid, planId)),
      requireCurrentGoal(tx, uid, goalId),
      tx.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES)),
      fence(tx, uid),
    ]);
    const currentPending = currentPlan?.pendingLaterSteps.find((entry) => entry.weekIndex === weekIndex);
    if (!currentPlan || currentPlan.status !== 'confirmed' || currentLineage.latestConfirmedPlanId !== planId
      || currentPlan.goalId !== goalId || currentPlan.revision !== plan.revision || !currentPending || !currentPlan.anchor) {
      apiError(409, 'stale');
    }
    const now = new Date().toISOString();
    for (const row of proposals) {
      if (row.data.planId === planId && row.data.weekIndex === weekIndex && !row.data.invalidated) {
        tx.set(timesPath(uid, row.id), { ...row.data, invalidated: true, updatedAt: now });
      }
    }
    tx.set(timesPath(uid, times.timesId), times);
    return { plan: publicPlan(currentPlan), times: publicTimes(times) };
  });
}

export async function listUpcomingGoalPlans(uid: string, storage = getStorage()) {
  const now = Date.now(); const low = new Date(now - 14 * 86_400_000).toISOString(); const high = new Date(now + 7 * 86_400_000).toISOString();
  const plans = await storage.list<StoredGoalPlan>(userCol(uid, GOAL_PLANS), { where: [['pendingWeekStartsAt', '>=', low], ['pendingWeekStartsAt', '<=', high]], orderBy: { field: 'pendingWeekStartsAt', direction: 'asc' }, limit: 5 });
  const withGoals = await Promise.all(plans.map(async ({ data: plan }) => {
    const goal = await storage.get<Record<string, unknown>>(userSubDoc(uid, MEMORY, plan.goalId));
    const pending = plan.pendingLaterSteps[0];
    return goal && pending ? { goalId: plan.goalId, planId: plan.planId, goalTitle: String(goal.content ?? ''), weekIndex: pending.weekIndex, weekStartsAt: pending.weekStartsAt, stepCount: pending.stepIds.length } : null;
  }));
  return withGoals.filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.weekStartsAt.localeCompare(b.weekStartsAt) || a.goalTitle.localeCompare(b.goalTitle)).slice(0, 5);
}

export function vagueGoalQuestion(locale: unknown): string {
  const language = typeof locale === 'string' ? locale.toLowerCase().split(/[-_]/, 1)[0] : 'ar';
  if (language === 'en') return 'What do you want to change?';
  if (language === 'he') return 'מה היית רוצה לשנות?';
  return 'ما الذي تريد تغييره؟';
}

function looksLikeScheduledEvent(text: string): boolean {
  const hasEventCue = /(?:موعد|دكتور|طبيب|appointment|meeting|פגישה)/i.test(text);
  if (!hasEventCue) return false;
  const hasClock = /(?:الساعة|\bat\b|בשעה)\s*\d{1,2}(?::\d{2})?|(?:^|\s)\d{1,2}:\d{2}(?=\s|$)/i.test(text);
  const hasDayWord = /(?:بكرا|غدا|غداً|اليوم|\btomorrow\b|\btoday\b|מחר|היום)/i.test(text);
  const hasWeekday = /(?:الأحد|الاحد|الإثنين|الاثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|السبت|\bsunday\b|\bmonday\b|\btuesday\b|\bwednesday\b|\bthursday\b|\bfriday\b|\bsaturday\b|יום\s+(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת))/i.test(text);
  return hasClock || hasDayWord || hasWeekday;
}

/**
 * The longest goal statement taken, in code points after trimming.
 *
 * The accepted text is written whole as the goal's memory — the statement
 * and, after «بدي أفهمك أكتر», the answer joined to it on a new line — and a
 * memory holds at most `MAX_MEMORY_CONTENT_LENGTH`. So this is that bound,
 * not a separate one: 4,100 (V3-F22-04) let a preview pass that the accept
 * then answered with 500 `internal_error`. The app can send more than this
 * (a 2,000-character statement field, a 2,000-character answer), so the
 * preview refuses with `goal_too_long`, which the app explains and answers
 * by offering the same words back to shorten.
 */
export const GOAL_STATEMENT_MAX_CHARACTERS = MAX_MEMORY_CONTENT_LENGTH;

function refuseLongStatement(text: string): void {
  if (Array.from(text).length > GOAL_STATEMENT_MAX_CHARACTERS) {
    apiError(422, 'goal_too_long', { maxCharacters: GOAL_STATEMENT_MAX_CHARACTERS });
  }
}

export async function previewGoalStatement(uid: string, statement: unknown, locale: unknown, storage = getStorage()) {
  const question = vagueGoalQuestion(locale);
  if (typeof statement !== 'string' || !statement.trim()) apiError(422, 'goal_too_vague', { question });
  const text = statement.trim();
  refuseLongStatement(text);
  if (looksLikeScheduledEvent(text)) {
    apiError(422, 'not_a_goal', { classification: 'event', recovery: 'capture' });
  }
  if (Array.from(text).length < 5) apiError(422, 'goal_too_vague', { question });
  const now = new Date(); const summaryId = randomUUID(); const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS).toISOString();
  const preview = { summaryId, revision: 1, understood: { goalText: text }, locale: typeof locale === 'string' ? locale : 'ar', expiresAt };
  await storage.runTransaction(async (tx) => {
    await fence(tx, uid);
    tx.set<StatementPreview>(path(uid, GOAL_STATEMENT_PREVIEWS, summaryId), { ...preview, expiresAt: new Date(expiresAt) });
  });
  return preview;
}

export async function acceptGoalStatement(uid: string, input: { summaryId: string; revision: number; understood: { goalText: string }; idempotencyKey: string }, storage = getStorage()) {
  const receiptId = docIdForKey(`goal-statement-accept:${input.idempotencyKey}`); const fingerprint = hash(input);
  const receipt = await storage.get<StatementAcceptReceipt>(path(uid, GOAL_STATEMENT_ACCEPTS, receiptId));
  if (receipt) { if (receipt.fingerprint !== fingerprint) apiError(409, 'key_reused'); return { goalId: receipt.goalId }; }
  const preview = await storage.get<StatementPreview>(path(uid, GOAL_STATEMENT_PREVIEWS, input.summaryId));
  const expiresAt = storedInstantMs(preview?.expiresAt);
  if (!preview || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) apiError(410, 'gone');
  if (preview.revision !== input.revision || !input.understood || typeof input.understood.goalText !== 'string') apiError(409, 'stale');
  refuseLongStatement(input.understood.goalText.trim());
  const created = await createManualMemoryIdempotent(
    uid,
    { kind: 'goal', content: input.understood.goalText, language: preview.locale },
    new Date().toISOString(),
    `goal-statement:${input.idempotencyKey}`,
    { storage },
  );
  await storage.runTransaction(async (tx) => {
    const [existing] = await Promise.all([
      tx.get<StatementAcceptReceipt>(path(uid, GOAL_STATEMENT_ACCEPTS, receiptId)),
      fence(tx, uid),
    ]);
    if (existing && existing.fingerprint !== fingerprint) apiError(409, 'key_reused');
    if (!existing) tx.set(path(uid, GOAL_STATEMENT_ACCEPTS, receiptId), { fingerprint, goalId: created.id, createdAt: new Date().toISOString() });
    tx.delete(path(uid, GOAL_STATEMENT_PREVIEWS, input.summaryId));
  });
  return { goalId: created.id };
}

export async function supersedeGoalPlanLineage(uid: string, oldGoalId: string, newGoalId: string, storage = getStorage()): Promise<void> {
  const now = new Date().toISOString();
  await storage.runTransaction(async (tx) => {
    const [replacement, account] = await Promise.all([
      tx.get(path(uid, MEMORY, newGoalId)),
      tx.get<UserDocument<{ deletedAt?: unknown }>>(userDoc(uid)),
    ]);
    // The memory supersession and this follow-up are separate transactions.
    // Reading both fences here makes an account deletion or memory deletion
    // invalidate this commit instead of recreating goal-plan rows below it.
    // `liveAccount`, not only `deletedAt`: a swept root, or one re-created
    // without a trust record, is not a live account either (Q772-001).
    if (!replacement || !liveAccount(account)) return;
    const lineage = await lineageFor(tx, uid, oldGoalId) ?? { lineageId: oldGoalId, state: 'active' as const, currentGoalId: oldGoalId, activeDraftPlanId: null, latestConfirmedPlanId: null, updatedAt: now };
    const [plans, times, links, claims] = await Promise.all([
      tx.list<StoredGoalPlan>(userCol(uid, GOAL_PLANS)), tx.list<StoredTimes>(userCol(uid, GOAL_PLAN_TIMES)), tx.list<GoalNodeLink>(userCol(uid, GOAL_GRAPH_LINKS)),
      tx.list<GenerationClaim>(userCol(uid, GOAL_PLAN_CLAIMS)),
    ]);
    for (const row of plans.filter((row) => row.data.lineageId === lineage.lineageId)) {
      const plan = row.data;
      tx.set(planPath(uid, row.id), { ...plan, goalId: newGoalId, status: plan.status === 'confirmed' ? 'superseded' : 'superseded', pendingLaterSteps: [], pendingWeekStartsAt: undefined, updatedAt: now });
    }
    for (const row of times.filter((row) => row.data.lineageId === lineage.lineageId)) tx.set(timesPath(uid, row.id), { ...row.data, goalId: newGoalId, invalidated: true, updatedAt: now });
    for (const row of links.filter((row) => row.data.goalMemoryId === oldGoalId)) tx.set(path(uid, GOAL_GRAPH_LINKS, row.id), { ...row.data, goalMemoryId: newGoalId, updatedAt: now });
    for (const row of claims.filter((row) => row.data.lineageId === lineage.lineageId)) tx.delete(path(uid, GOAL_PLAN_CLAIMS, row.id));
    const next: GoalLineage = { ...lineage, currentGoalId: newGoalId, activeDraftPlanId: null, latestConfirmedPlanId: null, updatedAt: now };
    tx.set(linePath(uid, oldGoalId), next); tx.set(linePath(uid, newGoalId), next);
  });
}

export async function markGoalLineageDeleting(uid: string, goalId: string, storage = getStorage()): Promise<void> {
  const now = new Date().toISOString();
  await storage.runTransaction(async (tx) => {
    const [account, found] = await Promise.all([tx.get(userDoc(uid)), lineageFor(tx, uid, goalId)]);
    // A goal deleted under an account that is itself being deleted (#772):
    // nothing to mark, since every writer is fenced and the sweep takes the
    // lineage; a mark written now would re-create it after the sweep.
    if (!liveAccount(account)) return;
    const lineage = found ?? { lineageId: goalId, state: 'active' as const, currentGoalId: goalId, activeDraftPlanId: null, latestConfirmedPlanId: null, updatedAt: now };
    const aliases = await tx.list<GoalLineage>(userCol(uid, GOAL_LINEAGES));
    for (const row of aliases.filter((row) => row.data.lineageId === lineage.lineageId)) tx.set(path(uid, GOAL_LINEAGES, row.id), { ...row.data, state: 'deleting', updatedAt: now });
    tx.set(linePath(uid, goalId), { ...lineage, state: 'deleting', updatedAt: now });
  });
}

/** Statuses a goal's step can still be asked about; anything else is history. */
const OPEN_STEP_STATUSES: ReadonlySet<string> = new Set(['draft', 'active', 'deferred', 'missed']);

/**
 * Deleting a goal takes the work its plan saved (QA v3 V3-F22-12): open steps
 * leave Today through the Delete command, habits go with their occurrences
 * unless the user chose to keep them. A step already done or dropped stays in
 * history. Runs before the lineage delete, which takes the links with it.
 */
export async function retireGoalWork(
  uid: string,
  goalIds: readonly string[],
  options: { keepHabits?: boolean },
  storage = getStorage(),
): Promise<void> {
  const links = (await storage.list<GoalNodeLink>(userCol(uid, GOAL_GRAPH_LINKS))).map((row) => row.data)
    .filter((link) => goalIds.includes(link.goalMemoryId) && link.state === 'linked' && Boolean(link.entityId));
  const stepIds = links.filter((link) => link.entityKind === 'commitment').map((link) => link.entityId!);
  if (stepIds.length > 0) {
    const now = new Date().toISOString();
    await storage.runTransaction(async (tx) => {
      const [user, before] = await Promise.all([tx.get<UserDocument>(userDoc(uid)), loadDomainState(tx, uid)]);
      if (!liveAccount(user)) return;
      let candidate = before;
      const events: DomainEvent[] = [];
      for (const id of stepIds) {
        const step = candidate.commitments[id];
        if (!step || !OPEN_STEP_STATUSES.has(step.status)) continue;
        const transition = applyCommand(candidate, { type: 'Delete', commitmentId: id, now });
        candidate = transition.newState;
        events.push(...transition.events);
      }
      if (events.length > 0) writeDomainDiff(tx, uid, before, candidate, events, user, now);
    });
  }
  if (options.keepHabits) return;
  const services = createHabitServices(storage);
  for (const link of links.filter((entry) => entry.entityKind === 'habit')) {
    await removeHabitWithOccurrences(services, uid, link.entityId!);
  }
}

export async function deleteGoalPlanLineage(uid: string, goalIds: readonly string[], storage = getStorage()): Promise<void> {
  const aliases = await storage.list<GoalLineage>(userCol(uid, GOAL_LINEAGES));
  const lineageIds = new Set(aliases.filter((row) => goalIds.includes(row.data.currentGoalId) || goalIds.includes(row.data.lineageId)).map((row) => row.data.lineageId));
  for (const id of goalIds) lineageIds.add(id);
  await storage.runTransaction(async (tx) => {
    const collections = [GOAL_PLANS, GOAL_PLAN_TIMES, GOAL_PLAN_OUTCOMES, GOAL_PLAN_CLAIMS, GOAL_LINEAGES, GOAL_GRAPH_LINKS] as const;
    const [account, listings] = await Promise.all([
      tx.get(userDoc(uid)),
      Promise.all(collections.map((collection) => tx.list<Record<string, unknown>>(userCol(uid, collection)))),
    ]);
    collections.forEach((collection, index) => {
      for (const row of listings[index]!) {
        const data = row.data;
        const owned = (typeof data.lineageId === 'string' && lineageIds.has(data.lineageId))
          || (typeof data.goalId === 'string' && goalIds.includes(data.goalId))
          || (typeof data.goalMemoryId === 'string' && goalIds.includes(data.goalMemoryId));
        if (owned) tx.delete(path(uid, collection, row.id));
      }
    });
    // The deletes above always run. The tombstones below are new documents,
    // and under an account being deleted they would outlive the sweep (#772):
    // they are written only while the account is live.
    if (!liveAccount(account)) return;
    const deletedAt = new Date().toISOString();
    for (const goalId of goalIds) {
      tx.set<GoalLineage>(linePath(uid, goalId), {
        lineageId: docIdForKey(`deleted-goal-lineage:${goalId}`),
        state: 'deleting',
        currentGoalId: '',
        activeDraftPlanId: null,
        latestConfirmedPlanId: null,
        updatedAt: deletedAt,
      });
    }
  });
}

export function isPlanImperative(text: string): boolean {
  const folded = text.normalize('NFKD').replace(/[\u064B-\u065F\u0591-\u05C7]/g, '').trim().toLowerCase();
  return /^(?:ابني|اعمل|اقترح|بدي)(?:(?:لي)|(?:\s+(?:لي|الي)))?\s+خطة(?:\s|$)/.test(folded)
    || /^(?:make|build|give me)\s+(?:me\s+)?a?\s*plan\b/.test(folded)
    || /^(?:תבנה(?:\s+לי)?|תכין\s+לי)\s+תוכנית(?:\s|$)/.test(folded);
}
