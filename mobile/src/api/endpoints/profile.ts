import {
  aiContextImportConfirmedSchema,
  aiContextImportProposalSchema,
  type ImportAssistant,
} from '../schemas/aiContextImport';
import { apiRequest } from '../client';
import {
  profileConfirmedSchema,
  profileProposalSchema,
  memoryCreatedSchema,
  memoryDeletedSchema,
  memoryListSchema,
  memorySuggestionDecisionSchema,
  profileResponseSchema,
  routineSavedSchema,
  type MemoryAdaptive,
  type MemoryItem,
  type MemorySuggestion,
  type ProfileResponse,
} from '../schemas/profile';
import type { RoutineProfilePayload } from '../../features/routine/routineProfile';
import type { Locale } from '../../i18n/locale';

/**
 * The routine profile and the memory it becomes (UC-2.7a, #167).
 *
 * Every one of these answers 404 when `MAYBESITTER_FEATURE_MEMORY` is off. The
 * screens treat that as "this section does not exist" and hide it, rather than
 * as an error to show somebody.
 */
/**
 * `asUid` on every read and write here binds it to the account that asked
 * (M5B2A-R32-001): if another account signs in while the token is fetched, the
 * request is never sent under the new account's token, and its answer is never
 * read for it. Only `apiRequest` checks, and only when `asUid` is supplied.
 */
type Bound = { asUid?: string };

function bound(options: Bound): Bound {
  return options.asUid !== undefined ? { asUid: options.asUid } : {};
}

