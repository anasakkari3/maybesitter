/**
 * The one suggestion, and the five answers to it (UC-2.R3 #173).
 *
 * Three claims carry this card: it never implies it has acted, it offers only
 * the answers the server said were available, and one tap is one decision.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import { NextStepCard } from '../NextStepCard';
import { ConflictError, ForbiddenError } from '../../../api/errors';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';

import * as nextStepEndpoints from '../../../api/endpoints/nextStep';
import type { CommitmentView } from '../../commitments/model';
import { deviceTimeZone } from '../../../i18n/timezone';
import * as commitmentEndpoints from '../../../api/endpoints/commitments';
import { ToastHost } from '../../../ui/toast';
import { flushPendingCommits, pendingCommitCount } from '../../../state/undoWindow';
import { forgetValidators, rememberValidator } from '../../../api/queries';

/** Sends what the toast's «استرجاع» window holds (QA v3, owner decision A). */
async function releaseHeld(): Promise<void> {
  await act(async () => { await flushPendingCommits(); });
}

const METRICS: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const USER: AuthUser = {
  uid: 'ns-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'],
};

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

function recommendation(over: Record<string, unknown> = {}) {
  return {
    version: 'v1',
    proposalId: 'p-1',
    state: 'ready',
    locale: 'en',
    primaryStep: { commitmentId: 'c-1', title: 'Send the report to Sami' },
    explanation: {
      summary: 'Based on overdue.',
      evidenceLabels: ['overdue'],
      evidenceCodes: [{ code: 'overdue' }, { code: 'importance', params: { level: 'high' } }],
      sensitiveInferenceUsed: false,
    },
    availableActions: ['accept', 'edit', 'defer', 'dismiss', 'done'],
    persistence: { occurred: false, confirmationRequired: true },
    ...over,
  };
}

function response(over: Record<string, unknown> = {}, exposure?: { allowed: boolean; reason: string }) {
  return {
    success: true,
    participantId: USER.uid,
    recommendation: recommendation(over),
    ...(exposure ? { exposure } : {}),
  };
}

beforeEach(() => {
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
});

afterEach(async () => {
  await flushPendingCommits();
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
});

async function show(data: unknown = response(), lookup?: ReadonlyMap<string, CommitmentView>) {
  const get = jest.spyOn(nextStepEndpoints, 'getNextStep');
  if (data instanceof Error) get.mockRejectedValue(data);
  else get.mockResolvedValue(data as never);
  const view = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}><NextStepCard lookup={lookup} /><ToastHost /></QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('query-loading')).toBeNull());
  return view;
}

function mockDecision() {
  return jest.spyOn(nextStepEndpoints, 'recordNextStepDecision').mockResolvedValue({
    success: true,
    replayed: false,
    participantId: USER.uid,
    outcome: {
      status: 'recorded_without_penalty',
      decision: { version: 'v1', proposalId: 'p-1', decision: 'accept', decidedAt: '2026-09-13T09:00:00.000Z' },
      persisted: false,
    },
  } as never);
}

// Since 2026-10-06 the proposal state is the badge («خطوة مقترحة»), not a
// footer: the owner struck the footer «هذا اقتراح. لم يتغيّر أي شيء بعد.» from
// the card as noise (audit 2026-10-06, image 1; mobile/AGENTS.md records it).
describe('it never implies it has acted', () => {
  it('says so, every time, in its badge — and the struck footer is gone', async () => {
    await show();
    expect(screen.getByTestId('next-step-badge')).toHaveTextContent(en.nextStepSuggestedLabel);
    expect(screen.queryByTestId('next-step-note')).toBeNull();
    expect(screen.queryByText(en.suggestionNote)).toBeNull();
  });

  // UAT 2026-09-27 (#17, shot 38): the tag «اقتراح · ما تغيّر شي بعد» sat
  // above the note — the same fact twice on one card. The badge is now the
  // one place that says it; the tag is only for the state it does not name:
  // started.
  it('says so once: no proposal tag beside the badge, in any language', async () => {
    await show();
    expect(screen.queryByTestId('next-step-tag')).toBeNull();
    expect(screen.getAllByText(en.nextStepSuggestedLabel)).toHaveLength(1);
    for (const bundle of [en, ar] as unknown as Record<string, unknown>[]) {
      expect(Object.keys(bundle)).not.toContain('nextStepTagProposal');
    }
  });

  it('shows the started tag once the user accepts', async () => {
    mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await waitFor(() => expect(screen.getByTestId('next-step-tag')).toHaveTextContent(en.nextStepTagStarted));
    // Review round 2 (minor): the started note does not say the tag again.
    for (const bundle of [en, ar] as unknown as Record<string, string>[]) {
      expect(bundle.nextStepStartedNote).not.toContain(bundle.nextStepTagStarted!);
    }
  });

  it('still says so once the why is open', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    await waitFor(() => expect(screen.queryByTestId('next-step-why')).not.toBeNull());
    expect(screen.getByTestId('next-step-badge')).toHaveTextContent(en.nextStepSuggestedLabel);
  });
});

