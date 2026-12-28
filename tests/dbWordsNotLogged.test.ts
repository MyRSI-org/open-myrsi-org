import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakeDb } from './fixtures/placesFakeDb';
import type { IntelWriteDb, Row } from './fixtures/intelWriteDb';

// =============================================================================
// A database's own words (a PostgREST error's message, details and hint) reach no log and no operator's summary. safeFetch logs
// our label and the code; the ship catalogue repair says fixed words for a step that failed and logs its code. The REAL
// safeFetch and repairShipCatalogDuplicates; the intelligence feed's and the ally share's lines too (the REAL syncTrustedFeed
// and shareBulletinWithAllies, over the stores their own suites use; a pull's inserts and per-record throws, the share's read,
// insert and per-ally throws).
// =============================================================================

const h = vi.hoisted(() => ({
    lines: [] as Array<{ level: string; msg: string; fields?: unknown }>,
    failMerge: null as unknown,
    failGroupRead: null as unknown,
    /** Every upsert answers a PostgREST error carrying the database's words. */
    failUpsert: false,
    /** Which store answers (the ship catalogue's stub, the feed's or the ally share's), and a throw on the nth read of a table. */
    store: 'ships' as 'ships' | 'feed' | 'ally',
    feedDb: null as unknown as FakeDb,
    allyDb: null as unknown as IntelWriteDb,
    fetchBody: '',
    fromCounts: {} as Record<string, number>,
    throwOn: null as null | { table: string; nth: number },
    /** Every statement of the ships store answers a PostgREST error carrying the database's words. */
    errorAll: false,
}));

vi.mock('../lib/log.js', () => {
    const take = (level: string) => (msg: string, fields?: unknown) => { h.lines.push({ level, msg, fields }); };
    const log: Record<string, unknown> = { debug: take('debug'), info: take('info'), warn: take('warn'), error: take('error') };
    log.child = () => log;
    return { log };
});

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.feedDb = makeFakeDb();
    h.allyDb = makeIntelWriteDb();
    type Client = { from: (t: string) => Record<string, unknown>; rpc: (f: string, a: Record<string, unknown>) => unknown };
    const rows: Record<string, Array<Record<string, unknown>>> = {
        platform_ships: [
            { id: 1, name: 'Cutlass Black', external_uuid: 'u-1', external_api_id: null, image_url: 'x' },
            { id: 2, name: 'Cutlass Black (variant)', external_uuid: 'u-2', external_api_id: null, image_url: null },
        ],
        user_ships: [],
    };
    const shipsFrom = (table: string) => {
        let verb = 'select';
        /** A keyset page's cursor: the rows after it. */
        let after = 0;
        const b: Record<string, unknown> = {};
        b.gt = (col: string, v: unknown) => { if (col === 'id' && typeof v === 'number') after = v; return b; };
        for (const m of ['select', 'in', 'eq', 'is', 'not', 'order', 'limit', 'range', 'lte', 'or', 'gte', 'lt', 'neq']) b[m] = () => b;
        b.maybeSingle = () => new Promise((res, rej) => { (b.then as (a: unknown, c: unknown) => unknown)(res, rej); });
        b.single = b.maybeSingle;
        b.upsert = () => { verb = 'upsert'; return b; };
        b.insert = () => { verb = 'insert'; return b; };
        b.update = () => { verb = 'update'; return b; };
        b.delete = () => { verb = 'delete'; return b; };
        b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
            if (h.errorAll) return Promise.resolve({ data: null, error: { code: '23505', message: DB_WORDS[0], details: DB_WORDS[1], hint: DB_WORDS[2] } }).then(res, rej);
            if (table === 'platform_ships' && verb === 'select' && h.failGroupRead) {
                const once = h.failGroupRead;
                h.failGroupRead = null;
                return Promise.reject(once).then(res, rej);
            }
            if (table === 'user_ships' && verb === 'update' && h.failMerge) return Promise.reject(h.failMerge).then(res, rej);
            if (verb === 'upsert' && h.failUpsert) {
                return Promise.resolve({ data: null, error: { code: '23505', message: DB_WORDS[0], details: DB_WORDS[1], hint: DB_WORDS[2] } }).then(res, rej);
            }
            // A delete answers its RETURNING rows.
            return Promise.resolve({ data: verb === 'select' || verb === 'delete' ? (rows[table] ?? []).filter((r) => Number(r.id) > after) : null, error: null }).then(res, rej);
        };
        return b;
    };
    const from = (table: string) => {
        h.fromCounts[table] = (h.fromCounts[table] ?? 0) + 1;
        if (h.throwOn?.table === table && h.throwOn.nth === h.fromCounts[table]) throw dbError();
        if (h.store === 'feed') {
            const q = (h.feedDb.client as Client).from(table);
            q.ilike = (col: string, v: string) => (q.eq as (c: string, x: unknown) => unknown)(col, v);
            return q;
        }
        if (h.store === 'ally') return (h.allyDb.client as Client).from(table);
        return shipsFrom(table);
    };
    const rpc = (f: string, a: Record<string, unknown>) => ((h.store === 'ally' ? h.allyDb.client : h.feedDb.client) as Client).rpc(f, a);
    return {
        supabase: { from, rpc },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/ssrfGuard.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), safeShardFetch: vi.fn(async () => ({ status: 200, body: h.fetchBody })),
}));
vi.mock('../lib/crypto.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), decryptSecret: (v: string) => v, encryptSecret: (v: string) => v,
}));

