import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Here: every secret crypto.ts names, past the cut, one unreadable secret beside a readable one, a read that fails, a run stopped
// halfway and a save that lands while it runs, each judged by reading back with the NEW key alone.
// =============================================================================

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    tables: { settings: [] as Record<string, unknown>[], trusted_intel_feeds: [] as Record<string, unknown>[] } as Record<string, Record<string, unknown>[]>,
    reads: [] as string[],
    filters: [] as unknown[],
    rpcs: [] as Record<string, unknown>[],
    writes: 0,
    failPage: null as { table: string; key?: string } | null,
    failWrites: false,
    beforeWrite: null as ((table: string, match: Record<string, unknown>[]) => void) | null,
    stopAfter: Infinity,
}));

vi.mock('../lib/db/common', () => {
    const at = (r: Row, col: string): unknown => {
        const [c, f] = col.split('->>');
        return f === undefined ? r[c] : ((r[c] as Row | null) ?? {})[f];
    };
    const from = (table: string) => {
        const preds: ((r: Row) => boolean)[] = [];
        let patch: Row | null = null;
        let limit = 1000;
        let order: string | null = null;
        let one = false;
        let key: unknown;
        const b: Record<string, unknown> = {
            select: () => b,
            update: (p: Row) => { patch = p; return b; },
            eq: (c: string, v: unknown) => { if (c === 'key') key = v; h.filters.push(v); preds.push((r) => at(r, c) === v); return b; },
            filter: (c: string, _op: string, v: string) => { h.filters.push(v); preds.push((r) => JSON.stringify(r[c]) === v); return b; },
            gt: (c: string, v: string) => { preds.push((r) => String(r[c]) > v); return b; },
            order: (c: string) => { order = c; return b; },
            limit: (n: number) => { limit = Math.min(n, 1000); return b; },
            maybeSingle: () => { one = true; return b; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve().then(() => {
                if (patch) {
                    if (h.writes >= h.stopAfter) throw new Error('the process stopped');
                    if (h.failWrites) return { data: null, error: { code: 'XX000' } };
                    h.beforeWrite?.(table, h.tables[table]);
                    const hit = h.tables[table].filter((r) => preds.every((p) => p(r)));
                    for (const r of hit) Object.assign(r, structuredClone(patch));
                    h.writes += hit.length;
                    return { data: hit.map(() => ({})), error: null };
                }
                h.reads.push(table);
                if (!one && h.failPage?.table === table && (h.failPage.key === undefined || h.failPage.key === key)) return { data: null, error: { code: 'XX000' } };
                let rows = h.tables[table].filter((r) => preds.every((p) => p(r)));
                if (order) rows = [...rows].sort((x, y) => (String(x[order as string]) < String(y[order as string]) ? -1 : 1));
                rows = structuredClone(rows.slice(0, limit));
                return one ? { data: rows[0] ?? null, error: null } : { data: rows, error: null };
            }).then(resolve, reject),
        };
        return b;
    };
    // 064 settings_replace_if_unchanged: the value written only while the row holds exactly the one read (jsonb equality: any key order).
    const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x as Row).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
    const rpc = (fn: string, args: Row) => Promise.resolve().then(() => {
        // 065 trusted_intel_feed_key_replace_if_unchanged: the feed's key written only while it still holds exactly the one read.
        if (fn === 'trusted_intel_feed_key_replace_if_unchanged') {
            if (h.writes >= h.stopAfter) throw new Error('the process stopped');
            if (h.failWrites) return { data: null, error: { code: 'XX000' } };
            h.rpcs.push(structuredClone(args));
            h.beforeWrite?.('trusted_intel_feeds', h.tables.trusted_intel_feeds);
            const row = h.tables.trusted_intel_feeds.find((r) => r.id === args.p_feed && r.organization_id === args.p_org);
            if (!row || row.api_key !== args.p_expected) return { data: false, error: null };
            row.api_key = args.p_next;
            h.writes += 1;
            return { data: true, error: null };
        }
        if (fn !== 'settings_replace_if_unchanged') return { data: null, error: { code: 'PGRST202' } };
        if (h.writes >= h.stopAfter) throw new Error('the process stopped');
        if (h.failWrites) return { data: null, error: { code: 'XX000' } };
        h.rpcs.push(structuredClone(args));
        h.beforeWrite?.('settings', h.tables.settings);
        const row = h.tables.settings.find((r) => r.organization_id === args.p_org && r.key === args.p_key);
        if (!row || canon(row.value) !== canon(args.p_expected)) return { data: false, error: null };
        row.value = structuredClone(args.p_next);
        h.writes += 1;
        return { data: true, error: null };
    });
    return { supabase: { from, rpc } };
});

