/**
 * Today for the launch (owner decision 2026-12-10): one step, then the rest
 * of today, in one calm order with nothing taken away; and suggestions that
 * are on until the person says no.
 */
import React from 'react';
import { Text } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { changeLanguage } from 'i18next';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider } from '../../state/AppContext';
import { AuthProvider } from '../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../api/auth';
import type { AuthUser } from '../../auth/types';
import { TodayScreen } from '../TodayScreen';
import { ToastHost } from '../../ui/toast';
import type { Commitment } from '../../api/schemas/common';
import { ForbiddenError, NetworkError } from '../../api/errors';
import { queryKeys } from '../../api/queries';
import { LANGUAGE_STORAGE_KEY } from '../../i18n/language';
import { isolateLatinRuns } from '../../i18n/bidi';
import { resetSuggestionsOfferForTests, saveSuggestionsOfferAnswered } from '../../lib/deviceSettings/suggestionsOffer';
import * as commitmentEndpoints from '../../api/endpoints/commitments';
import * as nextStepEndpoints from '../../api/endpoints/nextStep';
import * as consentEndpoints from '../../api/endpoints/consents';
import * as planEndpoints from '../../api/endpoints/plans';
import * as weeklyEndpoints from '../../api/endpoints/weeklyBlocks';
import * as categoryEndpoints from '../../api/endpoints/categories';
import consentsFixture from '../../api/__fixtures__/consents.answered.json';
import en from '../../i18n/locales/en.json';
import ar from '../../i18n/locales/ar.json';
import he from '../../i18n/locales/he.json';

// The cards with reads of their own stand in by name: what is asked here is
// where each one sits, and that it is there.
const mockStub = (name: string) => <Text testID={`stub-${name}`}>{name}</Text>;
jest.mock('../../features/reschedule/RescheduleCard', () => ({ RescheduleCard: () => mockStub('reschedule') }));
jest.mock('../../features/goalPlan/UpcomingPlanCard', () => ({ UpcomingPlanCard: () => mockStub('upcoming-plan') }));
jest.mock('../../features/goals/ProactiveInboxBanner', () => ({ ProactiveInboxBanner: () => mockStub('proactive') }));
jest.mock('../../features/today/HabitsToday', () => ({ TodayHabits: () => mockStub('habits') }));
jest.mock('../../features/unhandled/UnhandledScreen', () => ({ UnhandledEntry: () => mockStub('unhandled') }));

const METRICS: Metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const USER: AuthUser = { uid: 'launch-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };

type Lang = 'ar' | 'he' | 'en';
type Copy = Pick<typeof en, 'todayRestTitle' | 'todayOfferTitle' | 'todayOfferBody' | 'todayOfferOn' | 'todayOfferNo'>;
type Level = 'low' | 'normal' | 'high';
function item(id: string, level: Level, extra: Partial<Commitment> = {}): Commitment {
  return {
    id, kind: 'task', title: id, description: null, person: null, status: 'active',
    priority: { level, source: 'default', pressureAllowed: false, pressureLevel: 'none' },
    timeSpec: { kind: 'unscheduled', dueAt: null, endAt: null, remindAt: null, allDay: false, timezone: 'UTC' },
    currentAckState: 'not_seen', postponedUntil: null,
    createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:00:00.000Z', confirmedAt: '2026-09-01T09:00:00.000Z',
    completedAt: null, droppedAt: null, ...extra,
  } as Commitment;
}
const DAY = [item('top', 'high'), item('must', 'high'), item('should', 'normal'), item('nice', 'low'), item('done', 'normal', { status: 'completed' })];

const ready = (id = 'top') => ({
  success: true, participantId: USER.uid,
  recommendation: {
    version: 'v1', proposalId: 'p-1', state: 'ready', locale: 'en',
    primaryStep: { commitmentId: id, title: id, smallStep: null },
    explanation: { summary: '', evidenceLabels: [], evidenceCodes: [], sensitiveInferenceUsed: false },
    availableActions: ['accept', 'edit', 'defer', 'dismiss', 'done'],
    persistence: { occurred: false, confirmationRequired: true },
  },
  exposure: { allowed: true, reason: 'authorized' },
});
const consents = (state: 'granted' | 'declined', asked: boolean) => ({
  ...consentsFixture, recommendations: { ...consentsFixture.recommendations, state, asked },
});
const GRANTED = consents('granted', true);
const DECLINED = consents('declined', true);
const NEVER_ASKED = consents('declined', false);

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;
const nextStep = () => jest.spyOn(nextStepEndpoints, 'getNextStep');
const consentsRead = () => jest.spyOn(consentEndpoints, 'getConsents');

beforeEach(async () => {
  onlineManager.setOnline(true);
  resetSuggestionsOfferForTests();
  await AsyncStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  nextStep().mockResolvedValue(ready() as never);
  jest.spyOn(nextStepEndpoints, 'requestSmallStep').mockResolvedValue({ success: true, smallStep: null, reason: 'not_eligible' } as never);
  consentsRead().mockResolvedValue(GRANTED as never);
  jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue(null as never);
});

afterEach(async () => {
  await cleanup();
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

async function show(items: Commitment[] = DAY, lang: Lang = 'en') {
  await changeLanguage(lang);
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items } as never);
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}><TodayScreen /><ToastHost /></QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('query-loading')).toBeNull());
}

