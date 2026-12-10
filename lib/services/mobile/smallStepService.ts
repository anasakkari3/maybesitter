/**
 * The small step: one concrete thing to do for the recommended commitment
 * (launch 2026-12-10, owner decision 1).
 *
 *   ensure   the step there is, or the first one
 *   smaller  a smaller one instead, twice at most
 *   done     this one is done, what is next — never the commitment itself
 *
 * ── The read never asks the model ────────────────────────────────
 *
 * `smallStepForCard` is one document read, for the next-step GET. Everything
 * that can spend is behind `takeSmallStep`, which the person's phone calls.
 *
 * ── One generation at a time per commitment ──────────────────────
 *
 * The model call sits between two transactions. The first takes a lease on
 * the document; a second request that finds it waits for the answer instead
 * of paying for one. The second transaction writes only while it still holds
 * the lease and the commitment is still open under the same title, so a slow
 * answer never lands on a task that has changed since.
 *
 * ── A failure leaves the card as it was ──────────────────────────
 *
 * No provider, a cap, a kill switch, a timeout, an answer the validator
 * refused: `unavailable`, and the card shows the commitment's own title. The
 * phone asks again by itself each time it draws the card, so a failure also
 * sets a short cooldown: these calls share the person's daily cap with
 * capture, and a bad afternoon here must not use it up there.
 */
import { randomUUID } from 'node:crypto';
import { isAllDayEventSpec, normalizeStoredCommitment, type Commitment } from '../../../src/domain/stateMachine';
import type {
  NextStepLocale,
  NextStepRecommendationContract,
  SmallStepAction,
  SmallStepAnswerContract,
  SmallStepContract,
  SmallStepReason,
} from '../../../src/contracts/v1/nextStepContracts';
import { assertLiveAccount } from '../../account/accountLiveness';
import { getStorage, requireUserId, userDoc } from '../../storage';
import type { StorageReader } from '../../storage/storageAdapter';
import { isTimedFixedEvent } from '../nextStepPreparation';
import { commitmentDocPath } from './participantState';
import { createSmallStepModel, SMALL_STEP_DEADLINE_MS, type SmallStepModel } from './smallStepModel';
import {
  currentSmallSteps,
  isOpenCommitment,
  SMALL_STEP_DONE_MAX,
  smallStepPath,
  type StoredSmallStep,
  type StoredSmallSteps,
} from './smallStepStore';

/** How often one step may be made smaller. */
export const SMALL_STEP_MAX_SHRINKS = 2;
/** Longer than any generation takes, so only a crashed one is ever taken over. */
export const SMALL_STEP_LEASE_MS = 15_000;
export const SMALL_STEP_COOLDOWN_MS = 10 * 60_000;
/** How long a request waits for another one's generation. Under the phone's own 15 s. */
export const SMALL_STEP_WAIT_MS = SMALL_STEP_DEADLINE_MS;
const POLL_MS = 400;

/** The card was showing a step that is not the current one any more. */
export class StaleSmallStepError extends Error {
  constructor() {
    super('small step is stale or invalid');
    this.name = 'StaleSmallStepError';
  }
}

export interface SmallStepOptions {
  readonly now?: () => Date;
  readonly model?: SmallStepModel;
  readonly waitMs?: number;
}

/** An ordinary open task: not something that happens at its own time. */
export function smallStepEligible(commitment: Commitment | null): commitment is Commitment {
  return commitment !== null && isOpenCommitment(commitment)
    && !isTimedFixedEvent(commitment) && !isAllDayEventSpec(commitment.timeSpec);
}

function contractOf(step: StoredSmallStep): SmallStepContract {
  return { id: step.id, title: step.title, ...(step.minutes === null ? {} : { minutes: step.minutes }) };
}

function answer(step: StoredSmallStep | null, reason: SmallStepReason | null): SmallStepAnswerContract {
  return { success: true, smallStep: step ? contractOf(step) : null, reason };
}

async function readCommitment(reader: StorageReader, uid: string, commitmentId: string): Promise<Commitment | null> {
  const stored = await reader.get<Commitment>(commitmentDocPath(uid, commitmentId));
  return stored && stored.id === commitmentId ? normalizeStoredCommitment(stored) : null;
}

