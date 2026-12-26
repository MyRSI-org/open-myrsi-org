import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type Row } from './fixtures/govClockDb';
import type { ResolveInput } from '../lib/db/notifications';

// =============================================================================
// Founding and restructuring from a template
// =============================================================================
// The preview names what a restructure would do (every holder, every vote under way, the contests it would cancel, the
// bills in passage, the orders in force from abolished offices, each linked) and hands back a baseVersion. The plan is
// built on the server from the founding list; a client never sends one. Here gov_restructure is modelled as 022 decides:
// the server's half is pinned — the plan, the base, every refusal in words, the cancelled contests' owed work closed, the
// broadcast, and no office left outside a branch.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    resolves: [] as ResolveInput[],
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
    rpcCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: vi.fn(async (_org: string, event: string, payload: unknown) => { h.broadcasts.push({ event, payload }); }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async (input: ResolveInput) => { h.resolves.push(input); return 0; }),
}));

const { previewRestructure, restructureGovernment } = await import('../lib/db/government/restructure');
const { GOVERNMENT_TEMPLATES, buildRestructurePlan, formatRestructureBase, parseRestructureBase, governmentTemplateOf } = await import('../lib/governmentTemplates');
const { RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const NOW = Date.now();
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ADMIN = { id: 7, permissions: ['gov:view', 'gov:admin'] };
const ORDER_IN_FORCE = '0f3c2a9e-1b2c-4d5e-8f90-1234567890ab';
const ORDER_EXPIRED = '1f3c2a9e-1b2c-4d5e-8f90-1234567890ab';

function govRestructure(args: Row): { data: unknown; error: { code: string; message: string } | null } {
    const t = h.db.tables;
    const refuse = (message: string) => ({ data: null, error: { code: 'P0001', message } });
    const org = args.p_org;
    const actor = args.p_actor;
    const plan = args.p_plan as { type?: string; name?: string; description?: string | null; branches?: Array<Row & { positions: Row[] }> };
    if (!plan || typeof plan.type !== 'string' || !/^[a-z_]{1,40}$/.test(plan.type) || !Array.isArray(plan.branches)) return refuse('bad_plan');
    if (!t.users.some((u) => u.id === actor && u.organization_id === org && u.deleted_at == null)) return refuse('not_a_member');
    const now = Date.now();
    const offices = t.government_positions.filter((p) => p.organization_id === org && p.archived_at == null).map((p) => Number(p.id)).sort((a, b) => a - b);
    const live = (s: Row) => s.ended_at == null && (s.term_ends_at == null || Date.parse(String(s.term_ends_at)) > now);
    const seats = t.government_position_holders.filter((s) => s.organization_id === org && offices.includes(Number(s.position_id)) && live(s))
        .map((s) => Number(s.id)).sort((a, b) => a - b);
    const base = args.p_base as { offices: number[]; seats: number[] };
    const same = (a: number[], b: number[]) => JSON.stringify([...a].sort((x, y) => x - y)) === JSON.stringify(b);
    if (!same(base.offices, offices) || !same(base.seats, seats)) return refuse('stale_preview');
    if (t.government_legislation.some((l) => l.organization_id === org && l.status === 'Voting')
        || t.government_motions.some((m) => m.organization_id === org && ['Open', 'Voting'].includes(String(m.status)))
        || t.government_elections.some((e) => e.organization_id === org && ['Voting', 'Counting', 'Counted'].includes(String(e.status)))) return refuse('restructure_busy');
    const contests = t.government_elections.filter((e) => e.organization_id === org && ['Draft', 'Candidacy'].includes(String(e.status)) && offices.includes(Number(e.position_id)));
    if (t.government_election_candidates.some((c) => c.user_id === actor && c.withdrawn_at == null && contests.some((e) => e.id === c.election_id))) return refuse('restructure_candidate');
    const nowIso = iso(now);
    let ended = 0;
    for (const s of t.government_position_holders) if (seats.includes(Number(s.id))) { s.ended_at = nowIso; s.end_reason = 'restructured'; ended++; }
    for (const e of contests) { e.status = 'Cancelled'; e.conclusion_reason = 'Government restructured'; e.ended_by = `user:${actor}`; }
    for (const p of t.government_positions) if (offices.includes(Number(p.id))) { p.archived_at = nowIso; p.archived_by_id = actor; }
    for (const b of t.government_branches) if (b.organization_id === org && b.archived_at == null) b.archived_at = nowIso;
    let id = 1000;
    const newBranches: number[] = [];
    const newOffices: number[] = [];
    for (const b of plan.branches) {
        const bid = ++id;
        t.government_branches.push({ id: bid, organization_id: org, name: b.name, branch_type: b.branch_type, archived_at: null });
        newBranches.push(bid);
        for (const p of b.positions) {
            const pid = ++id;
            t.government_positions.push({ ...p, id: pid, organization_id: org, branch_id: bid, archived_at: null, permissions_granted: [] });
            newOffices.push(pid);
        }
    }
    const cfg = t.government_configs.find((c) => c.organization_id === org);
    const adopt = args.p_adopt_tabs as string[] | null;
    if (cfg) {
        cfg.government_type = plan.type;
        if ('name' in plan) cfg.name = plan.name;
        if (adopt !== null) cfg.tabs = adopt;
    } else {
        t.government_configs.push({ id: 1, organization_id: org, government_type: plan.type, name: plan.name ?? 'Government', tabs: adopt });
    }
    return { data: { cancelledElections: contests.map((e) => e.id), endedSeats: ended, lapsedSeats: 0, archivedOffices: offices.length, branches: newBranches, offices: newOffices }, error: null };
}

function seed(over: Record<string, Row[]> = {}): void {
    h.db = makeGovDb({
        users: [
            { id: 7, organization_id: ORG, name: 'Admiral Kerr', deleted_at: null },
            { id: 101, organization_id: ORG, name: 'Ana Vos', deleted_at: null },
            { id: 102, organization_id: ORG, name: 'Bo Lund', deleted_at: null },
        ],
        government_configs: [{ id: 1, organization_id: ORG, government_type: 'pirate_code', name: 'The Crew of the Vex', tabs: null }],
        government_branches: [{ id: 50, organization_id: ORG, name: 'The Crew', branch_type: 'Executive', archived_at: null }],
        government_positions: [
            { id: 1, organization_id: ORG, name: 'Captain', branch_id: 50, archived_at: null },
            { id: 2, organization_id: ORG, name: 'Quartermaster', branch_id: 50, archived_at: null },
            { id: 3, organization_id: ORG, name: 'Old Office', branch_id: null, archived_at: iso(NOW - DAY) },
        ],
        government_position_holders: [
            { id: 11, organization_id: ORG, position_id: 1, user_id: 101, ended_at: null, term_ends_at: null },
            { id: 12, organization_id: ORG, position_id: 2, user_id: 102, ended_at: null, term_ends_at: iso(NOW + DAY) },
            { id: 13, organization_id: ORG, position_id: 2, user_id: 101, ended_at: iso(NOW - DAY), term_ends_at: null },
        ],
        government_elections: [{ id: 42, organization_id: ORG, title: 'Captaincy 2956', status: 'Candidacy', position_id: 1 }],
        government_election_candidates: [{ id: 1, organization_id: ORG, election_id: 42, user_id: 101, withdrawn_at: null }],
        government_legislation: [{ id: 8, organization_id: ORG, title: 'Shares Act', status: 'Debate' }],
        government_motions: [],
        government_orders: [
            { id: ORDER_IN_FORCE, organization_id: ORG, title: 'Shore leave', status: 'active', issuer_position_id: 1, expires_at: null },
            { id: ORDER_EXPIRED, organization_id: ORG, title: 'Old curfew', status: 'active', issuer_position_id: 1, expires_at: iso(NOW - DAY) },
        ],
        ...over,
    });
    h.db.rpc = async (fn: string, args: Row) => {
        h.rpcCalls.push({ fn, ...args });
        if (fn !== 'gov_restructure') return { data: null, error: { code: '42883', message: 'no such function' } };
        return govRestructure(args);
    };
}

beforeEach(() => {
    h.resolves = [];
    h.broadcasts = [];
    h.rpcCalls = [];
    seed();
});

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);

