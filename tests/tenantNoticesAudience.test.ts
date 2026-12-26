import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Tenant notices — who sees a platform notice, and the reads behind it
// =============================================================================
// lib/db/tenantNotices.ts against a table-aware Supabase fake. The fake IGNORES every filter on
// platform_announcements (so the in-memory rule has to do the work) and honours `eq` / `in` on
// settings (so an org reads its own facts). getOrgFeatures is replaced to count the module-switch
// reads. Date is faked so expiry, windows and the caches' TTLs are judged at known instants.
//   1. isNoticeVisible — the audience and expiry rule as a truth table.
//   2. The live read: its select, its filters, its cap; the org guard; the wire shape.
//   3. The rule re-applied in memory: legacy kind-NULL rows, billing, resolved, closed windows.
//   4. Component scope per org, the facts read only when a live notice needs them, unknown → shown.
//   5. The caches: the live set (30 s, dropped by a write, a read in flight when a write lands is not
//      kept), an org's facts (60 s; a failed read never kept, nor one in flight when the org's write drops them).
//   6. The strict `platform_notices` read and the changelog's resolved lines.
//   7. The heartbeat's stamp.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        tables: {} as Record<string, Row[]>,
        errors: {} as Record<string, { code: string; message: string } | undefined>,
        calls: [] as Array<{ table: string; chain: Array<{ method: string; args: unknown[] }> }>,
        features: new Map<string, unknown>(),
        featuresFail: false,
        featureReads: [] as string[],
        /** When set, every read waits for it (a read "in flight"). */
        gate: null as null | Promise<void>,
    };
    function makeBuilder(table: string) {
        const chain: Array<{ method: string; args: unknown[] }> = [];
        state.calls.push({ table, chain });
        // What the database holds when the query is BUILT (synchronously, before the reader awaits):
        // a read "in flight" sees the rows of the moment it was issued, whatever changes after.
        const rowsAtIssue = state.tables[table] ?? [];
        const gate = state.gate;
        const preds: Array<(r: Row) => boolean> = [];
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'or', 'order', 'limit', 'gt', 'gte', 'is', 'not', 'neq']) {
            b[m] = (...args: unknown[]) => { chain.push({ method: m, args }); return b; };
        }
        b.eq = (...args: unknown[]) => {
            chain.push({ method: 'eq', args });
            if (table === 'settings') preds.push((r) => r[String(args[0])] === args[1]);
            return b;
        };
        b.in = (...args: unknown[]) => {
            chain.push({ method: 'in', args });
            if (table === 'settings') preds.push((r) => (args[1] as unknown[]).includes(r[String(args[0])]));
            return b;
        };
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
            const run = async () => {
                if (gate) await gate;
                const err = state.errors[table];
                if (err) return { data: null, error: err };
                return { data: rowsAtIssue.filter((r) => preds.every((p) => p(r))), error: null };
            };
            return run().then(onF, onR);
        };
        return b;
    }
    return { state, fakeSupabase: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: h.fakeSupabase,
        getOrgFeatures: async (organizationId: string) => {
            h.state.featureReads.push(organizationId);
            if (h.state.featuresFail) return null;
            return h.state.features.get(organizationId) ?? {};
        },
    };
});

const tn = await import('../lib/db/tenantNotices');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateNoticeOrgFacts } = await import('../lib/db/noticeFactsCache');
const {
    isNoticeVisible, getActiveTenantNotices, getPlatformNoticesSubset, getResolvedIncidents, readNoticeOrgFacts,
    getPlatformNoticesStamp, noticesStampOf, invalidatePlatformNoticeCaches, _resetTenantNoticesForTests,
    TENANT_NOTICE_CAP, LIVE_NOTICE_CAP, RESOLVED_LINE_FETCH_CAP, TENANT_NOTICE_SELECT, NOTICE_FACTS_SELECT, RESOLVED_LINE_SELECT,
} = tn;
type TenantNoticeRow = import('../lib/db/tenantNotices').TenantNoticeRow;

