// The People Ops case world (./peopleOpsCaseWorld; govClockDb's row store, the REAL query chain read off the rows) plus
// the tracker's tables; the SQL body itself); the Finances and Government switches; and the two sites the tracker REUSES,
// which have their own tests; the rank writer (updateUser) and the unseat (removePositionHolder). Each test file wires.
//
//   vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
//   vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
//   vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
//   vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
//   vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
//   vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
//   vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));

import { randomUUID } from 'node:crypto';
import { W, ORG, OTHER_ORG, U, CASE, HELD, resetWorld, mockCommon as caseMockCommon } from './peopleOpsCaseWorld';
import type { Row } from './govClockDb';
import { RenderableDenial } from '../../lib/errors';

export { W, ORG, OTHER_ORG, U, CASE, HELD };
export const ACCOUNT = { live: 501, archived: 503, foreign: 502 } as const;
export const RANK = { private: 601, corporal: 602, foreign: 699 } as const;
export const OFFICE = { titleOnly: 701, withPower: 702 } as const;
export const SEAT = { titleOnly: 801, withPower: 802, foreign: 803, other: 804 } as const;
export const ISSUANCE = { subjects: 901, others: 902 } as const;
export const LISTING = { subjects: 'lst-1', others: 'lst-2', org: 'lst-3' } as const;
export const JUDGMENT = '00000000-0000-4000-8000-0000000000aa';

export const S = {
    govOn: true,
    /** The rank writer's calls (updateUser), and the unseats (removePositionHolder). */
    rankWrites: [] as Array<{ userId: number; updates: Record<string, unknown>; actorId: unknown; opts?: unknown }>,
    unseats: [] as Array<{ holderId: number; reason: string; actor: unknown }>,
    /** The office gains a power between the tracker's read and the unseat's own (its ceiling refuses). */
    unseatRefusesApex: false,
};

const office = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, max_holders: 1, fill_method: 'Appointed', can_vote_legislation: false, can_propose_legislation: false,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, permissions_granted: [], ...over,
});
const seat = (id: number, positionId: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, ended_at: null, end_reason: null, term_ends_at: null, ...over,
});

/** A fresh world: the case world, the tracker's tables, a live account, two ranks, two offices and their seats. */
export function resetSanctionsWorld(): void {
    resetWorld();
    S.govOn = true;
    S.rankWrites = [];
    S.unseats = [];
    S.unseatRefusesApex = false;
    const t = W.db.tables;
    t.organizations = [
        { id: ORG, features: { finances: { enabled: true } } },
        { id: OTHER_ORG, features: { finances: { enabled: true } } },
    ];
    t.treasury_accounts = [
        { id: ACCOUNT.live, organization_id: ORG, is_active: true },
        { id: ACCOUNT.archived, organization_id: ORG, is_active: false },
        { id: ACCOUNT.foreign, organization_id: OTHER_ORG, is_active: true },
    ];
    t.ranks = [
        { id: RANK.private, organization_id: ORG, name: 'Private' },
        { id: RANK.corporal, organization_id: ORG, name: 'Corporal' },
        { id: RANK.foreign, organization_id: OTHER_ORG, name: 'Elsewhere' },
    ];
    t.units = [...(t.units ?? [])];
    t.government_positions = [office(OFFICE.titleOnly), office(OFFICE.withPower, { can_issue_orders: true })];
    t.government_position_holders = [
        seat(SEAT.titleOnly, OFFICE.titleOnly, U.subject),
        seat(SEAT.withPower, OFFICE.withPower, U.subject),
        seat(SEAT.other, OFFICE.titleOnly, U.other),
        { ...seat(SEAT.foreign, OFFICE.titleOnly, U.foreign), organization_id: OTHER_ORG },
    ];
    t.sanction_actions = [];
    t.member_suspensions = [];
    t.conduct_records = [];
    t.treasury_ledger_entries = [];
    t.member_record_events = [];
    t.roles = [];
    t.quartermaster_issuances = [
        { id: ISSUANCE.subjects, organization_id: ORG, issued_to_user_id: U.subject, status: 'requested' },
        { id: ISSUANCE.others, organization_id: ORG, issued_to_user_id: U.other, status: 'requested' },
    ];
    t.marketplace_listings = [
        { id: LISTING.subjects, organization_id: ORG, seller_id: U.subject, status: 'closed' },
        { id: LISTING.others, organization_id: ORG, seller_id: U.other, status: 'closed' },
        // An org listing has no seller (036 by_org); its gate reads the acting member.
        { id: LISTING.org, organization_id: ORG, seller_id: null, by_org: true, status: 'closed' },
    ];
    const caseRpc = W.db.rpc;
    W.db.rpc = async (fn: string, args: Row) => (fn === 'hr_record_finding' ? hrRecordFinding(args) : caseRpc(fn, args));
}


