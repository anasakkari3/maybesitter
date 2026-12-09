import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Text } from 'react-native';
import { AppProvider, useApp } from '../../../state/AppContext';
import { setPurchaseStoreForTests } from '../../../purchases/purchases';
import { createFakeStore } from '../../../purchases/fakeStore';
import { strings, type Lang } from '../../../i18n/strings';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { GoalExecutionScreen } from '../GoalExecutionScreen';
import { FeatureUnavailableError } from '../../../api/errors';

const mockGenerate = jest.fn<any>();
const mockConfirm = jest.fn<any>();
const mockRegenerate = jest.fn<any>();
const mockUnlink = jest.fn<any>();
const mockRefetch = jest.fn<any>();
const mockUseGoalExecution = jest.fn<any>();
let mockGenerateError: unknown = null;
let mockPlanView: any;
let mockUpcoming: any;
let mockFeatures: any;

const graph = (generation = 1, nodes: any[] = []) => ({
  version: 'v1', schema: 'goal-graph-v1', graphId: `graph-${generation}`, goalMemoryId: 'goal-1', scopeId: 'user-1',
  language: 'en', nodes, edges: [], generatedAt: '2026-09-23T09:00:00.000Z', generation,
  provenance: { decompositionProposalId: 'proposal-1', decompositionOutcome: 'decomposed' },
});
const proposal = (id: string, title: string) => ({
  nodeId: id, kind: 'decomposition_step_proposal', status: 'proposed', stepId: id,
  title, sourceSpans: [], inferred: false, statedTiming: null, statedOwner: null,
});
const baseProgress = {
  scopeId: 'user-1', goalMemoryId: 'goal-1', confirmedCount: 0, completedCount: 0, nodes: [],
  derivedAt: '2026-09-23T09:00:00.000Z', period: { fromLocalDate: '2026-09-21', toLocalDate: '2026-09-27' },
};

let execution: any;
let mockHabits: any[];
let mockCommitment: any;

// M5a's panel parts read through TanStack Query; this suite renders the panel
// without a client, on a server whose M5a capability is off (today's panel).
jest.mock('../../m5a/capabilities', () => ({ useM5aCapabilities: () => null, useFreshM5aCapability: () => async () => false, M5A_NOT_NOW: () => new Error('not now') }));
// M5b-2a: the learned card reads the M5b capability; this panel renders without a QueryClient here.
jest.mock('../../m5b/capabilities', () => ({ useM5bOn: () => null, useFreshM5bOn: () => async () => null }));
// M5b-2b-1: the suggestion basis machinery reads the M5b capability and the
// memory list through the query layer, which these tests render without; it
// stands in here as M5b known off, where the holder behaves exactly as before.
jest.mock('../../m5b/suggestionBasis', () => {
  // Stable identities, as the real hooks keep: a holder's reads depend on them.
  const stamping = {
    stamp: () => ({ startedAt: 0, now: false, lastKnown: false }),
    classify: (envelope: { basisMode?: string }) => ({ mode: envelope.basisMode ?? null, capAtFetch: false, offAtFetch: true, startedAt: 0 }),
  };
  const signals = { capNow: false, freshItems: null, listSettled: false, basisHidden: () => false, absorbRevision: () => undefined };
  return {
    useBasisStamp: () => stamping,
    useSuggestionBasisSignals: () => signals,
    basisClassVisible: (cls: unknown) => cls !== null,
  };
});
jest.mock('../../m5a/emailScan', () => ({
  useEmailScanOverview: () => ({ data: undefined, refetch: async () => undefined }),
  EmailScanEntry: () => null,
  EmailScanStatus: () => null,
  WaitLine: () => null,
}));
jest.mock('../../m5a/AddedCard', () => ({ AddedCard: () => null }));
jest.mock('../../settings/featureSettings', () => ({ useFeatures: () => mockFeatures }));

