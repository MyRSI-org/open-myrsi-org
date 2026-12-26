import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// The release briefing READER (lib/db/releaseNotices.ts getReleaseBriefing)
// =============================================================================
// The audience is ONE permission string or NULL, evaluated on the SERVER through the implication
// ladder; reachability comes from the TAG REGISTRY; a notice written before the viewer joined is
// not theirs; owed work comes first; "seen" is the viewer's own `users.release_seen_version`, read
// by the reader itself (never on the User object), and ANY failure of that read is an empty
// briefing; the boot must never 500 on it. A switch the filters need that cannot be READ withholds
// the WHOLE briefing (no partial briefing: it would be acked and the dropped notices never shown
// as day one). The org's rows (this build's line) and its switches are memoised for a short TTL; a
// failed read never is.
//
// The stub is a PROJECTING, FILTERING, ORDERING client: a row comes back cut to the columns the
// select string names at the top level (as PostgREST does), filtered by every `.eq`, sorted by
// every `.order` in turn and cut by `.limit` — so a column that leaves the select leaves the row,
// a dropped `.order` changes the answer, and the real reader + the real mapper decide the wire.
// safeFetch is the REAL one (importOriginal), so the missing-table degrade is the production path.
// The duty mode and Government's switch are REAL `settings` rows behind the same stub.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    /** Every settled read: table, select string, eq filters, order columns, limit. */
    reads: [] as Array<{ table: string; select: string; filters: Array<[string, unknown]>; orders: string[]; limit: number | null }>,
    /** Every settled write. */
    writes: [] as Array<{ table: string; verb: string }>,
    /** A table whose next read fails with this Postgrest error. */
    failRead: {} as Record<string, { code: string; message: string } | undefined>,
    clientRoleId: 1 as number | null,
    isClientCallerThrows: false,
    /** The org's `organizations.features` blob, as getOrgFeatures answers it. */
    features: {} as Record<string, { enabled?: boolean }>,
    /** getOrgFeatures answers null — its "could not read" (a transient error or no row). */
    featuresFail: false,
    featureReads: 0,
    /** Calls to helpers that fold a failed read into "off" — the reader must not use them. */
    foldingCalls: [] as string[],
    warns: [] as Array<{ msg: string; fields?: Record<string, unknown> }>,
}));

function topLevelKeys(select: string): string[] {
    const keys: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of select) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { keys.push(cur); cur = ''; continue; }
        cur += ch;
    }
    keys.push(cur);
    return keys.map(k => k.trim()).filter(Boolean);
}

function makeBuilder(table: string) {
    const q = {
        select: '',
        filters: [] as Array<[string, unknown]>,
        orders: [] as Array<[string, boolean]>,
        limit: null as number | null,
        update: undefined as undefined | Record<string, unknown>,
        returning: false,
    };
    const project = (row: Record<string, unknown>) => Object.fromEntries(topLevelKeys(q.select).filter(k => k in row).map(k => [k, row[k]]));
    const matches = (row: Record<string, unknown>) => q.filters.every(([c, v]) => row[c] === v);
    const settle = () => {
        if (q.update) {
            h.writes.push({ table, verb: 'update' });
            const hit = (h.rows[table] ?? []).filter(matches);
            for (const r of hit) Object.assign(r, q.update);
            return { data: q.returning ? hit.map(project) : null, error: null };
        }
        h.reads.push({ table, select: q.select, filters: [...q.filters], orders: q.orders.map(([c]) => c), limit: q.limit });
        const err = h.failRead[table];
        if (err) { h.failRead[table] = undefined; return { data: null, error: err }; }
        let out = (h.rows[table] ?? []).filter(matches);
        if (q.orders.length) {
            out = [...out].sort((a, b) => {
                for (const [c, asc] of q.orders) {
                    const x = a[c] as string | number; const y = b[c] as string | number;
                    if (x === y) continue;
                    return (x < y ? -1 : 1) * (asc ? 1 : -1);
                }
                return 0;
            });
        }
        if (q.limit !== null) out = out.slice(0, q.limit);
        return { data: out.map(project), error: null };
    };
    const b: Record<string, unknown> = {
        select: (cols: string) => { if (q.update) q.returning = true; q.select = cols; return b; },
        update: (payload: Record<string, unknown>) => { q.update = payload; return b; },
        insert: () => { h.writes.push({ table, verb: 'insert' }); return b; },
        upsert: () => { h.writes.push({ table, verb: 'upsert' }); return b; },
        delete: () => { h.writes.push({ table, verb: 'delete' }); return b; },
        eq: (c: string, v: unknown) => { q.filters.push([c, v]); return b; },
        order: (c: string, opts?: { ascending?: boolean }) => { q.orders.push([c, opts?.ascending !== false]); return b; },
        limit: (n: number) => { q.limit = n; return b; },
        maybeSingle: async () => { const s = settle(); return { data: Array.isArray(s.data) ? (s.data[0] ?? null) : null, error: s.error }; },
        then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(settle()).then(onF, onR),
    };
    return b;
}

