// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';
import type { HistoryCursor } from '../lib/db/historyPage';

// =============================================================================
// Kit History (`qm:list_issuances` paged) and Warehouse History (`warehouse:list_withdrawals` paged), the REAL lib/db readers
// and the REAL action handlers over the row store (tests/fixtures/placesFakeDb.ts).
//   - a page is the closed rows alone, newest first, keyset on (created_at, id): walking the pages neither repeats nor skips
//     a row, across a tie at one instant too, and the last page says there is no next;
//   - a term keeps the rows to this org's members (name or RSI handle) or lines (own name or catalogue item) it names, the
//     LIKE characters literal; a term that names nothing reads no page; one that names more than 200 is refused in words;
//   - another org's rows, members and lines never;
//   - the page size is clamped (1..100, 25 when none is sent) and the meta is counted on the page;
//   - a cursor or term that is not ours is refused (400) before any read; without `paged` the act answers as before.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/structureMeets.js', () => ({ clientRoleIdOf: async () => 1 }));
vi.mock('../lib/push.js', () => ({ sendPushToPermission: vi.fn(async () => undefined), sendPushToUsers: vi.fn(async () => undefined) }));

const qm = await import('../lib/db/quartermaster');
const wh = await import('../lib/db/warehouse');
const { quartermasterActions } = await import('../api/actions/quartermaster');
const { warehouseActions } = await import('../api/actions/warehouse');
const { HISTORY_MATCH_MAX } = await import('../lib/db/historyPage');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PAST = '2026-09-01T00:00:00.000Z';
const TIE = '2026-10-01T10:00:00.000Z';
const at = (hh: number) => `2026-10-01T${String(hh).padStart(2, '0')}:00:00.000Z`;
const VIEWER = { id: 7, permissions: ['qm:manage', 'warehouse:view'] };

function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
function issuance(id: number, status: string, createdAt: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, inventory_id: 80, issued_to_user_id: 7, quantity: 1, status,
        requested_at: PAST, issued_at: null, due_back_at: null, returned_at: null, decline_reason: null, declined_at: null,
        chase_count: 0, last_chased_at: null, created_at: createdAt, updated_at: PAST, operation_uuid: null, ...over,
    };
}
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
function withdrawal(n: number, status: string, createdAt: string, over: Row = {}): Row {
    return {
        id: uuid(n), organization_id: ORG, stock_id: 5, requested_by_user_id: 7, requester_org_id: null, requester_label: null, requested_quantity: 1,
        approved_quantity: null, reason_category: 'sale', reason_notes: null, status, approved_by_user_id: null, approved_at: null,
        fulfilled_movement_id: null, fulfilled_at: null, denial_reason: null, created_at: createdAt, updated_at: PAST, ...over,
    };
}
const reads = (table: string) => h.db.calls.filter((c) => c.table === table && c.verb === 'select').length;
const caught = async (p: Promise<unknown>): Promise<Error & { clientCode?: string; httpStatus?: number; fields?: unknown }> => {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
};

