import type { Strings } from '../../i18n/strings';
import type { WidgetLabels } from './snapshot';

/** The widget's words, in the language the app is in. */
export function widgetLabelsFor(t: Strings): WidgetLabels {
  return {
    privateCommitment: t.widgetPrivateCommitment,
    nextStep: t.widgetNextStep,
    empty: t.widgetEmpty,
    capture: t.widgetCapture,
    stale: t.widgetStale,
    done: t.widDone,
    doneA11y: t.widDoneA11y,
    saving: t.widSaving,
    undo: t.undo,
    saved: t.widSaved,
    queued: t.widQueued,
    changed: t.widChanged,
    notSaved: t.widNotSaved,
    more: t.widMore,
  };
}
