// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The logistics reads through the REAL read router (api/query.ts), the readers as spies.
//   - a Client is refused every new read BY THE SYSTEM CLIENT ROLE ID, before any read, whatever the role holds;
//   - The org-wide issuance list and its by-id detail need qm:manage (a Member's qm:view is refused).
//   - qm_record: self, or qm:manage — anyone else is the SAME 404 as a missing member (never "not yours");
//   - the module gate: a quartermaster read with Quartermaster off, a logistics read with Logistics off, is refused;
//   - logistics_short: kit on qm:view, commodities on warehouse:view; a malformed id or cursor is a 400, unread.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    user: null as unknown as { id: number; permissions: string[]; role: string; organizationId: string; auth_user_id: string } | null,
    modules: {} as Record<string, boolean>,
    reads: [] as Array<[string, unknown[]]>,
    answers: {} as Record<string, unknown>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
const reader = (name: string, result: unknown) => async (...args: unknown[]) => { h.reads.push([name, args]); return name in h.answers ? h.answers[name] : result; };
vi.mock('../lib/db/qRecord.js', () => ({
    readQmMine: reader('readQmMine', { issuances: { state: 'ok', data: [] } }),
    readQRecord: reader('readQRecord', { subject: { id: 7 } }),
    landRecordCursor: (b: unknown, i: unknown) => (typeof b === 'string' && b.startsWith('2026') && i === '5' ? { before: b, beforeId: 5 } : null),
    readQmQueue: reader('readQmQueue', { rows: [], total: 0 }),
    readQmShelf: reader('readQmShelf', { placeId: 1, lines: [], meta: null }),
}));
vi.mock('../lib/db/stockLevels.js', () => ({ readShortList: reader('readShortList', { rows: [], total: 0 }), SHORT_LIST_MAX: 1000 }));
vi.mock('../lib/db/eras.js', () => ({ readEraState: reader('readEraState', { current: { number: 1 } }) }));
vi.mock('../lib/db/patchDay.js', () => ({ readPatchOffer: reader('readPatchOffer', { offer: null }) }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: string, u: { role?: string } | null) => u?.role === 'Client',
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => false,
    isModuleOn: async (_o: string, key: string) => h.modules[key] !== false,
    getOrgFeatures: async () => ({}),
    listIssuances: reader('listIssuances', []),
    getQmIssuance: reader('getQmIssuance', null),
    listOverdueIssuances: reader('listOverdueIssuances', { rows: [], total: 0 }),
}));

const query = (await import('../api/query')).default;

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const person = (role: string, permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role, permissions, tokensValidFrom: null });
const MEMBER_PERMS = ['qm:view', 'qm:request', 'warehouse:view', 'warehouse:request', 'blueprint:view'];

function mockRes() {
    const res: { statusCode: number; body: unknown; headers: Record<string, unknown> } & Record<string, unknown> = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(subset: string, extra: Record<string, string> = {}) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset, ...extra }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: unknown };
}

const NEW_READS: ReadonlyArray<readonly [string, Record<string, string>]> = [
    ['qm_mine', {}], ['qm_record', { member: '6' }], ['qm_queue', {}], ['qm_overdue', {}], ['qm_shelf', { place: '1' }],
    ['logistics_short', { kind: 'kit' }], ['logistics_movements', {}], ['logistics_work', {}], ['logistics_era', {}],
];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = person('Member', MEMBER_PERMS);
    h.modules = {};
    h.reads = [];
    h.answers = {};
});

describe('the Client belt', () => {
    it.each(NEW_READS)('%s: a Client holding every logistics permission is refused before any read', async (subset, extra) => {
        h.user = person('Client', ['qm:view', 'qm:manage', 'warehouse:view', 'warehouse:manage', 'blueprint:manage', 'admin:data:era']);
        const res = await read(subset, extra);
        expect(res.statusCode).toBe(403);
        expect(h.reads).toEqual([]);
    });
});

describe('The org-wide kit reads are qm:manage', () => {
    it.each(['qm_issuances', 'qm_queue', 'qm_overdue'])('%s: a Member (qm:view) is refused; qm:manage reads it', async (subset) => {
        expect((await read(subset)).statusCode).toBe(403);
        expect(h.reads).toEqual([]);
        h.user = person('Member', [...MEMBER_PERMS, 'qm:manage']);
        expect((await read(subset)).statusCode).toBe(200);
        expect(h.reads).toHaveLength(1);
    });

    it('qm_queue pages on with from=<n> (digits only), the first page by default', async () => {
        h.user = person('Member', [...MEMBER_PERMS, 'qm:manage']);
        expect((await read('qm_queue')).statusCode).toBe(200);
        expect((await read('qm_queue', { from: '50' })).statusCode).toBe(200);
        expect(h.reads.map(([, args]) => args[2])).toEqual([0, 50]);
        for (const bad of ['-1', '1e3', 'x', '123456']) expect((await read('qm_queue', { from: bad })).statusCode, bad).toBe(400);
        expect(h.reads).toHaveLength(2);
    });

    it('qm_issuance_detail: a Member is refused', async () => {
        expect((await read('qm_issuance_detail', { id: '31' })).statusCode).toBe(403);
        expect(h.reads).toEqual([]);
    });

    it('qm_mine: a Member reads their OWN kit — the reader is handed the caller\'s id, never a parameter', async () => {
        expect((await read('qm_mine', { member: '99' })).statusCode).toBe(200);
        expect(h.reads).toEqual([['readQmMine', [ORG, 6]]]);
    });
});

