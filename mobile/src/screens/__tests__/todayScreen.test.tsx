/**
 * Today, from the account (UC-2.R3 #173, ordering from UC-2.8 #169).
 *
 * ── The two claims worth a test ──────────────────────────────────
 *
 *  1. A rank can never lift a Nice above a Must. The groups are the user's own
 *     answer to "how much does this matter", and an estimate must not overrule
 *     them.
 *  2. Exactly one card explains itself. Every card explaining itself is no
 *     explanation at all.
 */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { flushPendingCommits } from '../../state/undoWindow';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider, useApp } from '../../state/AppContext';
import { AuthProvider } from '../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../api/auth';
import type { AuthUser } from '../../auth/types';
import { TodayScreen } from '../TodayScreen';
import type { Commitment } from '../../api/schemas/common';
import en from '../../i18n/locales/en.json';
import ar from '../../i18n/locales/ar.json';
import he from '../../i18n/locales/he.json';

import * as commitmentEndpoints from '../../api/endpoints/commitments';
import * as nextStepEndpoints from '../../api/endpoints/nextStep';
import * as consentEndpoints from '../../api/endpoints/consents';
import { queryKeys, recordDeferredNextStep } from '../../api/queries';
import * as planEndpoints from '../../api/endpoints/plans';
import * as profileEndpoints from '../../api/endpoints/profile';
import * as footballEndpoints from '../../api/endpoints/football';
import * as language from '../../i18n/language';
import { fill, ltr } from '../../i18n/strings';
import { Txt } from '../../ui/primitives';
import { createAppQueryClient } from '../../api/queryClient';
import { ForbiddenError, NetworkError, ServerError } from '../../api/errors';
import { MutationFailureToasts } from '../../api/ui/MutationFailureToasts';
import { userFacingMessage } from '../../api/ui/userFacingMessage';
import quietHoursFixture from '../../api/__fixtures__/nextStep.quietHours.json';
import profileFixture from '../../api/__fixtures__/profile.one.json';
import consentsFixture from '../../api/__fixtures__/consents.answered.json';

/** Sends what the toast's «استرجاع» window holds (QA v3, owner decision A). */
async function releaseHeld(): Promise<void> {
  await act(async () => { await flushPendingCommits(); });
}


/** The phone's zone, when a case needs one other than the suite's. */
let mockDeviceZone: string | null = null;
jest.mock('../../i18n/timezone', () => {
  const actual = jest.requireActual('../../i18n/timezone') as typeof import('../../i18n/timezone');
  return {
    ...actual,
    useTimeZone: () => {
      const real = actual.useTimeZone();
      return mockDeviceZone ?? real;
    },
  };
});

const METRICS: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const USER: AuthUser = {
  uid: 'today-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'],
};

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

function item(overrides: Partial<Commitment> & { id: string }): Commitment {
  return {
    kind: 'task',
    title: overrides.id,
    description: null,
    person: null,
    status: 'active',
    priority: { level: 'normal', source: 'default', pressureAllowed: false, pressureLevel: 'none' },
    timeSpec: { kind: 'due_by', dueAt: '2026-09-13T12:00:00.000Z', endAt: null, remindAt: null, allDay: false, timezone: 'UTC' },
    currentAckState: 'not_seen',
    postponedUntil: null,
    createdAt: '2026-09-01T09:00:00.000Z',
    updatedAt: '2026-09-01T09:00:00.000Z',
    confirmedAt: '2026-09-01T09:00:00.000Z',
    completedAt: null,
    droppedAt: null,
    ...overrides,
    id: overrides.id,
  } as Commitment;
}

function withPriority(id: string, level: 'low' | 'normal' | 'high', extra: Partial<Commitment> = {}) {
  return item({
    id,
    priority: { level, source: 'default', pressureAllowed: false, pressureLevel: 'none' } as Commitment['priority'],
    ...extra,
  });
}

beforeEach(() => {
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  // An empty day is not an unanswered one. `nextStepReviewService` returns
  // `state: 'empty'` with a null step, and `getPlan` returns `null` when the
  // date has no plan — so both sources *answer*. Left unmocked they failed
  // instead, and Today may not call a day empty on a source it never heard
  // from (F5). A case that wants a recommendation or a plan overrides these.
  jest.spyOn(nextStepEndpoints, 'getNextStep').mockResolvedValue({
    success: true, participantId: USER.uid,
    recommendation: { version: 'v1', proposalId: 'next-step-empty', state: 'empty', locale: 'en', primaryStep: null, explanation: null },
  } as never);
  jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue(null as never);
  jest.spyOn(consentEndpoints, 'getConsents').mockResolvedValue(consentsFixture as never);
});

afterEach(() => {
  mockDeviceZone = null;
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
});

async function show(items: Commitment[], extra?: React.ReactNode) {
  jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items } as never);
  const view = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}><TodayScreen />{extra}</QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('query-loading')).toBeNull());
  return view;
}

/**
 * Every group starts open (owner decision 2026-12-10). A case about the rows
 * inside them says so here, and opens one that is not.
 */
async function openGroups() {
  for (const kind of ['should', 'nice']) {
    const toggle = screen.queryByTestId(`today-group-${kind}-toggle`);
    if (toggle?.props.accessibilityState.expanded === false) await fireEvent.press(toggle);
  }
}

/**
 * Records the screen's timers without `jest.spyOn`: a spy taken over the
 * fake clock is restored again by `restoreAllMocks` after the clock is gone,
 * and leaves every later case on a dead `setTimeout`.
 */
function watchTimers() {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const set: Array<{ ms: unknown; id: unknown }> = [];
  const cleared: unknown[] = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    const id = (realSet as (...args: unknown[]) => unknown)(fn, ms, ...rest);
    set.push({ ms, id });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: unknown) => { cleared.push(id); return (realClear as (id: unknown) => void)(id); }) as unknown as typeof clearTimeout;
  return { set, cleared, restore: () => { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; } };
}

describe('the day comes from the account', () => {
  it('keeps a crowded day short and provides the complete list', async () => {
    await show(Array.from({ length: 40 }, (_, index) => withPriority(`crowded-${index}`, 'high')));
    expect(within(screen.getByTestId('today-group-must')).getAllByTestId(/^today-item-/)).toHaveLength(3);
    expect(screen.getByTestId('today-group-must-all').props.accessibilityLabel).toContain(en.xCommitments);
  });

  it('shows what the server sent, in the groups the user chose', async () => {
    await show([withPriority('m', 'high'), withPriority('m2', 'high'), withPriority('s', 'normal'), withPriority('n', 'low')]);
    // The top item is the primary card (Round 2): shown once, there, and
    // taken out of its group. The rest sit in the groups the user chose.
    expect(within(screen.getByTestId('today-primary')).getByTestId('today-item-m')).toBeTruthy();
    expect(within(screen.getByTestId('today-group-must')).getByTestId('today-item-m2')).toBeTruthy();
    expect(within(screen.getByTestId('today-group-must')).queryByTestId('today-item-m')).toBeNull();
    expect(screen.queryByTestId('today-group-should')).not.toBeNull();
    expect(screen.queryByTestId('today-group-nice')).not.toBeNull();
  });

  it('shows the empty state when the account has nothing today', async () => {
    await show([]);
    expect(screen.queryByText(en.emptyTitle)).not.toBeNull();
    expect(screen.queryByTestId('today-group-must')).toBeNull();
  });

  it('offers a retry rather than a blank screen when the list fails', async () => {
    jest.spyOn(commitmentEndpoints, 'listToday').mockRejectedValue(new Error('offline'));
    await render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <AppProvider>
          <AuthProvider repository={repository} isDevBundle={false}>
            <QueryClientProvider client={client}><TodayScreen /></QueryClientProvider>
          </AuthProvider>
        </AppProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId('query-loading')).toBeNull());
    expect(screen.queryByTestId('today-group-must')).toBeNull();
  });
});