vi.mock('../lib/db/uex', async (o) => ({
    ...(await o<object>()),
    fetchUexStarSystems: async () => [{ id: 1, name: 'Stanton', code: 'ST' }],
    fetchUexOrbits: async () => [], fetchUexPlanets: async () => [], fetchUexMoons: async () => [], fetchUexSpaceStations: async () => [],
    fetchUexCities: async () => [], fetchUexOutposts: async () => [], fetchUexPois: async () => [],
}));

const { safeFetch } = await import('../lib/db/common');
const { repairShipCatalogDuplicates, syncShipCatalog } = await import('../lib/db/fleet');
const { syncPlatformLocations } = await import('../lib/db/locations');
const { syncTrustedFeed, shareBulletinWithAllies } = await import('../lib/db/intel');
const { seedWorld, ORG: ALLY_ORG } = await import('./fixtures/intelWorld');
const { seedNewOrganization } = await import('../lib/db/seeder');
const { partnerStampAtFiling } = await import('../lib/db/alliances/priority');
const { resolveReportOwed } = await import('../lib/db/intelNotices');
const { sendDueOperationReminders } = await import('../api/cron_reminders');
const { buildAnnouncementEmbedInput } = await import('../api/actions/operations');
const { logDiplomaticEvent } = await import('../lib/db/diplomacy');
const { getActiveTenantNotices, invalidatePlatformNoticeCaches } = await import('../lib/db/tenantNotices');

// The client mock above reads these when a query settles, never at import.
const DB_WORDS = ['duplicate key value violates unique constraint "user_ships_pkey"', 'Key (ship_id)=(2) already exists.', 'Drop the index first'];
const dbError = () => Object.assign(new Error(DB_WORDS[0]), { code: '23505', details: DB_WORDS[1], hint: DB_WORDS[2] });
const logged = () => JSON.stringify(h.lines);
/** Whether `text` holds any of the database's words, as written or as JSON writes them (the first carries quotes). */
const holdsDbWords = (text: string) => DB_WORDS.some((w) => text.includes(w) || text.includes(JSON.stringify(w).slice(1, -1)));

