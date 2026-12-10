/**
 * The small step of the recommended commitment (launch 2026-12-10): what the
 * service keeps, when it asks, and what the route answers.
 *
 * The model is a script in every test; nothing here reaches a provider.
 */
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { getStorage, resetStorageForTests, setStorageForTests, SMALL_STEPS, userCol, userDoc } from '../../lib/storage/index.ts';
import { createEmptyDomainState, type Commitment } from '../../src/domain/stateMachine.ts';
import { deleteParticipantDomainState, getParticipantStateSnapshot, persistParticipantState } from '../../lib/services/mobile/participantState.ts';
import { completeCommitment, deleteCommitment, dropCommitment, patchCommitment } from '../../lib/services/mobile/commitmentService.ts';
import { setRecommendationConsent } from '../../lib/consents/recommendationConsentService.ts';
import { RECOMMENDATION_CONSENT_VERSION } from '../../src/contracts/v1/consentContracts.ts';
import { getMobileNextStep, MobilePilotError, requestMobileSmallStep } from '../../lib/services/mobile/pilotService.ts';
import { buildAccountExport } from '../../lib/account/accountExport.ts';
import {
  SMALL_STEP_COOLDOWN_MS,
  SMALL_STEP_LEASE_MS,
  StaleSmallStepError,
  takeSmallStep,
  type SmallStepOptions,
} from '../../lib/services/mobile/smallStepService.ts';
import { smallStepPath, type StoredSmallSteps } from '../../lib/services/mobile/smallStepStore.ts';
import type { SmallStepOutcome, SmallStepRequest } from '../../lib/services/mobile/smallStepModel.ts';
import { POST } from '../../src/app/api/mobile/recommendations/next-step/small-step/route.ts';
import { installFakeAuth, tokenFor, uidFor } from '../support/fakeAuth.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

const UID = uidFor('SmallStepUser');
const OTHER = uidFor('SmallStepOther');
const ID = 'commitment_study';
const TITLE = 'Study for the biology exam';
const ENV = {
  MAYBESITTER_FEATURE_RECOMMENDATION: 'true',
  MAYBESITTER_KILL_SWITCH_RECOMMENDATION: 'false',
} as const;
let saved: Record<string, string | undefined> = {};

function commitment(overrides: Partial<Commitment> = {}): Commitment {
  return {
    id: ID,
    kind: 'task',
    title: TITLE,
    description: null,
    person: null,
    status: 'active',
    priority: { level: 'high', source: 'user_explicit', pressureAllowed: false, pressureLevel: 'none' },
    category: null,
    categorySource: 'inferred',
    timeSpec: { kind: 'unscheduled', dueAt: null, endAt: null, remindAt: null, allDay: false, timezone: 'UTC' },
    currentAckState: 'not_seen',
    postponedUntil: null,
    createdAt: '2026-11-01T08:00:00.000Z',
    updatedAt: '2026-11-01T08:00:00.000Z',
    confirmedAt: '2026-11-01T08:00:00.000Z',
    completedAt: null,
    droppedAt: null,
    ...overrides,
  } as Commitment;
}

async function seed(...commitments: Commitment[]): Promise<void> {
  const state = createEmptyDomainState();
  for (const item of commitments) state.commitments[item.id] = item;
  await persistParticipantState(UID, state);
}

beforeEach(async () => {
  saved = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));
  Object.assign(process.env, ENV);
  setStorageForTests(createMemoryStorage());
  installFakeAuth();
  await seedLiveAccount(UID);
  await seed(commitment());
});

