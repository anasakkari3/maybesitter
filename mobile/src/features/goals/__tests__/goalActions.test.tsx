/**
 * QA v3 V3-F22-11 and V3-F22-12: a goal's own page can be edited and stopped,
 * and stopping it asks once. The confirmation names what goes with the goal
 * (its open steps and its habits; finished steps stay), offers to keep the
 * habits, and the delete then waits behind the app's standard undo toast.
 */
import React from 'react';
import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import { AppProvider } from '../../../state/AppContext';
import { strings } from '../../../i18n/strings';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { flushPendingCommits } from '../../../state/undoWindow';
import { ToastHost } from '../../../ui/toast';
import { GoalExecutionScreen } from '../GoalExecutionScreen';
import { forgetHiddenGoals } from '../goalDelete';

const en = strings.en;
const mockPatch = jest.fn<any>();
const mockDelete = jest.fn<any>();
let mockLinked: any[];
let mockCommitments: Record<string, { id: string; title: string; status: string }>;
let mockHabits: any[];
let mockCommitmentsPending: boolean;
let mockHabitsError: Error | null;
const mockHabitsRefetch = jest.fn<any>();
let mockMissing: Set<string>;
const mockMissingRefetch = jest.fn<any>();
// The app's own error class, the one `apiRequest` throws for a 404.
const { NotFoundError: MockNotFound } = jest.requireActual<typeof import('../../../api/errors')>('../../../api/errors');

const graph = () => ({
  version: 'v1', schema: 'goal-graph-v1', graphId: 'graph-1', goalMemoryId: 'goal-1', scopeId: 'user-1',
  language: 'en', nodes: mockLinked, edges: [], generatedAt: '2026-09-23T09:00:00.000Z', generation: 1,
  provenance: { decompositionProposalId: 'proposal-1', decompositionOutcome: 'decomposed' },
});
const progress = {
  scopeId: 'user-1', goalMemoryId: 'goal-1', confirmedCount: 0, completedCount: 0, nodes: [],
  derivedAt: '2026-09-23T09:00:00.000Z', period: { fromLocalDate: '2026-09-21', toLocalDate: '2026-09-27' },
};

jest.mock('../../m5a/capabilities', () => ({ useM5aCapabilities: () => null, useFreshM5aCapability: () => async () => false, M5A_NOT_NOW: () => new Error('not now') }));
jest.mock('../../m5b/capabilities', () => ({ useM5bOn: () => null, useFreshM5bOn: () => async () => null }));
jest.mock('../../m5b/suggestionBasis', () => {
  const stamping = {
    stamp: () => ({ startedAt: 0, now: false, lastKnown: false }),
    classify: (envelope: { basisMode?: string }) => ({ mode: envelope.basisMode ?? null, capAtFetch: false, offAtFetch: true, startedAt: 0 }),
  };
  const signals = { capNow: false, freshItems: null, listSettled: false, basisHidden: () => false, absorbRevision: () => undefined };
  return { useBasisStamp: () => stamping, useSuggestionBasisSignals: () => signals, basisClassVisible: (cls: unknown) => cls !== null };
});
jest.mock('../../m5a/emailScan', () => ({
  useEmailScanOverview: () => ({ data: undefined, refetch: async () => undefined }),
  EmailScanEntry: () => null,
  EmailScanStatus: () => null,
  WaitLine: () => null,
}));
jest.mock('../../m5a/AddedCard', () => ({ AddedCard: () => null }));

jest.mock('../../../api/queries', () => ({
  useConsents: () => ({ data: { recommendations: { state: 'granted' } } }),
  useIntelligenceDecided: () => () => undefined,
  useMemory: () => ({ data: { items: [{ id: 'goal-1', kind: 'goal', content: 'Launch the pilot' }] }, isPending: false, error: null, refetch: jest.fn() }),
  useCreateMemory: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  usePatchMemory: () => ({ mutate: mockPatch, isPending: false, error: null }),
  useDeleteMemory: () => ({ mutate: jest.fn(), mutateAsync: mockDelete, isPending: false, error: null }),
  useGoalExecution: () => ({ data: { success: true, graph: graph(), progress }, isPending: false, isFetching: false, error: null, refetch: jest.fn() }),
  useGenerateGoalExecution: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useRegenerateGoalExecution: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useConfirmGoalSelections: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useUnlinkGoalNode: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useHabits: () => (mockHabitsError
    ? { data: undefined, isPending: false, isError: true, error: mockHabitsError, refetch: mockHabitsRefetch }
    : { data: mockHabits, isPending: false, isError: false, error: null, refetch: mockHabitsRefetch }),
  useCommitment: (id: string | null) => ({ data: id ? mockCommitments[id] : undefined, isPending: false, error: null, refetch: jest.fn() }),
  useCommitmentsById: (ids: readonly string[]) => ids.map(id => (mockCommitmentsPending
    ? { data: undefined, isPending: true, isError: false, error: null, refetch: jest.fn() }
    // A step deleted since it was linked: the query's settled 404, as TanStack holds it.
    : mockMissing.has(id) ? { data: undefined, isPending: false, isError: true, error: new MockNotFound('commitment not found'), refetch: mockMissingRefetch }
      : { data: mockCommitments[id], isPending: false, isError: false, error: null, refetch: jest.fn() })),
  useGoalPlan: () => ({ data: { success: true, draft: null, confirmed: null, linkedWork: [] }, isSuccess: true, error: null, refetch: jest.fn() }),
  useUpcomingPlans: () => ({ isPending: false, error: null, data: [] }),
  useUid: () => 'goal-user',
  useInvalidateAfterPlanConfirm: () => () => undefined,
}));

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };

