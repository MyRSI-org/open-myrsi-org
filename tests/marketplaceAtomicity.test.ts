import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Marketplace contract transitions + listing bounds
// =============================================================================
// Every state change on a contract was read-then-write. loadContractWithPartyCheck reads
// the row, the handler checks row.status in JS, and a separate UPDATE writes the new
// state, with nothing holding the row in between. Two concurrent calls both read the same
// status and both proceed, and the damage is not the status column — it is the SIDE
// EFFECTS each handler fires afterwards: accept reserves listing stock, delivered fires
// the warehouse movement RPC, cancel releases stock and can fire a compensating reversal.
//
// Two halves are needed and only one was ever present:
//   1. the status PREDICATE on the UPDATE — accept had it, delivered/confirm/cancel had
//      none at all, so their JS check was the only gate and a stale read always won.
//   2. .select() to SEE whether it matched. This is the trap the closeout named: a
//      PostgREST UPDATE that matches zero rows is not an error. Without a returning
//      clause the call reports success and the handler runs its side effects on a
//      transition that never happened — which is why accept's predicate was inert.
//
// The same shape sat on quantity_claimed: a read-modify-write, so two contracts accepted
// against one listing overwrote each other and the listing over-sold without auto-closing.
//
// The listing's own free text (title, description, location, tags) had no bound at all,
// while every other free-text field in the module did. marketplace:list is a member
// permission and those columns ride the browse read for every member of the org — every
// member of the PLATFORM at 'platform' visibility.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    /** Fires once, just before an update on marketplace_contracts is evaluated —
     *  the only way to land a concurrent transition inside the read→write window. */
    beforeContractUpdate: null as null | (() => void),
    rpcCalls: [] as string[],
    rpcArgs: [] as Array<Record<string, unknown>>,
    /** Make the stage function (or v15's movement RPC) fail. */
    rpcFails: false,
    /** What 036's stage function answers, when a test says. */
    rpcAnswer: null as null | { data: unknown; error: unknown },
    /** Columns the fake database does not have — a select naming one 42703s, so the
     *  migration-fallback path in adjustListingClaimed is reachable from a test. */
    missingColumns: [] as string[],
    /** Fail a SELECT for a reason that is NOT migration lag — a statement timeout, a
     *  dropped connection. Returns the Postgres error to hand back, or null to let the
     *  read succeed. Keyed on (table, requested columns) so the widened read and its
     *  pre-moderation fallback can be failed independently. */
    failSelectWhen: null as null | ((table: string, cols: string) => { code: string; message: string } | null),
    broadcasts: [] as string[],
}));

vi.mock('../lib/supabaseServer.js', () => {
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        const ins: Array<[string, unknown[]]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;
        let requested = '';

        const matched = () => (h.rows[table] || []).filter(r =>
            eqs.every(([c, v]) => String(r[c]) === String(v)) &&
            ins.every(([c, vs]) => vs.map(String).includes(String(r[c]))));

        const settle = (): { data: Array<Record<string, unknown>>; error: unknown } => {
            if (verb === 'select' && h.missingColumns.some(c => requested.includes(c))) {
                return { data: [], error: { code: '42703', message: 'column does not exist' } as unknown as never };
            }
            if (verb === 'select' && h.failSelectWhen) {
                const err = h.failSelectWhen(table, requested);
                if (err) return { data: [], error: err as unknown as never };
            }
            if (verb === 'insert') {
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (h.rows[table] || []).length;
                const out = arr.map((p, i) => ({ id: `gen-${table}-${base + i + 1}`, ...p }));
                h.rows[table] = (h.rows[table] || []).concat(out);
                return { data: out, error: null };
            }
            if (verb === 'update') {
                if (table === 'marketplace_contracts' && h.beforeContractUpdate) {
                    const hook = h.beforeContractUpdate;
                    h.beforeContractUpdate = null;
                    hook();
                }
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows, error: null };
            }
            if (verb === 'delete') {
                const doomed = new Set(matched());
                h.rows[table] = (h.rows[table] || []).filter(r => !doomed.has(r));
                return { data: [...doomed], error: null };
            }
            // COPIES, not the live rows. PostgREST hands back a snapshot, and the
            // difference is load-bearing here: loadContractWithPartyCheck holds its
            // `row` across the update, so a fake returning the live object would let
            // the update MUTATE the caller's already-read row. Every read-then-write
            // race this file exists to pin would then silently self-heal.
            return { data: matched().map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: (cols?: string) => { requested = cols || ''; return builder; },
            insert: (p: unknown) => { verb = 'insert'; payload = p; return builder; },
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return builder; },
            in: (c: string, v: unknown[]) => { ins.push([c, v]); return builder; },
            or: () => builder, is: () => builder, ilike: () => builder,
            order: () => builder, limit: () => builder,
            single: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        supabase: {
            from: (t: string) => makeBuilder(t),
            rpc: async (name: string, args: Record<string, unknown> = {}) => {
                h.rpcCalls.push(name);
                h.rpcArgs.push(args);
                if (h.rpcFails) return { data: null, error: { message: 'warehouse movement rejected', code: 'P0001' } };
                return h.rpcAnswer ?? { data: null, error: null };
            },
            channel: () => ({ subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; }, send: () => undefined }),
            removeChannel: () => undefined,
        },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
    };
});

