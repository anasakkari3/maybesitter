/**
 * The capture chat straight after the first screen (2026-12), through `Root`.
 *
 * It opens on tasks rather than feelings, with three real-life examples that
 * fill the field and send nothing. The first save points at the next step.
 * And nobody is held in it: the header and Android's back both end on Today,
 * and the chat opened again later is the ordinary one.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { BackHandler, StyleSheet, Text } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider, useApp } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import { Root } from '../../../Root';
import { SavedScreen } from '../../../screens/SavedScreen';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { stripIsolates } from '../../../i18n/bidi';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';
import he from '../../../i18n/locales/he.json';
import * as captureEndpoints from '../../../api/endpoints/capture';
import * as commitmentEndpoints from '../../../api/endpoints/commitments';
import * as analyticsEndpoints from '../../../api/endpoints/analytics';
import * as trustEndpoints from '../../../api/endpoints/trust';
import * as captureProvider from '../CaptureProvider';
import { chatServer } from '../../../testing/captureChat';

const METRICS: Metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const USER: AuthUser = { uid: 'first-run-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };
const SOON = new Date(Date.now() + 6 * 3_600_000).toISOString();

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;
let chat: jest.SpiedFunction<typeof captureEndpoints.chatCapture>;

beforeEach(async () => {
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items: [] } as never);
  jest.spyOn(commitmentEndpoints, 'listUpcoming').mockResolvedValue({ items: [] } as never);
  jest.spyOn(trustEndpoints, 'getTrust')
    .mockResolvedValue({ success: true, participantId: USER.uid, trust: { analyticsConsent: false } } as never);
  jest.spyOn(analyticsEndpoints, 'recordAnalyticsEvent').mockResolvedValue({} as never);
  chat = jest.spyOn(captureEndpoints, 'chatCapture').mockImplementation(chatServer(() => ({
    version: 'v1', proposalId: 'p-1', status: 'proposed', seeds: [],
    items: [{ itemId: 'i-1', title: 'Biology exam', resolvedTime: SOON, needsClarification: false }],
  })) as never);
  jest.spyOn(captureEndpoints, 'confirmCapture').mockResolvedValue({
    success: true, replayed: false, failed: [], collisions: [],
    persisted: [{ itemId: 'i-1', commitmentId: 'c-1', title: 'Biology exam', resolvedTime: SOON }],
  } as never);
});

afterEach(async () => {
  await cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

function FirstRun() {
  const { s, actions } = useApp();
  return (
    <>
      <Text testID="start-first-run" onPress={actions.startFirstRun}>go</Text>
      <Text testID="where">{`${s.screen}${s.firstRun ? ' first' : ''}`}</Text>
    </>
  );
}

async function openFirstRun() {
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}><Root /><FirstRun /></QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('tab-capture')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('start-first-run'));
  await waitFor(() => expect(screen.queryByTestId('capture-input')).not.toBeNull());
}

const where = () => screen.getByTestId('where').props.children as string;
const opening = () => stripIsolates(screen.getByTestId('chat-assistant').props.accessibilityLabel as string);

async function saveOne() {
  await fireEvent.changeText(screen.getByTestId('capture-input'), 'Biology exam');
  await fireEvent.press(screen.getByTestId('capture-analyze'));
  await waitFor(() => expect(screen.queryByTestId('review-confirm')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('review-confirm'));
  await waitFor(() => expect(screen.queryByTestId('chat-saved-1')).not.toBeNull());
}

describe('how it opens', () => {
  it.each<['en' | 'ar' | 'he', typeof en]>([['en', en], ['ar', ar], ['he', he]])('on tasks, with three examples from real life (%s)', async (lang, copy) => {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    await openFirstRun();
    await waitFor(() => expect(opening()).toContain(copy.onbChatOpen));
    expect(opening()).not.toContain(copy.chatWelcome);
    for (const [key, text] of [['student', copy.onbExStudent], ['home', copy.onbExHome], ['paperwork', copy.onbExPaperwork]] as const) {
      const chip = screen.getByTestId(`first-example-${key}`);
      expect(chip.props.accessibilityLabel).toBe(text);
      expect(StyleSheet.flatten(chip.props.style).minHeight).toBeGreaterThanOrEqual(44);
    }
    // The ordinary chips are not under them as well.
    expect(screen.queryByTestId('chat-quick-actions')).toBeNull();
  });

  it('fills the field with the example, and sends nothing', async () => {
    await openFirstRun();
    await fireEvent.press(screen.getByTestId('first-example-home'));
    expect(screen.getByTestId('capture-input').props.value).toBe(en.onbExHome);
    expect(chat).not.toHaveBeenCalled();
    // Never offered over words that are already there.
    expect(screen.queryByTestId('first-example-student')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('capture-input'), '');
    expect(screen.queryByTestId('first-example-student')).not.toBeNull();
  });
});

describe('the first save', () => {
  it('points at the next step, on Today', async () => {
    await openFirstRun();
    await saveOne();
    expect(screen.getByTestId('chat-done').props.accessibilityLabel).toBe(en.onbSeeStep);
    await fireEvent.press(screen.getByTestId('chat-done'));
    await waitFor(() => expect(where()).toBe('today'));
  });

  it('is the ordinary "back to Today" for anybody else', async () => {
    await openFirstRun();
    await fireEvent.press(screen.getByTestId('capture-cancel'));
    await waitFor(() => expect(where()).toBe('today'));
    await fireEvent.press(screen.getByTestId('tab-capture'));
    await waitFor(() => expect(screen.queryByTestId('capture-input')).not.toBeNull());
    await saveOne();
    expect(screen.getByTestId('chat-done').props.accessibilityLabel).toBe(en.chatDone);
  });

  it('says the same on the saved screen a shared chat ends on', async () => {
    jest.spyOn(captureProvider, 'useCaptureFlow').mockReturnValue({
      state: {
        stage: 'saved', proposal: null, failed: [], collisions: [], undoable: false, onceOnly: [], weeklySaved: [], edits: {},
        persisted: [{ itemId: '1', commitmentId: 'c1', title: 'Biology exam', resolvedTime: null }],
      },
      close: jest.fn(),
    } as never);
    await render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <AppProvider><SavedScreen /><FirstRun /></AppProvider>
      </SafeAreaProvider>,
    );
    expect(screen.getByTestId('saved-done').props.accessibilityLabel).toBe(en.ok);
    await fireEvent.press(screen.getByTestId('start-first-run'));
    expect(screen.getByTestId('saved-done').props.accessibilityLabel).toBe(en.onbSeeStep);
    await fireEvent.press(screen.getByTestId('saved-done'));
    expect(where()).toBe('today');
  });
});

describe('the reminder question', () => {
  it('is asked inside the saved line, once something with a time is saved', async () => {
    await openFirstRun();
    expect(screen.queryByTestId('remind-card')).toBeNull();
    await saveOne();
    await waitFor(() => expect(screen.queryByTestId('remind-card')).not.toBeNull());
    expect(within(screen.getByTestId('chat-saved-1')).queryByTestId('remind-card')).not.toBeNull();
    // The way on is still there, with or without an answer.
    expect(screen.queryByTestId('chat-done')).not.toBeNull();
    await fireEvent.press(screen.getByTestId('chat-done'));
    await waitFor(() => expect(where()).toBe('today'));
  });

  it('is not asked when nothing saved has one', async () => {
    jest.spyOn(captureEndpoints, 'confirmCapture').mockResolvedValue({
      success: true, replayed: false, failed: [], collisions: [],
      persisted: [{ itemId: 'i-1', commitmentId: 'c-1', title: 'Biology exam', resolvedTime: null }],
    } as never);
    await openFirstRun();
    await saveOne();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.queryByTestId('remind-card')).toBeNull();
  });

  it('is under the list on the saved screen', async () => {
    jest.spyOn(captureProvider, 'useCaptureFlow').mockReturnValue({
      state: {
        stage: 'saved', proposal: null, failed: [], collisions: [], undoable: false, onceOnly: [], weeklySaved: [], edits: {},
        persisted: [
          { itemId: '1', commitmentId: 'c1', title: 'Biology exam', resolvedTime: SOON },
          { itemId: '2', commitmentId: 'c2', title: 'Pay rent', resolvedTime: SOON },
          { itemId: '3', commitmentId: 'c3', title: 'Buy a gift', resolvedTime: null },
        ],
      },
      close: jest.fn(),
    } as never);
    await render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <AppProvider>
          <AuthProvider repository={repository} isDevBundle={false}>
            <QueryClientProvider client={client}><SavedScreen /></QueryClientProvider>
          </AuthProvider>
        </AppProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId('remind-card')).not.toBeNull());
    // Two of the three have a time.
    expect(screen.queryByText('Want reminders when it’s time?')).not.toBeNull();
  });
});

describe('leaving without saying anything', () => {
  it('ends on Today, and the chat opened again is the ordinary one', async () => {
    await openFirstRun();
    expect(where()).toBe('capture first');
    await fireEvent.press(screen.getByTestId('capture-cancel'));
    await waitFor(() => expect(where()).toBe('today'));
    // Nothing asks, and nothing brings it back.
    expect(screen.queryByTestId('capture-discard')).toBeNull();
    await fireEvent.press(screen.getByTestId('tab-capture'));
    await waitFor(() => expect(screen.queryByTestId('capture-input')).not.toBeNull());
    expect(opening()).toContain(en.chatWelcome);
    expect(screen.queryByTestId('first-example-student')).toBeNull();
    expect(screen.queryByTestId('chat-quick-actions')).not.toBeNull();
  });

  it('ends on Today with Android\'s back too', async () => {
    const handlers: (() => boolean | null | undefined)[] = [];
    const add = BackHandler.addEventListener.bind(BackHandler);
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((event, handler) => {
      if (event === 'hardwareBackPress') handlers.push(() => (handler as (e: unknown) => boolean)({}));
      return add(event, handler);
    });
    await openFirstRun();
    await act(async () => { handlers[handlers.length - 1]!(); });
    await waitFor(() => expect(where()).toBe('today'));
  });
});
