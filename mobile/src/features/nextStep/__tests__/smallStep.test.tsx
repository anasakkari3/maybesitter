/**
 * The small step on the next-step card (owner decision 2026-12-10).
 *
 * Three claims carry it: the card is usable before the step arrives and its
 * buttons stay where they were when it does; «step done» never finishes the
 * commitment; and one press is one step, whatever the fingers do.
 */
import React from 'react';
import { AccessibilityInfo, Platform, StyleSheet } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { changeLanguage } from 'i18next';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import { NextStepCard, SWAP_GUARD_MS } from '../NextStepCard';
import { ConflictError, ForbiddenError, NetworkError } from '../../../api/errors';
import { nextStepResponseSchema, smallStepResponseSchema } from '../../../api/schemas/nextStep';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { fill } from '../../../i18n/strings';
import { isolateAuto } from '../../../i18n/bidi';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';
import he from '../../../i18n/locales/he.json';
import * as nextStepEndpoints from '../../../api/endpoints/nextStep';
import * as commitmentEndpoints from '../../../api/endpoints/commitments';
import type { CommitmentView } from '../../commitments/model';
import { ToastHost } from '../../../ui/toast';
import { flushPendingCommits } from '../../../state/undoWindow';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const useWindowDimensions = require('react-native/Libraries/Utilities/useWindowDimensions').default as jest.Mock;

