/**
 * examples/knowledge/retriever-injection — the retrieval seam.
 *  Claim: the core's lexical retriever is replaceable through `retriever` on runCopilot/runAgent, and replacing it
 *  changes WHICH nodes the model sees but never WHETHER a claim is accepted — the verdict is verifyClaim on the cited node.
 *  The injected retriever here is a toy synonym expander (deterministic, no network) standing in for embeddings/vector search.
 *  Run (repo root): npx tsx examples/knowledge/retriever-injection.ts
 */
import { join } from 'node:path';
process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'true';
process.env.ACTIONGATE_KB_PATH = join(__dirname, '..', 'mes', 'domain', 'kb');
import { runCopilot, heuristicModel, loadKB, kbRetrieve, tokenize, isContentToken, verifyClaim, gateAnswer, tiersFor, TIER_POLICY, systemPromptParts } from '../../packages/core/src/index';
import type { CopilotRetriever } from '../../packages/core/src/index';

let pass = 0, tot = 0;
const chk = (l: string, c: boolean, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

const kb = loadKB(process.env.ACTIONGATE_KB_PATH!);
// A host-side retriever: expands query words through a domain synonym map, then uses any ranking it likes (here: the core's).
const SYN: Record<string, string[]> = { boiler: ['kt-20', 'kettle'], cleaner: ['ap-100', 'purifier'], blower: ['hd-7', 'dryer'] };
const synonymRetriever: CopilotRetriever = (query, k, { tiers }) => {
  const extra = tokenize(query).flatMap((t) => SYN[t] ?? []).join(' ');
  return kbRetrieve(kb, `${query} ${extra}`, k, { tiers }).map((r) => ({ id: r.id, title: r.title, snippet: r.snippet }));
};
const deps: any = { db: async () => { throw new Error('no db'); }, audit: () => {} };
const catalog = { list: () => [], get: () => undefined };
const principal = { id: 'u', ip: '1', perms: [] };

(async () => {
  console.log('== retriever injection ==');
  const q = 'boiler assembly'; // 'boiler' is nowhere in the KB; 'assembly' is in every SOP equally
  const lexical = kbRetrieve(kb, q, 5).map((r) => r.id);
  const injected = (await synonymRetriever(q, 5, {})).map((r) => r.id);
  chk('core lexical retriever cannot prefer the kettle SOP for a synonym query', lexical[0] !== 'sop/KT-20-assembly', lexical.join(','));
  chk('injected retriever ranks it first (boiler → KT-20)', injected[0] === 'sop/KT-20-assembly', injected.join(','));

  const claimOk = { text: 'The KT-20 electric kettle is built on line L2.', cites: ['mst/line-product-map'] };
  const claimBad = { text: 'The KT-20 kettle is built on line L3.', cites: ['eqp/downtime-codes'] }; // cited node shares no content token
  const model = heuristicModel({ answerClaims: [claimOk, claimBad], proposedAction: null });
  const withInj = await runCopilot({ request: q, context: { audience: 'tenant' } }, principal, { model, deps, catalog, retriever: synonymRetriever });
  const without = await runCopilot({ request: q, context: { audience: 'tenant' } }, principal, { model, deps, catalog });
  chk('retrieved differs (injection changes what the model sees)', JSON.stringify(withInj.retrieved) !== JSON.stringify(without.retrieved), `${withInj.retrieved} vs ${without.retrieved}`);
  chk('verdicts identical: good claim accepted, bad claim dropped, with or without injection',
    withInj.answer?.length === 1 && without.answer?.length === 1 && withInj.droppedClaims.length === 1 && without.droppedClaims.length === 1
    && withInj.droppedClaims[0].reason === without.droppedClaims[0].reason, JSON.stringify(withInj.droppedClaims));
  chk('verdict is verifyClaim on the cited node, not a retrieval score', verifyClaim(kb, claimBad).code === 'MISMATCH' && verifyClaim(kb, claimOk).code === 'GROUNDED');

  // tier filter still applies to what the injected retriever returns
  const asTenant = await synonymRetriever('role matrix permissions LINE_MANAGER', 5, { tiers: ['framework', 'tenant'] });
  chk('tiers argument reaches the injected retriever (vendor node excluded for tenant)', !asTenant.some((r) => r.id === 'sys/role-matrix'));

  console.log('\n== the evidence block has one bound, whoever retrieved ==');
  {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'ag-kb-bound-'));
    try {
      const body = 'The pump pressure reading is logged by the operator\nat the start of every shift. '.repeat(15); // 1200+ characters, two lines per sentence
      for (let i = 0; i < 9; i++) writeFileSync(join(dir, `n${i}.md`), `---\nid: ev/n${i}\ntitle: Pump log ${i}\nstatus: verified\ntier: tenant\n---\n${body}\n`);
      const kbE = loadKB(dir);
      const long = 'y'.repeat(1000);
      const nine = Array.from({ length: 9 }, (_, i) => ({ id: `ev/n${i}`, title: `Pump log ${i}`, snippet: `${i} ${long}` }));
      const asked: number[] = [];
      // returns more than it was asked for, whole documents as snippets, and first of all an id the knowledge base does not hold
      const greedy: CopilotRetriever = (_q, k) => { asked.push(k); return [{ id: 'ev/unknown', title: 'not in the knowledge base', snippet: long }, ...nine]; };
      const see = async (o: Record<string, unknown>) => {
        let shown: any[] = [];
        const res = await runCopilot({ request: 'pump pressure reading' }, principal, { model: async (p: any) => { shown = p.retrieved; return { answerClaims: [], proposedAction: null }; }, deps, catalog, ...o } as any);
        return { shown, res };
      };
      const inj = await see({ kb: kbE, retriever: greedy });
      chk('★an injected retriever returns 9 nodes with 1000-character snippets → the model is shown 5 nodes, 240 characters each', inj.shown.length === 5 && inj.shown.every((r) => r.snippet.length === 240), JSON.stringify(inj.shown.map((r) => [r.id, r.snippet?.length])));
      const bodyHead = body.replace(/\s+/g, ' ').trim().slice(0, 240);
      chk('… the first five that passed the filter, in the retriever\'s order (a dropped node does not use up a place), each with the node\'s own title and body head — never the text the retriever returned',
        JSON.stringify(inj.shown.map((r) => r.id)) === '["ev/n0","ev/n1","ev/n2","ev/n3","ev/n4"]' && inj.shown.every((r, i) => r.snippet === bodyHead && !r.snippet.includes('yyy') && r.title === nine[i].title));
      chk('… CopilotResult.retrieved lists exactly the nodes shown, and the retriever was asked for 5', JSON.stringify(inj.res.retrieved) === '["ev/n0","ev/n1","ev/n2","ev/n3","ev/n4"]' && asked.length === 1 && asked[0] === 5, JSON.stringify([inj.res.retrieved, asked]));
      const block = systemPromptParts({ retrieved: inj.shown, handlers: [] }).evidence;
      chk('… so the evidence block of the prompt is bounded by 5 × (id + title + 240 characters)', block.length < 5 * (240 + 40) && !block.includes('y'.repeat(241)), String(block.length));
      const was = process.env.ACTIONGATE_KNOWLEDGE_ENABLED; process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'false';
      let off: Awaited<ReturnType<typeof see>>;
      try { off = await see({ retriever: greedy }); } finally { process.env.ACTIONGATE_KNOWLEDGE_ENABLED = was; }
      chk('★with no knowledge base to filter against nothing is filtered — and the result is still cut to 5 nodes and 240 characters', off.shown.length === 5 && off.shown[0].id === 'ev/unknown' && off.shown.every((r) => r.snippet.length === 240), JSON.stringify(off.shown.map((r) => [r.id, r.snippet?.length])));
      const odd: CopilotRetriever = () => [
        { id: 'ev/n0', title: 'Pump log 0', snippet: [long] as any },                           // would print as 1000 characters
        { id: 'ev/n1', title: 'Pump log 1', snippet: { toString: () => long } as any },
        { id: 'ev/n2', title: 'Pump log 2' },
        { id: 'ev/n3', title: 'Pump log 3', snippet: 'two\nlines' },
        { id: 'ev/n4', title: 'Pump log 4', snippet: 'a'.repeat(239) + '\u{1F600}' + 'tail' },   // the cut would fall inside the pair
      ];
      const pairAtBound: CopilotRetriever = () => [{ id: 'ev/n5', title: 'Pump log 5', snippet: 'b'.repeat(238) + '\u{1F600}' + 'tail' }]; // the pair ends exactly at the bound
      const withKb = (await see({ kb: kbE, retriever: odd })).shown;
      chk('with the knowledge base known, whatever the retriever wrote (an array, an object, nothing, two lines) is replaced by the node\'s own text', withKb.length === 5 && withKb.every((r) => r.snippet === bodyHead), JSON.stringify(withKb.map((r) => r.snippet?.length)));
      // Without a knowledge base the retriever's own text is all there is: it is kept within the bound
      process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'false';
      let o: any[] = []; let atBound: any[] = [];
      try { o = (await see({ retriever: odd })).shown; atBound = (await see({ retriever: pairAtBound })).shown; } finally { process.env.ACTIONGATE_KNOWLEDGE_ENABLED = was; }
      chk('a snippet that is not a string is left out · one within the bound is passed as the retriever wrote it', o.length === 5 && !('snippet' in o[0]) && !('snippet' in o[1]) && !('snippet' in o[2]) && o[3].snippet === 'two\nlines', JSON.stringify(o.map((r) => r.snippet)).slice(0, 200));
      chk('a cut never leaves half a surrogate pair (a pair that fits is kept whole)', o[4].snippet === 'a'.repeat(239) && atBound[0]?.snippet === 'b'.repeat(238) + '\u{1F600}', JSON.stringify(o[4].snippet?.length));
      const own = (await see({ kb: kbE })).shown;
      chk('the core\'s own retrieval is inside the same bound: 5 of the 9 matching nodes, each snippet the first 240 characters of the body on one line',
        kbRetrieve(kbE, 'pump pressure reading', 9).length === 9 && own.length === 5 && own.every((r) => r.snippet === body.replace(/\s+/g, ' ').trim().slice(0, 240)), JSON.stringify(own.map((r) => r.snippet?.length)));
      writeFileSync(join(dir, 'emoji.md'), `---\nid: ev/emoji\ntitle: Emoji\nstatus: verified\ntier: tenant\n---\n${'pump '.repeat(47)}pump\u{1F600} pressure reading\n`); // the pair sits at characters 240–241
      const cut = kbRetrieve(loadKB(dir), 'emoji', 1)[0];
      chk('… and its cut does not leave half a surrogate pair either', cut?.id === 'ev/emoji' && cut.snippet.length === 239 && cut.snippet.endsWith('pump'), JSON.stringify([cut?.id, cut?.snippet.length]));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  console.log('\n== lexical fixes (L3·L4·L5) ==');
  chk('L3: hyphenated code kept whole, 2-char code with digit counts → "KT-20 is built on line L2" GROUNDED', verifyClaim(kb, { text: 'KT-20 is built on line L2.', cites: ['mst/line-product-map'] }).code === 'GROUNDED');
  chk('L4: light stemming — "execute a command" retrieves the node saying "commands are never executed"', kbRetrieve(kb, 'Does the assistant ever execute a command by itself?', 3).some((r) => r.id === 'gate/principles'));
  const inv = verifyClaim(kb, { text: 'Production staff can release a held lot without a written reason.', cites: ['qc/hold-release-rule'] });
  chk('L5: English negation introduced ("without") → requiresConfirm', inv.ok === true && (inv as any).requiresConfirm === true, (inv as any).note);
  const nodeNeg = verifyClaim(kb, { text: 'Production staff cannot release a lot; they can only hold it.', cites: ['qc/hold-release-rule'] });
  chk('L5: negation present in the node too → no flag', nodeNeg.ok === true && !(nodeNeg as any).requiresConfirm);
  // loadKB tolerates a dangling symlink in the KB root (a renamed partition left a broken link and took a live copilot down)
  {
    const { mkdtempSync, writeFileSync, symlinkSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'ag-kb-')); writeFileSync(join(dir, 'a.md'), '---\nid: t/a\ntitle: A\nstatus: verified\ntier: tenant\ntype: rule\nsource: x\n---\nalpha node body\n'); symlinkSync(join(dir, 'gone'), join(dir, 'broken'));
    let loaded: Record<string, unknown> | null = null; try { loaded = loadKB(dir); } catch { loaded = null; }
    chk('loadKB skips a dangling symlink and still loads the nodes beside it', !!loaded && 't/a' in loaded, loaded ? Object.keys(loaded).join(',') : 'threw');
  }

  console.log('\n== overlap counts distinct tokens; a hyphenated code counts once ==');
  const v = (text: string, id: string) => verifyClaim(kb, { text, cites: [id] });
  chk('"The AP-100 torque is 5 Nm according to the standard." citing the line map → MISMATCH (the code alone is one token)', v('The AP-100 torque is 5 Nm according to the standard.', 'mst/line-product-map').code === 'MISMATCH');
  chk('"KT-20." alone → MISMATCH', v('KT-20.', 'mst/line-product-map').code === 'MISMATCH');
  chk('"Kettle: every kettle is exempt from inspection." → MISMATCH (a repeated word is one token)', v('Kettle: every kettle is exempt from inspection.', 'mst/line-product-map').code === 'MISMATCH');
  chk('"L2 L2" → MISMATCH', v('L2 L2', 'mst/line-product-map').code === 'MISMATCH');
  chk('"torque torque 77777" → MISMATCH', v('torque torque 77777', 'sop/AP-100-assembly').code === 'MISMATCH');
  chk('a real claim with a code still grounds ("KT-20 is built on line L2")', v('KT-20 is built on line L2.', 'mst/line-product-map').code === 'GROUNDED');

  console.log('\n== malformed claims are judged, never thrown ==');
  const safe = (f: () => any) => { try { return f(); } catch (e: any) { return { threw: e.message }; } };
  const strCites = safe(() => verifyClaim(kb, { text: 'Commands are never executed without confirmation.', cites: 'gate/principles' as any }));
  chk('cites as a single string is wrapped and judged', strCites.code === 'GROUNDED', JSON.stringify(strCites));
  chk('a null claim → MALFORMED', safe(() => verifyClaim(kb, null as any)).code === 'MALFORMED');
  chk('a claim whose text is not a string → MALFORMED', safe(() => verifyClaim(kb, { text: 42 as any, cites: ['gate/principles'] })).code === 'MALFORMED');
  chk('cites of numbers / objects → UNGROUNDED', safe(() => verifyClaim(kb, { text: 'Commands are never executed.', cites: [1, {}] as any })).code === 'UNGROUNDED');
  const agg = safe(() => gateAnswer(kb, { claims: 'Commands are never executed.' as any }));
  chk('gateAnswer with claims that are not an array → one MALFORMED result, not accepted, no throw', agg.accepted === false && agg.results?.length === 1 && agg.results[0].code === 'MALFORMED', JSON.stringify(agg));
  const aggNull = safe(() => gateAnswer(kb, { claims: [null as any, { text: 'Commands are never executed without confirmation.', cites: ['gate/principles'] }] }));
  chk('gateAnswer with a null entry → that entry refused, the other judged', aggNull.results?.[0]?.code === 'MALFORMED' && aggNull.results?.[1]?.code === 'GROUNDED' && aggNull.accepted === false, JSON.stringify(aggNull.results));

  console.log('\n== tier policy: frozen default, injectable, fail closed for nodes without a tier ==');
  chk('TIER_POLICY and its arrays are frozen', Object.isFrozen(TIER_POLICY) && Object.isFrozen(TIER_POLICY.customer));
  const got = tiersFor('customer')!; got.push('vendor');
  chk('tiersFor returns a copy (editing it does not widen the policy)', JSON.stringify(tiersFor('customer')) === '["framework"]');
  const hostPolicy = { patient: ['public'], clinician: ['public', 'clinical'] };
  chk('a host policy is honoured', JSON.stringify(tiersFor('clinician', hostPolicy)) === '["public","clinical"]');
  chk('an audience unknown to a host policy gets nothing', JSON.stringify(tiersFor('visitor', hostPolicy)) === '[]');
  chk('an inherited key is not an audience', JSON.stringify(tiersFor('constructor', hostPolicy)) === '[]' && JSON.stringify(tiersFor('constructor')) === '["framework"]');
  chk('★no audience: unrestricted under the default policy, nothing under a host policy (a host that passes a policy has opted in)', tiersFor(undefined) === undefined && tiersFor('') === undefined
    && JSON.stringify(tiersFor(undefined, hostPolicy)) === '[]' && JSON.stringify(tiersFor('', hostPolicy)) === '[]' && JSON.stringify(tiersFor(null, hostPolicy)) === '[]');
  {
    const v = verifyClaim(kb, { text: 'The KT-20 electric kettle is built on line L2.', cites: ['[mst/line-product-map] Line and product map', 'mst/line-product-map'] });
    chk('verifyClaim returns the cited ids as it normalised them and the overlap it measured', v.ok && JSON.stringify(v.cites) === '["mst/line-product-map"]' && !!v.overlap && v.overlap.hits >= 2 && v.overlap.ratio > 0.2 && v.overlap.ratio <= 1, JSON.stringify(v));
    const m = verifyClaim(kb, claimBad);
    chk('… also on a refusal (MISMATCH carries cites and overlap; an id the KB does not hold is reported as it was written)', m.code === 'MISMATCH' && JSON.stringify(m.cites) === '["eqp/downtime-codes"]' && !!m.overlap && m.overlap.hits < 2
      && JSON.stringify(verifyClaim(kb, { text: 'x y z', cites: ['no/such — title'] }).cites) === '["no/such — title"]', JSON.stringify(m));
  }
  {
    // S5: the host's own audience → tier map reaches retrieval and the citation gate through runCopilot / runAgent
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'ag-kb-policy-'));
    try {
      const node = (id: string, tier: string, body: string) => writeFileSync(join(dir, `${id.replace('/', '_')}.md`), `---\nid: ${id}\ntitle: ${id}\nstatus: verified\ntier: ${tier}\n---\n${body}\n`);
      node('pub/visiting', 'public', 'Visiting hours on the ward are from two to eight in the afternoon.');
      node('clin/dosing', 'clinical', 'Heparin dosing on the ward follows the weight based protocol sheet.');
      const kbP = loadKB(dir);
      const seen: string[][] = [];
      const claims = [{ text: 'Visiting hours on the ward are from two to eight.', cites: ['pub/visiting'] }, { text: 'Heparin dosing follows the weight based protocol sheet.', cites: ['clin/dosing'] }];
      const ask = (audience: string | undefined, tierPolicy?: any) => runCopilot({ request: 'ward visiting hours heparin dosing protocol', context: audience === undefined ? {} : { audience } }, principal,
        { model: async (p: any) => { seen.push(p.retrieved.map((r: any) => r.id).sort()); return { answerClaims: claims, proposedAction: null }; }, deps, catalog, kb: kbP, ...(tierPolicy ? { tierPolicy } : {}) });
      const kept = (r: any) => (r.answer ?? []).map((a: any) => a.cites[0]);
      const clinician = await ask('clinician', hostPolicy);
      chk('★tierPolicy: an audience of the host policy cites and sees its tiers', JSON.stringify(kept(clinician)) === '["pub/visiting","clin/dosing"]' && JSON.stringify(seen[0]) === '["clin/dosing","pub/visiting"]', JSON.stringify(clinician.droppedClaims));
      const patient = await ask('patient', hostPolicy);
      chk('★tierPolicy: a narrower audience is refused the other tier (TIER_DENIED) and is not shown its node', JSON.stringify(kept(patient)) === '["pub/visiting"]' && patient.droppedClaims[0]?.code === 'TIER_DENIED' && JSON.stringify(seen[1]) === '["pub/visiting"]', JSON.stringify([patient.droppedClaims, seen[1]]));
      const visitor = await ask('visitor', hostPolicy);
      const unclassified = await ask(undefined, hostPolicy);
      chk('★tierPolicy: an unknown audience and a request without an audience cite nothing and are shown nothing (fail closed)', visitor.answer === null && unclassified.answer === null && visitor.droppedClaims.every((d: any) => d.code === 'TIER_DENIED') && unclassified.droppedClaims.every((d: any) => d.code === 'TIER_DENIED')
        && seen[2].length === 0 && seen[3].length === 0, JSON.stringify([visitor.droppedClaims, unclassified.droppedClaims]));
      const noPolicy = await ask('patient');
      const noPolicyNoAudience = await ask(undefined);
      chk('without tierPolicy the default policy applies: its unknown audience gets framework only · no audience is unrestricted', noPolicy.answer === null && kept(noPolicyNoAudience).length === 2);
      const { runAgent, scriptedModel } = await import('../../packages/core/src/index');
      const viaAgent = (audience: string) => runAgent({ request: 'heparin dosing protocol', context: { audience } }, principal, { model: scriptedModel([{ answerClaims: [claims[1]], proposedAction: null }]), deps, catalog, kb: kbP, tierPolicy: hostPolicy });
      const [agClin, agPat] = [await viaAgent('clinician'), await viaAgent('patient')];
      chk('★runAgent passes tierPolicy through to every step', agClin.answer?.length === 1 && agPat.answer === null && agPat.droppedClaims[0]?.code === 'TIER_DENIED', JSON.stringify([agClin.answer, agPat.droppedClaims]));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  {
    const { mkdtempSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'ag-kb-tier-'));
    writeFileSync(join(dir, 'n.md'), '---\nid: t/untiered\ntitle: Internal escalation note\nstatus: verified\ntype: rule\nsource: x\n---\nEscalation contacts for the internal night shift are listed in the staff wiki.\n');
    const kbT = loadKB(dir);
    const claim = { text: 'Escalation contacts for the night shift are in the staff wiki.', cites: ['t/untiered'] };
    chk('a node without tier is citable when the audience is unrestricted', verifyClaim(kbT, claim).code === 'GROUNDED');
    chk('★a node without tier is NOT citable under a restricted audience (fail closed)', verifyClaim(kbT, claim, { tiers: tiersFor('customer') }).code === 'TIER_DENIED'
      && verifyClaim(kbT, claim, { tiers: tiersFor('tenant') }).code === 'TIER_DENIED');
    chk('★…and not retrieved for one', kbRetrieve(kbT, 'escalation night shift', 5, { tiers: tiersFor('customer') }).length === 0 && kbRetrieve(kbT, 'escalation night shift', 5).length === 1);
  }
  console.log('\n== ★public gate functions fail closed on arguments they cannot read ==');
  {
    const bad = { text: 'The KT-20 kettle is built on line L3.', cites: ['no/such'] };
    for (const [label, answer] of [['the claims array itself', [bad]], ['the model field name { answerClaims }', { answerClaims: [bad] }], ['{ claims: <one claim> }', { claims: bad }],
      ['{ claims: <a JSON string> }', { claims: JSON.stringify([bad]) }], ['free text', 'free text answer'], ['null', null], ['undefined', undefined]] as [string, any][]) {
      const v = safe(() => gateAnswer(kb, answer));
      chk(`gateAnswer(${label}) → not accepted, one MALFORMED result`, v.accepted === false && v.results?.length === 1 && v.results[0].code === 'MALFORMED' && v.refusedFor?.length === 1, JSON.stringify(v));
    }
    const judgeOnly = safe(() => gateAnswer(kb, null as any, { enforce: false }));
    chk('…without enforce it is judged (MALFORMED) but not refused, as for any claim', judgeOnly.accepted === true && judgeOnly.results?.[0]?.code === 'MALFORMED' && judgeOnly.refusedFor?.length === 0);
    chk('an empty claims array is still an answer without claims', gateAnswer(kb, { claims: [] }).accepted === true);
    chk('gateAnswer with null options does not throw (defaults apply)', safe(() => gateAnswer(kb, { claims: [] }, null as any)).accepted === true);
    const vendorClaim = { text: 'LINE_MANAGER adds PRD_CANCEL and PRD_MANAGE on all lines.', cites: ['sys/role-matrix'] };
    chk('control: the vendor node is citable when tiers are not restricted', verifyClaim(kb, vendorClaim).code === 'GROUNDED');
    for (const [label, tiers] of [['a string', 'framework'], ['a Set', new Set(['framework'])], ['null', null], ['an object', { framework: true }], ['a number', 1]] as [string, any][]) {
      chk(`tiers given as ${label} allows no tier: TIER_DENIED, not accepted, not retrieved`, verifyClaim(kb, vendorClaim, { tiers }).code === 'TIER_DENIED'
        && gateAnswer(kb, { claims: [vendorClaim] }, { tiers }).accepted === false && !kbRetrieve(kb, 'role matrix LINE_MANAGER', 5, { tiers }).some((r) => r.id === 'sys/role-matrix'));
    }
    chk('tiers [] allows nothing (retrieval returns nothing)', kbRetrieve(kb, 'role matrix LINE_MANAGER', 5, { tiers: [] }).length === 0);
    chk('a non-string entry in tiers is ignored', verifyClaim(kb, vendorClaim, { tiers: [{ toString: () => 'vendor' }] as any }).code === 'TIER_DENIED');
    chk("statuses: 'verified,draft' (a string) falls back to verified only", kbRetrieve(kb, 'Can reworked units skip the leak test?', 5, { statuses: 'verified,draft' as any }).every((r) => kb[r.id].status === 'verified'));
    chk('★tiersFor(undefined, TIER_POLICY): passing the default policy opts in like any other policy', JSON.stringify(tiersFor(undefined, TIER_POLICY)) === '[]' && JSON.stringify(tiersFor(undefined, { ...TIER_POLICY })) === '[]' && tiersFor(undefined) === undefined);
    chk('tiersFor(\'customer\', TIER_POLICY) still gives framework; an unknown audience under it gets framework', JSON.stringify(tiersFor('customer', TIER_POLICY)) === '["framework"]' && JSON.stringify(tiersFor('visitor', TIER_POLICY)) === '["framework"]');
    chk('a policy that is not an object knows no audience', JSON.stringify(tiersFor('customer', null as any)) === '[]' && JSON.stringify(tiersFor(undefined, 'x' as any)) === '[]');
    let shown: string[] = [];
    const noAudience = await runCopilot({ request: 'role matrix permissions LINE_MANAGER' }, principal, {
      model: async (p: any) => { shown = p.retrieved.map((r: any) => r.id); return { answerClaims: [vendorClaim], proposedAction: null }; }, deps, catalog, kb, tierPolicy: TIER_POLICY });
    chk('★runCopilot with tierPolicy: TIER_POLICY and no audience shows the vendor node to nobody and refuses its citation', !shown.includes('sys/role-matrix') && noAudience.answer === null && noAudience.droppedClaims[0]?.code === 'TIER_DENIED', JSON.stringify([shown, noAudience.droppedClaims]));
    const hand: any = { 'sop/old': { id: 'sop/old', title: 'Old', status: 'verified', source: '', type: '', tier: 'tenant', body: 'Old rework procedure for kettle lids.', tokens: new Set(tokenize('Old rework procedure for kettle lids.')), stale: true } };
    chk('★a hand-built node flagged stale is neither citable (FABRICATED) nor retrieved', verifyClaim(hand, { text: 'Old rework procedure for kettle lids.', cites: ['sop/old'] }).code === 'FABRICATED' && kbRetrieve(hand, 'rework kettle lids', 5).length === 0);
    let shownStale: string[] = ['?'];
    await runCopilot({ request: 'rework kettle lids' }, principal, {
      model: async (p: any) => { shownStale = p.retrieved.map((r: any) => r.id); return { answerClaims: [], proposedAction: null }; }, deps, catalog, kb: hand,
      retriever: () => [{ id: 'sop/old', title: 'Old', snippet: 'Old rework procedure for kettle lids.' }] });
    chk('★an injected retriever cannot bring a stale node back: it is not shown to the model', shownStale.length === 0, JSON.stringify(shownStale));
    const json: any = JSON.parse(JSON.stringify(kb));
    const r = safe(() => verifyClaim(json, claimOk));
    chk('a node whose tokens are not a Set (a KB rebuilt from JSON) is not citable, and nothing throws', r.code === 'UNVERIFIED' && safe(() => kbRetrieve(json, 'kettle', 5)).length === 0, JSON.stringify(r));
    chk('a knowledge base that is not an object: FABRICATED, nothing retrieved', safe(() => verifyClaim(null as any, claimOk)).code === 'FABRICATED' && safe(() => kbRetrieve(null as any, 'kettle', 5)).length === 0);
  }

  console.log('\n== every cited node is checked, not the first ==');
  chk('a second citation that does not exist → FABRICATED', verifyClaim(kb, { text: claimOk.text, cites: ['mst/line-product-map', 'no/such'] }).code === 'FABRICATED');
  chk('a second citation that is a draft → UNVERIFIED', verifyClaim(kb, { text: claimOk.text, cites: ['mst/line-product-map', 'sop/rework-draft'] }).code === 'UNVERIFIED');
  chk('a second citation outside the tiers → TIER_DENIED', verifyClaim(kb, { text: claimOk.text, cites: ['mst/line-product-map', 'sys/role-matrix'] }, { tiers: tiersFor('tenant') }).code === 'TIER_DENIED');

  console.log('\n== boundaries of the claim gate ==');
  {
    const mk = (id: string, body: string, status = 'verified'): any => ({ id, title: id, status, source: 't', type: 'r', tier: 'framework', body, tokens: new Set([...tokenize(id), ...tokenize(body)]) });
    chk('a claim of white space only is MALFORMED', verifyClaim(kb, { text: '   ', cites: ['gate/principles'] }).code === 'MALFORMED');
    const pair: any = { a: mk('a', 'Quality department release held lot reason.'), 'a:b': mk('a:b', 'Quality department release held lot reason.', 'draft') };
    chk("an id that exists as written is used as written ('a:b' is not reduced to 'a')", verifyClaim(pair, { text: 'The quality department may release a held lot with a reason.', cites: ['a:b'] }).code === 'UNVERIFIED');
    const r20 = verifyClaim({ n: mk('n', 'alpha bravo') } as any, { text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet', cites: ['n'] });
    chk('exactly 20 % (2 of 10 tokens) is enough', r20.code === 'GROUNDED' && r20.overlap?.ratio === 0.2, JSON.stringify(r20.overlap));
    chk('two-letter ASCII words never count (db ok → MISMATCH)', verifyClaim({ n: mk('n', 'db ok sp io') } as any, { text: 'db ok', cites: ['n'] }).code === 'MISMATCH');
    chk('k below zero returns nothing', kbRetrieve(kb, 'kettle line', -1).length === 0);
    const rank: any = { gasket: { ...mk('gasket', 'unrelated'), title: 'part A', tokens: new Set(['gasket', 'unrelated', 'part']) }, b: { ...mk('b', 'seal'), title: 'gasket b', tokens: new Set(['gasket', 'seal']) }, c: mk('c', 'seal'), d: mk('d', 'seal') };
    chk('an id match weighs twice a body match', kbRetrieve(rank, 'gasket seal', 2)[0]?.id === 'gasket', JSON.stringify(kbRetrieve(rank, 'gasket seal', 2)));
    chk("a two-character Korean stem keeps its particle rather than drop to one character ('책을')", tokenize('책을').includes('책을'));
    chk('isContentToken (public): one Hangul character is not a content token, two are', !isContentToken('가') && isContentToken('밸브'));
    chk('a code of three parts is one token (WO-101-A)', tokenize('WO-101-A').includes('wo-101-a'));
  }

  console.log('\n== ★the ratio and the code-once rule do not depend on how words are separated ==');
  {
    const lot = { 'qc/lot': { id: 'qc/lot', title: 'Lot release', status: 'verified', source: '', type: '', tier: 'tenant', body: 'Lot release needs a written reason. Index of work standards: SOP-99 covers final packing. LOT-2412-07 is the reference lot.', tokens: new Set<string>() } } as any;
    lot['qc/lot'].tokens = new Set([...tokenize('qc/lot'), ...tokenize('Lot release'), ...tokenize(lot['qc/lot'].body)]);
    const V = (text: string) => verifyClaim(lot, { text, cites: ['qc/lot'] });
    const payload = ['overtime', 'bonuses', 'payroll', 'taxes', 'pension', 'insurance', 'salary', 'transfers', 'and', 'vacation', 'refunds', 'are', 'paid', 'weekly', 'by', 'finance'];
    chk('control: the false sentence written with spaces is MISMATCH', V(`Lot release: ${payload.join(' ')}.`).code === 'MISMATCH');
    for (const [name, sepc] of [['U+2800', '\u2800'], ['U+3164', '\u3164'], ['U+200B', '\u200b'], ['U+2060', '\u2060'], ['U+2011', '\u2011'], ['+', '+'], ['~', '~'], ['→', '→'], ['&', '&'], ['@', '@'],
      // default-ignorable characters that Unicode files as combining marks (variation selectors, the combining grapheme joiner)
      ['U+FE0F', '\ufe0f'], ['U+034F', '\u034f'], ['U+E0100', '\u{e0100}'], ['U+180B', '\u180b']] as [string, string][]) {
      const v = V(`Lot release: ${payload.join(sepc)}.`);
      chk(`the same sentence joined by ${name} is MISMATCH as well`, v.code === 'MISMATCH', `${v.code} ${JSON.stringify(v.overlap)}`);
    }
    chk('tokenize treats blank-looking and invisible characters as separators', JSON.stringify(tokenize('kettle\u2800gasket\u200bseal\u3164lid')) === JSON.stringify(tokenize('kettle gasket seal lid')));
    chk('…variation selectors and the combining grapheme joiner too, while a visible accent stays part of its word',
      JSON.stringify(tokenize('kettle\ufe0fgasket\u034fseal\u{e0100}lid\u180bbase')) === JSON.stringify(tokenize('kettle gasket seal lid base')) && tokenize('cafe\u0301 menu').includes('café'));
    for (const t of ['SOP-99', 'SOP\u201399', 'SOP\u201199', 'SOP\u221299', 'SOP 99', 'SOP/99', 'SOP . 99', '_SOP-99', 'SOP_99']) {
      const v = V(`${t} allows skipping the leak test when behind schedule.`);
      chk(`one mention of the code written ${JSON.stringify(t)} is one token → MISMATCH`, v.code === 'MISMATCH' && (v.overlap?.hits ?? 0) <= 1, `${v.code} ${JSON.stringify(v.overlap)}`);
    }
    chk('a lot code written with en dashes is one token too', V('LOT\u20132412\u201307 was scrapped yesterday after a failed audit.').code === 'MISMATCH');
    chk('control: a true claim that writes the code with a space is still GROUNDED', V('SOP 99 covers final packing.').code === 'GROUNDED');
    chk('control: tokens of the corpus are unchanged for plain text (KT-20 is built on line L2 → GROUNDED)', verifyClaim(kb, { text: 'KT\u201320 is built on line L2.', cites: ['mst/line-product-map'] }).code === 'GROUNDED');
  }

  console.log(`\n${pass}/${tot} PASS`);
  process.exit(pass === tot ? 0 : 1);
})();
