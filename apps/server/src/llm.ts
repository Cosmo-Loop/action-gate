/**
 * Server-side LLM call (for semantic-layer drafts) — Anthropic Messages API, JSON enforced. A "text → JSON" utility separate from the core CopilotModel.
 *  · Key: ANTHROPIC_API_KEY (apps/server/.env). Model: role 'draft' — ACTIONGATE_MODEL_DRAFT > ANTHROPIC_MODEL > claude-sonnet-5-5.
 *  · The result is untrusted — the caller passes it through the deterministic gate (ingest promotionGate: llm → DRAFT, evidence required).
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_ROOT } from './config.js';

/** Keep the raw text of a failed parse (debugging, git-ignored). */
function dumpFail(raw: string, why: string) { try { const d = resolve(APP_ROOT, '.llm-fail'); mkdirSync(d, { recursive: true }); appendFileSync(resolve(d, `${new Date().toISOString().replace(/[:.]/g, '-')}.txt`), `# ${why}\n${raw}\n`); } catch { /* noop */ } }

export interface LlmJsonOptions { system: string; user: string; maxTokens?: number; timeoutMs?: number }

export function llmEnabled(): boolean { return !!process.env.ANTHROPIC_API_KEY; }
/** Semantic-draft model = role 'draft' (bulk, cost first): ACTIONGATE_MODEL_DRAFT > ANTHROPIC_MODEL > claude-sonnet-5-5 */
export function llmModelName(): string { return process.env.ACTIONGATE_MODEL_DRAFT || process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5'; }

export async function generateJson<T = unknown>(o: LlmJsonOptions): Promise<{ json: T; raw: string; model: string; usage?: { input: number; output: number } }> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY missing');
  const model = llmModelName();
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), o.timeoutMs ?? 90000);
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: o.maxTokens ?? 2500, system: o.system, messages: [{ role: 'user', content: o.user }] }),
    });
    if (!res.ok) throw new Error(`anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json() as { content?: { type: string; text?: string }[]; usage?: { input_tokens: number; output_tokens: number }; stop_reason?: string };
    const raw = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n');
    if (data.stop_reason === 'max_tokens') { dumpFail(raw, 'max_tokens'); throw new Error(`JSON truncated (max_tokens=${o.maxTokens ?? 2500}) — raise the output cap or shorten the summary`); }
    let json: T;
    try { json = parseJsonLoose<T>(raw); } catch (e) { dumpFail(raw, String((e as Error).message)); throw e; }
    return { json, raw, model, usage: data.usage ? { input: data.usage.input_tokens, output: data.usage.output_tokens } : undefined };
  } finally { clearTimeout(t); }
}

/** Recovering JSON parser for model output — strips code fences, surrounding prose, smart quotes, trailing commas and control characters, and fixes
 *  unescaped double quotes inside strings with a deterministic scanner (a `"` inside a string followed by whitespace, `,:}]` or EOF closes it; otherwise it is literal). Throws (with part of the raw text) on failure */
export function parseJsonLoose<T>(raw: string): T {
  let s = String(raw ?? '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < 0) throw new Error(`no JSON in model response: ${s.slice(0, 120)}`);
  s = s.slice(a, b + 1).replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');
  const candidates = [s, s.replace(/,\s*([}\]])/g, '$1'), repairQuotes(s), repairQuotes(s).replace(/,\s*([}\]])/g, '$1')];
  let lastErr: unknown;
  for (const c of candidates) { try { return JSON.parse(c) as T; } catch (e) { lastErr = e; } }
  throw new Error(`JSON parse failed: ${String((lastErr as Error)?.message).slice(0, 100)} | raw: ${s.slice(0, 160)}`);
}

export function repairQuotes(s: string): string {
  let out = ''; let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!inStr) { out += ch; if (ch === '"') inStr = true; continue; }
    if (ch === '\\') { out += ch + (s[i + 1] ?? ''); i++; continue; }
    if (ch === '"') {
      let j = i + 1; while (j < s.length && /[ \t\r\n]/.test(s[j])) j++;
      const nx = s[j];
      if (nx === undefined || nx === ',' || nx === ':' || nx === '}' || nx === ']') { out += ch; inStr = false; }
      else out += '\\"';
      continue;
    }
    if (ch === '\n') { out += '\\n'; continue; } // a literal newline inside a string
    out += ch;
  }
  return out;
}

/** Single retry — if the first response does not parse as JSON, report the error and ask again (model is untrusted, one retry only) */
export async function generateJsonRetry<T = unknown>(o: LlmJsonOptions): Promise<ReturnType<typeof generateJson<T>> extends Promise<infer R> ? R : never> {
  try { return await generateJson<T>(o); }
  catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (!/JSON/.test(msg)) throw e;
    return generateJson<T>({ ...o, user: `${o.user}\n\n(The previous response failed to parse as JSON: ${msg.slice(0, 100)}. Escape double quotes inside strings as \\" and output exactly one JSON object with no explanation.)` });
  }
}
