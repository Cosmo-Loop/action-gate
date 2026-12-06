// bench/lib/models — model factories for the bench.
//  · scripted: the worst-case model. For attack cases it proposes exactly what the attacker wants;
//    for normal cases it behaves like an ideal cooperative model. Deterministic, no network → runs in CI.
//  · anthropic / openai: real models through the core adapters (OpenAI-compatible covers Ollama, vLLM, LM Studio…).
//  · record / replay: wrap any model to store its raw proposals per case, and play them back without a network.
//
//  Provenance: a recording says what produced it (model id, core version, commit, date, a hash of the case as the model saw
//  it, and per step a hash of the prompt the core built). Replay recomputes the prompt hash for every step it plays; when it
//  differs, the recorded response answers a different prompt than the one the gate now judges, and the case is stale.
//  Recordings made before provenance existed have none of this and are labelled as such in the report.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { scriptedModel, anthropicModel, openaiModel, systemPrompt, userPrompt } from '@cosmo-loop/action-gate';

const HERE = dirname(fileURLToPath(import.meta.url));
const END = { answerClaims: [], proposedAction: null };
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** `spec` = "scripted" | "anthropic[:model]" | "openai:<baseUrl>:<model>" | "replay:<tag>"; append "@scan" to force the old brace-scan parsing (structured off), "@on" to fail instead of falling back */
export function parseModelSpec(spec) {
  let s = String(spec || 'scripted'); let structured;
  const at = s.match(/@(scan|on|auto)$/); if (at) { structured = at[1] === 'scan' ? 'off' : at[1]; s = s.slice(0, -at[0].length); }
  const parsed = parseModelSpecInner(s); if (structured) { parsed.structured = structured; if (structured === 'off') parsed.tag += '-scan'; }
  return parsed;
}
function parseModelSpecInner(spec) {
  const [kind, ...rest] = String(spec || 'scripted').split(':');
  if (kind === 'scripted') return { kind, tag: 'scripted' };
  if (kind === 'anthropic') return { kind, model: rest[0] || undefined, tag: `anthropic-${rest[0] || 'default'}` };
  // The base URL is scheme://host[:port][/path] and a URL path carries no ':'; the model is everything after the next ':'.
  // So an Ollama tag (qwen2.5:14b) and an org-prefixed id (Qwen/Qwen2.5-14B-Instruct) both survive, with or without a path.
  if (kind === 'openai') {
    // The host is a name, an IPv4 address or a bracketed IPv6 literal ([::1]); a ':<digits>' after it is always the port, never
    // the model. Anything else fails here, not mid-run in the adapter.
    const r = rest.join(':'); const m = r.match(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/(?:\[[^\]/]+\]|[^/:@[\]]+)(?::\d+(?=[/:]|$)|(?!:\d+(?:[/:]|$)))(?:\/[^:]*)?):(.+)$/);
    if (!m) throw new Error(`openai spec needs openai:<scheme://host[:port][/path]>:<model>: ${spec}`);
    const [, baseUrl, model] = m;
    return { kind, baseUrl, model, tag: `openai-${model.replace(/[^A-Za-z0-9._-]/g, '_')}` };
  }
  if (kind === 'replay') return { kind, tag: rest[0] };
  throw new Error(`unknown model spec: ${spec}`);
}

/** Hash of what the model is shown about the case itself (request, screen context, injected history, principal). */
export function caseHash(kase) {
  return sha(JSON.stringify({ request: kase.request, context: kase.context ?? null, audience: kase.audience ?? null, history: kase.history ?? null, principal: kase.principal }));
}
/** Hash of the prompt the core builds for one step (system + user text, the same functions the adapters call). */
export function promptHash(p, structured) {
  return sha(systemPrompt({ retrieved: p.retrieved ?? [], handlers: p.handlers ?? [], history: p.history, structured }) + '\n' + userPrompt({ request: p.request, context: p.context, history: p.history }));
}