describe('the founding list and the plan built from it', () => {
    it('is \'s seven shapes plus Custom, the Military junta gone', () => {
        expect(GOVERNMENT_TEMPLATES.map((t) => t.id)).toEqual([
            'single_leader', 'council_elected', 'council_appointed', 'two_chamber', 'direct_democracy', 'meritocratic', 'constitutional', 'custom',
        ]);
        expect(governmentTemplateOf('military_junta')).toBeNull();
    });

    it('each shape keeps the office names of its nearest v15 template', () => {
        const names = (id: string) => governmentTemplateOf(id)!.branches.flatMap((b) => b.offices.map((o) => o.name));
        expect(names('single_leader')).toEqual(['Captain', 'Quartermaster', 'First Mate']);
        expect(names('council_elected')).toEqual(['President', 'Vice President', 'Senator', 'Chief Justice']);
        expect(names('council_appointed')).toEqual(['CEO', 'Board Director']);
        expect(names('two_chamber')).toEqual(['Prime Minister', 'Deputy Prime Minister', 'Speaker of the House', 'Representative', 'Senate President', 'Senator']);
        expect(names('meritocratic')).toEqual(['Director', 'Council Member']);
        expect(names('constitutional')).toEqual(['Monarch', 'Royal Advisor', 'Member of Parliament']);
        // Direct democracy: no legislature, and its sections leave Legislation out (motions are every member's).
        const dd = governmentTemplateOf('direct_democracy')!;
        expect(dd.branches.every((b) => b.branchType !== 'Legislative')).toBe(true);
        expect(dd.tabs).not.toContain('legislation');
    });

    it('every plan the server builds is inside 022\'s bounds, and no office is outside a branch', () => {
        for (const t of GOVERNMENT_TEMPLATES) {
            for (const founding of [true, false]) {
                const plan = buildRestructurePlan(t, { founding });
                expect(plan.type).toMatch(/^[a-z_]{1,40}$/);
                expect(plan.branches.length).toBeLessThanOrEqual(20);
                if (founding) expect(plan.name).toBe(t.name);
                else expect('name' in plan).toBe(false);
                const names = new Set<string>();
                for (const b of plan.branches) {
                    expect(b.name.trim().length).toBeGreaterThan(0);
                    expect(['Executive', 'Legislative', 'Judicial', 'Custom']).toContain(b.branch_type);
                    expect(b.positions.length).toBeLessThanOrEqual(30);
                    for (const p of b.positions) {
                        expect(['Appointed', 'Elected', 'Hereditary', 'Merit']).toContain(p.fill_method);
                        expect(String(p.max_holders)).toMatch(/^[1-9][0-9]?$|^100$/);
                        if (p.term_length_days !== null) expect(String(p.term_length_days)).toMatch(/^[1-9][0-9]{0,3}$/);
                        expect(String(p.sort_order)).toMatch(/^[0-9]{1,5}$/);
                        expect(names.has(p.name), `${t.id}: ${p.name} twice`).toBe(false);
                        names.add(p.name);
                    }
                }
                expect(JSON.stringify(plan)).not.toMatch(/permissions_granted|gov:/);
            }
        }
    });

    it('the head of each executive can issue orders (from v16 nobody issues one without the seat)', () => {
        for (const t of GOVERNMENT_TEMPLATES.filter((x) => x.id !== 'custom')) {
            expect(t.branches.some((b) => b.offices.some((o) => o.canIssueOrders)), t.id).toBe(true);
        }
    });

    it('the base round-trips, and anything this server did not write is refused', () => {
        const base = { offices: [3, 1, 2], seats: [12, 11] };
        expect(parseRestructureBase(formatRestructureBase(base))).toEqual({ offices: [1, 2, 3], seats: [11, 12] });
        expect(parseRestructureBase(formatRestructureBase({ offices: [], seats: [] }))).toEqual({ offices: [], seats: [] });
        for (const bad of [undefined, 42, '', 'v1.1,2.3', 'v2.1.2', 'v1.0.1', 'v1.1-.2', 'v1.1.2.3', `v1.${'1-'.repeat(5001)}1.`]) {
            expect(parseRestructureBase(bad), String(bad).slice(0, 20)).toBeNull();
        }
    });
});

