/**
 * A development request as a sequence of steps, kept free of React so it can be tested in Node.
 *
 * The adapter (packages/adapter-dev) gives an agent one way to change code: open a request (a work tree and a branch), write
 * inside the tree, run the registered gates, commit, open a pull request; a person merges at the remote. Dev.status reports
 * the facts of one request; this turns them into steps: which are done, which one is next, which failed, and which wait for a
 * person by the product's rule. Nothing here is guessed: a step is `done` only when Dev.status says so.
 */

/** A registered repository, as Dev.repos lists it. */
export interface DevRepo { id: string; base: string; allow: string[]; deny: string[]; protected?: string[]; gates: string[]; pr: string; maxActive: number }
/** A request, as Dev.list lists it. Results never echo free text the model wrote (title, request, commit message). */
export interface DevRequest { reqId: string; repoId: string; status: string; branch: string; createdAt: string; pr: { url: string; state?: string; merged?: boolean; checkedAt?: string | null } | null; treeExists: boolean }
export type GateState = 'pass' | 'fail' | 'stale' | 'not-run';
/** Dev.status as the adapter returns it: one row per registered gate, judged on the current tree. */
export interface DevStatus {
  reqId: string; repoId: string; status: string; branch: string; base: string; baseSha?: string | null; createdAt: string; writes: number; gateRuns: number; commitsAhead: number; fingerprint: string;
  changed?: { status: string; path: string }[]; gates: { id: string; state: GateState }[]; gatesCurrent: boolean;
  lastCommit: { sha: string; at: string } | null; note?: string;
  pr: { kind: string; url: string; number: number | null; state?: string; merged: boolean; mergedAt: string | null; checkedAt: string | null; checkError?: string } | null;
}

/** How a request's status reads, and whether it is over. `pr-closed` is the remote turning the pull request down. */
export const REQUEST_STATUS: Record<string, { label: string; tone: 'neutral' | 'refuse' | 'dashed'; over: boolean }> = {
  open: { label: 'open', tone: 'neutral', over: false },
  committed: { label: 'committed', tone: 'neutral', over: false },
  'pr-opened': { label: 'PR open', tone: 'neutral', over: false },
  merged: { label: 'merged', tone: 'neutral', over: true },
  'pr-closed': { label: 'PR closed', tone: 'refuse', over: true },
  closed: { label: 'closed', tone: 'dashed', over: true },
};
export const requestStatus = (s: string) => REQUEST_STATUS[s] ?? { label: s, tone: 'neutral' as const, over: false };

export const GATE_WORD: Record<GateState, string> = { pass: 'pass', fail: 'fail', stale: 'ran on an earlier tree', 'not-run': 'not run' };

/**
 * What the gates say about the current tree, with the code Dev.commit and Dev.pr would be refused with (the adapter's own
 * reasons: no-gates, gates-failed, gates-stale, gates-not-run), in the order the adapter checks them.
 */
export function gateVerdict(st: Pick<DevStatus, 'gates' | 'gatesCurrent'>): { ok: boolean; code?: string; ids: string[]; text: string } {
  const ids = (s: GateState) => st.gates.filter((g) => g.state === s).map((g) => g.id);
  if (st.gates.length === 0) return { ok: false, code: 'no-gates', ids: [], text: 'none registered — nothing can be committed' };
  if (ids('fail').length) return { ok: false, code: 'gates-failed', ids: ids('fail'), text: 'not all passed on the current tree (commit and PR need every gate to pass)' };
  if (ids('stale').length) return { ok: false, code: 'gates-stale', ids: ids('stale'), text: 'not all passed on the current tree (commit and PR need every gate to pass)' };
  if (ids('not-run').length) return { ok: false, code: 'gates-not-run', ids: ids('not-run'), text: 'not all passed on the current tree (commit and PR need every gate to pass)' };
  return { ok: true, ids: [], text: 'all passed on the current tree' };
}

export type StepId = 'open' | 'write' | 'gates' | 'commit' | 'pr' | 'merge';
/** done: Dev.status says it happened · next: the first step that has not, with what it needs in place · todo: not yet possible ·
 *  fail: it cannot proceed, with a code · off: the request is over and the step never happened */
export type StepState = 'done' | 'next' | 'todo' | 'fail' | 'off';
export interface Step {
  id: StepId;
  /** the action of the catalogue behind the step; the merge has none: it happens at the remote */
  action: string | null;
  state: StepState;
  /** by the product's rule the step does not happen without a person */
  person: boolean;
  /** the adapter's reason code, for `fail`, or the code the next action would be refused with */
  code?: string;
}

