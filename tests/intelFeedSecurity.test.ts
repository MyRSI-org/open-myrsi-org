import { describe, it, expect, vi, beforeEach } from 'vitest';

// Locks the transport + SSRF + fail-closed guarantees of the intel sharing API:
// outbound feed fetches are https-only to public hosts, same-platform detection is
// hostname-based (no substring spoofing), the feed query refuses to run unscoped,
// the limiting-marker exclusion set fails CLOSED, and a row we IMPORTED from an
// ally is never re-exported onward to a third org.

// --- Steerable supabase stub, hoisted so the vi.mock factory can see it ---------
// This is a small PostgREST emulator rather than a canned-response mock: it HONOURS
// the filters the production query declares (.eq / .is / .in / .gt) and projects the
// selected column list. That matters for the re-federation tests — if someone drops
// `.is('source_feed_id', null)` from reportsQuery the imported fixture row really
// does reappear in the feed here, instead of the assertion quietly passing against a
// hand-curated fixture. It also injects per-table errors (the fail-open finding) and
// records every marker-association query (the chunking finding).
const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    type Filter = { op: 'eq' | 'neq' | 'is' | 'gt' | 'in' | 'or'; col: string; val: unknown };

    const state = {
        // Fixture tables, re-seeded per test in beforeEach.
        markers: [] as Row[],
        reports: [] as Row[],
        bulletins: [] as Row[],
        warrants: [] as Row[],
        reportAssoc: [] as Row[],
        bulletinAssoc: [] as Row[],
        warrantAssoc: [] as Row[],
        apiKeys: [] as Row[],
        feeds: [] as Row[],
        // The SOURCE org row. syncTrustedFeeds now consults the platform kill switch
        // (feedOrgServableStatus) before reading a same-platform feed, so a fixture
        // with no organizations row reads as 'blocked' and the sync stops — correctly.
        organizations: [] as Row[],
        // Per-table error injection: `errors['security_limiting_markers'] = {...}`
        // makes that read fail the way a dropped connection / gateway rejection does.
        errors: {} as Record<string, { message: string } | null>,
        // Every marker-association read that was actually issued, with the ids it
        // carried — this is how the chunking test counts round-trips.
        assocQueries: [] as Array<{ table: string; ids: string[] }>,
        inserts: [] as Array<{ table: string; rows: Row[] }>,
        // Every DELETE the code under test issued, with the filters it carried — how a
        // test sees that an import RETRACTED a row it had already written.
        deletes: [] as Array<{ table: string; filters: Array<{ col: string; val: unknown }> }>,
        insertSeq: 0,
        // Conditional error injection. `state.errors` is per-table, which is too blunt
        // for the feed sync: SRC's own marker read and DEST's marker read both hit
        // security_limiting_markers in one call, and failing both just stops the source
        // serving anything. This sees the filters, so one side can be failed alone.
        errorWhen: null as null | ((table: string, filters: Array<{ col: string; val: unknown }>) => { message: string } | null),
        // Write-side injection (an insert or an update answering an error, as supabase-js does: it never throws), every
        // update with its patch and filters, and every write in the order it was issued.
        writeErrorWhen: null as null | ((verb: 'insert' | 'update', table: string) => { message: string } | null),
        updates: [] as Array<{ table: string; patch: Row; filters: Array<{ col: string; val: unknown }> }>,
        writes: [] as string[],
        // 065's trusted_intel_feed_key_replace_if_unchanged, as the database runs it: the key is replaced only where it is still
        // the one expected. `beforeKeyRpc` runs first (an officer's key save landing between the sync's read and its write).
        keyRpcs: [] as Row[],
        beforeKeyRpc: null as null | (() => void),
    };

    // The two association tables are looked up with `.in(<ids>)`, which PostgREST
    // serialises into the GET URL. Model the gateway that rejects the oversized
    // request: more than 100 ids in one filter → error. This is what makes the
    // chunking test bite (a single 150-id `.in()` fails outright).
    const ASSOC_TABLES = new Set(['intel_report_limiting_markers', 'intel_bulletin_limiting_markers']);
    const GATEWAY_ID_LIMIT = 100;

    const TABLES: Record<string, () => Row[]> = {
        security_limiting_markers: () => state.markers,
        intel_reports: () => state.reports,
        intel_bulletins: () => state.bulletins,
        warrants: () => state.warrants,
        intel_report_limiting_markers: () => state.reportAssoc,
        intel_bulletin_limiting_markers: () => state.bulletinAssoc,
        warrant_limiting_markers: () => state.warrantAssoc,
        api_keys: () => state.apiKeys,
        trusted_intel_feeds: () => state.feeds,
        organizations: () => state.organizations,
    };

    function makeBuilder(table: string) {
        const filters: Filter[] = [];
        let selectStr = '';
        let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: Row | Row[] | null = null;

        const matches = (r: Row, f: Filter): boolean => {
            const v = r[f.col];
            if (f.op === 'eq') return v === f.val;
            if (f.op === 'neq') return (v ?? null) !== null && v !== f.val;
            if (f.op === 'is') return (v ?? null) === f.val;
            if (f.op === 'gt') return String(v) > String(f.val);
            if (f.op === 'or') return matchesOr(r, f.val as string);
            return (f.val as unknown[]).includes(v as never);
        };

        // Minimal PostgREST `or=(…)` evaluator. reportsQuery uses
        // `source_feed_id.is.null,created_by_id.not.is.null` — "not imported" expressed as
        // a disjunction, because source_feed_id ALONE also matches an org's own report
        // that a feed sync has linked. Supports `col.is.null` and `col.not.is.null`.
        const matchesOr = (r: Row, expr: string): boolean =>
            expr.split(',').some(term => {
                const neq = /^([a-z_]+)\.neq\.(.+)$/.exec(term);
                if (neq) return (r[neq[1]] ?? null) !== null && r[neq[1]] !== neq[2];
                const negated = /\.not\.is\.null$/.test(term);
                const col = term.split('.')[0];
                const isNull = (r[col] ?? null) === null;
                return negated ? !isNull : isNull;
            });

        const project = (rows: Row[]): Row[] => {
            const cols = selectStr.split(',').map(s => s.trim()).filter(Boolean);
            if (cols.length === 0) return rows;
            return rows.map(r => {
                const out: Row = {};
                for (const c of cols) if (c in r) out[c] = r[c];
                return out;
            });
        };

        const resolveData = (): { data: unknown; error: { message: string } | null } => {
            if (mode === 'update') {
                state.writes.push(`update:${table}`);
                state.updates.push({ table, patch: payload as Row, filters: filters.map(f => ({ col: f.col, val: f.val })) });
                const failedUpdate = state.writeErrorWhen?.('update', table) ?? null;
                if (failedUpdate) return { data: null, error: failedUpdate };
                // An update answers the row it names when this run inserted it.
                const named = filters.find(f => f.op === 'eq' && f.col === 'id')?.val;
                return { data: typeof named === 'string' && named.startsWith(`${table}-inserted-`) ? [{ id: named }] : [], error: null };
            }
            if (mode === 'insert') {
                const rows = Array.isArray(payload) ? payload : [payload as Row];
                state.writes.push(`insert:${table}`);
                const failed = state.writeErrorWhen?.('insert', table) ?? null;
                if (failed) return { data: null, error: failed };
                state.inserts.push({ table, rows });
                return { data: { id: `${table}-inserted-${++state.insertSeq}` }, error: null };
            }
            if (mode === 'delete') {
                // A pull's first step takes back this feed's sealed copies by feed and level, naming no row: not a retraction,
                // so it is not one of `deletes` (tests/intelFeedImportFields.test.ts holds it).
                if (!filters.some(f => f.col === 'id')) return { data: null, error: null };
                state.deletes.push({ table, filters: filters.map(f => ({ col: f.col, val: f.val })) });
                return { data: null, error: null };
            }
            if (mode !== 'select') return { data: null, error: null };

            if (ASSOC_TABLES.has(table)) {
                const inFilter = filters.find(f => f.op === 'in');
                const ids = ((inFilter?.val as string[]) || []).slice();
                state.assocQueries.push({ table, ids });
                if (ids.length > GATEWAY_ID_LIMIT) {
                    return { data: null, error: { message: '414 Request-URI Too Large' } };
                }
            }

            const injected = state.errors[table]
                ?? state.errorWhen?.(table, filters.map(f => ({ col: f.col, val: f.val })))
                ?? null;
            if (injected) return { data: null, error: injected };

            const rows = (TABLES[table]?.() || []).filter(r => filters.every(f => matches(r, f)));
            return { data: project(rows), error: null };
        };

        const one = () => {
            const res = resolveData();
            if (mode !== 'select') return Promise.resolve(res);
            const arr = (res.data as Row[] | null) || [];
            return Promise.resolve({ data: arr.length > 0 ? arr[0] : null, error: res.error });
        };

        const b: Record<string, unknown> = {};
        for (const op of ['eq', 'neq', 'is', 'gt'] as const) {
            b[op] = (col: string, val: unknown) => { filters.push({ op, col, val }); return b; };
        }
        b.in = (col: string, vals: unknown[]) => { filters.push({ op: 'in', col, val: vals }); return b; };
        b.or = (expr: string) => { filters.push({ op: 'or', col: '', val: expr }); return b; };
        for (const noop of ['order', 'limit', 'lt', 'lte', 'gte', 'ilike', 'not', 'contains']) {
            b[noop] = () => b;
        }
        b.select = (arg?: string) => { if (typeof arg === 'string') selectStr = arg; return b; };
        b.insert = (p: Row | Row[]) => { mode = 'insert'; payload = p; return b; };
        b.update = (p: Row) => { mode = 'update'; payload = p; return b; };
        b.delete = () => { mode = 'delete'; return b; };
        b.single = one;
        b.maybeSingle = one;
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
            Promise.resolve(resolveData()).then(onF, onR);
        return b;
    }

    const rpc = async (fn: string, args: Row) => {
        if (fn !== 'trusted_intel_feed_key_replace_if_unchanged') return { data: null, error: { message: `not in this test: ${fn}` } };
        state.keyRpcs.push(args);
        state.beforeKeyRpc?.();
        const row = state.feeds.find((r) => r.id === args.p_feed && r.organization_id === args.p_org);
        if (!row || row.api_key !== args.p_expected) return { data: false, error: null };
        row.api_key = args.p_next;
        return { data: true, error: null };
    };
    return { state, fakeSupabase: { from: (table: string) => makeBuilder(table), rpc } };
});

