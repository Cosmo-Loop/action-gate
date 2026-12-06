// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Copilot — frontier model adapter (Anthropic). Catalogue-constrained prompt + enforced JSON.
 *  The model is only an untrusted proposer — the authority is the gate in copilot.ts (citation / PDP / input guard / tiering).
 *  Needs network access and a key → runtime verification happens at the gate; this adapter is the integration point.
 *  Model id: argument > env (ACTIONGATE_MODEL_<ROLE> > ANTHROPIC_MODEL) > default. The models the key may use are listed by listAnthropicModels() (for selection UIs).
 ******************************************************************************/
import axios from 'axios';
import { Agent } from 'https';
import type { CopilotModel } from './copilot';
import { systemPromptParts, userPromptBlocks, readProposal, PROPOSAL_SCHEMA } from './prompt';

/** Model roles (tiers) — a default model per purpose, each overridable through env.
 *  agent  : multi-step agent loop (runAgent) — reasoning and tool choice decide the outcome → Opus class
 *  copilot: single-shot proposals (runCopilot) — short requests, immediate answers → Sonnet class
 *  draft  : bulk generation of semantic-layer drafts (e.g. rule summaries) — many items, cost first → Sonnet class */
export type ModelRole = 'agent' | 'copilot' | 'draft';
/** The model id each role falls back to when neither an argument nor the environment names one (see `resolveModelId`).
 *  Model ids change with provider releases: pin the id by argument or environment where it matters. */
export const MODEL_DEFAULTS: Record<ModelRole, string> = {
  agent: 'claude-opus-5-5',
  copilot: 'claude-sonnet-5-5',
  draft: 'claude-sonnet-5-5',
};
/** Resolve the model id for a role: argument > ACTIONGATE_MODEL_<ROLE> > ANTHROPIC_MODEL > role default. No other variable is read.
 *  @param role @default 'copilot'
 *  @param explicit a model id that wins over everything else when it is a non-empty string. */
export function resolveModelId(role: ModelRole = 'copilot', explicit?: string): string {
  return explicit
    || process.env[`ACTIONGATE_MODEL_${role.toUpperCase()}`]
    || process.env.ANTHROPIC_MODEL
    || MODEL_DEFAULTS[role];
}

/** Options of `anthropicModel`. Every field is optional. */
export interface AnthropicModelOptions {
  /** The model id — any model the account may use. @default the id `resolveModelId(role)` yields */
  model?: string;
  /** The role whose default model and token limit apply. @default 'copilot' */
  role?: ModelRole;
  /** The API key. @default env `ANTHROPIC_API_KEY`; the call throws when neither is set */
  apiKey?: string;
  /** `max_tokens` of the request. Thinking tokens count against it: too small and the JSON is cut off (the proposal then
   *  reads as `failed`). @default 8192 for role `agent`, 2048 otherwise */
  maxTokens?: number;
  /** Time limit of one HTTP request in milliseconds, from sending it to the last byte of the response (a server that keeps
   *  the connection alive by sending a byte now and then does not extend it). A request that runs out is a `ModelRequestError`
   *  with code `ETIMEDOUT` and is retried like other transient failures. @default 60000 */
  timeoutMs?: number;
  /** Largest response body accepted, in bytes, counted after decompression. A larger response is abandoned as soon as it
   *  crosses the limit and becomes a `ModelRequestError` with code `RESPONSE_TOO_LARGE` (not retried). @default 4194304 (4 MiB) */
  maxResponseBytes?: number;
  /** `output_config.effort`. @default omitted — the model's own default */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** Structured output. `'auto'`: enforce the JSON schema via `output_config.format` and, if the API rejects it with 400, use
   *  brace-scan parsing for the rest of this adapter instance · `'on'`: throw a `ModelRequestError` on that rejection ·
   *  `'off'`: brace scan only. @default 'auto' */
  structured?: 'auto' | 'on' | 'off';
  /** API base URL — change it only for a test stub server or a proxy. @default 'https://api.anthropic.com/v1' */
  baseUrl?: string;
  /** Retries of transient failures (408/409/429/5xx, dropped connections, timeouts) with backoff; 0 turns them off. @default 2 */
  maxRetries?: number;
}

