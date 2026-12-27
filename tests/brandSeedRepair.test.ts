// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, withDefaults, type RowStore, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// Who writes the move's record outside the step. A new org (the seeder) gets its Branding copy, unlisted, and the dismissed
// `moved` record with nothing in it, so its first Branding save and Our face's switches never wait on the move. A re-seed (the
// owner's Repair structure, and Database Tools › Repair where the roles are gone: both run seedNewOrganization) over an org WITH
// a profile row and no record writes neither, so the step still finds it unmoved and records what it holds; over an org with a
// live record it leaves the record exactly as stored. The REAL seeder over the row store.
// =============================================================================

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => {}, registerSecurityEventSink: () => {} }));

const { seedNewOrganization, resetOrgDefaults } = await import('../lib/db/seeder');
const { moveRecordOf } = await import('../lib/brandIdentity');

const ORG = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
let store: RowStore;

function world(extra: { profile?: Row; settings?: Row[] } = {}): void {
    store = makeRowStore({
        permissions: [1, 2, 3].map((id) => ({ id, name: id === 1 ? 'admin:access' : `test:perm${id}`, description: 'x', category: 'System' })),
        roles: [], role_permissions: [], users: [], service_types: [], security_clearances: [], ranks: [], specialization_tags: [],
        certifications: [], commendations: [], units: [], radio_channels: [], hr_settings: [], hr_pipeline_stages: [], org_alliances: [],
        organizations: [{ id: ORG, name: 'Crimson Account', slug: 'crimson' }, { id: OTHER, name: 'Other', slug: 'other' }],
        settings: [
            { organization_id: OTHER, key: 'brandingMove', value: { version: 1, rev: 3, state: 'moving', rows: [], cleanedTags: [], target: null } },
            ...(extra.settings ?? []),
        ],
        org_directory_profiles: [
            { organization_id: OTHER, display_name: 'Other', is_listed: true },
            ...(extra.profile ? [{ organization_id: ORG, ...extra.profile }] : []),
        ],
    });
    h.store = store as unknown as typeof h.store;
}
const move = (o = ORG) => store.tables.settings.find((r) => r.organization_id === o && r.key === 'brandingMove')?.value;
const profile = (o = ORG) => store.tables.org_directory_profiles.find((r) => r.organization_id === o);
const otherSnapshot = () => JSON.stringify([move(OTHER), profile(OTHER)]);

beforeEach(() => world());

describe('a new org', () => {
    it('gets its copy, unlisted, and the dismissed moved record with nothing in it', async () => {
        const before = otherSnapshot();
        await seedNewOrganization(ORG);
        const record = moveRecordOf(move());
        expect(record).toMatchObject({ state: 'moved', hadRow: false, rows: [], cleanedTags: [], target: null });
        expect(record!.dismissedAt).toEqual(expect.any(String));
        expect(profile()).toMatchObject({ is_listed: false, display_name: expect.any(String) });
        expect(profile()!.display_name).not.toBe('');
        expect(otherSnapshot()).toBe(before);
    });

    it('a second seed writes neither again', async () => {
        await seedNewOrganization(ORG);
        const once = JSON.stringify([move(), profile()]);
        await seedNewOrganization(ORG);
        expect(JSON.stringify([move(), profile()])).toBe(once);
    });
});

describe('a re-seed over an org the move has not reached', () => {
    const OLD_FACE = { display_name: 'Crimson Wing', description: 'Old card words', is_listed: true, focus_areas: ['Escort'] };

    it('the owner\'s Repair structure: no record, no copy written; the old face stays for the step to record', async () => {
        world({ profile: { ...OLD_FACE } });
        await resetOrgDefaults(ORG);
        expect(move()).toBeUndefined();
        expect(profile()).toEqual(withDefaults('org_directory_profiles', { organization_id: ORG, ...OLD_FACE }));
        expect(store.writes().filter((c) => c.table === 'org_directory_profiles')).toEqual([]);
    });

    it('the seed alone (Database Tools › Repair re-seeds through it): the same', async () => {
        world({ profile: { ...OLD_FACE } });
        await seedNewOrganization(ORG);
        expect(move()).toBeUndefined();
        expect(profile()).toEqual(withDefaults('org_directory_profiles', { organization_id: ORG, ...OLD_FACE }));
    });

    it('a live record is left exactly as stored', async () => {
        const live = { version: 1, rev: 4, state: 'moving', startedAt: '2026-12-08T09:00:00.000Z', movedAt: null, dismissedAt: null, hadRow: true, rows: [], cleanedTags: [], target: null };
        world({ profile: { ...OLD_FACE }, settings: [{ organization_id: ORG, key: 'brandingMove', value: structuredClone(live) }] });
        await resetOrgDefaults(ORG);
        expect(move()).toEqual(live);
        expect(profile()).toEqual(withDefaults('org_directory_profiles', { organization_id: ORG, ...OLD_FACE }));
    });
});
