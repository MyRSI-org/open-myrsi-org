import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// An org's platform-notice facts follow the org's own writes
// =============================================================================
// A component notice (Discord, voice, the catalogue) reaches an org only when the org uses that part
// (lib/db/tenantNotices.ts readNoticeOrgFacts, cached 60 s per org). The org's writes that change one of
// those facts broadcast an event that sends every open tab to re-read `main` AT ONCE — so the facts must be
// dropped before that broadcast goes, or the `main` is judged on the old facts and, since the heartbeat's
// notices stamp carries no facts, nothing ever asks again. Driven through the REAL writers on a chainable
// stub; the cache is the real one, and each broadcast records whether the facts were still cached when it
// went out.
//   - the module switches: lib/db/organizations.ts updateOrgFeatures (→ invalidateFeatureCache);
//   - every settings write: lib/db/system.ts broadcastSettingsUpdate — the Discord, voice and Star Comms
//     settings the reach reads among them;
//   - the facts of another org are left alone, and a write with no org drops nothing.
// =============================================================================

const ORG = 'org-facts';
const OTHER = 'org-other';

const h = vi.hoisted(() => {
    const rows = new Map<string, unknown>();
    const broadcasts: Array<{ channel: string; event: string; factsCachedAtSend: boolean }> = [];
    const state = { factsKey: '', cacheGet: (_k: string): unknown => undefined };
    const makeBuilder = () => {
        const b: Record<string, unknown> = {};
        const chain = () => b;
        for (const m of ['select', 'eq', 'in', 'neq', 'not', 'is', 'filter', 'order', 'limit', 'range', 'insert', 'update', 'upsert', 'delete']) b[m] = chain;
        return b;
    };
    const supabaseStub = {
        from: (table: string) => {
            const b = makeBuilder();
            // The module switches' compare-and-set (an update filtered on the column as read) lands: one row changed.
            let updating = false;
            let compared = false;
            b.update = () => { updating = true; return b; };
            b.filter = () => { compared = true; return b; };
            b.maybeSingle = async () => ({ data: rows.get(table) ?? null, error: null });
            b.single = async () => ({ data: rows.get(table) ?? null, error: null });
            b.then = (resolve: (v: unknown) => unknown) => resolve({ data: updating && compared ? [{ id: 'row' }] : [], error: null, count: 0 });
            return b;
        },
        rpc: async () => ({ data: null, error: null }),
        channel: (channel: string) => ({
            httpSend: async (event: string) => {
                broadcasts.push({ channel, event, factsCachedAtSend: state.cacheGet(state.factsKey) !== undefined });
                return {};
            },
            send: async () => ({}),
            subscribe: () => ({}),
        }),
        removeChannel: () => undefined,
    };
    return { rows, broadcasts, state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
// The cache is what is under test here.
vi.mock('../lib/crypto.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/crypto.js')>();
    return { ...actual, encryptConfigSecrets: (_k: string, c: unknown) => c, decryptConfigSecrets: (_k: string, c: unknown) => c };
});

const { cache } = await import('../lib/cache');
const { noticeOrgFactsCacheKey, invalidateNoticeOrgFacts } = await import('../lib/db/noticeFactsCache');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { updateDiscordSettings, updateRadioConfig, updateStarCommsConfig, updateOpenGraphConfig } = await import('../lib/db/system');
const { updateOrgFeatures } = await import('../lib/db/organizations');

const FACTS = { discordBound: true, voiceConfigured: false, catalogueUser: true };
/** Cache an org's facts the way readNoticeOrgFacts does after a full read. */
const seedFacts = (org: string) => cache.set(noticeOrgFactsCacheKey(org), FACTS, 60_000);
const cached = (org: string) => cache.get(noticeOrgFactsCacheKey(org));

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.broadcasts.push({ channel: s.channel, event: s.event, factsCachedAtSend: h.state.cacheGet(h.state.factsKey) !== undefined }); });

beforeEach(() => {
    h.rows.clear();
    h.broadcasts.length = 0;
    h.state.factsKey = noticeOrgFactsCacheKey(ORG);
    h.state.cacheGet = (k) => cache.get(k);
    cache.invalidatePrefix('platform_notices:');
    cache.invalidatePrefix('org_features:');
    seedFacts(ORG);
    seedFacts(OTHER);
});

describe('the facts cache key is the one the notices reader keeps', () => {
    it('one key per org, under the notices prefix', () => {
        expect(noticeOrgFactsCacheKey(ORG)).toBe(`platform_notices:facts:${ORG}`);
        expect(noticeOrgFactsCacheKey(OTHER)).not.toBe(noticeOrgFactsCacheKey(ORG));
    });

    it('invalidateNoticeOrgFacts drops that org only; no org drops nothing', () => {
        invalidateNoticeOrgFacts(undefined);
        invalidateNoticeOrgFacts('');
        expect(cached(ORG)).toEqual(FACTS);
        invalidateNoticeOrgFacts(ORG);
        expect(cached(ORG)).toBeUndefined();
        expect(cached(OTHER)).toEqual(FACTS);
    });
});

describe('the module switches drop the facts before the features_update that re-reads `main`', () => {
    it('invalidateFeatureCache drops the org\'s facts with its switches', () => {
        invalidateFeatureCache(ORG);
        expect(cached(ORG)).toBeUndefined();
        expect(cached(OTHER)).toEqual(FACTS);
    });

    it('updateOrgFeatures: Fleet switched off — the facts are gone before the broadcast goes out', async () => {
        h.rows.set('organizations', { features: { fleet: { enabled: true } } });
        await updateOrgFeatures({ fleet: { enabled: false } }, ORG);
        const sent = h.broadcasts.filter((b) => b.event === 'features_update');
        expect(sent).toHaveLength(1);
        expect(sent[0]?.factsCachedAtSend).toBe(false);
        expect(cached(ORG)).toBeUndefined();
        expect(cached(OTHER)).toEqual(FACTS);
    });
});

describe('every settings write drops the facts before the settings_update that re-reads `main`', () => {
    it.each([
        ['Discord (a server bound or unbound)', () => updateDiscordSettings({ newRequestChannelId: '111111111111111111' }, ORG)],
        ['voice (LiveKit)', () => updateRadioConfig({ enabled: false }, ORG)],
        ['voice (Star Comms)', () => updateStarCommsConfig({ enabled: true }, ORG)],
        ['any other settings blob (one rule for every writer)', () => updateOpenGraphConfig({ title: 'x' }, ORG)],
    ] as const)('%s', async (_what, save) => {
        await save();
        const sent = h.broadcasts.filter((b) => b.event === 'settings_update');
        expect(sent).toHaveLength(1);
        expect(sent[0]?.channel).toBe(`db-changes-${ORG}`);
        expect(sent[0]?.factsCachedAtSend).toBe(false);
        expect(cached(ORG)).toBeUndefined();
        expect(cached(OTHER)).toEqual(FACTS);
    });
});
