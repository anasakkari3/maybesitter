/**
 * What fits on a widget of this size (launch10).
 *
 * The launcher clips whatever does not fit, and a clipped Done button is a
 * button nobody can read. So the heights are added up here, in dp at the
 * person's text size, and the Done is laid under the title, beside it, or left
 * off — a widget too small for it still opens the app, as it always did.
 */
export type WidgetSize = { readonly width: number; readonly height: number; readonly fontScale: number };

export type WidgetLayout = {
  /** Under the title, beside it, or nowhere. */
  readonly action: 'stacked' | 'inline' | 'none';
  readonly titleLines: 1 | 2;
  /** How many items after the first are drawn. */
  readonly extras: number;
};

export const PADDING = 14;
export const GAP = 8;
/** The height of a finger, Android's own minimum. */
export const TOUCH = 48;
/** Narrower than this, a button beside the title leaves the title no room. */
const INLINE_MIN_WIDTH = 260;

/** What a widget of unknown size gets: everything, as before sizes were read. */
export const ROOMY: WidgetLayout = Object.freeze({ action: 'stacked', titleLines: 2, extras: 2 });

export function layoutFor(size: WidgetSize | null, hasNote: boolean): WidgetLayout {
  if (!size || !(size.width > 0) || !(size.height > 0)) return ROOMY;
  const line = (fontSize: number) => fontSize * 1.35 * Math.max(1, size.fontScale);
  const header = line(13) + 12;
  const note = hasNote ? line(13) * 2 + GAP : 0;
  const room = size.height - PADDING * 2 - header - 10 - note;
  const title = line(17);
  const extra = line(14) + GAP;

  const stacked = title + GAP + TOUCH;
  let action: WidgetLayout['action'] = 'none';
  if (room >= stacked) action = 'stacked';
  else if (size.width >= INLINE_MIN_WIDTH && room >= TOUCH) action = 'inline';

  // Too small for the button: the list as it was, clipped by the launcher.
  if (action === 'none') return { action, titleLines: 1, extras: 2 };

  const base = action === 'stacked' ? stacked : Math.max(title, TOUCH);
  const extras = Math.max(0, Math.min(2, Math.floor((room - base) / extra)));
  // A long title gets its second line before anything else does.
  const twoLines = action === 'stacked' ? room >= stacked + title : title * 2 <= TOUCH;
  return {
    action,
    titleLines: twoLines ? 2 : 1,
    extras: action === 'stacked' && twoLines
      ? Math.max(0, Math.min(2, Math.floor((room - base - title) / extra)))
      : extras,
  };
}
