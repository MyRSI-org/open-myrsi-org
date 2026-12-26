// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// More report pictures reach their triagers (lib/db/support/frameRelation.ts, frames.ts triagerFrameRule)
// =============================================================================
//   - the LINKS an operation's order or debrief draws, each target by its own kind's gate (resolveRefs): the filing records
//     the targets the reporter's page resolved, and a triager must resolve every one of them now;
//   - a JOINT operation another org hosts, read by the guest org's triager only as an accepted ally reads it now;
//   - a WIKI PAGE: the Wiki's own rule (clearance and caveats) for the triager now, and its links and Linked from's
//     Operations each by its own gate;
//   - a HULL's record: Fleet's claim ladder for the triager now (a Private hull never beyond its owner), the loan block in
//     full only to whoever reads it so, a partner's label only to intel:manage, its operations by the operation gate.
// The REAL filing, detail, lanes and escalation over the support fake. The link gates and the Wiki's SQL rule are each held
// to their own rule elsewhere (tests/wikiLinkResolverPerKind.test.ts); here they are stood in for by who may read what, as
// are the hull row, its open loan and the operation gate (readHull's embeds; tests/fleet*.test.ts hold them). The claim
// ladder itself (projectHull, hullAccess, isHullBorrower) and the borrower's read are the real ones.

const h = vi.hoisted(() => ({
    /** viewer id -> the `kind:id` targets their gates resolve. */
    canRead: new Map<number, Set<string>>(),
    /** page id -> the viewers the Wiki's rule lets read it. */
    pageReaders: new Map<string, Set<number>>(),
    fail: { resolve: false, hull: false },
    /** hull id -> its row (readHull), and its open loan (readOpenLoan). */
    hulls: new Map<number, Record<string, unknown>>(),
    loans: new Map<number, Record<string, unknown>>(),
    /** viewer id -> the operations the fleet reads' operation gate shows them (operationRefsFor). */
    opRefs: new Map<number, Set<string>>(),
    /** Each resolve: the reader's id and clearance as the rule handed them. */
    calls: [] as Array<{ id: unknown; level: unknown; org: string; roleId?: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());
vi.mock('../lib/db/wikiLinks', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/wikiLinks')>();
    return {
        ...real,
        resolveRefs: async (org: string, viewer: { id?: number; roleId?: number | null; clearanceLevel?: { level?: number } } | null, refs: ReadonlyArray<{ kind: string; id: string }>) => {
            if (h.fail.resolve) throw new Error('the linked records read (XX000)');
            h.calls.push({ id: viewer?.id, level: viewer?.clearanceLevel?.level, org, roleId: viewer?.roleId });
            const out = new Map<string, { title: string; meta: null }>();
            const may = h.canRead.get(viewer?.id ?? -1) ?? new Set<string>();
            for (const r of refs) if (may.has(`${r.kind}:${r.id}`)) out.set(`${r.kind}:${r.id}`, { title: 'Seen', meta: null });
            return out;
        },
        wikiPageReadable: async (_org: string, viewer: { id?: number } | null, id: unknown) => typeof id === 'string' && (h.pageReaders.get(id)?.has(viewer?.id ?? -1) ?? false),
    };
});

vi.mock('../lib/db/fleetFilters', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/fleetFilters')>();
    return {
        ...real,
        readHull: async (org: string, id: number) => {
            if (h.fail.hull) throw new Error('the hull read (XX000)');
            const r = h.hulls.get(id);
            return r && r.organization_id === org ? r : null;
        },
        readOpenLoan: async (_org: string, id: number) => h.loans.get(id) ?? null,
        requireClientRoleId: async () => 9,
        operationRefsFor: async (_org: string, ids: readonly string[], viewer: { id: number }) => new Map(ids.map((id) => [id,
            h.opRefs.get(viewer.id)?.has(id) ? { visible: true as const, id, name: 'An operation' } : { visible: false as const }])),
    };
});

// The orgs an operation's page names (lib/db/support/frameOrgs.ts: the detail's read, stood in for here) and who each org is
// withheld from (orgsWithheldFrom, Intelligence's own readers; held to their rule in tests/alliance*Withheld*.test.ts).
const dd = vi.hoisted(() => ({
    named: new Map<string, string[]>(),
    withheld: new Map<number, Set<string>>(),
    asked: [] as Array<{ id: number; orgs: string[] }>,
    fail: { named: false, sight: false },
}));
vi.mock('../lib/db/support/frameOrgs', () => ({
    operationOrgsNamed: async (_org: string, _host: string, id: string) => {
        if (dd.fail.named) throw new Error('the operation read (XX000)');
        return new Set(dd.named.get(id) ?? []);
    },
}));
vi.mock('../lib/db/alliances/reads/partners', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/alliances/reads/partners')>()),
    orgsWithheldFrom: async (_org: string, viewer: { id?: number } | null, ids: readonly string[]) => {
        if (dd.fail.sight) throw new Error('the partner sight read (XX000)');
        dd.asked.push({ id: viewer?.id ?? -1, orgs: [...ids].sort() });
        const w = dd.withheld.get(viewer?.id ?? -1) ?? new Set<string>();
        return new Set(ids.map((i) => i.toLowerCase()).filter((i) => w.has(i)));
    },
}));

const { resetSupportWorld, seedUser, seedObject, world, reports, ORG, OTHER_ORG } = await import('./fixtures/supportDb');
const { readSupportReport } = await import('../lib/db/support/detail');
const { readTriageLanes } = await import('../lib/db/support/queue');
const { fileSupportReport } = await import('../lib/db/support/file');
const { FRAME_WORDS } = await import('../lib/support/frames');
const { frameRecordFor } = await import('../lib/support/screenReach');
const { FRAME_READS_MAX } = await import('../lib/db/support/frameRelation');

