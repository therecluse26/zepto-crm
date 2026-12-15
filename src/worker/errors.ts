export type ErrorCode =
  | "bad_request"
  | "validation_failed"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "too_many_rows"
  | "rate_limited"
  | "write_budget_reached"
  | "access_not_configured"
  | "email_not_sent"
  | "bad_origin"
  | "internal";

/** An error with a stable code. The HTTP layer and the MCP server turn it into a response. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError("bad_request", 400, message, details);
export const unauthenticated = (message = "Sign-in is required") =>
  new AppError("unauthenticated", 401, message);
export const forbidden = (message = "You do not have permission to do this") =>
  new AppError("forbidden", 403, message);
export const notFound = (what: string) => new AppError("not_found", 404, `${what} was not found`);
export const conflict = (message: string, details?: unknown) =>
  new AppError("conflict", 409, message, details);
