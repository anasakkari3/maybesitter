import React, { useRef, useState } from 'react';
import { TextInput } from 'react-native';
import { useApp } from '../../state/AppContext';
import { QueryBoundary } from '../../api/ui/QueryBoundary';
import { userFacingMessage } from '../../api/ui/userFacingMessage';
import { useTimeZone } from '../../i18n/timezone';
import { formatDate, formatTime } from '../../i18n/format';
import { isolateAuto } from '../../i18n/bidi';
import { foldForSearch } from '../../text/foldForSearch';
import { fill } from '../../i18n/strings';
import { useFootballSettings } from '../../api/queries';
import type { FootballClub } from '../../api/schemas/football';
import { Btn, Card, Pill, Txt } from '../../ui/primitives';
import { Dialog } from '../../ui/dialog';
import { ProductPage, ProductSection, ProductActions, ProductRow, AvailabilityBadge } from '../../ui/product';
import { ServerToggle } from '../settings/ServerToggle';
import { useBackgroundActivity, useBackgroundAttribution, useCreateFootballWatcher, useCreateReadinessWatcher, useSetBackgroundActivityPaused, useWatcherAction } from './useWatchers';
import { placeRemindersSupported } from '../places/placeSupport';

const effectKeys = { notify: 'xNotify', replan_if_impacted: 'xReplan', propose_commitment: 'xPropose', update_context: 'xContext' } as const;
type Effect = keyof typeof effectKeys;
/** A followed club reconsiders the plan or tells you; nothing else has a reader (closure CL7). */
const footballEffects: readonly Effect[] = ['replan_if_impacted', 'notify'];
/** `provider:signalKind` of a followed-club watcher, as the monitor projection labels it. */
const FOOTBALL_LABEL = 'football_data:football_team';
/** What a monitor is called on screen: Readiness, a followed club, or its provider label. */
export function monitorTitleFor(t: { xReadiness: string; xFootball: string }, label: string, title: string | null = null): string {
  return label === 'maybesitter:readiness' ? t.xReadiness
    : label === FOOTBALL_LABEL ? (title ? `${t.xFootball} · ${isolateAuto(title)}` : t.xFootball)
    : isolateAuto(label.replace(':', ' · '));
}