const { reencryptOrgSecrets, secretsIn } = await import('../lib/db/secretRotation');
const { SENSITIVE_FIELDS, SENSITIVE_STRING_KEYS, ENCRYPTED_SETTINGS_KEYS, encryptSecret, decryptSecret } = await import('../lib/crypto');

const OLD = 'rotation-sweep-key-old-aaaaaaaaaaaaaa';
const NEW = 'rotation-sweep-key-new-bbbbbbbbbbbbbb';
const GONE = 'rotation-sweep-key-gone-cccccccccccc';
const prior = { k: process.env.SECRETS_ENCRYPTION_KEY, o: process.env.SECRETS_ENCRYPTION_KEY_OLD };
const under = (key: string, plain: string): string => {
    const was = { k: process.env.SECRETS_ENCRYPTION_KEY, o: process.env.SECRETS_ENCRYPTION_KEY_OLD };
    process.env.SECRETS_ENCRYPTION_KEY = key;
    delete process.env.SECRETS_ENCRYPTION_KEY_OLD;
    const out = encryptSecret(plain);
    process.env.SECRETS_ENCRYPTION_KEY = was.k;
    if (was.o === undefined) delete process.env.SECRETS_ENCRYPTION_KEY_OLD; else process.env.SECRETS_ENCRYPTION_KEY_OLD = was.o;
    return out;
};
/** Read back with the old key gone, as release day leaves it. */
const alone = (stored: unknown): string => {
    delete process.env.SECRETS_ENCRYPTION_KEY_OLD;
    try { return decryptSecret(String(stored)); } catch { return '<LOST>'; } finally { process.env.SECRETS_ENCRYPTION_KEY_OLD = OLD; }
};
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const setting = (org: number, key: string, value: unknown): Row => ({ organization_id: orgId(org), key, value });
const valueOf = (org: number, key: string) => h.tables.settings.find((r) => r.organization_id === orgId(org) && r.key === key)?.value as Row & string;

beforeEach(() => {
    process.env.SECRETS_ENCRYPTION_KEY = NEW;
    process.env.SECRETS_ENCRYPTION_KEY_OLD = OLD;
    h.tables = { settings: [], trusted_intel_feeds: [] };
    h.reads = [];
    h.filters = [];
    h.rpcs = [];
    h.writes = 0;
    h.failPage = null;
    h.failWrites = false;
    h.beforeWrite = null;
    h.stopAfter = Infinity;
});
afterEach(() => {
    if (prior.k === undefined) delete process.env.SECRETS_ENCRYPTION_KEY; else process.env.SECRETS_ENCRYPTION_KEY = prior.k;
    if (prior.o === undefined) delete process.env.SECRETS_ENCRYPTION_KEY_OLD; else process.env.SECRETS_ENCRYPTION_KEY_OLD = prior.o;
});

