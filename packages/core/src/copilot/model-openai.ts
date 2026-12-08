// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Copilot — OpenAI-compatible Chat Completions adapter.
 *  Plugs local inference servers (Ollama, vLLM, anything speaking /v1/chat/completions) and OpenAI-family models in through the same code.
 *  The model is only an untrusted proposer — the authority is the gate in copilot.ts. A weaker model never changes the allowed set.
 *  Settings: arguments first, then env (OPENAI_BASE_URL, OPENAI_MODEL, OPENAI_API_KEY). A local server needs no key.
 ******************************************************************************/
import type { CopilotModel } from './copilot';
import { systemPrompt, userPrompt, readProposal, PROPOSAL_SCHEMA } from './prompt';
import { postModel, rejectsStructured, ModelRequestError } from './model';

/** Options of `openaiModel`. Every field is optional when the environment names the server and the model. */
export interface OpenAIModelOptions {
  /** Base URL of the server, up to and including `/v1` (a trailing slash is ignored), for example `http://127.0.0.1:11434/v1`.
   *  @default env `OPENAI_BASE_URL`; the call throws when neither is set */
  baseUrl?: string;
  /** The model id. @default env `OPENAI_MODEL`; the call throws when neither is set */
  model?: string;
  /** Sent as a bearer token. @default env `OPENAI_API_KEY`; without either no `authorization` header is sent (a local server needs none) */
  apiKey?: string;
  /** Time limit of one HTTP request in milliseconds, from sending it to the last byte of the response (a server that keeps
   *  the connection alive by sending a byte now and then does not extend it). A request that runs out is a `ModelRequestError`
   *  with code `ETIMEDOUT` and is retried like other transient failures. @default 60000 */
  timeoutMs?: number;
  /** Largest response body accepted, in bytes, counted after decompression. A larger response is abandoned as soon as it
   *  crosses the limit and becomes a `ModelRequestError` with code `RESPONSE_TOO_LARGE` (not retried). @default 4194304 (4 MiB) */
  maxResponseBytes?: number;
  /** Output token limit. @default 1024 */
  maxTokens?: number;
  /** Name of the output-length field: `'max_tokens'` (Ollama, vLLM, older OpenAI models) or `'max_completion_tokens'` (OpenAI
   *  reasoning models, which refuse `max_tokens`). @default 'max_tokens' */
  maxTokensParam?: 'max_tokens' | 'max_completion_tokens';
  /** Sampling temperature. `null` leaves the field out — for models that accept only their default. @default 0 */
  temperature?: number | null;
  /** Extra request fields a particular server needs (for example `reasoning_effort`, `top_p`). They cannot replace `model`,
   *  `messages` or `response_format`. @default none */
  extraBody?: Record<string, unknown>;
  /** Retries of transient failures (408/409/429/5xx, dropped connections, timeouts) with backoff; 0 turns them off. @default 2 */
  maxRetries?: number;
  /** Structured output. `'auto'`: request `response_format` json_schema (strict) and, if the server rejects it with 400, use
   *  brace-scan parsing for the rest of this instance · `'on'`: throw a `ModelRequestError` on that rejection · `'off'`: brace
   *  scan only. Compatible servers differ in what they support; `'auto'` absorbs the difference. @default 'auto' */
  structured?: 'auto' | 'on' | 'off';
}

/** The response content is either a string or an array of parts ({type:'text', text}) — read both */
function contentText(msg: any): string {
  const c = msg?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter((p: any) => p?.type === 'text' && typeof p.text === 'string').map((p: any) => p.text).join('\n');
  return '';
}

/** A `CopilotModel` over an OpenAI-compatible Chat Completions endpoint (`<baseUrl>/chat/completions`): local inference servers
 *  and OpenAI-style APIs through the same code. The returned function throws a `ModelRequestError` when the request fails after
 *  its retries and an `Error` when no base URL or model is configured. What the model answered never throws: a refusal, or
 *  text that is not a proposal, comes back as an empty proposal. `meta.format` is `'failed'` for a refusal, for structured
 *  output that is not JSON and for text in which no proposal was found (see `readProposal`).
 *  The `signal` of the model input is passed to the HTTP request; an aborted request is not retried. */
export function openaiModel(opts: OpenAIModelOptions = {}): CopilotModel {
  // Latch: set only after a schema-less retry succeeded; each request reads it once and keeps that mode for its fallback and its reading (concurrency-safe)
  let structured = (opts.structured ?? 'auto') !== 'off';
  return async ({ request, context, retrieved, handlers, history, signal }) => {
    const baseUrl = (opts.baseUrl || process.env.OPENAI_BASE_URL || '').replace(/\/+$/, '');
    if (!baseUrl) throw new Error('OPENAI_BASE_URL is not set (OpenAI-compatible copilot model)');
    const model = opts.model || process.env.OPENAI_MODEL;
    if (!model) throw new Error('OPENAI_MODEL is not set (OpenAI-compatible copilot model)');
    const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const temperature = opts.temperature === undefined ? 0 : opts.temperature;
    const body = (withSchema: boolean) => ({
      ...(opts.extraBody ?? {}),
      model,
      ...(temperature === null ? {} : { temperature }),
      [opts.maxTokensParam ?? 'max_tokens']: opts.maxTokens ?? 1024,
      messages: [
        // one system string, static part (rules + catalogue) first, so a server's automatic prefix cache reuses it across requests
        { role: 'system', content: systemPrompt({ retrieved, handlers, history, structured: withSchema }) },
        { role: 'user', content: userPrompt({ request, context, history }) },
      ],
      ...(withSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'actiongate_proposal', strict: true, schema: PROPOSAL_SCHEMA } } } : {}),
    });
    const cfg = { headers, timeout: opts.timeoutMs ?? 60000, signal, maxResponseBytes: opts.maxResponseBytes };
    const post = (withSchema: boolean) => postModel(`${baseUrl}/chat/completions`, body(withSchema), cfg, { maxRetries: opts.maxRetries, secret: apiKey });
    let sent = structured; let res: any; let note: string | undefined;
    try { res = await post(sent); }
    catch (e) {
      if (!(sent && rejectsStructured(e))) throw e;
      if (opts.structured === 'on') throw new ModelRequestError(`structured output rejected (structured:'on'): ${(e as ModelRequestError).detail ?? ''}`, { status: 400, detail: (e as ModelRequestError).detail });
      sent = false;
      res = await post(false);
      structured = false; note = 'the server rejected response_format json_schema — falling back to brace-scan parsing (for this instance from now on)';
    }
    const choice = res.data?.choices?.[0];
    const msg = choice?.message;
    const u = res.data?.usage;
    const usage = u ? { usage: { input: Number(u.prompt_tokens) || 0, output: Number(u.completion_tokens) || 0 } } : {};
    const finish = choice?.finish_reason;
    const notes = [note, finish === 'length' ? 'finish_reason length — raise maxTokens' : finish === 'content_filter' ? 'finish_reason content_filter' : undefined].filter(Boolean).join('; ') || undefined;
    // A refusal (message.refusal) is a failed read, not an empty answer — the host can tell the two apart through meta
    if (typeof msg?.refusal === 'string' && msg.refusal) return { answerClaims: [], proposedAction: null, meta: { format: 'failed', note: notes ? `refusal; ${notes}` : 'refusal' }, ...usage };
    return { ...readProposal(contentText(msg), handlers, sent, notes), ...usage };
  };
}
