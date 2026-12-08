import { describe, expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brandCore, brandScale, color, motion, radius, typeScale, typeScaleR2, type ColorRoles, type Scheme } from '../../theme/tokens';
import source from '../tokens.source.json';
import continuation from '../coral.source.json';
import stitch from '../stitch.source.json';
import brand from '../brand-2026-12.source.json';

const repoRoot = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(repoRoot, p), 'utf8');

describe('design tokens are tied to the export', () => {
  // If someone re-exports the design, the manifest sha changes and this fails
  // until the tokens are re-derived. That is the point: tokens may not drift
  // away from the design source silently.
  it('pin the sha256 of the export manifest', () => {
    const manifest = read(join('design', 'EXPORT_MANIFEST.json'));
    const sha = createHash('sha256').update(manifest).digest('hex');
    expect(source.sourceManifestSha).toBe(sha);
  });

  it('every exported file still matches its manifest hash', () => {
    const manifest = JSON.parse(read(join('design', 'EXPORT_MANIFEST.json'))) as {
      files: { path: string; sha256: string }[];
    };
    for (const file of manifest.files) {
      const bytes = readFileSync(join(repoRoot, 'design', file.path));
      expect(`${file.path}:${createHash('sha256').update(bytes).digest('hex')}`).toBe(
        `${file.path}:${file.sha256}`,
      );
    }
  });

  it('matches the approved 2026-12 brand on every color role', () => {
    expect(color).toEqual(brand.colors);
    expect(brandScale).toEqual(brand.scale);
    expect(brandCore).toEqual(brand.core);
  });

  it('still pins every Stitch reference file, now as history', () => {
    // The Stitch export stays in docs/design as the record of the look the
    // brand replaced; its hashes still guard it against a silent rewrite.
    expect(stitch.references).toHaveLength(24);
    for (const ref of stitch.references) {
      const bytes = readFileSync(join(repoRoot, 'docs', 'design', 'stitch-2026-10-02', ref.file));
      expect(`${ref.file}:${createHash('sha256').update(bytes).digest('hex')}`).toBe(`${ref.file}:${ref.sha256}`);
    }
  });

  it('holds the five colours exactly as the identity prints them', () => {
    expect(brandCore).toEqual({
      midnight: '#0B102B',
      signalBlue: '#3F5BFF',
      periwinkle: '#A9B8FF',
      warmCoral: '#FF8A72',
      cloudLilac: '#E9E7FF',
    });
    // Each printed colour is a step of its own ladder.
    expect(brandScale.midnight[900]).toBe(brandCore.midnight);
    expect(brandScale.signal[500]).toBe(brandCore.signalBlue);
    expect(brandScale.periwinkle[400]).toBe(brandCore.periwinkle);
    expect(brandScale.coral[500]).toBe(brandCore.warmCoral);
    expect(brandScale.lilac[100]).toBe(brandCore.cloudLilac);
  });

  it('paints navy as the dark ground and periwinkle / coral on it', () => {
    expect(color.dark.background).toBe(brandCore.midnight);
    expect(color.dark.brand).toBe(brandCore.periwinkle);
    expect(color.dark.must).toBe(brandCore.warmCoral);
    expect(color.dark.onBrand).toBe(brandCore.midnight);
    expect(color.light.textPrimary).toBe(brandCore.midnight);
    expect(radius.card).toBe(stitch.radius.card);
    expect(radius.chip).toBe(stitch.radius.chip);
  });

  it('takes every solid role colour from a brand ladder (or white, or the status green)', () => {
    const ladder = new Set<string>(Object.values(brandScale).flatMap((steps) => Object.values(steps)));
    const status = new Set(['#FFFFFF', '#1E6B45', '#E2F5EA', '#4CC38A', '#E2E0F5', '#E4E3F3', '#4A5070']);
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      for (const [role, value] of Object.entries(color[scheme])) {
        if (!value.startsWith('#')) continue;
        expect({ scheme, role, fromBrand: ladder.has(value) || status.has(value) }).toEqual({ scheme, role, fromBrand: true });
      }
    }
  });

  it('keeps the R2 type ramp and motion, with nothing below 12', () => {
    expect(typeScale.display).toBe(source.typeScale.display);
    expect(typeScale.body).toBe(source.typeScale.body);
    expect(motion.screenIn).toBe(source.motion.screenIn.duration);
    expect(Math.min(...Object.values(typeScale))).toBe(12);
    expect(Math.min(...Object.values(typeScaleR2))).toBe(12);
  });

  it('retains the historical R2 and coral sources without silently rewriting them', () => {
    expect(source.deviations).toHaveLength(0);
    expect(continuation.authority).toContain('Supersedes the R2 teal palette');
    expect(continuation.references).toHaveLength(15);
    expect(stitch.authority).toContain('replaces the coral continuation');
    expect(brand.authority).toContain('replaces the Stitch');
  });
});

