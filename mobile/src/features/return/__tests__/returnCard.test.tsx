/**
 * The card on Today for somebody who has been away for days: when it is
 * there, what it offers, and what it says after. Driven through the real
 * hooks and the real query cache; only the network is replaced.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, Dimensions, StyleSheet, Text } from 'react-native';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { AppProvider, useApp } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import { NetworkError } from '../../../api/errors';
import * as commitments from '../../../api/endpoints/commitments';
import * as planEndpoints from '../../../api/endpoints/plans';
import * as footballEndpoints from '../../../api/endpoints/football';
import type { Commitment } from '../../../api/schemas/common';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import * as language from '../../../i18n/language';
import { strings, type Lang } from '../../../i18n/strings';
import { stripIsolates } from '../../../i18n/bidi';
import { ReturnCard, useReturnVisit } from '..';
import { ReturnVisitMount } from '../ReturnVisitMount';
import { noteUse, peekVisit, resetReturnVisitForTests } from '../returnVisitStore';

const METRICS: Metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const UID = 'back-user';
const USER: AuthUser = { uid: UID, email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const item = (id: string, over: Record<string, unknown> = {}): Commitment => ({
  id, kind: 'task', title: `Thing ${id}`, description: null, person: null, status: 'active',
  priority: { level: 'normal', source: 'default' }, category: null, categorySource: 'inferred',
  currentAckState: 'aware', postponedUntil: null, createdAt: ago(30), updatedAt: ago(20), confirmedAt: ago(30),
  timeSpec: { kind: 'unscheduled', dueAt: null, endAt: null, remindAt: null, allDay: false, timezone: 'Asia/Jerusalem' },
  ...over,
}) as unknown as Commitment;

const NEW = item('new', { createdAt: ago(1), updatedAt: ago(1), confirmedAt: ago(1) });
const TOMORROW = item('tomorrow', { timeSpec: { kind: 'due_by', dueAt: ahead(1), endAt: null, remindAt: null, allDay: false, timezone: 'Asia/Jerusalem' } });

let today: Commitment[];
let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;
const send = jest.fn<(id: string, action: string, options?: { postponedUntil?: string }) => Promise<unknown>>();

beforeEach(async () => {
  resetReturnVisitForTests();
  await AsyncStorage.clear();
  jest.spyOn(language, 'systemLanguageTag').mockReturnValue('en-US');
  today = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  jest.spyOn(commitments, 'listToday').mockImplementation(async () => ({ items: today }) as never);
  jest.spyOn(planEndpoints, 'getSavedWeek').mockResolvedValue({ saved: [] } as never);
  jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue(null as never);
  jest.spyOn(footballEndpoints, 'getFootballSettings').mockResolvedValue({ fixtures: [] } as never);
  // The server in one line: a postponed item leaves Today, an unpostponed one returns.
  send.mockReset().mockImplementation(async (id, action) => {
    if (action === 'postpone') today = today.filter((one) => one.id !== id);
    else today = [...today, item(id, { updatedAt: new Date().toISOString() })];
    return {};
  });
  jest.spyOn(commitments, 'actOnCommitment').mockImplementation(send as never);
  await seen(10);
});

afterEach(async () => {
  await cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  setFontScale(1);
});

/** This account last used the app here `days` ago. */
async function seen(days: number) {
  await AsyncStorage.setItem(`maybesitter.returnVisit.v1.${UID}`, JSON.stringify({ lastUsedAt: Date.now() - days * DAY, visit: null }));
}

function setFontScale(fontScale: number) {
  const window = { width: 390, height: 844, scale: 3, fontScale };
  Dimensions.set({ window, screen: window });
}

function Probe() {
  const { s } = useApp();
  const { showing } = useReturnVisit();
  return <><Text testID="probe-showing">{String(showing)}</Text><Text testID="probe-toast">{s.toast?.text ?? ''}</Text></>;
}

async function show({ lang = 'en', onSeeStep, card = true }: { lang?: Lang; onSeeStep?: () => void; card?: boolean } = {}) {
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}>
            <ReturnVisitMount />
            {card ? <ReturnCard {...(onSeeStep ? { onSeeStep } : {})} /> : null}
            <Probe />
          </QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
}

const card = () => screen.queryByTestId('return-card');
const said = (testID: string) => stripIsolates(String(screen.getByTestId(testID).props.children));
const press = async (testID: string) => { await fireEvent.press(screen.getByTestId(testID)); };
const t = strings.en;