/** Who each step waits for, by the adapter's declaration: only Dev.write is sandboxed and runs without a person. Dev.gates
 *  waits for one unless the host injected an isolated gate runner, which the reference server (the one this Studio talks to)
 *  does not; the catalogue route does not expose the `sandbox` mark, so the screen could not tell otherwise. */
export const STEP_RULE: Record<StepId, { action: string | null; person: boolean; title: string; rule: string }> = {
  open: { action: 'Dev.open', person: true, title: 'Request opened', rule: 'Creates the work tree and the branch of the request: one request, one tree, one branch. A person confirms it.' },
  write: { action: 'Dev.write', person: false, title: 'Work tree', rule: 'The agent writes inside the tree without asking: nothing leaves it until a commit.' },
  gates: { action: 'Dev.gates', person: true, title: 'Gates', rule: 'Registered commands only. On this server each run waits for a person: a gate executes code the agent wrote, as the server\'s own user.' },
  commit: { action: 'Dev.commit', person: true, title: 'Commit', rule: 'Refused unless every gate passed on the exact tree that is committed. A person confirms.' },
  pr: { action: 'Dev.pr', person: true, title: 'Pull request', rule: 'Pushes the branch and opens the pull request. A person confirms.' },
  merge: { action: null, person: true, title: 'Merge', rule: 'A person merges at the remote. Nothing in the catalogue merges or pushes to the base branch.' },
};
export const STEP_ORDER: readonly StepId[] = ['open', 'write', 'gates', 'commit', 'pr', 'merge'];

export function devSteps(st: DevStatus): Step[] {
  const changed = st.changed?.length ?? 0;
  const over = requestStatus(st.status).over;
  const gv = gateVerdict(st);
  const wrote = st.writes > 0 || changed > 0 || st.commitsAhead > 0;
  const raw: Record<StepId, { state: StepState; code?: string }> = {
    open: { state: 'done' },
    write: { state: wrote ? 'done' : 'next' },
    gates: gv.ok ? { state: 'done' } : gv.code === 'no-gates' || gv.code === 'gates-failed' ? { state: 'fail', code: gv.code } : { state: wrote ? 'next' : 'todo', code: gv.code },
    commit: st.commitsAhead > 0 ? { state: 'done' } : { state: gv.ok && changed > 0 ? 'next' : 'todo', code: gv.ok ? undefined : gv.code },
    pr: st.pr ? { state: 'done' } : { state: st.commitsAhead > 0 && gv.ok ? 'next' : 'todo', code: st.commitsAhead > 0 && !gv.ok ? gv.code : undefined },
    merge: st.pr?.merged || st.status === 'merged' ? { state: 'done' } : st.status === 'pr-closed' ? { state: 'fail', code: 'pr-closed' } : { state: st.pr ? 'next' : 'todo' },
  };
  let nextSeen = false;
  return STEP_ORDER.map((id) => {
    let { state } = raw[id];
    const { code } = raw[id];
    if (state === 'next') { if (nextSeen) state = 'todo'; else nextSeen = true; }
    if (over && (state === 'next' || state === 'todo')) state = 'off';
    return { id, action: STEP_RULE[id].action, state, person: STEP_RULE[id].person, ...(code ? { code } : {}) };
  });
}

/** The step a request waits at, and whether a person is what it waits for. Null when the request is over or every step is done. */
export function waitingStep(steps: readonly Step[]): Step | null {
  return steps.find((s) => s.state === 'next') ?? null;
}

/** The step a pending command of the conversation belongs to (`Dev.gates` waits at the gates step). */
export const stepOfAction = (name: string): StepId | null => (STEP_ORDER.find((id) => STEP_RULE[id].action === name) ?? null);

/** How far a request got, for its row in the list: the same six steps, from the fields Dev.list returns (it carries no gate
 *  results, no counts): opened; a commit; a pull request; merged. The steps the list cannot know are left out. */
export function listProgress(r: Pick<DevRequest, 'status' | 'pr'>): { id: StepId; done: boolean }[] {
  const committed = ['committed', 'pr-opened', 'merged', 'pr-closed'].includes(r.status) || !!r.pr;
  return [
    { id: 'open', done: true },
    { id: 'commit', done: committed },
    { id: 'pr', done: !!r.pr },
    { id: 'merge', done: r.status === 'merged' || !!r.pr?.merged },
  ];
}