vi.mock('../lib/ssrfGuard.js', async (real) => ({ ...(await real<object>()), safeShardFetch: (await import('./helpers/partnerServer')).partnerAnswer }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: h.fakeSupabase,
        // The feed-sync path emits realtime signals per imported batch — irrelevant here.
        broadcastToOrg: () => undefined,
    };
});

import { createHash } from 'node:crypto';
import { sanitizePublicLinkUrl, isSamePlatformFeedHost } from '../lib/linkUrl';
import { getPublicFeedData } from '../lib/db/system';
import { syncTrustedFeeds, caveatsAllMatched, feedCaveatsWhole, FEED_CAVEAT_HELD_WORDS } from '../lib/db/intel';

// syncTrustedFeeds opportunistically re-encrypts a legacy plaintext partner key,
// and encryptSecret fails CLOSED without a key. Give it one so the sync under test
// reaches the import loop instead of erroring out per-feed.
process.env.SECRETS_ENCRYPTION_KEY ??= 'intel-feed-security-test-key';

const state = h.state;

// SRC = the org whose feed is being read. DEST = the org importing from it.
const SRC = 'org-source';
const DEST = 'org-dest';
const FEED_KEY = 'partner-plaintext-key';

const NEVER_EXPIRES = '2099-01-01T00:00:00Z';

