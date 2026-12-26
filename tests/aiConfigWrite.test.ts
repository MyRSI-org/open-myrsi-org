/**
 * updateAIConfig write semantics (lib/db/system.ts).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * aiConfig is the one org config whose `enabled` flag is actually read: lib/ai.ts refuses
 * Gemini calls when it is false, and the tenant's own Admin → AI tab is the switch. The
 * function used to REPLACE the stored blob with whatever the caller sent, so a portal save
 * carrying only the key (`{ apiKey }`) wrote `aiConfig = {}` — switching Gemini off for the
 * org and discarding the tenant's chosen model. The portal forms compounded it by sending
 * `enabled: !!pastedKey` (false whenever the secret field was left blank to keep the key).
 *
 * Now: MERGE with the stored blob, allowlist-rebuilt; the Gemini key is written only by a
 * caller that opts in, mirroring updateDiscordSettings / updateRadioConfig — the tenant AI
 * tab already tells admins the key is managed from the portal.
 *
 * Behavioural: drives the real function through a Supabase stub and asserts on the payload
 * that reaches the table (tests/tenantWriteAllowlists.test.ts pattern).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
    const rows = new Map<string, Record<string, unknown>>();
    /** Seed to make the settings pre-read come back as an error. */
    const readError = { current: null as null | { code: string; message: string } };
    const writes: Array<{ table: string; op: string; payload: any }> = [];
    const filters: Array<{ table: string; col: string; val: unknown }> = [];
    const makeBuilder = (table: string) => {
        const b: Record<string, unknown> = {};
        const applied: Array<{ col: string; val: unknown }> = [];
        for (const m of ['select', 'order', 'limit']) b[m] = () => b;
        b.eq = (col: string, val: unknown) => { filters.push({ table, col, val }); applied.push({ col, val }); return b; };
        b.upsert = (payload: unknown) => { writes.push({ table, op: 'upsert', payload }); return b; };
        const narrow = () => {
            const row = rows.get(table);
            if (!row) return null;
            for (const f of applied) if (Object.hasOwn(row, f.col) && row[f.col] !== f.val) return null;
            return row;
        };
        b.maybeSingle = async () => ({ data: readError.current ? null : narrow(), error: readError.current });
        b.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
        return b;
    };
    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        channel: () => ({ send: async () => ({}), httpSend: async () => ({}), subscribe: () => ({}) }),
    };
    return { rows, readError, writes, filters, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
// Identity crypto: the write shape is under test, not the at-rest encryption.
vi.mock('../lib/crypto.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/crypto.js')>();
    return { ...actual, encryptSecret: (v: string) => v, encryptConfigSecrets: (_k: string, c: unknown) => c, decryptConfigSecrets: (_k: string, c: unknown) => c };
});

import { updateAIConfig } from '../lib/db/system';

const ORG = 'org-1';
const STORED = { enabled: false, model: 'gemini-2.5-pro' };

beforeEach(() => {
    h.rows.clear(); h.writes.length = 0; h.filters.length = 0; h.readError.current = null;
    h.rows.set('settings', { organization_id: ORG, key: 'aiConfig', value: { ...STORED } });
});

const writesTo = (key: string) => h.writes.filter((w) => w.table === 'settings' && w.payload?.key === key);

describe('updateAIConfig merges into the stored blob', () => {
    it('a key-only portal save keeps the tenant\'s enabled + model exactly as stored', async () => {
        await updateAIConfig({ apiKey: 'new-key' }, ORG, { allowCredentials: true });
        const [cfg] = writesTo('aiConfig');
        expect(cfg.payload).toEqual({ organization_id: ORG, key: 'aiConfig', value: STORED });
        expect(writesTo('geminiKey').map((w) => w.payload.value)).toEqual(['new-key']);
    });

    it('a pasted key with enabled:true switches the org on and still keeps its model', async () => {
        await updateAIConfig({ apiKey: 'new-key', enabled: true }, ORG, { allowCredentials: true });
        expect(writesTo('aiConfig')[0].payload.value).toEqual({ enabled: true, model: 'gemini-2.5-pro' });
    });

    it('the tenant AI tab\'s full blob still lands as sent (the merge is a superset, not a filter on the tenant)', async () => {
        await updateAIConfig({ enabled: true, model: 'gemini-3.8-flash' }, ORG);
        expect(writesTo('aiConfig')[0].payload.value).toEqual({ enabled: true, model: 'gemini-3.8-flash' });
    });

    it('reads the stored blob scoped to the org AND the key — never another org\'s aiConfig', async () => {
        await updateAIConfig({ enabled: true }, ORG);
        expect(h.filters).toEqual(expect.arrayContaining([
            { table: 'settings', col: 'organization_id', val: ORG },
            { table: 'settings', col: 'key', val: 'aiConfig' },
        ]));
    });

    it('a FAILED pre-read throws and writes nothing — it must not become a replace with a {} base', async () => {
        h.readError.current = { code: '57014', message: 'statement timeout' };
        await expect(updateAIConfig({ apiKey: 'k', enabled: true }, ORG, { allowCredentials: true })).rejects.toThrow();
        expect(h.writes).toHaveLength(0);
    });

    it('with no stored row the write is just the allowlisted keys', async () => {
        h.rows.clear();
        await updateAIConfig({ enabled: true }, ORG);
        expect(writesTo('aiConfig')[0].payload.value).toEqual({ enabled: true });
    });
});

describe('updateAIConfig allowlists what it persists', () => {
    it('drops keys outside enabled / model / provider — no client blob is spread into the row', async () => {
        await updateAIConfig({ enabled: true, evil: 'x', organization_id: 'other-org', __proto__polluted: 1, apiKey: 'k' } as Record<string, unknown>, ORG, { allowCredentials: true });
        expect(writesTo('aiConfig')[0].payload.value).toEqual({ enabled: true, model: 'gemini-2.5-pro' });
        expect(writesTo('aiConfig')[0].payload.organization_id).toBe(ORG);
    });

    it('keeps provider, which org provisioning stamps', async () => {
        h.rows.clear();
        await updateAIConfig({ enabled: true, apiKey: 'k', provider: 'gemini' }, ORG, { allowCredentials: true });
        expect(writesTo('aiConfig')[0].payload.value).toEqual({ enabled: true, provider: 'gemini' });
        expect(writesTo('geminiKey')).toHaveLength(1);
    });
});

describe('updateAIConfig: the Gemini key is owner-portal-only', () => {
    it('a caller that does not opt in cannot write the key (the tenant RPC path)', async () => {
        await updateAIConfig({ enabled: true, apiKey: 'attacker-key' }, ORG);
        expect(writesTo('geminiKey')).toHaveLength(0);
        expect(writesTo('aiConfig')[0].payload.value).toEqual({ enabled: true, model: 'gemini-2.5-pro' });
    });

    it('an opted-in caller with no key pasted writes no key row (a blank field keeps the stored key)', async () => {
        await updateAIConfig({ enabled: true }, ORG, { allowCredentials: true });
        expect(writesTo('geminiKey')).toHaveLength(0);
    });

    it('fails closed without an org', async () => {
        await expect(updateAIConfig({ enabled: true }, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.writes).toHaveLength(0);
    });
});
