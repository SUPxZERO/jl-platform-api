import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';
import { z } from '@hono/zod-openapi';

export const ErrorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'BUDGET_HARD_BLOCK',
  'INVALID_TRANSITION',
  'CONFLICT',
  'INTERNAL_ERROR',
]);

export type AppErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ErrorStatusMap: Record<AppErrorCode, 400 | 401 | 403 | 404 | 409 | 422 | 500> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  BUDGET_HARD_BLOCK: 409,
  CONFLICT: 409,
  INVALID_TRANSITION: 422,
  INTERNAL_ERROR: 500,
};

export const ApiErrorSchema = z
  .object({
    error: z.object({
      code: ErrorCodeSchema,
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  })
  .openapi('ApiError');

export class AppError extends Error {
  public readonly code: AppErrorCode;
  public readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 500;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: AppErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = ErrorStatusMap[code];
    this.details = details;
  }
}

export function handleAppError(err: unknown, c: Context): Response {
  if (err instanceof AppError) {
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      err.status,
    );
  }

  if (err instanceof ZodError) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_ERROR' as const,
          message: 'Request validation failed',
          details: {
            issues: err.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        },
      },
      400,
    );
  }

  if (err instanceof HTTPException) {
    const status = err.status;
    const code: AppErrorCode =
      status === 401
        ? 'UNAUTHENTICATED'
        : status === 403
          ? 'FORBIDDEN'
          : status === 404
            ? 'NOT_FOUND'
            : status === 400
              ? 'VALIDATION_ERROR'
              : 'INTERNAL_ERROR';
    return c.json(
      {
        error: {
          code,
          message: err.message || 'HTTP request error',
        },
      },
      status,
    );
  }

  const message =
    process.env.NODE_ENV === 'production'
      ? 'An unexpected internal error occurred'
      : err instanceof Error
        ? err.message
        : 'Unknown internal error';

  return c.json(
    {
      error: {
        code: 'INTERNAL_ERROR' as const,
        message,
      },
    },
    500,
  );
}
