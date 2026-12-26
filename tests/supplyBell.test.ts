import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ID, ORG, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';

// =============================================================================
// — one supply bell a store a day, per recipient
// =============================================================================
// The REAL dispatcher and the REAL notify() over the row store, so what is counted is the rows a member's bell reads. Only who holds the
// store's request permission is stubbed (notificationAudience). A failed read of who was told: the ask stands and NOBODY is told for it.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));
const audience = vi.hoisted(() => ({ kit: [] as number[], commodity: [] as number[], fails: false }));
vi.mock('../lib/db/notificationAudience', async (io) => ({
    ...(await io<object>()),
    resolveAudience: async (_org: string, to: { permission?: string; users?: number[] }) => {
        if (audience.fails) throw new Error('audience read failed');
        if (to.users) return to.users;
        return to.permission === 'qm:request' ? audience.kit : audience.commodity;
    },
}));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { supplyBellSubject } = await import('../lib/db/logisticsSupply');
const { as } = driver(services as never, query as never);

const CAT = { a: 601, b: 602, c: 603, d: 604, e: 605 };
const PLACE = { bay: 701 };
const STOCK = { ore: 801, gas: 802 };
const DAY_1 = '2026-11-07T10:00:00.000Z';
const DAY_1_LATE = '2026-11-07T23:59:59.000Z';
const DAY_2 = '2026-11-08T00:00:01.000Z';

const askKit = (catalogId: number, who = ID.qm) => as(who, 'qm:ask_supply', { catalogId, placeId: PLACE.bay, quantity: 5 });
const askStock = (stockId: number) => as(ID.whManager, 'warehouse:ask_supply', { stockId, quantity: 5 });
const bells = () => world.fake.tables.notifications.filter((n) => n.type === 'logistics_supply_ask');
const bellsOf = (user: number) => bells().filter((n) => n.user_id === user);
const asks = () => world.fake.tables.logistics_supply_asks;
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(DAY_1);
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    audience.kit = [ID.m1, ID.m2, ID.m3, ID.qm];
    audience.commodity = [ID.m1, ID.whMember];
    audience.fails = false;
    const t = world.fake.tables;
    t.notifications = [];
    t.quartermaster_catalog = Object.values(CAT).map((id) => ({ id, organization_id: ORG, name: `Item ${id}` }));
    t.quartermaster_locations = [{ id: PLACE.bay, organization_id: ORG, name: 'Bay 3', archived_at: null }];
    t.warehouse_stock = Object.values(STOCK).map((id) => ({ id, organization_id: ORG, location_id: PLACE.bay, catalog_id: 901 }));
    t.warehouse_catalog = [{ id: 901, organization_id: ORG, name: 'Titanium', unit: 'SCU', archived_at: null }];
    t.logistics_supply_asks = [];
    t.logistics_supply_offers = [];
});
afterEach(() => { vi.useRealTimers(); });

