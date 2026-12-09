/**
 * The memory screen (UC-3.16, #202).
 *
 * Four claims are load-bearing here, and each has a test that fails when it
 * stops being true:
 *
 *  - a fact is filed under *who asserted it*, so a user can see at a glance
 *    what they said and what the product decided;
 *  - "Why?" answers from the record, and says plainly when nothing was
 *    observed, rather than leaving a transparency panel blank;
 *  - confidence is words; the number never reaches the screen;
 *  - the undo window holds the delete, and **leaving the screen commits it** —
 *    a delete that silently did not happen is the worse of the two failures.
 */
import { ToastHost } from '../../../ui/toast';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import type { MemoryAdaptive, MemoryItem, MemorySuggestion } from '../../../api/schemas/profile';
import { View } from 'react-native';
import { MemoryScreen, UNDO_WINDOW_MS } from '../MemoryScreen';
import { MemorySection } from '../MemorySection';
import en from '../../../i18n/locales/en.json';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';

import { ForbiddenError, NotFoundError, NetworkError } from '../../../api/errors';

import * as profileEndpoints from '../../../api/endpoints/profile';
import * as goalEndpoints from '../../../api/endpoints/goals';
import * as habitEndpoints from '../../../api/endpoints/habits';
import { flushPendingCommits } from '../../../state/undoWindow';
import { forgetHiddenGoals } from '../../goals/goalDelete';

const METRICS: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const USER: AuthUser = {
  uid: 'memory-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'],
};

const RECORDED = '2026-09-13T09:00:00.000Z';
/** Ten years out: the store's way of writing "until you change it". */
const FOREVER = '2036-09-13T09:00:00.000Z';
/** Ninety days out: an inference with a real expiry. */
const NINETY_DAYS = '2026-12-12T09:00:00.000Z';

function item(over: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: 'mem_told',
    kind: 'fact',
    content: 'I cook on Fridays',
    language: 'en',
    source: 'user_stated',
    sourceLabel: 'you_told_us',
    confidence: 1,
    createdAt: RECORDED,
    observedAt: RECORDED,
    staleAfter: FOREVER,
    provenance: { origin: 'manual' },
    evidence: {
      origin: 'manual',
      observedAt: RECORDED,
      recordedAt: RECORDED,
      confirmedAt: null,
      edited: false,
      observationCount: 0,
      pattern: null,
    },
    ...over,
  } as MemoryItem;
}

const NOTICED = item({
  id: 'mem_noticed',
  kind: 'preference',
  content: 'You often finish things between 09:00 and 12:00',
  source: 'deterministic_rule',
  sourceLabel: 'noticed_from_confirmed',
  confidence: 0.7,
  staleAfter: NINETY_DAYS,
  provenance: { origin: 'behaviour_rule', originRef: 'R1_focus_window:09:00-12:00', confirmedByUserAt: RECORDED },
  evidence: {
    origin: 'behaviour_rule',
    observedAt: RECORDED,
    recordedAt: RECORDED,
    confirmedAt: RECORDED,
    edited: false,
    observationCount: 8,
    pattern: { ruleId: 'R1_focus_window', window: { start: '09:00', end: '12:00' } },
  },
});

const SUGGESTION: MemorySuggestion = {
  ruleId: 'R1_focus_window',
  fingerprint: 'R1_focus_window:14:00-17:00',
  window: { start: '14:00', end: '17:00' },
  confidence: 0.7,
  evidence: { matchingCount: 7, totalCount: 10, lookbackDays: 28 },
};

/** R2's claim (UC-3.14, #532): minutes on the wire, words on the phone. */
const DEFER_SUGGESTION: MemorySuggestion = {
  ruleId: 'R2_defer_default',
  fingerprint: 'R2_defer_default:60m',
  deferMinutes: 60,
  confidence: 0.67,
  evidence: { matchingCount: 4, totalCount: 6, lookbackDays: 28 },
};

const DEFER_NOTICED = item({
  id: 'mem_defer',
  kind: 'preference',
  content: 'When you push something later, it’s usually by 1 hour.',
  source: 'deterministic_rule',
  sourceLabel: 'noticed_from_confirmed',
  confidence: 0.67,
  staleAfter: NINETY_DAYS,
  provenance: { origin: 'behaviour_rule', originRef: 'R2_defer_default:60m', confirmedByUserAt: RECORDED },
  evidence: {
    origin: 'behaviour_rule',
    observedAt: RECORDED,
    recordedAt: RECORDED,
    confirmedAt: RECORDED,
    edited: false,
    observationCount: 4,
    pattern: { ruleId: 'R2_defer_default', deferMinutes: 60 },
  },
});

/** R3's claim (#533): a local HH:MM on the wire, words on the phone. */
const PLAN_TIME_SUGGESTION: MemorySuggestion = {
  ruleId: 'R3_plan_time',
  fingerprint: 'R3_plan_time:08:00',
  planTime: '08:00',
  confidence: 0.71,
  evidence: { matchingCount: 5, totalCount: 7, lookbackDays: 28 },
};

const PLAN_TIME_NOTICED = item({
  id: 'mem_plan_time',
  kind: 'preference',
  content: 'You usually look at your plan around 08:00.',
  source: 'deterministic_rule',
  sourceLabel: 'noticed_from_confirmed',
  confidence: 0.71,
  staleAfter: NINETY_DAYS,
  provenance: { origin: 'behaviour_rule', originRef: 'R3_plan_time:08:00', confirmedByUserAt: RECORDED },
  evidence: {
    origin: 'behaviour_rule',
    observedAt: RECORDED,
    recordedAt: RECORDED,
    confirmedAt: RECORDED,
    edited: false,
    observationCount: 5,
    pattern: { ruleId: 'R3_plan_time', planTime: '08:00' },
  },
});

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

function listing(items: MemoryItem[], suggestions: MemorySuggestion[] = [], adaptive: MemoryAdaptive | null = null) {
  jest.spyOn(profileEndpoints, 'listMemory').mockResolvedValue({ items, suggestions, adaptive } as never);
}