// V3-F08-03: «بعدين» showed 2 of 4 coming items and never said there were more.
describe('later says how many it does not show', () => {
  const ahead = (id: string, day: number) => item({
    id, timeSpec: { kind: 'due_by', dueAt: `2099-03-${String(day).padStart(2, '0')}T12:00:00.000Z`, endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } as Commitment['timeSpec'],
  });

  it('counts the rest beside the link to the week', async () => {
    jest.spyOn(commitmentEndpoints, 'listUpcoming').mockResolvedValue({ items: [1, 2, 3, 4, 5].map((day) => ahead(`later-${day}`, day + 10)) } as never);
    await show([item({ id: 'today-one' })]);
    await waitFor(() => expect(screen.queryByTestId('today-later')).not.toBeNull());
    expect(screen.getByTestId('today-later-more').props.children).toBe('and 2 more');
    expect(screen.queryByTestId('today-later-all')).not.toBeNull();
  });

  it('says nothing more when every coming item is shown', async () => {
    jest.spyOn(commitmentEndpoints, 'listUpcoming').mockResolvedValue({ items: [ahead('later-1', 11)] } as never);
    await show([item({ id: 'today-one' })]);
    await waitFor(() => expect(screen.queryByTestId('today-later')).not.toBeNull());
    expect(screen.queryByTestId('today-later-more')).toBeNull();
  });
});

describe('ranking', () => {
  it('orders by rank inside a group', async () => {
    await show([
      { ...withPriority('third', 'high'), rank: 2, reasonCodes: [] } as Commitment,
      { ...withPriority('first', 'high'), rank: 0, reasonCodes: [] } as Commitment,
      { ...withPriority('second', 'high'), rank: 1, reasonCodes: [] } as Commitment,
    ]);
    // Sent out of order on purpose: the rank decides, not the array. Rank 0
    // is the primary card; the group holds the rest in rank order.
    expect(within(screen.getByTestId('today-primary')).getByTestId('today-item-first')).toBeTruthy();
    const order = within(screen.getByTestId('today-group-must'))
      .getAllByTestId(/^today-item-/)
      .map((node) => node.props.testID);
    expect(order).toEqual(['today-item-second', 'today-item-third']);
    expect(screen.getAllByTestId(/^today-item-/).map((n) => n.props.testID))
      .toEqual(['today-item-first', 'today-item-second', 'today-item-third']);
  });

  it('never lifts a Nice above a Must, whatever its rank', async () => {
    // The claim this screen rests on. Rank 0 on a Nice and rank 5 on a Must:
    // the Must still comes first, because the group is the user's own answer
    // and the rank only orders items inside it.
    await show([
      { ...withPriority('nice-urgent', 'low'), rank: 0, reasonCodes: ['overdue'] } as Commitment,
      { ...withPriority('must-later', 'high'), rank: 5, reasonCodes: ['due_today'] } as Commitment,
    ]);
    await openGroups();
    // The Must is the primary card — not the rank-0 Nice — and the Nice sits
    // in its own group underneath, not in the Must's place.
    expect(within(screen.getByTestId('today-primary')).getByTestId('today-item-must-later')).toBeTruthy();
    expect(screen.queryByTestId('today-group-must')).toBeNull();
    expect(within(screen.getByTestId('today-group-nice')).getByTestId('today-item-nice-urgent')).toBeTruthy();
    // And the Must is rendered above the Nice, rank notwithstanding.
    expect(screen.getAllByTestId(/^today-item-/).map((n) => n.props.testID))
      .toEqual(['today-item-must-later', 'today-item-nice-urgent']);
  });

  it('marks an importance the user did not state', async () => {
    await show([
      item({ id: 'guessed', priority: { level: 'high', source: 'inferred', pressureAllowed: false, pressureLevel: 'none' } as Commitment['priority'] }),
      item({ id: 'stated', priority: { level: 'high', source: 'user_explicit', pressureAllowed: false, pressureLevel: 'none' } as Commitment['priority'] }),
    ]);
    expect(screen.queryByTestId('today-estimated-guessed')).not.toBeNull();
    expect(screen.queryByTestId('today-estimated-stated')).toBeNull();
  });
});

describe('the why-first line', () => {
  it('appears exactly once, on the top card', async () => {
    await show([
      { ...withPriority('first', 'high'), rank: 0, reasonCodes: ['overdue'] } as Commitment,
      { ...withPriority('second', 'high'), rank: 1, reasonCodes: ['due_today'] } as Commitment,
      { ...withPriority('third', 'normal'), rank: 2, reasonCodes: ['user_must'] } as Commitment,
    ]);
    // `getAllByTestId` would find every one; there must be exactly one.
    expect(screen.getAllByTestId('today-why-first')).toHaveLength(1);
    expect(screen.queryByText(`Why first: ${en.todayWhyOverdue}`)).not.toBeNull();
  });

  it('joins two reasons, deadline first', async () => {
    await show([
      { ...withPriority('top', 'high'), rank: 0, reasonCodes: ['overdue', 'user_must'] } as Commitment,
    ]);
    // The lead once, then both reasons. Not "Why first: … · Why first: …".
    expect(screen.queryByText(`Why first: ${en.todayWhyOverdue} · ${en.todayWhyMust}`)).not.toBeNull();
  });

  it('appears on nobody when the top card has nothing to say', async () => {
    // An item whose reason is "it is simply next" gets no line, rather than a
    // filler one.
    await show([{ ...withPriority('top', 'high'), rank: 0, reasonCodes: [] } as Commitment]);
    expect(screen.queryByTestId('today-why-first')).toBeNull();
  });
});

describe('a time that has passed', () => {
  it('is still shown, and is not a failure state', async () => {
    // There is no "overdue" in this product, and nothing is red anywhere.
    await show([item({ id: 'past', timeSpec: { kind: 'due_by', dueAt: '2020-01-01T09:00:00.000Z', endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } })]);
    expect(screen.queryByTestId('today-item-past')).not.toBeNull();
    expect(screen.queryByTestId('today-time-past')).not.toBeNull();
  });

  it('shows a time for an item that has one, and a placeholder for one that does not', async () => {
    await show([
      item({ id: 'timed' }),
      item({ id: 'untimed', timeSpec: { kind: 'unscheduled', dueAt: null, endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } }),
    ]);
    await openGroups();
    expect(screen.getByTestId('today-time-untimed').props.children).toBe(en.noTimeYet);
  });
});

describe('finished items', () => {
  it('are listed without a tap, out of the live groups, and fold', async () => {
    await show([
      item({ id: 'done', status: 'completed' }),
      item({ id: 'dropped', status: 'dropped' }),
      withPriority('live', 'normal'),
    ]);
    expect(screen.queryByTestId('today-group-finished')).not.toBeNull();
    // Nothing on Today starts folded (owner decision 2026-12-10).
    expect(within(screen.getByTestId('today-group-finished')).getByTestId('today-finished-done')).toBeTruthy();
    expect(screen.queryByTestId('today-item-live')).not.toBeNull();
    await fireEvent.press(screen.getByTestId('today-finished-toggle'));
    expect(screen.queryByTestId('today-finished-done')).toBeNull();
  });

  it('do not count towards the open total, and neither does the step already on top', async () => {
    await show([item({ id: 'done', status: 'completed' }), withPriority('top', 'high'), withPriority('b', 'normal'), withPriority('c', 'low')]);
    expect(screen.getByTestId('today-count').props.children).toContain('2');
  });
});

