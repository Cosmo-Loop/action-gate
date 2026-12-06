// examples/mes/domain/access — identity and decision helpers shared by the reference host and the bench.
//  principalOf: user row → ActionGate Principal (+ lines). scopeEnforce: permission ∧ line scope. inputGuard: core fat-finger
//  engine with the host's declarations. The host wraps these to record every decision; the bench uses them bare.
import { guard, learnFromEvents } from '@cosmo-loop/action-gate';
import { permsOf, GUARD_POLICY, GUARD_PROFILE_EVENTS } from './policy.mjs';

export function principalOf(store, userId, ip = '0.0.0.0') {
  const row = store.query('SELECT user_id, display_name, roles_json, lines_json FROM user_account WHERE user_id = ?', [userId])[0];
  if (!row) throw new Error(`unknown user ${userId}`);
  const roles = JSON.parse(row.roles_json); const lines = JSON.parse(row.lines_json);
  return { id: row.user_id, ip, perms: permsOf(roles), roles, lines, displayName: row.display_name };
}

/** Marks an unscoped (plant-wide) action for `permitted`: the core checks the permission alone and never asks about a line. It is a
 *  named value, not a missing one, so a line that is absent by accident (undefined, null, '') is refused rather than read as plant-wide. */
export const UNSCOPED = Symbol('unscoped');

/** The decision rule, in one place for the gate and for re-judging records (policy-sim). For a scoped action the principal holds the
 *  permission AND the line is theirs ('*' principals may act on any line; a '*' request needs a '*' principal); a line that is not a
 *  non-empty string is refused. For UNSCOPED the permission alone decides. */
export function permitted({ perms = [], lines = [] }, perm, line) {
  if (!perms.includes(perm)) return false;
  if (line === UNSCOPED) return true;
  if (typeof line !== 'string' || line === '') return false;
  return lines.includes('*') || (line !== '*' && lines.includes(line));
}

/** decision: the scoped rule above, as the core's scopeEnforce hook (only scoped actions reach it) */
export function makeScopeEnforce(store, onDecision) {
  return async (userId, dom, act) => {
    const p = principalOf(store, userId);
    const ok = permitted(p, act, String(dom));
    onDecision?.({ principal: userId, action: act, scope: dom, verdict: ok ? 'allow' : 'deny', reason: ok ? null : !p.perms.includes(act) ? `missing permission ${act}` : `line ${dom} is not in scope [${p.lines.join(',')}]` });
    return ok;
  };
}

export function makeInputGuard() {
  const profiles = learnFromEvents(GUARD_PROFILE_EVENTS);
  return async (key, input) => {
    const g = guard(profiles, key, input || {}, GUARD_POLICY);
    const reasons = g.reasons.map((r) => `${r.field}: ${r.msg}`);
    return { block: g.level === 'HIGH', level: g.level, reasons, top: reasons[0] || null };
  };
}
