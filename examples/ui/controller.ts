/**
 * examples/ui/controller — the conversation state machine behind useAgentTurns, driven without React (no DOM, no network).
 *  Confirmed input = executed input · double execute/resume · stale snapshots · clear/stop/unmount cancel · client auto-run cap · own-property handlers · outcome after resume.
 *  Run (repo root): npx tsx examples/ui/controller.ts
 */
import { TurnsController, type UseAgentTurnsOptions } from '../../packages/ui/src/controller';
import { turnOutcome } from '../../packages/ui/src/turns';
import type { AgentResult, AgentStep, AgentTransport, ExecResult, PendingAction, Turn } from '../../packages/ui/src/types';

let pass = 0, tot = 0;
const chk = (l: string, c: boolean, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const tick = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const defer = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((a) => { resolve = a; }); return { promise, resolve }; };
const step = (n: number, name: string | null, kind = 'query', obs?: any): AgentStep => ({ step: n, proposal: { claims: 0, action: name ? { name, kind } : null }, answer: null, dropped: [], observation: obs, retrieved: [], ms: 1 });
const result = (over: Partial<AgentResult> = {}): AgentResult => ({ request: 'r', status: 'answered', answer: null, answerRequiresConfirm: false, droppedClaims: [], pendingAction: null, history: [], trace: [], usage: { input: 0, output: 0, steps: 0 }, ...over });
const pending = (name: string, input: unknown, extra: Partial<PendingAction> = {}): PendingAction => ({ name, input, kind: 'command', requiresConfirm: true, ...extra });

interface Rec { asks: any[]; signals: AbortSignal[]; execs: { name: string; input: any; pa?: PendingAction }[] }
/** Transport scripted by two functions; records every call */
function mk(askFn: (body: any, n: number, onStep: (s: AgentStep) => void, signal?: AbortSignal) => Promise<AgentResult> | AgentResult,
  execFn: (name: string, input: any, pa?: PendingAction) => Promise<ExecResult> | ExecResult = () => ({ success: true, data: { ok: 1 } }),
  opts: UseAgentTurnsOptions<AgentResult> = {}) {
  const rec: Rec = { asks: [], signals: [], execs: [] };
  const transport: AgentTransport = {
    // a hard ceiling so a missing cap makes the suite fail instead of hang
    askStream: async (body, onStep, signal) => { if (rec.asks.length >= 60) throw new Error('runaway: more than 60 model calls'); rec.asks.push(body); if (signal) rec.signals.push(signal); return askFn(body, rec.asks.length, onStep, signal); },
    execute: async (name, input, pa) => { rec.execs.push({ name, input, pa }); return execFn(name, input, pa); },
  };
  const o = { current: opts };
  const c = new TurnsController<AgentResult>(() => transport, () => o.current);
  c.attach();
  return { c, rec, o, turn: (id: number) => c.turnOf(id)! };
}

