import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org's address for a link in its channel (lib/db/notificationRooms.ts readOrgAppUrl)
// =============================================================================
// Org-scoped (the settings row and the slug of THIS org only, so a dropped filter reads another org's address or two rows); systemConfig.appUrl through publicAppUrlOr, APP_URL before it; http or https, no other
// scheme; null on any read error, never a guess. The module never imports the lib/db.ts barrel: the barrel here throws on import, and the module still loads.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/roomsFakeDb').RoomsDbState }));

vi.mock('../lib/db.js', () => {
    throw new Error('lib/db/notificationRooms.ts imported the lib/db.ts barrel');
});
vi.mock('../lib/db/common.js', async () => {
    const { fakeRoomsSupabase } = await import('./fixtures/roomsFakeDb');
    return { supabase: { from: (t: string) => fakeRoomsSupabase(h.db).from(t) } };
});
// The senders' own modules (lib/discord.ts reaches the barrel through lib/secrets.ts): the rule is this module's edge.
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/discord.js', () => ({ enqueueChannelPost: async () => ({}), sendDiscordChannelMessage: async () => ({}) }));

const { roomsDbState, seedOrg } = await import('./fixtures/roomsFakeDb');
const { readOrgAppUrl } = await import('../lib/db/notificationRooms');

const A = '00000000-0000-4000-8000-0000000000b1';
const B = '00000000-0000-4000-8000-0000000000b2';

beforeEach(() => {
    h.db = roomsDbState();
    seedOrg(h.db, { id: A, slug: 'alpha', systemConfig: { appUrl: 'https://ops.alpha.myrsi.org/' } });
    seedOrg(h.db, { id: B, slug: 'bravo', systemConfig: { appUrl: 'https://ops.bravo.myrsi.org' } });
});

describe('readOrgAppUrl', () => {
    it('loaded without the barrel (the import above would have thrown)', () => {
        expect(typeof readOrgAppUrl).toBe('function');
    });

    it('is org-scoped: each org reads its own address, by its own id', async () => {
        expect(await readOrgAppUrl(A)).toBe('https://ops.alpha.myrsi.org');
        expect(await readOrgAppUrl(B)).toBe('https://ops.bravo.myrsi.org');
        expect(h.db.filters).toContainEqual({ table: 'settings', col: 'organization_id', val: A });
    });

    it('APP_URL wins over the saved address; with neither there is no address, never one guessed from the short name', async () => {
        vi.stubEnv('APP_URL', 'https://new.alpha.myrsi.org/');
        try { expect(await readOrgAppUrl(A)).toBe('https://new.alpha.myrsi.org'); } finally { vi.unstubAllEnvs(); }
        h.db = roomsDbState();
        seedOrg(h.db, { id: A, slug: 'alpha' });
        expect(await readOrgAppUrl(A)).toBeNull();
    });

    it('a script, a password or a leftover example is no address; plain http is one, for a server on the own network', async () => {
        for (const bad of ['javascript:alert(1)', 'https://user:pass@ops.myrsi.org', 'https://yourdomain.com']) {
            h.db = roomsDbState();
            seedOrg(h.db, { id: A, slug: 'alpha', systemConfig: { appUrl: bad } });
            expect(await readOrgAppUrl(A), bad).toBeNull();
        }
        h.db = roomsDbState();
        seedOrg(h.db, { id: A, slug: 'alpha', systemConfig: { appUrl: 'http://192.168.1.20:3000' } });
        expect(await readOrgAppUrl(A)).toBe('http://192.168.1.20:3000');
    });

    it('null on a read error', async () => {
        h.db.errors.add('settings');
        expect(await readOrgAppUrl(A)).toBeNull();
    });

    it('requires the org', async () => {
        await expect(readOrgAppUrl('')).rejects.toThrow(/organizationId is required/);
        await expect(readOrgAppUrl(undefined as unknown as string)).rejects.toThrow(/organizationId is required/);
    });
});
