// MaybeSitter brand identity, approved 2026-12 (src/design/brand-2026-12.source.json).
// Five colours, each with its own shade ladder: Midnight, Signal Blue,
// Periwinkle, Warm Coral and Cloud Lilac. Navy (Midnight) dark stays the
// default scheme; a lilac-white light scheme remains selectable. One palette
// for every screen: the "reference" and capture-chat palettes below are
// aliases of this one, not separate looks.
//
// Meaning, which never rides on colour alone (every state also says a word):
// Signal Blue (Periwinkle on navy) means action and selected navigation;
// Warm Coral means attention and proposals; green means confirmed.
//
// Warm Coral (#FF8A72) is 2.3:1 on white and Periwinkle (#A9B8FF) 1.9:1, so
// neither is ever text on a light ground. In light the coral role is the
// ladder's own deeper step (coral 800, #AD402C); in dark the brand coral and
// Periwinkle sit on navy, where they are 7-10:1. `src/design/__tests__/
// tokens.test.ts` holds every text pair to 4.5:1 and the listed non-text
// edges (controls, chips, focus) to 3:1 in both schemes. Input fields still
// rely on their fill alone (about 1.2:1), as they did before the brand.

export type Scheme = 'light' | 'dark';

/**
 * The brand's shade ladders, sampled from the identity's "Shades" strip and
 * extended where a role needed a step the strip does not print (marked).
 * Roles below take their values from here; screens never read a ladder.
 */
export const brandScale = {
  midnight: {
    950: '#070B21', 900: '#0B102B', 850: '#121835', 820: '#151B3C', 800: '#1D2346',
    700: '#293056', 600: '#40476B', 500: '#575D7F', 400: '#747997', 300: '#999DB5', 200: '#BCC0D2',
  },
  signal: {
    800: '#1E33AB', 700: '#2A43D2', 600: '#3753F0', 500: '#3F5BFF', 400: '#637BFF', 300: '#8FA0FF', 200: '#A6B3FF',
  },
  periwinkle: {
    700: '#5E6FCF', 600: '#7180DC', 500: '#8391EA', 400: '#A9B8FF', 300: '#C7D0FE', 200: '#D4DBFF', 100: '#E8EAFF',
  },
  coral: {
    /** Extended: the ladder's hue (OKLCH 32.7°) one step deeper, for coral text on a light ground. */
    800: '#AD402C',
    700: '#C84E41', 600: '#E36B58', 500: '#FF8A72', 400: '#FFA794', 300: '#FFB7A6', 200: '#FFC6B9', 100: '#FFD5CC',
    /** Extended: the lightest tint, for the attention container in light. */
    50: '#FFEDE8',
  },
  lilac: {
    600: '#8479BE', 500: '#A498D5', 400: '#C0B7E6', 300: '#D7D2F4', 200: '#E0DDFA', 100: '#E9E7FF', 50: '#F2F1FF',
    /** Extended: the light scheme's page, Cloud Lilac at a quarter strength over white. */
    25: '#F7F6FF',
    /** Extended: the light scheme's raised surface. */
    75: '#EEEDFC',
  },
} as const;

/** The five brand colours exactly as the identity prints them. */
export const brandCore = {
  midnight: '#0B102B',
  signalBlue: '#3F5BFF',
  periwinkle: '#A9B8FF',
  warmCoral: '#FF8A72',
  cloudLilac: '#E9E7FF',
} as const;

export interface ColorRoles {
  background: string;
  glass: string;
  success: string;
  successContainer: string;
  onSuccess: string;
  surface: string;
  surfaceAlt: string;
  surfaceBar: string;
  /** `--sfBarSolid`: the bar where a blur is unavailable (Android, reduce-transparency). */
  surfaceBarSolid: string;
  textPrimary: string;
  textMuted: string;
  border: string;
  /** `--lnStrong`: an unchecked circle, a divider that has to carry weight. */
  borderStrong: string;
  brand: string;
  brandContainer: string;
  /** `--acd`: the pressed and hovered accent, and accent text on its own tint. */
  brandPressed: string;
  onBrand: string;
  /** `--acOnInk`: the accent where it sits on an inverted surface. */
  brandOnInk: string;
  /** `--ul`: underlines, which are not the border colour. */
  underline: string;
  must: string;
  mustContainer: string;
  /** `--dis` / `--disTx`: a button that cannot be pressed yet, and its label. */
  disabled: string;
  onDisabled: string;
  /** `--prop`: the dashed edge that marks a card as a proposal, not a saved thing. */
  proposal: string;
  /** `--ink` / `--onInk`: an inverted surface and what is legible on it. */
  ink: string;
  onInk: string;
  hatch: string;
  overlay: string;
}

const s = brandScale;