describe('what the screen no longer invents', () => {
  it('marks a deadline at its time, with no extent', async () => {
    // `mapExtractionToCommand` only ever emits `due_by` or `unscheduled`, so
    // every commitment here is a point in time. The design prototype's `dur`
    // field was fiction; a block sized by it would tell the user they said how
    // long something takes when they only said when it was due. So the mark is
    // one time, never a range.
    await show([item({ id: 'timed', timeSpec: { kind: 'due_by', dueAt: '2026-09-13T12:00:00.000Z', endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } })]);
    const mark = String(screen.getByTestId('today-time-timed').props.children);
    expect(mark).not.toMatch(/[–—]|\s-\s/);
  });

  it('reads the day from the account, never from the design seed', async () => {
    // The migration this screen exists for (#173). A re-introduced seed import
    // would make the screen green in tests and wrong on a device.
    const source = readFileSync(join(__dirname, '..', 'TodayScreen.tsx'), 'utf8');
    expect(source).not.toMatch(/state\/seed/);
  });
});

describe('the why-first line in every language', () => {
  /**
   * UC-2.8 (#169) asks for exactly one "why first" line in each of ar, he and
   * en. Every other test here renders in English, so a key missing from one
   * locale would pass all of them and ship a card that explains itself to
   * English speakers and nobody else.
   *
   * ── Hebrew is one of them now ────────────────────────────────────
   *
   * It could not be until UC-2.R5. `Lang` was `'ar' | 'en'` and
   * `resolveLanguage` sent every other tag to English, so listing `he` here
   * would have rendered an English screen under a Hebrew label — a green test
   * and evidence of nothing. Hebrew is a selectable language with a font face
   * of its own now, so the row below renders the Hebrew card and reads it.
   *
   * The language comes from the device locale, which `AppProvider` resolves
   * through `systemLanguageTag`, so mocking that is the whole switch.
   */
  const LOCALES: Record<string, Record<string, string>> = {
    ar: ar as unknown as Record<string, string>,
    en: en as unknown as Record<string, string>,
    he: he as unknown as Record<string, string>,
  };

  for (const [tag, strings] of Object.entries(LOCALES)) {
    it(`${tag}: exactly one card explains itself, in ${tag}`, async () => {
      jest.spyOn(language, 'systemLanguageTag').mockReturnValue(tag);
      await show([
        { ...withPriority('first', 'high'), rank: 0, reasonCodes: ['overdue', 'user_must'] } as Commitment,
        { ...withPriority('second', 'high'), rank: 1, reasonCodes: ['due_today'] } as Commitment,
      ]);

      expect(screen.getAllByTestId('today-why-first')).toHaveLength(1);
      // The whole line: the lead said once, then both reasons.
      expect(String(screen.getByTestId('today-why-first').props.children)).toBe(
        strings.todayWhyLead!.replace(
          '{reasons}',
          `${strings.todayWhyOverdue!} · ${strings.todayWhyMust!}`,
        ),
      );
    });
  }
});

describe('done and not-now, from the row (#173 steps 3, 8)', () => {
  function actOn() {
    return jest.spyOn(commitmentEndpoints, 'actOnCommitment').mockResolvedValue({
      data: { success: true, id: 'm', commitment: withPriority('m', 'high') },
      etag: 'W/"v2"',
    } as never);
  }

  /** `top` is the primary card; `m` stays a row in the Must group. */
  const rowAndPrimary = () => [
    { ...withPriority('top', 'high'), rank: 0, reasonCodes: [] } as Commitment,
    { ...withPriority('m', 'high'), rank: 1, reasonCodes: [] } as Commitment,
  ];

  it('a swipe action completes the commitment', async () => {
    const act = actOn();
    await show(rowAndPrimary());
    await fireEvent.press(screen.getByTestId('today-swipe-m-complete'));
    await releaseHeld();
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]![1]).toBe('complete');
  });

  it('a swipe action postpones it by an hour, with a real instant', async () => {
    const act = actOn();
    const before = Date.now();
    await show(rowAndPrimary());
    await fireEvent.press(screen.getByTestId('today-swipe-m-postpone'));
    await releaseHeld();
    await waitFor(() => expect(act).toHaveBeenCalled());

    expect(act.mock.calls[0]![1]).toBe('postpone');
    const until = Date.parse((act.mock.calls[0]![2] as { postponedUntil: string }).postponedUntil);
    // A real transition, not a toast: the server is told when to bring it back.
    expect(until).toBeGreaterThan(before + 59 * 60 * 1000);
    expect(until).toBeLessThan(before + 61 * 60 * 1000);
  });

  it('the same two are reachable without a swipe', async () => {
    // A swipe is invisible to a screen reader and impossible with a switch
    // control. Anything reachable by swiping has to be reachable here.
    const act = actOn();
    await show(rowAndPrimary());
    const row = screen.getByTestId('today-item-m');
    expect((row.props.accessibilityActions ?? []).map((a: { name: string }) => a.name))
      .toEqual(['complete', 'postpone']);

    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'complete' } });
    await releaseHeld();
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]![1]).toBe('complete');
  });

  it('offers neither on something already finished', async () => {
    // A control that cannot succeed is worse than an absent one.
    await show([item({ id: 'done', status: 'completed' })]);
    await waitFor(() => expect(screen.queryByTestId('today-finished-done')).not.toBeNull());
    expect(screen.queryByTestId('today-swipe-done-complete')).toBeNull();
  });

  it('the primary card offers the same two, as buttons', async () => {
    const act = actOn();
    await show([withPriority('m', 'high')]);
    expect(screen.queryByTestId('today-swipe-m-complete')).toBeNull();
    await fireEvent.press(screen.getByTestId('today-primary-complete'));
    await releaseHeld();
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]![1]).toBe('complete');
  });

  it('declares the assistive actions from the same list the swipe uses', async () => {
    // Two declarations drift, and the failure is a row completable by swipe and
    // not by VoiceOver — which nobody sees until somebody who needs it does.
    await show(rowAndPrimary());
    const labels = (screen.getByTestId('today-item-m').props.accessibilityActions ?? [])
      .map((a: { label: string }) => a.label);
    expect(labels).toEqual([en.rowComplete, en.rowPostpone]);
    expect(screen.queryByTestId('today-swipe-m-complete')).not.toBeNull();
    expect(screen.queryByTestId('today-swipe-m-postpone')).not.toBeNull();
  });
});


describe('Round 3 progressive density', () => {
  it('keeps one primary, previews at most four slots, and only lists unpreviewed tasks below', async () => {
    const records = ['primary', 'second', 'third', 'fourth', 'overflow'].map(id => withPriority(id, id === 'primary' ? 'high' : 'normal'));
    jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue({
      date: '2026-09-23', timezone: 'UTC', status: 'accepted', generation: 1, inputDigest: '',
      generatedAt: '2026-09-23T00:00:00Z', acceptedAt: '2026-09-23T00:00:00Z',
      explanation: { text: '', locale: 'en', source: 'template' }, edited: false, unscheduled: [],
      scheduled: records.map((record, i) => ({ itemId: record.id, title: record.title, startsAt: `2026-09-23T0${i + 4}:00:00Z`, endsAt: `2026-09-23T0${i + 4}:30:00Z`, blockId: null })),
      protections: [],
    });
    await show(records);
    await waitFor(() => expect(screen.queryByTestId('today-plan-preview')).not.toBeNull());
    await openGroups();
    expect(screen.getAllByTestId(/^today-plan-preview-/)).toHaveLength(4);
    expect(screen.getAllByTestId(/^today-item-/).map(node => node.props.testID)).toEqual(['today-item-primary', 'today-item-overflow']);
    expect(screen.queryByTestId('today-plan-preview-overflow')).toBeNull();
    // The plan comes after the open items (owner decision 2026-12-10), and
    // before what comes later and what is finished.
    expect(screen.getAllByTestId(/^(today-primary|today-plan-card|today-group-should|today-item-overflow|today-group-finished)$/).map(node => node.props.testID))
      .toEqual(['today-primary', 'today-group-should', 'today-item-overflow', 'today-plan-card']);
  });
});

