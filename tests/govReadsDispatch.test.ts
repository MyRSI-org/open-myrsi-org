// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Government reads' gates and wiring, end to end through the REAL read router (and the dispatcher for the
// retired order actions). The readers are spies here: tests/govReadsHonest.test.ts and its siblings prove them.
//   - every new subset sits on gov:view, behind the Government switch (isGovernmentEnabled), Client-denied by the
//     Client ROLE ID (stubbed on the tier word, as the sibling dispatch tests do), and refused before any reader runs;
//   - every query value is shape-checked first (a 400, never a silent empty);
//   - a record a reader did not find is ONE 404 in the record's words, the same bytes whatever the reason;
//   - a reader that throws is a 500, never a 200 with nothing;
//   - the lists ride the shared tail with their meta and cursor beside them;
//   - The three v15 order reads are retired (tests/retiredClientActions.test.ts); `gov_citizen&part=changed` answers the "changed for me" line alone; the
//     `government` bundle carries the floor's two head counts and no bill or motion.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    govOn: true,
    calls: [] as Array<[string, unknown[]]>,
    answer: {} as Record<string, unknown>,
    throwIn: null as string | null,
    throwErr: null as Error | null,
    ban: null as null | { id: string; reason: string; expiresAt: null; bannedAt: string },
    signedFolders: [] as unknown[],
    govConfig: null as null | Record<string, unknown>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => h.ban,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getFullOperationDetails: async () => null,
    isGovernmentEnabled: async () => h.govOn,
    isModuleOn: async () => true,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    getGovernmentState: async (...args: unknown[]) => {
        h.calls.push(['getGovernmentState', args]);
        return { governmentsConfig: { enabled: true }, governmentConfig: h.govConfig, governmentBranches: [], governmentPositions: [], governmentPositionHolders: [], governmentElections: [] };
    },
}));
vi.mock('../lib/orgMediaDocs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, signDocMediaForClient: async (_o: string, doc: unknown, folders?: unknown) => { h.signedFolders.push(folders); return { signed: doc }; } };
});
const spy = (name: string) => async (...args: unknown[]) => {
    h.calls.push([name, args]);
    if (h.throwIn === name) throw h.throwErr ?? new Error('read failed');
    return name in h.answer ? h.answer[name] : { ok: name };
};
vi.mock('../lib/db/government/reads/overview', () => ({ readGovOverview: spy('readGovOverview'), readGovernmentFloor: spy('readGovernmentFloor') }));
vi.mock('../lib/db/government/reads/office', () => ({ readOfficeRecord: spy('readOfficeRecord') }));
vi.mock('../lib/db/government/reads/citizen', () => ({ readGovCitizen: spy('readGovCitizen'), readGovChangedForMe: spy('readGovChangedForMe') }));
vi.mock('../lib/db/government/reads/seats', () => ({ readMemberSeats: spy('readMemberSeats') }));
vi.mock('../lib/db/government/reads/projection', () => ({ readElectionProjection: spy('readElectionProjection') }));
vi.mock('../lib/db/government/reads/records', () => ({
    readElectionRecord: spy('readElectionRecord'), readBillRecord: spy('readBillRecord'), readMotionRecord: spy('readMotionRecord'),
}));
vi.mock('../lib/db/government/reads/lists', () => ({
    readElectionsPage: spy('readElectionsPage'), readBillsPage: spy('readBillsPage'),
    readStatutesPage: spy('readStatutesPage'), readMotionsPage: spy('readMotionsPage'),
    // Each list's first-page counts (tests/govReadingCounts.test.ts proves them).
    readElectionCounts: spy('readElectionCounts'), readBillCounts: spy('readBillCounts'),
    readStatuteCounts: spy('readStatuteCounts'), readMotionCounts: spy('readMotionCounts'),
}));
vi.mock('../lib/db/government/reads/orders', () => ({
    readOrdersPage: spy('readOrdersPage'), readOrderRecord: spy('readOrderRecord'), readOrderCounts: spy('readOrderCounts'),
}));
// Justice's readers (tests/justiceClosedHearingRead, justiceDrawPrivacy, justiceJudgmentReaders and justiceReadsHonest prove them).
vi.mock('../lib/db/government/reads/justice/lists', () => ({ readCasesPage: spy('readCasesPage'), readJudgmentsPage: spy('readJudgmentsPage') }));
vi.mock('../lib/db/government/reads/justice/caseRecord', () => ({ readCaseRecord: spy('readCaseRecord') }));
vi.mock('../lib/db/government/reads/justice/mine', () => ({ readMyCases: spy('readMyCases') }));
vi.mock('../lib/db/government/reads/justice/judgmentRecord', () => ({ readJudgmentRecord: spy('readJudgmentRecord') }));
vi.mock('../lib/db/government/reads/justice/setup', () => ({ readJusticeSetup: spy('readJusticeSetup') }));
vi.mock('../lib/db/government/reads/justice/viewer', () => ({ readGovernmentJustice: spy('readGovernmentJustice') }));