beforeEach(() => {
    state.errors = {};
    state.assocQueries = [];
    state.inserts = [];
    state.deletes = [];
    state.errorWhen = null;
    state.writeErrorWhen = null;
    state.updates = [];
    state.writes = [];
    state.keyRpcs = [];
    state.beforeKeyRpc = null;
    state.insertSeq = 0;
    state.warrants = [];
    state.apiKeys = [];
    state.feeds = [];
    // Active by default; a test that wants the kill switch sets subscription_status.
    state.organizations = [{ id: SRC, subscription_status: 'active' }];

    state.markers = [
        { id: 'm-open', code: 'NOFORN', sync_restricted: false, organization_id: SRC },
        { id: 'm-restricted', code: 'NOSHARE', sync_restricted: true, organization_id: SRC },
    ];
    state.reports = [
        // created_by_id is what distinguishes an IMPORT (authorless) from an org's own
        // report — including one a feed sync has "linked" by stamping source_feed_id onto
        // it. See r-linked below.
        { id: 'r-open', organization_id: SRC, source_feed_id: null, created_by_id: 7, classification_level: 0, target_id: 'Someone', subject_type: 'Person', summary: 'LOCALLY-AUTHORED-REPORT', created_at: '2026-06-01T00:00:00Z', record_kind: 'report', review_state: 'accepted', request_id: null },
        { id: 'r-restricted', organization_id: SRC, source_feed_id: null, created_by_id: 7, classification_level: 0, target_id: 'Someone', subject_type: 'Person', summary: 'MARKER-RESTRICTED-REPORT', created_at: '2026-06-02T00:00:00Z', record_kind: 'report', review_state: 'accepted', request_id: null },
        { id: 'r-imported', organization_id: SRC, source_feed_id: 'feed-9', created_by_id: null, classification_level: 0, target_id: 'Someone', subject_type: 'Person', summary: 'IMPORTED-FROM-ALLY-REPORT', created_at: '2026-06-03T00:00:00Z', record_kind: 'report', review_state: 'accepted', request_id: null },
        // THE DE-FEDERATION REGRESSION GUARD. syncTrustedFeeds stamps source_feed_id onto
        // an org's OWN report when an inbound row content-matches it ("link existing report
        // to feed"). A naive `.is('source_feed_id', null)` outbound filter therefore
        // silences the org's own intel permanently — and lets a hostile partner do it on
        // demand by echoing a victim's reports back at them. This row MUST still federate.
        { id: 'r-linked', organization_id: SRC, source_feed_id: 'feed-9', created_by_id: 7, classification_level: 0, target_id: 'Someone', subject_type: 'Person', summary: 'OWN-REPORT-LINKED-TO-FEED', created_at: '2026-06-04T00:00:00Z', record_kind: 'report', review_state: 'accepted', request_id: null },
    ];
    state.reportAssoc = [
        { report_id: 'r-open', marker_id: 'm-open' },
        { report_id: 'r-restricted', marker_id: 'm-restricted' },
    ];
    // Warrants follow the same no-re-federation rule. Unlike reports there is no path
    // that stamps source_feed_id onto a LOCAL warrant (the warrant dedupe only counts
    // duplicates), so the column alone is an unambiguous "imported" marker here.
    state.warrants = [
        { id: 'w-local', organization_id: SRC, source_feed_id: null, status: 'Active', target_rsi_handle: 'BadGuy', reason: 'LOCAL-CAUTION-NOTE', action: 'Detain', uec_reward: 0, created_at: '2026-06-01T00:00:00Z', classification_level: 0, closed_at: null, severity: null },
        { id: 'w-imported', organization_id: SRC, source_feed_id: 'feed-9', status: 'Active', target_rsi_handle: 'OtherGuy', reason: 'IMPORTED-CAUTION-NOTE', action: 'Detain', uec_reward: 0, created_at: '2026-06-02T00:00:00Z', classification_level: 0, closed_at: null, severity: null },
    ];
    state.bulletins = [
        { id: 'b-open', organization_id: SRC, title: 'LOCAL-BULLETIN', body: 'LOCALLY-AUTHORED-BULLETIN-BODY', threat_level: 'Medium', location: null, expires_at: NEVER_EXPIRES, classification_level: 0, created_at: '2026-06-01T00:00:00Z', source_bulletin_id: null, source_organization_name: null, shared_with_allies: true },
        { id: 'b-restricted', organization_id: SRC, title: 'RESTRICTED-BULLETIN', body: 'MARKER-RESTRICTED-BULLETIN-BODY', threat_level: 'High', location: null, expires_at: NEVER_EXPIRES, classification_level: 0, created_at: '2026-06-02T00:00:00Z', source_bulletin_id: null, source_organization_name: null, shared_with_allies: true },
        { id: 'b-pushed', organization_id: SRC, title: 'ALLY-PUSHED-BULLETIN', body: 'ALLY-PUSHED-BULLETIN-BODY', threat_level: 'Low', location: null, expires_at: NEVER_EXPIRES, classification_level: 0, created_at: '2026-06-03T00:00:00Z', source_bulletin_id: 'b-remote-1', source_organization_name: null, shared_with_allies: true },
        { id: 'b-imported', organization_id: SRC, title: 'FEED-IMPORTED-BULLETIN', body: 'FEED-IMPORTED-BULLETIN-BODY', threat_level: 'Low', location: null, expires_at: NEVER_EXPIRES, classification_level: 0, created_at: '2026-06-04T00:00:00Z', source_bulletin_id: null, source_organization_name: 'Third Party Feed', shared_with_allies: true },
    ];
    state.bulletinAssoc = [
        { bulletin_id: 'b-open', marker_id: 'm-open' },
        { bulletin_id: 'b-restricted', marker_id: 'm-restricted' },
    ];
});

describe('intel feed SSRF guard (sanitizePublicLinkUrl)', () => {
    it('accepts a public https feed URL', () => {
        expect(sanitizePublicLinkUrl('https://allied-org.example/api/intel/feed'))
            .toBe('https://allied-org.example/api/intel/feed');
    });

    it('rejects http:// — TLS is required', () => {
        expect(sanitizePublicLinkUrl('http://allied-org.example/feed')).toBeNull();
    });

    it.each([
        ['localhost', 'https://localhost/feed'],
        ['loopback v4', 'https://127.0.0.1/feed'],
        ['RFC1918 10/8', 'https://10.0.0.5/feed'],
        ['RFC1918 192.168', 'https://192.168.1.10/feed'],
        ['RFC1918 172.16', 'https://172.16.0.1/feed'],
        ['cloud metadata', 'https://169.254.169.254/latest/meta-data'],
        ['IPv6 loopback', 'https://[::1]/feed'],
        ['IPv6 ULA', 'https://[fd00::1]/feed'],
        ['.internal', 'https://svc.internal/feed'],
        ['.local mDNS', 'https://printer.local/feed'],
        ['embedded creds', 'https://user:pass@evil.example/feed'],
    ])('rejects internal/unsafe target: %s', (_label, url) => {
        expect(sanitizePublicLinkUrl(url)).toBeNull();
    });
});

describe('same-platform feed host detection (hostname, not substring)', () => {
    it('no address is this server\'s own short cut, not even its own or the hosted service\'s', () => {
        for (const url of ['https://myrsi.org/api/query?target=feed', 'https://acme.myrsi.org/api/query?target=feed', 'http://localhost:3000/api/intel/feed']) {
            expect(isSamePlatformFeedHost(url), url).toBe(false);
        }
    });

    it('does NOT let an external URL masquerade as same-platform', () => {
        // platform domain only in the path/query — not the host
        expect(isSamePlatformFeedHost('https://evil.example/.myrsi.org/feed')).toBe(false);
        expect(isSamePlatformFeedHost('https://evil.example/?x=acme.myrsi.org')).toBe(false);
        // suffix-spoof: host ends with the domain but as a different registrable name
        expect(isSamePlatformFeedHost('https://myrsi.org.evil.example/feed')).toBe(false);
        expect(isSamePlatformFeedHost('https://notmyrsi.org/feed')).toBe(false);
        expect(isSamePlatformFeedHost('not a url')).toBe(false);
    });
});

describe('getPublicFeedData fails closed', () => {
    it('refuses to return cross-org intel when organizationId is missing', async () => {
        await expect(getPublicFeedData()).rejects.toThrow(/organizationId is required/);
        await expect(getPublicFeedData('2026-01-01T00:00:00Z')).rejects.toThrow(/organizationId is required/);
    });
});

// =============================================================================
// Fix (a) — the limiting-marker reads must fail CLOSED
// =============================================================================
//
// `restrictedMarkerIds` is built from three reads: the marker table itself and the
// two association tables. All three used to destructure `{ data }` and ignore
// `error`. An empty exclusion set does not mean "nothing is restricted" to a
// reader — it means the filter silently vanished, and every report/bulletin
// carrying a sync_restricted marker was handed to the API-key holder with a 200.
// A federation feed is a one-way door: once shipped, it cannot be unshipped.
//
// LOAD-BEARING: drop the `if (…Error) throw` in getPublicFeedData (or the throw
// inside fetchMarkerAssociations) and these go RED — the call resolves, and the
// restricted body rides out in the payload.

