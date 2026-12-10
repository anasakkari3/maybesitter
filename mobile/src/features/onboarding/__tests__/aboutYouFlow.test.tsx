/**
 * "Tell me about your life" (UC-2.7b #168, UC-3.17 #469), the whole flow.
 *
 * It opens from Settings → Your day since 2026-12, when the first run became
 * one screen; `settingsReachability` walks there. Every way out calls
 * `onClose`.
 *
 * ── The claim is about the request, not about the field ──────────
 *
 * What leaves the phone is observable only at `POST /api/mobile/profile/
 * describe`, so the assertions are on that endpoint spy: called with exactly
 * what was typed once "Read my answers" is pressed, and never for an empty
 * description.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import { NetworkError, NotFoundError } from '../../../api/errors';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import type { AuthUser } from '../../../auth/types';
import { AboutYouFlow } from '../AboutYouFlow';
import { setupChatStorageKey } from '../../../lib/deviceSettings/setupChatCache';
import en from '../../../i18n/locales/en.json';

import * as profileEndpoints from '../../../api/endpoints/profile';
import * as analyticsEndpoints from '../../../api/endpoints/analytics';

const USER: AuthUser = {
  uid: 'about-you-user',
  email: 'someone@example.com',
  emailVerified: true,
  displayName: null,
  providerIds: ['password'],
};

const METRICS: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const PROPOSAL = {
  success: true,
  proposalId: 'pp-1',
  suggestions: [{
    kind: 'goal' as const,
    category: 'fitness_habit' as const,
    content: 'Swim twice a week',
    targetDate: null,
    confidence: 0.8,
  }],
  createdAt: '2026-09-13T09:00:00.000Z',
  promptVersion: 'v1',
  model: 'gemini-2.5-flash',
};

// The AI import detour, stood in for: it answers with the categories its saved
// rows had. The real flow is covered in features/aiImport.
jest.mock('../AiImportFlowStep', () => {
  const { Pressable, Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    AiImportFlowStep: ({ onDone }: { onDone: (categories: readonly string[]) => void }) => (
      <Pressable testID="fake-import-done" onPress={() => onDone(['schedule', 'schedule'])}><RNText>import</RNText></Pressable>
    ),
  };
});

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;
let describeProfile: jest.SpiedFunction<typeof profileEndpoints.describeProfile>;
let recordAnalyticsEvent: jest.SpiedFunction<typeof analyticsEndpoints.recordAnalyticsEvent>;
const onClose = jest.fn();
let confirmProfileSuggestions: jest.SpiedFunction<typeof profileEndpoints.confirmProfileSuggestions>;

beforeEach(async () => {
  await AsyncStorage.clear();
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  recordAnalyticsEvent = jest.spyOn(analyticsEndpoints, 'recordAnalyticsEvent').mockResolvedValue({} as never);
  onClose.mockClear();
  describeProfile = jest.spyOn(profileEndpoints, 'describeProfile').mockResolvedValue(PROPOSAL as never);
  confirmProfileSuggestions = jest.spyOn(profileEndpoints, 'confirmProfileSuggestions')
    .mockResolvedValue({ success: true, saved: 1, kinds: { goal: 1 } } as never);
});

afterEach(async () => {
  await cleanup();
  // A real macrotask: the flow writes its step through AsyncStorage after a
  // mutation resolves, and a write still in flight when the tree came down
  // would land after the clear below and start the next test on the wrong
  // step.
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

/** The flow, as Settings opens it. */
async function reachAboutYou() {
  const view = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}><AboutYouFlow onClose={onClose} /></QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('onboarding-setup')).not.toBeNull());
  return view;
}

const closed = () => waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

/** Presses a button by the accessibility label the design gives it. */
async function press(label: string) {
  await fireEvent.press(screen.getByLabelText(label));
}

/** Through the five questions with one typed answer, to "Read my answers". */
async function answerAndRead(text: string) {
  await fireEvent.changeText(screen.getByTestId('setup-life-input'), text);
  await press(en.obSetupLifeCta);
  for (let i = 0; i < 3; i += 1) await press(en.obSetupNext);
  await waitFor(() => expect(screen.queryByText(en.obSetupHabitsPrompt)).not.toBeNull());
  await press(en.obSetupRead);
}