describe('the why', () => {
  it('is folded away until asked for', async () => {
    const decide = mockDecision();
    await show();
    expect(screen.queryByTestId('next-step-why')).toBeNull();
    expect(screen.getByTestId('next-step-why-toggle').props.accessibilityState.expanded).toBe(false);
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    await waitFor(() => expect(screen.queryByTestId('next-step-why')).not.toBeNull());
    expect(screen.getByTestId('next-step-why-toggle').props.accessibilityState.expanded).toBe(true);
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    expect(screen.queryByTestId('next-step-why')).toBeNull();
    expect(screen.getByTestId('next-step-why-toggle').props.accessibilityState.expanded).toBe(false);
    expect(decide).not.toHaveBeenCalled();
  });

  it('is in the user’s language, not the server’s', async () => {
    // The response carries `evidenceLabels: ['overdue']` in English. The card
    // must read `evidenceCodes` and never fall back to that.
    await show();
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    await waitFor(() => expect(screen.queryByTestId('next-step-why')).not.toBeNull());
    expect(screen.queryByText(`· ${en.evidenceOverdue}`)).not.toBeNull();
    expect(screen.queryByText('· overdue')).toBeNull();
    expect(screen.queryByText('Based on overdue.')).toBeNull();
  });

  it('promises no sensitive inference was used', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    await waitFor(() => expect(screen.queryByTestId('next-step-no-sensitive')).not.toBeNull());
  });

  it('is not offered at all when there is nothing to say', async () => {
    await show(response({ explanation: { summary: '', evidenceLabels: [], evidenceCodes: [], sensitiveInferenceUsed: false } }));
    expect(screen.queryByTestId('next-step-why-toggle')).toBeNull();
  });

  it('is not offered when every code is one this build cannot say', async () => {
    await show(response({ explanation: {
      summary: 'x', evidenceLabels: ['x'], sensitiveInferenceUsed: false,
      evidenceCodes: [{ code: 'invented_next_sprint' }],
    } }));
    expect(screen.queryByTestId('next-step-why-toggle')).toBeNull();
  });
});

/*
 * Final UAT, N18: the all-day doctor's appointment today, at 10:05, carried
 * «الوقت راح». The server no longer offers an appointment on a day as a step
 * (FINAL-BACKEND d2762718); the phone also never says an all-day item is late
 * on its own day, whatever reason the server sends.
 */
describe('«the time has passed» on an all-day item (N18)', () => {
  const allDay = (isPast: boolean): CommitmentView => ({
    id: 'c-1', title: 'Doctor', importance: 'must', status: 'active',
    shownAt: '2026-09-27T21:00:00.000Z', allDay: true, isPast,
    importanceIsStated: true, rank: undefined, reasonCodes: [],
  });

  it('is not said on the item\'s own day', async () => {
    await show(response(), new Map([['c-1', allDay(false)]]));
    expect(screen.queryByText(en.evidenceOverdue)).toBeNull();
    // The other reason still stands — in «ليش هاي بالذات», where reasons live
    // since the card face lost its reasoning chips (2026-10-06).
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    await waitFor(() => expect(screen.queryByTestId('next-step-why')).not.toBeNull());
    expect(screen.queryByText(en.evidenceOverdue)).toBeNull();
  });

  it('is said once the day is over — in «why», since the card face has no reason chips (2026-10-06)', async () => {
    await show(response(), new Map([['c-1', allDay(true)]]));
    expect(screen.queryByText(en.evidenceOverdue)).toBeNull();
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    await waitFor(() => expect(within(screen.getByTestId('next-step-why')).getByText(new RegExp(en.evidenceOverdue))).toBeTruthy());
  });
});