export function getProfile(options: Bound & { signal?: AbortSignal } = {}): Promise<ProfileResponse> {
  return apiRequest('GET', '/api/mobile/profile', {
    schema: profileResponseSchema,
    ...bound(options),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/**
 * The whole profile, every time — not a patch.
 *
 * That is what lets the phone re-send its latest copy after a failed sync
 * without a replay queue: the call is idempotent, so sending it twice is the
 * same as sending it once (UC-1.R4 #157's no-offline-queue rule).
 */
export function putRoutine(profile: RoutineProfilePayload, options: Bound = {}) {
  return apiRequest('PUT', '/api/mobile/profile/routine', {
    body: profile,
    schema: routineSavedSchema,
    ...bound(options),
  });
}

/** `asUid` binds the read to the account that asked (M5B2A-R9-002): another account's memory never answers it. */
export function listMemory(
  options: { asUid?: string; signal?: AbortSignal } = {},
): Promise<{ items: MemoryItem[]; suggestions: MemorySuggestion[]; adaptive: MemoryAdaptive | null }> {
  return apiRequest('GET', '/api/mobile/memory', {
    schema: memoryListSchema,
    ...(options.asUid !== undefined ? { asUid: options.asUid } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** Bound to the account that typed it (M5B2A-R32-001): A's words are never stored in B's memory. */
export function createMemory(
  input: { kind: 'fact' | 'preference' | 'goal'; content: string; language: 'ar' | 'he' | 'en' | 'mixed' },
  options: Bound = {},
) {
  return apiRequest('POST', '/api/mobile/memory', { body: input, schema: memoryCreatedSchema, expectStatus: 201, ...bound(options) });
}

/**
 * An edit supersedes: the reply carries a **new** id, and the old one is gone
 * from the list. `asUid` binds it to the account that asked, through the
 * token, the 401 refresh and the answer (M6A2-APP-008): one account's words
 * are never sent under another's token.
 */
export function patchMemory(id: string, content: string, options: { asUid?: string } = {}) {
  return apiRequest('PATCH', `/api/mobile/memory/${encodeURIComponent(id)}`, {
    body: { content },
    schema: memoryCreatedSchema,
    ...(options.asUid !== undefined ? { asUid: options.asUid } : {}),
  });
}

/**
 * Removes the fact and every record in its supersession chain. Irreversible.
 * A goal takes its plan's open steps and habits with it; `keepHabits` keeps
 * the habits (QA v3 V3-F22-12).
 */
export function deleteMemory(id: string, options: { asUid?: string; keepHabits?: boolean } = {}) {
  return apiRequest('DELETE', `/api/mobile/memory/${encodeURIComponent(id)}${options.keepHabits ? '?keepHabits=true' : ''}`, {
    schema: memoryDeletedSchema,
    ...(options.asUid !== undefined ? { asUid: options.asUid } : {}),
  });
}

/**
 * Keeps a suggestion (UC-3.16, #202). The server recomputes it and stores its
 * own sentence in `language`; a 409 means the suggestion is no longer offered.
 */
export function keepMemorySuggestion(suggestion: Pick<MemorySuggestion, 'ruleId' | 'fingerprint'>, language: 'ar' | 'he' | 'en', options: { asUid?: string } = {}) {
  return apiRequest('POST', `/api/mobile/memory/suggestions/${encodeURIComponent(suggestion.ruleId)}`, {
    body: { decision: 'keep', fingerprint: suggestion.fingerprint, language },
    schema: memorySuggestionDecisionSchema,
    expectStatus: 201,
    ...(options.asUid !== undefined ? { asUid: options.asUid } : {}),
  });
}

/** "Not right": the same claim is not offered again until what it would say changes. */
export function dismissMemorySuggestion(suggestion: Pick<MemorySuggestion, 'ruleId' | 'fingerprint'>, options: { asUid?: string } = {}) {
  return apiRequest('POST', `/api/mobile/memory/suggestions/${encodeURIComponent(suggestion.ruleId)}`, {
    body: { decision: 'dismiss', fingerprint: suggestion.fingerprint },
    schema: memorySuggestionDecisionSchema,
    ...(options.asUid !== undefined ? { asUid: options.asUid } : {}),
  });
}

export function deleteAllMemory(options: { asUid?: string } = {}) {
  return apiRequest('DELETE', '/api/mobile/memory', { schema: memoryDeletedSchema, ...(options.asUid !== undefined ? { asUid: options.asUid } : {}), });
}

/**
 * Reads a self-description and proposes what it might mean (UC-2.7b, #168).
 *
 * Answers 403 `consent_required` when AI processing has not been agreed to,
 * which the screen renders as the manual-entry path rather than as an error —
 * declining is a normal choice, not a failure.
 */
/** `locale`: the app language, so the suggestions come back in it (M6A-008). */
export function describeProfile(text: string, locale?: 'ar' | 'en' | 'he', options: Bound = {}) {
  return apiRequest('POST', '/api/mobile/profile/describe', {
    body: { text, ...(locale ? { locale } : {}) },
    schema: profileProposalSchema,
    ...bound(options),
  });
}

/**
 * Saves the suggestions the user ticked, and only those.
 *
 * `content` on an entry is the user's edit; sending it makes the stored fact
 * `user_stated` rather than `model_inferred`, which is what the provenance
 * chip on the memory screen then shows.
 */
export function confirmProfileSuggestions(
  proposalId: string,
  accepted: { index: number; content?: string }[],
  options: Bound = {},
) {
  return apiRequest('POST', '/api/mobile/profile/describe/confirm', {
    body: { proposalId, accepted },
    schema: profileConfirmedSchema,
    ...bound(options),
  });
}

/**
 * Reads a profile another AI assistant wrote about the user.
 *
 * Refusals the screen has to tell apart, all of them carrying a `reason`:
 * 403 `consent_required` (offer to turn AI on), 400 `import_too_long` (the
 * paste is too big, and `maxCharacters` says by how much), 400
 * `invalid_assistant`, and 429 `import_rate_limited`. None of them is an error
 * the user caused by doing something wrong, so none should read like one.
 *
 * The paste is not stored and is not echoed back. What returns is the
 * candidates, plus how many existing records they were compared against.
 */
export function importAiContext(text: string, assistant: ImportAssistant, locale?: Locale, options: Bound = {}) {
  return apiRequest('POST', '/api/mobile/profile/import', {
    // The app's UI language: the candidates are written in it (owner request 2026-09-30).
    body: { text, assistant, ...(locale ? { locale } : {}) },
    schema: aiContextImportProposalSchema,
    ...bound(options),
  });
}

/**
 * Saves the candidates the user kept, and only those.
 *
 * `content` is the user's edit, which makes the stored fact `user_stated`.
 * `resolve` is read only on a conflict row: `'replace'` supersedes the record
 * it disagrees with, and anything else — including leaving it out — keeps both.
 */
export function confirmAiContextImport(
  proposalId: string,
  accepted: { index: number; content?: string; resolve?: 'replace' | 'keep_both' }[],
  options: Bound = {},
) {
  return apiRequest('POST', '/api/mobile/profile/import/confirm', {
    body: { proposalId, accepted },
    schema: aiContextImportConfirmedSchema,
    ...bound(options),
  });
}