const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS, GATED_BUNDLE_SLICES } = await import('../api/query');
const services = (await import('../api/services')).default;
const { perUserActionLimiter, CLIENT_DENIED_NAMESPACES } = await import('../api/services');
const { GOV_GONE_WORDS, GOV_PROJECTION_RATE_LIMITED } = await import('../lib/governmentReads');
const { JUSTICE_GONE_WORDS, encodeJusticeCursor } = await import('../lib/justiceReads');
const { govProjectionLimiter, GOV_PROJECTIONS_PER_MINUTE } = await import('../lib/authRateLimit');
const { securityAudit } = await import('../lib/audit');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const MEMBER_PERMS = ['gov:view', 'gov:participate'];
const member = (permissions: string[] = MEMBER_PERMS) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = () => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions: ['gov:view', 'gov:participate', 'gov:electoral_officer', 'gov:manage', 'gov:admin'], tokensValidFrom: null });

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(q: Record<string, unknown>) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

/** Every new read, with a request that is well-formed for it. */
const GOOD: Record<string, Record<string, string>> = {
    gov_overview: {},
    gov_citizen: {},
    gov_member_seats: { id: '3' },
    gov_office: { id: '10' },
    gov_election: { id: '2' },
    gov_bill: { id: '2' },
    gov_motion: { id: '1' },
    gov_order: { id: 'aaaaaaaa-0000-4000-8000-000000000001' },
    gov_election_projection: { id: '2' },
    gov_elections: { limit: '50', status: 'Voting,Counted' },
    gov_bills: { before: '40', status: 'Draft' },
    gov_statutes: { q: 'tax' },
    gov_motions: {},
    gov_orders: { scope: 'mine' },
};
const SUBSETS = Object.keys(GOOD);

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member();
    h.govOn = true;
    h.ban = null;
    h.calls = [];
    h.answer = { readBillRecord: { bill: { body: null } }, readMotionRecord: { motion: { description: null } } };
    h.signedFolders = [];
    h.govConfig = null;
    h.throwIn = null;
    h.throwErr = null;
    perUserActionLimiter._reset();
    govProjectionLimiter._reset();
    vi.mocked(securityAudit).mockClear();
});

describe('the maps', () => {
    it('every new read: gov:view, the Government switch, and denied to Clients', () => {
        expect(SUBSETS).toHaveLength(14);
        for (const s of SUBSETS) {
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toBe('gov:view');
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBe('government');
            expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
        }
        expect(CLIENT_DENIED_NAMESPACES).toContain('gov:');
    });

    it('each list\'s meta and cursor are gated with the list on gov:view', () => {
        const slice = GATED_BUNDLE_SLICES.find((g) => g.keys.includes('govElections'));
        expect(slice?.perms).toEqual(['gov:view']);
        for (const k of ['govElections', 'govElectionsMeta', 'govElectionsNext', 'govBills', 'govBillsMeta', 'govStatutes', 'govStatutesNext', 'govMotions', 'govMotionsMeta', 'govOrders', 'govOrdersMeta', 'govOrdersNext']) {
            expect(slice?.keys, k).toContain(k);
        }
    });
});