vi.mock('../lib/log', () => {
    const mk = (): Record<string, unknown> => ({
        debug: () => undefined,
        info: () => undefined,
        warn: (msg: string, fields?: Record<string, unknown>) => { h.warns.push({ msg, fields }); },
        error: () => undefined,
        child: () => mk(),
    });
    return { log: mk(), refreshLogLevel: () => undefined };
});
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => makeBuilder(t) },
        // The system Client ROLE ID boundary — its own logic is pinned in clientRoleLock tests.
        isClientCallerFailClosed: async (_o: string, u: { roleId?: number | null } | null) => {
            if (h.isClientCallerThrows) throw new Error('roles read failed');
            return !u || u.roleId === h.clientRoleId;
        },
        // getOrgFeatures' contract: the blob, or null when it could not be read.
        getOrgFeatures: async () => { h.featureReads++; return h.featuresFail ? null : h.features; },
        // These fold "could not read" into "off" — a reader that used them could not withhold.
        isModuleOn: async () => { h.foldingCalls.push('isModuleOn'); return true; },
        isGovernmentEnabled: async () => { h.foldingCalls.push('isGovernmentEnabled'); return true; },
    };
});
vi.mock('../lib/db/system', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/system')>();
    return {
        ...actual,
        // The uncached every-row settings read: never on the briefing's path.
        getAllSettings: async () => { h.foldingCalls.push('getAllSettings'); return { brandingConfig: { name: 'ORG' } }; },
    };
});

const { getReleaseBriefing, RELEASE_NOTICE_SELECT, RELEASE_BRIEFING_CACHE_TTL_MS } = await import('../lib/db/releaseNotices');
const { RELEASE_KEY } = await import('../lib/version');
const { RELEASE_NOTICES_READ_LIMIT, DUTY_MEMBER_PERMISSION, DUTY_MODE_SETTER_PERMISSION } = await import('../lib/releaseNotices');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const SELF = 8;
const MEMBER_ROLE = 2;
const CLIENT_ROLE = 1;
const JOINED = '2026-09-01T00:00:00.000000+00:00';
const WRITTEN = '2026-09-23T10:00:00.123456+00:00';

const viewer = (permissions: string[] = [], roleId = MEMBER_ROLE) => ({ id: SELF, roleId, permissions });

let seq = 0;
const notice = (over: Record<string, unknown> = {}) => ({
    id: `n-${++seq}`,
    organization_id: ORG,
    version: RELEASE_KEY,
    module: 'fleet',
    key: `k${seq}`,
    priority: 50,
    audience_permission: null,
    title: 'A title',
    body: 'A body with 3 counted things.',
    link: null,
    link_label: null,
    action_source: null,
    action_id: null,
    created_at: WRITTEN,
    ...over,
});

const selfRow = (over: Record<string, unknown> = {}) => ({
    id: SELF, organization_id: ORG, release_seen_version: null, created_at: JOINED, name: 'Member Eight', ...over,
});

/** The org's stored brandingConfig (undefined = no settings row at all). */
const setBranding = (value: Record<string, unknown> | undefined, org = ORG) => {
    h.rows.settings = (h.rows.settings ?? []).filter(r => !(r.organization_id === org && r.key === 'brandingConfig'));
    if (value !== undefined) h.rows.settings.push({ organization_id: org, key: 'brandingConfig', value });
};
const setGovernment = (value: Record<string, unknown> | undefined, org = ORG) => {
    h.rows.settings = (h.rows.settings ?? []).filter(r => !(r.organization_id === org && r.key === 'governmentsConfig'));
    if (value !== undefined) h.rows.settings.push({ organization_id: org, key: 'governmentsConfig', value });
};

const noticeReads = () => h.reads.filter(r => r.table === 'release_notices');
const userReads = () => h.reads.filter(r => r.table === 'users');
const settingsReads = (key?: string) => h.reads.filter(r => r.table === 'settings' && (key === undefined || r.filters.some(([c, v]) => c === 'key' && v === key)));
const withheldWarns = () => h.warns.filter(w => /withheld/.test(w.msg));
const EMPTY = () => ({ version: RELEASE_KEY, seen: false, notices: [] });