jest.mock('../../../api/queries', () => ({
  useConsents: () => ({ data: { recommendations: { state: 'granted' } } }),
  useIntelligenceDecided: () => () => undefined,
  useMemory: () => ({
    data: { items: [{ id: 'goal-1', kind: 'goal', content: 'Launch the pilot' }] },
    isPending: false, error: null, refetch: jest.fn(),
  }),
  useCreateMemory: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  usePatchMemory: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useDeleteMemory: () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false, error: null }),
  useCommitmentsById: () => [],
  useGoalExecution: (...args: unknown[]) => mockUseGoalExecution(...args),
  useGenerateGoalExecution: () => ({ mutate: mockGenerate, isPending: false, error: mockGenerateError }),
  useRegenerateGoalExecution: () => ({ mutate: mockRegenerate, isPending: false, error: null }),
  useConfirmGoalSelections: () => ({ mutate: mockConfirm, isPending: false, error: null }),
  useUnlinkGoalNode: () => ({ mutate: mockUnlink, isPending: false, error: null }),
  useHabits: () => ({ data: mockHabits, isPending: false, error: null, refetch: jest.fn() }),
  useCommitment: (id: string | null) => ({ data: id ? mockCommitment : undefined, isPending: false, error: null, refetch: jest.fn() }),
  useGoalPlan: () => mockPlanView,
  useUpcomingPlans: () => mockUpcoming,
  useUid: () => 'user-1',
  useInvalidateAfterPlanConfirm: () => () => undefined,
}));

const mockGeneratePlan = jest.fn<any>();
jest.mock('../../../api/endpoints/goalPlan', () => ({
  generateGoalPlan: (...args: unknown[]) => mockGeneratePlan(...args),
}));

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const wrap = (child: React.ReactNode) => <SafeAreaProvider initialMetrics={metrics}><AppProvider>{child}</AppProvider></SafeAreaProvider>;

async function openGoal(lang: Lang = 'en') {
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  const view = await render(wrap(<GoalExecutionScreen />));
  await waitFor(() => expect(screen.queryByText(strings[lang].xGoals)).not.toBeNull());
  await fireEvent.press(screen.getByTestId('goal-open-goal-1'));
  await waitFor(() => expect(screen.queryByTestId('goal-back-list')).not.toBeNull());
  return view;
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockGenerateError = null;
  mockPlanView = { data: { success: true, draft: null, confirmed: null, linkedWork: [] }, isSuccess: true, error: null, refetch: jest.fn() };
  mockUpcoming = { isPending: false, error: null, data: [] };
  mockFeatures = { status: 'success', data: { success: true, mode: 'off', features: [] } };
  mockHabits = [];
  mockCommitment = undefined;
  execution = { data: { success: true, graph: graph(1, [proposal('g1.step.s1', 'Draft invitation')]), progress: baseProgress }, isPending: false, isFetching: false, error: null, refetch: mockRefetch };
  mockUseGoalExecution.mockImplementation(() => execution);
  mockGenerate.mockImplementation((_input: unknown, options: any) => options.onSuccess(graph(1, [proposal('g1.step.s1', 'Draft invitation'), proposal('g1.step.s2', 'Invite participants')])));
  mockRegenerate.mockImplementation((_input: unknown, options: any) => options.onSuccess(graph(2, [proposal('g2.step.s2', 'Invite participants again')])));
  mockUnlink.mockImplementation((_input: unknown, options: any) => options.onSuccess({ success: true }));
});
afterEach(cleanup);

it('renders canonical linked titles and never invents habit counts when the period is null', async () => {
  mockCommitment = { title: 'Call the venue', status: 'active' };
  mockHabits = [{ habitId: 'habit-1', title: 'Practice the talk', status: 'active' }];
  execution = {
    data: {
      success: true,
      graph: graph(1, [
        { nodeId: 'g1.step.s1', kind: 'linked_commitment', status: 'confirmed', commitmentId: 'commitment-1' },
        { nodeId: 'g1.step.s2', kind: 'linked_habit', status: 'confirmed', habitId: 'habit-1' },
      ]),
      progress: { ...baseProgress, confirmedCount: 2, period: null, nodes: [] },
    },
    isPending: false, isFetching: false, error: null, refetch: mockRefetch,
  };
  await openGoal();

  expect(screen.getByText(/Call the venue/)).toBeTruthy();
  expect(screen.getByText(/Practice the talk/)).toBeTruthy();
  expect(screen.getAllByText(strings.en.xGoalProgressUnscoped).length).toBeGreaterThan(0);
  expect(JSON.stringify(screen.toJSON())).not.toContain('0 of 3 occurrences');
  expect(JSON.stringify(screen.toJSON())).not.toContain('commitment-1');
  expect(JSON.stringify(screen.toJSON())).not.toContain('habit-1');
});

