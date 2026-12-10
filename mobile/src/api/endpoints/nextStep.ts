import { apiRequest } from '../client';
import {
  nextStepDecisionResponseSchema,
  nextStepResponseSchema,
  smallStepResponseSchema,
  type NextStepDecisionKind,
  type NextStepRecommendation,
  type SmallStepAction,
} from '../schemas/nextStep';

export function getNextStep(locale: string) {
  return apiRequest('GET', '/api/mobile/recommendations/next-step', {
    query: { locale },
    schema: nextStepResponseSchema,
  });
}

/**
 * Records what the user did with the proposal.
 *
 * `proposal` is the **whole recommendation object**, echoed back. #157's table
 * describes a bare `proposalId`; the service reads `input.proposal` and then
 * compares it against the live proposal, answering 409 when they differ
 * (`lib/services/mobile/pilotService.ts`). Sending only an id is the
 * regression the fixture and this comment exist to prevent.
 *
 * `idempotencyKey` is generated once per user decision, not per attempt: it is
 * what makes a double tap one recorded decision rather than two.
 */
export function recordNextStepDecision(input: {
  locale: string;
  decision: NextStepDecisionKind;
  proposal: NextStepRecommendation;
  idempotencyKey: string;
  editedTitle?: string;
  /** When a deferred step becomes eligible again (UC-2.9, #170). */
  deferUntil?: string;
}) {
  return apiRequest('POST', '/api/mobile/recommendations/next-step/actions', {
    body: {
      locale: input.locale,
      decision: input.decision,
      proposal: input.proposal,
      idempotencyKey: input.idempotencyKey,
      ...(input.editedTitle ? { editedTitle: input.editedTitle } : {}),
      ...(input.deferUntil ? { deferUntil: input.deferUntil } : {}),
    },
    schema: nextStepDecisionResponseSchema,
  });
}

/** The model writes the step while the person waits, so it gets longer than a plain read. */
const SMALL_STEP_TIMEOUT_MS = 20_000;

/**
 * The small step of one commitment (owner decision 2026-12-10): `ensure` asks
 * for the first, `smaller` shrinks the one on screen, `done` records it and
 * asks for the next. None of them touches the commitment. A `stepId` that is
 * no longer the active one is refused with a 409.
 */
export function requestSmallStep(input: {
  commitmentId: string;
  action: SmallStepAction;
  stepId?: string;
  locale: string;
}) {
  return apiRequest('POST', '/api/mobile/recommendations/next-step/small-step', {
    body: {
      commitmentId: input.commitmentId,
      action: input.action,
      ...(input.stepId ? { stepId: input.stepId } : {}),
      locale: input.locale,
    },
    schema: smallStepResponseSchema,
    timeoutMs: SMALL_STEP_TIMEOUT_MS,
  });
}