describe('only the answers the server offered', () => {
  it('shows all five when all five are available — accept, done and defer up front, the rest behind More', async () => {
    await show();
    // Stitch: «بلّش فيها» · «خلصتها» · «مش هلّق».
    expect(screen.queryByTestId('next-step-accept')).not.toBeNull();
    expect(screen.queryByTestId('next-step-done')).not.toBeNull();
    expect(screen.queryByTestId('next-step-defer')).not.toBeNull();
    expect(screen.getByTestId('next-step-defer').props.accessibilityLabel).toBe(en.notNow);
    for (const action of ['edit', 'dismiss']) expect(screen.queryByTestId(`next-step-${action}`)).toBeNull();
    await fireEvent.press(screen.getByTestId('next-step-more'));
    for (const action of ['accept', 'edit', 'defer', 'dismiss', 'done']) {
      expect(screen.queryByTestId(`next-step-${action}`)).not.toBeNull();
    }
  });

  it('shows only the subset, and does not grey out the rest', async () => {
    await show(response({ availableActions: ['accept', 'dismiss'] }));
    expect(screen.queryByTestId('next-step-accept')).not.toBeNull();
    await fireEvent.press(screen.getByTestId('next-step-more'));
    expect(screen.queryByTestId('next-step-dismiss')).not.toBeNull();
    // Absent, not disabled: `decideNextStep` refuses an action outside the
    // list, so a rendered one could only ever fail.
    expect(screen.queryByTestId('next-step-defer')).toBeNull();
    expect(screen.queryByTestId('next-step-edit')).toBeNull();
  });
});

describe('one tap is one decision', () => {
  it('sends the whole proposal, not just its id', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await releaseHeld();
    await waitFor(() => expect(decide).toHaveBeenCalled());
    const sent = decide.mock.calls[0]![0] as { proposal: { proposalId: string }; idempotencyKey: string };
    expect(sent.proposal.proposalId).toBe('p-1');
    expect(sent.proposal).toHaveProperty('primaryStep');
    expect(sent.idempotencyKey).toBeTruthy();
  });

  it('sends one request for a double tap', async () => {
    const decide = mockDecision();
    await show();
    const button = screen.getByTestId('next-step-accept');
    // Both presses inside one `act`, so they land in the same frame: at that
    // point `isPending` is state that has not propagated, and only the ref
    // guard can stop the second. Un-awaited `fireEvent` calls would leave work
    // pending past the end of this test and break the next one.
    await act(async () => {
      await fireEvent.press(button);
      await fireEvent.press(button);
    });
    await releaseHeld();
    await waitFor(() => expect(decide).toHaveBeenCalled());
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('sends the edited title with an edit, and only after the user confirms it', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-more'));
    await fireEvent.press(screen.getByTestId('next-step-edit'));
    await waitFor(() => expect(screen.queryByTestId('next-step-edit-input')).not.toBeNull());
    // Opening the editor is not a decision.
    expect(decide).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('next-step-edit-input'), 'Send the report');
    await fireEvent.press(screen.getByTestId('next-step-edit-save'));
    await waitFor(() => expect(decide).toHaveBeenCalled());
    const sent = decide.mock.calls[0]![0] as { decision: string; editedTitle?: string };
    expect(sent.decision).toBe('edit');
    expect(sent.editedTitle).toBe('Send the report');
  });

  it('cannot send an empty edit', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('next-step-more'));
    await fireEvent.press(screen.getByTestId('next-step-edit'));
    await waitFor(() => expect(screen.queryByTestId('next-step-edit-input')).not.toBeNull());
    await fireEvent.changeText(screen.getByTestId('next-step-edit-input'), '   ');
    expect(screen.getByTestId('next-step-edit-save').props.accessibilityState.disabled).toBe(true);
  });
});

