// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// Book all
// =============================================================================
// Every ship on the attached operation's diagram goes through the existing writer, one at a time: an org-owned ship is
// booked for the operation's window; a member's ship is ASKED of its owner (a request and the owner's owed answer),
// never booked unasked; a ship the actor may not see is counted, never named; a clash names the other operation only
// where the actor's fleet reads would (never a draft they do not run, never a PIN operation); an operation the actor
// does not read in full answers as none; one ship's refusal never stops the rest. Against the constraint-true fleet fake.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    hook: { staleNode: null as string | null, staleAt: null as { col: number; row: number } | null },
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { diagramExt } = await import('./fixtures/fleetDiagramWorld');
    h.db = makeFleetDb(diagramExt(h.hook));
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
// The owner reads the operation (it is scheduled, clearance 0): the request may be made.
vi.mock('../lib/db/opPhase.js', async (orig) => ({ ...(await orig<typeof import('../lib/db/opPhase')>()), memberSeesOperation: async () => true }));

const W = await import('./fixtures/fleetDiagramWorld');
const { ORG, OP, OP_SECRET, OP_DRAFT, M, HULL, A, isoIn, DAY, HOUR, PRIVATE_WORDS } = W;
const { refusalOf, STAFF_ONLY } = await import('./fixtures/fleetLoanWorld');
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');

const NODE = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let diagramId = '';

/** A diagram attached to OP with APOLLO (org-owned), MERCY (the owner's, pledged), ALBATROSS (the owner's, Visible), a
 *  member's Private hull and the owner's own Private hull (written as rows: placement refuses them), and an empty slot. */
async function seedBoard(): Promise<void> {
    diagramId = (await D.createDiagram({ organizationId: ORG, actor: A.officer, name: 'Lift', kind: 'task', from: 'blank' })).diagramId;
    await D.attachDiagram({ organizationId: ORG, actor: A.officer, diagramId, operationId: OP });
    const node = (i: number, userShipId: number | null, col: number): Row => ({
        id: NODE(i), organization_id: ORG, diagram_id: diagramId, element_id: null, user_ship_id: userShipId,
        want_capability: null, want_size: 'large', col, row: 10, sort_order: i,
    });
    h.db.tables.fleet_diagram_nodes.push(
        node(1, HULL.apollo, 0), node(2, HULL.mercy, 4), node(3, HULL.albatross, 8), node(4, HULL.hidden, 12), node(5, HULL.ghost, 16), node(6, null, 20),
    );
}

const book = (actor: typeof A.officer = A.officer) => D.bookDiagram({ organizationId: ORG, actor, diagramId });
const bookings = (userShipId: number) => h.db.tables.fleet_bookings.filter((b) => b.user_ship_id === userShipId);
const dRow = () => h.db.tables.fleet_diagrams.find((d) => d.id === diagramId)!;

beforeEach(async () => {
    W.seedDiagramWorld(h.db);
    h.sent.length = 0;
    cache.clear();
    await seedBoard();
});

describe('each ship through the existing writer', () => {
    it('an org-owned ship is booked; a member’s ship is asked of its owner and never booked unasked', async () => {
        const { results, withheld } = await book();
        expect(results.find((r) => r.userShipId === HULL.apollo)).toMatchObject({ nodeId: NODE(1), outcome: 'booked' });
        expect(results.find((r) => r.userShipId === HULL.mercy)).toMatchObject({ nodeId: NODE(2), outcome: 'asked' });
        expect(bookings(HULL.apollo)).toEqual([expect.objectContaining({ holder_kind: 'operation', holder_id: OP, state: 'held' })]);
        // MERCY: a request, its window the operation's, nothing held; the owner owes the answer.
        expect(bookings(HULL.mercy)).toEqual([expect.objectContaining({ holder_kind: 'operation', holder_id: OP, state: 'requested' })]);
        expect(h.db.tables.fleet_bookings.filter((b) => b.state === 'held' && b.user_ship_id !== HULL.apollo)).toHaveLength(0);
        expect(h.db.tables.notifications).toEqual(expect.arrayContaining([
            expect.objectContaining({ user_id: M.owner, kind: 'action', type: 'fleet_booking_request' }),
        ]));
        expect(withheld).toBe(2);
    });

    it('a member’s Visible ship is refused in the writer’s own words; the rest still go', async () => {
        const { results } = await book();
        expect(results.find((r) => r.userShipId === HULL.albatross)).toMatchObject({ outcome: 'refused', words: expect.stringContaining('its owner has not pledged it') });
        expect(bookings(HULL.albatross)).toHaveLength(0);
        expect(results.map((r) => r.userShipId)).toEqual([HULL.apollo, HULL.mercy, HULL.albatross]);
    });

    it('a ship the actor may not see is counted, never named, and nothing is written for it: the owner’s own Private ship too', async () => {
        const { results, withheld } = await book();
        expect(withheld).toBe(2);
        expect(results.some((r) => r.userShipId === HULL.hidden || r.userShipId === HULL.ghost)).toBe(false);
        expect(results.some((r) => r.nodeId === NODE(4) || r.nodeId === NODE(5))).toBe(false);
        expect(JSON.stringify(results)).not.toMatch(new RegExp(PRIVATE_WORDS.join('|')));
        expect(bookings(HULL.hidden)).toHaveLength(0);
        expect(bookings(HULL.ghost)).toHaveLength(0);
        // The owner runs Book all on their own staff seat: their Private ship is still withheld on a diagram.
        const ownerStaff = { ...A.owner, permissions: [...A.owner.permissions, 'fleet:manage'] };
        const mine = await book(ownerStaff);
        expect(mine.withheld).toBe(2);
        expect(bookings(HULL.ghost)).toHaveLength(0);
    });

    it('booking twice asks nothing twice: the writer’s own duplicate refusal comes back per ship', async () => {
        await book();
        const again = await book();
        expect(again.results.find((r) => r.userShipId === HULL.mercy)).toMatchObject({ outcome: 'refused', words: 'That ship is already asked for, or booked, for this operation.' });
        expect(bookings(HULL.mercy)).toHaveLength(1);
        expect(again.results.find((r) => r.userShipId === HULL.apollo)).toMatchObject({ outcome: 'refused' });
        expect(bookings(HULL.apollo)).toHaveLength(1);
    });
});

