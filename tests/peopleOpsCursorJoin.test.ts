import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// wh-handle-2 review HIGH: a crafted RAW cursor joined a held uuid to its withheld row. A caseworker who reads the Sealed
// case withheld holds its uuid from the fine's ledger line, and a withheld register row shows its exact createdAt T. The
// keyset's (created_at, id) tie-break is an equality test: `after=<band>|T|<uuid>` and `after=<band>|T|<uuid minus 1>`
// differ on the row at T exactly when its id IS that uuid. `ban_appeals?before=T|n` walked the small integers the same
// way, and `people_interviews` has the same keyset. Now the three lists send every `next` sealed for its viewer, readable
// or not, and the handler takes back ONLY a sealed one: a raw cursor is a 400 before any read.
// End to end through the REAL read router and the REAL readers over the world (tests/fixtures/peopleOpsReadsWorld): red
// if the handler takes a raw cursor again (the join picks out the Sealed case's row) or a reader sends a `next` raw.
// =============================================================================

const h = vi.hoisted(() => ({ user: null as any }));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'org' }) }));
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
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const query = (await import('../api/query')).default;
const { readBanAppealsPage } = await import('../lib/db/peopleOpsReads/banAppeals');
const { isCaseHandle, parseCreatedCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle } = await import('../lib/caseHandle');