beforeEach(() => {
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  listing([item()]);
  jest.spyOn(profileEndpoints, 'patchMemory').mockResolvedValue({ success: true, memory: item() } as never);
  jest.spyOn(profileEndpoints, 'deleteMemory').mockResolvedValue({ success: true, deleted: 1 } as never);
  jest.spyOn(profileEndpoints, 'deleteAllMemory').mockResolvedValue({ success: true, deleted: 1 } as never);
  jest.spyOn(profileEndpoints, 'keepMemorySuggestion').mockResolvedValue({ success: true, decision: 'keep', memory: NOTICED } as never);
  jest.spyOn(profileEndpoints, 'dismissMemorySuggestion').mockResolvedValue({ success: true, decision: 'dismiss' } as never);
});

afterEach(() => {
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function show(node: React.ReactNode) {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}>{node}<ToastHost /></QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
}

describe('what the screen shows', () => {
  it('files each fact under who asserted it, and prints no empty headings', async () => {
    listing([item(), NOTICED]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-group-told')).not.toBeNull());

    expect(screen.queryByTestId('memory-group-noticed')).not.toBeNull();
    // Nothing model-inferred exists; the heading for it does not appear as an
    // empty shelf implying something is missing.
    expect(screen.queryByTestId('memory-group-suggested')).toBeNull();
  });

  it('names the source of every row from the server’s own classification', async () => {
    listing([item({ sourceLabel: 'you_answered_onboarding' })]);
    await show(<MemoryScreen onBack={() => {}} />);
    // M6a-1 (condition 53): a group whose rows share one exact source says it
    // once, on its header; the label is still the server's own classification.
    await waitFor(() => expect(screen.queryByTestId('m6-memory-group-source-told')).not.toBeNull());
    expect(screen.getByTestId('m6-memory-group-source-told').props.children)
      .toBe(en.memorySourceOnboarding);
    expect(screen.queryByTestId('memory-screen-source-mem_told')).toBeNull();
  });

  // QA v3 V3-F26-05: an imported fact's chip read «إنت جبته من {assistant}».
  it('names the assistant an imported fact came from, never the raw template', async () => {
    const imported = (id: string, assistant: 'chatgpt' | 'gemini') => item({
      id, sourceLabel: 'you_brought_from_ai', source: 'model_inferred',
      provenance: { origin: 'ai_context_import', assistant, confirmedByUserAt: RECORDED },
    });
    listing([imported('mem_a', 'chatgpt'), imported('mem_b', 'chatgpt')]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('m6-memory-group-source-suggested')).not.toBeNull());
    expect(screen.getByTestId('m6-memory-group-source-suggested').props.children)
      .toBe(en.memorySourceBroughtFromChatgpt);
  });

  it('gives each imported row its own assistant when the rows came from different ones', async () => {
    const imported = (id: string, assistant: 'chatgpt' | 'gemini') => item({
      id, sourceLabel: 'you_brought_from_ai', source: 'model_inferred',
      provenance: { origin: 'ai_context_import', assistant, confirmedByUserAt: RECORDED },
    });
    listing([imported('mem_a', 'chatgpt'), imported('mem_b', 'gemini')]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-source-mem_a')).not.toBeNull());
    expect(screen.getByTestId('memory-screen-source-mem_a').props.children)
      .toBe(en.memorySourceBroughtFromChatgpt);
    expect(screen.getByTestId('memory-screen-source-mem_b').props.children)
      .toBe(en.memorySourceBroughtFromGemini);
    expect(screen.queryByTestId('m6-memory-group-source-suggested')).toBeNull();
  });

  it('says how sure it is in words, and never shows the number', async () => {
    listing([item(), NOTICED]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-confidence-mem_told')).not.toBeNull());

    expect(screen.getByTestId('memory-confidence-mem_told').props.children).toBe(en.memorySureCertain);
    expect(screen.getByTestId('memory-confidence-mem_noticed').props.children).toBe(en.memorySureFairly);
    // 0.7 is a threshold comparison, not a measurement of the person.
    expect(screen.queryByText('0.7')).toBeNull();
    expect(screen.queryByText('70%')).toBeNull();
  });

  it('does not claim there are no memories when the request failed', async () => {
    jest.spyOn(profileEndpoints, 'listMemory').mockRejectedValue(new NetworkError('offline'));
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('query-error')).not.toBeNull());
    expect(screen.queryByTestId('memory-screen-empty')).toBeNull();
    expect(screen.getByRole('button', { name: en.errorsRetry })).toBeTruthy();
  });

  it('is empty rather than broken when the feature is off', async () => {
    jest.spyOn(profileEndpoints, 'listMemory').mockRejectedValue(new NotFoundError('not found'));
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-empty')).not.toBeNull());
    // And the way back is still there: a blank page with no exit is worse.
    expect(screen.queryByText(en.settingsBack)).not.toBeNull();
  });
});

describe('Why?', () => {
  it('is closed until asked, then answers from the record', async () => {
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_told')).not.toBeNull());
    expect(screen.queryByTestId('memory-evidence-mem_told')).toBeNull();

    await fireEvent.press(screen.getByTestId('memory-why-mem_told'));

    expect(screen.queryByTestId('memory-evidence-mem_told-origin')).not.toBeNull();
    expect(screen.queryByTestId('memory-evidence-mem_told-recorded')).not.toBeNull();
  });

  it('says plainly that nothing was observed, rather than leaving the panel bare', async () => {
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-why-mem_told'));

    const line = screen.getByTestId('memory-evidence-mem_told-observations').props.children as string;
    expect(line).toContain(en.memoryWhyNoObservations);
  });

  it('words a ten-year TTL as "until you change it" and a real expiry as a date', async () => {
    listing([item(), NOTICED]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-why-mem_told'));
    expect(screen.getByTestId('memory-evidence-mem_told-stale').props.children)
      .toContain(en.memoryKeptUntilChanged);

    await fireEvent.press(screen.getByTestId('memory-why-mem_noticed'));
    const guess = screen.getByTestId('memory-evidence-mem_noticed-stale').props.children as string;
    expect(guess).toContain('Dec');
    expect(guess).not.toContain(en.memoryKeptUntilChanged);
  });

  it('admits when a row replaced something the user changed', async () => {
    listing([item({ evidence: { ...item().evidence, edited: true } })]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-why-mem_told'));

    expect(screen.getByTestId('memory-evidence-mem_told-edited').props.children)
      .toContain(en.memoryWhyEdited);
  });
});

describe('editing', () => {
  it('sends the correction as a patch, which the server turns into a new record', async () => {
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-edit-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-edit-mem_told'));
    await act(async () => {
      await fireEvent.changeText(screen.getByTestId('memory-screen-edit-input-mem_told'), 'I cook on Saturdays');
    });
    await fireEvent.press(screen.getByTestId('memory-screen-save-mem_told'));

    // Bound to the account that asked (M6A2-APP-008).
    await waitFor(() => expect(profileEndpoints.patchMemory).toHaveBeenCalledWith('mem_told', 'I cook on Saturdays', { asUid: 'memory-user' }));
  });
});

describe('delete, and the five seconds after it', () => {
  it('hides the row at once and sends nothing yet', async () => {
    jest.useFakeTimers();
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));

    expect(screen.queryByTestId('memory-screen-item-mem_told')).toBeNull();
    // QA v3 V3-F26-06: the app's own toast, where every undo is — not a line
    // inside the scroller, which drew it far above the screen (y = -924).
    expect(screen.queryByTestId('memory-undo-bar')).toBeNull();
    expect(screen.getByTestId('toast-text').props.children).toBe(en.memoryDeletedNotice);
    expect(screen.queryByTestId('toast-undo-button')).not.toBeNull();
    expect(profileEndpoints.deleteMemory).not.toHaveBeenCalled();
  });

  it('brings the row back and never calls the server when undone in time', async () => {
    jest.useFakeTimers();
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    await fireEvent.press(screen.getByTestId('toast-undo-button'));

    expect(screen.queryByTestId('memory-screen-item-mem_told')).not.toBeNull();
    await act(async () => { jest.advanceTimersByTime(UNDO_WINDOW_MS * 2); });
    expect(profileEndpoints.deleteMemory).not.toHaveBeenCalled();
  });

  it('sends the delete once the window closes', async () => {
    jest.useFakeTimers();
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    await act(async () => { jest.advanceTimersByTime(UNDO_WINDOW_MS); });

    expect(profileEndpoints.deleteMemory).toHaveBeenCalledWith('mem_told', { asUid: 'memory-user' });
  });

  it('commits the delete when the user leaves before the window closes', async () => {
    // The user pressed Delete and watched the row go. A deletion that quietly
    // did not happen because they navigated away is the worse failure.
    jest.useFakeTimers();
    const view = await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    await view.unmount();

    expect(profileEndpoints.deleteMemory).toHaveBeenCalledWith('mem_told', { asUid: 'memory-user' });
  });

  // Review of #904: back sends the held delete; its «استرجاع» would then stay
  // up with nothing left to take back.
  it('back sends the held delete and takes its «استرجاع» away', async () => {
    jest.useFakeTimers();
    const onBack = jest.fn();
    await show(<MemoryScreen onBack={onBack} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    expect(screen.queryByTestId('toast-undo-button')).not.toBeNull();
    await fireEvent.press(screen.getByTestId('header-back'));

    expect(onBack).toHaveBeenCalled();
    expect(profileEndpoints.deleteMemory).toHaveBeenCalledWith('mem_told', { asUid: 'memory-user' });
    expect(screen.queryByTestId('toast-undo-button')).toBeNull();
  });

  /*
   * de7fcb84 audit CXA8.3: at the five-second mark the undo bar went and the
   * deleted row came back, for as long as the DELETE and the re-read took.
   */
  it('keeps the row hidden while its delete is on its way', async () => {
    jest.useFakeTimers();
    (profileEndpoints.deleteMemory as unknown as jest.Mock).mockImplementation(() => new Promise(() => undefined));
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    await act(async () => { jest.advanceTimersByTime(UNDO_WINDOW_MS + 500); });

    expect(profileEndpoints.deleteMemory).toHaveBeenCalled();
    expect(screen.queryByTestId('toast-undo-button')).toBeNull();
    expect(screen.queryByTestId('memory-screen-item-mem_told')).toBeNull();
  });

  it('shows the row again when its delete is refused', async () => {
    jest.useFakeTimers();
    (profileEndpoints.deleteMemory as unknown as jest.Mock).mockImplementation(async () => { throw new Error('refused'); });
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    await act(async () => { await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 500); });

    await waitFor(() => expect(screen.queryByTestId('memory-screen-item-mem_told')).not.toBeNull());
  });

  // Review of CXA8.3: `mutate`'s own onError runs only for the latest call, so
  // a refused delete sent earlier (a second delete commits the first) kept its
  // row hidden for good. Each delete answers for its own row.
  it('two refused deletes both show their rows again', async () => {
    jest.useFakeTimers();
    listing([item(), item({ id: 'mem_two', content: 'I swim on Sundays' })]);
    // Each refusal arrives only after the next delete has been sent.
    (profileEndpoints.deleteMemory as unknown as jest.Mock).mockImplementation(() => new Promise((_, reject) => { setTimeout(() => reject(new Error('refused')), 3 * UNDO_WINDOW_MS); }));
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_two')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    // The second delete sends the first at once.
    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_two'));
    await act(async () => { await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 500); });
    await act(async () => { await jest.advanceTimersByTimeAsync(4 * UNDO_WINDOW_MS); });

    await waitFor(() => expect(screen.queryByTestId('memory-screen-item-mem_two')).not.toBeNull());
    expect(screen.queryByTestId('memory-screen-item-mem_told')).not.toBeNull();
  });
});

