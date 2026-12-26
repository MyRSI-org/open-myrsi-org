import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// wh-handle-2 verify HIGH: the two lists that drop withheld rows AFTER the read (readReadableOnly: a member's casework and
// Recruitment) still took a raw `at|id` cursor. A caseworker who reads a Sealed case withheld holds its uuid U from the
// fine's ledger line and its exact createdAt T from the register's withheld row. `before=T|U` against `before=T|succ(U)`
// differ exactly when the withheld row at T IS U: in how many rounds the scan takes (an ordinary world: W followed by a
// page of readable rows), and, once the scan's ceiling is reached (many Sealed cases), in how many rows it answers. Now
// both lists send `next` sealed for its viewer and the handler takes back only a sealed one: a raw cursor is a 400 before
// any read. End to end through the REAL read router and the REAL readers over the world (tests/fixtures/peopleOpsReadsWorld):
// red if either handler takes a raw cursor again (the join picks out the Sealed case) or a reader sends `next` raw.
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

const { ORG, U, CASE, W, uuid, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const query = (await import('../api/query')).default;
const { sealCaseHandle } = await import('../lib/caseHandle');

const member = (id: number, permissions: string[]) => ({ id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const CONTROL = '00000000-0000-4000-8000-0000000fffff';
const DAY = 86_400_000;
const NOW_MS = Date.parse('2026-10-16T12:00:00.000Z');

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
    const before = W.db.selects('hr_applications').length;
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return { statusCode: res.statusCode as number, body: res.body as any, appReads: W.db.selects('hr_applications').length - before };
}
function succOf(u: string): string {
    const x = (BigInt('0x' + u.replace(/-/g, '')) + 1n).toString(16).padStart(32, '0');
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
const iso = (ms: number) => new Date(ms).toISOString();
const answerOf = (r: { statusCode: number; body: any; appReads: number }) => `${r.statusCode} ${JSON.stringify(r.body)} reads=${r.appReads}`;

beforeEach(() => { resetWorld(); });

describe('a raw cursor on the lists that drop withheld rows is a 400 before any read', () => {
    const model = () => W.db.tables.hr_applications.find((r: any) => r.id === CASE.overdue) as Record<string, unknown>;
    const sealedAt = () => String((W.db.tables.hr_applications.find((r: any) => r.id === CASE.sealed) as any).created_at);

    it('member_casework: past the scan\'s ceiling the row count no longer picks out the Sealed case', async () => {
        const m = model(); const t0 = Date.parse(sealedAt());
        // 80 more Sealed cases about the same subject just older than it (withheld for the worker), then 30 readable ones.
        for (let i = 0; i < 80; i++) W.db.tables.hr_applications.push({ ...m, id: uuid(1000 + i), sensitivity: 'sealed', created_at: iso(t0 - (i + 1) * 60_000) });
        for (let i = 0; i < 30; i++) W.db.tables.hr_applications.push({ ...m, id: uuid(2000 + i), sensitivity: 'routine', created_at: iso(NOW_MS - 41 * DAY - i * 60_000) });
        h.user = member(U.worker, ['hr:recruiter']);
        const join = async (cand: string) => {
            const hits: string[] = [];
            const answers = new Set<string>();
            for (let i = -1; i < 80; i++) {
                const at = iso(t0 - (i + 1) * 60_000);
                const a = await read({ subset: 'member_casework', id: String(U.subject), before: `${at}|${cand}` });
                const b = await read({ subset: 'member_casework', id: String(U.subject), before: `${at}|${succOf(cand)}` });
                answers.add(answerOf(a)).add(answerOf(b));
                if (answerOf(a) !== answerOf(b)) hits.push(at);
            }
            return { hits, answers: [...answers] };
        };
        for (const cand of [CASE.sealed, CONTROL]) {
            const r = await join(cand);
            expect(r.hits).toEqual([]);
            expect(r.answers).toEqual(['400 {"message":"Invalid cursor"} reads=0']);
        }
    });

    it('member_casework and people_recruitment: no extra scan round answers whether a held id is a withheld row\'s', async () => {
        const m = model(); const t0 = Date.parse(sealedAt());
        for (let i = 0; i < 30; i++) W.db.tables.hr_applications.push({ ...m, id: uuid(2000 + i), sensitivity: 'routine', created_at: iso(t0 - (i + 1) * 60_000) });
        const app = W.db.tables.hr_applications.find((r: any) => r.id === CASE.application) as Record<string, unknown>;
        const withheldApp = uuid(3000); const tW = NOW_MS - 9 * DAY;
        W.db.tables.hr_applications.push({ ...app, id: withheldApp, sensitivity: 'sealed', created_at: iso(tW) });
        for (let i = 0; i < 30; i++) W.db.tables.hr_applications.push({ ...app, id: uuid(3100 + i), sensitivity: 'routine', created_at: iso(tW - (i + 1) * 60_000) });
        W.db.tables.hr_pipeline_stages ||= [];
        h.user = member(U.worker, ['hr:recruiter']);
        const probes: Array<[Record<string, string>, string, string]> = [
            [{ subset: 'member_casework', id: String(U.subject) }, sealedAt(), CASE.sealed],
            [{ subset: 'people_recruitment', view: 'list' }, iso(tW), withheldApp],
            [{ subset: 'people_recruitment', view: 'board' }, iso(tW), withheldApp],
        ];
        for (const [q, at, held] of probes) {
            const answers = new Set<string>();
            for (const cand of [held, CONTROL]) {
                answers.add(answerOf(await read({ ...q, before: `${at}|${cand}` })));
                answers.add(answerOf(await read({ ...q, before: `${at}|${succOf(cand)}` })));
            }
            expect([...answers], q.subset).toEqual(['400 {"message":"Invalid cursor"} reads=0']);
        }
    });
});

describe('the sealed cursor pages, for its viewer only', () => {
    it('member_casework walks past a page by its sealed next; another member\'s or another list\'s cursor is a 400', async () => {
        h.user = member(U.worker, ['hr:recruiter']);
        const one = await read({ subset: 'member_casework', id: String(U.subject), limit: '25' });
        expect(one.statusCode).toBe(200);
        const all = (one.body.memberCasework as Array<{ id: string }>).map((r) => r.id);
        expect(all.length).toBeGreaterThan(2);
        const m = W.db.tables.hr_applications.find((r: any) => r.id === all[0]) as Record<string, unknown>;
        const t0 = Date.parse(String(m.created_at));
        for (let i = 0; i < 30; i++) W.db.tables.hr_applications.push({ ...m, id: uuid(4000 + i), created_at: iso(t0 - DAY * 400 - i * 60_000) });
        const first = await read({ subset: 'member_casework', id: String(U.subject), limit: '25' });
        const next = first.body.memberCaseworkNext as string;
        expect(next).toMatch(/^h1_/);
        for (const id of first.body.memberCasework.map((r: { id: string }) => r.id)) expect(next).not.toContain(id);
        const second = await read({ subset: 'member_casework', id: String(U.subject), limit: '25', before: next });
        expect(second.statusCode).toBe(200);
        const seen = [...first.body.memberCasework, ...second.body.memberCasework].map((r: { id: string }) => r.id);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen.length).toBeGreaterThan(25);
        // The same cursor sent by another member, or a cursor sealed for another list, opens nothing.
        h.user = member(U.lead, ['hr:recruiter']);
        expect((await read({ subset: 'member_casework', id: String(U.subject), before: next })).statusCode).toBe(400);
        h.user = member(U.worker, ['hr:recruiter']);
        const otherKind = sealCaseHandle({ organizationId: ORG, userId: U.worker }, 'recruitment-cursor', `${iso(t0)}|${all[0]}`);
        expect((await read({ subset: 'member_casework', id: String(U.subject), before: otherKind })).statusCode).toBe(400);
    });

    it('people_recruitment\'s list walks past a page by its sealed next, never an id', async () => {
        const app = W.db.tables.hr_applications.find((r: any) => r.id === CASE.application) as Record<string, unknown>;
        const t0 = Date.parse(String(app.created_at));
        for (let i = 0; i < 30; i++) W.db.tables.hr_applications.push({ ...app, id: uuid(5000 + i), created_at: iso(t0 - (i + 1) * 60_000) });
        W.db.tables.hr_pipeline_stages ||= [];
        h.user = member(U.worker, ['hr:recruiter']);
        const first = await read({ subset: 'people_recruitment', view: 'list', limit: '25' });
        expect(first.statusCode).toBe(200);
        const next = first.body.peopleRecruitmentNext as string;
        expect(next).toMatch(/^h1_/);
        for (const r of first.body.peopleRecruitment as Array<{ id: string }>) expect(next).not.toContain(r.id);
        const second = await read({ subset: 'people_recruitment', view: 'list', limit: '25', before: next });
        expect(second.statusCode).toBe(200);
        const seen = [...first.body.peopleRecruitment, ...second.body.peopleRecruitment].map((r: { id: string }) => r.id);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen.length).toBeGreaterThan(25);
        const otherKind = sealCaseHandle({ organizationId: ORG, userId: U.worker }, 'member-casework-cursor', `${iso(t0)}|${CASE.application}`);
        expect((await read({ subset: 'people_recruitment', view: 'list', before: otherKind })).statusCode).toBe(400);
    });
});
