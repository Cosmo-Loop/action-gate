// Compiles under `tsc --noEmit` to prove the hand-written .d.ts files of the JS packages are consistent with each other and with the core types.
// A line marked `@ts-expect-error` must be an error, so a declaration that widens back to `any` fails the check. Nothing here runs.
// The `paths` of tsconfig.json map each specifier straight to its declaration file, so this check sees whether the declarations
// agree, not how a consumer resolves them: whether each package's `exports` (the `./workspace` subpath, for example) carries a
// `types` condition is checked by scripts/pack-consumer.mjs, which installs the packed tarballs and uses no `paths`.
import { genHandler, validateHreq, verifyHandler, compileGraph, type Hreq, type GraphNode, type GraphEdge } from '@cosmo-loop/action-gate-authoring';
import { buildCatalog as devCatalog, devPerms, isSandbox } from '@cosmo-loop/action-gate-adapter-dev';
import { createWorkspace, type DevPorts } from '@cosmo-loop/action-gate-adapter-dev/workspace';
import { buildCatalog as studioCatalog, toStudioPrincipal, catalogView, type StudioPorts } from '@cosmo-loop/action-gate-adapter-studio';
import type { HandlerDef } from '@cosmo-loop/action-gate';

// A query whose declared input is used by a filter (an unused input is an hreq error).
const wl = { book: { pk: 'id', list: ['id', 'title', 'branch_code'] }, loan: { pk: 'id', list: ['id'], insert: ['book_id', 'branch_code'] } };
const h: Hreq = { name: 'Lib.list', kind: 'query', permission: 'lib:read', input: { branch: { type: 'string', required: true } },
  pg: { op: 'listScoped', table: 'book', columns: ['id', 'title'], filters: [{ col: 'branch_code', input: 'branch' }] } };
const errs: string[] = validateHreq(h, { wl, perms: { 'lib:read': { write: false } } });
const src: string = genHandler(h, { wl, schema: 'lib' });
const v: string[] = verifyHandler(src);
// @ts-expect-error an hreq names its operation; a bare table is not one
const noOp: Hreq = { name: 'Lib.list', kind: 'query', permission: 'lib:read', pg: { table: 'book', columns: ['id'] } };

// A command graph: an edge from an input to the output names the column it feeds with `as`.
const nodes: GraphNode[] = [
  { id: 'in_book', type: 'input', field: 'bookId', dataType: 'number', required: true },
  { id: 'in_br', type: 'input', field: 'branch', dataType: 'string', required: true },
  { id: 'tbl', type: 'table', table: 'loan' },
  { id: 'out', type: 'output', kind: 'command', name: 'Loan.register', permission: 'loan:write' },
];
const edges: GraphEdge[] = [{ from: 'tbl', to: 'out' }, { from: 'in_book', to: 'out', as: 'book_id' }, { from: 'in_br', to: 'out', as: 'branch_code' }];
const g = compileGraph({ nodes, edges }); const _e: string[] = g.errors; const gh: Hreq | null = g.hreq;
// @ts-expect-error an input node declares its data type
const badNode: GraphNode = { id: 'x', type: 'input', field: 'f' };

// The development catalogue over the ports of the /workspace entry.
const ports: DevPorts = createWorkspace({ repos: [{ id: 'app', path: '/srv/app', base: 'main', allow: ['src/**'] }] });
const defs: HandlerDef[] = devCatalog(ports); const perms: string[] = devPerms({ perms: ['KB_ADMIN'] }); const sb: boolean = isSandbox(defs[0]);
// @ts-expect-error a repository must say which globs the agent may write
createWorkspace({ repos: [{ id: 'app', path: '/srv/app', base: 'main' }] });

// The Studio catalogue over typed ports: a misspelt port is a compile error, not an action that fails when it runs.
const studioPorts: Partial<StudioPorts> = { stats: async () => ({ total: 0 }), node: (id: string) => ({ id }) };
const sdefs: HandlerDef[] = studioCatalog(studioPorts); const p = toStudioPrincipal({ id: 1 }); const cv = catalogView(sdefs);
// @ts-expect-error 'stat' is not a Studio port
studioCatalog({ stat: async () => ({}) });

void errs; void v; void noOp; void _e; void gh; void badNode; void perms; void sb; void p; void cv;