/*
 * CA2.6 (owner decision 2026-11-19): a plan that was only proposed takes no
 * rows out of «لازم» / «يفضّل». The preview lines show it, and the items stay
 * rows with their done circle, swipe and tap. Only an accepted plan moves them.
 */
describe('a proposed plan keeps its items as rows (CA2.6)', () => {
  it('previews the proposed slots but leaves every item in its group', async () => {
    const records = ['primary', 'second', 'third'].map(id => withPriority(id, id === 'primary' ? 'high' : 'normal'));
    jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue({
      date: '2026-09-23', timezone: 'UTC', status: 'proposed', generation: 1, inputDigest: '',
      generatedAt: '2026-09-23T00:00:00Z', acceptedAt: null,
      explanation: { text: '', locale: 'en', source: 'template' }, edited: false, unscheduled: [],
      scheduled: records.map((record, i) => ({ itemId: record.id, title: record.title, startsAt: `2026-09-23T0${i + 4}:00:00Z`, endsAt: `2026-09-23T0${i + 4}:30:00Z`, blockId: null })),
      protections: [],
    });
    await show(records);
    await waitFor(() => expect(screen.queryByTestId('today-plan-preview')).not.toBeNull());
    await openGroups();
    // Three: a group draws at most three rows before «كل», and all three fit.
    expect(screen.getAllByTestId(/^today-plan-preview-/)).toHaveLength(3);
    const rows = screen.getAllByTestId(/^today-item-/).map(node => node.props.testID);
    for (const id of ['primary', 'second', 'third']) expect(rows).toContain(`today-item-${id}`);
  });
});

/**
 * UAT round 6 N-h (app 73b3e4dc): «اليوم الساعة 8 المسا لازم أحضّر العشا»,
 * confirmed at 20:00, planned as «أحضّر العشا 20:00–20:30 ثابت», plan
 * accepted — and Today's plan card still said «ما في إشي إله وقت اليوم».
 * A commitment pinned to a time is in the plan's `fixed`, not `scheduled`.
 *
 * The slots are built from the real clock, one ahead of it and one behind,
 * so each case reads the same whenever it runs.
 */
describe('the plan card counts what is pinned to a time (UAT round 6, N-h)', () => {
  const HOUR = 3_600_000;
  const slot = (itemId: string, fromNowMs: number) => ({
    itemId, title: itemId, blockId: null,
    startsAt: new Date(Date.now() + fromNowMs).toISOString(),
    endsAt: new Date(Date.now() + fromNowMs + HOUR / 2).toISOString(),
  });
  const acceptedPlan = (fixed: ReturnType<typeof slot>[]) => ({
    date: '2026-09-27', timezone: 'UTC', status: 'accepted' as const, generation: 1, inputDigest: '',
    generatedAt: new Date(Date.now() - 3 * HOUR).toISOString(), acceptedAt: new Date(Date.now() - 3 * HOUR).toISOString(),
    explanation: { text: '', locale: 'en' as const, source: 'template' as const }, edited: false, unscheduled: [],
    scheduled: [], fixed, protections: [],
  });

  it('an accepted plan whose one row is fixed says it has one thing, and previews it as next', async () => {
    jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue(acceptedPlan([slot('dinner', 2 * HOUR)]));
    await show([item({ id: 'dinner', timeSpec: { kind: 'scheduled_event', dueAt: new Date(Date.now() + 2 * HOUR).toISOString(), endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } })]);
    await waitFor(() => expect(screen.queryByTestId('today-plan-preview')).not.toBeNull());
    expect(screen.getByTestId('today-plan-summary')).toHaveTextContent('One thing has a time today');
    const row = screen.getByTestId('today-plan-preview-dinner');
    expect(within(row).getByText(en.planPreviewNext)).toBeTruthy();
  });

  it('after the fixed row has ended it still counts, but is no longer called next', async () => {
    jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue(acceptedPlan([slot('dinner', -2 * HOUR)]));
    await show([item({ id: 'dinner', timeSpec: { kind: 'scheduled_event', dueAt: new Date(Date.now() - 2 * HOUR).toISOString(), endAt: null, remindAt: null, allDay: false, timezone: 'UTC' } })]);
    await waitFor(() => expect(screen.queryByTestId('today-plan-preview')).not.toBeNull());
    expect(screen.getByTestId('today-plan-summary')).toHaveTextContent('One thing has a time today');
    const row = screen.getByTestId('today-plan-preview-dinner');
    expect(within(row).queryByText(en.planPreviewNext)).toBeNull();
    expect(within(row).getByText(en.planPreviewPlanned)).toBeTruthy();
  });

  it('a truly empty accepted plan keeps the honest empty line', async () => {
    jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue(acceptedPlan([]));
    await show([withPriority('open', 'normal')]);
    await waitFor(() => expect(screen.queryByTestId('today-plan-summary')).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId('today-plan-summary')).toHaveTextContent('Nothing needed a time today'));
  });
});

/** Where the app would go next, rendered where a test can read it. */
function ScreenProbe() {
  const { s } = useApp();
  return <Txt testID="screen-probe">{s.screen}</Txt>;
}

