// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb } from './fixtures/placesFakeDb';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The server half against the REAL lib/db/quartermaster.ts over the row store (tests/fixtures/placesFakeDb.ts). The rules
// the function holds in SQL are proven on PGlite (a separate proof: 068-proof); here: what reaches the function (this
// org, typed input, a live place of this org, or nothing at all), and each of its refusals answered in words with its
// status.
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

const qm = await import('../lib/db/quartermaster');
const { fullPermissionMap } = await import('../api/services');
const { quartermasterActions } = await import('../api/actions/quartermaster');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const QM = 7;

beforeEach(() => {
    h.db.reset();
    h.db.tables.quartermaster_locations = [
        { id: 1, organization_id: ORG, name: 'Area18', archived_at: null },
        { id: 2, organization_id: ORG, name: 'Lorville', archived_at: null },
        { id: 3, organization_id: ORG, name: 'Old hangar', archived_at: '2026-11-01T00:00:00.000Z' },
        { id: 9, organization_id: OTHER, name: 'Theirs', archived_at: null },
    ];
    h.db.tables.v_qm_inventory_with_qty = [{ id: 80, organization_id: ORG, quantity_on_hand: 50, quantity_on_issue: 0, quantity_held: 0 }];
    h.db.rpcAnswer = (name) => (name === 'qm_transfer_inventory' ? { data: { targetId: 81, created: false, left: 30 }, error: null } : undefined);
});

const move = (input: Record<string, unknown>) => qm.transferInventory(ORG, QM, { inventoryId: 80, quantity: 20, toPlaceId: 2, ...input } as never);
const refusal = async (p: Promise<unknown>) => {
    try { await p; } catch (e) { return e as { httpStatus?: number; clientCode?: string; message: string }; }
    throw new Error('expected a refusal');
};
const transfers = () => h.db.rpcs.filter((r) => r.name === 'qm_transfer_inventory');

describe('qm:transfer_inventory: the act and its gate', () => {
    it('sits on qm:manage and is routed to transferInventory with the server-forced org and actor', async () => {
        expect(fullPermissionMap['qm:transfer_inventory']).toBe('qm:manage');
        const out = await quartermasterActions['qm:transfer_inventory']({ organizationId: ORG, userId: QM, inventoryId: 80, quantity: 20, toPlaceId: 2 } as never);
        expect(out).toEqual({ targetId: 81, created: false, left: 30 });
        expect(transfers()).toEqual([{ name: 'qm_transfer_inventory', args: { p_org: ORG, p_source: 80, p_quantity: 20, p_to_place: 2, p_condition: null, p_actor: QM } }]);
    });
});

describe('transferInventory: one call of the function, or none', () => {
    it('20 of a line to Lorville: one call, both halves in it; one inventory signal naming both lines', async () => {
        expect(await move({ condition: 'damaged' })).toEqual({ targetId: 81, created: false, left: 30 });
        expect(transfers()).toHaveLength(1);
        expect(transfers()[0].args).toMatchObject({ p_org: ORG, p_source: 80, p_quantity: 20, p_to_place: 2, p_condition: 'damaged', p_actor: QM });
        // No other write: the function writes both movements and any new line itself (one transaction).
        expect(h.db.writes()).toEqual([]);
        expect(capturedRealtimeSignals().map((s) => [s.event, s.payload])).toEqual([['qm:inventory_update', { inventoryIds: [80, 81] }]]);
    });

    it('to no place (null) is sent as no place; a place left out is refused', async () => {
        await move({ toPlaceId: null });
        expect(transfers()[0].args.p_to_place).toBeNull();
        const e = await refusal(move({ toPlaceId: undefined }));
        expect([e.httpStatus, e.clientCode, e.message]).toEqual([400, 'TRANSFER_PLACE', qm.TRANSFER_WORDS.place]);
    });

    it.each([[0], [-3], [1.5], ['20'], [null], [Number.MAX_SAFE_INTEGER + 1]])('a quantity of %p is refused in words before any call', async (quantity) => {
        const e = await refusal(move({ quantity }));
        expect([e.httpStatus, e.clientCode, e.message]).toEqual([400, 'TRANSFER_QUANTITY', qm.TRANSFER_WORDS.quantity]);
        expect(transfers()).toEqual([]);
    });

    it('an unknown condition is refused before any call', async () => {
        const e = await refusal(move({ condition: 'shiny' }));
        expect([e.httpStatus, e.clientCode]).toEqual([400, 'TRANSFER_CONDITION']);
        expect(transfers()).toEqual([]);
    });

    it('a line id that is not a positive whole number is the one 404, before any call', async () => {
        for (const inventoryId of ['80', 0, -1, null, 1.5]) {
            const e = await refusal(move({ inventoryId }));
            expect([e.httpStatus, e.clientCode]).toEqual([404, 'RECORD_GONE']);
        }
        expect(transfers()).toEqual([]);
    });

    it("another org's place, a place that is not there, or an archived one: refused before any call", async () => {
        for (const toPlaceId of [9, 404]) {
            const e = await refusal(move({ toPlaceId }));
            expect(e.message).toBe('Location does not belong to this organization.');
        }
        const archived = await refusal(move({ toPlaceId: 3 }));
        expect(archived.message).toMatch(/archived/i);
        expect(transfers()).toEqual([]);
    });
});