// The suspension gates and the sanctionId answers (lib/db/sanctions.ts) are proved in their own tests
// (tests/suspensionGates.test.ts, tests/sanctionTrackerOneList.test.ts); here they pass.
vi.mock('../lib/db/sanctions.js', () => ({
    assertNotSuspended: async () => undefined, assertIssuanceNotSuspended: async () => undefined,
    assertListingReopenNotSuspended: async () => undefined, assertSanctionAnswerable: async () => ({ id: 'sanction-1' }),
    answerSanctionAction: async () => undefined, answerMatchingSanctions: async () => 0,
}));
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        broadcastToOrg: (_org: string, event: string) => { h.broadcasts.push(event); },
        hasFeature: async () => false,
        // Stock is linked to a listing only while Warehouse is on; it is on here.
        isModuleOn: async () => true,
    };
});

const { marketplaceActions } = await import('../api/actions/marketplace');
const {
    acceptMarketplaceContract,
    deliverContractStage,
    confirmContractReceived,
    cancelMarketplaceContract,
    createMarketplaceListing,
    updateMarketplaceListing,
    proposeMarketplaceContract,
} = await import('../lib/db/marketplace');

const ORG = 'org-1';
const SELLER = 10;
const BUYER = 20;
const LISTING = 'a1000000-0000-4000-8000-000000000001'; // a listing id is a UUID (the listing read refuses any other shape as the ONE 404)
const CONTRACT = 'c0000000-0000-4000-8000-000000000001';
const STAGE = 501;

// A member contract on a member listing, one org (036's listing org, the listing's own type and scope), so none of the
// org-side reads (the permission, the listing org's state, the reach) run: these pin v15's behaviour.
const contractRow = (over: Record<string, unknown> = {}) => ({
    id: CONTRACT, listing_id: LISTING, listing_org_id: ORG, kind: 'item', quantity: 3,
    seller_id: SELLER, seller_org_id: ORG, buyer_id: BUYER, buyer_org_id: ORG,
    proposed_by_id: BUYER, status: 'proposed', warehouse_stock_id: null,
    ...over,
});
const listingRow = (over: Record<string, unknown> = {}) => ({
    id: LISTING, organization_id: ORG, seller_id: SELLER, kind: 'item', listing_type: 'sell', visibility: 'internal',
    by_org: false, quantity: 10, quantity_claimed: 0, status: 'active', warehouse_stock_id: null,
    moderation_closed_at: null,
    ...over,
});

const contract = () => h.rows.marketplace_contracts[0];
const listing = () => h.rows.marketplace_listings[0];

function seed(contractOver: Record<string, unknown> = {}, listingOver: Record<string, unknown> = {}) {
    h.rows = {
        marketplace_contracts: [contractRow(contractOver)],
        marketplace_listings: [listingRow(listingOver)],
        marketplace_listing_considerations: [],
        marketplace_contract_considerations: [],
        // Every live contract has a stage (036's backfill, propose since); v15's mark_delivered delivers it.
        marketplace_contract_milestones: [{ id: STAGE, contract_id: CONTRACT, title: 'The whole trade', sort_order: 0, quantity: 3, amount_uec: null, delivered_at: null, received_at: null, unwound_at: null }],
        // A release reopens a member listing only while its owner has not left the org (isGoneMember), so the seller is
        // a live member here; a row in the org, off the system Client role (the four system roles placed).
        users: [{ id: SELLER, organization_id: ORG, role_id: 2, deleted_at: null }],
        roles: ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true })),
    };
}

beforeEach(() => {
    h.rows = {};
    h.beforeContractUpdate = null;
    h.rpcCalls = [];
    h.rpcArgs = [];
    h.rpcAnswer = null;
    h.broadcasts = [];
    h.rpcFails = false;
    h.missingColumns = [];
    h.failSelectWhen = null;
});