beforeEach(() => {
    h.db.reset();
    seed('users', [
        { id: 7, organization_id: ORG, name: 'M. Sovik', rsi_handle: 'msovik', avatar_url: null, deleted_at: null, role_id: 2 },
        { id: 8, organization_id: ORG, name: 'Ana Kerr', rsi_handle: 'akerr', avatar_url: null, deleted_at: null, role_id: 2 },
        { id: 9, organization_id: OTHER, name: 'Sovik Twin', rsi_handle: 'akerr2', avatar_url: null, deleted_at: null, role_id: 2 },
    ]);
    seed('quartermaster_catalog', [
        { id: 500, organization_id: ORG, name: 'P4-AR', category: 'weapon', source: 'custom' },
        { id: 600, organization_id: null, name: 'Platform rifle', category: 'weapon', source: 'platform' },
    ]);
    seed('quartermaster_inventory', [
        { id: 80, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false },
        { id: 81, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Medpen 50%', is_archived: true },
        { id: 82, organization_id: ORG, location_id: 1, catalog_id: 600, custom_name: null, is_archived: false },
        { id: 83, organization_id: OTHER, location_id: 1, catalog_id: null, custom_name: 'P4-AR theirs', is_archived: false },
    ]);
    // Closed: 6 (11:00), 2..5 (one instant), 1 (09:00), 7 (08:00). Open: 8 and 10 at the tie. Another org's at the tie.
    seed('quartermaster_issuances', [
        issuance(1, 'returned', at(9)), issuance(2, 'written_off', TIE, { issued_to_user_id: 8 }), issuance(3, 'declined', TIE, { inventory_id: 81 }),
        issuance(4, 'wiped', TIE, { inventory_id: 82 }), issuance(5, 'returned', TIE, { issued_to_user_id: 8, inventory_id: 81 }),
        issuance(6, 'returned', at(11)), issuance(7, 'declined', at(8)), issuance(8, 'active', TIE), issuance(10, 'requested', at(12)),
        issuance(9, 'returned', TIE, { organization_id: OTHER, issued_to_user_id: 9, inventory_id: 83 }),
    ]);
    seed('warehouse_catalog', [{ id: 3, organization_id: ORG, name: 'Agricium', category: 'refined', quality_label: null, unit: 'SCU' },
        { id: 4, organization_id: ORG, name: 'Quantanium', category: 'refined', quality_label: null, unit: 'SCU' },
        { id: 6, organization_id: OTHER, name: 'Agricium', category: 'refined', quality_label: null, unit: 'SCU' }]);
    seed('warehouse_stock', [{ id: 5, organization_id: ORG, catalog_id: 3, location_id: 1 }, { id: 15, organization_id: ORG, catalog_id: 4, location_id: 1 },
        { id: 16, organization_id: OTHER, catalog_id: 6, location_id: 1 }]);
    seed('v_warehouse_stock_with_qty', [{ id: 5, organization_id: ORG, quantity_on_hand: 40 }, { id: 15, organization_id: ORG, quantity_on_hand: 2 }]);
    seed('warehouse_requests', [
        withdrawal(1, 'fulfilled', at(9)), withdrawal(2, 'denied', TIE, { requested_by_user_id: 8 }), withdrawal(3, 'cancelled', TIE, { stock_id: 15 }),
        withdrawal(4, 'fulfilled', TIE), withdrawal(5, 'pending', TIE), withdrawal(6, 'approved', at(11)),
        // An allied org's ask: its label is never searched (it may be withheld from this reader).
        withdrawal(7, 'denied', at(8), { requested_by_user_id: null, requester_org_id: OTHER, requester_label: 'Sovik Corp', stock_id: 15 }),
        withdrawal(8, 'fulfilled', TIE, { organization_id: OTHER, stock_id: 16, requested_by_user_id: 9 }),
    ]);
});

/** Every page from the first, `limit` a page, through the act's own next. */
async function walk<C>(page: (cursor: C | null) => Promise<{ rows: ReadonlyArray<{ id: unknown }>; next: C | null }>): Promise<unknown[][]> {
    const pages: unknown[][] = [];
    let cursor: C | null = null;
    for (let n = 0; n < 20; n++) {
        const p = await page(cursor);
        pages.push(p.rows.map((r) => r.id));
        if (p.next === null) return pages;
        cursor = p.next;
    }
    throw new Error('the pages never ended');
}

// ---------------------------------------------------------------------------
describe('Kit History pages (listClosedIssuancesPage)', () => {
    it('walks every closed issue once, newest first, across a tie at one instant, and the last page has no next', async () => {
        const pages = await walk<HistoryCursor<number>>((cursor) => qm.listClosedIssuancesPage(ORG, { cursor, term: null, limit: 2 }));
        expect(pages).toEqual([[6, 5], [4, 3], [2, 1], [7]]);
    });

    it('a page that ends exactly on the last row says there is no next (the read asks for one more)', async () => {
        const all = await qm.listClosedIssuancesPage(ORG, { cursor: null, term: null, limit: 7 });
        expect(all.rows.map((r) => r.id)).toEqual([6, 5, 4, 3, 2, 1, 7]);
        expect(all.next).toBeNull();
        expect(all.meta).toEqual({ cap: 7, returned: 7, saturated: true, oldestIncludedAt: at(8) });
    });

    it('a term keeps the rows to the members and lines it names: name, RSI handle, a line\'s own name, a catalogue item', async () => {
        const ids = async (term: string) => (await qm.listClosedIssuancesPage(ORG, { cursor: null, term, limit: 25 })).rows.map((r) => r.id);
        expect(await ids('sovik')).toEqual([6, 4, 3, 1, 7]);
        expect(await ids('AKERR')).toEqual([5, 2]);
        expect(await ids('medpen')).toEqual([5, 3]);
        expect(await ids('p4-ar')).toEqual([6, 2, 1, 7]);
        expect(await ids('platform')).toEqual([4]);
    });

    it("LIKE's characters in a term are literal: '%' names only a line holding a %", async () => {
        const page = await qm.listClosedIssuancesPage(ORG, { cursor: null, term: '%', limit: 25 });
        expect(page.rows.map((r) => r.id)).toEqual([5, 3]);
    });

    it('a term that names nothing answers an empty last page and reads no issue', async () => {
        const page = await qm.listClosedIssuancesPage(ORG, { cursor: null, term: 'nobody', limit: 25 });
        expect(page).toEqual({ rows: [], next: null, meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null } });
        expect(reads('quartermaster_issuances')).toBe(0);
    });

    it("another org's issues, members and lines never: not on a page, not through a term", async () => {
        const pages = (await walk<HistoryCursor<number>>((cursor) => qm.listClosedIssuancesPage(ORG, { cursor, term: null, limit: 3 }))).flat();
        expect(pages).not.toContain(9);
        // Only this org's member and catalogue item match.
        expect((await qm.listClosedIssuancesPage(ORG, { cursor: null, term: 'twin', limit: 25 })).rows).toEqual([]);
        expect((await qm.listClosedIssuancesPage(ORG, { cursor: null, term: 'theirs', limit: 25 })).rows).toEqual([]);
    });

    it('every read a term makes is scoped to this org: the members, the lines (own name and catalogue item), the page', async () => {
        await qm.listClosedIssuancesPage(ORG, { cursor: null, term: 'p4', limit: 25 });
        await wh.listClosedWithdrawalsPage(ORG, { cursor: null, term: 'agricium', limit: 25 }, null);
        const scoped = h.db.calls.filter((c) => ['users', 'quartermaster_inventory', 'warehouse_stock', 'quartermaster_issuances', 'warehouse_requests'].includes(c.table));
        expect(scoped.map((c) => c.table).sort()).toEqual([
            'quartermaster_inventory', 'quartermaster_inventory', 'quartermaster_issuances', 'users', 'users', 'users', 'users', 'warehouse_requests', 'warehouse_stock',
        ]);
        for (const c of scoped) expect(c.preds.find((p) => p.col === 'organization_id' && p.op === 'eq')?.val, c.table).toBe(ORG);
    });

    it(`a term naming more than ${HISTORY_MATCH_MAX} members is refused in words (400), never searched on a cut list`, async () => {
        const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 1000 + i, organization_id: ORG, name: `Pilot ${i}`, rsi_handle: null, deleted_at: null }));
        seed('users', many(HISTORY_MATCH_MAX));
        await expect(qm.listClosedIssuancesPage(ORG, { cursor: null, term: 'pilot', limit: 25 })).resolves.toMatchObject({ rows: [] });
        seed('users', many(HISTORY_MATCH_MAX + 1));
        const err = await caught(qm.listClosedIssuancesPage(ORG, { cursor: null, term: 'pilot', limit: 25 }));
        expect(err.httpStatus).toBe(400);
        expect(err.clientCode).toBe('HISTORY_SEARCH_BROAD');
        expect(err.message).toBe(`More than ${HISTORY_MATCH_MAX} members or items match that. Type more of the name.`);
        expect(JSON.stringify(err.fields ?? {})).not.toContain('pilot');
    });

    it('the page size is clamped: 1 to 100, 25 when none or no number is sent', async () => {
        seed('quartermaster_issuances', Array.from({ length: 130 }, (_, i) => issuance(i + 1, 'returned', new Date(Date.parse(PAST) + i * 60_000).toISOString())));
        expect((await qm.listClosedIssuancesPage(ORG, { cursor: null, term: null, limit: 1000 })).rows).toHaveLength(100);
        expect((await qm.listClosedIssuancesPage(ORG, { cursor: null, term: null, limit: 0 })).rows).toHaveLength(1);
        expect((await qm.listClosedIssuancesPage(ORG, { cursor: null, term: null })).rows).toHaveLength(25);
        expect((await qm.listClosedIssuancesPage(ORG, { cursor: null, term: null, limit: '90' })).rows).toHaveLength(25);
        const last = h.db.calls.filter((c) => c.table === 'quartermaster_issuances').at(-1);
        expect(last?.preds.find((p) => p.col === 'organization_id')?.val).toBe(ORG);
    });
});