const T0 = Date.parse('2026-10-02T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ORG = 'org-1';

const NOW = '2026-09-12T12:00:00.000Z';
const PAST = '2026-09-01T00:00:00.000Z';
const FUTURE = '2027-09-01T00:00:00.000Z';

let seq = 0;
/** A live, kinded, member-audience notice about the database (every org uses it); override what a case needs. */
const notice = (over: Partial<TenantNoticeRow> = {}): TenantNoticeRow => {
    seq++;
    return {
        id: `n${seq}`, title: 'Saving is slow', content: 'Reading works.', type: 'alert', audience: 'members', is_active: true,
        created_at: iso(T0 - HOUR + seq), updated_at: iso(T0 - HOUR + seq), expires_at: null,
        kind: 'incident', component: 'database', still_works: 'Reading works.', starts_at: iso(T0 - HOUR),
        ends_at: null, resolved_at: null, policy_path: null, ...over,
    };
};

const calls = (table: string) => h.state.calls.filter((c) => c.table === table);
const chainOf = (table: string, i = 0) => calls(table)[i]?.chain ?? [];
const by = (chain: Array<{ method: string; args: unknown[] }>, m: string) => chain.filter((c) => c.method === m);
const live = (...rows: TenantNoticeRow[]) => { h.state.tables.platform_announcements = rows.map((r) => ({ ...r })); };
const factRow = (organization_id: string, key: string, over: Record<string, unknown> = {}) =>
    ({ organization_id, key, guild_id: null, url: null, base_url: null, ...over });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.state.tables = { platform_announcements: [], settings: [] };
    h.state.errors = {};
    h.state.calls = [];
    h.state.features = new Map();
    h.state.featuresFail = false;
    h.state.featureReads = [];
    h.state.gate = null;
    seq = 0;
    _resetTenantNoticesForTests();
});
afterEach(() => { vi.useRealTimers(); });

describe('isNoticeVisible — the truth table', () => {
    const active = { is_active: true };

    it('audience: members sees members + all; clients sees clients + all; portal reaches neither', () => {
        expect(isNoticeVisible({ ...active, audience: 'members', expires_at: null }, 'members', NOW)).toBe(true);
        expect(isNoticeVisible({ ...active, audience: 'all', expires_at: null }, 'members', NOW)).toBe(true);
        expect(isNoticeVisible({ ...active, audience: 'clients', expires_at: null }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ ...active, audience: 'portal', expires_at: null }, 'members', NOW)).toBe(false);

        expect(isNoticeVisible({ ...active, audience: 'clients', expires_at: null }, 'clients', NOW)).toBe(true);
        expect(isNoticeVisible({ ...active, audience: 'all', expires_at: null }, 'clients', NOW)).toBe(true);
        expect(isNoticeVisible({ ...active, audience: 'members', expires_at: null }, 'clients', NOW)).toBe(false);
        expect(isNoticeVisible({ ...active, audience: 'portal', expires_at: null }, 'clients', NOW)).toBe(false);
    });

    it('audience: null / unknown values are hidden from both', () => {
        expect(isNoticeVisible({ ...active, audience: null, expires_at: null }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ ...active, audience: 'everyone', expires_at: null }, 'clients', NOW)).toBe(false);
    });

    it('is_active: only a literal true shows; false, null and absent are hidden', () => {
        expect(isNoticeVisible({ is_active: false, audience: 'all', expires_at: null }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ is_active: null, audience: 'all', expires_at: null }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ is_active: undefined as unknown as boolean, audience: 'all', expires_at: null }, 'members', NOW)).toBe(false);
    });

    it('expires_at: null shows; future shows; past hides; exactly-now hides; unparseable hides', () => {
        expect(isNoticeVisible({ ...active, audience: 'all', expires_at: null }, 'members', NOW)).toBe(true);
        expect(isNoticeVisible({ ...active, audience: 'all', expires_at: FUTURE }, 'members', NOW)).toBe(true);
        expect(isNoticeVisible({ ...active, audience: 'all', expires_at: PAST }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ ...active, audience: 'all', expires_at: NOW }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ ...active, audience: 'all', expires_at: 'soon' }, 'members', NOW)).toBe(false);
    });

    it('all three predicates must hold at once; an unparseable "now" shows nothing', () => {
        expect(isNoticeVisible({ is_active: true, audience: 'members', expires_at: PAST }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ is_active: false, audience: 'members', expires_at: FUTURE }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ is_active: true, audience: 'clients', expires_at: FUTURE }, 'members', NOW)).toBe(false);
        expect(isNoticeVisible({ is_active: true, audience: 'members', expires_at: FUTURE }, 'members', NOW)).toBe(true);
        expect(isNoticeVisible({ is_active: true, audience: 'members', expires_at: null }, 'members', 'garbage')).toBe(false);
    });
});

