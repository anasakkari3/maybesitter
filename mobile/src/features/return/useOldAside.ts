import { useCallback, useMemo, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { onlineManager, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { actOnCommitment } from '../../api/endpoints/commitments';
import { NotFoundError } from '../../api/errors';
import { invalidateCommitments, useFootballSettings, usePlan, useSavedWeek, useToday, useUid } from '../../api/queries';
import type { Commitment } from '../../api/schemas/common';
import { dayKey } from '../../i18n/format';
import { useTimeZone } from '../../i18n/timezone';
import { savedPlacements, withAcceptedPlan } from '../plan/savedPlacement';
import { oldItems } from './oldItems';
import { peekVisit, whileWorking } from './returnVisitStore';
import { putBack, setAside, type Act } from './setAside';

const act: Act = (id, action, options) => actOnCommitment(id, action, options);

/** Answered, or answered "this account has none of that" (the feature is off). */
const known = (query: Pick<UseQueryResult, 'isSuccess' | 'error'>) => query.isSuccess || query.error instanceof NotFoundError;

/**
 * What «وضع القديم جانبًا» would move now, and the two things it can do.
 *
 * Nothing is old until everything that could say otherwise has been read: a
 * saved day or a match the phone has not heard about yet is exactly the item
 * this must not hide.
 */
export function useOldAside(): {
  old: readonly Commitment[];
  trouble: 'aside' | 'undo' | null;
  aside: () => Promise<void>;
  undo: () => Promise<boolean>;
} {
  const uid = useUid();
  const client = useQueryClient();
  const timeZone = useTimeZone();
  const today = useToday();
  const week = useSavedWeek();
  const plan = usePlan(dayKey(new Date(), timeZone));
  const football = useFootballSettings();
  const [trouble, setTrouble] = useState<'aside' | 'undo' | null>(null);

  const ready = known(week) && known(plan) && known(football);
  const select = useCallback((items: readonly Commitment[]): Commitment[] => (ready ? oldItems(items, {
    now: new Date(),
    timeZone,
    placements: withAcceptedPlan(savedPlacements(week.data), plan.data),
    keep: new Set((football.data?.fixtures ?? []).map((fixture) => fixture.commitmentId)),
  }) : []), [ready, timeZone, week.data, plan.data, football.data]);

  const old = useMemo(() => select(today.data?.items ?? []), [select, today.data]);

  const { refetch } = today;
  const aside = useCallback(() => whileWorking(uid, async () => {
    setTrouble(null);
    // Offline a read waits for a connection instead of failing, and this would
    // move things by itself hours later.
    if (!onlineManager.isOnline()) { setTrouble('aside'); return; }
    // Read again first: the list on screen may be hours old, and something in
    // it may have been given a day on another phone since.
    const fresh = await refetch();
    const shown = new Set(old.map((item) => item.id));
    const ids = fresh.isError || !fresh.data ? null : select(fresh.data.items).map((item) => item.id).filter((id) => shown.has(id));
    if (ids === null) { setTrouble('aside'); return; }
    if (ids.length === 0) return;
    await setAside({ uid, ids, now: new Date(), timeZone, act, uuid: () => Crypto.randomUUID() });
    if (!peekVisit(uid)?.entries.some((entry) => entry.moved)) setTrouble('aside');
    invalidateCommitments(client, uid);
  }), [uid, old, select, refetch, timeZone, client]);

  const undo = useCallback(async () => {
    let whole = false;
    await whileWorking(uid, async () => {
      setTrouble(null);
      await putBack({ uid, act });
      whole = peekVisit(uid)?.entries.length === 0;
      if (!whole) setTrouble('undo');
      invalidateCommitments(client, uid);
    });
    return whole;
  }, [uid, client]);

  return { old, trouble, aside, undo };
}