describe('when it is there', () => {
  it('after days away, and it tells Today so', async () => {
    await show();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(said('return-title')).toBe(t.retTitle);
    expect(said('return-body')).toBe(t.retBody);
    expect(said('probe-showing')).toBe('true');
  });

  it.each([['two days away', 2], ['a few minutes away', 0.01]])('not after %s', async (_name, days) => {
    await seen(days as number);
    await show();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(card()).toBeNull();
    expect(said('probe-showing')).toBe('false');
  });

  it('not on the first use of an account on this phone', async () => {
    await AsyncStorage.removeItem(`maybesitter.returnVisit.v1.${UID}`);
    await show();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(card()).toBeNull();
  });

  it('a use counts on any screen, not only where the card is', async () => {
    await show({ card: false });
    await waitFor(async () => {
      const stored = JSON.parse((await AsyncStorage.getItem(`maybesitter.returnVisit.v1.${UID}`))!);
      expect(Date.now() - stored.lastUsedAt).toBeLessThan(60_000);
    });
  });

  it('an app started behind the lock screen is not a use', async () => {
    const was = AppState.currentState;
    Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: 'background' });
    try {
      await show();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(peekVisit(UID)).toBeNull();
      expect(JSON.parse((await AsyncStorage.getItem(`maybesitter.returnVisit.v1.${UID}`))!).lastUsedAt).toBeLessThan(Date.now() - 9 * DAY);
    } finally {
      Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: was });
    }
  });

  it('goes away once a step is asked for, and stays away', async () => {
    const onSeeStep = jest.fn();
    await show({ onSeeStep });
    await waitFor(() => expect(card()).not.toBeNull());
    await press('return-see-step');
    expect(card()).toBeNull();
    expect(onSeeStep).toHaveBeenCalledTimes(1);
    await act(async () => { await noteUse(UID, Date.now(), 'Asia/Jerusalem'); });
    expect(card()).toBeNull();
  });
});

