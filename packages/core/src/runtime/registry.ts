// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Handler registry (single instance)
 *  Shared by hand-written handlers and accepted generated handlers → avoids circular imports.
 ******************************************************************************/
import { HandlerRegistry } from './runtime';

/** The process-wide registry: the catalogue `runCopilot` and `runAgent` use when no `catalog` option is given. A host that
 *  serves more than one catalogue (per tenant, per role) passes its own `HandlerCatalog` instead of registering here. */
export const registry = new HandlerRegistry();