describe('getPublicFeedData — marker lookups fail closed (no silent over-share)', () => {
    it('REJECTS when the limiting-marker table read errors', async () => {
        state.errors['security_limiting_markers'] = { message: 'connection reset by peer' };
        await expect(getPublicFeedData(undefined, SRC))
            .rejects.toThrow(/Feed temporarily unavailable/);
    });

    // The message is deliberately OPAQUE. This rejection is rendered to an API-key
    // holder — a different organization — and on the same-platform feed path it lands
    // in their admin UI, so the Postgrest text (schema, constraint and column names)
    // must stay server-side in the log.
    it('does not leak the underlying database error to the partner org', async () => {
        state.errors['security_limiting_markers'] = { message: 'relation "public.security_limiting_markers" does not exist' };
        await expect(getPublicFeedData(undefined, SRC)).rejects.toThrow(/^Feed temporarily unavailable$/);
        await expect(getPublicFeedData(undefined, SRC)).rejects.not.toThrow(/relation|does not exist/);
    });

    // A sharing ceiling that could not be read is never level 0 (that withheld every classified record of the window for
    // good, the pull `ok` and its cursor moved on). Mutant: drop the settings error's throw, and the call resolves here with
    // the level-0 feed.
    it('REJECTS when the sharing ceiling read errors, and reads nothing past it', async () => {
        state.errors['settings'] = { message: 'relation "public.settings" does not exist' };
        state.assocQueries = [];
        await expect(getPublicFeedData(undefined, SRC)).rejects.toThrow(/^Feed temporarily unavailable$/);
        expect(state.assocQueries).toEqual([]);
    });

    it('REJECTS when the report→marker association read errors', async () => {
        state.errors['intel_report_limiting_markers'] = { message: 'statement timeout' };
        await expect(getPublicFeedData(undefined, SRC))
            .rejects.toThrow(/Feed temporarily unavailable/);
    });

    it('REJECTS when the bulletin→marker association read errors', async () => {
        state.errors['intel_bulletin_limiting_markers'] = { message: 'statement timeout' };
        await expect(getPublicFeedData(undefined, SRC))
            .rejects.toThrow(/Feed temporarily unavailable/);
    });

    // Positive control for the three rejections above: with the same fixtures and
    // no injected error the feed does return rows, so the rejections are the guard
    // firing and not an unrelated broken stub.
    it('still federates normally when every marker read succeeds', async () => {
        const feed = await getPublicFeedData(undefined, SRC);
        expect(feed.reports.map(r => r.id)).toEqual(['r-open', 'r-linked']);
        expect(feed.bulletins.map(b => b.id)).toEqual(['b-open']);
    });
});

describe('getPublicFeedData — sync_restricted exclusion + marker codes', () => {
    it('withholds the marker-restricted report and ships the open one WITH its codes', async () => {
        const feed = await getPublicFeedData(undefined, SRC);

        expect(feed.reports.map(r => r.id)).toEqual(['r-open', 'r-linked']);
        // Downstream orgs need the CODES to re-apply the source's labelling on import
        // (syncTrustedFeeds matches markers by code), so this is not decoration.
        expect(feed.reports[0].limiting_markers).toEqual(['NOFORN']);
        // The restricted body never leaves the org — assert on the whole payload,
        // not just the ids, so a leak through _meta or a stray field is caught too.
        expect(JSON.stringify(feed)).not.toContain('MARKER-RESTRICTED-REPORT');
        expect(feed._meta.reportsExcludedByMarker).toBe(1);
    });

    it('withholds the marker-restricted bulletin and ships the open one WITH its codes', async () => {
        const feed = await getPublicFeedData(undefined, SRC);

        expect(feed.bulletins.map(b => b.id)).toEqual(['b-open']);
        expect(feed.bulletins[0].limiting_markers).toEqual(['NOFORN']);
        expect(JSON.stringify(feed)).not.toContain('MARKER-RESTRICTED-BULLETIN-BODY');
        expect(feed._meta.bulletinsExcludedByMarker).toBe(1);
    });
});

// =============================================================================
// Fix (a), part 2 — the association lookup is CHUNKED
// =============================================================================
//
// PostgREST serialises `.in()` into the request URL. A first sync (no `since`
// cursor) hits the 500-row feed cap, and 500 uuids is a ~19KB GET that a proxy
// answers with 414 — which, before the throw, landed on the unchecked `{ data }`
// destructure and emptied the exclusion set. So the very call most likely to
// carry restricted rows was the one most likely to fail open.
//
// The stub models that gateway: an association `.in()` carrying more than 100 ids
// errors.

describe('getPublicFeedData — chunked marker-association lookup', () => {
    const BULK = 150; // > MARKER_ASSOC_CHUNK (100), < the 500-row feed cap

    beforeEach(() => {
        state.reports = Array.from({ length: BULK }, (_, i) => ({
            origin: 'local',
            id: `r-bulk-${String(i).padStart(3, '0')}`,
            organization_id: SRC,
            source_feed_id: null,
            classification_level: 0,
            target_id: 'Someone', subject_type: 'Person',
            summary: `BULK-REPORT-${i}`,
            created_at: '2026-06-01T00:00:00Z',
            record_kind: 'report',
            review_state: 'accepted',
            request_id: null,
        }));
        // The restricted row sits at index 120 — in the SECOND chunk. A driver that
        // chunks but only honours the first batch's rows leaks exactly this one.
        state.reports[120].summary = 'CHUNK-2-RESTRICTED-REPORT';
        state.reportAssoc = [{ report_id: 'r-bulk-120', marker_id: 'm-restricted' }];
    });

    it('splits the lookup into 100-id batches instead of one oversized request', async () => {
        await getPublicFeedData(undefined, SRC);

        const issued = state.assocQueries.filter(q => q.table === 'intel_report_limiting_markers');
        expect(issued.map(q => q.ids.length)).toEqual([100, 50]);
    });

    it('honours a restriction found in the SECOND chunk', async () => {
        const feed = await getPublicFeedData(undefined, SRC);

        expect(feed.reports.map(r => r.id)).not.toContain('r-bulk-120');
        expect(JSON.stringify(feed)).not.toContain('CHUNK-2-RESTRICTED-REPORT');
        expect(feed._meta.reportsExcludedByMarker).toBe(1);
        // Everything else still federates — the chunking must not drop rows either.
        expect(feed.reports).toHaveLength(BULK - 1);
    });
});

// =============================================================================
// Fix (b) — no re-federation of what we received
// =============================================================================
//
// Intel sharing is bilateral and consent-based: org A shares with B because A
// trusts B. If B re-exports A's row to C, A has been shared with a party it never
// agreed to — and B's own marker policy cannot restrain it, because the markers
// are A's labels, not B's. The exclusion has to be in the SQL (not a post-filter),
// which is what the `totalBefore` counters below pin.
//
// LOAD-BEARING: remove the reportsQuery `.or(...)` or the bulletinsQuery
// `.is('source_organization_name', null)` and the matching assertion goes RED (the
// stub honours whatever filters the query declares).