it('refreshes progress and unlinks without deletion copy', async () => {
  mockCommitment = { title: 'Call the venue', status: 'active' };
  execution = {
    data: {
      success: true,
      graph: graph(1, [{ nodeId: 'g1.step.s1', kind: 'linked_commitment', status: 'confirmed', commitmentId: 'commitment-1' }]),
      progress: { ...baseProgress, confirmedCount: 1, nodes: [{ nodeKey: 'step.s1', entityKind: 'commitment', entityId: 'commitment-1', status: 'active', completed: false }] },
    },
    isPending: false, isFetching: false, error: null, refetch: mockRefetch,
  };
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-refresh'));
  expect(mockRefetch).toHaveBeenCalled();
  expect(screen.getAllByText(/Call the venue/).length).toBeGreaterThan(0);

  await fireEvent.press(screen.getByText(strings.en.xGoalUnlink));
  expect(screen.getByText(strings.en.xGoalUnlinkKeep)).toBeTruthy();
  await fireEvent.press(screen.getByTestId('goal-unlink-confirm-g1.step.s1'));
  expect(mockUnlink).toHaveBeenCalledWith('g1.step.s1', expect.any(Object));
  expect(screen.getByTestId('goal-notice-unlinked')).toBeTruthy();
});

it('opens the one plan path instead of the old card-by-card review (M3a)', async () => {
  mockGeneratePlan.mockResolvedValue({
    planId: 'plan-1', goalId: 'goal-1', revision: 1, status: 'draft', horizon: 'days', removedSteps: [],
    steps: [{ stepId: 's1', order: 1, phase: { unit: 'day', index: 1 }, title: 'List the venues', kind: 'commitment', durationMinutes: 30, buildsOn: null, expectedOutcome: null }],
  });
  await openGoal();
  expect(screen.queryByTestId('goal-generate')).toBeNull();
  // With the plan path on, its entry is the one way to steps: no second review.
  expect(screen.queryByTestId('goal-proposal-g1.step.s1')).toBeNull();
  // Inside act, as the gate's `press` does: the generate answer lands in a
  // promise chain, and under a loaded suite an update outside act is late.
  await act(async () => { await fireEvent.press(screen.getByTestId('goal-plan-open')); });
  await waitFor(() => expect(screen.queryByTestId('plan-step-s1')).not.toBeNull(), { timeout: 5_000 });
  expect(mockGeneratePlan).toHaveBeenCalledWith('goal-1', expect.any(String), undefined);
  expect(mockGenerate).not.toHaveBeenCalled();
});

/**
 * CXA7.1: with the plan path (M3a) off — it is pinned off outside staging —
 * a new goal still shows the steps its execution graph proposes, and the
 * person picks and confirms them through execution/confirm.
 */
