import { describe, it, expect, beforeEach, vi } from 'vitest';

// An application's own log line after an act that has committed is best-effort. The log insert refused under
// createHRInterview or assignRecruiter: the act is done and answered so, its notice and signal follow, and one log line
// carries the code and the application's id alone. hr:add_log (addApplicationLog itself) stays strict: refused in our words.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    refuseLogInsert: false,
    push: vi.fn(async () => undefined),
    pushPerm: vi.fn(async () => undefined),
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    broadcast: vi.fn(),
    warns: [] as Array<[string, Record<string, unknown> | undefined]>,
}));

vi.mock('../lib/log.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const logger: Record<string, unknown> = {
        debug: () => {}, info: () => {}, error: () => {},
        warn: (msg: string, fields?: Record<string, unknown>) => { h.warns.push([msg, fields]); },
    };
    logger.child = () => logger;
    return { ...real, log: logger };
});

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;
        let headCount = false;
        const matched = () => (h.rows[table] || []).filter(r => eqs.every(([c, v]) => r[c] === v));
        const settle = () => {
            if (verb === 'insert') {
                if (table === 'hr_application_logs' && h.refuseLogInsert) {
                    return { data: null, error: { code: '42501', message: 'new row violates row-level security policy for table "hr_application_logs"' } };
                }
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
            single: async () => { const r = settle(); return { data: r.data?.[0] ?? null, error: r.error ?? null }; },
            maybeSingle: async () => { const r = settle(); return { data: r.data?.[0] ?? null, error: r.error ?? null }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        // As the real one: the error's message never leaves; the caller's words are thrown.
        handleSupabaseError: ({ error, message }: { error?: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: h.broadcast,
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({ admin: { id: 9, name: 'Admin' } }),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});
vi.mock('../lib/push.js', () => ({ sendPushToUsers: h.push, sendPushToPermission: h.pushPerm }));
vi.mock('../lib/db/notifications.js', () => ({ createNotification: vi.fn(async () => null), notify: h.notify }));
vi.mock('../lib/db/hrInterviews', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    assertSeatsMayWork: async () => undefined,
}));

import { createHRInterview, assignRecruiter, addApplicationLog } from '../lib/db/hr';

const ORG = 'org-1';
const RECRUITER = 5;
const STAFF = [20, 21];

beforeEach(() => {
    h.push.mockClear(); h.notify.mockClear(); h.broadcast.mockClear();
    h.warns = [];
    h.refuseLogInsert = true;
    h.rows = {
        users: [
            ...STAFF.map(id => ({ id, organization_id: ORG, role_id: 7, name: `Staff ${id}` })),
            { id: RECRUITER, organization_id: ORG, role_id: 7, name: 'Recruiter' },
        ],
        hr_applications: [{ id: 'app-1', organization_id: ORG }],
        hr_application_logs: [],
        hr_interviews: [],
        hr_interview_panel: [],
    };
});

const logLines = () => h.warns.filter(([msg]) => msg === 'application log line: not written after the act');

describe("an act's own log line refused after the act committed", () => {
    it('createHRInterview: the interview is made and answered, its notice and signal follow, one code-only line', async () => {
        const row = await createHRInterview({
            applicationId: 'app-1', interviewerId: STAFF[0], panelMemberIds: [STAFF[1]], templateId: null,
            scheduledAt: '2026-10-01T10:00:00Z', userId: RECRUITER, organizationId: ORG,
        } as never);
        expect(row.id).toBe('hr_interviews-1');
        expect(h.rows.hr_interviews).toHaveLength(1);
        expect(h.rows.hr_application_logs).toEqual([]);
        expect(h.push).toHaveBeenCalledTimes(1);
        expect(h.broadcast).toHaveBeenCalledWith(ORG, 'hr_update', expect.anything());
        expect(logLines()).toEqual([['application log line: not written after the act', { organizationId: ORG, applicationId: 'app-1', code: 'Error' }]]);
        expect(JSON.stringify(h.warns)).not.toContain('row-level security');
    });

    it('assignRecruiter: assigned and answered, the notice and signal follow, one code-only line', async () => {
        await expect(assignRecruiter('app-1', STAFF[0], RECRUITER, ORG)).resolves.toBeUndefined();
        expect(h.notify).toHaveBeenCalledTimes(1);
        expect(h.broadcast).toHaveBeenCalledWith(ORG, 'hr_update', expect.anything());
        expect(logLines()).toHaveLength(1);
        expect(logLines()[0][1]).toEqual({ organizationId: ORG, applicationId: 'app-1', code: 'Error' });
    });

    it('hr:add_log (the note is the act): refused in our words as today', async () => {
        await expect(addApplicationLog('app-1', 'NOTE', 'Called the applicant.', RECRUITER, ORG)).rejects.toThrow('Failed to add the log entry');
        expect(logLines()).toEqual([]);
    });

    it('a landing line: written, nothing logged', async () => {
        h.refuseLogInsert = false;
        await assignRecruiter('app-1', STAFF[0], RECRUITER, ORG);
        expect(h.rows.hr_application_logs).toHaveLength(1);
        expect(logLines()).toEqual([]);
    });
});