// ---------------------------------------------------------------------------
// The transitions
// ---------------------------------------------------------------------------
describe('contract transitions are a verified compare-and-swap', () => {
    it('two concurrent accepts: one wins, and the stock is reserved ONCE', async () => {
        // The defect in one line. Both calls read status='proposed', both passed the
        // JS gate, and both called reserveListingStock — promising the same three
        // units twice — because the .eq('status','proposed') on the UPDATE had no
        // .select() to say whether it had matched anything.
        seed();
        const results = await Promise.allSettled([
            acceptMarketplaceContract(CONTRACT, SELLER, ORG),
            acceptMarketplaceContract(CONTRACT, SELLER, ORG),
        ]);

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
        expect(listing().quantity_claimed).toBe(3);
        expect(contract().status).toBe('accepted');
    });

    it('the loser is told the contract moved, not that it succeeded', async () => {
        seed({ status: 'accepted' });
        // The JS gate catches this one; the point of the assertion is that the
        // message is a real refusal rather than a silent no-op.
        // Words and a 409 (a RenderableDenial), never a bare Error the dispatcher answers as a 500.
        await expect(acceptMarketplaceContract(CONTRACT, SELLER, ORG))
            .rejects.toMatchObject({ name: 'RenderableDenial', clientCode: 'NOT_AWAITING_ANSWER', httpStatus: 409, message: "This offer isn't waiting for an answer now." });
        expect(listing().quantity_claimed).toBe(0);
    });

    it('accept refuses when the status flips between the read and the write', async () => {
        // Past the JS gate, into the window the CAS exists for.
        seed();
        h.beforeContractUpdate = () => { contract().status = 'cancelled'; };
        await expect(acceptMarketplaceContract(CONTRACT, SELLER, ORG))
            .rejects.toThrow(/changed while you were working/i);
        expect(listing().quantity_claimed).toBe(0);
    });

    // The TypeScript writes no status of its own.
    it('deliver_stage: a cancel that won the contract\'s lock is refused in words, and nothing else is written', async () => {
        seed({ status: 'accepted', warehouse_stock_id: 77 });
        h.rpcAnswer = { data: null, error: { code: 'P0001', message: 'CONTRACT_NOT_LIVE' } };
        await expect(deliverContractStage(CONTRACT, STAGE, SELLER, ORG)).rejects.toMatchObject({ clientCode: 'CONTRACT_NOT_LIVE', httpStatus: 409 });
        expect(h.rpcCalls).toEqual(['marketplace_deliver_stage']);
        expect(contract().status).toBe('accepted');
        expect(h.broadcasts).toEqual([]);
    });

    it('deliver_stage delivers the stage through the stage function, in the caller\'s org', async () => {
        seed({ status: 'accepted', warehouse_stock_id: 77 });
        h.rpcAnswer = { data: { stage_id: STAGE, status: 'delivered', warehouse_movement_id: 'move-1', armoury_movement_id: null }, error: null };
        const done = await deliverContractStage(CONTRACT, STAGE, SELLER, ORG);
        expect(done).toMatchObject({ stageId: STAGE, status: 'delivered', money: { state: 'none', why: 'member_to_member' } });
        expect(h.rpcCalls).toEqual(['marketplace_deliver_stage']);
        expect(h.rpcArgs[0]).toMatchObject({ p_org: ORG, p_contract: CONTRACT, p_stage: STAGE, p_actor: SELLER });
        expect(h.broadcasts).toEqual(['warehouse:stock_update']);
    });

    it('two concurrent confirm-receipts complete the contract once', async () => {
        seed({ status: 'delivered' });
        const results = await Promise.allSettled([
            confirmContractReceived(CONTRACT, BUYER, ORG),
            confirmContractReceived(CONTRACT, BUYER, ORG),
        ]);
        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(contract().status).toBe('completed');
    });

    it('confirm-receipt on a contract not delivered refuses in words (409), never a bare error naming its status', async () => {
        for (const status of ['accepted', 'in_progress', 'completed', 'cancelled']) {
            seed({ status });
            const err = await confirmContractReceived(CONTRACT, BUYER, ORG).catch((e) => e);
            expect(err, status).toMatchObject({ clientCode: 'NOT_AWAITING_RECEIPT', httpStatus: 409, message: 'This contract isn\'t waiting for anyone to confirm receipt.' });
            expect(contract().status, status).toBe(status);
        }
    });

    it('confirm-receipt refuses a contract completed inside the window', async () => {
        seed({ status: 'delivered' });
        h.beforeContractUpdate = () => { contract().status = 'completed'; };
        await expect(confirmContractReceived(CONTRACT, BUYER, ORG))
            .rejects.toThrow(/changed while you were working/i);
    });

    it('two concurrent cancels release the reserved stock ONCE', async () => {
        // Double-release is the mirror of double-reserve: quantity_claimed drops
        // twice, so the listing believes it has more units than it has promised
        // and over-sells the next buyer.
        seed({ status: 'accepted' }, { quantity_claimed: 3 });
        const results = await Promise.allSettled([
            cancelMarketplaceContract(CONTRACT, SELLER, ORG, 'a'),
            cancelMarketplaceContract(CONTRACT, BUYER, ORG, 'b'),
        ]);

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(listing().quantity_claimed).toBe(0);
        expect(contract().status).toBe('cancelled');
    });

    it('cancel of a contract already completed is refused in words and a 409, nothing moved', async () => {
        seed({ status: 'completed' }, { quantity_claimed: 3 });
        await expect(cancelMarketplaceContract(CONTRACT, BUYER, ORG, 'too late'))
            .rejects.toMatchObject({ name: 'RenderableDenial', clientCode: 'NOT_CANCELLABLE', httpStatus: 409 });
        expect(contract().status).toBe('completed');
        expect(listing().quantity_claimed).toBe(3);
    });

    it('cancel refuses a contract completed inside the window', async () => {
        // Cancel had no status predicate whatsoever, so a completed contract could
        // be cancelled out from under a finished trade — and its stock released.
        seed({ status: 'delivered' }, { quantity_claimed: 3 });
        h.beforeContractUpdate = () => { contract().status = 'completed'; };

        await expect(cancelMarketplaceContract(CONTRACT, BUYER, ORG, 'nope'))
            .rejects.toThrow(/changed while you were working/i);
        expect(contract().status).toBe('completed');
        expect(listing().quantity_claimed).toBe(3);
    });

    it('a cancel after delivery still fires the compensating reversal', async () => {
        // The no-op direction: the CAS must not have narrowed the legitimate set of cancellable states. Per stage, through
        // 036's marketplace_reverse_stage in the caller's org, in fixed words (never the reason).
        seed({ status: 'delivered', delivered_at: '2026-10-20T00:00:00Z', warehouse_stock_id: 77 }, { quantity_claimed: 3 });
        h.rows.marketplace_contract_milestones[0].delivered_at = '2026-10-20T00:00:00Z';
        const done = await cancelMarketplaceContract(CONTRACT, BUYER, ORG, 'late');
        expect(contract().status).toBe('cancelled');
        expect(h.rpcCalls).toEqual(['marketplace_reverse_stage']);
        expect(h.rpcArgs[0]).toMatchObject({ p_org: ORG, p_contract: CONTRACT, p_stage: STAGE, p_actor: BUYER, p_reason: 'Contract cancelled · MKT-C0000000' });
        expect(done).toEqual({ outcome: 'unwind', stages: [{ stageId: STAGE, state: 'unwound' }] });
        expect(listing().quantity_claimed).toBe(0);
    });
});