beforeEach(() => {
    h.lines.length = 0;
    h.failMerge = null;
    h.failGroupRead = null;
    h.failUpsert = false;
    h.store = 'ships';
    h.fromCounts = {};
    h.throwOn = null;
    h.errorAll = false;
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
        data: [{ id: 77, uuid: 'u-1', name: 'Cutlass Black' }, { id: 77, uuid: 'u-2', name: 'Cutlass Black' }],
        meta: { current_page: 1, last_page: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('safeFetch', () => {
    it.each(['XX000', '42P01'])('over an error carrying details and hint (code %s) logs our label and the code, never the database\'s words', async (code) => {
        const answer = await safeFetch(Promise.resolve({ data: null, error: { code, message: DB_WORDS[0], details: DB_WORDS[1], hint: DB_WORDS[2] } }), ['fallback'], 'Failed to read the thing');
        expect(answer).toEqual(['fallback']);
        expect(h.lines.length).toBeGreaterThan(0);
        expect(holdsDbWords(logged())).toBe(false);
        expect(logged()).toContain('Failed to read the thing');
        expect(logged()).toContain(code);
    });

    it('over a query that throws logs its kind and code, never its message', async () => {
        const answer = await safeFetch(Promise.reject(dbError()), 0, 'Failed to count');
        expect(answer).toBe(0);
        expect(holdsDbWords(logged())).toBe(false);
        expect(logged()).toContain('23505');
    });
});

describe('the ship catalogue repair', () => {
    it('a merge that fails leaves no database text in the summary or the log', async () => {
        h.failMerge = dbError();
        const out = await repairShipCatalogDuplicates();
        expect(out.errors).toBe(1);
        expect(out.summary).toEqual(['ERROR merging id:2 → id:1: the merge did not complete.']);
        expect(holdsDbWords(`${out.summary.join(' ')} ${logged()}`)).toBe(false);
        expect(logged()).toContain('23505');
    });

    it('a group that fails says fixed words too', async () => {
        h.failGroupRead = dbError();
        const out = await repairShipCatalogDuplicates();
        expect(out.summary).toEqual(['ERROR processing API id 77: this group could not be repaired.']);
        expect(holdsDbWords(`${out.summary.join(' ')} ${logged()}`)).toBe(false);
    });

    it('a merge that lands is said as before (vacuity)', async () => {
        const out = await repairShipCatalogDuplicates();
        expect(out.errors).toBe(0);
        expect(out.summary[0]).toMatch(/^Merged "Cutlass Black \(variant\)" \(id:2, 0 refs\) → "Cutlass Black" \(id:1\)$/);
    });
});

describe('the catalogue syncs', () => {
    it("a ship upsert that fails logs our label and the code, never the database's words", async () => {
        h.failUpsert = true;
        const out = await syncShipCatalog();
        expect(out.errors).toBeGreaterThan(0);
        const line = h.lines.find((l) => l.msg === 'ship upsert failed');
        expect(line?.fields).toMatchObject({ code: '23505' });
        expect(holdsDbWords(logged())).toBe(false);
    });

    it("a location row that fails is named in the operator's summary by our label and the code, never the database's words", async () => {
        h.failUpsert = true;
        const out = await syncPlatformLocations();
        expect(out.perKind.star_system.perRowErrors).toEqual(['star_system "Stanton": could not be saved (code 23505).']);
        expect(holdsDbWords(`${out.perKind.star_system.perRowErrors.join(' ')} ${JSON.stringify(out)} ${logged()}`)).toBe(false);
    });
});

describe('the intelligence feed', () => {
    const ORG = '11111111-1111-4111-8111-111111111111';
    const FEED = 'f0000000-0000-4000-8000-000000000003';
    const FAULT = { code: '23505', message: DB_WORDS[0] };
    const pull = async () => await syncTrustedFeed(ORG, FEED, { adminId: 1 });
    beforeEach(() => {
        h.store = 'feed';
        h.feedDb.reset();
        h.feedDb.tables.trusted_intel_feeds = [{
            id: FEED, organization_id: ORG, label: 'Hawks feed', url: 'https://example.com/hawks', api_key: 'enc:partner', last_synced_at: null,
            created_at: '2026-01-01T00:00:00Z', sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: 5, partner_organization_id: null,
        }];
        h.fetchBody = JSON.stringify({
            reports: [{ id: 'remote-1', target_id: 'Kestrel', summary: 'Seen at Yela', subject_type: 'Person', classification_level: 0, created_at: '2026-11-01T00:00:00Z' }],
            warrants: [{ id: '99999999-9999-4999-8999-999999999999', target_rsi_handle: 'Kestrel', reason: 'Fired on a hauler', action: 'High Caution', status: 'Standing', created_at: '2026-11-01T00:00:00Z' }],
            bulletins: [{ title: 'Pirates at Yela', body: 'Stay clear', created_at: '2026-11-01T00:00:00Z' }],
        });
    });

    it('a pull with nothing failing logs no failure (vacuity)', async () => {
        const out = await pull();
        expect([out.reports, out.warrants, out.bulletins]).toEqual([1, 1, 1]);
        expect(h.lines.filter((l) => /insert failed|error processing|error syncing/.test(l.msg))).toEqual([]);
    });

    it.each([
        ['a report insert', 'intel_reports', 'report insert failed'],
        ['an advisory insert', 'warrants', 'advisory insert failed'],
        ['a bulletin insert', 'intel_bulletins', 'bulletin insert failed'],
    ])("%s that fails logs our label and the code, never the database's words", async (_n, table, msg) => {
        h.feedDb.failNext.push({ table, verb: 'insert', error: FAULT });
        await pull();
        expect(h.lines.find((l) => l.msg === msg)?.fields).toMatchObject({ code: '23505' });
        expect(holdsDbWords(logged())).toBe(false);
    });

    // The pull's first step takes back sealed copies (one delete on each table), so a record's own read is its table's second.
    it.each([
        ['a report', 'intel_reports', 2, 'error processing report from feed'],
        ['an advisory', 'warrants', 1, 'error processing warrant from feed'],
        ['a bulletin', 'intel_bulletins', 2, 'error processing bulletin from feed'],
        ['the pull itself', 'intel_reports', 1, 'error syncing feed'],
    ])('a throw while reading %s logs its kind and code, never its message', async (_n, table, nth, msg) => {
        h.throwOn = { table, nth };
        await pull();
        expect(h.lines.find((l) => l.msg === msg)?.fields).toMatchObject({ code: '23505', name: 'Error' });
        expect(holdsDbWords(logged())).toBe(false);
    });
});

describe('the ally share', () => {
    const B = '00000000-0000-4000-8000-000000000601';
    const LIVE = '00000000-0000-4000-8000-0000000000a1';
    const FAULT = { code: '23505', message: DB_WORDS[0] };
    const bulletin = (over: Row = {}): Row => ({
        id: B, organization_id: ALLY_ORG, title: 'Pirates', body: 'At Yela.', threat_level: 'hostile', location: 'Yela belt', duration_minutes: 60,
        expires_at: '2099-01-01T00:00:00.000Z', classification_level: 1, created_by_id: 13, shared_with_allies: true, subject_id: null,
        source_organization_id: null, source_bulletin_id: null, ...over,
    });
    const copies = () => h.allyDb.rows('intel_bulletins').filter((b) => b.organization_id === LIVE);
    beforeEach(() => {
        h.store = 'ally';
        seedWorld(h.allyDb, {
            intel_bulletins: [bulletin()],
            settings: [{ organization_id: ALLY_ORG, key: 'intelSharingConfig', value: { maxShareableClearance: 3 } }],
            org_alliances: [{ id: 'al-live', org_a_id: ALLY_ORG, org_b_id: LIVE, status: 'Active', type: 'Alliance' }],
            alliance_sharing: [{
                organization_id: ALLY_ORG, alliance_id: 'al-live', partner_org_id: LIVE, state: 'live', send_advisories: true, send_reports: true,
                send_bulletins: true, send_places: true, report_words: ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'], ceiling: 3,
            }],
            org_directory_profiles: [{ organization_id: ALLY_ORG, display_name: 'Our org' }],
            alliance_share_ledger: [],
        });
    });

    it('a share with nothing failing copies and logs no failure (vacuity)', async () => {
        await shareBulletinWithAllies(B, ALLY_ORG);
        expect(copies()).toHaveLength(1);
        expect(h.lines.filter((l) => l.level === 'error')).toEqual([]);
    });

    it.each([
        ['the bulletin read', 'select', 'ally share: failed to fetch bulletin'],
        ["the ally's copy", 'insert', 'ally share: failed to share bulletin to org'],
    ] as const)("%s failing logs our label and the code, never the database's words", async (_n, verb, msg) => {
        h.allyDb.failNext.push({ table: 'intel_bulletins', verb, error: FAULT });
        await shareBulletinWithAllies(B, ALLY_ORG);
        expect(copies()).toEqual([]);
        expect(h.lines.find((l) => l.msg === msg)?.fields).toMatchObject({ code: '23505' });
        expect(holdsDbWords(logged())).toBe(false);
    });

    it.each([
        ["one ally's copies", 'intel_bulletins', 2, false, 'ally share: error sharing to org'],
        ['whether it names our people', 'users', 1, true, 'ally share: whether the bulletin names our people could not be read; nothing shared'],
    ] as const)('a throw while reading %s logs its kind and code, never its message', async (_n, table, nth, aboutMember, msg) => {
        if (aboutMember) h.allyDb.tables.intel_bulletins = [bulletin({ subject_kind: 'person', subject_handle: 'member13' })];
        h.throwOn = { table, nth };
        await shareBulletinWithAllies(B, ALLY_ORG);
        expect(copies()).toEqual([]);
        expect(h.lines.find((l) => l.msg === msg)?.fields).toMatchObject({ code: '23505', name: 'Error' });
        expect(holdsDbWords(logged())).toBe(false);
    });
});

// Five more places a database's or a library's words reached a log or an officer's sync result.
describe('another service\'s words', () => {
    const ORG = '11111111-1111-4111-8111-111111111111';
    const FEED = 'f0000000-0000-4000-8000-000000000003';

    it("an intelligence notice that fails: our label and the code, never the database's words", async () => {
        h.store = 'feed';
        h.feedDb.reset();
        h.throwOn = { table: 'notifications', nth: 1 };
        await resolveReportOwed(ORG, '00000000-0000-4000-8000-0000000000f1', 1);
        const line = h.lines.find((l) => l.msg === 'intel notice failed: report owed work settled');
        expect(line?.fields).toMatchObject({ code: '23505', name: 'Error' });
        expect(holdsDbWords(logged())).toBe(false);
    });

    it('the partner mark that cannot be read: the request goes on unstamped (no claim it was filed), the code alone', async () => {
        h.throwOn = { table: 'alliance_partner_clients', nth: 1 };
        expect(await partnerStampAtFiling(ORG, 5)).toBeNull();
        const line = h.lines.find((l) => l.msg === 'the partner mark could not be read: the request goes on unstamped');
        expect(line?.fields).toMatchObject({ code: '23505', name: 'Error' });
        expect(holdsDbWords(logged())).toBe(false);
    });

    it("the reminders read that fails: the throw the cron logs whole carries the code, never the database's words", async () => {
        h.errorAll = true;
        const e = await sendDueOperationReminders().then(() => null, (x: unknown) => x as Error);
        expect(e?.message).toContain('23505');
        expect(holdsDbWords(String(e?.message))).toBe(false);
    });

    it("every seed step that fails: our label and the code, the roles read's too, never the database's words", async () => {
        h.errorAll = true;
        await expect(seedNewOrganization(ORG)).rejects.toThrow('Roles could not be read; no role was seeded.');
        expect(h.lines.filter((l) => / seed failed$/.test(l.msg)).length).toBeGreaterThan(3);
        expect(h.lines.find((l) => l.msg === 'roles read failed; no role seeded')?.fields).toMatchObject({ code: '23505' });
        for (const l of h.lines.filter((x) => / seed failed$/.test(x.msg))) expect(l.fields).toMatchObject({ code: '23505' });
        expect(holdsDbWords(logged())).toBe(false);
    });
});

// Three lines outside the running lanes' files logged PostgREST's message (and the hint and details).
describe("another service's words", () => {
    const ORG = '11111111-1111-4111-8111-111111111111';
    it("an operation's announcement read that fails: our label and the code, never the database's words", async () => {
        h.errorAll = true;
        expect(await buildAnnouncementEmbedInput('aaaaaaaa-0000-4000-8000-000000000001', ORG)).toBeNull();
        expect(h.lines.find((l) => l.msg === 'operation lookup failed')?.fields).toMatchObject({ code: '23505' });
        expect(holdsDbWords(logged())).toBe(false);
    });

    it("a diplomatic event that cannot be written: our label and the code, never the database's words", async () => {
        h.errorAll = true;
        await logDiplomaticEvent(ORG, 'bbbbbbbb-0000-4000-8000-00000000000b', 'relationship_proposed' as never, 5);
        expect(h.lines.find((l) => l.msg === 'diplomatic event log failed')?.fields).toMatchObject({ code: '23505' });
        expect(holdsDbWords(logged())).toBe(false);
    });

    it("the live platform notices that cannot be read: our label and the code, never the database's words", async () => {
        h.errorAll = true;
        invalidatePlatformNoticeCaches();
        await expect(getActiveTenantNotices(ORG, 'members')).rejects.toThrow('could not be read');
        expect(h.lines.find((l) => l.msg === 'the live platform notices could not be read')?.fields).toEqual({ code: '23505' });
        expect(holdsDbWords(logged())).toBe(false);
    });
});
