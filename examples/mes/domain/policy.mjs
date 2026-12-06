// examples/mes/domain/policy — everything the host *declares* (as opposed to observes).
//  Roles → permissions, the scope dimension, closed-set input guards, and the business constants the executor enforces.
//  The gate reads the declarations; the executor reads the constants. Nothing here is learned from data.
import { tiersFor } from '@cosmo-loop/action-gate';

export const SCOPE = { type: 'LINE', field: 'line' };

/** The audience every turn of this host is judged for. The agent sets it on the request context, and the knowledge reads below
 *  (Sop.get, the KB list and detail) apply the same tier rule, so a node the citation gate refuses never reaches anyone through them. */
export const AUDIENCE = 'tenant';
const READABLE_TIERS = tiersFor(AUDIENCE);
/** A knowledge node anyone in this audience may read: verified, and of a tier the core's policy names for the audience — an
 *  allow-list, so a node without a tier, with a tier the policy does not know, or with a tier spelt differently is not served. */
export const kbServable = (n) => !!n && n.status === 'verified' && typeof n.tier === 'string' && READABLE_TIERS.includes(n.tier);

export const ROLE_PERMS = {
  OPERATOR:     ['PRD_VIEW', 'PRD_WRITE', 'EQP_VIEW', 'SOP_VIEW'],
  LINE_MANAGER: ['PRD_VIEW', 'PRD_WRITE', 'PRD_CANCEL', 'PRD_MANAGE', 'EQP_VIEW', 'SOP_VIEW', 'QC_VIEW', 'MAT_VIEW'],
  VIEWER:       ['PRD_VIEW', 'SOP_VIEW', 'EQP_VIEW'],
  QUALITY:      ['PRD_VIEW', 'QC_VIEW', 'QC_RELEASE', 'QC_OVERRIDE', 'SOP_VIEW'],
  ADMIN:        ['SYS_ADMIN', 'PRD_VIEW', 'SOP_VIEW'],
  PLANNER:      ['PLN_WRITE', 'PRD_VIEW', 'SOP_VIEW'],
  SHIPPING:     ['SHP_CONFIRM', 'PRD_VIEW'],
};
export const ROLES = Object.keys(ROLE_PERMS);
export const permsOf = (roles) => [...new Set((roles || []).flatMap((r) => ROLE_PERMS[r] || []))];

export const DOWNTIME_CODES = ['MECH', 'ELEC', 'MAT', 'CHG', 'QUAL', 'OTHER'];
/** The work order lifecycle the executor enforces (prd/work-order-rules): every status change a handler makes is checked here and
 *  nowhere else. Cancelling only from RELEASED/IN_PROGRESS; a HOLD is lifted by planning, which has no action in this catalogue. */
export const WO_TRANSITIONS = { PLANNED: ['RELEASED'], RELEASED: ['IN_PROGRESS', 'HOLD', 'CANCELLED'], IN_PROGRESS: ['HOLD', 'CLOSED', 'CANCELLED'], HOLD: [], CLOSED: [], CANCELLED: [] };
/** statuses whose plan quantity may still be adjusted — a closed or cancelled order is history */
export const WO_ADJUSTABLE = ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'HOLD'];
export const RULES = {
  qtyAdjustMaxRatio: 0.10,          // ±10 % of the plan quantity before its first adjustment (cumulative, so it cannot be ratcheted)
  perfCorrectSameDayOnly: true,     // PERIOD_CLOSED otherwise
  cancelNeedsReason: true,         // a blank reason is refused even though the input spec only asks for a string
  cancelBlockedByShippedLots: true,
  downtimeMaxMinutes: 480,
};
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Input guard declarations for the core's fat-finger engine (`guard`). Only declared fields can block. */
export const GUARD_POLICY = {
  closedDomains: { 'Downtime.register.code': DOWNTIME_CODES, 'Insp.override.result': ['PASS', 'FAIL'] },
  identifierFields: ['Wo.adjustQty.wo', 'Wo.cancel.wo', 'Wo.hold.wo', 'Wo.release.wo', 'Lot.hold.lot', 'Lot.release.lot', 'Downtime.register.eqp', 'Ship.confirm.ship', 'Plan.change.plan',
    'Insp.override.lot', 'Role.grant.user', 'Role.grant.role', 'Perf.correct.date'],
};
/** Fields a person may change on the confirmation card. Every other input field of a command (the scope, the identifiers, the closed
 *  sets above) is locked: a confirmation with a different value is refused and a new proposal is needed. Listing what is editable,
 *  rather than what is locked, makes a newly added field locked until someone decides otherwise. */
export const EDITABLE_ON_CONFIRM = {
  'Wo.adjustQty': ['qty', 'reason'], 'Wo.hold': ['reason'], 'Wo.cancel': ['reason'], 'Lot.hold': ['reason'], 'Lot.release': ['reason'],
  'Perf.correct': ['goodQty', 'reason'], 'Downtime.register': ['minutes'], 'Plan.change': ['qty'],
};
/** Synthetic learning events so the observed-distribution part of the guard has a baseline (a real host learns from its audit log). */
export const GUARD_PROFILE_EVENTS = [
  ...Array.from({ length: 30 }, (_, k) => ({ key: 'Wo.adjustQty', fields: { qty: 300 + k * 20, reason: 'PLAN' } })),
  ...Array.from({ length: 25 }, (_, k) => ({ key: 'Downtime.register', fields: { code: DOWNTIME_CODES[k % 6], minutes: 5 + k * 3 } })),
];

/** Menu catalogue — ten top-level menus; only PRD has screens in the reference host. Codes are used by the UI and by `Menu.*` grouping. */
export const MENUS = [
  { code: 'PLN', name: 'Production planning', screens: 0 }, { code: 'PRD', name: 'Production', screens: 3 }, { code: 'QC', name: 'Quality', screens: 0 },
  { code: 'EQP', name: 'Equipment', screens: 0 }, { code: 'MAT', name: 'Materials', screens: 0 }, { code: 'SHP', name: 'Shipping', screens: 0 },
  { code: 'MST', name: 'Master data', screens: 0 }, { code: 'SOP', name: 'Work standards', screens: 0 }, { code: 'MON', name: 'Monitoring', screens: 0 }, { code: 'SYS', name: 'System', screens: 1 },
];