beforeEach(() => {
    seq = 0;
    cache.clear();
    h.rows = { users: [selfRow()], release_notices: [], settings: [] };
    h.reads = [];
    h.writes = [];
    h.failRead = {};
    h.clientRoleId = CLIENT_ROLE;
    h.isClientCallerThrows = false;
    h.features = {};
    h.featuresFail = false;
    h.featureReads = 0;
    h.foldingCalls = [];
    h.warns = [];
});
afterEach(() => { vi.restoreAllMocks(); });

describe('the audience — one permission string or NULL, on the server', () => {
    it('a NULL audience reaches every member', async () => {
        h.rows.release_notices = [notice({ audience_permission: null })];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.id)).toEqual(['n-1']);
    });

    it('a held permission is shown; a permission not held is dropped', async () => {
        h.rows.release_notices = [
            notice({ audience_permission: 'user:toggle_duty' }),
            notice({ audience_permission: 'admin:config:branding' }),
        ];
        const b = await getReleaseBriefing(ORG, viewer(['user:toggle_duty']));
        expect(b.notices.map(n => n.id)).toEqual(['n-1']);
    });

    it('an IMPLIED permission is shown — the implication ladder, never a bare includes', async () => {
        h.rows.release_notices = [
            notice({ audience_permission: 'academy:view' }),
            notice({ audience_permission: 'intel:view' }),
            notice({ audience_permission: 'hr:recruiter' }),
        ];
        const b = await getReleaseBriefing(ORG, viewer(['academy:manage', 'intel:view:clearance']));
        expect(b.notices.map(n => n.id)).toEqual(['n-1', 'n-2']);
    });

    it('the ladder does not climb: the baseline does not satisfy the rung above it', async () => {
        h.rows.release_notices = [notice({ audience_permission: 'academy:manage' })];
        const b = await getReleaseBriefing(ORG, viewer(['academy:view']));
        expect(b.notices).toEqual([]);
    });
});

describe('Clients read nothing', () => {
    it('a Client (the system Client ROLE ID) gets the empty briefing and NO table is read', async () => {
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer(['user:toggle_duty'], CLIENT_ROLE));
        expect(b).toEqual(EMPTY());
        expect(h.reads).toEqual([]);
    });

    it('an unreadable Client verdict is the empty briefing, never a throw and never the rows', async () => {
        h.isClientCallerThrows = true;
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b).toEqual(EMPTY());
        expect(noticeReads()).toEqual([]);
    });

    it('a viewer with no numeric id reads nothing', async () => {
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, { id: undefined as unknown as number, permissions: [] });
        expect(b.notices).toEqual([]);
        expect(h.reads).toEqual([]);
    });
});

describe('the tag registry decides reach', () => {
    it('a notice tagged with a switched-OFF module is dropped; ON is shown', async () => {
        h.rows.release_notices = [notice({ module: 'fleet' }), notice({ module: 'finances' })];
        h.features = { fleet: { enabled: false }, finances: { enabled: true } };
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.module)).toEqual(['finances']);
    });

    it('a module\'s default applies when the org never set it (fleet default-on, academy default-off)', async () => {
        h.rows.release_notices = [notice({ module: 'fleet' }), notice({ module: 'academy' })];
        h.features = {};
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.module)).toEqual(['fleet']);
    });

    it('a module whose key is camelCase is reached through its registered tag (external_tools → externalTools)', async () => {
        h.rows.release_notices = [notice({ module: 'external_tools' })];
        h.features = { externalTools: { enabled: false } };
        expect((await getReleaseBriefing(ORG, viewer([]))).notices).toEqual([]);
        cache.clear();
        h.features = { externalTools: { enabled: true } };
        expect((await getReleaseBriefing(ORG, viewer([]))).notices.map(n => n.module)).toEqual(['external_tools']);
    });

    it('an UNREGISTERED tag is dropped, with ONE warn per call naming every such tag, and no switch read', async () => {
        // (`search` is not a tag.)
        h.rows.release_notices = [
            notice({ module: 'profile' }), notice({ module: 'intelligence' }), notice({ module: 'profile' }),
            notice({ module: 'search' }), notice({ module: 'fleet' }),
        ];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.module)).toEqual(['fleet']);
        const warns = h.warns.filter(w => /unregistered tag/.test(w.msg));
        expect(warns).toHaveLength(1);
        expect(warns[0].fields?.tags).toEqual(['intelligence', 'profile', 'search']);
        expect(settingsReads()).toEqual([]);
    });

    it('no unregistered tag, no warn', async () => {
        h.rows.release_notices = [notice({ module: 'fleet' })];
        await getReleaseBriefing(ORG, viewer([]));
        expect(h.warns).toEqual([]);
    });

    it('the features blob is read once per call however many module tags need it', async () => {
        h.rows.release_notices = [notice({ module: 'fleet' }), notice({ module: 'fleet' }), notice({ module: 'wiki' })];
        await getReleaseBriefing(ORG, viewer([]));
        expect(h.featureReads).toBe(1);
    });

    it('Government reads ITS switch (settings.governmentsConfig.enabled === true; default off)', async () => {
        const run = async () => { cache.clear(); seq = 0; h.rows.release_notices = [notice({ module: 'government' })]; return (await getReleaseBriefing(ORG, viewer([]))).notices.length; };
        setGovernment({ enabled: true });
        expect(await run()).toBe(1);
        setGovernment({ enabled: false });
        expect(await run()).toBe(0);
        setGovernment({});
        expect(await run()).toBe(0);
        setGovernment(undefined);
        expect(await run()).toBe(0);
        // Its switch is not in the features blob — a `features.government` flag switches nothing on.
        h.features = { government: { enabled: true } };
        expect(await run()).toBe(0);
        expect(settingsReads('governmentsConfig').length).toBeGreaterThan(0);
    });

    it('never through the helpers that fold "could not read" into "off", nor the uncached settings read', async () => {
        h.rows.release_notices = [
            notice({ module: 'fleet' }), notice({ module: 'government' }),
            notice({ module: 'duty', audience_permission: DUTY_MEMBER_PERMISSION }),
        ];
        await getReleaseBriefing(ORG, viewer([DUTY_MEMBER_PERMISSION]));
        expect(h.foldingCalls).toEqual([]);
    });
});