describe('the guided setup', () => {
  it('offers the guided setup, and sends what they wrote to describe', async () => {
    await reachAboutYou();

    expect(screen.queryByTestId('onboarding-setup')).not.toBeNull();
    // A page of Settings: no brand chip, no first-run furniture.
    expect(screen.queryByTestId('onboarding-language')).toBeNull();

    await answerAndRead('  Two kids, work Sunday to Thursday, and I want to swim again  ');

    await waitFor(() => expect(describeProfile).toHaveBeenCalled());
    // Labelled with the question, trimmed, and exactly what was typed — no
    // padding, nothing the user cannot see on screen.
    expect(describeProfile.mock.calls[0]![0])
      .toBe(`${en.obSetupLifeLabel}: Two kids, work Sunday to Thursday, and I want to swim again`);

    // Settle on the checklist the suggestions produce, so the tree is not torn
    // down mid-mutation.
    await waitFor(() => expect(screen.queryByTestId('onboarding-about-review')).not.toBeNull());
  });

  it('will not send an empty description', async () => {
    await reachAboutYou();
    // Whitespace is not an answer: the first screen's CTA stays shut, and
    // "Not now" ends the step without reading anything.
    await fireEvent.changeText(screen.getByTestId('setup-life-input'), '   ');
    expect(screen.getByLabelText(en.obSetupLifeCta).props.accessibilityState).toMatchObject({ disabled: true });
    await press(en.obSetupLifeSkip);
    await closed();
    expect(describeProfile).not.toHaveBeenCalled();
  });

  it('a prompt is not an answer: tapping one changes nothing that is sent', async () => {
    await reachAboutYou();
    await fireEvent.press(screen.getByTestId('setup-life-prompt-1'));
    const story = "I'm a nursing student.\nI work three evenings and I'm trying to get back to swimming.";
    await answerAndRead(story);
    await waitFor(() => expect(describeProfile).toHaveBeenCalledTimes(1));
    expect(describeProfile.mock.calls[0]![0]).toBe(`${en.obSetupLifeLabel}: ${story}`);
    expect(describeProfile.mock.calls[0]![0]).not.toContain(en.obSetupLifePrompt1);
    await waitFor(() => expect(screen.queryByTestId('onboarding-about-review')).not.toBeNull());
  });

  it('keeps the draft and the question when it is left, and drops them when it ends', async () => {
    const view = await reachAboutYou();
    const story = 'Two kids, a night shift, and a thesis due in March.\nI keep forgetting the dentist.';
    await fireEvent.changeText(screen.getByTestId('setup-life-input'), story);
    await press(en.obSetupLifeCta);
    await waitFor(() => expect(screen.queryByText(en.obSetupDayPrompt)).not.toBeNull());
    // Per account, on this device — the draft is not the phone's (#148).
    await waitFor(() => expect(AsyncStorage.getItem(setupChatStorageKey(USER.uid))).resolves.not.toBeNull());
    await view.unmount();

    await reachAboutYou();
    await waitFor(() => expect(screen.queryByText(en.obSetupDayPrompt)).not.toBeNull());
    await press(en.obBack);
    await waitFor(() => expect(screen.getByTestId('setup-life-input').props.value).toBe(story));
    // Back from the first question leaves, and the draft stays for next time.
    await press(en.obBack);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(setupChatStorageKey(USER.uid))).not.toBeNull();

    // "Not now" ends it.
    onClose.mockClear();
    await fireEvent.press(screen.getByTestId('setup-skip'));
    await closed();
    expect(await AsyncStorage.getItem(setupChatStorageKey(USER.uid))).toBeNull();
    // Nothing about it is counted any more, on any answer.
    expect(recordAnalyticsEvent).not.toHaveBeenCalled();
  });

  it('sends describe only the questions still shown after an import removed one (CA1.2)', async () => {
    await reachAboutYou();
    await fireEvent.changeText(screen.getByTestId('setup-life-input'), 'Nursing student');
    await press(en.obSetupLifeCta);
    await waitFor(() => expect(screen.queryByText(en.obSetupDayPrompt)).not.toBeNull());
    await fireEvent.changeText(screen.getByTestId('setup-answer-input'), 'Chess club at four in the morning');
    await press(en.obBack);
    await fireEvent.press(screen.getByTestId('setup-ai-import'));
    await fireEvent.press(screen.getByTestId('fake-import-done'));
    // The day question is gone from what is asked…
    await waitFor(() => expect(screen.queryByTestId('setup-life-input')).not.toBeNull());
    await press(en.obSetupLifeCta);
    expect(screen.queryByText(en.obSetupDayPrompt)).toBeNull();
    for (let i = 0; i < 2; i += 1) await press(en.obSetupNext);
    await press(en.obSetupRead);
    await waitFor(() => expect(describeProfile).toHaveBeenCalledTimes(1));
    // …so its hidden answer is not sent either.
    expect(describeProfile.mock.calls[0]![0]).toContain('Nursing student');
    expect(describeProfile.mock.calls[0]![0]).not.toContain('Chess club');
    expect(describeProfile.mock.calls[0]![0]).not.toContain(en.obSetupDayLabel);
  });

  it('saves nothing from the review without a tick', async () => {
    await reachAboutYou();
    await answerAndRead('Nursing student, night shifts, a thesis in March');
    await waitFor(() => expect(screen.queryByTestId('onboarding-about-review')).not.toBeNull());
    await press(en.obAboutSaveNone);
    await waitFor(() => expect(confirmProfileSuggestions).toHaveBeenCalledWith('pp-1', [], { asUid: USER.uid }));
    await closed();
  });
});

