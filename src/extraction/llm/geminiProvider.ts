/**
 * Gemini on Vertex AI (UC-2.0, #160).
 *
 * ── Credentials ──────────────────────────────────────────────────
 *
 * Application Default Credentials, which on Cloud Run is the service account.
 * There is no API key anywhere in this path and no service-account JSON in the
 * repository: a key that exists is a key that can leak, and a hosted model is
 * exactly the kind of thing whose key ends up in a log line.
 *
 * ── Region ───────────────────────────────────────────────────────
 *
 * The EU multi-region endpoint (`eu`), never `global`. Capture text is what a
 * person typed about their life; the app tells them it is processed in the
 * European Union, and `global` routes to wherever has capacity. A single
 * European region is accepted too (the 2.5 models answer only there), so a
 * rollback is two environment values; anything outside the EU is refused.
 *
 * ── The model ────────────────────────────────────────────────────
 *
 * `gemini-3.5-flash-lite`, verified by calling it on 2026-12-10: it and
 * `gemini-3.1-flash-lite` answer on `eu` and return NOT_FOUND in
 * `europe-west1`, `-west3` and `-west4`; `gemini-2.5-flash` is the reverse.
 * 2.5 Flash passed Google's retirement date (2026-10-20), so it may stop
 * without notice. The model and the location move together.
 *
 * `gemini-3.1-flash-lite` is the second attempt when the first is throttled,
 * down or gone (`withSingleRetry` in `index.ts`): it draws on a different
 * capacity pool of the same EU endpoint.
 *
 * ── Every failure is one failure ─────────────────────────────────
 *
 * Timeouts, 429s, 5xx, UNAVAILABLE, DEADLINE_EXCEEDED and aborts all become
 * `LLMUnavailableError`, because the caller does the same thing for all of
 * them: fall back to the rule-based extractor. What differs is the reason,
 * which is recorded so an outage and a throttle are distinguishable later.
 */
import {
  LLMUnavailableError,
  type LlmPart,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type LlmStructuredRequest,
} from './llmProvider';

export const DEFAULT_VERTEX_LOCATION = 'eu';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_TIMEOUT_MS = 8000;
/**
 * The ceiling on an ordinary extraction's answer.
 *
 * One sentence yields one commitment, and 1024 tokens is several times what
 * that shape costs. A multipart call may be reading a page of chat, so
 * `generateStructured` takes its own ceiling and defaults higher.
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
export const DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS = 2048;
/**
 * The deadline for a multipart call, in milliseconds.
 *
 * Forty-five seconds against the text path's eight. `shareLlmProvider` permits
 * 12 MB of inline data, and every one of those bytes is base64'd and uploaded
 * before the model reads the first token; an 8 s ceiling would time out every
 * large share and report it as an outage. Sized against the client's own 60 s
 * upload timeout so the model call cannot outlive the request carrying it.
 */
export const DEFAULT_STRUCTURED_TIMEOUT_MS = 45_000;

/**
 * Bytes, as Vertex takes them: base64 beside the type that was sniffed from
 * them (UC-3.0, #183).
 *
 * `Buffer.from(view.buffer, byteOffset, byteLength)` rather than
 * `Buffer.from(view)`: a `Uint8Array` that is a window onto a larger buffer —
 * which is what slicing a request body gives you — would otherwise be copied
 * whole, and the model would be sent the neighbouring file as well.
 */
function toInlinePart(part: Extract<LlmPart, { kind: 'inlineData' }>): { inlineData: { mimeType: string; data: string } } {
  const data = Buffer.from(part.data.buffer, part.data.byteOffset, part.data.byteLength).toString('base64');
  return { inlineData: { mimeType: part.mediaType, data } };
}

/**
 * The app says the text is processed in the European Union, so only `eu` and
 * the `europe-*` regions inside it pass. `europe-west2` (London) and
 * `europe-west6` (Zurich) carry the name but are outside the Union.
 */
const NON_EU_EUROPEAN_REGIONS = new Set(['europe-west2', 'europe-west6']);
function requireEuLocation(location: string): string {
  const inEu = location === 'eu' || (/^europe-[a-z]+\d+$/.test(location) && !NON_EU_EUROPEAN_REGIONS.has(location));
  if (!inEu) {
    throw new Error('MAYBESITTER_VERTEX_LOCATION must be an EU location, never "global": capture text is processed where we said it would be');
  }
  return location;
}