describe('with the plan path off', () => {
  beforeEach(() => {
    mockPlanView = { data: undefined, isSuccess: false, isPending: false, error: new FeatureUnavailableError('not found'), refetch: jest.fn() };
    mockUpcoming = { isPending: false, error: new FeatureUnavailableError('not found'), data: undefined };
    execution = {
      data: { success: true, graph: graph(1, [proposal('g1.step.s1', 'Draft invitation'), proposal('g1.step.s2', 'Invite participants')]), progress: baseProgress },
      isPending: false, isFetching: false, error: null, refetch: mockRefetch,
    };
  });

  it("shows a new goal's proposed steps on open, with no model call", async () => {
    await openGoal();
    expect(screen.getByTestId('goal-proposal-g1.step.s1')).toHaveTextContent(/Draft invitation/);
    expect(screen.getByTestId('goal-proposal-g1.step.s2')).toHaveTextContent(/Invite participants/);
    expect(screen.getByText(strings.en.xGoalProposalNotSaved)).toBeTruthy();
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(mockRegenerate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('goal-plan-open')).toBeNull();
  });

  it('confirms only the steps the person picked, at the generation they saw', async () => {
    mockConfirm.mockImplementation((_input: unknown, options: any) => options.onSuccess({
      success: true, graph: graph(1, [{ nodeId: 'g1.step.s1', kind: 'linked_commitment', status: 'confirmed', commitmentId: 'c-1' }]),
      created: [{}], replayed: [], refused: [],
    }));
    await openGoal();
    expect(screen.getByTestId('goal-confirm-selected')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('goal-proposal-g1.step.s1'));
    await fireEvent.press(screen.getByTestId('goal-confirm-selected'));
    expect(mockConfirm).toHaveBeenCalledWith({ generation: 1, selections: [{ nodeId: 'g1.step.s1', as: 'commitment' }] }, expect.any(Object));
    expect(screen.getByTestId('goal-notice-saved')).toBeTruthy();
  });

  it('offers no «suggest others» to someone whose goal_plans add-on is not on (it would only 404)', async () => {
    mockFeatures = { status: 'success', data: { success: true, mode: 'enforce', features: [
      { id: 'goal_plans', tier: 'addon', enabled: false, reason: 'not_entitled', userCanDisable: true, usedPercent: null },
    ] } };
    await openGoal();
    expect(screen.getByTestId('goal-proposal-g1.step.s1')).toBeTruthy();
    expect(screen.getByTestId('goal-confirm-selected')).toBeTruthy();
    expect(screen.queryByTestId('goal-review-regenerate')).toBeNull();
  });

  // Payments (2026-12-09): where a store exists, the locked goal plan says why
  // and leads to «الميزات», where the subscription is; where none does
  // (production today), the screen is as it was.
  describe('the goal_plans subscription, where a store exists', () => {
    const locked = { status: 'success', data: { success: true, mode: 'enforce', features: [
      { id: 'goal_plans', tier: 'addon', enabled: false, reason: 'not_entitled', userCanDisable: true, usedPercent: null },
    ] } };
    function ScreenProbe() {
      const { s } = useApp();
      return <Text testID="probe-screen">{s.screen}</Text>;
    }
    afterEach(() => setPurchaseStoreForTests(undefined));

    it('says suggesting other steps needs the subscription, and opens «الميزات»', async () => {
      setPurchaseStoreForTests(createFakeStore());
      mockFeatures = locked;
      await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
      await render(wrap(<><GoalExecutionScreen /><ScreenProbe /></>));
      await waitFor(() => expect(screen.queryByText(strings.en.xGoals)).not.toBeNull());
      await fireEvent.press(screen.getByTestId('goal-open-goal-1'));
      await waitFor(() => expect(screen.queryByTestId('goal-back-list')).not.toBeNull());
      expect(screen.getByTestId('goal-plans-locked')).toHaveTextContent(strings.en.purchaseGoalPlansLocked, { exact: false });
      await fireEvent.press(screen.getByTestId('goal-plans-see-subscription'));
      expect(screen.getByTestId('probe-screen')).toHaveTextContent('featuresSettings');
    });

    it('says nothing about a subscription when the plan is past its daily limit, or the build has no store', async () => {
      setPurchaseStoreForTests(createFakeStore());
      mockFeatures = { status: 'success', data: { success: true, mode: 'enforce', features: [
        { id: 'goal_plans', tier: 'addon', enabled: false, reason: 'daily_cap_reached', userCanDisable: true, usedPercent: 40 },
      ] } };
      await openGoal();
      expect(screen.queryByTestId('goal-plans-locked')).toBeNull();
      await cleanup();
      setPurchaseStoreForTests(null);
      mockFeatures = locked;
      await openGoal();
      expect(screen.queryByTestId('goal-plans-locked')).toBeNull();
      expect(screen.queryByTestId('goal-review-regenerate')).toBeNull();
    });
  });

  it('QA v3 V3-F34-02: past the daily limit «suggest others» stays, so its press answers with the daily-limit words', async () => {
    mockFeatures = { status: 'success', data: { success: true, mode: 'shadow', features: [
      { id: 'goal_plans', tier: 'addon', enabled: false, reason: 'daily_cap_reached', userCanDisable: true, usedPercent: 40 },
    ] } };
    await openGoal();
    expect(screen.getByTestId('goal-review-regenerate')).toBeTruthy();
  });

  it('asks for other steps only when the person presses for them', async () => {
    await openGoal();
    await fireEvent.press(screen.getByTestId('goal-review-regenerate'));
    expect(mockRegenerate).toHaveBeenCalledWith(1, expect.any(Object));
    await waitFor(() => expect(screen.queryByTestId('goal-proposal-g2.step.s2')).not.toBeNull());
  });
});