const member = (id: number, permissions: string[]) => ({ id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const CONTROL = '00000000-0000-4000-8000-0000000fffff';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res as { statusCode: number; body: any };
}

/** The uuid immediately below `u` (Postgres orders uuids byte-wise). */
function predOf(u: string): string {
    const x = (BigInt('0x' + u.replace(/-/g, '')) - 1n).toString(16).padStart(32, '0');
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

beforeEach(() => { resetWorld(); });

describe('no raw cursor joins a held id to a withheld row (the keyset tie-break)', () => {
    it('people_casework: the two-cursor join picks out nothing, for the Sealed case\'s uuid as for a control', async () => {
        h.user = member(U.worker, ['hr:recruiter']);
        const first = await read({ subset: 'people_casework' });
        expect(first.statusCode).toBe(200);
        const withheld = (first.body.peopleCasework as Array<{ withheld: boolean; createdAt: string; handle: string }>).filter((r) => r.withheld);
        expect(withheld.length).toBeGreaterThan(0);
        expect(JSON.stringify(first.body)).not.toContain(CASE.sealed);
        // The precondition: one withheld row IS the Sealed case (opened server-side only).
        expect(withheld.some((r) => openCaseHandle({ organizationId: ORG, userId: U.worker }, 'case', r.handle) === CASE.sealed)).toBe(true);

        const shows = (res: { statusCode: number; body: any }, at: string) =>
            res.statusCode === 200 && (res.body.peopleCasework as Array<{ withheld: boolean; createdAt: string }>).some((r) => r.withheld && r.createdAt === at);
        const answers = new Set<string>();
        const join = async (uuid: string) => {
            let hits = 0;
            for (const w of withheld) for (const band of ['o', 'r']) {
                const at = await read({ subset: 'people_casework', after: `${band}|${w.createdAt}|${uuid}` });
                const below = await read({ subset: 'people_casework', after: `${band}|${w.createdAt}|${predOf(uuid)}` });
                for (const r of [at, below]) answers.add(`${r.statusCode} ${JSON.stringify(r.body)}`);
                if (shows(below, w.createdAt) && !shows(at, w.createdAt)) hits++;
            }
            return hits;
        };
        expect(await join(CASE.sealed)).toBe(0);
        expect(await join(CONTROL)).toBe(0);
        // Every raw cursor, the held uuid's and the control's alike, is the one 400 before any read.
        expect([...answers]).toEqual(['400 {"message":"Invalid cursor"}']);
    });

    it('ban_appeals: a raw `before` walking the small integers is a 400 at every step, so no withheld appeal joins its id', async () => {
        h.user = member(U.lead, ['hr:recruiter', 'admin:user:ban']);
        const first = await read({ subset: 'ban_appeals' });
        expect(first.statusCode).toBe(200);
        const withheld = (first.body.banAppeals as Array<{ withheld: boolean; createdAt: string }>).filter((r) => r.withheld);
        expect(withheld.length).toBeGreaterThan(0);
        const answers = new Set<string>();
        const joined: number[] = [];
        for (const w of withheld) {
            const shows = async (n: number) => {
                const r = await read({ subset: 'ban_appeals', before: `${w.createdAt}|${n}` });
                answers.add(`${r.statusCode} ${JSON.stringify(r.body)}`);
                return r.statusCode === 200 && (r.body.banAppeals as Array<{ withheld: boolean; createdAt: string }>).some((x) => x.withheld && x.createdAt === w.createdAt);
            };
            for (let n = 1; n <= 100; n++) if (!(await shows(n)) && (await shows(n + 1))) { joined.push(n); break; }
        }
        expect(joined).toEqual([]);
        expect([...answers]).toEqual(['400 {"message":"Invalid cursor"}']);
    });

    it('people_interviews: a raw cursor is a 400 on both scopes', async () => {
        h.user = member(U.worker, ['hr:recruiter']);
        const raws: Array<Record<string, string>> = [{ after: `-|${CASE.sealed}` }, { scope: 'all', after: `-|${CASE.sealed}` }, { scope: 'all', after: `2026-10-19T10:00:00.000Z|${CASE.sealed}` }];
        for (const q of raws) {
            const r = await read({ subset: 'people_interviews', ...q });
            expect(r.statusCode, JSON.stringify(q)).toBe(400);
            expect(r.body).toEqual({ message: 'Invalid cursor' });
        }
    });
});

describe('every `next` leaves sealed, readable or not, and the handler walks it', () => {
    it('the register past one page: a sealed next, taken back for its viewer only, reads on to the end', async () => {
        // Thirty more readable cases, so the register runs past one page (the kit's smallest is 25).
        const model = W.db.tables.hr_applications.find((r) => r.id === CASE.overdue) as Record<string, unknown>;
        for (let i = 0; i < 30; i++) {
            W.db.tables.hr_applications.push({ ...model, id: `00000000-0000-4000-8000-${String(5000 + i).padStart(12, '0')}`, created_at: new Date(Date.parse('2026-09-01T00:00:00.000Z') + i * 60_000).toISOString() });
        }
        h.user = member(U.worker, ['hr:recruiter']);
        const one = await read({ subset: 'people_casework' });
        expect(one.statusCode).toBe(200);
        const next = one.body.peopleCaseworkNext as string;
        expect(isCaseHandle(next)).toBe(true);
        const two = await read({ subset: 'people_casework', after: next });
        expect(two.statusCode).toBe(200);
        expect(two.body.peopleCasework.length).toBeGreaterThan(0);
        expect(two.body.peopleCaseworkNext).toBeNull();
        const seen = [...one.body.peopleCasework, ...two.body.peopleCasework].map((r: { id?: string; handle?: string }) => r.id ?? r.handle);
        expect(new Set(seen).size).toBe(seen.length);
        // The same cursor, sent by another member, is a bad cursor: it opens for its own viewer only.
        h.user = member(U.lead, ['hr:recruiter']);
        expect((await read({ subset: 'people_casework', after: next })).statusCode).toBe(400);
    });

    it('the appeals, unfaceted and by state: every next is a handle that opens to a cursor, readable rows included', async () => {
        // A third appeal, older and on the same case, so a page can end on a readable appeal with more past it.
        const model = W.db.tables.organization_ban_appeals.find((r) => r.id === 70) as Record<string, unknown>;
        W.db.tables.organization_ban_appeals.push({ ...model, id: 69, created_at: '2026-09-20T00:00:00.000Z' });
        const other = actor(U.other, ['admin:user:ban']);
        for (const state of [null, 'pending'] as const) {
            let before: ReturnType<typeof parseCreatedCursor> = null;
            let readableEnds = 0;
            for (let i = 0; i < 20; i++) {
                const p = await readBanAppealsPage(ORG, other, { state, limit: 1, before: before as never });
                if (!p.next) break;
                expect(isCaseHandle(p.next)).toBe(true);
                if (p.rows.length && !p.rows[p.rows.length - 1].withheld) readableEnds++;
                before = parseCreatedCursor(openCaseHandle({ organizationId: ORG, userId: U.other }, 'appeals-cursor', p.next), 'int');
                expect(before).not.toBe('bad');
                expect(before).not.toBeNull();
            }
            expect(readableEnds, String(state)).toBeGreaterThan(0);
        }
    });
});
