// The fleet register's uplift.
//
//   fleet.condition_carry    carries each live hull's v15 status into its v16 facts where condition is still NULL
//                            : Damaged → needs work; Lent → flyable + lent out; Stored → flyable + in storage; Active
//                            → flyable. Sold stays a status and reads archived (out of the strength count, its
//                            history kept). The status column is untouched. Counts only, no notice.
//                            fleet.shared_as_visible to fleet:manage_own: every hull arrived Visible, as before —
//                            only where the org has a member's hull (counted for the condition; the body names no
//                            figure). fleet.register_changed to fleet:manage: what moved, a line only for a count
//                            above zero; written only when one is.
//
// FYI ONLY (`owedSources: []`): the uplift owes nobody work. Past tense, counts and a link, never a name; frozen at
// first write. Every count is exact (./reads.ts): a read that fails fails the step, an undercount is never frozen.
// The tag is the module's own (`fleet`), so the notices reach an org only while Fleet is on.

import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { countExactly, readExactly, chunksOf } from '../reads.js';
import { carryFromStatus } from '../../../fleet/condition.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';

export const FLEET_NOTICE_MODULE = 'fleet';
const CARRIED_STATUSES = ['Damaged', 'Lent', 'Stored', 'Active'] as const;
const GROUP_CAP = 5000;
const PLACEMENT_CAP = 50_000;

/** The member's notice, when the org has a member's hull. No count: the org's figure is not the reader's own ships. */
export function sharedAsVisibleNotice(memberHulls: number): ReleaseNoticeDraft | null {
    if (memberHulls <= 0) return null;
    return {
        module: FLEET_NOTICE_MODULE,
        key: 'shared_as_visible',
        priority: 40,
        audiencePermission: 'fleet:manage_own',
        title: 'Your ships are shared as Visible, as before',
        body: 'Every registered ship arrived Visible, as before. You can now pledge a ship for operations, offer one for loan, or keep one private.',
        link: '?view=fleet&page=hangar',
        linkLabel: 'Open your hangar →',
    };
}

export interface RegisterCounts { lent: number; damaged: number; sold: number; emptyGroups: number }

const hulls = (n: number): string => (n === 1 ? '1 ship' : `${n} ships`);

/** Fleet staff's notice: a line per count above zero; none at all when every count is zero. */
export function registerChangedNotice(c: RegisterCounts): ReleaseNoticeDraft | null {
    const lines: string[] = [];
    const lent = `${hulls(c.lent)} marked Lent stayed Lent`;
    const damagedRead = `marked Damaged now ${c.damaged === 1 ? 'reads' : 'read'} Needs work`;
    if (c.lent > 0 && c.damaged > 0) lines.push(`${lent}, and ${c.damaged} ${damagedRead}.`);
    else if (c.lent > 0) lines.push(`${lent}.`);
    else if (c.damaged > 0) lines.push(`${hulls(c.damaged)} ${damagedRead}.`);
    if (c.sold > 0) lines.push(`${c.sold === 1 ? '1 sold ship' : `${c.sold} sold ships`} left the strength count and kept ${c.sold === 1 ? 'its' : 'their'} history.`);
    if (c.emptyGroups > 0) lines.push(`${c.emptyGroups === 1 ? '1 fleet group holds' : `${c.emptyGroups} fleet groups hold`} no ships.`);
    if (lines.length === 0) return null;
    lines.push('Berths and cover started as not recorded.');
    return {
        module: FLEET_NOTICE_MODULE,
        key: 'register_changed',
        priority: 41,
        audiencePermission: 'fleet:manage',
        title: 'The fleet register changed',
        body: lines.join(' '),
        link: '?view=fleet&page=overview',
        linkLabel: 'Open the overview →',
    };
}

const statusCount = (db: UpliftDb, orgId: string, status: string, onlyUncarried: boolean) => countExactly(`the org's ${status} hulls`, () => {
    const q = db.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', orgId).eq('status', status).is('archived_at', null);
    return onlyUncarried ? q.is('condition', null) : q;
});

async function planCarry(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('fleet.condition_carry plan: organizationId is required');
    let carried = 0;
    for (const status of CARRIED_STATUSES) carried += await statusCount(ctx.db, ctx.org.id, status, true);
    return {
        notices: [], carried,
        defaulted: [{ what: 'condition and markers from the v15 status; Sold stays a status and reads archived', rule: 'D-438' }],
        unmatched: { count: 0, ids: [] },
    };
}