/**
 * Extraction is a transcription task, not a reasoning one: thinking tokens
 * here are latency and cost for no accuracy. 2.5 turns thinking off with a
 * budget of zero; 3.x takes a level, and `MINIMAL` is its lowest.
 */
export function thinkingConfigFor(model: string): Record<string, unknown> {
  return model.startsWith('gemini-2.5') ? { thinkingBudget: 0 } : { thinkingLevel: 'MINIMAL' };
}

/**
 * The model the one retry goes to, or null to retry the same model. Only a
 * 3.x primary has one: the fallback answers on `eu`, where a 2.5 rollback
 * does not run. `MAYBESITTER_LLM_FALLBACK_MODEL=none` turns it off.
 */
export function fallbackModelFor(env: NodeJS.ProcessEnv = process.env): string | null {
  const primary = env.MAYBESITTER_LLM_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const fallback = env.MAYBESITTER_LLM_FALLBACK_MODEL?.trim() || DEFAULT_GEMINI_FALLBACK_MODEL;
  if (fallback === 'none' || fallback === primary || !primary.startsWith('gemini-3')) return null;
  return fallback;
}

export interface GeminiProviderOptions {
  project?: string;
  location?: string;
  model?: string;
  timeoutMs?: number;
  /** Injected by tests. Production resolves the real SDK client lazily. */
  generate?: GenerateContent;
}

/** The one SDK call this provider makes, narrowed to what it actually uses. */
export type GenerateContent = (input: {
  model: string;
  contents: unknown;
  config: Record<string, unknown>;
}) => Promise<{
  text?: string;
  modelVersion?: string;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  candidates?: Array<{ finishReason?: string }>;
}>;

/**
 * Retryable if the answer might differ next time.
 *
 * A 400 for a malformed schema will be a 400 forever, and retrying it spends
 * the deadline twice to reach the same fallback.
 */
function reasonFor(error: unknown): string | null {
  const status = (error as { status?: number; code?: number }).status ?? (error as { code?: number }).code;
  const message = error instanceof Error ? error.message : String(error);
  if ((error as { name?: string }).name === 'AbortError') return 'timeout';
  if (status === 429) return 'rate_limited';
  if (typeof status === 'number' && status >= 500) return 'server_error';
  if (/UNAVAILABLE|DEADLINE_EXCEEDED|ECONNRESET|ETIMEDOUT|socket hang up/i.test(message)) return 'unavailable';
  return null;
}

/** Non-retryable failures still have to be named, without quoting the body. */
function terminalReason(error: unknown): string {
  const status = (error as { status?: number; code?: number }).status ?? (error as { code?: number }).code;
  if (typeof status === 'number') return `provider_error:${status}`;
  return 'provider_error';
}

async function resolveGenerate(options: GeminiProviderOptions): Promise<GenerateContent> {
  if (options.generate) return options.generate;
  const { GoogleGenAI } = await import('@google/genai');
  const client = new GoogleGenAI({
    vertexai: true,
    project: options.project ?? process.env.MAYBESITTER_GCP_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT,
    location: requireEuLocation(options.location ?? (process.env.MAYBESITTER_VERTEX_LOCATION?.trim() || DEFAULT_VERTEX_LOCATION)),
  });
  return (input) => client.models.generateContent(input as never) as never;
}

