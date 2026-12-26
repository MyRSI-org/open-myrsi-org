import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The release briefing's Client check FAILS CLOSED (lib/db/releaseNotices.ts getReleaseBriefing)
// =============================================================================
// Clients read no release notices, judged by the system Client ROLE ID. When that role cannot be
// placed (an org with no system roles and no role named Client, or a roles read that fails), the
// reader treats the viewer as a Client: the empty briefing and no notice row read, whatever staff
// permission the viewer holds. The old check fell back to "holds no staff view permission", which
// let a staff-permission holder read the notices of an org whose Client role is unplaceable.
//
// The REAL common.ts helpers run here (getSystemRoles, isClientCallerFailClosed, getOrgFeatures,
// safeFetch): only the Supabase client underneath them is a stub.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    reads: [] as string[],
    failRoles: false,
}));

function builder(table: string) {
    const filters: Array<[string, unknown]> = [];
    const settle = () => {
        h.reads.push(table);
        if (table === 'roles' && h.failRoles) return { data: null, error: { code: '08006', message: 'connection failure' } };
        const out = (h.rows[table] ?? []).filter(r => filters.every(([c, v]) => r[c] === v));
        return { data: out, error: null };
    };
    const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return b; },
        order: () => b,
        limit: () => b,
        maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
        then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(settle()).then(onF, onR),
    };
    return b;
}

vi.mock('../lib/supabaseServer', () => ({
    supabase: { from: (t: string) => builder(t) },
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/log', () => {
    const mk = (): Record<string, unknown> => ({
        debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, child: () => mk(),
    });
    return { log: mk(), refreshLogLevel: () => undefined };
});

const { getReleaseBriefing } = await import('../lib/db/releaseNotices');
const { RELEASE_KEY } = await import('../lib/version');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
const SELF = 8;
const MEMBER_ROLE = 12;
const SYSTEM_ROLES = [
    { id: 11, name: 'Client', is_system: true, organization_id: ORG },
    { id: 12, name: 'Member', is_system: true, organization_id: ORG },
    { id: 13, name: 'Dispatcher', is_system: true, organization_id: ORG },
    { id: 14, name: 'Admin', is_system: true, organization_id: ORG },
];
const NOTICE = {
    id: 'n-1', organization_id: ORG, version: RELEASE_KEY, module: 'fleet', key: 'k1', priority: 50,
    audience_permission: null, title: 'A title', body: 'A body.', link: null, link_label: null,
    action_source: null, action_id: null, created_at: '2026-09-23T10:00:00.000000+00:00',
};
// A staff view permission: the old fallback read this viewer as "not a Client".
const staffViewer = { id: SELF, roleId: MEMBER_ROLE, permissions: ['intel:view', 'operations:view'] };

beforeEach(() => {
    cache.clear();
    h.reads = [];
    h.failRoles = false;
    h.rows = {
        roles: [...SYSTEM_ROLES],
        users: [{ id: SELF, organization_id: ORG, release_seen_version: null, created_at: '2026-09-01T00:00:00.000000+00:00' }],
        release_notices: [{ ...NOTICE }],
        organizations: [{ id: ORG, features: { fleet: { enabled: true } } }],
        settings: [],
    };
});

describe('the release briefing when the Client role cannot be placed', () => {
    it('control: a placeable Client role, a member reads the notice', async () => {
        const b = await getReleaseBriefing(ORG, staffViewer);
        expect(b.notices.map(n => n.id)).toEqual(['n-1']);
    });

    it('control: the system Client role id reads nothing', async () => {
        const b = await getReleaseBriefing(ORG, { ...staffViewer, roleId: 11 });
        expect(b).toEqual({ version: RELEASE_KEY, seen: false, notices: [] });
        expect(h.reads).not.toContain('release_notices');
    });

    it('no system roles and no role named Client: a staff-permission holder reads nothing', async () => {
        h.rows.roles = [];
        const b = await getReleaseBriefing(ORG, staffViewer);
        expect(b).toEqual({ version: RELEASE_KEY, seen: false, notices: [] });
        expect(h.reads).not.toContain('release_notices');
        expect(h.reads).not.toContain('users');
    });

    it('a failed roles read: a staff-permission holder reads nothing', async () => {
        h.failRoles = true;
        const b = await getReleaseBriefing(ORG, staffViewer);
        expect(b.notices).toEqual([]);
        expect(h.reads).not.toContain('release_notices');
    });
});