describe('the listing stock counter survives concurrency', () => {
    it('two contracts accepted at once both count against the listing', async () => {
        // quantity_claimed was read-modify-write, so the second accept wrote back a
        // value computed from the pre-first-accept read and the first reservation
        // vanished. The listing then never reached its quantity and never closed.
        h.rows = {
            marketplace_contracts: [
                contractRow({ id: 'c-1', quantity: 3 }),
                contractRow({ id: 'c-2', quantity: 4 }),
            ],
            marketplace_listings: [listingRow({ quantity: 10 })],
            marketplace_listing_considerations: [],
            marketplace_contract_considerations: [],
            marketplace_contract_milestones: [],
        };

        await Promise.all([
            acceptMarketplaceContract('c-1', SELLER, ORG),
            acceptMarketplaceContract('c-2', SELLER, ORG),
        ]);

        expect(listing().quantity_claimed).toBe(7);
    });

    it('closes the listing when the reservations fill it', async () => {
        seed({ quantity: 10 }, { quantity: 10 });
        await acceptMarketplaceContract(CONTRACT, SELLER, ORG);
        expect(listing().quantity_claimed).toBe(10);
        expect(listing().status).toBe('closed');
    });

    it('reopens a listing the auto-close had closed', async () => {
        seed({ status: 'accepted', quantity: 10 }, { quantity: 10, quantity_claimed: 10, status: 'closed' });
        await cancelMarketplaceContract(CONTRACT, BUYER, ORG, 'no longer needed');
        expect(listing().quantity_claimed).toBe(0);
        expect(listing().status).toBe('active');
    });

    it('never drives the counter negative', async () => {
        seed({ status: 'accepted', quantity: 5 }, { quantity: 10, quantity_claimed: 2 });
        await cancelMarketplaceContract(CONTRACT, BUYER, ORG, 'no longer needed');
        expect(listing().quantity_claimed).toBe(0);
    });
});