// QA v3 V3-F22-12: a goal takes its plan's open steps and habits with it, so
// its delete asks once, here as on the goal's own page.
describe('a goal row asks once before it goes', () => {
  const GOAL = item({ id: 'mem_goal', kind: 'goal', content: 'Run a marathon' });
  beforeEach(() => {
    forgetHiddenGoals();
    listing([GOAL]);
    jest.spyOn(goalEndpoints, 'getGoalExecution').mockResolvedValue({
      success: true,
      graph: {
        version: 'v1', schema: 'goal-graph-v1', graphId: 'graph-1', goalMemoryId: 'mem_goal', scopeId: 'memory-user', language: 'en',
        nodes: [{ nodeId: 'n-habit', kind: 'linked_habit', status: 'confirmed', habitId: 'habit-1' }],
        edges: [], generatedAt: RECORDED, generation: 1,
        provenance: { decompositionProposalId: 'proposal-1', decompositionOutcome: 'decomposed' },
      },
      progress: { scopeId: 'memory-user', goalMemoryId: 'mem_goal', confirmedCount: 0, completedCount: 0, nodes: [], derivedAt: RECORDED, period: null },
    } as never);
    jest.spyOn(habitEndpoints, 'listHabits').mockResolvedValue([{ habitId: 'habit-1', title: 'Run 5 km', status: 'active' }] as never);
  });

  it('opens the goal question instead of deleting at once', async () => {
    jest.useFakeTimers();
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_goal')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_goal'));

    await waitFor(() => expect(screen.queryByTestId('goal-delete-sheet')).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('goal-delete-item-habit-1')).not.toBeNull());
    expect(screen.queryByTestId('memory-screen-item-mem_goal')).not.toBeNull();
    expect(screen.queryByTestId('toast-text')).toBeNull();
    await act(async () => { jest.advanceTimersByTime(UNDO_WINDOW_MS * 2); });
    expect(profileEndpoints.deleteMemory).not.toHaveBeenCalled();
  });

  it('keeping the habits hides the goal under the goal toast and sends the delete with them kept', async () => {
    jest.useFakeTimers();
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_goal')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_goal'));
    await waitFor(() => expect(screen.queryByTestId('goal-delete-keep-habits')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('goal-delete-keep-habits'));

    expect(screen.queryByTestId('memory-screen-item-mem_goal')).toBeNull();
    expect(screen.getByTestId('toast-text').props.children).toBe(en.toastGoalDeleted);
    expect(profileEndpoints.deleteMemory).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(UNDO_WINDOW_MS); });
    expect(profileEndpoints.deleteMemory).toHaveBeenCalledWith('mem_goal', { asUid: 'memory-user', keepHabits: true });
  });

  // Review of #904: leaving inside the window sends the held delete at once
  // (`flush`), and that send has to carry the choice too.
  it('leaving inside the window sends the held goal delete with the habits still kept', async () => {
    jest.useFakeTimers();
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_goal')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_goal'));
    await waitFor(() => expect(screen.queryByTestId('goal-delete-keep-habits')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('goal-delete-keep-habits'));
    expect(profileEndpoints.deleteMemory).not.toHaveBeenCalled();

    await act(async () => { await screen.unmount(); });
    expect(profileEndpoints.deleteMemory).toHaveBeenCalledWith('mem_goal', { asUid: 'memory-user', keepHabits: true });
  });

  it('MemorySection: a goal asks the same question, then waits behind the undo toast', async () => {
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-delete-mem_goal')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-delete-mem_goal'));

    await waitFor(() => expect(screen.queryByTestId('goal-delete-confirm')).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('goal-delete-loading')).toBeNull());
    expect(screen.queryByTestId('memory-delete-confirm-mem_goal')).toBeNull();
    await fireEvent.press(screen.getByTestId('goal-delete-confirm'));

    expect(screen.getByTestId('toast-text').props.children).toBe(en.toastGoalDeleted);
    expect(screen.queryByTestId('memory-delete-mem_goal')).toBeNull();
    expect(profileEndpoints.deleteMemory).not.toHaveBeenCalled();
    await act(async () => { await flushPendingCommits(); });
    expect(profileEndpoints.deleteMemory).toHaveBeenCalledWith('mem_goal', { asUid: 'memory-user' });
  });
});

