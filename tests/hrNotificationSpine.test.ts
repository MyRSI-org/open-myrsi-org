import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The HR push sites carry a spine `notice`, an org, and GENERIC bodies
// =============================================================================
//
// lib/push.ts's helpers are now thin wrappers over notify(): every push also writes
// a durable row per recipient, and that row belongs to ONE org. So each HR site
// must (1) pass the org as the wrapper's third argument, (2) attach a `notice`
// naming the row's category and subject so it groups and deep-links, and (3) keep
// the body generic — the notifyHRStaff fan-out reaches every HR staffer and rides a
// web-push off the permission boundary, so the applicant's name and the job title
// stay behind the hr:view-gated case file.
//
// These are behaviour tests over the REAL hr.ts functions with the push wrapper
// mocked. The supabase stub is the persisting per-table store from
// tests/hrSubmissionThrottle.test.ts.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    push: vi.fn(async () => undefined),
    pushPerm: vi.fn(async () => undefined),
    createNotification: vi.fn(async () => null),
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;
        let headCount = false;
        const matched = () => (h.rows[table] || []).filter(r => eqs.every(([c, v]) => r[c] === v));
        const settle = () => {
            if (verb === 'insert') {
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (h.rows[table] || []).length;
                const out = arr.map((r, i) => ({ id: `${table}-${base + i + 1}`, ...r }));
                h.rows[table] = (h.rows[table] || []).concat(out);
                return { data: out, error: null };
            }
            if (headCount) return { data: [], count: matched().length, error: null };
            return { data: matched().map(r => ({ ...r })), error: null };
        };
        const builder: Record<string, unknown> = {
            select: (_c?: string, opts?: { head?: boolean; count?: string }) => {
                if (opts?.head && opts?.count) headCount = true;
                return builder;
            },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return builder; },
            in: () => builder, is: () => builder, or: () => builder, not: () => builder,
            ilike: () => builder, order: () => builder, limit: () => builder,
            insert: (row: Record<string, unknown>) => { verb = 'insert'; payload = row; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            single: async () => { const r = settle(); return { data: r.data[0] ?? null, error: null }; },
            maybeSingle: async () => { const r = settle(); return { data: r.data[0] ?? null, error: null }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error }: { error?: unknown } = {}) => { if (error) throw error; },
        broadcastToOrg: () => {},
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({ admin: { id: 9, name: 'Admin' } }),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});
vi.mock('../lib/push.js', () => ({ sendPushToUsers: h.push, sendPushToPermission: h.pushPerm }));
vi.mock('../lib/db/notifications.js', () => ({ createNotification: h.createNotification, notify: h.notify }));
// The seats an interview names are judged through caseAccess (tests/interviewSeatRecusal.test.ts); this file pins the notices.
vi.mock('../lib/db/hrInterviews', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    assertSeatsMayWork: async () => undefined,
}));

import { createHRApplication, applyForJob, createHRInterview, updateHRInterview, updateInterviewInterviewer, assignRecruiter } from '../lib/db/hr';
import { hrSelfApplicationLimiter } from '../lib/authRateLimit';

const ORG = 'org-1';
const RECRUITER = 5;
const STAFF = [20, 21, 22];
const APPLICANT_NAME = 'Prospect Vega';
const JOB_TITLE = 'Combat Medic (Night Shift)';

/** Two HR staffers hold an HR role; the recruiter files. */
function seedOrg() {
    h.rows = {
        users: [
            ...STAFF.map(id => ({ id, organization_id: ORG, role_id: 7, name: `Staff ${id}`, rsi_handle: `staff-${id}`, discord_id: `d${id}`, timezone: null, date_format: null })),
            { id: RECRUITER, organization_id: ORG, role_id: 7, name: 'Recruiter', rsi_handle: 'recruiter', discord_id: 'd5' },
        ],
        roles: [{ id: 7, organization_id: ORG }],
        role_permissions: [{ role_id: 7, permission: { name: 'hr:recruiter' } }],
        hr_applications: [],
        hr_application_logs: [],
        hr_interviews: [],
        hr_interview_panel: [],
        hr_transfer_requests: [],
        hr_job_postings: [],
        hr_job_applications: [],
    };
}

const lastPush = () => {
    expect(h.push).toHaveBeenCalledTimes(1);
    const [ids, payload, org] = h.push.mock.calls[0] as unknown as [number[], Record<string, unknown>, string | undefined];
    return { ids, payload, org };
};