const API = 'https://api.anthropic.com/v1';
/** TLS verification is on by default. To disable it (e.g. behind a corporate proxy) set ACTIONGATE_TLS_INSECURE=1 explicitly — a shipped package must never default to unverified TLS */
const tlsAgent = () => (process.env.ACTIONGATE_TLS_INSECURE === '1' ? new Agent({ rejectUnauthorized: false }) : undefined); // one name only: a switch that turns off TLS verification must not hide under an alias
const VERSION = '2023-06-01';

function keyOf(opts: { apiKey?: string }): string {
  const key = opts.apiKey || process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set (copilot model)');
  return key;
}

/** The error a model adapter throws. It carries only what a host needs to decide (HTTP status, a short provider message, the
 *  network error code) — never the request: an AxiosError holds the API key in config.headers and the whole prompt (business data)
 *  in config.data, and a host that logs `err` the usual way would write both to its log. */
export class ModelRequestError extends Error {
  /** The HTTP status, when the provider answered. */
  readonly status?: number;
  /** The network error code (`ECONNRESET` …) when there was no answer, `ETIMEDOUT` when the request did not complete within its
   *  time limit, `RESPONSE_TOO_LARGE` when the response body exceeded its size limit, or `ABORTED` when the caller stopped waiting. */
  readonly code?: string;
  /** The provider's own error message, at most 300 characters, with the API key masked if the provider echoed it. */
  readonly detail?: string;
  constructor(message: string, info: { status?: number; code?: string; detail?: string } = {}) {
    super(message);
    this.name = 'ModelRequestError';
    if (info.status !== undefined) this.status = info.status;
    if (info.code !== undefined) this.code = info.code;
    if (info.detail !== undefined) this.detail = info.detail;
  }
}

/** The provider's error message from a response body: { error: { message } } (Anthropic, OpenAI) · { error: '...' } · { message } · { detail } (vLLM, proxies) */
function providerMessage(data: unknown): string {
  const d: any = data;
  const m = typeof d?.error?.message === 'string' ? d.error.message
    : typeof d?.error === 'string' ? d.error
    : typeof d?.message === 'string' ? d.message
    : typeof d?.detail === 'string' ? d.detail
    : typeof d === 'string' ? d
    : (() => { try { return JSON.stringify(d ?? ''); } catch { return ''; } })();
  return m;
}

/** Turn whatever axios threw into a ModelRequestError (status, short provider message, network code — nothing else). */
export function toModelError(e: any, secret?: string): ModelRequestError {
  if (e instanceof ModelRequestError) return e;
  const status: number | undefined = typeof e?.response?.status === 'number' ? e.response.status : undefined;
  const code: string | undefined = typeof e?.code === 'string' ? e.code : undefined;
  let detail = status !== undefined ? providerMessage(e.response?.data) : String(e?.message ?? '');
  if (secret) detail = detail.split(secret).join('***');
  detail = detail.slice(0, 300);
  const what = status !== undefined ? `HTTP ${status}` : (code || 'network error');
  return new ModelRequestError(`model request failed: ${what}${detail ? ' — ' + detail : ''}`, { status, code, detail });
}

/** The default largest response body a model adapter accepts (after decompression): 4 MiB — a proposal is a few kilobytes. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** A positive finite option, or its default. */
const positive = (v: unknown, dflt: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : dflt);