describe('every secret is carried to the new key', () => {
    it('parity: each field crypto.ts names, each whole-value key and a partner key, read back with the old key gone', async () => {
        for (const [key, fields] of Object.entries(SENSITIVE_FIELDS)) {
            h.tables.settings.push(setting(1, key, { keep: 'as it was', n: 3, ...Object.fromEntries(fields.map((f) => [f, under(OLD, `${key}.${f}`)])) }));
        }
        for (const key of SENSITIVE_STRING_KEYS) h.tables.settings.push(setting(1, key, under(OLD, key)));
        h.tables.trusted_intel_feeds.push({ id: orgId(9), organization_id: orgId(1), api_key: under(OLD, 'partner') });
        const total = Object.values(SENSITIVE_FIELDS).flat().length + SENSITIVE_STRING_KEYS.length + 1;

        const r = await reencryptOrgSecrets();
        expect(r).toMatchObject({ scanned: total, reencrypted: total, current: 0, failed: 0, complete: true, unread: [], notReencrypted: [] });
        for (const [key, fields] of Object.entries(SENSITIVE_FIELDS)) {
            const v = valueOf(1, key);
            for (const f of fields) expect(alone(v[f]), `${key}.${f}`).toBe(`${key}.${f}`);
            expect(v).toMatchObject({ keep: 'as it was', n: 3 });
        }
        for (const key of SENSITIVE_STRING_KEYS) expect(alone(valueOf(1, key))).toBe(key);
        expect(alone(h.tables.trusted_intel_feeds[0].api_key)).toBe('partner');
        expect([...ENCRYPTED_SETTINGS_KEYS].sort()).toEqual([...Object.keys(SENSITIVE_FIELDS), ...SENSITIVE_STRING_KEYS].sort());
        expect(ENCRYPTED_SETTINGS_KEYS).toContain('aiConfig');
    });

    it('past the 1,000 rows one read answers, in settings and in the feeds', async () => {
        const old = under(OLD, 'k');
        for (let i = 1; i <= 1150; i += 1) {
            h.tables.settings.push(setting(i, 'starCommsConfig', { apiKey: old }));
            h.tables.trusted_intel_feeds.push({ id: orgId(i), organization_id: orgId(i), api_key: old });
        }
        const r = await reencryptOrgSecrets();
        expect(r).toMatchObject({ scanned: 2300, reencrypted: 2300, failed: 0, complete: true });
        expect(alone(valueOf(1150, 'starCommsConfig').apiKey)).toBe('k');
        expect(alone(h.tables.trusted_intel_feeds[1149].api_key)).toBe('k');
    }, timeBudget(30_000));

    it('a plaintext secret from before the encryption is encrypted, and never put in a filter', async () => {
        h.tables.settings.push(setting(1, 'geminiKey', 'plain-gemini-key'), setting(2, 'radioConfig', { apiKey: 'plain-livekit-key' }));
        h.tables.trusted_intel_feeds.push({ id: orgId(3), organization_id: orgId(3), api_key: 'plain-partner-key' });
        expect(await reencryptOrgSecrets()).toMatchObject({ reencrypted: 3, failed: 0 });
        expect(alone(valueOf(1, 'geminiKey'))).toBe('plain-gemini-key');
        expect(alone(valueOf(2, 'radioConfig').apiKey)).toBe('plain-livekit-key');
        expect(String(valueOf(1, 'geminiKey')).startsWith('enc:')).toBe(true);
        expect(JSON.stringify(h.filters)).not.toContain('plain-');
    });

    it('ciphertext in a field nobody named is carried too; a masked hint, a blank and a public field are not secrets', () => {
        const sealed = under(OLD, 'spare');
        expect(secretsIn('discordConfig', { clientId: 'public', botToken: '', clientSecret: { configured: true }, spare: sealed })).toEqual([{ field: 'spare', stored: sealed }]);
        expect(secretsIn('geminiKey', { apiKey: sealed })).toEqual([{ field: 'apiKey', stored: sealed }]);
        expect(secretsIn('discordConfig', 'a string')).toEqual([]);
        expect(secretsIn('aiConfig', null)).toEqual([]);
    });

    it('a field nobody named counts only with the whole ciphertext shape; a named field counts as today', async () => {
        expect(secretsIn('aiConfig', { note: 'enc:x', model: 'enc:a:b:c' })).toEqual([]);
        expect(secretsIn('aiConfig', { apiKey: 'enc:x' })).toEqual([{ field: 'apiKey', stored: 'enc:x' }]);
        h.tables.settings.push(setting(1, 'aiConfig', { note: 'enc:x' }));
        const quiet = await reencryptOrgSecrets();
        expect(quiet).toMatchObject({ scanned: 0, reencrypted: 0, failed: 0, notReencrypted: [] });
        expect(valueOf(1, 'aiConfig')).toEqual({ note: 'enc:x' });

        h.tables.settings.push(setting(2, 'aiConfig', { note: 'enc:x', spare: under(OLD, 'spare') }));
        const moved = await reencryptOrgSecrets();
        expect(moved).toMatchObject({ reencrypted: 1, failed: 0, notReencrypted: [] });
        expect(alone(valueOf(2, 'aiConfig').spare)).toBe('spare');
        expect(valueOf(2, 'aiConfig').note).toBe('enc:x');
    });
});