describe('the top card during quiet hours is not quiet mode (UAT round 3, N12)', () => {
  async function showSilenced(response: unknown) {
    jest.spyOn(nextStepEndpoints, 'getNextStep').mockResolvedValue(response as never);
    jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items: [withPriority('a', 'high')] } as never);
    await render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <AppProvider>
          <AuthProvider repository={repository} isDevBundle={false}>
            <QueryClientProvider client={client}><TodayScreen /><ScreenProbe /></QueryClientProvider>
          </AuthProvider>
        </AppProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId('today-quiet')).not.toBeNull());
  }

  /** The profile the route read `until` on, in `timezone`. */
  function profileIn(timezone: string) {
    jest.spyOn(profileEndpoints, 'getProfile').mockResolvedValue({
      ...profileFixture, routine: { ...profileFixture.routine, timezone },
    } as never);
  }

  it('hides a cached quiet-hours promise as soon as recommendation consent is revoked', async () => {
    await showSilenced(quietHoursFixture);
    await act(async () => {
      client.setQueryData(queryKeys.consents(USER.uid), {
        ...consentsFixture,
        recommendations: { ...consentsFixture.recommendations, state: 'declined' },
      });
    });
    await waitFor(() => expect(screen.queryByTestId('today-quiet')).toBeNull());
  });

  it('says when suggestions come back, offers no "turn it off", and links to where quiet hours are set', async () => {
    // The real route's answer at 00:30 inside 22:30–07:30, phone and profile in one zone.
    mockDeviceZone = 'Asia/Jerusalem';
    profileIn('Asia/Jerusalem');
    await showSilenced(quietHoursFixture);
    await waitFor(() => expect(within(screen.getByTestId('today-quiet'))
      .queryByText(fill(en.todayQuietHoursUntil, { time: ltr('07:30') }))).not.toBeNull());
    const card = within(screen.getByTestId('today-quiet'));
    expect(card.queryByText(en.todayQuietModeOn)).toBeNull();
    expect(card.queryByText(fill(en.todayQuietHoursUntil, { time: ltr('07:30') }))).not.toBeNull();
    expect(screen.queryByTestId('today-quiet-trust')).toBeNull();
    await fireEvent.press(screen.getByTestId('today-quiet-hours'));
    await waitFor(() => expect(screen.getByTestId('screen-probe').props.children).toBe('notificationsSettings'));
  });

  /*
   * FZ2 review M4. `until` is on the profile's clock. A person whose profile
   * is Tokyo, travelling with the phone in Delhi, read «07:30» when the
   * suggestions came back at 04:00 on the phone. Zones with no clock change.
   */
  it('says the end on the phone\u2019s clock when the profile is in another zone', async () => {
    mockDeviceZone = 'Asia/Kolkata';
    profileIn('Asia/Tokyo');
    await showSilenced(quietHoursFixture);
    const card = within(screen.getByTestId('today-quiet'));
    await waitFor(() => expect(card.queryByText(fill(en.todayQuietHoursUntil, { time: ltr('04:00') }))).not.toBeNull());
    expect(card.queryByText(fill(en.todayQuietHoursUntil, { time: ltr('07:30') }))).toBeNull();
  });

  it('says no hour at all until it knows which clock `until` is on', async () => {
    mockDeviceZone = 'Asia/Kolkata';
    jest.spyOn(profileEndpoints, 'getProfile').mockReturnValue(new Promise(() => undefined) as never);
    await showSilenced(quietHoursFixture);
    const card = within(screen.getByTestId('today-quiet'));
    expect(card.queryByText(en.todayQuietHours)).not.toBeNull();
    expect(card.queryByText(fill(en.todayQuietHoursUntil, { time: ltr('07:30') }))).toBeNull();
  });

  it('asks again when quiet hours end while Today is open, and the quiet card goes', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-28T22:29:30.000Z') });
    try {
      mockDeviceZone = 'UTC';
      profileIn('UTC');
      const getNext = jest.spyOn(nextStepEndpoints, 'getNextStep')
        .mockResolvedValueOnce({ ...quietHoursFixture, exposure: { allowed: false, reason: 'quiet_hours', until: '22:30' } } as never)
        .mockResolvedValue({
          success: true, participantId: USER.uid,
          recommendation: { version: 'v1', proposalId: 'next-step-empty', state: 'empty', locale: 'en', primaryStep: null, explanation: null },
        } as never);
      jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items: [withPriority('a', 'high')] } as never);
      await render(
        <SafeAreaProvider initialMetrics={METRICS}>
          <AppProvider>
            <AuthProvider repository={repository} isDevBundle={false}>
              <QueryClientProvider client={client}><TodayScreen /></QueryClientProvider>
            </AuthProvider>
          </AppProvider>
        </SafeAreaProvider>,
      );
      await waitFor(() => expect(screen.queryByText(fill(en.todayQuietHoursUntil, { time: ltr('22:30') }))).not.toBeNull());
      const before = getNext.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(45_000); });
      await waitFor(() => expect(screen.queryByTestId('today-quiet')).toBeNull());
      expect(getNext.mock.calls.length).toBeGreaterThan(before);
    } finally {
      jest.useRealTimers();
    }
  });

  /** Today with quiet hours until 22:30 UTC, rendered at 22:29:30 under fake timers. */
  async function showQuietUntil2230(then: 'empty' | 'fail-once') {
    mockDeviceZone = 'UTC';
    profileIn('UTC');
    const empty = {
      success: true, participantId: USER.uid,
      recommendation: { version: 'v1', proposalId: 'next-step-empty', state: 'empty', locale: 'en', primaryStep: null, explanation: null },
    };
    const getNext = jest.spyOn(nextStepEndpoints, 'getNextStep')
      .mockResolvedValueOnce({ ...quietHoursFixture, exposure: { allowed: false, reason: 'quiet_hours', until: '22:30' } } as never);
    if (then === 'fail-once') getNext.mockRejectedValueOnce(new Error('offline'));
    getNext.mockResolvedValue(empty as never);
    jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items: [withPriority('a', 'high')] } as never);
    const view = await render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <AppProvider>
          <AuthProvider repository={repository} isDevBundle={false}>
            <QueryClientProvider client={client}><TodayScreen /></QueryClientProvider>
          </AuthProvider>
        </AppProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.queryByText(fill(en.todayQuietHoursUntil, { time: ltr('22:30') }))).not.toBeNull());
    return { getNext, view };
  }

  /* POLISH-MOBILE review m4: nothing is asked before the end, and an unmounted Today asks nothing. */
  it('asks nothing before quiet hours end, and nothing once Today is gone', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-28T22:29:30.000Z') });
    try {
      const { getNext, view } = await showQuietUntil2230('empty');
      const before = getNext.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(20_000); });
      expect(getNext.mock.calls.length).toBe(before);
      await view.unmount();
      await act(async () => { jest.advanceTimersByTime(120_000); });
      expect(getNext.mock.calls.length).toBe(before);
    } finally {
      jest.useRealTimers();
    }
  });

  /* POLISH-MOBILE review m6: a failed ask at the end is tried once more. */
  it('tries once more when the ask at the end fails', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-28T22:29:30.000Z') });
    try {
      const { getNext } = await showQuietUntil2230('fail-once');
      const before = getNext.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(45_000); });
      await waitFor(() => expect(getNext.mock.calls.length).toBe(before + 1));
      expect(screen.queryByTestId('today-quiet')).not.toBeNull();
      await act(async () => { jest.advanceTimersByTime(60_000); });
      await waitFor(() => expect(screen.queryByTestId('today-quiet')).toBeNull());
      expect(getNext.mock.calls.length).toBe(before + 2);
    } finally {
      jest.useRealTimers();
    }
  });

  /* Review n3: an ask that fails after Today has closed schedules no retry. */
  it('does not retry for a Today that has closed while the ask was out', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-28T22:29:30.000Z') });
    try {
      const { getNext, view } = await showQuietUntil2230('empty');
      let fail: (error: Error) => void = () => undefined;
      getNext.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }) as never);
      const before = getNext.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(45_000); });
      expect(getNext.mock.calls.length).toBe(before + 1);
      await view.unmount();
      await act(async () => { fail(new Error('offline')); });
      await act(async () => { jest.advanceTimersByTime(120_000); });
      expect(getNext.mock.calls.length).toBe(before + 1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('quiet mode keeps its own words and the way to turn it off', async () => {
    await showSilenced({ ...quietHoursFixture, exposure: { allowed: false, reason: 'quiet_mode' } });
    expect(within(screen.getByTestId('today-quiet')).queryByText(en.todayQuietModeOn)).not.toBeNull();
    expect(screen.queryByTestId('today-quiet-trust')).not.toBeNull();
    expect(screen.queryByTestId('today-quiet-hours')).toBeNull();
  });

  it('the operator\u2019s pause is neither, and offers nothing to switch', async () => {
    await showSilenced({ ...quietHoursFixture, exposure: { allowed: false, reason: 'kill_switch_active' } });
    const card = within(screen.getByTestId('today-quiet'));
    expect(card.queryByText(en.todayQuietModeOn)).toBeNull();
    expect(card.queryByText(en.todayNextPaused)).not.toBeNull();
    expect(screen.queryByTestId('today-quiet-trust')).toBeNull();
    expect(screen.queryByTestId('today-quiet-hours')).toBeNull();
  });
});

/**
 * The Stitch Today (2026-10-02): what the first screen holds, how the folded
 * groups open, a match drawn as a match, and «مش هلّق» asking when.
 */