type Viewer = { id: number; roleId: number; permissions: string[] };

const OP = 'c0000000-0000-4000-8000-000000000001';
const OP_LINKED = 'c0000000-0000-4000-8000-000000000011';
const OP_JOINT = 'c0000000-0000-4000-8000-000000000021';
const REC = 'd0000000-0000-4000-8000-000000000001';
const PAGE = 'e0000000-0000-4000-8000-000000000001';
const PAGE_SECRET = 'e0000000-0000-4000-8000-000000000002';

const OP_PERMS = ['operations:view', 'operations:create', 'user:manage:self'];
const WIKI_PERMS = ['wiki:view', 'user:manage:self'];
const REPORTER: Viewer = { id: 14, roleId: 2, permissions: OP_PERMS };
const ALLY: Viewer = { id: 15, roleId: 2, permissions: OP_PERMS };
const W_REPORTER: Viewer = { id: 16, roleId: 2, permissions: WIKI_PERMS };
/** Resolves every target the reporter's page did. */
const T_READS: Viewer = { id: 40, roleId: 2, permissions: ['support:triage', ...OP_PERMS] };
/** Resolves the intel record, not the linked operation. */
const T_PART: Viewer = { id: 41, roleId: 2, permissions: ['support:triage', ...OP_PERMS] };
/** A guest org's triager seated on the joint operation now. */
const T_SEATED: Viewer = { id: 42, roleId: 2, permissions: ['support:triage', ...OP_PERMS] };
/** operations:manage in the GUEST org: never staff of another org's operation. */
const T_MANAGER: Viewer = { id: 43, roleId: 2, permissions: ['support:triage', ...OP_PERMS, 'operations:manage'] };
const W_ALL: Viewer = { id: 44, roleId: 2, permissions: ['support:triage', ...WIKI_PERMS] };
/** Reads the page, its record link and its member link; not the operation that links it. */
const W_NO_OP: Viewer = { id: 45, roleId: 2, permissions: ['support:triage', ...WIKI_PERMS] };
/** Reads every target, but not the page (its classification over them now). */
const W_NO_PAGE: Viewer = { id: 46, roleId: 2, permissions: ['support:triage', ...WIKI_PERMS] };
/** Reads the page, the record and the operation; not the member its body stores with no row. */
const W_NO_STORED: Viewer = { id: 47, roleId: 2, permissions: ['support:triage', ...WIKI_PERMS] };

// ── A member's hull at Loan out: its owner, an issued loan's borrower, a fleet viewer (notes), fleet staff ──
const HULL = 7;
const FLEET_PERMS = ['fleet:view', 'fleet:manage_own', 'user:manage:self'];
const H_OWNER: Viewer = { id: 17, roleId: 2, permissions: FLEET_PERMS };
const H_BORROWER: Viewer = { id: 18, roleId: 2, permissions: FLEET_PERMS };
const H_VIEWER: Viewer = { id: 19, roleId: 2, permissions: FLEET_PERMS };
const H_STAFF: Viewer = { id: 20, roleId: 2, permissions: [...FLEET_PERMS, 'fleet:manage'] };
const HT_VIEW: Viewer = { id: 60, roleId: 2, permissions: ['support:triage', ...FLEET_PERMS] };
/** Reads the hull as HT_VIEW does, but their operation gate shows none of its operations. */
const HT_NO_OPS: Viewer = { id: 61, roleId: 2, permissions: ['support:triage', ...FLEET_PERMS] };
const HT_MANAGE: Viewer = { id: 62, roleId: 2, permissions: ['support:triage', ...FLEET_PERMS, 'fleet:manage'] };
const HT_INTEL: Viewer = { id: 63, roleId: 2, permissions: ['support:triage', ...FLEET_PERMS, 'fleet:manage', 'intel:manage'] };
const hullRow = (over: Record<string, unknown> = {}) => ({
    id: HULL, organization_id: ORG, user_id: H_OWNER.id, org_owned: false, claim_level: 'loanable', archived_at: null, status: 'Active',
    owner: { id: H_OWNER.id, name: 'Owner', avatar_url: null, role_id: 2, deleted_at: null }, ship: null, custom_name: 'Lantern',
    loadout_notes: 'Two medics aboard', ...over,
});
const issuedTo = (borrower: number | null, over: Record<string, unknown> = {}) => ({ id: 1, user_ship_id: HULL, source: 'issued', borrower_user_id: borrower, borrower_org_id: null, ...over });

const op = (over: Record<string, unknown> = {}) => ({
    id: OP, organization_id: ORG, owner_id: 999, status: 'Scheduled', is_special: false, clearance_level: 0, is_joint: false,
    unit_id: null, description: 'Fuel run to the belt', situation: null, roe: null, aar_summary: null, ...over,
});
const link = (id: number, over: Record<string, unknown>) => ({ id, organization_id: ORG, nid: `n${id}`, label: null, removed: false, ...over });
const reads = (viewer: Viewer, keys: string[]) => h.canRead.set(viewer.id, new Set(keys));
/** What the reader page and the hull's record hold while on screen with no live target drawn (the weakest rung for a hull). */
const HELD_PAGE = { tie: 'reader', reads: [] };
const HELD_HULL = { tie: 'listed', reads: [] };

