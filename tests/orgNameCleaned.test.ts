import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeConsoleDb, type ConsoleDb } from './fixtures/consoleDb';

// The organisation's name is stored as it reads wherever it is written: the insert both org:create doors and support's
// provision run, and the branding save. A name with nothing to be seen is refused in words before anything is written. A
// branding save that does not change the stored name writes it back exactly as stored.
const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, args?: Record<string, unknown>) => h.db.client.rpc(fn, args) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { createOrganization, updateBrandingConfig, ORG_NAME_UNREADABLE_WORDS, BRANDING_NAME_LOGO_ELSEWHERE_WORDS } = await import('../lib/db/system');

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const OWNER = '00000000-0000-4000-8000-0000000000a1';
const LONG = 'L'.repeat(120);
const branding = () => h.db.rows('settings').find((r) => r.organization_id === ORG && r.key === 'brandingConfig')?.value as Record<string, unknown> | undefined;

beforeEach(() => {
    h.db = makeConsoleDb({
        organizations: [{ id: ORG, name: 'Lyra Rescue', slug: 'lyra', owner_id: OWNER, subscription_status: 'active' }],
        platform_banned_subdomains: [],
        settings: [{ organization_id: ORG, key: 'brandingConfig', value: { name: LONG, termsOfService: 'old' } }],
    });
});

describe('the organisation is made with its name as it reads', () => {
    it('a name of zero-width characters is refused in words and nothing is made', async () => {
        await expect(createOrganization('​‍⁠', 'fresh', OWNER)).rejects.toThrow(ORG_NAME_UNREADABLE_WORDS);
        expect(h.db.rows('organizations')).toHaveLength(1);
        expect(h.db.writes()).toEqual([]);
    });

    it('a name with a control character is stored cleaned', async () => {
        const made = await createOrganization('Night\u0007 Owls‮', 'fresh', OWNER);
        expect(made.name).toBe('Night Owls');
        expect(h.db.rows('organizations').find((r) => r.slug === 'fresh')?.name).toBe('Night Owls');
    });
});

describe('the branding save', () => {
    // The name is saved on Branding › Identity alone (saveBrandIdentity cleans it, tests/brandIdentitySave.test.ts); this save keeps
    // the stored name and refuses another, cleaned or not, in words with nothing written.
    it('a name that cleans to nothing is refused in words, and the stored name stands', async () => {
        await expect(updateBrandingConfig({ name: '​', termsOfService: 'new' }, ORG)).rejects.toThrow(BRANDING_NAME_LOGO_ELSEWHERE_WORDS);
        expect(branding()).toEqual({ name: LONG, termsOfService: 'old' });
    });

    it('a save that leaves a stored 120-character name untouched (Legal) writes it back whole', async () => {
        await updateBrandingConfig({ name: LONG, termsOfService: 'new' }, ORG);
        expect(branding()).toMatchObject({ name: LONG, termsOfService: 'new' });
    });

    it('a changed name is refused here (Identity cleans it), the stored one standing', async () => {
        await expect(updateBrandingConfig({ name: 'Night​ Owls', termsOfService: 'old' }, ORG)).rejects.toThrow(BRANDING_NAME_LOGO_ELSEWHERE_WORDS);
        expect(branding()?.name).toBe(LONG);
    });
});