describe('when the proposal has moved', () => {
  it('says so, and does not resubmit', async () => {
    const decide = jest.spyOn(nextStepEndpoints, 'recordNextStepDecision')
      .mockRejectedValue(new ConflictError('stale'));
    await show();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await releaseHeld();
    await waitFor(() => expect(screen.queryByTestId('next-step-stale')).not.toBeNull());
    expect(screen.queryByText(en.nextStepStale)).not.toBeNull();
    // Applying a decision the user made about a different suggestion is worse
    // than asking again.
    expect(decide).toHaveBeenCalledTimes(1);
  });
});

describe('the states that are not a suggestion', () => {
  it('says there is nothing to suggest', async () => {
    await show(response({ state: 'empty', primaryStep: null, explanation: null, availableActions: [] }));
    expect(screen.queryByTestId('next-step-empty')).not.toBeNull();
    expect(screen.queryByTestId('next-step-accept')).toBeNull();
  });

  it('says what is missing when there is too little to go on', async () => {
    await show(response({ state: 'insufficient_evidence', primaryStep: null, explanation: null, availableActions: [] }));
    expect(screen.queryByTestId('next-step-insufficient_evidence')).not.toBeNull();
    expect(screen.queryByText(en.nextStepThinBody)).not.toBeNull();
  });

  it('explains a 403 rather than offering a pointless retry', async () => {
    await show(new ForbiddenError('no', 'consent_required'));
    expect(screen.queryByText(en.errorsConsentRequired)).not.toBeNull();
    expect(screen.queryByText(en.errorsRetry)).toBeNull();
  });
});

describe('Arabic', () => {
  it('has every string this card needs', async () => {
    for (const key of ['nextStepLabel', 'suggestionNote', 'nextStepWhy', 'nextStepNoSensitive',
      'nextStepEmptyTitle', 'nextStepEmptyBody', 'nextStepThinTitle', 'nextStepThinBody',
      'nextStepStale', 'nextStepAccept', 'nextStepEdit', 'nextStepDefer', 'nextStepDismiss',
      'nextStepDone', 'nextStepEditTitle', 'nextStepEditSave']) {
      const value = (ar as unknown as Record<string, string>)[key];
      expect(typeof value === 'string' && value.trim().length > 0).toBe(true);
    }
  });
});

describe('when the user asked for quiet', () => {
  /**
   * Quiet hours and quiet mode answer 200 with `exposure.allowed: false` and a
   * placeholder `empty` recommendation (#170). The card must render nothing —
   * the empty state would claim there is nothing to do, which during quiet
   * hours is a different and false statement.
   */
  const quiet = { state: 'empty', proposalId: '', primaryStep: null, explanation: null, availableActions: [] };

  it('renders nothing at all inside a quiet window', async () => {
    await show(response(quiet, { allowed: false, reason: 'quiet_hours' }));
    expect(screen.queryByTestId('next-step-card')).toBeNull();
    expect(screen.queryByTestId('next-step-empty')).toBeNull();
    expect(screen.queryByTestId('query-error')).toBeNull();
  });

  it('renders nothing with quiet mode on', async () => {
    await show(response(quiet, { allowed: false, reason: 'quiet_mode' }));
    expect(screen.queryByTestId('next-step-card')).toBeNull();
  });

  /**
   * And the same for a thrown kill switch (#170).
   *
   * The route used to answer 403 for it, which `QueryBoundary` renders as
   * "something went wrong" with a Retry button — on the home screen, for every
   * user, during the incident somebody threw the switch for. It answers 200
   * with `exposure.allowed: false` now, so the card is simply not there.
   */
  it('renders nothing, and no retry, with the kill switch thrown', async () => {
    await show(response(quiet, { allowed: false, reason: 'kill_switch_active' }));
    expect(screen.queryByTestId('next-step-card')).toBeNull();
    expect(screen.queryByTestId('next-step-empty')).toBeNull();
    expect(screen.queryByTestId('query-error')).toBeNull();
    expect(screen.queryByText(en.errorsGeneric)).toBeNull();
    // The button that re-attempts what the switch was thrown to stop.
    expect(screen.queryByText(en.errorsRetry)).toBeNull();
  });

  it('still renders a genuinely empty day, which is a different thing', async () => {
    await show(response(quiet, { allowed: true, reason: 'authorized' }));
    expect(screen.queryByTestId('next-step-empty')).not.toBeNull();
  });

  it('renders the card when the response carries no exposure at all', async () => {
    // `exposure` is optional in the schema; absent must not read as refused.
    await show(response());
    expect(screen.queryByTestId('next-step-card')).not.toBeNull();
  });
});

