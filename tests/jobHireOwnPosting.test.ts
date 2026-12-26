/**
 * people-vetting: through the REAL dispatcher and the REAL lib/db barrel on the case world store.
 *  - The v15 application file's hire (hr:update_app_status) and its older job approval (hr:process_job_approval) retired with
 *    the file: each answers 400 in words and writes nothing (the hire is the v16 accept's, hr:accept_application).
 *  - hr:update_application_data merges the keys it is sent into the stored vetting record (a key not sent is kept), and
 *    hr:get_application_data answers a failed read as a failure, never as "nothing stored".
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, isClient: false, failResolve: false }));

vi.mock('../lib/db/common', async (o) => {
    const world = await import('./fixtures/peopleOpsCaseWorld');
    const base = world.mockCommon(await o()) as any;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const b = world.W.db.client.from(t) as any;
                const sel = b.select;
                b.select = (cols?: string, opts?: unknown) => sel(typeof cols === 'string' ? cols.replace(/,\s*user:users(?:![a-z_]+)?\([^)]*\)/, '') : cols, opts);
                return b;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async (o) => {
    const m = (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications();
    return {
        ...(await o() as object),
        ...m,
        // A resolve that fails as the real one does (handleSupabaseError throws), when a test says so.
        resolveNotifications: async (input: Record<string, unknown>) => {
            if (h.failResolve) throw new Error('Failed to resolve notifications');
            return m.resolveNotifications(input);
        },
        createNotification: async () => null,
    };
});
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (o) => ({
    ...(await o() as object), verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()),
}));
// The member cap reads as room; the capped promote itself is not modelled, so a promote fails after it.
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [], canAddMember: async () => ({ allowed: true, currentCount: 1, limit: null }) }));
vi.mock('../lib/db', async (o) => ({
    ...(await o() as object),
    isClientCaller: async () => h.isClient,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getFullOperationDetails: async () => null,
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));

const { W, ORG, U, CASE, resetWorld, rows, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const services = (await import('../api/services')).default;
const { perUserActionLimiter, fullPermissionMap } = await import('../api/services');
const { VETTING_CHANGED_WORDS, VETTING_PAGE_OLD_WORDS, VETTING_GONE_WORDS } = await import('../lib/db/hr');
const { HR_CASE_LOG_PERM } = await import('../lib/hrPerms');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown>) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
/** The hirer sits above the member (a hire that opens a member's probation is a hirer's above them). */
const workerAbove = () => {
    W.db.tables.permissions = [{ id: 901, name: 'request:dispatch' }];
    W.db.tables.role_permissions = [{ role_id: 80, permission_id: 901 }];
    W.db.tables.users.find((u) => u.id === U.worker)!.role_id = 80;
};
const asWorker = () => {
    h.user = { id: U.worker, auth_user_id: `auth-${U.worker}`, organizationId: ORG, role: 'Member', permissions: ['hr:recruiter'], tokensValidFrom: null, roleId: 2 };
    h.isClient = false;
};

const MARINE = '00000000-0000-4000-8000-0000000000c1';
const PILOT = '00000000-0000-4000-8000-0000000000c2';
const app = () => rows('hr_applications', { id: CASE.external })[0];
const held = () => (W.db.tables.user_hr_position_history ?? []).filter((r) => r.user_id === U.other && !r.ended_at).map((r) => r.position_id);