describe('«set the old aside»', () => {
  it('is not offered when nothing is old', async () => {
    today = [NEW, TOMORROW];
    await show();
    await waitFor(() => expect(card()).not.toBeNull());
    await waitFor(() => expect(commitments.listToday).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByTestId('return-aside')).toBeNull();
    expect(screen.queryByTestId('return-note')).toBeNull();
  });

  it('is not offered while it is not known what the saved week holds', async () => {
    jest.spyOn(planEndpoints, 'getSavedWeek').mockRejectedValue(new NetworkError('offline'));
    today = [item('a')];
    await show();
    await waitFor(() => expect(commitments.listToday).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByTestId('return-aside')).toBeNull();
  });

  it('moves the old ones only, says how many and where, and puts them all back', async () => {
    today = [item('a'), NEW, item('b'), TOMORROW];
    await show();
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    await press('return-aside');
    await waitFor(() => expect(screen.queryByTestId('return-undo')).not.toBeNull());
    expect(send.mock.calls.map(([id, action]) => [id, action])).toEqual([['a', 'postpone'], ['b', 'postpone']]);
    expect(said('return-title')).toBe('Set 2 things aside');
    expect(said('return-body')).toMatch(/^They're in My things\. One comes back each day from \w+, \w+ \d+\.$/);
    expect(screen.queryByTestId('return-aside')).toBeNull();

    await press('return-undo');
    await waitFor(() => expect(said('probe-toast')).toBe(t.retUndone));
    expect(send.mock.calls.slice(2).map(([id, action]) => [id, action])).toEqual([['a', 'unpostpone'], ['b', 'unpostpone']]);
    expect(send.mock.calls[2]![2]!.postponedUntil).toBe(send.mock.calls[0]![2]!.postponedUntil);
    expect(said('return-title')).toBe(t.retTitle);
    // Just touched, so no longer old: the button does not offer them again.
    await waitFor(() => expect(screen.queryByTestId('return-aside')).toBeNull());
  });

  it('reads Today again before moving anything, and leaves what got a day meanwhile or was not on screen', async () => {
    today = [item('a'), item('b')];
    await show();
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    // «b» was given a day on another phone; «z» is old too, but was never on this screen.
    today = [item('a'), item('b', { timeSpec: TOMORROW.timeSpec, updatedAt: ago(0) }), item('z')];
    await press('return-aside');
    await waitFor(() => expect(screen.queryByTestId('return-undo')).not.toBeNull());
    expect(send.mock.calls.map(([id]) => id)).toEqual(['a']);
    expect(said('return-title')).toBe('Set one thing aside');
  });

  it('says what stayed when some did not move, and tries only those again', async () => {
    today = [item('a'), item('b'), item('c')];
    await show();
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    const server = send.getMockImplementation()!;
    let refused = false;
    send.mockImplementation(async (id, action, options) => {
      if (id === 'b' && !refused) { refused = true; throw new Error('no'); }
      return server(id, action, options);
    });
    await press('return-aside');
    await waitFor(() => expect(said('return-title')).toBe('Set 2 things aside'));
    await waitFor(() => expect(said('return-status')).toBe("One thing stayed where it was: we couldn't move it."));
    expect(screen.getByTestId('return-aside').props.accessibilityLabel).toBe(t.errorsRetry);
    send.mockClear();
    await press('return-aside');
    await waitFor(() => expect(said('return-title')).toBe('Set 3 things aside'));
    expect(send.mock.calls.map(([id]) => id)).toEqual(['b']);
    await waitFor(() => expect(screen.queryByTestId('return-status')).toBeNull());
  });

  it('with no connection moves nothing, and says so', async () => {
    today = [item('a')];
    await show();
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    jest.spyOn(commitments, 'listToday').mockRejectedValue(new NetworkError('offline'));
    await press('return-aside');
    await waitFor(() => expect(said('return-status')).toBe(t.retAsideTrouble));
    expect(send).not.toHaveBeenCalled();
    expect(said('return-title')).toBe(t.retTitle);
    expect(screen.queryByTestId('return-undo')).toBeNull();
  });

  it('a phone that knows it is offline says so at once, and nothing moves by itself later', async () => {
    today = [item('a')];
    await show();
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    try {
      await act(async () => onlineManager.setOnline(false));
      await press('return-aside');
      await waitFor(() => expect(said('return-status')).toBe(t.retAsideTrouble));
    } finally {
      await act(async () => onlineManager.setOnline(true));
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('an undo that did not finish says so and stays', async () => {
    today = [item('a'), item('b')];
    await show();
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    await press('return-aside');
    await waitFor(() => expect(screen.queryByTestId('return-undo')).not.toBeNull());
    send.mockRejectedValue(new NetworkError('offline'));
    await press('return-undo');
    await waitFor(() => expect(said('return-status')).toBe(t.retUndoTrouble));
    expect(screen.queryByTestId('return-undo')).not.toBeNull();
    expect(said('probe-toast')).toBe('');
  });

  it('two taps are one', async () => {
    today = [item('a')];
    await show();
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    const button = screen.getByTestId('return-aside');
    await fireEvent.press(button);
    await fireEvent.press(button);
    await waitFor(() => expect(screen.queryByTestId('return-undo')).not.toBeNull());
    expect(send).toHaveBeenCalledTimes(1);
  });
});

/** Every style on the card, flattened. */
function styles(): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const { props, children } = node as { props?: { style?: unknown }; children?: unknown[] };
    const style = StyleSheet.flatten(props?.style as never) as Record<string, unknown> | undefined;
    if (style) out.push(style);
    children?.forEach(walk);
  };
  walk(screen.toJSON());
  return out;
}

describe('how it reads', () => {
  it.each(['ar', 'en', 'he'] as Lang[])('in %s: its own words, a heading, real buttons, no braces', async (lang) => {
    today = [item('a')];
    await show({ lang });
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    const s = strings[lang];
    expect(said('return-title')).toBe(s.retTitle);
    expect(said('return-note')).toBe(s.retAsideNote);
    expect(screen.getByTestId('return-title').props.accessibilityRole).toBe('header');
    const rtl = lang !== 'en';
    for (const id of ['return-title', 'return-body', 'return-note']) {
      expect(StyleSheet.flatten(screen.getByTestId(id).props.style).writingDirection).toBe(rtl ? 'rtl' : 'ltr');
    }
    for (const [id, label] of [['return-see-step', s.retSeeStep], ['return-aside', s.retAside]] as const) {
      const button = screen.getByTestId(id);
      expect(button.props.accessibilityRole).toBe('button');
      expect(button.props.accessibilityLabel).toBe(label);
      expect(StyleSheet.flatten(button.props.style).minHeight).toBeGreaterThanOrEqual(44);
    }
    await press('return-aside');
    await waitFor(() => expect(screen.queryByTestId('return-undo')).not.toBeNull());
    for (const id of ['return-title', 'return-body']) expect(said(id)).not.toMatch(/[{}#]/);
    expect(said('return-body')).toContain(s.tabThings);
  });

  it('no style is tied to the left or the right', async () => {
    today = [item('a')];
    await show({ lang: 'ar' });
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    for (const style of styles()) {
      expect(Object.keys(style).filter((key) => /Left|Right|^left$|^right$/.test(key))).toEqual([]);
    }
  });

  it('at the largest text: nothing is cut, nothing has a fixed height', async () => {
    today = [item('a')];
    setFontScale(3.1);
    await show({ lang: 'ar' });
    await waitFor(() => expect(screen.queryByTestId('return-aside')).not.toBeNull());
    for (const id of ['return-title', 'return-body', 'return-note']) expect(screen.getByTestId(id).props.numberOfLines).toBeUndefined();
    for (const id of ['return-see-step', 'return-aside', 'return-card']) {
      const style = StyleSheet.flatten(screen.getByTestId(id).props.style) as Record<string, unknown>;
      expect(style.height).toBeUndefined();
      expect(style.maxHeight).toBeUndefined();
    }
  });
});
