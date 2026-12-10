/**
 * Which model answers, and how hard it tries (UC-2.0, #160).
 *
 * ── The default is off, everywhere ───────────────────────────────
 *
 * #160 proposed defaulting to Gemini when `NODE_ENV=production`. That is not
 * done here, deliberately. #160's own scope says user text must not reach
 * Vertex before UC-2.1 (#161)'s consent enforcement exists, and a default that
 * switches on with the environment would send it the moment this merged and
 * deployed — before anybody had been asked.
 *
 * So the provider is `none` unless `MAYBESITTER_LLM_PROVIDER` says otherwise.
 * Turning it on is a deployment decision someone makes, not something that
 * happens because a branch landed. `none` throws immediately, the extraction
 * service falls back to rules, and capture is unaffected.
 *
 * ── One retry, and only when retrying could help ─────────────────
 *
 * A timeout, a throttle or a 5xx might answer differently a moment later; a
 * 400 will not. Retrying the second kind spends the deadline twice to reach
 * the same fallback, so only the first kind is retried, once, with jitter so
 * that a partial outage does not turn every instance into a synchronised
 * hammer. With a fallback model the retry goes there instead, and a 404 (the
 * model was withdrawn) becomes worth retrying too. Still one retry: a fallback
 * is the second attempt, never a third.
 */
import { createGeminiProvider, fallbackModelFor, isModelGone, isRetryable } from './geminiProvider';
import {
  LLMUnavailableError,
  NONE_PROVIDER,
  RETRY_BACKOFF_MAX_MS,
  structuredFromJson,
  type LlmProvider,
  type LlmProviderName,
  type LlmRequest,
  type LlmResponse,
  type LlmStructuredRequest,
} from './llmProvider';

export * from './llmProvider';
export { createGeminiProvider, isRetryable, DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_FALLBACK_MODEL, DEFAULT_VERTEX_LOCATION, fallbackModelFor, thinkingConfigFor, DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS, DEFAULT_STRUCTURED_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, type GenerateContent } from './geminiProvider';
export { toVertexSchema } from './vertexSchema';

export const DEFAULT_MAX_RETRIES = 1;
const RETRY_BASE_MS = 250;
// Base + jitter never reaches `RETRY_BACKOFF_MAX_MS`: the capture boundary's
// time budget counts the back-off at that ceiling (CL1 round 4, N3).
const RETRY_JITTER_MS = RETRY_BACKOFF_MAX_MS - RETRY_BASE_MS;

export function configuredProviderName(env: NodeJS.ProcessEnv = process.env): LlmProviderName {
  const raw = (env.MAYBESITTER_LLM_PROVIDER ?? '').trim();
  if (raw === '') return 'none';
  if (raw === 'gemini' || raw === 'ollama' || raw === 'none') return raw;
  // A typo must not silently become "off" — that is a production incident that
  // looks like normal fallback for however long nobody reads the logs.
  throw new Error(`MAYBESITTER_LLM_PROVIDER must be gemini, ollama or none, not ${JSON.stringify(raw)}`);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wraps a provider so a retryable failure gets exactly one more attempt. */
export function withSingleRetry(
  provider: LlmProvider,
  options: { maxRetries?: number; delayMs?: () => number; fallback?: LlmProvider } = {},
): LlmProvider {
  const maxRetries = options.maxRetries
    ?? Number.parseInt(process.env.MAYBESITTER_LLM_MAX_RETRIES ?? '', 10);
  const retries = Number.isFinite(maxRetries) ? Math.max(0, maxRetries) : DEFAULT_MAX_RETRIES;
  const delayMs = options.delayMs ?? (() => RETRY_BASE_MS + Math.floor(Math.random() * RETRY_JITTER_MS));

  /** One attempt loop, whichever call shape is being retried. */
  async function attempt<T>(run: (target: LlmProvider) => Promise<T>, allowed = retries): Promise<T> {
    let lastError: unknown;
    for (let tries = 0; tries <= allowed; tries += 1) {
      try {
        return await run(tries === 0 ? provider : options.fallback ?? provider);
      } catch (error) {
        lastError = error;
        const worthTrying = isRetryable(error) || (options.fallback !== undefined && isModelGone(error));
        if (tries === allowed || !worthTrying) break;
        await sleep(delayMs());
      }
    }
    throw lastError instanceof Error ? lastError : new LLMUnavailableError('provider_error');
  }

  return {
    name: provider.name,
    generateJson(request: LlmRequest): Promise<LlmResponse> {
      return attempt((target) => target.generateJson(request));
    },
    // Retried on the same terms, and for the same reason: a multipart call is
    // larger and therefore *more* likely to meet a timeout or a throttle, not
    // less. Leaving it unretried would have made the one call shape that needs
    // a second attempt the only one without one.
    generateStructured(request: LlmStructuredRequest): Promise<LlmResponse> {
      // A caller that budgets its own attempts gets exactly one here.
      return attempt((target) => target.generateStructured(request), request.retry === false ? 0 : retries);
    },
  };
}

function geminiWithFallback(env: NodeJS.ProcessEnv): LlmProvider {
  const fallback = fallbackModelFor(env);
  return withSingleRetry(createGeminiProvider(), fallback ? { fallback: createGeminiProvider({ model: fallback }) } : {});
}

let cached: { name: LlmProviderName; provider: LlmProvider } | null = null;

/**
 * The configured provider, built once.
 *
 * Cached by name so that a test changing the environment gets a different
 * provider, while a process serving requests does not rebuild an SDK client
 * per capture.
 */
export function getDefaultProvider(env: NodeJS.ProcessEnv = process.env): LlmProvider {
  const name = configuredProviderName(env);
  if (cached?.name === name) return cached.provider;

  const provider = name === 'gemini'
    ? geminiWithFallback(env)
    : name === 'ollama'
      ? withSingleRetry(createOllamaProvider())
      : NONE_PROVIDER;
  cached = { name, provider };
  return provider;
}

export function resetProviderForTests(): void {
  cached = null;
}

/**
 * Ollama, kept for local development only.
 *
 * It has no place in production — it is a model on localhost — but it is how
 * the capture pipeline is exercised offline, and deleting it would make
 * "develop against a real model" mean "point at Vertex", which is the thing
 * this whole issue is trying to keep deliberate.
 */
function createOllamaProvider(): LlmProvider {
  const generateJson = async (request: LlmRequest): Promise<LlmResponse> => {
    const { callOllama } = await import('../localLLMProvider');
    const startedAt = Date.now();
    const text = await callOllama(`${request.system}\n\n${request.user}`.trim());
    return {
      text,
      model: process.env.MAYBESITTER_LLM_MODEL ?? 'llama3.2',
      latencyMs: Date.now() - startedAt,
      // Ollama's response carries counts this adapter does not read; the cost
      // guard exists for the hosted provider, and local calls cost nothing.
      promptTokens: 0,
      outputTokens: 0,
    };
  };
  return {
    name: 'ollama',
    generateJson,
    // Text through, bytes refused. `callOllama` posts one prompt string; there
    // is no inline-data shape to map to, and pretending there is would hand a
    // channel a provider that silently read nothing.
    generateStructured: structuredFromJson(generateJson),
  };
}