afterEach(() => {
  resetStorageForTests();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const step = (title: string, minutes: number | null = 5): SmallStepOutcome => ({ kind: 'step', title, minutes });
const NONE: SmallStepOutcome = { kind: 'none' };
const FAILED: SmallStepOutcome = { kind: 'failed', reason: 'daily_cap' };

function script(...outcomes: SmallStepOutcome[]) {
  const requests: SmallStepRequest[] = [];
  return {
    requests,
    model: async (request: SmallStepRequest) => {
      requests.push(request);
      return outcomes[Math.min(requests.length - 1, outcomes.length - 1)]!;
    },
  };
}

/** A model nobody may ask. */
const silent = async (): Promise<SmallStepOutcome> => assert.fail('the model was asked');

type Extra = SmallStepOptions & { locale?: 'ar' | 'en' | 'he'; id?: string };
const ensure = ({ locale = 'en', id = ID, ...options }: Extra) => takeSmallStep(UID, { commitmentId: id, action: 'ensure', locale }, options);
const act = (action: 'smaller' | 'done', stepId: string, { locale = 'en', id = ID, ...options }: Extra) =>
  takeSmallStep(UID, { commitmentId: id, action, stepId, locale }, options);
const stored = () => getStorage().get<StoredSmallSteps>(smallStepPath(UID, ID));
const status = async () => (await getParticipantStateSnapshot(UID)).commitments[ID]!.status;

async function firstStep(title = 'Open chapter one'): Promise<string> {
  const { smallStep } = await ensure(script(step(title)));
  return smallStep!.id;
}

// ── ensure ──────────────────────────────────────────────────────

test('ensure generates the first step once, and afterwards only reads it', async () => {
  const first = script(step('Open chapter one', 4));
  const answer = await ensure(first);
  assert.equal(answer.success, true);
  assert.equal(answer.reason, null);
  assert.deepEqual({ title: answer.smallStep!.title, minutes: answer.smallStep!.minutes }, { title: 'Open chapter one', minutes: 4 });
  assert.deepEqual(first.requests, [{ commitmentTitle: TITLE, smallerThan: null, doneTitles: [], language: 'en' }]);
  assert.deepEqual(await ensure({ model: silent }), answer);
});

test('minutes the model got wrong are absent, not invented', async () => {
  const { smallStep } = await ensure(script(step('Open chapter one', null)));
  assert.equal('minutes' in smallStep!, false);
});

test('a commitment that is already small says so, and is not asked about again', async () => {
  assert.deepEqual(await ensure(script(NONE)), { success: true, smallStep: null, reason: 'already_small' });
  assert.deepEqual(await ensure({ model: silent }), { success: true, smallStep: null, reason: 'already_small' });
});

test('a failure is unavailable, and it is not retried by itself until the cooldown has passed', async () => {
  const at = new Date('2026-12-10T10:00:00.000Z');
  const unavailable = { success: true, smallStep: null, reason: 'unavailable' };
  assert.deepEqual(await ensure({ ...script(FAILED), now: () => at }), unavailable);
  assert.deepEqual(await ensure({ model: silent, now: () => new Date(at.getTime() + 60_000) }), unavailable);
  const later = await ensure({ ...script(step('Open chapter one')), now: () => new Date(at.getTime() + SMALL_STEP_COOLDOWN_MS) });
  assert.equal(later.smallStep!.title, 'Open chapter one');
});

test('a model that throws is a failure like any other', async () => {
  const answer = await ensure({ model: async () => { throw new Error('boom'); } });
  assert.equal(answer.reason, 'unavailable');
});

test('a step in another language is written again in the one asked for', async () => {
  await firstStep();
  const arabic = script(step('افتح الفصل الأول'));
  const answer = await ensure({ ...arabic, locale: 'ar' });
  assert.equal(answer.smallStep!.title, 'افتح الفصل الأول');
  assert.equal(arabic.requests[0]!.language, 'ar');
});

// ── smaller ─────────────────────────────────────────────────────

test('smaller replaces the step twice, then says it is the smallest and keeps it', async () => {
  const first = await firstStep();
  const shrinking = script(step('Find chapter one'), step('Take the book out'));
  const second = await act('smaller', first, shrinking);
  assert.notEqual(second.smallStep!.id, first);
  assert.equal(shrinking.requests[0]!.smallerThan, 'Open chapter one');
  const third = await act('smaller', second.smallStep!.id, shrinking);
  assert.equal(third.reason, null);
  assert.deepEqual(await act('smaller', third.smallStep!.id, { model: silent }),
    { success: true, smallStep: third.smallStep, reason: 'smallest' });
});

test('a step the model cannot shrink is the smallest, and it is not asked again', async () => {
  const first = await firstStep();
  const answer = await act('smaller', first, script(NONE));
  assert.equal(answer.reason, 'smallest');
  assert.equal(answer.smallStep!.id, first);
  assert.equal((await act('smaller', first, { model: silent })).reason, 'smallest');
});

test('a failed shrink keeps the step that was there', async () => {
  const first = await firstStep();
  const answer = await act('smaller', first, script(FAILED));
  assert.equal(answer.reason, 'unavailable');
  assert.equal(answer.smallStep!.id, first);
  assert.equal((await ensure({ model: silent })).smallStep!.id, first);
});

test('a shrink that failed is not paid for again until the cooldown has passed', async () => {
  const at = new Date('2026-12-10T10:00:00.000Z');
  const first = await firstStep();
  await act('smaller', first, { ...script(FAILED), now: () => at });
  const again = await act('smaller', first, { model: silent, now: () => new Date(at.getTime() + 60_000) });
  assert.equal(again.reason, 'unavailable');
  assert.equal(again.smallStep!.id, first);
  const later = await act('smaller', first, { ...script(step('Find chapter one')), now: () => new Date(at.getTime() + SMALL_STEP_COOLDOWN_MS) });
  assert.equal(later.smallStep!.title, 'Find chapter one');
});

// ── done ────────────────────────────────────────────────────────

test('done records the step, brings the next, and never completes the commitment', async () => {
  const first = await firstStep();
  const next = script(step('Read the first page'));
  const answer = await act('done', first, next);
  assert.equal(answer.smallStep!.title, 'Read the first page');
  assert.deepEqual(next.requests[0], { commitmentTitle: TITLE, smallerThan: null, doneTitles: ['Open chapter one'], language: 'en' });
  assert.equal(await status(), 'active');
});

test('when nothing sensible is left there is no more, and the commitment is still open', async () => {
  const first = await firstStep();
  assert.deepEqual(await act('done', first, script(NONE)), { success: true, smallStep: null, reason: 'no_more' });
  assert.deepEqual(await ensure({ model: silent }), { success: true, smallStep: null, reason: 'no_more' });
  assert.equal(await status(), 'active');
});

test('done is kept when the model fails: the next ensure asks for the one after it', async () => {
  const at = new Date('2026-12-10T10:00:00.000Z');
  const first = await firstStep();
  assert.deepEqual(await act('done', first, { ...script(FAILED), now: () => at }), { success: true, smallStep: null, reason: 'unavailable' });
  assert.deepEqual((await stored())!.done, ['Open chapter one']);
  const later = script(step('Read the first page'));
  await ensure({ ...later, now: () => new Date(at.getTime() + SMALL_STEP_COOLDOWN_MS) });
  assert.deepEqual(later.requests[0]!.doneTitles, ['Open chapter one']);
});

test('after ten done steps there are no more, the model is not asked, and the commitment is still open', async () => {
  let id = await firstStep('Step number 1');
  for (let index = 2; index <= 10; index += 1) {
    const answer = await act('done', id, script(step(`Step number ${index}`)));
    id = answer.smallStep!.id;
    assert.equal((await stored())!.step!.shrinks, 0);
  }
  assert.deepEqual(await act('done', id, { model: silent }), { success: true, smallStep: null, reason: 'no_more' });
  assert.deepEqual(await ensure({ model: silent }), { success: true, smallStep: null, reason: 'no_more' });
  const doc = (await stored())!;
  assert.equal(doc.done.length, 10);
  assert.equal(doc.done[9], 'Step number 10');
  assert.equal(await status(), 'active');
});

// ── stale, changed, closed ──────────────────────────────────────

test('a step that is not the current one is stale, and so is one for nothing at all', async () => {
  await assert.rejects(act('done', 'nothing', { model: silent }), StaleSmallStepError);
  const first = await firstStep();
  const second = (await act('smaller', first, script(step('Find chapter one')))).smallStep!.id;
  for (const action of ['smaller', 'done'] as const) {
    await assert.rejects(act(action, first, { model: silent }), StaleSmallStepError);
  }
  assert.equal((await ensure({ model: silent })).smallStep!.id, second);
});

test('a renamed commitment starts again: its old step is gone from the card and stale to a tap', async () => {
  const first = await firstStep();
  await patchCommitment(ID, { title: 'Study for the chemistry exam' }, new Date(), { participantId: UID });
  assert.equal((await primaryStep())!.smallStep, undefined);
  await assert.rejects(act('done', first, { model: silent }), StaleSmallStepError);
  const again = script(step('Open the chemistry book'));
  assert.equal((await ensure(again)).smallStep!.title, 'Open the chemistry book');
  assert.deepEqual(again.requests[0]!.doneTitles, []);
});

test('a commitment renamed while the model was thinking does not get the old one’s step', async () => {
  const answer = await ensure({
    model: async () => {
      await patchCommitment(ID, { title: 'Study for the chemistry exam' }, new Date(), { participantId: UID });
      return step('Open the biology book');
    },
  });
  assert.deepEqual(answer, { success: true, smallStep: null, reason: 'unavailable' });
  assert.equal((await getParticipantStateSnapshot(UID)).commitments[ID]!.title, 'Study for the chemistry exam');
  assert.equal((await primaryStep())!.smallStep, undefined);
});

test('closing the commitment removes its small steps, however it is closed', async () => {
  for (const close of [completeCommitment, dropCommitment, deleteCommitment]) {
    await seed(commitment());
    await firstStep();
    assert.ok(await stored());
    await close(ID, new Date(), { participantId: UID });
    assert.equal(await stored(), null, close.name);
    assert.deepEqual(await ensure({ model: silent }), { success: true, smallStep: null, reason: 'not_eligible' });
  }
});

test('a commitment closed while the model was thinking leaves nothing behind', async () => {
  const answer = await ensure({
    model: async () => {
      await completeCommitment(ID, new Date(), { participantId: UID });
      return step('Open chapter one');
    },
  });
  assert.equal(answer.reason, 'not_eligible');
  assert.equal(await stored(), null);
});

test('only an ordinary open task has one: not an event, a day, an unconfirmed item or a stranger', async () => {
  const at = new Date(Date.now() + 30 * 60_000).toISOString();
  const timed = (title: string, allDay = false) => commitment({
    id: 'event', title,
    timeSpec: { kind: 'scheduled_event', dueAt: at, endAt: null, remindAt: null, allDay, timezone: 'UTC' },
  });
  for (const item of [timed('Doctor appointment'), timed('Trip to the sea', true), commitment({ id: 'event', confirmedAt: null })]) {
    await seed(item);
    assert.deepEqual(await ensure({ model: silent, id: 'event' }), { success: true, smallStep: null, reason: 'not_eligible' }, item.title);
  }
  assert.equal((await ensure({ model: silent, id: 'no_such_commitment' })).reason, 'not_eligible');
  // An hour on a task does not make it an event.
  await seed(timed('Send the report'));
  assert.equal((await ensure({ ...script(step('Open the report')), id: 'event' })).reason, null);
});

// ── two at once ─────────────────────────────────────────────────

test('two ensures at once pay for one model call and answer the same step', async () => {
  let calls = 0;
  const model = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 60));
    return step('Open chapter one');
  };
  const [first, second] = await Promise.all([ensure({ model }), ensure({ model })]);
  assert.equal(calls, 1);
  assert.deepEqual(second, first);
  assert.ok(first.smallStep);
});

