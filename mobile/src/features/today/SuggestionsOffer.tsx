import React, { useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { useApp } from '../../state/AppContext';
import { useOptionalAuth } from '../../auth/AuthProvider';
import { useConsents, useSetRecommendationConsent } from '../../api/queries';
import { AccountChangedError } from '../../api/errors';
import { toggleFailureKey, type UserFacingKey } from '../../api/ui/userFacingMessage';
import { apiLocale } from '../../i18n/locale';
import { isolateLatinRuns } from '../../i18n/bidi';
import { clearVisitWait } from '../../lib/deviceSettings/visitThrottle';
import { loadSuggestionsOfferAnswered, saveSuggestionsOfferAnswered } from '../../lib/deviceSettings/suggestionsOffer';
import { Pill, Txt } from '../../ui/primitives';
import { ReferenceCard, useReferencePalette } from '../../ui/referenceDesign';
import { useLayoutMode } from '../../theme/textScale';
import { LiveRegion } from '../../ui/liveRegion';
import { useAnnounceOnIos } from '../../ui/announce';

/**
 * The one time Today asks somebody who turned suggestions off whether they
 * want a step after all (owner decision 2026-12-10).
 *
 * Suggestions are on until a person says no, and a no stays a no: the server
 * refuses the step and nothing here overrides it. But a no given before there
 * was a small step answered a different question, so it is asked once more.
 * Either answer ends it on this phone, and so does turning suggestions off in
 * Settings (`TrustScreen`). Yes is the Settings switch's own write: the same
 * endpoint, the same version the server named, and nothing is drawn as on
 * until the server has said so.
 */
export function SuggestionsOffer() {
  const { t, lang, actions } = useApp();
  const p = useReferencePalette();
  const uid = useOptionalAuth()?.user?.uid ?? '';
  const consents = useConsents();
  const turnOn = useSetRecommendationConsent();
  const stacked = useLayoutMode() !== 'normal';
  // The account the phone was asked about, so a switch of account is never
  // drawn with the last one's answer.
  const [unanswered, setUnanswered] = useState<string | null>(null);
  const [failure, setFailure] = useState<UserFacingKey | null>(null);
  const sending = useRef(false);
  useAnnounceOnIos(failure ? t[failure] : null);

  const declined = consents.data?.recommendations.asked === true && consents.data.recommendations.state === 'declined';
  useEffect(() => {
    if (!uid || !declined) return undefined;
    let gone = false;
    void loadSuggestionsOfferAnswered(uid).then((answered) => { if (!gone) setUnanswered(answered ? null : uid); });
    return () => { gone = true; };
  }, [uid, declined]);

  const version = consents.data?.currentVersions?.recommendations;
  if (!declined || !version || unanswered !== uid || !uid) return null;

  const no = () => {
    if (sending.current) return;
    saveSuggestionsOfferAnswered(uid);
    setUnanswered(null);
  };
  const yes = () => {
    if (sending.current) return;
    sending.current = true;
    setFailure(null);
    turnOn.mutateAsync({ state: 'granted', version, locale: apiLocale(lang), platform: Platform.OS === 'ios' ? 'ios' : 'android' }).then(() => {
      saveSuggestionsOfferAnswered(uid);
      // A visit refused while they were off waits six hours; a yes ends that
      // wait, as the Settings switch does (QA CA7.5).
      clearVisitWait(uid);
      actions.toast(t.todayOfferOnToast);
    }, (error: unknown) => {
      if (error instanceof AccountChangedError) return;
      setFailure(toggleFailureKey(error));
    }).finally(() => { sending.current = false; });
  };

  const answer = stacked ? { alignSelf: 'stretch' as const } : { flexGrow: 1, flexBasis: 140 };
  return (
    <ReferenceCard testID="today-suggestions-offer" style={{ gap: 10 }}>
      <Txt role="section" size={17} weight={600}>{t.todayOfferTitle}</Txt>
      <Txt size={14} color={p.mu} lh={1.5}>{isolateLatinRuns(t.todayOfferBody)}</Txt>
      <LiveRegion>{failure ? <Txt size={13} color={p.wm} testID="today-suggestions-offer-failed">{t[failure]}</Txt> : null}</LiveRegion>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Pill testID="today-suggestions-offer-on" label={t.todayOfferOn} size={15} pad={12} disabled={turnOn.isPending} onPress={yes} style={answer} kind="outline" />
        <Pill testID="today-suggestions-offer-no" label={t.todayOfferNo} size={15} pad={12} disabled={turnOn.isPending} onPress={no} style={answer} kind="outline" />
      </View>
    </ReferenceCard>
  );
}
