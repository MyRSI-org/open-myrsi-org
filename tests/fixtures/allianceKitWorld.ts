// tests/fixtures/allianceTermsWorld.ts (an Active Alliance between ORG_A and ORG_B on the row store) with ORG_B (the
// grantor) granting ORG_A (the asker) kit on request over ONE of its stockrooms, ORG_B's Warehouse on, its catalogue and
// stock (a line in scope, a line in a stockroom outside it, an archived item in scope), ORG_A's own line, each org's
// warehouse managers, and the fakes the warehouse paths need.
//   - `fakePushToPermission` (lib/push.js sendPushToPermission): a notice writes one row per holder of that permission in
//     that org (warehouse:manage: WH_MANAGERS) through allianceWorld's fakeNotify, less `excludeUserIds`, as the spine does;
//   - `fakePushToUsers` (sendPushToUsers): every call kept in `kitWorld.userPushes` (the user ids as given);
//   - `fakeRpc` (warehouse_fulfil_request, 019): the REQUEST's org's own stock line moves by the approved (else asked)
//     quantity, one movement in that org, the request fulfilled; anything else is a missing function.
// Each test file still declares allianceWorld's vi.mock factories (they are hoisted per file).
import { world, fakeNotify, ORG_A, ORG_B, U } from './allianceWorld';
import { seedAlliance, termWorld, PAIR, ROOM } from './allianceTermsWorld';
import type { Row } from './upliftRowStore';
import { randomUUID } from 'node:crypto';

export const KIT_TERM = 'c1c10000-0000-4000-8000-0000000000c1';
/** A stockroom of ORG_B's that the term does not name. */
export const ROOM_OUT = 602;
export const STOCK = { inScope: 71, outOfScope: 72, archived: 73, ours: 81 } as const;
/** What the in-scope line offers: on hand 100, held 30. */
export const IN_SCOPE_FREE = 70;
export const WH_MANAGERS: Record<string, number[]> = { [ORG_A]: [U.aSigner], [ORG_B]: [U.bManager, U.bSigner2] };

export const kitWorld = {
    userPushes: [] as Array<{ org: string; userIds: unknown[] }>,
    /** Runs as a withdrawal is inserted (a race landing between the ask's checks and its write). */
    onAskInsert: null as null | (() => void),
    /** Runs ONCE just before an owed row is written (a closer or a decision landing after the ask's insert committed). */
    beforeOwe: null as null | (() => Promise<unknown>),
};

/** The world above, fresh: call after resetAllianceWorld(). */
export function seedKit(): void {
    seedAlliance();
    termWorld.on = { [ORG_B]: ['warehouse'] };
    kitWorld.userPushes = [];
    kitWorld.onAskInsert = null;
    kitWorld.beforeOwe = null;
    const t = world.store.tables;
    t.quartermaster_locations.push({ id: ROOM_OUT, organization_id: ORG_B });
    t.alliance_terms.push({
        id: KIT_TERM, organization_id: ORG_B, alliance_id: PAIR, partner_org_id: ORG_A, kind: 'kit_on_request', body: null,
        ceiling: null, state: 'in_force', inherited: false, proposed_by: U.bSigner, proposed_at: '2026-10-20T00:00:00.000Z',
        decided_at: '2026-10-21T00:00:00.000Z', dropped_by_org: null, dropped_at: null,
    });
    t.alliance_term_stockrooms = [{ organization_id: ORG_B, term_id: KIT_TERM, location_id: ROOM.b1 }];
    t.warehouse_catalog = [
        { id: 1, organization_id: ORG_B, name: 'Quantanium', archived_at: null },
        { id: 2, organization_id: ORG_B, name: 'Agricium', archived_at: null },
        { id: 3, organization_id: ORG_B, name: 'Old stock', archived_at: '2026-10-01T00:00:00.000Z' },
        { id: 9, organization_id: ORG_A, name: 'Our hydrogen', archived_at: null },
    ];
    const line = (id: number, org: string, catalogId: number, room: number, onHand: number, held: number): [Row, Row] => [
        { id, organization_id: org, catalog_id: catalogId, location_id: room },
        { id, organization_id: org, catalog_id: catalogId, location_id: room, quantity_on_hand: onHand, quantity_reserved: held, min_level: 10 },
    ];
    const lines = [
        line(STOCK.inScope, ORG_B, 1, ROOM.b1, 100, 30),
        line(STOCK.outOfScope, ORG_B, 2, ROOM_OUT, 50, 0),
        line(STOCK.archived, ORG_B, 3, ROOM.b1, 20, 0),
        line(STOCK.ours, ORG_A, 9, ROOM.a1, 40, 0),
    ];
    t.warehouse_stock = lines.map(([s]) => s);
    t.v_warehouse_stock_with_qty = lines.map(([, v]) => v);
    t.warehouse_requests = [];
    t.warehouse_movements = [];
}