export function BackgroundActivityScreen() {
  const { t, tr, p, lang, actions } = useApp();
  const zone = useTimeZone();
  const query = useBackgroundActivity();
  const attribution = useBackgroundAttribution();
  const action = useWatcherAction();
  const setMonitoring = useSetBackgroundActivityPaused();
  const [deleting, setDeleting] = useState<{ id: string; team: string | null } | null>(null);
  const items = query.data?.monitors ?? [];
  const monitorTitle = (label: string, title: string | null = null) => monitorTitleFor(t, label, title);
  const statusOf = (status: (typeof items)[number]['status']) => status === 'needs_reauth' ? 'NEEDS_REAUTH' as const
    : status === 'blocked_permission' || status === 'error' ? 'BLOCKED' as const
    : status === 'active' ? 'LIVE' as const : null;
  const instant = (value: string | null) => value
    ? `${formatDate(new Date(value), 'short', { locale: lang, timeZone: zone })} · ${formatTime(new Date(value), { locale: lang, timeZone: zone })}`
    : t.xNotObserved;
  // Deleting a followed club's watcher is "Stop following": it says so, and
  // says the matches ahead come off the calendar (closure CL7).
  const dialog = deleting === null ? null : deleting.team === null
    ? { title: t.xRemoveWatch, body: t.xRemoveWatchBody, confirm: t.memoryDelete }
    : { title: fill(t.xStopFollowingTitle, { team: isolateAuto(deleting.team) }), body: t.xStopFollowingBody, confirm: t.xStopFollowing };
  return <ProductPage id="background" title={t.xBackground} subtitle={t.xBackgroundBody} overlay={deleting && dialog ? <Dialog title={dialog.title} body={dialog.body} confirmLabel={dialog.confirm} cancelLabel={t.cancel}
      onCancel={() => setDeleting(null)} onConfirm={() => { action.mutate({ id: deleting.id, action: 'delete' }); setDeleting(null); }} /> : null}>
    <ProductSection title={t.xBackground} icon="shield">
      <QueryBoundary isPending={query.isPending} error={query.error} onRetry={() => void query.refetch()}>
        {query.data && !query.error ? (
          <Txt role="supporting" color={p.mu} testID="background-watch-state">
            {tr(query.data.paused ? 'xBackgroundWatchCountPaused' : 'xBackgroundWatchCount', { n: items.length })}
          </Txt>
        ) : null}
        <ServerToggle title={t.xPause} body={t.xWatchLimits} testID="monitoring-pause" value={query.data?.paused ?? false} disabled={query.data === undefined} onChange={async paused => {
          await setMonitoring.mutateAsync(paused);
          return true;
        }} />
      </QueryBoundary>
    </ProductSection>
    {action.error ? <Txt color={p.wm}>{userFacingMessage(action.error, t)}</Txt> : null}
    <QueryBoundary isPending={query.isPending} error={query.error} onRetry={() => void query.refetch()}>
      {query.data && items.length === 0 ? (
        <ProductSection title={t.xBackgroundEmptyTitle} body={t.xBackgroundEmptyBody} icon="watch">
          <Pill testID="background-create" label={t.xWatch} onPress={() => actions.go('watchBuilder')} />
        </ProductSection>
      ) : null}
      {items.map(monitor => <ProductSection key={monitor.monitorId} title={monitorTitle(monitor.label, monitor.title)} icon="watch">
        {monitor.status === 'retrying'
          // Never silence: a provider that is down or out of quota is said in
          // words, and the next try is already scheduled.
          ? <Txt role="label" color={p.wm} testID={`watch-retrying-${monitor.watcherId ?? monitor.monitorId}`}>{t.xFootballRetrying}</Txt>
          : statusOf(monitor.status) ? <AvailabilityBadge status={statusOf(monitor.status)!} /> : <Txt role="label" color={p.wm}>{t.xPaused}</Txt>}
        <Txt role="supporting" color={p.mu}>{monitor.effects.map(effect => t[effectKeys[effect as keyof typeof effectKeys]] ?? isolateAuto(effect)).join(' · ')}</Txt>
        <ProductRow title={t.xLastChecked} body={instant(monitor.lastCheckedAt)} icon="watch" />
        <ProductRow id={`watch-next-${monitor.watcherId ?? monitor.monitorId}`} title={t.xNextCheck} body={instant(monitor.nextCheckAt)} icon="calendar" />
        <ProductRow title={t.xLastChanged} body={instant(monitor.lastChangedAt)} icon="spark" />
        <ProductActions>
          {monitor.watcherId && (monitor.canPause || monitor.status === 'paused') ? <Pill testID={`watch-toggle-${monitor.watcherId}`} label={monitor.canPause ? t.xPause : t.xResume} kind="outline" disabled={action.isPending} onPress={() => action.mutate({ id: monitor.watcherId!, action: monitor.canPause ? 'pause' : 'resume' })} /> : null}
          {monitor.watcherId && monitor.canDelete ? <Pill testID={`watch-delete-${monitor.watcherId}`} label={monitor.label === FOOTBALL_LABEL ? t.xStopFollowing : t.memoryDelete} kind="outline" disabled={action.isPending}
            onPress={() => setDeleting({ id: monitor.watcherId!, team: monitor.label === FOOTBALL_LABEL ? monitor.title ?? t.xFootball : null })} /> : null}
        </ProductActions>
        {monitor.status === 'needs_reauth' || monitor.status === 'blocked_permission' ? <Pill label={t.xIntegrations} kind="soft" onPress={() => actions.go('integrations')} /> : null}
      </ProductSection>)}
    </QueryBoundary>
    <QueryBoundary isPending={attribution.isPending} error={attribution.error} onRetry={() => void attribution.refetch()}>
      {attribution.data && (attribution.data.actions.length > 0 || attribution.data.orphanCount > 0) ? (
        <ProductSection title={t.xRecentBackgroundActions} icon="watch">
        {attribution.data?.actions.map(event => <Card key={event.actionId} style={{ gap: 6 }}>
          <Txt role="card">{monitorTitle(event.label)}</Txt>
          <Txt role="supporting" color={p.mu}>{instant(event.occurredAt)}</Txt>
          <Txt role="supporting">{`${isolateAuto(event.condition)} → ${isolateAuto(event.policyDecision)} → ${t[effectKeys[event.effect as keyof typeof effectKeys]] ?? isolateAuto(event.effect)}`}</Txt>
        </Card>)}
        {attribution.data.orphanCount > 0 ? <Txt role="supporting" color={p.wm} testID="background-integrity">
          {tr('xBackgroundIntegrityWarning', { count: attribution.data.orphanCount })}
        </Txt> : null}
        </ProductSection>
      ) : null}
    </QueryBoundary>
    {query.data && items.length > 0 && !query.error ? <Pill testID="background-create" label={t.xWatch} onPress={() => actions.go('watchBuilder')} /> : null}
    {/* Flights, parcels, WHOOP and Notion are not offered anywhere until the
        owner approves a provider (council ruling, closure CL7): absent, not
        "coming soon". Location is lane CL4's row, LIVE. */}
    {placeRemindersSupported() ? (
      <ProductSection title={t.xExplore} icon="link">
        <ProductRow id="explore-location" title={t.xLocation} body={t.placesRowSub} status="LIVE" icon="goal" onPress={() => actions.go('places')} />
      </ProductSection>
    ) : null}

  </ProductPage>;
}
export function WatchBuilderScreen() {
  const { t, p, rtl, lang, actions } = useApp();
  const [source, setSource] = useState<'readiness' | 'football'>('readiness');
  const [effect, setEffect] = useState<Effect>('notify');
  const [search, setSearch] = useState('');
  const [clubId, setClubId] = useState<string | null>(null);
  const create = useCreateReadinessWatcher();
  const follow = useCreateFootballWatcher();
  // Football is offered only when the server holds the match data key: a
  // follow that could never fill would be a promise the app cannot keep, and
  // "coming soon" is not an answer (closure CL7).
  const football = useFootballSettings();
  const footballAvailable = football.data?.providerConfigured === true;
  const clubs = football.data?.clubs ?? [];
  const club: FootballClub | null = clubs.find(candidate => candidate.clubId === clubId) ?? null;
  // Folded like «أشيائي»: «ارسنال» finds «آرسنال» (CA6.2).
  const needle = foldForSearch(search.trim());
  const matching = needle.length === 0 ? clubs : clubs.filter(candidate =>
    [candidate.names.ar, candidate.names.he, candidate.names.en, candidate.clubId].some(name => foldForSearch(name).includes(needle)));
  const isFootball = source === 'football' && footballAvailable;
  const effects = isFootball ? footballEffects : (Object.keys(effectKeys) as Effect[]);
  const pending = isFootball ? follow.isPending : create.isPending;
  const error = isFootball ? follow.error : create.error;
  // One create in flight, however fast the taps come. `disabled` only takes
  // effect on the next render, and two taps inside that frame each made a
  // watcher; this is checked synchronously, before the request goes out.
  const creating = useRef(false);
  const pick = (next: 'readiness' | 'football') => {
    setSource(next);
    setEffect(next === 'football' ? 'replan_if_impacted' : 'notify');
  };
  const submit = () => {
    if (creating.current) return;
    if (isFootball && !club) return;
    creating.current = true;
    // The finished builder hands its place to Background activity (L6).
    const settled = { onSuccess: () => actions.replace('backgroundActivity'), onSettled: () => { creating.current = false; } };
    if (isFootball && club) follow.mutate({ clubId: club.clubId, effect, label: club.names[lang] }, settled);
    else create.mutate(effect, settled);
  };
  let step = 0;
  const numbered = (title: string) => `${++step} · ${title}`;
  return <ProductPage id="watch" title={t.xWatch} subtitle={t.xWatchBody}>
    <ProductSection title={numbered(t.xSource)} icon="watch">
      <Choice id="watch-source-readiness" title={t.xReadiness} checked={!isFootball} onPress={() => pick('readiness')} />
      {footballAvailable ? <Choice id="watch-source-football" title={t.xFootball} checked={isFootball} onPress={() => pick('football')} /> : null}
    </ProductSection>
    {isFootball ? <ProductSection title={numbered(t.xTeam)} icon="goal">
      <TextInput testID="watch-team-search" accessibilityLabel={t.xTeamSearch} placeholder={t.xTeamSearch} placeholderTextColor={p.mu}
        value={search} onChangeText={setSearch} autoCorrect={false}
        style={{ backgroundColor: p.sf, borderColor: p.lnStrong, borderWidth: 1, borderRadius: 18, padding: 16, minHeight: 52, fontSize: 17, color: p.tx, textAlign: rtl ? 'right' : 'left', writingDirection: rtl ? 'rtl' : 'ltr' }} />
      {matching.length === 0 ? <Txt role="supporting" color={p.mu} testID="watch-team-none">{t.xTeamNoResults}</Txt> : null}
      {matching.map(candidate => <Choice key={candidate.clubId} id={`watch-team-${candidate.clubId}`} title={candidate.names[lang]}
        checked={candidate.clubId === clubId} onPress={() => setClubId(candidate.clubId)} />)}
    </ProductSection> : null}
    <ProductSection title={numbered(t.xCondition)} icon="watch">
      <Choice title={isFootball ? t.xKickoff : t.xEnergyChange} checked onPress={() => undefined} />
    </ProductSection>
    <ProductSection title={numbered(t.xEffect)} icon="spark">
      {effects.map(key => <Choice key={key} id={`watch-effect-${key}`} title={t[effectKeys[key]]} checked={effect === key} onPress={() => setEffect(key)} />)}
    </ProductSection>
    <Card style={{ gap: 10 }} testID="watch-summary">
      {isFootball
        ? <>
          <Txt role="card">{club ? isolateAuto(club.names[lang]) : t.xTeam}</Txt>
          {club ? <Txt role="supporting" color={p.mu}>{fill(t.xFollowTeamSummary, { team: isolateAuto(club.names[lang]) })}</Txt> : null}
          <Txt role="supporting">{t[effectKeys[effect]]}</Txt>
          <Txt role="supporting" color={p.mu}>{t.xFollowTeamNothingYet}</Txt>
        </>
        : <>
          <Txt role="card">{t.xReadiness}</Txt><Txt role="supporting" color={p.mu}>{t.xEnergyChange}</Txt>
          <Txt role="supporting">{t[effectKeys[effect]]}</Txt><AvailabilityBadge status="LIVE" />
        </>}
    </Card>
    {error ? <Txt color={p.wm}>{userFacingMessage(error, t)}</Txt> : null}
    <Pill testID="watch-create" label={isFootball ? t.xFollowTeam : t.xCreateWatch} disabled={pending || (isFootball && !club)} onPress={submit} />
  </ProductPage>;
}
function Choice({ title, checked, onPress, id }: { title: string; checked: boolean; onPress: () => void; id?: string }) {
  const { p } = useApp();
  return <Btn testID={id} label={title} accessibilityRole="radio" accessibilityState={{ checked }} onPress={onPress}
    style={{ minHeight: 52, borderRadius: 18, borderWidth: checked ? 2 : 1, borderColor: checked ? p.ac : p.lnStrong, backgroundColor: checked ? p.acs : p.sf, padding: 14, alignItems: 'flex-start' }}>
    <Txt role="action" color={checked ? p.ac : p.tx}>{title}</Txt>
  </Btn>;
}