describe('delete everything', () => {
  it('names the behaviour log on the confirm, not in a footnote', async () => {
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-all')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));

    // The derived profile is the half the user cannot see, so the moment they
    // agree to erase it is the one moment they can be told it is going.
    expect(screen.getByTestId('memory-delete-all-also').props.children).toBe(en.memoryDeleteAllAlso);
    expect(profileEndpoints.deleteAllMemory).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
  });

  it('hides every row and delete-all while delete-all is on its way (M5B2A-R29-003)', async () => {
    listing([item(), item({ id: 'mem_other', content: 'I swim on Mondays' })]);
    let finish!: (value: unknown) => void;
    jest.spyOn(profileEndpoints, 'deleteAllMemory').mockImplementation(() => new Promise(resolve => { finish = resolve; }) as never);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_other')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    expect(screen.queryByTestId('memory-screen-delete-mem_told')).toBeNull();
    expect(screen.queryByTestId('memory-screen-delete-mem_other')).toBeNull();
    expect(screen.queryByTestId('memory-screen-delete-all')).toBeNull();
    listing([]);
    await act(async () => { finish({ success: true, deleted: 2 }); });
  });

  it('hides the suggestions too while delete-all is on its way (M5B2A-R30-001)', async () => {
    listing([item()], [SUGGESTION]);
    let finish!: (value: unknown) => void;
    jest.spyOn(profileEndpoints, 'deleteAllMemory').mockImplementation(() => new Promise(resolve => { finish = resolve; }) as never);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestions')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    expect(screen.queryByTestId('memory-suggestions')).toBeNull();
    expect(screen.queryByTestId('memory-suggestion-keep-R1_focus_window:14:00-17:00')).toBeNull();
    await act(async () => { finish({ success: true, deleted: 1 }); });
  });

  it('after a successful delete-all the old rows never come back while the re-read is slow (M5B2A-R30-002)', async () => {
    listing([item(), item({ id: 'mem_other', content: 'I swim on Mondays' })]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_other')).not.toBeNull());
    // The re-read after the delete never answers.
    jest.spyOn(profileEndpoints, 'listMemory').mockImplementation(() => new Promise(() => undefined) as never);
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByTestId('memory-screen-delete-mem_told')).toBeNull();
    expect(screen.queryByTestId('memory-screen-delete-mem_other')).toBeNull();
  });

  it('cancels a row still in its undo window instead of sending it beside the purge (M5B2A-R28-001)', async () => {
    jest.useFakeTimers();
    listing([item(), item({ id: 'mem_other', content: 'I swim on Mondays' })]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-delete-mem_told'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(profileEndpoints.deleteMemory).not.toHaveBeenCalled();
  });
});

describe('an unknown delete-all outcome (M5B2A-R32-004)', () => {
  it('a list read begun before delete-all, landing after it with the old rows, does not bring them back', async () => {
    listing([item(), item({ id: 'mem_other', content: 'I swim on Mondays' })]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_other')).not.toBeNull());

    // A list read starts before delete-all and is held…
    let landPre!: (value: unknown) => void;
    jest.spyOn(profileEndpoints, 'listMemory').mockImplementation(() => new Promise(resolve => { landPre = resolve; }) as never);
    await act(async () => { void client.invalidateQueries({ queryKey: ['user', USER.uid, 'memory'] }); });
    await waitFor(() => expect(landPre).toBeDefined());

    // …delete-all is sent while it is on its way…
    let failDelete!: (error: Error) => void;
    jest.spyOn(profileEndpoints, 'deleteAllMemory').mockImplementation(() => new Promise((_resolve, reject) => { failDelete = reject; }) as never);
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    // (Time moves on, so the late answer's arrival is after the delete was sent.)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });

    // …the old read lands after it, with the rows it was erasing…
    let landPost!: (value: unknown) => void;
    jest.spyOn(profileEndpoints, 'listMemory').mockImplementation(() => new Promise(resolve => { landPost = resolve; }) as never);
    await act(async () => {
      landPre({ items: [item(), item({ id: 'mem_other', content: 'I swim on Mondays' })], suggestions: [SUGGESTION], adaptive: null });
      await new Promise(resolve => setTimeout(resolve, 5));
    });
    // …and only then does delete-all fail in a way that may have landed.
    await act(async () => { failDelete(new NetworkError('no signal')); await new Promise(resolve => setTimeout(resolve, 5)); });
    await waitFor(() => expect(landPost).toBeDefined());

    // The re-read begun after it is still on its way: nothing of the old list shows.
    expect(screen.queryByTestId('memory-screen-delete-mem_told')).toBeNull();
    expect(screen.queryByTestId('memory-screen-delete-mem_other')).toBeNull();
    expect(screen.queryByTestId('memory-suggestions')).toBeNull();
    expect(screen.queryByTestId('memory-screen-delete-all')).toBeNull();

    // The read begun after it decides: here the purge never happened.
    await act(async () => { landPost({ items: [item()], suggestions: [], adaptive: null }); });
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-mem_told')).not.toBeNull());
    expect(screen.queryByTestId('memory-screen-delete-mem_other')).toBeNull();
  });
});

/*
 * QA audit de7fcb8, CXA8.4: delete-all erases behaviour, suggestions and the
 * adaptive profile as well as rows, but both memory surfaces offered it only
 * when there were rows. An account with no rows and an open suggestion could
 * not erase what DELETE /memory is there to erase from either one.
 */
describe('delete everything with no memory rows (CXA8.4)', () => {
  const LEARNED = { classification: 'avoidant', effect: { maxPressureLevel: 'low', suggestionStyle: 'supportive' } } as MemoryAdaptive;

  it('the memory screen offers delete-all for an open suggestion alone', async () => {
    listing([], [SUGGESTION]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestions')).not.toBeNull());
    expect(screen.queryByTestId('memory-screen-delete-all')).not.toBeNull();
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
  });

  it('the memory screen offers delete-all for a learned adaptive group alone', async () => {
    listing([], [], LEARNED);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(profileEndpoints.listMemory).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('memory-screen-delete-all')).not.toBeNull());
  });

  it('the Knows card offers delete-all for an open suggestion alone', async () => {
    listing([], [SUGGESTION]);
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-empty')).not.toBeNull());
    expect(screen.queryByTestId('memory-delete-all')).not.toBeNull();
  });

  it('offers nothing to delete when there is nothing at all', async () => {
    listing([], [], { classification: null, effect: null });
    await show(<View><MemorySection /><MemoryScreen onBack={() => {}} /></View>);
    await waitFor(() => expect(screen.queryByTestId('memory-empty')).not.toBeNull());
    expect(screen.queryByTestId('memory-delete-all')).toBeNull();
    expect(screen.queryByTestId('memory-screen-delete-all')).toBeNull();
  });
});

describe('MemorySection while delete-all is on its way (M5B2A-R32-003)', () => {
  const ROWS = () => [item(), item({ id: 'mem_other', content: 'I swim on Mondays' })];
  function controlsOf(prefix = 'memory') {
    return {
      add: screen.queryByTestId(`${prefix}-add`),
      addInput: screen.queryByTestId(`${prefix}-add-input`),
      addSave: screen.queryByTestId(`${prefix}-add-save`),
      edit: screen.queryByTestId(`${prefix}-edit-mem_told`),
      delete: screen.queryByTestId(`${prefix}-delete-mem_other`),
      deleteAll: screen.queryByTestId(`${prefix}-delete-all`),
      editInput: screen.queryByTestId(`${prefix}-edit-input-mem_told`),
    };
  }

  it('offers no add, edit or delete while its own delete-all is pending', async () => {
    listing(ROWS());
    let finish!: (value: unknown) => void;
    jest.spyOn(profileEndpoints, 'deleteAllMemory').mockImplementation(() => new Promise(resolve => { finish = resolve; }) as never);
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-edit-mem_told')).not.toBeNull());
    expect(screen.queryByTestId('memory-add')).not.toBeNull();
    await fireEvent.press(screen.getByTestId('memory-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    expect(controlsOf()).toEqual({ add: null, addInput: null, addSave: null, edit: null, delete: null, deleteAll: null, editInput: null });
    expect(screen.queryByTestId('memory-item-mem_told')).toBeNull();
    listing([]);
    await act(async () => { finish({ success: true, deleted: 2 }); });
  });

  it('closes an open add form and an open edit when delete-all is pressed on the memory screen', async () => {
    listing(ROWS());
    let finish!: (value: unknown) => void;
    jest.spyOn(profileEndpoints, 'deleteAllMemory').mockImplementation(() => new Promise(resolve => { finish = resolve; }) as never);
    await show(<View><MemorySection /><MemoryScreen onBack={() => {}} /></View>);
    await waitFor(() => expect(screen.queryByTestId('memory-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-add'));
    await fireEvent.changeText(screen.getByTestId('memory-add-input'), 'A new fact');
    await fireEvent.press(screen.getByTestId('memory-edit-mem_told'));
    expect(screen.queryByTestId('memory-add-save')).not.toBeNull();
    expect(screen.queryByTestId('memory-edit-input-mem_told')).not.toBeNull();

    await fireEvent.press(screen.getByTestId('memory-screen-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-screen-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    expect(controlsOf()).toEqual({ add: null, addInput: null, addSave: null, edit: null, delete: null, deleteAll: null, editInput: null });

    listing([]);
    await act(async () => { finish({ success: true, deleted: 2 }); });
  });

  it('shows its controls again once a refused delete-all erased nothing', async () => {
    listing(ROWS());
    let refuse!: (error: Error) => void;
    jest.spyOn(profileEndpoints, 'deleteAllMemory').mockImplementation(() => new Promise((_resolve, reject) => { refuse = reject; }) as never);
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-delete-all'));
    await fireEvent.press(screen.getByTestId('memory-delete-all-confirm'));
    await waitFor(() => expect(profileEndpoints.deleteAllMemory).toHaveBeenCalled());
    expect(screen.queryByTestId('memory-add')).toBeNull();
    await act(async () => { refuse(new ForbiddenError('no')); });
    await waitFor(() => expect(screen.queryByTestId('memory-edit-mem_told')).not.toBeNull());
    expect(screen.queryByTestId('memory-add')).not.toBeNull();
    expect(screen.queryByTestId('memory-delete-all')).not.toBeNull();
  });
});

describe('suggestions (#202)', () => {
  it('offers one as not saved, with what it was read from, and never the share as a number', async () => {
    listing([item()], [SUGGESTION]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestions')).not.toBeNull());

    expect(screen.getByTestId('memory-suggestions-lede').props.children).toBe(en.memorySuggestionsLede);
    const sentence = screen.getByTestId('memory-suggestion-R1_focus_window:14:00-17:00').props.children as string;
    expect(sentence).toContain('14:00');
    expect(sentence).toContain('17:00');
    const evidence = screen.getByTestId('memory-suggestion-evidence-R1_focus_window:14:00-17:00').props.children as string;
    expect(evidence).toContain('28');
    expect(evidence).toContain('10');
    expect(evidence).toContain('7');
    // Anywhere on the screen, not only as a whole text node: a share tucked
    // onto the end of a sentence is still a score printed about a person.
    expect(screen.queryByText(/0\.7|70\s*%/)).toBeNull();
    expect(`${sentence} ${evidence}`).not.toMatch(/0\.7|70\s*%/);
  });

  it('shows no suggestions card when there is nothing to suggest', async () => {
    listing([item()]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-group-told')).not.toBeNull());
    expect(screen.queryByTestId('memory-suggestions')).toBeNull();
  });

  it('shows a suggestion even when nothing is remembered yet', async () => {
    listing([], [SUGGESTION]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestions')).not.toBeNull());
  });

  it('a refused Keep (consent withdrawn elsewhere) re-reads the list so the stale suggestion goes (M5B2A-R30-005)', async () => {
    listing([], [SUGGESTION]);
    jest.spyOn(profileEndpoints, 'keepMemorySuggestion').mockRejectedValue(new ForbiddenError('consent', 'personalization_consent_required') as never);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestion-keep-R1_focus_window:14:00-17:00')).not.toBeNull());
    const reads = (profileEndpoints.listMemory as jest.Mock).mock.calls.length;
    listing([], []);
    await fireEvent.press(screen.getByTestId('memory-suggestion-keep-R1_focus_window:14:00-17:00'));
    await waitFor(() => expect((profileEndpoints.listMemory as jest.Mock).mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.queryByTestId('memory-suggestions')).toBeNull());
  });

  it('Keep sends the suggestion back with the language the sentence is stored in', async () => {
    listing([], [SUGGESTION]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestion-keep-R1_focus_window:14:00-17:00')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-suggestion-keep-R1_focus_window:14:00-17:00'));

    await waitFor(() => expect(profileEndpoints.keepMemorySuggestion).toHaveBeenCalled());
    const [sent, language] = (profileEndpoints.keepMemorySuggestion as jest.Mock).mock.calls[0] as [MemorySuggestion, string];
    expect(sent.fingerprint).toBe(SUGGESTION.fingerprint);
    expect(['en', 'ar', 'he']).toContain(language);
    expect(profileEndpoints.dismissMemorySuggestion).not.toHaveBeenCalled();
  });

  it('Keep stores the sentence in the language the app is in, not English', async () => {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'ar');
    try {
      listing([], [SUGGESTION]);
      await show(<MemoryScreen onBack={() => {}} />);
      await waitFor(() => expect(screen.queryByTestId('memory-suggestion-keep-R1_focus_window:14:00-17:00')).not.toBeNull());
      await fireEvent.press(screen.getByTestId('memory-suggestion-keep-R1_focus_window:14:00-17:00'));

      await waitFor(() => expect(profileEndpoints.keepMemorySuggestion).toHaveBeenCalled());
      const [, language] = (profileEndpoints.keepMemorySuggestion as jest.Mock).mock.calls[0] as [MemorySuggestion, string];
      expect(language).toBe('ar');
    } finally {
      await AsyncStorage.removeItem(LANGUAGE_STORAGE_KEY);
    }
  });

  it('"Not right" dismisses, and keeps nothing', async () => {
    listing([], [SUGGESTION]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestion-dismiss-R1_focus_window:14:00-17:00')).not.toBeNull());

    await fireEvent.press(screen.getByTestId('memory-suggestion-dismiss-R1_focus_window:14:00-17:00'));

    await waitFor(() => expect(profileEndpoints.dismissMemorySuggestion).toHaveBeenCalled());
    expect(profileEndpoints.keepMemorySuggestion).not.toHaveBeenCalled();
  });

  it('a kept pattern says, under Why?, that the plan uses it and that deleting it stops that', async () => {
    listing([NOTICED]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_noticed')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-why-mem_noticed'));

    expect(screen.getByTestId('memory-evidence-mem_noticed-plan').props.children).toContain(en.memoryWhyPlanUse);
    const pattern = screen.getByTestId('memory-evidence-mem_noticed-pattern').props.children as string;
    expect(pattern).toContain('09:00');
    expect(screen.getByTestId('memory-evidence-mem_noticed-origin').props.children).toContain(en.memoryOriginRule);
  });

  it('words R2 as a duration, sends its own ruleId back, and still shows no share', async () => {
    listing([], [DEFER_SUGGESTION]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestion-R2_defer_default:60m')).not.toBeNull());

    // "1 hour", not "60": the server sends minutes and the phone owns the words.
    const sentence = screen.getByTestId('memory-suggestion-R2_defer_default:60m').props.children as string;
    expect(sentence).toContain(en.memoryDurationHour);
    expect(sentence).not.toContain('60');
    expect(sentence).not.toMatch(/\{|\}/);
    const evidence = screen.getByTestId('memory-suggestion-evidence-R2_defer_default:60m').props.children as string;
    expect(evidence).toContain('6');
    expect(evidence).toContain('4');
    expect(`${sentence} ${evidence}`).not.toMatch(/0\.67|67\s*%/);

    await fireEvent.press(screen.getByTestId('memory-suggestion-keep-R2_defer_default:60m'));
    await waitFor(() => expect(profileEndpoints.keepMemorySuggestion).toHaveBeenCalled());
    const [sent] = (profileEndpoints.keepMemorySuggestion as jest.Mock).mock.calls[0] as [MemorySuggestion, string];
    // The route is keyed on the ruleId, so R2 keeping under R1's id would be a 409.
    expect(sent.ruleId).toBe('R2_defer_default');
    expect(sent.fingerprint).toBe('R2_defer_default:60m');
  });

  it('a kept R2 pattern says what it was read from, and that the plan does not use it', async () => {
    listing([DEFER_NOTICED]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_defer')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-why-mem_defer'));

    const pattern = screen.getByTestId('memory-evidence-mem_defer-pattern').props.children as string;
    expect(pattern).toContain(en.memoryDurationHour);
    expect(pattern).not.toMatch(/\{|\}/);
    // R1's window shapes the next plan and says so; nothing reads a kept
    // defer duration, and the line has to say that rather than borrow R1's.
    const plan = screen.getByTestId('memory-evidence-mem_defer-plan').props.children as string;
    expect(plan).toContain(en.memoryWhyDeferNoPlanUse);
    expect(plan).not.toContain(en.memoryWhyPlanUse);
  });

  it('words R3 as a time, sends its own ruleId back, and still shows no share', async () => {
    listing([], [PLAN_TIME_SUGGESTION]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-suggestion-R3_plan_time:08:00')).not.toBeNull());

    const sentence = screen.getByTestId('memory-suggestion-R3_plan_time:08:00').props.children as string;
    expect(sentence).toContain('08:00');
    expect(sentence).not.toMatch(/\{|\}/);
    const evidence = screen.getByTestId('memory-suggestion-evidence-R3_plan_time:08:00').props.children as string;
    expect(evidence).toContain('7');
    expect(evidence).toContain('5');
    expect(`${sentence} ${evidence}`).not.toMatch(/0\.71|71\s*%/);

    await fireEvent.press(screen.getByTestId('memory-suggestion-keep-R3_plan_time:08:00'));
    await waitFor(() => expect(profileEndpoints.keepMemorySuggestion).toHaveBeenCalled());
    const [sent] = (profileEndpoints.keepMemorySuggestion as jest.Mock).mock.calls[0] as [MemorySuggestion, string];
    // The route is keyed on the ruleId, so R3 keeping under R1's id would be a 409.
    expect(sent.ruleId).toBe('R3_plan_time');
    expect(sent.fingerprint).toBe('R3_plan_time:08:00');
  });

  it('a kept R3 pattern says what it was read from, and that the plan does not use it', async () => {
    listing([PLAN_TIME_NOTICED]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_plan_time')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-why-mem_plan_time'));

    const pattern = screen.getByTestId('memory-evidence-mem_plan_time-pattern').props.children as string;
    expect(pattern).toContain('08:00');
    expect(pattern).not.toMatch(/\{|\}/);
    // Nothing reads a kept plan time yet, the same answer R2's duration gets.
    const plan = screen.getByTestId('memory-evidence-mem_plan_time-plan').props.children as string;
    expect(plan).toContain(en.memoryWhyDeferNoPlanUse);
    expect(plan).not.toContain(en.memoryWhyPlanUse);
  });

  it('a fact the user typed says nothing about the plan', async () => {
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-why-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-why-mem_told'));
    // The panel has to be open for its missing plan line to mean anything:
    // without this, the assertion below held whether or not the press landed.
    expect(screen.queryByTestId('memory-evidence-mem_told-origin')).not.toBeNull();
    expect(screen.queryByTestId('memory-evidence-mem_told-plan')).toBeNull();
  });
});

describe('how reminders adapt (#202)', () => {
  const AVOIDANT: MemoryAdaptive = {
    classification: 'avoidant',
    effect: { maxPressureLevel: 'low', suggestionStyle: 'supportive' },
  };

  it('shows the group the server read and what it may change, with nothing to press', async () => {
    listing([item()], [], AVOIDANT);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-adaptive')).not.toBeNull());

    expect(screen.getByTestId('memory-adaptive-classification').props.children).toBe(en.memoryAdaptiveClassAvoidant);
    expect(screen.getByTestId('memory-adaptive-effect').props.children).toBe(en.memoryAdaptiveEffect);
    // Read-only: the group is set from behaviour, so there is no control to offer.
    expect(screen.queryByTestId('memory-adaptive-edit')).toBeNull();
  });

  it('says there is nothing to read a group from yet, instead of showing a default label', async () => {
    listing([item()], [], { classification: null, effect: null });
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-adaptive')).not.toBeNull());

    expect(screen.getByTestId('memory-adaptive-unset').props.children).toBe(en.memoryAdaptiveUnset);
    expect(screen.queryByTestId('memory-adaptive-classification')).toBeNull();
    // The guarantee is about what a group may change; it is true with no group too.
    expect(screen.getByTestId('memory-adaptive-effect').props.children).toBe(en.memoryAdaptiveEffect);
  });

  it('renders no section for a server that does not send the field', async () => {
    listing([item()]);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-group-told')).not.toBeNull());
    expect(screen.queryByTestId('memory-adaptive')).toBeNull();
  });
});

/*
 * CA8.2 / CXA8.2: a failed save keeps what the person typed. The add field
 * and the edit fields used to close and clear the moment Save was pressed,
 * before the server answered, and the Knows card never said a write failed.
 */
describe('a failed save keeps the typed text (CA8.2)', () => {
  const TYPED = 'My sister lives in Haifa and I visit every month';

  it('MemorySection: a failed add keeps the field open with the text, and says it failed', async () => {
    jest.spyOn(profileEndpoints, 'createMemory').mockRejectedValue(new NetworkError('offline') as never);
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-add')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-add'));
    await fireEvent.changeText(screen.getByTestId('memory-add-input'), TYPED);
    await fireEvent.press(screen.getByTestId('memory-add-save'));

    await waitFor(() => expect(screen.queryByTestId('memory-error')).not.toBeNull());
    expect(screen.getByTestId('memory-error').props.children).toBe(en.errorsNetwork);
    expect(screen.getByTestId('memory-add-input').props.value).toBe(TYPED);
  });

  it('MemorySection: a successful add still closes and clears the field', async () => {
    jest.spyOn(profileEndpoints, 'createMemory').mockResolvedValue({ success: true, memory: item({ id: 'mem_new', content: TYPED }) } as never);
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-add')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-add'));
    await fireEvent.changeText(screen.getByTestId('memory-add-input'), TYPED);
    await fireEvent.press(screen.getByTestId('memory-add-save'));
    await waitFor(() => expect(screen.queryByTestId('memory-add-input')).toBeNull());
    expect(screen.queryByTestId('memory-error')).toBeNull();
  });

  it('MemorySection: a failed edit keeps the edit open with the text, and says it failed', async () => {
    jest.spyOn(profileEndpoints, 'patchMemory').mockRejectedValue(new NetworkError('offline') as never);
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-edit-mem_told'));
    await fireEvent.changeText(screen.getByTestId('memory-edit-input-mem_told'), TYPED);
    await fireEvent.press(screen.getByTestId('memory-save-mem_told'));

    await waitFor(() => expect(screen.queryByTestId('memory-error')).not.toBeNull());
    expect(screen.getByTestId('memory-edit-input-mem_told').props.value).toBe(TYPED);
  });

  it('MemorySection: an edit refused because the row changed elsewhere keeps the text to save again', async () => {
    jest.spyOn(profileEndpoints, 'patchMemory').mockImplementation(async () => {
      // Another device replaced the row: the re-read has it under a new id.
      listing([item({ id: 'mem_elsewhere', content: 'My sister lives in Akka' })]);
      throw new NotFoundError('memory_not_found');
    });
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-edit-mem_told'));
    await fireEvent.changeText(screen.getByTestId('memory-edit-input-mem_told'), TYPED);
    await fireEvent.press(screen.getByTestId('memory-save-mem_told'));

    await waitFor(() => expect(screen.queryByTestId('memory-item-mem_elsewhere')).not.toBeNull());
    expect(screen.queryByTestId('memory-error')).not.toBeNull();
    // Nothing the person wrote is gone: it waits to be saved again.
    expect(screen.getByTestId('memory-kept-input').props.value).toBe(TYPED);
  });

  it('MemoryScreen: a failed edit keeps the edit open with the text, and says it failed', async () => {
    jest.spyOn(profileEndpoints, 'patchMemory').mockRejectedValue(new NetworkError('offline') as never);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-edit-mem_told'));
    await fireEvent.changeText(screen.getByTestId('memory-screen-edit-input-mem_told'), TYPED);
    await fireEvent.press(screen.getByTestId('memory-screen-save-mem_told'));

    await waitFor(() => expect(screen.queryByTestId('memory-screen-error')).not.toBeNull());
    expect(screen.getByTestId('memory-screen-edit-input-mem_told').props.value).toBe(TYPED);
  });

  it('MemoryScreen: an edit refused because the row changed elsewhere keeps the text to save again', async () => {
    jest.spyOn(profileEndpoints, 'patchMemory').mockImplementation(async () => {
      listing([item({ id: 'mem_elsewhere', content: 'I cook on Thursdays' })]);
      throw new NotFoundError('memory_not_found');
    });
    const create = jest.spyOn(profileEndpoints, 'createMemory').mockResolvedValue({ success: true, memory: item({ id: 'mem_new', content: TYPED }) } as never);
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-edit-mem_told'));
    await fireEvent.changeText(screen.getByTestId('memory-screen-edit-input-mem_told'), TYPED);
    await fireEvent.press(screen.getByTestId('memory-screen-save-mem_told'));

    await waitFor(() => expect(screen.queryByTestId('memory-screen-item-mem_elsewhere')).not.toBeNull());
    expect(screen.getByTestId('memory-screen-kept-input').props.value).toBe(TYPED);
    await fireEvent.press(screen.getByTestId('memory-screen-kept-save'));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ content: TYPED }), { asUid: 'memory-user' }));
  });
});

