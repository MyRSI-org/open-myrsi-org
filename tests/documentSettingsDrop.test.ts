import { describe, it, expect, beforeEach, vi } from 'vitest';

// api/index.ts holds an org's three document settings for 30 s (tests/orgPublicDoorSsr.test.ts). Every writer of one of them
// drops that org's, and only that org's, so a new name, logo, share text or colour is on the next document. The real writers over
// a chainable Supabase stub. Mutant: any one drop taken out (its own case goes red).

const h = vi.hoisted(() => {
    const makeBuilder = (table: string) => {
        let op = 'select';
        let payload: unknown;
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'in', 'neq', 'not', 'is', 'order', 'limit', 'range', 'eq', 'delete']) b[m] = () => b;
        for (const m of ['upsert', 'insert', 'update']) b[m] = (p: unknown) => { op = m; payload = p; if (table === 'settings') h.onSettingsWrite(); return b; };
        const result = (): unknown => {
            if (table === 'roles' && op === 'upsert') return { data: (payload as Array<{ name: string }>).map((r, i) => ({ id: 10 + i, name: r.name })), error: null };
            if (table === 'permissions') return { data: [{ id: 1, name: 'admin:access' }], error: null };
            if (table === 'organizations') return { data: { name: 'Aurora Salvage' }, error: null };
            // A branding write is a compare-and-set that reads back the row it landed.
            if (table === 'settings' && (op === 'upsert' || op === 'update')) return { data: [{ key: 'brandingConfig' }], error: null };
            return { data: null, error: null };
        };
        b.single = async () => result();
        b.maybeSingle = async () => result();
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(result()).then(onF, onR);
        return b;
    };
    return { onSettingsWrite: () => undefined as void, supabase: { from: (t: string) => makeBuilder(t), rpc: async () => ({ data: null, error: null }) } };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

const { updateBrandingConfig, updateOpenGraphConfig, updateThemeConfig } = await import('../lib/db/system');
const { seedNewOrganization, resetOrgDefaults } = await import('../lib/db/seeder');
const { documentSettingsCacheKey, documentSettingsGeneration, DOCUMENT_SETTINGS_TTL_MS } = await import('../lib/db/publicCaches');
const { cache } = await import('../lib/cache');

beforeEach(() => {
    // A document rendered just as the row is written holds the old settings: the drop comes after the write, or it stays.
    h.onSettingsWrite = () => cache.set(documentSettingsCacheKey('org-1'), { brandingConfig: { name: 'Old' } }, DOCUMENT_SETTINGS_TTL_MS);
    h.onSettingsWrite();
    cache.set(documentSettingsCacheKey('org-2'), { brandingConfig: { name: 'Other' } }, DOCUMENT_SETTINGS_TTL_MS);
});

describe('every writer of a document settings key drops what is held', () => {
    it.each([
        // The name and logo are Identity's; this writer keeps the sounds.
        ['updateBrandingConfig', () => updateBrandingConfig({ bootSoundUrl: 'https://snd.example.org/boot.mp3' }, 'org-1')],
        ['updateOpenGraphConfig', () => updateOpenGraphConfig({ title: 'New' }, 'org-1')],
        ['updateThemeConfig', () => updateThemeConfig({ enabled: true, accent: '#7c3aed' }, 'org-1')],
        ['resetOrgDefaults', () => resetOrgDefaults('org-1')],
        ['seedNewOrganization', () => seedNewOrganization('org-1')],
    ] as Array<[string, () => Promise<unknown>]>)('%s', async (_name, write) => {
        const before = documentSettingsGeneration();
        await write();
        expect(cache.get(documentSettingsCacheKey('org-1'))).toBeUndefined();
        expect(documentSettingsGeneration()).toBeGreaterThan(before);
        expect(cache.get(documentSettingsCacheKey('org-2'))).toBeDefined();
    });
});
