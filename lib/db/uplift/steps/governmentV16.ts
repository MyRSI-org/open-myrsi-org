// What v16 did to the org's government.
//
// Registered BEFORE `roles` (registry.ts; tests/upliftGovernmentV16.test.ts pins the order), so the roles step's office
// census reads offices as this step leaves them. In a DRY RUN nothing is cleared, so that census reads them as v15 left
// them: the report says so (`defaulted`).
//
//   plan()   (both modes) counts, never names:
//     - offices whose `permissions_granted` was auto-derived: a non-empty list that is a subset of
//       {gov:elected_official, gov:manage} (what v15's templates and console wrote) → `carried`; any other
//       list is KEPT and counted (`unmatched`, ids only, for the operator).
//     - overfilled offices (more live seats than seats) and members holding two live seats in one legislative chamber.
//       Nothing is changed: 022's triggers refuse a later edit of such a seat, and the notice says a new appointment waits;
//     - the offices whose seat flags now act (propose, vote, veto, call, issue) and the members seated in them.
//     - the elections under way for a seat that carries power but is not Elected: 022's certify refuses them
//       (NOT_ELECTABLE), so each must be voided with a reason.
//   apply()  (--apply only) clears the auto-derived lists to `{}`, guarded so a list that changed since the read is left
//            alone (`containedBy` the auto set, in this org, by id).
//
// RELEASE NOTICES (tag `government`, module reach: dropped while the module is off; past tense; counts and a link, never
// names):
//   gov_notices_tiered       gov:view    every org that had an office: Government stopped telling the whole org about
//                                        every step (an org that never had one never had those notices).
//   gov_seat_authority       gov:admin   where the org has a live office: N offices had those powers, held by M members (and
//                                        the elections that had to be voided, when there were any).
//   gov_auto_grants_cleared  gov:admin   N > 0: the automatic entries cleared; offices granted nothing until someone
//                                        attached powers.
//   gov_overfilled           gov:admin   N > 0 (or a double chamber seat): nothing changed; a new appointment waits.
// No step here owes work (`owedSources: []`), so the registry's tripwire stays quiet. It reads no presence (the handle
// refuses it).

import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { isNeverOfficeGrantable } from '../../../officeGrants.js';
import { isRetiredPermission } from '../../../retiredPermissions.js';
import { chunksOf, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UNMATCHED_IDS_CAP, UpliftStepError } from '../types.js';

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS: the Government module, `module` reach). */
export const GOVERNMENT_NOTICE_MODULE = 'government';
/** The auto-derived entries v15 wrote, and only those. */
export const AUTO_DERIVED_GRANTS: readonly string[] = Object.freeze(['gov:elected_official', 'gov:manage']);
export const GOVERNMENT_V16_RULE = 'D-668';

export const TIERED_KEY = 'gov_notices_tiered';
export const SEAT_AUTHORITY_KEY = 'gov_seat_authority';
export const GRANTS_CLEARED_KEY = 'gov_auto_grants_cleared';
export const OVERFILLED_KEY = 'gov_overfilled';

/** A view key: the Government module (its Overview). */
export const GOVERNMENT_LINK = 'government';
export const GOVERNMENT_LINK_LABEL = 'Have a look →';

const OFFICE_CAP = 5000;
const BRANCH_CAP = 1000;
const SEAT_CAP = 20000;
const ELECTION_CAP = 5000;
/** Statuses an election is "under way" in (not yet certified, voided, cancelled or concluded). */
const UNDER_WAY = ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted'];

interface OfficeRow {
    id: number;
    branch_id: number | null;
    fill_method: string | null;
    max_holders: number | null;
    archived_at: string | null;
    permissions_granted: string[] | null;
    can_propose_legislation: boolean | null;
    can_vote_legislation: boolean | null;
    can_veto_legislation: boolean | null;
    can_call_elections: boolean | null;
    can_issue_orders: boolean | null;
}

/** A list v15 derived: non-empty, and every name one of the auto set. */
export function isAutoDerived(list: unknown): boolean {
    return Array.isArray(list) && list.length > 0 && list.every((n) => typeof n === 'string' && AUTO_DERIVED_GRANTS.includes(n));
}

const hasFlag = (o: OfficeRow): boolean => o.can_propose_legislation === true || o.can_vote_legislation === true
    || o.can_veto_legislation === true || o.can_call_elections === true || o.can_issue_orders === true;

/** 022's apex rule, pure (lib/db/government/internal.ts isApexPosition): a flag, or a name an office could grant. */
const carriesPower = (o: OfficeRow, grants: readonly string[]): boolean => hasFlag(o)
    || grants.some((n) => typeof n === 'string' && !isNeverOfficeGrantable(n) && !isRetiredPermission(n));

