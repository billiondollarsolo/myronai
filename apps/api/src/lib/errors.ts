import type { Context } from "hono";
import { ErrorCode } from "@myronai/contracts";

/** Application error with a stable code + http status mapping. */
export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const Errors = {
  unauthorized: (msg = "Unauthorized") => new ApiError(ErrorCode.UNAUTHORIZED, msg, 401),
  forbidden: (msg = "Forbidden") => new ApiError(ErrorCode.FORBIDDEN, msg, 403),
  notFound: (msg = "Not found") => new ApiError(ErrorCode.NOT_FOUND, msg, 404),
  validation: (msg = "Validation failed", details?: unknown) =>
    new ApiError(ErrorCode.VALIDATION, msg, 422, details),
  conflict: (msg = "Conflict") => new ApiError(ErrorCode.CONFLICT, msg, 409),
  rateLimited: (msg = "Rate limited", details?: { retryAfter?: number }) =>
    new ApiError(ErrorCode.RATE_LIMITED, msg, 429, details),
  approvalRequired: (msg = "This action requires human approval", details?: unknown) =>
    new ApiError(ErrorCode.APPROVAL_REQUIRED, msg, 202, details),
  internal: (msg = "Internal server error") => new ApiError(ErrorCode.INTERNAL, msg, 500),
};

/** Hono error handler — converts ApiError and ZodError into JSON. */
export function errorHandler(err: Error, c: Context): Response {
  if (err instanceof ApiError) {
    const res = c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
        },
      },
      err.status as 400,
    );
    // Surface Retry-After on 429 so agents can back off instead of blind-retrying.
    if (err.status === 429) {
      const details = err.details as { retryAfter?: number } | undefined;
      const retryAfter =
        typeof details?.retryAfter === "number" && details.retryAfter > 0
          ? Math.ceil(details.retryAfter)
          : 60;
      res.headers.set("Retry-After", String(retryAfter));
    }
    return res;
  }
  console.error("[unhandled]", err);
  return c.json(
    {
      error: {
        code: ErrorCode.INTERNAL,
        message: process.env.NODE_ENV === "production" ? "Internal server error" : err.message,
      },
    },
    500,
  );
}
