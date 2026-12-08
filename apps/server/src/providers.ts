/**
 * Model provider registry (Studio agent) — ActionGate knows only "provider address, model list, reachability, latency".
 *  Devices (GPU, temperature, processes) are not ActionGate's concern — that belongs to the OS and drivers (nvidia-smi, Ollama itself).
 *  · Config: apps/server/actiongate.providers.json (git-ignored; example actiongate.providers.example.json). Without it, providers are built from env
 *    (ANTHROPIC_API_KEY → anthropic, OPENAI_BASE_URL → one OpenAI-compatible provider).
 *  · Model ref: `<providerId>::<modelId>`. A bare id without provider means the first anthropic provider (backward compatible).
 *  · Status check: /v1/models per provider (reachability, latency, model count); for Ollama also /api/ps (loaded models). 10-minute cache, ?refresh=1.
 *  · Secrets are never written to the config — apiKeyEnv holds only the env variable name.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { CONFIG_DIR } from './config.js';

const require = createRequire(import.meta.url);
const core = require('@cosmo-loop/action-gate') as typeof import('@cosmo-loop/action-gate');

export interface ProviderDef { id: string; kind: 'anthropic' | 'openai'; label?: string; baseUrl?: string; apiKeyEnv?: string; note?: string; psUrl?: string }
export interface ProviderFile { providers: ProviderDef[]; defaults?: Partial<Record<'agent' | 'copilot' | 'draft', string>> }
export interface ProviderStatus {
  id: string; kind: ProviderDef['kind']; label: string; baseUrl?: string; note?: string;
  ok: boolean; latencyMs?: number; error?: string; checkedAt: string;
  models: { id: string; displayName: string }[];
  loaded?: { name: string; sizeVram?: number; expiresAt?: string }[]; // Ollama /api/ps
}

const FILE = resolve(CONFIG_DIR, 'actiongate.providers.json');
const TTL = 10 * 60 * 1000;
let cache: { at: number; statuses: ProviderStatus[] } | null = null;

export function providerDefs(): ProviderFile {
  if (existsSync(FILE)) {
    const cfg = JSON.parse(readFileSync(FILE, 'utf8')) as ProviderFile;
    cfg.providers = (cfg.providers || []).filter((p) => p && p.id && (p.kind === 'anthropic' || p.kind === 'openai'));
    return cfg;
  }
  const providers: ProviderDef[] = [];
  if (process.env.ANTHROPIC_API_KEY) providers.push({ id: 'anthropic', kind: 'anthropic', label: 'Anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' });
  if (process.env.OPENAI_BASE_URL) providers.push({ id: 'openai', kind: 'openai', label: 'OpenAI-compatible (env)', baseUrl: process.env.OPENAI_BASE_URL, apiKeyEnv: process.env.OPENAI_API_KEY ? 'OPENAI_API_KEY' : undefined });
  return { providers };
}

export function keyOf(p: ProviderDef): string | undefined { return p.apiKeyEnv ? process.env[p.apiKeyEnv] : undefined; }

/** Parse a model ref — 'anthropic::claude-opus-5-5' | 'claude-opus-5-5' (first anthropic provider) */
export function parseModelRef(ref: string, defs = providerDefs()): { provider: ProviderDef; model: string } | null {
  const s = String(ref || '');
  const i = s.indexOf('::');
  if (i > 0) { const p = defs.providers.find((x) => x.id === s.slice(0, i)); return p ? { provider: p, model: s.slice(i + 2) } : null; }
  const p = defs.providers.find((x) => x.kind === 'anthropic') ?? defs.providers[0];
  return p && s ? { provider: p, model: s } : null;
}
export const modelRef = (p: ProviderDef, model: string) => `${p.id}::${model}`;

async function checkOne(p: ProviderDef): Promise<ProviderStatus> {
  const t0 = Date.now();
  const base: ProviderStatus = { id: p.id, kind: p.kind, label: p.label || p.id, baseUrl: p.baseUrl, note: p.note, ok: false, checkedAt: new Date().toISOString(), models: [] };
  try {
    if (p.kind === 'anthropic') {
      const key = keyOf(p); if (!key) throw new Error(`no API key (${p.apiKeyEnv || 'apiKeyEnv not set'})`);
      base.models = (await core.listAnthropicModels({ apiKey: key })).map((m) => ({ id: m.id, displayName: m.displayName }));
    } else {
      const url = String(p.baseUrl || '').replace(/\/+$/, ''); if (!url) throw new Error('baseUrl missing');
      const headers: Record<string, string> = {}; const key = keyOf(p); if (key) headers.authorization = `Bearer ${key}`;
      const res = await fetch(`${url}/models`, { headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`models ${res.status}`);
      const data = await res.json() as { data?: { id: string }[] };
      base.models = (data.data || []).map((m) => ({ id: String(m.id), displayName: String(m.id) }));
      // Ollama: stripping /v1 gives /api/ps with the loaded models (silently skipped if absent)
      const ps = p.psUrl || (/\/v1$/.test(url) ? url.replace(/\/v1$/, '') + '/api/ps' : '');
      if (ps) { try { const r2 = await fetch(ps, { signal: AbortSignal.timeout(4000) }); if (r2.ok) { const d2 = await r2.json() as { models?: { name: string; size_vram?: number; expires_at?: string }[] }; base.loaded = (d2.models || []).map((m) => ({ name: m.name, sizeVram: m.size_vram, expiresAt: m.expires_at })); } } catch { /* optional */ } }
    }
    base.ok = true;
  } catch (e) { base.error = String((e as Error)?.message ?? e); }
  base.latencyMs = Date.now() - t0;
  return base;
}

/** Status of all providers (10-minute cache). force=true re-checks */
export async function providerStatuses(force = false): Promise<ProviderStatus[]> {
  if (!force && cache && Date.now() - cache.at < TTL) return cache.statuses;
  const statuses = await Promise.all(providerDefs().providers.map(checkOne));
  cache = { at: Date.now(), statuses };
  return statuses;
}

/** Default model ref per role — providers.defaults[role] > first anthropic provider + core role default (ACTIONGATE_MODEL_<ROLE> > ANTHROPIC_MODEL > built-in) > first openai provider + OPENAI_MODEL */
export function defaultModelRef(role: 'agent' | 'copilot' | 'draft' = 'agent'): string {
  const defs = providerDefs();
  const d = defs.defaults?.[role]; if (d) { const r = parseModelRef(d, defs); if (r) return modelRef(r.provider, r.model); }
  const a = defs.providers.find((p) => p.kind === 'anthropic'); if (a) return modelRef(a, core.resolveModelId(role));
  const o = defs.providers.find((p) => p.kind === 'openai'); if (o) return modelRef(o, process.env.OPENAI_MODEL || '');
  return '';
}

/** All selectable models (grouped by provider) — unreachable providers keep only their default model (closed set preserved) */
export async function allModels(force = false): Promise<{ default: string; providers: ProviderStatus[]; items: { id: string; displayName: string; provider: string }[] }> {
  const statuses = await providerStatuses(force);
  const def = defaultModelRef('agent');
  const items: { id: string; displayName: string; provider: string }[] = [];
  for (const s of statuses) for (const m of s.models) items.push({ id: `${s.id}::${m.id}`, displayName: m.displayName, provider: s.id });
  if (def && !items.some((m) => m.id === def)) { const r = parseModelRef(def); items.unshift({ id: def, displayName: `${r?.model ?? def} (default, not in list)`, provider: r?.provider.id ?? '' }); }
  return { default: def, providers: statuses, items };
}