const order = (pattern: RegExp) => screen.getAllByTestId(pattern).map((node) => node.props.testID as string);
const heldForever = () => new Promise<never>(() => {});

describe('one step, then the rest of today', () => {
  it('puts everything in one order, with nothing missing and nothing folded', async () => {
    const start = new Date(Date.now() - 60 * 60_000).toISOString();
    const end = new Date(Date.now() + 60 * 60_000).toISOString();
    const tomorrow = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const nextWeek = new Date(Date.now() + 6 * 24 * 60 * 60_000).toISOString();
    jest.spyOn(weeklyEndpoints, 'listWeeklyBlockOccurrences').mockResolvedValue([{ occurrenceId: 'o', weeklyBlockId: 'gym', title: 'Gym', startAt: start, endAt: end }]);
    jest.spyOn(commitmentEndpoints, 'listUpcoming').mockResolvedValue({ items: [
      // A deadline the person named themselves: the only kind that is one.
      item('exam', 'high', {
        priority: { level: 'high', source: 'user_explicit', pressureAllowed: false, pressureLevel: 'none' },
        timeSpec: { kind: 'due_by', deadline: 'explicit', dueAt: tomorrow, endAt: null, remindAt: null, allDay: false, timezone: 'UTC' },
      } as never),
      item('later-one', 'normal', { timeSpec: { kind: 'due_by', dueAt: nextWeek, endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } as never }),
    ] } as never);
    await show([...DAY.slice(0, 1), item('clash', 'high', { kind: 'event', timeSpec: { kind: 'scheduled_event', dueAt: new Date(Date.now() + 5 * 60_000).toISOString(), endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } } as never), ...DAY.slice(1)]);
    await waitFor(() => expect(screen.queryByTestId('next-step-card')).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('today-weekly')).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('today-later')).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('today-conflict')).not.toBeNull());
    expect(order(/^(today-date|next-step-card|today-rest-title|today-count|today-conflict|today-weekly|stub-.*|today-insight|today-group-(must|should|nice|finished)|today-plan-card|today-later|today-assistant)$/)).toEqual([
      'today-date',
      'next-step-card',
      'today-rest-title', 'today-count',
      // What has an hour.
      'today-conflict', 'today-weekly', 'stub-reschedule', 'today-insight',
      // What is open.
      'today-group-must', 'today-group-should', 'today-group-nice',
      'stub-habits',
      'today-plan-card', 'stub-upcoming-plan', 'stub-proactive',
      'today-later', 'today-group-finished',
      'stub-unhandled', 'today-assistant',
    ]);
    // Nothing is folded: every row is on the page before any tap.
    for (const id of ['today-item-must', 'today-item-should', 'today-item-nice', 'today-weekly-gym', 'today-later-later-one', 'today-finished-done']) {
      expect(screen.queryByTestId(id)).not.toBeNull();
    }
  });

  it.each<[Lang, Copy]>([['ar', ar], ['he', he], ['en', en]])('names the rest in %s, as a heading', async (lang, bundle) => {
    await show(DAY, lang);
    const heading = await screen.findByTestId('today-rest-title');
    await waitFor(() => expect(screen.getByTestId('today-rest-title')).toHaveTextContent(bundle.todayRestTitle));
    expect(heading.props.accessibilityRole).toBe('header');
  });

  it('puts the category chips over the rows they filter', async () => {
    jest.spyOn(categoryEndpoints, 'getCategoryPreferences').mockResolvedValue({ success: true, categoryPreferences: { grouping: true, enabled: ['work', 'health'] } } as never);
    await show([item('top', 'high'), item('w', 'high', { category: 'work' } as never), item('h', 'high', { category: 'health' } as never)]);
    await waitFor(() => expect(screen.queryByTestId('category-bar')).not.toBeNull());
    expect(order(/^(next-step-card|today-rest-title|category-bar|today-group-must)$/)).toEqual(['next-step-card', 'today-rest-title', 'category-bar', 'today-group-must']);
  });
});