beforeEach(() => {
    resetWorld();
    workerAbove();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    perUserActionLimiter._reset();
    asWorker();
    h.failResolve = false;
    // U.other's internal job application for the Marine posting; their NEWEST job application is for Pilot.
    Object.assign(app(), { linked_user_id: U.other, internal: true, referral_source: 'Internal Application: Marine', vacancy_id: MARINE, outcome: null, status: 'Interviewing' });
    W.db.tables.personnel_positions = [
        { id: 501, organization_id: ORG, name: 'Marine' },
        { id: 502, organization_id: ORG, name: 'Pilot' },
    ];
    W.db.tables.hr_job_postings = [
        { id: MARINE, organization_id: ORG, title: 'Marine', position_id: 501 },
        { id: PILOT, organization_id: ORG, title: 'Pilot', position_id: 502 },
    ];
    W.db.tables.hr_job_applications = [
        { id: 'ja-marine', job_id: MARINE, applicant_id: U.other, statement: 's', status: 'Pending', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'ja-pilot', job_id: PILOT, applicant_id: U.other, statement: 's', status: 'Pending', created_at: '2026-01-05T00:00:00.000Z' },
    ];
    W.db.tables.user_hr_position_history = [];
});

// Their writer (lib/db/hr.ts updateApplicationStatus) is reached by no action now.
describe("the v15 file's hire and job approval are retired: 400 in words, nothing written", () => {
    it.each([
        ['hr:update_app_status', { id: CASE.external, status: 'Hired', notes: 'Decision: Approve' }],
        ['hr:process_job_approval', { applicationId: CASE.external }],
    ] as Array<[string, Record<string, unknown>]>)('%s', async (action, payload) => {
        const before = writesSoFar();
        const res = await dispatch(action, payload);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(400);
        expect(res.body).toMatchObject({ success: false, code: 'RETIRED_ACTION', message: 'People Ops was updated. Reload to see it.' });
        expect(writesSoFar()).toBe(before);
        expect(held()).toEqual([]);
        expect(app().outcome).toBeNull();
        expect(fullPermissionMap[action]).toBeUndefined();
    });
});

