import React from 'react';
import { View } from 'react-native';
import { useApp } from '../../state/AppContext';
import { QueryBoundary } from '../../api/ui/QueryBoundary';
import { formatDate, formatTime } from '../../i18n/format';
import { useTimeZone } from '../../i18n/timezone';
import { AvatarButton, ScreenHeader, TextLink } from '../../ui/chrome';
import { HubHeading, HubRow } from '../../ui/hub';
import { Card, RemeasureOnTextScale, Txt } from '../../ui/primitives';
import { Screen, ScreenScroll, TAB_CLEARANCE } from '../../ui/screen';
import { ServerToggle } from '../settings/ServerToggle';
import { AvailabilityBadge } from '../../ui/product';
import { monitorTitleFor } from '../product/WatcherScreens';
import { useBackgroundActivity, useSetBackgroundActivityPaused } from '../product/useWatchers';
import { SuggestionsOffer } from '../today/SuggestionsOffer';
import { IntelligencePanel } from '../goals/IntelligencePanel';
import { useIntelligenceDecided } from '../../api/queries';
import { AvoidKeyboard } from '../../ui/keyboard';
import { useM4bCapabilities } from '../m4b/capabilities';
import { useHeldItems } from '../m4b/heldFixtures';
import { WatcherProposalsCard } from './WatcherProposals';

/**
 * «يتابع لك» (Stitch redesign, 2026-10-02): what the assistant noticed, what it
 * is asking, and what it keeps an eye on.
 *
 *   Noticed, asked, suggested  the proactive loop's own review panel
 *     (`IntelligencePanel`), actionable here: each suggestion with its
 *     evidence, accept / not for me / edit, answers to questions, and
 *     «هذا اقتراح. لم يتغيّر أي شيء بعد.». Nothing is saved without a tap.
 *     What is waiting is read first; fresh suggestions are asked for in the
 *     background as a visit, within the phone's and the server's limits
 *     (review of 2026-10-03: the hub used to only read, and its cards led to
 *     a panel production never showed). A decision refreshes Today, «أشيائي»
 *     and the plan. Edit fields stay above the keyboard (`AvoidKeyboard`).
 *   Suggestions from watches  a watcher's «اقترح التزام», accept with the
 *     person's title or not for me, once (`WatcherProposals.tsx`).
 *   Watches  the background monitors with their last check, each opening
 *     Background activity; «تابعلي هالإشي» opens the builder.
 *   «شو بيعرف» opens Knows; the pause switch is Background activity's own.
 *
 * Nothing is invented: a loop switched off on the server and an empty watch
 * list say so, without an error to retry.
 */