/** Every row of every table that carries `org`, as JSON (what "nothing written in that tenant" compares). */
export const tenantSnapshot = (org: string): string => JSON.stringify(Object.entries(world.store.tables)
    .map(([name, rows]) => [name, rows.filter((r) => r.organization_id === org)]));

/** lib/push.js sendPushToPermission: the spine's owed or fyi row to each holder in the org. */
export async function fakePushToPermission(permission: string, payload: { title: string; body: string; notice?: Record<string, unknown> }, org: string): Promise<void> {
    const hook = kitWorld.beforeOwe;
    kitWorld.beforeOwe = null;
    if (hook) await hook();
    const notice = payload.notice ?? {};
    const holders = permission === 'warehouse:manage' ? (WH_MANAGERS[org] ?? []) : [];
    await fakeNotify({
        organizationId: org, to: { users: holders }, kind: (notice.kind as 'action' | 'fyi' | undefined) ?? 'fyi',
        category: (notice.category as 'work') ?? 'work', source: notice.source as string, sourceId: notice.sourceId as string,
        type: String(notice.source ?? 'push'), title: payload.title, body: payload.body,
        excludeUserIds: (notice.excludeUserIds as number[] | undefined) ?? [],
    } as Parameters<typeof fakeNotify>[0]);
}

/** lib/push.js sendPushToUsers: kept, ids as given (a null or a 0 here is the bug the decision paths must never have). */
export async function fakePushToUsers(userIds: unknown[], _payload: unknown, org: string): Promise<void> {
    kitWorld.userPushes.push({ org, userIds });
}

/** lib/supabaseServer.js for the kit tests: allianceWorld's, with a uuid id and status pending on each new withdrawal (the
 *  columns' defaults; the row store's own ids are not uuids) and the fulfil function. */
export function kitSupabaseMock(base: { supabase: Record<string, unknown> }) {
    const from = base.supabase.from as (t: string) => Record<string, unknown>;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const b = from(t);
                if (t === 'warehouse_requests') {
                    const insert = b.insert as (rows: Row | Row[]) => unknown;
                    b.insert = (rows: Row | Row[]) => {
                        kitWorld.onAskInsert?.();
                        return insert((Array.isArray(rows) ? rows : [rows]).map((r) => ({ id: randomUUID(), status: 'pending', approved_quantity: null, ...r })));
                    };
                }
                return b;
            },
            rpc: fakeRpc,
        },
    };
}

/** supabase.rpc: warehouse_fulfil_request on the row store, in the request's own org only. */
export async function fakeRpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code: string; message: string } | null }> {
    if (fn !== 'warehouse_fulfil_request') return { data: null, error: { code: '42883', message: `no fake for ${fn}` } };
    const t = world.store.tables;
    const req = t.warehouse_requests.find((r) => r.id === args.p_request_id);
    if (!req) return { data: null, error: { code: 'P0001', message: 'Request not found' } };
    if (req.status !== 'pending' && req.status !== 'approved') return { data: null, error: { code: 'P0001', message: 'not fulfilable' } };
    const qty = Number(req.approved_quantity ?? req.requested_quantity);
    const stock = t.v_warehouse_stock_with_qty.find((s) => s.id === req.stock_id && s.organization_id === req.organization_id);
    if (!stock || Number(stock.quantity_on_hand) < qty) return { data: null, error: { code: 'P0001', message: 'WAREHOUSE_INSUFFICIENT_STOCK' } };
    stock.quantity_on_hand = Number(stock.quantity_on_hand) - qty;
    const movementId = `mv-${t.warehouse_movements.length + 1}`;
    t.warehouse_movements.push({ id: movementId, organization_id: req.organization_id, stock_id: req.stock_id, delta: -qty, related_request_id: req.id, actor_user_id: args.p_actor_id });
    Object.assign(req, { status: 'fulfilled', fulfilled_movement_id: movementId, approved_by_user_id: req.approved_by_user_id ?? args.p_actor_id });
    return { data: movementId, error: null };
}