export interface GovernmentCensus {
    /** Any office at all, live or abolished: the org used Government before v16 (its notices went somewhere). */
    anyOffice: boolean;
    liveOffices: number;
    /** Offices whose list is auto-derived (cleared on apply). */
    autoDerivedIds: number[];
    /** Offices whose list names anything else (kept). */
    keptIds: number[];
    overfilledOffices: number;
    doubleChamberMembers: number;
    flaggedOffices: number;
    seatedInFlagged: number;
    unelectableElections: number;
}

/**
 * The org's government as v16 finds it. Org-scoped: throws without an org. Every read exact (../reads.ts): a cap or rows
 * changing mid-read fail the step, so nothing partial is frozen. A seat counts while it is open and inside its recorded
 * term, and only for a member who has not left (government.vacate_departed ends those later in the run).
 */
export async function governmentCensus(db: UpliftDb, organizationId: string, nowIso: string = new Date().toISOString()): Promise<GovernmentCensus> {
    if (!organizationId) throw new Error('governmentCensus: organizationId is required');
    const offices = await readExactly<OfficeRow>("the org's offices", OFFICE_CAP,
        () => db.from('government_positions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('government_positions')
            .select('id, branch_id, fill_method, max_holders, archived_at, permissions_granted, can_propose_legislation, can_vote_legislation, can_veto_legislation, can_call_elections, can_issue_orders')
            .eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    const census: GovernmentCensus = {
        anyOffice: false, liveOffices: 0, autoDerivedIds: [], keptIds: [], overfilledOffices: 0, doubleChamberMembers: 0,
        flaggedOffices: 0, seatedInFlagged: 0, unelectableElections: 0,
    };
    if (offices.length === 0) return census;
    census.anyOffice = true;
    for (const o of offices) {
        const list = Array.isArray(o.permissions_granted) ? o.permissions_granted : [];
        if (isAutoDerived(list)) census.autoDerivedIds.push(o.id);
        else if (list.length > 0) census.keptIds.push(o.id);
    }
    const live = offices.filter((o) => o.archived_at == null);
    census.liveOffices = live.length;
    census.flaggedOffices = live.filter(hasFlag).length;

    const seats = await readExactly<{ id: number; position_id: number; user_id: number; term_ends_at: string | null }>("the org's open seats", SEAT_CAP,
        () => db.from('government_position_holders').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('ended_at', null),
        (from, to) => db.from('government_position_holders').select('id, position_id, user_id, term_ends_at')
            .eq('organization_id', organizationId).is('ended_at', null).order('id', { ascending: true }).range(from, to));
    const nowMs = Date.parse(nowIso);
    const open = seats.filter((s) => s.term_ends_at === null || Date.parse(s.term_ends_at) > nowMs);
    const holderIds = [...new Set(open.map((s) => s.user_id))].sort((a, b) => a - b);
    const present = new Set<number>();
    for (const ids of chunksOf(holderIds)) {
        const members = await readExactly<{ id: number; deleted_at: string | null }>('the office holders', ids.length,
            () => db.from('users').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('id', ids),
            (from, to) => db.from('users').select('id, deleted_at').eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).range(from, to));
        for (const m of members) if (m.deleted_at === null || m.deleted_at === undefined) present.add(m.id);
    }
    const liveById = new Map(live.map((o) => [o.id, o]));
    const liveSeats = open.filter((s) => present.has(s.user_id) && liveById.has(s.position_id));

    // Overfilled: more live seats than the office has.
    const seatsPer = new Map<number, number>();
    for (const s of liveSeats) seatsPer.set(s.position_id, (seatsPer.get(s.position_id) ?? 0) + 1);
    for (const [positionId, n] of seatsPer) {
        const max = liveById.get(positionId)?.max_holders;
        if (typeof max === 'number' && n > max) census.overfilledOffices += 1;
    }

    // Two live seats in one legislative chamber (022's one_seat_per_chamber, which a later edit of either is refused by).
    const branchIds = [...new Set(live.map((o) => o.branch_id).filter((b): b is number => typeof b === 'number'))].sort((a, b) => a - b);
    const legislative = new Set<number>();
    for (const ids of chunksOf(branchIds)) {
        const branches = await readExactly<{ id: number; branch_type: string | null }>("the org's branches", BRANCH_CAP,
            () => db.from('government_branches').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('id', ids),
            (from, to) => db.from('government_branches').select('id, branch_type').eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).range(from, to));
        for (const b of branches) if (b.branch_type === 'Legislative') legislative.add(b.id);
    }
    const perChamber = new Map<string, number>();
    for (const s of liveSeats) {
        const branch = liveById.get(s.position_id)?.branch_id;
        if (typeof branch !== 'number' || !legislative.has(branch)) continue;
        const key = `${branch}:${s.user_id}`;
        perChamber.set(key, (perChamber.get(key) ?? 0) + 1);
    }
    census.doubleChamberMembers = new Set([...perChamber].filter(([, n]) => n > 1).map(([k]) => k.split(':')[1])).size;

    // The members seated in an office whose flags now act.
    census.seatedInFlagged = new Set(liveSeats.filter((s) => hasFlag(liveById.get(s.position_id) as OfficeRow)).map((s) => s.user_id)).size;

    // Elections under way for a seat with power that is not Elected (022 refuses to seat them: NOT_ELECTABLE).
    const unelectable = offices.filter((o) => o.fill_method !== 'Elected' && carriesPower(o, Array.isArray(o.permissions_granted) ? o.permissions_granted : []));
    for (const ids of chunksOf(unelectable.map((o) => o.id))) {
        const rows = await readExactly<{ id: number }>('the elections under way', ELECTION_CAP,
            () => db.from('government_elections').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('position_id', ids).in('status', UNDER_WAY),
            (from, to) => db.from('government_elections').select('id')
                .eq('organization_id', organizationId).in('position_id', ids).in('status', UNDER_WAY)
                .order('id', { ascending: true }).range(from, to));
        census.unelectableElections += rows.length;
    }
    return census;
}