// WCAG 2.1 relative luminance and contrast. The dark scheme's containers are
// translucent tints (`rgba(255,107,107,0.15)`), so a colour is composited over
// the surface it is actually painted on before it is measured.
type Rgba = [number, number, number, number];
function parse(value: string): Rgba {
  if (value.startsWith('#')) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)).concat(1) as Rgba;
  const parts = value.replace(/rgba?\(|\)/g, '').split(',').map(Number);
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
}
function over(value: string, base: string): [number, number, number] {
  const [r, g, b, a] = parse(value);
  const [br, bg, bb] = parse(base);
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
}
function luminance(rgb: readonly number[]): number {
  const linear = rgb.map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

/** Contrast of `fg` on `bg`, each composited over the scheme's surface first. */
function contrast(fg: string, bg: string, surface = '#FFFFFF'): number {
  const back = over(bg, surface);
  const front = over(fg, `#${back.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`);
  const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Every pair the app paints, in both schemes. "Used" is read from the screens:
 * `color={p.X}` on `backgroundColor: p.Y` (tokens.test is the census; a screen
 * that starts painting a new pair adds it here). Text and icons need 4.5:1;
 * an edge or a fill that is the only boundary of a control needs 3:1.
 */
const TEXT_PAIRS: { name: string; fg: keyof ColorRoles; bg: keyof ColorRoles }[] = [
  { name: 'primary text on background', fg: 'textPrimary', bg: 'background' },
  { name: 'primary text on surface', fg: 'textPrimary', bg: 'surface' },
  { name: 'primary text on glass', fg: 'textPrimary', bg: 'glass' },
  { name: 'muted text on background', fg: 'textMuted', bg: 'background' },
  { name: 'muted text on surface', fg: 'textMuted', bg: 'surface' },
  { name: 'label on the brand button', fg: 'onBrand', bg: 'brand' },
  { name: 'brand link on surface', fg: 'brand', bg: 'surface' },
  { name: 'brand link on background', fg: 'brand', bg: 'background' },
  { name: 'brand link on the raised surface', fg: 'brand', bg: 'surfaceAlt' },
  { name: 'step number on the brand tint (steps.tsx)', fg: 'brand', bg: 'brandContainer' },
  { name: 'pressed link on surface', fg: 'brandPressed', bg: 'surface' },
  { name: 'accent chip / avatar initial on its tint', fg: 'brandPressed', bg: 'brandContainer' },
  { name: 'success label on its container', fg: 'success', bg: 'successContainer' },
  { name: 'success label on surface', fg: 'success', bg: 'surface' },
  { name: 'attention label on its container', fg: 'must', bg: 'mustContainer' },
  { name: 'attention label on surface', fg: 'must', bg: 'surface' },
  { name: 'attention label on background', fg: 'must', bg: 'background' },
  { name: 'attention label on the raised surface', fg: 'must', bg: 'surfaceAlt' },
  { name: 'today\'s weekday (attention) on the selected-day tint', fg: 'must', bg: 'brandContainer' },
  { name: 'muted text on the attention container', fg: 'textMuted', bg: 'mustContainer' },
  { name: 'muted text on the brand tint', fg: 'textMuted', bg: 'brandContainer' },
  { name: 'primary text on the raised surface', fg: 'textPrimary', bg: 'surfaceAlt' },
  { name: 'muted text on the raised surface', fg: 'textMuted', bg: 'surfaceAlt' },
  { name: 'tab label on the solid bar', fg: 'textPrimary', bg: 'surfaceBarSolid' },
  { name: 'muted tab label on the solid bar', fg: 'textMuted', bg: 'surfaceBarSolid' },
  { name: 'selected tab on the solid bar', fg: 'brand', bg: 'surfaceBarSolid' },
  { name: 'confirmation check', fg: 'onSuccess', bg: 'success' },
  { name: 'disabled label', fg: 'onDisabled', bg: 'disabled' },
  { name: 'text on the inverted surface', fg: 'onInk', bg: 'ink' },
  { name: 'accent on the inverted surface', fg: 'brandOnInk', bg: 'ink' },
];

const NON_TEXT_PAIRS: { name: string; fg: keyof ColorRoles; bg: keyof ColorRoles }[] = [
  { name: 'brand button fill against the surface', fg: 'brand', bg: 'surface' },
  { name: 'brand button fill against the background', fg: 'brand', bg: 'background' },
  { name: 'unchecked circle against the surface', fg: 'borderStrong', bg: 'surface' },
  { name: 'unchecked circle against the background', fg: 'borderStrong', bg: 'background' },
  { name: 'proposal edge against the surface', fg: 'proposal', bg: 'surface' },
  { name: 'proposal edge against the background', fg: 'proposal', bg: 'background' },
  { name: 'confirmed fill against the surface', fg: 'success', bg: 'surface' },
  { name: 'attention dot against the surface', fg: 'must', bg: 'surface' },
  { name: 'accent dot on its tint', fg: 'brand', bg: 'brandContainer' },
];

describe('text and icon contrast meets WCAG AA (4.5:1)', () => {
  for (const scheme of ['light', 'dark'] as Scheme[]) {
    for (const pair of TEXT_PAIRS) {
      it(`${scheme}: ${pair.name}`, () => {
        const ratio = contrast(color[scheme][pair.fg], color[scheme][pair.bg], color[scheme].surface);
        expect({ pair: pair.name, ratio: Number(ratio.toFixed(2)), ok: ratio >= 4.5 }).toEqual({
          pair: pair.name, ratio: Number(ratio.toFixed(2)), ok: true,
        });
      });
    }
  }

  it('never sets the printed Warm Coral or Periwinkle as text on a light ground', () => {
    // The identity's own numbers: 2.3:1 and 1.9:1 on white.
    expect(contrast(brandCore.warmCoral, '#FFFFFF')).toBeLessThan(2.4);
    expect(contrast(brandCore.periwinkle, '#FFFFFF')).toBeLessThan(2);
    // `ink` is the inverted (navy) surface, where periwinkle is exactly right.
    for (const pair of TEXT_PAIRS.filter((p) => p.bg !== 'ink')) {
      expect({ pair: pair.name, fg: color.light[pair.fg] }).not.toEqual({ pair: pair.name, fg: brandCore.warmCoral });
      expect({ pair: pair.name, fg: color.light[pair.fg] }).not.toEqual({ pair: pair.name, fg: brandCore.periwinkle });
    }
  });

  it('puts the brand coral and periwinkle on navy, where they read', () => {
    expect(contrast(brandCore.warmCoral, brandCore.midnight)).toBeGreaterThan(8);
    expect(contrast(brandCore.periwinkle, brandCore.midnight)).toBeGreaterThan(9);
  });

  it('rejects white labels on the dark scheme\'s periwinkle', () => {
    expect(contrast('#FFFFFF', color.dark.brand)).toBeLessThan(4.5);
    expect(color.dark.onBrand).toBe(color.dark.background);
  });
});

describe('non-text contrast meets WCAG AA (3:1)', () => {
  for (const scheme of ['light', 'dark'] as Scheme[]) {
    for (const pair of NON_TEXT_PAIRS) {
      it(`${scheme}: ${pair.name}`, () => {
        const ratio = contrast(color[scheme][pair.fg], color[scheme][pair.bg], color[scheme].surface);
        expect({ pair: pair.name, ratio: Number(ratio.toFixed(2)), ok: ratio >= 3 }).toEqual({
          pair: pair.name, ratio: Number(ratio.toFixed(2)), ok: true,
        });
      });
    }
  }
});
