// The org's pipeline, settings, openings and positions, applicants (a Client, a departed Client, a member), and the seams
// a test turns; the People Ops switch, the member cap, the promote, the stored score, and who holds the hire permission
// by ROLE. Each test file wires the mocks with.
//
//   vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
//   vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
//   vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
//   vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
//   vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
//   vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
//   vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
//   vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

import { W, ORG, U, ROLE, HELD, resetWorld, mockCommon as caseCommon } from './peopleOpsCaseWorld';
import { permissionSatisfied } from '../../lib/permissionImplications';
import type { Row } from './govClockDb';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export { W, ORG, U, ROLE };
export const STAGE = { applied: uuid(201), read: uuid(202), chat: uuid(203), decided: uuid(204) } as const;
export const VAC = { open: uuid(301), internalOnly: uuid(302), nomination: uuid(303), closed: uuid(304), medic: uuid(305) } as const;
export const POS = { medic: 401, dispatcher: 402, pilot: 403 } as const;
/** Applicants beside the case world's members. */
export const A = { client: U.client, departed: 52, client2: 53, member: U.other, deleted: 54, weakHirer: 70, officeHirer: 71 } as const;
/** A custom role at the Client tier that holds hr:recruiter (tierOfGrants: no staff grant). */
export const WEAK_ROLE = 7;

export interface RecruitmentSeams {
    hrOn: boolean;
    cap: { allowed: boolean; currentCount: number; limit: number | null; tier: string; reason?: string };
    capThrows: Error | null;
    promoted: number[];
    promoteThrows: Error | null;
    match: { match_met: number | null; match_total: number | null };
    /** Who holds what through their ROLE (the hire's rule); everyone else reads HELD (their resolved set). */
    roleHeld: Record<number, string[]>;
}
export const R: RecruitmentSeams = {
    hrOn: true, cap: { allowed: true, currentCount: 5, limit: 50, tier: 'free' }, capThrows: null, promoted: [], promoteThrows: null,
    match: { match_met: null, match_total: null }, roleHeld: {},
};

const person = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `Member ${id}`, display_name: null, role_id: ROLE.member, unit_id: null,
    departed_at: null, departed_by_id: null, departed_reason: null, deleted_at: null, rsi_handle: `handle${id}`, discord_id: `d${id}`, ...over,
});
const stage = (id: string, name: string, stage_type: string, position: number, due_days: number | null = null): Row =>
    ({ id, organization_id: ORG, name, stage_type, position, due_days });
const vacancy = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, title: 'An opening', status: 'Open', mode: 'open', closes_at: null, position_id: POS.medic, ...over,
});

/** A fresh world: the case world, plus the pipeline, openings, positions and applicants. */
export function resetRecruitment(): void {
    resetWorld();
    const t = W.db.tables;
    t.users.push(
        person(A.departed, { role_id: ROLE.client, departed_at: '2026-09-01T00:00:00.000Z', departed_by_id: U.owner, departed_reason: 'Left' }),
        person(A.client2, { role_id: ROLE.client }),
        person(A.deleted, { role_id: ROLE.client, deleted_at: '2026-09-01T00:00:00.000Z' }),
        person(A.weakHirer, { role_id: WEAK_ROLE }),
        person(A.officeHirer),
    );
    t.hr_pipeline_stages = [
        stage(STAGE.applied, 'Applied', 'review', 1, 3), stage(STAGE.read, 'Read', 'screening', 2),
        stage(STAGE.chat, 'Chat', 'conversation', 3), stage(STAGE.decided, 'Decided', 'decision', 4),
    ];
    t.hr_settings = [{ organization_id: ORG, sponsorship_mode: 'not_required', decline_cooldown_days: 0, openings_model: 'named_and_general', default_tier_application: 'routine', case_sla_days: 7, default_tier_conduct: 'routine' }];
    t.personnel_positions = [
        { id: POS.medic, organization_id: ORG, name: 'Medic', advertise: 'both' },
        { id: POS.dispatcher, organization_id: ORG, name: 'Dispatcher', advertise: 'internal' },
        { id: POS.pilot, organization_id: ORG, name: 'Pilot', advertise: 'internal' },
    ];
    t.hr_job_postings = [
        vacancy(VAC.open), vacancy(VAC.internalOnly, { position_id: POS.dispatcher }), vacancy(VAC.nomination, { mode: 'nomination' }),
        vacancy(VAC.closed, { status: 'Closed' }), vacancy(VAC.medic),
    ];
    t.user_hr_position_history = [];
    t.hr_onboarding_tracks = [];
    t.member_record_events = [];
    t.roles = [{ id: WEAK_ROLE, organization_id: ORG, name: 'Recruit desk' }];
    t.role_permissions = [{ role_id: WEAK_ROLE, permission_id: 1 }];
    t.permissions = [{ id: 1, name: 'hr:recruiter' }];
    R.hrOn = true;
    R.cap = { allowed: true, currentCount: 5, limit: 50, tier: 'free' };
    R.capThrows = null;
    R.promoted = [];
    R.promoteThrows = null;
    R.match = { match_met: null, match_total: null };
    R.roleHeld = {};
    HELD[A.weakHirer] = ['hr:recruiter'];
    HELD[A.officeHirer] = ['hr:recruiter'];
    // The office hirer holds hr:recruiter only through an office: their ROLE holds nothing of it.
    R.roleHeld[A.officeHirer] = [];
}