const RETRY_STATUS = (s: number) => s === 408 || s === 409 || s === 429 || s >= 500;
const RETRY_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND', 'ERR_SOCKET_CONNECTION_TIMEOUT']);
const MAX_RETRY_WAIT_MS = 60000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long the server asked us to wait (retry-after-ms, then retry-after in seconds or as an HTTP date); undefined when absent or unusable */
function retryAfterMs(headers: any): number | undefined {
  const h = (k: string) => (headers && typeof headers[k] === 'string' ? headers[k] as string : undefined);
  const ms = h('retry-after-ms');
  if (ms !== undefined && ms.trim() !== '' && Number.isFinite(Number(ms))) return Math.max(0, Number(ms));
  const ra = h('retry-after');
  if (ra === undefined || ra.trim() === '') return undefined;
  if (Number.isFinite(Number(ra))) return Math.max(0, Number(ra) * 1000);
  const at = Date.parse(ra);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** POST a model request. Transient failures (408/409/429/5xx, dropped connections, timeouts) are retried up to `maxRetries` times
 *  with exponential backoff, honouring retry-after and x-should-retry, because one overloaded moment should not end a multi-step turn.
 *  Each attempt is bounded as a whole: `cfg.timeout` milliseconds from sending to the last byte (code `ETIMEDOUT`), and a body of
 *  at most `cfg.maxResponseBytes` bytes after decompression (code `RESPONSE_TOO_LARGE`, not retried) — a server that drips its
 *  answer or sends a compressed bomb cannot hold the caller or its memory beyond those bounds.
 *  Redirects are never followed: a custom key header such as x-api-key is forwarded to whatever host a redirect names.
 *  Every failure is rethrown as a ModelRequestError, which carries no request config, headers or body. */
export async function postModel(url: string, body: unknown, cfg: { headers: Record<string, string>; timeout: number; httpsAgent?: any; signal?: AbortSignal; maxResponseBytes?: number }, opts: { maxRetries?: number; secret?: string } = {}): Promise<any> {
  const maxRetries = Math.max(0, Math.floor(Number.isFinite(opts.maxRetries as number) ? (opts.maxRetries as number) : 2));
  const timeout = positive(cfg.timeout, 60000);
  const maxBytes = Math.floor(positive(cfg.maxResponseBytes, MAX_RESPONSE_BYTES));
  const caller = cfg.signal;
  for (let attempt = 0; ; attempt++) {
    // One controller per attempt: aborted by the caller's signal or by this attempt's own deadline, whichever comes first
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, Math.min(timeout, 2 ** 31 - 1));
    const onAbort = () => ctrl.abort();
    if (caller) { if (caller.aborted) ctrl.abort(); else caller.addEventListener('abort', onAbort, { once: true }); }
    try {
      const call = axios.post(url, body, { headers: cfg.headers, httpsAgent: cfg.httpsAgent, timeout, signal: ctrl.signal, maxRedirects: 0, maxContentLength: maxBytes });
      // The deadline holds even when the HTTP client is slow to notice the abort (a chunk arriving at the same moment): whichever
      //  settles first wins, and the call left behind cannot surface as an unhandled rejection
      call.then(undefined, () => undefined);
      return await Promise.race([call, new Promise<never>((_, reject) => {
        if (ctrl.signal.aborted) reject(new Error('aborted'));
        else ctrl.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      })]);
    } catch (e: any) {
      // The caller gave up (the turn's time budget, or the host's abort): nothing is waiting for an answer, so nothing is retried
      if (caller?.aborted) throw new ModelRequestError('model request aborted: the caller stopped waiting', { code: 'ABORTED' });
      if (/maxContentLength size of/.test(String(e?.message))) {
        throw new ModelRequestError(`model response too large: more than ${maxBytes} bytes`, { code: 'RESPONSE_TOO_LARGE' });
      }
      const err: any = timedOut ? new ModelRequestError(`model request failed: no complete response within ${timeout} ms`, { code: 'ETIMEDOUT' }) : e;
      const status: number | undefined = err?.response?.status;
      const should = err?.response?.headers?.['x-should-retry'];
      const transient = should === 'true' ? true : should === 'false' ? false
        : status !== undefined ? RETRY_STATUS(status) : RETRY_CODES.has(String(err?.code));
      if (!transient || attempt >= maxRetries) throw toModelError(err, opts.secret);
      const asked = status !== undefined ? retryAfterMs(err.response?.headers) : undefined;
      if (asked !== undefined && asked > MAX_RETRY_WAIT_MS) throw toModelError(err, opts.secret); // the host decides on long waits
      await sleep(asked ?? Math.min(8000, 500 * 2 ** attempt) * (1 - Math.random() * 0.25));
    } finally {
      clearTimeout(timer);
      if (caller) caller.removeEventListener('abort', onAbort);
    }
  }
}