// The writers now file unverified reports, encounters, decision and bulletin records, request-linked records, and
// classified, caveated and NOTICE advisories.
describe('getPublicFeedData — only an accepted report and an open, unclassified, uncaveated caution leave (v16)', () => {
    it('an unverified, rejected or withdrawn report, an encounter, a decision record, a bulletin record and a request-linked record never federate', async () => {
        const base = { organization_id: SRC, source_feed_id: null, created_by_id: 7, classification_level: 0, target_id: 'Someone', subject_type: 'Person', created_at: '2026-06-05T00:00:00Z', record_kind: 'report', review_state: 'accepted', request_id: null };
        state.reports.push(
            { ...base, id: 'v-unverified', summary: 'V16-UNVERIFIED', review_state: 'unverified' },
            { ...base, id: 'v-rejected', summary: 'V16-REJECTED', review_state: 'rejected' },
            { ...base, id: 'v-withdrawn', summary: 'V16-WITHDRAWN', review_state: 'withdrawn' },
            { ...base, id: 'v-encounter', summary: 'V16-ENCOUNTER', record_kind: 'encounter' },
            { ...base, id: 'v-decision', summary: 'V16-DECISION', record_kind: 'decision' },
            { ...base, id: 'v-bulletin', summary: 'V16-BULLETIN-RECORD', record_kind: 'bulletin' },
            { ...base, id: 'v-request', summary: 'V16-REQUEST-LINKED', request_id: 'REQ-1' },
            { ...base, id: 'v-accepted', summary: 'V16-ACCEPTED-REPORT' },
        );
        const feed = await getPublicFeedData(undefined, SRC);
        const out = JSON.stringify(feed);
        for (const word of ['UNVERIFIED', 'REJECTED', 'WITHDRAWN', 'ENCOUNTER', 'DECISION', 'BULLETIN-RECORD', 'REQUEST-LINKED']) expect(out).not.toContain(`V16-${word}`);
        expect(feed.reports.map(r => r.id)).toContain('v-accepted');
    });

    it('a classified, caveated, NOTICE or closed advisory never federates; an open unclassified caution does', async () => {
        const base = { organization_id: SRC, source_feed_id: null, status: 'Active', action: 'High Caution', uec_reward: 0, created_at: '2026-06-05T00:00:00Z', classification_level: 0, closed_at: null, severity: 'high' };
        state.warrants.push(
            { ...base, id: 'w-classified', target_rsi_handle: 'A', reason: 'V16-CLASSIFIED-ADVISORY', classification_level: 2 },
            { ...base, id: 'w-caveated', target_rsi_handle: 'B', reason: 'V16-CAVEATED-ADVISORY' },
            { ...base, id: 'w-notice', target_rsi_handle: 'C', reason: 'V16-NOTICE-ADVISORY', severity: 'notice' },
            { ...base, id: 'w-closed', target_rsi_handle: 'D', reason: 'V16-CLOSED-ADVISORY', closed_at: '2026-06-06T00:00:00Z' },
            { ...base, id: 'w-v16-open', target_rsi_handle: 'E', reason: 'V16-OPEN-CAUTION' },
        );
        state.warrantAssoc = [{ warrant_id: 'w-caveated', marker_id: 'm-open' }];
        const feed = await getPublicFeedData(undefined, SRC);
        const out = JSON.stringify(feed);
        for (const word of ['CLASSIFIED', 'CAVEATED', 'NOTICE', 'CLOSED']) expect(out).not.toContain(`V16-${word}-ADVISORY`);
        expect(feed.warrants.map(w => w.id).sort()).toEqual(['w-local', 'w-v16-open']);
    });

    it('a failed caveat read on the advisories fails the whole feed closed', async () => {
        state.errors['warrant_limiting_markers'] = { message: 'gateway' };
        await expect(getPublicFeedData(undefined, SRC)).rejects.toThrow('Feed temporarily unavailable');
    });
});

describe('getPublicFeedData — imported rows are never re-federated', () => {
    it('excludes feed-imported reports in the QUERY, not after the fact', async () => {
        const feed = await getPublicFeedData(undefined, SRC);

        expect(feed.reports.map(r => r.id)).not.toContain('r-imported');
        expect(JSON.stringify(feed)).not.toContain('IMPORTED-FROM-ALLY-REPORT');
        // 4 fixture reports, 3 authored here (r-open, r-restricted, r-linked) → the
        // imported one never entered the result set, so it cannot be double-counted
        // as a marker/clearance drop.
        expect(feed._meta.totalReportsBeforeFilter).toBe(3);
    });

    // THE OVER-BLOCK GUARD, and the reason the exclusion is a disjunction rather than a
    // plain `.is('source_feed_id', null)`. syncTrustedFeeds stamps source_feed_id onto an
    // org's OWN report whenever an inbound feed row content-matches it. Filtering on that
    // column alone silently stops the org federating its own intel — and hands a hostile
    // partner a way to do it deliberately, by echoing the victim's reports back so every
    // one of them gets "linked" and disappears from the victim's outbound feed.
    it('still federates the org OWN report even after a feed sync has linked it', async () => {
        const feed = await getPublicFeedData(undefined, SRC);

        expect(feed.reports.map(r => r.id)).toContain('r-linked');
        expect(JSON.stringify(feed)).toContain('OWN-REPORT-LINKED-TO-FEED');
    });

    it('excludes imported WARRANTS too — the rule is not reports-and-bulletins-only', async () => {
        const feed = await getPublicFeedData(undefined, SRC);
        const ids = (feed.warrants || []).map((w: { id: string }) => w.id);
        expect(ids).not.toContain('w-imported');
    });

    it('excludes BOTH ally-pushed and feed-imported bulletins', async () => {
        const feed = await getPublicFeedData(undefined, SRC);

        const ids = feed.bulletins.map(b => b.id);
        expect(ids).not.toContain('b-pushed');   // source_bulletin_id stamped
        expect(ids).not.toContain('b-imported'); // source_organization_name stamped
        expect(JSON.stringify(feed)).not.toContain('ALLY-PUSHED-BULLETIN-BODY');
        expect(JSON.stringify(feed)).not.toContain('FEED-IMPORTED-BULLETIN-BODY');
        expect(feed._meta.totalBulletinsBeforeFilter).toBe(2);
    });
});

// =============================================================================
// Fix (b), part 2 — the import side stamps provenance and carries markers over
// =============================================================================
//
// The `.is('source_bulletin_id', null)` guard was INERT for feed imports:
// source_bulletin_id FKs a LOCAL bulletin id, and a remote row has no local id, so
// nothing ever populated it. syncTrustedFeeds now stamps source_organization_name
// with the feed label (the column the outbound query above excludes on), and
// copies the source's marker CODES into intel_bulletin_limiting_markers exactly as
// the report import already did — without which an imported bulletin landed with
// no markers at all and the importing org's own sync_restricted policy had nothing
// to key on.
//
// The whole A→B→C hop is exercised in-process: the local-platform feed branch
// resolves through the real getPublicFeedData against the SRC fixtures.

