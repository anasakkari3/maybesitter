'use no memo';
/**
 * The Android home-screen widget (UC-3.R1, #203).
 *
 * Drawn by `react-native-android-widget`, which turns this JSX into
 * `RemoteViews` — so these are the library's primitives, not React Native
 * views, and hooks are not allowed (the React Compiler directive above keeps
 * the compiler from inserting any).
 *
 * ── It draws the snapshot and nothing else ───────────────────────
 *
 * No network call, no query cache, no second redaction pass. Whatever titles
 * are in the snapshot were allowed by `buildSnapshot`; whatever are not were
 * never written. This component cannot leak a title it was never given.
 *
 * ── Done ─────────────────────────────────────────────────────────
 *
 * The first item carries one button, and it finishes the whole commitment —
 * the widget shows commitments, not the app's small steps, and the button says
 * so («تمّت بالكامل»). Only where `buildSnapshot` allowed it (`canComplete`:
 * never beside a hidden title). While a press is held its undo stands in the
 * same place. What the press carries is `pressData` and nothing more.
 *
 * ── Right to left without the platform's help ────────────────────
 *
 * `RemoteViews` lays out by the *device's* direction, and the app's language
 * can differ from the device's. So direction is applied by hand from the
 * snapshot: rows are reversed and text is aligned to the right for Arabic and
 * Hebrew. That is the whole of the RTL support, and a test pins it.
 */
import React from 'react';
import { FlexWidget, TextWidget, type ColorProp } from 'react-native-android-widget';
import { color, type ColorRoles, type Scheme } from '../../../theme/tokens';
import { NO_DONE, WIDGET_DONE_ACTION, WIDGET_UNDO_ACTION, pressData, type WidgetDoneView } from '../widgetDone';
import { GAP, PADDING, TOUCH, layoutFor, type WidgetSize } from './layout';
import {
  displayStateOf,
  widgetLinks,
  type WidgetItem,
  type WidgetLabels,
  type WidgetSnapshot,
} from '../snapshot';

export const ANDROID_WIDGET_NAME = 'NextStep';

export type NextStepWidgetProps = {
  snapshot: WidgetSnapshot | null;
  now: Date;
  scheme: Scheme;
  /** Used only before the app has ever written a snapshot. */
  fallback: { labels: WidgetLabels; direction: 'rtl' | 'ltr' };
  /** What was finished from the widget and not yet gone from the snapshot. */
  done?: WidgetDoneView;
  /** Unknown until the launcher says. */
  size?: WidgetSize | null;
};

const c = (value: string) => value as ColorProp;

function importanceColor(item: WidgetItem, roles: ColorRoles): ColorProp {
  // The app's chips (`priorityTagKind`): «ضروري» the accent, «مهم» coral.
  if (item.priority === 'must') return c(roles.brand);
  if (item.priority === 'should') return c(roles.must);
  return c(roles.textMuted);
}

/** Children in reading order, flipped for a right-to-left snapshot. */
function inReadingOrder<T>(children: T[], rtl: boolean): T[] {
  return rtl ? [...children].reverse() : children;
}

