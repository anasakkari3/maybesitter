import React from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../../state/AppContext';
import { Btn, Txt } from '../../ui/primitives';
import { LiveRegion } from '../../ui/liveRegion';
import { ScreenIn } from '../../ui/motion';
import { AvoidKeyboard } from '../../ui/keyboard';
import { accentGlow } from '../../theme/tokens';
import { LanguageSwitch } from '../language/LanguageSwitch';
import { BrandMark, BrandWordmark } from '../../ui/brand';

/**
 * The quiet brand line the welcome, sign-in and onboarding screens open with
 * (Stitch `07`/`08`): the brand mark and the wordmark (2026-12), in a pill.
 * Decorative to a screen reader — every screen it sits on says what it is in
 * its title. The name is the same in every language, so it is not copy.
 */

export function BrandChip() {
  const { p } = useApp();
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 12, borderRadius: 999, backgroundColor: p.sf, borderWidth: 1, borderColor: p.ln, alignSelf: 'flex-start' }}>
      <BrandMark size={20} />
      <BrandWordmark size={15} />
    </View>
  );
}

/**
 * The frame the first screen and the "about you" pages render inside
 * (UC-2.R1, #171).
 *
 * One place for the safe-area padding, the scroll behaviour and the footer, so
 * they cannot drift into slightly different layouts. There is no progress
 * line: the first run is one screen (2026-12). It is also the one place `direction: 'rtl'` has to be
 * respected, which it is by using `gap` and `alignItems` rather than any
 * `left`/`right` offset — the root view flips the axis for Arabic and Hebrew
 * and nothing here fights it.
 */
export function OnboardingChrome({
  title,
  children,
  primary,
  secondary,
  footNote,
  headerAction,
  languageSwitch = false,
  brand = true,
  testID,
}: {
  title: string;
  children: React.ReactNode;
  primary: { label: string; onPress?: (() => void) | undefined; disabled?: boolean };
  secondary?: { label: string; onPress: () => void } | undefined;
  footNote?: string | undefined;
  /**
   * A quiet way out at the top end of the screen.
   * Used where the footer is the conversation's own action and a third
   * equally weighted button would read as a form.
   */
  headerAction?: { label: string; onPress: () => void; testID?: string } | undefined;
  /** The compact language switch beside the brand (the first screen, Stitch `07`). */
  languageSwitch?: boolean;
  /** The brand chip over the title. Off where the page is opened from Settings. */
  brand?: boolean;
  testID?: string;
}) {
  const { p, script } = useApp();
  const insets = useSafeAreaInsets();

  return (
    <ScreenIn style={{ backgroundColor: p.bg }}>
      <AvoidKeyboard
        testID={testID ? `${testID}-kav` : 'onboarding-kav'}
        style={{ flex: 1 }}
      >
        <View
          testID={testID}
          style={{ flex: 1, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }}
        >
        {headerAction ? (
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 12 }}>
            <Btn
              label={headerAction.label}
              onPress={headerAction.onPress}
              testID={headerAction.testID}
              scaleTo={0.97}
              hitSlop={8}
              style={{ minHeight: 44, paddingHorizontal: 8, justifyContent: 'center' }}
            >
              <Txt size={14} color={p.mu}>{headerAction.label}</Txt>
            </Btn>
          </View>
        ) : null}

        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24, gap: 16 }}
          keyboardShouldPersistTaps="handled"
        >
          {brand || languageSwitch ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              {brand ? <BrandChip /> : null}
              {languageSwitch ? <LanguageSwitch testID="onboarding-language" /> : null}
            </View>
          ) : null}
          {/* Tight only for Latin. Arabic and Hebrew keep their script's own line
              height: a 1.3 box clipped the shadda and the hamza off Arabic
              headings on device. */}
          <Txt role="page" size={28} weight={700} {...(script === 'latin' ? { lh: 1.3 } : {})}>{title}</Txt>
          {children}
        </ScrollView>

        <View style={{ paddingHorizontal: 20, paddingTop: 12, gap: 8 }}>
          {/* Always mounted, so TalkBack hears the line arrive. */}
          <LiveRegion>{footNote ? <Txt size={13} color={p.mu} align="center">{footNote}</Txt> : null}</LiveRegion>
          <Btn
            label={primary.label}
            disabled={primary.disabled}
            onPress={primary.disabled ? undefined : primary.onPress}
            style={{
              backgroundColor: primary.disabled ? p.dis : p.ac,
              borderRadius: 999,
              minHeight: 52,
              paddingHorizontal: 20,
              alignItems: 'center',
              justifyContent: 'center',
              ...(primary.disabled ? {} : accentGlow(p, 0.3)),
            }}
          >
            <Txt size={16} weight={700} color={primary.disabled ? p.disTx : p.onAccent} align="center">{primary.label}</Txt>
          </Btn>
          {secondary ? (
            <Btn
              label={secondary.label}
              onPress={secondary.onPress}
              scaleTo={0.98}
              style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Txt size={15} weight={600} color={p.mu} align="center">{secondary.label}</Txt>
            </Btn>
          ) : null}
        </View>
      </View>
    </AvoidKeyboard>
  </ScreenIn>
);
}