const COURT_ONLY = ['order_revoke', 'election_void', 'reseat', 'ban_review', 'rank_restore', 'fine_refund'];
const HR_KINDS = ['conduct', 'fine', 'suspension', 'seat_removal', 'rank_demotion', 'unit_transfer', 'org_removal'];
const raise = (code: string, message: string) => ({ data: null, error: { code, message } });

async function hrRecordFinding(a: Row): Promise<{ data: unknown; error: { code: string; message: string } | null }> {
    const t = W.db.tables;
    const outcome = a.p_outcome as string;
    const reason = typeof a.p_reason === 'string' ? a.p_reason.trim() : '';
    const items = (a.p_sanctions ?? []) as Row[];
    if (!['upheld', 'not_upheld', 'upheld_no_sanction'].includes(outcome)) return raise('22023', 'not_a_finding');
    if (reason.length < 1 || reason.length > 500) return raise('22023', 'reason_required');
    if (!Array.isArray(items)) return raise('22023', 'invalid_sanctions');
    if (outcome !== 'upheld' && items.length > 0) return raise('P0001', 'sanctions_need_upheld');
    const c = t.hr_applications.find((r) => r.organization_id === a.p_org && r.id === a.p_case);
    if (!c) return raise('P0001', 'case_not_found');
    if (c.kind !== 'conduct') return raise('P0001', 'not_a_conduct_case');
    if (c.outcome !== null || c.ladder_stage !== a.p_base_stage || c.ladder_stage === 'with_court') return raise('P0001', 'stale_stage');
    const subject = c.subject_user_id as number | null;
    if (subject === null) return raise('P0001', 'no_subject');
    if (!t.users.some((u) => u.id === a.p_decided_by && u.organization_id === a.p_org)) return raise('P0001', 'not_in_org');
    let type = 'Observation';
    const keys = new Set<string>();
    for (const i of items) {
        const key = i.key as string;
        const kind = i.kind as string;
        const params = (i.params ?? {}) as Row;
        if (!/^[a-z0-9][a-z0-9_:.-]{0,63}$/.test(key) || keys.has(key)) return raise('22023', 'invalid_sanctions');
        keys.add(key);
        if (COURT_ONLY.includes(kind)) return raise('P0001', 'court_only');
        if (!HR_KINDS.includes(kind) || !['does', 'owes'].includes(i.mode as string)) return raise('22023', 'invalid_sanctions');
        if (kind === 'org_removal' && i.mode !== 'owes') return raise('P0001', 'org_removal_owed');
        if (kind === 'conduct') {
            if (!['Observation', 'Counseling', 'Warning', 'Infraction'].includes(params.type as string)) return raise('22023', 'invalid_sanctions');
            type = params.type as string;
        }
        if (kind === 'suspension' && !['kit', 'marketplace_listing'].includes(params.privilege as string)) return raise('22023', 'invalid_sanctions');
        if (kind === 'seat_removal') {
            const holder = Number(params.holder_id);
            if (!t.government_position_holders.some((h) => h.organization_id === a.p_org && h.id === holder && h.user_id === subject)) return raise('P0001', 'not_in_org');
        }
    }
    // The writes, after every check (one transaction).
    const now = new Date().toISOString();
    Object.assign(c, {
        outcome, outcome_reason: reason, outcome_shown: (a.p_shown as string) || null, decided_by: a.p_decided_by, decided_at: now, ladder_stage: 'finding',
    });
    let conductId: number | null = null;
    if (outcome === 'upheld' || outcome === 'upheld_no_sanction') {
        conductId = 70_000 + t.conduct_records.length;
        t.conduct_records.push({ id: conductId, organization_id: a.p_org, user_id: subject, type, reason, entered_by_id: a.p_decided_by, case_id: c.id, judgment_id: null, withdrawn_at: null, created_at: now });
    }
    const suspensionIds: string[] = [];
    const sanctionIds: string[] = [];
    for (const i of items) {
        const kind = i.kind as string;
        const params = (i.params ?? {}) as Row;
        let state = i.mode === 'owes' ? 'owed' : 'due';
        let suspensionId: string | null = null;
        if (kind === 'conduct') state = 'done';
        if (kind === 'suspension') {
            suspensionId = randomUUID();
            t.member_suspensions.push({
                id: suspensionId, organization_id: a.p_org, user_id: subject, privilege: params.privilege, starts_at: now, ends_at: params.ends_at,
                source: 'hr_case', source_id: c.id, created_by: a.p_decided_by, created_at: now, lifted_at: null,
            });
            suspensionIds.push(suspensionId);
            state = 'done';
        }
        const id = randomUUID();
        t.sanction_actions.push({
            id, organization_id: a.p_org, target_user_id: subject, source: 'hr_case', hr_case_id: c.id, judgment_id: null, item_key: i.key, kind,
            mode: i.mode, state, holder_id: kind === 'seat_removal' ? Number(params.holder_id) : null, params, conduct_id: kind === 'conduct' ? conductId : null,
            suspension_id: suspensionId, ledger_entry_id: null, notified_at: null, created_by: a.p_decided_by, created_at: now, updated_at: now,
        });
        sanctionIds.push(id);
    }
    t.hr_application_logs.push({ id: `log-${randomUUID()}`, organization_id: a.p_org, application_id: c.id, user_id: a.p_decided_by, action_type: 'finding', message: 'Finding recorded.', entry_kind: 'decision', internal: true, created_at: now });
    return { data: { conductId, suspensionIds, sanctionIds }, error: null };
}