describe('later, and when', () => {
  /**
   * Tapping "Later" asks when before it decides anything (UC-2.9 #170). A
   * defer with no time would be a guess about how long the user meant.
   */
  it('asks when, rather than deferring immediately', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-oneHour')).not.toBeNull());
    expect(decide).not.toHaveBeenCalled();
  });

  it('offers three choices, each showing the time it means', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-oneHour')).not.toBeNull());
    for (const preset of ['oneHour', 'thisEvening', 'tomorrowMorning']) {
      expect(screen.queryByTestId(`next-step-defer-${preset}`)).not.toBeNull();
      expect(String(screen.getByTestId(`next-step-defer-when-${preset}`).props.children)).not.toBe('');
    }
    // Not a week. Deferring a suggestion is a small "not right now".
    expect(screen.queryByTestId('next-step-defer-nextWeek')).toBeNull();
  });

  it('sends the instant the choice resolves to', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-oneHour')).not.toBeNull());
    const before = Date.now();
    await fireEvent.press(screen.getByTestId('next-step-defer-oneHour'));
    await waitFor(() => expect(decide).toHaveBeenCalled());

    const sent = decide.mock.calls[0]![0] as { decision: string; deferUntil?: string };
    expect(sent.decision).toBe('defer');
    const until = Date.parse(sent.deferUntil!);
    // An hour out, give or take the test's own runtime.
    expect(until).toBeGreaterThan(before + 59 * 60 * 1000);
    expect(until).toBeLessThan(before + 61 * 60 * 1000);
  });

  /**
   * QA v3 V3-F11-04: a suggestion brought back after the item's own time is
   * no use — «المسا · 18:00» for a 16:00 call, «بكرا الصبح» for one in half
   * an hour.
   */
  it('offers no time at or after the item\'s own time', async () => {
    const soon: CommitmentView = {
      id: 'c-1', title: 'Call the dentist', importance: 'must', status: 'active',
      shownAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(), isPast: false,
      importanceIsStated: true, rank: undefined, reasonCodes: [],
    };
    await show(response(), new Map([['c-1', soon]]));
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-oneHour')).not.toBeNull());
    expect(screen.queryByTestId('next-step-defer-thisEvening')).toBeNull();
    expect(screen.queryByTestId('next-step-defer-tomorrowMorning')).toBeNull();
  });

  /**
   * And the step put off stays off Today's card until then (V3-F11-04): the
   * decision is remembered for this account, by commitment, with its time.
   */
  it('remembers the step put off, until the time chosen', async () => {
    mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-oneHour')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('next-step-defer-oneHour'));
    await waitFor(() => {
      const held = client.getQueryData<Record<string, string>>(['user', USER.uid, 'nextStepDeferred']);
      expect(held?.['c-1']).toBeDefined();
    });
  });

  /** A preparation is deferred, never the event it prepares for (review of #874). */
  it('does not remember a preparation step as the event put off', async () => {
    const decide = mockDecision();
    await show(response({ primaryStep: { commitmentId: 'c-1', title: 'Prepare for the exam', purpose: 'prepare' } }));
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-oneHour')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('next-step-defer-oneHour'));
    await waitFor(() => expect(decide).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-sheet')).toBeNull());
    const held = client.getQueryData<Record<string, string>>(['user', USER.uid, 'nextStepDeferred']);
    expect(held?.['c-1']).toBeUndefined();
  });

  /**
   * The sheet says what «مش هلّق» does here (review of #874, coordinator's
   * call): the suggestion comes back, the item keeps its time. Not the
   * postpone sheet's line, which reads as moving the item.
   */
  it('says the suggestion comes back and the item itself stays as it is', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-oneHour')).not.toBeNull());
    expect(screen.queryByText(en.nextStepDeferBody)).not.toBeNull();
    // True for an item with no time too (review of #874): it does not claim
    // the item has a time to keep.
    expect(en.nextStepDeferBody).toBe('The suggestion comes back at the time you pick. The item itself stays as it is.');
    expect(screen.queryByText(en.postponeBody)).toBeNull();
    // Still said to be a suggestion.
    expect(screen.queryByText(en.suggestionNote)).not.toBeNull();
  });

  it('is not offered when the server did not offer defer', async () => {
    await show(response({ availableActions: ['accept', 'dismiss'] }));
    expect(screen.queryByTestId('next-step-defer')).toBeNull();
  });
});