describe('syncTrustedFeeds — imported bulletins are stamped and re-labelled', () => {
    // The stub mints insert ids as `<table>-inserted-<n>`; the bulletin is the first
    // insert of the sync, so its child marker rows must reference exactly that id.
    const INSERTED_BULLETIN_ID = 'intel_bulletins-inserted-1';

    beforeEach(() => {
        state.feeds = [{
            id: 'feed-1',
            organization_id: DEST,
            label: 'Ally Feed',
            url: 'https://source-org.myrsi.org/api/query?target=feed',
            api_key: FEED_KEY,
            last_synced_at: null,
            created_at: '2026-01-01T00:00:00Z',
            sync_reports: false,   // keep this test on the bulletin path
            sync_warrants: false,
            sync_bulletins: true,
            inbound_max_clearance: 5,
        }];
        state.apiKeys = [{
            id: 'key-1',
            organization_id: SRC,
            key_hash: createHash('sha256').update(FEED_KEY).digest('hex'),
            scopes: ['feed'],
        }];
        // DEST runs its own marker vocabulary. It shares the NOFORN code with SRC and
        // has flagged it sync_restricted locally — so once the import re-labels the
        // row, DEST's own policy blocks onward sharing too.
        state.markers.push({ id: 'dm-noforn', code: 'NOFORN', sync_restricted: true, organization_id: DEST });
    });

    it('stamps source_organization_name and copies the source marker codes across', async () => {
        const res = await syncTrustedFeeds(undefined, false, DEST);

        // Guard against a silently-swallowed per-feed error masquerading as a pass.
        expect(res.feedResults.filter(r => r.status === 'error')).toEqual([]);
        expect(res.totalBulletins).toBe(1);

        const bulletinInsert = state.inserts.find(i => i.table === 'intel_bulletins');
        const inserted = bulletinInsert!.rows[0];
        expect(inserted.title).toBe('LOCAL-BULLETIN');
        expect(inserted.organization_id).toBe(DEST);
        // The provenance stamp — this is the column the outbound feed excludes on.
        expect(inserted.source_organization_name).toBe('Ally Feed');

        // …and the marker carry-over, matched by CODE into DEST's own marker table.
        const markerInsert = state.inserts.find(i => i.table === 'intel_bulletin_limiting_markers');
        expect(markerInsert).toBeDefined();
        expect(markerInsert!.rows).toHaveLength(1);
        expect(markerInsert!.rows[0].marker_id).toBe('dm-noforn');
        expect(markerInsert!.rows[0].bulletin_id).toBe(INSERTED_BULLETIN_ID);
    });

    // The plaintext key's move to encrypted storage writes only onto the key as read (065's compare in the database), so an
    // officer's key saved between the sync's read and that write is kept, never reverted to the old one encrypted.
    it('moves a plaintext partner key to encrypted storage, onto the key as read', async () => {
        const res = await syncTrustedFeeds(undefined, false, DEST);
        expect(state.keyRpcs).toEqual([{ p_org: DEST, p_feed: 'feed-1', p_expected: FEED_KEY, p_next: expect.stringMatching(/^enc:/) }]);
        expect(String(state.feeds[0].api_key)).toMatch(/^enc:/);
        expect(state.updates.filter((u) => u.table === 'trusted_intel_feeds' && 'api_key' in u.patch)).toEqual([]);
        expect(res.feedResults.map((l) => l.message)).toContain('Migrated partner key to encrypted-at-rest storage.');
    });

    it('a key an officer saved between the read and the write is kept, and no move is claimed', async () => {
        state.beforeKeyRpc = () => { state.feeds[0].api_key = 'enc:the-officers-new-key'; };
        const res = await syncTrustedFeeds(undefined, false, DEST);
        expect(state.feeds[0].api_key).toBe('enc:the-officers-new-key');
        expect(state.updates.filter((u) => u.table === 'trusted_intel_feeds' && 'api_key' in u.patch)).toEqual([]);
        expect(res.feedResults.map((l) => l.message)).not.toContain('Migrated partner key to encrypted-at-rest storage.');
    });

    it('closes the loop: the imported row is not re-exported from DEST to a third org', async () => {
        await syncTrustedFeeds(undefined, false, DEST);

        const inserted = state.inserts.find(i => i.table === 'intel_bulletins')!.rows[0];
        // Persist what the import wrote, then read DEST's own outbound feed.
        state.bulletins.push({ ...inserted, id: 'b-dest-imported' });

        const onward = await getPublicFeedData(undefined, DEST);
        expect(onward.bulletins).toEqual([]);
        expect(JSON.stringify(onward)).not.toContain('LOCALLY-AUTHORED-BULLETIN-BODY');
    });
});

// ---------------------------------------------------------------------------
// A marker import that fails RETRACTS the row it could not label
// ---------------------------------------------------------------------------
// Both feed-import blocks carried a comment saying "Do NOT leave the report
// unlabelled on a marker failure — an unmarked copy is exactly what the
// restricted-sync policy exists to prevent" and then did precisely that: they
// logged, fell through, and counted the import. The row stayed, permanently, with
// no limiting markers at all.
//
// classification_level still gates it by clearance, but the COMPARTMENT does not
// exist on the copy — so a NOFORN report from an ally is readable by anyone at the
// right clearance in the importing org, and the importing org's own sync_restricted
// policy has nothing to key on when it federates onward. That is the half markers
// exist for.
//
// Retracting is the only honest option: nothing advances last_synced_at on a failed
// feed, so the source re-offers the row next sync. An unmarked copy is never
// corrected by anything.

