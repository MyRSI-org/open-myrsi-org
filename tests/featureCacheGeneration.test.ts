// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// The optional-module switches read fresh: hasFeature, getOrgFeatures and readGovernmentEnabled each take their key's
// generation before the read and cache only through setIfCurrent, so a read begun before a switch's invalidate may answer its
// own call but never puts the pre-switch answer back for five minutes. No invalidate between: cached as today.

const h = vi.hoisted(() => ({
    features: {} as Record<string, unknown>,
    gov: null as unknown,
    reads: [] as string[],
    hold: null as null | { release: () => void; wait: Promise<void> },
}));

function holdNextRead() {
    let release!: () => void;
    const wait = new Promise<void>((r) => { release = r; });
    h.hold = { release, wait };
    return () => release();
}

vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const b: Record<string, unknown> = {
            select: () => b,
            eq: () => b,
            maybeSingle: async () => {
                h.reads.push(table);
                // The answer is taken when the read begins (the database's view then), delivered when released.
                const data = table === 'organizations' ? { features: JSON.parse(JSON.stringify(h.features)) } : (h.gov as object | null);
                const held = h.hold;
                h.hold = null;
                if (held) await held.wait;
                return { data, error: null };
            },
        };
        return b;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const common = await import('../lib/db/common');
const { cache } = await import('../lib/cache');
const ORG = 'org-a';

beforeEach(() => {
    cache.clear();
    h.reads = [];
    h.hold = null;
    h.features = { academy: { enabled: true } };
    h.gov = { value: { enabled: true } };
});

describe('a read held across a module switch does not put the old answer back', () => {
    it('hasFeature: the held read answers its call, the cache holds nothing, the next call reads again and answers off', async () => {
        const release = holdNextRead();
        const held = common.hasFeature(ORG, 'academy');
        h.features = { academy: { enabled: false } };
        common.invalidateFeatureCache(ORG);
        release();
        expect(await held).toBe(true);
        expect(cache.get(`org_features:${ORG}`)).toBeUndefined();
        expect(await common.hasFeature(ORG, 'academy')).toBe(false);
        expect(h.reads).toEqual(['organizations', 'organizations']);
    });

    it('getOrgFeatures: the same', async () => {
        const release = holdNextRead();
        const held = common.getOrgFeatures(ORG);
        h.features = { academy: { enabled: false } };
        common.invalidateFeatureCache(ORG);
        release();
        expect(await held).toEqual({ academy: { enabled: true } });
        expect(cache.get(`org_features:${ORG}`)).toBeUndefined();
        expect(await common.getOrgFeatures(ORG)).toEqual({ academy: { enabled: false } });
        expect(h.reads).toHaveLength(2);
    });

    it('readGovernmentEnabled: the same', async () => {
        const release = holdNextRead();
        const held = common.readGovernmentEnabled(ORG);
        h.gov = { value: { enabled: false } };
        common.invalidateGovernmentEnabledCache(ORG);
        release();
        expect(await held).toBe(true);
        expect(cache.get(`gov_enabled:${ORG}`)).toBeUndefined();
        expect(await common.isGovernmentEnabled(ORG)).toBe(false);
        expect(h.reads).toEqual(['settings', 'settings']);
    });

    it('with no invalidate between, each answer is cached as today (one read for two calls)', async () => {
        expect(await common.hasFeature(ORG, 'academy')).toBe(true);
        expect(await common.hasFeature(ORG, 'academy')).toBe(true);
        expect(await common.getOrgFeatures(ORG)).toEqual({ academy: { enabled: true } });
        expect(await common.readGovernmentEnabled(ORG)).toBe(true);
        expect(await common.readGovernmentEnabled(ORG)).toBe(true);
        expect(h.reads).toEqual(['organizations', 'settings']);
    });
});