async function applyCarry(ctx: UpliftWriteCtx, planned: StepOutcome): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('fleet.condition_carry apply: organizationId is required');
    // Nothing left to carry (a re-run, or an org with no hull): no write at all.
    if (planned.carried === 0) return planned;
    let carried = 0;
    for (const status of CARRIED_STATUSES) {
        const facts = carryFromStatus(status);
        if (!facts) continue;
        // Only rows still uncarried (condition IS NULL): a re-run, or a hull edited since, is never overwritten.
        const { data, error } = await ctx.write.from('user_ships')
            .update({ condition: facts.condition, lent_out: facts.lentOut, in_storage: facts.inStorage })
            .eq('organization_id', ctx.org.id).eq('status', status).is('condition', null).is('archived_at', null)
            .select('id');
        if (error) throw new Error(`could not carry the org's ${status} hulls`);
        carried += Array.isArray(data) ? data.length : 0;
    }
    return {
        notices: [], carried,
        defaulted: [{ what: 'condition and markers from the v15 status; Sold stays a status and reads archived', rule: 'D-438' }],
        unmatched: { count: 0, ids: [] },
    };
}

async function planShared(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('fleet.shared_as_visible plan: organizationId is required');
    const orgId = ctx.org.id;
    const n = await countExactly("the org's members' hulls", () => ctx.db.from('user_ships')
        .select('id', { count: 'exact', head: true }).eq('organization_id', orgId).eq('org_owned', false).is('archived_at', null).neq('status', 'Sold'));
    const notice = sharedAsVisibleNotice(n);
    return {
        notices: notice ? [notice] : [], carried: 0,
        defaulted: [{ what: 'every hull arrived Visible (no org default claim level)', rule: 'D-438' }],
        unmatched: { count: 0, ids: [] },
    };
}

async function planRegister(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('fleet.register_changed plan: organizationId is required');
    const orgId = ctx.org.id;
    const [lent, damaged, sold, groups] = await Promise.all([
        statusCount(ctx.db, orgId, 'Lent', false),
        statusCount(ctx.db, orgId, 'Damaged', false),
        countExactly("the org's sold hulls", () => ctx.db.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', orgId).eq('status', 'Sold')),
        readExactly<{ id: number }>("the org's fleet groups", GROUP_CAP,
            () => ctx.db.from('fleet_groups').select('id', { count: 'exact', head: true }).eq('organization_id', orgId),
            (from, to) => ctx.db.from('fleet_groups').select('id').eq('organization_id', orgId).order('id', { ascending: true }).range(from, to)),
    ]);
    // Groups with no placement: the groups none of the placements name. Exact: the placements are read for the org's
    // own group ids, group id only.
    const placed = new Set<number>();
    for (const chunk of chunksOf(groups.map((g) => g.id))) {
        const rows = await readExactly<{ fleet_group_id: number }>("the org's fleet group placements", PLACEMENT_CAP,
            () => ctx.db.from('fleet_group_ships').select('id', { count: 'exact', head: true }).in('fleet_group_id', chunk),
            (from, to) => ctx.db.from('fleet_group_ships').select('id, fleet_group_id').in('fleet_group_id', chunk).order('id', { ascending: true }).range(from, to));
        for (const r of rows) placed.add(r.fleet_group_id);
    }
    const emptyGroups = groups.filter((g) => !placed.has(g.id)).length;
    const notice = registerChangedNotice({ lent, damaged, sold, emptyGroups });
    return { notices: notice ? [notice] : [], carried: 0, defaulted: [{ what: 'berths and cover start as not recorded', rule: 'D-426' }], unmatched: { count: 0, ids: [] } };
}

export const conditionCarryStep: UpliftStep = Object.freeze({
    id: 'fleet.condition_carry',
    release: '16.0',
    module: FLEET_NOTICE_MODULE,
    rule: 'D-438',
    owedSources: Object.freeze([]),
    plan: planCarry,
    apply: applyCarry,
});

export const sharedAsVisibleStep: UpliftStep = Object.freeze({
    id: 'fleet.shared_as_visible',
    release: '16.0',
    module: FLEET_NOTICE_MODULE,
    rule: 'D-438',
    owedSources: Object.freeze([]),
    plan: planShared,
});

export const registerChangedStep: UpliftStep = Object.freeze({
    id: 'fleet.register_changed',
    release: '16.0',
    module: FLEET_NOTICE_MODULE,
    rule: 'D-440',
    owedSources: Object.freeze([]),
    plan: planRegister,
});
