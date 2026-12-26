// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// The owner's Repair structure (resetOrgDefaults) puts the sounds, the duty timeout and the colour words back to their
// defaults, and keeps the name and the logo (set on Branding › Identity; a repair never undoes a rename), the terms of service
// and the duty mode. It writes by the revision compare-and-set, so a rename landing between its read and its write is never
// written over. The page's blob and another org's are untouched. The REAL seeder over the row store.
// =============================================================================

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => {}, registerSecurityEventSink: () => {} }));

const { resetOrgDefaults } = await import('../lib/db/seeder');

const ORG = '00000000-0000-4000-8000-0000000000c5';
const OTHER = '00000000-0000-4000-8000-0000000000c6';
const BRANDING = {
    name: 'Crimson Ops', iconUrl: '/media/org/crimson.png', dutyMode: 'elements', termsOfService: '<p>Our rules.</p>',
    dutyTimeoutMinutes: 90, bootSoundUrl: 'https://snd.example.org/boot.mp3', eamTone: 'builtin', loginTitle: 'Welcome back', rev: 5,
};
const PAGE = { enabled: true, motto: 'We answer', tags: ['Salvage'], rev: 2 };
let store: RowStore;

function world(branding: Row = BRANDING): void {
    store = makeRowStore({
        permissions: [{ id: 1, name: 'admin:access', description: 'x', category: 'System' }],
        roles: [], role_permissions: [], users: [], service_types: [], security_clearances: [], ranks: [], specialization_tags: [],
        certifications: [], commendations: [], units: [], radio_channels: [], hr_settings: [], hr_pipeline_stages: [], org_alliances: [],
        organizations: [{ id: ORG, name: 'Crimson Account', slug: 'crimson' }, { id: OTHER, name: 'Other', slug: 'other' }],
        settings: [
            { organization_id: ORG, key: 'brandingConfig', value: structuredClone(branding) },
            { organization_id: ORG, key: 'publicPageConfig', value: structuredClone(PAGE) },
            { organization_id: OTHER, key: 'brandingConfig', value: { name: 'Other', bootSoundUrl: 'https://snd.example.org/other.mp3', rev: 1 } },
        ],
        org_directory_profiles: [{ organization_id: ORG, display_name: 'Crimson Ops', is_listed: false }],
    });
    h.store = store as unknown as typeof h.store;
}
const blob = (key: string, o = ORG) => store.tables.settings.find((r) => r.organization_id === o && r.key === key)?.value as Row | undefined;

beforeEach(() => world());

describe("the owner's Repair structure keeps the identity", () => {
    it('keeps name, logo, duty mode, terms and the sounds of its own; resets the duty timeout; drops the EAM tone and the sign-in words', async () => {
        const other = JSON.stringify(blob('brandingConfig', OTHER));
        await expect(resetOrgDefaults(ORG)).resolves.toEqual({ success: true });
        const b = blob('brandingConfig')!;
        expect(b).toMatchObject({ name: 'Crimson Ops', iconUrl: '/media/org/crimson.png', dutyMode: 'elements', termsOfService: '<p>Our rules.</p>' });
        expect(b.dutyTimeoutMinutes).toBe(30);
        expect(b.bootSoundUrl).toBe(BRANDING.bootSoundUrl);
        // A sound the org never set stays unset: nothing is linked from another site for it
        expect(b).not.toHaveProperty('newRequestSoundUrl');
        expect(b).not.toHaveProperty('eamTone');
        expect(b).not.toHaveProperty('loginTitle');
        expect(b.rev).toBe(6);
        expect(blob('publicPageConfig')).toEqual(PAGE);
        expect(JSON.stringify(blob('brandingConfig', OTHER))).toBe(other);
    });

    it('writes at the revision it read: a rename landing in between is kept', async () => {
        let bumped = false;
        store.fail = (call) => {
            if (!bumped && call.table === 'settings' && call.verb === 'update' && call.preds.some((p) => p.val === 'brandingConfig')) {
                bumped = true;
                const row = store.tables.settings.find((r) => r.organization_id === ORG && r.key === 'brandingConfig')!;
                row.value = { ...(row.value as Row), name: 'Renamed meanwhile', rev: 8 };
            }
            return null;
        };
        await resetOrgDefaults(ORG);
        expect(blob('brandingConfig')).toMatchObject({ name: 'Renamed meanwhile', dutyTimeoutMinutes: 30, rev: 9 });
    });

    it('no name or logo stored: the account name and the default logo stand in', async () => {
        world({ dutyMode: 'off', rev: 1 });
        await resetOrgDefaults(ORG);
        expect(blob('brandingConfig')).toMatchObject({ name: 'Crimson Account', iconUrl: '/media/cross-swords.png', dutyMode: 'off' });
    });
});
