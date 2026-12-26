// The row-store fake of the service client (./upliftRowStore) with helpers to seed orgs, profiles, public pages and
// relationships, every broadcast captured with its org, and a per-table failure switch (a strict reader must throw,
// never answer a default).
import { makeRowStore, type RowStore, type Row } from './upliftRowStore';

/** Org ids as uuids (the directory's cursor checks the shape). */
export const orgId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const US = orgId(1);

export const face = {
    store: null as unknown as RowStore,
    broadcasts: [] as Array<{ org: string; event: string; payload: Record<string, unknown> }>,
    /** Tables whose every call answers an error. */
    failing: new Set<string>(),
};

export function resetFaceWorld(): RowStore {
    const store = makeRowStore({
        organizations: [], org_directory_profiles: [], settings: [], org_alliances: [], announcements: [],
        hr_job_postings: [], hr_settings: [],
    });
    store.fail = (call) => (face.failing.has(call.table) ? { code: 'XX000', message: 'the read failed' } : null);
    face.store = store;
    face.broadcasts = [];
    face.failing = new Set();
    return store;
}

export const rows = (t: string): Row[] => face.store.tables[t] ?? [];

export function seedOrg(id: string, slug: string, opts: { name?: string; memberCount?: number | null } = {}): void {
    rows('organizations').push({
        id, slug, name: opts.name ?? slug, member_count: opts.memberCount === undefined ? 10 : opts.memberCount,
        subscription_status: 'active', suspended_at: null,
    });
}

export function seedProfile(org: string, over: Row = {}): Row {
    const row: Row = {
        organization_id: org, display_name: `Org ${org.slice(-2)}`, description: null, logo_url: null, banner_url: null,
        focus_areas: [], recruitment_status: 'Closed', is_listed: false, rsi_org_url: null, discord_invite_url: null,
        accepts_diplomatic_messages: false, member_count_display: 0, ...over,
    };
    rows('org_directory_profiles').push(row);
    return row;
}

export function seedSetting(org: string, key: string, value: Record<string, unknown>): void {
    rows('settings').push({ organization_id: org, key, value });
}

export function seedPair(a: string, b: string, status: 'Pending' | 'Active' | 'Dissolved', over: Row = {}): void {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    rows('org_alliances').push({ id: `pair-${lo.slice(-2)}-${hi.slice(-2)}-${status}`, org_a_id: lo, org_b_id: hi, type: 'Alliance', status, initiated_by: a, ...over });
}

/** Every write verb that touched `table`. */
export const writesTo = (table: string) => face.store.writes().filter((c) => c.table === table);

export const supabaseServerMock = () => ({
    supabase: {
        from: (t: string) => (face.store.client as unknown as { from: (t: string) => unknown }).from(t),
        rpc: async (fn: string) => ({ data: null, error: { code: '42883', message: `no fake for ${fn}` } }),
        channel: () => ({ subscribe: () => undefined, send: () => undefined }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
});

export const commonOverrides = () => ({
    broadcastToOrg: (org: string, event: string, payload: Record<string, unknown>) => { face.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
});
