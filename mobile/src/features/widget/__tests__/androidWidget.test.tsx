/**
 * The Android widget's drawing (UC-3.R1, #203).
 *
 * The launcher is not reachable from Jest, but the tree this component hands
 * the library is: it is passed through the library's own `buildWidgetTree`,
 * which is exactly what `requestWidgetUpdate` and the headless task do before
 * the native side turns it into RemoteViews — so an invalid tree fails here.
 */
import React from 'react';
import { describe, expect, it } from '@jest/globals';
// Not re-exported from the package index, and only the sources carry types for
// it. It is the function the library runs on every render — `requestWidgetUpdate`
// and the headless task both call it — so it is the honest thing to draw against.
import { buildWidgetTree } from 'react-native-android-widget/src/api/build-widget-tree';
import { NextStepWidget, ANDROID_WIDGET_NAME } from '../android/NextStepWidget';
import { createWidgetTaskHandler, renderNextStepWidget } from '../android/widgetTaskHandler';
import { TOUCH, layoutFor, type WidgetSize } from '../android/layout';
import { NO_DONE, WIDGET_DONE_ACTION, WIDGET_UNDO_ACTION, pressData, type WidgetDoneDeps, type WidgetDoneView } from '../widgetDone';
import { SNAPSHOT_TTL_MS, buildSnapshot, type WidgetLabels, type WidgetSnapshot } from '../snapshot';
import { parseLink } from '../../../links';
import type { Commitment } from '../../../api/schemas/common';
import ar from '../../../i18n/locales/ar.json';
import { widgetLabelsFor } from '../labels';
import { strings } from '../../../i18n/strings';
import { color } from '../../../theme/tokens';

type Tree = { type: string; props: Record<string, unknown>; children?: Tree[] };

const NOW = new Date('2026-09-13T09:00:00.000Z');
const LABELS: WidgetLabels = widgetLabelsFor(strings.en);

function commitment(id: string, title: string): Commitment {
  return {
    id, kind: 'task', title, description: null, person: null, status: 'active',
    priority: { level: 'high', source: 'default', pressureAllowed: false, pressureLevel: 'none' },
    category: null, categorySource: 'inferred',
    timeSpec: { kind: 'due_by', dueAt: '2026-09-13T12:00:00.000Z', endAt: null, remindAt: null, allDay: false, timezone: 'UTC' },
    currentAckState: 'not_seen', postponedUntil: null,
    createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:00:00.000Z',
    confirmedAt: '2026-09-01T09:00:00.000Z', completedAt: null, droppedAt: null,
  } as Commitment;
}

function snapshotFor(overrides: { locale?: 'en' | 'ar'; today?: Commitment[]; titlesAllowed?: boolean } = {}): WidgetSnapshot {
  const locale = overrides.locale ?? 'en';
  return buildSnapshot({
    today: overrides.today ?? [commitment('c1', 'Pay the rent'), commitment('c2', 'Call Sami')],
    nextStep: null,
    titlesAllowed: overrides.titlesAllowed ?? false,
    surface: 'widget',
    locale,
    labels: locale === 'ar' ? widgetLabelsFor(strings.ar) : LABELS,
    now: NOW,
    formatTime: () => '12:00',
  });
}

function draw(snapshot: WidgetSnapshot | null, now = NOW): Tree {
  return buildWidgetTree(
    <NextStepWidget snapshot={snapshot} now={now} scheme="light" fallback={{ labels: LABELS, direction: 'ltr' }} />,
  ) as Tree;
}

function all(tree: Tree): Tree[] {
  return [tree, ...(tree.children ?? []).flatMap(all)];
}

const texts = (tree: Tree) => all(tree).filter((node) => node.type === 'TextWidget').map((node) => node.props.text);
const uris = (tree: Tree) => all(tree)
  .map((node) => node.props.clickActionData as { uri?: string } | undefined)
  .filter((data): data is { uri: string } => typeof data?.uri === 'string')
  .map((data) => data.uri);