describe('getActiveTenantNotices — the live read', () => {
    it('asks for every live, kinded, unresolved, unexpired notice for members, clients or all — newest first, capped', async () => {
        await getActiveTenantNotices(ORG, 'clients');
        const chain = chainOf('platform_announcements');
        expect(calls('platform_announcements')).toHaveLength(1);
        // Explicit columns: what the slot renders and the rule reads — no resolves_id, no wildcard.
        expect(by(chain, 'select')).toEqual([{ method: 'select', args: [TENANT_NOTICE_SELECT] }]);
        expect(TENANT_NOTICE_SELECT).toBe('id, title, content, type, audience, is_active, created_at, updated_at, expires_at, kind, component, still_works, starts_at, ends_at, resolved_at, policy_path');
        expect(by(chain, 'eq')).toEqual([{ method: 'eq', args: ['is_active', true] }]);
        expect(by(chain, 'in')).toEqual([{ method: 'in', args: ['audience', ['members', 'clients', 'all']] }]);
        expect(by(chain, 'not')).toEqual([{ method: 'not', args: ['kind', 'is', null] }]);
        expect(by(chain, 'is')).toEqual([{ method: 'is', args: ['resolved_at', null] }]);
        expect(String(by(chain, 'or')[0]?.args[0])).toBe(`expires_at.is.null,expires_at.gt."${iso(T0)}"`);
        expect(by(chain, 'order').map((c) => c.args)).toEqual([['created_at', { ascending: false }], ['id', { ascending: false }]]);
        expect(by(chain, 'limit')).toEqual([{ method: 'limit', args: [LIVE_NOTICE_CAP] }]);
        expect(LIVE_NOTICE_CAP).toBe(50);
    });

    it('refuses a missing org and an audience outside members | clients before touching the database', async () => {
        await expect(getActiveTenantNotices('', 'members')).rejects.toThrow(/organizationId is required/);
        await expect(getActiveTenantNotices(undefined as unknown as string, 'members')).rejects.toThrow(/organizationId is required/);
        await expect(getActiveTenantNotices(ORG, 'portal' as unknown as 'members')).rejects.toThrow(/audience/);
        expect(h.state.calls).toHaveLength(0);
    });

    it('maps a row to the wire shape: every field the slot reads, none of the rule\'s own columns', async () => {
        const row = notice({
            id: 'n-pol', kind: 'policy', component: 'platform', title: 'The terms change', content: 'One.\n\nTwo.', type: 'info',
            audience: 'all', still_works: 'Everything keeps working.', starts_at: '2026-10-14T00:00:00+00:00', policy_path: '/terms',
            expires_at: FUTURE, created_at: '2026-10-01T09:00:00+00:00', updated_at: '2026-10-01T10:00:00+00:00',
        });
        live(row);
        const out = await getActiveTenantNotices(ORG, 'members');
        expect(out).toEqual([{
            id: 'n-pol', title: 'The terms change', content: 'One.\n\nTwo.', type: 'info', audience: 'all',
            createdAt: '2026-10-01T09:00:00+00:00', expiresAt: FUTURE, kind: 'policy', component: 'platform',
            stillWorks: 'Everything keeps working.', startsAt: '2026-10-14T00:00:00+00:00', endsAt: null,
            policyPath: '/terms', updatedAt: '2026-10-01T10:00:00+00:00',
        }]);
        for (const key of ['is_active', 'resolved_at', 'resolvedAt', 'resolves_id', 'still_works']) expect(out[0]).not.toHaveProperty(key);
    });

    it('does not trust a row the database filter let through: the whole rule is re-applied in memory', async () => {
        live(
            notice({ id: 'ok' }),
            notice({ id: 'legacy', kind: null, component: null, still_works: null }),
            notice({ id: 'wrong-audience', audience: 'clients' }),
            notice({ id: 'portal-only', audience: 'portal' }),
            notice({ id: 'billing', kind: 'billing', component: null, audience: 'all' }),
            notice({ id: 'inactive', is_active: false }),
            notice({ id: 'expired', kind: 'release', component: 'platform', expires_at: iso(T0 - MIN) }),
            notice({ id: 'resolved-incident', resolved_at: iso(T0 - MIN) }),
            notice({ id: 'window-closed', kind: 'maintenance', starts_at: iso(T0 - 2 * HOUR), ends_at: iso(T0 - MIN) }),
            notice({ id: 'window-open', kind: 'maintenance', starts_at: iso(T0 + HOUR), ends_at: iso(T0 + 2 * HOUR) }),
        );
        const out = await getActiveTenantNotices(ORG, 'members');
        expect(out.map((n) => n.id).sort()).toEqual(['ok', 'window-open']);
    });

    it('a notice from before (kind NULL) reaches no member, whatever else it carries', async () => {
        live(notice({ id: 'legacy-all', kind: null, component: null, still_works: null, audience: 'all' }));
        expect(await getActiveTenantNotices(ORG, 'members')).toEqual([]);
        expect(await getActiveTenantNotices(ORG, 'clients')).toEqual([]);
    });

    it('a Client reads the clients set and never the members set', async () => {
        live(notice({ id: 'm', audience: 'members' }), notice({ id: 'c', audience: 'clients' }), notice({ id: 'a', audience: 'all' }));
        expect((await getActiveTenantNotices(ORG, 'clients')).map((n) => n.id).sort()).toEqual(['a', 'c']);
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id).sort()).toEqual(['a', 'm']);
    });

    it('sorts into the slot\'s order (incident, degraded, policy, maintenance, resolved, release; newest first) and keeps ten', async () => {
        const rows: TenantNoticeRow[] = [
            notice({ id: 'release', kind: 'release', component: 'platform', updated_at: iso(T0 - MIN) }),
            notice({ id: 'resolved', kind: 'resolved', starts_at: iso(T0 - 3 * HOUR), ends_at: iso(T0 - HOUR), expires_at: iso(T0 + DAY) }),
            notice({ id: 'maintenance', kind: 'maintenance', starts_at: iso(T0 + HOUR), ends_at: iso(T0 + 2 * HOUR) }),
            notice({ id: 'policy', kind: 'policy', component: 'platform', starts_at: iso(T0 + DAY), policy_path: '/privacy' }),
            notice({ id: 'degraded', kind: 'degraded' }),
            notice({ id: 'incident-old', updated_at: iso(T0 - 2 * HOUR) }),
            notice({ id: 'incident-new', updated_at: iso(T0 - MIN) }),
        ];
        live(...rows);
        const out = await getActiveTenantNotices(ORG, 'members');
        expect(out.map((n) => n.id)).toEqual(['incident-new', 'incident-old', 'degraded', 'policy', 'maintenance', 'resolved', 'release']);

        _resetTenantNoticesForTests();
        live(...Array.from({ length: 14 }, (_, i) => notice({ id: `many-${i}` })));
        expect(await getActiveTenantNotices(ORG, 'members')).toHaveLength(TENANT_NOTICE_CAP);
        expect(TENANT_NOTICE_CAP).toBe(10);
    });

    it('a read the database refuses is an error, never an empty list that says nothing is live', async () => {
        // api/query.ts catches it and leaves `platformNotices` off the boot, `main` and `settings`: an empty list would
        // clear an incident an open tab is showing, and the boot still never fails on notices.
        h.state.errors.platform_announcements = { code: 'PGRST204', message: "column platform_announcements.kind does not exist" };
        await expect(getActiveTenantNotices(ORG, 'members')).rejects.toThrow(/could not be read/);
    });
});

