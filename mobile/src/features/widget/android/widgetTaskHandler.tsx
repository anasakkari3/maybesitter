'use no memo';
/**
 * What the launcher wakes when it wants the Android widget drawn (UC-3.R1, #203).
 *
 * Registered in `index.ts` with `registerWidgetTaskHandler`. It runs as a
 * headless JS task: no React tree, no signed-in session, no query cache. So it
 * does one thing — read the last snapshot the app wrote and draw it against
 * the current time, which is how an expired snapshot becomes "stale" on the
 * 30-minute `updatePeriodMillis` tick without the app running.
 *
 * It never fetches. #203: "The widget never makes network calls." The one thing
 * that leaves it is a Done the person pressed on it (launch10,
 * `widgetDone.ts`): sent after its undo, or on a later half-hourly tick when
 * there was no signal then. Nothing is ever read back into the widget.
 */
import React from 'react';
import { PixelRatio } from 'react-native';
import {
  getWidgetInfo,
  requestWidgetUpdateById,
  type WidgetInfo,
  type WidgetTaskHandlerProps,
} from 'react-native-android-widget';
import { loadAndroidWidgetSnapshot } from '../../../lib/deviceSettings/widget';
import { loadLanguagePref, resolveLanguage } from '../../../i18n/language';
import { isRtl } from '../../../i18n/locale';
import { strings } from '../../../i18n/strings';
import type { WidgetLabels } from '../snapshot';
import {
  WIDGET_DONE_ACTION,
  WIDGET_UNDO_ACTION,
  flushWaitingDone,
  handleDonePress,
  handleUndoPress,
  loadWidgetState,
  type WidgetDoneDeps,
} from '../widgetDone';
import { widgetDoneDeps } from '../widgetDoneEffects';
import { widgetLabelsFor } from '../labels';
import { ANDROID_WIDGET_NAME, NextStepWidget } from './NextStepWidget';

export type WidgetTaskDeps = {
  loadSnapshot: () => Promise<string | null>;
  now: () => Date;
  fallback: () => Promise<{ labels: WidgetLabels; direction: 'rtl' | 'ltr' }>;
};

async function defaultFallback() {
  const lang = resolveLanguage(await loadLanguagePref());
  return { labels: widgetLabelsFor(strings[lang]), direction: isRtl(lang) ? 'rtl' as const : 'ltr' as const };
}

export const defaultWidgetTaskDeps: WidgetTaskDeps = {
  loadSnapshot: loadAndroidWidgetSnapshot,
  now: () => new Date(),
  fallback: defaultFallback,
};

export async function renderNextStepWidget(
  deps: WidgetTaskDeps = defaultWidgetTaskDeps,
  info?: Pick<WidgetInfo, 'width' | 'height'>,
) {
  const [raw, fallback] = await Promise.all([deps.loadSnapshot(), deps.fallback()]);
  const now = deps.now();
  const { snapshot, done } = await loadWidgetState(raw, now);
  const size = info ? { width: info.width, height: info.height, fontScale: PixelRatio.getFontScale() } : null;
  const props = { snapshot, now, fallback, done, size };
  return {
    light: <NextStepWidget {...props} scheme="light" />,
    dark: <NextStepWidget {...props} scheme="dark" />,
  };
}

/**
 * Draws the pressed widget, then any other one placed: each would otherwise
 * keep a Done for something already finished. Never throws.
 */
async function redrawAll(deps: WidgetTaskDeps, props: WidgetTaskHandlerProps): Promise<void> {
  try {
    props.renderWidget(await renderNextStepWidget(deps, props.widgetInfo));
    const placed = await getWidgetInfo(ANDROID_WIDGET_NAME);
    await Promise.all(placed
      .filter((other) => other.widgetId !== props.widgetInfo.widgetId)
      .map((other) => requestWidgetUpdateById({
        widgetName: ANDROID_WIDGET_NAME,
        widgetId: other.widgetId,
        renderWidget: (info) => renderNextStepWidget(deps, info),
      })));
  } catch {
    // A widget that cannot be drawn is not a reason to lose the press.
  }
}

export function createWidgetTaskHandler(
  deps: WidgetTaskDeps = defaultWidgetTaskDeps,
  doneDeps: (redraw: () => Promise<void>) => WidgetDoneDeps = widgetDoneDeps,
) {
  return async function widgetTaskHandler(props: WidgetTaskHandlerProps): Promise<void> {
    if (props.widgetInfo.widgetName !== ANDROID_WIDGET_NAME) return;
    const redraw = () => redrawAll(deps, props);
    switch (props.widgetAction) {
      case 'WIDGET_ADDED':
      case 'WIDGET_RESIZED':
        props.renderWidget(await renderNextStepWidget(deps, props.widgetInfo));
        break;
      case 'WIDGET_UPDATE':
        props.renderWidget(await renderNextStepWidget(deps, props.widgetInfo));
        if (await flushWaitingDone(doneDeps(redraw)).catch(() => false)) await redraw();
        break;
      // Links are `OPEN_URI`, which the library opens natively without waking
      // this task; only Done and its undo arrive here.
      case 'WIDGET_CLICK':
        if (props.clickAction === WIDGET_DONE_ACTION) {
          await handleDonePress(props.clickActionData, doneDeps(redraw)).catch(redraw);
        } else if (props.clickAction === WIDGET_UNDO_ACTION) {
          await handleUndoPress(props.clickActionData, doneDeps(redraw)).catch(redraw);
        }
        break;
      // Deletion leaves nothing of the widget's own to clean.
      default:
        break;
    }
  };
}

export const widgetTaskHandler = createWidgetTaskHandler();