/*
 * QA v3 V3-F09-01 and V3-F12-01 (owner decision A): «البدء بها» and «تمّت بالفعل»
 * on the card offer the same «استرجاع» toast as everywhere else.
 */
describe('undo on the card', () => {
  it('«البدء بها» shows started at once, says so with «استرجاع», and sends accept only when the window closes', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await waitFor(() => expect(screen.queryByTestId('next-step-started-note')).not.toBeNull());
    expect(screen.getByTestId('toast-text').props.children).toBe(en.toastStarted);
    expect(screen.queryByTestId('toast-undo')).not.toBeNull();
    expect(decide).not.toHaveBeenCalled();
    await releaseHeld();
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect((decide.mock.calls[0]![0] as { decision: string }).decision).toBe('accept');
  });

  it('«استرجاع» after «البدء بها» brings back every answer and sends nothing', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    expect(pendingCommitCount()).toBe(0);
    await waitFor(() => expect(screen.queryByTestId('next-step-started-note')).toBeNull());
    expect(screen.queryByTestId('next-step-accept')).not.toBeNull();
    expect(screen.queryByTestId('next-step-defer')).not.toBeNull();
    await releaseHeld();
    expect(decide).not.toHaveBeenCalled();
  });

  it('«تمّت بالفعل» says it is done with «استرجاع», which reopens the commitment', async () => {
    mockDecision();
    const reopen = jest.spyOn(commitmentEndpoints, 'actOnCommitment')
      .mockResolvedValue({ data: { success: true, id: 'c-1', commitment: {} }, etag: 'W/"v3"' } as never);
    await show();
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    expect(screen.getByTestId('toast-text').props.children).toBe(en.toastDone);
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    await waitFor(() => expect(reopen).toHaveBeenCalled());
    expect(reopen.mock.calls[0]![0]).toBe('c-1');
    expect(reopen.mock.calls[0]![1]).toBe('reopen');
  });

  // Review of #904: a preparation's done never completes the event
  // (pilotService), so a reopen would be refused 409. It offers no undo.
  it('a preparation step done offers no «استرجاع»: nothing was completed to reopen', async () => {
    mockDecision();
    const acted = jest.spyOn(commitmentEndpoints, 'actOnCommitment');
    await show(response({ primaryStep: { commitmentId: 'c-1', title: 'Prepare for the exam', purpose: 'prepare' } }));
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(screen.queryByTestId('toast-text')).not.toBeNull());
    expect(screen.queryByTestId('toast-undo-button')).toBeNull();
    expect(acted).not.toHaveBeenCalled();
  });

  // Review of #904: the done went through the next-step route, which moves
  // the commitment's updatedAt and returns no validator. The one held from
  // an earlier read is known stale, so the reopen must not carry it.
  it('the reopen after a done does not send the validator the done made stale', async () => {
    forgetValidators();
    rememberValidator('c-1', 'W/"before-done"');
    mockDecision();
    const reopen = jest.spyOn(commitmentEndpoints, 'actOnCommitment')
      .mockResolvedValue({ data: { success: true, id: 'c-1', commitment: {} }, etag: 'W/"v3"' } as never);
    await show();
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    await waitFor(() => expect(reopen).toHaveBeenCalled());
    expect((reopen.mock.calls[0]![2] as { ifMatch?: string }).ifMatch).toBeUndefined();
    forgetValidators();
  });

  // Review of #904: the app went to the background and the held start was
  // sent; its «استرجاع» had nothing left to take back and stayed as a dead button.
  it('a start the background already sent takes its «استرجاع» away', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    await releaseHeld();
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).toBeNull());
  });
});

