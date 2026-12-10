import React, { useState } from 'react';
import { Switch, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useApp } from '../../state/AppContext';
import { useConsents, useRecordAnalytics, useTrustAction } from '../../api/queries';
import { markErrorShown } from '../../api/ui/userFacingMessage';
import { ClarityConsent } from '../../clarity/ClarityConsent';
import { useClarityStage, useReplayEvent } from '../../clarity/ClarityProvider';
import { Card, Txt } from '../../ui/primitives';
import { useAnnounceOnIos } from '../../ui/announce';
import { OnboardingChrome } from './OnboardingChrome';

/**
 * The only screen between signing in and the capture chat (2026-12).
 *
 * It says what the app does, who reads what the person writes or says, and
 * that one next step will be suggested — and it asks one thing, with a switch
 * that starts off and can stay off.
 *
 * ── AI processing is told, not asked ─────────────────────────────
 *
 * It cannot be declined (owner decision 2026-09-30), so it is a disclosure
 * with nothing in it to press, shown in full before the first capture.
 *
 * ── The next step is told too ────────────────────────────────────
 *
 * There used to be a recommendations switch here. There is none, and none is
 * recorded: the question was not asked, so the account must not say it was
 * answered. The line in the card says what happens and where to stop it.
 *
 * ── Start waits only for a yes ───────────────────────────────────
 *
 * Analytics turned on is written before the screen leaves: a person who
 * turned it on must not be told it was when the write never landed. On a
 * failure nothing moves, the footer says nothing changed, and the button
 * becomes Retry — or the switch goes back off. Left off, it is what the
 * account already says, so it is sent and nothing waits for it: no signal
 * must not keep anybody out of the app over a switch they did not touch.
 */
export function FirstRunStep({ onFinished }: { onFinished: () => void }) {
  const { t, p } = useApp();
  // The gate's own read, asked again: an answer that arrives late — the gate
  // fell back here because the server could not be reached — replaces this
  // screen for somebody who had already finished it (see OnboardingGate).
  useConsents();
  const trustAction = useTrustAction();
  const recordAnalytics = useRecordAnalytics();
  const replayEvent = useReplayEvent();
  useClarityStage('onboarding_welcome');
  const [analytics, setAnalytics] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useAnnounceOnIos(failed ? t.obConsentFailed : null);

  const start = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    const answer = trustAction.mutateAsync({ type: 'set_analytics_consent', granted: analytics });
    if (analytics) {
      try {
        await answer;
      } catch (error) {
        markErrorShown(error);
        setSaving(false);
        setFailed(true);
        return;
      }
    } else {
      void answer.catch(markErrorShown);
    }
    replayEvent('onboarding_completed');
    // Fire-and-forget, and only with the grant just recorded (QA CA1.1).
    if (analytics) recordAnalytics.mutate({ eventName: 'onboarding_completed' });
    onFinished();
  };

  return (
    <OnboardingChrome
      title={t.onbPromise}
      testID="onboarding-first"
      languageSwitch
      primary={{
        label: saving ? t.obConsentSaving : failed ? t.obConsentRetry : t.obDone,
        onPress: () => void start(),
        disabled: saving,
      }}
      footNote={failed ? t.obConsentFailed : undefined}
    >
      <Txt size={18} weight={600} color={p.ac}>{t.onbDecide}</Txt>

      {/* The census (aiAlwaysOnCensus) reads this file for both lines. */}
      <Card pad={16} style={{ gap: 8 }} testID="onboarding-ai-disclosure">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <ShieldGlyph color={p.ac} />
          <Txt role="section" size={17} weight={700} style={{ flexShrink: 1 }}>{t.aiDisclosureTitle}</Txt>
        </View>
        <Txt size={15} color={p.mu} lh={1.5}>{t.aiDisclosure}</Txt>
        <Txt size={15} weight={600} lh={1.5}>{t.aiDisclosureKept}</Txt>
        <Txt size={15} color={p.mu} lh={1.5}>{t.onbNextStepNote}</Txt>
      </Card>

      <Card pad={16} style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Txt size={16} weight={600} style={{ flex: 1 }}>{t.obAnalyticsTitle}</Txt>
          <Switch
            accessibilityRole="switch"
            accessibilityLabel={t.obAnalyticsTitle}
            value={analytics}
            onValueChange={(on) => { setAnalytics(on); setFailed(false); }}
            disabled={saving}
            trackColor={{ false: p.ln, true: p.ac }}
          />
        </View>
        <Txt size={14} color={p.mu} lh={1.5}>{t.obAnalyticsBody}</Txt>
      </Card>
      <ClarityConsent card />
    </OnboardingChrome>
  );
}

/** The disclosure's shield, decorative. */
function ShieldGlyph({ color }: { color: string }) {
  return (
    <View accessible={false}>
      <Svg width={20} height={20} viewBox="0 0 24 24">
        <Path d="M12 3l8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z" fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
      </Svg>
    </View>
  );
}
