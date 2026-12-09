import type { Commitment } from '../../../src/domain/stateMachine';
import type { RankedItem } from '../../priority/mobileRanking';
import type { DeviceCalendarLink } from '../calendar/deviceCalendarLinks';

/**
 * One commitment, as the phone reads it.
 *
 * `rank` and `reasonCodes` are present only when the priority module is on
 * (UC-2.8, #169) — absent means "this build does not rank", which the client
 * renders as the time order it has always used, rather than as rank 0.
 *
 * `deviceCalendarLink` (UC-3.1, #185) draws the same distinction, and it is the
 * reason it is optional rather than always null. **Absent** means this response
 * did not look the link up; **null** means it looked and there is none. A
 * client that treated the two as one would read a 409 conflict body — which
 * carries a commitment but no link, because a refusal is not a source of sync
 * state — as proof that the user's calendar event had been unlinked, and would
 * write a second one.
 *
 * The lists and the single-commitment reads always answer, so the reconcile
 * pass has a complete picture from exactly the responses it already holds.
 */
export function commitmentToMobileDto(
  commitment: Commitment,
  ranked?: RankedItem,
  link?: DeviceCalendarLink | null,
  addedFrom?: { kind: 'email_self_reply'; evidence: string },
) {
  return {
    id: commitment.id,
    kind: commitment.kind,
    title: commitment.title,
    description: commitment.description,
    person: commitment.person,
    status: commitment.status,
    priority: commitment.priority,
    // Always present, and explicitly `null` when there is none (#415). A client
    // cannot tell "this server does not send categories" from "this commitment
    // has none" when both arrive as `undefined`, and the filter bar has to: the
    // first means hide the bar, the second means show the row under "All".
    category: commitment.category,
    categorySource: commitment.categorySource,
    timeSpec: commitment.timeSpec,
    // The place reminder (closure CL4), only when there is one. Kind, the
    // phone's opaque place id and the place's name — never a coordinate.
    ...(commitment.locationTrigger ? { locationTrigger: commitment.locationTrigger } : {}),
    currentAckState: commitment.currentAckState,
    postponedUntil: commitment.postponedUntil,
    createdAt: commitment.createdAt,
    updatedAt: commitment.updatedAt,
    confirmedAt: commitment.confirmedAt,
    completedAt: commitment.completedAt,
    droppedAt: commitment.droppedAt,
    ...(ranked ? { rank: ranked.rank, reasonCodes: ranked.reasonCodes } : {}),
    ...(link === undefined ? {} : { deviceCalendarLink: link }),
    ...(addedFrom ? { addedFrom } : {}),
  };
}

/**
 * `calendarOrphans` is the other half of the calendar sync (UC-3.1, #185).
 *
 * The rows say which event each commitment owns; this says which events are
 * owned by a commitment that is gone. A phone cannot work the second out for
 * itself — a commitment that vanished from a list and a commitment that was
 * cancelled look identical from there — and without it "deleting the commitment
 * removes the event" is a promise no code keeps.
 *
 * Absent means this response did not compute it, and `[]` means it did and
 * there are none, for the same reason `deviceCalendarLink` distinguishes the
 * two: the sync deletes what appears here, so "I did not look" must never be
 * readable as "I looked and found nothing".
 */
export function commitmentListResponse(
  commitments: Commitment[],
  ranking?: Map<string, RankedItem>,
  links?: Map<string, DeviceCalendarLink>,
  calendarOrphans?: { commitmentId: string; link: DeviceCalendarLink }[],
  addedFrom?: ReadonlyMap<string, { kind: 'email_self_reply'; evidence: string }>,
) {
  return {
    items: commitments.map((commitment) => commitmentToMobileDto(
      commitment,
      ranking?.get(commitment.id),
      // `?? null` rather than the lookup's own undefined: a list that was given
      // the link map answers for every row, including the rows with no link.
      links === undefined ? undefined : links.get(commitment.id) ?? null,
      addedFrom?.get(commitment.id),
    )),
    ...(calendarOrphans === undefined ? {} : { calendarOrphans }),
  };
}

export function mobileError(message: string, status = 400): Response {
  return Response.json({ success: false, error: message }, { status });
}

/**
 * The words a caught, untyped error may put in a response body.
 *
 * A route's last-resort catch used to answer `error.message` as it was. Most
 * of those messages are this codebase's own validation sentences ("title is
 * required"), but the same catch also receives what the storage and Google
 * clients throw: a Firestore `FAILED_PRECONDITION` names the project, the
 * database, the collection and a console link; a document error quotes a path
 * keyed by uid. None of that is the caller's business.
 *
 * So a message passes only when it reads like one of ours: one short line, no
 * URL, no resource path, no gRPC status prefix, and not from an error that
 * carries a numeric `code` (the shape every Google client error has).
 * Everything else becomes the route's own fixed fallback. The client never
 * shows `error` to the person anyway (`userFacingMessage` switches on status
 * and `reason`), so this costs nothing but the leak.
 */
const UNSAFE_MESSAGE = /:\/\/|\bprojects\/|\bdatabases\/|\bdocuments\/|\busers\/[^\s]|^\d+\s+[A-Z_]+:|[\r\n]/;
const SAFE_MESSAGE_MAX = 200;

export function safeErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  if (typeof (error as { code?: unknown }).code === 'number') return fallback;
  const message = error.message;
  if (!message || message.length > SAFE_MESSAGE_MAX || UNSAFE_MESSAGE.test(message)) return fallback;
  return message;
}

/**
 * The last-resort catch of a mobile route.
 *
 * A 5xx is by definition not something the caller did, so its body is always
 * the fixed fallback. A 4xx keeps a message only when `safeErrorMessage` lets
 * it through.
 */
export function mobileCaughtError(error: unknown, fallback: string, status = 400): Response {
  const message = status >= 500 ? fallback : safeErrorMessage(error, fallback);
  return mobileError(message, status);
}