describe('a failed marker import retracts the row rather than storing it unlabelled', () => {
    const markerReadFailsForDest = () =>
        (table: string, filters: Array<{ col: string; val: unknown }>) =>
            (table === 'security_limiting_markers'
                && filters.some(f => f.col === 'organization_id' && f.val === DEST))
                ? { message: 'connection reset by peer' }
                : null;

    const feedRow = (over: Record<string, unknown>) => ({
        id: 'feed-1',
        organization_id: DEST,
        label: 'Ally Feed',
        url: 'https://source-org.myrsi.org/api/query?target=feed',
        api_key: FEED_KEY,
        last_synced_at: null,
        created_at: '2026-01-01T00:00:00Z',
        sync_reports: false,
        sync_warrants: false,
        sync_bulletins: false,
        inbound_max_clearance: 5,
        ...over,
    });

    beforeEach(() => {
        state.apiKeys = [{
            id: 'key-1',
            organization_id: SRC,
            key_hash: createHash('sha256').update(FEED_KEY).digest('hex'),
            scopes: ['feed'],
        }];
        // DEST defines NOFORN too — so on a healthy read the marker WOULD have matched
        // and been attached. The failure is the read, not an absent vocabulary.
        state.markers.push({ id: 'dm-noforn', code: 'NOFORN', sync_restricted: true, organization_id: DEST });
    });

    it('deletes the just-inserted BULLETIN, org-scoped, and does not count it', async () => {
        state.feeds = [feedRow({ sync_bulletins: true })];
        state.errorWhen = markerReadFailsForDest();

        const res = await syncTrustedFeeds(undefined, false, DEST);

        const inserted = state.inserts.find(i => i.table === 'intel_bulletins');
        expect(inserted, 'the row is written before the markers are known').toBeDefined();

        const retraction = state.deletes.find(d => d.table === 'intel_bulletins');
        expect(retraction, 'an unlabelled bulletin must not be left behind').toBeDefined();
        expect(retraction!.filters).toEqual(expect.arrayContaining([
            { col: 'id', val: 'intel_bulletins-inserted-1' },
            { col: 'organization_id', val: DEST },
        ]));

        expect(state.inserts.find(i => i.table === 'intel_bulletin_limiting_markers'),
            'and no marker rows were written either').toBeUndefined();
        expect(res.totalBulletins, 'a retracted row is not an import').toBe(0);
    });

    // SRC federates two reports: LOCALLY-AUTHORED-REPORT carries the NOFORN marker,
    // OWN-REPORT-LINKED-TO-FEED carries none. Only the first reaches the marker block,
    // so only the first can be retracted — which is what makes the count assertions
    // below discriminating rather than decorative.
    const reportInserts = () => state.inserts.filter(i => i.table === 'intel_reports');
    const insertedSummaries = () => reportInserts().map(i => String(i.rows[0].summary));

    it('deletes the just-inserted REPORT, org-scoped, and does not count it', async () => {
        state.feeds = [feedRow({ sync_reports: true })];
        state.errorWhen = markerReadFailsForDest();

        const res = await syncTrustedFeeds(undefined, false, DEST);

        expect(insertedSummaries(), 'the marked report IS written before its markers are known')
            .toContain('LOCALLY-AUTHORED-REPORT');

        const retractions = state.deletes.filter(d => d.table === 'intel_reports');
        expect(retractions, 'exactly the unlabelled row is retracted').toHaveLength(1);
        expect(retractions[0].filters).toEqual(expect.arrayContaining([
            { col: 'organization_id', val: DEST },
        ]));

        expect(state.inserts.find(i => i.table === 'intel_report_limiting_markers')).toBeUndefined();
        expect(res.totalReports, 'only the UNMARKED sibling counts as imported').toBe(1);
    });

    it('guard-the-guard: a HEALTHY marker read imports BOTH reports and labels the marked one', async () => {
        state.feeds = [feedRow({ sync_reports: true })];

        const res = await syncTrustedFeeds(undefined, false, DEST);

        expect(state.deletes.filter(d => d.table === 'intel_reports')).toHaveLength(0);
        expect(state.inserts.find(i => i.table === 'intel_report_limiting_markers')).toBeDefined();
        expect(res.totalReports).toBe(2);
    });

    it('guard-the-guard: a HEALTHY marker read still imports and labels the bulletin', async () => {
        // Without this, deleting the whole marker block would pass the two above.
        state.feeds = [feedRow({ sync_bulletins: true })];

        const res = await syncTrustedFeeds(undefined, false, DEST);

        expect(state.deletes.find(d => d.table === 'intel_bulletins'), 'nothing to retract').toBeUndefined();
        expect(state.inserts.find(i => i.table === 'intel_bulletin_limiting_markers')).toBeDefined();
        expect(res.totalBulletins).toBe(1);
    });

    // ── A caveated import is SEALED until its caveats are on, and every write's error is read ──
    // The caveat links were inserted with their `{ error }` never read (supabase-js never throws), so a failed link left a
    // partner's caveated item uncaveated for good, readable by everyone at its level, and counted as imported.
    const SEALED = 2147483647;
    const failWrite = (verb: 'insert' | 'update', table: string) => {
        state.writeErrorWhen = (v, t) => (v === verb && t === table ? { message: 'write failed' } : null);
    };
    const unsealsOf = (table: string) => state.updates.filter(u => u.table === table && 'classification_level' in u.patch);

    it('a caveated REPORT is written sealed, linked, then unsealed to its level; an uncaveated one is never sealed', async () => {
        state.feeds = [feedRow({ sync_reports: true })];

        const res = await syncTrustedFeeds(undefined, false, DEST);

        const byLevel = Object.fromEntries(reportInserts().map(i => [String(i.rows[0].summary), i.rows[0].classification_level]));
        expect(byLevel).toEqual({ 'LOCALLY-AUTHORED-REPORT': SEALED, 'OWN-REPORT-LINKED-TO-FEED': 0 });
        expect(unsealsOf('intel_reports')).toEqual([{
            table: 'intel_reports', patch: { classification_level: 0 },
            filters: [{ col: 'id', val: 'intel_reports-inserted-1' }, { col: 'organization_id', val: DEST }],
        }]);
        expect(state.writes.indexOf('insert:intel_report_limiting_markers')).toBeLessThan(state.writes.indexOf('update:intel_reports'));
        expect(res.totalReports).toBe(2);
    });

    it('a failed caveat LINK retracts the sealed REPORT, never unseals it, and does not count it', async () => {
        state.feeds = [feedRow({ sync_reports: true })];
        failWrite('insert', 'intel_report_limiting_markers');

        const res = await syncTrustedFeeds(undefined, false, DEST);

        expect(reportInserts().find(i => i.rows[0].summary === 'LOCALLY-AUTHORED-REPORT')!.rows[0].classification_level).toBe(SEALED);
        expect(unsealsOf('intel_reports'), 'a row without its caveats is never opened').toEqual([]);
        const retractions = state.deletes.filter(d => d.table === 'intel_reports');
        expect(retractions).toHaveLength(1);
        expect(retractions[0].filters).toEqual(expect.arrayContaining([{ col: 'id', val: 'intel_reports-inserted-1' }, { col: 'organization_id', val: DEST }]));
        expect(res.totalReports, 'only the uncaveated sibling counts').toBe(1);
    });

    it('a failed UNSEAL retracts the REPORT too', async () => {
        state.feeds = [feedRow({ sync_reports: true })];
        failWrite('update', 'intel_reports');

        const res = await syncTrustedFeeds(undefined, false, DEST);

        expect(state.deletes.filter(d => d.table === 'intel_reports')).toHaveLength(1);
        expect(res.totalReports).toBe(1);
    });

    it('a caveated BULLETIN is written sealed and unsealed after its links; a failed link retracts it uncounted', async () => {
        state.feeds = [feedRow({ sync_bulletins: true })];
        const healthy = await syncTrustedFeeds(undefined, false, DEST);
        expect(state.inserts.find(i => i.table === 'intel_bulletins')!.rows[0].classification_level).toBe(SEALED);
        expect(unsealsOf('intel_bulletins').map(u => u.patch)).toEqual([{ classification_level: 0 }]);
        expect(state.writes.indexOf('insert:intel_bulletin_limiting_markers')).toBeLessThan(state.writes.indexOf('update:intel_bulletins'));
        expect(healthy.totalBulletins).toBe(1);

        state.inserts = [];
        state.updates = [];
        state.deletes = [];
        state.insertSeq = 0;
        failWrite('insert', 'intel_bulletin_limiting_markers');
        const failed = await syncTrustedFeeds(undefined, false, DEST);
        expect(unsealsOf('intel_bulletins')).toEqual([]);
        expect(state.deletes.find(d => d.table === 'intel_bulletins')!.filters).toEqual(expect.arrayContaining([
            { col: 'id', val: 'intel_bulletins-inserted-1' }, { col: 'organization_id', val: DEST },
        ]));
        expect(failed.totalBulletins).toBe(0);
    });
});


