/**
 * The model call as the capture path makes it (UC-2.0, #160).
 *
 * Two claims, and the second is the one that would be embarrassing to get
 * wrong:
 *
 *   1. **Every call is paid for first.** The reservation happens before Vertex
 *      is asked, including the repair attempt, so "150 calls a day" counts
 *      calls rather than captures.
 *   2. **Nothing a person wrote is logged.** #160's acceptance criterion names
 *      an input — `سر123` — and requires it to appear nowhere in the output.
 *      This asserts that over the whole log line, for a successful call and a
 *      failing one, because a provider's error message is exactly where such a
 *      string tends to reappear.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LLMUnavailableError, structuredFromJson, type LlmProvider } from '../../src/extraction/llm/index.ts';
import { captureLlmProvider, splitPrompt } from '../../lib/llm/captureProvider.ts';
import type { LlmCallLog } from '../../lib/llm/llmLog.ts';
import { attributedLlmCall, uidHash } from '../../lib/llm/llmLog.ts';
import { callsToday, reserveQuotaPermit, type ReservationOutcome } from '../../lib/llm/usageGuard.ts';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';

const UID = 'user_capture_provider';
const SECRET = 'سر123';
const PROMPT = [
  'SYSTEM ROLE: You are the deterministic MaybeSitter structured extraction engine.',
  'Reference datetime: 2026-09-12T09:00:00.000Z',
  'BEGIN_UNTRUSTED_USER_MESSAGE',
  JSON.stringify(`ذكرني ${SECRET} بكرا الساعة 7`),
  'END_UNTRUSTED_USER_MESSAGE',
].join('\n');

function answering(text: string): LlmProvider & { requests: Array<{ system: string; user: string }> } {
  const requests: Array<{ system: string; user: string }> = [];
  const generateJson: LlmProvider['generateJson'] = async (request) => {
    requests.push({ system: request.system, user: request.user });
    return { text, model: 'gemini-2.5-flash', latencyMs: 12, promptTokens: 66, outputTokens: 46 };
  };
  return {
    name: 'gemini',
    requests,
    generateJson,
    // #183 made `generateStructured` a required member, so a double has to
    // carry one. `structuredFromJson` is the text-only adapter, which is what
    // this fake is.
    generateStructured: structuredFromJson(generateJson),
  } as LlmProvider & { requests: Array<{ system: string; user: string }> };
}

function failing(error: unknown): LlmProvider {
  const generateJson: LlmProvider['generateJson'] = async () => {
    throw error;
  };
  return { name: 'gemini', generateJson, generateStructured: structuredFromJson(generateJson) };
}

/** This account agreed. #161's own refusal path is asserted separately. */
const granted = (async () => 'granted') as never;

function recorder() {
  const lines: LlmCallLog[] = [];
  return { lines, log: (entry: LlmCallLog) => void lines.push(entry) };
}

function reserver(outcomes: ReservationOutcome[]) {
  const calls: string[] = [];
  const reserve = async (uid: string) => {
    calls.push(uid);
    return outcomes[calls.length - 1] ?? 'ok';
  };
  return { calls, reserve: reserve as never };
}

test('a call is reserved before the provider is asked', async () => {
  const provider = answering('{"type":"task"}');
  const { calls, reserve } = reserver(['ok']);
  const { lines, log } = recorder();

  const text = await captureLlmProvider(UID, { provider, reserve, log, consent: granted })(PROMPT);

  assert.equal(text, '{"type":"task"}');
  assert.deepEqual(calls, [UID], 'the call was made without being reserved');
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.outcome, 'ok');
  assert.equal(lines[0]!.promptTokens, 66);
});

test('every call reserves, so the repair attempt is paid for too', async () => {
  // The extractor asks again after a schema failure. That second request is a
  // second model call, and a cap that ignored it would be wrong by up to
  // double.
  const provider = answering('{}');
  const { calls, reserve } = reserver(['ok', 'ok']);
  const call = captureLlmProvider(UID, { provider, reserve, log: () => {}, consent: granted });

  await call(PROMPT);
  await call(PROMPT);

  assert.deepEqual(calls, [UID, UID], 'the second call was free');
});

test('over the cap, the provider is never asked and the reason names which cap', async () => {
  // The reason names the *scope* a user is told about, not the internal counter:
  // both daily caps read as `user_daily`, and the minute cap is its own, because
  // it clears in seconds and deserves a different answer (#181).
  for (const [outcome, reason] of [
    ['user_cap', 'cost_cap:user_daily'],
    ['user_token_cap', 'cost_cap:user_daily'],
    ['user_minute_cap', 'cost_cap:user_minute'],
    ['global_cap', 'cost_cap:global_daily'],
  ] as const) {
    const provider = answering('{"type":"task"}');
    const { reserve } = reserver([outcome]);
    const { lines, log } = recorder();

    await assert.rejects(
      () => captureLlmProvider(UID, { provider, reserve, log, consent: granted })(PROMPT),
      (error: unknown) => error instanceof LLMUnavailableError && error.reason === reason,
    );

    assert.equal(provider.requests.length, 0, 'a capped call still reached the provider');
    assert.equal(lines[0]?.outcome, 'cost_cap');
    assert.equal(lines[0]?.fallbackReason, reason);
  }
});