describe('kept words never overwrite or cut what is typed (review of CA8.2)', () => {
  it('MemorySection: a refused edit does not overwrite a new fact being typed in the add field', async () => {
    jest.spyOn(profileEndpoints, 'patchMemory').mockImplementation(async () => {
      listing([item({ id: 'mem_elsewhere', content: 'I cook on Thursdays' })]);
      throw new NotFoundError('memory_not_found');
    });
    await show(<MemorySection />);
    await waitFor(() => expect(screen.queryByTestId('memory-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-add'));
    await fireEvent.changeText(screen.getByTestId('memory-add-input'), 'A new fact in progress');
    await fireEvent.press(screen.getByTestId('memory-edit-mem_told'));
    await fireEvent.changeText(screen.getByTestId('memory-edit-input-mem_told'), 'I cook on Saturdays');
    await fireEvent.press(screen.getByTestId('memory-save-mem_told'));

    await waitFor(() => expect(screen.queryByTestId('memory-item-mem_elsewhere')).not.toBeNull());
    expect(screen.getByTestId('memory-add-input').props.value).toBe('A new fact in progress');
    // The edit's words are kept too, beside it, said as changed elsewhere.
    expect(screen.getByTestId('memory-kept-input').props.value).toBe('I cook on Saturdays');
    expect(screen.getByTestId('memory-kept-note').props.children).toBe(en.memoryEditKept);
  });

  it('MemoryScreen: kept words longer than a memory may be are not cut; Save waits and says why', async () => {
    jest.spyOn(profileEndpoints, 'patchMemory').mockImplementation(async () => {
      listing([item({ id: 'mem_elsewhere', content: 'I cook on Thursdays' })]);
      throw new NotFoundError('memory_not_found');
    });
    const create = jest.spyOn(profileEndpoints, 'createMemory');
    await show(<MemoryScreen onBack={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('memory-screen-edit-mem_told')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('memory-screen-edit-mem_told'));
    await fireEvent.changeText(screen.getByTestId('memory-screen-edit-input-mem_told'), 'short');
    await fireEvent.press(screen.getByTestId('memory-screen-save-mem_told'));
    await waitFor(() => expect(screen.queryByTestId('memory-screen-kept-input')).not.toBeNull());

    const long = 'z'.repeat(230);
    await fireEvent.changeText(screen.getByTestId('memory-screen-kept-input'), long);
    expect(screen.getByTestId('memory-screen-kept-input').props.maxLength).toBeUndefined();
    expect(screen.getByTestId('memory-screen-kept-input').props.value).toBe(long);
    expect(screen.getByTestId('memory-screen-kept-too-long').props.children).toBe(en.memoryTooLong);
    await fireEvent.press(screen.getByTestId('memory-screen-kept-save'));
    expect(create).not.toHaveBeenCalled();
  });
});