describe('a clash names the other operation only to an actor who may see it', () => {
    beforeEach(() => {
        // APOLLO is already held for BLACK LANTERN (clearance 5) across OP's window.
        h.db.tables.fleet_bookings.push({
            id: 'b0000000-0000-4000-8000-000000000001', organization_id: ORG, user_ship_id: HULL.apollo, holder_kind: 'operation', holder_id: OP_SECRET,
            starts_at: isoIn(2 * DAY - HOUR), ends_at: isoIn(2 * DAY + 4 * HOUR), state: 'held', ended_at: null, ended_reason: null, requested_until: null,
            created_by: M.admin, created_at: isoIn(-DAY), updated_at: isoIn(-DAY),
        });
    });

    it('to fleet staff who may read it (operations:manage), the clash names it', async () => {
        const { results } = await book(A.officer);
        expect(results.find((r) => r.userShipId === HULL.apollo)).toMatchObject({ outcome: 'refused', words: expect.stringContaining('BLACK LANTERN') });
    });

    it('to fleet staff the operation withholds (over their clearance), the plain line', async () => {
        const { results } = await book(STAFF_ONLY);
        const apollo = results.find((r) => r.userShipId === HULL.apollo);
        expect(apollo).toMatchObject({ outcome: 'refused', words: 'That hull is already booked then.' });
        expect(JSON.stringify(results)).not.toContain('BLACK LANTERN');
    });

    it('a draft the actor neither runs nor sits on, and a PIN operation, are never named nor their window given', async () => {
        const held = h.db.tables.fleet_bookings.find((b) => b.holder_id === OP_SECRET)!;
        // DRAFTY: clearance 0 (STAFF_ONLY passes the clearance rule), a draft of the Admin's.
        held.holder_id = OP_DRAFT;
        let { results } = await book(STAFF_ONLY);
        expect(results.find((r) => r.userShipId === HULL.apollo)).toMatchObject({ outcome: 'refused', words: 'That hull is already booked then.' });
        expect(JSON.stringify(results)).not.toContain('DRAFTY');
        // BLACK LANTERN brought within their clearance, but a PIN operation they are off the roster of: its stub only.
        Object.assign(h.db.tables.operations.find((o) => o.id === OP_SECRET)!, { clearance_level: 0, is_special: true });
        held.holder_id = OP_SECRET;
        ({ results } = await book(STAFF_ONLY));
        expect(results.find((r) => r.userShipId === HULL.apollo)).toMatchObject({ outcome: 'refused', words: 'That hull is already booked then.' });
        expect(JSON.stringify(results)).not.toContain('BLACK LANTERN');
    });
});

describe('the diagram and its operation', () => {
    it('a diagram on no operation is refused in words; one on a concluded operation too; nothing booked', async () => {
        await D.attachDiagram({ organizationId: ORG, actor: A.officer, diagramId, operationId: null });
        expect(await refusalOf(book())).toMatchObject({ code: 'NOT_ATTACHED', words: 'Attach it to an operation first.' });
        await D.attachDiagram({ organizationId: ORG, actor: A.officer, diagramId, operationId: OP });
        h.db.tables.operations.find((o) => o.id === OP)!.status = 'Concluded';
        expect(await refusalOf(book())).toMatchObject({ code: 'OP_CLOSED' });
        expect(h.db.tables.fleet_bookings).toHaveLength(0);
    });

    it('an operation the actor does not read in full: the diagram is the ONE not found (over their clearance, a draft they do not run); with Operations off it answers as none', async () => {
        const NONE = { code: 'NOT_ATTACHED', words: 'Attach it to an operation first.' };
        for (const op of [OP_SECRET, OP_DRAFT]) {
            dRow().operation_id = op;
            expect(await refusalOf(book(STAFF_ONLY))).toMatchObject({ kind: 'security', words: 'Diagram not found.' });
        }
        expect(h.db.tables.fleet_bookings).toHaveLength(0);
        // Its staff (operations:manage) read the draft in full: they may book for it.
        expect((await book(A.officer)).results.find((r) => r.userShipId === HULL.apollo)).toMatchObject({ outcome: 'booked' });
        h.db.tables.fleet_bookings.length = 0;
        dRow().operation_id = OP;
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        expect(await refusalOf(book(A.officer))).toMatchObject(NONE);
        expect(h.db.tables.fleet_bookings).toHaveLength(0);
    });

    it('without fleet:manage nothing at all', async () => {
        expect(await refusalOf(book(A.owner))).toMatchObject({ kind: 'security', words: 'Only fleet staff can draw diagrams.' });
        expect(h.db.tables.fleet_bookings).toHaveLength(0);
    });
});