describe('Stitch Today', () => {
  function actOnStitch() {
    return jest.spyOn(commitmentEndpoints, 'actOnCommitment').mockResolvedValue({
      data: { success: true, id: 'top', commitment: withPriority('top', 'high') },
      etag: 'W/"v2"',
    } as never);
  }

  it('opens «مهم» and «حلو», and folds one, on a tap, to a line that names the first item and how many more', async () => {
    await show([
      withPriority('top', 'high'),
      withPriority('s1', 'normal', { title: 'Call mum' }),
      withPriority('s2', 'normal'),
      withPriority('n1', 'low'),
    ]);
    // All of it is there without a tap (owner decision 2026-12-10).
    const toggle = screen.getByTestId('today-group-should-toggle');
    expect(toggle.props.accessibilityState.expanded).toBe(true);
    expect(within(screen.getByTestId('today-group-should')).getByTestId('today-item-s1')).toBeTruthy();
    expect(within(screen.getByTestId('today-group-should')).getByTestId('today-item-s2')).toBeTruthy();
    expect(within(screen.getByTestId('today-group-nice')).getByTestId('today-item-n1')).toBeTruthy();

    await fireEvent.press(toggle);
    expect(screen.queryByTestId('today-item-s1')).toBeNull();
    expect(screen.getByTestId('today-group-should-toggle').props.accessibilityState.expanded).toBe(false);
    expect(String(screen.getByTestId('today-group-should-preview').props.children)).toContain('Call mum');
    expect(String(screen.getByTestId('today-group-should-preview').props.children)).toContain('+1');
    // Folding one leaves the other as it was.
    expect(screen.queryByTestId('today-item-n1')).not.toBeNull();

    await fireEvent.press(screen.getByTestId('today-group-should-toggle'));
    expect(screen.queryByTestId('today-item-s1')).not.toBeNull();
  });

  it('keeps «لازم» open: its rows are on the first screen without a tap', async () => {
    await show([withPriority('top', 'high', { rank: 0 }), withPriority('m', 'high', { rank: 1 })]);
    expect(screen.queryByTestId('today-group-must-toggle')).toBeNull();
    expect(within(screen.getByTestId('today-group-must')).getByTestId('today-item-m')).toBeTruthy();
  });

  it('draws a football match with a ball, not a completion circle', async () => {
    jest.spyOn(footballEndpoints, 'getFootballSettings').mockResolvedValue({
      success: true, providerConfigured: true, clubs: [], followedClubIds: [],
      fixtures: [{ commitmentId: 'match', homeTeamName: 'A', awayTeamName: 'B', kickoffUtc: '2026-09-13T18:00:00.000Z' }],
    } as never);
    await show([withPriority('top', 'high', { rank: 0 }), withPriority('match', 'high', { rank: 1 }), withPriority('m', 'high', { rank: 2 })]);
    await waitFor(() => expect(screen.queryByTestId('today-football-match')).not.toBeNull());
    expect(screen.queryByTestId('today-row-done-match')).toBeNull();
    expect(screen.getByTestId('today-item-match').props.accessibilityLabel).toContain(en.todayFootballMark);
    // An ordinary row keeps its circle.
    expect(screen.queryByTestId('today-row-done-m')).not.toBeNull();
    expect(screen.queryByTestId('today-football-m')).toBeNull();
  });

  it('CA2.1: a postponed item leaves the card until it comes back, and its row says when', async () => {
    // Due this morning, postponed an hour: the server keeps `dueAt` and sets
    // `postponedUntil` (QA audit de7fcb8, confirmed on device).
    const back = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await show([
      withPriority('away', 'high', { rank: 0, currentAckState: 'postponed', postponedUntil: back }),
      withPriority('next', 'normal', { rank: 1 }),
    ]);
    const card = screen.getByTestId('today-primary');
    expect(within(card).queryByTestId('today-item-away')).toBeNull();
    expect(within(card).getByTestId('today-item-next')).toBeTruthy();
    // Still on the day, in its group, saying when it is back.
    expect(within(screen.getByTestId('today-group-must')).getByTestId('today-item-away')).toBeTruthy();
    expect(screen.getByTestId('today-postponed-away').props.children).toContain(en.postponeReturn);
    expect(screen.getByTestId('today-item-away').props.accessibilityLabel).toContain(en.postponeReturn);
  });

  it('CA2.1: at its return time a postponed item comes back to the card without a refetch', async () => {
    jest.useFakeTimers({ now: Date.now(), advanceTimers: true });
    try {
      const back = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      await show([
        withPriority('away', 'high', { rank: 0, currentAckState: 'postponed', postponedUntil: back }),
        withPriority('next', 'normal', { rank: 1 }),
      ]);
      expect(within(screen.getByTestId('today-primary')).queryByTestId('today-item-away')).toBeNull();
      const fetches = (commitmentEndpoints.listToday as unknown as jest.Mock).mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(11 * 60 * 1000); });
      await waitFor(() => expect(within(screen.getByTestId('today-primary')).queryByTestId('today-item-away')).not.toBeNull());
      expect(screen.queryByTestId('today-postponed-away')).toBeNull();
      expect((commitmentEndpoints.listToday as unknown as jest.Mock).mock.calls.length).toBe(fetches);
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * QA v3 V3-F11-04, review of #874: the screen's own wiring of a step put off
   * with «مش هلّق». `composeToday` and `nextRecomposeAt` are tested alone;
   * this is the screen handing them the record — to the card, and to the
   * timer that brings the step back at its time without a refetch.
   */
  it('V3-F11-04: a step put off leaves the card, and comes back at its time without a refetch', async () => {
    jest.useFakeTimers({ now: Date.now(), advanceTimers: true });
    try {
      await show([withPriority('top', 'high', { rank: 0 }), withPriority('next', 'normal', { rank: 1 })]);
      expect(within(screen.getByTestId('today-primary')).getByTestId('today-item-top')).toBeTruthy();
      const until = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      await act(async () => { recordDeferredNextStep(client, USER.uid, 'top', until); });
      await waitFor(() => expect(within(screen.getByTestId('today-primary')).queryByTestId('today-item-top')).toBeNull());
      expect(within(screen.getByTestId('today-primary')).getByTestId('today-item-next')).toBeTruthy();
      // Still a row on the day: nothing is lost.
      expect(within(screen.getByTestId('today-group-must')).getByTestId('today-item-top')).toBeTruthy();
      const fetches = (commitmentEndpoints.listToday as unknown as jest.Mock).mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(11 * 60 * 1000); });
      await waitFor(() => expect(within(screen.getByTestId('today-primary')).queryByTestId('today-item-top')).not.toBeNull());
      expect((commitmentEndpoints.listToday as unknown as jest.Mock).mock.calls.length).toBe(fetches);
    } finally {
      jest.useRealTimers();
    }
  });

  it('V3-F11-04: leaving Today cancels the timer for a step put off', async () => {
    jest.useFakeTimers({ now: Date.now(), advanceTimers: true });
    const timers = watchTimers();
    try {
      const view = await show([withPriority('top', 'high', { rank: 0 }), withPriority('next', 'normal', { rank: 1 })]);
      const wait = 10 * 60 * 1000;
      await act(async () => { recordDeferredNextStep(client, USER.uid, 'top', new Date(Date.now() + wait).toISOString()); });
      await waitFor(() => expect(within(screen.getByTestId('today-primary')).queryByTestId('today-item-top')).toBeNull());
      // The screen's own timer: set for the step's time, plus its margin.
      const timer = timers.set.find(({ ms }) => typeof ms === 'number' && ms > wait - 5_000 && ms <= wait + 5_000);
      expect(timer).toBeDefined();
      await view.unmount();
      expect(timers.cleared).toContain(timer!.id);
    } finally {
      timers.restore();
      jest.useRealTimers();
    }
  });

  it('V3-F11-04: a step put off far ahead never sets a timer past the platform limit', async () => {
    jest.useFakeTimers({ now: Date.now(), advanceTimers: true });
    const timers = watchTimers();
    try {
      await show([withPriority('top', 'high', { rank: 0 }), withPriority('next', 'normal', { rank: 1 })]);
      const farAhead = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(); // past 2^31 ms
      await act(async () => { recordDeferredNextStep(client, USER.uid, 'top', farAhead); });
      await waitFor(() => expect(within(screen.getByTestId('today-primary')).queryByTestId('today-item-top')).toBeNull());
      // The screen did set one for it, at the limit and not past it.
      expect(timers.set.some(({ ms }) => ms === 2_147_483_647)).toBe(true);
      for (const { ms } of timers.set) {
        if (typeof ms === 'number') expect(ms).toBeLessThanOrEqual(2_147_483_647);
      }
    } finally {
      timers.restore();
      jest.useRealTimers();
    }
  });

  it('CA2.1: once its return time has passed, a postponed item is an ordinary row again', async () => {
    const past = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    await show([withPriority('back', 'high', { rank: 0, currentAckState: 'postponed', postponedUntil: past })]);
    expect(within(screen.getByTestId('today-primary')).getByTestId('today-item-back')).toBeTruthy();
    expect(screen.queryByTestId('today-postponed-back')).toBeNull();
  });

  it('«مش هلّق» on the card asks when — it does not move anything by itself', async () => {
    const act = actOnStitch();
    await show([withPriority('top', 'high')]);
    await fireEvent.press(screen.getByTestId('today-primary-postpone'));
    await waitFor(() => expect(screen.queryByTestId('postpone-sheet')).not.toBeNull());
    expect(screen.getByText(en.postponeTitle)).toBeTruthy();
    expect(act).not.toHaveBeenCalled();

    const before = Date.now();
    await fireEvent.press(screen.getByTestId('postpone-oneHour'));
    await releaseHeld();
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]![0]).toBe('top');
    expect(act.mock.calls[0]![1]).toBe('postpone');
    const until = Date.parse((act.mock.calls[0]![2] as { postponedUntil: string }).postponedUntil);
    expect(until).toBeGreaterThan(before + 59 * 60 * 1000);
    expect(until).toBeLessThan(before + 61 * 60 * 1000);
  });

  it('«خلصتها» on the card completes it', async () => {
    const act = actOnStitch();
    await show([withPriority('top', 'high')]);
    expect(screen.getByTestId('today-primary-complete').props.accessibilityLabel).toBe(en.nextStepDone);
    await fireEvent.press(screen.getByTestId('today-primary-complete'));
    await releaseHeld();
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]![1]).toBe('complete');
  });

  it('says the conflict line only when something clashes', async () => {
    await show([withPriority('top', 'high')]);
    expect(screen.queryByTestId('today-conflict')).toBeNull();
  });
});