describe('the gates, before any reader runs', () => {
    it('a Client whose role drifted into every government permission is refused every read', async () => {
        h.user = client();
        for (const s of SUBSETS) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(403);
            expect(res.body.message, s).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
    });

    it('a member without gov:view is refused', async () => {
        h.user = member(['gov:participate']);
        for (const s of SUBSETS) expect((await read({ subset: s, ...GOOD[s] })).statusCode, s).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('Government switched off is refused, whatever the member holds', async () => {
        h.govOn = false;
        h.user = member([...MEMBER_PERMS, 'gov:admin', 'gov:electoral_officer']);
        for (const s of SUBSETS) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(403);
            expect(res.body.message, s).toBe('This module is not enabled for this organization.');
        }
        expect(h.calls).toEqual([]);
    });

    it('a gov:view member reaches each read, as themselves, in their org', async () => {
        for (const s of SUBSETS) {
            h.calls = [];
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(200);
            // A list's first page also reads its counts, in the same org, as the same viewer.
            const reads = h.calls.filter(([n]) => !n.endsWith('Counts'));
            for (const [n, a] of h.calls.filter(([c]) => c.endsWith('Counts'))) expect(a[0], n).toBe(ORG);
            expect(reads, s).toHaveLength(1);
            const [, args] = reads[0];
            expect(args[0], s).toBe(ORG);
            // The Overview reads as the viewer too (which counts they stand in); a member's seats are read by that member's id. The
            // Overview and an office carry the viewer's ROLE id too (the delegation rule's hand-seating answer).
            if (s === 'gov_member_seats') expect(args[1], s).toBe(3);
            else if (s === 'gov_overview' || s === 'gov_office') expect(args[1], s).toEqual({ id: 6, roleId: null, permissions: MEMBER_PERMS });
            else expect(args[1], s).toEqual({ id: 6, permissions: MEMBER_PERMS });
        }
    });
});

describe('every query value is checked first', () => {
    const BAD: Array<[string, Record<string, unknown>]> = [
        ['gov_member_seats', {}], ['gov_member_seats', { id: 'x' }], ['gov_member_seats', { id: ['1', '2'] }],
        ['gov_office', {}], ['gov_office', { id: '0' }], ['gov_office', { id: '1.5' }], ['gov_office', { id: ['1', '2'] }],
        ['gov_election', { id: 'abc' }], ['gov_bill', { id: '-1' }], ['gov_motion', { id: '' }],
        ['gov_election_projection', { id: '1e3' }],
        ['gov_order', { id: '12' }], ['gov_order', { id: 'aaaaaaaa-0000-4000-8000-00000000000' }],
        ['gov_elections', { limit: '30' }], ['gov_elections', { limit: '1000' }], ['gov_elections', { before: '0' }],
        ['gov_elections', { limit: ['25', '100'] }], ['gov_orders', { limit: ['25', '100'] }],
        ['gov_elections', { status: 'Voting,Voting' }], ['gov_elections', { status: 'Pending' }],
        ['gov_bills', { status: 'Passed' }], ['gov_statutes', { status: 'Voting' }], ['gov_motions', { before: 'x' }],
        ['gov_statutes', { q: 'x'.repeat(81) }], ['gov_statutes', { q: 'tab\there' }], ['gov_statutes', { q: ['a', 'b'] }],
        ['gov_elections', { office: '0' }], ['gov_elections', { office: ['1', '2'] }], ['gov_elections', { q: 'tab	here' }],
        ['gov_orders', { scope: 'everything' }], ['gov_orders', { scope: ['mine', 'all'] }],
        ['gov_orders', { before: '2026-10-07T00:00:00Z' }], ['gov_orders', { before: '2026-10-07T00:00:00Z),or(id.gt.0', beforeId: 'aaaaaaaa-0000-4000-8000-000000000001' }],
        ['gov_orders', { before: '2026-10-07T00:00:00Z', beforeId: 'not-a-uuid' }],
    ];
    it.each(BAD)('%s %j is a 400 and reads nothing', async (subset, q) => {
        const res = await read({ subset, ...q });
        expect(res.statusCode).toBe(400);
        expect(h.calls).toEqual([]);
    });
});

describe('answers', () => {
    it('a record a reader did not find is ONE 404 in its words', async () => {
        h.answer = { readOfficeRecord: null, readElectionRecord: null, readBillRecord: null, readMotionRecord: null, readOrderRecord: null, readElectionProjection: null, readMemberSeats: null };
        const expected: Record<string, string> = {
            gov_member_seats: 'That member is not here.',
            gov_office: GOV_GONE_WORDS.office, gov_election: GOV_GONE_WORDS.election, gov_bill: GOV_GONE_WORDS.bill,
            gov_motion: GOV_GONE_WORDS.motion, gov_order: GOV_GONE_WORDS.order, gov_election_projection: GOV_GONE_WORDS.election,
        };
        for (const [s, words] of Object.entries(expected)) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(404);
            expect(res.body, s).toEqual({ message: words });
        }
        // A projection refused and an election missing are the same bytes.
        const refused = await read({ subset: 'gov_election_projection', id: '2' });
        const missing = await read({ subset: 'gov_election', id: '99999' });
        expect(JSON.stringify(refused.body)).toBe(JSON.stringify(missing.body));
    });

    it('a reader that throws is a 500, never a 200 with nothing', async () => {
        for (const [s, fn] of [['gov_overview', 'readGovOverview'], ['gov_elections', 'readElectionsPage'], ['gov_orders', 'readOrdersPage'], ['gov_bill', 'readBillRecord']] as const) {
            h.throwIn = fn;
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(500);
            expect(res.body, s).toEqual({ message: 'Database Error' });
        }
    });

    it('The elections list takes a title search and one office, parsed; a bad one is a 400 that reads nothing', async () => {
        h.answer = { readElectionsPage: { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null } };
        await read({ subset: 'gov_elections', q: 'treasurer', office: '20' });
        expect(h.calls[0][1][2]).toEqual({ limit: 25, before: null, statuses: null, search: 'treasurer', officeId: 20 });
        h.calls.length = 0;
        for (const bad of [{ office: '0' }, { office: 'x' }, { office: '-3' }, { q: 'x'.repeat(81) }]) {
            const r = await read({ subset: 'gov_elections', ...bad });
            expect(r.statusCode, JSON.stringify(bad)).toBe(400);
        }
        expect(h.calls).toHaveLength(0);
    });

    it('a list rides with its meta and cursor, and the values reach the reader parsed', async () => {
        const meta = { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null };
        // The page readers' calls (a first page also reads its counts, asserted at the end).
        const pages = () => h.calls.filter(([n]) => !n.endsWith('Counts'));
        h.answer = { readElectionsPage: { rows: [{ id: 2 }], meta, next: 2 } };
        const res = await read({ subset: 'gov_elections', limit: '50', before: '9', status: 'Voting,Counted' });
        expect(res.body).toEqual({ govElections: [{ id: 2 }], govElectionsMeta: meta, govElectionsNext: 2 });
        expect(pages()[0][1][2]).toEqual({ limit: 50, before: 9, statuses: ['Voting', 'Counted'], search: null, officeId: null });

        h.answer = { readOrdersPage: { rows: [], meta: { ...meta, returned: 0 }, next: null } };
        await read({ subset: 'gov_orders', before: '2026-10-07T00:00:00.123456+00:00', beforeId: 'AAAAAAAA-0000-4000-8000-000000000001' });
        expect(pages()[1][1][2]).toEqual({ scope: 'in_force', limit: 25, cursor: { before: '2026-10-07T00:00:00.123456+00:00', beforeId: 'aaaaaaaa-0000-4000-8000-000000000001' }, search: null });

        await read({ subset: 'gov_statutes', q: '  tax act  ' });
        expect(pages()[2][1][2]).toEqual({ limit: 25, before: null, statuses: null, search: 'tax act' });

        // bills, motions and orders take the same search, shape-checked; a bad one is a 400 that reads nothing.
        await read({ subset: 'gov_bills', q: ' salvage ' });
        expect(pages()[3][1][2]).toEqual({ limit: 25, before: null, statuses: null, search: 'salvage' });
        await read({ subset: 'gov_motions', q: 'reclaimer' });
        expect(pages()[4][1][2]).toEqual({ limit: 25, before: null, statuses: null, search: 'reclaimer' });
        await read({ subset: 'gov_orders', scope: 'all', q: 'curfew' });
        expect(pages()[5][1][2]).toEqual({ scope: 'all', limit: 25, cursor: null, search: 'curfew' });
        const before = h.calls.length;
        for (const s of ['gov_bills', 'gov_motions', 'gov_orders']) {
            expect((await read({ subset: s, q: 'x'.repeat(81) })).statusCode, s).toBe(400);
        }
        expect(h.calls).toHaveLength(before);
        // Only a FIRST page reads its counts, under the same search (a cursor page never does).
        const counted = h.calls.filter(([n]) => n.endsWith('Counts')).map(([n, a]) => [n, a.slice(1)]);
        expect(counted).toEqual([
            ['readStatuteCounts', ['tax act']],
            ['readBillCounts', [{ id: 6, permissions: MEMBER_PERMS }, 'salvage']],
            ['readMotionCounts', ['reclaimer']],
            ['readOrderCounts', [{ id: 6, permissions: MEMBER_PERMS }, 'curfew']],
        ]);
    });

    it('a bill\'s body and a motion\'s description are signed for the reader', async () => {
        h.answer = { readBillRecord: { bill: { body: { type: 'doc' } } }, readMotionRecord: { motion: { description: { type: 'doc' } } } };
        expect((await read({ subset: 'gov_bill', id: '2' })).body.bill.body).toEqual({ signed: { type: 'doc' } });
        expect((await read({ subset: 'gov_motion', id: '1' })).body.motion.description).toEqual({ signed: { type: 'doc' } });
    });

    // Drop the kind's folder from a read in api/query.ts and every document folder is signed there.
    it("A bill and a motion sign the legislation folder alone, the constitution the government folder alone", async () => {
        h.answer = { readBillRecord: { bill: { body: { type: 'doc' } } }, readMotionRecord: { motion: { description: { type: 'doc' } } }, readGovernmentFloor: { elections: 0, bills: 0, motions: 0 } };
        await read({ subset: 'gov_bill', id: '2' });
        await read({ subset: 'gov_motion', id: '1' });
        h.govConfig = { constitutionContent: { type: 'doc' } };
        expect((await read({ subset: 'government' })).statusCode).toBe(200);
        expect(h.signedFolders).toEqual([['legislation'], ['legislation'], ['government']]);
    });

    it('a meta or a cursor never rides without its list', async () => {
        const meta = { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null };
        h.answer = {
            readElectionsPage: { rows: undefined, meta, next: 7 }, readBillsPage: { rows: undefined, meta, next: 7 },
            readStatutesPage: { rows: undefined, meta, next: 7 }, readMotionsPage: { rows: undefined, meta, next: 7 },
            readOrdersPage: { rows: undefined, meta, next: { before: '2026-10-07T00:00:00Z', beforeId: 'x' } },
        };
        for (const s of ['gov_elections', 'gov_bills', 'gov_statutes', 'gov_motions', 'gov_orders']) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(200);
            expect(Object.keys(JSON.parse(JSON.stringify(res.body))).filter((k) => k.startsWith('gov')), s).toEqual([]);
        }
    });

    it('the projection is bounded per member: past its reads a minute, a 429 in words, read nowhere, audited once', async () => {
        for (let i = 0; i < GOV_PROJECTIONS_PER_MINUTE; i++) expect((await read({ subset: 'gov_election_projection', id: '2' })).statusCode).toBe(200);
        h.calls = [];
        const res = await read({ subset: 'gov_election_projection', id: '2' });
        expect(res.statusCode).toBe(429);
        expect(res.body).toMatchObject({ code: 'GOV_PROJECTION_RATE_LIMITED', message: GOV_PROJECTION_RATE_LIMITED });
        expect(res.headers['Retry-After']).toMatch(/^[0-9]+$/);
        expect(h.calls).toEqual([]);
        expect(vi.mocked(securityAudit).mock.calls.filter(([a]) => (a as { event: string }).event === 'ratelimit.gov_projection.exceeded')).toHaveLength(1);
        // A refusal counts like an answer (the limit says nothing about the election), and another member is not held.
        h.answer = { readElectionProjection: null };
        expect((await read({ subset: 'gov_election_projection', id: '99999' })).statusCode).toBe(429);
        h.user = { ...member([...MEMBER_PERMS, 'gov:electoral_officer']), id: 7 };
        expect((await read({ subset: 'gov_election_projection', id: '2' })).statusCode).toBe(404);
        // The other reads are not on this limit.
        h.user = member();
        expect((await read({ subset: 'gov_election', id: '2' })).statusCode).toBe(200);
    });

    it('the projection is never cached', async () => {
        const res = await read({ subset: 'gov_election_projection', id: '2' });
        expect(res.headers['Cache-Control']).toBe('no-store');
    });
});

