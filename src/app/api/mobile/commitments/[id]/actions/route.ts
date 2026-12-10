import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../../../lib/auth/mobileAuth';
import { AccountUnavailableError, accountUnavailableResponse } from '../../../../../../../lib/account/accountLiveness';
import {
  applyCommitmentAction,
  InvalidTransitionError,
  type CommitmentActionName,
} from '../../../../../../../lib/services/mobile/commitmentService';
import { ClientActionIdReusedError, StaleCommitmentError } from '../../../../../../../lib/services/mobile/participantState';
import {
  etagFor,
  ifMatchFrom,
  invalidTransitionResponse,
  staleCommitmentResponse,
} from '../../../../../../../lib/services/mobile/preconditions';
import { commitmentToMobileDto, mobileError, safeErrorMessage } from '../../../../../../../lib/services/mobile/response';
import { getDeviceCalendarLink } from '../../../../../../../lib/services/calendar/deviceCalendarLinks';
import { RequestBodyTooLargeError, readJsonBody, requestBodyTooLargeResponse } from '../../../../../../../lib/net/requestBody';
import { learnOutcomesWithin } from '../../../../../../../lib/intelligence/outcomeLearning';
import { applyPostponeSlot, postponeSlots, SlotDecisionError } from '../../../../../../../lib/planning/postponeSlots';
import { resolveSmartPostpone } from '../../../../../../../lib/release/m4bCapabilities';
import { addedFromByCommitment } from '../../../../../../../lib/intelligence/autoAdds';

export const dynamic = 'force-dynamic';

const ACTIONS: readonly CommitmentActionName[] = ['complete', 'postpone', 'cancel', 'aware', 'reopen', 'unpostpone'];
const CLIENT_ACTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  const { id } = await params;
  let body: { action?: unknown; postponedUntil?: unknown; clientActionId?: unknown; fromSlot?: unknown; slotToken?: unknown };
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(error);
    return mobileError('Invalid JSON request body');
  }
  // `null` is JSON; reading `.action` off it was a 500 rather than this 400.
  if (!body || typeof body !== 'object' || Array.isArray(body)) return mobileError('Invalid JSON request body');

  if (!ACTIONS.includes(body.action as CommitmentActionName)) {
    return mobileError(`Unknown commitment action: ${String(body.action)}`);
  }
  // A notification tap replayed by the phone's outbox (#200). Random, from the
  // device; a lower-case UUID so it is also a valid document id.
  if (body.clientActionId !== undefined
    && (typeof body.clientActionId !== 'string' || !CLIENT_ACTION_ID.test(body.clientActionId))) {
    return mobileError('clientActionId must be a lower-case UUID');
  }
  if (body.fromSlot !== undefined || body.slotToken !== undefined) {
    if (body.action !== 'postpone' || body.fromSlot !== true || typeof body.slotToken !== 'string' || !resolveSmartPostpone()) {
      return mobileError('fromSlot and slotToken are only valid together for smart postpone');
    }
  }

  try {
    // The If-Match is carried into the same transaction that writes, so an
    // action from a device holding a stale copy is refused rather than
    // applied (#148).
    const { commitment, replayed } = body.fromSlot === true
      ? await applyPostponeSlot(user.uid, id, {
        postponedUntil: body.postponedUntil as string,
        slotToken: body.slotToken as string,
        ...(typeof body.clientActionId === 'string' ? { clientActionId: body.clientActionId } : {}),
      })
      : await applyCommitmentAction(id, body.action as CommitmentActionName, {
        postponedUntil: body.postponedUntil,
        participantId: user.uid,
        expectedValidator: ifMatchFrom(request),
        ...(typeof body.clientActionId === 'string' ? { clientActionId: body.clientActionId } : {}),
      });
    // A postpone moves the event and a cancel removes it, so the link travels
    // with the answer rather than costing the client a second request (#185).
    const link = await getDeviceCalendarLink(user.uid, id);
    // Completed, postponed and dropped are what the proactive loop learns
    // from; recorded here, as they happen, rather than only when somebody
    // opens the loop's own screen (review of 2026-10-03). Idempotent per
    // event, gated and consent-checked inside, and never fails the action.
    if (body.action !== 'aware') await learnOutcomesWithin(user.uid);
    const addedFrom = await addedFromByCommitment(user.uid, [commitment]);
    return Response.json({
      success: true,
      id,
      commitment: commitmentToMobileDto(commitment, undefined, link, addedFrom.get(commitment.id)),
      ...(replayed ? { replayed: true } : {}),
    }, { headers: { ETag: etagFor(commitment) } });
  } catch (error) {
    if (error instanceof AccountUnavailableError) return accountUnavailableResponse();
    if (error instanceof SlotDecisionError) {
      const fresh = await postponeSlots(user.uid, id);
      return Response.json({ success: false, error: error.code, slots: fresh?.slots ?? [], complete: fresh?.complete ?? false }, { status: 409 });
    }
    if (error instanceof StaleCommitmentError) {
      const addedFrom = await addedFromByCommitment(user.uid, [error.current]);
      return staleCommitmentResponse(error.current, addedFrom.get(error.current.id));
    }
    if (error instanceof InvalidTransitionError) return invalidTransitionResponse();
    if (error instanceof ClientActionIdReusedError) {
      return Response.json({ success: false, reason: 'client_action_id_reused' }, { status: 409 });
    }
    const message = safeErrorMessage(error, 'Action failed');
    return mobileError(message, message === 'Commitment not found' ? 404 : 400);
  }
}