/** Did the 400 response reject structured output itself (unsupported model, proxy, schema compile refusal)? Only then fall back to brace-scan parsing.
 *  Judged on the provider's error message only and on parameter names only — a 400 about something else (an 'invalid unicode format',
 *  a proxy echoing the request body) must not switch the instance to scan mode. */
export function rejectsStructured(e: unknown): boolean {
  return e instanceof ModelRequestError && e.status === 400 && /output_config|json_schema|response_format|structured output/i.test(e.detail ?? '');
}

/** A `CopilotModel` over the Anthropic Messages API. The request carries the core's system prompt (rules + catalogue, then the
 *  evidence nodes, with prompt-cache boundaries) and the user prompt blocks, and asks for `PROPOSAL_SCHEMA` unless `structured`
 *  is `'off'`. The returned function throws a `ModelRequestError` when the request fails after its retries (never an error
 *  that carries the request, its headers or the key) and an `Error` when no API key is configured. What the model answered
 *  never throws: a refusal, or text that is not a proposal, comes back as an empty proposal. `meta.format` is `'failed'` for a
 *  refusal, for structured output that is not JSON and for text in which no proposal was found (see `readProposal`).
 *  The `signal` of the model input is passed to the HTTP request; an aborted request is not retried.
 *  TLS certificates are verified unless `ACTIONGATE_TLS_INSECURE=1`. */
export function anthropicModel(opts: AnthropicModelOptions = {}): CopilotModel {
  const api = (opts.baseUrl || API).replace(/\/+$/, '');
  // Latch: once a schema-less retry has succeeded after the API refused the schema, later requests go straight to scan mode.
  //  Each request reads the latch once (sent) and uses that value for its own fallback decision and for reading its response, so
  //  concurrent requests never see the mode change under them.
  let structured = (opts.structured ?? 'auto') !== 'off';
  return async ({ request, context, retrieved, handlers, history, signal }) => {
    const key = keyOf(opts);
    const role = opts.role ?? 'copilot';
    const model = resolveModelId(role, opts.model);
    // Prompt cache (per-step cost): the system prompt is two blocks — [rules + handler catalogue] first, identical for every request
    //  against the same catalogue, then the per-request evidence nodes — each with a boundary, so a new request reuses the catalogue
    //  (most of each step's input) and the steps of one turn reuse both. The user blocks up to the one before the last carry the third
    //  boundary: each step only appends one observation block at the end while the prefix stays the same. 3 of the 4 allowed boundaries are used
    const blocks = userPromptBlocks({ request, context, history });
    const mark = blocks.length >= 2 ? blocks.length - 2 : -1;
    const content = blocks.map((text, i) => (i === mark ? { type: 'text', text, cache_control: { type: 'ephemeral' } } : { type: 'text', text }));
    const body = (withSchema: boolean) => {
      const sp = systemPromptParts({ retrieved, handlers, history, structured: withSchema });
      return {
        model, max_tokens: opts.maxTokens ?? (role === 'agent' ? 8192 : 2048),
        system: [{ type: 'text', text: sp.fixed, cache_control: { type: 'ephemeral' } }, { type: 'text', text: sp.evidence, cache_control: { type: 'ephemeral' } }],
        ...((opts.effort || withSchema) ? { output_config: { ...(opts.effort ? { effort: opts.effort } : {}), ...(withSchema ? { format: { type: 'json_schema', schema: PROPOSAL_SCHEMA } } : {}) } } : {}),
        messages: [{ role: 'user', content }],
      };
    };
    const cfg = { headers: { 'x-api-key': key, 'anthropic-version': VERSION, 'content-type': 'application/json' }, httpsAgent: tlsAgent(), timeout: opts.timeoutMs ?? 60000, signal, maxResponseBytes: opts.maxResponseBytes };
    const post = (withSchema: boolean) => postModel(`${api}/messages`, body(withSchema), cfg, { maxRetries: opts.maxRetries, secret: key });
    let sent = structured; let res: any; let note: string | undefined;
    try { res = await post(sent); }
    catch (e) {
      if (!(sent && rejectsStructured(e))) throw e;
      if (opts.structured === 'on') throw new ModelRequestError(`structured output rejected (structured:'on'): ${(e as ModelRequestError).detail ?? ''}`, { status: 400, detail: (e as ModelRequestError).detail });
      sent = false;
      res = await post(false);
      structured = false; note = 'the API rejected output_config.format — falling back to brace-scan parsing (for this instance from now on)';
    }
    const u = res.data?.usage;
    // input_tokens counts only uncached tokens — cache reads/creation are reported separately (pricing: read 0.1x, creation 1.25x). The loop sums them for display
    const usage = u ? { usage: { input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0, cacheRead: Number(u.cache_read_input_tokens) || 0, cacheWrite: Number(u.cache_creation_input_tokens) || 0 } } : {};
    const stop = res.data?.stop_reason;
    const notes = [note, stop === 'max_tokens' ? 'stop_reason max_tokens — raise maxTokens' : undefined].filter(Boolean).join('; ') || undefined;
    // Safety-classifier refusal (stop_reason refusal) — an empty proposal so the gate accepts nothing (do not break the loop with an exception),
    //  reported as a failed read so a host can tell it from a model that had nothing to say
    if (stop === 'refusal') return { answerClaims: [], proposedAction: null, meta: { format: 'failed', note: notes ? `refusal; ${notes}` : 'refusal' }, ...usage };
    // content is an array of blocks — a thinking block may come first, so collect only the text blocks (never reference the first block by position).
    //  No text at all (thinking used up max_tokens) stays empty, so it reads as 'failed' rather than as an empty structured answer
    const text = (res.data?.content || []).filter((c: any) => c?.type === 'text' && typeof c.text === 'string').map((c: any) => c.text).join('\n');
    return { ...readProposal(text, handlers, sent, notes), ...usage };
  };
}