describe('the bell\'s order line and the narrowed bundle', () => {
    it('gov_citizen&part=changed reads the "changed for me" line alone, as the caller', async () => {
        h.answer = { readGovChangedForMe: { changedForMe: { state: 'ok', data: { rows: [], meta: null } } } };
        const res = await read({ subset: 'gov_citizen', part: 'changed' });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['readGovChangedForMe', [ORG, { id: 6, permissions: MEMBER_PERMS }]]]);
        expect(res.body).toEqual({ changedForMe: { state: 'ok', data: { rows: [], meta: null } } });
    });

    it('no part is the whole strip; any other part is a 400 and nothing is read', async () => {
        expect((await read({ subset: 'gov_citizen' })).statusCode).toBe(200);
        expect(h.calls.map(([n]) => n)).toEqual(['readGovCitizen']);
        h.calls = [];
        for (const part of ['needs', 'CHANGED', '']) {
            expect((await read({ subset: 'gov_citizen', part })).statusCode).toBe(400);
        }
        expect((await read({ subset: 'gov_citizen', part: ['changed', 'changed'] })).statusCode).toBe(400);
        expect(h.calls).toEqual([]);
    });

    it('the part read keeps the strip\'s gates: a Client and a member without gov:view read nothing', async () => {
        h.user = client();
        expect((await read({ subset: 'gov_citizen', part: 'changed' })).statusCode).toBe(403);
        h.user = member(['gov:participate']);
        expect((await read({ subset: 'gov_citizen', part: 'changed' })).statusCode).toBe(403);
        h.govOn = false;
        h.user = member();
        expect([403, 404]).toContain((await read({ subset: 'gov_citizen', part: 'changed' })).statusCode);
        expect(h.calls).toEqual([]);
    });

    it('the government bundle carries the floor\'s head counts beside the structure, and no bill or motion', async () => {
        h.answer = { readGovernmentFloor: { elections: 2, bills: 3, motions: null } };
        const res = await read({ subset: 'government' });
        expect(res.statusCode).toBe(200);
        expect(res.body.governmentFloor).toEqual({ elections: 2, bills: 3, motions: null });
        expect(res.body).not.toHaveProperty('governmentLegislation');
        expect(res.body).not.toHaveProperty('governmentMotions');
        expect(h.calls.map(([n]) => n).sort()).toEqual(['getGovernmentState', 'readGovernmentFloor', 'readGovernmentJustice']);
        expect(h.calls.find(([n]) => n === 'readGovernmentFloor')?.[1]).toEqual([ORG]);
        // The viewer's Justice keys are read as the viewer, and ride beside the structure.
        expect(h.calls.find(([n]) => n === 'readGovernmentJustice')?.[1]).toEqual([ORG, { id: 6, permissions: MEMBER_PERMS }]);
        expect(res.body.governmentJustice).toEqual({ ok: 'readGovernmentJustice' });
    });

    it('every key the government bundle answers but the module switch goes only where gov:view goes (F review)', async () => {
        h.answer = { readGovernmentFloor: { elections: 0, bills: 0, motions: 0 } };
        const res = await read({ subset: 'government' });
        expect(res.statusCode).toBe(200);
        const gated = new Set(GATED_BUNDLE_SLICES.filter((g) => g.perms.includes('gov:view')).flatMap((g) => g.keys));
        const keys = Object.keys(res.body).filter((k) => k !== 'governmentsConfig');
        expect(keys.length).toBeGreaterThan(5);
        for (const k of keys) expect(gated.has(k), k).toBe(true);
        // The switch is the settings blob's, every member's: never gated here.
        expect(gated.has('governmentsConfig')).toBe(false);
    });
});