/** A plain application row on the case table, linked to `linked`. */
export function application(id: string, linked: number | null, over: Row = {}): Row {
    const row: Row = {
        id, organization_id: ORG, kind: 'application', internal: false, sensitivity: 'routine', assigned_recruiter_id: U.owner,
        subject_user_id: null, linked_user_id: linked, complainant_user_id: null, complainant_withheld: false, outcome: null,
        outcome_reason: null, outcome_shown: null, decided_by: null, decided_at: null, reapply_after: null,
        ladder_stage: null, court_from_stage: null, ban_id: null, stage_id: STAGE.applied,
        stage_entered_at: '2026-10-01T00:00:00.000Z', stage_due_at: null, vacancy_id: null, match_met: null, match_total: null,
        sponsor_user_id: null, sponsorship: 'none', notes: 'The applicant statement', applicant_name: `Member ${linked}`,
        applicant_discord_id: '', rsi_handle: `handle${linked}`, created_at: '2026-10-01T00:00:00.000Z', origin: 'self', ...over,
    };
    W.db.tables.hr_applications.push(row);
    return row;
}

export const theCase = (id: string): Row => W.db.tables.hr_applications.find((r) => r.id === id) as Row;

// ── The mocks ───────────────────────────────────────────────────────────────────

export function mockCommon(actual: Record<string, unknown>) {
    return { ...caseCommon(actual), isModuleOn: async (_org: string, key: string) => (key === 'hr' ? R.hrOn : true) };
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
        userHoldsPermission: async (_org: string, userId: number, permission: string, opts?: { source?: string }) => {
            const held = opts?.source === 'role' ? (R.roleHeld[userId] ?? HELD[userId] ?? []) : (HELD[userId] ?? []);
            return liveMember(userId) && permissionSatisfied(held, permission);
        },
    };
}

export function mockOrganizations(actual: Record<string, unknown>) {
    return {
        ...actual,
        canAddMember: async () => {
            if (R.capThrows) throw R.capThrows;
            return { ...R.cap };
        },
    };
}

export function mockUsers(actual: Record<string, unknown>) {
    return {
        ...actual,
        promoteUserToMember: async (userId: number, organizationId: string) => {
            if (R.promoteThrows) throw R.promoteThrows;
            const u = W.db.tables.users.find((r) => r.id === userId && r.organization_id === organizationId);
            if (!u || u.role_id !== ROLE.client) throw new Error('Only a client can be promoted to member.');
            u.role_id = ROLE.member;
            R.promoted.push(userId);
        },
    };
}

export function mockVacancies(actual: Record<string, unknown>) {
    return { ...actual, storedMatchAtApply: async () => ({ ...R.match }) };
}
