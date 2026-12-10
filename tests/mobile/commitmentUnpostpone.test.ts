/**
 * «تراجع» after the return card set an old item aside (launch lane `return`).
 *
 * Setting aside is an ordinary postpone: the item leaves Today and the
 * next-step pick until its day and stays in «أشيائي». Nothing could take a
 * sent postpone back — a second postpone needs a future instant, which would
 * keep the item out of Today. `unpostpone` is the smallest reverse: it lifts
 * exactly the postpone it names and touches nothing else. Named, so an undo
 * that arrives after the person chose another day cannot undo their choice.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { installFakeAuth, tokenFor, uidFor, type FakeAuthControls } from '../support/fakeAuth.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';
import { applyParticipantCommands, getParticipantStateSnapshot } from '../../lib/services/mobile/participantState.ts';
import { listEvents } from '../../lib/services/mobile/eventLog.ts';
import { candidatesFromDomainState } from '../../lib/services/nextStepBaseline.ts';
import { POST as actionPost } from '../../src/app/api/mobile/commitments/[id]/actions/route.ts';

const BASE = 'http://127.0.0.1:4321';
const OWNER = uidFor('UnpostponeOwner');
const OTHER = uidFor('UnpostponeOther');
const ID_A = '6a1e8c42-7d1b-4c2e-9b61-0b5c7d9e1f24';
const HOUR = 3_600_000;

let auth: FakeAuthControls | null = null;

async function within(run: () => Promise<void>): Promise<void> {
  auth = installFakeAuth();
  setStorageForTests(createMemoryStorage());
  try {
    await run();
  } finally {
    resetStorageForTests();
    auth?.restore();
    auth = null;
  }
}

async function post(uid: string, commitmentId: string, body: Record<string, unknown>) {
  const response = await actionPost(
    new Request(`${BASE}/api/mobile/commitments/${commitmentId}/actions`, {
      method: 'POST',
      headers: new Headers({ authorization: `Bearer ${tokenFor(uid)}`, 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: commitmentId }) },
  );
  return { status: response.status, body: await response.json() as Record<string, any> };
}

async function seed(uid: string, id: string, remindInMs: number | null = null): Promise<void> {
  await seedLiveAccount(uid);
  const now = new Date().toISOString();
  const remindAt = remindInMs === null ? null : new Date(Date.now() + remindInMs).toISOString();
  await applyParticipantCommands(uid, [
    {
      type: 'CreateDraft',
      now,
      commitment: {
        id, kind: 'task', title: 'Sort the papers',
        timeSpec: remindAt === null
          ? { kind: 'none', timezone: 'UTC' }
          : { kind: 'due_by', dueAt: new Date(Date.parse(remindAt) + HOUR).toISOString(), remindAt, timezone: 'UTC' },
      },
    },
    { type: 'ConfirmCommitment', commitmentId: id, now },
  ] as Parameters<typeof applyParticipantCommands>[1]);
}

const away = (days = 14) => new Date(Date.now() + days * 24 * HOUR).toISOString();

async function pickable(uid: string): Promise<string[]> {
  const state = await getParticipantStateSnapshot(uid);
  return candidatesFromDomainState(state, new Date()).map((candidate) => candidate.commitmentId);
}

async function openReminders(uid: string, id: string) {
  const state = await getParticipantStateSnapshot(uid);
  return Object.values(state.reminders).filter((reminder) => reminder.commitmentId === id && reminder.status === 'scheduled');
}

test('a set-aside item leaves the next-step pick, and unpostpone puts it back as it was', () => within(async () => {
  await seed(OWNER, 'c1');
  assert.deepEqual(await pickable(OWNER), ['c1']);
  const until = away();
  assert.equal((await post(OWNER, 'c1', { action: 'postpone', postponedUntil: until })).status, 200);
  assert.deepEqual(await pickable(OWNER), []);

  const undone = await post(OWNER, 'c1', { action: 'unpostpone', postponedUntil: until, clientActionId: ID_A });
  assert.equal(undone.status, 200);
  assert.equal(undone.body.commitment.status, 'active');
  assert.equal(undone.body.commitment.postponedUntil, null);
  assert.deepEqual(await pickable(OWNER), ['c1']);
  // The reminder the postpone planned is gone with it.
  assert.deepEqual(await openReminders(OWNER, 'c1'), []);
  const events = (await listEvents(OWNER, { limit: 50 })).events.filter((event) => event.type === 'commitment_unpostponed');
  assert.equal(events.length, 1);
}));

test('a reminder still ahead of the item is planned again', () => within(async () => {
  await seed(OWNER, 'c1', 3 * HOUR);
  const until = away();
  await post(OWNER, 'c1', { action: 'postpone', postponedUntil: until });
  assert.equal((await post(OWNER, 'c1', { action: 'unpostpone', postponedUntil: until })).status, 200);
  const reminders = await openReminders(OWNER, 'c1');
  assert.equal(reminders.length, 1);
  const state = await getParticipantStateSnapshot(OWNER);
  assert.equal(reminders[0]!.scheduledFor, state.commitments.c1!.timeSpec.remindAt);
}));

test('the same undo sent twice happens once', () => within(async () => {
  await seed(OWNER, 'c1');
  const until = away();
  await post(OWNER, 'c1', { action: 'postpone', postponedUntil: until });
  const body = { action: 'unpostpone', postponedUntil: until, clientActionId: ID_A };
  assert.equal((await post(OWNER, 'c1', body)).status, 200);
  const again = await post(OWNER, 'c1', body);
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  assert.equal((await listEvents(OWNER, { limit: 50 })).events.filter((event) => event.type === 'commitment_unpostponed').length, 1);
}));

test('it never undoes a day the person chose afterwards', () => within(async () => {
  await seed(OWNER, 'c1');
  const first = away(14);
  const chosen = away(3);
  await post(OWNER, 'c1', { action: 'postpone', postponedUntil: first });
  await post(OWNER, 'c1', { action: 'postpone', postponedUntil: chosen });
  assert.equal((await post(OWNER, 'c1', { action: 'unpostpone', postponedUntil: first })).status, 409);
  const state = await getParticipantStateSnapshot(OWNER);
  assert.equal(state.commitments.c1!.postponedUntil, chosen);
}));

test('a finished, dropped, deleted or never-postponed item is refused and unchanged', () => within(async () => {
  for (const [id, close] of [['done', 'complete'], ['dropped', 'cancel']] as const) {
    await seed(OWNER, id);
    const until = away();
    await post(OWNER, id, { action: 'postpone', postponedUntil: until });
    await post(OWNER, id, { action: close });
    assert.equal((await post(OWNER, id, { action: 'unpostpone', postponedUntil: until })).status, 409, id);
  }
  await seed(OWNER, 'plain');
  assert.equal((await post(OWNER, 'plain', { action: 'unpostpone', postponedUntil: away() })).status, 409);
  await seed(OWNER, 'gone');
  await applyParticipantCommands(OWNER, [{ type: 'Delete', commitmentId: 'gone', now: new Date().toISOString() }]);
  assert.equal((await post(OWNER, 'gone', { action: 'unpostpone', postponedUntil: away() })).status, 409);
  const state = await getParticipantStateSnapshot(OWNER);
  assert.equal(state.commitments.done!.status, 'completed');
  assert.equal(state.commitments.dropped!.status, 'dropped');
  assert.equal(state.commitments.gone!.status, 'archived');
}));

test('an instant that is missing or not one is a 400, never a guess', () => within(async () => {
  await seed(OWNER, 'c1');
  assert.equal((await post(OWNER, 'c1', { action: 'unpostpone' })).status, 400);
  assert.equal((await post(OWNER, 'c1', { action: 'unpostpone', postponedUntil: 'soon' })).status, 400);
  assert.equal((await post(OWNER, 'c1', { action: 'unpostpone', clientActionId: ID_A })).status, 400);
}));

test('another account cannot undo it', () => within(async () => {
  await seed(OWNER, 'c1');
  await seedLiveAccount(OTHER);
  const until = away();
  await post(OWNER, 'c1', { action: 'postpone', postponedUntil: until });
  assert.equal((await post(OTHER, 'c1', { action: 'unpostpone', postponedUntil: until })).status, 404);
  const state = await getParticipantStateSnapshot(OWNER);
  assert.equal(state.commitments.c1!.postponedUntil, until);
}));