test('a request that waits too long for another says unavailable instead of paying', async () => {
  let release!: (outcome: SmallStepOutcome) => void;
  const slow = ensure({ model: () => new Promise<SmallStepOutcome>((resolve) => { release = resolve; }) });
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await ensure({ model: silent, waitMs: 0 })).reason, 'unavailable');
  release(step('Open chapter one'));
  assert.equal((await slow).smallStep!.title, 'Open chapter one');
});

test('a lease whose holder died is taken over', async () => {
  const at = new Date('2026-12-10T10:00:00.000Z');
  void ensure({ model: () => new Promise<SmallStepOutcome>(() => undefined), now: () => at });
  while (!(await stored())) await new Promise((resolve) => setTimeout(resolve, 5));
  const answer = await ensure({ ...script(step('Open chapter one')), waitMs: 0, now: () => new Date(at.getTime() + SMALL_STEP_LEASE_MS) });
  assert.equal(answer.smallStep!.title, 'Open chapter one');
});

test('done while a shrink is in flight wins, and the late shrink changes nothing', async () => {
  const first = await firstStep();
  let release!: (outcome: SmallStepOutcome) => void;
  const shrink = act('smaller', first, { model: () => new Promise<SmallStepOutcome>((resolve) => { release = resolve; }) });
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
  const done = await act('done', first, script(step('Read the first page')));
  release(step('Find chapter one'));
  assert.deepEqual(await shrink, done);
  assert.equal((await stored())!.step!.title, 'Read the first page');
});