describe('the duty MODE', () => {
    const member = () => notice({ module: 'duty', key: 'shift_clock', priority: 10, audience_permission: DUTY_MEMBER_PERMISSION });
    const everyone = () => notice({ module: 'duty', key: 'for_all', priority: 15, audience_permission: null });
    const setter = () => notice({ module: 'duty', key: 'mode_default', priority: 20, audience_permission: DUTY_MODE_SETTER_PERMISSION });
    const both = [DUTY_MEMBER_PERMISSION, DUTY_MODE_SETTER_PERMISSION];

    it('duty OFF: the member notice AND a NULL-audience duty notice are dropped; the setter-addressed one shows', async () => {
        h.rows.release_notices = [member(), everyone(), setter(), notice({ module: 'fleet', priority: 30 })];
        setBranding({ name: 'ORG', dutyMode: 'off' });
        const b = await getReleaseBriefing(ORG, viewer(both));
        expect(b.notices.map(n => n.id)).toEqual(['n-3', 'n-4']);
    });

    it('duty on (stored "availability", no dutyMode, or no settings row at all): every duty notice shows', async () => {
        for (const branding of [{ name: 'ORG', dutyMode: 'availability' }, { name: 'ORG' }, undefined]) {
            cache.clear();
            seq = 0;
            h.rows.release_notices = [member(), everyone(), setter()];
            setBranding(branding);
            const b = await getReleaseBriefing(ORG, viewer(both));
            expect(b.notices.map(n => n.id)).toEqual(['n-1', 'n-2', 'n-3']);
        }
    });

    it('the mode is read at most once per call, and only when a duty notice not addressed to the setter survives', async () => {
        h.rows.release_notices = [member(), member(), everyone(), setter()];
        await getReleaseBriefing(ORG, viewer(both));
        expect(settingsReads('brandingConfig')).toHaveLength(1);

        cache.clear();
        h.reads = [];
        // The setter's notice never needs the mode.
        h.rows.release_notices = [setter(), notice({ module: 'fleet' })];
        await getReleaseBriefing(ORG, viewer(both));
        // A member duty notice this viewer does not hold is dropped before the mode is asked.
        h.rows.release_notices = [member()];
        await getReleaseBriefing(ORG, viewer([DUTY_MODE_SETTER_PERMISSION]));
        expect(settingsReads('brandingConfig')).toEqual([]);
    });

    it('the mode read is the org\'s brandingConfig row, org-scoped', async () => {
        h.rows.release_notices = [member()];
        setBranding({ name: 'OTHER', dutyMode: 'off' }, OTHER_ORG);
        const b = await getReleaseBriefing(ORG, viewer(both));
        expect(b.notices).toHaveLength(1);
        expect(settingsReads('brandingConfig')[0]).toMatchObject({ select: 'value', filters: [['organization_id', ORG], ['key', 'brandingConfig']] });
    });

    it('the duty step writes exactly the tag and audiences the reader gates', async () => {
        const { DUTY_NOTICE_MODULE, releaseNoticeTagReach } = await import('../lib/releaseNotices');
        const { dutyStep, DUTY_MEMBER_AUDIENCE, DUTY_ADMIN_AUDIENCE } = await import('../lib/db/uplift/steps/duty');
        expect(dutyStep.module).toBe(DUTY_NOTICE_MODULE);
        expect(releaseNoticeTagReach(DUTY_NOTICE_MODULE)).toEqual({ kind: 'duty_mode' });
        expect(DUTY_MEMBER_AUDIENCE).toBe(DUTY_MEMBER_PERMISSION);
        // The reader's one exception keys on this string: the admins' notice must be it.
        expect(DUTY_ADMIN_AUDIENCE).toBe(DUTY_MODE_SETTER_PERMISSION);
    });
});