describe('the three answers up front (Stitch)', () => {
  it('«بلّش فيها» records accept — started, never done', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await releaseHeld();
    await waitFor(() => expect(decide).toHaveBeenCalled());
    expect((decide.mock.calls[0]![0] as { decision: string }).decision).toBe('accept');
    await waitFor(() => expect(screen.queryByTestId('next-step-started-note')).not.toBeNull());
    // Started is not done: nothing else was sent, and «خلصتها» is still there to say it.
    expect(decide).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('next-step-done')).not.toBeNull();
  });

  it('«خلصتها» records done', async () => {
    const decide = mockDecision();
    await show();
    await fireEvent.press(screen.getByTestId('next-step-done'));
    await waitFor(() => expect(decide).toHaveBeenCalled());
    expect((decide.mock.calls[0]![0] as { decision: string }).decision).toBe('done');
  });

  it('«مش هلّق» asks «Bring it back when?» in a sheet that says nothing has changed', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('next-step-defer'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-sheet')).not.toBeNull());
    expect(screen.getByText(en.nextStepDeferTitle)).toBeTruthy();
    // The card's note and the sheet's own.
    // The sheet keeps its own footnote; the card's footer was struck (2026-10-06).
    expect(screen.getAllByText(en.suggestionNote).length).toBeGreaterThanOrEqual(1);
    await fireEvent.press(screen.getByTestId('next-step-defer-close'));
    await waitFor(() => expect(screen.queryByTestId('next-step-defer-sheet')).toBeNull());
  });
});

/**
 * Audit 2026-10-03 #2: «عندي امتحان رياضيات بكرا الساعة 10» put the exam
 * itself on the card with «بلّش فيها» and «خلصتها». The server now sends the
 * preparation instead (`purpose: 'prepare'`, no `done`/`edit`), with the
 * exam's time and, when there is one, the evening plan before it.
 */