// ── The mocks ───────────────────────────────────────────────────────────────────

/** Tables whose ids are uuids (the store's own ids are numbers). */
const UUID_TABLES = new Set(['sanction_actions', 'member_suspensions', 'treasury_ledger_entries']);
const withId = (r: Row): Row => (r.id === undefined ? { id: randomUUID(), ...r } : r);

export function mockCommon(actual: Record<string, unknown>) {
    const base = caseMockCommon(actual) as { supabase: { rpc: unknown } } & Record<string, unknown>;
    return {
        ...base,
        supabase: {
            from: (t: string) => {
                const q = W.db.client.from(t) as { insert: (r: Row | Row[]) => unknown };
                if (UUID_TABLES.has(t)) {
                    const insert = q.insert;
                    q.insert = (r: Row | Row[]) => insert(Array.isArray(r) ? r.map(withId) : withId(r));
                }
                return q;
            },
            rpc: base.supabase.rpc,
        },
        isGovernmentEnabled: async () => S.govOn,
    };
}

export function mockUsers(actual: Record<string, unknown>) {
    return {
        ...actual,
        updateUser: async (userId: number, updates: Record<string, unknown>, organizationId: string, actor?: { id?: number }, opts?: unknown) => {
            S.rankWrites.push({ userId, updates, actorId: actor?.id, opts });
            const u = W.db.tables.users.find((r) => r.id === userId && r.organization_id === organizationId);
            if (u && updates.rankId !== undefined) u.rank_id = updates.rankId;
        },
    };
}

export function mockStructure(actual: Record<string, unknown>) {
    return {
        ...actual,
        removePositionHolder: async (holderId: number, reason: string, organizationId: string, actor?: unknown) => {
            if (S.unseatRefusesApex) {
                throw new RenderableDenial('Only gov:admin unseats an office that carries power.', { auditEvent: 'authz.apex_office.denied', clientCode: 'APEX_OFFICE', httpStatus: 403 });
            }
            S.unseats.push({ holderId, reason, actor });
            const h = W.db.tables.government_position_holders.find((r) => r.id === holderId && r.organization_id === organizationId && r.ended_at === null);
            if (h) Object.assign(h, { ended_at: new Date().toISOString(), end_reason: reason });
        },
    };
}

// ── Helpers ─────────────────────────────────────────────────────────────────────

export const tracker = (where: Row = {}): Row[] =>
    W.db.tables.sanction_actions.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
export const owedNotices = () => W.notices.filter((n) => n.type === 'sanction_action_owed');
/** The caseworker deciding with the manager rung (sanctions) and, unless told otherwise, the rank permission. */
export const manager = (extra: string[] = ['admin:user:update']) => ({ userId: U.owner, permissions: ['hr:manager', ...extra] });
export const upheld = (sanctions: unknown[] = [], over: Row = {}) => ({
    outcome: 'upheld', reason: 'Struck a member during the muster.', baseStage: 'reported', sanctions, ...over,
});
