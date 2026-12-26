// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Analytics counted on the SERVER, each figure under its own scope (lib/db/consoleAnalytics.ts).
//   - requests run under the request board's own scope: the org's for a board viewer ('org'), the viewer's own
//     otherwise ('yours'); a scope cut at its cap, or none, is unavailable — never a smaller number;
//   - operations are those ACTIVE now: the org's for operations:manage, else only the ones the viewer can see;
//   - clients only for admin:view:clients, open applications only for an HR case permission with HR on;
//   - a figure whose read failed is unavailable on its own.
// =============================================================================

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb, off: new Set<string>(), systemRoles: null as unknown }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isModuleOn: async (_o: string, k: string) => !h.off.has(k),
    getSystemRoles: async () => h.systemRoles,
}));

import { makeConsoleDb } from './fixtures/consoleDb';
import { getAdminAnalytics, analyticsBuckets, isAnalyticsRange } from '../lib/db/consoleAnalytics';
import { ServiceRequestStatus as S } from '../types';

const ORG = '00000000-0000-4000-8000-0000000000e9';
const OTHER = '00000000-0000-4000-8000-0000000000ea';
const NOW = Date.UTC(2026, 9, 3, 12, 0, 0);
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const BOARD = { isBoardViewer: true, orFilter: null };
const MINE = { isBoardViewer: false, orFilter: 'client_id.eq.6' };

const req = (id: string, over: Row): Row => ({ id, organization_id: ORG, client_id: 9, service_type: 'Rescue', status: S.Submitted, created_at: daysAgo(2), closed_at: null, ...over });
const viewer = (permissions: string[]) => ({ id: 6, permissions, clearanceLevel: { level: 2 }, limitingMarkers: [] as Array<{ id: number }> });

beforeEach(() => {
    h.off = new Set();
    h.systemRoles = { client: { id: 1 }, member: { id: 2 }, dispatcher: { id: 3 }, admin: { id: 4 } };
    h.db = makeConsoleDb({
        service_requests: [
            req('r1', { status: S.Success, closed_at: daysAgo(1) }),
            req('r2', { status: S.Failed, closed_at: daysAgo(1), service_type: 'Medical' }),
            req('r3', { status: S.Cancelled, closed_at: daysAgo(1), client_id: 6 }),
            req('r4', { status: S.InProgress, client_id: 6 }),
            req('r5', { status: S.Success, created_at: daysAgo(90), closed_at: daysAgo(89) }),
            req('r6', { organization_id: OTHER, status: S.Success, closed_at: daysAgo(1) }),
        ],
        service_types: [
            { id: 1, organization_id: ORG, name: 'Rescue', is_active: true },
            { id: 2, organization_id: ORG, name: 'Medical', is_active: true },
            { id: 3, organization_id: ORG, name: 'Refuel', is_active: true },
            { id: 4, organization_id: ORG, name: 'Retired', is_active: false },
        ],
        operations: [
            { id: 'o1', organization_id: ORG, status: 'Active', owner_id: 99, clearance_level: 1, name: 'open' },
            { id: 'o2', organization_id: ORG, status: 'Active', owner_id: 99, clearance_level: 3, name: 'above the viewer' },
            { id: 'o3', organization_id: ORG, status: 'Active', owner_id: 99, clearance_level: 0, name: 'marked' },
            { id: 'o4', organization_id: ORG, status: 'Planning', owner_id: 99, clearance_level: 0, name: 'not active' },
            { id: 'o5', organization_id: OTHER, status: 'Active', owner_id: 99, clearance_level: 0, name: 'theirs' },
            // published, not yet live: two start within 24 hours (one above the viewer), one in three days
            { id: 'o6', organization_id: ORG, status: 'Scheduled', owner_id: 99, clearance_level: 0, scheduled_start: new Date(NOW + 3 * 3_600_000).toISOString(), name: 'tonight' },
            { id: 'o7', organization_id: ORG, status: 'Scheduled', owner_id: 99, clearance_level: 0, scheduled_start: new Date(NOW + 3 * 86_400_000).toISOString(), name: 'later' },
            { id: 'o8', organization_id: ORG, status: 'Scheduled', owner_id: 99, clearance_level: 3, scheduled_start: new Date(NOW + 2 * 3_600_000).toISOString(), name: 'tonight, above the viewer' },
        ],
        operation_limiting_markers: [{ operation_id: 'o3', marker_id: 7 }],
        users: [
            { id: 6, organization_id: ORG, role_id: 3, created_at: daysAgo(400), deleted_at: null },
            { id: 20, organization_id: ORG, role_id: 1, created_at: daysAgo(3), deleted_at: null },
            { id: 21, organization_id: ORG, role_id: 1, created_at: daysAgo(200), deleted_at: null },
            { id: 22, organization_id: ORG, role_id: 1, created_at: daysAgo(3), deleted_at: daysAgo(1) },
            // departed, so on the Client role but not a client: neither clients figure counts it.
            { id: 23, organization_id: ORG, role_id: 1, created_at: daysAgo(3), deleted_at: null, departed_at: daysAgo(1) },
            { id: 30, organization_id: ORG, role_id: 2, created_at: daysAgo(3), deleted_at: null },
            { id: 31, organization_id: ORG, role_id: 2, created_at: daysAgo(40), deleted_at: null },
            { id: 40, organization_id: OTHER, role_id: 1, created_at: daysAgo(3), deleted_at: null },
        ],
        hr_applications: [
            { id: 'a1', organization_id: ORG, status: 'Applied' }, { id: 'a2', organization_id: ORG, status: 'On Hold' },
            { id: 'a3', organization_id: ORG, status: 'Rejected' }, { id: 'a4', organization_id: OTHER, status: 'Applied' },
        ],
    });
});

