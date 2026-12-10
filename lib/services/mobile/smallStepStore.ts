/**
 * Where a commitment's small step is kept (launch 2026-12-10).
 *
 * One document per commitment, `users/{uid}/smallSteps/{commitmentId}`. Not a
 * field on the commitment: that is a domain aggregate replayed from its event
 * log, and a model's suggestion about how to begin is not a fact about it.
 *
 * Kept apart from `smallStepService.ts` so that `participantState.ts` can
 * remove documents in the transaction that closes their commitments without
 * reaching a model through its imports.
 */
import type { Commitment, DomainState } from '../../../src/domain/stateMachine';
import type { NextStepLocale } from '../../../src/contracts/v1/nextStepContracts';
import { docIdForKey, requireDocId, requireUserId, SMALL_STEPS, userSubDoc } from '../../storage/paths';
import type { StorageTransaction } from '../../storage/storageAdapter';

/** How many done steps are remembered, and shown to the model. */
export const SMALL_STEP_DONE_MAX = 10;

export interface StoredSmallStep {
  id: string;
  title: string;
  minutes: number | null;
  /** How many times the person asked for it to be smaller. */
  shrinks: number;
}

export interface StoredSmallSteps {
  commitmentId: string;
  /** The commitment's title these steps were written for. A different one makes the document worth nothing. */
  commitmentTitle: string;
  /** The language the step is written in. */
  locale: NextStepLocale;
  /** `active` with no step means: nothing generated yet. */
  state: 'active' | 'already_small' | 'no_more';
  step: StoredSmallStep | null;
  /** Titles of the steps done, oldest first, at most `SMALL_STEP_DONE_MAX`. */
  done: string[];
  /** Held while one request is asking the model, so a second does not pay to ask too. */
  lease: { owner: string; until: string } | null;
  /** After a failed generation: no new one is started by itself before this. */
  cooldownUntil: string | null;
  updatedAt: string;
}

export function smallStepPath(uid: string, commitmentId: string): string {
  let id: string;
  try {
    id = requireDocId(commitmentId);
  } catch {
    id = docIdForKey(commitmentId);
  }
  return userSubDoc(requireUserId(uid), SMALL_STEPS, id);
}

const CLOSED: ReadonlySet<Commitment['status']> = new Set<Commitment['status']>(['completed', 'dropped', 'archived']);

export function isOpenCommitment(commitment: Commitment): boolean {
  return commitment.confirmedAt !== null && !CLOSED.has(commitment.status);
}

/** The document, when it was written for this commitment as it reads today. */
export function currentSmallSteps(stored: StoredSmallSteps | null, commitment: { title: string }): StoredSmallSteps | null {
  return stored !== null && stored.commitmentTitle === commitment.title ? stored : null;
}

/**
 * Removes the small steps of every commitment this transaction closes or
 * deletes: a paraphrase of a task must not outlive the task.
 */
export function removeClosedSmallSteps(
  tx: StorageTransaction,
  uid: string,
  before: DomainState['commitments'],
  after: DomainState['commitments'],
): void {
  for (const [id, was] of Object.entries(before)) {
    if (!isOpenCommitment(was)) continue;
    const now = after[id];
    if (!now || !isOpenCommitment(now)) tx.delete(smallStepPath(uid, id));
  }
}