describe('NextStepWidget (Android)', () => {
  it('colours importance the way the app chips do: must the accent, should coral', () => {
    const snapshot = snapshotFor();
    snapshot.items = [
      { ...snapshot.items[0]!, priority: 'must' },
      { ...snapshot.items[1]!, priority: 'should' },
    ];
    // The library flattens `style` into the node's props: the dot is the 8×8 one.
    const dots = all(draw(snapshot))
      .filter((node) => node.props.width === 8 && node.props.height === 8)
      .map((node) => node.props.backgroundColor);
    expect(dots).toEqual([color.light.brand, color.light.must]);
  });

  it('draws the items with the redaction the snapshot already applied, each opening itself', () => {
    const tree = draw(snapshotFor());
    expect(texts(tree)).toEqual(expect.arrayContaining([LABELS.nextStep, LABELS.capture, LABELS.privateCommitment, '12:00']));
    expect(texts(tree)).not.toContain('Pay the rent');
    expect(uris(tree)).toEqual(expect.arrayContaining([
      'maybesitter://capture?source=widget&input=voice',
      'maybesitter://commitments/c1',
      'maybesitter://commitments/c2',
    ]));
  });

  it('draws an empty day with the capture link', () => {
    const tree = draw(snapshotFor({ today: [] }));
    expect(texts(tree)).toContain(LABELS.empty);
    expect(uris(tree)).toContain('maybesitter://capture?source=widget&input=voice');
  });

  it('stops drawing items once the snapshot has expired, and says so', () => {
    const tree = draw(snapshotFor({ titlesAllowed: true }), new Date(NOW.getTime() + SNAPSHOT_TTL_MS));
    expect(texts(tree)).toContain(LABELS.stale);
    expect(texts(tree)).not.toContain('Pay the rent');
    expect(uris(tree)).not.toContain('maybesitter://commitments/c1');
    expect(uris(tree)).toContain('maybesitter://today');
  });

  it('lays out right to left for an Arabic snapshot, whatever the device direction', () => {
    const tree = draw(snapshotFor({ locale: 'ar' }));
    // `FlexWidget` becomes `LinearLayoutWidget` in the tree the native side gets.
    const rows = all(tree).filter((node) => node.type === 'LinearLayoutWidget' && node.props.clickAction === 'OPEN_URI'
      && String((node.props.clickActionData as { uri: string }).uri).startsWith('maybesitter://commitments/'));
    expect(rows.length).toBe(2);
    // Time first and the importance dot last: the row reads from the right.
    const [firstChild] = rows[0]!.children ?? [];
    expect(firstChild!.type).toBe('TextWidget');
    expect(firstChild!.props.text).toBe('12:00');
    const header = tree.children![0]!;
    expect(header.children![0]!.props.text).toBe(ar.widgetCapture);
    expect(texts(tree)).toContain(ar.widgetPrivateCommitment);
    expect(all(tree).some((node) => node.props.textAlign === 'right')).toBe(true);
  });

  it('lays out left to right for English', () => {
    const tree = draw(snapshotFor());
    const header = tree.children![0]!;
    expect(header.children![0]!.props.text).toBe(LABELS.nextStep);
    expect(all(tree).some((node) => node.props.textAlign === 'right')).toBe(false);
  });

  it('draws the phone-language fallback before any snapshot exists', () => {
    expect(texts(draw(null))).toContain(LABELS.stale);
  });
});

describe('the headless task', () => {
  it('renders from the stored snapshot, in both schemes, against the current time', async () => {
    const stored = JSON.stringify(snapshotFor());
    const drawn: unknown[] = [];
    const handler = createWidgetTaskHandler({
      loadSnapshot: async () => stored,
      now: () => NOW,
      fallback: async () => ({ labels: LABELS, direction: 'ltr' }),
    });
    const widgetInfo = { widgetName: ANDROID_WIDGET_NAME, widgetId: 1, width: 300, height: 150, screenInfo: {} as never };
    for (const widgetAction of ['WIDGET_ADDED', 'WIDGET_UPDATE', 'WIDGET_RESIZED', 'WIDGET_DELETED'] as const) {
      await handler({ widgetInfo, widgetAction, renderWidget: (w) => drawn.push(w) });
    }
    expect(drawn).toHaveLength(3);
    const rendered = await renderNextStepWidget({
      loadSnapshot: async () => stored, now: () => NOW, fallback: async () => ({ labels: LABELS, direction: 'ltr' }),
    });
    expect(texts(buildWidgetTree(rendered.dark) as Tree)).toContain(LABELS.privateCommitment);
  });

  it('treats an unreadable store as no snapshot rather than throwing', async () => {
    const rendered = await renderNextStepWidget({
      loadSnapshot: async () => '{not json', now: () => NOW, fallback: async () => ({ labels: LABELS, direction: 'ltr' }),
    });
    expect(texts(buildWidgetTree(rendered.light) as Tree)).toContain(LABELS.stale);
  });
});