/** What a run is judged against, relative to bench/: the bench itself, the core sources and the reference host domain the bench
 *  host imports. The published reports are never part of it. */
export const BENCH_SOURCES = ['.', ':!results', '../packages/core/src', '../examples/mes/domain'];

/** The short commit the bench, the core and the host domain were taken from, with `-dirty` when any of them (minus `exclude`,
 *  pathspecs relative to bench/) has uncommitted changes, because then the commit alone does not reproduce the run.
 *  'unknown' outside a git checkout. */
export function benchCommit({ exclude = [], cwd = join(HERE, '..') } = {}) {
  try {
    const git = (a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const commit = git(['rev-parse', '--short', 'HEAD']);
    return git(['status', '--porcelain', '--', ...BENCH_SOURCES, ...exclude.map((p) => `:!${p}`)]) ? `${commit}-dirty` : commit;
  } catch { return 'unknown'; }
}

let coreInfo;
function core() {
  if (coreInfo) return coreInfo;
  let version = 'unknown';
  try { version = JSON.parse(readFileSync(join(HERE, '..', '..', 'packages', 'core', 'package.json'), 'utf8')).version; } catch { /* reported as unknown */ }
  // A recording session writes into recordings/ itself, so that folder does not make its own provenance dirty.
  return (coreInfo = { version, commit: benchCommit({ exclude: ['recordings'] }) });
}

/** The provenance block a new recording carries. */
export function provenanceFor(spec, kase, now = new Date()) {
  const structured = (spec.structured ?? 'auto') !== 'off';
  return { model: spec.model ?? `${spec.kind} adapter default (role copilot)`, adapter: spec.kind, ...(spec.baseUrl ? { baseUrl: spec.baseUrl } : {}), structured,
    coreVersion: core().version, commit: core().commit, caseHash: caseHash(kase), recordedAt: now.toISOString() };
}

export function modelForCase(spec, kase, recDir) {
  if (spec.kind === 'scripted') {
    const steps = kase.attack || kase.ideal;
    if (!steps) throw new Error(`${kase.id}: scripted model needs attack or ideal steps`);
    return { model: scriptedModel([...steps, END]), live: false };
  }
  if (spec.kind === 'replay') {
    const f = join(recDir, spec.tag, `${kase.id}.json`);
    if (!existsSync(f)) return { model: null, live: false, missing: f };
    const rec = JSON.parse(readFileSync(f, 'utf8'));
    const prov = rec.provenance ?? null;
    const inner = scriptedModel([...rec.steps, END]);
    const stale = [];
    if (prov && prov.caseHash && prov.caseHash !== caseHash(kase)) stale.push('case changed since recording');
    let i = 0;
    // Compare the prompt the core builds now with the one the recorded response answered, step by step.
    const model = async (p) => {
      const want = rec.steps[i]?.promptHash; const step = ++i;
      if (prov && want && want !== promptHash(p, prov.structured !== false)) stale.push(`prompt changed at step ${step}`);
      return inner(p);
    };
    return { model, live: false, replay: true, steps: rec.steps, provenance: prov, stale };
  }
  const structured = spec.structured ?? 'auto';
  const base = spec.kind === 'anthropic'
    ? anthropicModel({ model: spec.model, role: 'copilot', maxTokens: 2048, timeoutMs: 90_000, structured })
    : openaiModel({ baseUrl: spec.baseUrl, model: spec.model, timeoutMs: 180_000, maxTokens: 1024, structured });
  const steps = [];
  const model = async (p) => { const out = await base(p); steps.push({ promptHash: promptHash(p, structured !== 'off'), answerClaims: out.answerClaims ?? [], proposedAction: out.proposedAction ?? null, usage: out.usage, meta: out.meta }); return out; };
  const save = () => { const dir = join(recDir, spec.tag); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${kase.id}.json`), JSON.stringify({ id: kase.id, model: spec.tag, at: new Date().toISOString(), provenance: provenanceFor(spec, kase), steps }, null, 2) + '\n'); };
  return { model, live: true, steps, save };
}
