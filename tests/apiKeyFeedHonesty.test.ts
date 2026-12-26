// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import type { RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// API keys and the v15 feed delete, on the writer
// =============================================================================
//   - createApiKey: an insert that failed is refused in words and no key is handed out (a 200 with a key never stored).
//   - listApiKeys: a key's last use and its making reach the console in the page's names (lastUsedAt, createdAt), and a
//     six-digit fingerprint of its hash tells two same-named keys apart; neither the hash nor any key material leaves.
//   - revokeApiKey: the key is confirmed in the caller's org before the write; another org's key is a SecurityDenial
//     (authz.cross_org.denied) and nothing is written, a malformed id a BadRequest.
//   - deleteTrustedFeed: its error is no longer discarded: a feed the database keeps is retired (key blanked), a failed write
//     is refused in words, nothing matched is not available. A feed is added with its key.

const h = vi.hoisted(() => ({ store: null as unknown as RowStore }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { makeRowStore } = await import('./fixtures/upliftRowStore');
const { createApiKey, listApiKeys, revokeApiKey, deleteTrustedFeed, addTrustedFeed, verifyApiKey, API_KEY_NOT_HERE_WORDS } = await import('../lib/db/system');
const { SecurityDenial, RenderableDenial, ApiKeyLookupFailed } = await import('../lib/errors');
const { refreshLogLevel } = await import('../lib/log');
const { BadRequest } = await import('../api/actions/badRequest');

const US = '11111111-1111-4111-8111-111111111111';
/** The member who makes a key: the dispatcher-forced caller. */
const MAKER = 7;
const THEM = '22222222-2222-4222-8222-222222222222';
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const OURS = id(1);
const OURS_TWIN = id(2);
const THEIRS = id(3);
const FEED = id(11);

const keyRow = (kid: string, org: string, label: string, raw: string, over: Record<string, unknown> = {}) => ({
    id: kid, organization_id: org, label, key_hash: sha(raw), created_at: '2026-10-01T00:00:00Z', last_used_at: null,
    revoked_at: null, revoked_by: null, alliance_id: null, scopes: ['feed'], ...over,
});

beforeEach(() => {
    h.store = makeRowStore({
        org_alliances: [],
        organizations: [{ id: US, name: 'Crimson Wing' }, { id: THEM, name: 'Azure Lantern' }],
        api_keys: [
            keyRow(OURS, US, 'Nine Tails', 'sk_first_key', { last_used_at: '2026-11-20T08:00:00Z' }),
            keyRow(OURS_TWIN, US, 'Nine Tails', 'sk_second_key'),
            keyRow(THEIRS, THEM, 'Theirs', 'sk_their_key'),
        ],
        trusted_intel_feeds: [{ id: FEED, organization_id: US, label: 'Red Wake', url: 'https://feed.redwake.example', api_key: 'enc:partner' }],
    });
});

const caught = async (p: Promise<unknown>): Promise<Error> => {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
};
const apiKeyWrites = () => h.store.writes().filter((c) => c.table === 'api_keys');

describe('createApiKey: a key that was not stored is never handed out', () => {
    // Sweep (recorded item): api:create_key's label was unchecked in type and length. Mutant: drop the check and these write.
    it.each([['missing', undefined], ['blank', '   '], ['a number', 42], ['an object', { label: 'x' }], ['81 characters', 'x'.repeat(81)]])('a %s label is a BadRequest in words, and nothing is written', async (_l, label) => {
        const err = await caught(createApiKey(label, US, MAKER));
        expect(err).toBeInstanceOf(BadRequest);
        expect(err.message).toBe('Give the key a name of up to 80 characters.');
        expect(apiKeyWrites()).toEqual([]);
    });

    it('the label is stored trimmed, 80 characters allowed', async () => {
        expect((await createApiKey('  Red Wake  ', US, MAKER)).label).toBe('Red Wake');
        expect((await createApiKey('y'.repeat(80), US, MAKER)).label).toBe('y'.repeat(80));
    });

    it('a failed insert is refused in words, with no key in the answer', async () => {
        h.store.fail = (c) => (c.table === 'api_keys' && c.verb === 'insert' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const err = await caught(createApiKey('Red Wake', US, MAKER));
        expect(err.message).toBe('The key was not created. Try again.');
        expect(JSON.stringify(err)).not.toContain('sk_');
    });

    it('a stored key is answered once, with its fingerprint: six digits of its own hash, never the hash', async () => {
        const made = await createApiKey('Red Wake', US, MAKER);
        // Sweep (backlog: 96-bit manual keys): 256 bits, as the alliance minter. Mutant: randomBytes(12) back, red here.
        expect(made.rawKey).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
        expect(made.fingerprint).toBe(sha(made.rawKey).slice(0, 6).toUpperCase());
        expect(JSON.stringify(made)).not.toContain(sha(made.rawKey));
    });

    // 066: a key records who made it. Mutant: drop created_by from the insert, or the maker check, and these go red.
    it('the key records its maker, the caller', async () => {
        const made = await createApiKey('Red Wake', US, MAKER);
        expect(h.store.tables.api_keys.find((r) => r.id === made.id)?.created_by).toBe(MAKER);
    });

    it.each([['no maker', undefined], ['a maker of 0', 0], ['a maker that is text', '7']])('%s is refused, and nothing is written', async (_l, maker) => {
        await expect(createApiKey('Red Wake', US, maker as number | undefined)).rejects.toThrow(/^createApiKey: the maker is required$/);
        expect(apiKeyWrites()).toEqual([]);
    });
});

describe('listApiKeys: last use, making and a fingerprint, in the page\'s names', () => {
    it('maps last_used_at and created_at, and tells two same-named keys apart by fingerprint', async () => {
        const keys = await listApiKeys(US);
        const first = keys.find((k) => k.id === OURS)!;
        const twin = keys.find((k) => k.id === OURS_TWIN)!;
        expect(first.lastUsedAt).toBe('2026-11-20T08:00:00Z');
        expect(first.createdAt).toBe('2026-10-01T00:00:00Z');
        expect(twin.lastUsedAt).toBeNull();
        expect(first.fingerprint).toBe(sha('sk_first_key').slice(0, 6).toUpperCase());
        expect(twin.fingerprint).toBe(sha('sk_second_key').slice(0, 6).toUpperCase());
        expect(first.fingerprint).not.toBe(twin.fingerprint);
        expect(keys.map((k) => k.id)).not.toContain(THEIRS);
    });

    it('carries no hash and no key material', async () => {
        const wire = JSON.stringify(await listApiKeys(US));
        expect(wire).not.toContain(sha('sk_first_key'));
        expect(wire).not.toContain('key_hash');
        expect(wire).not.toContain('sk_');
    });
});

describe('revokeApiKey: the key is confirmed in the caller\'s org first', () => {
    it('another org\'s key is a SecurityDenial (authz.cross_org.denied), and nothing is written', async () => {
        const err = await caught(revokeApiKey(THEIRS, US, 7));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        expect((err as InstanceType<typeof SecurityDenial>).auditFields).toEqual({ organizationId: US, keyId: THEIRS });
        expect(err.message).toBe(API_KEY_NOT_HERE_WORDS);
        expect(apiKeyWrites()).toEqual([]);
        expect(h.store.tables.api_keys.find((k) => k.id === THEIRS)!.revoked_at).toBeNull();
    });

    it('a key nobody holds is the same denial', async () => {
        const err = await caught(revokeApiKey(id(99), US, 7));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(apiKeyWrites()).toEqual([]);
    });

    it('a malformed id is a BadRequest (no audit line) and nothing is read or written', async () => {
        const err = await caught(revokeApiKey('k1; drop', US, 7));
        expect(err).toBeInstanceOf(BadRequest);
        expect(h.store.calls.filter((c) => c.table === 'api_keys')).toEqual([]);
    });

    it('this org\'s key is revoked, stamped with who did it', async () => {
        await revokeApiKey(OURS, US, 7);
        const row = h.store.tables.api_keys.find((k) => k.id === OURS)!;
        expect(row.revoked_at).toEqual(expect.any(String));
        expect(row.revoked_by).toBe(7);
    });
});

// Sweep (backlog: three dead 42703 fallbacks): a missing column is a failure like any other. verifyApiKey never takes the
// pre-migration shape (it authenticated without reading revocation), a revoke never falls back to a hard delete, and the
// list never drops its revoked filter. Mutants: each fallback put back goes red here.
describe('a missing column is a failure, never the pre-migration shape', () => {
    const missing = { code: '42703', message: 'column "revoked_at" does not exist' };
    // A fault is never read as a refusal (it was null, so the pull logged it as refused and quietly). Mutant: answer null
    // on the error again and this goes red.
    it('verifyApiKey THROWS ApiKeyLookupFailed and reads nothing more, naming no key; a revoked key is refused as before', async () => {
        // A missing column fails every statement on the table: the one check-and-stamp write, then the read.
        h.store.fail = (c) => (c.table === 'api_keys' ? missing : null);
        const prevLevel = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = 'debug';
        refreshLogLevel();
        const lines: string[] = [];
        const spy = vi.spyOn(process.stderr, 'write').mockImplementation((c: string | Uint8Array) => { lines.push(String(c)); return true; });
        let err: Error;
        try { err = await caught(verifyApiKey('sk_first_key', 'feed')); } finally {
            spy.mockRestore();
            process.env.LOG_LEVEL = prevLevel;
            refreshLogLevel();
        }
        expect(err).toBeInstanceOf(ApiKeyLookupFailed);
        const logged = lines.join('');
        expect(logged).toContain('api key lookup failed');
        expect(logged).toContain('42703');
        expect([err.message, logged].join(' ')).not.toMatch(/sk_first_key|revoked_at/);
        expect(logged).not.toContain(sha('sk_first_key'));
        expect(h.store.calls.filter((c) => c.table === 'api_keys').map((c) => c.verb)).toEqual(['update', 'select']);
        h.store.fail = () => null;
        h.store.tables.api_keys.find((k) => k.id === OURS)!.revoked_at = '2026-11-01T00:00:00Z';
        expect(await verifyApiKey('sk_first_key', 'feed')).toBeNull();
        expect(await verifyApiKey('sk_second_key', 'feed')).toMatchObject({ id: OURS_TWIN, organization_id: US });
    });

    it('a revoke that meets one throws and deletes nothing', async () => {
        h.store.fail = (c) => (c.table === 'api_keys' && c.verb === 'update' ? missing : null);
        await expect(revokeApiKey(OURS, US, 7)).rejects.toThrow('Failed to revoke API key');
        expect(h.store.writes().filter((c) => c.verb === 'delete')).toEqual([]);
        expect(h.store.tables.api_keys.find((k) => k.id === OURS)).toBeTruthy();
    });

    it('the list that meets one says it could not read them, never a list without the revoked filter', async () => {
        h.store.fail = (c) => (c.table === 'api_keys' && c.verb === 'select' ? missing : null);
        await expect(listApiKeys(US)).rejects.toThrow('The keys could not be read.');
    });
});

// The scopes a key carries are checked inside verifyApiKey, for the scope the door names (both doors, the feed route and
// the same-platform pull, name `feed`). Mutant: drop the check and the first two keys open the feed.
describe('verifyApiKey: a key opens only a door it is scoped for', () => {
    it('a key scoped for something else, or with no scopes it can read, is refused and not stamped as used', async () => {
        const keys = h.store.tables.api_keys;
        keys.find((k) => k.id === OURS)!.scopes = ['webhook'];
        keys.find((k) => k.id === OURS_TWIN)!.scopes = null;
        expect(await verifyApiKey('sk_first_key', 'feed')).toBeNull();
        expect(await verifyApiKey('sk_second_key', 'feed')).toBeNull();
        // 16.0.6 perf: the check is the conditional stamp, so its write is sent, and lands on nothing.
        expect(keys.map((k) => k.last_used_at)).toEqual(['2026-11-20T08:00:00Z', null, null]);
    });

    it('a key scoped for the feed opens it, its scopes on the answer', async () => {
        h.store.tables.api_keys.find((k) => k.id === OURS)!.scopes = ['feed', 'webhook'];
        expect(await verifyApiKey('sk_first_key', 'feed')).toEqual({ id: OURS, organization_id: US, scopes: ['feed', 'webhook'], alliance_id: null });
    });

    // 16.0.6 perf: the accepted row carries its alliance stamp, so the feed's scope does not read the key again.
    // Revocation, expiry and scopes are still read here on every serve.
    it('the accepted row carries its alliance stamp; a revoked stamped key is still refused', async () => {
        const row = h.store.tables.api_keys.find((k) => k.id === OURS)!;
        row.alliance_id = 'a1a1a1a1-0000-4000-8000-000000000001';
        expect(await verifyApiKey('sk_first_key', 'feed')).toEqual({ id: OURS, organization_id: US, scopes: ['feed'], alliance_id: 'a1a1a1a1-0000-4000-8000-000000000001' });
        row.revoked_at = new Date().toISOString();
        expect(await verifyApiKey('sk_first_key', 'feed')).toBeNull();
    });
});

// 16.0.6 perf: the check and the last-used stamp are ONE conditional write; the read runs only to say why one was
// refused, or when the write failed. Measured: an accepted key costs 1 request (was 2, a read and the stamp).
describe('verifyApiKey: the check is one conditional write', () => {
    it('an accepted key costs one request, which stamps it', async () => {
        h.store.calls.length = 0;
        expect(await verifyApiKey('sk_second_key', 'feed')).toEqual({ id: OURS_TWIN, organization_id: US, scopes: ['feed'], alliance_id: null });
        expect(h.store.calls.filter((c) => c.table === 'api_keys').map((c) => c.verb)).toEqual(['update']);
        expect(h.store.tables.api_keys.find((k) => k.id === OURS_TWIN)!.last_used_at).not.toBeNull();
    });

    it('a revoked, expired, unknown or unscoped key: the write lands on nothing, the read refuses it, nothing is stamped', async () => {
        const keys = h.store.tables.api_keys;
        keys.find((k) => k.id === OURS)!.revoked_at = '2026-11-01T00:00:00Z';
        keys.find((k) => k.id === OURS_TWIN)!.expires_at = new Date(Date.now() - 1000).toISOString();
        keys.find((k) => k.id === THEIRS)!.scopes = ['webhook'];
        for (const raw of ['sk_first_key', 'sk_second_key', 'sk_their_key', 'sk_nobody']) expect(await verifyApiKey(raw, 'feed')).toBeNull();
        expect(keys.map((k) => k.last_used_at)).toEqual(['2026-11-20T08:00:00Z', null, null]);
    });

    it('a key that expires later is accepted', async () => {
        h.store.tables.api_keys.find((k) => k.id === OURS_TWIN)!.expires_at = new Date(Date.now() + 60_000).toISOString();
        expect(await verifyApiKey('sk_second_key', 'feed')).toMatchObject({ id: OURS_TWIN });
    });

    it('the write failing: the read judges as it always did (accepted, the stamp best effort), never a refusal for our fault', async () => {
        let writes = 0;
        h.store.fail = (c) => (c.table === 'api_keys' && c.verb === 'update' && ++writes === 1 ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        expect(await verifyApiKey('sk_second_key', 'feed')).toMatchObject({ id: OURS_TWIN, organization_id: US });
        expect(h.store.calls.filter((c) => c.table === 'api_keys').map((c) => c.verb)).toEqual(['update', 'select', 'update']);
    });

    it('two rows under one hash are the lookup\'s fault (ApiKeyLookupFailed), as the read\'s maybeSingle made them', async () => {
        h.store.tables.api_keys.push(keyRow(id(9), US, 'Dup', 'sk_second_key'));
        expect(await caught(verifyApiKey('sk_second_key', 'feed'))).toBeInstanceOf(ApiKeyLookupFailed);
    });
});

describe('deleteTrustedFeed: its answer is the delete\'s, not "removed" regardless', () => {
    it('a feed the database keeps (its intel on file: the foreign key refuses) is retired, its key blanked, never refused', async () => {
        h.store.fail = (c) => (c.table === 'trusted_intel_feeds' && c.verb === 'delete' ? { code: '23503', message: 'violates foreign key constraint' } : null);
        await expect(deleteTrustedFeed(FEED, US)).resolves.toBeUndefined();
        expect(h.store.tables.trusted_intel_feeds).toEqual([expect.objectContaining({ id: FEED, organization_id: US, api_key: '' })]);
    });

    it('a retire that fails is refused in words, the database\'s own words withheld', async () => {
        h.store.fail = (c) => (c.table === 'trusted_intel_feeds' && c.verb === 'delete' ? { code: '23001', message: 'violates foreign key constraint' }
            : c.table === 'trusted_intel_feeds' && c.verb === 'update' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const err = await caught(deleteTrustedFeed(FEED, US));
        expect(err.message).toBe('The feed was not deleted. Try again.');
        expect(h.store.tables.trusted_intel_feeds[0].api_key).toBe('enc:partner');
    });

    it('a feed is added with its key: a blank one is refused in words before any write (a blank key is a retired feed)', async () => {
        for (const blank of ['', '   ']) {
            const err = await caught(addTrustedFeed('Blue Line', 'https://blueline.myrsi.org', blank, US));
            expect(err).toBeInstanceOf(RenderableDenial);
            expect(err.message).toBe('A partner feed needs its key.');
            expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(400);
        }
        expect(h.store.writes().filter((c) => c.table === 'trusted_intel_feeds')).toEqual([]);
    });

    it('any other failure is refused in words, the database\'s own words withheld', async () => {
        h.store.fail = (c) => (c.table === 'trusted_intel_feeds' && c.verb === 'delete' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const err = await caught(deleteTrustedFeed(FEED, US));
        expect(err.message).toBe('The feed was not deleted. Try again.');
    });

    it('a feed that is not this org\'s (or none at all) is not available, 404', async () => {
        h.store.tables.trusted_intel_feeds[0].organization_id = THEM;
        const err = await caught(deleteTrustedFeed(FEED, US));
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(404);
        expect(h.store.tables.trusted_intel_feeds).toHaveLength(1);
    });

    it('this org\'s feed is deleted', async () => {
        await deleteTrustedFeed(FEED, US);
        expect(h.store.tables.trusted_intel_feeds).toEqual([]);
    });
});