export const color: Record<Scheme, ColorRoles> = {
  light: {
    background: s.lilac[25],
    glass: '#FFFFFF',
    success: '#1E6B45',
    successContainer: '#E2F5EA',
    onSuccess: '#FFFFFF',
    surface: '#FFFFFF',
    surfaceAlt: s.lilac[75],
    surfaceBar: 'rgba(255,255,255,0.96)',
    surfaceBarSolid: '#FFFFFF',
    textPrimary: s.midnight[900],
    textMuted: s.midnight[500],
    border: '#E2E0F5',
    // 3:1 against the surface: it is the edge of an unchecked control.
    borderStrong: 'rgba(11,16,43,0.50)',
    // Signal 600, one ladder step under the printed #3F5BFF: the printed blue
    // is 5.1:1 on white but 4.3:1 on its own tint, and steps.tsx and the
    // avatar set accent text on that tint.
    brand: s.signal[600],
    brandContainer: s.periwinkle[100],
    brandPressed: s.signal[700],
    onBrand: '#FFFFFF',
    brandOnInk: s.periwinkle[400],
    underline: 'rgba(55,83,240,0.45)',
    must: s.coral[800],
    mustContainer: s.coral[50],
    disabled: '#E4E3F3',
    onDisabled: '#4A5070',
    proposal: 'rgba(173,64,44,0.70)',
    ink: s.midnight[900],
    onInk: s.lilac[25],
    hatch: 'rgba(11,16,43,0.08)',
    overlay: 'rgba(11,16,43,0.45)',
  },
  dark: {
    background: s.midnight[900],
    glass: s.midnight[820],
    success: '#4CC38A',
    successContainer: 'rgba(76,195,138,0.15)',
    onSuccess: s.midnight[900],
    surface: s.midnight[820],
    surfaceAlt: s.midnight[800],
    surfaceBar: 'rgba(21,27,60,0.96)',
    surfaceBarSolid: s.midnight[820],
    textPrimary: s.lilac[50],
    textMuted: s.midnight[200],
    border: 'rgba(169,184,255,0.16)',
    borderStrong: 'rgba(169,184,255,0.50)',
    brand: s.periwinkle[400],
    brandContainer: 'rgba(169,184,255,0.16)',
    brandPressed: s.periwinkle[300],
    // Navy on Periwinkle: white on #A9B8FF is 1.9:1, Midnight is 9.8:1.
    onBrand: s.midnight[900],
    brandOnInk: s.signal[700],
    underline: 'rgba(169,184,255,0.50)',
    must: s.coral[500],
    mustContainer: 'rgba(255,138,114,0.15)',
    disabled: s.midnight[800],
    onDisabled: s.midnight[200],
    proposal: 'rgba(255,138,114,0.60)',
    ink: s.lilac[50],
    onInk: s.midnight[900],
    hatch: 'rgba(255,255,255,0.07)',
    overlay: 'rgba(0,0,0,0.55)',
  },
};

export type Palette = {
  bg: string; sf: string; sf2: string; sfBar: string;
  glass: string; success: string; successSoft: string; onSuccess: string;
  tx: string; mu: string; ln: string;
  ac: string; acs: string; wm: string; wms: string;
  hatch: string; scrim: string; onAccent: string;
  // Round 2. Same short names the export uses, so a screen that migrates
  // reads the same token name in both places.
  sfBarSolid: string; lnStrong: string; acd: string; acOnInk: string;
  ul: string; dis: string; disTx: string; prop: string;
  ink: string; onInk: string;
  shadow: boolean;
};

/** The short names the screens use. Every value is an alias of a role above. */
function paletteFor(scheme: Scheme, shadow: boolean): Palette {
  const c = color[scheme];
  return {
    bg: c.background, sf: c.surface, sf2: c.surfaceAlt, sfBar: c.surfaceBar,
    glass: c.glass, success: c.success, successSoft: c.successContainer, onSuccess: c.onSuccess,
    tx: c.textPrimary, mu: c.textMuted, ln: c.border,
    ac: c.brand, acs: c.brandContainer, wm: c.must, wms: c.mustContainer,
    hatch: c.hatch, scrim: c.overlay, onAccent: c.onBrand,
    sfBarSolid: c.surfaceBarSolid, lnStrong: c.borderStrong, acd: c.brandPressed,
    acOnInk: c.brandOnInk, ul: c.underline, dis: c.disabled, disTx: c.onDisabled,
    prop: c.proposal, ink: c.ink, onInk: c.onInk,
    shadow,
  };
}

export const palettes: Record<Scheme, Palette> = {
  light: paletteFor('light', true),
  dark: paletteFor('dark', false),
};

/**
 * The names Today, Calendar and the capture chat were written against when
 * they carried their own look (September 29). Since the Stitch redesign every
 * screen shares one palette, so these are the same values plus the three
 * extra roles those screens read: `focus` / `focusSoft` (a selected filter),
 * and `heroEdge` (the edge of the one card that is the next step).
 */
