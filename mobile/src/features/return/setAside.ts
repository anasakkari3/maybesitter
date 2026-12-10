/**
 * «وضع القديم جانبًا» and its undo, against the server (launch lane `return`).
 *
 * Setting aside is the product's own postpone, not a new state: the item
 * leaves Today and the next-step pick, stays in «أشيائي», and comes back on
 * its morning. Undo is `unpostpone`, which lifts only the postpone it names,
 * so a day the person has since chosen is refused (409) and left alone.
 *
 * One at a time on purpose: every command is a transaction on the same
 * account document, and ten at once would contend with each other.
 */
import type { CommitmentAction } from '../../api/endpoints/commitments';
import { AccountChangedError, ConflictError, NetworkError, NotFoundError, TimeoutError } from '../../api/errors';
import { returnTimes } from './oldItems';
import type { AsideEntry } from './returnVisit';
import { peekVisit, setEntries } from './returnVisitStore';

export type Act = (
  id: string,
  action: Extract<CommitmentAction, 'postpone' | 'unpostpone'>,
  options: { postponedUntil: string; clientActionId: string; asUid: string },
) => Promise<unknown>;

/** Nothing sent after this one would fare better. */
const ends = (error: unknown) =>
  error instanceof NetworkError || error instanceof TimeoutError || error instanceof AccountChangedError;

const change = async (uid: string, next: (entries: AsideEntry[]) => AsideEntry[]) => {
  const visit = peekVisit(uid);
  if (visit) await setEntries(uid, next(visit.entries));
};

export async function setAside({ uid, ids, now, timeZone, act, uuid }: {
  uid: string; ids: readonly string[]; now: Date; timeZone: string; act: Act; uuid: () => string;
}): Promise<void> {
  const visit = peekVisit(uid);
  if (!visit) return;
  // Asked again, an item keeps its first time and its first id, so a send
  // whose answer was lost is repeated rather than done twice.
  const known = new Set(visit.entries.map((entry) => entry.id));
  const fresh = ids.filter((id) => !known.has(id));
  const times = returnTimes(visit.entries.length + fresh.length, now, timeZone).slice(visit.entries.length);
  await setEntries(uid, [
    ...visit.entries,
    ...fresh.map((id, index): AsideEntry => ({ id, until: times[index]!, actionId: uuid(), undoId: uuid(), moved: false })),
  ]);

  const asked = new Set(ids);
  for (const entry of peekVisit(uid)?.entries ?? []) {
    if (entry.moved || !asked.has(entry.id)) continue;
    try {
      await act(entry.id, 'postpone', { postponedUntil: entry.until, clientActionId: entry.actionId, asUid: uid });
      await change(uid, (entries) => entries.map((one) => (one.id === entry.id ? { ...one, moved: true } : one)));
    } catch (error) {
      if (ends(error)) return;
    }
  }
}

/** Puts back everything this visit set aside, the sends with a lost answer included. */
export async function putBack({ uid, act }: { uid: string; act: Act }): Promise<void> {
  for (const entry of peekVisit(uid)?.entries ?? []) {
    try {
      await act(entry.id, 'unpostpone', { postponedUntil: entry.until, clientActionId: entry.undoId, asUid: uid });
    } catch (error) {
      if (ends(error)) return;
      // No longer put off to that time, or no longer there: theirs now.
      if (!(error instanceof ConflictError || error instanceof NotFoundError)) continue;
    }
    await change(uid, (entries) => entries.filter((one) => one.id !== entry.id));
  }
}