test('a double tap on done counts once', async () => {
  const first = await firstStep();
  const results = await Promise.allSettled([1, 2].map(() => act('done', first, script(step('Read the first page')))));
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  assert.deepEqual((await stored())!.done, ['Open chapter one']);
});

// ── the card ────────────────────────────────────────────────────

const primaryStep = async (locale = 'en') => (await getMobileNextStep(UID, { locale, timezone: 'UTC' })).recommendation.primaryStep;

test('the card carries nothing until there is a step, then the step, then null when there is none to have', async () => {
  const before = await primaryStep();
  assert.equal(before!.commitmentId, ID);
  assert.equal('smallStep' in before!, false);
  assert.equal(await stored(), null, 'reading the card must not start anything');

  const { smallStep } = await ensure(script(step('Open chapter one', 4)));
  assert.deepEqual((await primaryStep())!.smallStep, smallStep);
  // In another language it has not been written yet.
  assert.equal('smallStep' in (await primaryStep('ar'))!, false);

  await act('done', smallStep!.id, script(NONE));
  assert.equal((await primaryStep())!.smallStep, null);
});

test('the small step never makes the proposal itself stale', async () => {
  const before = (await getMobileNextStep(UID, { locale: 'en', timezone: 'UTC' })).recommendation.proposalId;
  await firstStep();
  assert.equal((await getMobileNextStep(UID, { locale: 'en', timezone: 'UTC' })).recommendation.proposalId, before);
});