describe('component scope — each org sees the notices about the parts it uses', () => {
    const discord = () => notice({ id: 'discord', component: 'discord' });
    const voice = () => notice({ id: 'voice', component: 'voice' });
    const catalogue = () => notice({ id: 'catalogue', component: 'catalogue' });
    const ids = async (org: string) => (await getActiveTenantNotices(org, 'members')).map((n) => n.id);

    it('push, database and the whole platform reach every org — and read no org facts at all', async () => {
        live(notice({ id: 'push', component: 'push' }), notice({ id: 'db', component: 'database' }), notice({ id: 'all', kind: 'release', component: 'platform' }));
        expect((await ids(ORG)).sort()).toEqual(['all', 'db', 'push']);
        expect(calls('settings')).toHaveLength(0);
        expect(h.state.featureReads).toEqual([]);
    });

    it('Discord: only an org with a server bound (discordConfig.guildId)', async () => {
        live(discord());
        h.state.tables.settings = [factRow('org-bound', 'discordConfig', { guild_id: '1234' }), factRow('org-blank', 'discordConfig', { guild_id: '  ' })];
        expect(await ids('org-bound')).toEqual(['discord']);
        expect(await ids('org-blank')).toEqual([]);
        expect(await ids('org-none')).toEqual([]);
    });

    it('voice: a LiveKit URL; a Star Comms shard only with that module on', async () => {
        live(voice());
        h.state.tables.settings = [
            factRow('org-livekit', 'radioConfig', { url: 'wss://lk.example.invalid' }),
            factRow('org-shard-on', 'starCommsConfig', { base_url: 'https://shard.example.invalid' }),
            factRow('org-shard-off', 'starCommsConfig', { base_url: 'https://shard.example.invalid' }),
        ];
        h.state.features.set('org-shard-on', { starcomms: { enabled: true } });
        expect(await ids('org-livekit')).toEqual(['voice']);
        expect(await ids('org-shard-on')).toEqual(['voice']);
        expect(await ids('org-shard-off')).toEqual([]);
        expect(await ids('org-none')).toEqual([]);
    });

    it('the catalogue: an org with any module that shows prices (fleet is on by default)', async () => {
        live(catalogue());
        h.state.features.set('org-off', { fleet: { enabled: false }, quartermaster: { enabled: false }, warehouse: { enabled: false }, marketplace: { enabled: false }, blueprints: { enabled: false } });
        h.state.features.set('org-wh', { fleet: { enabled: false }, warehouse: { enabled: true } });
        expect(await ids('org-default')).toEqual(['catalogue']);
        expect(await ids('org-wh')).toEqual(['catalogue']);
        expect(await ids('org-off')).toEqual([]);
    });

    it('the facts are read only when a delivered notice needs them, once, through three JSON paths — never `value`', async () => {
        live(discord(), notice({ id: 'db', component: 'database' }), voice());
        h.state.tables.settings = [factRow(ORG, 'discordConfig', { guild_id: '1' })];
        await getActiveTenantNotices(ORG, 'members');
        expect(calls('settings')).toHaveLength(1);
        const chain = chainOf('settings');
        expect(by(chain, 'select')[0]?.args[0]).toBe(NOTICE_FACTS_SELECT);
        expect(NOTICE_FACTS_SELECT).toBe('organization_id, key, guild_id:value->>guildId, url:value->>url, base_url:value->>baseUrl');
        // Every reference to `value` is a JSON path — the whole blob (and its credentials) is never read.
        expect(NOTICE_FACTS_SELECT.split(',').map((s) => s.trim()).filter((s) => /\bvalue\b/.test(s)).every((s) => /value->>[A-Za-z]+$/.test(s))).toBe(true);
        expect(by(chain, 'eq')).toEqual([{ method: 'eq', args: ['organization_id', ORG] }]);
        expect(by(chain, 'in')).toEqual([{ method: 'in', args: ['key', ['discordConfig', 'radioConfig', 'starCommsConfig']] }]);
        expect(by(chain, 'limit')).toEqual([{ method: 'limit', args: [3] }]);
        expect(h.state.featureReads).toEqual([ORG]);
    });

    it('a notice the rule already hides never asks for facts (a resolved Discord incident, a clients-only one)', async () => {
        live(notice({ id: 'gone', component: 'discord', resolved_at: iso(T0 - MIN) }), notice({ id: 'theirs', component: 'voice', audience: 'clients' }));
        expect(await getActiveTenantNotices(ORG, 'members')).toEqual([]);
        expect(calls('settings')).toHaveLength(0);
        expect(h.state.featureReads).toEqual([]);
    });

    it('facts that cannot be read SHOW the notice (platform text, not org data — fail toward telling)', async () => {
        live(discord(), catalogue());
        h.state.errors.settings = { code: 'PGRST000', message: 'down' };
        h.state.featuresFail = true;
        expect((await ids('org-none')).sort()).toEqual(['catalogue', 'discord']);
    });

    it('the org guard holds on the facts reader too', async () => {
        await expect(readNoticeOrgFacts('')).rejects.toThrow(/organizationId is required/);
        expect(calls('settings')).toHaveLength(0);
    });
});