/** What the document says without asking the model, in `locale`; undefined when it has to be asked. */
function settled(doc: StoredSmallSteps | null, locale: NextStepLocale): SmallStepAnswerContract | undefined {
  if (!doc) return undefined;
  if (doc.state !== 'active') return answer(null, doc.state);
  // A step in another language is replaced: the app's language changed since.
  return doc.step && doc.locale === locale ? answer(doc.step, null) : undefined;
}

/**
 * `primaryStep.smallStep` for the next-step GET: an object, `null`, or
 * `undefined` for "none generated yet". One read, and never an error — the
 * card is worth more than this line of it.
 */
export async function smallStepForCard(
  uid: string,
  primaryStep: NonNullable<NextStepRecommendationContract['primaryStep']>,
  commitment: Commitment | null,
  locale: NextStepLocale,
): Promise<SmallStepContract | null | undefined> {
  if (primaryStep.purpose === 'prepare' || !smallStepEligible(commitment)) return null;
  try {
    const stored = await getStorage().get<StoredSmallSteps>(smallStepPath(uid, primaryStep.commitmentId));
    return settled(currentSmallSteps(stored, commitment), locale)?.smallStep;
  } catch {
    return undefined;
  }
}

type Claim =
  | { kind: 'answer'; answer: SmallStepAnswerContract }
  | { kind: 'busy'; answer: SmallStepAnswerContract }
  | { kind: 'claimed'; owner: string; doc: StoredSmallSteps };

export interface TakeSmallStepInput {
  readonly commitmentId: string;
  readonly action: SmallStepAction;
  /** The step on the card. Required for `smaller` and `done`. */
  readonly stepId?: string;
  readonly locale: NextStepLocale;
}

export async function takeSmallStep(
  uid: string,
  input: TakeSmallStepInput,
  options: SmallStepOptions = {},
): Promise<SmallStepAnswerContract> {
  requireUserId(uid);
  const now = options.now ?? (() => new Date());
  const startedAt = Date.now();
  const waitMs = options.waitMs ?? SMALL_STEP_WAIT_MS;

  let claim = await claimStep(uid, input, now());
  while (claim.kind === 'busy') {
    if (Date.now() - startedAt + POLL_MS > waitMs) return claim.answer;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    claim = await claimStep(uid, input, now());
  }
  if (claim.kind === 'answer') return claim.answer;

  // What waiting has already used comes out of the model's time, so the whole
  // request stays inside one deadline.
  const deadlineMs = Math.max(1, SMALL_STEP_DEADLINE_MS - (Date.now() - startedAt));
  const { doc, owner } = claim;
  const ask = options.model ?? createSmallStepModel(uid, { deadlineMs });
  const outcome = await ask({
    commitmentTitle: doc.commitmentTitle,
    smallerThan: input.action === 'smaller' ? doc.step!.title : null,
    doneTitles: doc.done,
    language: input.locale,
  }).catch(() => ({ kind: 'failed' as const, reason: 'provider_error' }));

  return getStorage().runTransaction(async (tx) => {
    const path = smallStepPath(uid, input.commitmentId);
    assertLiveAccount(await tx.get(userDoc(uid)));
    const commitment = await readCommitment(tx, uid, input.commitmentId);
    const stored = await tx.get<StoredSmallSteps>(path);
    if (!smallStepEligible(commitment)) return answer(null, 'not_eligible');
    const held = currentSmallSteps(stored, commitment);
    // Renamed while the model was thinking, or a «Done» took the lease over:
    // this answer is for a step nobody is looking at.
    if (!held || held.lease?.owner !== owner) return settled(held, input.locale) ?? answer(null, 'unavailable');

    const at = now();
    const write = (changes: Partial<StoredSmallSteps>): void => {
      tx.set<StoredSmallSteps>(path, { ...held, lease: null, cooldownUntil: null, updatedAt: at.toISOString(), ...changes });
    };
    if (outcome.kind === 'failed') {
      write({ cooldownUntil: new Date(at.getTime() + SMALL_STEP_COOLDOWN_MS).toISOString() });
      return answer(input.action === 'smaller' ? held.step : null, 'unavailable');
    }
    if (outcome.kind === 'none') {
      if (input.action === 'smaller') {
        // Remembered, so pressing again does not pay to hear it again.
        const step = { ...held.step!, shrinks: SMALL_STEP_MAX_SHRINKS };
        write({ step });
        return answer(step, 'smallest');
      }
      const state = held.done.length > 0 ? 'no_more' : 'already_small';
      write({ state, step: null });
      return answer(null, state);
    }
    const step: StoredSmallStep = {
      id: randomUUID(),
      title: outcome.title,
      minutes: outcome.minutes,
      shrinks: input.action === 'smaller' ? held.step!.shrinks + 1 : 0,
    };
    write({ state: 'active', step, locale: input.locale });
    return answer(step, null);
  });
}

