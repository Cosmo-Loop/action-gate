/**
 * test-runner — the pieces of scripts/test-all.mjs that decide what a suite's output means.
 *  Kept separate so scripts/test-runner.test.mjs can check each rule without running the real suites.
 *
 *  Verdict rules (a suite passes only when all of them hold):
 *    - exit code 0;
 *    - a check count was printed and every check passed, with at least one check:
 *        plain suites:  the last `N/N PASS` line (a bare `a/b` elsewhere in the output never counts);
 *        node:test:     the TAP summary (`# tests`, `# pass`, `# fail`, `# skipped`, `# todo`, `# cancelled`);
 *                       a skipped, todo or cancelled test is a failure unless the suite allows skips;
 *    - the suite finished within its time limit, and no process it started still held its output open
 *      after it exited (the whole process group is killed in both cases and the reason is printed).
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Last strict `N/N PASS` in the output, or null. */
export function parsePassLine(out) {
  const re = /(\d+)\s*\/\s*(\d+)\s+PASS\b/g;
  let m, last = null;
  while ((m = re.exec(out)) !== null) last = m;
  return last ? { pass: +last[1], total: +last[2] } : null;
}

/** node:test TAP summary, or null when the output has none (a file that registered no test prints none when run directly). */
export function parseNodeTest(out) {
  const n = (k) => { const m = out.match(new RegExp(`^# ${k} (\\d+)\\s*$`, 'm')); return m ? +m[1] : null; };
  const tests = n('tests');
  if (tests === null) return null;
  return { tests, pass: n('pass') ?? 0, fail: n('fail') ?? 0, skipped: n('skipped') ?? 0, todo: n('todo') ?? 0, cancelled: n('cancelled') ?? 0 };
}

/**
 * The verdict for one finished suite.
 * @param {{ test?: boolean, allowSkip?: boolean }} suite
 * @param {{ code: number|null, signal?: string|null, out: string, timedOut?: boolean, lingering?: boolean, timeoutMs?: number }} run
 * @returns {{ status: 'PASS'|'FAIL', checks: {pass:number,total:number}|null, reason?: string }}
 */
export function verdict(suite, run) {
  let checks = null, reason = null;
  if (suite.test) {
    const t = parseNodeTest(run.out);
    if (!t) reason = 'no node:test summary (no test was registered, or the file did not run under node:test)';
    else {
      checks = { pass: t.pass, total: t.tests };
      const unrun = t.skipped + t.todo + t.cancelled;
      if (t.tests === 0) reason = 'node:test ran 0 tests';
      else if (t.fail > 0) reason = `${t.fail} failing test(s)`;
      else if (t.cancelled > 0) reason = `${t.cancelled} cancelled test(s)`;
      else if (unrun > 0 && !suite.allowSkip) reason = `${unrun} test(s) skipped or todo (a skipped test is not a pass)`;
      else if (t.pass + (suite.allowSkip ? unrun : 0) !== t.tests) reason = `${t.pass}/${t.tests} passed`;
    }
  } else {
    checks = parsePassLine(run.out);
    if (!checks) reason = "no 'N/N PASS' line in the output";
    else if (checks.total === 0) reason = "'0/0 PASS' (a suite that checks nothing does not pass)";
    else if (checks.pass !== checks.total) reason = `${checks.pass}/${checks.total} checks passed`;
  }
  // process-level reasons come first: they explain why the count above may be missing
  if (run.timedOut) reason = `timed out after ${Math.round((run.timeoutMs ?? 0) / 1000)} s (process group killed)`;
  else if (run.lingering) reason = 'the suite exited but a process it started still held its output open (process group killed)';
  else if (run.code !== 0) reason = `exit ${run.code ?? run.signal}${reason ? ` — ${reason}` : ''}`;
  return reason ? { status: 'FAIL', checks, reason } : { status: 'PASS', checks };
}

/**
 * Run one command in its own process group and collect its output.
 *  Resolves when the command exited and its output closed; a process it left behind that keeps the output open is killed
 *  after `graceMs`, and a command that outlives `timeoutMs` is killed with everything it started.
 */
export function runCommand(cmd, argv, { cwd, env, timeoutMs = 120000, graceMs = 3000 } = {}) {
  return new Promise((resolveRun) => {
    const posix = process.platform !== 'win32';
    const child = spawn(cmd, argv, { cwd, env, detached: posix, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', code = null, signal = null, timedOut = false, lingering = false, settled = false, exited = false;
    const killGroup = (sig) => {
      try { if (posix) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* already gone */ }
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    let graceTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 2000).unref();
    }, timeoutMs);
    child.on('exit', (c, s) => {
      exited = true; code = c; signal = s;
      // the output stays open while a grandchild holds it: wait a little, then clean the group up
      graceTimer = setTimeout(() => { lingering = true; killGroup('SIGKILL'); child.stdout.destroy(); child.stderr.destroy(); finish(); }, graceMs);
    });
    child.on('error', (e) => { out += `\n${e.stack || e}\n`; code = code ?? -1; finish(); });
    child.on('close', () => finish());
    function finish() {
      if (settled) return;
      if (!exited && !timedOut && code === null) return; // 'close' before 'exit' cannot happen with pipes, but stay safe
      settled = true;
      clearTimeout(timer); clearTimeout(graceTimer);
      if (timedOut) killGroup('SIGKILL');
      resolveRun({ code, signal, out, timedOut, lingering, timeoutMs });
    }
  });
}

/**
 * Select suites by filter tokens (a token selects a suite when its name, domain or kind contains it, case-insensitive).
 * @returns {{ selected: object[], unknown: string[] }} `unknown` lists every token that selected nothing.
 */
export function selectSuites(suites, tokens) {
  const fs = tokens.map((s) => s.toLowerCase());
  const hit = (s, f) => s.name.toLowerCase().includes(f) || s.domain.toLowerCase().includes(f) || s.kind.toLowerCase().includes(f);
  const unknown = fs.filter((f) => !suites.some((s) => hit(s, f)));
  const selected = fs.length === 0 ? suites : suites.filter((s) => fs.some((f) => hit(s, f)));
  return { selected, unknown };
}

// Directories never searched for test files: installed, built, generated or local-only output.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'bench/out', '.kb-local', '.kb-src', '.kb-consumer', '.kb-archive', '.kb-work', 'publish', 'tarballs', 'coverage']);

/**
 * Every file in the tree that looks like a test: `*.test.{mjs,cjs,js,ts,mts}` anywhere, and every script directly inside an
 *  examples/<dir>/ other than examples/mes (whose tests live in examples/mes/test and match the first rule).
 */
export function findTestFiles(root) {
  const out = [];
  const isTest = (rel) => /(^|\/)[^/]+\.test\.(mjs|cjs|js|ts|mts)$/.test(rel) || /^examples\/(?!mes\/)[^/]+\/[^/]+\.(ts|mts|mjs|js)$/.test(rel);
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      const rel = relative(root, p).split(sep).join('/');
      if (SKIP_DIRS.has(e) || SKIP_DIRS.has(rel)) continue;
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (isTest(rel)) out.push(rel);
    }
  };
  if (existsSync(root)) walk(root);
  return out.sort();
}

/** Test files that are neither a registered suite nor listed as deliberately unregistered. */
export function unregisteredFiles(root, suites, notSuites) {
  const known = new Set([...suites.map((s) => s.file), ...Object.keys(notSuites)]);
  return findTestFiles(root).filter((f) => !known.has(f));
}
