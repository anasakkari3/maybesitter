/**
 * The real network, session and clock behind the widget's Done (launch10).
 *
 * Everything here is what the notification buttons already use in their own
 * headless task (`features/reminders/tapEffects.ts`): the session Firebase
 * restores by itself, the API client, the outbox. Nothing new holds a token.
 */
import { Linking } from 'react-native';
import { getAuthRepository, getIdToken } from '../../api/auth';
import { requestIdentifier, REMINDER_STAGES } from '../reminders/policy';
import { outcomeOfError, sendOutboxItem } from '../reminders/outboxSender';
import { flushFor, headlessAccount, newClientActionId, tapEffectsFor } from '../reminders/tapEffects';
import { widgetLinks } from './snapshot';
import type { WidgetDoneDeps } from './widgetDone';

export function widgetDoneDeps(redraw: () => Promise<void>): WidgetDoneDeps {
  return {
    now: () => new Date(),
    newId: newClientActionId,
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    signedInAccount: headlessAccount,
    hasToken: async () => {
      try {
        return (await getIdToken()) !== null;
      } catch {
        return false;
      }
    },
    currentAccount: () => getAuthRepository()?.currentUser()?.uid ?? null,
    async flush(account, report) {
      await flushFor(account, async (item) => {
        let failure: unknown = null;
        const outcome = await sendOutboxItem(item, {
          asUid: account,
          onError: (error) => { failure = error; },
        }).catch((error: unknown) => outcomeOfError(error));
        report(item, outcome, failure);
        return outcome;
      });
    },
    async silenceReminders(account, commitmentId) {
      const effects = tapEffectsFor(account);
      for (const stage of REMINDER_STAGES) {
        const identifier = requestIdentifier(commitmentId, stage);
        // Already fired, never scheduled, or already gone from the tray.
        await effects.cancelScheduled(identifier).catch(() => undefined);
        await effects.dismiss(identifier).catch(() => undefined);
      }
    },
    openApp() {
      // Best effort: Android may refuse to open a screen this late after a tap.
      // The widget is redrawn either way, so the next tap is on what is there.
      void Linking.openURL(widgetLinks.today).catch(() => undefined);
    },
    redraw,
  };
}
