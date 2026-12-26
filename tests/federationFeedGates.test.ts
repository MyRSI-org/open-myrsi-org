import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Federation feed: two gates that existed but did not cover the real path
// =============================================================================
// Both are the recon's dominant theme — the guard exists and one sibling door was
// never fitted.
//
// DEFECT 10 — the org KILL SWITCH. resolveContext refuses to render a suspended
// org's dashboards and lib/db/public.ts refuses its public page. The HTTP feed
// handler was given the same check, with the reason written at the call site: "the
// feed derives its org from the API KEY, not the host, so it never passed through
// that check and a suspended org kept federating." But the check sat on the HTTP
// handler ONLY — and every hosted tenant-to-tenant feed URL is same-platform, so
// syncTrustedFeeds takes the direct-DB branch and never reaches that handler. The
// kill switch worked against the outside world and not against the case it was
// written for.
//
// Worth noting for anyone reading the old test: tests/httpSurfaceHardening.test.ts
// is NAMED "a suspended org stops federating" while exercising only the HTTP path.
// It was true and insufficient — the name promised more than the assertion checked.
//
// DEFECT 11 — the INBOUND CLEARANCE CEILING. feed.inbound_max_clearance was applied
// to reports and to nothing else, while the External Feeds card presents ONE "Max
// Inbound Clearance" selector on the same row as three per-channel sync toggles. An
// admin setting it to Level 0 reasonably believed no classified partner material
// would enter their org; the partner's Level 5 bulletins arrived anyway. Warrants
// carry no classification_level column, so reports and bulletins are the only two
// channels the ceiling can govern — this closes the second.
//
// -----------------------------------------------------------------------------
// This file was originally written as a SOURCE SCAN — it grepped intel.ts for the
// call, for the argument, for the ordering of two indexOf() results. That style is
// what let group A's four regressions ship green: a grep for a call is satisfied
// by a call placed after `return`. It is rewritten here to RUN syncTrustedFeeds
// against a seeded store and assert what actually gets imported.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    /** The org verifyApiKey resolves the partner key to, or null to fail the key. */
    keyOrg: 'partner-org' as string | null,
    /** What the partner's feed serves. */
    feedData: { reports: [], warrants: [], bulletins: [], _meta: undefined } as Record<string, unknown>,
    /** Set to make the organizations read fail, i.e. a transient blip. */
    orgReadFails: false,
    feedDataCalls: 0,
    alerts: [] as Array<{ org: string; records: Array<Record<string, unknown>> }>,
    /** Called after each insert (the deadline test moves its clock here). */
    afterInsert: null as null | ((table: string) => void),
    /** The key's lookup fails (verifyApiKey throws ApiKeyLookupFailed). */
    keyFault: false,
    failSelect: null as string | null,
    /** 16.0.6 perf: every request the sync sends, `verb table` (the reads and writes a pull costs). */
    requests: [] as string[],
    /** 16.0.6 perf: the instant getPublicFeedData was asked (the partner's records read). */
    feedReadAt: null as string | null,
}));

