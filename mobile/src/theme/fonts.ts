import {
  Assistant_400Regular,
  Assistant_600SemiBold,
  Assistant_700Bold,
} from '@expo-google-fonts/assistant';
import {
  IBMPlexSansArabic_400Regular,
  IBMPlexSansArabic_500Medium,
  IBMPlexSansArabic_600SemiBold,
  IBMPlexSansArabic_700Bold,
} from '@expo-google-fonts/ibm-plex-sans-arabic';
import { Inter_300Light, Inter_700Bold } from '@expo-google-fonts/inter';

/**
 * Which alphabet a run of text is set in — not which language it is in.
 *
 * A font has glyphs or it does not. Since the 2026-12 brand, Latin and Hebrew
 * share one face — Assistant draws both alphabets — and Arabic has its own,
 * IBM Plex Sans Arabic (asserted, against the shipped binaries, in
 * `__tests__/fontCoverage.test.ts`). The union keeps three values anyway:
 * Hebrew is still a different script with its own line box, and the day the
 * two faces part again the call sites already ask the right question.
 */
export type Script = 'latin' | 'arabic' | 'hebrew';

/**
 * The brand's faces (src/design/brand-2026-12.source.json): IBM Plex Sans
 * Arabic 400/500/600/700 for Arabic, Assistant 400/600/700 for English and Hebrew,
 * and Inter 300/700 for the wordmark alone («Maybe» light, «Sitter» bold).
 * Only the weights the identity names are bundled.
 */
export const fontMap = {
  Assistant_400Regular,
  Assistant_600SemiBold,
  Assistant_700Bold,
  IBMPlexSansArabic_400Regular,
  IBMPlexSansArabic_500Medium,
  IBMPlexSansArabic_600SemiBold,
  IBMPlexSansArabic_700Bold,
  Inter_300Light,
  Inter_700Bold,
};

/** The wordmark's two faces. Never for running text. */
export const WORDMARK_FONT = { maybe: 'Inter_300Light', sitter: 'Inter_700Bold' } as const;

/** The weights a screen may ask for. Each script maps them onto the weights its face ships. */
export type Weight = 400 | 500 | 600 | 700;

const ASSISTANT: Record<Weight, string> = {
  400: 'Assistant_400Regular',
  // The identity names 400/600/700 for Assistant: medium emphasis is its semibold.
  500: 'Assistant_600SemiBold',
  600: 'Assistant_600SemiBold',
  700: 'Assistant_700Bold',
};

const PLEX_ARABIC: Record<Weight, string> = {
  400: 'IBMPlexSansArabic_400Regular',
  500: 'IBMPlexSansArabic_500Medium',
  // The identity names 400/500/700 for Plex Arabic. 600 is bundled too: 207
  // labels ask for it and 60 headings for 700, and setting both bold erased the
  // one step that told a label from a heading (review of #899).
  600: 'IBMPlexSansArabic_600SemiBold',
  700: 'IBMPlexSansArabic_700Bold',
};

const FACE: Record<Script, Record<Weight, string>> = {
  latin: ASSISTANT,
  hebrew: ASSISTANT,
  arabic: PLEX_ARABIC,
};

/**
 * The line box each script is given, as a multiple of the font size.
 *
 * These are not taste. Each face declares its own box in its `hhea` table, and
 * `__tests__/fontCoverage.test.ts` reads it out of the shipped `.ttf`:
 *
 *   Assistant              1.31 em  →  1.4 here (Latin), 1.5 (Hebrew)
 *   IBM Plex Sans Arabic   1.50 em  →  1.7 here
 *
 * Every script is now set above its own box, so nothing can be clipped by its
 * own face. Arabic keeps 1.7 — the rhythm the screens were laid out against —
 * rather than tightening to Plex's smaller box; Hebrew keeps its extra tenth
 * for the combining marks a typed name can carry.
 */
export const LINE_HEIGHT: Record<Script, number> = {
  latin: 1.4,
  arabic: 1.7,
  hebrew: 1.5,
};

/**
 * The registered font-family name for a weight in a script.
 *
 * `false` is accepted as a spelling of `'latin'` because `useApp().ar` has
 * carried the "is this RTL" answer since the app had two languages, and it now
 * carries the RTL *script* instead (see `AppContext`) — so the call sites that
 * still read it keep picking the right face.
 */
export function family(weight: Weight, script: Script | false): string {
  return FACE[script === false ? 'latin' : script][weight];
}

const ARABIC_CHARS = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
const HEBREW_CHARS = /[֐-׿יִ-ﭏ]/;
const LATIN_LETTERS = /[A-Za-zÀ-ɏ]/;

/**
 * Which face a run of the person's own words needs (UAT 2026-09-30, u27/u28).
 *
 * The UI's script picks the face for copy. Text the person typed can be in any
 * alphabet: an English sentence in the Arabic composer was set in the Arabic
 * face's Latin, unlike every Latin word the app draws in Assistant.
 * Any Arabic letter keeps IBM Plex Sans Arabic (it covers Latin too); any
 * Hebrew letter takes the Hebrew script (Assistant, with Hebrew's line box);
 * Latin letters alone take Assistant. Digits, punctuation and an empty
 * field say nothing, so they keep the UI's own face (and the placeholder's).
 */
export function scriptOfText(text: string, fallback: Script): Script {
  if (ARABIC_CHARS.test(text)) return fallback === 'hebrew' && HEBREW_CHARS.test(text) ? 'hebrew' : 'arabic';
  if (HEBREW_CHARS.test(text)) return 'hebrew';
  if (LATIN_LETTERS.test(text)) return 'latin';
  return fallback;
}