describe('the caches', () => {
    it('the live set is one read for every org for 30 s, read again after it lapses', async () => {
        live(notice());
        await getActiveTenantNotices('org-a', 'members');
        await getActiveTenantNotices('org-b', 'clients');
        await getPlatformNoticesStamp();
        expect(calls('platform_announcements')).toHaveLength(1);
        vi.setSystemTime(T0 + 29_000);
        await getActiveTenantNotices('org-a', 'members');
        expect(calls('platform_announcements')).toHaveLength(1);
        vi.setSystemTime(T0 + 31_000);
        await getActiveTenantNotices('org-a', 'members');
        expect(calls('platform_announcements')).toHaveLength(2);
    });

    it('a write in this process drops it: the next reader sees the change at once', async () => {
        live(notice({ id: 'before' }));
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['before']);
        live(notice({ id: 'after' }));
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['before']);
        invalidatePlatformNoticeCaches();
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['after']);
    });

    it('a read in flight when a write lands is answered but never kept', async () => {
        live(notice({ id: 'stale' }));
        let release: () => void = () => undefined;
        h.state.gate = new Promise<void>((r) => { release = r; });
        const pending = getActiveTenantNotices(ORG, 'members');
        invalidatePlatformNoticeCaches();
        live(notice({ id: 'fresh' }));
        h.state.gate = null;
        release();
        expect((await pending).map((n) => n.id)).toEqual(['stale']);
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['fresh']);
        expect(calls('platform_announcements')).toHaveLength(2);
    });

    it('a failed read is never kept: the next reader asks again', async () => {
        h.state.errors.platform_announcements = { code: 'PGRST000', message: 'down' };
        await expect(getActiveTenantNotices(ORG, 'members')).rejects.toThrow(/could not be read/);
        h.state.errors.platform_announcements = undefined;
        live(notice({ id: 'back' }));
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['back']);
        expect(calls('platform_announcements')).toHaveLength(2);
    });

    it('an org\'s facts are kept 60 s per org; a fact left unknown by a failed read is asked again', async () => {
        live(notice({ id: 'discord', component: 'discord' }));
        h.state.tables.settings = [factRow('org-a', 'discordConfig', { guild_id: '1' })];
        await getActiveTenantNotices('org-a', 'members');
        await getActiveTenantNotices('org-a', 'members');
        expect(calls('settings')).toHaveLength(1);
        await getActiveTenantNotices('org-b', 'members');
        expect(calls('settings')).toHaveLength(2);
        vi.setSystemTime(T0 + 61_000);
        invalidatePlatformNoticeCaches();
        await getActiveTenantNotices('org-a', 'members');
        expect(calls('settings')).toHaveLength(3);

        h.state.errors.settings = { code: 'PGRST000', message: 'down' };
        await readNoticeOrgFacts('org-c');
        await readNoticeOrgFacts('org-c');
        expect(calls('settings')).toHaveLength(5);
    });

    it('the org\'s own write that changes a fact drops its facts, so the `main` its broadcast sends for is judged anew', async () => {
        // A catalogue incident; the org switches Fleet (its only catalogue module) off. updateOrgFeatures drops the
        // features through invalidateFeatureCache, which must drop the facts THIS reader keeps (one key, one module).
        live(notice({ id: 'catalogue', component: 'catalogue' }));
        h.state.features.set(ORG, { fleet: { enabled: true } });
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['catalogue']);
        h.state.features.set(ORG, { fleet: { enabled: false } });
        // Inside the 60 s, with nothing dropped, the old facts still answer…
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['catalogue']);
        invalidateFeatureCache(ORG);
        // …and once the switch write drops them, the next read judges the org on what it has now.
        expect(await getActiveTenantNotices(ORG, 'members')).toEqual([]);
        expect(h.state.featureReads).toEqual([ORG, ORG]);
        // A settings write drops them the same way (lib/db/system.ts broadcastSettingsUpdate → this helper).
        h.state.features.set(ORG, { fleet: { enabled: true } });
        invalidateNoticeOrgFacts(ORG);
        expect((await getActiveTenantNotices(ORG, 'members')).map((n) => n.id)).toEqual(['catalogue']);
        expect(h.state.featureReads).toEqual([ORG, ORG, ORG]);
    });

    it('a facts read in flight when the org\'s write drops the facts is answered but never kept (verify pass)', async () => {
        // The org has a Discord server bound; a facts read is in flight when the org unbinds it (the settings write drops
        // the facts). What that read saw is older than the drop: it answers its own caller, and the next reader asks again.
        live(notice({ id: 'discord', component: 'discord' }));
        h.state.tables.settings = [factRow(ORG, 'discordConfig', { guild_id: '1' })];
        let release: () => void = () => undefined;
        h.state.gate = new Promise<void>((r) => { release = r; });
        const pending = readNoticeOrgFacts(ORG);
        h.state.tables.settings = [];
        invalidateNoticeOrgFacts(ORG);
        h.state.gate = null;
        release();
        await pending;
        expect(await getActiveTenantNotices(ORG, 'members')).toEqual([]);
        expect(calls('settings')).toHaveLength(2);
    });
});

