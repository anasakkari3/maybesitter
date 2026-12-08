/**
 * V3-F34-04 (small decisions 2026-12-08, item 19): «no per-minute model guard
 * on the share path». The share path reserves every call through the same
 * `reserveCall` the capture path uses, so the same per-user minute cap holds
 * there: the ninth share call in one UTC minute never reaches the provider,
 * and the next minute is open again. The audit's ten calls in ~22 s crossed a
 * minute boundary (at most eight fell in either minute).
 *
 * The real guard on memory storage: no stub stands in for the reservation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LLMUnavailableError, type LlmProvider } from '../../src/extraction/llm/index.ts';
import { shareLlmProvider } from '../../lib/llm/shareProvider.ts';
import { DEFAULT_USER_MINUTE_CAP } from '../../lib/llm/usageGuard.ts';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';

const UID = 'ShareMinuteCapUserxxxxxxxxxxx';
const SCHEMA = { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } } };

function counting(): LlmProvider & { calls: number } {
  const provider = {
    name: 'gemini',
    calls: 0,
    async generateStructured() {
      provider.calls += 1;
      return { text: '{"items":[]}', model: 'gemini-2.5-flash', latencyMs: 1, promptTokens: 10, outputTokens: 2 };
    },
    async generateJson() { throw new Error('not used'); },
  };
  return provider as unknown as LlmProvider & { calls: number };
}

test('the share path is held to the per-user minute cap, like capture', async () => {
  const storage = createMemoryStorage();
  const provider = counting();
  const at = (iso: string) => shareLlmProvider(UID, {
    provider,
    consent: async () => 'granted',
    features: { gate: async () => ({ outcome: 'allowed' }) } as never,
    reserveOptions: { storage, now: new Date(iso), minuteCap: DEFAULT_USER_MINUTE_CAP },
    commit: async () => {},
    log: () => {},
  });
  const call = (iso: string) => at(iso)({ system: 'rules', parts: [{ kind: 'text', text: 'x' }], responseSchema: SCHEMA });

  for (let index = 0; index < DEFAULT_USER_MINUTE_CAP; index += 1) await call(`2026-12-08T10:00:${String(index * 2).padStart(2, '0')}.000Z`);
  assert.equal(provider.calls, DEFAULT_USER_MINUTE_CAP);
  await assert.rejects(
    () => call('2026-12-08T10:00:22.000Z'),
    (error: unknown) => error instanceof LLMUnavailableError && error.reason === 'cost_cap:user_minute',
  );
  assert.equal(provider.calls, DEFAULT_USER_MINUTE_CAP, 'the refused call reached the provider');
  // The next UTC minute is open again.
  await call('2026-12-08T10:01:01.000Z');
  assert.equal(provider.calls, DEFAULT_USER_MINUTE_CAP + 1);
});