export const referencePalettes: Record<Scheme, Palette & {
  focus: string; focusSoft: string; heroEdge: string;
}> = {
  dark: { ...palettes.dark, focus: palettes.dark.tx, focusSoft: palettes.dark.sf2, heroEdge: 'rgba(169,184,255,0.45)' },
  light: { ...palettes.light, focus: palettes.light.tx, focusSoft: palettes.light.sf2, heroEdge: 'rgba(55,83,240,0.35)' },
};

/** Subtle Midnight (dark) and Cloud Lilac (light) washes; no colour that competes with the accent. */
export const referenceGradients: Record<Scheme, Record<'hero' | 'plan' | 'waiting' | 'surface', readonly [string, string, string]>> = {
  dark: {
    hero: ['#1F2650', '#1A2045', '#151B3C'],
    plan: ['#1D2349', '#191F42', '#151B3C'],
    waiting: ['#1D2349', '#191F42', '#151B3C'],
    surface: ['#151B3C', '#151B3C', '#141A3A'],
  },
  light: {
    hero: ['#FFFFFF', '#FBFAFF', '#F7F6FF'],
    plan: ['#FFFFFF', '#FBFAFF', '#F7F6FF'],
    waiting: ['#FFFFFF', '#FBFAFF', '#F7F6FF'],
    surface: ['#FFFFFF', '#FFFFFF', '#FBFAFF'],
  },
};

/** 2-pt grid as the export uses it. */
export const space = {
  xxs: 2, xs: 4, sm: 6, md: 8, lg: 10, xl: 12, xxl: 14,
  gutter: 16, section: 18, screen: 20, wide: 24, page: 28,
} as const;

export const radius = {
  chip: 999, circle: 50, card: 20, tile: 20, sheet: 36,
  sheetHandle: 18, pill: 16, row: 14, small: 12, tiny: 9, hairline: 2,
} as const;

/**
 * Round 1's font sizes, named by where they appear. The shipped screens are
 * written against these, so they stay until each screen migrates.
 */
export const typeScale = {
  display: 34, title1: 28, title2: 26, section: 22, cardTitle: 19,
  bodyLarge: 16, body: 15, bodySmall: 14, label: 13, caption: 12, micro: 12,
} as const;

/**
 * Round 2's ramp: eleven steps narrowed to nine. It drops 26 / 22 / 19 / 16
 * and adds 20 / 17. Every size is multiplied by the reader's text scale — see
 * src/theme/textScale.ts. Nothing is below 12 (Stitch, 2026-10-02): `meta`
 * and `micro` were 11 and are 12 now; tab labels and chips use 13.
 */
export const typeScaleR2 = {
  display: 34, title: 28, h2: 20, card: 17, body: 15,
  body2: 14, label: 13, caption: 12, meta: 12,
} as const;

/** Product roles use the Round-2 ramp; screens choose meaning, not a new size. */
export const typography = {
  page: { size: typeScaleR2.title, weight: 600 },
  section: { size: typeScaleR2.h2, weight: 600 },
  card: { size: typeScaleR2.card, weight: 600 },
  body: { size: typeScaleR2.body, weight: 400 },
  supporting: { size: typeScaleR2.body2, weight: 400 },
  label: { size: typeScaleR2.label, weight: 600 },
  metadata: { size: typeScaleR2.caption, weight: 400 },
  action: { size: typeScaleR2.body, weight: 600 },
} as const;
export type TextRole = keyof typeof typography;

export const lineHeight = { arabic: 1.7, latin: 1.4, tight: 1.15, heading: 1.3 } as const;

/** Durations in ms, with the export's single easing curve. */
export const motion = {
  easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
  screenIn: 340,
  sheetUp: 380,
  pop: 500,
  press: 160,
  pressScale: 0.95,
  shimmer: 1600,
  ring: 2400,
} as const;

export function cardShadow(p: Palette) {
  return p.shadow
    ? { shadowColor: brandScale.midnight[900], shadowOpacity: 0.06, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 2 }
    : {};
}

/**
 * `--shBar`: the floating bar's shadow, which is heavier than a card's and is
 * the one shadow the dark scheme keeps.
 */
export function barShadow(p: Palette) {
  return {
    shadowColor: '#000000',
    shadowOpacity: p.shadow ? 0.12 : 0.4,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 8,
  };
}

export function accentGlow(p: Palette, strength = 0.28) {
  return { shadowColor: p.ac, shadowOpacity: strength, shadowRadius: 18, shadowOffset: { width: 0, height: 10 }, elevation: 6 };
}

/**
 * The capture chat's palette. It had its own darker coral look (September 29);
 * since the Stitch redesign (and the 2026-12 brand) it is the app palette, plus the one extra role the
 * chat reads (`iconBg`, the tint behind a review row's icon).
 */
export function captureChatPalette(_scheme: Scheme, base: Palette): Palette & { iconBg: string } {
  return { ...base, iconBg: base.acs };
}