const n = (count: number, one: string, many: string): string => (count === 1 ? `1 ${one}` : `${count} ${many}`);

export const TIERED_TITLE = 'Government tells you less, and only what is yours';
export const TIERED_BODY = 'When v16 arrived, Government stopped notifying the whole org about every step. **Votes you can cast, certified results and orders that apply to you still reach you.**';

export const SEAT_AUTHORITY_TITLE = 'Seats carry their powers';
export function seatAuthorityBody(c: Pick<GovernmentCensus, 'flaggedOffices' | 'seatedInFlagged' | 'unelectableElections'>): string {
    // Nobody held them: the offices are counted alone (never "held by 0 members").
    const had = c.flaggedOffices === 0
        ? 'No office had those powers'
        : c.seatedInFlagged === 0
            ? `${n(c.flaggedOffices, 'office', 'offices')} had those powers`
            : `${n(c.flaggedOffices, 'office', 'offices')} had those powers, held by ${n(c.seatedInFlagged, 'member', 'members')}`;
    // What such an election needed is what the app offers: cancelled before the count, voided once counted, or its office
    // made elected (a void takes a Counted election only).
    const voided = c.unelectableElections === 0 ? ''
        : c.unelectableElections === 1
            ? ' 1 election under way could no longer seat anyone: its office carries power and is not elected, so it needed cancelling or voiding, or its office made elected.'
            : ` ${c.unelectableElections} elections under way could no longer seat anyone: their offices carry power and are not elected, so each needed cancelling or voiding, or its office made elected.`;
    return `When v16 arrived, the power to bring bills, hold votes, issue orders and call elections moved to the seats. ${had}.${voided}`;
}

export const GRANTS_CLEARED_TITLE = 'Automatic office permissions were cleared';
export const grantsClearedBody = (count: number): string =>
    `When v16 arrived, ${n(count, 'office', 'offices')} had ${count === 1 ? 'its' : 'their'} automatic permission entries cleared. **Offices granted nothing until someone attached powers.**`;

export const OVERFILLED_TITLE = 'Some offices held more members than seats';
export function overfilledBody(c: Pick<GovernmentCensus, 'overfilledOffices' | 'doubleChamberMembers'>): string {
    const parts: string[] = [];
    if (c.overfilledOffices > 0) parts.push(`${n(c.overfilledOffices, 'office', 'offices')} held more members than seats`);
    if (c.doubleChamberMembers > 0) parts.push(`${n(c.doubleChamberMembers, 'member', 'members')} held two seats in one chamber`);
    return `When v16 arrived, ${parts.join(', and ')}. **Nothing was changed.** A new appointment there waits for a free seat.`;
}

