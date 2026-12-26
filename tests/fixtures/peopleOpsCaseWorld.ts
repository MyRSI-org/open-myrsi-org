// The row store is govClockDb's (the real query chain, read off the rows); notify, resolve, the audit, the broadcast,
// the permission holders and the away read are captured here. Each test file wires the mocks with.
//
//   vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
//   vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
//   vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
//   vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
//   vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

import { makeGovDb, type GovDb, type Row } from './govClockDb';
import { permissionSatisfied } from '../../lib/permissionImplications';

export const ORG = 'org-1';
export const OTHER_ORG = 'org-2';
export const ROLE = { client: 1, member: 2 } as const;
export const U = {
    owner: 10, worker: 11, subject: 20, complainant: 21, lead: 30, glass: 40, client: 50, departed: 51, other: 60, foreign: 99,
} as const;
export const UNIT = { wing: 100, squad: 101 } as const;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const CASE = {
    routine: uuid(1), restricted: uuid(2), sealed: uuid(3), external: uuid(4), court: uuid(5), closed: uuid(6), foreign: uuid(9),
} as const;
/** Content that must never leave in a refusal or a withheld row. */
export const SECRET = 'The allegation text nobody outside the case may read';

/** Who holds what (the ladder applies: hr:manager and hr:admin satisfy hr:recruiter). */
export const HELD: Record<number, string[]> = {
    [U.owner]: ['hr:recruiter'],
    [U.worker]: ['hr:recruiter'],
    [U.lead]: ['hr:recruiter', 'hr:case:override_recusal'],
    [U.glass]: ['hr:case:break_glass'],
    [U.complainant]: ['hr:recruiter', 'hr:case:override_recusal', 'hr:case:break_glass'],
    [U.subject]: ['hr:recruiter', 'hr:case:break_glass', 'hr:case:override_recusal'],
};
export const actor = (userId: number, permissions: string[] = HELD[userId] ?? []) => ({ userId, permissions });

export const LONG_AGO = '2026-01-01T00:00:00.000Z';
const iso = (ms: number) => new Date(ms).toISOString();

const member = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `Member ${id}`, display_name: null, role_id: ROLE.member, unit_id: null,
    departed_at: null, deleted_at: null, rsi_handle: `handle${id}`, ...over,
});

const conduct = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, kind: 'conduct', sensitivity: 'routine', assigned_recruiter_id: U.owner, subject_user_id: U.subject,
    linked_user_id: null, complainant_user_id: U.complainant, complainant_withheld: true, outcome: null, ladder_stage: 'reported',
    court_from_stage: null, ban_id: null, stage_due_at: iso(Date.now() + 7 * 86_400_000), notes: SECRET,
    applicant_name: 'Member 20', applicant_discord_id: '', rsi_handle: 'handle20', created_at: LONG_AGO, ...over,
});

export interface CaseWorld {
    db: GovDb;
    notices: Array<Record<string, unknown>>;
    resolves: Array<Record<string, unknown>>;
    audits: Array<Record<string, unknown>>;
    broadcasts: Array<{ org: unknown; event: string; payload: unknown }>;
    away: Set<number>;
}

export const W: CaseWorld = {
    db: makeGovDb(), notices: [], resolves: [], audits: [], broadcasts: [], away: new Set(),
};