describe('no PARTIAL briefing — a switch that cannot be read withholds the whole briefing', () => {
    it('an unreadable features blob: empty, seen:false, one warn — even the notices it could decide are withheld', async () => {
        h.rows.release_notices = [
            notice({ module: 'duty', audience_permission: DUTY_MODE_SETTER_PERMISSION }),
            notice({ module: 'fleet' }),
        ];
        h.featuresFail = true;
        const b = await getReleaseBriefing(ORG, viewer([DUTY_MODE_SETTER_PERMISSION]));
        expect(b).toEqual(EMPTY());
        expect(withheldWarns()).toHaveLength(1);
        expect(withheldWarns()[0].fields).toMatchObject({ organizationId: ORG, moduleKey: 'fleet' });
    });

    it('withheld is not "seen": an acked viewer whose switch cannot be read gets seen:false with no notices', async () => {
        h.rows.users = [selfRow({ release_seen_version: RELEASE_KEY })];
        h.rows.release_notices = [notice({ module: 'fleet' })];
        h.featuresFail = true;
        expect(await getReleaseBriefing(ORG, viewer([]))).toEqual(EMPTY());
    });

    it('an unreadable Government switch withholds the whole briefing', async () => {
        h.rows.release_notices = [notice({ module: 'fleet' }), notice({ module: 'government' })];
        h.failRead.settings = { code: '08006', message: 'connection failure' };
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b).toEqual(EMPTY());
        expect(withheldWarns()).toHaveLength(1);
        expect(withheldWarns()[0].fields).toMatchObject({ moduleKey: 'government' });
    });

    it('an unreadable duty mode withholds the whole briefing — the setter\'s own notice included', async () => {
        h.rows.release_notices = [
            notice({ module: 'duty', audience_permission: DUTY_MEMBER_PERMISSION }),
            notice({ module: 'duty', audience_permission: DUTY_MODE_SETTER_PERMISSION }),
        ];
        h.failRead.settings = { code: '57014', message: 'canceling statement due to statement timeout' };
        const b = await getReleaseBriefing(ORG, viewer([DUTY_MEMBER_PERMISSION, DUTY_MODE_SETTER_PERMISSION]));
        expect(b).toEqual(EMPTY());
        expect(withheldWarns()).toHaveLength(1);
    });

    it('a switch no surviving notice needs is never read, so its failure withholds nothing', async () => {
        h.rows.release_notices = [
            notice({ module: 'duty', audience_permission: DUTY_MODE_SETTER_PERMISSION }),
            // Not held by this viewer — dropped before its switch is asked.
            notice({ module: 'fleet', audience_permission: 'fleet:manage' }),
        ];
        h.featuresFail = true;
        const b = await getReleaseBriefing(ORG, viewer([DUTY_MODE_SETTER_PERMISSION]));
        expect(b.notices.map(n => n.id)).toEqual(['n-1']);
        expect(h.featureReads).toBe(0);
        expect(withheldWarns()).toEqual([]);
    });
});

describe('what changed for YOU — a notice written before the viewer joined is not theirs', () => {
    it('drops a notice written before the join, keeps one written after it', async () => {
        h.rows.users = [selfRow({ created_at: '2026-09-23T12:00:00.000000+00:00' })];
        h.rows.release_notices = [
            notice({ created_at: '2026-09-23T10:00:00.000000+00:00' }),
            notice({ created_at: '2026-09-23T13:00:00.000000+00:00' }),
        ];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.id)).toEqual(['n-2']);
    });
});

describe('the link — a bad link is dropped, the notice is kept', () => {
    it('nulls a link that is not a view key or an address, with its label; keeps good ones', async () => {
        h.rows.release_notices = [
            notice({ link: 'https://evil.example/x', link_label: 'Go' }),
            notice({ link: 'admin', link_label: 'Have a look →' }),
            notice({ link: '?view=request-detail&request=SR-ABC123', link_label: 'Open it' }),
            notice({ link: 'javascript:alert(1)', link_label: null }),
        ];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => [n.link, n.linkLabel])).toEqual([
            [null, null],
            ['admin', 'Have a look →'],
            ['?view=request-detail&request=SR-ABC123', 'Open it'],
            [null, null],
        ]);
    });

    it('a label with no link does not travel alone', async () => {
        h.rows.release_notices = [notice({ link: null, link_label: 'Orphan' })];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices[0].linkLabel).toBeNull();
    });
});