/** A home screen that shows titles, for an account: the widget that may finish something. */
function doneSnapshot(overrides: { locale?: 'en' | 'ar' | 'he'; titles?: string[]; titlesAllowed?: boolean } = {}): WidgetSnapshot {
  const locale = overrides.locale ?? 'en';
  const titles = overrides.titles ?? ['Study for the exam', 'Call Sami', 'Pay the rent'];
  return buildSnapshot({
    today: titles.map((title, index) => commitment(`c${index + 1}`, title)),
    nextStep: { commitmentId: 'c1', title: titles[0]! },
    titlesAllowed: overrides.titlesAllowed ?? true,
    surface: 'widget', locale, labels: widgetLabelsFor(strings[locale]), account: 'uid-1', now: NOW, formatTime: () => '12:00',
  });
}

function drawDone(
  snapshot: WidgetSnapshot,
  options: { size?: WidgetSize | null; done?: WidgetDoneView; scheme?: 'light' | 'dark'; now?: Date } = {},
): Tree {
  return buildWidgetTree(
    <NextStepWidget
      snapshot={snapshot} now={options.now ?? NOW} scheme={options.scheme ?? 'light'} size={options.size ?? null}
      done={options.done ?? NO_DONE} fallback={{ labels: LABELS, direction: 'ltr' }}
    />,
  ) as Tree;
}

const pressable = (tree: Tree, action: string) => all(tree).filter((node) => node.props.clickAction === action);
const doneButtons = (tree: Tree) => pressable(tree, WIDGET_DONE_ACTION);

/** The drawing as indented lines: what is where, what it says, what it does. */
function outline(tree: Tree, depth = 0): string {
  const { props } = tree;
  const line = [
    `${'  '.repeat(depth)}${tree.type === 'TextWidget' ? 'text' : props.orientation === 'HORIZONTAL' ? 'row' : 'column'}`,
    props.text ? `"${String(props.text)}"` : '',
    props.maxLines ? `lines=${String(props.maxLines)}` : '',
    props.height === TOUCH ? 'touch' : '',
    props.textAlign ? `align=${String(props.textAlign)}` : '',
    props.clickAction ? `-> ${String(props.clickAction)}` : '',
  ].filter(Boolean).join(' ');
  return [line, ...(tree.children ?? []).map((child) => outline(child, depth + 1))].join('\n');
}

const SIZES: Record<string, WidgetSize> = {
  'smallest 2x2': { width: 110, height: 110, fontScale: 1 },
  'tall 2x2': { width: 160, height: 190, fontScale: 1 },
  'short 4x1': { width: 320, height: 118, fontScale: 1 },
  'default 4x2': { width: 320, height: 160, fontScale: 1 },
  'large 4x4': { width: 340, height: 360, fontScale: 1 },
  'default 4x2 with large text': { width: 320, height: 160, fontScale: 1.6 },
};