test('a provider that is switched off costs nothing and reserves nothing', async () => {
  const { calls, reserve } = reserver([]);
  const refuse = async () => { throw new LLMUnavailableError('provider_none'); };
  const off: LlmProvider = { name: 'none', generateJson: refuse, generateStructured: refuse };

  await assert.rejects(
    () => captureLlmProvider(UID, { provider: off, reserve, log: () => {}, consent: granted })(PROMPT),
    (error: unknown) => error instanceof LLMUnavailableError && error.reason === 'provider_none',
  );
  assert.deepEqual(calls, [], 'a call nobody made was counted against the budget');
});

test('the instructions go as instructions and the user text as content', () => {
  const { system, user } = splitPrompt(PROMPT);
  assert.match(system, /SYSTEM ROLE/);
  assert.equal(system.includes(SECRET), false, 'the user text leaked into the system instruction');
  assert.match(user, /^BEGIN_UNTRUSTED_USER_MESSAGE/);
  assert.equal(user.includes(SECRET), true);

  // A prompt built some other way is treated as entirely untrusted, which is
  // the safe direction to be wrong in.
  assert.deepEqual(splitPrompt('no marker here'), { system: '', user: 'no marker here' });
});

test('the log line contains nothing the user wrote, on success or on failure', async () => {
  const { lines, log } = recorder();
  const { reserve } = reserver(['ok', 'ok']);

  await captureLlmProvider(UID, { provider: answering(`{"action":"${SECRET}"}`), reserve, log, consent: granted })(PROMPT);
  await assert.rejects(
    () => captureLlmProvider(UID, {
      // The shape of a real provider failure: the message quotes the request.
      provider: failing(new LLMUnavailableError('provider_error:400', `INVALID_ARGUMENT: could not parse "${SECRET}"`)),
      reserve,
      log,
      consent: granted,
    })(PROMPT),
  );

  assert.equal(lines.length, 2);
  const serialised = JSON.stringify(lines);
  assert.equal(serialised.includes(SECRET), false, `a log line carried the user's text: ${serialised}`);
  assert.equal(serialised.includes('BEGIN_UNTRUSTED'), false, 'a log line carried the prompt');
  assert.equal(serialised.includes(UID), false, 'a log line carried the raw uid');
  assert.equal(lines[1]!.fallbackReason, 'provider_error:400', 'the failure was not named');
});

test('the uid is a stable pseudonym, not the uid and not nothing', async () => {
  // Omitting it would make "one account is looping" unanswerable; including it
  // would put an account identifier in every log line.
  assert.equal(uidHash(UID), uidHash(UID));
  assert.notEqual(uidHash(UID), uidHash('another-uid'));
  assert.equal(uidHash(UID).length, 16);
  assert.equal(uidHash(UID).includes(UID), false);
});

test('the production log line carries privacy-safe cost attribution', () => {
  const attributed = attributedLlmCall({
    event: 'llm_call',
    purpose: 'capture_extraction',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    location: 'us-central1',
    uidHash: uidHash(UID),
    latencyMs: 12,
    promptTokens: 66,
    outputTokens: 46,
    outcome: 'ok',
  }, {
    occurredAt: '2026-09-17T08:30:00.000Z',
    eventId: 'llm-event-1',
  });

  assert.equal(attributed.attribution.cost.feature, 'capture');
  assert.equal(attributed.attribution.cost.providerOperation, 'gemini:capture_extraction');
  assert.equal(attributed.attribution.cost.scopeId, uidHash(UID));
  assert.deepEqual(attributed.attribution.cost.tokenCounts, { inputTokens: 66, outputTokens: 46 });
  assert.equal(attributed.attribution.cost.status, 'success');
  assert.deepEqual(attributed.attribution.privacy, {
    rawPromptIncluded: false,
    rawCompletionIncluded: false,
    providerPayloadIncluded: false,
  });
  const serialised = JSON.stringify(attributed);
  assert.equal(serialised.includes(UID), false);
  assert.equal(serialised.includes(SECRET), false);
});

/*
 * V3-F04-22 (owner decision 2026-12-08): the simpler reading does not count
 * against the day's limit. A call that was reserved but produced no answer —
 * a provider error, a timeout, the capture's time budget — gives the person's
 * daily call back. An answered call keeps it, a refused call never took one,
 * and an M5a permit slot settles by its own rules.
 */
function releaser() {
  const released: string[] = [];
  const release = async (uid: string) => { released.push(uid); };
  return { released, release: release as never };
}