async function openGoal() {
  await render(<SafeAreaProvider initialMetrics={metrics}><AppProvider><GoalExecutionScreen /><ToastHost /></AppProvider></SafeAreaProvider>);
  await waitFor(() => expect(screen.queryByTestId('goal-open-goal-1')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('goal-open-goal-1'));
  await waitFor(() => expect(screen.queryByTestId('goal-back-list')).not.toBeNull());
}

const releaseHeld = () => act(async () => { await flushPendingCommits(); });

beforeEach(async () => {
  jest.clearAllMocks();
  onlineManager.setOnline(true);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  mockLinked = [
    { nodeId: 'n-open', kind: 'linked_commitment', status: 'confirmed', commitmentId: 'c-open' },
    { nodeId: 'n-done', kind: 'linked_commitment', status: 'confirmed', commitmentId: 'c-done' },
    { nodeId: 'n-habit', kind: 'linked_habit', status: 'confirmed', habitId: 'habit-1' },
  ];
  mockCommitments = {
    'c-open': { id: 'c-open', title: 'Call the venue', status: 'active' },
    'c-done': { id: 'c-done', title: 'Book the room', status: 'completed' },
  };
  mockHabits = [{ habitId: 'habit-1', title: 'Practice the talk', status: 'active' }];
  mockCommitmentsPending = false;
  mockHabitsError = null;
  mockMissing = new Set();
  mockDelete.mockResolvedValue({ success: true, deleted: 1 });
  forgetHiddenGoals();
});
afterEach(async () => {
  await flushPendingCommits();
  await cleanup();
});

it('the goal page offers edit and stop', async () => {
  await openGoal();
  expect(screen.getByTestId('goal-edit')).toBeTruthy();
  expect(screen.getByTestId('goal-stop')).toBeTruthy();
});

it('edit sends the new wording for this goal and closes once the server took it', async () => {
  mockPatch.mockImplementation((_input: unknown, options: any) => options?.onSuccess?.({ success: true, memory: { id: 'goal-1', kind: 'goal', content: 'Launch the beta' } }));
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-edit'));
  expect(screen.getByTestId('goal-edit-input').props.value).toBe('Launch the pilot');
  await fireEvent.changeText(screen.getByTestId('goal-edit-input'), 'Launch the beta');
  await fireEvent.press(screen.getByTestId('goal-edit-save'));
  expect(mockPatch).toHaveBeenCalledWith({ id: 'goal-1', content: 'Launch the beta' }, expect.anything());
  await waitFor(() => expect(screen.queryByTestId('goal-edit-input')).toBeNull());
});

it('stop asks once, naming the open step and the habit that go with it, not the finished step', async () => {
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-sheet')).not.toBeNull());
  expect(screen.getByText(en.goalDeleteTitle)).toBeTruthy();
  expect(screen.getByText(en.goalDeleteGoes)).toBeTruthy();
  expect(screen.getByTestId('goal-delete-item-c-open')).toBeTruthy();
  expect(screen.getByTestId('goal-delete-item-habit-1')).toBeTruthy();
  expect(screen.queryByTestId('goal-delete-item-c-done')).toBeNull();
  expect(screen.getByText(en.goalDeleteDoneStays)).toBeTruthy();
  expect(screen.getByTestId('goal-delete-keep-habits')).toBeTruthy();
  expect(mockDelete).not.toHaveBeenCalled();
});

it('says nothing else goes when the goal has no open work, and offers no keep-habits choice', async () => {
  mockLinked = [];
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-sheet')).not.toBeNull());
  expect(screen.getByText(en.goalDeleteNothing)).toBeTruthy();
  expect(screen.queryByTestId('goal-delete-keep-habits')).toBeNull();
});

it('confirm leaves the page, shows the undo toast, and sends the delete only when the window closes', async () => {
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-confirm')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('goal-delete-confirm'));

  await waitFor(() => expect(screen.queryByTestId('goal-back-list')).toBeNull());
  expect(screen.getByTestId('toast-text').props.children).toBe(en.toastGoalDeleted);
  expect(screen.queryByTestId('toast-undo-button')).not.toBeNull();
  expect(screen.queryByTestId('goal-open-goal-1')).toBeNull();
  expect(mockDelete).not.toHaveBeenCalled();

  await releaseHeld();
  expect(mockDelete).toHaveBeenCalledWith({ id: 'goal-1', keepHabits: false });
});

it('keep the habits sends the delete with the habits kept', async () => {
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-keep-habits')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('goal-delete-keep-habits'));
  await releaseHeld();
  expect(mockDelete).toHaveBeenCalledWith({ id: 'goal-1', keepHabits: true });
});

it('undo inside the window brings the goal back and sends nothing', async () => {
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-confirm')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('goal-delete-confirm'));
  await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());

  await fireEvent.press(screen.getByTestId('toast-undo-button'));
  await waitFor(() => expect(screen.queryByTestId('goal-open-goal-1')).not.toBeNull());
  await releaseHeld();
  expect(mockDelete).not.toHaveBeenCalled();
});

