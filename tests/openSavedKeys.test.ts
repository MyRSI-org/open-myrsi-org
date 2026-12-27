import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Changing SECRETS_ENCRYPTION_KEY: everything saved under the old key opens with the new key alone afterwards, the partner link's keys of
// 15.x included, and nothing that could not be read is written over.
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, failRead: '' }));
vi.mock('../lib/supabaseServer', () => {
    const from = (table: string) => {
        const preds: ((r: Row) => boolean)[] = [];
        let patch: Row | null = null;
        let one = false;
        let limit = 1000;
        const q: Record<string, unknown> = {
            select: () => q, is: () => q, order: () => q, limit: (n: number) => { limit = n; return q; },
            update: (p: Row) => { patch = p; return q; },
            eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return q; },
            in: (c: string, v: unknown[]) => { preds.push((r) => v.includes(r[c])); return q; },
            gt: (c: string, v: string) => { preds.push((r) => String(r[c]) > v); return q; },
            filter: (c: string, _o: string, v: string) => { preds.push((r) => JSON.stringify(r[c]) === v); return q; },
            maybeSingle: () => { one = true; return q; },
            then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(() => {
                if (!patch && h.failRead === table) return { data: null, error: { code: 'XX000' } };
                const hit = (h.tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
                if (patch) for (const r of hit) Object.assign(r, structuredClone(patch));
                const rows = structuredClone(hit.slice(0, limit));
                return { data: one ? rows[0] ?? null : rows, error: null };
            }).then(ok, no),
        };
        return q;
    };
    return { supabase: { from, rpc: async () => ({ data: null, error: { code: 'PGRST202' } }) }, handleSupabaseError: () => undefined };
});
vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: async (_org: string, role: unknown) => role === 1 }));
const audit = vi.hoisted(() => vi.fn());
vi.mock('../lib/audit', async (real) => ({ ...(await real<typeof import('../lib/audit')>()), securityAudit: audit }));

const { decryptSecret, encryptSecret } = await import('../lib/crypto');
const { THE_ORG_ID } = await import('../lib/installation');
const { rewriteSavedKeys, savedKeysState } = await import('../lib/savedKeys');

const OLD = 'the-old-encryption-key-aaaaaaaaaaaaaaaa';
const NEW = 'the-new-encryption-key-bbbbbbbbbbbbbbbb';
const keys = (now: string, before = '') => { vi.stubEnv('SECRETS_ENCRYPTION_KEY', now); vi.stubEnv('SECRETS_ENCRYPTION_KEY_PREVIOUS', before); vi.stubEnv('SECRETS_ENCRYPTION_KEY_OLD', ''); };
const under = (key: string, text: string) => { keys(key); return encryptSecret(text); };
const org = { organization_id: THE_ORG_ID };

beforeEach(() => {
    audit.mockClear();
    h.failRead = '';
    h.tables = {
        users: [{ ...org, id: 1, role_id: 1 }, { ...org, id: 2, role_id: 2 }],
        settings: [
            { ...org, key: 'discordConfig', value: { clientId: '42', clientSecret: under(OLD, 'discord'), botToken: '' } },
            { ...org, key: 'geminiKey', value: under(OLD, 'gemini') },
            { ...org, key: 'allianceLocalPairingCode', value: { codeEnc: under(OLD, 'pairing'), expires: 'soon' } },
            { ...org, key: 'myrsiLinkKey', value: { keyEnc: under(OLD, 'link') } },
        ],
        trusted_intel_feeds: [{ ...org, id: 'f1', api_key: under(OLD, 'feed') }, { ...org, id: 'f2', api_key: '' }],
        alliance_peers: [
            { ...org, id: 'p1', outbound_key_enc: under(OLD, 'partner one'), entered_peer_code_enc: under(OLD, 'code') },
            { ...org, id: 'p2', outbound_key_enc: null, entered_peer_code_enc: null },
            { ...org, id: 'p3', outbound_key_enc: under(NEW, 'partner three'), entered_peer_code_enc: null },
        ],
    };
    keys(NEW, OLD);
});
afterEach(() => vi.unstubAllEnvs());

describe('changing the encryption key', () => {
    it('everything opens with the new key alone, and a second run finds nothing to do', async () => {
        expect(await rewriteSavedKeys(1)).toEqual({ rewritten: 7, current: 1, failed: 0, done: true });
        expect(await rewriteSavedKeys(1)).toEqual({ rewritten: 0, current: 8, failed: 0, done: true });
        keys(NEW);
        const [discord, gemini, pairing, link] = h.tables.settings.map((r) => r.value) as [Row, string, Row, Row];
        expect([decryptSecret(discord.clientSecret as string), decryptSecret(gemini), decryptSecret(pairing.codeEnc as string), decryptSecret(link.keyEnc as string)]).toEqual(['discord', 'gemini', 'pairing', 'link']);
        expect([discord.clientId, pairing.expires]).toEqual(['42', 'soon']);
        const [one, two, three] = h.tables.alliance_peers as Record<string, string | null>[];
        expect([one.outbound_key_enc, one.entered_peer_code_enc, three.outbound_key_enc].map((v) => decryptSecret(v as string))).toEqual(['partner one', 'code', 'partner three']);
        expect(two.outbound_key_enc).toBeNull();
        expect(audit).toHaveBeenCalledWith(expect.objectContaining({ event: 'secrets.rotation.completed', actorUserId: 1 }));
        expect(JSON.stringify(audit.mock.calls)).not.toContain('enc:');
    });

    it('a key that neither key opens is left as it was, counted, and the old key is still said to be needed', async () => {
        const lost = under('a-key-nobody-has-any-more-cccccccccccc', 'lost');
        keys(NEW, OLD);
        h.tables.alliance_peers[1].outbound_key_enc = lost;
        expect(await rewriteSavedKeys(1)).toMatchObject({ rewritten: 7, failed: 1, done: false });
        expect(h.tables.alliance_peers[1].outbound_key_enc).toBe(lost);
    });

    it('partners that could not be read never pass for done', async () => {
        h.failRead = 'alliance_peers';
        expect(await rewriteSavedKeys(1)).toMatchObject({ failed: 0, done: false });
        expect(audit).toHaveBeenCalledWith(expect.objectContaining({ event: 'secrets.rotation.incomplete' }));
    });

    it('only the Admin role may, whatever permissions another role holds', async () => {
        const before = structuredClone(h.tables);
        await expect(rewriteSavedKeys(2)).rejects.toThrow('Admin role required.');
        expect(h.tables).toEqual(before);
        expect(await savedKeysState(2)).toEqual({ mayChange: false, oldKeySet: false });
        expect(await savedKeysState(1)).toEqual({ mayChange: true, oldKeySet: true });
        keys(NEW);
        expect(await savedKeysState(1)).toEqual({ mayChange: true, oldKeySet: false });
    });
});