/*
 * Lane E1 review round 1, item 2: an appointment that ends while Today is open
 * leaves it then, without a refetch and without a polling loop — the screen
 * schedules one recompute at the next end.
 */
describe('an appointment that ends while Today is open', () => {
  it('leaves the screen at its end', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-12T07:59:30.000Z') });
    try {
      mockDeviceZone = 'UTC';
      const listToday = jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items: [
        withPriority('meeting', 'high', {
          title: 'Team meeting',
          timeSpec: { kind: 'scheduled_event', dueAt: '2026-11-12T07:00:00.000Z', endAt: '2026-11-12T08:00:00.000Z', remindAt: null, allDay: false, timezone: 'UTC' },
        }),
        withPriority('report', 'high', { title: 'Write the report' }),
      ] } as never);
      await render(
        <SafeAreaProvider initialMetrics={METRICS}>
          <AppProvider>
            <AuthProvider repository={repository} isDevBundle={false}>
              <QueryClientProvider client={client}><TodayScreen /></QueryClientProvider>
            </AuthProvider>
          </AppProvider>
        </SafeAreaProvider>,
      );
      await waitFor(() => expect(screen.queryByTestId('today-item-meeting')).not.toBeNull());
      const fetches = listToday.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(45_000); });
      await waitFor(() => expect(screen.queryByTestId('today-item-meeting')).toBeNull());
      expect(screen.queryByTestId('today-item-report')).not.toBeNull();
      // Recomputed from what the screen already held: nothing was asked again.
      expect(listToday.mock.calls.length).toBe(fetches);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('an appointment in the cached plan that ends while Today is open (E1 review 2)', () => {
  it('leaves the plan preview and the plan count at its end', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-12T07:59:30.000Z') });
    try {
      mockDeviceZone = 'UTC';
      const meeting = withPriority('meeting', 'high', {
        title: 'Team meeting',
        timeSpec: { kind: 'scheduled_event', dueAt: '2026-11-12T07:00:00.000Z', endAt: '2026-11-12T08:00:00.000Z', remindAt: null, allDay: false, timezone: 'UTC' },
      });
      const getPlan = jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue({
        date: '2026-11-12', timezone: 'UTC', status: 'accepted', generation: 1, inputDigest: '',
        generatedAt: '2026-11-12T07:30:00Z', acceptedAt: '2026-11-12T07:30:00Z',
        explanation: { text: '', locale: 'en', source: 'template' }, edited: false, unscheduled: [],
        scheduled: [],
        fixed: [{ itemId: 'meeting', title: 'Team meeting', startsAt: '2026-11-12T07:00:00Z', endsAt: '2026-11-12T08:00:00Z', blockId: null }],
        protections: [],
      } as never);
      jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items: [meeting] } as never);
      await render(
        <SafeAreaProvider initialMetrics={METRICS}>
          <AppProvider>
            <AuthProvider repository={repository} isDevBundle={false}>
              <QueryClientProvider client={client}><TodayScreen /></QueryClientProvider>
            </AuthProvider>
          </AppProvider>
        </SafeAreaProvider>,
      );
      await waitFor(() => expect(screen.queryByTestId('today-plan-preview-meeting')).not.toBeNull());
      const planFetches = getPlan.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(45_000); });
      await waitFor(() => expect(screen.queryByTestId('today-plan-preview-meeting')).toBeNull());
      expect(screen.queryByTestId('today-item-meeting')).toBeNull();
      // The day is empty now: nothing open, and the plan places nothing.
      expect(screen.queryByText(en.emptyTitle)).not.toBeNull();
      expect(getPlan.mock.calls.length).toBe(planFetches);
    } finally {
      jest.useRealTimers();
    }
  });
});

/*
 * Review of lane A3: with mutations never paused, Done and Not now pressed
 * offline on Today failed at once — and nothing read the failure. The app's
 * bridge (`MutationFailureToasts`, in Root) now says it.
 */
describe('Today actions with no signal say they did not go through', () => {
  const rows = () => [
    { ...withPriority('top', 'high'), rank: 0, reasonCodes: [] } as Commitment,
    { ...withPriority('m', 'high'), rank: 1, reasonCodes: [] } as Commitment,
  ];
  const said: string[] = [];
  function ToastLine() {
    const { s } = useApp();
    React.useEffect(() => { if (s.toast) said.push(s.toast.text); }, [s.toast]);
    return s.toast ? <Txt testID="probe-toast">{s.toast.text}</Txt> : null;
  }

  it.each(['today-swipe-m-complete', 'today-swipe-m-postpone', 'today-primary-complete'])('%s', async (control) => {
    client = createAppQueryClient();
    said.length = 0;
    const sent = jest.spyOn(commitmentEndpoints, 'actOnCommitment').mockRejectedValue(new NetworkError('offline') as never);
    await show(rows(), <><MutationFailureToasts /><ToastLine /></>);
    await waitFor(() => expect(screen.queryByTestId(control)).not.toBeNull());
    onlineManager.setOnline(false);
    await fireEvent.press(screen.getByTestId(control));
    // Not now first asks, for at most 1.5 s, whether smart postpone is on.
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1), { timeout: 4_000 });
    await waitFor(() => expect(screen.queryByTestId('probe-toast')).not.toBeNull());
    expect(screen.getByTestId('probe-toast').props.children).toBe(en.errorsNetwork);
    // Said exactly once.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    expect(said).toEqual([en.errorsNetwork]);
    onlineManager.setOnline(true);
  }, 10_000);
});

