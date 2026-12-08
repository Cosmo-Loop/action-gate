/**
 * API errors and the failure notices the Shell shows. Kept free of React so the rules can be tested in Node.
 *  · A 401 is an authentication problem (the proxy token does not match the server's), never "the server is down".
 *  · Fastify's default error body is `{ statusCode, error: <reason phrase>, message }`: the reason phrase says nothing,
 *    so the message (a validation issue list when it is JSON) is what reaches the operator.
 */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'ApiError'; }
}

export const UNAUTHORIZED_MESSAGE = "unauthorized — the token the Studio proxy sends does not match the server's ACTIONGATE_API_TOKEN (set it in apps/server/.env or the environment and restart the Studio)";

const REASON_PHRASE = /^(Bad Request|Unauthorized|Forbidden|Not Found|Conflict|Unprocessable Entity|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)$/i;

/** One readable line from a validation issue list (zod) carried as a JSON string; null when it is not one. */
function issues(message: string): string | null {
  try {
    const v = JSON.parse(message) as unknown;
    if (!Array.isArray(v) || v.length === 0) return null;
    return v.map((i: { path?: unknown[]; message?: string }) => `${Array.isArray(i?.path) && i.path.length ? i.path.join('.') + ': ' : ''}${i?.message ?? 'invalid'}`).join('; ');
  } catch { return null; }
}

/** The error a failed response becomes. `body` is the parsed JSON body (or anything else when it was not JSON). */
export function errorFromResponse(status: number, statusText: string, body: unknown): ApiError {
  if (status === 401) return new ApiError(UNAUTHORIZED_MESSAGE, 401);
  const b = (body && typeof body === 'object' ? body : {}) as { error?: unknown; message?: unknown };
  const err = typeof b.error === 'string' ? b.error.trim() : '';
  const msg = typeof b.message === 'string' ? b.message.trim() : '';
  let text = err && !REASON_PHRASE.test(err) ? err : msg ? (issues(msg) ?? msg) : err || statusText;
  if (!text) text = `HTTP ${status}`;
  else if (!text.includes(String(status))) text = `HTTP ${status} — ${text}`;
  return new ApiError(text, status);
}

/** Read a non-OK response into an ApiError (consumes the body). */
export async function readError(r: Response): Promise<ApiError> {
  const raw = await r.text().catch(() => '');
  let body: unknown = {};
  try { body = JSON.parse(raw); } catch { /* not JSON (a proxy page, an empty body): the status line says enough */ }
  return errorFromResponse(r.status, r.statusText, body);
}

export const isUnauthorized = (e: unknown): boolean => e instanceof ApiError && e.status === 401;

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ── Failure notices: every mutation that fails lands here (wired in queryClient.ts), the Shell renders them ──
export interface Notice { id: number; label: string; message: string; at: number }
let notices: Notice[] = [];
let seq = 0;
let authFailed = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const noticeStore = {
  subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
  notices: () => notices,
  authFailed: () => authFailed,
};

/** Record a failed action. At most the last 5 stay so a repeating failure cannot bury the screen. */
export function reportFailure(label: string, err: unknown): void {
  if (isUnauthorized(err)) setAuthFailed(true);
  notices = [...notices, { id: ++seq, label, message: errorText(err), at: Date.now() }].slice(-5);
  emit();
}
export function dismissNotice(id: number): void { notices = notices.filter((n) => n.id !== id); emit(); }
export function setAuthFailed(v: boolean): void { if (authFailed !== v) { authFailed = v; emit(); } }

/**
 * What the status line at the bottom of the rail says. Green only when the server answered as an authorized caller:
 * the liveness endpoint answers 200 without a token too, so a 200 alone proves nothing about access.
 */
export function serverStatus(health: { journal?: string; operator?: string | null } | undefined, healthError: unknown, auth: boolean): { tone: 'ok' | 'error'; text: string } {
  if (auth || isUnauthorized(healthError) || (health && !health.journal)) return { tone: 'error', text: 'unauthorized — token mismatch' };
  if (!health) return { tone: 'error', text: healthError ? `server not reachable — ${errorText(healthError)}` : 'server not connected' };
  return { tone: 'ok', text: `server · ${health.journal} · ${health.operator ?? 'no-operator'}` };
}