vi.mock('../lib/ssrfGuard.js', async (real) => ({ ...(await real<object>()), safeShardFetch: (await import('./helpers/partnerServer')).partnerAnswer }));
vi.mock('../lib/db/intelNotices', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/intelNotices')>()),
    noticePulledNamesOurPeople: async (org: string, records: Array<Record<string, unknown>>) => { h.alerts.push({ org, records }); return 0; },
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        const neqs: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;

        const matched = () => (h.rows[table] || []).filter(r => eqs.every(([c, v]) => r[c] === v) && neqs.every(([c, v]) => (r[c] ?? null) !== null && r[c] !== v));

        const settle = (): { data: unknown; error: unknown } => {
            h.requests.push(`${verb} ${table}`);
            if (table === 'organizations' && verb === 'select' && h.orgReadFails) {
                return { data: null, error: { message: 'connection reset' } };
            }
            if (verb === 'select' && h.failSelect === table) return { data: null, error: { code: '57014', message: 'canceling statement' } };
            if (verb === 'insert') {
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (h.rows[table] || []).length;
                const out = arr.map((r, i) => ({ id: `${table}-${base + i + 1}`, ...r }));
                h.rows[table] = (h.rows[table] || []).concat(out);
                h.afterInsert?.(table);
                return { data: out, error: null };
            }
            if (verb === 'update') {
                matched().forEach(r => Object.assign(r, payload));
                return { data: null, error: null };
            }
            if (verb === 'delete') {
                const doomed = new Set(matched());
                h.rows[table] = (h.rows[table] || []).filter(r => !doomed.has(r));
                return { data: null, error: null };
            }
            return { data: matched().map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: () => builder,
            insert: (p: unknown) => { verb = 'insert'; payload = p; return builder; },
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return builder; },
            neq: (c: string, v: unknown) => { neqs.push([c, v]); return builder; },
            in: () => builder, is: () => builder, or: () => builder, not: () => builder,
            ilike: () => builder, order: () => builder, limit: () => builder,
            single: async () => { const r = settle(); return { data: (r.data as unknown[] | null)?.[0] ?? null, error: r.error }; },
            maybeSingle: async () => { const r = settle(); return { data: (r.data as unknown[] | null)?.[0] ?? null, error: r.error }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
        broadcastToOrg: () => {},
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

vi.mock('../lib/db/system.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/system')>();
    return {
        ...actual,
        verifyApiKey: async () => {
            if (h.keyFault) throw new (await import('../lib/errors')).ApiKeyLookupFailed();
            // The row as verifyApiKey accepts it: its alliance stamp with it.
            return h.keyOrg ? { id: 'partner-key', organization_id: h.keyOrg, scopes: ['feed'], alliance_id: null } : null;
        },
        getPublicFeedData: async () => { h.feedDataCalls++; h.feedReadAt = new Date().toISOString(); return h.feedData; },
        getIntelSharingConfig: async () => ({ maxShareableClearance: 5 }),
    };
});

vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));

const { syncTrustedFeeds, syncTrustedFeed } = await import('../lib/db/intel');
const { feedOrgServableStatus, _resetFeedKeyLimit } = await import('../lib/db/feedGate');

const ORG = 'local-org';
const PARTNER = 'partner-org';

/** Seed one same-platform feed row owned by ORG, pointing at PARTNER. */
function seedFeed(over: Record<string, unknown> = {}) {
    h.rows.trusted_intel_feeds = [{
        id: 'feed-1', organization_id: ORG, label: 'Alliance: Partner',
        url: 'https://partner.myrsi.org/api/query?target=feed',
        api_key: 'enc:partner-key', last_synced_at: null, created_at: '2026-01-01',
        sync_reports: true, sync_warrants: true, sync_bulletins: true,
        inbound_max_clearance: 5, ...over,
    }];
}

const bulletin = (over: Record<string, unknown> = {}) => ({
    id: 'b-1', title: 'Contact report', body: 'Hostiles sighted',
    threat_level: 'High', classification_level: 0, ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
    id: 'r-1', target_id: 'TGT-1', subject_type: 'Person', summary: 'Sighting', classification_level: 0, ...over,
});

const imported = (table: string) => h.rows[table] || [];
const messages = (res: { feedResults: Array<{ message: string }> }) => res.feedResults.map(r => r.message).join(' | ');

beforeEach(() => {
    h.rows = {
        organizations: [
            { id: PARTNER, subscription_status: 'active' },
            { id: ORG, subscription_status: 'active' },
        ],
        trusted_intel_feeds: [],
        intel_reports: [],
        intel_bulletins: [],
        warrants: [],
        security_limiting_markers: [],
        intel_bulletin_limiting_markers: [],
        // The partner's key is a manual one (no alliance on it, no pair naming it): the feed's scope reads it.
        api_keys: [{ id: 'partner-key', organization_id: PARTNER, alliance_id: null }],
        org_alliances: [],
    };
    h.keyOrg = PARTNER;
    h.feedData = { reports: [], warrants: [], bulletins: [], _meta: undefined };
    h.orgReadFails = false;
    h.feedDataCalls = 0;
    h.alerts = [];
    h.afterInsert = null;
    h.keyFault = false;
    h.failSelect = null;
    h.requests = [];
    h.feedReadAt = null;
});