// =============================================================================
// Justice's reads through the real read router. The lists and the setup page sit on their permission; the two records are
// NOT in the permission map (their reader decides), so a member in a case without gov:view reaches the reader, and a
// Client, a stranger and a missing record get the same 404 bytes. Every Justice read is behind the Government switch and
// Client-refused by the Client ROLE ID before any reader runs.
// =============================================================================
describe('Justice', () => {
    const CASE = 'cccccccc-0000-4000-8000-000000000001';
    const JUDGMENT = 'dddddddd-0000-4000-8000-000000000001';
    const JGOOD: Record<string, Record<string, string>> = {
        gov_cases: { stage: 'hearing', kind: 'member_dispute', q: '2026-04' },
        gov_judgments: { finding: 'lapsed', limit: '50' },
        gov_justice_setup: {},
        gov_case: { id: CASE },
        gov_judgment: { id: JUDGMENT },
        gov_my_cases: {},
    };
    const JSUBSETS = Object.keys(JGOOD);
    const READER: Record<string, string> = {
        gov_cases: 'readCasesPage', gov_judgments: 'readJudgmentsPage', gov_justice_setup: 'readJusticeSetup',
        gov_case: 'readCaseRecord', gov_judgment: 'readJudgmentRecord', gov_my_cases: 'readMyCases',
    };

    // The sweep: a case or judgment record whose bench or hearing could not be read answers the court's own 503 words,
    // never the generic "Database Error"; any other failure is still the 500.
    it('a record whose bench could not be read answers 503 in words', async () => {
        const { RenderableDenial } = await import('../lib/errors');
        const { JUSTICE_UNREAD_WORDS } = await import('../lib/justice');
        for (const s of ['gov_case', 'gov_judgment'] as const) {
            h.throwIn = READER[s];
            h.throwErr = new RenderableDenial(JUSTICE_UNREAD_WORDS.hearing, { auditEvent: 'government.justice.unread', outcome: 'refused', clientCode: 'JUSTICE_UNREAD', httpStatus: 503, fields: {} });
            const res = await read({ subset: s, ...JGOOD[s] });
            expect([res.statusCode, res.body], s).toEqual([503, { message: JUSTICE_UNREAD_WORDS.hearing }]);
            h.throwErr = null;
            expect((await read({ subset: s, ...JGOOD[s] })).statusCode, s).toBe(500);
        }
    });

    describe('Your cases (gov_my_cases)', () => {
        const NO_GOV_VIEW = { id: 6, permissions: ['gov:participate'] };

        it('a member with no gov:view reaches the reader as themselves, and only a cursor passes through', async () => {
            h.user = member(['gov:participate']);
            h.answer = { readMyCases: { govMyCases: [{ id: CASE }], govMyCasesMeta: { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null }, govMyCasesNext: null } };
            const res = await read({ subset: 'gov_my_cases', limit: '100', userId: '99', viewer: '99' });
            expect(res.statusCode).toBe(200);
            expect(res.body.govMyCases).toEqual([{ id: CASE }]);
            expect(h.calls).toEqual([['readMyCases', [ORG, NO_GOV_VIEW, { after: null }]]]);
            h.calls = [];
            const after = encodeJusticeCursor({ at: '2026-10-12T12:00:00.123456+00:00', id: CASE });
            await read({ subset: 'gov_my_cases', after });
            expect(h.calls).toEqual([['readMyCases', [ORG, NO_GOV_VIEW, { after }]]]);
        });

        it('a Client whose role drifted into every government permission is refused in words, and the reader never runs', async () => {
            h.user = client();
            const res = await read({ subset: 'gov_my_cases' });
            expect(res.statusCode).toBe(403);
            expect(res.body.message).toBe('This area is not available to clients.');
            expect(h.calls).toEqual([]);
        });

        it('Government off answers as the other Justice reads do, whatever the member holds', async () => {
            h.govOn = false;
            h.user = member([...MEMBER_PERMS, 'gov:admin']);
            const own = await read({ subset: 'gov_my_cases' });
            const list = await read({ subset: 'gov_cases' });
            expect(own.statusCode).toBe(403);
            expect(own.body).toEqual(list.body);
            expect(h.calls).toEqual([]);
        });

        it('a banned member reads nothing: the ban answers before any gate', async () => {
            h.ban = { id: 'b1', reason: 'x', expiresAt: null, bannedAt: '2026-11-01T00:00:00Z' };
            h.user = member(['gov:participate']);
            const res = await read({ subset: 'gov_my_cases' });
            expect(res.statusCode).toBe(403);
            expect(res.body.code).toBe('ORG_BANNED');
            expect(h.calls).toEqual([]);
        });

        it.each([[{ after: 'not-a-cursor' }], [{ after: ['a', 'b'] }]])('%j is a 400 and reads nothing', async (q) => {
            const res = await read({ subset: 'gov_my_cases', ...q });
            expect(res.statusCode).toBe(400);
            expect(h.calls).toEqual([]);
        });

        it('the maps: no permission of its own, behind the switch, Client-refused', () => {
            expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('gov_my_cases');
            expect(SUBSET_REQUIRED_FEATURE.gov_my_cases).toBe('government');
            expect(SUBSET_DENIED_TO_CLIENTS).toContain('gov_my_cases');
        });
    });

    it('the maps: the lists on gov:view, the setup on gov:admin, the two records the reader\'s; all behind the switch and Client-refused', () => {
        expect(SUBSET_REQUIRED_PERMISSION.gov_cases).toBe('gov:view');
        expect(SUBSET_REQUIRED_PERMISSION.gov_judgments).toBe('gov:view');
        expect(SUBSET_REQUIRED_PERMISSION.gov_justice_setup).toBe('gov:admin');
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('gov_case');
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('gov_judgment');
        for (const s of JSUBSETS) {
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBe('government');
            expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
        }
        const slice = GATED_BUNDLE_SLICES.find((g) => g.keys.includes('govCases'));
        expect(slice?.perms).toEqual(['gov:view']);
        for (const k of ['govCases', 'govCasesMeta', 'govCasesNext', 'govCasesCounts', 'govJudgments', 'govJudgmentsMeta', 'govJudgmentsNext', 'govJudgmentsCounts', 'governmentJustice']) {
            expect(slice?.keys, k).toContain(k);
        }
    });

    it('a Client whose role drifted into every government permission reads nothing: the lists 403, the two records the same 404 as a missing one', async () => {
        h.user = client();
        for (const s of ['gov_cases', 'gov_judgments', 'gov_justice_setup']) {
            const res = await read({ subset: s, ...JGOOD[s] });
            expect(res.statusCode, s).toBe(403);
            expect(res.body.message, s).toBe('This area is not available to clients.');
        }
        const clientCase = await read({ subset: 'gov_case', id: CASE });
        const clientJudgment = await read({ subset: 'gov_judgment', id: JUDGMENT });
        expect(h.calls).toEqual([]);
        // A stranger (a member the reader refuses) and a missing record: the same status and bytes.
        h.user = member();
        h.answer = { readCaseRecord: null, readJudgmentRecord: null };
        const strangerCase = await read({ subset: 'gov_case', id: CASE });
        const strangerJudgment = await read({ subset: 'gov_judgment', id: JUDGMENT });
        // A member without gov:view reaches the reader too (the record is theirs to decide), and is refused the same way.
        h.user = member(['gov:participate']);
        const outsideCase = await read({ subset: 'gov_case', id: 'cccccccc-0000-4000-8000-000000000009' });
        for (const [a, b] of [[clientCase, strangerCase], [strangerCase, outsideCase], [clientJudgment, strangerJudgment]]) {
            expect(a.statusCode).toBe(404);
            expect(JSON.stringify(a.body)).toBe(JSON.stringify(b.body));
        }
        expect(clientCase.body).toEqual({ message: JUSTICE_GONE_WORDS.case });
        expect(clientJudgment.body).toEqual({ message: JUSTICE_GONE_WORDS.judgment });
    });

    it('a member without gov:view is refused the lists and the setup, and reaches the two records as themselves', async () => {
        h.user = member(['gov:participate']);
        for (const s of ['gov_cases', 'gov_judgments', 'gov_justice_setup']) expect((await read({ subset: s, ...JGOOD[s] })).statusCode, s).toBe(403);
        expect(h.calls).toEqual([]);
        expect((await read({ subset: 'gov_case', id: CASE })).statusCode).toBe(200);
        expect((await read({ subset: 'gov_judgment', id: JUDGMENT })).statusCode).toBe(200);
        expect(h.calls).toEqual([
            ['readCaseRecord', [ORG, { id: 6, permissions: ['gov:participate'] }, CASE]],
            ['readJudgmentRecord', [ORG, { id: 6, permissions: ['gov:participate'] }, JUDGMENT]],
        ]);
    });

    it('the setup page is gov:admin\'s; Government off refuses every Justice read, whatever the member holds', async () => {
        h.user = member([...MEMBER_PERMS, 'gov:admin']);
        expect((await read({ subset: 'gov_justice_setup' })).statusCode).toBe(200);
        expect(h.calls).toEqual([['readJusticeSetup', [ORG, { id: 6, permissions: [...MEMBER_PERMS, 'gov:admin'] }]]]);
        h.calls = [];
        h.govOn = false;
        for (const s of JSUBSETS) {
            const res = await read({ subset: s, ...JGOOD[s] });
            expect(res.statusCode, s).toBe(403);
            expect(res.body.message, s).toBe('This module is not enabled for this organization.');
        }
        expect(h.calls).toEqual([]);
    });

    const JBAD: Array<[string, Record<string, unknown>]> = [
        ['gov_case', {}], ['gov_case', { id: '12' }], ['gov_case', { id: [CASE, CASE] }], ['gov_judgment', { id: 'x' }],
        ['gov_cases', { limit: '30' }], ['gov_cases', { stage: 'withdrawn' }], ['gov_cases', { stage: ['hearing', 'decided'] }],
        ['gov_cases', { kind: 'brawl' }], ['gov_cases', { after: 'not-a-cursor' }], ['gov_cases', { after: ['a', 'b'] }],
        ['gov_cases', { q: 'x'.repeat(81) }], ['gov_judgments', { finding: 'guilty' }], ['gov_judgments', { finding: 'proven', kind: 'x' }],
        ['gov_judgments', { limit: ['25', '50'] }],
    ];
    it.each(JBAD)('%s %j is a 400 and reads nothing', async (subset, q) => {
        const res = await read({ subset, ...q });
        expect(res.statusCode).toBe(400);
        expect(h.calls).toEqual([]);
    });

    it('a list reaches its reader parsed, as the viewer, and rides with its meta, cursor and counts', async () => {
        const meta = { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null };
        const counts = { hearing: 1, decided: 0, concluded: 0, lapsed: 0, ended: 0 };
        h.answer = { readCasesPage: { govCases: [{ id: CASE }], govCasesMeta: meta, govCasesNext: null, govCasesCounts: counts } };
        const res = await read({ subset: 'gov_cases', ...JGOOD.gov_cases });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ govCases: [{ id: CASE }], govCasesMeta: meta, govCasesNext: null, govCasesCounts: counts });
        expect(h.calls[0]).toEqual(['readCasesPage', [ORG, { id: 6, permissions: MEMBER_PERMS }, { limit: 25, after: null, q: '2026-04', stage: 'hearing', kind: 'member_dispute' }]]);
        await read({ subset: 'gov_judgments', ...JGOOD.gov_judgments });
        expect(h.calls[1]).toEqual(['readJudgmentsPage', [ORG, { id: 6, permissions: MEMBER_PERMS }, { limit: 50, after: null, q: null, finding: 'lapsed', kind: null }]]);
    });

    it('a meta, cursor or count never rides without its list', async () => {
        h.answer = {
            readCasesPage: { govCases: undefined, govCasesMeta: { cap: 25 }, govCasesNext: 'x', govCasesCounts: { hearing: 2 } },
            readJudgmentsPage: { govJudgments: undefined, govJudgmentsMeta: { cap: 25 }, govJudgmentsNext: 'x', govJudgmentsCounts: { proven: 2 } },
        };
        for (const s of ['gov_cases', 'gov_judgments']) {
            const res = await read({ subset: s });
            expect(res.statusCode, s).toBe(200);
            expect(Object.keys(JSON.parse(JSON.stringify(res.body))).filter((k) => k.startsWith('gov')), s).toEqual([]);
        }
    });

    it('a Justice reader that throws is a 500; a bundle whose Justice keys could not be read says null, never false', async () => {
        for (const s of JSUBSETS) {
            h.user = member([...MEMBER_PERMS, 'gov:admin']);
            h.throwIn = READER[s];
            const res = await read({ subset: s, ...JGOOD[s] });
            expect(res.statusCode, s).toBe(500);
        }
        h.throwIn = 'readGovernmentJustice';
        h.answer = { readGovernmentFloor: { elections: 0, bills: 0, motions: 0 } };
        const res = await read({ subset: 'government' });
        expect(res.statusCode).toBe(200);
        expect(res.body.governmentJustice).toEqual({ involvedOpen: null, mayRefer: null });
    });
});