/**
 * notifyHRStaff names a PERMISSION audience ('hr:recruiter' — the ladder puts hr:manager and
 * hr:admin above it) and lets notify() resolve it through usersHoldingPermission, instead of
 * resolving ids itself and handing them to sendPushToUsers (which read the roster a second time).
 * Who that audience reaches is pinned in tests/notificationSpine.test.ts and
 * tests/permissionHolders.test.ts; this file pins what the HR sites hand over.
 */
const lastStaffPush = () => {
    expect(h.pushPerm).toHaveBeenCalledTimes(1);
    expect(h.push, 'an HR staff notice no longer resolves ids itself').not.toHaveBeenCalled();
    const [permission, payload, org] = h.pushPerm.mock.calls[0] as unknown as [string, Record<string, unknown>, string | undefined];
    return { permission, payload, org };
};

beforeEach(() => {
    seedOrg();
    h.push.mockClear();
    h.push.mockImplementation(async () => undefined);
    h.pushPerm.mockClear();
    h.pushPerm.mockImplementation(async () => undefined);
    h.createNotification.mockClear();
    h.notify.mockClear();
    hrSelfApplicationLimiter._reset();
});

describe('notifyHRStaff — a new case file', () => {
    const recruiterPayload = {
        name: APPLICANT_NAME, rsiHandle: 'prospect-vega', referral: 'INTERNAL_CASE', notes: 'walked in',
        userId: RECRUITER, user: { id: RECRUITER, rsiHandle: 'recruiter', permissions: ['hr:view', 'hr:recruiter'] },
    };

    it('pushes to the HR staff WITH the org, a `notice` (work / hr / the application), and a GENERIC body', async () => {
        const app = await createHRApplication(recruiterPayload as never, ORG);
        const { permission, payload, org } = lastStaffPush();
        expect(org).toBe(ORG);
        expect(permission).toBe('hr:recruiter'); // the HR staff = whoever the hr:recruiter gate lets through
        expect(payload.title).toBe('New Case File');
        expect(payload.tag).toBe('hr-alert');     // the row's type, as before
        expect(payload.body).toBe('A new application is waiting for pickup.');
        expect(payload.body).not.toContain(APPLICANT_NAME);
        expect(payload.notice).toEqual({ category: 'work', source: 'hr', sourceId: app?.id, link: 'hr' });
        expect((payload.notice as { kind?: string }).kind).toBeUndefined();
    });

    it('a wrapper failure never fails the filing', async () => {
        h.pushPerm.mockRejectedValueOnce(new Error('spine down'));
        await expect(createHRApplication(recruiterPayload as never, ORG)).resolves.toBeDefined();
        expect(h.rows.hr_applications).toHaveLength(1);
    });
});

describe('notifyHRStaff — an internal job application', () => {
    it('names neither the member nor the job; subject = the ATS application', async () => {
        h.rows.hr_job_postings = [{ id: 'j1', organization_id: ORG, title: JOB_TITLE, position_id: null }];
        await applyForJob({ jobId: 'j1', userId: STAFF[0], statement: 'I want this', organizationId: ORG });
        const { permission, payload, org } = lastStaffPush();
        expect(org).toBe(ORG);
        expect(permission).toBe('hr:recruiter');
        expect(payload.body).toBe('A new application for a posted job is waiting.');
        expect(payload.body).not.toContain(JOB_TITLE);
        expect(payload.body).not.toContain('Staff 20');
        const app = h.rows.hr_applications[0];
        expect(payload.notice).toEqual({ category: 'work', source: 'hr', sourceId: app.id, link: 'hr' });
    });
});