/** Answers from the document, or takes the lease on it to go and ask the model. */
async function claimStep(uid: string, input: TakeSmallStepInput, now: Date): Promise<Claim> {
  return getStorage().runTransaction(async (tx): Promise<Claim> => {
    const path = smallStepPath(uid, input.commitmentId);
    assertLiveAccount(await tx.get(userDoc(uid)));
    const commitment = await readCommitment(tx, uid, input.commitmentId);
    const stored = await tx.get<StoredSmallSteps>(path);
    if (!smallStepEligible(commitment)) {
      if (stored) tx.delete(path);
      return { kind: 'answer', answer: answer(null, 'not_eligible') };
    }
    const doc = currentSmallSteps(stored, commitment);
    const passed = (instant: string | null | undefined): boolean => !instant || Date.parse(instant) <= now.getTime();

    const base: StoredSmallSteps = doc ?? {
      commitmentId: input.commitmentId,
      commitmentTitle: commitment.title,
      locale: input.locale,
      state: 'active',
      step: null,
      done: [],
      lease: null,
      cooldownUntil: null,
      updatedAt: now.toISOString(),
    };
    const take = (changes: Partial<StoredSmallSteps>): Claim => {
      const owner = randomUUID();
      const next: StoredSmallSteps = {
        ...base, ...changes,
        lease: { owner, until: new Date(now.getTime() + SMALL_STEP_LEASE_MS).toISOString() },
        updatedAt: now.toISOString(),
      };
      tx.set<StoredSmallSteps>(path, next);
      return { kind: 'claimed', owner, doc: next };
    };

    if (input.action === 'ensure') {
      const known = settled(doc, input.locale);
      if (known) return { kind: 'answer', answer: known };
      if (!passed(doc?.lease?.until)) return { kind: 'busy', answer: answer(null, 'unavailable') };
      if (!passed(doc?.cooldownUntil)) return { kind: 'answer', answer: answer(null, 'unavailable') };
      return take({ step: null });
    }

    const step = doc?.step;
    if (!step || step.id !== input.stepId) throw new StaleSmallStepError();
    // «Done» wins over a generation in flight: the person has moved on from
    // the step it was about.
    if (input.action === 'done') {
      const done = [...base.done, step.title].slice(-SMALL_STEP_DONE_MAX);
      // Enough small steps for one commitment: what is left is the thing
      // itself, and one commitment does not use up the day's model calls.
      if (done.length >= SMALL_STEP_DONE_MAX) {
        tx.set<StoredSmallSteps>(path, { ...base, state: 'no_more', step: null, done, lease: null, updatedAt: now.toISOString() });
        return { kind: 'answer', answer: answer(null, 'no_more') };
      }
      return take({ state: 'active', step: null, done });
    }
    if (step.shrinks >= SMALL_STEP_MAX_SHRINKS) return { kind: 'answer', answer: answer(step, 'smallest') };
    if (!passed(doc?.lease?.until)) return { kind: 'busy', answer: answer(step, 'unavailable') };
    if (!passed(doc?.cooldownUntil)) return { kind: 'answer', answer: answer(step, 'unavailable') };
    return take({});
  });
}