describe('the Done button', () => {
  for (const locale of ['ar', 'he', 'en'] as const) {
    for (const [name, size] of Object.entries(SIZES)) {
      it(`is laid out for a ${name} widget in ${locale}`, () => {
        expect(`\n${outline(drawDone(doneSnapshot({ locale }), { size }))}\n`).toMatchSnapshot();
      });
    }
  }

  it('is one, on the first item, and carries that item and nothing to read', () => {
    const snapshot = doneSnapshot();
    const [button, ...more] = doneButtons(drawDone(snapshot));
    expect(more).toEqual([]);
    expect(button!.props.clickActionData).toEqual(pressData(snapshot, 'c1'));
    const carried = JSON.stringify(button!.props.clickActionData);
    expect(carried).not.toContain('Study');
    expect(carried).not.toContain('uid-1');
  });

  it('is as tall as a finger, and says in words what it finishes, in each language', () => {
    for (const locale of ['ar', 'he', 'en'] as const) {
      const [button] = doneButtons(drawDone(doneSnapshot({ locale })));
      expect(button!.props.height).toBe(TOUCH);
      expect(String(button!.props.accessibilityLabel)).toContain('Study for the exam');
      expect(String(button!.props.accessibilityLabel)).not.toContain('{');
      expect(texts(button!)).toEqual([strings[locale].widDone]);
      expect(strings[locale].widDone).not.toBe(strings[locale].doneS);
    }
  });

  it('is not there when titles are hidden', () => {
    const tree = drawDone(doneSnapshot({ titlesAllowed: false }));
    expect(doneButtons(tree)).toEqual([]);
    expect(texts(tree)).not.toContain(LABELS.done);
  });

  it('is not there for yesterday, for an old snapshot with no account, or for an item that may not be finished', () => {
    expect(doneButtons(drawDone(doneSnapshot(), { now: new Date(NOW.getTime() + 24 * 60 * 60 * 1000) }))).toEqual([]);
    const { account: _account, ...old } = doneSnapshot();
    expect(doneButtons(drawDone(old as WidgetSnapshot))).toEqual([]);
    const snapshot = doneSnapshot();
    snapshot.items[0] = { ...snapshot.items[0]!, canComplete: false };
    expect(doneButtons(drawDone(snapshot))).toEqual([]);
  });

  it('never pushes a long title past its own lines, and keeps «احكيها» at every size', () => {
    for (const size of Object.values(SIZES)) {
      const tree = drawDone(doneSnapshot({ titles: ['Read '.repeat(80), 'Call Sami', 'Pay the rent'] }), { size });
      const title = all(tree).find((node) => String(node.props.text).startsWith('Read '))!;
      expect(Number(title.props.maxLines)).toBeLessThanOrEqual(2);
      expect(title.props.truncate).toBe('END');
      expect(uris(tree)).toContain('maybesitter://capture?source=widget&input=voice');
    }
  });

  it('uses only the app\'s own colours, in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const [button] = doneButtons(drawDone(doneSnapshot(), { scheme }));
      expect(button!.props.backgroundColor).toBe(color[scheme].brand);
      expect(button!.children![0]!.props.color).toBe(color[scheme].onBrand);
    }
  });

  it('gives every part that can be pressed a name a screen reader says', () => {
    const views: WidgetDoneView[] = [NO_DONE, { holding: 'c1', hidden: [], note: null }, { holding: null, hidden: ['c1', 'c2', 'c3'], note: 'queued' }];
    for (const done of views) {
      for (const node of all(drawDone(doneSnapshot(), { done }))) {
        if (node.props.clickAction) expect(String(node.props.accessibilityLabel ?? '')).not.toBe('');
      }
    }
  });
});

describe('after Done is pressed', () => {
  it('says it is saving, with an undo in the place of Done, and no second Done', () => {
    const tree = drawDone(doneSnapshot(), { done: { holding: 'c1', hidden: [], note: null } });
    expect(doneButtons(tree)).toEqual([]);
    const [undo] = pressable(tree, WIDGET_UNDO_ACTION);
    expect(undo!.props.clickActionData).toEqual(pressData(doneSnapshot(), 'c1'));
    expect(texts(tree)).toEqual(expect.arrayContaining([LABELS.saving, LABELS.undo]));
    expect(texts(tree)).not.toContain(LABELS.saved);
  });

  it('then the next item leads, with its own Done', () => {
    const tree = drawDone(doneSnapshot(), { done: { holding: null, hidden: ['c1'], note: 'saved' } });
    expect(texts(tree)).not.toContain('Study for the exam');
    expect(texts(tree)).toContain(LABELS.saved);
    expect((doneButtons(tree)[0]!.props.clickActionData as { id: string }).id).toBe('c2');
  });

  it('a Done only on this phone is never called saved', () => {
    for (const locale of ['ar', 'he', 'en'] as const) {
      const tree = drawDone(doneSnapshot({ locale }), { done: { holding: null, hidden: ['c1'], note: 'queued' } });
      expect(texts(tree)).toContain(strings[locale].widQueued);
      expect(texts(tree)).not.toContain(strings[locale].widSaved);
    }
  });

  it('with all three finished, it does not claim nothing is open', () => {
    const tree = drawDone(doneSnapshot(), { done: { holding: null, hidden: ['c1', 'c2', 'c3'], note: null } });
    expect(texts(tree)).toContain(LABELS.more);
    expect(texts(tree)).not.toContain(LABELS.empty);
    expect(uris(tree)).toContain('maybesitter://today');
  });
});

