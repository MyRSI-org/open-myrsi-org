import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, rowsWhere, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The rules that stay on ROLE grants once offices grant
// =============================================================================
//   (i)   the HR hire promotes a Client to Member only when the hirer holds the hire permission through their ROLE; an
//         office-granted recruiter is refused in words (a 403), nothing written;
//   (ii)  who receives an EAM stays role-derived: receipt reads ROLE grants (roleGrantsOf), never an office's;
//   (iii) the org-notice audience words derive from ROLE grants (the server's read and both homes);
//   (iv)  the ban's last-lifter rule counts ROLE holders only (the roles editor's zero-holder rule is pinned in
//         tests/rolesEditorSave.test.ts).
// Each runs the real code over a row store where an office really does grant the permission in question.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    promoted: [] as Array<[number, string]>,
    /** getSystemRoles answers, call by call (null = the whole set); the last one repeats. */
    sysAnswers: [] as Array<Record<string, unknown> | null>,
    events: [] as Array<{ event: string; payload: Record<string, unknown> }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async (_o: unknown, event: string, payload: Record<string, unknown> = {}) => { h.events.push({ event, payload }); },
        getSystemRoles: async () => {
            const whole = { client: { id: ROLE.client, name: 'Client' }, member: { id: ROLE.member, name: 'Member' }, admin: { id: ROLE.admin, name: 'Admin' } };
            const next = h.sysAnswers.length > 1 ? h.sysAnswers.shift() : h.sysAnswers[0];
            return next ?? whole;
        },
        // The real one reads the module's own (unmocked) client: decided here by the Client ROLE ID, as it does.
        isClientCaller: async (_o: string, u: { roleId?: number } | null) => u?.roleId === ROLE.client,
    };
});
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    promoteUserToMember: async (userId: number, organizationId: string) => { h.promoted.push([userId, organizationId]); },
}));
// A hire that promotes asks the member cap first (as the accept does): under it here.
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    canAddMember: async () => ({ allowed: true, currentCount: 5, limit: 50, tier: 'free' }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: { warn: () => undefined } }));

const ROLE = { client: 1, member: 2, recruiters: 3, admin: 4, plain: 5 } as const;

const { updateApplicationStatus, HIRE_PERMISSION, HIRE_NEEDS_ROLE_WORDS, HIRE_ROLES_UNREADABLE_WORDS } = await import('../lib/db/hr');
const { resolveActingUser } = await import('../lib/db/officeGrants');
const { getBanReviewerIds } = await import('../lib/db/bans');
const { getAnnouncementsState } = await import('../lib/db');
const { toUser } = await import('../lib/db/mappers');
const { fullPermissionMap } = await import('../api/services');
const { canReceiveEam } = await import('../lib/eam');
const { roleGrantsOf } = await import('../lib/officeGrants');
const { noticesForReader, noticeAudiencesOf } = await import('../lib/orgNotices');
const { RenderableDenial } = await import('../lib/errors');
const { ApplicationStatus } = await import('../types');

const ORG = 'org-1';
const CATALOGUE = ['hr:recruiter', 'request:accept', 'user:toggle_duty', 'intel:view', 'admin:user:ban', 'gov:view', 'user:receive:eam'];
const perm = (n: string) => CATALOGUE.indexOf(n) + 1;
const office = (id: number, granted: string[]): Row => ({ id, organization_id: ORG, name: `O${id}`, archived_at: null, permissions_granted: granted });
const seat = (id: number, userId: number, positionId: number): Row => ({ id, organization_id: ORG, position_id: positionId, user_id: userId, ended_at: null, term_ends_at: null });

function seed(over: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: CATALOGUE.map((name) => ({ id: perm(name), name })),
        roles: Object.values(ROLE).map((id) => ({ id, organization_id: ORG })),
        role_permissions: [
            { role_id: ROLE.recruiters, permission_id: perm('hr:recruiter') },
            // The hire's promote moves a person's role, so its hirer sits above the Client tier.
            { role_id: ROLE.recruiters, permission_id: perm('request:accept') },
            { role_id: ROLE.member, permission_id: perm('gov:view') },
            { role_id: ROLE.member, permission_id: perm('user:receive:eam') },
            { role_id: ROLE.admin, permission_id: perm('admin:user:ban') },
        ],
        users: [
            { id: 10, organization_id: ORG, role_id: ROLE.recruiters, deleted_at: null },   // recruits by role
            { id: 11, organization_id: ORG, role_id: ROLE.plain, deleted_at: null },        // recruits only through office 50
            { id: 20, organization_id: ORG, role_id: ROLE.client, deleted_at: null },       // a Client applicant
            { id: 21, organization_id: ORG, role_id: ROLE.member, deleted_at: null },       // already a Member
            { id: 30, organization_id: ORG, role_id: ROLE.admin, deleted_at: null },        // lifts bans by role
            { id: 31, organization_id: ORG, role_id: ROLE.plain, deleted_at: null },        // would lift bans only through office 51
        ],
        office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['hr:recruiter', 'request:accept', 'user:toggle_duty', 'intel:view', 'user:receive:eam'], updated_at: '2026-10-01T00:00:00+00:00' }],
        government_positions: [office(50, ['hr:recruiter', 'request:accept', 'user:toggle_duty', 'intel:view']), office(51, ['user:receive:eam'])],
        government_position_holders: [seat(500, 11, 50), seat(501, 31, 51)],
        hr_applications: [
            { id: 'app-client', organization_id: ORG, linked_user_id: 20, status: 'Offered', referral_source: 'WEBSITE_APPLICATION' },
            { id: 'app-member', organization_id: ORG, linked_user_id: 21, status: 'Offered', referral_source: 'REFERRAL' },
        ],
        hr_application_logs: [],
        settings: [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }],
        announcements: [
            { id: 'n-members', organization_id: ORG, title: 'Members', content: '', type: 'Information', audience: ['Member'], publish_date: '2026-10-01', expiry_date: null, author_id: 1 },
            { id: 'n-clients', organization_id: ORG, title: 'Clients', content: '', type: 'Information', audience: ['Client'], publish_date: '2026-10-01', expiry_date: null, author_id: 1 },
        ],
        ...over,
    });
    return h.db;
}