describe('order, cap and scope', () => {
    it('orders by priority (lower first), then tag, then key', async () => {
        h.rows.release_notices = [
            notice({ priority: 50, module: 'fleet', key: 'b' }),
            notice({ priority: 10, module: 'fleet', key: 'z' }),
            notice({ priority: 50, module: 'alliances', key: 'a' }),
            notice({ priority: 50, module: 'fleet', key: 'a' }),
        ];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.id)).toEqual(['n-2', 'n-3', 'n-4', 'n-1']);
        expect(noticeReads()[0].orders).toEqual(['priority', 'module', 'key']);
    });

    it('owed work comes FIRST — a stable partition: each half keeps the SQL order', async () => {
        const owed = (over: Record<string, unknown>) => notice({ audience_permission: 'fleet:manage', action_source: 'fleet', action_id: `s-${seq + 1}`, ...over });
        h.rows.release_notices = [
            notice({ priority: 10, key: 'a' }),        // n-1 fyi
            owed({ priority: 50, key: 'b' }),          // n-2 owed
            notice({ priority: 20, key: 'c' }),        // n-3 fyi
            owed({ priority: 5, key: 'd' }),           // n-4 owed
            notice({ priority: 5, key: 'e' }),         // n-5 fyi
        ];
        const b = await getReleaseBriefing(ORG, viewer(['fleet:manage']));
        expect(b.notices.map(n => n.id)).toEqual(['n-4', 'n-2', 'n-5', 'n-1', 'n-3']);
        expect(b.notices.map(n => n.owed)).toEqual([true, true, false, false, false]);
    });

    it('reads at most RELEASE_NOTICES_READ_LIMIT rows and warns when the limit is reached', async () => {
        h.rows.release_notices = Array.from({ length: RELEASE_NOTICES_READ_LIMIT + 3 }, () => notice());
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(noticeReads()[0].limit).toBe(RELEASE_NOTICES_READ_LIMIT);
        expect(b.notices).toHaveLength(RELEASE_NOTICES_READ_LIMIT);
        expect(h.warns.some(w => /read limit/.test(w.msg))).toBe(true);
    });

    it('does not warn under the limit', async () => {
        h.rows.release_notices = [notice()];
        await getReleaseBriefing(ORG, viewer([]));
        expect(h.warns).toEqual([]);
    });

    it('reads only this org and this release line', async () => {
        h.rows.release_notices = [
            notice(),
            notice({ organization_id: OTHER_ORG }),
            notice({ version: '15.9' }),
        ];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.id)).toEqual(['n-1']);
        expect(noticeReads()[0].filters).toEqual([['organization_id', ORG], ['version', RELEASE_KEY]]);
    });

    it('another release line is read when asked for (Help re-reading a past release)', async () => {
        h.rows.release_notices = [notice(), notice({ version: '15.9' })];
        const b = await getReleaseBriefing(ORG, viewer([]), '15.9');
        expect(b.version).toBe('15.9');
        expect(b.notices.map(n => n.id)).toEqual(['n-2']);
    });

    it('reads the viewer row by id AND org — a same-id row in another org is not theirs', async () => {
        h.rows.users = [selfRow({ organization_id: OTHER_ORG, release_seen_version: RELEASE_KEY })];
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(userReads()[0].filters).toEqual([['id', SELF], ['organization_id', ORG]]);
        // No row in THIS org: the briefing is unavailable, not "seen".
        expect(b).toEqual(EMPTY());
    });
});

