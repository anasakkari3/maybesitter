import React, { Profiler, useEffect, useRef, useState } from 'react';
import { BackHandler, Pressable, View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import {
  basisCorrectionCountForTests, basisStateHeldForTests, queryKeys, resetBasisCorrections, useConfirmAiContextImport, useConfirmProfileSuggestions,
  useCreateMemory, useDescribeProfile, useImportAiContext, useMemorySuggestion, usePlanAction, usePutRoutine, useSetPersonalizationConsent,
} from '../../../api/queries';
import personalizationRecorded from '../../../api/__fixtures__/consents.personalizationRecorded.json';
import { ACCOUNT_A, ACCOUNT_B } from '../../../__acceptance__/m5b/harness';
import {
  BASIS_ID, MemoryMutationDriver, NOW, Providers, TODAY, deferred, initialState, memoryItem, outcome, panelHandler,
  planEnvelope, planWithBasis, prepare, showPanel, teardown, type M5bHarness, type RouteHandler, type RouteReply,
} from '../../../__acceptance__/m5b2a/harness';
import { PlanScreen } from '../../../screens/PlanScreen';
import { IntelligencePanel } from '../../goals/IntelligencePanel';
import { Root } from '../../../Root';
import { useApp } from '../../../state/AppContext';

/*
 * The accept's «استرجاع» window is sent at once here: these cases are about
 * what the plan screen does with the server's answer. The window itself is
 * planAcceptUndo.test.tsx's (QA v3 V3-F14-05).
 */
jest.mock('../../../state/undoWindow', () => {
  const actual = jest.requireActual('../../../state/undoWindow') as typeof import('../../../state/undoWindow');
  return { ...actual, deferWithUndo: (commit: () => unknown) => { void commit(); return () => false; } };
});


jest.mock('expo-localization', () => ({
  getCalendars: jest.fn(() => [{ timeZone: 'Asia/Jerusalem' }]),
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US', textDirection: 'ltr' }]),
}));

/** M5b-2a Task A inspection r1 (Codex M5B2A-REV-001…003). */
let harness: M5bHarness | undefined;
beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); });
afterEach(async () => { await teardown(harness); harness = undefined; jest.useRealTimers(); });

function planOnly(value: Record<string, unknown>, extra?: RouteHandler): RouteHandler {
  return (request) => {
    if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) return { status: 200, body: planEnvelope(value) };
    return extra?.(request);
  };
}