describe('layoutFor', () => {
  it('never says the button fits where its parts do not', () => {
    for (let height = 60; height <= 400; height += 10) {
      for (const fontScale of [0.85, 1, 1.3, 2]) {
        for (const note of [false, true]) {
          const layout = layoutFor({ width: 320, height, fontScale }, note);
          if (layout.action === 'none') continue;
          const line = (size: number) => size * 1.35 * Math.max(1, fontScale);
          const title = line(17) * layout.titleLines;
          const used = 28 + line(13) + 12 + 10 + (note ? line(13) * 2 + 8 : 0)
            + (layout.action === 'stacked' ? title + 8 + TOUCH : Math.max(TOUCH, line(17)))
            + layout.extras * (line(14) + 8);
          expect(used).toBeLessThanOrEqual(height);
        }
      }
    }
  });

  it('draws as before when the size is unknown', () => {
    expect(layoutFor(null, false)).toEqual(layoutFor({ width: 0, height: 0, fontScale: 1 }, true));
  });
});

describe('a press reaching the headless task', () => {
  const widgetInfo = { widgetName: ANDROID_WIDGET_NAME, widgetId: 1, width: 320, height: 200, screenInfo: {} as never };
  const taskDeps = { loadSnapshot: async () => JSON.stringify(doneSnapshot()), now: () => NOW, fallback: async () => ({ labels: LABELS, direction: 'ltr' as const }) };

  it('opens the app and redraws for a press it cannot vouch for, and ignores an action that is not ours', async () => {
    let opened = 0;
    const drawn: unknown[] = [];
    const handler = createWidgetTaskHandler(taskDeps, (redraw) => ({
      now: () => NOW, newId: () => 'x', wait: async () => {}, signedInAccount: async () => null, hasToken: async () => false,
      currentAccount: () => null, flush: async () => {}, silenceReminders: async () => {}, openApp: () => { opened += 1; }, redraw,
    } satisfies WidgetDoneDeps));
    const props = { widgetInfo, widgetAction: 'WIDGET_CLICK' as const, renderWidget: (w: unknown) => { drawn.push(w); } };
    await handler({ ...props, clickAction: 'SOMETHING_ELSE', clickActionData: {} });
    expect([opened, drawn.length]).toEqual([0, 0]);
    await handler({ ...props, clickAction: WIDGET_DONE_ACTION, clickActionData: {} });
    expect([opened, drawn.length]).toEqual([1, 1]);
    await handler({ ...props, clickAction: WIDGET_UNDO_ACTION, clickActionData: { id: 'c1' } });
    expect([opened, drawn.length]).toEqual([2, 2]);
  });

  it('does not end the task with an error when something underneath throws', async () => {
    const drawn: unknown[] = [];
    const handler = createWidgetTaskHandler(taskDeps, (redraw) => ({
      now: () => { throw new Error('boom'); }, newId: () => 'x', wait: async () => {}, signedInAccount: async () => null, hasToken: async () => false,
      currentAccount: () => null, flush: async () => {}, silenceReminders: async () => {}, openApp: () => { throw new Error('refused'); }, redraw,
    } satisfies WidgetDoneDeps));
    await expect(handler({
      widgetInfo, widgetAction: 'WIDGET_CLICK', clickAction: WIDGET_DONE_ACTION, clickActionData: {}, renderWidget: (w) => { drawn.push(w); },
    })).resolves.toBeUndefined();
    expect(drawn).toHaveLength(1);
  });
});

describe('the links the widget writes', () => {
  it('are links the app’s own router opens', () => {
    const snapshot = snapshotFor();
    expect(parseLink(snapshot.links.capture)?.target).toEqual({ kind: 'capture', source: 'widget', input: 'voice' });
    expect(parseLink(snapshot.links.today)?.target).toEqual({ kind: 'screen', name: 'today' });
    // 'Call Sami' sorts before 'Pay the rent' at the same importance and time.
    expect(parseLink(snapshot.items[0]!.link)?.target).toEqual({ kind: 'commitment', id: 'c2' });
  });
});