// ---------------------------------------------------------------------------
// The gate itself
// ---------------------------------------------------------------------------
describe('feedOrgServableStatus', () => {
    const client = { from: (t: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => {
        if (h.orgReadFails) return { data: null, error: { message: 'blip' } };
        const row = (h.rows[t] || []).find(r => r.id === PARTNER);
        return { data: row ?? null, error: null };
    } }) }) }) };

    it('serves an active org', async () => {
        expect(await feedOrgServableStatus(client as never, PARTNER)).toBe('ok');
    });

    for (const status of ['suspended', 'deleted']) {
        it(`blocks a ${status} org`, async () => {
            h.rows.organizations[0].subscription_status = status;
            expect(await feedOrgServableStatus(client as never, PARTNER)).toBe('blocked');
        });
    }

    it('reports a transient read failure as UNAVAILABLE, not blocked', async () => {
        // A database blip must not look like a deliberate suspension and tear down
        // every federation relationship on the platform.
        h.orgReadFails = true;
        expect(await feedOrgServableStatus(client as never, PARTNER)).toBe('unavailable');
    });

    it('fails closed on a missing org id', async () => {
        expect(await feedOrgServableStatus(client as never, '')).toBe('blocked');
    });
});

// ---------------------------------------------------------------------------
describe('a retired feed (blank key: deleted while its intel was on file) is never synced', () => {
    it('Sync now reads no data for it and imports nothing; with no other feed it says none is configured', async () => {
        seedFeed({ api_key: '' });
        h.feedData = { reports: [report()], warrants: [], bulletins: [bulletin()], _meta: undefined };
        const res = await syncTrustedFeeds(1, false, ORG);
        expect(h.feedDataCalls).toBe(0);
        expect(imported('intel_reports')).toEqual([]);
        expect(messages(res)).toMatch(/No trusted feeds configured/);
    });
});

// The 16.0.6 review: the source org's Intelligence switch is the boundary on the same-platform pull too.
describe('a source org with Intelligence switched off federates nothing', () => {
    it('refused in words, nothing read and nothing imported; switched back on, it federates', async () => {
        h.rows.organizations[0].features = { intel: { enabled: false } };
        seedFeed();
        h.feedData = { reports: [report()], warrants: [], bulletins: [bulletin()], _meta: undefined };
        const res = await syncTrustedFeeds(1, false, ORG);
        expect(res.feedResults).toEqual([expect.objectContaining({ status: 'error', message: 'Feed returned HTTP 403.' })]);
        expect(h.feedDataCalls).toBe(0);
        expect(imported('intel_bulletins')).toEqual([]);
        expect(imported('intel_reports')).toEqual([]);

        _resetFeedKeyLimit();
        h.rows.organizations[0].features = { intel: { enabled: true } };
        await syncTrustedFeeds(1, true, ORG);
        expect(h.feedDataCalls).toBe(1);
    });
});

