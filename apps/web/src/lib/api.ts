/**
 * Browser API client. Always same-origin (/api/...), so host-only auth cookies and the tenant/surface
 * resolution by Host work unchanged. State-changing calls carry the CSRF token, fetched once and kept in memory.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

let csrf: Promise<string> | null = null;

function csrfToken(refetch = false): Promise<string> {
  if (!csrf || refetch) {
    csrf = fetch("/api/v1/auth/csrf", { credentials: "same-origin" })
      .then((r) => r.json() as Promise<{ csrfToken: string }>)
      .then((b) => b.csrfToken)
      .catch((e: unknown) => {
        csrf = null;
        throw e;
      });
  }
  return csrf;
}

async function send(method: Method, path: string, body: unknown, freshCsrf: boolean, extra: Record<string, string> = {}): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json", ...extra };
  const file = typeof Blob !== "undefined" && body instanceof Blob ? body : null;
  if (file) {
    // uploads go as the raw body; the server checks the type against the file's own bytes
    headers["Content-Type"] = file.type || "application/octet-stream";
    if (file instanceof File) headers["X-File-Name"] = encodeURIComponent(file.name);
  } else if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["x-csrf-token"] = await csrfToken(freshCsrf);
  return fetch(`/api${path}`, {
    method,
    headers,
    credentials: "same-origin",
    body: file ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

/** Hands a file to the browser's download. */
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function toError(res: Response): Promise<ApiError> {
  const b = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
  return new ApiError(res.status, b?.error?.code ?? "HTTP_ERROR", b?.error?.message ?? "حصلت مشكلة. جرب تاني.", b?.error?.details);
}

/**
 * One API "scope" per signed-in audience. `refreshPath` is the endpoint that rotates this audience's
 * refresh cookie; a 401 triggers a single refresh attempt, then the original call is retried once.
 */
export function createApi(refreshPath: string | null) {
  let refreshing: Promise<boolean> | null = null;

  const refresh = () => {
    if (!refreshPath) return Promise.resolve(false);
    refreshing ??= send("POST", refreshPath, undefined, false)
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => setTimeout(() => (refreshing = null), 0));
    return refreshing;
  };

  async function raw(method: Method, path: string, body?: unknown, extra?: Record<string, string>): Promise<Response> {
    let res = await send(method, path, body, false, extra);
    if (res.status === 403) {
      const err = await toError(res.clone());
      if (err.code === "CSRF_INVALID") res = await send(method, path, body, true, extra);
    }
    if (res.status === 401 && path !== refreshPath && (await refresh())) res = await send(method, path, body, false, extra);
    if (!res.ok) throw await toError(res);
    return res;
  }

  async function call<T>(method: Method, path: string, body?: unknown, extra?: Record<string, string>): Promise<T> {
    const res = await raw(method, path, body, extra);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  return {
    get: <T>(path: string) => call<T>("GET", path),
    /** `idempotencyKey`: the same key sent again returns the first result instead of acting twice. */
    post: <T = void>(path: string, body?: unknown, idempotencyKey?: string) =>
      call<T>("POST", path, body ?? {}, idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined),
    put: <T = void>(path: string, body: unknown) => call<T>("PUT", path, body),
    patch: <T = void>(path: string, body: unknown) => call<T>("PATCH", path, body),
    delete: <T = void>(path: string) => call<T>("DELETE", path),
    /** Sends a file (image, PDF or CSV) as the raw request body: PUT replaces an attachment, POST adds one or sends it to be read. */
    upload: <T = void>(path: string, file: File, method: "PUT" | "POST" = "PUT") => call<T>(method, path, file),
    /** A file the server makes (PDF, ZPL), saved under the name it gives. With a body it is a POST. */
    download: async (path: string, body?: unknown) => {
      const res = await raw(body === undefined ? "GET" : "POST", path, body);
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "file";
      saveFile(await res.blob(), name);
      return name;
    },
  };
}

export const platformApi = createApi("/v1/platform/auth/refresh");
/** Unauthenticated calls (product site). */
export const publicApi = createApi(null);
