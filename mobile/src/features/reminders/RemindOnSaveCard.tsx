import React, { useEffect, useState } from 'react';
import { AppState, Linking, View } from 'react-native';
import { useAuth } from '../../auth/AuthProvider';
import { useReminderSettings } from '../../api/queries';
import { dayKey } from '../../i18n/format';
import { useTimeZone } from '../../i18n/timezone';
import { loadRemindAsk, saveRemindAsk } from '../../lib/deviceSettings/reminderAsk';
import { getNotificationPermission, requestNotificationPermission } from '../../notifications/permission';
import { refreshPushAfterPrompt } from '../../notifications/pushRegistration';
import { useApp } from '../../state/AppContext';
import { useAnnounceOnIos } from '../../ui/announce';
import { LiveRegion } from '../../ui/liveRegion';
import { Pill, Txt } from '../../ui/primitives';
import { remindView } from './remindOnSave';

/**
 * «هل نذكّرك به في وقته؟», under the first save that has a time (2026-12).
 *
 * ── Why here ─────────────────────────────────────────────────────
 *
 * There is now a thing, with an hour, to be reminded of; before this there
 * was only the idea of one. Onboarding used to ask, and a confirm used to
 * raise the phone's prompt by itself (`firstMomentPrompt`). iOS shows that
 * prompt once per install, so it must not be spent on somebody who was about
 * to say "later": the question comes from the app first, and the prompt only
 * follows a yes.
 *
 * ── How often ────────────────────────────────────────────────────
 *
 * `remindOnSave.ts` holds the rule — twice at most, ever. Being on screen is
 * what counts, so it is written down when the card appears.
 */
/** What the card needs to know about a save: which things in it have a time. */
export function timedSave(persisted: readonly { commitmentId: string; resolvedTime: string | null }[]): { count: number; saveKey: string } {
  return {
    count: persisted.filter(item => item.resolvedTime).length,
    saveKey: persisted.map(item => item.commitmentId).join(','),
  };
}

type Shown = 'ask' | 'blocked' | 'on';

export function RemindOnSaveCard({ count, saveKey }: {
  /** How many of the things just saved have a time. None, and there is no card. */
  count: number;
  /** Names the save: a new one is a new moment, and is decided afresh. */
  saveKey: string;
}) {
  const uid = useAuth().user?.uid ?? null;
  const { t, tr, p } = useApp();
  const timezone = useTimeZone();
  // Read when the answer arrives; not known yet counts as on, the server's default.
  const wanted = useReminderSettings().data?.reminderSettings.softEnabled !== false;
  const moment = uid && count > 0 ? `${uid}:${saveKey}` : null;
  const [card, setCard] = useState<{ moment: string; shown: Shown } | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    if (!uid || !moment) return;
    let live = true;
    void (async () => {
      const [record, permission] = await Promise.all([loadRemindAsk(uid), getNotificationPermission()]);
      if (!live) return;
      const today = dayKey(new Date(), timezone);
      const view = remindView({ record, today, permission, wanted: true });
      if (view === 'none') return;
      await saveRemindAsk(uid, { ...record, shown: record.shown + 1, lastShown: today });
      if (live) setCard({ moment, shown: view });
    })();
    return () => { live = false; };
  }, [uid, moment, timezone]);

  const shown = card && card.moment === moment && wanted ? card.shown : null;
  const show = (next: Shown) => setCard(current => (current ? { ...current, shown: next } : null));

  // Allowed in the phone's settings meanwhile — or turned off there.
  const watching = shown === 'ask' || shown === 'blocked';
  useEffect(() => {
    if (!watching) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void getNotificationPermission().then((permission) => {
        if (permission === 'granted' || permission === 'provisional') show('on');
        else if (permission === 'denied') show('blocked');
      });
    });
    return () => subscription.remove();
  }, [watching]);

  useAnnounceOnIos(shown === 'on' ? t.onbRemindOn : null);

  const notNow = async () => {
    setCard(null);
    if (!uid) return;
    await saveRemindAsk(uid, { ...(await loadRemindAsk(uid)), declined: dayKey(new Date(), timezone) });
  };

  const yes = async () => {
    if (asking) return;
    setAsking(true);
    const answer = await requestNotificationPermission();
    setAsking(false);
    // A yes goes to the server now, not at the next cold launch.
    void refreshPushAfterPrompt('undetermined', answer);
    if (answer === 'granted' || answer === 'provisional') show('on');
    // Read again through the app's own reading: Android calls a first
    // "Don't allow" `denied` too, and would still ask another day.
    else if ((await getNotificationPermission()) === 'denied') show('blocked');
    else await notNow();
  };

  if (shown === null) return null;
  return (
    <View
      testID="remind-card"
      style={{ alignSelf: 'stretch', gap: 10, backgroundColor: p.sf2, borderWidth: 1, borderColor: p.ln, borderRadius: 16, padding: 14 }}
    >
      {/* Always mounted, so TalkBack hears the answer arrive. */}
      <LiveRegion>
        {shown === 'on' ? <Txt size={15} weight={600} color={p.success}>{t.onbRemindOn}</Txt> : null}
      </LiveRegion>
      {shown === 'ask' ? <>
        <View style={{ gap: 4 }}>
          <Txt size={16} weight={600}>{tr('onbRemindAsk', { n: count })}</Txt>
          <Txt size={14} color={p.mu} lh={1.5}>{t.onbRemindBody}</Txt>
        </View>
        <View testID="remind-actions" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {/* Outlined: the way on from a save is the accent button on both screens. */}
          <Pill testID="remind-yes" label={t.onbRemindYes} onPress={() => void yes()} disabled={asking} kind="outline" size={15} pad={12} />
          <Pill testID="remind-not-now" label={t.notNow} onPress={() => void notNow()} disabled={asking} kind="ghost" size={15} weight={500} pad={12} />
        </View>
      </> : null}
      {shown === 'blocked' ? <>
        <Txt size={14} lh={1.5}>{t.obNotifOff}</Txt>
        <View testID="remind-actions" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          <Pill testID="remind-open-settings" label={t.notifOpenSettings} onPress={() => { void Linking.openSettings(); }} kind="outline" size={15} pad={12} />
          <Pill testID="remind-not-now" label={t.notNow} onPress={() => void notNow()} kind="ghost" size={15} weight={500} pad={12} />
        </View>
      </> : null}
    </View>
  );
}