// ---------------------------------------------------------------------------
describe('Warehouse History pages (listClosedWithdrawalsPage)', () => {
    it('walks every closed ask once, newest first, across a tie, uuids as the tiebreak', async () => {
        const pages = await walk<HistoryCursor<string>>((cursor) => wh.listClosedWithdrawalsPage(ORG, { cursor, term: null, limit: 2 }, null));
        expect(pages).toEqual([[uuid(4), uuid(3)], [uuid(2), uuid(1)], [uuid(7)]]);
    });

    it("a term keeps the asks to this org's asker or stock item; an allied org's label and another org's rows never", async () => {
        const ids = async (term: string) => (await wh.listClosedWithdrawalsPage(ORG, { cursor: null, term, limit: 25 }, null)).rows.map((r) => r.id);
        expect(await ids('kerr')).toEqual([uuid(2)]);
        expect(await ids('quantanium')).toEqual([uuid(3), uuid(7)]);
        expect(await ids('agricium')).toEqual([uuid(4), uuid(2), uuid(1)]);
        // 'Sovik Corp' is the allied org's label: the term matches this org's member M. Sovik alone.
        expect(await ids('corp')).toEqual([]);
        expect(await ids('twin')).toEqual([]);
    });

    it('the page carries the on-hand figure as the list read does', async () => {
        const page = await wh.listClosedWithdrawalsPage(ORG, { cursor: null, term: null, limit: 1 }, null);
        expect(page.rows[0]?.stock?.quantityOnHand).toBe(40);
        expect(page.next).toEqual({ before: TIE, beforeId: uuid(4) });
    });
});