const METRICS: Metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const USER: AuthUser = { uid: 'ss-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };

const WHOLE = 'Study for the exam';
const FIRST = { id: 's-1', title: 'Open chapter one', minutes: 5 };
const SECOND = { id: 's-2', title: 'Read the first page' };

type Step = { id: string; title: string; minutes?: number } | null;
type Answer = { success: true; smallStep: Step; reason: string | null };
const answer = (smallStep: Step, reason: string | null = null): Answer => ({ success: true, smallStep, reason });

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

beforeEach(async () => {
  onlineManager.setOnline(true);
  useWindowDimensions.mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  await AsyncStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
});

afterEach(async () => {
  await flushPendingCommits();
  await cleanup();
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  useWindowDimensions.mockReset();
  await AsyncStorage.clear();
});

function response(smallStep?: Step, over: Record<string, unknown> = {}, primary: Record<string, unknown> = {}) {
  return {
    success: true,
    participantId: USER.uid,
    recommendation: {
      version: 'v1', proposalId: 'p-1', state: 'ready', locale: 'en',
      primaryStep: { commitmentId: 'c-1', title: WHOLE, ...(smallStep !== undefined ? { smallStep } : {}), ...primary },
      explanation: { summary: '', evidenceLabels: [], evidenceCodes: [], sensitiveInferenceUsed: false },
      availableActions: ['accept', 'edit', 'defer', 'dismiss', 'done'],
      persistence: { occurred: false, confirmationRequired: true },
      ...over,
    },
  };
}

/** A small-step answer held until the test lets it go. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const asks = () => jest.spyOn(nextStepEndpoints, 'requestSmallStep');
const decisions = () => jest.spyOn(nextStepEndpoints, 'recordNextStepDecision').mockResolvedValue({
  success: true, replayed: false, participantId: USER.uid,
  outcome: { status: 'recorded', persisted: false, decision: { version: 'v1', proposalId: 'p-1', decision: 'accept', decidedAt: '2026-12-10T09:00:00.000Z' } },
} as never);

async function show(data: unknown, options: { lang?: 'ar' | 'en' | 'he'; lookup?: ReadonlyMap<string, CommitmentView> } = {}) {
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, options.lang ?? 'en');
  const get = jest.spyOn(nextStepEndpoints, 'getNextStep').mockResolvedValue(data as never);
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}><NextStepCard lookup={options.lookup} /><ToastHost /></QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('next-step-title')).not.toBeNull());
  return get;
}

const title = () => screen.getByTestId('next-step-title').props.children as string;
const from = (bundle: { todayStepFrom: string } = en) => fill(bundle.todayStepFrom, { title: isolateAuto(WHOLE) });
/** Past the moment after a swap in which the card takes no press. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, SWAP_GUARD_MS + 50)); });

describe('the contract', () => {
  it('reads a small step, null, and none at all', () => {
    for (const step of [FIRST, null, undefined] as const) {
      const parsed = nextStepResponseSchema.parse(response(step as Step | undefined));
      expect(parsed.recommendation.primaryStep?.smallStep).toEqual(step);
    }
    expect(smallStepResponseSchema.parse(answer(null, 'a_reason_from_next_year')).smallStep).toBeNull();
  });
});

describe('asking for the first small step', () => {
  it('shows the commitment at once, asks once, and puts the small step in its place', async () => {
    const reply = held<Answer>();
    const ask = asks().mockReturnValue(reply.promise as never);
    await show(response());
    expect(title()).toBe(WHOLE);
    expect(screen.queryByTestId('query-loading')).toBeNull();
    expect(screen.getByTestId('next-step-accept').props.accessibilityState.disabled).not.toBe(true);
    await waitFor(() => expect(ask).toHaveBeenCalledWith({ commitmentId: 'c-1', action: 'ensure', locale: 'en' }));

    await act(async () => { reply.resolve(answer(FIRST)); });
    await waitFor(() => expect(title()).toBe(FIRST.title));
    expect(String(screen.getByTestId('next-step-from').props.children)).toContain(from());
    await act(async () => { await client.refetchQueries({ queryKey: ['user', USER.uid, 'nextStep'] }); });
    expect(title()).toBe(FIRST.title);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('keeps the room the step will take, so the buttons do not move when it arrives', async () => {
    const reply = held<Answer>();
    asks().mockReturnValue(reply.promise as never);
    await show(response());
    const room = () => (StyleSheet.flatten(screen.getByTestId('next-step-open').props.style) as { minHeight?: number }).minHeight;
    const before = room();
    expect(before).toBeGreaterThan(60);
    expect(screen.queryByTestId('next-step-links-room')).not.toBeNull();
    await act(async () => { reply.resolve(answer(FIRST)); });
    await waitFor(() => expect(title()).toBe(FIRST.title));
    expect(room()).toBe(before);
  });

  it('never swaps the words under a finger that is on the card', async () => {
    const reply = held<Answer>();
    asks().mockReturnValue(reply.promise as never);
    await show(response());
    await fireEvent(screen.getByTestId('next-step-card'), 'touchStart');
    await act(async () => { reply.resolve(answer(FIRST)); });
    expect(title()).toBe(WHOLE);
    await fireEvent(screen.getByTestId('next-step-card'), 'touchEnd');
    await waitFor(() => expect(title()).toBe(FIRST.title));
  });

  it('tells a screen reader the step when it arrives, and not one that was there already', async () => {
    const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    said.mockClear();
    const reply = held<Answer>();
    asks().mockReturnValue(reply.promise as never);
    await show(response());
    await act(async () => { reply.resolve(answer(FIRST)); });
    await waitFor(() => expect(said).toHaveBeenCalledWith(fill(en.todayStepAnnounce, { title: FIRST.title })));
    await cleanup();
    client.clear();
    said.mockClear();
    await show(response(FIRST));
    expect(title()).toBe(FIRST.title);
    expect(said).not.toHaveBeenCalled();
  });

  it.each(['already_small', 'not_eligible', 'unavailable'])('leaves today\'s card when the answer is %s', async (reason) => {
    const ask = asks().mockResolvedValue(answer(null, reason) as never);
    await show(response());
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(title()).toBe(WHOLE);
    for (const id of ['next-step-from', 'next-step-smaller', 'next-step-whole-done', 'next-step-enough', 'next-step-failed']) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.getByTestId('next-step-done').props.accessibilityLabel).toBe(en.nextStepDone);
  });

  it('leaves today\'s card, and says nothing, when asking fails', async () => {
    const ask = asks().mockRejectedValue(new NetworkError('no signal'));
    await show(response());
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(title()).toBe(WHOLE);
    expect(screen.queryByTestId('next-step-failed')).toBeNull();
    expect(screen.queryByTestId('toast-text')).toBeNull();
  });

  it.each([
    ['the server says none applies', response(null), undefined],
    ['it is preparation for an event', response(undefined, {}, { purpose: 'prepare' }), undefined],
    ['it is an event at an hour', response(), { timedEvent: true }],
    ['it is an appointment on a day', response(), { allDay: true, allDayEvent: true }],
    ['one is there already', response(FIRST), undefined],
  ])('does not ask when %s', async (_why, data, over) => {
    const ask = asks().mockResolvedValue(answer(FIRST) as never);
    const view = { id: 'c-1', title: WHOLE, importance: 'should', status: 'active', shownAt: null, isPast: false, importanceIsStated: true, rank: undefined, reasonCodes: [], ...over } as CommitmentView;
    await show(data, over ? { lookup: new Map([['c-1', view]]) } : {});
    await act(async () => { await Promise.resolve(); });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('a small step on the card', () => {
  it('opens the commitment\'s details, says what wrote it, and keeps the start as the main button', async () => {
    const ask = asks();
    const decide = decisions();
    await show(response(FIRST));
    const open = screen.getByTestId('next-step-open');
    expect(open.props.accessibilityLabel).toContain(FIRST.title);
    expect(open.props.accessibilityLabel).toContain(WHOLE);
    expect(String(screen.getByTestId('next-step-from').props.children)).toContain('about 5 minutes');
    expect(screen.getByText(en.todayStepByAi)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await act(async () => { await flushPendingCommits(); });
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect((decide.mock.calls[0]![0] as { decision: string }).decision).toBe('accept');
    expect(ask).not.toHaveBeenCalled();
  });

  it('done is the step\'s, never the commitment\'s; the next one comes with «enough for now»', async () => {
    const ask = asks().mockResolvedValue(answer(SECOND) as never);
    const decide = decisions();
    await show(response(FIRST));
    expect(screen.queryByTestId('next-step-enough')).toBeNull();
    expect(screen.getByTestId('next-step-done').props.accessibilityLabel).toBe(en.todayStepDone);
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(title()).toBe(SECOND.title));
    expect(ask).toHaveBeenCalledWith({ commitmentId: 'c-1', action: 'done', stepId: 's-1', locale: 'en' });
    expect(decide).not.toHaveBeenCalled();
    expect(screen.getByTestId('next-step-enough').props.accessibilityLabel).toBe(en.todayStepEnough);
    expect(screen.queryByTestId('next-step-accept')).toBeNull();
  });

  it('says it is done at once while the next one is written, with «enough» and «the whole thing» still open', async () => {
    const reply = held<Answer>();
    asks().mockResolvedValueOnce(answer(SECOND) as never).mockReturnValueOnce(reply.promise as never);
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(title()).toBe(SECOND.title));
    await settle();
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(screen.getByTestId('next-step-step-line')).toHaveTextContent(en.todayStepNextComing));
    expect(screen.getByTestId('next-step-done').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('next-step-enough').props.accessibilityState.disabled).not.toBe(true);
    expect(screen.queryByTestId('next-step-whole-done')).not.toBeNull();
    await act(async () => { reply.resolve(answer(null, 'no_more')); });
    await waitFor(() => expect(title()).toBe(WHOLE));
    expect(screen.getByTestId('next-step-step-line')).toHaveTextContent(fill(en.todayStepNoMore, { done: en.nextStepDone }));
  });

  it('a double press is one step: not two, and never the next one or the whole thing', async () => {
    const reply = held<Answer>();
    const ask = asks().mockReturnValue(reply.promise as never);
    const decide = decisions();
    await show(response(FIRST));
    const done = screen.getByTestId('next-step-done');
    await act(async () => {
      await fireEvent.press(done);
      await fireEvent.press(done);
    });
    expect(ask).toHaveBeenCalledTimes(1);
    await act(async () => { reply.resolve(answer(null, 'no_more')); });
    await waitFor(() => expect(title()).toBe(WHOLE));
    // The last press of a run of them, landing just after the swap: «done» is
    // the whole commitment's again by now.
    await fireEvent.press(screen.getByTestId('next-step-done'));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(decide).not.toHaveBeenCalled();
    await settle();
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
  });

  it('a done that does not go through keeps the step, and says so', async () => {
    asks().mockRejectedValueOnce(new NetworkError('no signal')).mockResolvedValueOnce(answer(SECOND) as never);
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(screen.queryByTestId('next-step-failed')).not.toBeNull());
    expect(title()).toBe(FIRST.title);
    expect(screen.queryByTestId('next-step-step-line')).toBeNull();
    await settle();
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(title()).toBe(SECOND.title));
    expect(screen.queryByTestId('next-step-failed')).toBeNull();
  });

  it('a 409 says the suggestion moved, reads it again, and sends nothing twice', async () => {
    const ask = asks().mockRejectedValue(new ConflictError('stale'));
    const get = await show(response(FIRST));
    get.mockResolvedValue(response(SECOND) as never);
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(screen.queryByTestId('next-step-stale')).not.toBeNull());
    await waitFor(() => expect(title()).toBe(SECOND.title));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('a done with no answer from the model says the step is done and goes back to the commitment', async () => {
    asks().mockResolvedValue(answer(null, 'unavailable') as never);
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(title()).toBe(WHOLE));
    expect(screen.getByTestId('next-step-step-line')).toHaveTextContent(en.todayStepRecorded);
  });

  it('an old read that lands late does not bring the finished step back', async () => {
    asks().mockResolvedValue(answer(SECOND) as never);
    const get = await show(response(FIRST));
    const late = held<unknown>();
    get.mockReturnValueOnce(late.promise as never);
    await act(async () => { void client.invalidateQueries({ queryKey: ['user', USER.uid, 'nextStep'] }); });
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(title()).toBe(SECOND.title));
    await act(async () => { late.resolve(response(FIRST)); });
    expect(title()).toBe(SECOND.title);
  });
});

describe('«smaller step»', () => {
  it('swaps in a smaller one', async () => {
    const ask = asks().mockResolvedValue(answer(SECOND) as never);
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-smaller'));
    await waitFor(() => expect(title()).toBe(SECOND.title));
    expect(ask).toHaveBeenCalledWith({ commitmentId: 'c-1', action: 'smaller', stepId: 's-1', locale: 'en' });
    // Shrinking is not doing: the start is still the main button.
    expect(screen.queryByTestId('next-step-accept')).not.toBeNull();
  });

  it('on the smallest, says so kindly and does not ask again', async () => {
    const ask = asks().mockResolvedValue(answer(FIRST, 'smallest') as never);
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-smaller'));
    await waitFor(() => expect(screen.getByTestId('next-step-step-line')).toHaveTextContent(en.todayStepSmallest));
    expect(title()).toBe(FIRST.title);
    await settle();
    await fireEvent.press(screen.getByTestId('next-step-smaller'));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  // The server answers with the step that is on screen; an empty answer is read the same way.
  it.each([FIRST, null])('keeps the step when none can be written now', async (held) => {
    asks().mockResolvedValue(answer(held, 'unavailable') as never);
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-smaller'));
    await waitFor(() => expect(screen.getByTestId('next-step-step-line')).toHaveTextContent(en.todayStepNotSmaller));
    expect(title()).toBe(FIRST.title);
  });

  it('reads the card again when suggestions were switched off meanwhile', async () => {
    asks().mockRejectedValue(new ForbiddenError('off', 'feature_disabled'));
    const get = await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-smaller'));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('a double press asks once', async () => {
    const reply = held<Answer>();
    const ask = asks().mockReturnValue(reply.promise as never);
    await show(response(FIRST));
    const smaller = screen.getByTestId('next-step-smaller');
    await act(async () => { await fireEvent.press(smaller); await fireEvent.press(smaller); });
    expect(ask).toHaveBeenCalledTimes(1);
    await act(async () => { reply.resolve(answer(SECOND)); });
    await waitFor(() => expect(title()).toBe(SECOND.title));
  });
});

describe('stopping, and finishing', () => {
  const going = async (over: Record<string, unknown> = {}, lookup?: ReadonlyMap<string, CommitmentView>) => {
    asks().mockResolvedValue(answer(SECOND) as never);
    await show(response(FIRST, over), lookup ? { lookup } : {});
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(title()).toBe(SECOND.title));
    await settle();
  };

  it('«enough for now» puts the commitment off without asking when, and says when it is back', async () => {
    const decide = decisions();
    await going();
    const before = Date.now();
    await fireEvent.press(screen.getByTestId('next-step-enough'));
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    const sent = decide.mock.calls[0]![0] as { decision: string; deferUntil: string };
    expect(sent.decision).toBe('defer');
    expect(sent).not.toHaveProperty('said');
    // No time of its own: tomorrow morning.
    expect(Date.parse(sent.deferUntil)).toBeGreaterThan(before);
    await waitFor(() => expect(String(screen.getByTestId('toast-text').props.children)).toContain(en.todayStepBackAt.split('{')[0]!));
    expect(screen.queryByTestId('next-step-defer-sheet')).toBeNull();
  });

  it('is there once the step is started, too, and not when the server offers no «later»', async () => {
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await waitFor(() => expect(screen.queryByTestId('next-step-enough')).not.toBeNull());
    expect(screen.getByTestId('next-step-done').props.accessibilityLabel).toBe(en.todayStepDone);
    await cleanup();
    client.clear();
    await going({ availableActions: ['accept', 'done'] });
    expect(screen.queryByTestId('next-step-enough')).toBeNull();
  });

  it('«the whole thing» finishes the commitment, in its own words, with the usual undo', async () => {
    const decide = decisions();
    const ask = asks();
    const reopen = jest.spyOn(commitmentEndpoints, 'actOnCommitment')
      .mockResolvedValue({ data: { success: true, id: 'c-1', commitment: {} }, etag: 'W/"v3"' } as never);
    await show(response(FIRST));
    const whole = screen.getByTestId('next-step-whole-done');
    expect(whole.props.accessibilityLabel).toBe(en.todayStepWholeDone);
    expect(whole.props.accessibilityRole).toBe('button');
    await fireEvent.press(whole);
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect((decide.mock.calls[0]![0] as { decision: string }).decision).toBe('done');
    expect(ask).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByTestId('toast-undo-button'));
    await waitFor(() => expect(reopen).toHaveBeenCalledWith('c-1', 'reopen', expect.anything()));
  });

  it('a card that took another\'s place takes no press for a moment: the second tap never finishes the next thing', async () => {
    const decide = decisions();
    await show(response(FIRST));
    const other = response({ id: 's-9', title: 'Find the form' }, { proposalId: 'p-2' }, { commitmentId: 'c-2', title: 'Renew passport' });
    await act(async () => { client.setQueriesData({ predicate: (query) => query.queryKey.includes('nextStep') || JSON.stringify(query.queryKey).includes('next') }, other); });
    await waitFor(() => expect(title()).toBe('Find the form'));
    await fireEvent.press(screen.getByTestId('next-step-whole-done'));
    expect(decide).not.toHaveBeenCalled();
    await settle();
    await fireEvent.press(screen.getByTestId('next-step-whole-done'));
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
  });

  it('is not offered when the server does not offer done', async () => {
    await show(response(FIRST, { availableActions: ['accept', 'defer'] }));
    expect(screen.queryByTestId('next-step-whole-done')).toBeNull();
    expect(screen.queryByTestId('next-step-done')).not.toBeNull();
  });

  it('the pencil still renames the commitment, and says that is what it renames', async () => {
    await show(response(FIRST));
    await fireEvent.press(screen.getByTestId('next-step-more'));
    expect(screen.getByTestId('next-step-edit').props.accessibilityLabel).toBe(en.todayStepRename);
    await fireEvent.press(screen.getByTestId('next-step-edit'));
    expect(screen.getByTestId('next-step-edit-input').props.value).toBe(WHOLE);
  });
});

type Copy = Pick<typeof en, 'todayStepFrom' | 'todayStepDone' | 'todayStepSmaller' | 'todayStepWholeDone' | 'todayStepEnough'>;
describe.each<['ar' | 'he' | 'en', Copy, 'rtl' | 'ltr']>([
  ['ar', ar, 'rtl'],
  ['he', he, 'rtl'],
  ['en', en, 'ltr'],
])('in %s', (lang, bundle, direction) => {
  it.each([1, 1.35, 2])('every state is whole at text size %s', async (fontScale) => {
    useWindowDimensions.mockReturnValue({ width: 390, height: 844, scale: 3, fontScale });
    asks().mockResolvedValue(answer(SECOND) as never);
    // As at a cold start, where the stored language is in before any read answers.
    await changeLanguage(lang);
    await show(response(FIRST), { lang });
    await waitFor(() => expect(screen.getByTestId('next-step-done').props.accessibilityLabel).toBe(bundle.todayStepDone));
    const card = within(screen.getByTestId('next-step-card'));
    expect(String(card.getByTestId('next-step-from').props.children)).toContain(from(bundle));
    expect((StyleSheet.flatten(card.getByTestId('next-step-title').props.style) as { writingDirection?: string }).writingDirection).toBe(direction);
    // The step itself is never cut short, whatever its length or the text size.
    expect(card.getByTestId('next-step-title').props.numberOfLines).toBeUndefined();
    for (const [id, label] of [['next-step-smaller', bundle.todayStepSmaller], ['next-step-whole-done', bundle.todayStepWholeDone]] as const) {
      const node = card.getByTestId(id);
      expect(node.props.accessibilityLabel).toBe(label);
      expect((StyleSheet.flatten(node.props.style) as { minHeight?: number }).minHeight).toBeGreaterThanOrEqual(44);
    }
    await fireEvent.press(card.getByTestId('next-step-done'));
    await waitFor(() => expect(title()).toBe(SECOND.title));
    expect(screen.getByTestId('next-step-enough').props.accessibilityLabel).toBe(bundle.todayStepEnough);
    // Mirrored by the layout's direction, never by a side: no physical offsets.
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/"(margin|padding)(Left|Right)":/);
  });
});

describe('why this one, in one line', () => {
  const why = (codes: { code: string; params?: Record<string, unknown> }[]) => response(FIRST, {
    explanation: { summary: '', evidenceLabels: [], evidenceCodes: codes, sensitiveInferenceUsed: false },
  });

  it('is the first reason alone, with the rest behind the arrow', async () => {
    await show(why([{ code: 'due_within_24h' }, { code: 'fits_before_due' }]));
    expect(screen.getByTestId('next-step-why-line')).toHaveTextContent(fill(en.todayWhyLead, { reasons: en.evidenceDueWithin24h }));
    expect(screen.getByTestId('next-step-why-line').props.numberOfLines).toBe(1);
    expect(screen.queryByText(new RegExp(en.evidenceFitsBeforeDue))).toBeNull();
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    expect(screen.getByText(`· ${en.evidenceDueWithin24h}`)).toBeTruthy();
    expect(screen.getByText(`· ${en.evidenceFitsBeforeDue}`)).toBeTruthy();
  });

  it('is not a reproach: what passed or was put off stays behind the arrow', async () => {
    await show(why([{ code: 'overdue' }, { code: 'often_set_aside' }, { code: 'importance', params: { level: 'high' } }]));
    expect(screen.getByTestId('next-step-why-line')).toHaveTextContent(fill(en.todayWhyLead, { reasons: fill(en.evidenceImportance, { level: en.todayGroupMust }) }));
    expect(screen.queryByText(new RegExp(en.evidenceOverdue))).toBeNull();
  });

  it('is not there when there is nothing to say', async () => {
    await show(why([{ code: 'overdue' }]));
    expect(screen.queryByTestId('next-step-why-line')).toBeNull();
    expect(screen.queryByTestId('next-step-why-toggle')).not.toBeNull();
  });
});

it('VoiceOver is told what the line says', async () => {
  const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  asks().mockResolvedValue(answer(FIRST, 'smallest') as never);
  await show(response(FIRST));
  await fireEvent.press(screen.getByTestId('next-step-smaller'));
  expect(Platform.OS).toBe('ios');
  await waitFor(() => expect(said).toHaveBeenCalledWith(en.todayStepSmallest));
});