/** The step's notices for a census (pure, so the tests read the words the run writes). */
export function governmentV16Notices(c: GovernmentCensus): ReleaseNoticeDraft[] {
    // An org that never had an office never had a Government notice to stop: nothing to say (a row frozen now would
    // describe a change it never saw, the day it switches Government on).
    if (!c.anyOffice) return [];
    const out: ReleaseNoticeDraft[] = [{
        module: GOVERNMENT_NOTICE_MODULE, key: TIERED_KEY, priority: 33, audiencePermission: 'gov:view',
        title: TIERED_TITLE, body: TIERED_BODY, link: GOVERNMENT_LINK, linkLabel: GOVERNMENT_LINK_LABEL,
    }];
    if (c.liveOffices > 0) {
        out.push({
            module: GOVERNMENT_NOTICE_MODULE, key: SEAT_AUTHORITY_KEY, priority: 20, audiencePermission: 'gov:admin',
            title: SEAT_AUTHORITY_TITLE, body: seatAuthorityBody(c), link: GOVERNMENT_LINK, linkLabel: GOVERNMENT_LINK_LABEL,
        });
    }
    if (c.autoDerivedIds.length > 0) {
        out.push({
            module: GOVERNMENT_NOTICE_MODULE, key: GRANTS_CLEARED_KEY, priority: 21, audiencePermission: 'gov:admin',
            title: GRANTS_CLEARED_TITLE, body: grantsClearedBody(c.autoDerivedIds.length), link: GOVERNMENT_LINK, linkLabel: GOVERNMENT_LINK_LABEL,
        });
    }
    if (c.overfilledOffices > 0 || c.doubleChamberMembers > 0) {
        out.push({
            module: GOVERNMENT_NOTICE_MODULE, key: OVERFILLED_KEY, priority: 22, audiencePermission: 'gov:admin',
            title: OVERFILLED_TITLE, body: overfilledBody(c), link: GOVERNMENT_LINK, linkLabel: GOVERNMENT_LINK_LABEL,
        });
    }
    return out;
}

function outcomeOf(c: GovernmentCensus, mode: 'plan' | 'apply', cleared: number): StepOutcome {
    const defaulted: StepOutcome['defaulted'] = [];
    if (c.autoDerivedIds.length > 0) {
        defaulted.push({ what: `the automatic office permission entries (gov:elected_official, gov:manage) are cleared to none: ${n(c.autoDerivedIds.length, 'office', 'offices')}`, rule: GOVERNMENT_V16_RULE });
    }
    if (mode === 'plan') {
        defaulted.push({ what: 'in a dry run nothing is cleared, so the roles step\'s office census reads the offices before this step', rule: GOVERNMENT_V16_RULE });
    }
    if (c.overfilledOffices > 0 || c.doubleChamberMembers > 0) {
        defaulted.push({ what: `overfilled offices (${c.overfilledOffices}) and double chamber seats (${c.doubleChamberMembers}) are left as they are`, rule: GOVERNMENT_V16_RULE });
    }
    if (c.unelectableElections > 0) {
        defaulted.push({ what: `elections under way for a seat with power that is not elected cannot be certified (${c.unelectableElections}); each needs cancelling or voiding, or its office made elected`, rule: 'D-649' });
    }
    return {
        notices: governmentV16Notices(c),
        carried: mode === 'apply' ? cleared : c.autoDerivedIds.length,
        defaulted,
        // Offices whose list names anything else are kept, by id (for the operator; the list is never cleared).
        unmatched: { count: c.keptIds.length, ids: c.keptIds.slice(0, UNMATCHED_IDS_CAP).map(String) },
    };
}

/**
 * Clear these offices' auto-derived lists to `{}` and return how many cleared NOW: only rows of this org, by id, whose
 * list is still a subset of the auto set (a list an administrator changed since the read is left as it is). Throws on a
 * failed write: the step fails and a re-run finishes the rest.
 */
export async function clearAutoDerived(write: UpliftDb, organizationId: string, positionIds: readonly number[]): Promise<number> {
    if (!organizationId) throw new Error('clearAutoDerived: organizationId is required');
    let cleared = 0;
    for (const ids of chunksOf(positionIds)) {
        const { data, error } = await write.from('government_positions')
            .update({ permissions_granted: [] })
            .eq('organization_id', organizationId)
            .in('id', ids)
            .containedBy('permissions_granted', [...AUTO_DERIVED_GRANTS])
            .select('id');
        if (error) throw new UpliftStepError('could not clear the automatic office permission entries', { cause: error });
        cleared += Array.isArray(data) ? data.length : 0;
    }
    return cleared;
}

async function planGovernmentV16(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('government.v16 plan: organizationId is required');
    return outcomeOf(await governmentCensus(ctx.db, ctx.org.id), 'plan', 0);
}

async function applyGovernmentV16(ctx: UpliftWriteCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('government.v16 apply: organizationId is required');
    const census = await governmentCensus(ctx.db, ctx.org.id);
    const cleared = await clearAutoDerived(ctx.write, ctx.org.id, census.autoDerivedIds);
    return outcomeOf(census, 'apply', cleared);
}

export const governmentV16Step: UpliftStep = Object.freeze({
    id: 'government.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: GOVERNMENT_NOTICE_MODULE,
    rule: GOVERNMENT_V16_RULE,
    owedSources: Object.freeze([]),
    plan: planGovernmentV16,
    apply: applyGovernmentV16,
});