// DEFECT 10 — the kill switch on the path that actually runs
// ---------------------------------------------------------------------------
describe('a suspended source org stops federating', () => {
    it('imports nothing when the partner org is suspended', async () => {
        h.rows.organizations[0].subscription_status = 'suspended';
        seedFeed();
        h.feedData = { reports: [report()], warrants: [], bulletins: [bulletin()], _meta: undefined };

        const res = await syncTrustedFeeds(1, false, ORG);

        expect(messages(res)).toMatch(/HTTP 403/);
        expect(imported('intel_bulletins')).toEqual([]);
        expect(imported('intel_reports')).toEqual([]);
    });

    it('never even READS the suspended org\'s rows', async () => {
        // The order matters: the gate has to sit after the key check (it needs the
        // org) and before the data read, or the suspended org's rows are already in
        // hand when the refusal happens.
        h.rows.organizations[0].subscription_status = 'suspended';
        seedFeed();
        await syncTrustedFeeds(1, false, ORG);
        expect(h.feedDataCalls).toBe(0);
    });

    it('a soft-deleted org is blocked the same way', async () => {
        h.rows.organizations[0].subscription_status = 'deleted';
        seedFeed();
        h.feedData = { reports: [], warrants: [], bulletins: [bulletin()], _meta: undefined };
        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_bulletins')).toEqual([]);
    });

    // Mutation proven red: drop the `suspended_at != null` line from feedOrgServableStatus —
    // the org is 'active' by status, so the switch reads ok and the bulletin imports.
    it('an OPERATOR-suspended org is blocked the same way', async () => {
        h.rows.organizations[0].subscription_status = 'active';
        h.rows.organizations[0].suspended_at = '2026-09-12T00:00:00.000Z';
        seedFeed();
        h.feedData = { reports: [], warrants: [], bulletins: [bulletin()], _meta: undefined };
        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_bulletins')).toEqual([]);
        expect(h.feedDataCalls).toBe(0);
    });

    it('a transient blip SKIPS rather than blocks, with a different message', async () => {
        h.orgReadFails = true;
        seedFeed();
        h.feedData = { reports: [], warrants: [], bulletins: [bulletin()], _meta: undefined };

        const res = await syncTrustedFeeds(1, false, ORG);
        expect(messages(res)).toMatch(/HTTP 503/);
        expect(messages(res)).not.toMatch(/HTTP 403/);
        expect(imported('intel_bulletins')).toEqual([]);
    });

    it('an ACTIVE partner still federates — the gate must not close the door on everyone', async () => {
        seedFeed();
        h.feedData = { reports: [], warrants: [], bulletins: [bulletin()], _meta: undefined };

        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_bulletins')).toHaveLength(1);
        expect(h.feedDataCalls).toBe(1);
    });

    it('a revoked partner key is refused before the gate is consulted', async () => {
        h.keyOrg = null;
        seedFeed();
        h.feedData = { reports: [], warrants: [], bulletins: [bulletin()], _meta: undefined };

        const res = await syncTrustedFeeds(1, false, ORG);
        expect(messages(res)).toMatch(/HTTP 403/);
        expect(imported('intel_bulletins')).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// DEFECT 11 — the inbound clearance ceiling covers both channels
// ---------------------------------------------------------------------------
describe('the inbound clearance ceiling', () => {
    it('drops BULLETINS above the ceiling — the half that was missing', async () => {
        seedFeed({ inbound_max_clearance: 0 });
        h.feedData = {
            reports: [],
            warrants: [],
            bulletins: [
                bulletin({ id: 'b-open', title: 'Open', classification_level: 0 }),
                bulletin({ id: 'b-secret', title: 'Secret', classification_level: 3 }),
            ],
            _meta: undefined,
        };

        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_bulletins').map(b => b.title)).toEqual(['Open']);
    });

    it('drops REPORTS above the ceiling (unchanged behaviour)', async () => {
        seedFeed({ inbound_max_clearance: 1 });
        h.feedData = {
            reports: [
                report({ id: 'r-open', target_id: 'A', classification_level: 1 }),
                report({ id: 'r-secret', target_id: 'B', classification_level: 4 }),
            ],
            warrants: [], bulletins: [], _meta: undefined,
        };

        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_reports').map(r => r.target_id)).toEqual(['A']);
    });

    it('admits material exactly AT the ceiling', async () => {
        // An off-by-one here silently drops the level the admin chose to accept.
        seedFeed({ inbound_max_clearance: 3 });
        h.feedData = {
            reports: [], warrants: [],
            bulletins: [bulletin({ title: 'At the line', classification_level: 3 })],
            _meta: undefined,
        };

        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_bulletins')).toHaveLength(1);
    });

    it('both channels share the same default when the column is null', async () => {
        // A ceiling that defaults differently per channel is the drift this closed.
        seedFeed({ inbound_max_clearance: null });
        h.feedData = {
            reports: [
                report({ id: 'r-5', target_id: 'A', classification_level: 5 }),
                report({ id: 'r-6', target_id: 'B', classification_level: 6 }),
            ],
            warrants: [],
            bulletins: [
                bulletin({ title: 'Five', classification_level: 5 }),
                bulletin({ title: 'Six', classification_level: 6 }),
            ],
            _meta: undefined,
        };

        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_reports').map(r => r.target_id)).toEqual(['A']);
        expect(imported('intel_bulletins').map(b => b.title)).toEqual(['Five']);
    });

    it('a bulletin with no classification_level is treated as unclassified', async () => {
        seedFeed({ inbound_max_clearance: 0 });
        h.feedData = {
            reports: [], warrants: [],
            bulletins: [{ id: 'b-x', title: 'No level', body: 'text', threat_level: 'Low' }],
            _meta: undefined,
        };

        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_bulletins')).toHaveLength(1);
    });

    it('the row above the ceiling is never written at all', async () => {
        // Not "written then filtered on read": the ceiling exists so the classified
        // partner row never enters the org's database.
        seedFeed({ inbound_max_clearance: 0 });
        h.feedData = {
            reports: [], warrants: [],
            bulletins: [bulletin({ title: 'Secret', classification_level: 5 })],
            _meta: undefined,
        };

        await syncTrustedFeeds(1, false, ORG);
        expect(imported('intel_bulletins')).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// ONE feed's sync (the scheduled pull's unit) and how it ended
// ---------------------------------------------------------------------------
describe('syncTrustedFeed: one feed, read by org AND id, and its outcome', () => {
    it('an active partner is `ok` and imports; the same gates hold as on the whole-org sync', async () => {
        seedFeed();
        h.feedData = { reports: [], warrants: [], bulletins: [bulletin()], _meta: undefined };
        const out = await syncTrustedFeed(ORG, 'feed-1');
        expect(out.outcome).toBe('ok');
        expect(out.bulletins).toBe(1);
        expect(imported('intel_bulletins')).toHaveLength(1);
    });

    it('the partner saying no is `refused` (a suspended org, a revoked key); a blip is `failed`', async () => {
        seedFeed();
        h.rows.organizations[0].subscription_status = 'suspended';
        expect((await syncTrustedFeed(ORG, 'feed-1')).outcome).toBe('refused');
        h.rows.organizations[0].subscription_status = 'active';
        h.keyOrg = null;
        expect((await syncTrustedFeed(ORG, 'feed-1')).outcome).toBe('refused');
        h.keyOrg = PARTNER;
        h.orgReadFails = true;
        expect((await syncTrustedFeed(ORG, 'feed-1')).outcome).toBe('failed');
        expect(imported('intel_bulletins')).toEqual([]);
    });

    it('another org\'s feed id reads nothing and pulls nothing', async () => {
        seedFeed();
        h.feedData = { reports: [report()], warrants: [], bulletins: [bulletin()], _meta: undefined };
        const out = await syncTrustedFeed('another-org', 'feed-1');
        expect(out.outcome).toBe('failed');
        expect(h.feedDataCalls).toBe(0);
        expect(imported('intel_reports')).toEqual([]);
    });

    it('the pull takes no warrants (no officer ran it); an officer\'s Sync still does', async () => {
        seedFeed();
        h.feedData = { reports: [], warrants: [{ id: 'w-1', target_rsi_handle: 'Bad', reason: 'Piracy', action: 'Detain', status: 'Active' }], bulletins: [], _meta: undefined };
        await syncTrustedFeed(ORG, 'feed-1');
        expect(imported('warrants')).toEqual([]);
        await syncTrustedFeeds(1, false, ORG);
        expect(imported('warrants')).toHaveLength(1);
    });

    it('The reports a pull brought in go to the alert, with their level here and their handle; none, no alert', async () => {
        seedFeed();
        h.feedData = { reports: [report({ id: 'r-9', target_id: 'Halvorsen', subject_type: 'Person', classification_level: 2 })], warrants: [], bulletins: [], _meta: undefined };
        await syncTrustedFeed(ORG, 'feed-1');
        expect(h.alerts).toHaveLength(1);
        expect(h.alerts[0].org).toBe(ORG);
        expect(h.alerts[0].records).toEqual([expect.objectContaining({ target_id: 'Halvorsen', subject_type: 'Person', level: 2, markers: [] })]);
        // The same record again is a duplicate: nothing new, no alert.
        await syncTrustedFeed(ORG, 'feed-1');
        expect(h.alerts).toHaveLength(1);
    });

    it('the scheduled pull\'s deadline: nothing is imported past it, the cursor stays, `failed`; the next pull brings the rest', async () => {
        _resetFeedKeyLimit();
        seedFeed();
        h.feedData = {
            reports: [
                report({ id: 'r-1', target_id: 'TGT-1', summary: 'Sighting one' }),
                report({ id: 'r-2', target_id: 'TGT-2', summary: 'Sighting two' }),
                report({ id: 'r-3', target_id: 'TGT-3', summary: 'Sighting three' }),
            ],
            warrants: [], bulletins: [bulletin()], _meta: undefined,
        };
        const t0 = Date.now();
        let clock = t0;
        const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
        // The first record's import runs the clock past the deadline (a slow round trip).
        h.afterInsert = (t) => { if (t === 'intel_reports') clock = t0 + 120_000; };
        const out = await syncTrustedFeed(ORG, 'feed-1', { deadlineMs: t0 + 60_000 }).finally(() => {
            spy.mockRestore();
            h.afterInsert = null;
        });
        expect(out.outcome).toBe('failed');
        expect(out.reports).toBe(1);
        expect(imported('intel_reports').map((r) => r.external_id)).toEqual(['r-1']);
        expect(imported('intel_bulletins')).toEqual([]);
        expect(h.rows.trusted_intel_feeds[0].last_synced_at).toBeNull();
        expect(messages(out)).toContain('The pull ran out of time and stopped. The rest comes in on the next pull.');
        // The next pull is offered the same window again: the rest comes in, r-1 is a duplicate, and the cursor moves.
        const next = await syncTrustedFeed(ORG, 'feed-1');
        expect(next.outcome).toBe('ok');
        expect(imported('intel_reports').map((r) => r.external_id)).toEqual(['r-1', 'r-2', 'r-3']);
        expect(imported('intel_bulletins')).toHaveLength(1);
        expect(h.rows.trusted_intel_feeds[0].last_synced_at).toEqual(expect.any(String));
    });

    it('a deadline not reached changes nothing: the pull is `ok` and the cursor moves', async () => {
        _resetFeedKeyLimit();
        seedFeed();
        h.feedData = { reports: [report()], warrants: [], bulletins: [bulletin()], _meta: undefined };
        const out = await syncTrustedFeed(ORG, 'feed-1', { deadlineMs: Date.now() + 60_000 });
        expect(out.outcome).toBe('ok');
        expect(imported('intel_reports')).toHaveLength(1);
        expect(imported('intel_bulletins')).toHaveLength(1);
        expect(h.rows.trusted_intel_feeds[0].last_synced_at).toEqual(expect.any(String));
    });
});

// ---------------------------------------------------------------------------
// 12-05 deferrals: a key that could not be checked, a pull a caveat held back
// ---------------------------------------------------------------------------
describe('a key lookup fault is a failure; a caveat hold is held', () => {
    // Mutant: verifyApiKey answering null on a fault (or this catch mapping it to `refused`) makes this `refused`.
    it('The partner key could not be checked: `failed` in its own words, nothing read, nothing imported', async () => {
        seedFeed();
        h.keyFault = true;
        h.feedData = { reports: [report()], warrants: [], bulletins: [bulletin()], _meta: undefined };
        const out = await syncTrustedFeed(ORG, 'feed-1');
        expect(out.outcome).toBe('failed');
        expect(messages(out)).toContain('Feed returned HTTP 503.');
        expect(messages(out)).not.toContain('partner-key');
        expect(h.feedDataCalls).toBe(0);
        expect(imported('intel_reports')).toEqual([]);
        // A refused key keeps its refusal.
        h.keyFault = false;
        h.keyOrg = null;
        _resetFeedKeyLimit();
        expect((await syncTrustedFeed(ORG, 'feed-1')).outcome).toBe('refused');
    });

    // Mutant: put `retracted` back into the failed test (or drop `retractedByFault`) and the first goes `failed` (or the last `held`).
    it('Held back by a caveat rule alone is `held`, the cursor kept; a marker read that failed stays `failed`', async () => {
        seedFeed();
        _resetFeedKeyLimit();
        h.feedData = { reports: [report({ limiting_markers: ['NOFORN'] })], warrants: [], bulletins: [], _meta: undefined };
        const held = await syncTrustedFeed(ORG, 'feed-1');
        expect(held.outcome).toBe('held');
        expect(imported('intel_reports')).toEqual([]);
        expect(h.rows.trusted_intel_feeds[0].last_synced_at).toBeNull();
        // Codes not sent whole are a caveat we cannot honour: held the same way.
        _resetFeedKeyLimit();
        h.feedData = { reports: [report({ limiting_markers: 'NOFORN' })], warrants: [], bulletins: [], _meta: undefined };
        expect((await syncTrustedFeed(ORG, 'feed-1')).outcome).toBe('held');
        // The markers could not be read: a fault, not a caveat rule.
        _resetFeedKeyLimit();
        h.failSelect = 'security_limiting_markers';
        h.feedData = { reports: [report({ limiting_markers: ['NOFORN'] })], warrants: [], bulletins: [], _meta: undefined };
        expect((await syncTrustedFeed(ORG, 'feed-1')).outcome).toBe('failed');
        expect(imported('intel_reports')).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 16.0.6 perf: the scheduled pull's sync costs three requests fewer, and its cursor closes the mid-pull gap
// ---------------------------------------------------------------------------
describe('the pull path: the claimed row handed in, the cursor answered, the verified key row used', () => {
    const feedRow = () => ({ ...h.rows.trusted_intel_feeds[0] }) as unknown as NonNullable<Parameters<typeof syncTrustedFeed>[2]>['feed'];
    const T0 = Date.parse('2026-12-15T09:00:00.000Z');

    it('handed the claimed row and asked for the cursor: no feed read, no key read for the scope, no cursor write', async () => {
        _resetFeedKeyLimit();
        seedFeed();
        h.feedData = { reports: [report()], warrants: [], bulletins: [], _meta: undefined };
        // Before: the same pull reading its feed and writing its own cursor (the officer's path, unchanged).
        await syncTrustedFeed(ORG, 'feed-1');
        const before = [...h.requests];
        expect(before.filter((r) => r === 'select trusted_intel_feeds')).toHaveLength(1);
        expect(before.filter((r) => r === 'select api_keys')).toHaveLength(0);
        expect(before.filter((r) => r === 'update trusted_intel_feeds')).toHaveLength(1);
        // After: the scheduled pull's shape.
        _resetFeedKeyLimit();
        seedFeed();
        h.rows.intel_reports = [];
        h.requests = [];
        const out = await syncTrustedFeed(ORG, 'feed-1', { feed: feedRow(), cursorToCaller: true });
        expect(out.outcome).toBe('ok');
        expect(h.requests.filter((r) => r.endsWith(' trusted_intel_feeds'))).toEqual([]);
        expect(h.requests.filter((r) => r.endsWith(' api_keys'))).toEqual([]);
        expect(h.rows.trusted_intel_feeds[0].last_synced_at).toBeNull();
        expect(out.cursor).toEqual(expect.any(String));
        // The two shapes import the same and differ by exactly the feed read and the cursor write.
        expect(before.length - h.requests.length).toBe(2);
    });

    it('a row of another org or id is not trusted: the feed is read by org AND id as before', async () => {
        _resetFeedKeyLimit();
        seedFeed();
        await syncTrustedFeed(ORG, 'feed-1', { feed: Object.assign(feedRow()!, { organization_id: PARTNER }), cursorToCaller: true });
        expect(h.requests.filter((r) => r === 'select trusted_intel_feeds')).toHaveLength(1);
        h.requests = [];
        await syncTrustedFeed(ORG, 'feed-1', { feed: Object.assign(feedRow()!, { id: 'feed-2' }), cursorToCaller: true });
        expect(h.requests.filter((r) => r === 'select trusted_intel_feeds')).toHaveLength(1);
    });

    it('the cursor is the instant BEFORE the partner\'s records were read, never the end of the import (a record written mid-pull is offered again)', async () => {
        _resetFeedKeyLimit();
        seedFeed();
        h.feedData = { reports: [report()], warrants: [], bulletins: [bulletin()], _meta: undefined };
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(T0);
            // The import takes a minute: a record the partner writes in that minute is after the read.
            h.afterInsert = () => vi.setSystemTime(T0 + 60_000);
            const out = await syncTrustedFeed(ORG, 'feed-1', { feed: feedRow(), cursorToCaller: true });
            expect(h.feedReadAt).toBe(new Date(T0).toISOString());
            expect(out.cursor).toBe(new Date(T0).toISOString());
            // The officer's Sync writes the same instant itself.
            _resetFeedKeyLimit();
            seedFeed();
            vi.setSystemTime(T0);
            await syncTrustedFeed(ORG, 'feed-1');
            expect(h.rows.trusted_intel_feeds[0].last_synced_at).toBe(new Date(T0).toISOString());
        } finally {
            h.afterInsert = null;
            vi.useRealTimers();
        }
    });

    it('a pull whose cursor stays answers none (held back by a caveat rule)', async () => {
        _resetFeedKeyLimit();
        seedFeed();
        h.feedData = { reports: [report({ limiting_markers: ['NOFORN'] })], warrants: [], bulletins: [], _meta: undefined };
        const out = await syncTrustedFeed(ORG, 'feed-1', { feed: feedRow(), cursorToCaller: true });
        expect(out.outcome).toBe('held');
        expect(out.cursor).toBeUndefined();
    });
});