describe('suggestions are on until the person says no', () => {
  it.each([['granted', GRANTED], ['never asked', NEVER_ASKED]])('%s: the suggested step, and no offer', async (_name, view) => {
    consentsRead().mockResolvedValue(view as never);
    await show();
    await waitFor(() => expect(screen.queryByTestId('next-step-card')).not.toBeNull());
    expect(screen.queryByTestId('today-suggestions-offer')).toBeNull();
  });

  it('declined: the list\'s own item instead, whatever the route still holds', async () => {
    consentsRead().mockResolvedValue(DECLINED as never);
    await show();
    await waitFor(() => expect(screen.queryByTestId('today-primary')).not.toBeNull());
    expect(screen.queryByTestId('next-step-card')).toBeNull();
  });

  it('the answer cannot be read: the route decides', async () => {
    consentsRead().mockRejectedValue(new NetworkError('no signal'));
    await show();
    await waitFor(() => expect(screen.queryByTestId('next-step-card')).not.toBeNull());
    expect(screen.queryByTestId('today-suggestions-offer')).toBeNull();
  });

  it('the route refuses: the list\'s own item', async () => {
    consentsRead().mockRejectedValue(new NetworkError('no signal'));
    nextStep().mockRejectedValue(new ForbiddenError('no', 'consent_required'));
    await show();
    await waitFor(() => expect(screen.queryByTestId('today-primary')).not.toBeNull());
  });

  it('still asking: a quiet placeholder, never the list\'s item for a moment', async () => {
    const seen: boolean[] = [];
    consentsRead().mockReturnValue(heldForever());
    let answer!: (value: unknown) => void;
    nextStep().mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    await show();
    await waitFor(() => expect(screen.queryByTestId('today-step-pending')).not.toBeNull());
    seen.push(screen.queryByTestId('today-primary') !== null);
    // Meanwhile nothing is lost: it keeps its row.
    expect(within(screen.getByTestId('today-group-must')).getByTestId('today-item-top')).toBeTruthy();
    expect(screen.getByTestId('today-step-pending').props.accessibilityLabel).toBe(en.todayStepPending);
    await act(async () => { answer(ready()); });
    await waitFor(() => expect(screen.queryByTestId('next-step-card')).not.toBeNull());
    expect(seen).toEqual([false]);
    expect(screen.queryByTestId('today-step-pending')).toBeNull();
    expect(screen.queryByTestId('today-item-top')).toBeNull();
  });

  it('the ask failed: the list\'s own item, not a placeholder for ever', async () => {
    nextStep().mockRejectedValue(new NetworkError('no signal'));
    await show();
    await waitFor(() => expect(screen.queryByTestId('today-primary')).not.toBeNull());
    expect(screen.queryByTestId('today-step-pending')).toBeNull();
  });
});