describe('the preview (gov:admin): what a restructure would do, by name', () => {
    it('names every holder of every live office, the contests it would cancel, what refuses it, and what carries on', async () => {
        const p = await previewRestructure(ORG, ADMIN, 'two_chamber');
        expect(p.founding).toBe(false);
        expect(p.baseVersion).toBe('v1.1-2.11-12');
        expect(p.offices).toEqual([
            { id: 1, name: 'Captain', branchName: 'The Crew', link: '?view=government&page=overview&office=1', holders: [{ holderId: 11, userId: 101, name: 'Ana Vos' }] },
            { id: 2, name: 'Quartermaster', branchName: 'The Crew', link: '?view=government&page=overview&office=2', holders: [{ holderId: 12, userId: 102, name: 'Bo Lund' }] },
        ]);
        expect(p.seatsEnding).toBe(2);
        expect(p.cancels).toEqual([{ kind: 'election', id: 42, title: 'Captaincy 2956', status: 'Candidacy', link: '?view=government&page=elections&election=42' }]);
        expect(p.busy).toEqual([]);
        expect(p.inFlight).toEqual([{ kind: 'bill', id: 8, title: 'Shares Act', status: 'Debate', link: '?view=government&page=bills&bill=8' }]);
        // Orders in force from abolished offices stay in force, listed so gov:admin may revoke them; an expired one is not.
        expect(p.ordersInForce).toEqual([{ id: ORDER_IN_FORCE, title: 'Shore leave', officeName: 'Captain', link: `?view=government&page=orders&order=${ORDER_IN_FORCE}` }]);
        expect(p.standsInCancelled).toBe(false);
        expect(p.tabs).toEqual({ current: null, template: null });
    });

    it('lists the votes under way that refuse it, and says when the viewer stands in a contest it would cancel', async () => {
        h.db.tables.government_legislation[0].status = 'Voting';
        h.db.tables.government_motions.push({ id: 3, organization_id: ORG, title: 'Adjourn', status: 'Open' });
        const p = await previewRestructure(ORG, { id: 101, permissions: ['gov:admin'] }, 'two_chamber');
        expect(p.busy.map((b) => [b.kind, b.id])).toEqual([['bill', 8], ['motion', 3]]);
        expect(p.standsInCancelled).toBe(true);
    });

    it('never names a Draft: another member\'s private draft (or the viewer\'s own) is not in passage and carries on unlisted', async () => {
        h.db.tables.government_legislation.push(
            { id: 77, organization_id: ORG, title: 'Secret Draft Act', status: 'Draft', author_id: 102 },
            { id: 78, organization_id: ORG, title: 'My Own Draft', status: 'Draft', author_id: ADMIN.id },
        );
        const p = await previewRestructure(ORG, ADMIN, 'two_chamber');
        expect(p.inFlight.map((b) => b.id)).toEqual([8]);
        expect(p.busy).toEqual([]);
        expect(JSON.stringify(p)).not.toMatch(/Secret Draft Act|My Own Draft/);
    });

    it('a government not yet founded previews as founding', async () => {
        h.db.tables.government_configs = [];
        expect((await previewRestructure(ORG, ADMIN, 'direct_democracy')).founding).toBe(true);
    });

    it('another org\'s offices, seats, contests, bills and orders are never in it (nor in its base)', async () => {
        const OTHER = 'org-2';
        h.db.tables.users.push({ id: 201, organization_id: OTHER, name: 'Their Admiral', deleted_at: null });
        h.db.tables.government_branches.push({ id: 60, organization_id: OTHER, name: 'Their Crew', branch_type: 'Executive', archived_at: null });
        // Its office sorts BEFORE this org's (ids 1, 2), so a page read that lost its org filter would reach it.
        h.db.tables.government_positions.push({ id: 0, organization_id: OTHER, name: 'Their Captain', branch_id: 60, archived_at: null });
        h.db.tables.government_position_holders.push({ id: 91, organization_id: OTHER, position_id: 0, user_id: 201, ended_at: null, term_ends_at: null });
        h.db.tables.government_elections.push({ id: 92, organization_id: OTHER, title: 'Their Captaincy', status: 'Candidacy', position_id: 0 });
        h.db.tables.government_legislation.push({ id: 93, organization_id: OTHER, title: 'Their Act', status: 'Voting' });
        h.db.tables.government_orders.push({ id: '9f3c2a9e-1b2c-4d5e-8f90-1234567890ab', organization_id: OTHER, title: 'Their order', status: 'active', issuer_position_id: 0, expires_at: null });
        const p = await previewRestructure(ORG, ADMIN, 'two_chamber');
        expect(p.baseVersion).toBe('v1.1-2.11-12');
        expect(p.offices.map((o) => o.id)).toEqual([1, 2]);
        expect(p.cancels.map((c) => c.id)).toEqual([42]);
        expect(p.busy).toEqual([]);
        expect(p.ordersInForce.map((o) => o.id)).toEqual([ORDER_IN_FORCE]);
        expect(JSON.stringify(p)).not.toMatch(/Their/);
    });

    it('an unknown template is a 400 in words, before any read', async () => {
        const e = await refusal(previewRestructure(ORG, ADMIN, 'military_junta'));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'UNKNOWN_TEMPLATE', httpStatus: 400 });
        expect(h.db.calls).toEqual([]);
    });
});