describe('a new place that stores ciphertext', () => {
    it('tripwire: whoever encrypts a secret at rest is known to the sweep (add the store to secretRotation.ts, then the file here)', () => {
        const root = join(__dirname, '..');
        const callers: string[] = [];
        const walk = (dir: string) => {
            for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
                const path = `${dir}/${e.name}`;
                if (e.isDirectory()) walk(path);
                else if (e.name.endsWith('.ts') && path !== 'lib/crypto.ts' && /(encryptSecret|encryptConfigSecrets)[(]/.test(readFileSync(join(root, path), 'utf8'))) callers.push(path);
            }
        };
        for (const dir of ['lib', 'api']) walk(dir);
        // alliances, intel, intelSources: trusted_intel_feeds.api_key. system: the settings blobs, and the feeds' key.
        expect(callers.sort()).toEqual(['lib/db/intel.ts', 'lib/db/intelSources.ts', 'lib/db/secretRotation.ts', 'lib/db/system.ts', 'lib/link/partners.ts', 'lib/myrsiLink/store.ts', 'lib/savedKeys.ts', 'lib/connectionKeys.ts'].sort());
    });
});

describe('what was not carried is said', () => {
    it('one unreadable secret is named and does not keep its neighbour on the old key', async () => {
        h.tables.settings.push(setting(1, 'discordConfig', { clientSecret: under(GONE, 'x'), botToken: under(OLD, 'bot') }));
        h.tables.trusted_intel_feeds.push({ id: orgId(7), organization_id: orgId(2), api_key: under(GONE, 'y') }, { id: orgId(8), organization_id: orgId(2), api_key: 'enc:junk' });
        const r = await reencryptOrgSecrets();
        expect(r).toMatchObject({ scanned: 4, reencrypted: 1, failed: 3, complete: true });
        expect(r.notReencrypted).toEqual([
            { organizationId: orgId(1), where: 'settings.discordConfig.clientSecret', why: 'unreadable' },
            { organizationId: orgId(2), where: `trusted_intel_feeds.api_key (${orgId(7)})`, why: 'unreadable' },
            { organizationId: orgId(2), where: `trusted_intel_feeds.api_key (${orgId(8)})`, why: 'unreadable' },
        ]);
        expect(alone(valueOf(1, 'discordConfig').botToken)).toBe('bot');
        expect(JSON.stringify(r)).not.toContain('enc:');
    });

    it('a store that could not be read is complete: false with its name, and the others still run', async () => {
        h.tables.settings.push(setting(1, 'discordConfig', { botToken: under(OLD, 'bot') }), setting(1, 'radioConfig', { apiKey: under(OLD, 'lk') }));
        h.failPage = { table: 'settings', key: 'discordConfig' };
        const r = await reencryptOrgSecrets();
        expect(r).toMatchObject({ complete: false, unread: ['settings.discordConfig'], reencrypted: 1 });
        h.failPage = { table: 'trusted_intel_feeds' };
        expect(await reencryptOrgSecrets()).toMatchObject({ complete: false, unread: ['trusted_intel_feeds.api_key'] });
    });

    it('a write the database refuses is named, never counted as carried', async () => {
        h.tables.settings.push(setting(1, 'aiConfig', { apiKey: under(OLD, 'ai') }));
        h.failWrites = true;
        expect(await reencryptOrgSecrets()).toMatchObject({ reencrypted: 0, failed: 1, notReencrypted: [{ organizationId: orgId(1), where: 'settings.aiConfig.apiKey', why: 'write_failed' }] });
    });

    it('with no current key it refuses before it reads anything', async () => {
        delete process.env.SECRETS_ENCRYPTION_KEY;
        await expect(reencryptOrgSecrets()).rejects.toThrow(/SECRETS_ENCRYPTION_KEY is not configured/);
        expect(h.reads).toEqual([]);
    });
});

