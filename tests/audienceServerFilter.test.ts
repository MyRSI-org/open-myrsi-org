import { describe, it, expect, vi, beforeEach } from 'vitest';

// Phase 1.5 — server-side `audience` filtering for announcements.
//
// THE LEAK (pre-fix): getExternalToolsState / getAnnouncementsState returned EVERY
// tool/announcement row (with its full `audience` array) to every org member; the
// audience visibility was enforced ONLY in the React client (ExternalToolsView ~17:
// `tool.audience.includes(currentUser.role)`, DashboardView ~562:
// `announcement.audience.includes(currentUser.role)` + the Member→Dispatcher widening).
// The server uses the service-role key (RLS bypassed) and is the only real boundary,
// so an above-audience row was directly extractable from the raw /api/query response.
//
// THE FIX: thread the authed caller into both helpers and drop rows the caller's role
// is not in — a STRICT mirror of the client gate (never wider). These tests pin both
// directions: out-of-audience rows are absent, in-audience + the Member→Dispatcher
// widening rows are present, and the no-viewer (public SSR) path stays unfiltered.
//
// MANAGE BYPASS (Phase 1.5 follow-up): the management tabs share the SAME data
// source as the member-facing views (NoticesManagementTab / ExternalToolsManagementTab),
// so an audience filter with no manage bypass over-restricts — admins could no longer
// SEE the Client/Member-audience rows they are supposed to manage. The bypass returns
// the UNFILTERED set to a viewer holding the resource's management permission
// (announcements → 'admin:config:notices'; external_tools → 'admin:config:tools'),
// mirroring intel:manage / operations:manage. The filter is fail-closed, so this only
// RESTORES management visibility — non-managers stay audience-filtered by role.
//
// Mocking: both helpers reach the DB through the singleton `supabase` from
// lib/db/common — a chainable builder whose terminal await resolves to { data, error }.
// getAnnouncementsState ends `...order(...).limit(100)` (awaited); getExternalToolsState
// ends `await query` after `.eq(...)`. The builder is a thenable so BOTH shapes resolve.
// `from(table)` selects which canned row set the await yields, so one builder serves both.

const h = vi.hoisted(() => ({
    // Rows the next await resolves to, keyed by the table passed to from().
    rowsByTable: {} as Record<string, Record<string, unknown>[]>,
    /** The org's system Client role cannot be placed (the two Client readings differ only then). */
    unplaced: false,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const resolve = () => Promise.resolve({ data: h.rowsByTable[table] ?? [], error: null });
        const builder: any = {
            select: () => builder,
            eq: () => builder,
            // The notice read's SQL filters are IGNORED here (every read returns the table), so the in-memory rule is
            // what these cases prove; tests/noticeWindow.test.ts drives a fake that honours them.
            overlaps: () => builder,
            or: () => builder,
            lte: () => builder,
            order: () => builder,
            limit: () => builder,
            // Make the builder awaitable: `await query` and `await query.order().limit()`
            // both hit then().
            then: (onF: any, onR: any) => resolve().then(onF, onR),
        };
        return builder;
    };
    const supabase: any = { from: (table: string) => makeBuilder(table) };
    return {
        supabase,
        handleSupabaseError: () => {},
        getSystemRoles: async () => [],
        // The system Client role is id 9 here (the real test is the role id, lib/db/common isClientCaller).
        isClientCaller: async (_o: string, u: { roleId?: number | null } | null | undefined) => h.unplaced || !u || u.roleId === 9,
        placedClientRoleId: async () => (h.unplaced ? null : 9),
        // The fail-open reading (platform text only): unplaced, a staff view permission reads as staff.
        isClientCallerFailOpen: async (_o: string, u: { roleId?: number | null; permissions?: string[] } | null | undefined) =>
            !u || u.roleId === 9 || (h.unplaced && !(u.permissions ?? []).includes('operations:view')),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
        broadcastToOrg: () => {},
        safeFetch: async () => [],
    };
});

import { getExternalToolsState, getAnnouncementsState } from '../lib/db';

const ORG = 'org-1';

beforeEach(() => {
    h.rowsByTable = {};
    h.unplaced = false;
});


describe('getExternalToolsState: the v15 tier list reads as nothing', () => {
    it('a tier word reaches no tier, and an editor still reads the row', async () => {
        h.rowsByTable['external_tools'] = [
            { id: 1, title: 'Old', description: '', url: 'https://x/o', icon: '', audience: ['Member', 'Dispatcher', 'Admin'], category: null, sort_order: 0 },
            { id: 2, title: 'New', description: '', url: 'https://x/n', icon: '', audience: ['everyone'], category: null, sort_order: 0 },
        ];
        const read = async (v: { roleId?: number; permissions?: string[] }) => ((await getExternalToolsState(ORG, v)).externalTools ?? []).map(t => t.id);
        expect(await read({ roleId: 2, permissions: [] })).toEqual([2]);
        expect((await read({ roleId: 4, permissions: ['admin:config:tools'] })).sort()).toEqual([1, 2]);
        expect(await read({ roleId: 9, permissions: ['admin:config:tools'] })).toEqual([]);
    });
});