/**
 * V3-F08-02: a failed refresh blanked the day. With the list already loaded,
 * a 500 on the next fetch replaced every row with «في إشي عنا ما ردّ» — the
 * person's day vanished until the server came back. The rows stay; the
 * failure is said above them, with Retry.
 */
describe('a refresh that fails after the day loaded', () => {
  it('keeps the rows and says the refresh failed, with retry', async () => {
    await show([item({ id: 'kept' })]);
    await waitFor(() => expect(screen.queryByTestId('today-item-kept')).not.toBeNull());
    jest.spyOn(commitmentEndpoints, 'listToday').mockRejectedValue(new ServerError('down', 500) as never);
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(screen.queryByTestId('today-refresh-failed')).not.toBeNull());
    expect(screen.queryByTestId('today-item-kept')).not.toBeNull();
    expect(screen.queryByTestId('query-error')).toBeNull();
    expect(within(screen.getByTestId('today-refresh-failed')).getByText(en.errorsRetry)).toBeTruthy();
  });

  // #878 review: the bar is said to the screen reader when it appears, once:
  // a later read that changes nothing about the failure says nothing again.
  it('says the failure to the screen reader once when the bar appears', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    await show([item({ id: 'kept' })]);
    await waitFor(() => expect(screen.queryByTestId('today-item-kept')).not.toBeNull());
    // A spy keeps the calls made before it in this run: start from none.
    announce.mockClear();
    const failure = new ServerError('down', 500);
    const reads = jest.spyOn(commitmentEndpoints, 'listToday').mockRejectedValue(failure as never);
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(screen.queryByTestId('today-refresh-failed')).not.toBeNull());
    const message = userFacingMessage(failure, en as never);
    expect(within(screen.getByTestId('today-refresh-failed')).getByText(message)).toBeTruthy();
    const said = () => announce.mock.calls.filter(([line]) => line === message).length;
    expect(said()).toBe(1);
    // Another read that fails the same way redraws the screen, not the news.
    const before = reads.mock.calls.length;
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(before));
    expect(screen.queryByTestId('today-refresh-failed')).not.toBeNull();
    expect(said()).toBe(1);
    announce.mockRestore();
  });

  // #878 review: «جرّب كمان مرّة» showed nothing while it ran, so it read as
  // a tap that did nothing. While the read is on its way the button is locked
  // and says so.
  it('the retry is locked and says it is trying while the read is on its way', async () => {
    await show([item({ id: 'kept' })]);
    await waitFor(() => expect(screen.queryByTestId('today-item-kept')).not.toBeNull());
    jest.spyOn(commitmentEndpoints, 'listToday').mockRejectedValue(new ServerError('down', 500) as never);
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(screen.queryByTestId('today-refresh-failed')).not.toBeNull());
    const retry = screen.getByTestId('today-refresh-retry');
    expect(retry).not.toBeDisabled();
    expect(retry).toHaveTextContent(en.errorsRetry);
    let answer: (() => void) | undefined;
    const reread = jest.spyOn(commitmentEndpoints, 'listToday').mockImplementation(() => new Promise(resolve => {
      answer = () => resolve({ items: [item({ id: 'kept' })] } as never);
    }));
    const before = reread.mock.calls.length;
    await fireEvent.press(retry);
    await waitFor(() => expect(screen.getByTestId('today-refresh-retry')).toBeDisabled());
    expect(screen.getByTestId('today-refresh-retry')).toHaveTextContent(en.errorsRetrying);
    expect(screen.getByTestId('today-refresh-retry').props.accessibilityLabel).toBe(en.errorsRetrying);
    // A second tap while it runs asks nothing more.
    await fireEvent.press(screen.getByTestId('today-refresh-retry'));
    expect(reread.mock.calls.length).toBe(before + 1);
    await act(async () => { answer?.(); });
    await waitFor(() => expect(screen.queryByTestId('today-refresh-failed')).toBeNull());
  });

  it('a refusal that is the account\'s own state still replaces the day, with no retry', async () => {
    await show([item({ id: 'kept' })]);
    await waitFor(() => expect(screen.queryByTestId('today-item-kept')).not.toBeNull());
    jest.spyOn(commitmentEndpoints, 'listToday').mockRejectedValue(new ForbiddenError('no', 'revoked') as never);
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(screen.queryByTestId('query-error')).not.toBeNull());
    expect(screen.queryByTestId('today-refresh-failed')).toBeNull();
    expect(screen.queryByTestId('today-item-kept')).toBeNull();
  });

  it('a first load that fails still says only the failure', async () => {
    jest.spyOn(commitmentEndpoints, 'listToday').mockRejectedValue(new ServerError('down', 500) as never);
    await render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <AppProvider>
          <AuthProvider repository={repository} isDevBundle={false}>
            <QueryClientProvider client={client}><TodayScreen /></QueryClientProvider>
          </AuthProvider>
        </AppProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId('query-error')).not.toBeNull());
    expect(screen.queryByTestId('today-refresh-failed')).toBeNull();
  });
});

describe('«يكفي الآن» rests the card (launch, 2026-12-10)', () => {
  it('suggests nothing in its place, keeps every row, and offers another step when asked', async () => {
    jest.spyOn(nextStepEndpoints, 'getNextStep').mockResolvedValue({
      success: true, participantId: USER.uid,
      recommendation: {
        version: 'v1', proposalId: 'p-1', state: 'ready', locale: 'en',
        primaryStep: { commitmentId: 'a', title: 'a', smallStep: { id: 's-1', title: 'Open chapter one' } },
        explanation: { summary: '', evidenceLabels: [], evidenceCodes: [], sensitiveInferenceUsed: false },
        availableActions: ['accept', 'edit', 'defer', 'dismiss', 'done'],
        persistence: { occurred: false, confirmationRequired: true },
      },
    } as never);
    jest.spyOn(nextStepEndpoints, 'requestSmallStep').mockResolvedValue({ success: true, smallStep: { id: 's-2', title: 'Read page one' }, reason: null } as never);
    const decide = jest.spyOn(nextStepEndpoints, 'recordNextStepDecision').mockResolvedValue({ success: true, replayed: false, participantId: USER.uid } as never);
    await show([withPriority('a', 'high'), withPriority('b', 'high')]);

    await waitFor(() => expect(screen.queryByTestId('next-step-done')).not.toBeNull());
    expect(screen.queryByTestId('today-group-must')).not.toBeNull();
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(screen.queryByTestId('next-step-enough')).not.toBeNull());
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    await fireEvent.press(screen.getByTestId('next-step-enough'));

    await waitFor(() => expect(screen.queryByTestId('today-resting')).not.toBeNull());
    expect((decide.mock.calls[0]![0] as { decision: string }).decision).toBe('defer');
    expect(screen.queryByTestId('next-step-card')).toBeNull();
    for (const id of ['a', 'b']) expect(screen.queryAllByText(id).length).toBeGreaterThan(0);

    await fireEvent.press(screen.getByTestId('today-resting-another'));
    await waitFor(() => expect(screen.queryByTestId('today-resting')).toBeNull());
  });
});
