/** The client of the REST API. All calls go to `/api`, which Cloudflare Access protects. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Params = Record<string, string | number | boolean | null | undefined | object>;

export function queryString(params?: Params): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

export async function api<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      credentials: "same-origin",
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "network", "The server did not answer. Check your connection.");
  }
  const text = await response.text();
  let json: unknown;
  try {
    json = text === "" ? null : JSON.parse(text);
  } catch {
    // Cloudflare Access answers with an HTML sign-in page when the session ended.
    throw new ApiError(response.status, "unauthenticated", "Your session ended. Reload the page to sign in.");
  }
  if (!response.ok) {
    const error = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? "internal",
      error?.message ?? "The request failed",
      error?.details,
    );
  }
  return json as T;
}

export const apiGet = <T>(path: string, params?: Params, signal?: AbortSignal) =>
  api<T>("GET", path + queryString(params), undefined, signal);
export const apiPost = <T>(path: string, body: unknown = {}) => api<T>("POST", path, body);
export const apiPatch = <T>(path: string, body: unknown) => api<T>("PATCH", path, body);
export const apiDelete = <T>(path: string, params?: Params) => api<T>("DELETE", path + queryString(params));