describe('The operation named on kit is withheld at every kit read for a viewer who may not see it', () => {
    it('qm_issuances, qm_issuance_detail, qm_overdue, qm_mine and qm_record carry no op uuid for a quartermaster without operations:view', async () => {
        h.user = person('Member', [...MEMBER_PERMS, 'qm:manage']);
        const kit = { id: 31, issuedToUserId: 6, operationId: '33333333-3333-4333-8333-333333333333' };
        h.answers = {
            listIssuances: [kit],
            getQmIssuance: kit,
            listOverdueIssuances: { rows: [kit], total: 1 },
            readQmMine: { issuances: { state: 'ok', data: [kit] }, counts: { state: 'unavailable' }, era: { state: 'unavailable' } },
            readQRecord: { subject: { id: 6 }, holding: { state: 'ok', data: [kit] }, history: { state: 'ok', data: { rows: [kit], next: null } } },
        };
        for (const [subset, extra] of [['qm_issuances', {}], ['qm_issuance_detail', { id: '31' }], ['qm_overdue', {}], ['qm_mine', {}], ['qm_record', { member: '6' }]] as const) {
            const res = await read(subset, extra);
            expect(res.statusCode, subset).toBe(200);
            expect(JSON.stringify(res.body), subset).not.toContain('33333333-3333-4333-8333-333333333333');
            expect(JSON.stringify(res.body), subset).toContain('"operationWithheld":true');
        }
    });
});

describe('qm_record — self, or qm:manage; anyone else is the same 404', () => {
    it('self reads; another member\'s record is a 404 without a read; qm:manage reads it', async () => {
        expect((await read('qm_record', { member: '6' })).statusCode).toBe(200);
        expect(h.reads[0]).toEqual(['readQRecord', [ORG, 6, true, null]]);
        h.reads = [];
        expect((await read('qm_record', { member: '7' })).statusCode).toBe(404);
        expect(h.reads).toEqual([]);
        h.user = person('Member', [...MEMBER_PERMS, 'qm:manage']);
        expect((await read('qm_record', { member: '7' })).statusCode).toBe(200);
    });

    it('a malformed id or cursor is a 400, read nothing', async () => {
        const bad: Array<Record<string, string>> = [{ member: 'x' }, { member: '0' }, { member: '6', before: 'yesterday', beforeId: '5' }];
        for (const extra of bad) {
            expect((await read('qm_record', extra)).statusCode, JSON.stringify(extra)).toBe(400);
        }
        expect(h.reads).toEqual([]);
    });
});

describe('the module gates', () => {
    it('Quartermaster off: the kit reads are refused; Logistics off: the logistics reads are refused', async () => {
        h.user = person('Member', [...MEMBER_PERMS, 'qm:manage', 'warehouse:manage', 'blueprint:manage']);
        h.modules = { quartermaster: false };
        for (const subset of ['qm_mine', 'qm_queue', 'qm_overdue']) expect((await read(subset)).statusCode, subset).toBe(403);
        h.modules = { logistics: false };
        for (const subset of ['logistics_era', 'logistics_work', 'logistics_movements']) expect((await read(subset)).statusCode, subset).toBe(403);
        expect(h.reads).toEqual([]);
    });

    it('logistics_short: kit on qm:view, commodities on warehouse:view; an unknown kind is a 400', async () => {
        h.user = person('Member', ['warehouse:view']);
        expect((await read('logistics_short', { kind: 'kit' })).statusCode).toBe(403);
        expect((await read('logistics_short', { kind: 'commodity' })).statusCode).toBe(200);
        expect((await read('logistics_short', { kind: 'ships' })).statusCode).toBe(400);
        expect(h.reads).toEqual([['readShortList', [ORG, 'commodity', 1000]]]);
    });

    it('logistics_era: any member reads it (the figures are the reader\'s to withhold)', async () => {
        expect((await read('logistics_era')).statusCode).toBe(200);
        expect(h.reads[0][0]).toBe('readEraState');
    });
});
describe('patch_offer: an era holder who can open Logistics, the read of a store that is on', () => {
    const era = (perms: string[]) => person('Member', ['admin:data:era', ...perms]);

    it('the read of a store that is on: read; the read of a store that is off, or none: 403, read nothing', async () => {
        h.user = era(['qm:view']);
        expect((await read('patch_offer')).statusCode).toBe(200);
        expect(h.reads).toEqual([['readPatchOffer', [ORG]]]);
        h.reads = [];
        h.modules = { quartermaster: false };
        expect((await read('patch_offer')).statusCode).toBe(403);
        h.user = era(['warehouse:view']);
        expect((await read('patch_offer')).statusCode).toBe(200);
        h.modules = { warehouse: false };
        expect((await read('patch_offer')).statusCode).toBe(403);
        h.modules = {};
        h.user = era(['blueprint:view', 'blueprint:manage', 'admin:access']);
        expect((await read('patch_offer')).statusCode).toBe(403);
        expect(h.reads).toEqual([['readPatchOffer', [ORG]]]);
    });

    it('a store reader without admin:data:era: 403, read nothing', async () => {
        h.user = person('Member', MEMBER_PERMS);
        expect((await read('patch_offer')).statusCode).toBe(403);
        expect(h.reads).toEqual([]);
    });
});
