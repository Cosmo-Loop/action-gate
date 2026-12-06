/**
 * Identity seam — stage 1: single operator.
 *  · dev: the ACTIONGATE_OPERATOR env is the operator identity (used e.g. as the verifier name on promotion)
 *  · production: env identity is rejected (fail-closed) and index.ts refuses to start while this function throws →
 *    a login module must replace it before the server starts
 *  Plugging a login module (user table, bcrypt, cookie) into this seam gives multi-user support.
 */
import { config } from './config.js';

export interface Principal { id: string; name: string; perms: string[] }

export function resolvePrincipal(): Principal {
  if (config.isProd) throw new Error('env operator identity is not used in production — mount a login module');
  if (!config.operator) throw new Error('ACTIONGATE_OPERATOR not set');
  return { id: config.operator, name: config.operator, perms: ['KB_ADMIN'] };
}
