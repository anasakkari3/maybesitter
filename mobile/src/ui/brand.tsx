import React from 'react';
import { Image, Text, View } from 'react-native';
import { useApp } from '../state/AppContext';
import { WORDMARK_FONT } from '../theme/fonts';
import { brandCore } from '../theme/tokens';
import { Txt } from './primitives';
import MARK from '../../assets/brand/mark.png';

/**
 * The 2026-12 brand mark: the 3D ribbon that reads as an hourglass and a voice
 * wave, deep blue meeting warm coral. It is the identity's own image, extracted
 * from the approved PDF with its transparency (`scripts/generate-brand-assets.sh`),
 * not a redrawing — a gradient with grain and depth that a vector path would
 * flatten. The identity shows it unchanged on white, lilac and Midnight (p.9),
 * so it is not recoloured per scheme.
 *
 * Decorative, direction-independent (it is not mirrored in RTL: a logo is not a
 * layout), and static under every motion preference. `size` is the box it fits
 * in; the mark keeps its own 2000:1661 proportion inside it.
 */
const MARK_ASPECT = 2000 / 1661;

export function BrandMark({ size = 34 }: { size?: number }) {
  // An Image with no label is not an accessibility element on either
  // platform; `no-hide-descendants` keeps Android's TalkBack off it too. Not
  // `accessibilityElementsHidden`: that marks the reference screens'
  // decorative layers, which reduce-transparency removes, and the mark stays.
  return <View accessible={false} importantForAccessibility="no-hide-descendants"
    style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
    <Image source={MARK} style={{ width: size, height: Math.round(size / MARK_ASPECT) }} resizeMode="contain" testID="brand-mark" />
  </View>;
}

/**
 * The wordmark: «Maybe» in Inter Light, «Sitter» in Inter Bold coral. Inter is
 * for the wordmark alone; the app's words are set in the script faces.
 *
 * «Sitter» is the scheme's coral text role (`wm`): the printed Warm Coral on
 * navy in dark, and the ladder's deeper coral on a light ground, where the
 * printed coral is 2.3:1. The word is one accessible name, "MaybeSitter".
 */
export function BrandWordmark({ size = 22 }: { size?: number }) {
  const { p } = useApp();
  return <Txt latin size={size} testID="brand-wordmark"
    style={{ flexShrink: 1, fontFamily: WORDMARK_FONT.maybe, color: p.tx }}>
    Maybe<Text style={{ fontFamily: WORDMARK_FONT.sitter, color: brandCore.warmCoral }}>Sitter</Text>
  </Txt>;
}

export function BrandLockup({ compact = false }: { compact?: boolean }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
    <BrandMark size={compact ? 28 : 36} />
    <BrandWordmark size={compact ? 18 : 22} />
  </View>;
}
