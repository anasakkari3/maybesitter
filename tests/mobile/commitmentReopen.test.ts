/**
 * «تراجع» after done or drop (QA v3 V3-F12-01, owner decision A).
 *
 * The app holds a done or a drop for the toast's five seconds, but a tap that
 * was already sent — the app went to the background, a next-step «تمّت» that
 * goes through its own route, a finished item opened in Details — has to be
 * taken back on the server. Before this the only door was PATCH, and it
 * answered a finished item 409. `reopen` is the reverse transition: a
 * completed or dropped-on-purpose commitment becomes active again, with the
 * reminder it still has ahead of it, and the event log records the reopen.
 *
 * A deletion is not reopened. «حذف» takes the commitment out of every list
 * and history entry (CA2.3); reopening it would undo a deletion through the
 * undo of a different action.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { installFakeAuth, tokenFor, uidFor, type FakeAuthControls } from '../support/fakeAuth.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';
import { applyParticipantCommands, getParticipantStateSnapshot } from '../../lib/services/mobile/participantState.ts';
import { listEvents } from '../../lib/services/mobile/eventLog.ts';
import { POST as actionPost } from '../../src/app/api/mobile/commitments/[id]/actions/route.ts';
import { applyCommand, type DomainState } from '../../src/domain/stateMachine.ts';

const BASE = 'http://127.0.0.1:4321';
const OWNER = uidFor('ReopenOwner');
const OTHER = uidFor('ReopenOther');
const ID_A = '5a1e8c42-7d1b-4c2e-9b61-0b5c7d9e1f24';

let auth: FakeAuthControls | null = null;

function begin(): void {
  auth = installFakeAuth();
  setStorageForTests(createMemoryStorage());
}

function end(): void {
  resetStorageForTests();
  auth?.restore();
  auth = null;
}

function post(uid: string, commitmentId: string, body: Record<string, unknown>) {
  return actionPost(
    new Request(`${BASE}/api/mobile/commitments/${commitmentId}/actions`, {
      method: 'POST',
      headers: new Headers({ authorization: `Bearer ${tokenFor(uid)}`, 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: commitmentId }) },
  );
}

const DUE_MS = 3 * 3_600_000;
const LEAD_MS = 30 * 60_000;

async function seed(uid: string, id: string): Promise<void> {
  await seedLiveAccount(uid);
  const now = new Date().toISOString();
  const dueAt = new Date(Date.now() + DUE_MS).toISOString();
  const remindAt = new Date(Date.now() + DUE_MS - LEAD_MS).toISOString();
  await applyParticipantCommands(uid, [
    {
      type: 'CreateDraft',
      now,
      commitment: { id, kind: 'task', title: 'Call the clinic', timeSpec: { kind: 'due_by', dueAt, remindAt, timezone: 'UTC' } },
    },
    { type: 'ConfirmCommitment', commitmentId: id, now },
  ]);
}

async function eventsOfType(uid: string, type: string) {
  const page = await listEvents(uid, { limit: 50 });
  return page.events.filter((event) => event.type === type);
}

async function openReminders(uid: string, id: string) {
  const state = await getParticipantStateSnapshot(uid);
  return Object.values(state.reminders).filter((reminder) => reminder.commitmentId === id && reminder.status === 'scheduled');
}

test('reopen brings a completed commitment back to active, with its reminder ahead', async () => {
  begin();
  try {
    await seed(OWNER, 'c1');
    assert.equal((await post(OWNER, 'c1', { action: 'complete' })).status, 200);
    assert.equal((await openReminders(OWNER, 'c1')).length, 0);

    const reopened = await post(OWNER, 'c1', { action: 'reopen' });
    assert.equal(reopened.status, 200);
    const body = await reopened.json() as Record<string, any>;
    assert.equal(body.commitment.status, 'active');
    assert.equal(body.commitment.completedAt, null);
    assert.equal((await eventsOfType(OWNER, 'commitment_reopened')).length, 1);
    // The reminder still ahead of it is scheduled again; nothing else is.
    const reminders = await openReminders(OWNER, 'c1');
    assert.equal(reminders.length, 1);
    const state = await getParticipantStateSnapshot(OWNER);
    assert.equal(reminders[0]!.scheduledFor, state.commitments.c1!.timeSpec.remindAt);
  } finally {
    end();
  }
});

test('reopen brings a commitment dropped on purpose back to active', async () => {
  begin();
  try {
    await seed(OWNER, 'c1');
    assert.equal((await post(OWNER, 'c1', { action: 'cancel' })).status, 200);
    const reopened = await post(OWNER, 'c1', { action: 'reopen' });
    assert.equal(reopened.status, 200);
    const body = await reopened.json() as Record<string, any>;
    assert.equal(body.commitment.status, 'active');
    assert.equal(body.commitment.droppedAt, null);
  } finally {
    end();
  }
});

test('reopen on something still open is refused as an invalid transition', async () => {
  begin();
  try {
    await seed(OWNER, 'c1');
    const response = await post(OWNER, 'c1', { action: 'reopen' });
    assert.equal(response.status, 409);
    assert.equal((await eventsOfType(OWNER, 'commitment_reopened')).length, 0);
  } finally {
    end();
  }
});

test('a deleted commitment is not reopened', async () => {
  begin();
  try {
    await seed(OWNER, 'c1');
    await applyParticipantCommands(OWNER, [{ type: 'Delete', commitmentId: 'c1', now: new Date().toISOString() }]);
    const response = await post(OWNER, 'c1', { action: 'reopen' });
    assert.equal(response.status, 409);
    const state = await getParticipantStateSnapshot(OWNER);
    assert.equal(state.commitments.c1!.status, 'archived');
  } finally {
    end();
  }
});

test("another account's commitment answers not found, and is left as it was", async () => {
  begin();
  try {
    await seed(OWNER, 'c1');
    await seedLiveAccount(OTHER);
    assert.equal((await post(OWNER, 'c1', { action: 'complete' })).status, 200);
    const response = await post(OTHER, 'c1', { action: 'reopen' });
    assert.equal(response.status, 404);
    const state = await getParticipantStateSnapshot(OWNER);
    assert.equal(state.commitments.c1!.status, 'completed');
  } finally {
    end();
  }
});

test('a reopen tap replayed by the outbox reopens once', async () => {
  begin();
  try {
    await seed(OWNER, 'c1');
    await post(OWNER, 'c1', { action: 'complete' });
    const first = await post(OWNER, 'c1', { action: 'reopen', clientActionId: ID_A });
    const second = await post(OWNER, 'c1', { action: 'reopen', clientActionId: ID_A });
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.equal(((await second.json()) as Record<string, any>).replayed, true);
    assert.equal((await eventsOfType(OWNER, 'commitment_reopened')).length, 1);
  } finally {
    end();
  }
});

test('a draft dropped before it was ever confirmed is not reopened into an active commitment', () => {
  // Review of #904: Drop is allowed on a draft, so Reopen on any `dropped`
  // turned an unconfirmed capture into an active commitment with a reminder,
  // without the person's confirm.
  const now = '2026-12-08T10:00:00.000Z';
  const state: DomainState = { commitments: {}, reminders: {}, escalationStates: {} };
  let next = applyCommand(state, {
    type: 'CreateDraft', now,
    commitment: { id: 'c1', kind: 'task', title: 'Call', timeSpec: { kind: 'due_by', dueAt: '2026-12-08T14:00:00.000Z', remindAt: '2026-12-08T13:00:00.000Z', timezone: 'UTC' } },
  }).newState;
  next = applyCommand(next, { type: 'Drop', commitmentId: 'c1', now }).newState;
  assert.equal(next.commitments.c1!.status, 'dropped');
  assert.throws(
    () => applyCommand(next, { type: 'Reopen', commitmentId: 'c1', now: '2026-12-08T10:01:00.000Z' }),
    (error: unknown) => error instanceof Error && error.name === 'InvalidStateTransitionError',
  );
});

test('the reopen route answers 409 for a draft that was dropped unconfirmed, and schedules nothing', async () => {
  begin();
  try {
    await seedLiveAccount(OWNER);
    const now = new Date().toISOString();
    const dueAt = new Date(Date.now() + DUE_MS).toISOString();
    const remindAt = new Date(Date.now() + DUE_MS - LEAD_MS).toISOString();
    await applyParticipantCommands(OWNER, [
      { type: 'CreateDraft', now, commitment: { id: 'd1', kind: 'task', title: 'Call the clinic', timeSpec: { kind: 'due_by', dueAt, remindAt, timezone: 'UTC' } } },
      { type: 'Drop', commitmentId: 'd1', now },
    ]);
    const response = await post(OWNER, 'd1', { action: 'reopen' });
    assert.equal(response.status, 409);
    const state = await getParticipantStateSnapshot(OWNER);
    assert.equal(state.commitments.d1!.status, 'dropped');
    assert.equal((await openReminders(OWNER, 'd1')).length, 0);
    assert.equal((await eventsOfType(OWNER, 'commitment_reopened')).length, 0);
  } finally {
    end();
  }
});

test('the reminder that already passed while it was done is not scheduled again', () => {
  const now = '2026-12-08T10:00:00.000Z';
  const state: DomainState = { commitments: {}, reminders: {}, escalationStates: {} };
  let next = applyCommand(state, {
    type: 'CreateDraft', now,
    commitment: { id: 'c1', kind: 'task', title: 'Call', timeSpec: { kind: 'due_by', dueAt: '2026-12-08T12:00:00.000Z', remindAt: '2026-12-08T11:00:00.000Z', timezone: 'UTC' } },
  }).newState;
  next = applyCommand(next, { type: 'ConfirmCommitment', commitmentId: 'c1', now }).newState;
  next = applyCommand(next, { type: 'Complete', commitmentId: 'c1', now }).newState;
  const result = applyCommand(next, { type: 'Reopen', commitmentId: 'c1', now: '2026-12-08T11:30:00.000Z' });
  assert.equal(result.newState.commitments.c1!.status, 'active');
  assert.equal(result.newState.commitments.c1!.currentAckState, 'aware');
  assert.equal(Object.values(result.newState.reminders).filter((reminder) => reminder.status === 'scheduled').length, 0);
});