const envelopeOn = (view: string) => ({ screen: { view, record: null }, build: { version: '16.0.0', deploy: 'd4a91f2' }, clicks: [], console: [], struck: [] });
let n = 0;
async function file(reporter: Viewer, view: string, record: unknown, drawn?: unknown): Promise<string> {
    n += 1;
    const key = seedObject(`org/${ORG}/support/${reporter.id}-f${String(n).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
    const r = await fileSupportReport(ORG, reporter, 'bug', {
        words: `It broke, case ${n}`, envelope: envelopeOn(view), frameKey: key, frameRecord: record, ...(drawn !== undefined ? { frameDrawn: drawn } : {}),
    });
    expect(r.frameWords).toBeUndefined();
    return r.reportId;
}
const row = (id: string) => reports().find((r) => r.id === id) as Record<string, unknown>;
const relationOn = (id: string) => (row(id).frame_reach as { relation?: unknown } | null)?.relation ?? null;

/** The three places the one rule decides, each answering whether one picture is shown. */
const SURFACES: ReadonlyArray<readonly [string, (viewer: Viewer, id: string) => Promise<boolean>]> = [
    ['support_report (the picture)', async (viewer, id) => {
        const frame = (await readSupportReport(ORG, viewer, id))?.frame;
        if (frame?.state === 'shown') return true;
        expect(frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
        return false;
    }],
    ["the lanes' hasFrame", async (viewer, id) => {
        const lane = row(id).lane as 'app' | 'ours';
        const r = (await readTriageLanes(ORG, { lane, after: null }, viewer)).supportTriage[lane]?.rows.find((x) => x.id === id);
        expect(r).toBeDefined();
        return r?.hasFrame === true;
    }],
];
const detail = SURFACES[0][1];

beforeEach(() => {
    resetSupportWorld();
    n = 0;
    h.canRead.clear();
    h.pageReaders.clear();
    h.fail.resolve = false;
    h.calls.length = 0;
    h.fail.hull = false;
    h.hulls.clear();
    h.loans.clear();
    h.opRefs.clear();
    world.features = { operations: { enabled: true }, wiki: { enabled: true }, fleet: { enabled: true } };
    for (const u of [REPORTER, ALLY, W_REPORTER, T_READS, T_PART, T_SEATED, T_MANAGER, W_ALL, W_NO_OP, W_NO_PAGE, W_NO_STORED]) seedUser({ id: u.id, roleId: u.roleId });
    for (const u of [H_OWNER, H_BORROWER, H_VIEWER, H_STAFF, HT_VIEW, HT_NO_OPS, HT_MANAGE, HT_INTEL]) seedUser({ id: u.id, roleId: u.roleId });
    h.hulls.set(HULL, hullRow());
    world.tables.fleet_hull_events = [
        { id: 1, organization_id: ORG, user_ship_id: HULL, operation_id: OP_LINKED, kind: 'flown' },
        { id: 2, organization_id: ORG, user_ship_id: HULL, operation_id: OP, kind: 'flown' },
        { id: 3, organization_id: OTHER_ORG, user_ship_id: HULL, operation_id: OP_JOINT, kind: 'flown' },
    ];
    world.tables.fleet_bookings = [{ id: 'b1', organization_id: ORG, user_ship_id: HULL, holder_kind: 'operation', holder_id: OP_LINKED }];
    // Each reporter and triager's operation gate shows the linked operation; HT_NO_OPS's shows none.
    for (const u of [H_OWNER, H_BORROWER, H_VIEWER, H_STAFF, HT_VIEW, HT_MANAGE, HT_INTEL]) h.opRefs.set(u.id, new Set([OP_LINKED]));
    world.tables.operations = [
        op({ situation: 'Meet at [[record:x]]', aar_summary: 'See [[operation:y]]' }),
        op({ id: OP_LINKED }),
        op({ id: OP_JOINT, organization_id: OTHER_ORG, is_joint: true }),
    ];
    world.tables.operation_limiting_markers = [];
    world.tables.operation_award_nominations = [];
    world.tables.operation_participants = [];
    world.tables.operation_grants = [];
    world.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_JOINT, organization_id: ORG, accepted: true }];
    world.tables.units = [];
    world.tables.wiki_pages = [
        { id: PAGE, organization_id: ORG, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'wikilink', attrs: { kind: 'member', id: '77' } }] }] } },
        { id: PAGE_SECRET, organization_id: ORG, content: { type: 'doc', content: [] } },
    ];
    world.tables.wiki_page_links = [
        // The operation's order and debrief: an intel record, another operation, a member the reporter cannot resolve, a red link.
        link(1, { from_kind: 'op_order', from_id: OP, to_kind: 'record', to_id: REC }),
        link(2, { from_kind: 'debrief', from_id: OP, to_kind: 'operation', to_id: OP_LINKED }),
        link(3, { from_kind: 'op_order', from_id: OP, to_kind: 'member', to_id: '78' }),
        link(4, { from_kind: 'op_order', from_id: OP, to_kind: 'page', to_id: null, label: 'Bay 3' }),
        // Another org's row naming the same source id: never read.
        link(5, { organization_id: OTHER_ORG, from_kind: 'op_order', from_id: OP, to_kind: 'member', to_id: '79' }),
        // The page's body links the record; an operation's order links the page (Linked from's Operations).
        link(10, { from_kind: 'page', from_id: PAGE, to_kind: 'record', to_id: REC }),
        link(11, { from_kind: 'op_order', from_id: OP_LINKED, to_kind: 'page', to_id: PAGE }),
    ];
    const opTargets = [`record:${REC}`, `operation:${OP_LINKED}`];
    reads(REPORTER, opTargets);
    reads(T_READS, opTargets);
    reads(T_PART, [`record:${REC}`]);
    const wikiTargets = ['member:77', `record:${REC}`, `operation:${OP_LINKED}`];
    for (const v of [W_REPORTER, W_ALL, W_NO_PAGE]) reads(v, wikiTargets);
    reads(W_NO_OP, ['member:77', `record:${REC}`]);
    reads(W_NO_STORED, [`record:${REC}`, `operation:${OP_LINKED}`]);
    h.pageReaders.set(PAGE, new Set([W_REPORTER.id, W_ALL.id, W_NO_OP.id, W_NO_STORED.id]));
    h.pageReaders.set(PAGE_SECRET, new Set([W_ALL.id]));
});

describe('the links an operation draws: each target by its own kind\'s gate, for the triager now', () => {
    it('the filing records the targets the reporter\'s page resolved (rows of this org, a red link and one they cannot resolve left out)', async () => {
        const id = await file(REPORTER, 'operation-detail', OP);
        expect(relationOn(id)).toEqual({ kind: 'operation', id: OP, host: ORG, joint: false, tie: 'none', links: true, awards: false, orgs: [], partner: false, reads: [`operation:${OP_LINKED}`, `record:${REC}`] });
        expect(h.calls[0]).toMatchObject({ id: REPORTER.id, org: ORG });
    });
    it.each(SURFACES)('%s: shown to a triager who resolves every target, withheld from one who cannot resolve one', async (_name, shown) => {
        expect(await shown(T_PART, await file(REPORTER, 'operation-detail', OP))).toBe(false);
        expect(await shown(T_READS, await file(REPORTER, 'operation-detail', OP))).toBe(true);
    });
    it('the targets the page drew live are added (edited out by Send), never taken away', async () => {
        const drawn = { tie: 'none', links: true, reads: ['request:SR-ABC123'] };
        const id = await file(REPORTER, 'operation-detail', OP, drawn);
        expect(relationOn(id)).toMatchObject({ reads: [`operation:${OP_LINKED}`, `record:${REC}`, 'request:SR-ABC123'] });
        expect(await detail(T_READS, id)).toBe(false);
        reads(T_READS, [`record:${REC}`, `operation:${OP_LINKED}`, 'request:SR-ABC123']);
        expect(await detail(T_READS, id)).toBe(true);
    });
    it('links drawn with malformed targets cannot be told: no targets recorded, withheld from every triager', async () => {
        const id = await file(REPORTER, 'operation-detail', OP, { tie: 'none', links: true, reads: ['bogus'] });
        expect(relationOn(id)).toMatchObject({ links: true });
        expect(relationOn(id)).not.toHaveProperty('reads');
        expect(await detail(T_READS, id)).toBe(false);
    });
    it(`more than ${FRAME_READS_MAX} targets is not recorded whole: withheld`, async () => {
        world.tables.wiki_page_links = Array.from({ length: FRAME_READS_MAX + 1 }, (_, i) => link(100 + i, { from_kind: 'op_order', from_id: OP, to_kind: 'member', to_id: String(1000 + i) }));
        const id = await file(REPORTER, 'operation-detail', OP);
        expect(relationOn(id)).not.toHaveProperty('reads');
        expect(await detail(T_READS, id)).toBe(false);
    });
    it('an order with more link rows than one read takes is not read whole: no targets recorded, withheld', async () => {
        world.tables.wiki_page_links = Array.from({ length: 1000 }, (_, i) => link(100 + i, { from_kind: 'op_order', from_id: OP, to_kind: 'record', to_id: REC }));
        const id = await file(REPORTER, 'operation-detail', OP);
        expect(relationOn(id)).toMatchObject({ links: true });
        expect(relationOn(id)).not.toHaveProperty('reads');
        expect(await detail(T_READS, id)).toBe(false);
    });
    it('a recorded target list that does not fit its shape is no relation: withheld', async () => {
        const id = await file(REPORTER, 'operation-detail', OP);
        (relationOn(id) as Record<string, unknown>).reads = ['record:not-a-uuid'];
        expect(await detail(T_READS, id)).toBe(false);
    });
    it('a target read that fails now is "couldn\'t load"; one that fails at filing records nothing', async () => {
        const id = await file(REPORTER, 'operation-detail', OP);
        h.fail.resolve = true;
        expect((await readSupportReport(ORG, T_READS, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        const failed = await file(REPORTER, 'operation-detail', OP);
        expect(relationOn(failed)).toBeNull();
    });
});

describe("an operation of this org: never wider than the operation's own read for the triager now", () => {
    it.each(SURFACES)('%s: a member with no relation filed it; raised over the triager since (clearance, a caveat, PIN): withheld', async (_name, shown) => {
        const ops = world.tables.operations as Array<Record<string, unknown>>;
        const linked = () => ops.find((o) => o.id === OP_LINKED) as Record<string, unknown>;
        // Four pictures filed while it was open at clearance 0, each judged after one change.
        const [id, raised, caveat, pin] = [
            await file(REPORTER, 'operation-detail', OP_LINKED), await file(REPORTER, 'operation-detail', OP_LINKED),
            await file(REPORTER, 'operation-detail', OP_LINKED), await file(REPORTER, 'operation-detail', OP_LINKED),
        ];
        expect(relationOn(id)).toEqual({ kind: 'operation', id: OP_LINKED, host: ORG, joint: false, tie: 'none', links: false, awards: false, orgs: [], partner: false });
        expect(await shown(T_READS, id)).toBe(true);
        linked().clearance_level = 5;
        expect(await shown(T_READS, raised)).toBe(false);
        linked().clearance_level = 0;
        world.tables.operation_limiting_markers = [{ operation_id: OP_LINKED, marker_id: 3 }];
        expect(await shown(T_READS, caveat)).toBe(false);
        world.tables.operation_limiting_markers = [];
        linked().is_special = true;
        expect(await shown(T_READS, pin)).toBe(false);
    });
});

describe('a joint operation another org hosts: only as an accepted ally reads it now', () => {
    it('recorded with its host for an accepted ally\'s member who reads it in full; nothing for an org that is no accepted ally', async () => {
        const id = await file(ALLY, 'operation-detail', OP_JOINT);
        expect(relationOn(id)).toEqual({ kind: 'operation', id: OP_JOINT, host: OTHER_ORG, joint: true, tie: 'none', links: false, awards: false, orgs: [OTHER_ORG], partner: false });
        world.tables.operation_allied_orgs[0].accepted = false;
        expect(relationOn(await file(ALLY, 'operation-detail', OP_JOINT))).toBeNull();
    });
    it.each(SURFACES)('%s: an open joint operation is shown to a guest triager who reads it in full now', async (_name, shown) => {
        expect(await shown(T_READS, await file(ALLY, 'operation-detail', OP_JOINT))).toBe(true);
    });
    it.each(SURFACES)('%s: a seated member\'s PIN joint operation: shown to a guest triager seated now, never to one who reads the stub, operations:manage included', async (_name, shown) => {
        world.tables.operations[2] = op({ id: OP_JOINT, organization_id: OTHER_ORG, is_joint: true, is_special: true });
        world.tables.operation_participants = [{ operation_id: OP_JOINT, user_id: ALLY.id }, { operation_id: OP_JOINT, user_id: T_SEATED.id }];
        const id = await file(ALLY, 'operation-detail', OP_JOINT);
        expect(relationOn(id)).toMatchObject({ tie: 'roster', host: OTHER_ORG });
        expect(await shown(T_MANAGER, id)).toBe(false);
        expect(await shown(T_READS, await file(ALLY, 'operation-detail', OP_JOINT))).toBe(false);
        expect(await shown(T_SEATED, await file(ALLY, 'operation-detail', OP_JOINT))).toBe(true);
    });
    it('the alliance ended since, the operation no longer joint, or its clearance raised over the triager now: withheld', async () => {
        const ended = await file(ALLY, 'operation-detail', OP_JOINT);
        world.tables.operation_allied_orgs = [];
        expect(await detail(T_READS, ended)).toBe(false);
        world.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_JOINT, organization_id: ORG, accepted: true }];
        expect(await detail(T_READS, ended)).toBe(true);
        world.tables.operations[2].clearance_level = 4;
        expect(await detail(T_READS, ended)).toBe(false);
        world.tables.operations[2].clearance_level = 0;
        world.tables.operations[2].is_joint = false;
        expect(await detail(T_READS, ended)).toBe(false);
    });
    it('a guest relation with a tie no ally holds (staff, even as the page drew it), or not joint, is withheld on the record', async () => {
        const staff = await file(ALLY, 'operation-detail', OP_JOINT, { tie: 'staff' });
        expect(relationOn(staff)).toMatchObject({ tie: 'staff', host: OTHER_ORG });
        expect(await detail(T_SEATED, staff)).toBe(false);
        const id = await file(ALLY, 'operation-detail', OP_JOINT);
        (relationOn(id) as Record<string, unknown>).joint = false;
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, T_READS, id))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
    });
    it('a guest triager nominated on it is not shown an award holder\'s debrief; a failed alliance read is "couldn\'t load"', async () => {
        world.tables.operations[2].status = 'Concluded';
        const awardHolder: Viewer = { ...ALLY, permissions: [...OP_PERMS, 'admin:award:commendation'] };
        const id = await file(awardHolder, 'operation-detail', OP_JOINT);
        expect(relationOn(id)).toMatchObject({ awards: true });
        const triager: Viewer = { ...T_READS, permissions: [...T_READS.permissions, 'admin:award:commendation'] };
        expect(await detail(triager, id)).toBe(true);
        world.tables.operation_award_nominations = [{ id: 1, organization_id: OTHER_ORG, operation_id: OP_JOINT, member_id: T_READS.id }];
        expect(await detail(triager, id)).toBe(false);
        world.faults['operation_allied_orgs:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, triager, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
    });
});

describe('a hull\'s record: Fleet\'s claim ladder for the triager now, its loan block and its operations each by their own rule', () => {
    it('the browser names the open hull, and nothing on Fleet\'s lists', () => {
        expect(frameRecordFor('fleet', { fleetHull: HULL })).toBe('7');
        expect(frameRecordFor('fleet', { fleetHull: null })).toBeNull();
        expect(frameRecordFor('wiki', { fleetHull: HULL })).toBeNull();
    });
    it('the filing records the reporter\'s rung, the loan block and the operations their gate showed (this org\'s rows only)', async () => {
        expect(relationOn(await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL))).toEqual({ kind: 'hull', id: HULL, tie: 'notes', full: false, partner: false, ops: [OP_LINKED] });
        expect(relationOn(await file(H_OWNER, 'fleet', String(HULL), HELD_HULL))).toMatchObject({ tie: 'owner', full: true });
        h.loans.set(HULL, issuedTo(H_BORROWER.id));
        expect(relationOn(await file(H_BORROWER, 'fleet', String(HULL), HELD_HULL))).toMatchObject({ tie: 'borrower', full: true });
        expect(relationOn(await file(H_STAFF, 'fleet', String(HULL), HELD_HULL))).toMatchObject({ tie: 'notes', full: true });
    });
    it.each(SURFACES)('%s: a fleet viewer\'s picture: shown to a triager who reads the hull and its operations now, withheld from one whose gate shows none', async (_name, shown) => {
        expect(await shown(HT_NO_OPS, await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL))).toBe(false);
        expect(await shown(HT_VIEW, await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL))).toBe(true);
    });
    it.each(SURFACES)('%s: the owner\'s and the borrower\'s: the notes and the loan block in full, so fleet staff, never a fleet viewer', async (_name, shown) => {
        h.loans.set(HULL, issuedTo(H_BORROWER.id));
        expect(await shown(HT_VIEW, await file(H_OWNER, 'fleet', String(HULL), HELD_HULL))).toBe(false);
        expect(await shown(HT_VIEW, await file(H_BORROWER, 'fleet', String(HULL), HELD_HULL))).toBe(false);
        expect(await shown(HT_MANAGE, await file(H_BORROWER, 'fleet', String(HULL), HELD_HULL))).toBe(true);
    });
    it.each(SURFACES)('%s: a fleet staff picture drew the loan block in full: a fleet viewer who reads it On loan is not shown it', async (_name, shown) => {
        h.loans.set(HULL, issuedTo(H_BORROWER.id));
        expect(await shown(HT_VIEW, await file(H_STAFF, 'fleet', String(HULL), HELD_HULL))).toBe(false);
        expect(await shown(HT_MANAGE, await file(H_STAFF, 'fleet', String(HULL), HELD_HULL))).toBe(true);
    });
    it('a Visible hull\'s owner drew its notes: fleet staff, who read it listed, are not shown it', async () => {
        h.hulls.set(HULL, hullRow({ claim_level: 'visible' }));
        const id = await file(H_OWNER, 'fleet', String(HULL), HELD_HULL);
        expect(relationOn(id)).toMatchObject({ tie: 'owner' });
        expect(await detail(HT_MANAGE, id)).toBe(false);
        expect(await detail(HT_VIEW, await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL))).toBe(true);
    });
    it('a Private hull is never shown beyond its owner: nothing recorded, and a hull made Private since is withheld from every other triager', async () => {
        h.hulls.set(HULL, hullRow({ claim_level: 'private' }));
        const own = await file(H_OWNER, 'fleet', String(HULL), HELD_HULL);
        expect(relationOn(own)).toBeNull();
        expect(await detail(HT_INTEL, own)).toBe(false);
        // An org hull has no claim ladder: a stray private rung on it is not a Private hull.
        h.hulls.set(HULL, hullRow({ org_owned: true, claim_level: 'private' }));
        expect(relationOn(await file(H_STAFF, 'fleet', String(HULL), HELD_HULL))).toMatchObject({ tie: 'owner', full: true });
        h.hulls.set(HULL, hullRow());
        const id = await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL);
        h.hulls.set(HULL, hullRow({ claim_level: 'private' }));
        expect(await detail(HT_INTEL, id)).toBe(false);
    });
    it('a partner org\'s loan drawn in full needs intel:manage (its label follows Intelligence\'s reader)', async () => {
        h.loans.set(HULL, issuedTo(null, { borrower_org_id: OTHER_ORG, borrower_label: 'Allied Wing' }));
        const id = await file(H_STAFF, 'fleet', String(HULL), HELD_HULL);
        expect(relationOn(id)).toMatchObject({ full: true, partner: true });
        expect(await detail(HT_MANAGE, id)).toBe(false);
        expect(await detail(HT_INTEL, id)).toBe(true);
        expect(relationOn(await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL))).toMatchObject({ full: false, partner: true });
        expect(await detail(HT_VIEW, await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL))).toBe(true);
    });
    it('the page as drawn narrows: a borrower whose loan was returned before Send, a partner, the operations it named; a held page naming none records nothing', async () => {
        const id = await file(H_VIEWER, 'fleet', String(HULL), { tie: 'borrower', partner: true, reads: [`operation:${OP}`] });
        expect(relationOn(id)).toEqual({ kind: 'hull', id: HULL, tie: 'borrower', full: true, partner: true, ops: [OP, OP_LINKED].sort() });
        h.opRefs.set(HT_INTEL.id, new Set([OP_LINKED, OP]));
        expect(await detail(HT_VIEW, id)).toBe(false);
        expect(await detail(HT_INTEL, id)).toBe(true);
        expect(relationOn(await file(H_VIEWER, 'fleet', String(HULL), { tie: 'notes' }))).toBeNull();
        expect(relationOn(await file(H_VIEWER, 'fleet', String(HULL), { tie: 'listed', reads: [] }))).toMatchObject({ tie: 'notes' });
    });
    it('a hull no page held (or held with a link field open: no targets named) records nothing, withheld from every triager', async () => {
        for (const drawn of [undefined, { tie: 'owner?', reads: [] }, { tie: 'listed', links: true }]) {
            const id = await file(H_VIEWER, 'fleet', String(HULL), drawn);
            expect(relationOn(id)).toBeNull();
            expect(await detail(HT_INTEL, id)).toBe(false);
        }
    });
    it('a hull of another org or one the reporter cannot open records nothing; a report filed before stays the reporter\'s; a read that fails now is "couldn\'t load"', async () => {
        h.hulls.set(8, hullRow({ id: 8, organization_id: OTHER_ORG }));
        expect(relationOn(await file(H_VIEWER, 'fleet', '8', HELD_HULL))).toBeNull();
        h.hulls.set(9, hullRow({ id: 9, user_id: H_OWNER.id, claim_level: 'private' }));
        expect(relationOn(await file(H_VIEWER, 'fleet', '9', HELD_HULL))).toBeNull();
        const before = await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL);
        delete (row(before).frame_reach as Record<string, unknown>).relation;
        expect(await detail(HT_VIEW, before)).toBe(false);
        const id = await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL);
        h.fail.hull = true;
        expect((await readSupportReport(ORG, HT_VIEW, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        expect(relationOn(await file(H_VIEWER, 'fleet', String(HULL), HELD_HULL))).toBeNull();
    });
});

describe('a wiki page: the Wiki\'s own rule, and its links and Linked from\'s Operations each by its own gate', () => {
    it('the browser names the open page, and nothing on the Wiki\'s home or tabs', () => {
        expect(frameRecordFor('wiki', { wikiPageId: PAGE })).toBe(PAGE);
        expect(frameRecordFor('wiki', { wikiPageId: null })).toBeNull();
        expect(frameRecordFor('operation-detail', { wikiPageId: PAGE })).toBeNull();
    });
    it('the filing records the page and the targets the reporter resolved: its rows, the ids its body stores, and the operations linking it', async () => {
        const id = await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE);
        expect(relationOn(id)).toEqual({ kind: 'wiki', id: PAGE, reads: ['member:77', `operation:${OP_LINKED}`, `record:${REC}`] });
    });
    it("the reporter's targets are resolved as the reporter's own role (a Client by its role id), never as a role-less reader", async () => {
        await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE);
        const filing = h.calls.filter((c) => c.id === W_REPORTER.id);
        expect(filing.length).toBeGreaterThan(0);
        expect(filing.map((c) => c.roleId)).toEqual(filing.map(() => W_REPORTER.roleId));
    });
    it.each(SURFACES)('%s: shown to a triager who reads the page and every target now; withheld from one who cannot read the page, the operation linking it, or the body\'s stored link', async (_name, shown) => {
        expect(await shown(W_NO_PAGE, await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE))).toBe(false);
        expect(await shown(W_NO_OP, await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE))).toBe(false);
        expect(await shown(W_NO_STORED, await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE))).toBe(false);
        expect(await shown(W_ALL, await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE))).toBe(true);
    });
    it('a page the reporter cannot read, another id, the home with no page: nothing recorded, withheld', async () => {
        expect(relationOn(await file(W_REPORTER, 'wiki', PAGE_SECRET, HELD_PAGE))).toBeNull();
        expect(await detail(W_ALL, await file(W_REPORTER, 'wiki', PAGE_SECRET, HELD_PAGE))).toBe(false);
        expect(relationOn(await file(W_REPORTER, 'wiki', 'not-a-page', HELD_PAGE))).toBeNull();
        expect(await detail(W_ALL, await file(W_REPORTER, 'wiki', null))).toBe(false);
    });
    it('the page as drawn: its live targets are added; a held page that names none cannot be told and records nothing', async () => {
        const id = await file(W_REPORTER, 'wiki', PAGE, { tie: 'reader', reads: ['request:SR-ABC123'] });
        expect(relationOn(id)).toMatchObject({ reads: ['member:77', `operation:${OP_LINKED}`, `record:${REC}`, 'request:SR-ABC123'] });
        expect(await detail(W_ALL, id)).toBe(false);
        expect(relationOn(await file(W_REPORTER, 'wiki', PAGE, { tie: 'reader' }))).toBeNull();
    });
    it("the Wiki's editor or New page at the page's address holds nothing (its unsaved links no page held): nothing recorded, withheld", async () => {
        // No value (the reader is not on screen), and the reader's value with a link field open (links, no targets named).
        for (const drawn of [undefined, { tie: 'reader', links: true }]) {
            const id = await file(W_REPORTER, 'wiki', PAGE, drawn);
            expect(relationOn(id)).toBeNull();
            expect(await detail(W_ALL, id)).toBe(false);
        }
    });
    it('a report filed before stays the reporter\'s; a read that fails now is "couldn\'t load"', async () => {
        const before = await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE);
        delete (row(before).frame_reach as Record<string, unknown>).relation;
        expect(await detail(W_ALL, before)).toBe(false);
        const id = await file(W_REPORTER, 'wiki', PAGE, HELD_PAGE);
        h.fail.resolve = true;
        expect((await readSupportReport(ORG, W_ALL, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        expect(world.signed).toEqual([]);
    });
});

// ── An allied org withheld from a reader by our Intelligence (the owner leg included) is drawn as another org on an operation's
// page (a guest's label, the allied list, a logistics line) and in a partner list (Administer's invite, a hull's Lend it).
// The filing records the orgs the reporter's page drew as themselves; a triager they are withheld from is not shown the
// picture, and a partner list asks for intel:manage. ──
const THIRD = 'f0000000-0000-4000-8000-00000000000f';
/** Reads every org (intel:manage): no org is withheld from them, and a partner list is theirs. */
const T_INTEL: Viewer = { id: 49, roleId: 2, permissions: ['support:triage', ...OP_PERMS, 'intel:manage'] };

describe('The orgs an operation\'s picture drew as themselves, and a partner list', () => {
    beforeEach(() => {
        dd.named.clear();
        dd.withheld.clear();
        dd.asked.length = 0;
        dd.fail.named = false;
        dd.fail.sight = false;
        seedUser({ id: T_INTEL.id, roleId: T_INTEL.roleId });
    });

    it.each(SURFACES)('%s: a joint operation another org hosts is withheld from a guest triager the host (or a third ally its page named) is withheld from', async (_name, shown) => {
        dd.named.set(OP_JOINT, [THIRD]);
        const id = await file(ALLY, 'operation-detail', OP_JOINT);
        expect(relationOn(id)).toMatchObject({ host: OTHER_ORG, orgs: [OTHER_ORG, THIRD].sort(), partner: false });
        expect(dd.asked).toContainEqual({ id: ALLY.id, orgs: [OTHER_ORG, THIRD].sort() });
        dd.withheld.set(T_READS.id, new Set([OTHER_ORG]));
        expect(await shown(T_READS, id)).toBe(false);
        dd.withheld.set(T_READS.id, new Set([THIRD]));
        expect(await shown(T_READS, await file(ALLY, 'operation-detail', OP_JOINT))).toBe(false);
        dd.withheld.delete(T_READS.id);
        expect(await shown(T_READS, await file(ALLY, 'operation-detail', OP_JOINT))).toBe(true);
    });

    it.each(SURFACES)('%s: an operation of this org drawing an ally (invited, a guest, a logistics line) is withheld from a triager that ally is withheld from', async (_name, shown) => {
        world.tables.operation_allied_orgs.push({ id: 2, operation_id: OP_LINKED, organization_id: OTHER_ORG, accepted: false });
        dd.named.set(OP_LINKED, [THIRD]);
        const id = await file(REPORTER, 'operation-detail', OP_LINKED);
        expect(relationOn(id)).toMatchObject({ host: ORG, orgs: [OTHER_ORG, THIRD].sort() });
        dd.withheld.set(T_READS.id, new Set([OTHER_ORG]));
        expect(await shown(T_READS, id)).toBe(false);
        dd.withheld.set(T_READS.id, new Set([THIRD]));
        expect(await shown(T_READS, await file(REPORTER, 'operation-detail', OP_LINKED))).toBe(false);
        dd.withheld.delete(T_READS.id);
        expect(await shown(T_READS, await file(REPORTER, 'operation-detail', OP_LINKED))).toBe(true);
    });

    it('an org withheld from the reporter was drawn as another org on their picture too: it is not recorded, and asks nothing of the triager', async () => {
        dd.named.set(OP_LINKED, [THIRD]);
        dd.withheld.set(REPORTER.id, new Set([THIRD]));
        dd.withheld.set(T_READS.id, new Set([THIRD]));
        const id = await file(REPORTER, 'operation-detail', OP_LINKED);
        expect(relationOn(id)).toMatchObject({ orgs: [] });
        expect(await detail(T_READS, id)).toBe(true);
        // An operation naming no other org asks no one.
        dd.asked.length = 0;
        expect(await detail(T_READS, await file(REPORTER, 'operation-detail', OP))).toBe(true);
        expect(dd.asked).toEqual([]);
    });

    it('the orgs that cannot be told at filing record nothing; a filing with no orgs recorded is withheld; a failed sight read now is "couldn\'t load"', async () => {
        dd.fail.named = true;
        expect(relationOn(await file(REPORTER, 'operation-detail', OP_LINKED))).toBeNull();
        expect(relationOn(await file(ALLY, 'operation-detail', OP_JOINT))).toBeNull();
        dd.fail.named = false;
        dd.named.set(OP_LINKED, Array.from({ length: FRAME_READS_MAX + 1 }, (_, i) => `f0000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
        expect(relationOn(await file(REPORTER, 'operation-detail', OP_LINKED))).toBeNull();
        dd.named.clear();
        // Filed before the orgs were recorded: cannot be told, so withheld.
        const old = await file(REPORTER, 'operation-detail', OP_LINKED);
        expect(await detail(T_READS, old)).toBe(true);
        delete (relationOn(old) as Record<string, unknown>).orgs;
        expect(await detail(T_READS, old)).toBe(false);
        const joint = await file(ALLY, 'operation-detail', OP_JOINT);
        dd.fail.sight = true;
        expect((await readSupportReport(ORG, T_READS, joint))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
    });

    it('a partner list open on the page (Administer\'s invite) is recorded, and shown only to intel:manage, on either host\'s operation', async () => {
        const id = await file(REPORTER, 'operation-detail', OP_LINKED, { tie: 'none', partner: true });
        expect(relationOn(id)).toMatchObject({ tie: 'none', partner: true });
        expect(await detail(T_READS, id)).toBe(false);
        expect(await detail(T_INTEL, id)).toBe(true);
        const guest = await file(ALLY, 'operation-detail', OP_JOINT, { tie: 'none', partner: true });
        expect(relationOn(guest)).toMatchObject({ partner: true });
        expect(await detail(T_READS, guest)).toBe(false);
        expect(await detail(T_INTEL, guest)).toBe(true);
        // A recorded partner flag that is not a boolean does not fit: withheld.
        (relationOn(id) as Record<string, unknown>).partner = 'no';
        expect(await detail(T_INTEL, id)).toBe(false);
    });

    it('a hull\'s record with the Lend dialog naming partners (no loan open) needs intel:manage, as an open partner loan does', async () => {
        const id = await file(H_OWNER, 'fleet', String(HULL), { tie: 'owner', reads: [], partner: true });
        expect(relationOn(id)).toMatchObject({ tie: 'owner', full: true, partner: true });
        expect(await detail(HT_MANAGE, id)).toBe(false);
        expect(await detail(HT_INTEL, id)).toBe(true);
        // Without the list on hand, the owner's record is fleet:manage's as before.
        expect(await detail(HT_MANAGE, await file(H_OWNER, 'fleet', String(HULL), { tie: 'owner', reads: [] }))).toBe(true);
    });
});
