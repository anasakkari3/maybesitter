import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, View } from 'react-native';
import { useApp } from '../../state/AppContext';
import { Btn, Card, Txt } from '../../ui/primitives';
import {
  getNotificationPermission,
  requestNotificationPermission,
  type NotificationPermission,
} from '../../notifications/permission';
import { OnboardingChrome } from './OnboardingChrome';

/**
 * What reminders will be like, and then the phone's own question
 * (UC-2.R1 #171; audit 2026-10-03 #7).
 *
 * This step used to explain reminders and ask nothing, leaving the system
 * prompt to the first timed commitment. On Android 13+ that prompt never came
 * (`permission.ts`, `canPromptFrom`), and the audit's phone finished
 * onboarding with POST_NOTIFICATIONS not granted and every reminder off.
 *
 * Now the explanation comes first and the prompt follows it, at the person's
 * own tap on «يلا نبلّش» — the moment they have just read what saying yes
 * means. «بعدين» finishes without asking, so the one prompt iOS allows is
 * never spent on someone who said not yet. The answer is the OS's to keep; a
 * no is not an error and changes nothing here — Settings → Reminders already
 * says reminders are blocked and opens the phone's settings, and
 * `RemindersMount` reports the permission to the server when the app opens.
 *
 * When the phone will not ask any more — notifications turned off in its
 * settings — the step says so, with the way there (owner decision
 * 2026-12-08): otherwise «يلا نبلّش» reads as turning reminders on while
 * nothing would arrive. Read without asking, and again on the way back from
 * the phone's settings.
 */
export function NotificationsStep({
  onDone, onBack, requestPermission = requestNotificationPermission, readPermission = getNotificationPermission,
}: {
  onDone: () => void;
  onBack: () => void;
  /** Injected by tests; the real one shows the system prompt only when it can. */
  requestPermission?: () => Promise<NotificationPermission>;
  /** Injected by tests; asks nothing, `denied` only when the phone will not ask again. */
  readPermission?: () => Promise<NotificationPermission>;
}) {
  const { t, p } = useApp();
  const [asking, setAsking] = useState(false);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    let live = true;
    const read = () => {
      readPermission().then((permission) => { if (live) setBlocked(permission === 'denied'); }, () => undefined);
    };
    read();
    const subscription = AppState.addEventListener('change', (next) => { if (next === 'active') read(); });
    return () => { live = false; subscription.remove(); };
  }, [readPermission]);

  const start = useCallback(async () => {
    if (asking) return;
    setAsking(true);
    try {
      await requestPermission();
    } catch {
      // A prompt that could not be shown must not trap anyone on this screen.
    }
    onDone();
  }, [asking, onDone, requestPermission]);

  return (
    <OnboardingChrome
      step="notifications"
      title={t.obNotifTitle}
      testID="onboarding-notifications"
      primary={{ label: t.obDone, onPress: () => void start(), disabled: asking }}
      secondary={{ label: t.obBack, onPress: onBack }}
      headerAction={{ label: t.obNotifLater, onPress: onDone, testID: 'onboarding-notifications-later' }}
    >
      <Card pad={18}>
        <Txt size={15} color={p.mu} lh={1.5}>{t.obNotifBody}</Txt>
      </Card>
      {blocked ? (
        <View style={{ gap: 10 }} testID="onboarding-notifications-off">
          <Txt size={14} color={p.wm} lh={1.5}>{t.obNotifOff}</Txt>
          <Btn
            label={t.notifOpenSettings}
            testID="onboarding-notifications-open-settings"
            onPress={() => void Linking.openSettings()}
            style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 999, borderWidth: 1, borderColor: p.ln }}
          >
            <Txt size={14} color={p.ac}>{t.notifOpenSettings}</Txt>
          </Btn>
        </View>
      ) : null}
    </OnboardingChrome>
  );
}