// ── access and the route ────────────────────────────────────────

const body = (overrides: Record<string, unknown> = {}) => ({ commitmentId: ID, action: 'ensure', locale: 'en', ...overrides });

async function post(payload: unknown, uid: string | null = UID) {
  const response = await POST(new Request('http://127.0.0.1/api/mobile/recommendations/next-step/small-step', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(uid ? { authorization: `Bearer ${tokenFor(uid)}` } : {}) },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  }));
  return { status: response.status, json: await response.json() as Record<string, unknown> };
}

test('a refused account is refused here as it is on the card', async () => {
  await setRecommendationConsent(UID, { state: 'declined', version: RECOMMENDATION_CONSENT_VERSION });
  await assert.rejects(requestMobileSmallStep(UID, body(), { model: silent }), (error: unknown) =>
    error instanceof MobilePilotError && error.status === 403 && error.reason === 'consent_required');
  const refused = await post(body());
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.json, { success: false, error: 'next step unavailable', reason: 'consent_required' });
});

test('a thrown kill switch refuses it, though the card only goes quiet', async () => {
  process.env.MAYBESITTER_KILL_SWITCH_RECOMMENDATION = 'true';
  assert.equal((await post(body())).status, 403);
});

test('the route asks for a signed-in account', async () => {
  assert.equal((await post(body(), null)).status, 401);
});

test('the route refuses a body it does not understand, and asks nothing', async () => {
  for (const payload of [
    '{', 'null', '[]', '"x"',
    body({ commitmentId: '' }), body({ commitmentId: 7 }), body({ commitmentId: 'x'.repeat(201) }),
    body({ action: 'complete' }), body({ action: undefined }),
    body({ locale: 'fr' }), body({ locale: undefined }),
    body({ action: 'done' }), body({ action: 'smaller', stepId: '' }), body({ action: 'done', stepId: 4 }),
  ]) {
    assert.equal((await post(payload)).status, 400, JSON.stringify(payload));
  }
  assert.equal(await stored(), null);
});

test('the route answers a stored step, a stale one, and 200 when no model is there', async () => {
  // No provider is configured in a test: exactly the production failure.
  assert.deepEqual(await post(body()), { status: 200, json: { success: true, smallStep: null, reason: 'unavailable' } });
  await getStorage().delete(smallStepPath(UID, ID));

  const first = await firstStep();
  assert.deepEqual((await post(body())).json, { success: true, smallStep: { id: first, title: 'Open chapter one', minutes: 5 }, reason: null });
  const stale = await post(body({ action: 'done', stepId: 'an-old-card' }));
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.json, { success: false, error: 'small step is stale or invalid' });
});

test('another account cannot read or move it', async () => {
  const first = await firstStep();
  await seedLiveAccount(OTHER);
  const answer = await post(body(), OTHER);
  assert.deepEqual(answer.json, { success: true, smallStep: null, reason: 'not_eligible' });
  assert.equal((await post(body({ action: 'done', stepId: first }), OTHER)).json.reason, 'not_eligible');
  assert.equal((await stored())!.step!.id, first);
});

// ── the person's data ───────────────────────────────────────────

test('it is in the export without its machinery, and gone with the data', async () => {
  await firstStep();
  const { collections } = await buildAccountExport(UID, { storage: getStorage() });
  const [row] = collections[SMALL_STEPS]!;
  assert.equal((row!.data as { commitmentTitle: string }).commitmentTitle, TITLE);
  assert.equal('lease' in (row!.data as object), false);
  assert.equal('cooldownUntil' in (row!.data as object), false);

  await deleteParticipantDomainState(UID);
  assert.deepEqual(await getStorage().list(userCol(UID, SMALL_STEPS)), []);
});

test('an account being deleted gets no small step', async () => {
  const user = await getStorage().get<{ trust: Record<string, unknown> }>(userDoc(UID));
  await getStorage().set(userDoc(UID), { ...user, trust: { ...user!.trust, deletedAt: new Date().toISOString() } });
  await assert.rejects(ensure({ model: silent }));
  assert.equal(await stored(), null);
});
