// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// A module save never loses another switch: over the REAL postgrest-js client and a fetch stub as the database, a failed
// read of the stored switches writes nothing and refuses in words; the write is a compare-and-set on the column as read,
// so two saves at once both land, and a save that loses every go writes nothing and says so. The answer is the merged
// tree as stored; the cache is let go after the write.

const ORG = '00000000-0000-4000-8000-000000000001';
const START = {
    marketplace: { enabled: true, client_visible: false, default_account_id: 9 },
    intel: { enabled: false },
    finances: { enabled: true },
    academy: { enabled: false },
};

const h = vi.hoisted(() => ({
    stored: {} as Record<string, unknown>,
    reads: 0,
    failReads: 0,
    /** Hold this many reads until they have all arrived, so they read the same column. */
    heldReads: 0,
    waiters: [] as Array<() => void>,
    /** Another writer, just before each update lands. */
    beforePatch: null as null | (() => void),
    patches: [] as Array<{ filter: string | null; landed: boolean }>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { PostgrestClient: Client } = await import('@supabase/postgrest-js');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    // jsonb equality: key order does not matter.
    const canon = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
        : v);
    const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
    const fetchStub = async (input: unknown, init?: RequestInit) => {
        const u = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (!u.pathname.endsWith('/organizations') || u.searchParams.get('id') !== `eq.${ORG}`) return json([]);
        if (method === 'GET') {
            h.reads += 1;
            if (h.failReads > 0) { h.failReads -= 1; return json({ code: '57014', message: 'canceling statement due to statement timeout' }, 500); }
            if (h.heldReads > 0) {
                await new Promise<void>((resolve) => {
                    h.waiters.push(resolve);
                    if (h.waiters.length >= h.heldReads) { h.heldReads = 0; for (const w of h.waiters.splice(0)) w(); }
                });
            }
            return json([{ features: structuredClone(h.stored) }]);
        }
        if (method === 'PATCH') {
            h.beforePatch?.();
            const filter = u.searchParams.get('features');
            // The column is NOT NULL: a stored jsonb null is 'null', which IS NULL never matches.
            const matches = filter === null ? true : filter === 'is.null' ? false : filter.startsWith('eq.') && same(JSON.parse(filter.slice(3)), h.stored);
            h.patches.push({ filter, landed: matches });
            if (!matches) return json([]);
            h.stored = (JSON.parse(String(init?.body)) as { features: Record<string, unknown> }).features;
            return json([{ id: ORG }]);
        }
        return json([]);
    };
    return {
        supabase: new Client('https://abcdefghijklmnopqrst.supabase.co/rest/v1', { fetch: fetchStub as typeof fetch }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});


const { updateOrgFeatures, FEATURES_UNREAD_WORDS, FEATURES_MOVED_WORDS } = await import('../lib/db/organizations');
const common = await import('../lib/db/common');

const featureSignals = () => capturedRealtimeSignals().filter((s) => s.event === 'features_update').length;

beforeEach(() => {
    h.stored = structuredClone(START);
    h.reads = 0; h.failReads = 0; h.heldReads = 0; h.waiters = []; h.beforePatch = null; h.patches = [];
    common.invalidateFeatureCache(ORG);
});

describe('a module save never loses another switch', () => {
    it('the stored switches unread: nothing written, refused in words, no signal; the next save keeps every other switch', async () => {
        h.failReads = 1;
        await expect(updateOrgFeatures({ academy: { enabled: true } }, ORG, 7)).rejects.toThrow(FEATURES_UNREAD_WORDS);
        expect(h.patches).toHaveLength(0);
        expect(h.stored).toEqual(START);
        expect(featureSignals()).toBe(0);

        const answer = await updateOrgFeatures({ academy: { enabled: true } }, ORG, 7);
        expect(h.stored).toEqual({ ...START, academy: { enabled: true } });
        expect(answer).toEqual(h.stored);
        expect(featureSignals()).toBe(1);
    });

    it('the write is a compare-and-set on the column as read', async () => {
        await updateOrgFeatures({ intel: { enabled: true } }, ORG, 7);
        expect(h.patches).toHaveLength(1);
        expect(h.patches[0].filter?.startsWith('eq.')).toBe(true);
        expect(JSON.parse(String(h.patches[0].filter).slice(3))).toEqual(START);
    });

    it('two saves at once, both reading the same column: both land, and every other switch stays', async () => {
        h.heldReads = 2;
        await Promise.all([
            updateOrgFeatures({ academy: { enabled: true } }, ORG, 7),
            updateOrgFeatures({ intel: { enabled: true } }, ORG, 8),
        ]);
        expect(h.stored).toEqual({ ...START, academy: { enabled: true }, intel: { enabled: true } });
        // One of them found the column moved and read it again.
        expect(h.patches.map((p) => p.landed).sort()).toEqual([false, true, true]);
        expect(h.reads).toBe(3);
    });

    it('a save that loses every go writes nothing and says so; the other writer\'s switches stay', async () => {
        let n = 0;
        h.beforePatch = () => { n += 1; h.stored = { ...h.stored, fleet: { enabled: n % 2 === 0 } }; };
        await expect(updateOrgFeatures({ academy: { enabled: true } }, ORG, 7)).rejects.toThrow(FEATURES_MOVED_WORDS);
        expect(h.patches.every((p) => !p.landed)).toBe(true);
        expect(h.patches).toHaveLength(3);
        expect(h.stored).toMatchObject({ ...START, academy: { enabled: false } });
        expect(featureSignals()).toBe(0);
    });

    it('A row holding jsonb null saves at the first go (the filter carries null like any value)', async () => {
        (h as { stored: unknown }).stored = null;
        const answer = await updateOrgFeatures({ academy: { enabled: true } }, ORG, 7);
        expect(h.patches).toEqual([{ filter: 'eq.null', landed: true }]);
        expect(h.stored).toEqual({ academy: { enabled: true } });
        expect(answer).toEqual(h.stored);
    });

    it('the cache is let go after the write: the next read of the switches is the stored one', async () => {
        expect(await common.getOrgFeatures(ORG)).toEqual(START);
        await updateOrgFeatures({ academy: { enabled: true } }, ORG, 7);
        expect(await common.getOrgFeatures(ORG)).toEqual({ ...START, academy: { enabled: true } });
    });
});