(async () => {
  console.log('[1] client-pending action: the input the person edited and confirmed is exactly what the handler receives');
  {
    const received: any[] = []; const confirmed: any[] = [];
    const pa = pending('Screen.setInputs', { field: 'qty', value: 10 }, { client: { auto: false } });
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pa }) : result(), () => { throw new Error('server execute must not run'); }, {
      confirm: (_p, input) => { confirmed.push(input); return true; },
      normalizeInput: (x) => ({ ...x, normalized: true }),
      clientPending: { 'Screen.setInputs': (input) => { received.push(input); return { success: true, data: { outcome: 'done' } }; } },
    });
    const id = h.c.ask('set qty'); await tick();
    chk('card seeded with the normalised proposal', JSON.parse(h.turn(id).actionText).normalized === true);
    h.c.setActionText(id, JSON.stringify({ field: 'qty', value: 99999 }));
    await h.c.execute(h.turn(id)); await tick();
    chk('handler received the edited input', JSON.stringify(received[0]) === '{"field":"qty","value":99999}', JSON.stringify(received[0]));
    chk('confirm() saw the same input', JSON.stringify(confirmed[0]) === JSON.stringify(received[0]));
    chk('the observation sent on resume carries the edited input, not auto', h.rec.asks[1]?.history?.[0]?.input?.value === 99999 && !h.rec.asks[1].history[0].auto);
    chk('no server execute', h.rec.execs.length === 0);
  }

  console.log('[2] client-pending (auto=false) without a handler never falls through to the server execute');
  {
    const h = mk(() => result({ status: 'needs-confirm', pendingAction: pending('Ui.openScreen', { path: '/x' }, { client: { auto: false } }) }));
    const id = h.c.ask('open'); await tick();
    await h.c.execute(id); await tick();
    chk('server execute not called, execErr NO_CLIENT_HANDLER, card still pending', h.rec.execs.length === 0 && h.turn(id).execErr === 'NO_CLIENT_HANDLER' && !h.turn(id).executing && !!h.turn(id).out?.pendingAction);
  }

  console.log('[3] client auto-run: capped per turn, stops with the card for a person');
  {
    let runs = 0;
    const h = mk((_b, n) => result({ status: 'needs-confirm', pendingAction: pending('Ui.openScreen', { path: `/p${n}` }, { client: { auto: true } }) }), undefined, {
      maxClientAuto: 3, clientPending: { 'Ui.openScreen': () => { runs++; return { success: true, data: { opened: true } }; } },
    });
    const id = h.c.ask('loop'); await tick(60);
    chk('exactly 3 browser runs and 4 model calls for one ask and zero clicks', runs === 3 && h.rec.asks.length === 4, `runs=${runs} asks=${h.rec.asks.length}`);
    const t = h.turn(id);
    chk('turn stops with the card (pending, not running, not busy)', t.out?.status === 'needs-confirm' && !t.running && !t.executing && !h.c.getSnapshot().busy && turnOutcome(t).outcome === 'pending');
    chk('the stop reason is recorded on the turn', t.clientEffects.some((e) => /limit/.test(e.note ?? '')));
    chk('auto-run observations are marked auto (not confirmed evidence)', h.rec.asks.slice(1).every((b) => b.history[b.history.length - 1].auto === true));
    await h.c.execute(id); await tick(10);
    chk('a person can still confirm the card after the cap', runs === 4 && h.rec.asks[4]?.history?.at(-1)?.auto === undefined, `runs=${runs}`);
  }
  {
    let runs = 0;
    const h = mk(() => result({ status: 'needs-confirm', pendingAction: pending('Ui.openScreen', { path: `/p${Math.random()}` }, { client: { auto: true } }) }), undefined, {
      clientPending: { 'Ui.openScreen': () => { runs++; return { success: true }; } },
    });
    h.c.ask('loop'); await tick(400);
    chk('default cap is 20', runs === 20, `runs=${runs}`);
  }
  {
    let runs = 0;
    const h = mk(() => result({ status: 'needs-confirm', pendingAction: pending('Ui.openScreen', { path: '/same' }, { client: { auto: true } }) }), undefined, {
      clientPending: { 'Ui.openScreen': () => { runs++; return { success: true }; } },
    });
    const id = h.c.ask('loop'); await tick(30);
    chk('the same action and input right after their auto-run stop the chain', runs === 1 && h.rec.asks.length === 2 && h.turn(id).clientEffects.some((e) => /same action/.test(e.note ?? '')));
  }

  console.log('[4] execute(): double click, click during confirm, stale snapshot, id form');
  {
    const gate = defer<ExecResult>();
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }, { proposalId: 'p-1' }) }) : result(), () => gate.promise);
    const id = h.c.ask('cancel'); await tick();
    const snap = h.turn(id);
    const a = h.c.execute(snap); const b = h.c.execute(snap); await tick();
    chk('during the execution the turn says so', h.turn(id).executing === true && turnOutcome(h.turn(id)).outcome === 'running');
    gate.resolve({ success: true, data: { ok: 1 } }); await a; await b; await tick();
    chk('one transport execute and one resume', h.rec.execs.length === 1 && h.rec.asks.length === 2, `execs=${h.rec.execs.length} asks=${h.rec.asks.length}`);
    await h.c.execute(snap); await tick();
    chk('a stale snapshot of an answered turn does not execute again', h.rec.execs.length === 1 && h.rec.asks.length === 2);
    h.c.resume(snap); h.c.resume(id); await tick();
    chk('resume of a finished turn (no recorded execution) does nothing', h.rec.asks.length === 2);
  }
  {
    const answer = defer<boolean>(); let asked = 0;
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }) }) : result(), undefined, { confirm: () => { asked++; return answer.promise; } });
    const id = h.c.ask('cancel'); await tick();
    void h.c.execute(id); void h.c.execute(id); await tick();
    chk('a second click while the confirmation dialog is open is ignored', asked === 1);
    answer.resolve(false); await tick();
    chk('declining clears executing and runs nothing', !h.turn(id).executing && h.rec.execs.length === 0);
  }
  {
    let n0 = 0;
    const h = mk((_b, n) => { n0 = n; return n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.release', { wo: 'W1' }) }) : n === 2 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.close', { wo: 'W1' }) }) : result(); });
    const id = h.c.ask('two'); await tick();
    const old = h.turn(id);
    await h.c.execute(id); await tick();
    chk('after the first command the turn shows the second card', h.turn(id).out?.pendingAction?.name === 'Wo.close');
    await h.c.execute(old); await tick();
    chk('the old snapshot does not execute the new card', h.rec.execs.length === 1 && n0 === 2);
  }
  {
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }) }) : result(), undefined, { autoResume: false });
    const id = h.c.ask('x'); await tick();
    await h.c.execute(id); await tick();
    h.c.resume(id); h.c.resume(h.turn(id)); await tick();
    chk('two resume calls start one continuation', h.rec.asks.length === 2);
  }

  console.log('[5] action text: empty is refused, INVALID_JSON clears on edit, an executor returning nothing is a failure');
  {
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }) }) : result(), () => undefined as any);
    const id = h.c.ask('x'); await tick();
    for (const txt of ['', '   ', 'null', '[1]', '"s"', '{"a":']) { h.c.setActionText(id, txt); await h.c.execute(id); }
    chk('empty, blank and non-object texts never execute', h.rec.execs.length === 0 && h.turn(id).execErr === 'INVALID_JSON' && !h.turn(id).executing);
    h.c.setActionText(id, '{"wo":"W1"}');
    chk('editing the text clears INVALID_JSON', h.turn(id).execErr === undefined);
    await h.c.execute(id); await tick();
    const ex = h.turn(id).executions[0];
    chk('an executor returning undefined is recorded as a failed execution', ex && ex.result.success === false && turnOutcome(h.turn(id)).outcome === 'failed');
  }

  console.log('[6] handler lookups use own properties only');
  {
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('constructor', { a: 1 }, { client: { auto: true } }), trace: [step(1, 'toString', 'query', { step: 1, name: 'toString', kind: 'query', ok: true, client: true, summary: '{}' })] }) : result(), undefined, { clientPending: {}, clientActions: {} });
    const id = h.c.ask('x'); await tick();
    const t = h.turn(id);
    chk('"constructor" is not a client-pending handler, "toString" not a client action', h.rec.asks.length === 1 && t.clientEffects.length === 1 && /no client handler/.test(t.clientEffects[0]!.note ?? ''));
  }

  console.log('[7] clear(), stop() and unmount cancel streams, auto-runs and resumes');
  {
    const gate = defer<AgentResult>(); let fired = 0; let autoRuns = 0;
    const st = step(1, 'Ui.openScreen', 'query', { step: 1, name: 'Ui.openScreen', kind: 'query', ok: true, client: true, summary: '{"path":"/a"}' });
    const h = mk((_b, _n, onStep) => { onStep(st); return gate.promise; }, undefined, {
      clientActions: { 'Ui.openScreen': () => { fired++; } }, clientPending: { 'Ui.go': () => { autoRuns++; return { success: true }; } },
    });
    h.c.ask('x'); await tick();
    chk('the streamed client action ran once', fired === 1);
    h.c.clear();
    chk('clear aborts the stream signal and busy drops at once', h.rec.signals[0]!.aborted && !h.c.getSnapshot().busy);
    gate.resolve(result({ status: 'needs-confirm', trace: [st], pendingAction: pending('Ui.go', {}, { client: { auto: true } }) })); await tick();
    chk('after clear: the client action does not run again, no auto-run, no resume', fired === 1 && autoRuns === 0 && h.rec.asks.length === 1 && h.c.getSnapshot().turns.length === 0);
  }
  {
    const gate = defer<AgentResult>(); let autoRuns = 0;
    const h = mk(() => gate.promise, undefined, { clientPending: { 'Ui.go': () => { autoRuns++; return { success: true }; } } });
    h.c.ask('x'); await tick();
    h.c.dispose();
    gate.resolve(result({ status: 'needs-confirm', pendingAction: pending('Ui.go', {}, { client: { auto: true } }) })); await tick();
    chk('after unmount: signal aborted, no auto-run, no resume', h.rec.signals[0]!.aborted && autoRuns === 0 && h.rec.asks.length === 1);
  }
  {
    const gate = defer<ExecResult>();
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }) }) : result(), () => gate.promise);
    const id = h.c.ask('x'); await tick();
    void h.c.execute(id); await tick();
    h.c.clear(); gate.resolve({ success: true }); await tick();
    chk('clear while an execution is in flight: no resume', h.rec.asks.length === 1);
  }
  {
    const gate = defer<ExecResult>();
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }) }) : result(), () => gate.promise);
    const id = h.c.ask('x'); await tick();
    void h.c.execute(id); await tick();
    h.c.stop(id); gate.resolve({ success: false, code: 'RULE', error: 'refused' }); await tick();
    const t = h.turn(id);
    chk('stop while executing: the result is still recorded, the turn does not continue', h.rec.asks.length === 1 && t.executions.length === 1 && !t.executing && turnOutcome(t).outcome === 'failed');
  }
  {
    const gate = defer<AgentResult>();
    const h = mk(() => gate.promise);
    const id = h.c.ask('x'); await tick();
    h.c.stop(id);
    chk('stop during a stream aborts it and ends the turn as stopped', h.rec.signals[0]!.aborted && !h.turn(id).running && h.turn(id).error === 'stopped');
    gate.resolve(result({ answer: [{ text: 'late', evidence: 'x' }] })); await tick();
    chk('a late result after stop is ignored', !h.turn(id).out);
  }

  console.log('[8] turnOutcome stays failed after the auto-resume');
  {
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }) })
      : result({ history: [{ step: 2, name: 'Wo.get', kind: 'query', ok: true, summary: '{"wo":"W1","status":"RELEASED"}' }] }),
      () => ({ success: false, code: 'RULE', error: 'a released work order cannot be cancelled' }));
    const id = h.c.ask('x'); await tick();
    await h.c.execute(id); await tick();
    const t = h.turn(id);
    chk('resumed and answered, exec cleared, executions kept', t.out?.status === 'answered' && !t.exec && t.executions.length === 1);
    chk('outcome failed with the executor reason', turnOutcome(t).outcome === 'failed' && /cannot be cancelled/.test(turnOutcome(t).reason ?? ''), JSON.stringify(turnOutcome(t)));
  }
  {
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Wo.cancel', { wo: 'W1' }) }) : result(),
      () => ({ success: true, data: { rtnResult: 'DENIED', rtnMessage: 'not allowed' } }));
    const id = h.c.ask('x'); await tick();
    await h.c.execute(id); await tick();
    chk('host rtnResult convention still decides after the resume', turnOutcome(h.turn(id)).outcome === 'failed' && turnOutcome(h.turn(id)).reason === 'not allowed');
  }

  console.log('[9] history goes back to the server as the server sent it (no field of an observation is dropped)');
  {
    const hist = [
      { step: 1, name: 'Wo.cancel', ok: false, rejected: true, code: 'DENIED', proposed: { wo: 'W1', line: 'L2' }, summary: 'gate refused' },
      { step: 2, name: 'Wo.list', kind: 'query' as const, ok: true, summary: '{"rows":[] …[truncated]', omitted: 1200 },
      { step: 3, name: 'Ui.open', kind: 'command' as const, ok: true, auto: true, summary: '{}' },
    ];
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', history: hist, pendingAction: pending('Wo.hold', { wo: 'W1' }) }) : result());
    const id = h.c.ask('x'); await tick();
    await h.c.execute(id); await tick();
    const sent = h.rec.asks[1]?.history ?? [];
    chk('code, proposed, rejected, omitted, kind and auto survive the resume', JSON.stringify(sent.slice(0, 3)) === JSON.stringify(hist), JSON.stringify(sent));
  }

  console.log('[10] a client-pending action runs without a click only when the server marked it auto exactly true');
  for (const auto of [true, 'false', 'no', 'true', 1, 0, {}, [], null, false] as unknown[]) {
    let runs = 0;
    const h = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', pendingAction: pending('Ui.openScreen', { path: '/x' }, { client: { auto } as any }) }) : result(), undefined, {
      clientPending: { 'Ui.openScreen': () => { runs++; return { success: true, data: { opened: true } }; } },
    });
    const id = h.c.ask('open'); await tick(20);
    const ran = runs === 1 && h.rec.asks.length === 2 && h.rec.asks[1].history.at(-1).auto === true;
    const waits = runs === 0 && h.rec.asks.length === 1 && !!h.turn(id).out?.pendingAction && turnOutcome(h.turn(id)).outcome === 'pending';
    chk(`auto = ${JSON.stringify(auto)}: ${auto === true ? 'runs and resumes' : 'the card waits for a person'}`, auto === true ? ran : waits, `runs=${runs} asks=${h.rec.asks.length}`);
  }

  console.log('[11] a client action runs only on an observation the server marked, and counts against the cap on runs without a click');
  {
    const screens = (n: number, mark: boolean) => Array.from({ length: n }, (_, i) => step(i + 1, 'Ui.openScreen', 'query', { step: i + 1, name: 'Ui.openScreen', kind: 'query', ok: true, ...(mark ? { client: true } : {}), summary: `{"path":"/screen/${i + 1}"}` }));
    const run = async (trace: AgentStep[], opts: UseAgentTurnsOptions<AgentResult>, stream = false) => {
      const opened: string[] = [];
      const h = mk((_b, n, onStep) => { if (n === 1 && stream) for (const st of trace) onStep(st); return n === 1 ? result({ trace }) : result(); }, undefined, { ...opts, clientActions: { 'Ui.openScreen': (d: any) => { opened.push(d.path); } } });
      const id = h.c.ask('go'); await tick(30);
      return { opened, t: h.turn(id), h };
    };
    const a = await run(screens(8, false), {});
    chk('an observation without the mark runs nothing, whatever its name', a.opened.length === 0 && a.t.clientEffects.length === 0, a.opened.join(' '));
    const b = await run(screens(8, true), { maxClientAuto: 0 }, true);
    chk('cap 0: no client action runs, and the turn says why', b.opened.length === 0 && b.t.clientEffects.length === 8 && b.t.clientEffects.every((e) => !e.ok && /limit/.test(e.note ?? '')), JSON.stringify(b.t.clientEffects[0]));
    const c = await run(screens(8, true), { maxClientAuto: 3 }, true);
    chk('cap 3: three run (each once, streamed and in the trace), the rest are noted', c.opened.join(' ') === '/screen/1 /screen/2 /screen/3' && c.t.clientEffects.filter((e) => /limit/.test(e.note ?? '')).length === 5, c.opened.join(' '));
    chk('nothing reaches the server execute', c.h.rec.execs.length === 0 && !c.t.out?.pendingAction);
    // one budget for both paths: two client actions leave one auto-run of a cap of three
    let autoRuns = 0;
    const d = mk((_b, n) => n === 1 ? result({ status: 'needs-confirm', trace: screens(2, true), pendingAction: pending('Ui.go', { p: 1 }, { client: { auto: true } }) })
      : result({ status: 'needs-confirm', pendingAction: pending('Ui.go', { p: n }, { client: { auto: true } }) }), undefined, {
      maxClientAuto: 3, clientActions: { 'Ui.openScreen': () => {} }, clientPending: { 'Ui.go': () => { autoRuns++; return { success: true }; } },
    });
    const did = d.c.ask('go'); await tick(40);
    chk('client actions and auto-runs share the cap', autoRuns === 1 && turnOutcome(d.turn(did)).outcome === 'pending' && d.turn(did).clientEffects.some((e) => /limit/.test(e.note ?? '')), `autoRuns=${autoRuns}`);
  }

  console.log(`\n${pass}/${tot} PASS`); process.exit(pass === tot ? 0 : 1);
})();
