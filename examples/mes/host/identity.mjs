// examples/mes/host/identity — the "identity" contract, demo edition.
//  One cookie carries the demo user id; a real host would put an IdP/session here and give the gate a Principal the same way.
//  Switching users is a demo affordance (POST /api/demo/switch-user) and is recorded like any other action.
import { principalOf } from '../domain/access.mjs';

const COOKIE = 'mes_user';
export const DEFAULT_USER = 'operator_l1';
export class IdentityError extends Error { constructor(message) { super(message); this.status = 401; } }

export function parseCookies(header = '') {
  const out = {};
  for (const p of String(header).split(';')) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const k = p.slice(0, i).trim();
    let v = p.slice(i + 1).trim();
    try { v = decodeURIComponent(v); } catch { continue; } out[k] = v;
  }
  return out;
}
export function currentUserId(req) { return parseCookies(req.headers.cookie)[COOKIE] || DEFAULT_USER; }
export function setUserCookie(res, userId) { res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(userId)}; Path=/; HttpOnly; SameSite=Lax`); }
export function resolvePrincipal(store, req) { try { return principalOf(store, currentUserId(req), req?.socket?.remoteAddress ?? '0.0.0.0'); } catch { throw new IdentityError('unknown identity (cookie does not name a known user)'); } }
export function listUsers(store) { return store.query('SELECT user_id AS id, display_name AS name, roles_json AS roles, lines_json AS lines FROM user_account ORDER BY user_id').map((u) => ({ ...u, roles: JSON.parse(u.roles), lines: JSON.parse(u.lines) })); }