// Refer a case's order and election pickers ask the real read router for a page it accepts (a size outside
// GOV_PAGE_SIZES is a 400 before any reader runs, and the picker could only ever say it could not read).
const { challengeableElectionsQuery } = await import('../components/views/government/elections/electionsListModel');
const { ordersQuery } = await import('../components/views/government/shell/govList');
const { REFER_PICK_PAGE } = await import('../components/views/government/justice/referModel');

describe('Refer a case: the pickers’ own queries are read', () => {
    const asSubset = (sub: string) => {
        const at = sub.indexOf('&');
        return { subset: sub.slice(0, at), ...Object.fromEntries(new URLSearchParams(sub.slice(at + 1))) };
    };
    it('the election picker’s query, with and without a search, reaches readElectionsPage', async () => {
        for (const search of ['', 'chancellor']) {
            h.calls = [];
            const res = await read(asSubset(challengeableElectionsQuery(search, REFER_PICK_PAGE)));
            expect(res.statusCode, search).toBe(200);
            expect(h.calls.some(([n]) => n === 'readElectionsPage'), search).toBe(true);
        }
    });
    it('the order picker’s query, with and without a search, reaches readOrdersPage', async () => {
        for (const search of ['', 'GO-1']) {
            h.calls = [];
            const res = await read(asSubset(ordersQuery('all', search, REFER_PICK_PAGE, null)));
            expect(res.statusCode, search).toBe(200);
            expect(h.calls.some(([n]) => n === 'readOrdersPage'), search).toBe(true);
        }
    });
});