describe('the interview sites — subject = the interview', () => {
    it('createHRInterview notifies the lead + panel with the org and a work/hr notice keyed to the new interview', async () => {
        h.rows.hr_applications = [{ id: 'app-1', organization_id: ORG }];
        const row = await createHRInterview({
            applicationId: 'app-1', interviewerId: STAFF[0], panelMemberIds: [STAFF[1]], templateId: null,
            scheduledAt: '2026-10-01T10:00:00Z', userId: RECRUITER, organizationId: ORG,
        } as never);
        const { ids, payload, org } = lastPush();
        expect(org).toBe(ORG);
        expect(ids).toEqual([STAFF[0], STAFF[1]]);
        expect(payload.notice).toEqual({ category: 'work', source: 'hr', sourceId: row.id, link: 'hr' });
        // The server's clock is not the reader's: no time in the words.
        expect(payload.body).not.toMatch(/\d/);
    });

    describe('Reschedule', () => {
        const AT = '2026-10-01T10:00:00+00:00';
        const LATER = '2026-10-02T10:00:00.000Z';
        const change = (updates: Record<string, unknown>, actor = RECRUITER) => updateHRInterview('int-1', updates as never, actor, ORG);
        beforeEach(() => {
            h.rows.hr_applications = [{ id: 'app-1', organization_id: ORG }];
            h.rows.hr_interviews = [{ id: 'int-1', application_id: 'app-1', interviewer_id: STAFF[0], scheduled_at: AT, application: { organization_id: ORG } }];
            h.rows.hr_interview_panel = [{ id: 1, interview_id: 'int-1', user_id: STAFF[1] }];
        });

        it('a new time tells the lead and the panel, with no time in the words', async () => {
            await change({ scheduledAt: LATER, interviewerId: STAFF[0], panelMemberIds: [STAFF[1]] });
            await vi.waitFor(() => expect(h.push).toHaveBeenCalledTimes(1));
            const { ids, payload, org } = lastPush();
            expect(org).toBe(ORG);
            expect(ids).toEqual([STAFF[0], STAFF[1]]);
            expect(payload.title).toBe('Interview moved');
            expect(payload.body).not.toMatch(/\d/);
            expect(payload.notice).toEqual({ category: 'work', source: 'hr', sourceId: 'int-1', link: 'hr' });
        });

        it('a change of the time alone reads the panel it already has', async () => {
            await change({ scheduledAt: LATER });
            await vi.waitFor(() => expect(h.push).toHaveBeenCalledTimes(1));
            expect(lastPush().ids).toEqual([STAFF[0], STAFF[1]]);
        });

        it('the same time sent again (the dialog always sends it) tells nobody', async () => {
            await change({ scheduledAt: '2026-10-01T10:00:00.000Z', interviewerId: STAFF[0], panelMemberIds: [STAFF[1]] });
            await new Promise((r) => setTimeout(r, 0));
            expect(h.push).not.toHaveBeenCalled();
        });

        it('whoever moved it is not told', async () => {
            await change({ scheduledAt: LATER, interviewerId: STAFF[0], panelMemberIds: [STAFF[1]] }, STAFF[0]);
            await vi.waitFor(() => expect(h.push).toHaveBeenCalledTimes(1));
            expect(lastPush().ids).toEqual([STAFF[1]]);
        });

        it('a new lead gets their own notice once, and the panel the move', async () => {
            await change({ scheduledAt: LATER, interviewerId: STAFF[2], panelMemberIds: [STAFF[1], STAFF[2]] });
            await vi.waitFor(() => expect(h.push).toHaveBeenCalledTimes(2));
            const calls = h.push.mock.calls as unknown as Array<[number[], { title: string }]>;
            expect(calls.map(([ids, p]) => [p.title, ids])).toEqual([['Interview Assigned', [STAFF[2]]], ['Interview moved', [STAFF[1]]]]);
        });
    });

    it('updateInterviewInterviewer notifies the new lead the same way', async () => {
        h.rows.hr_applications = [{ id: 'app-1', organization_id: ORG }];
        h.rows.hr_interviews = [{ id: 'int-1', application_id: 'app-1', interviewer_id: STAFF[0], application: { organization_id: ORG } }];
        await updateInterviewInterviewer('int-1', STAFF[1], RECRUITER, ORG);
        const { ids, payload, org } = lastPush();
        expect(org).toBe(ORG);
        expect(ids).toEqual([STAFF[1]]);
        expect(payload.notice).toEqual({ category: 'work', source: 'hr', sourceId: 'int-1', link: 'hr' });
    });
});

describe('assignRecruiter — the single-recipient row carries the same subject', () => {
    // Through notify(), generic and quiet: names who gave it, never the case by any part of its id; bell only; a personal
    // notice signals nobody.
    it('notify gets category work, the case subject, generic words naming who, no push, no signal', async () => {
        h.rows.hr_applications = [{ id: 'app-1', organization_id: ORG }];
        await assignRecruiter('app-1', STAFF[0], RECRUITER, ORG);
        expect(h.createNotification).not.toHaveBeenCalled();
        expect(h.notify).toHaveBeenCalledTimes(1);
        const [input] = h.notify.mock.calls[0] as unknown as [Record<string, unknown>];
        expect(input).toMatchObject({
            organizationId: ORG, to: { users: [STAFF[0]] }, kind: 'fyi', category: 'work', source: 'hr_case', sourceId: 'app-1',
            title: 'A case was given to you', body: 'By Recruiter', push: false, signal: 'none',
        });
        expect(`${input.title} ${input.body}`).not.toMatch(/APP|app-1/);
    });
    it('a case given to yourself tells nobody', async () => {
        h.rows.hr_applications = [{ id: 'app-1', organization_id: ORG }];
        await assignRecruiter('app-1', RECRUITER, RECRUITER, ORG);
        expect(h.notify).not.toHaveBeenCalled();
    });
});