it('a confirmed plan shows its progress and offers no regeneration (S1)', async () => {
  mockPlanView = { data: { success: true, draft: null, confirmed: { planId: 'plan-1', saved: [], pendingLater: [] }, linkedWork: [] }, isSuccess: true, error: null, refetch: jest.fn() };
  await openGoal();
  expect(screen.getByTestId('goal-plan-progress')).toBeTruthy();
  expect(screen.queryByTestId('goal-plan-open')).toBeNull();
});

it('renders the loading state while server truth is pending', async () => {
  execution = { data: undefined, isPending: true, isFetching: true, error: null, refetch: mockRefetch };
  await openGoal();
  expect(screen.getByTestId('query-loading')).toBeTruthy();
});

it('renders a retryable error from the shared query boundary', async () => {
  execution = { data: undefined, isPending: false, isFetching: false, error: new Error('offline'), refetch: mockRefetch };
  await openGoal();
  await fireEvent.press(screen.getByText(strings.en.errorsRetry));
  expect(mockRefetch).toHaveBeenCalled();
});

describe.each([
  { lang: 'ar' as const, rtl: true },
  { lang: 'he' as const, rtl: true },
  { lang: 'en' as const, rtl: false },
])('$lang localization', ({ lang, rtl }) => {
  it('renders the goal flow in the selected language and direction', async () => {
    await openGoal(lang);
    const heading = screen.getAllByText(strings[lang].xPlanOpen)[0]!;
    expect(heading).toBeTruthy();
    expect([heading.props.style].flat(4)).toEqual(expect.arrayContaining([
      expect.objectContaining({ writingDirection: rtl ? 'rtl' : 'ltr' }),
    ]));
  });
});

it('has no page subtitle and keeps the add-goal explanation behind its arrow (owner audit 2026-10-06)', async () => {
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'ar');
  await render(wrap(<GoalExecutionScreen />));
  await waitFor(() => expect(screen.queryByText(strings.ar.xGoals)).not.toBeNull());
  // The struck subtitle «أهدافك، من الاقتراح لخطوات بتأكدها بنفسك.» is gone.
  expect(screen.queryByText('أهدافك، من الاقتراح لخطوات بتأكدها بنفسك.')).toBeNull();
  expect(screen.queryByText(strings.ar.xAddGoalBody)).toBeNull();
  await fireEvent.press(screen.getByTestId('goal-add-why'));
  expect(screen.getByTestId('goal-add-why-body')).toHaveTextContent(strings.ar.xAddGoalBody);
});

// QA v3 V3-F22-13: «Saved goal» in the singular above two or three goals, and
// «Goal execution» as the page's name.
it('names the list of saved goals in the plural and the page in plain words', () => {
  expect(strings.en.xGoalSaved).toBe('Saved goals');
  expect(strings.ar.xGoalSaved).toBe('أهدافك المحفوظة');
  expect(strings.he.xGoalSaved).toBe('מטרות שמורות');
  expect(strings.en.xGoals).toBe('Goals');
  expect(strings.he.xGoals).toBe('מטרות');
});
