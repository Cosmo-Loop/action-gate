// Type declarations for @cosmo-loop/action-gate-adapter-dev (plain ESM in src/).
import type { HandlerDef, Principal } from '@cosmo-loop/action-gate';
import type { DevPorts } from './workspace.js';
export const PERM: Readonly<{ READ: 'dev:read'; WRITE: 'dev:write'; PR: 'dev:pr' }>;
/** The scopeExempt reason on every command: there is no per-repository permission axis. */
export const EXEMPT: string;
/** The Dev.* catalogue over the ports `createWorkspace()` returns. Dev.write is sandboxed; Dev.gates only when `ports.gatesIsolated` is true. */
export function buildCatalog(ports: DevPorts | Partial<DevPorts>): HandlerDef[];
/** Effective dev permissions: holders of `adminPerm` (default 'KB_ADMIN') get dev:read, dev:write and dev:pr; everyone else dev:read. */
export function devPerms(operator: { perms?: string[] } | null | undefined, options?: { adminPerm?: string }): string[];
/** Whether a handler is declared sandboxed (`def.sandbox === true`) — suitable as RunAgentOptions.autoCommands. */
export function isSandbox(def: HandlerDef | null | undefined): boolean;
export type { Principal };