export function createGeminiProvider(options: GeminiProviderOptions = {}): LlmProvider {
  const model = options.model ?? (process.env.MAYBESITTER_LLM_MODEL?.trim() || DEFAULT_GEMINI_MODEL);
  const configuredTimeout = Number.parseInt(process.env.MAYBESITTER_LLM_TIMEOUT_MS ?? '', 10);
  const timeoutMs = options.timeoutMs
    ?? (Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : DEFAULT_TIMEOUT_MS);

  /**
   * One call, however the content was assembled.
   *
   * `generateJson` and `generateStructured` differ only in the `contents` they
   * build and the ceiling they ask for; the timeout, the empty-answer rule and
   * the error mapping are the same, and having one copy of them is what keeps
   * a multipart failure reporting the same reasons a text one does.
   */
  async function call(
    parts: unknown[],
    request: { system: string; responseSchema: object; signal?: AbortSignal },
    maxOutputTokens: number,
    deadlineMs: number = timeoutMs,
  ): Promise<LlmResponse> {
    // A caller that already gave up is not called on its behalf. Without this,
    // `withSingleRetry` would answer a caller's abort — which the catch below
    // maps to a retryable `timeout` — with a second, full-length request whose
    // listener is added to a signal that has already fired and so never fires
    // again (CL3 review, I-1: the goal planner's deadline).
    if (request.signal?.aborted) throw new LLMUnavailableError('aborted');
    const generate = await resolveGenerate(options);
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadlineMs);
    // The caller's own abort, chained rather than replacing ours: a user who
    // backed out of a share should stop paying for it immediately, and the
    // deadline still has to fire if they simply wait.
    const onCallerAbort = () => controller.abort();
    request.signal?.addEventListener('abort', onCallerAbort);

    try {
      const response = await generate({
        model,
        // The untrusted text is the *content*; the instructions are the
        // system instruction. Keeping them apart is what makes the
        // BEGIN/END wrapper mean something to the model.
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: request.system,
          responseMimeType: 'application/json',
          responseSchema: request.responseSchema,
          temperature: 0,
          maxOutputTokens,
          thinkingConfig: thinkingConfigFor(model),
          abortSignal: controller.signal,
        },
      });

      const text = response.text ?? '';
      if (text.trim() === '') {
        // A truncated or filtered answer is not an answer. Naming the finish
        // reason keeps "the model refused" separate from "the model broke",
        // and it is a fixed vocabulary, never user content.
        const finish = response.candidates?.[0]?.finishReason ?? 'empty';
        throw new LLMUnavailableError(`empty_response:${finish}`);
      }

      return {
        text,
        model: response.modelVersion ?? model,
        latencyMs: Date.now() - startedAt,
        promptTokens: response.usageMetadata?.promptTokenCount ?? 0,
        // Thinking bills as output. `MINIMAL` may still think, and uncounted
        // tokens would be spend the caps never see.
        outputTokens: (response.usageMetadata?.candidatesTokenCount ?? 0)
          + (response.usageMetadata?.thoughtsTokenCount ?? 0),
      };
    } catch (error) {
      if (error instanceof LLMUnavailableError) throw error;
      // The caller's abort is theirs, not the provider's: not retryable.
      if (request.signal?.aborted) throw new LLMUnavailableError('aborted');
      // The message is never included: a provider error body can quote the
      // request, and the request is the user's sentence (#160 step 10).
      throw new LLMUnavailableError(reasonFor(error) ?? terminalReason(error));
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  return {
    name: 'gemini',
    generateJson(request: LlmRequest): Promise<LlmResponse> {
      return call([{ text: request.user }], request, DEFAULT_MAX_OUTPUT_TOKENS);
    },
    /**
     * The multipart call (UC-3.0, #183).
     *
     * The parts go in the order the caller assembled them, because order is
     * meaning to the model: a channel that puts its framing text before an
     * image and its question after gets a different answer from one that does
     * not, and reordering them here would silently change every channel's
     * prompt.
     *
     * A request with no parts is refused rather than sent. Vertex answers an
     * empty `contents` with a 400, which would be mapped to
     * `provider_error:400` and look like an outage.
     */
    generateStructured(request: LlmStructuredRequest): Promise<LlmResponse> {
      if (request.parts.length === 0) {
        return Promise.reject(new LLMUnavailableError('empty_request'));
      }
      const parts = request.parts.map((part) =>
        part.kind === 'text' ? { text: part.text } : toInlinePart(part),
      );
      return call(
        parts,
        request,
        request.maxOutputTokens ?? DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
        request.timeoutMs ?? DEFAULT_STRUCTURED_TIMEOUT_MS,
      );
    },
  };
}

/** Whether this failure is worth one more attempt. */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof LLMUnavailableError)) return false;
  return ['timeout', 'rate_limited', 'server_error', 'unavailable'].includes(error.reason);
}

/** A model Google has withdrawn answers 404: only a different model can help. */
export function isModelGone(error: unknown): boolean {
  return error instanceof LLMUnavailableError && error.reason === 'provider_error:404';
}