describe('ranges and buckets', () => {
    it('three ranges; 7d and 30d are UTC days ending today, 6m six calendar months', () => {
        expect(['7d', '30d', '6m'].every(isAnalyticsRange)).toBe(true);
        expect(['1y', '7', '', null].some(isAnalyticsRange)).toBe(false);
        const d7 = analyticsBuckets('7d', NOW);
        expect(d7.map((b) => b.key)).toEqual(['2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03']);
        expect(analyticsBuckets('30d', NOW)).toHaveLength(30);
        expect(analyticsBuckets('6m', NOW).map((b) => b.key)).toEqual(['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
    });
});

describe('requests — the board\'s own scope, said', () => {
    it('a board viewer: the org\'s requests in the range, by outcome and type', async () => {
        const a = await getAdminAnalytics(ORG, viewer([]), '30d', BOARD, NOW);
        expect(a.requests).toEqual({
            state: 'ok',
            data: expect.objectContaining({ scope: 'org', filed: 4, closed: 3, succeeded: 1, failed: 1, stoodDown: 1, typesNotRequested: ['Refuel'] }),
        });
        const data = a.requests.state === 'ok' ? a.requests.data : null;
        expect(data?.byType).toEqual([{ type: 'Rescue', count: 3 }, { type: 'Medical', count: 1 }]);
        expect(data?.activity.reduce((n, b) => n + b.filed, 0)).toBe(4);
    });

    // 1o draws mission outcomes in five words — in flight included — and stacks the activity by them.
    it('the requests filed in the range by what each came to, in total and per bucket (1o)', async () => {
        const a = await getAdminAnalytics(ORG, viewer([]), '30d', BOARD, NOW);
        const data = a.requests.state === 'ok' ? a.requests.data : null;
        expect(data?.outcomes).toEqual({ success: 1, active: 1, cancelled: 1, aborted: 0, failedOrRefused: 1 });
        const day = data?.activity.find((b) => b.bucket === '2026-10-01');
        expect(day).toEqual({ bucket: '2026-10-01', filed: 4, closed: 0, outcomes: { success: 1, active: 1, cancelled: 1, aborted: 0, failedOrRefused: 1 } });
        expect(data?.activity.every((b) => Object.values(b.outcomes).reduce((n, x) => n + x, 0) === b.filed)).toBe(true);
    });

    it('anyone else: only their own, and it says "yours"', async () => {
        const a = await getAdminAnalytics(ORG, viewer([]), '30d', MINE, NOW);
        expect(a.requests).toEqual({ state: 'ok', data: expect.objectContaining({ scope: 'yours', filed: 2, closed: 1, stoodDown: 1 }) });
    });

    it('no scope, or a scope cut at its cap, is unavailable — never a smaller number', async () => {
        expect((await getAdminAnalytics(ORG, viewer([]), '30d', null, NOW)).requests).toEqual({ state: 'unavailable' });
        expect((await getAdminAnalytics(ORG, viewer([]), '30d', { ...MINE, scopeSaturated: true }, NOW)).requests).toEqual({ state: 'unavailable' });
        expect(h.db.reads('service_requests')).toEqual([]);
    });

    it('a failed read takes the figure, not the page', async () => {
        h.db.fail = (c) => (c.table === 'service_requests' ? { code: '57014', message: 'timeout' } : null);
        const a = await getAdminAnalytics(ORG, viewer(['admin:view:clients']), '30d', BOARD, NOW);
        expect(a.requests).toEqual({ state: 'unavailable' });
        expect(a.clients?.state).toBe('ok');
        expect(a.memberJoins.state).toBe('ok');
    });
});

describe('operations — Active only, scoped', () => {
    it('operations:manage: the org\'s active operations, Planning not counted', async () => {
        const a = await getAdminAnalytics(ORG, viewer(['operations:view', 'operations:manage']), '7d', BOARD, NOW);
        expect(a.operations).toEqual({ state: 'ok', data: { scope: 'org', active: 3, startingSoon: 2 } });
    });

    it('operations:view alone: only the ones this viewer can see (clearance and markers)', async () => {
        const a = await getAdminAnalytics(ORG, viewer(['operations:view']), '7d', BOARD, NOW);
        expect(a.operations).toEqual({ state: 'ok', data: { scope: 'visible', active: 1, startingSoon: 1 } });
    });

    it('absent without operations:view, and while Operations is off', async () => {
        expect(await getAdminAnalytics(ORG, viewer([]), '7d', BOARD, NOW)).not.toHaveProperty('operations');
        h.off.add('operations');
        expect(await getAdminAnalytics(ORG, viewer(['operations:view', 'operations:manage']), '7d', BOARD, NOW)).not.toHaveProperty('operations');
    });
});

describe('clients, applications and member joins', () => {
    it('clients only for admin:view:clients: live Client-role members, and those who joined in the range', async () => {
        expect(await getAdminAnalytics(ORG, viewer([]), '30d', BOARD, NOW)).not.toHaveProperty('clients');
        const a = await getAdminAnalytics(ORG, viewer(['admin:view:clients']), '30d', BOARD, NOW);
        expect(a.clients).toEqual({ state: 'ok', data: { registered: 2, joinedInRange: 1 } });
    });

    it('open applications only for an HR case permission while HR is on', async () => {
        expect(await getAdminAnalytics(ORG, viewer(['hr:view']), '30d', BOARD, NOW)).not.toHaveProperty('applications');
        const a = await getAdminAnalytics(ORG, viewer(['hr:recruiter']), '30d', BOARD, NOW);
        expect(a.applications).toEqual({ state: 'ok', data: { open: 2 } });
        h.off.add('hr');
        expect(await getAdminAnalytics(ORG, viewer(['hr:recruiter']), '30d', BOARD, NOW)).not.toHaveProperty('applications');
    });

    it('member joins: six months, Clients and the departed aside', async () => {
        const a = await getAdminAnalytics(ORG, viewer([]), '7d', BOARD, NOW);
        expect(a.memberJoins).toEqual({ state: 'ok', data: [
            { month: '2026-05', joined: 0 }, { month: '2026-06', joined: 0 }, { month: '2026-07', joined: 0 },
            { month: '2026-08', joined: 1 }, { month: '2026-09', joined: 1 }, { month: '2026-10', joined: 0 },
        ] });
    });

    it('fails closed without an org', async () => {
        await expect(getAdminAnalytics('', viewer([]), '7d', BOARD, NOW)).rejects.toThrow('organizationId is required');
    });

    // Member joins kept every Client when the Client role could not be placed — a count with Clients in it.
    it('a Client role that cannot be placed makes the clients and member joins unavailable, never a count with Clients in it', async () => {
        h.systemRoles = { client: undefined, member: undefined, dispatcher: undefined, admin: undefined };
        const a = await getAdminAnalytics(ORG, viewer(['admin:view:clients']), '7d', BOARD, NOW);
        expect(a.memberJoins).toEqual({ state: 'unavailable' });
        expect(a.clients).toEqual({ state: 'unavailable' });
        expect(a.requests.state).toBe('ok');
    });
});