// --- announcements --------------------------------------------------------

// The audience words are read off the viewer's PERMISSIONS (lib/orgNotices noticeAudiencesOf), never `role`: Admin is
// admin:access, Dispatcher request:dispatch / request:triage, Member request:accept / user:toggle_duty, none of them a
// Client. Since an Admin also gets the Members' notices.
const CLIENT = { role: 'Client', permissions: [] as string[] };
const MEMBER = { role: 'Member', permissions: ['request:accept', 'operations:view'] };
const DISPATCHER = { role: 'Dispatcher', permissions: ['request:dispatch', 'request:accept'] };
const ADMIN = { role: 'Admin', permissions: ['admin:access', 'request:dispatch', 'request:accept'] };

describe('getAnnouncementsState — server-side audience filter (mirrors DashboardView gate)', () => {
    const anns = [
        { id: 'a-client', publish_date: '2026-01-05T00:00:00Z', title: 'Client Notice', body: '', author: 'Sys', type: 'Information', audience: ['Client'], expiry_date: null, organization_id: ORG },
        { id: 'a-admin', publish_date: '2026-01-04T00:00:00Z', title: 'Admin Notice', body: '', author: 'Sys', type: 'Information', audience: ['Admin'], expiry_date: null, organization_id: ORG },
        { id: 'a-member', publish_date: '2026-01-03T00:00:00Z', title: 'Member Notice', body: '', author: 'Sys', type: 'Information', audience: ['Member'], expiry_date: null, organization_id: ORG },
        { id: 'a-loginscreen', publish_date: '2026-01-02T00:00:00Z', title: 'Login Notice', body: '', author: 'Sys', type: 'Information', audience: ['Login Screen'], expiry_date: null, organization_id: ORG },
        { id: 'a-empty', publish_date: '2026-01-01T00:00:00Z', title: 'Orphan Notice', body: '', author: 'Sys', type: 'Information', audience: [], expiry_date: null, organization_id: ORG },
    ];

    const idsFor = async (viewer: { role?: string; permissions?: string[] } | null | undefined) => {
        h.rowsByTable['announcements'] = anns.map(a => ({ ...a }));
        const { announcements } = await getAnnouncementsState(ORG, viewer ?? undefined);
        return announcements.map(a => a.id);
    };

    it('a Client does NOT receive an Admin-only or Member-only notice; DOES receive a Client notice', async () => {
        const ids = await idsFor(CLIENT);
        expect(ids).toContain('a-client');
        expect(ids).not.toContain('a-admin');
        expect(ids).not.toContain('a-member');
        expect(ids).not.toContain('a-loginscreen');
        expect(ids).not.toContain('a-empty');
    });

    it('a Member receives a Member notice but NOT an Admin/Client notice', async () => {
        const ids = await idsFor(MEMBER);
        expect(ids).toContain('a-member');
        expect(ids).not.toContain('a-admin');
        expect(ids).not.toContain('a-client');
    });

    it('a Dispatcher ALSO receives a Member-audience notice (the one documented widening)', async () => {
        const ids = await idsFor(DISPATCHER);
        // Dispatcher is a member with extra perms; the notice modal has no Dispatcher
        // option, so Member-audience notices must reach Dispatchers (DashboardView ~564).
        expect(ids).toContain('a-member');
        // ...but a Dispatcher must NOT inherit Client/Admin/Login-only notices.
        expect(ids).not.toContain('a-client');
        expect(ids).not.toContain('a-admin');
        expect(ids).not.toContain('a-loginscreen');
    });

    it('a NON-manager Admin (admin:access, no admin:config:notices) gets the Admin AND the Member notices (2026-10-06), and is STILL audience-filtered', async () => {
        const ids = await idsFor(ADMIN);
        expect(ids).toContain('a-admin');
        // Whoever receives Admin notices also receives Member notices.
        expect(ids).toContain('a-member');
        // Only the admin:config:notices *permission* grants the manage bypass (next test).
        expect(ids).not.toContain('a-client');
        expect(ids).not.toContain('a-loginscreen');
        expect(ids).not.toContain('a-empty');
    });

    it('the derived `role` decides nothing: an "Admin" role word with no admin:access is not an Admin reader, and a viewer with no permission list reads the Client audience only', async () => {
        const named = await idsFor({ role: 'Admin', permissions: ['request:accept'] });
        expect(named).toContain('a-member');
        expect(named).not.toContain('a-admin');
        const bare = await idsFor({ role: 'Admin' });
        expect(bare).toEqual(['a-client']);
    });

    it('MANAGE BYPASS: a viewer WITH admin:config:notices receives ALL announcements (incl. Client/Member/Login/empty-audience) so the management tab can manage them', async () => {
        // NoticesManagementTab shares this data source and must see every audience's
        // notices. Revert the bypass in getAnnouncementsState and this assertion goes
        // RED (the role filter drops a-client/a-member/a-loginscreen/a-empty).
        const ids = await idsFor({ role: 'Admin', permissions: ['admin:config:notices'] });
        expect(ids).toEqual(
            expect.arrayContaining(['a-client', 'a-admin', 'a-member', 'a-loginscreen', 'a-empty']),
        );
        expect(ids).toHaveLength(anns.length);
    });

    it('no viewer (public SSR path) returns rows UNFILTERED so the Login-Screen filter still works', async () => {
        const ids = await idsFor(undefined);
        // The public SSR caller (api/index.ts) passes no viewer and applies its own
        // `audience.includes('Login Screen')` filter on the FULL set — so the unfiltered
        // return is load-bearing for that path.
        expect(ids).toEqual(expect.arrayContaining(['a-client', 'a-admin', 'a-member', 'a-loginscreen', 'a-empty']));
        expect(ids).toHaveLength(anns.length);
    });
});

