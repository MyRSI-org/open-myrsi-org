/**
 * A repair job on a hull. Pure.
 *
 * Every word and bound of `fleet_repairs` and each of its row CHECKs as a predicate; tests/fleetPacketSchemaParity holds
 * them to 039. A repair is a small job: raised, taken or assigned (in hand), closed or withdrawn; one live job a hull
 * (the partial UNIQUE over LIVE_REPAIR_STATES). Money is whole aUEC, and a cost is never money until the Finances desk
 * approves the charge.
 */

/** fleet_repairs_state_check. */
export const REPAIR_STATES = ['open', 'in_hand', 'closed', 'withdrawn'] as const;
export type RepairState = typeof REPAIR_STATES[number];
export const isRepairState = (v: unknown): v is RepairState => typeof v === 'string' && (REPAIR_STATES as readonly string[]).includes(v);

export const REPAIR_STATE_WORDS: Readonly<Record<RepairState, string>> = Object.freeze({
    open: 'Open',
    in_hand: 'In hand',
    closed: 'Closed',
    withdrawn: 'Withdrawn',
});

/** fleet_repairs_one_open: the states that hold a hull's one live job. */
export const LIVE_REPAIR_STATES = ['open', 'in_hand'] as const satisfies readonly RepairState[];
export const isLiveRepairState = (v: unknown): boolean => typeof v === 'string' && (LIVE_REPAIR_STATES as readonly string[]).includes(v);

// ── The bounds (fleet_repairs' CHECKs) ────────────────────────────────────────────

/** fleet_repairs_report_check: what was reported. */
export const REPAIR_REPORT_MAX = 500;
/** fleet_repairs_fault_check: what is wrong, as the one doing the job writes it. */
export const REPAIR_FAULT_MAX = 140;
/** fleet_repairs_estimate_check and _cost_check: 0 to a trillion aUEC. */
export const REPAIR_MONEY_MAX = 1_000_000_000_000;

function textOf(v: unknown, max: number): string | null {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    // eslint-disable-next-line no-control-regex
    if (s.length === 0 || Array.from(s).length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return null;
    return s;
}

/** A damage report (new lines allowed), or null. */
export const repairReportOf = (v: unknown): string | null => textOf(v, REPAIR_REPORT_MAX);
/** A fault line (one line), or null. */
export const repairFaultOf = (v: unknown): string | null => (typeof v === 'string' && /[\r\n]/.test(v) ? null : textOf(v, REPAIR_FAULT_MAX));
/** An estimate or a cost: a whole number of aUEC from 0 to REPAIR_MONEY_MAX, or null. */
export const repairMoneyOf = (v: unknown): number | null =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= REPAIR_MONEY_MAX ? v : null;

// ── The shape rules (fleet_repairs' row CHECKs, one predicate each) ──────────────

export interface RepairShape {
    state: string;
    closed_at: string | null;
    closed_by: number | null;
    charge_posted_at: string | null;
    assigned_by: number | null;
    assigned_at: string | null;
    version: number;
}

export const REPAIR_SHAPE_RULES: Readonly<Record<string, (r: RepairShape) => boolean>> = Object.freeze({
    fleet_repairs_closed_pair: (r: RepairShape) => (r.state === 'closed' || r.state === 'withdrawn') === (r.closed_at !== null),
    fleet_repairs_closed_by_when_closed: (r: RepairShape) => r.closed_by === null || r.closed_at !== null,
    fleet_repairs_charge_when_closed: (r: RepairShape) => r.charge_posted_at === null || r.state === 'closed',
    fleet_repairs_assigned_by_when_assigned: (r: RepairShape) => r.assigned_by === null || r.assigned_at !== null,
    fleet_repairs_version_check: (r: RepairShape) => r.version >= 0,
});

/** The first rule a repair row breaks (its constraint name), or null. */
export function repairShapeProblem(r: RepairShape): string | null {
    for (const [name, ok] of Object.entries(REPAIR_SHAPE_RULES)) if (!ok(r)) return name;
    return null;
}

// ── The charge (lib/db/fleetMoney.ts) ─────────────────────────────────

/** The spine pair a repair's charge sits on: source `fleet`, this source id. */
export const repairChargeSourceId = (repairId: string): string => `repair:${repairId}`;

/**
 * The charge's state, read back from its ledger line by the source pair (never stored): waiting (pending on the desk),
 * approved (confirmed), rejected, reversed (approved, then undone on the ledger), or not sent (no line). Only `not_sent`
 * offers Send it again, and only while the repair's charge_posted_at is unset.
 */
export const REPAIR_CHARGE_STATES = ['waiting', 'approved', 'rejected', 'reversed', 'not_sent'] as const;
export type RepairChargeState = typeof REPAIR_CHARGE_STATES[number];

export const REPAIR_CHARGE_WORDS: Readonly<Record<RepairChargeState, string>> = Object.freeze({
    waiting: 'Waiting for Finance',
    approved: 'Approved',
    rejected: 'Rejected',
    reversed: 'Reversed',
    not_sent: 'Charge not sent',
});

/** A ledger status (or none) as the charge's state; an in-direction status never sits on a charge, so it reads not sent. */
export function repairChargeStateOf(status: string | null): RepairChargeState {
    if (status === 'pending') return 'waiting';
    if (status === 'confirmed') return 'approved';
    if (status === 'rejected') return 'rejected';
    if (status === 'reversed') return 'reversed';
    return 'not_sent';
}

/** Whether a closed repair carries a charge at all: a cost above 0. */
export const repairHasCharge = (r: { state: string; cost: number | null }): boolean => r.state === 'closed' && typeof r.cost === 'number' && r.cost > 0;

/** The ledger note: the model, never the hull's own name or its owner. */
export const repairChargeNote = (model: string | null): string => `Repair · ${(model ?? '').trim().slice(0, 120) || 'a ship'}`;