describe('the vetting record: a merged save and an honest read', () => {
    const stored = {
        checks: { rsiProfile: 'clear', orgHistory: 'flagged' },
        comments: { rsiProfile: 'Profile matches.' },
        background: 'Cleared by the board.',
        requestedClearanceId: 3,
    };

    it('a save keeps every key it was not sent, merges the checks and comments, and keeps the asked level', async () => {
        Object.assign(app(), { vetting_data: structuredClone(stored) });
        const res = await dispatch('hr:update_application_data', {
            id: CASE.external,
            data: { checks: { interview: 'clear' }, comments: { interview: 'Good interview.' }, requestedClearanceId: 9 },
            base: { checks: stored.checks, comments: stored.comments },
        });
        expect(res.statusCode).toBe(200);
        expect(app().vetting_data).toEqual({
            checks: { rsiProfile: 'clear', orgHistory: 'flagged', interview: 'clear' },
            comments: { rsiProfile: 'Profile matches.', interview: 'Good interview.' },
            background: 'Cleared by the board.',
            requestedClearanceId: 3,
        });
    });

    it('a value sent is written over the one stored under the same key', async () => {
        Object.assign(app(), { vetting_data: structuredClone(stored) });
        await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { rsiProfile: 'flagged' } }, base: { checks: stored.checks } });
        expect((app().vetting_data as typeof stored).checks).toEqual({ rsiProfile: 'flagged', orgHistory: 'flagged' });
    });

    it('a save that does not say what it read (a page built before the read) is refused in words, nothing written', async () => {
        Object.assign(app(), { vetting_data: structuredClone(stored) });
        const before = writesSoFar();
        // What a file built before this change sends: every check as pending (it was seeded from the blank list), no base.
        const res = await dispatch('hr:update_application_data', {
            id: CASE.external,
            data: { checks: { rsiProfile: 'pending', orgHistory: 'pending', internalRecord: 'pending', interview: 'pending' }, comments: {} },
        });
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(VETTING_PAGE_OLD_WORDS);
        expect(app().vetting_data).toEqual(stored);
        expect(W.db.writes().slice(before).filter((c) => c.verb !== 'select' && c.table !== 'security_audit_log')).toEqual([]);
    });

    it('two open files: each writes only its own change, so neither writes back a check the other changed', async () => {
        Object.assign(app(), { vetting_data: { checks: { rsiProfile: 'clear' }, comments: {} } });
        const readA = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        const readB = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        expect((await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { orgHistory: 'flagged' } }, base: readA })).statusCode).toBe(200);
        expect((await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { interview: 'clear' } }, base: readB })).statusCode).toBe(200);
        expect((app().vetting_data as typeof stored).checks).toEqual({ rsiProfile: 'clear', orgHistory: 'flagged', interview: 'clear' });
        // A file that sends every check it holds still writes only those that differ from what it read.
        const res = await dispatch('hr:update_application_data', {
            id: CASE.external,
            data: { checks: { rsiProfile: 'clear', orgHistory: 'pending', internalRecord: 'clear', interview: 'pending' } },
            base: { checks: { rsiProfile: 'clear', orgHistory: 'pending', interview: 'pending' } },
        });
        expect(res.statusCode).toBe(200);
        expect((app().vetting_data as typeof stored).checks).toEqual({ rsiProfile: 'clear', orgHistory: 'flagged', interview: 'clear', internalRecord: 'clear' });
    });

    it('a change over a value someone else saved since the read is refused in words, and nothing of that save is written', async () => {
        Object.assign(app(), { vetting_data: { checks: { rsiProfile: 'clear' }, comments: {} } });
        const readA = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        const readB = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { orgHistory: 'flagged' } }, base: readA });
        const before = writesSoFar();
        const res = await dispatch('hr:update_application_data', {
            id: CASE.external, data: { checks: { orgHistory: 'clear', interview: 'clear' }, comments: { interview: 'Fine.' } }, base: readB,
        });
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(VETTING_CHANGED_WORDS);
        expect(app().vetting_data).toEqual({ checks: { rsiProfile: 'clear', orgHistory: 'flagged' }, comments: {} });
        expect(W.db.writes().slice(before).filter((c) => c.verb !== 'select' && c.table !== 'security_audit_log')).toEqual([]);
    });

    // verify HIGH 1: the save read the record, then wrote what it built from that read with nothing checking the row was
    // still the one read, so a save landing in between was written over under two 200s.
    /** Another save lands between this save's read of the record and its write (the touch trigger bumps updated_at). */
    const racerAfterFirstRead = (vetting: Record<string, unknown>) => {
        let fired = false;
        W.db.after = (call) => {
            if (fired || call.table !== 'hr_applications' || call.verb !== 'select' || !String(call.columns ?? '').startsWith('vetting_data,')) return;
            fired = true;
            Object.assign(app(), { vetting_data: vetting, updated_at: '2026-11-27T09:30:00.123456+00:00' });
        };
    };

    it('a save another save lands inside (a different check) reads again and keeps both', async () => {
        Object.assign(app(), { vetting_data: { checks: { rsiProfile: 'clear' }, comments: {} } });
        const read = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        racerAfterFirstRead({ checks: { rsiProfile: 'clear', orgHistory: 'flagged' }, comments: {} });
        const res = await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { interview: 'clear' } }, base: read });
        expect(res.statusCode).toBe(200);
        expect((app().vetting_data as typeof stored).checks).toEqual({ rsiProfile: 'clear', orgHistory: 'flagged', interview: 'clear' });
        expect(Date.parse(String(app().updated_at))).toBeGreaterThan(Date.parse('2026-11-27T09:30:00.123456+00:00'));
    });

    it('a save another save lands inside (the same check) is refused in words, and the other save is kept', async () => {
        Object.assign(app(), { vetting_data: { checks: { rsiProfile: 'clear' }, comments: {} } });
        const read = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        racerAfterFirstRead({ checks: { rsiProfile: 'clear', orgHistory: 'flagged' }, comments: {} });
        const res = await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { orgHistory: 'clear', interview: 'clear' } }, base: read });
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(VETTING_CHANGED_WORDS);
        expect(app().vetting_data).toEqual({ checks: { rsiProfile: 'clear', orgHistory: 'flagged' }, comments: {} });
    });

    it('two files save different checks at the same moment: both land; the same check at once: one is refused, one kept', async () => {
        Object.assign(app(), { vetting_data: { checks: { rsiProfile: 'clear' }, comments: {} } });
        const readA = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        const readB = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        const both = await Promise.all([
            dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { orgHistory: 'flagged' }, comments: {} }, base: readA }),
            dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { interview: 'clear' }, comments: {} }, base: readB }),
        ]);
        expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
        expect((app().vetting_data as typeof stored).checks).toEqual({ rsiProfile: 'clear', orgHistory: 'flagged', interview: 'clear' });

        const readC = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        const readD = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        const same = await Promise.all([
            dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { rsiProfile: 'flagged' } }, base: readC }),
            dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { rsiProfile: 'pending' } }, base: readD }),
        ]);
        expect(same.map((r) => r.statusCode).sort()).toEqual([200, 409]);
        const kept = same[0].statusCode === 200 ? 'flagged' : 'pending';
        expect((app().vetting_data as typeof stored).checks.rsiProfile).toBe(kept);
    });

    it('a save of a value already stored since the read (a second file, a double click) is no clash: 200, nothing written', async () => {
        Object.assign(app(), { vetting_data: { checks: { rsiProfile: 'clear' }, comments: {} } });
        const readA = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        const readB = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        expect((await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { orgHistory: 'flagged' } }, base: readA })).statusCode).toBe(200);
        const before = writesSoFar();
        const res = await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { orgHistory: 'flagged' } }, base: readB });
        expect(res.statusCode).toBe(200);
        expect(app().vetting_data).toEqual({ checks: { rsiProfile: 'clear', orgHistory: 'flagged' }, comments: {} });
        expect(W.db.writes().slice(before).filter((c) => c.verb !== 'select' && c.table !== 'security_audit_log')).toEqual([]);
    });

    it("a save over a file deleted while it ran says the file is gone, never someone else's change", async () => {
        Object.assign(app(), { vetting_data: { checks: { rsiProfile: 'clear' }, comments: {} } });
        const read = (await dispatch('hr:get_application_data', { applicationId: CASE.external })).body.data;
        W.db.fail = (call) => {
            if (call.table === 'hr_applications' && call.verb === 'select' && String(call.columns ?? '').startsWith('vetting_data,')) {
                W.db.tables.hr_applications = W.db.tables.hr_applications.filter((r) => r.id !== CASE.external);
            }
            return null;
        };
        const res = await dispatch('hr:update_application_data', { id: CASE.external, data: { checks: { rsiProfile: 'flagged' } }, base: read });
        expect(res.statusCode).toBe(404);
        expect(res.body?.message).toBe(VETTING_GONE_WORDS);
    });

    it('the read answers the stored record, and a failed read is a failure, never "nothing stored"', async () => {
        Object.assign(app(), { vetting_data: structuredClone(stored) });
        const ok = await dispatch('hr:get_application_data', { applicationId: CASE.external });
        expect(ok.statusCode).toBe(200);
        expect(ok.body?.data).toEqual(stored);
        W.db.fail = (call) => (call.table === 'hr_applications' && call.verb === 'select' && call.columns === 'vetting_data' ? { code: 'XX000', message: 'boom' } : null);
        const failed = await dispatch('hr:get_application_data', { applicationId: CASE.external });
        expect(failed.statusCode).toBeGreaterThanOrEqual(500);
        expect(failed.body?.success).not.toBe(true);
    });

    it('the file reads and saves the record under the gate it checks before reading', () => {
        expect(fullPermissionMap['hr:get_application_data']).toBe(HR_CASE_LOG_PERM);
        expect(fullPermissionMap['hr:update_application_data']).toBe(HR_CASE_LOG_PERM);
    });
});