/** A fresh world: the members, the two units (the lead heads the subject's squad), and the cases. */
export function resetWorld(): CaseWorld {
    W.db = makeGovDb({
        users: [
            member(U.owner), member(U.worker), member(U.subject, { unit_id: UNIT.squad }), member(U.complainant),
            member(U.lead, { unit_id: UNIT.wing }), member(U.glass), member(U.client, { role_id: ROLE.client }),
            member(U.departed, { departed_at: LONG_AGO }), member(U.other),
            { ...member(U.foreign), organization_id: OTHER_ORG },
        ],
        roles: [],
        units: [
            { id: UNIT.wing, organization_id: ORG, parent_unit_id: null, leader_id: null },
            { id: UNIT.squad, organization_id: ORG, parent_unit_id: UNIT.wing, leader_id: U.lead },
        ],
        hr_applications: [
            conduct(CASE.routine),
            conduct(CASE.restricted, { sensitivity: 'restricted', assigned_recruiter_id: null }),
            conduct(CASE.sealed, { sensitivity: 'sealed' }),
            conduct(CASE.external, {
                kind: 'application', ladder_stage: null, subject_user_id: null, linked_user_id: null, complainant_user_id: null,
                complainant_withheld: false, assigned_recruiter_id: null,
            }),
            conduct(CASE.court, { ladder_stage: 'with_court', court_from_stage: 'statement_taken' }),
            conduct(CASE.closed, { outcome: 'closed' }),
            { ...conduct(CASE.foreign), organization_id: OTHER_ORG },
        ],
        hr_application_logs: [
            {
                id: 'log-1', organization_id: ORG, application_id: CASE.routine, user_id: U.owner, action_type: 'opened',
                message: SECRET, entry_kind: 'statement', internal: false, statement_by_user_id: U.complainant,
                named_user_ids: null, link_source: null, link_id: null, edited_at: null, created_at: LONG_AGO,
            },
        ],
        hr_case_access: [],
        hr_case_glass: [],
        hr_case_overrides: [],
        hr_settings: [],
        organization_bans: [],
    });
    // created_at's DEFAULT now(), which the store does not model, stamped as the row is written so the insert's RETURNING
    // carries the value the store keeps. Stamped after the answer, a loaded machine's clock moved a millisecond between the two
    // and a session signed for the answer's value found no row (tests/maintenanceOwnerIdentity.test.ts, the owner's sign-in).
    const from = W.db.client.from;
    W.db.client.from = (table: string) => {
        const b = from(table) as { insert: (rows: Row | Row[]) => unknown };
        const insert = b.insert;
        b.insert = (rows: Row | Row[]) => {
            const at = new Date().toISOString();
            const stamp = (r: Row): Row => (r.created_at === undefined ? { ...r, created_at: at } : r);
            return insert(Array.isArray(rows) ? rows.map(stamp) : stamp(rows));
        };
        return b;
    };
    W.db.rpc = async (fn: string, args: Row) => {
        if (fn !== 'hr_raise_sensitivity') return { data: null, error: { code: '42883', message: `function ${fn} does not exist` } };
        const c = W.db.tables.hr_applications.find((r) => r.id === args.p_case && r.organization_id === args.p_org);
        if (!c) return { data: null, error: { code: 'P0001', message: 'case_not_found' } };
        c.sensitivity = args.p_tier;
        return { data: args.p_tier, error: null };
    };
    W.notices = [];
    W.resolves = [];
    W.audits = [];
    W.broadcasts = [];
    W.away = new Set();
    return W;
}
resetWorld();

/** Every write the store saw (insert / update / delete) plus every rpc, for "nothing was written" assertions. */
export const writesSoFar = () => W.db.writes().length;

// ── The mocks ───────────────────────────────────────────────────────────────────

export function mockCommon(actual: Record<string, unknown>) {
    return {
        ...actual,
        supabase: {
            from: (t: string) => W.db.client.from(t),
            rpc: (fn: string, args: Row) => {
                W.db.calls.push({ table: `rpc:${fn}`, verb: 'update', columns: null, head: false, preds: [], ors: [], patch: args, rows: [args], limit: null, range: null });
                return W.db.client.rpc(fn, args);
            },
        },
        broadcastToOrg: (org: unknown, event: string, payload: unknown) => { W.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
        getSystemRoles: async () => ({ client: { id: ROLE.client, name: 'Client' }, member: { id: ROLE.member, name: 'Member' } }),
    };
}

export function mockNotifications() {
    return {
        notify: async (input: Record<string, unknown>) => { W.notices.push(input); return { recipientIds: [], notificationIds: [] }; },
        resolveNotifications: async (input: Record<string, unknown>) => { W.resolves.push(input); return 1; },
    };
}

const liveMember = (id: number) => {
    const u = W.db.tables.users.find((r) => r.id === id && r.organization_id === ORG);
    return !!u && u.role_id !== ROLE.client && !u.departed_at && !u.deleted_at;
};

export function mockHolders() {
    return {
        usersHoldingPermission: async (_org: string, permission: string) => ({
            ids: Object.entries(HELD).filter(([id, held]) => liveMember(Number(id)) && permissionSatisfied(held, permission)).map(([id]) => Number(id)),
            saturated: false,
        }),
        userHoldsPermission: async (_org: string, userId: number, permission: string) =>
            liveMember(userId) && permissionSatisfied(HELD[userId] ?? [], permission),
    };
}

export function mockAbsences() {
    return { isAway: async (_org: string, userId: number) => W.away.has(userId) };
}

export function mockAudit(actual: Record<string, unknown>) {
    return { ...actual, securityAudit: (fields: Record<string, unknown>) => { W.audits.push(fields); } };
}

/** The rows of a table matching a plain object. */
export const rows = (table: string, where: Row = {}): Row[] =>
    (W.db.tables[table] ?? []).filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));

/** The case's log lines, oldest first. */
export const lines = (caseId: string) => rows('hr_application_logs', { application_id: caseId });

/** The thrown value, for word and status assertions. */
export async function refusal(p: Promise<unknown>): Promise<{ message: string; httpStatus?: number; clientCode?: string; raw: unknown }> {
    try {
        await p;
    } catch (e) {
        const err = e as { message: string; httpStatus?: number; clientCode?: string };
        return { message: err.message, httpStatus: err.httpStatus, clientCode: err.clientCode, raw: e };
    }
    throw new Error('expected a refusal, the act went through');
}