describe('a preparation step for an event', () => {
  // Tomorrow and tonight on the card's own calendar (the device zone it draws
  // in), not "now + 20 h" and not the process zone: run before 04:00, or with
  // TZ=America/Los_Angeles in CI, those landed on the card's today.
  const zoneDay = (offsetDays: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: deviceTimeZone() }).format(new Date());
    return new Date(Date.parse(`${today}T12:00:00Z`) + offsetDays * 86_400_000).toISOString().slice(0, 10);
  };
  // Midday UTC of a zone date is inside that date for every zone within ±11 h.
  const examAt = () => `${zoneDay(1)}T10:00:00.000Z`;
  const nightAt = () => `${zoneDay(0)}T18:00:00.000Z`;
  const prepResponse = () => response({
    primaryStep: { commitmentId: 'exam-1', title: 'Prepare for Math exam', purpose: 'prepare' },
    explanation: {
      summary: 'Based on prepares for an important event.',
      evidenceLabels: ['prepares for an important event'],
      evidenceCodes: [
        { code: 'prepares_for_event', params: { at: examAt() } },
        { code: 'evening_plan_before_event', params: { title: 'Night out with friends', at: nightAt() } },
        { code: 'due_within_24h' },
      ],
      sensitiveInferenceUsed: false,
    },
    availableActions: ['accept', 'done', 'defer', 'dismiss'],
  });

  it('offers to start the preparation and to plan it', async () => {
    await show(prepResponse());
    expect(screen.getByTestId('next-step-title').props.children).toBe('Prepare for Math exam');
    expect(screen.getByTestId('next-step-accept')).toBeTruthy();
    expect(screen.queryByTestId('next-step-edit')).toBeNull();
    expect(screen.getByTestId('next-step-prepare')).toBeTruthy();
  });

  it('asks about the evening plan on a line of its own, in the person’s own words', async () => {
    await show(prepResponse());
    const note = screen.getByTestId('next-step-evening-note');
    expect(within(note).getByText(/Night out with friends.*prepare before you go\?/)).toBeTruthy();
    // Not also a chip: the question is said once.
    expect(screen.getAllByText(/Night out with friends/)).toHaveLength(1);
  });

  it('says when the exam is, since tomorrow’s exam is not among today’s items — in «why» (2026-10-06)', async () => {
    await show(prepResponse());
    await fireEvent.press(screen.getByTestId('next-step-why-toggle'));
    await waitFor(() => expect(within(screen.getByTestId('next-step-why')).getByText(/it’s Tomorrow · /)).toBeTruthy());
  });

  it('after «start», is no dead end: done, later and not-this stay, and «حضّرني» is there to plan it', async () => {
    mockDecision();
    await show(prepResponse());
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await waitFor(() => expect(screen.getByTestId('next-step-started-note')).toBeTruthy());
    expect(screen.getByTestId('next-step-started-note').props.children).toBe(en.nextStepPrepStartedNote);
    expect(screen.getByTestId('next-step-prepare')).toBeTruthy();
    expect(screen.getByTestId('next-step-done')).toBeTruthy();
    expect(screen.getByTestId('next-step-defer')).toBeTruthy();
    expect(screen.getByTestId('next-step-dismiss')).toBeTruthy();
  });

  it('after «start», says nothing about «حضّرني» when it cannot be offered (an all-day exam)', async () => {
    mockDecision();
    const base = prepResponse();
    await show({
      ...base,
      recommendation: {
        ...base.recommendation,
        explanation: { ...base.recommendation.explanation!, evidenceCodes: [{ code: 'prepares_for_event', params: { at: examAt(), allDay: true } }] },
      },
    });
    await fireEvent.press(screen.getByTestId('next-step-accept'));
    await waitFor(() => expect(screen.getByTestId('next-step-started-note')).toBeTruthy());
    expect(screen.getByTestId('next-step-started-note').props.children).toBe(en.nextStepPrepStartedPlain);
    expect(screen.queryByTestId('next-step-prepare')).toBeNull();
  });
});

/*
 * CA2.2: the edit field held the first proposal's title. After «خلصتها» on
 * card A the card showed B, and «غيّرها» opened with A's title already in the
 * field; Save then renamed B to A's title on the server.
 */
describe('the edit field belongs to the card on screen (CA2.2)', () => {
  it('opens on the new proposal’s title after the card moves on, and never sends the old one', async () => {
    const decide = mockDecision();
    await show();
    await waitFor(() => expect(screen.queryByTestId('next-step-title')).not.toBeNull());
    // Card A's editor was looked at once, so its draft exists.
    await fireEvent.press(screen.getByTestId('next-step-more'));
    await fireEvent.press(screen.getByTestId('next-step-edit'));
    await waitFor(() => expect(screen.getByTestId('next-step-edit-input').props.value).toBe('Send the report to Sami'));
    await fireEvent.press(screen.getByTestId('next-step-edit-save'));
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));

    // The card moves on to B.
    jest.spyOn(nextStepEndpoints, 'getNextStep').mockResolvedValue(response({
      proposalId: 'p-2', primaryStep: { commitmentId: 'c-2', title: 'Write the quarterly report' },
    }) as never);
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(screen.getByTestId('next-step-title').props.children).toBe('Write the quarterly report'));

    await fireEvent.press(screen.getByTestId('next-step-more'));
    await fireEvent.press(screen.getByTestId('next-step-edit'));
    await waitFor(() => expect(screen.queryByTestId('next-step-edit-input')).not.toBeNull());
    expect(screen.getByTestId('next-step-edit-input').props.value).toBe('Write the quarterly report');
    await fireEvent.press(screen.getByTestId('next-step-edit-save'));
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(2));
    const sent = decide.mock.calls[1]![0] as { proposal: { proposalId: string }; editedTitle?: string };
    expect(sent.proposal.proposalId).toBe('p-2');
    expect(sent.editedTitle).toBe('Write the quarterly report');
  });
});