// ---------------------------------------------------------------------------
// The listing's free text
// ---------------------------------------------------------------------------
describe('listing free text is bounded', () => {
    const baseInput = {
        kind: 'item' as const, listingType: 'sell' as const, categoryId: 1,
        title: 'A ship', quantity: 1, visibility: 'internal' as const,
    };

    beforeEach(() => { h.rows = { marketplace_listings: [], marketplace_listing_considerations: [] }; });

    it('clamps title, description and location', async () => {
        await createMarketplaceListing({
            ...baseInput,
            title: 'T'.repeat(500),
            description: 'D'.repeat(20_000),
            location: 'L'.repeat(500),
        }, SELLER, ORG);

        const row = h.rows.marketplace_listings[0];
        expect((row.title as string).length).toBe(150);
        expect((row.description as string).length).toBe(4000);
        expect((row.location as string).length).toBe(120);
    });

    it('caps the tag COUNT and each tag\'s length, and de-duplicates', async () => {
        // A text[] with no bound of its own multiplies: 10k tags of 10k chars each
        // ride every browse response.
        await createMarketplaceListing({
            ...baseInput,
            tags: [...Array.from({ length: 200 }, (_, i) => `tag-${i}`), 'X'.repeat(500)],
        }, SELLER, ORG);

        const tags = h.rows.marketplace_listings[0].tags as string[];
        expect(tags).toHaveLength(20);
        expect(tags.every(t => t.length <= 40)).toBe(true);
    });

    it('de-duplicates case-insensitively and drops blanks', async () => {
        await createMarketplaceListing({
            ...baseInput,
            tags: ['Cargo', 'cargo', '  CARGO  ', '', '   ', 'mining'],
        }, SELLER, ORG);
        expect(h.rows.marketplace_listings[0].tags).toEqual(['Cargo', 'mining']);
    });

    it('still stores an ordinary listing verbatim', async () => {
        await createMarketplaceListing({
            ...baseInput, title: '  Aurora MR  ', description: ' clean ', location: 'Port Olisar',
            tags: ['starter', 'ship'],
        }, SELLER, ORG);
        const row = h.rows.marketplace_listings[0];
        expect(row.title).toBe('Aurora MR');
        expect(row.description).toBe('clean');
        expect(row.location).toBe('Port Olisar');
        expect(row.tags).toEqual(['starter', 'ship']);
    });

    it('applies the same caps on UPDATE — otherwise it is the same write one call later', async () => {
        h.rows.marketplace_listings = [listingRow()];
        await updateMarketplaceListing(LISTING, {
            title: 'T'.repeat(500),
            description: 'D'.repeat(20_000),
            location: 'L'.repeat(500),
            tags: Array.from({ length: 200 }, (_, i) => `t${i}`),
        }, ORG, SELLER, false);

        const row = listing();
        expect((row.title as string).length).toBe(150);
        expect((row.description as string).length).toBe(4000);
        expect((row.location as string).length).toBe(120);
        expect(row.tags).toHaveLength(20);
    });

    it('an empty description or location is null, not an empty string', async () => {
        await createMarketplaceListing({ ...baseInput, description: '   ', location: '' }, SELLER, ORG);
        const row = h.rows.marketplace_listings[0];
        expect(row.description).toBeNull();
        expect(row.location).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// One open proposal per proposer per listing
// ---------------------------------------------------------------------------
// marketplace:propose is a member permission, and every proposal writes a contract
// row plus a push notification to the other party. Nothing stopped the same member
// proposing against the same listing repeatedly, so a script could fill a seller's
// contract list — and their device — with hundreds of identical pending offers,
// each of which has to be cancelled by hand.
describe('a member cannot spam proposals against one listing', () => {
    beforeEach(() => {
        h.rows = {
            marketplace_contracts: [],
            marketplace_listings: [listingRow({ quantity: 10, quantity_claimed: 0 })],
            marketplace_listing_considerations: [],
            marketplace_contract_considerations: [],
            marketplace_contract_milestones: [],
        };
    });

    const propose = () => proposeMarketplaceContract({ listingId: LISTING, quantity: 1 }, BUYER, ORG);

    it('accepts the first proposal', async () => {
        await expect(propose()).resolves.toBeDefined();
        expect(h.rows.marketplace_contracts).toHaveLength(1);
    });

    it('REFUSES a second while the first is still pending', async () => {
        await propose();
        await expect(propose()).rejects.toThrow(/already have a pending proposal/i);
        expect(h.rows.marketplace_contracts).toHaveLength(1);
    });

    it('allows a fresh proposal once the previous one is no longer pending', async () => {
        // Scoped to 'proposed' on purpose: an accepted, cancelled or completed
        // contract is no longer competing for the seller's attention, and a repeat
        // customer proposing again is legitimate.
        await propose();
        h.rows.marketplace_contracts[0].status = 'cancelled';
        await expect(propose()).resolves.toBeDefined();
        expect(h.rows.marketplace_contracts).toHaveLength(2);
    });

    it('does not block a DIFFERENT member from proposing on the same listing', async () => {
        await propose();
        await expect(proposeMarketplaceContract({ listingId: LISTING, quantity: 1 }, 30, ORG))
            .resolves.toBeDefined();
        expect(h.rows.marketplace_contracts).toHaveLength(2);
    });
});

// ---------------------------------------------------------------------------
// A failed warehouse movement must not leave the contract delivered
// ---------------------------------------------------------------------------
// The old comment here accepted the split — "the contract status is already updated but the UI should report the
// warehouse failure" — and that acceptance WAS the defect. A 'delivered' contract whose stock movement never fired
// is not a reporting problem: the buyer's next action is confirmContractReceived, which completes the contract and
// unlocks ratings, while the inventory ledger never moved. The trade settles on paper against stock that was never
// transferred, and the only signal is an error toast the seller can dismiss. The movement, the stage and the status
// are now ONE transaction (036 marketplace_deliver_stage): a refused movement leaves all three where they were, and
// the TypeScript has no status of its own to roll back.
describe('a failed delivery movement leaves the contract where it was', () => {
    it('leaves the status where it was when the stage function fails', async () => {
        seed({ status: 'accepted', warehouse_stock_id: 77 });
        h.rpcFails = true;

        await expect(deliverContractStage(CONTRACT, STAGE, SELLER, ORG)).rejects.toThrow();
        expect(contract().status).toBe('accepted');
        expect(contract().delivered_at ?? null).toBeNull();
        expect(h.rows.marketplace_contract_milestones[0].delivered_at).toBeNull();
    });

    it('in_progress stays in_progress', async () => {
        seed({ status: 'in_progress', warehouse_stock_id: 77 });
        h.rpcFails = true;

        await expect(deliverContractStage(CONTRACT, STAGE, SELLER, ORG)).rejects.toThrow();
        expect(contract().status).toBe('in_progress');
    });

    it('the buyer cannot then complete a trade whose stock never moved', async () => {
        // The consequence, stated directly: without the rollback this succeeds and
        // the contract reaches 'completed'.
        seed({ status: 'accepted', warehouse_stock_id: 77 });
        h.rpcFails = true;
        await expect(deliverContractStage(CONTRACT, STAGE, SELLER, ORG)).rejects.toThrow();

        await expect(confirmContractReceived(CONTRACT, BUYER, ORG)).rejects.toThrow();
        expect(contract().status).toBe('accepted');
    });

    it('a successful delivery answers the function\'s status', async () => {
        seed({ status: 'accepted', warehouse_stock_id: 77 });
        h.rpcAnswer = { data: { stage_id: STAGE, status: 'delivered', warehouse_movement_id: 'move-1', armoury_movement_id: null }, error: null };
        await expect(deliverContractStage(CONTRACT, STAGE, SELLER, ORG)).resolves.toMatchObject({ status: 'delivered' });
    });

    it('a contract with no warehouse link delivers through the same function, and broadcasts no stock', async () => {
        seed({ status: 'accepted', warehouse_stock_id: null });
        h.rpcAnswer = { data: { stage_id: STAGE, status: 'delivered', warehouse_movement_id: null, armoury_movement_id: null }, error: null };
        await expect(deliverContractStage(CONTRACT, STAGE, SELLER, ORG)).resolves.toMatchObject({ stageId: STAGE });
        expect(h.rpcCalls).toEqual(['marketplace_deliver_stage']);
        expect(h.broadcasts).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// Org stock is sold by the org
// ---------------------------------------------------------------------------
// Linking a listing to warehouse stock moves stock through the Marketplace, so it was gated like a warehouse write
// (warehouse:manage). A member listing never gains a stock link at all, whatever its seller holds (LINK_NEEDS_ORG);
// the org lists its own stock (lib/db/marketplace/orgListings.ts), where the warehouse:manage gate now lives
// (tests/marketplaceLinkNeedsOrg.test.ts). An old member link stands, can be re-sent unchanged and dropped, and is
// never added back.
describe('a member listing never gains a stock link (LINK_NEEDS_ORG)', () => {
    const STOCK = 42;

    beforeEach(() => {
        h.rows = {
            marketplace_listings: [],
            marketplace_listing_considerations: [],
            marketplace_contracts: [],
            marketplace_contract_considerations: [],
            marketplace_contract_milestones: [],
            warehouse_stock: [{ id: STOCK, organization_id: ORG }],
            v_warehouse_stock_with_qty: [{ id: STOCK, organization_id: ORG, quantity_on_hand: 1000, quantity_reserved: 0, min_level: null }],
        };
    });

    const listingInput = (over: Record<string, unknown> = {}) => ({
        kind: 'item' as const, listingType: 'sell' as const, categoryId: 1,
        title: 'Cargo', quantity: 5, visibility: 'internal' as const, ...over,
    });

    it('refuses the link in words, and writes no listing', async () => {
        await expect(createMarketplaceListing(listingInput({ warehouseStockId: STOCK }) as never, SELLER, ORG))
            .rejects.toMatchObject({ clientCode: 'LINK_NEEDS_ORG', httpStatus: 409, message: 'Org stock is sold by the org. Choose the org as the seller.' });
        expect(h.rows.marketplace_listings).toEqual([]);
    });

    it('a cross-org stock id gets the same words (nothing is read about it)', async () => {
        h.rows.warehouse_stock = [{ id: STOCK, organization_id: 'other-org' }];
        await expect(createMarketplaceListing(listingInput({ warehouseStockId: STOCK }) as never, SELLER, ORG))
            .rejects.toMatchObject({ clientCode: 'LINK_NEEDS_ORG' });
        expect(h.rows.marketplace_listings).toEqual([]);
    });

    it('an UNLINKED listing is unaffected', async () => {
        await createMarketplaceListing(listingInput() as never, SELLER, ORG);
        expect(h.rows.marketplace_listings).toHaveLength(1);
        expect(h.rows.marketplace_listings[0].warehouse_stock_id).toBeNull();
    });

    it('the create action refuses it even when the dispatcher says the seller holds warehouse:manage', async () => {
        const create = (payload: Record<string, unknown>) =>
            (marketplaceActions as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:create_listing'](payload);
        await expect(create({
            organizationId: ORG, userId: SELLER, kind: 'item', listingType: 'sell', categoryId: 1, title: 'Cargo', quantity: 5,
            visibility: 'internal', warehouseStockId: STOCK, user: { permissions: ['marketplace:list', 'warehouse:manage'] },
        })).rejects.toMatchObject({ clientCode: 'LINK_NEEDS_ORG' });
        expect(h.rows.marketplace_listings).toEqual([]);
    });
});

describe('an old member link stands, unchanged, until it is dropped', () => {
    const STOCK = 42;
    const OTHER_STOCK = 43;
    const LISTING_ID = 'listing-linked';

    beforeEach(() => {
        h.rows = {
            marketplace_listings: [{
                id: LISTING_ID, organization_id: ORG, seller_id: SELLER, by_org: false, kind: 'item',
                listing_type: 'sell', title: 'Cargo', quantity: 5, quantity_claimed: 0,
                status: 'active', warehouse_stock_id: STOCK,
            }],
            marketplace_listing_considerations: [],
            warehouse_stock: [
                { id: STOCK, organization_id: ORG },
                { id: OTHER_STOCK, organization_id: ORG },
            ],
            v_warehouse_stock_with_qty: [
                { id: STOCK, organization_id: ORG, quantity_on_hand: 1000, quantity_reserved: 0, min_level: null },
                { id: OTHER_STOCK, organization_id: ORG, quantity_on_hand: 1000, quantity_reserved: 0, min_level: null },
            ],
        };
    });

    const listing = () => h.rows.marketplace_listings[0];

    it('re-sending the SAME link is a no-op and is allowed', async () => {
        // A caller that re-sends the stored warehouseStockId with another change (v15's edit form did, on every save) must pass, so
        // the owner of an old linked listing could otherwise not change its price.
        await updateMarketplaceListing(LISTING_ID, { title: 'Cheaper cargo', warehouseStockId: STOCK } as never, ORG, SELLER, false);
        expect(listing().title).toBe('Cheaper cargo');
        expect(listing().warehouse_stock_id).toBe(STOCK);
    });

    it('CHANGING the link to a different row is refused in words, and nothing is written', async () => {
        await expect(updateMarketplaceListing(LISTING_ID, { title: 'x', warehouseStockId: OTHER_STOCK } as never, ORG, SELLER, false))
            .rejects.toMatchObject({ clientCode: 'LINK_NEEDS_ORG' });
        expect(listing().warehouse_stock_id).toBe(STOCK);
        expect(listing().title).toBe('Cargo');
    });

    it('a moderator cannot change it on a member listing either', async () => {
        await expect(updateMarketplaceListing(LISTING_ID, { warehouseStockId: OTHER_STOCK } as never, ORG, 99, true))
            .rejects.toMatchObject({ clientCode: 'LINK_NEEDS_ORG' });
        expect(listing().warehouse_stock_id).toBe(STOCK);
    });

    it('UNLINKING is always allowed: it is the escape hatch', async () => {
        await updateMarketplaceListing(LISTING_ID, { warehouseStockId: null } as never, ORG, SELLER, false);
        expect(listing().warehouse_stock_id).toBeNull();
    });

    it('once dropped, the link is never added back', async () => {
        listing().warehouse_stock_id = null;
        await expect(updateMarketplaceListing(LISTING_ID, { warehouseStockId: STOCK } as never, ORG, SELLER, false))
            .rejects.toMatchObject({ clientCode: 'LINK_NEEDS_ORG' });
        expect(listing().warehouse_stock_id).toBeNull();
    });

    it('an edit that never mentions the link is untouched', async () => {
        await updateMarketplaceListing(LISTING_ID, { title: 'Renamed' } as never, ORG, SELLER, false);
        expect(listing().title).toBe('Renamed');
        expect(listing().warehouse_stock_id).toBe(STOCK);
    });
});

// =============================================================================
// The four residual defects the CAS commit left behind
// =============================================================================
describe('cancel drives its compensations from the CAS-confirmed state', () => {
    it('a cancel that read "proposed" but lands on "accepted" is REFUSED, not silently mis-compensated', async () => {
        // Widened to the whole cancellable set, this cancel would commit against the
        // accepted row and then skip releaseListingStock (because its stale read said
        // 'proposed'), leaking quantity_claimed for the life of the listing.
        seed({ status: 'proposed' }, { quantity_claimed: 3 });
        h.beforeContractUpdate = () => { contract().status = 'accepted'; };
        await expect(cancelMarketplaceContract(CONTRACT, SELLER, ORG, 'no longer needed')).rejects.toThrow(/changed while you were working/);
        expect(contract().status, 'the contract must not be cancelled by a mis-pinned CAS').toBe('accepted');
        expect(listing().quantity_claimed, 'the reservation must survive the refused cancel').toBe(3);
    });

    it('a cancel that read "accepted" but lands on "delivered" is REFUSED, so the reversal is not skipped', async () => {
        seed({ status: 'accepted', warehouse_stock_id: 55 }, { quantity_claimed: 3 });
        h.beforeContractUpdate = () => { contract().status = 'delivered'; };
        await expect(cancelMarketplaceContract(CONTRACT, SELLER, ORG, 'no longer needed')).rejects.toThrow(/changed while you were working/);
        expect(h.rpcCalls, 'no compensating movement may fire for a cancel that did not commit').toEqual([]);
    });

    it('A cancel in progress that loses to the last delivery is REFUSED: nothing released, nothing reversed, the delivery stands', async () => {
        // 036's deliver locks the contract row; the cancel's CAS is pinned to the status it read. The delivery that
        // commits first moves in_progress to delivered, and the cancel then matches nothing.
        seed({ status: 'in_progress', warehouse_stock_id: 55 }, { quantity_claimed: 3 });
        h.beforeContractUpdate = () => {
            contract().status = 'delivered';
            contract().delivered_at = '2026-10-23T00:00:00Z';
            h.rows.marketplace_contract_milestones[0].delivered_at = '2026-10-23T00:00:00Z';
        };
        await expect(cancelMarketplaceContract(CONTRACT, BUYER, ORG, 'too slow')).rejects.toThrow(/changed while you were working/);
        expect(contract().status).toBe('delivered');
        expect(contract().cancel_reason ?? null).toBeNull();
        expect(listing().quantity_claimed).toBe(3);
        expect(h.rpcCalls).toEqual([]);
        expect(h.rows.marketplace_contract_milestones[0].unwound_at).toBeNull();
    });

    it('an uncontested cancel from "accepted" still releases the stock', async () => {
        seed({ status: 'accepted' }, { quantity_claimed: 3 });
        await cancelMarketplaceContract(CONTRACT, SELLER, ORG, 'no longer needed');
        expect(contract().status).toBe('cancelled');
        expect(listing().quantity_claimed).toBe(0);
    });

    it('an uncontested cancel from "proposed" releases nothing — it reserved nothing', async () => {
        seed({ status: 'proposed' }, { quantity_claimed: 3 });
        await cancelMarketplaceContract(CONTRACT, SELLER, ORG, 'no longer needed');
        expect(contract().status).toBe('cancelled');
        expect(listing().quantity_claimed, 'a proposal never reserved, so nothing is returned').toBe(3);
    });
});

describe('the milestone auto-advance cannot resurrect a dead contract', () => {
    const tickMilestone = async () => {
        h.rows.marketplace_contract_milestones = [{ id: 1, contract_id: CONTRACT, completed_at: null, completed_by_id: null, title: 'm' }];
        return marketplaceActions['marketplace:toggle_milestone'](
            { milestoneId: 1, contractId: CONTRACT, userId: SELLER, organizationId: ORG } as never,
        );
    };

    it('does NOT bump a contract that was cancelled between the read and the write', async () => {
        seed({ status: 'accepted' });
        h.beforeContractUpdate = () => { contract().status = 'cancelled'; };
        await tickMilestone();
        expect(contract().status, 'a bare UPDATE resurrected this to in_progress').toBe('cancelled');
    });

    it('the milestone tick itself still stands when the advance is skipped', async () => {
        // Zero rows is not an error here: refusing the whole call would report
        // failure for work that already happened.
        seed({ status: 'accepted' });
        h.beforeContractUpdate = () => { contract().status = 'cancelled'; };
        await tickMilestone();
        expect(h.rows.marketplace_contract_milestones[0].completed_at, 'the tick already happened and must stand').not.toBeNull();
    });

    it('DOES bump an uncontested accepted contract', async () => {
        seed({ status: 'accepted' });
        await tickMilestone();
        expect(contract().status).toBe('in_progress');
    });
});

describe('the reservation is the gate, not an afterthought', () => {
    it('REFUSES an accept that would over-commit the listing', async () => {
        // Capacity was only checked when the proposal was written, and a proposal
        // consumes nothing — so two proposals for 8 of 10 both passed that check.
        seed({ status: 'proposed', quantity: 8 }, { quantity: 10, quantity_claimed: 8 });
        await expect(acceptMarketplaceContract(CONTRACT, SELLER, ORG)).rejects.toThrow(/unit\(s\) remaining/);
        expect(contract().status, 'the contract must not commit when the stock cannot').toBe('proposed');
        expect(listing().quantity_claimed, 'and nothing may be reserved').toBe(8);
    });

    it('allows an accept that exactly fills the listing, and closes it', async () => {
        seed({ status: 'proposed', quantity: 2 }, { quantity: 10, quantity_claimed: 8 });
        await acceptMarketplaceContract(CONTRACT, SELLER, ORG);
        expect(listing().quantity_claimed).toBe(10);
        expect(listing().status).toBe('closed');
    });

    it('RELEASES the reservation when the transition loses its race', async () => {
        // Reserving first inverts the failure mode: without the compensation the
        // units stay reserved against a contract that never became accepted, and
        // nothing in the module would ever release them.
        seed({ status: 'proposed' }, { quantity: 10, quantity_claimed: 0 });
        h.beforeContractUpdate = () => { contract().status = 'accepted'; };
        await expect(acceptMarketplaceContract(CONTRACT, SELLER, ORG)).rejects.toThrow(/changed while you were working/);
        expect(listing().quantity_claimed, 'the reservation must be compensated away').toBe(0);
    });
});

describe('a moderator close is not undone by a cancel', () => {
    it('releases the units but leaves a moderator-closed listing closed', async () => {
        seed({ status: 'accepted' }, { status: 'closed', quantity_claimed: 3, moderation_closed_at: '2026-09-01T00:00:00Z' });
        await cancelMarketplaceContract(CONTRACT, SELLER, ORG, 'no longer needed');
        expect(listing().quantity_claimed, 'the units are still returned').toBe(0);
        expect(listing().status, 'but a moderated listing must NOT go back on sale').toBe('closed');
    });

    it('still reopens a listing that only AUTO-closed on depletion', async () => {
        seed({ status: 'accepted' }, { status: 'closed', quantity_claimed: 10, moderation_closed_at: null });
        await cancelMarketplaceContract(CONTRACT, SELLER, ORG, 'no longer needed');
        expect(listing().status).toBe('active');
    });
});

describe('the widened stock read survives a database without the moderation column', () => {
    it('falls back rather than turning every reserve into a silent no-op', async () => {
        // The old read discarded its error, so a 42703 made the row null, tripped the
        // `if (!l) return`, and quietly stopped reserving anything at all.
        h.missingColumns = ['moderation_closed_at'];
        seed({ status: 'proposed' }, { quantity: 10, quantity_claimed: 0 });
        await acceptMarketplaceContract(CONTRACT, SELLER, ORG);
        expect(listing().quantity_claimed, 'the reservation must still land').toBe(3);
        expect(contract().status).toBe('accepted');
    });
});

// ---------------------------------------------------------------------------
// A failed capacity read is a FAILURE, not an absent listing
// ---------------------------------------------------------------------------
// The migration fallback taught adjustListingClaimed to recognise 42703/PGRST204.
// Every OTHER read error still fell through with `listingRow` null, hit the `if
// (!l) return true` written for a deleted listing, and reported to the caller
// that stock had been reserved. acceptMarketplaceContract then sailed past its
// `if (!reserved) throw` and committed the status.
describe('a read failure cannot masquerade as a deleted listing', () => {
    const timeout = () => ({ code: '57014', message: 'canceling statement due to statement timeout' });

    it('REFUSES the accept when the capacity read fails', async () => {
        seed({ status: 'proposed' }, { quantity: 10, quantity_claimed: 0 });
        h.failSelectWhen = (table, cols) =>
            (table === 'marketplace_listings' && cols.includes('quantity_claimed')) ? timeout() : null;

        await expect(acceptMarketplaceContract(CONTRACT, SELLER, ORG)).rejects.toThrow();
        expect(contract().status, 'the contract must not commit on an unread listing').toBe('proposed');
        expect(listing().quantity_claimed, 'and nothing may be reserved').toBe(0);
    });

    it('REFUSES it when the migration FALLBACK read fails too', async () => {
        // Both halves of the fix: the fallback's own error was discarded, so a
        // database mid-migration turned every failed retry into the same false
        // success as the branch above.
        seed({ status: 'proposed' }, { quantity: 10, quantity_claimed: 0 });
        h.missingColumns = ['moderation_closed_at'];
        h.failSelectWhen = (table, cols) =>
            (table === 'marketplace_listings' && cols.includes('quantity_claimed')) ? timeout() : null;

        await expect(acceptMarketplaceContract(CONTRACT, SELLER, ORG)).rejects.toThrow();
        expect(contract().status).toBe('proposed');
        expect(listing().quantity_claimed).toBe(0);
    });

    it('still treats a genuinely ABSENT listing as vacuously satisfied', async () => {
        // The guard-the-guard: the branch above must not swallow the deleted-listing
        // case (contracts.listing_id is ON DELETE SET NULL), which is a real no-op.
        seed({ status: 'proposed' }, { quantity: 10, quantity_claimed: 0 });
        h.rows.marketplace_listings = [];
        await acceptMarketplaceContract(CONTRACT, SELLER, ORG);
        expect(contract().status, 'nothing to reserve is not a failure').toBe('accepted');
    });
});