/**
 * What the checklist is allowed to do when the save does not land (UC-2.7b
 * #168, and the "false save" class of defect this app has already shipped
 * once).
 *
 * Every failure used to be swallowed by a bare `catch {}` whose comment
 * assumed the proposal had expired, and the flow then dropped the proposal and
 * advanced regardless. A dropped connection was therefore indistinguishable
 * from a save: the ticks vanished, the next screen appeared, and nothing had
 * been written.
 *
 * Only one failure really does mean "there is nothing left to save" — the 404
 * the route answers for a proposal that has expired or already been consumed —
 * and only that one may move the user on.
 */
describe('when the checklist cannot be saved', () => {
  async function reachTheChecklist() {
    await reachAboutYou();
    await answerAndRead('I want to swim again');
    await waitFor(() => expect(screen.queryByTestId('onboarding-about-review')).not.toBeNull());
    // Tick the one suggestion, so there is something whose loss would matter.
    await press(PROPOSAL.suggestions[0]!.content);
  }

  it('keeps the ticks and says so, rather than advancing past a write that never landed', async () => {
    confirmProfileSuggestions.mockRejectedValueOnce(new NetworkError('no signal'));
    await reachTheChecklist();

    await press(en.obAboutSaveSelected);
    await waitFor(() => expect(confirmProfileSuggestions).toHaveBeenCalledTimes(1));

    // The harm first: the checklist used to be thrown away and the next screen
    // shown, over a write that never happened.
    expect(screen.queryByTestId('onboarding-about-review')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // And told why — in the words `userFacingMessage` owns, never the error's.
    await waitFor(() => expect(screen.queryByText(en.errorsNetwork)).not.toBeNull());

    // And the same button re-sends the same ticks: pressing on is the retry.
    await press(en.obAboutSaveSelected);
    await waitFor(() => expect(confirmProfileSuggestions).toHaveBeenCalledTimes(2));
    expect(confirmProfileSuggestions.mock.calls[1]).toEqual(confirmProfileSuggestions.mock.calls[0]);
    await closed();
  });

  it('moves on when the proposal itself is gone, because nothing can be saved to it', async () => {
    // The thirty minutes elapsed, or it was already confirmed. There is
    // nothing to retry and holding somebody on a checklist that cannot commit
    // would be the worse failure.
    confirmProfileSuggestions.mockRejectedValueOnce(new NotFoundError('proposal not found'));
    await reachTheChecklist();

    await press(en.obAboutSaveSelected);
    await closed();
    expect(screen.queryByText(en.errorsNetwork)).toBeNull();
  });
});

describe('a model that never read the answers (QA CXA1.4)', () => {
  it('says busy rather than "nothing to suggest", and offers the way back to the words', async () => {
    describeProfile.mockResolvedValueOnce({ ...PROPOSAL, suggestions: [], model: null, degraded: true } as never);
    await reachAboutYou();
    await answerAndRead('I want to swim again');
    await waitFor(() => expect(screen.queryByTestId('about-review-busy')).not.toBeNull());
    expect(screen.queryByText(en.obAboutReviewBusy)).not.toBeNull();
    expect(screen.queryByTestId('about-review-none')).toBeNull();
    await press(en.obBack);
    await waitFor(() => expect(screen.queryByTestId('onboarding-setup')).not.toBeNull());
  });
});
