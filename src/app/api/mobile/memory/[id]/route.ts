import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../../lib/auth/mobileAuth';
import {
  MemoryNotFoundError,
  MemorySupersedeConflictError,
  MemoryValidationError,
  deleteMemory,
  patchMemory,
} from '../../../../../../lib/services/mobile/memoryService';
import { moduleDisabledResponse } from '../../../../../../lib/services/mobile/moduleGate';
import { MemoryWriteRefusedError } from '../../../../../../lib/runtimeMemory/runtimeMemoryStore';
import { mobileError } from '../../../../../../lib/services/mobile/response';
import { RequestBodyTooLargeError, readJsonBody, requestBodyTooLargeResponse } from '../../../../../../lib/net/requestBody';
import { resolveModuleRuntime } from '../../../../../../src/contracts/v1/runtimeControls';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * An id that is not this account's answers exactly as an id that does not
 * exist. Anything else would confirm the record is real and somebody's.
 */
function notFound(): Response {
  return Response.json({ success: false, error: 'not found', reason: 'memory_not_found' }, { status: 404 });
}

/** Edits a fact by superseding it, keeping the previous version behind it. */
export async function PATCH(request: Request, context: RouteContext) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  const disabled = moduleDisabledResponse('memory');
  if (disabled && resolveModuleRuntime('goalPlan').mode !== 'enabled') return disabled;

  let body: { content?: unknown };
  try {
    body = await readJsonBody(request) as typeof body;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(error);
    return mobileError('Invalid JSON request body');
  }

  const { id } = await context.params;
  try {
    const updated = await patchMemory(user.uid, id, body?.content, new Date().toISOString());
    return Response.json({ success: true, memory: updated });
  } catch (error) {
    // A delete-all or a consent change holds the personalization fence
    // (M5B2A-R32-003): nothing was written; asking again works.
    if (error instanceof MemoryWriteRefusedError) {
      return Response.json({ success: false, error: 'personalization is changing', reason: 'personalization_busy' }, { status: 503 });
    }
    if (error instanceof MemoryNotFoundError) return notFound();
    if (error instanceof MemorySupersedeConflictError) {
      return Response.json(
        { success: false, error: 'memory_changed', reason: 'memory_changed' },
        { status: 409 },
      );
    }
    if (error instanceof MemoryValidationError) {
      return Response.json({ success: false, error: error.message, reason: 'invalid_memory' }, { status: 400 });
    }
    return mobileError(error instanceof Error ? error.message : 'could not edit the fact', 500);
  }
}

/** Hard-deletes the fact and every record in its supersession chain. */
export async function DELETE(request: Request, context: RouteContext) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  const disabled = moduleDisabledResponse('memory');
  if (disabled && resolveModuleRuntime('goalPlan').mode !== 'enabled') return disabled;

  const { id } = await context.params;
  // «حذف مع إبقاء العادات» (V3-F22-12): a goal's habits stay when asked.
  const keepHabits = new URL(request.url).searchParams.get('keepHabits') === 'true';
  try {
    const deleted = await deleteMemory(user.uid, id, new Date().toISOString(), { keepHabits });
    return Response.json({ success: true, deleted });
  } catch (error) {
    if (error instanceof MemoryNotFoundError) return notFound();
    return mobileError(error instanceof Error ? error.message : 'could not delete the fact', 500);
  }
}
