import { apiRequest, apiRequestTagged, type TaggedResult } from '../client';
import { commitmentListSchema, commitmentSchema, type Commitment, type CommitmentList, type LocationTrigger } from '../schemas/common';
import {
  commitmentActionResultSchema,
  commitmentDeleteResultSchema,
  unhandledDismissResultSchema,
  unhandledListSchema,
  type UnhandledItem,
} from '../schemas/commitments';
import type { TimePatch } from '../../features/commitments/timePatch';

/**
 * Today's list. `includeDropped` also brings what was dropped on purpose
 * today (`include=dropped`): the commitments screen's «الكل» only (sim-1120
 * D). Today, the plan and the counts read it without.
 */
export function listToday(input: { timezone: string; referenceTime?: string; includeDropped?: boolean }): Promise<CommitmentList> {
  return apiRequest('GET', '/api/mobile/commitments/today', {
    query: { timezone: input.timezone, referenceTime: input.referenceTime, include: input.includeDropped ? 'dropped' : undefined },
    schema: commitmentListSchema,
  });
}

export function listUpcoming(input: { timezone: string; referenceTime?: string }): Promise<CommitmentList> {
  return apiRequest('GET', '/api/mobile/commitments/upcoming', {
    query: { timezone: input.timezone, referenceTime: input.referenceTime },
    schema: commitmentListSchema,
  });
}

/**
 * One commitment, with the `ETag` a later conditional write needs (#148).
 *
 * The validator is echoed, never built: it is `updatedAt` plus a digest, so a
 * client cannot derive it from the DTO — and must not try, because its shape
 * is the server's to change.
 */
export function getCommitment(id: string): Promise<TaggedResult<Commitment>> {
  return apiRequestTagged('GET', `/api/mobile/commitments/${encodeURIComponent(id)}`, {
    schema: commitmentSchema,
  });
}

export interface CommitmentPatch extends TimePatch {
  title?: string;
  description?: string | null;
  priority?: 'high' | 'normal' | 'low';
  /**
   * Which part of life this belongs to (#415).
   *
   * Absent and `null` differ the way they do for the time fields: absent means
   * the edit did not mention the category, `null` means the user cleared it.
   */
  category?: NonNullable<Commitment['category']> | null;
  /**
   * The place reminder (closure CL4), or `null` to remove it. Exactly the three
   * fields of `LocationTrigger` — `placeReminderBody` builds it, so a place's
   * coordinates cannot ride along.
   */
  locationTrigger?: LocationTrigger | null;
}

/**
 * A partial update.
 *
 * The body is spread from `buildTimePatch` (#208) so a plain time move sends
 * only `dueDate`. The defect that motivated it: sending `reminderTime` on
 * every move silently re-anchored the reminder, so dragging a commitment an
 * hour later also destroyed a lead the user had set deliberately.
 */
export function patchCommitment(
  id: string,
  patch: CommitmentPatch,
  /**
   * The `ETag` of the commitment the screen rendered. With it, an edit from a
   * screen that has gone stale is refused with 409 `stale_commitment` instead
   * of silently overwriting a newer change from another device. Without it the
   * write is unconditional, which is what a first write still wants.
   */
  ifMatch?: string,
): Promise<TaggedResult<Commitment>> {
  return apiRequestTagged('PATCH', `/api/mobile/commitments/${encodeURIComponent(id)}`, {
    body: patch,
    schema: commitmentSchema,
    ...(ifMatch ? { ifMatch } : {}),
  });
}

/**
 * `aware` is a tap on a reminder notification (#200): it records
 * `reminder_acknowledged` and changes nothing the user sees. `reopen` is the
 * reverse of `complete` and `cancel` (QA v3 V3-F12-01): «تراجع» after the
 * undo window already sent them. The server refuses it (409) on anything else.
 */
export type CommitmentAction = 'complete' | 'postpone' | 'cancel' | 'aware' | 'reopen' | 'unpostpone';

export function actOnCommitment(
  id: string,
  action: CommitmentAction,
  options: { postponedUntil?: string; ifMatch?: string; clientActionId?: string; slotToken?: string; asUid?: string } = {},
): Promise<TaggedResult<{ success: boolean; id: string; commitment: Commitment; replayed?: true | undefined }>> {
  return apiRequestTagged('POST', `/api/mobile/commitments/${encodeURIComponent(id)}/actions`, {
    body: {
      action,
      ...(options.postponedUntil ? { postponedUntil: options.postponedUntil } : {}),
      // A time picked from the offered free slots (M4b R3.2): the server
      // re-checks it and keeps the item's length. Never sent by the outbox.
      ...(options.slotToken ? { fromSlot: true, slotToken: options.slotToken } : {}),
      // The outbox's idempotency key (#200). The server applies a given id once.
      ...(options.clientActionId ? { clientActionId: options.clientActionId } : {}),
    },
    schema: commitmentActionResultSchema,
    ...(options.ifMatch ? { ifMatch: options.ifMatch } : {}),
    ...(options.asUid !== undefined ? { asUid: options.asUid } : {}),
  });
}

/**
 * Deletes the commitment («احذفها», CA2.3) — not a drop, which is the actions
 * route's `cancel`. It leaves every list, search and Details (404 after), and
 * comes back `status: 'archived'`. `deleted: false, softDeleted: true`: the
 * server keeps the record hidden, and the field names do not claim an erasure.
 */
export function deleteCommitment(id: string, ifMatch?: string) {
  return apiRequest('DELETE', `/api/mobile/commitments/${encodeURIComponent(id)}`, {
    schema: commitmentDeleteResultSchema,
    ...(ifMatch ? { ifMatch } : {}),
  });
}

/**
 * «ما اتصرّفت فيها» (lane E2): appointments that are over and deadlines that
 * passed, still open, most recent first. Done, a new date and «إلغاء عن قصد» go
 * through `actOnCommitment`, the same commands as everywhere else.
 */
export function listUnhandled(input: { referenceTime?: string } = {}): Promise<{ items: UnhandledItem[] }> {
  return apiRequest('GET', '/api/mobile/commitments/unhandled', {
    query: { referenceTime: input.referenceTime },
    schema: unhandledListSchema,
  });
}

/** «لا تسألني عنها»: out of the place, status unchanged. A repeat is a replay, not an error. */
export function dismissUnhandled(commitmentId: string) {
  return apiRequest('POST', '/api/mobile/commitments/unhandled', {
    body: { action: 'dismiss', commitmentId },
    schema: unhandledDismissResultSchema,
  });
}