export function WatchingScreen({ tabClearance = TAB_CLEARANCE }: { tabClearance?: number } = {}) {
  const { t, tr, p, lang, actions } = useApp();
  const zone = useTimeZone();
  // M4b R1.5: matches and feed rows held because they clash. Read only while
  // the capability is on; independent of the proactive loop and its consent.
  const holdOn = useM4bCapabilities()?.externalClashHold === true;
  const heldItems = useHeldItems();
  const held = holdOn ? heldItems.data : undefined;
  const heldCount = held?.count ?? 0;
  // One destination per source (M4B-A-008): a card counting a feed row must
  // not open only the football screen.
  const footballHeld = held?.items.filter((item) => item.source === 'football').length ?? 0;
  const icsHeld = held?.items.filter((item) => item.source === 'ics').length ?? 0;
  // The list is bounded (20); when the total is larger, an unlisted source may
  // be waiting too, so both destinations are offered (M4B-A-R3-004).
  const partial = held !== undefined && held.count > held.items.length;
  const mixed = (footballHeld > 0 && icsHeld > 0) || partial;
  const activity = useBackgroundActivity();
  const setPaused = useSetBackgroundActivityPaused();
  const decided = useIntelligenceDecided();
  const monitors = activity.data?.monitors ?? [];

  const instant = (value: string | null) => value
    ? `${formatDate(new Date(value), 'short', { locale: lang, timeZone: zone })} · ${formatTime(new Date(value), { locale: lang, timeZone: zone })}`
    : t.xNotObserved;

  return (
    <Screen testID="watching-root">
      <AvoidKeyboard testID="watching-kav">
      <ScreenScroll testID="watching-scroll" floating={tabClearance} gap={12} topGap={8} keyboardShouldPersistTaps="handled">
        <ScreenHeader brand={false} title={t.tabWatching} end={<AvatarButton />} />
        {/* Measured afresh after a live text-size change: it kept its AX5 height
            back at the default size and left a gap under the header (simulator
            2026-10-23). The wrapper says the words and stays; only the drawn
            paragraph is replaced (RemeasureOnTextScale). */}
        <View testID="watching-body" accessible accessibilityRole="text" accessibilityLabel={t.watchingBody}>
          <RemeasureOnTextScale>
            <Txt role="supporting" color={p.mu} accessible={false} testID="watching-body-text">{t.watchingBody}</Txt>
          </RemeasureOnTextScale>
        </View>
        <HubRow testID="watching-knows" icon="person" title={t.knowsTitle} onPress={() => actions.go('knows')} />

        {heldCount > 0 ? (
          <View testID="watching-held-card">
            {/* One true total (M4B-A-R2-017); the bounded list only says which
                screens have something waiting. */}
            <HubRow
              testID="watching-held-open"
              icon="calendar"
              tone="attention"
              title={tr('zHeldCard', { count: heldCount })}
              sub={mixed ? t.footballTitle : t.zHeldCardOpen}
              onPress={() => actions.go(footballHeld > 0 || partial ? 'footballSettings' : 'calendarFeeds')}
            />
            {mixed ? <TextLink label={t.icsFeedsTitle} testID="watching-held-open-ics" onPress={() => actions.go('calendarFeeds')} /> : null}
          </View>
        ) : null}

        {/* Nothing from a watch or from email without a yes; a new account was never asked for one. */}
        <SuggestionsOffer ask="never" />

        <IntelligencePanel
          autoGenerate
          onChanged={decided}
          whenOff={<Txt role="supporting" color={p.mu} testID="watching-nothing">{t.watchingNothing}</Txt>}
        />

        {/* A watcher's «اقترح التزام», answered here (QA CA6.1). */}
        <WatcherProposalsCard />

        <HubHeading title={t.watchingWatches} icon="eye" count={activity.data ? monitors.length : undefined} testID="watching-watches"
          end={<TextLink label={t.xWatch} testID="watching-add" onPress={() => actions.go('watchBuilder')} />} />
        <QueryBoundary isPending={activity.isPending} error={activity.error} onRetry={() => void activity.refetch()}>
          {monitors.length === 0 ? <Txt role="supporting" color={p.mu} testID="watching-no-watches">{t.xNoWatches}</Txt> : null}
          <View style={{ gap: 10 }}>
            {monitors.map(monitor => (
              <HubRow
                key={monitor.monitorId}
                testID={`watching-watch-${monitor.watcherId ?? monitor.monitorId}`}
                icon="eye"
                tone={monitor.status === 'active' ? 'success' : monitor.status === 'paused' ? 'neutral' : 'attention'}
                title={monitorTitleFor(t, monitor.label, monitor.title)}
                sub={`${t.xLastChecked}: ${instant(monitor.lastCheckedAt)}`}
                badge={<WatchState status={monitor.status} id={monitor.watcherId ?? monitor.monitorId} />}
                onPress={() => actions.go('backgroundActivity')}
              />
            ))}
          </View>
          <Txt role="supporting" color={p.mu}>{t.xWatchLimits}</Txt>
        </QueryBoundary>

        {activity.data && monitors.length > 0 ? (
          <Card pad={0} style={{ paddingHorizontal: 16 }}>
            <ServerToggle title={t.watchingPauseAll} testID="watching-pause" value={activity.data.paused} onChange={async paused => {
              await setPaused.mutateAsync(paused);
              return true;
            }} />
          </Card>
        ) : null}
      </ScreenScroll>
      </AvoidKeyboard>
    </Screen>
  );
}

/**
 * A watch's state in words, as Background activity says it: running,
 * retrying (the next try is already scheduled), paused, or in the way.
 */
function WatchState({ status, id }: { status: string; id: string }) {
  const { t, p } = useApp();
  if (status === 'retrying') return <Txt size={13} weight={600} color={p.wm} testID={`watching-state-${id}`}>{t.xFootballRetrying}</Txt>;
  const badge = status === 'needs_reauth' ? 'NEEDS_REAUTH' as const
    : status === 'blocked_permission' || status === 'error' ? 'BLOCKED' as const
    : status === 'active' ? 'LIVE' as const : null;
  return badge
    ? <AvailabilityBadge status={badge} testID={`watching-state-${id}`} />
    : <Txt size={13} weight={600} color={p.wm} testID={`watching-state-${id}`}>{t.xPaused}</Txt>;
}