describe("transferInventory: the function's refusals, in words", () => {
    const answer = (message: string, code = 'P0001') => { h.db.rpcAnswer = () => ({ data: null, error: { code, message } }); };

    it('line_gone (another org\'s line, none, or archived) is the one 404', async () => {
        answer('line_gone');
        const e = await refusal(move({}));
        expect([e.httpStatus, e.clientCode]).toEqual([404, 'RECORD_GONE']);
        expect(capturedRealtimeSignals()).toEqual([]);
    });

    it('same_line says nothing would move (400)', async () => {
        answer('same_line');
        const e = await refusal(move({}));
        expect([e.httpStatus, e.clientCode, e.message]).toEqual([400, 'TRANSFER_SAME_LINE', qm.TRANSFER_WORDS.sameLine]);
    });

    it('over_on_hand says how many may move, read again after the refusal (409)', async () => {
        answer('over_on_hand');
        const e = await refusal(move({ quantity: 50 }));
        expect([e.httpStatus, e.clientCode, e.message]).toEqual([409, 'TRANSFER_KEEP_ONE', 'Up to 49 can be moved. To move all 50, use Edit line.']);
        h.db.tables.v_qm_inventory_with_qty[0].quantity_on_hand = 1;
        const one = await refusal(move({ quantity: 1 }));
        expect(one.message).toBe('One on hand stays on the line, so none can be moved. To move the line, use Edit line.');
    });

    it('held for a buyer is 409 HELD_FOR_BUYER in its words', async () => {
        answer('Some of this is sold and held for a buyer.');
        const e = await refusal(move({}));
        expect([e.httpStatus, e.clientCode, e.message]).toEqual([409, 'HELD_FOR_BUYER', 'Some of this is sold and held for a buyer.']);
    });

    it('place_archived (archived in between) is 409; place_gone is the place refusal', async () => {
        answer('place_archived');
        expect((await refusal(move({}))).clientCode).toBe('PLACE_ARCHIVED');
        answer('place_gone');
        expect((await refusal(move({}))).clientCode).toBe('TRANSFER_PLACE');
    });

    it('a deadlock with an opposite move (40P01) says nothing moved and to try again (409)', async () => {
        answer('deadlock detected', '40P01');
        const e = await refusal(move({}));
        expect([e.httpStatus, e.clientCode, e.message]).toEqual([409, 'TRANSFER_COLLIDED', qm.TRANSFER_WORDS.collided]);
    });

    it('any other failure is the generic failure, never the database words, and signals nothing', async () => {
        answer('duplicate key value violates unique constraint "x"', '23505');
        const e = await refusal(move({}));
        expect(e.message).toBe('Failed to move the stock');
        expect(capturedRealtimeSignals()).toEqual([]);
    });
});