describe('M5b-2a inspection fixes', () => {
  it('REV-001: a cached on-mode plan shows no memory line or notice while M5b is off', async () => {
    harness = await prepare('en', initialState({ memoryLearning: false }), planOnly(planWithBasis(TODAY, BASIS_ID, { changed: true, rebuildsLeft: 0 })));
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
    expect(screen.queryByTestId('m5b-plan-memory-changed-no-rebuild')).toBeNull();
    expect(screen.queryByTestId('m5b-plan-memory-changed')).toBeNull();
  });

  it('REV-002: resetting on an account change forgets a correction that never settled', async () => {
    const held = deferred<RouteReply>();
    harness = await prepare('en', initialState({ memoryItems: [memoryItem(BASIS_ID)] }), planOnly(planWithBasis(), (request) => (
      request.method === 'PATCH' && request.path === `/api/mobile/memory/${BASIS_ID}` ? held.promise : undefined
    )));
    await render(<Providers harness={harness}><View>
      <PlanScreen date={TODAY} onBack={() => undefined} />
      <MemoryMutationDriver />
    </View></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('gate-patch'));
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull());
    await act(async () => { resetBasisCorrections(harness!.client); });
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
  });

  it('REV-003: a dismissal the server confirmed removes the row even when the inbox re-read fails', async () => {
    const base = panelHandler({ observations: [outcome('confirmed-gone')] });
    let reads = 0;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'GET' && request.path === '/api/mobile/intelligence') {
        reads += 1;
        if (reads > 1) return { status: 503, body: { success: false, error: 'unavailable' } };
      }
      return base(request);
    });
    await showPanel(harness);
    await waitFor(() => expect(screen.queryByTestId('m5b-learned')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-learned'));
    await fireEvent.press(screen.getByTestId('m5b-learned-wrong-confirmed-gone'));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(screen.queryByTestId('m5b-learned-row-confirmed-gone')).toBeNull();
    expect(screen.queryByTestId('m5b-learned-status')).not.toBeNull();
  });

  it('REV-006: a succeeded correction is dropped once no cached plan answer began before it', async () => {
    let reads = 0;
    harness = await prepare('en', initialState({ memoryItems: [memoryItem(BASIS_ID)] }), (request) => {
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) {
        reads += 1;
        return { status: 200, body: planEnvelope(reads === 1 ? planWithBasis() : { ...planWithBasis(), memoryBasis: null }) };
      }
      if (request.method === 'PATCH' && request.path === `/api/mobile/memory/${BASIS_ID}`) {
        return { status: 200, body: { success: true, memory: memoryItem(`${BASIS_ID}-new`) } };
      }
      return undefined;
    });
    await render(<Providers harness={harness}><View>
      <PlanScreen date={TODAY} onBack={() => undefined} />
      <MemoryMutationDriver />
    </View></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('gate-patch'));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(50); });
    expect(harness.client.getQueryData(queryKeys.plan(ACCOUNT_A.uid, TODAY))).toBeDefined();
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(0);
  });

  it('R2-002: a plan does not name a memory the person cannot open (the memory module answers 404)', async () => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis(), (request) => (
      request.method === 'GET' && request.path === '/api/mobile/memory'
        ? { status: 404, body: { success: false, error: 'not found', reason: 'feature_unavailable' } }
        : undefined
    )));
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await waitFor(() => expect(harness!.server.matching('GET', /^\/api\/mobile\/memory$/).length).toBeGreaterThan(0));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
  });

  const memoryGet = (request: { method: string; path: string }) => request.method === 'GET' && request.path === '/api/mobile/memory';
  const killed: RouteReply = { status: 404, body: { success: false, error: 'not found', reason: 'feature_unavailable' } };

  it('R3-003: a fresh memory list that no longer names the basis memory closes the line', async () => {
    harness = await prepare('en', initialState({ memoryItems: [memoryItem('some-other-memory')] }), planOnly(planWithBasis()));
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await waitFor(() => expect(harness!.server.matching('GET', /^\/api\/mobile\/memory$/).length).toBeGreaterThan(0));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
  });

  it('R3-003: a list cached before this screen proves nothing until Memory answers again', async () => {
    const held = deferred<RouteReply>();
    harness = await prepare('en', initialState(), planOnly(planWithBasis(), (request) => (memoryGet(request) ? held.promise : undefined)));
    harness.client.setQueryData(queryKeys.memory(ACCOUNT_A.uid), { items: [memoryItem(BASIS_ID)], suggestions: [], adaptive: null });
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await waitFor(() => expect(harness!.server.matching('GET', /^\/api\/mobile\/memory$/).length).toBeGreaterThan(0));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
    await act(async () => { held.resolve(killed); await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
  });

  it('R3-003: a memory module killed while the line is up closes it at the next recheck', async () => {
    let moduleOn = true;
    harness = await prepare('en', initialState(), planOnly(planWithBasis(), (request) => (memoryGet(request) && !moduleOn ? killed : undefined)));
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    moduleOn = false;
    await act(async () => { await jest.advanceTimersByTimeAsync(61_000); });
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull());
  });

  const planGet = (request: { method: string; path: string }) => request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`;

  it('R3-004: a settled plan request leaves no per-account entry behind', async () => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(basisStateHeldForTests(harness.client, ACCOUNT_A.uid)).toBe(false);
  });

  it('R3-004: a plan request that settles after an account reset recreates nothing of the old account', async () => {
    const held = deferred<RouteReply>();
    harness = await prepare('en', initialState(), (request) => (planGet(request) ? held.promise : undefined));
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(harness!.server.matching('GET', new RegExp(`^/api/mobile/plans/${TODAY}$`)).length).toBeGreaterThan(0));
    expect(basisStateHeldForTests(harness.client, ACCOUNT_A.uid)).toBe(true);
    await act(async () => { resetBasisCorrections(harness!.client); });
    expect(basisStateHeldForTests(harness.client, ACCOUNT_A.uid)).toBe(false);
    await act(async () => { held.resolve({ status: 200, body: planEnvelope(planWithBasis()) }); await jest.advanceTimersByTimeAsync(100); });
    expect(basisStateHeldForTests(harness.client, ACCOUNT_A.uid)).toBe(false);
  });

  it('R3-004: a correction that fails after an account reset recreates nothing of the old account', async () => {
    const held = deferred<RouteReply>();
    harness = await prepare('en', initialState(), planOnly(planWithBasis(), (request) => (
      request.method === 'PATCH' && request.path === `/api/mobile/memory/${BASIS_ID}` ? held.promise : undefined
    )));
    await render(<Providers harness={harness}><View>
      <PlanScreen date={TODAY} onBack={() => undefined} />
      <MemoryMutationDriver />
    </View></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('gate-patch'));
    await waitFor(() => expect(basisCorrectionCountForTests(harness!.client, ACCOUNT_A.uid)).toBe(1));
    await act(async () => { resetBasisCorrections(harness!.client); });
    await act(async () => { held.resolve({ status: 500, body: { success: false, error: 'boom' } }); await jest.advanceTimersByTimeAsync(100); });
    expect(basisStateHeldForTests(harness.client, ACCOUNT_A.uid)).toBe(false);
  });

  it('R4-002: another panel action takes the dismissal line out of the region', async () => {
    const pending = outcome('p1', 'completed', undefined, { kind: 'preference', source: 'manual', review: 'pending', reviewedAt: null, outcome: undefined });
    harness = await prepare('en', initialState(), panelHandler({ observations: [outcome('o1'), pending] }));
    await showPanel(harness);
    await waitFor(() => expect(screen.queryByTestId('m5b-learned')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-learned'));
    await fireEvent.press(screen.getByTestId('m5b-learned-wrong-o1'));
    await waitFor(() => expect(screen.queryByTestId('m5b-learned-status')).not.toBeNull());
    const card = screen.getByTestId('intelligence-observation-p1');
    await fireEvent.press(within(card).getByText("Yes, that's right"));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-learned-status')).toBeNull();
  });

  it('R29-002: keeping a focus-window suggestion hides the basis from the call itself, not a microtask later', async () => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    const counted: number[] = [];
    function Keep() {
      const decide = useMemorySuggestion();
      return <Pressable testID="r29-keep" onPress={() => {
        decide.mutate({ suggestion: { ruleId: 'R1', fingerprint: 'R1_focus_window:09:00-12:00' } as never, decision: 'keep', language: 'en' });
        counted.push(basisCorrectionCountForTests(harness!.client, ACCOUNT_A.uid));
      }} />;
    }
    await render(<Providers harness={harness}><Keep /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await fireEvent.press(screen.getByTestId('r29-keep'));
    expect(counted).toEqual([1]);
  });

  it('R28-004: the visit\'s older inbox read, answering after the dismissal\'s own read, never brings the dismissed outcome back', async () => {
    let reads = 0;
    const late = deferred<void>();
    const fresh = {
      id: 'proposal-new', kind: 'action', title: 'Find a Pilates class', reason: 'You want more Pilates time',
      observationIds: ['o1'], confidence: 0.8, durationMinutes: 30,
      status: 'pending', decidedAt: null, linkedEntityId: null, generatedAt: NOW.toISOString(),
    };
    const base = panelHandler({ observations: [outcome('o1')] });
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'POST' && request.path === '/api/mobile/intelligence/generate') {
        return { status: 200, body: { success: true, suggestions: [fresh], schedule: [] } };
      }
      if (request.method === 'GET' && request.path === '/api/mobile/intelligence') {
        reads += 1;
        // The visit's read is taken now, before «مش صحيح», and answers last.
        if (reads === 2) { const stale = base(request); return late.promise.then(() => stale); }
      }
      return base(request);
    });
    await render(<Providers harness={harness}><IntelligencePanel onChanged={() => undefined} autoGenerate /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    await waitFor(() => expect(reads).toBe(2));
    await fireEvent.press(screen.getByTestId('m5b-learned'));
    await fireEvent.press(screen.getByTestId('m5b-learned-wrong-o1'));
    await waitFor(() => expect(reads).toBeGreaterThan(2));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-learned-wrong-o1')).toBeNull();
    await act(async () => { late.resolve(); await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-learned-wrong-o1')).toBeNull();
  });

  it('R4-002: a dismissal takes the previous action\'s failed-refresh line out of the region', async () => {
    let reads = 0;
    const base = panelHandler({ observations: [outcome('o1'), outcome('o2')] });
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'GET' && request.path === '/api/mobile/intelligence') {
        reads += 1;
        if (reads === 2) return { status: 503, body: { success: false, error: 'unavailable' } };
      }
      return base(request);
    });
    await showPanel(harness);
    await waitFor(() => expect(screen.queryByTestId('m5b-learned')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-learned'));
    await fireEvent.press(screen.getByTestId('m5b-learned-wrong-o1'));
    await waitFor(() => expect(screen.queryByTestId('intelligence-refresh-failed')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-learned-wrong-o2'));
    await waitFor(() => expect(reads).toBeGreaterThan(2));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('intelligence-refresh-failed')).toBeNull();
  });

  it('R4-003: deleting the basis row and pressing Back at once never draws the old basis line', async () => {
    function OpenPlan() {
      const { actions } = useApp();
      const open = useRef(actions.openPlan);
      useEffect(() => open.current(TODAY), []);
      return null;
    }
    // As the real server: once the row is deleted, a plan answer names no basis.
    let deleted = false;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'DELETE' && request.path === `/api/mobile/memory/${BASIS_ID}`) {
        deleted = true;
        return { status: 200, body: { success: true, deleted: 1 } };
      }
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) {
        return { status: 200, body: planEnvelope(deleted ? { ...planWithBasis(), memoryBasis: null } : planWithBasis()) };
      }
      return undefined;
    });
    let leaving = false;
    let drawnAfterBack = false;
    const probe = () => { if (leaving && screen.queryByTestId('m5b-plan-memory-basis')) drawnAfterBack = true; };
    await render(<Providers harness={harness}><Profiler id="r4-003" onRender={probe}><OpenPlan /><Root /></Profiler></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis-fix')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-plan-memory-basis-fix'));
    await waitFor(() => expect(screen.queryByTestId(`memory-screen-focused-${BASIS_ID}`)).not.toBeNull());
    await fireEvent.press(screen.getByText('Cancel'));
    await fireEvent.press(screen.getByTestId(`memory-screen-delete-${BASIS_ID}`));
    expect(screen.queryByTestId('toast-undo-button')).not.toBeNull();
    leaving = true;
    await fireEvent.press(screen.getByTestId('header-back'));
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(drawnAfterBack).toBe(false);
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
    expect(harness.server.matching('DELETE', new RegExp(`^/api/mobile/memory/${BASIS_ID}$`)).length).toBe(1);
    expect(deleted).toBe(true);
  });

  it('R4-004: a correction made with no plan cached or on its way is dropped once it succeeds', async () => {
    harness = await prepare('en', initialState(), () => undefined);
    await render(<Providers harness={harness}><MemoryMutationDriver /></Providers>);
    await fireEvent.press(screen.getByTestId('gate-patch'));
    await waitFor(() => expect(harness!.server.matching('PATCH', new RegExp(`^/api/mobile/memory/${BASIS_ID}$`)).length).toBe(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(0);
  });

  it('R4-004: the last old plan answer leaving the cache drops the correction it was holding', async () => {
    function Toggle() {
      const [shown, setShown] = useState(true);
      return <View>
        {shown ? <PlanScreen date={TODAY} onBack={() => undefined} /> : null}
        <Pressable testID="hide-plan" onPress={() => setShown(false)} />
        <MemoryMutationDriver />
      </View>;
    }
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    await render(<Providers harness={harness}><Toggle /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('hide-plan'));
    await fireEvent.press(screen.getByTestId('gate-patch'));
    await waitFor(() => expect(harness!.server.matching('PATCH', new RegExp(`^/api/mobile/memory/${BASIS_ID}$`)).length).toBe(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    // The cached answer began before the correction succeeded, so it is held.
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(1);
    await act(async () => { harness!.client.removeQueries({ queryKey: queryKeys.plan(ACCOUNT_A.uid, TODAY) }); });
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(0);
  });

  it('R5-001: Android Back from Memory sends a held delete before the Plan screen draws', async () => {
    function OpenPlan() {
      const { actions } = useApp();
      const open = useRef(actions.openPlan);
      useEffect(() => open.current(TODAY), []);
      return null;
    }
    // The platform asks the newest hardware-back listener first, until one handles it.
    const handlers: (() => boolean | null | undefined)[] = [];
    type Handler = Parameters<typeof BackHandler.addEventListener>[1];
    const addListener = BackHandler.addEventListener.bind(BackHandler);
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((event, handler) => {
      const entry = () => (handler as Handler)({} as never);
      if (event === 'hardwareBackPress') handlers.push(entry);
      const sub = addListener(event, handler);
      return { remove: () => { const at = handlers.indexOf(entry); if (at >= 0) handlers.splice(at, 1); sub.remove(); } };
    });
    const pressBack = () => { for (const handler of [...handlers].reverse()) if (handler()) return; };
    let deleted = false;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'DELETE' && request.path === `/api/mobile/memory/${BASIS_ID}`) {
        deleted = true;
        return { status: 200, body: { success: true, deleted: 1 } };
      }
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) {
        return { status: 200, body: planEnvelope(deleted ? { ...planWithBasis(), memoryBasis: null } : planWithBasis()) };
      }
      return undefined;
    });
    let deletesWhenPlanDrew: number | null = null;
    const probe = () => {
      if (leaving && deletesWhenPlanDrew === null && screen.queryByTestId('plan-why')) {
        deletesWhenPlanDrew = basisCorrectionCountForTests(harness!.client, ACCOUNT_A.uid);
      }
    };
    let leaving = false;
    await render(<Providers harness={harness}><Profiler id="r5-001" onRender={probe}><OpenPlan /><Root /></Profiler></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis-fix')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-plan-memory-basis-fix'));
    await waitFor(() => expect(screen.queryByTestId(`memory-screen-focused-${BASIS_ID}`)).not.toBeNull());
    await fireEvent.press(screen.getByText('Cancel'));
    await fireEvent.press(screen.getByTestId(`memory-screen-delete-${BASIS_ID}`));
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(0);
    leaving = true;
    await act(async () => { pressBack(); });
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    // The delete's correction already existed when the Plan screen first drew.
    expect(deletesWhenPlanDrew).toBe(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
    expect(deleted).toBe(true);
  });

  it('R5-001: an undone delete shows the basis again', async () => {
    function OpenPlan() {
      const { actions } = useApp();
      const open = useRef(actions.openPlan);
      useEffect(() => open.current(TODAY), []);
      return null;
    }
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    await render(<Providers harness={harness}><OpenPlan /><Root /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis-fix')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-plan-memory-basis-fix'));
    await waitFor(() => expect(screen.queryByTestId(`memory-screen-focused-${BASIS_ID}`)).not.toBeNull());
    await fireEvent.press(screen.getByText('Cancel'));
    await fireEvent.press(screen.getByTestId(`memory-screen-delete-${BASIS_ID}`));
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    await fireEvent.press(screen.getByTestId('header-back'));
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    expect(harness.server.matching('DELETE', new RegExp(`^/api/mobile/memory/${BASIS_ID}$`)).length).toBe(0);
  });

  it('R5-002: withdrawing personalization hides the basis at once, and a failed plan re-read does not bring it back', async () => {
    let withdrawn = false;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'PUT' && request.path === '/api/mobile/consents/personalization') {
        withdrawn = true;
        return { status: 200, body: personalizationRecorded };
      }
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) {
        return withdrawn ? { status: 503, body: { success: false, error: 'unavailable' } } : { status: 200, body: planEnvelope(planWithBasis()) };
      }
      return undefined;
    });
    function Withdraw() {
      const consent = useSetPersonalizationConsent();
      return <Pressable testID="withdraw" onPress={() => { void consent.mutateAsync({ state: 'declined', version: 'v1' }).catch(() => undefined); }} />;
    }
    await render(<Providers harness={harness}><View>
      <PlanScreen date={TODAY} onBack={() => undefined} />
      <Withdraw />
    </View></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('withdraw'));
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
    await waitFor(() => expect(withdrawn).toBe(true));
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
  });

  it('R5-003: a cached week or saved week does not hold succeeded corrections forever', async () => {
    harness = await prepare('en', initialState(), () => undefined);
    harness.client.setQueryData(queryKeys.week(ACCOUNT_A.uid, 'none'), { days: [] });
    harness.client.setQueryData(queryKeys.savedWeek(ACCOUNT_A.uid), { days: [] });
    await render(<Providers harness={harness}><MemoryMutationDriver /></Providers>);
    await fireEvent.press(screen.getByTestId('gate-patch'));
    await waitFor(() => expect(harness!.server.matching('PATCH', new RegExp(`^/api/mobile/memory/${BASIS_ID}$`)).length).toBe(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(0);
  });

  // A write that may have landed: committed then 500, and a lost answer.
  const ambiguous: [string, () => RouteReply | Promise<RouteReply>][] = [
    ['commit-then-500', () => ({ status: 500, body: { success: false, error: 'audit_failed' } })],
    ['lost answer', () => Promise.reject(new TypeError('Network request failed'))],
    // R7-002: the record changed under the write — deleted or superseded elsewhere.
    ['404 (gone elsewhere)', () => ({ status: 404, body: { success: false, error: 'not found', reason: 'memory_not_found' } })],
    ['409 (superseded elsewhere)', () => ({ status: 409, body: { success: false, error: 'changed', reason: 'memory_changed' } })],
  ];

  it.each(ambiguous.flatMap(([label, reply]) => (['patch', 'delete', 'delete-all'] as const).map((operation) => [operation, label, reply] as const)))(
    'R6-001: a %s whose answer is %s keeps the basis hidden, even through a failing plan re-read',
    async (operation, _label, reply) => {
      let failedWrite = false;
      harness = await prepare('en', initialState(), (request) => {
        const method = operation === 'patch' ? 'PATCH' : 'DELETE';
        const path = operation === 'delete-all' ? '/api/mobile/memory' : `/api/mobile/memory/${BASIS_ID}`;
        if (request.method === method && request.path === path) { failedWrite = true; return reply(); }
        if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) {
          return failedWrite ? { status: 503, body: { success: false, error: 'unavailable' } } : { status: 200, body: planEnvelope(planWithBasis()) };
        }
        return undefined;
      });
      await render(<Providers harness={harness}><View>
        <PlanScreen date={TODAY} onBack={() => undefined} />
        <MemoryMutationDriver />
      </View></Providers>);
      await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
      await fireEvent.press(screen.getByTestId(operation === 'patch' ? 'gate-patch' : operation === 'delete' ? 'gate-delete' : 'gate-delete-all'));
      await waitFor(() => expect(failedWrite).toBe(true));
      await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
      expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
      expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(1);
    },
  );

  it('R6-001: a withdrawal whose answer is a 500 keeps the basis hidden through a failing plan re-read', async () => {
    let sent = false;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'PUT' && request.path === '/api/mobile/consents/personalization') {
        sent = true;
        return { status: 500, body: { success: false, error: 'audit_failed' } };
      }
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) {
        return sent ? { status: 503, body: { success: false, error: 'unavailable' } } : { status: 200, body: planEnvelope(planWithBasis()) };
      }
      return undefined;
    });
    function Withdraw() {
      const consent = useSetPersonalizationConsent();
      return <Pressable testID="withdraw" onPress={() => { void consent.mutateAsync({ state: 'declined', version: 'v1' }).catch(() => undefined); }} />;
    }
    await render(<Providers harness={harness}><View>
      <PlanScreen date={TODAY} onBack={() => undefined} />
      <Withdraw />
    </View></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('withdraw'));
    await waitFor(() => expect(sent).toBe(true));
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    expect(screen.queryByTestId('m5b-plan-memory-basis')).toBeNull();
  });

  it('R6-001: a refused withdrawal (400) shows the basis again with no plan re-read', async () => {
    let reads = 0;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'PUT' && request.path === '/api/mobile/consents/personalization') return { status: 400, body: { success: false, error: 'invalid' } };
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) { reads += 1; return { status: 200, body: planEnvelope(planWithBasis()) }; }
      return undefined;
    });
    function Withdraw() {
      const consent = useSetPersonalizationConsent();
      return <Pressable testID="withdraw" onPress={() => { void consent.mutateAsync({ state: 'declined', version: 'v1' }).catch(() => undefined); }} />;
    }
    await render(<Providers harness={harness}><View>
      <PlanScreen date={TODAY} onBack={() => undefined} />
      <Withdraw />
    </View></Providers>);
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    const before = reads;
    await fireEvent.press(screen.getByTestId('withdraw'));
    await waitFor(() => expect(screen.queryByTestId('m5b-plan-memory-basis')).not.toBeNull());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(reads).toBe(before);
  });

  const mountReads: [string, RouteReply][] = [
    ['omits the row', { status: 200, body: { items: [memoryItem('some-other-memory')], suggestions: [], adaptive: null } }],
    ['answers 404', { status: 404, body: { success: false, error: 'not found', reason: 'feature_unavailable' } }],
  ];
  it.each(mountReads)('R6-003: a cached list still holding the row opens Memory unfocused when the mount-time read %s', async (_label, reply) => {
    function OpenMemoryFocused() {
      const { actions } = useApp();
      return <Pressable testID="open-memory-focused" onPress={() => actions.openMemoryFocused(BASIS_ID)} />;
    }
    const held = deferred<RouteReply>();
    let reads = 0;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'GET' && request.path === '/api/mobile/memory') { reads += 1; return held.promise; }
      return undefined;
    });
    await render(<Providers harness={harness}><Root /><OpenMemoryFocused /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    // Freshly cached a moment ago, before another device deleted the row.
    harness.client.setQueryData(queryKeys.memory(ACCOUNT_A.uid), { items: [memoryItem(BASIS_ID)], suggestions: [], adaptive: null });
    const before = reads;
    await fireEvent.press(screen.getByTestId('open-memory-focused'));
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    // While the mount-time read is on its way, the cached row is listed but not opened.
    expect(screen.queryByTestId(`memory-screen-item-${BASIS_ID}`)).not.toBeNull();
    expect(screen.queryByTestId(`memory-screen-focused-${BASIS_ID}`)).toBeNull();
    expect(screen.queryByTestId(`memory-screen-edit-input-${BASIS_ID}`)).toBeNull();
    await act(async () => { held.resolve(reply); await jest.advanceTimersByTimeAsync(5000); });
    expect(screen.queryByTestId(`memory-screen-focused-${BASIS_ID}`)).toBeNull();
    expect(screen.queryByTestId(`memory-screen-edit-input-${BASIS_ID}`)).toBeNull();
  });

  it('R6-003: the mount-time read still holding the row opens it focused', async () => {
    function OpenMemoryFocused() {
      const { actions } = useApp();
      return <Pressable testID="open-memory-focused" onPress={() => actions.openMemoryFocused(BASIS_ID)} />;
    }
    harness = await prepare('en', initialState(), () => undefined);
    await render(<Providers harness={harness}><Root /><OpenMemoryFocused /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await fireEvent.press(screen.getByTestId('open-memory-focused'));
    await waitFor(() => expect(screen.queryByTestId(`memory-screen-focused-${BASIS_ID}`)).not.toBeNull());
  });

  // R8-001: account A taps; account B is signed in while A's token is fetched.
  // The write must never reach the server under B's token.
  function Writes() {
    const consent = useSetPersonalizationConsent();
    const decide = useMemorySuggestion();
    const act = usePlanAction(TODAY);
    const swallow = (p: Promise<unknown>) => { void p.catch(() => undefined); };
    return <View>
      <MemoryMutationDriver />
      <Pressable testID="w-withdraw" onPress={() => swallow(consent.mutateAsync({ state: 'declined', version: 'v1' }))} />
      <Pressable testID="w-keep" onPress={() => decide.mutate({ suggestion: { ruleId: 'R1', fingerprint: 'R1_focus_window:09:00-12:00' } as never, decision: 'keep', language: 'en' })} />
      <Pressable testID="w-accept" onPress={() => act.mutate('accept')} />
    </View>;
  }
  const accountBound: [string, string, string, string][] = [
    ['delete', 'gate-delete', 'DELETE', `/api/mobile/memory/${BASIS_ID}`],
    ['delete-all', 'gate-delete-all', 'DELETE', '/api/mobile/memory'],
    ['patch', 'gate-patch', 'PATCH', `/api/mobile/memory/${BASIS_ID}`],
    ['withdrawal', 'w-withdraw', 'PUT', '/api/mobile/consents/personalization'],
    ['focus-window keep', 'w-keep', 'POST', '/api/mobile/memory/suggestions/R1'],
    ['plan action', 'w-accept', 'POST', `/api/mobile/plans/${TODAY}/actions`],
  ];
  it.each(accountBound)('R8-001: a %s started for account A is not sent once account B is signed in', async (_label, testID, method, path) => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    await render(<Providers harness={harness}><Writes /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    const token = deferred<string | null>();
    const repository = harness.repository as unknown as { getIdToken: (force?: boolean) => Promise<string | null>; currentUser: () => unknown };
    const realToken = repository.getIdToken.bind(repository);
    jest.spyOn(repository, 'getIdToken').mockImplementationOnce(() => token.promise);
    await fireEvent.press(screen.getByTestId(testID));
    // B signs in while A's token is still being fetched.
    jest.spyOn(repository, 'currentUser').mockReturnValue(ACCOUNT_B);
    await act(async () => { token.resolve(await realToken(false)); await jest.advanceTimersByTimeAsync(100); });
    expect(harness.server.matching(method, new RegExp(`^${path}$`))).toHaveLength(0);
  });

  // R32-001: the same for the memory and profile writes outside the plan's basis.
  // A's own words — a fact, a self-description, an imported profile, a kept
  // suggestion — must never be stored in B's account.
  function ProfileWrites() {
    const create = useCreateMemory();
    const describe = useDescribeProfile();
    const importContext = useImportAiContext();
    const confirmDescribe = useConfirmProfileSuggestions();
    const confirmImport = useConfirmAiContextImport();
    const routine = usePutRoutine();
    return <View>
      <Pressable testID="p-create" onPress={() => create.mutate({ kind: 'fact', content: 'A typed this', language: 'en' })} />
      <Pressable testID="p-describe" onPress={() => describe.mutate('I am account A and I work nights')} />
      <Pressable testID="p-import" onPress={() => importContext.mutate({ text: 'A profile another assistant wrote about A', assistant: 'chatgpt' })} />
      <Pressable testID="p-confirm-describe" onPress={() => confirmDescribe.mutate({ proposalId: 'pp-1', accepted: [{ index: 0, content: 'A edited this' }] })} />
      <Pressable testID="p-confirm-import" onPress={() => confirmImport.mutate({ proposalId: 'ip-1', accepted: [{ index: 0 }] })} />
      <Pressable testID="p-routine" onPress={() => routine.mutate({} as never)} />
    </View>;
  }
  const profileBound: [string, string, string, string][] = [
    ['memory create', 'p-create', 'POST', '/api/mobile/memory'],
    ['self-description read', 'p-describe', 'POST', '/api/mobile/profile/describe'],
    ['AI-context import', 'p-import', 'POST', '/api/mobile/profile/import'],
    ['self-description confirmation', 'p-confirm-describe', 'POST', '/api/mobile/profile/describe/confirm'],
    ['import confirmation', 'p-confirm-import', 'POST', '/api/mobile/profile/import/confirm'],
    ['routine save', 'p-routine', 'PUT', '/api/mobile/profile/routine'],
  ];
  it.each(profileBound)('R32-001: a %s started for account A is not sent once account B is signed in', async (_label, testID, method, path) => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    await render(<Providers harness={harness}><ProfileWrites /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    const token = deferred<string | null>();
    const repository = harness.repository as unknown as { getIdToken: (force?: boolean) => Promise<string | null>; currentUser: () => unknown };
    const realToken = repository.getIdToken.bind(repository);
    jest.spyOn(repository, 'getIdToken').mockImplementationOnce(() => token.promise);
    await fireEvent.press(screen.getByTestId(testID));
    // B signs in while A's token is still being fetched.
    jest.spyOn(repository, 'currentUser').mockReturnValue(ACCOUNT_B);
    await act(async () => { token.resolve(await realToken(false)); await jest.advanceTimersByTimeAsync(100); });
    expect(harness.server.matching(method, new RegExp(`^${path}$`))).toHaveLength(0);
  });

  it('R32-001: with no account switch, the same writes do reach the server (the test above can fail)', async () => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    await render(<Providers harness={harness}><ProfileWrites /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    for (const [, testID] of profileBound) await fireEvent.press(screen.getByTestId(testID));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    for (const [, , method, path] of profileBound) {
      expect(harness.server.matching(method, new RegExp(`^${path}$`))).toHaveLength(1);
    }
  });

  it('R8-001: an outcome dismissal started for account A is not sent once account B is signed in', async () => {
    harness = await prepare('en', initialState(), panelHandler({ observations: [outcome('o1')] }));
    await showPanel(harness);
    await waitFor(() => expect(screen.queryByTestId('m5b-learned')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('m5b-learned'));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    const repository = harness.repository as unknown as { getIdToken: (force?: boolean) => Promise<string | null>; currentUser: () => unknown };
    const realToken = repository.getIdToken.bind(repository);
    // The fresh capability check comes first, then the dismissal: hold the dismissal's token.
    const token = deferred<string | null>();
    let calls = 0;
    jest.spyOn(repository, 'getIdToken').mockImplementation((force?: boolean) => {
      calls += 1;
      return calls === 2 ? token.promise : realToken(force);
    });
    await fireEvent.press(screen.getByTestId('m5b-learned-wrong-o1'));
    await waitFor(() => expect(calls).toBe(2));
    jest.spyOn(repository, 'currentUser').mockReturnValue(ACCOUNT_B);
    await act(async () => { token.resolve(await realToken(false)); await jest.advanceTimersByTimeAsync(100); });
    expect(harness.server.matching('POST', /^\/api\/mobile\/intelligence\/observations\/o1$/)).toHaveLength(0);
  });

  it('R9-002: the memory read behind the plan line, started for account A, is not sent once account B is signed in', async () => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    const repository = harness.repository as unknown as { getIdToken: (force?: boolean) => Promise<string | null>; currentUser: () => unknown };
    const realToken = repository.getIdToken.bind(repository);
    // Every token asked for once the plan has loaded is held — the memory read's among them.
    const held: (() => Promise<void>)[] = [];
    jest.spyOn(repository, 'getIdToken').mockImplementation((force?: boolean) => {
      if (harness!.server.matching('GET', new RegExp(`^/api/mobile/plans/${TODAY}$`)).length === 0) return realToken(force);
      const token = deferred<string | null>();
      held.push(async () => { token.resolve(await realToken(force)); });
      return token.promise;
    });
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(held.length).toBeGreaterThan(0);
    expect(harness.server.matching('GET', /^\/api\/mobile\/memory$/)).toHaveLength(0);
    jest.spyOn(repository, 'currentUser').mockReturnValue(ACCOUNT_B);
    await act(async () => { for (const release of held) await release(); await jest.advanceTimersByTimeAsync(100); });
    expect(harness.server.matching('GET', /^\/api\/mobile\/memory$/)).toHaveLength(0);
  });

  it('R11-002: an accept refused because the plan changed (409 plan_changed) reads the plan again', async () => {
    let reads = 0;
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) { reads += 1; return { status: 200, body: planEnvelope(planWithBasis()) }; }
      if (request.method === 'POST' && request.path === `/api/mobile/plans/${TODAY}/actions`) {
        return { status: 409, body: { success: false, error: 'the plan changed; read it again', reason: 'plan_changed' } };
      }
      return undefined;
    });
    await render(<Providers harness={harness}><View>
      <PlanScreen date={TODAY} onBack={() => undefined} />
      <Writes />
    </View></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    const before = reads;
    await fireEvent.press(screen.getByTestId('w-accept'));
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it.each([
    ['statement analysis', 'analyze', 'POST', /^\/api\/mobile\/intelligence$/],
    ['observation review', 'observe', 'POST', /^\/api\/mobile\/intelligence\/observations\/p1$/],
  ] as [string, string, string, RegExp][])('R14-001: a panel %s started for account A is not sent once account B is signed in', async (_label, what, method, path) => {
    const pending = outcome('p1', 'completed', undefined, { kind: 'preference', source: 'manual', review: 'pending', reviewedAt: null, outcome: undefined });
    harness = await prepare('en', initialState(), panelHandler({ observations: [pending] }));
    await showPanel(harness);
    await waitFor(() => expect(screen.queryByTestId('intelligence-observation-p1')).not.toBeNull());
    if (what === 'analyze') {
      await fireEvent.changeText(screen.getByTestId('intelligence-statement'), 'I want more time to read');
      await fireEvent.press(screen.getByTestId('intelligence-analyze'));
    }
    const repository = harness.repository as unknown as { getIdToken: (force?: boolean) => Promise<string | null>; currentUser: () => unknown };
    const realToken = repository.getIdToken.bind(repository);
    const held: (() => Promise<void>)[] = [];
    jest.spyOn(repository, 'getIdToken').mockImplementation((force?: boolean) => {
      const token = deferred<string | null>();
      held.push(async () => { token.resolve(await realToken(force)); });
      return token.promise;
    });
    if (what === 'analyze') await fireEvent.press(screen.getByTestId('intelligence-analyze-confirm'));
    else await fireEvent.press(within(screen.getByTestId('intelligence-observation-p1')).getByText("Yes, that's right"));
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    jest.spyOn(repository, 'currentUser').mockReturnValue(ACCOUNT_B);
    await act(async () => { for (const release of held) await release(); await jest.advanceTimersByTimeAsync(100); });
    expect(harness.server.matching(method, path)).toHaveLength(0);
  });

  it('R14-002: an accept refused because the plan changed says so on the plan screen', async () => {
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'GET' && request.path === `/api/mobile/plans/${TODAY}`) return { status: 200, body: planEnvelope(planWithBasis()) };
      if (request.method === 'POST' && request.path === `/api/mobile/plans/${TODAY}/actions`) {
        return { status: 409, body: { success: false, error: 'the plan changed; read it again', reason: 'plan_changed' } };
      }
      return undefined;
    });
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-accept')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('plan-accept'));
    await waitFor(() => expect(screen.queryByTestId('plan-accept-error')).not.toBeNull());
  });

  it('R15-003: a correction held only by a plan action that then fails is dropped when that action ends', async () => {
    const held = deferred<RouteReply>();
    harness = await prepare('en', initialState(), (request) => {
      if (request.method === 'POST' && request.path === `/api/mobile/plans/${TODAY}/actions`) return held.promise;
      return undefined;
    });
    // No plan cached or read: only the action is on its way.
    await render(<Providers harness={harness}><Writes /></Providers>);
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await fireEvent.press(screen.getByTestId('w-accept'));
    await waitFor(() => expect(harness!.server.matching('POST', new RegExp(`^/api/mobile/plans/${TODAY}/actions$`))).toHaveLength(1));
    await fireEvent.press(screen.getByTestId('gate-patch'));
    await waitFor(() => expect(harness!.server.matching('PATCH', new RegExp(`^/api/mobile/memory/${BASIS_ID}$`))).toHaveLength(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    // The older action still on its way holds the succeeded correction.
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(1);
    await act(async () => { held.resolve({ status: 500, body: { success: false, error: 'boom' } }); await jest.advanceTimersByTimeAsync(100); });
    expect(basisCorrectionCountForTests(harness.client, ACCOUNT_A.uid)).toBe(0);
  });

  it('R20-001: the plan-opened signal started for account A is not sent once account B is signed in', async () => {
    harness = await prepare('en', initialState(), planOnly(planWithBasis()));
    const repository = harness.repository as unknown as { getIdToken: (force?: boolean) => Promise<string | null>; currentUser: () => unknown };
    const realToken = repository.getIdToken.bind(repository);
    const held: (() => Promise<void>)[] = [];
    jest.spyOn(repository, 'getIdToken').mockImplementation((force?: boolean) => {
      if (harness!.server.matching('GET', new RegExp(`^/api/mobile/plans/${TODAY}$`)).length === 0) return realToken(force);
      const token = deferred<string | null>();
      held.push(async () => { token.resolve(await realToken(force)); });
      return token.promise;
    });
    await render(<Providers harness={harness}><PlanScreen date={TODAY} onBack={() => undefined} /></Providers>);
    await waitFor(() => expect(screen.queryByTestId('plan-why')).not.toBeNull());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    jest.spyOn(repository, 'currentUser').mockReturnValue(ACCOUNT_B);
    await act(async () => { for (const release of held) await release(); await jest.advanceTimersByTimeAsync(100); });
    expect(harness.server.matching('POST', new RegExp(`^/api/mobile/plans/${TODAY}/opened$`))).toHaveLength(0);
  });
});