// ---------------------------------------------------------------------------
describe('the acts: paged answers, cursors and terms landed', () => {
    const kitAct = (p: Record<string, unknown>): Promise<unknown> => quartermasterActions['qm:list_issuances'](p as never);
    const whAct = (p: Record<string, unknown>): Promise<unknown> => warehouseActions['warehouse:list_withdrawals'](p as never);

    it('qm:list_issuances paged answers { rows, next, meta }, and its next reads the following page', async () => {
        const first = await kitAct({ organizationId: ORG, user: VIEWER, paged: true, limit: 2 }) as { rows: Array<{ id: number }>; next: unknown; meta: unknown };
        expect(first.rows.map((r) => r.id)).toEqual([6, 5]);
        expect(first.next).toEqual({ before: TIE, beforeId: 5 });
        const second = await kitAct({ organizationId: ORG, user: VIEWER, paged: true, limit: 2, cursor: first.next }) as { rows: Array<{ id: number }> };
        expect(second.rows.map((r) => r.id)).toEqual([4, 3]);
        // Without `paged` the act answers its array as before.
        expect(Array.isArray(await kitAct({ organizationId: ORG, user: VIEWER, status: 'closed', limit: 2 }))).toBe(true);
    });

    it('a cursor or term that is not ours is refused (400) before any issue is read', async () => {
        for (const cursor of ['abc', { before: 'yesterday', beforeId: 5 }, { before: TIE, beforeId: 0 }, { before: TIE, beforeId: uuid(1) }]) {
            const err = await caught(kitAct({ organizationId: ORG, user: VIEWER, paged: true, cursor }));
            expect([err.httpStatus, err.clientCode]).toEqual([400, 'HISTORY_CURSOR']);
        }
        const err = await caught(kitAct({ organizationId: ORG, user: VIEWER, paged: true, term: { ilike: '%' } }));
        expect([err.httpStatus, err.clientCode]).toEqual([400, 'HISTORY_TERM']);
        expect(reads('quartermaster_issuances')).toBe(0);
    });

    it('warehouse:list_withdrawals paged takes a uuid cursor only, and answers { rows, next, meta }', async () => {
        const first = await whAct({ organizationId: ORG, user: VIEWER, paged: true, limit: 2, term: '  agricium  ' }) as { rows: Array<{ id: string }>; next: unknown; meta: { returned: number } };
        expect(first.rows.map((r) => r.id)).toEqual([uuid(4), uuid(2)]);
        expect(first.meta.returned).toBe(2);
        const second = await whAct({ organizationId: ORG, user: VIEWER, paged: true, limit: 2, term: 'agricium', cursor: first.next }) as { rows: Array<{ id: string }>; next: unknown };
        expect([second.rows.map((r) => r.id), second.next]).toEqual([[uuid(1)], null]);
        const err = await caught(whAct({ organizationId: ORG, user: VIEWER, paged: true, cursor: { before: TIE, beforeId: 4 } }));
        expect([err.httpStatus, err.clientCode]).toEqual([400, 'HISTORY_CURSOR']);
    });

    it('Mine pages the session member\'s own closed asks (userId, the dispatcher\'s), never an id the caller names', async () => {
        const mine = async (p: Record<string, unknown>) => ((await whAct({ organizationId: ORG, user: VIEWER, paged: true, limit: 25, mine: true, ...p })) as { rows: Array<{ id: string; status: string }> }).rows;
        // Member 8 asked uuid(2) (denied); member 7 the rest. Open asks (pending, approved) are never on the page.
        expect((await mine({ userId: 8 })).map((r) => r.id)).toEqual([uuid(2)]);
        const sevens = await mine({ userId: 7 });
        expect(sevens.map((r) => r.id)).toEqual([uuid(4), uuid(3), uuid(1)]);
        expect(sevens.every((r) => ['fulfilled', 'denied', 'cancelled'].includes(r.status))).toBe(true);
        // A requesterUserId beside it is not a door to another member's asks.
        expect((await mine({ userId: 8, requesterUserId: 7 })).map((r) => r.id)).toEqual([uuid(2)]);
        // No session member: refused, never everyone's.
        await expect(whAct({ organizationId: ORG, user: VIEWER, paged: true, mine: true })).rejects.toThrow();
    });
});