describe('boot cost — the org\'s rows and switches are memoised briefly; a failure never is', () => {
    it('two calls within the TTL read the notice table ONCE — and the per-viewer filter still runs per call', async () => {
        h.rows.release_notices = [notice({ audience_permission: 'fleet:manage' }), notice()];
        const a = await getReleaseBriefing(ORG, viewer(['fleet:manage']));
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(a.notices.map(n => n.id)).toEqual(['n-1', 'n-2']);
        expect(b.notices.map(n => n.id)).toEqual(['n-2']);
        expect(noticeReads()).toHaveLength(1);
        // The viewer's own row is NEVER memoised — an ack must show on the next call.
        expect(userReads()).toHaveLength(2);
    });

    it('the ack shows at once even while the rows are memoised', async () => {
        h.rows.release_notices = [notice()];
        expect((await getReleaseBriefing(ORG, viewer([]))).seen).toBe(false);
        h.rows.users[0].release_seen_version = RELEASE_KEY;
        expect((await getReleaseBriefing(ORG, viewer([]))).seen).toBe(true);
    });

    it('after the TTL the rows are read again', async () => {
        h.rows.release_notices = [notice()];
        const t0 = Date.now();
        const now = vi.spyOn(Date, 'now').mockReturnValue(t0);
        await getReleaseBriefing(ORG, viewer([]));
        now.mockReturnValue(t0 + RELEASE_BRIEFING_CACHE_TTL_MS - 1);
        await getReleaseBriefing(ORG, viewer([]));
        expect(noticeReads()).toHaveLength(1);
        now.mockReturnValue(t0 + RELEASE_BRIEFING_CACHE_TTL_MS + 1);
        await getReleaseBriefing(ORG, viewer([]));
        expect(noticeReads()).toHaveLength(2);
    });

    it('the TTL is short (≤ 60 s)', () => {
        expect(RELEASE_BRIEFING_CACHE_TTL_MS).toBeGreaterThan(0);
        expect(RELEASE_BRIEFING_CACHE_TTL_MS).toBeLessThanOrEqual(60_000);
    });

    it('a FAILED notice read is not memoised: the next call reads again and answers', async () => {
        h.rows.release_notices = [notice()];
        h.failRead.release_notices = { code: 'XX000', message: 'boom' };
        expect(await getReleaseBriefing(ORG, viewer([]))).toEqual(EMPTY());
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => n.id)).toEqual(['n-1']);
        expect(noticeReads()).toHaveLength(2);
    });

    it('a MISSING table is not memoised either — the rows appear the moment', async () => {
        h.rows.release_notices = [notice()];
        h.failRead.release_notices = { code: '42P01', message: 'relation "release_notices" does not exist' };
        expect((await getReleaseBriefing(ORG, viewer([]))).notices).toEqual([]);
        expect((await getReleaseBriefing(ORG, viewer([]))).notices).toHaveLength(1);
    });

    it('memoised per org and per line; a past line (?version) is never memoised', async () => {
        h.rows.users.push(selfRow({ organization_id: OTHER_ORG }));
        h.rows.release_notices = [notice(), notice({ organization_id: OTHER_ORG }), notice({ version: '15.9' })];
        await getReleaseBriefing(ORG, viewer([]));
        await getReleaseBriefing(OTHER_ORG, viewer([]));
        expect(noticeReads()).toHaveLength(2);
        await getReleaseBriefing(ORG, viewer([]), '15.9');
        await getReleaseBriefing(ORG, viewer([]), '15.9');
        expect(noticeReads()).toHaveLength(4);
    });

    it('the duty mode is memoised for the TTL; a failed mode read is not', async () => {
        h.rows.release_notices = [notice({ module: 'duty', audience_permission: DUTY_MEMBER_PERMISSION })];
        h.failRead.settings = { code: '08006', message: 'connection failure' };
        expect(await getReleaseBriefing(ORG, viewer([DUTY_MEMBER_PERMISSION]))).toEqual(EMPTY());
        expect((await getReleaseBriefing(ORG, viewer([DUTY_MEMBER_PERMISSION]))).notices).toHaveLength(1);
        expect((await getReleaseBriefing(ORG, viewer([DUTY_MEMBER_PERMISSION]))).notices).toHaveLength(1);
        expect(settingsReads('brandingConfig')).toHaveLength(2);
    });

    it('the switches are memoised PER ORG — one org\'s duty mode or Government switch never answers for another', async () => {
        h.rows.users.push(selfRow({ organization_id: OTHER_ORG }));
        const rowsFor = (org: string) => [
            notice({ organization_id: org, module: 'duty', audience_permission: DUTY_MEMBER_PERMISSION }),
            notice({ organization_id: org, module: 'government' }),
        ];
        h.rows.release_notices = [...rowsFor(ORG), ...rowsFor(OTHER_ORG)];
        setBranding({ name: 'ORG', dutyMode: 'off' }, ORG);
        setGovernment({ enabled: false }, ORG);
        setBranding({ name: 'OTHER', dutyMode: 'availability' }, OTHER_ORG);
        setGovernment({ enabled: true }, OTHER_ORG);
        expect((await getReleaseBriefing(ORG, viewer([DUTY_MEMBER_PERMISSION]))).notices).toEqual([]);
        expect((await getReleaseBriefing(OTHER_ORG, viewer([DUTY_MEMBER_PERMISSION]))).notices.map(n => n.module).sort())
            .toEqual(['duty', 'government']);
    });

    it('a memoised row set cannot be changed through one caller\'s answer', async () => {
        h.rows.release_notices = [notice()];
        const a = await getReleaseBriefing(ORG, viewer([]));
        a.notices[0].title = 'mutated';
        a.notices.length = 0;
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices.map(n => [n.id, n.title])).toEqual([['n-1', 'A title']]);
    });
});

