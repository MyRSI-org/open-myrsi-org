// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// A new org's starting switches (Fleet and Intelligence off) are written as a compare-and-set onto the column's default {} with
// no read first, so a features read that fails at the claim can no longer skip them. Switches already saved are never
// overwritten, and a failed write throws in our words with the code alone in the log (the claim's retry and its log line:
// tests/claimOrgAction.test.ts). Over the REAL postgrest-js client with a fetch stub as the database.

const ORG = '00000000-0000-4000-8000-000000000001';
const SEED = { fleet: { enabled: false }, intel: { enabled: false } };

const h = vi.hoisted(() => ({
    stored: {} as unknown,
    reads: 0,
    failPatch: false,
    patches: [] as Array<{ filter: string | null; landed: boolean }>,
    lines: [] as Array<{ msg: string; fields: Record<string, unknown> }>,
}));

vi.mock('../lib/log.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const make = (): Record<string, unknown> => ({
        debug: () => undefined,
        info: () => undefined,
        warn: (msg: string, fields: Record<string, unknown> = {}) => { h.lines.push({ msg, fields }); },
        error: (msg: string, fields: Record<string, unknown> = {}) => { h.lines.push({ msg, fields }); },
        child: () => make(),
    });
    return { ...real, log: make() };
});

vi.mock('../lib/supabaseServer.js', async () => {
    const { PostgrestClient: Client } = await import('@supabase/postgrest-js');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const canon = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
        : v);
    const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
    const fetchStub = async (input: unknown, init?: RequestInit) => {
        const u = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (!u.pathname.endsWith('/organizations') || u.searchParams.get('id') !== `eq.${ORG}`) return json([]);
        if (method === 'GET') {
            // Every read of the switches fails: the claim's case.
            h.reads += 1;
            return json({ code: '57014', message: 'canceling statement due to statement timeout' }, 500);
        }
        if (method === 'PATCH') {
            if (h.failPatch) return json({ code: '57014', message: 'canceling statement due to statement timeout', hint: 'relation organizations' }, 500);
            const filter = u.searchParams.get('features');
            const matches = filter !== null && filter.startsWith('eq.') && same(JSON.parse(filter.slice(3)), h.stored);
            h.patches.push({ filter, landed: matches });
            if (!matches) return json([]);
            h.stored = (JSON.parse(String(init?.body)) as { features: unknown }).features;
            return json([{ id: ORG }]);
        }
        return json([]);
    };
    return {
        supabase: new Client('https://abcdefghijklmnopqrst.supabase.co/rest/v1', { fetch: fetchStub as typeof fetch }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { seedFreshOrgFeatures } = await import('../lib/db/organizations');

beforeEach(() => {
    h.stored = {};
    h.reads = 0;
    h.failPatch = false;
    h.patches = [];
    h.lines = [];
});

describe('A new org\'s starting switches are written with no read', () => {
    it('every features read failing: the seed is still written onto the default {} (Fleet and Intelligence off), no read made', async () => {
        expect(await seedFreshOrgFeatures({ ...SEED }, ORG)).toBe(true);
        expect(h.reads).toBe(0);
        expect(h.patches).toEqual([{ filter: 'eq.{}', landed: true }]);
        expect(h.stored).toEqual(SEED);
    });

    it('switches already saved: nothing is overwritten', async () => {
        h.stored = { fleet: { enabled: true }, marketplace: { enabled: true, client_visible: true } };
        expect(await seedFreshOrgFeatures({ ...SEED }, ORG)).toBe(false);
        expect(h.stored).toEqual({ fleet: { enabled: true }, marketplace: { enabled: true, client_visible: true } });
        expect(h.patches).toEqual([{ filter: 'eq.{}', landed: false }]);
    });

    it('a failed write throws in our words; the log line carries the code alone', async () => {
        h.failPatch = true;
        await expect(seedFreshOrgFeatures({ ...SEED }, ORG)).rejects.toThrow('The starting module switches could not be written.');
        expect(h.lines).toEqual([{ msg: 'module switches: a new org\'s starting switches could not be written', fields: { organizationId: ORG, code: '57014' } }]);
    });

    it('a missing org id is refused before any write', async () => {
        await expect(seedFreshOrgFeatures({ ...SEED }, '')).rejects.toThrow('organizationId is required');
        expect(h.patches).toEqual([]);
    });
});