describe('the strict `platform_notices` read and the changelog\'s resolved lines', () => {
    const line = (over: Record<string, unknown> = {}) => {
        seq++;
        return {
            id: `r${seq}`, title: 'Saving works again', still_works: 'Saves were slow for two hours.',
            starts_at: iso(T0 - 3 * HOUR), ends_at: iso(T0 - HOUR - seq), component: 'database', audience: 'members', is_active: true,
            ...over,
        };
    };

    it('asks for RESOLVED notices of the last 90 days, newest first, capped, through its own columns', async () => {
        await getResolvedIncidents(ORG, 'members');
        const chain = chainOf('platform_announcements');
        expect(by(chain, 'select')[0]?.args[0]).toBe(RESOLVED_LINE_SELECT);
        expect(RESOLVED_LINE_SELECT).toBe('id, title, still_works, starts_at, ends_at, component, audience, is_active');
        expect(by(chain, 'eq')).toEqual([{ method: 'eq', args: ['kind', 'resolved'] }, { method: 'eq', args: ['is_active', true] }]);
        expect(by(chain, 'gte')).toEqual([{ method: 'gte', args: ['ends_at', iso(T0 - 90 * DAY)] }]);
        expect(by(chain, 'order').map((c) => c.args)).toEqual([['ends_at', { ascending: false }], ['id', { ascending: false }]]);
        expect(by(chain, 'limit')).toEqual([{ method: 'limit', args: [RESOLVED_LINE_FETCH_CAP] }]);
    });

    it('the audience is chosen in SQL, before the cap: one read per audience, each its own and `all`', async () => {
        // A run of lines addressed to the other audience can never push this audience's lines out of the read: the
        // filter is in the query that the cap cuts, not applied to what the cap left.
        await getResolvedIncidents(ORG, 'members');
        await getResolvedIncidents(ORG, 'clients');
        expect(calls('platform_announcements')).toHaveLength(2);
        expect(by(chainOf('platform_announcements', 0), 'in')).toEqual([{ method: 'in', args: ['audience', ['members', 'all']] }]);
        expect(by(chainOf('platform_announcements', 1), 'in')).toEqual([{ method: 'in', args: ['audience', ['clients', 'all']] }]);
        // Each audience's read is kept apart for 30 s, and a write drops both.
        await getResolvedIncidents('org-b', 'members');
        await getResolvedIncidents('org-b', 'clients');
        expect(calls('platform_announcements')).toHaveLength(2);
        invalidatePlatformNoticeCaches();
        await getResolvedIncidents(ORG, 'members');
        await getResolvedIncidents(ORG, 'clients');
        expect(calls('platform_announcements')).toHaveLength(4);
    });

    it('a line outlives its 24-hour band, stays 90 days, follows the audience and the component scope, at most 20', async () => {
        h.state.tables.platform_announcements = [
            line({ id: 'kept' }),
            line({ id: 'too-old', ends_at: iso(T0 - 91 * DAY), starts_at: iso(T0 - 92 * DAY) }),
            line({ id: 'clients-only', audience: 'clients' }),
            line({ id: 'discord-elsewhere', component: 'discord' }),
            ...Array.from({ length: 25 }, (_, i) => line({ id: `bulk-${i}` })),
        ];
        const out = await getResolvedIncidents(ORG, 'members');
        expect(out).toHaveLength(20);
        expect(out[0]).toEqual({
            id: 'kept', title: 'Saving works again', stillWorks: 'Saves were slow for two hours.',
            startsAt: iso(T0 - 3 * HOUR), endsAt: expect.any(String), component: 'database',
        });
        const idsOut = out.map((l) => l.id);
        expect(idsOut).not.toContain('too-old');
        expect(idsOut).not.toContain('clients-only');
        expect(idsOut).not.toContain('discord-elsewhere');
    });

    it('the subset carries both lists and reads an org\'s facts once for both', async () => {
        live(notice({ id: 'live-discord', component: 'discord' }));
        h.state.tables.settings = [factRow(ORG, 'discordConfig', { guild_id: '9' })];
        const subset = await getPlatformNoticesSubset(ORG, 'members');
        expect(Object.keys(subset).sort()).toEqual(['platformIncidents', 'platformNotices', 'platformNoticesStamp']);
        expect(subset.platformNotices.map((n) => n.id)).toEqual(['live-discord']);
        expect(calls('settings')).toHaveLength(1);
    });

    it('the subset carries the stamp of the very set it was projected from — the heartbeat\'s, over the same rows', async () => {
        const a = notice({ id: 'a' });
        live(a);
        const first = await getPlatformNoticesSubset(ORG, 'members');
        expect(first.platformNoticesStamp).toBe(noticesStampOf([a], T0));
        expect(first.platformNoticesStamp).toBe(await getPlatformNoticesStamp());
        // An edit lands in another process: this one still answers its cached set, and says so by its stamp — the tab
        // records THAT, so it asks again once the stamp it is shown moves, instead of keeping the old set for good.
        const edited = { ...a, updated_at: iso(T0 + MIN) };
        live(edited);
        expect((await getPlatformNoticesSubset(ORG, 'members')).platformNoticesStamp).toBe(first.platformNoticesStamp);
        invalidatePlatformNoticeCaches();
        const fresh = await getPlatformNoticesSubset(ORG, 'members');
        expect(fresh.platformNoticesStamp).toBe(noticesStampOf([edited], T0));
        expect(fresh.platformNoticesStamp).not.toBe(first.platformNoticesStamp);
    });

    it('STRICT: a failed read is an error, never an empty slot that says nothing is wrong', async () => {
        h.state.errors.platform_announcements = { code: 'PGRST204', message: 'column missing' };
        await expect(getPlatformNoticesSubset(ORG, 'members')).rejects.toThrow(/could not be read/);
        await expect(getResolvedIncidents(ORG, 'members')).rejects.toThrow(/could not be read/);
    });

    it('refuses a missing org', async () => {
        await expect(getPlatformNoticesSubset('', 'members')).rejects.toThrow(/organizationId is required/);
        await expect(getResolvedIncidents('', 'members')).rejects.toThrow(/organizationId is required/);
        expect(h.state.calls).toHaveLength(0);
    });
});

