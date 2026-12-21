/**
 * Error carrying an HTTP status + machine-readable code. Thrown from stores
 * and services and rendered by the app-level error handler — a deliberate
 * shortcut over a separate domain-error hierarchy at this codebase's size.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  static notFound(what: string, id: string | number): ApiError {
    return new ApiError(404, 'not_found', `${what} ${id} does not exist`);
  }

  static conflict(code: string, message: string, details?: Record<string, unknown>): ApiError {
    return new ApiError(409, code, message, details);
  }

  static badRequest(code: string, message: string, details?: Record<string, unknown>): ApiError {
    return new ApiError(400, code, message, details);
  }
}

/**
 * The reply body `http/app.ts` sends for an `ApiError`: its code and message,
 * and its details only when it has some. Route tests use it too, so they check
 * the envelope the daemon actually answers with.
 */
export function apiErrorBody(err: ApiError): {
  error: { code: string; message: string; details?: Record<string, unknown> };
} {
  return {
    error: {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
  };
}