// ── An ally's caveat travels with its record and is HONOURED. A copy whose caveat codes are not ALL matched by a marker of ours (none,
// or only some) is held back: written sealed, never unsealed, retracted, not counted, the cursor kept (the partner offers it again
// once our intelligence managers add a marker with that code), and the sync says why. Before, an unmatched code was no failure: the
// copy was unsealed with no caveat, readable at its level.
describe('an ally caveat with no marker of ours holds the record back', () => {
    const SEALED = 2147483647;
    const feedRow = (over: Record<string, unknown>) => ({
        id: 'feed-1', organization_id: DEST, label: 'Ally Feed', url: 'https://source-org.myrsi.org/api/query?target=feed', api_key: FEED_KEY,
        last_synced_at: null, created_at: '2026-01-01T00:00:00Z', sync_reports: false, sync_warrants: false, sync_bulletins: false,
        inbound_max_clearance: 5, ...over,
    });
    const unsealsOf = (table: string) => state.updates.filter(u => u.table === table && 'classification_level' in u.patch);
    const cursorMoved = () => state.updates.some(u => u.table === 'trusted_intel_feeds' && 'last_synced_at' in u.patch);
    const heldLine = (res: { feedResults: Array<{ message: string }> }) => res.feedResults.map(f => f.message).join(' | ');

    beforeEach(() => {
        state.apiKeys = [{ id: 'key-1', organization_id: SRC, key_hash: createHash('sha256').update(FEED_KEY).digest('hex'), scopes: ['feed'] }];
        // A second caveat on SRC's open report and bulletin, never restricted: they travel with both codes.
        state.markers.push({ id: 'm-rel', code: 'RELA', sync_restricted: false, organization_id: SRC });
        state.reportAssoc.push({ report_id: 'r-open', marker_id: 'm-rel' });
        state.bulletinAssoc.push({ bulletin_id: 'b-open', marker_id: 'm-rel' });
    });

    const expectReportHeld = async (res: Awaited<ReturnType<typeof syncTrustedFeeds>>) => {
        const written = state.inserts.filter(i => i.table === 'intel_reports').find(i => i.rows[0].summary === 'LOCALLY-AUTHORED-REPORT');
        expect(written!.rows[0].classification_level, 'written sealed').toBe(SEALED);
        expect(unsealsOf('intel_reports'), 'never unsealed').toEqual([]);
        expect(state.inserts.find(i => i.table === 'intel_report_limiting_markers'), 'no partial caveat written').toBeUndefined();
        expect(state.deletes.filter(d => d.table === 'intel_reports')).toHaveLength(1);
        expect(res.totalReports, 'only the uncaveated sibling counts').toBe(1);
        expect(cursorMoved(), 'the cursor stays, so the partner offers it again').toBe(false);
        expect(heldLine(res)).toContain(FEED_CAVEAT_HELD_WORDS(1));
    };

    it('a REPORT none of whose codes we hold', async () => {
        state.feeds = [feedRow({ sync_reports: true })];
        await expectReportHeld(await syncTrustedFeeds(undefined, false, DEST));
    });

    it('a REPORT only some of whose codes we hold (a partial match is no match)', async () => {
        state.markers.push({ id: 'dm-noforn', code: 'NOFORN', sync_restricted: false, organization_id: DEST });
        state.feeds = [feedRow({ sync_reports: true })];
        await expectReportHeld(await syncTrustedFeeds(undefined, false, DEST));
    });

    it('a BULLETIN, none and partial alike', async () => {
        for (const ours of [[], [{ id: 'dm-rel', code: 'RELA', sync_restricted: false, organization_id: DEST }]]) {
            state.markers = state.markers.filter(m => m.organization_id !== DEST).concat(ours);
            state.inserts = []; state.updates = []; state.deletes = []; state.insertSeq = 0;
            state.feeds = [feedRow({ sync_bulletins: true })];
            const res = await syncTrustedFeeds(undefined, false, DEST);
            expect(state.inserts.find(i => i.table === 'intel_bulletins')!.rows[0].classification_level).toBe(SEALED);
            expect(unsealsOf('intel_bulletins')).toEqual([]);
            expect(state.inserts.find(i => i.table === 'intel_bulletin_limiting_markers')).toBeUndefined();
            expect(state.deletes.find(d => d.table === 'intel_bulletins')).toBeDefined();
            expect(res.totalBulletins).toBe(0);
            expect(cursorMoved()).toBe(false);
            expect(heldLine(res)).toContain(FEED_CAVEAT_HELD_WORDS(1));
        }
    });

    it('the twin: with a marker of ours for every code, the copy comes in carrying both, unsealed to its level', async () => {
        state.markers.push(
            { id: 'dm-noforn', code: 'NOFORN', sync_restricted: false, organization_id: DEST },
            { id: 'dm-rel', code: 'RELA', sync_restricted: false, organization_id: DEST },
        );
        state.feeds = [feedRow({ sync_reports: true })];
        const res = await syncTrustedFeeds(undefined, false, DEST);
        const linked = state.inserts.find(i => i.table === 'intel_report_limiting_markers');
        expect(linked!.rows.map(r => r.marker_id).sort()).toEqual(['dm-noforn', 'dm-rel']);
        expect(unsealsOf('intel_reports')).toHaveLength(1);
        expect(res.totalReports).toBe(2);
        expect(heldLine(res)).not.toContain('held back');
    });

    it('the one rule: every code matched, and a list sent whole', () => {
        expect(caveatsAllMatched(['A', 'B'], [{ code: 'A' }, { code: 'B' }])).toBe(true);
        expect(caveatsAllMatched(['A', 'B'], [{ code: 'A' }])).toBe(false);
        expect(caveatsAllMatched(['A'], [])).toBe(false);
        expect(caveatsAllMatched([], [])).toBe(true);
        expect(feedCaveatsWhole(undefined)).toBe(true);
        expect(feedCaveatsWhole(['A', 'B'])).toBe(true);
        expect(feedCaveatsWhole(['A', 7])).toBe(false);
        expect(feedCaveatsWhole(['A', ''])).toBe(false);
        expect(feedCaveatsWhole('A')).toBe(false);
        expect(feedCaveatsWhole(Array.from({ length: 26 }, (_, i) => `C${i}`))).toBe(false);
    });
});