describe('the heartbeat\'s stamp', () => {
    it('moves on an edit, a take-down, a resolve and a closed window — and for nothing that reaches no member', () => {
        const a = notice({ id: 'a' });
        const b = notice({ id: 'b', kind: 'maintenance', starts_at: iso(T0 - HOUR), ends_at: iso(T0 + HOUR) });
        const base = noticesStampOf([a, b], T0);
        expect(noticesStampOf([b, a], T0)).toBe(base);
        expect(noticesStampOf([{ ...a, updated_at: iso(T0) }, b], T0)).not.toBe(base);
        expect(noticesStampOf([b], T0)).not.toBe(base);
        expect(noticesStampOf([{ ...a, resolved_at: iso(T0) }, b], T0)).not.toBe(base);
        expect(noticesStampOf([a, b], T0 + 2 * HOUR)).not.toBe(base);
        // Nothing that reaches no tenant moves it: a portal notice, a legacy one, a draft, billing.
        expect(noticesStampOf([a, b,
            notice({ id: 'portal', audience: 'portal' }), notice({ id: 'legacy', kind: null }),
            notice({ id: 'draft', is_active: false }), notice({ id: 'bill', kind: 'billing', component: null, audience: 'portal' }),
        ], T0)).toBe(base);
        expect(base).toMatch(/^[0-9a-f]{16}$/);
    });

    it('null until the set has been read once; then the last known stamp survives a failed read', async () => {
        h.state.errors.platform_announcements = { code: 'PGRST000', message: 'down' };
        expect(await getPlatformNoticesStamp()).toBeNull();
        h.state.errors.platform_announcements = undefined;
        live(notice({ id: 'x' }));
        const first = await getPlatformNoticesStamp();
        expect(first).toMatch(/^[0-9a-f]{16}$/);
        invalidatePlatformNoticeCaches();
        h.state.errors.platform_announcements = { code: 'PGRST000', message: 'down' };
        expect(await getPlatformNoticesStamp()).toBe(first);
    });

    it('is computed from the cached set: heartbeats cost one notices read per 30 s', async () => {
        live(notice());
        await getPlatformNoticesStamp();
        await getPlatformNoticesStamp();
        await getPlatformNoticesStamp();
        expect(calls('platform_announcements')).toHaveLength(1);
    });
});
