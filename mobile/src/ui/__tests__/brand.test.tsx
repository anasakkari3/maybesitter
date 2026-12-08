/**
 * The 2026-12 mark and wordmark, as the app draws them.
 *
 * The mark is the identity's own image (not a redrawn vector) and is hidden
 * from assistive tech; the wordmark is Inter Light «Maybe» + Inter Bold
 * «Sitter» in the scheme's coral text role, which is the contrast-tested one
 * (the printed Warm Coral is 2.3:1 on white).
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { describe, expect, it } from '@jest/globals';
import { render, waitFor } from '@testing-library/react-native';
import { AppProvider } from '../../state/AppContext';
import { WORDMARK_FONT } from '../../theme/fonts';
import { brandCore, palettes } from '../../theme/tokens';
import { BrandLockup, BrandMark } from '../brand';

describe('the brand mark', () => {
  it('draws the extracted image, keeps its proportion and stays out of the accessibility tree', async () => {
    const view = await render(<BrandMark size={60} />);
    // Hidden from assistive tech on purpose, so the query has to ask for hidden elements.
    const image = view.getByTestId('brand-mark', { includeHiddenElements: true });
    const style = StyleSheet.flatten(image.props.style) as { width: number; height: number };
    expect(style.width).toBe(60);
    expect(style.height).toBe(Math.round(60 / (2000 / 1661)));
    expect(JSON.stringify(image.props.source)).toContain('assets/brand/mark.png');
    const frame = view.toJSON() as { props: { accessible?: boolean; importantForAccessibility?: string } };
    expect(frame.props.accessible).toBe(false);
    expect(frame.props.importantForAccessibility).toBe('no-hide-descendants');
  });
});

describe('the wordmark', () => {
  it('sets «Maybe» in Inter Light and «Sitter» in Inter Bold, in the coral text role', async () => {
    const view = await render(<AppProvider><BrandLockup /></AppProvider>);
    await waitFor(() => expect(view.getByTestId('brand-wordmark')).toBeTruthy());
    const word = view.getByTestId('brand-wordmark');
    const outer = StyleSheet.flatten(word.props.style) as { fontFamily: string; color: string };
    expect(outer.fontFamily).toBe(WORDMARK_FONT.maybe);
    const sitter = view.getByText('Sitter');
    const inner = StyleSheet.flatten(sitter.props.style) as { fontFamily: string; color: string };
    expect(inner.fontFamily).toBe(WORDMARK_FONT.sitter);
    // The default scheme is dark: the printed coral, on Midnight.
    expect([palettes.dark.wm, palettes.light.wm]).toContain(inner.color);
    expect(palettes.dark.wm).toBe(brandCore.warmCoral);
    expect(palettes.light.wm).not.toBe(brandCore.warmCoral);
  });
});