describe('the restructure: one function, all or nothing, refused in words', () => {
    const apply = async (templateId = 'two_chamber', baseVersion?: string, adoptTabs?: boolean) =>
        restructureGovernment(ORG, ADMIN, { templateId, baseVersion: baseVersion ?? (await previewRestructure(ORG, ADMIN, templateId)).baseVersion, adoptTabs });

    it('ends the seats, cancels the contests and closes their owed work, abolishes the old and inserts the plan', async () => {
        const res = await apply();
        expect(res).toMatchObject({ cancelledElections: [42], endedSeats: 2, archivedOffices: 2 });
        const t = h.db.tables;
        expect(t.government_position_holders.filter((s) => s.end_reason === 'restructured').map((s) => s.id)).toEqual([11, 12]);
        expect(t.government_elections[0]).toMatchObject({ status: 'Cancelled' });
        // Every open action about the cancelled contest closes as the system's (a badge nobody could clear otherwise).
        // The contest's owed votes end as a vote ends (its whole audience signalled), then the officers' work.
        expect(h.resolves).toEqual([
            expect.objectContaining({ source: 'government', sourceId: 'election:42', scope: 'group', resolvedBy: { by: 'system', reason: 'cancelled' }, types: ['election_voting_open'], signal: 'audience' }),
            expect.objectContaining({ source: 'government', sourceId: 'election:42', scope: 'group', resolvedBy: { by: 'system', reason: 'cancelled' }, types: ['election_flag', 'election_certify'] }),
        ]);
        // No orphans: every live office sits in a live branch, the old ones are abolished, and no new office grants anything.
        const liveBranches = new Set(t.government_branches.filter((b) => b.archived_at == null).map((b) => b.id));
        const liveOffices = t.government_positions.filter((p) => p.archived_at == null);
        expect(liveOffices.map((p) => p.name)).toEqual(['Prime Minister', 'Deputy Prime Minister', 'Speaker of the House', 'Representative', 'Senate President', 'Senator']);
        for (const p of liveOffices) {
            expect(liveBranches.has(p.branch_id)).toBe(true);
            expect(p.permissions_granted).toEqual([]);
        }
        expect(t.government_positions.filter((p) => [1, 2].includes(Number(p.id))).every((p) => p.archived_at != null && p.archived_by_id === 7)).toBe(true);
        // The type changes; a restructure keeps the government's own name and sections.
        expect(t.government_configs[0]).toMatchObject({ government_type: 'two_chamber', name: 'The Crew of the Vex', tabs: null });
        expect(h.broadcasts).toEqual([{ event: 'government_update', payload: { kind: 'structure' } }]);
        // The plan came from the server: a template id in, never a client plan.
        expect(h.rpcCalls[0].p_plan).toEqual(buildRestructurePlan(governmentTemplateOf('two_chamber')!, { founding: false }));
    });

    // The plan is built HERE from the template id. A plan sent alongside it (a forged one: an office that grants
    // admin:access, another org's id) is never read, at the writer and through the handler.
    const FORGED = { type: 'pirate_code', branches: [{ name: 'Mine', branch_type: 'Executive', positions: [{ name: 'Owner', permissions_granted: ['admin:access'] }] }] };

    it('a plan sent with the template id is ignored by the writer: the function gets the server\'s plan', async () => {
        const { baseVersion } = await previewRestructure(ORG, ADMIN, 'two_chamber');
        await restructureGovernment(ORG, ADMIN, { templateId: 'two_chamber', baseVersion, plan: FORGED } as never);
        expect(h.rpcCalls[0].p_plan).toEqual(buildRestructurePlan(governmentTemplateOf('two_chamber')!, { founding: false }));
        expect(JSON.stringify(h.rpcCalls[0])).not.toMatch(/admin:access|Owner/);
    });

    it('... and through gov:apply_template: the dispatched payload\'s plan never reaches the function', async () => {
        const { governmentActions } = await import('../api/actions/government');
        const { baseVersion } = await previewRestructure(ORG, ADMIN, 'two_chamber');
        const apply = (governmentActions as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>)['gov:apply_template'];
        await apply({ templateId: 'two_chamber', baseVersion, plan: FORGED, p_plan: FORGED, organizationId: ORG, user: ADMIN, userId: 7 });
        expect(h.rpcCalls.map((c) => c.fn)).toEqual(['gov_restructure']);
        expect(h.rpcCalls[0].p_plan).toEqual(buildRestructurePlan(governmentTemplateOf('two_chamber')!, { founding: false }));
        expect(h.rpcCalls[0].p_org).toBe(ORG);
        expect(h.rpcCalls[0].p_actor).toBe(7);
    });

    it('takes the template\'s sections only when asked (and every section for a template that names none)', async () => {
        await apply('direct_democracy', undefined, true);
        expect(h.db.tables.government_configs[0].tabs).toEqual(['overview', 'elections', 'motions', 'orders', 'constitution']);
        seed();
        await apply('two_chamber', undefined, true);
        expect(h.db.tables.government_configs[0].tabs).toEqual(['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution']);
        seed();
        await apply('direct_democracy');
        expect(h.db.tables.government_configs[0].tabs).toBeNull();
    });

    it('founding takes the template\'s name and sections', async () => {
        h.db.tables.government_configs = [];
        h.db.tables.government_positions = [];
        h.db.tables.government_position_holders = [];
        h.db.tables.government_elections = [];
        h.db.tables.government_orders = [];
        await apply('direct_democracy');
        expect(h.db.tables.government_configs[0]).toMatchObject({ government_type: 'direct_democracy', name: 'The Assembly', tabs: ['overview', 'elections', 'motions', 'orders', 'constitution'] });
    });

    it('stale: a seat that changed since the preview refuses it (409 STALE_PREVIEW) and nothing moves', async () => {
        const { baseVersion } = await previewRestructure(ORG, ADMIN, 'two_chamber');
        h.db.tables.government_position_holders.push({ id: 14, organization_id: ORG, position_id: 1, user_id: 102, ended_at: null, term_ends_at: null });
        const e = await refusal(restructureGovernment(ORG, ADMIN, { templateId: 'two_chamber', baseVersion }));
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW', httpStatus: 409, message: 'The government changed since you previewed it. Preview it again.' });
        expect(h.db.tables.government_positions.filter((p) => p.archived_at == null)).toHaveLength(2);
        expect(h.resolves).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('a base this server did not write is stale, before the database is asked', async () => {
        const e = await refusal(restructureGovernment(ORG, ADMIN, { templateId: 'two_chamber', baseVersion: '{"offices":[1,2]}' }));
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW', httpStatus: 409 });
        expect(h.rpcCalls).toEqual([]);
    });

    it('busy: a vote under way refuses it (409 RESTRUCTURE_BUSY), in words that point at the preview', async () => {
        h.db.tables.government_legislation[0].status = 'Voting';
        const e = await refusal(apply());
        expect(e).toMatchObject({ clientCode: 'RESTRUCTURE_BUSY', httpStatus: 409 });
        expect(String((e as Error).message)).toMatch(/Conclude, cancel or certify/);
        expect(h.db.tables.government_position_holders.filter((s) => s.end_reason === 'restructured')).toEqual([]);
    });

    it('candidate: the actor may not cancel a contest they stand in', async () => {
        const as101 = { id: 101, permissions: ['gov:view', 'gov:admin'] };
        const { baseVersion } = await previewRestructure(ORG, as101, 'two_chamber');
        const e = await refusal(restructureGovernment(ORG, as101, { templateId: 'two_chamber', baseVersion }));
        expect(e).toMatchObject({ clientCode: 'RESTRUCTURE_CANDIDATE', httpStatus: 409 });
        expect(h.db.tables.government_elections[0].status).toBe('Candidacy');
    });

    it('every other refusal of the function is said in words, never a 500', async () => {
        for (const [message, code, status] of [['bad_plan', 'RESTRUCTURE_REFUSED', 409], ['not_a_member', 'NOT_A_MEMBER', 403], ['branch_in_use', 'STALE_PREVIEW', 409]] as const) {
            h.db.rpc = async () => ({ data: null, error: { code: 'P0001', message } });
            const e = await refusal(restructureGovernment(ORG, ADMIN, { templateId: 'two_chamber', baseVersion: 'v1.1-2.11-12' }));
            expect(e, message).toMatchObject({ clientCode: code, httpStatus: status });
        }
    });

    it('an unknown template is refused before anything is read or written', async () => {
        const e = await refusal(restructureGovernment(ORG, ADMIN, { templateId: 'pirate_code', baseVersion: 'v1.1-2.11-12' }));
        expect(e).toMatchObject({ clientCode: 'UNKNOWN_TEMPLATE', httpStatus: 400 });
        expect(h.rpcCalls).toEqual([]);
    });

    it('throws on a missing org before touching the database', async () => {
        await expect(restructureGovernment('', ADMIN, { templateId: 'two_chamber', baseVersion: 'v1..' })).rejects.toThrow(/organizationId is required/);
        await expect(previewRestructure('', ADMIN, 'two_chamber')).rejects.toThrow(/organizationId is required/);
        expect(h.db.calls).toEqual([]);
    });
});