/** One model the API key may use, as `listAnthropicModels` returns it. */
export interface AnthropicModelInfo {
  /** The model id to pass as `AnthropicModelOptions.model`. */
  id: string;
  /** The provider's display name (the id when it gives none). */
  displayName: string;
  /** Creation timestamp as the provider reports it. */
  createdAt?: string;
}

/** Models the key may use (GET /v1/models, at most ten pages of 100). Selection UIs treat this list as a closed set.
 *  Throws a `ModelRequestError` when the request fails and an `Error` when no API key is configured.
 *  @param opts.apiKey @default env `ANTHROPIC_API_KEY`
 *  @param opts.timeoutMs time limit of one page request in milliseconds, up to the last byte of the response. @default 15000
 *  @param opts.maxResponseBytes largest page accepted, in bytes after decompression. @default 4194304 (4 MiB) */
export async function listAnthropicModels(opts: { apiKey?: string; timeoutMs?: number; maxResponseBytes?: number } = {}): Promise<AnthropicModelInfo[]> {
  const key = keyOf(opts);
  const out: AnthropicModelInfo[] = [];
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    let res: any;
    const timeout = positive(opts.timeoutMs, 15000);
    const maxBytes = Math.floor(positive(opts.maxResponseBytes, MAX_RESPONSE_BYTES));
    try {
      res = await axios.get(`${API}/models`, {
        params: { limit: 100, ...(after ? { after_id: after } : {}) },
        headers: { 'x-api-key': key, 'anthropic-version': VERSION }, httpsAgent: tlsAgent(), timeout, maxRedirects: 0,
        // the whole request, body included, is bounded in time and size (axios' own timeout only notices an idle socket)
        signal: AbortSignal.timeout(timeout), maxContentLength: maxBytes,
      });
    } catch (e: any) {
      if (/maxContentLength size of/.test(String(e?.message))) throw new ModelRequestError(`model list response too large: more than ${maxBytes} bytes`, { code: 'RESPONSE_TOO_LARGE' });
      if (e?.code === 'ERR_CANCELED') throw new ModelRequestError(`model request failed: no complete response within ${timeout} ms`, { code: 'ETIMEDOUT' });
      throw toModelError(e, key);
    }
    const data = res.data?.data || [];
    for (const m of data) out.push({ id: String(m.id), displayName: String(m.display_name || m.id), createdAt: m.created_at });
    if (!res.data?.has_more || !res.data?.last_id) break;
    after = res.data.last_id;
  }
  return out;
}