describe('the select — exactly the const, and nothing beyond ReleaseNotice on the wire', () => {
    it('the notice read names RELEASE_NOTICE_SELECT; the self read names only the two self columns', async () => {
        h.rows.release_notices = [notice()];
        await getReleaseBriefing(ORG, viewer([]));
        expect(noticeReads()[0].select).toBe(RELEASE_NOTICE_SELECT);
        expect(topLevelKeys(RELEASE_NOTICE_SELECT)).toEqual([
            'id', 'module', 'key', 'priority', 'audience_permission', 'title', 'body', 'link', 'link_label',
            'action_source', 'action_id', 'created_at',
        ]);
        expect(userReads()[0].select).toBe('release_seen_version, created_at');
    });

    it('a notice carries exactly ReleaseNotice\'s keys — no audience, org, key or priority', async () => {
        h.rows.release_notices = [notice({ module: 'duty', audience_permission: 'user:toggle_duty', action_source: 'duty', action_id: 'mode-1' })];
        const b = await getReleaseBriefing(ORG, viewer(['user:toggle_duty']));
        expect(Object.keys(b.notices[0]).sort()).toEqual(
            ['body', 'id', 'link', 'linkLabel', 'module', 'owed', 'subject', 'title', 'writtenAt'],
        );
        expect(b.notices[0]).toMatchObject({ owed: true, subject: { source: 'duty', sourceId: 'mode-1' }, writtenAt: WRITTEN });
        expect(JSON.stringify(b)).not.toMatch(/user:toggle_duty|org-1|priority|audience/);
    });

    it('a plain notice is not owed and has no subject', async () => {
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.notices[0]).toMatchObject({ owed: false, subject: null });
    });

    it('the reader never writes', async () => {
        h.rows.release_notices = [notice(), notice({ module: 'duty', audience_permission: DUTY_MEMBER_PERMISSION })];
        await getReleaseBriefing(ORG, viewer([DUTY_MEMBER_PERMISSION]));
        expect(h.writes).toEqual([]);
    });
});

describe('seen — the viewer\'s own release_seen_version', () => {
    it('seen is true when the viewer acked THIS line, and the notices still answer (Help re-reads them)', async () => {
        h.rows.users = [selfRow({ release_seen_version: RELEASE_KEY })];
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.seen).toBe(true);
        expect(b.notices).toHaveLength(1);
    });

    it.each([[null], ['15.9'], ['16.0.0-dev']])('seen is false when the stored line is %j', async (stored) => {
        h.rows.users = [selfRow({ release_seen_version: stored })];
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b.seen).toBe(false);
        expect(b.version).toBe(RELEASE_KEY);
    });

    it('unseenOnly: a viewer who has acked costs no notice read', async () => {
        h.rows.users = [selfRow({ release_seen_version: RELEASE_KEY })];
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]), RELEASE_KEY, { unseenOnly: true });
        expect(b).toEqual({ version: RELEASE_KEY, seen: true, notices: [] });
        expect(noticeReads()).toEqual([]);
    });

    it('unseenOnly: an unseen viewer still reads the notices', async () => {
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]), RELEASE_KEY, { unseenOnly: true });
        expect(b.notices).toHaveLength(1);
    });
});

describe('degrading, never throwing, on a DB fault', () => {
    it('a self-row error is the empty briefing and the notices are not read', async () => {
        h.failRead.users = { code: '42703', message: 'column users.release_seen_version does not exist' };
        h.rows.release_notices = [notice()];
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b).toEqual(EMPTY());
        expect(noticeReads()).toEqual([]);
        expect(h.warns.some(w => w.fields?.code === '42703')).toBe(true);
    });

    it('a missing notices table (42P01) reads as no notices', async () => {
        h.failRead.release_notices = { code: '42P01', message: 'relation "release_notices" does not exist' };
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b).toEqual(EMPTY());
    });

    it('any other notices error is the unavailable briefing, not a throw', async () => {
        h.rows.users = [selfRow({ release_seen_version: RELEASE_KEY })];
        h.failRead.release_notices = { code: 'XX000', message: 'boom' };
        const b = await getReleaseBriefing(ORG, viewer([]));
        expect(b).toEqual(EMPTY());
    });
});

describe('fail closed on the org, refuse a non-line version', () => {
    it('a missing org throws before any read', async () => {
        await expect(getReleaseBriefing(undefined as unknown as string, viewer([]))).rejects.toThrow(/organizationId is required/);
        expect(h.reads).toEqual([]);
    });

    it.each([['16.0.0'], ['v16.0'], [''], ['16']])('a version that is not a release line (%j) throws before any read', async (v) => {
        await expect(getReleaseBriefing(ORG, viewer([]), v)).rejects.toThrow(/release line/);
        expect(h.reads).toEqual([]);
    });
});