describe('the one offer to turn them back on', () => {
  const declined = async () => {
    consentsRead().mockResolvedValue(DECLINED as never);
    await show();
    await waitFor(() => expect(screen.queryByTestId('today-suggestions-offer')).not.toBeNull());
  };
  const put = () => jest.spyOn(consentEndpoints, 'putRecommendationConsent');

  it('sits under the card, before the rest of today', async () => {
    await declined();
    expect(order(/^(today-primary|today-suggestions-offer|today-rest-title)$/)).toEqual(['today-primary', 'today-suggestions-offer', 'today-rest-title']);
  });

  it.each<[Lang, Copy]>([['ar', ar], ['he', he], ['en', en]])('says what it is in %s', async (lang, bundle) => {
    consentsRead().mockResolvedValue(DECLINED as never);
    await show(DAY, lang);
    const card = within(await screen.findByTestId('today-suggestions-offer'));
    expect(card.getByText(bundle.todayOfferTitle)).toBeTruthy();
    expect(card.getByText(isolateLatinRuns(bundle.todayOfferBody))).toBeTruthy();
    expect(card.getByTestId('today-suggestions-offer-on').props.accessibilityLabel).toBe(bundle.todayOfferOn);
    expect(card.getByTestId('today-suggestions-offer-no').props.accessibilityLabel).toBe(bundle.todayOfferNo);
  });

  it('«no» puts it away, writes nothing to the account, and it never comes back', async () => {
    const write = put();
    await declined();
    await fireEvent.press(screen.getByTestId('today-suggestions-offer-no'));
    expect(screen.queryByTestId('today-suggestions-offer')).toBeNull();
    expect(write).not.toHaveBeenCalled();

    // A cold start: the phone remembers, not only the screen.
    await cleanup();
    resetSuggestionsOfferForTests();
    await show();
    await waitFor(() => expect(screen.queryByTestId('today-primary')).not.toBeNull());
    expect(screen.queryByTestId('today-suggestions-offer')).toBeNull();
  });

  it('is asked of each account separately', async () => {
    saveSuggestionsOfferAnswered('somebody-else');
    await declined();
  });

  it('«turn on» records the yes once, with the server\'s own version, and the step comes', async () => {
    let answer!: (value: unknown) => void;
    const write = put().mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    await declined();
    const on = screen.getByTestId('today-suggestions-offer-on');
    await act(async () => { await fireEvent.press(on); await fireEvent.press(on); });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toMatchObject({ state: 'granted', version: consentsFixture.currentVersions.recommendations, locale: 'en' });
    // Not on until the server says so.
    expect(screen.queryByTestId('today-suggestions-offer')).not.toBeNull();
    consentsRead().mockResolvedValue(GRANTED as never);
    await act(async () => { answer({ success: true, recommendations: GRANTED.recommendations }); });
    await waitFor(() => expect(screen.queryByTestId('next-step-card')).not.toBeNull());
    expect(screen.queryByTestId('today-suggestions-offer')).toBeNull();
    expect(screen.queryByText(en.todayOfferOnToast)).not.toBeNull();

    // A no given later, in Settings, is not asked about again.
    await act(async () => { client.setQueryData(queryKeys.consents(USER.uid), DECLINED); });
    await waitFor(() => expect(screen.queryByTestId('today-primary')).not.toBeNull());
    expect(screen.queryByTestId('today-suggestions-offer')).toBeNull();
  });

  it('a yes that did not get there says so, stays, and can be tried again', async () => {
    const write = put().mockRejectedValue(new NetworkError('no signal'));
    await declined();
    await fireEvent.press(screen.getByTestId('today-suggestions-offer-on'));
    await waitFor(() => expect(screen.queryByTestId('today-suggestions-offer-failed')).not.toBeNull());
    expect(screen.getByTestId('today-suggestions-offer-failed')).toHaveTextContent(en.trustActionFailed);
    await fireEvent.press(screen.getByTestId('today-suggestions-offer-on'));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  });
});