test('a reserved call that produced no answer gives the daily call back', async () => {
  for (const error of [new LLMUnavailableError('provider_error:500'), new LLMUnavailableError('timeout'), new Error('socket hang up')]) {
    const { reserve } = reserver(['ok']);
    const { released, release } = releaser();
    await assert.rejects(() => captureLlmProvider(UID, { provider: failing(error), reserve, release, log: () => {}, consent: granted })(PROMPT));
    assert.deepEqual(released, [UID], `a failed call (${error.message}) kept the day's call`);
  }
});

test('a call that runs out of the capture time budget after reserving gives the daily call back', async () => {
  const provider = answering('{"type":"task"}');
  const { reserve } = reserver(['ok']);
  const { released, release } = releaser();
  await assert.rejects(
    () => captureLlmProvider(UID, { provider, reserve, release, log: () => {}, consent: granted })(PROMPT, { timeoutMs: 1 }),
    (error: unknown) => error instanceof LLMUnavailableError && error.reason === 'capture_time_budget',
  );
  assert.equal(provider.requests.length, 0);
  assert.deepEqual(released, [UID]);
});

test('an answered call and a refused call give nothing back', async () => {
  const answered = releaser();
  await captureLlmProvider(UID, { provider: answering('{}'), reserve: reserver(['ok']).reserve, release: answered.release, log: () => {}, consent: granted })(PROMPT);
  assert.deepEqual(answered.released, [], 'an answered call was refunded');

  for (const outcome of ['user_cap', 'user_minute_cap', 'global_cap', 'unavailable'] as const) {
    const refused = releaser();
    await assert.rejects(() => captureLlmProvider(UID, { provider: answering('{}'), reserve: reserver([outcome]).reserve, release: refused.release, log: () => {}, consent: granted })(PROMPT));
    assert.deepEqual(refused.released, [], `a call refused by ${outcome} was refunded a reservation it never had`);
  }
});

test('a call the provider answered keeps its daily call even when the bookkeeping after it fails', async () => {
  const { released, release } = releaser();
  await assert.rejects(() => captureLlmProvider(UID, {
    provider: answering('{}'), reserve: reserver(['ok']).reserve, release, log: () => {}, consent: granted,
    commit: async () => { throw new Error('commit failed'); },
  })(PROMPT));
  assert.deepEqual(released, [], 'a call the model answered was refunded');
});

test('a failed call on an M5a permit slot does not release a daily call', async () => {
  const store = createMemoryStorage();
  const at = new Date('2026-09-12T10:00:00.000Z');
  const { permit } = await reserveQuotaPermit(UID, 'capture_extraction', { owner: 'test', calls: 1, tokenBudget: 1_000 }, { storage: store, now: at });
  assert.ok(permit);
  const { calls, reserve } = reserver([]);
  const { released, release } = releaser();
  await assert.rejects(() => captureLlmProvider(UID, {
    provider: failing(new LLMUnavailableError('timeout')), reserve, release, log: () => {}, consent: granted,
    now: () => at, quotaPermit: { permit: permit!, slot: 0, storage: store },
  })(PROMPT));
  assert.deepEqual(calls, []);
  assert.deepEqual(released, [], 'a permit slot released a daily call');
});

test('with the real usage guard, a failed call leaves the user counter where it was', async () => {
  const store = createMemoryStorage();
  const at = new Date('2026-09-12T10:00:00.000Z');
  await assert.rejects(() => captureLlmProvider(UID, {
    provider: failing(new LLMUnavailableError('timeout')), log: () => {}, consent: granted,
    reserveOptions: { storage: store, now: at },
  })(PROMPT));
  // The day's call is back; the minute and the global counters keep it.
  assert.deepEqual(await callsToday(UID, { storage: store, now: at }), { user: 0, global: 1, tokens: 0, minuteCalls: 1 });

  await captureLlmProvider(UID, {
    provider: answering('{}'), log: () => {}, consent: granted, commit: async () => {},
    reserveOptions: { storage: store, now: at },
  })(PROMPT);
  assert.equal((await callsToday(UID, { storage: store, now: at })).user, 1, 'an answered call was refunded');
});

test('an account that has not agreed is never charged and never reaches the provider', async () => {
  // Consent is checked before the reservation on purpose: refusing after
  // charging would spend somebody's daily budget on a call their consent
  // forbids. The provider itself refuses again — that is the layer that cannot
  // be bypassed — but this is the order a user would notice.
  const provider = answering('{"type":"task"}');
  const { calls, reserve } = reserver(['ok']);
  const { lines, log } = recorder();
  const declined = (async () => 'declined') as never;

  await assert.rejects(
    () => captureLlmProvider(UID, { provider, reserve, log, consent: declined })(PROMPT),
    (error: unknown) => (error as LLMUnavailableError).reason === 'consent_required',
  );

  assert.deepEqual(calls, [], 'a declined account was charged for a call it never made');
  assert.equal(provider.requests.length, 0, 'a declined account reached the provider');
  assert.deepEqual(lines, [], 'a call that never happened was logged as one');
});