beforeEach(() => {
    h.promoted = [];
    h.events = [];
    h.sysAnswers = [];
    seed();
});

const appRow = (id: string) => rowsWhere(h.db, 'hr_applications', { id })[0];

describe('(i) the hire that makes a Client a Member needs the hire permission from the hirer\'s ROLE', () => {
    it('the hire permission is the one the dispatcher gates the hire on', () => {
        // The v15 file's hr:update_app_status retired with it; the accept is the hire's one door.
        expect(fullPermissionMap['hr:update_app_status']).toBeUndefined();
        expect(fullPermissionMap['hr:accept_application']).toBe(HIRE_PERMISSION);
        expect(HIRE_PERMISSION).toBe('hr:recruiter');
    });

    it('a recruiter by role hires the Client: status written, promoted', async () => {
        // The hire gives the Member set, so the hirer's role holds every grant it carries.
        for (const name of ['gov:view', 'user:receive:eam']) h.db.tables.role_permissions.push({ role_id: ROLE.recruiters, permission_id: perm(name) });
        await updateApplicationStatus('app-client', ApplicationStatus.Hired, 'welcome', 10, ORG);
        expect(appRow('app-client').status).toBe('Hired');
        expect(h.promoted).toEqual([[20, ORG]]);
    });

    it('an office-granted recruiter is refused in words, a 403, and NOTHING is written', async () => {
        const e = await updateApplicationStatus('app-client', ApplicationStatus.Hired, 'welcome', 11, ORG).then(() => null, (x: unknown) => x as InstanceType<typeof RenderableDenial>);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect({ code: e?.clientCode, status: e?.httpStatus, words: e?.message }).toEqual({ code: 'HIRE_NEEDS_ROLE', status: 403, words: HIRE_NEEDS_ROLE_WORDS });
        expect(appRow('app-client').status).toBe('Offered');
        expect(h.promoted).toEqual([]);
        expect(h.db.writes()).toEqual([]);
    });

    it('the same recruiter still decides what moves nobody between tiers: a Member\'s hire, a Client\'s other steps', async () => {
        await updateApplicationStatus('app-member', ApplicationStatus.Hired, '', 11, ORG);
        expect(appRow('app-member').status).toBe('Hired');
        await updateApplicationStatus('app-client', ApplicationStatus.Interviewing, '', 11, ORG);
        expect(appRow('app-client').status).toBe('Interviewing');
        expect(h.promoted).toEqual([]);
    });

    it('a read that fails refuses (fail closed), nothing written', async () => {
        h.db.fail = (c) => (c.table === 'role_permissions' ? { code: '57014', message: 'timeout' } : null);
        await expect(updateApplicationStatus('app-client', ApplicationStatus.Hired, '', 10, ORG)).rejects.toThrow();
        expect(appRow('app-client').status).toBe('Offered');
        expect(h.promoted).toEqual([]);
    });

    it('system roles that cannot be placed refuse the hire (503, in words), nothing written: never decided on one read and done on another', async () => {
        // The guard's read comes back without the Client role; every later read would be whole.
        h.sysAnswers = [{}, null];
        const e = await updateApplicationStatus('app-client', ApplicationStatus.Hired, '', 11, ORG).then(() => null, (x: unknown) => x as InstanceType<typeof RenderableDenial>);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect({ code: e?.clientCode, status: e?.httpStatus, words: e?.message }).toEqual({ code: 'HIRE_ROLES_UNREADABLE', status: 503, words: HIRE_ROLES_UNREADABLE_WORDS });
        expect(appRow('app-client').status).toBe('Offered');
        expect(h.promoted).toEqual([]);
        expect(h.db.writes()).toEqual([]);
    });

    it('the promote acts on the guard\'s decision: a member demoted to Client while the hire runs is not promoted back by an office recruiter', async () => {
        // The guard reads member 21 as a Member (no promote to decide, no role check); the demotion lands as the status is written.
        h.db.fail = (c) => {
            if (c.table === 'hr_applications' && c.verb === 'update') Object.assign(rowsWhere(h.db, 'users', { id: 21 })[0], { role_id: ROLE.client });
            return null;
        };
        await updateApplicationStatus('app-member', ApplicationStatus.Hired, '', 11, ORG);
        expect(appRow('app-member').status).toBe('Hired');
        expect(h.promoted).toEqual([]);
    });

    it('with no hirer named it is refused too', async () => {
        await expect(updateApplicationStatus('app-client', ApplicationStatus.Hired, '', undefined, ORG)).rejects.toMatchObject({ clientCode: 'HIRE_NEEDS_ROLE' });
    });
});