// The client home signs every notice with the org's name, so a Client's read carries no poster. The system Client
// ROLE ID decides (id 9 in this file's mock), never the role name.
describe('getAnnouncementsState: a Client never receives the poster', () => {
    const rows = () => [
        { id: 'a-client', publish_date: '2026-01-05T00:00:00Z', title: 'Client Notice', body: '', author: 'Mira Sovik', type: 'Information', audience: ['Client', 'Member'], expiry_date: null, organization_id: ORG },
    ];
    const authorsFor = async (viewer: { role?: string; roleId?: number; permissions?: string[] }) => {
        h.rowsByTable['announcements'] = rows();
        const { announcements } = await getAnnouncementsState(ORG, viewer);
        return announcements.map(a => a.author);
    };

    it('a Client gets the notice with no author', async () => {
        expect(await authorsFor({ role: 'Client', roleId: 9, permissions: [] })).toEqual(['']);
    });

    it('a member with staff permissions keeps the poster', async () => {
        expect(await authorsFor({ role: 'Member', roleId: 3, permissions: ['request:accept', 'operations:view'] })).toEqual(['Mira Sovik']);
        // A member whose role is NAMED Client but is not the system Client role is not stripped by name.
        expect(await authorsFor({ role: 'Client', roleId: 4, permissions: [] })).toEqual(['Mira Sovik']);
    });

    it('while the Client role cannot be placed, every reader is read as a Client (fail closed): the Client audience alone, no poster, no manage bypass', async () => {
        h.unplaced = true;
        expect(await authorsFor({ role: 'Member', roleId: 3, permissions: ['request:accept', 'operations:view'] })).toEqual(['']);
        expect(await authorsFor({ role: 'Admin', roleId: 1, permissions: ['admin:config:notices'] })).toEqual(['']);
        h.rowsByTable['announcements'] = [
            ...rows(),
            { id: 'a-member', publish_date: '2026-01-04T00:00:00Z', title: 'Member Notice', body: '', author: 'Mira Sovik', type: 'Information', audience: ['Member'], expiry_date: null, organization_id: ORG },
        ];
        const { announcements } = await getAnnouncementsState(ORG, { role: 'Admin', roleId: 1, permissions: ['admin:config:notices', 'request:accept'] });
        expect(announcements.map((a) => a.id)).toEqual(['a-client']);
    });

    it('a notice manager keeps the poster', async () => {
        expect(await authorsFor({ role: 'Admin', roleId: 1, permissions: ['admin:config:notices'] })).toEqual(['Mira Sovik']);
    });
});

describe('getAnnouncementsState: a role read that fails', () => {
    it('strips the poster (fail closed) and still returns the Client audience\'s notices', async () => {
        const common = await import('../lib/db/common');
        const spy = vi.spyOn(common, 'isClientCaller').mockRejectedValueOnce(new Error('socket hang up'));
        h.rowsByTable['announcements'] = [
            { id: 'a-m', publish_date: '2026-01-05T00:00:00Z', title: 'Member Notice', body: '', author: 'Mira Sovik', type: 'Information', audience: ['Member', 'Client'], expiry_date: null, organization_id: ORG },
        ];
        const { announcements } = await getAnnouncementsState(ORG, { role: 'Member', roleId: 3, permissions: ['request:accept', 'operations:view'] });
        expect(announcements.map(a => [a.id, a.author])).toEqual([['a-m', '']]);
        spy.mockRestore();
    });
});