it('cancel closes the question and deletes nothing', async () => {
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-cancel')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('goal-delete-cancel'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-confirm')).toBeNull());
  expect(screen.queryByTestId('goal-back-list')).not.toBeNull();
  await releaseHeld();
  expect(mockDelete).not.toHaveBeenCalled();
});

/**
 * Review of #904: while the goal's steps and habits were still loading the
 * sheet said «nothing else is linked», hid «keep the habits» and left delete
 * enabled — a press then took the habits without the choice.
 */
it('while what goes with the goal is still loading, it says so and neither delete can be pressed', async () => {
  mockCommitmentsPending = true;
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-sheet')).not.toBeNull());
  expect(screen.getByTestId('goal-delete-loading').props.children).toBe(en.goalDeleteLoading);
  expect(screen.queryByText(en.goalDeleteNothing)).toBeNull();
  await fireEvent.press(screen.getByTestId('goal-delete-confirm'));
  expect(screen.queryByTestId('goal-delete-sheet')).not.toBeNull();
  await releaseHeld();
  expect(mockDelete).not.toHaveBeenCalled();
});

it('when the habits cannot be read, it does not claim nothing goes; retry reads again and delete waits', async () => {
  mockHabitsError = new Error('offline');
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-sheet')).not.toBeNull());
  expect(screen.getByTestId('goal-delete-load-failed').props.children).toBe(en.goalDeleteLoadFailed);
  expect(screen.queryByText(en.goalDeleteNothing)).toBeNull();
  await fireEvent.press(screen.getByTestId('goal-delete-confirm'));
  await releaseHeld();
  expect(mockDelete).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('goal-delete-retry'));
  expect(mockHabitsRefetch).toHaveBeenCalled();
});

/**
 * Review of #904: a step deleted after it was linked answers 404 while the
 * link stays on the goal. The sheet counted that as "cannot check", so both
 * deletes stayed disabled and retry only read the same 404 again.
 */
it('a linked step that no longer exists is left out, and the goal can still be deleted', async () => {
  mockLinked = [{ nodeId: 'n-gone', kind: 'linked_commitment', status: 'confirmed', commitmentId: 'c-gone' }, ...mockLinked];
  mockMissing = new Set(['c-gone']);
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-goes')).not.toBeNull());
  expect(screen.queryByTestId('goal-delete-load-failed')).toBeNull();
  expect(screen.queryByTestId('goal-delete-item-c-gone')).toBeNull();
  expect(screen.queryByTestId('goal-delete-item-c-open')).not.toBeNull();
  expect(screen.queryByTestId('goal-delete-item-habit-1')).not.toBeNull();
  await fireEvent.press(screen.getByTestId('goal-delete-keep-habits'));
  await releaseHeld();
  expect(mockDelete).toHaveBeenCalledWith({ id: 'goal-1', keepHabits: true });
});

it('a delete the background already sent takes its undo away instead of leaving a dead button', async () => {
  await openGoal();
  await fireEvent.press(screen.getByTestId('goal-stop'));
  await waitFor(() => expect(screen.queryByTestId('goal-delete-confirm')).not.toBeNull());
  await fireEvent.press(screen.getByTestId('goal-delete-confirm'));
  await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
  await releaseHeld();
  expect(mockDelete).toHaveBeenCalledWith({ id: 'goal-1', keepHabits: false });
  await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).toBeNull());
});