describe('one bell a store a day', () => {
    it('two asks one day: one row per recipient, and both asks are saved', async () => {
        expect((await askKit(CAT.a)).statusCode).toBe(200);
        expect((await askKit(CAT.b)).statusCode).toBe(200);
        expect(asks()).toHaveLength(2);
        for (const member of [ID.m1, ID.m2, ID.m3]) expect(bellsOf(member)).toHaveLength(1);
        expect(bells()).toHaveLength(3);
    });
    it('the owner\'s five asks: rows for the recipients, never five times them', async () => {
        for (const cat of Object.values(CAT)) expect((await askKit(cat)).statusCode).toBe(200);
        expect(asks()).toHaveLength(5);
        expect(bells()).toHaveLength(3);
    });
    it('five asks pressed at once still ring once: they take turns', async () => {
        const answers = await Promise.all(Object.values(CAT).map((cat) => askKit(cat)));
        expect(answers.map((a) => a.statusCode)).toEqual([200, 200, 200, 200, 200]);
        expect(bells()).toHaveLength(3);
    });
    it('the asker is never told; a second manager asking tells the first, who has not been', async () => {
        await askKit(CAT.a);
        expect(bellsOf(ID.qm)).toHaveLength(0);
        await askKit(CAT.b, ID.qmAdmin);
        expect(bellsOf(ID.qm)).toHaveLength(1);
        expect(bellsOf(ID.m1)).toHaveLength(1);
    });
    it('another store is a new bell, the same member told once for each', async () => {
        await askKit(CAT.a);
        await askStock(STOCK.ore);
        await askStock(STOCK.gas);
        expect(bellsOf(ID.m1)).toHaveLength(2);
        expect(bellsOf(ID.m1).map((n) => n.source_id).sort()).toEqual(['commodity:2026-11-07', 'kit:2026-11-07']);
        expect(bellsOf(ID.whMember)).toHaveLength(1);
    });
    it('the next UTC day is a new bell; the last second of the day is still today', async () => {
        await askKit(CAT.a);
        at(DAY_1_LATE);
        await askKit(CAT.b);
        expect(bellsOf(ID.m1)).toHaveLength(1);
        at(DAY_2);
        await askKit(CAT.c);
        expect(bellsOf(ID.m1)).toHaveLength(2);
        expect(bellsOf(ID.m1).map((n) => n.source_id)).toEqual(['kit:2026-11-07', 'kit:2026-11-08']);
    });
    it('a member who gained the store\'s request today is told on the next ask, alone', async () => {
        await askKit(CAT.a);
        audience.kit = [...audience.kit, ID.other];
        await askKit(CAT.b);
        expect(bellsOf(ID.other)).toHaveLength(1);
        expect(bellsOf(ID.m1)).toHaveLength(1);
    });
    it('a member reading the bell does not reopen it: read or not, they have been told', async () => {
        await askKit(CAT.a);
        for (const n of bells()) n.read_at = DAY_1;
        await askKit(CAT.b);
        expect(bells()).toHaveLength(3);
    });
    it('another org\'s rows under the same subject tell nobody here anything', async () => {
        world.fake.tables.notifications.push({ id: 1, organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', user_id: ID.m1, type: 'logistics_supply_ask', source: 'logistics_supply_ask', source_id: 'kit:2026-11-07', created_at: DAY_1 });
        await askKit(CAT.a);
        expect(bells().filter((n) => n.organization_id === ORG && n.user_id === ID.m1)).toHaveLength(1);
    });
    it('generic words and a deep link: no item, quantity or place; bell only, one signal', async () => {
        await askKit(CAT.a);
        const row = bellsOf(ID.m1)[0];
        expect(row).toMatchObject({ kind: 'fyi', category: 'org_business', link: 'logistics', source: 'logistics_supply_ask', source_id: 'kit:2026-11-07' });
        expect(`${String(row.title)} ${String(row.body)}`).not.toMatch(/Item|601|Bay|\b5\b/);
        expect(world.broadcasts.filter((b) => b.event === 'notification_update')).toHaveLength(1);
    });
    it('the day\'s subject is the UTC calendar day, whatever the zone of the clock', () => {
        expect(supplyBellSubject('kit', Date.parse('2026-11-07T23:30:00-05:00'))).toBe('kit:2026-11-08');
        expect(supplyBellSubject('commodity', Date.parse('2026-11-07T00:30:00+09:00'))).toBe('commodity:2026-11-06');
    });
});

describe('a failed read loses no ask and floods nobody', () => {
    const failReads = () => { world.fake.faults['notifications:select'] = { code: '500', message: 'read failed' }; };
    it('the first ask with the read down: the ask is saved, nobody is told', async () => {
        failReads();
        const res = await askKit(CAT.a);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(asks()).toHaveLength(1);
        expect(bells()).toHaveLength(0);
    });
    it('a later ask with the read down never rings those already told', async () => {
        await askKit(CAT.a);
        failReads();
        expect((await askKit(CAT.b)).statusCode).toBe(200);
        expect(asks()).toHaveLength(2);
        expect(bells()).toHaveLength(3);
    });
    it('the read back: the next ask tells whoever is still owed the day\'s bell', async () => {
        failReads();
        await askKit(CAT.a);
        delete world.fake.faults['notifications:select'];
        await askKit(CAT.b);
        expect(asks()).toHaveLength(2);
        expect(bells()).toHaveLength(3);
    });
    it('notify() itself failing: the ask is saved, and the next ask is not blocked behind it', async () => {
        audience.fails = true;
        expect((await askKit(CAT.a)).statusCode).toBe(200);
        audience.fails = false;
        expect((await askKit(CAT.b)).statusCode).toBe(200);
        expect(asks()).toHaveLength(2);
        expect(bells()).toHaveLength(3);
    });
    it('a day past what one read may hold tells nobody, never everybody', async () => {
        const t = world.fake.tables;
        for (let i = 0; i < 5_001; i++) t.notifications.push({ id: 10_000 + i, organization_id: ORG, user_id: 40_000 + i, type: 'logistics_supply_ask', source: 'logistics_supply_ask', source_id: 'kit:2026-11-07', created_at: DAY_1 });
        expect((await askKit(CAT.a)).statusCode).toBe(200);
        expect(asks()).toHaveLength(1);
        expect(bellsOf(ID.m1)).toHaveLength(0);
    });
});