const memberRow = (id: number, roleId: number, grants: string[]) => {
    const u = toUser({
        id, organization_id: ORG, role_id: roleId, name: `M${id}`, discord_id: String(id), created_at: '2026-01-01T00:00:00Z',
        role: { id: roleId, name: 'r', description: null, role_permissions: grants.map((name) => ({ permission: { name } })) },
    } as unknown as Parameters<typeof toUser>[0]);
    if (!u) throw new Error('toUser');
    return u;
};

describe('(ii) EAM receipt stays on ROLE grants', () => {
    it('a staff view permission an office gives does not make the member a recipient; the role still decides', async () => {
        const viaOffice = await resolveActingUser(memberRow(11, ROLE.plain, []));
        expect(viaOffice.permissions).toContain('intel:view');
        expect(canReceiveEam(viaOffice.permissions)).toBe(true);   // what the resolved set alone would say
        expect(canReceiveEam(roleGrantsOf(viaOffice))).toBe(false); // what every receipt decision reads
        const byRole = await resolveActingUser(memberRow(21, ROLE.member, ['gov:view', 'user:receive:eam']));
        expect(canReceiveEam(roleGrantsOf(byRole))).toBe(true);
    });

    it('the system broadcast fetch-back refuses a member whose receipt would come only from an office, and serves the role\'s', async () => {
        const { userActions } = await import('../api/actions/user');
        h.db.tables.settings.push({ organization_id: ORG, key: 'system_broadcast', value: { message: 'Hold position', id: 'b1' } });
        const viaOffice = await resolveActingUser(memberRow(11, ROLE.plain, []));
        expect(await userActions['user:get_system_broadcast']({ organizationId: ORG, user: viaOffice } as never)).toBeNull();
        const byRole = await resolveActingUser(memberRow(21, ROLE.member, ['gov:view', 'user:receive:eam']));
        expect(await userActions['user:get_system_broadcast']({ organizationId: ORG, user: byRole } as never)).toEqual({ message: 'Hold position', id: 'b1' });
    });
});

describe('(iii) the org-notice audience words come from ROLE grants', () => {
    it('an office giving the Member-tier inputs never moves a reader out of the Client audience', async () => {
        const reader = await resolveActingUser(memberRow(11, ROLE.plain, []));
        expect(reader.permissions).toEqual(expect.arrayContaining(['request:accept', 'user:toggle_duty']));
        // What the resolved set alone would say, and what the rule says.
        expect(noticeAudiencesOf(reader.permissions)).toEqual(['Member']);
        expect(noticeAudiencesOf(roleGrantsOf(reader))).toEqual(['Client']);
        // The home's filter.
        const list = [
            { id: 'm', title: 'M', body: '', type: 'Information', audience: ['Member'], publishDate: '2026-10-01', expiryDate: null },
            { id: 'c', title: 'C', body: '', type: 'Information', audience: ['Client'], publishDate: '2026-10-01', expiryDate: null },
        ] as never;
        expect(noticesForReader(list, reader, Date.now()).map((a) => a.id)).toEqual(['c']);
    });

    it('the server\'s read filters on the role\'s words', async () => {
        const reader = await resolveActingUser(memberRow(11, ROLE.plain, []));
        h.db.calls.length = 0;
        const state = await getAnnouncementsState(ORG, reader);
        expect((state.announcements as Array<{ id: string }>).map((a) => a.id)).toEqual(['n-clients']);
        const filters = h.db.reads('announcements').map((c) => c.preds.find((p) => p.op === 'ov'));
        expect(filters.every((p) => JSON.stringify(p?.val) === JSON.stringify(['Client']))).toBe(true);
    });
});

describe('(iv) the ban\'s last-lifter rule counts ROLE holders only', () => {
    it('a member who holds the permission only through an office is never counted as a lifter', async () => {
        // admin:user:ban can never be office-granted, so the walk is shown on a grantable permission (gov:view): the guard's
        // walk counts role holders whatever permission it is asked about.
        h.db.tables.office_grant_policy[0].released = ['gov:view'];
        h.db.tables.government_positions.push(office(52, ['gov:view']));
        h.db.tables.government_position_holders.push(seat(502, 31, 52));
        expect(await getBanReviewerIds(ORG, 'gov:view')).toEqual([21]);
        expect(await getBanReviewerIds(ORG)).toEqual([30]);
    });
});