export function NextStepWidget({ snapshot, now, scheme, fallback, done = NO_DONE, size = null }: NextStepWidgetProps) {
  const roles = color[scheme];
  const state = displayStateOf(snapshot, now);
  // Both: a snapshot written before an update of the app has the older words only.
  const labels: WidgetLabels = { ...fallback.labels, ...snapshot?.labels };
  const rtl = (snapshot?.direction ?? fallback.direction) === 'rtl';
  const textAlign = rtl ? 'right' : 'left';
  const alignItems = rtl ? 'flex-end' : 'flex-start';
  const captureLink = snapshot?.links.capture ?? widgetLinks.capture;
  const todayLink = snapshot?.links.today ?? widgetLinks.today;

  // What is left to show: an item finished here is not offered again, whatever
  // the snapshot still lists. The held one leads, with its undo.
  const items = state === 'populated' && snapshot
    ? snapshot.items.filter((item) => !done.hidden.includes(item.id))
    : [];
  const held = items.find((item) => item.id === done.holding) ?? null;
  const shown = held ? [held, ...items.filter((item) => item !== held)] : items;
  const note = done.note === 'queued' ? labels.queued
    : done.note === 'saved' ? labels.saved
      : done.note === 'changed' ? labels.changed
        : done.note === 'notSaved' ? labels.notSaved
          : null;
  const layout = layoutFor(size, note !== null);

  /** The first item's one button: Done, or the undo of a Done still held. */
  const actionFor = (item: WidgetItem): React.JSX.Element | null => {
    const press = snapshot && layout.action !== 'none' ? pressData(snapshot, item.id) : null;
    const undo = item === held;
    if (!press || (!undo && item.canComplete !== true)) return null;
    return (
      <FlexWidget
        key="action"
        clickAction={undo ? WIDGET_UNDO_ACTION : WIDGET_DONE_ACTION}
        clickActionData={press}
        accessibilityLabel={undo ? `${labels.saving} ${item.title}. ${labels.undo}` : labels.doneA11y.replace('{title}', () => item.title)}
        style={{
          ...(layout.action === 'stacked' ? { width: 'match_parent' as const } : { paddingHorizontal: 16 }),
          height: TOUCH,
          borderRadius: TOUCH / 2,
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor: c(undo ? roles.surfaceAlt : roles.brand),
        }}
      >
        <TextWidget
          text={undo ? labels.undo : labels.done}
          maxLines={1}
          truncate="END"
          style={{ fontSize: 15, fontWeight: '600', color: c(undo ? roles.textPrimary : roles.onBrand), textAlign: 'center' }}
        />
      </FlexWidget>
    );
  };

  const header = (
    <FlexWidget
      style={{ width: 'match_parent', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
    >
      {inReadingOrder([
        <TextWidget
          key="label"
          text={held ? labels.saving : labels.nextStep}
          style={{ fontSize: 13, color: c(roles.textMuted), textAlign }}
        />,
        <TextWidget
          key="capture"
          accessibilityLabel={labels.capture}
          text={labels.capture}
          clickAction="OPEN_URI"
          clickActionData={{ uri: captureLink }}
          style={{
            fontSize: 13,
            color: c(roles.onBrand),
            backgroundColor: c(roles.brand),
            borderRadius: 14,
            paddingHorizontal: 12,
            paddingVertical: 6,
          }}
        />,
      ], rtl)}
    </FlexWidget>
  );

  let body: React.JSX.Element;
  if (shown.length > 0) {
    const rows = shown.slice(0, 1 + layout.extras).map((item, index) => {
      const action = index === 0 ? actionFor(item) : null;
      const inline = action !== null && layout.action === 'inline';
      const row = (
        <FlexWidget
          key={item.id}
          clickAction="OPEN_URI"
          clickActionData={{ uri: item.link }}
          accessibilityLabel={[item.title, item.timeLabel].filter(Boolean).join(', ')}
          style={{
            ...(inline ? { flex: 1 } : { width: 'match_parent' as const }),
            flexDirection: 'row',
            alignItems: 'center',
            flexGap: GAP,
          }}
        >
          {inReadingOrder([
            <FlexWidget
              key="dot"
              style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: importanceColor(item, roles) }}
            />,
            <FlexWidget key="title" style={{ flex: 1, flexDirection: 'column', alignItems }}>
              <TextWidget
                text={item.title}
                maxLines={action !== null ? layout.titleLines : 1}
                truncate="END"
                style={{
                  fontSize: index === 0 ? 17 : 14,
                  fontWeight: index === 0 ? '600' : 'normal',
                  color: c(item.titleRedacted || item === held ? roles.textMuted : roles.textPrimary),
                  textAlign,
                }}
              />
            </FlexWidget>,
            ...(item.timeLabel
              ? [<TextWidget key="time" text={item.timeLabel} style={{ fontSize: 13, color: c(roles.textMuted) }} />]
              : []),
          ], rtl)}
        </FlexWidget>
      );
      if (!action) return row;
      return (
        <FlexWidget
          key={`${item.id}-with-action`}
          style={inline
            ? { width: 'match_parent', flexDirection: 'row', alignItems: 'center', flexGap: GAP }
            : { width: 'match_parent', flexDirection: 'column', alignItems, flexGap: GAP }}
        >
          {inline ? inReadingOrder([row, action], rtl) : [row, action]}
        </FlexWidget>
      );
    });
    body = (
      <FlexWidget style={{ width: 'match_parent', flexDirection: 'column', alignItems, flexGap: GAP }}>
        {rows}
      </FlexWidget>
    );
  } else if (state === 'populated') {
    // Everything that was listed is finished. The list holds three at most, so
    // this is not "nothing open": only the app knows what is next.
    body = (
      <FlexWidget
        clickAction="OPEN_URI"
        clickActionData={{ uri: todayLink }}
        accessibilityLabel={labels.more}
        style={{ width: 'match_parent', flexDirection: 'column', alignItems }}
      >
        <TextWidget text={labels.more} style={{ fontSize: 15, color: c(roles.textPrimary), textAlign }} />
      </FlexWidget>
    );
  } else if (state === 'empty') {
    body = (
      <FlexWidget
        clickAction="OPEN_URI"
        clickActionData={{ uri: captureLink }}
        accessibilityLabel={labels.empty}
        style={{ width: 'match_parent', flexDirection: 'column', alignItems }}
      >
        <TextWidget text={labels.empty} style={{ fontSize: 15, color: c(roles.textPrimary), textAlign }} />
      </FlexWidget>
    );
  } else {
    // Stale, or nothing written yet. The old items are not drawn: a list that
    // may be hours out of date is worse than a line saying so.
    body = (
      <FlexWidget
        clickAction="OPEN_URI"
        clickActionData={{ uri: todayLink }}
        accessibilityLabel={labels.stale}
        style={{ width: 'match_parent', flexDirection: 'column', alignItems }}
      >
        <TextWidget text={labels.stale} style={{ fontSize: 14, color: c(roles.textMuted), textAlign }} />
      </FlexWidget>
    );
  }

  return (
    <FlexWidget
      style={{
        width: 'match_parent',
        height: 'match_parent',
        flexDirection: 'column',
        justifyContent: 'flex-start',
        flexGap: 10,
        padding: PADDING,
        borderRadius: 22,
        backgroundColor: c(roles.surface),
      }}
    >
      {header}
      {note ? (
        // Pressable so a screen reader can reach it: what is drawn is a picture,
        // and only a pressable part of it has words.
        <FlexWidget
          clickAction="OPEN_URI"
          clickActionData={{ uri: todayLink }}
          accessibilityLabel={note}
          style={{ width: 'match_parent', flexDirection: 'column', alignItems }}
        >
          <TextWidget text={note} maxLines={2} truncate="END" style={{ fontSize: 13, color: c(roles.textPrimary), textAlign }} />
        </FlexWidget>
      ) : null}
      {body}
    </FlexWidget>
  );
}