describe('it can be run again, stopped and raced', () => {
    it('a second run writes nothing and answers every secret as current', async () => {
        h.tables.settings.push(setting(1, 'discordConfig', { botToken: under(OLD, 'bot'), clientSecret: under(OLD, 'cs') }));
        h.tables.trusted_intel_feeds.push({ id: orgId(9), organization_id: orgId(1), api_key: under(OLD, 'p') });
        await reencryptOrgSecrets();
        const writes = h.writes;
        expect(await reencryptOrgSecrets()).toMatchObject({ scanned: 3, reencrypted: 0, current: 3, failed: 0, complete: true, byKey: {} });
        expect(h.writes).toBe(writes);
    });

    it('stopped after one write, every secret still reads with both keys, and the next run finishes', async () => {
        for (let i = 1; i <= 4; i += 1) h.tables.settings.push(setting(i, 'radioConfig', { apiKey: under(OLD, `k${i}`), apiSecret: under(OLD, `s${i}`) }));
        h.stopAfter = 1;
        await expect(reencryptOrgSecrets()).rejects.toThrow('the process stopped');
        for (let i = 1; i <= 4; i += 1) expect(decryptSecret(String(valueOf(i, 'radioConfig').apiSecret))).toBe(`s${i}`);
        h.stopAfter = Infinity;
        expect(await reencryptOrgSecrets()).toMatchObject({ scanned: 8, reencrypted: 6, current: 2, failed: 0 });
        for (let i = 1; i <= 4; i += 1) expect(alone(valueOf(i, 'radioConfig').apiKey)).toBe(`k${i}`);
    });

    it('a save that lands between its read and its write wins: the new secret is never written over', async () => {
        h.tables.settings.push(setting(1, 'discordConfig', { botToken: under(OLD, 'stale') }), setting(2, 'geminiKey', under(OLD, 'stale')));
        h.tables.trusted_intel_feeds.push({ id: orgId(9), organization_id: orgId(1), api_key: under(OLD, 'stale') });
        const landed = new Set<string>();
        h.beforeWrite = (table, rows) => {
            for (const r of rows) {
                const id = `${table}${String(r.organization_id)}${String(r.key)}`;
                if (landed.has(id)) continue;
                landed.add(id);
                if (table === 'trusted_intel_feeds') r.api_key = under(NEW, 'saved meanwhile');
                else if (r.key === 'geminiKey') r.value = under(NEW, 'saved meanwhile');
                else r.value = { botToken: under(NEW, 'saved meanwhile'), guildId: 'changed' };
            }
        };
        const r = await reencryptOrgSecrets();
        expect(r).toMatchObject({ scanned: 3, reencrypted: 0, current: 3, failed: 0 });
        expect(alone(valueOf(1, 'discordConfig').botToken)).toBe('saved meanwhile');
        expect(valueOf(1, 'discordConfig').guildId).toBe('changed');
        expect(alone(valueOf(2, 'geminiKey'))).toBe('saved meanwhile');
        expect(alone(h.tables.trusted_intel_feeds[0].api_key)).toBe('saved meanwhile');
    });

    it('another field saved between its read and its write is kept: the write misses, and the next go rotates over the new value', async () => {
        h.tables.settings.push(setting(1, 'discordConfig', { botToken: under(OLD, 'token'), guildId: 'before' }));
        let once = false;
        h.beforeWrite = (_t, rows) => {
            if (once) return;
            once = true;
            for (const r of rows) r.value = { ...(r.value as Row), guildId: 'saved meanwhile' };
        };
        expect(await reencryptOrgSecrets()).toMatchObject({ scanned: 1, reencrypted: 1, failed: 0 });
        expect(valueOf(1, 'discordConfig').guildId).toBe('saved meanwhile');
        expect(alone(valueOf(1, 'discordConfig').botToken)).toBe('token');
    });

    it('a plaintext secret: another field saved between its read and its write is kept (064 compares the row in the database)', async () => {
        h.tables.settings.push(setting(1, 'radioConfig', { apiKey: 'plain-livekit-key', url: 'wss://before' }));
        let once = false;
        h.beforeWrite = (_t, rows) => {
            if (once) return;
            once = true;
            for (const r of rows) r.value = { ...(r.value as Row), url: 'wss://saved-meanwhile' };
        };
        expect(await reencryptOrgSecrets()).toMatchObject({ scanned: 1, reencrypted: 1, failed: 0 });
        expect(valueOf(1, 'radioConfig').url).toBe('wss://saved-meanwhile');
        expect(alone(valueOf(1, 'radioConfig').apiKey)).toBe('plain-livekit-key');
        // The first write met the save and missed; the second went onto the value read again. The plaintext stayed in the body.
        expect(h.rpcs.map((a) => (a.p_expected as Row).url)).toEqual(['wss://before', 'wss://saved-meanwhile']);
        expect(JSON.stringify(h.filters)).not.toContain('plain-');
    });

    it('a plaintext partner key saved between its read and its write wins: 065 compares the feed in the database, the key in the body', async () => {
        h.tables.trusted_intel_feeds.push({ id: orgId(9), organization_id: orgId(1), api_key: 'plain-partner-key' });
        h.beforeWrite = (table, rows) => {
            if (table === 'trusted_intel_feeds') for (const r of rows) r.api_key = 'plain-saved-meanwhile';
            h.beforeWrite = null;
        };
        expect(await reencryptOrgSecrets()).toMatchObject({ scanned: 1, reencrypted: 1, failed: 0 });
        // The first write met the save and missed; the next go read the saved key and carried that one.
        expect(alone(h.tables.trusted_intel_feeds[0].api_key)).toBe('plain-saved-meanwhile');
        expect(h.rpcs.map((a) => [a.p_org, a.p_feed, a.p_expected])).toEqual([
            [orgId(1), orgId(9), 'plain-partner-key'], [orgId(1), orgId(9), 'plain-saved-meanwhile'],
        ]);
        expect(JSON.stringify(h.filters)).not.toContain('plain-');
    });

    it('a plaintext partner key whose write the database refuses is named, never counted as carried', async () => {
        h.tables.trusted_intel_feeds.push({ id: orgId(9), organization_id: orgId(1), api_key: 'plain-partner-key' });
        h.failWrites = true;
        expect(await reencryptOrgSecrets()).toMatchObject({ reencrypted: 0, failed: 1, notReencrypted: [{ organizationId: orgId(1), where: `trusted_intel_feeds.api_key (${orgId(9)})`, why: 'write_failed' }] });
        expect(h.tables.trusted_intel_feeds[0].api_key).toBe('plain-partner-key');
    });

    it('a plaintext secret whose write the database refuses is named, never counted as carried', async () => {
        h.tables.settings.push(setting(1, 'radioConfig', { apiKey: 'plain-livekit-key' }));
        h.failWrites = true;
        expect(await reencryptOrgSecrets()).toMatchObject({ reencrypted: 0, failed: 1, notReencrypted: [{ organizationId: orgId(1), where: 'settings.radioConfig.apiKey', why: 'write_failed' }] });
        expect(valueOf(1, 'radioConfig').apiKey).toBe('plain-livekit-key');
    });

    it('a secret that changes at every go is reported, not fought over', async () => {
        h.tables.settings.push(setting(1, 'aiConfig', { apiKey: under(OLD, 'a') }));
        h.beforeWrite = (_t, rows) => { for (const r of rows) r.value = { apiKey: under(OLD, String(Math.random())) }; };
        expect(await reencryptOrgSecrets()).toMatchObject({ scanned: 1, failed: 1, notReencrypted: [{ organizationId: orgId(1), where: 'settings.aiConfig.apiKey', why: 'changed' }] });
    });
});
