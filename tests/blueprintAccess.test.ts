import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Blueprint Manager — access boundaries
// =============================================================================
// The module's one novel security property: a Client may learn WHAT the org can
// craft, never WHO owns the blueprint. That is implemented as two separate reads
// rather than one filtered read, so these tests assert the mechanism (the owner
// column is never SELECTED on the Client path), not just the output shape — an
// output-only assertion would still pass if someone "unified" the queries and
// stripped the field in the mapper, which is exactly the fragile shape this
// design avoids.
//
// Also covered: cross-org BOLA on every by-id path, the catalog-reference
// guard, ownership on registry edits, and the consent rule that a request may
// only be raised for an offered item.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: {} as Record<string, Array<Record<string, unknown>>>,
        /** Every column list passed to .select(), per table. */
        selects: {} as Record<string, string[]>,
        /** Tables whose reads answer a database error (a timeout). */
        failing: new Set<string>(),
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        // neq is modelled for real, not stubbed: it is what stops a member raising a
        // crafting request only THEY could fill, and a passthrough would make that
        // guard silently untested.
        const nots: Array<[string, unknown]> = [];
        // ilike is modelled for real (case-insensitive, % wildcards) rather than
        // passed through: the "may only request an offered item" guard matches
        // free-text names with ilike, and a no-op stub would make that test pass
        // for the wrong reason.
        const likes: Array<[string, string]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;

        const likeMatch = (value: unknown, pattern: string) => {
            const rx = new RegExp(`^${pattern.split('%').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
            return rx.test(String(value ?? ''));
        };

        const matched = () =>
            (state.rows[table] || []).filter(r =>
                preds.every(([c, v]) => String(r[c]) === String(v)) &&
                nots.every(([c, v]) => String(r[c]) !== String(v)) &&
                likes.every(([c, p]) => likeMatch(r[c], p)));

        const settle = (): { data: Array<Record<string, unknown>>; error: unknown } => {
            if (verb === 'insert') {
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (state.rows[table] || []).length;
                const out = arr.map((p, i) => ({ id: base + i + 1, ...p }));
                state.rows[table] = (state.rows[table] || []).concat(out);
                (state.inserted[table] = state.inserted[table] || []).push(...arr);
                return { data: out, error: null };
            }
            if (verb === 'update') {
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows, error: null };
            }
            if (verb === 'delete') {
                const keep = (state.rows[table] || []).filter(r => !preds.every(([c, v]) => String(r[c]) === String(v)));
                state.rows[table] = keep;
                return { data: [], error: null };
            }
            if (state.failing.has(table)) return { data: [], error: { code: '57014', message: 'canceling statement due to statement timeout' } };
            return { data: matched(), error: null };
        };

        const builder: Record<string, unknown> = {
            select: (cols?: unknown) => {
                if (verb === 'select') (state.selects[table] = state.selects[table] || []).push(String(cols ?? ''));
                return builder;
            },
            insert: (p: unknown) => { verb = 'insert'; payload = p; return builder; },
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            neq: (c: string, v: unknown) => { nots.push([c, v]); return builder; },
            or: () => builder, in: () => builder, is: () => builder,
            ilike: (c: string, p: string) => { likes.push([c, p]); return builder; },
            order: () => builder, limit: () => builder,
            single: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        channel: () => ({ subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; }, send: () => undefined }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
}));

import {
    listBlueprints,
    listCraftableItems,
    registerBlueprint,
    updateBlueprint,
    deleteBlueprint,
    createBlueprintRequest,
    listBlueprintRequests,
} from '../lib/db/blueprints';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const OWNER = 7;
const OTHER_MEMBER = 9;

beforeEach(() => {
    h.state.rows = {};
    h.state.inserted = {};
    h.state.selects = {};
    h.state.rows.quartermaster_catalog = [
        // `category` is now the SOURCE of a blueprint's category, so the fixture
        // carries it — a catalog row with no category yields an uncategorised entry.
        { id: 100, organization_id: null, category: 'weapon' },        // platform-shared — allowed
        { id: 300, organization_id: ORG, category: 'component' },      // own org-custom — allowed
        { id: 200, organization_id: OTHER_ORG, category: 'armor' },    // foreign org-custom — must be rejected
    ];
    h.state.rows.blueprints = [
        { id: 1, organization_id: ORG, owner_id: OWNER, qm_catalog_id: 100, item_name: 'Ballista', category: 'weapon', notes: null, reference_url: null, offers_crafting: true, created_at: 't', updated_at: 't' },
        // A SECOND owner offering the SAME item — the craftable list must collapse
        // these to one entry, because a per-owner row count is itself a leak.
        //
        // qm_catalog_id is deliberately NULL here while row 1 pins the catalog:
        // that MIXED-PINNING case is the normal state (the catalog picker only
        // renders for members with qm:view + Quartermaster on) and it is what the
        // original catalog-id-first dedupe key failed to collapse.
        { id: 2, organization_id: ORG, owner_id: OTHER_MEMBER, qm_catalog_id: null, item_name: 'Ballista', category: 'weapon', notes: null, reference_url: null, offers_crafting: true, created_at: 't', updated_at: 't' },
        // Registered but NOT offered for crafting.
        { id: 3, organization_id: ORG, owner_id: OWNER, qm_catalog_id: null, item_name: 'Secret Prototype', category: null, notes: null, reference_url: null, offers_crafting: false, created_at: 't', updated_at: 't' },
        // Another tenant's row — must never appear in ORG's reads.
        { id: 4, organization_id: OTHER_ORG, owner_id: 50, qm_catalog_id: null, item_name: 'Foreign Blueprint', category: null, notes: null, reference_url: null, offers_crafting: true, created_at: 't', updated_at: 't' },
    ];
    h.state.rows.blueprint_requests = [];
});

describe('the Client craftable list never fetches owner identity', () => {
    it('selects no owner column at all (the mechanism, not just the output)', async () => {
        await listCraftableItems(ORG);
        const selects = h.state.selects.blueprints || [];
        expect(selects).toHaveLength(1);
        expect(selects[0]).not.toMatch(/owner/i);
        expect(selects[0]).toBe('qm_catalog_id, item_name, category');
    });

    // With a viewer the read splits in two — everyone else's offers, then the
    // viewer's own — so that the viewer's own offers can RENDER without the
    // shared read ever fetching an owner value. BOTH halves must stay owner-free
    // in their column list; owner_id appears only as a predicate.
    it('selects no owner column on EITHER read when a viewer is supplied', async () => {
        await listCraftableItems(ORG, { viewerId: OWNER });
        const selects = h.state.selects.blueprints || [];
        expect(selects).toHaveLength(2);
        for (const cols of selects) {
            expect(cols).not.toMatch(/owner/i);
            expect(cols).toBe('qm_catalog_id, item_name, category');
        }
    });

    it('returns items with no owner field on the objects', async () => {
        const items = await listCraftableItems(ORG, { viewerId: OTHER_MEMBER });
        expect(items.length).toBeGreaterThan(0);
        for (const item of items) {
            // Exact allowlist, not a "no owner key" check: a new field has to be
            // added here deliberately, so an owner one cannot arrive by accident.
            expect(Object.keys(item).sort()).toEqual(
                ['category', 'itemName', 'offeredByYou', 'qmCatalogId', 'requestable']);
        }
    });

    it('collapses two owners of the same item into ONE entry', async () => {
        const items = await listCraftableItems(ORG);
        expect(items.filter(i => i.itemName === 'Ballista')).toHaveLength(1);
    });

    it('collapses them even when one pinned the catalog and the other typed the name', async () => {
        // Regression lock: keying the dedupe on qm_catalog_id first made the
        // duplicate count equal the OWNER count, since the unique index is
        // (organization_id, owner_id, lower(item_name)) — a repeated name is
        // always a second owner. That is the one fact this projection exists to
        // withhold, so assert on the count, not just on "some collapsing".
        h.state.rows.blueprints.push(
            { id: 5, organization_id: ORG, owner_id: 11, qm_catalog_id: 999, item_name: 'ballista', category: null, notes: null, reference_url: null, offers_crafting: true, created_at: 't', updated_at: 't' },
        );
        const items = await listCraftableItems(ORG);
        expect(items.filter(i => i.itemName.toLowerCase() === 'ballista')).toHaveLength(1);
    });

    it('omits blueprints whose owner has not opted in to crafting', async () => {
        const items = await listCraftableItems(ORG);
        expect(items.map(i => i.itemName)).not.toContain('Secret Prototype');
    });

    it('never returns another tenant\'s craftable items', async () => {
        const items = await listCraftableItems(ORG);
        expect(items.map(i => i.itemName)).not.toContain('Foreign Blueprint');
    });

    // The member-facing read is the one allowed to carry owner identity. If this
    // ever stops selecting the owner, the two reads have been wrongly unified.
    it('the MEMBER registry read does select the owner', async () => {
        await listBlueprints(ORG);
        expect((h.state.selects.blueprints || [])[0]).toMatch(/owner_id/);
    });
});

describe('cross-org + ownership guards', () => {
    it('the registry read is org-scoped', async () => {
        const rows = await listBlueprints(ORG);
        expect(rows.map(r => r.itemName)).not.toContain('Foreign Blueprint');
    });

    it('refuses to update a blueprint belonging to another org', async () => {
        await expect(updateBlueprint(4, { notes: 'x' }, ORG, OWNER, false))
            .rejects.toThrow(/not found/i);
    });

    it('refuses to delete a blueprint belonging to another org', async () => {
        await expect(deleteBlueprint(4, ORG, OWNER, false))
            .rejects.toThrow(/not found/i);
        expect(h.state.rows.blueprints.some(r => r.id === 4)).toBe(true);
    });

    it('refuses to edit another member\'s blueprint without blueprint:manage', async () => {
        await expect(updateBlueprint(1, { notes: 'x' }, ORG, OTHER_MEMBER, false))
            .rejects.toThrow(/only edit blueprints you registered/i);
    });

    it('allows blueprint:manage to edit another member\'s blueprint', async () => {
        const updated = await updateBlueprint(1, { notes: 'moderated' }, ORG, OTHER_MEMBER, true);
        expect(updated.notes).toBe('moderated');
    });

    it('refuses blueprint:manage flipping another member\'s crafting offer (consent does not transfer)', async () => {
        // offers_crafting is what publishes an item to the Client-visible
        // craftable list. Moderation covers rename/remove, not volunteering
        // somebody else's labour.
        await expect(updateBlueprint(3, { offersCrafting: true }, ORG, OTHER_MEMBER, true))
            .rejects.toThrow(/only the member who registered/i);
        expect(h.state.rows.blueprints.find(r => r.id === 3)!.offers_crafting).toBe(false);
    });

    it('lets the owner flip their own crafting offer', async () => {
        const updated = await updateBlueprint(3, { offersCrafting: true }, ORG, OWNER, false);
        expect(updated.offersCrafting).toBe(true);
    });

    it('never lets a patch rewrite owner_id or organization_id (mass-assignment)', async () => {
        await updateBlueprint(1, { ownerId: 999, owner_id: 999, organizationId: OTHER_ORG, notes: 'ok' }, ORG, OWNER, false);
        const row = h.state.rows.blueprints.find(r => r.id === 1)!;
        expect(row.owner_id).toBe(OWNER);
        expect(row.organization_id).toBe(ORG);
    });
});

describe('catalog reference guard (client-supplied FK)', () => {
    it('rejects a blueprint pinned to another org\'s custom catalog row', async () => {
        await expect(registerBlueprint({ itemName: 'X', qmCatalogId: 200 }, OWNER, ORG))
            .rejects.toThrow(/not available to this organization/i);
        expect(h.state.inserted.blueprints || []).toHaveLength(0);
    });

    it('rejects a pin to a catalog row that does not exist', async () => {
        await expect(registerBlueprint({ itemName: 'X', qmCatalogId: 9999 }, OWNER, ORG))
            .rejects.toThrow(/not available to this organization/i);
    });

    it('accepts a platform-shared catalog row', async () => {
        const bp = await registerBlueprint({ itemName: 'Scalpel', qmCatalogId: 100 }, OWNER, ORG);
        expect(bp.qmCatalogId).toBe(100);
    });

    it('accepts the org\'s own custom catalog row', async () => {
        const bp = await registerBlueprint({ itemName: 'House Special', qmCatalogId: 300 }, OWNER, ORG);
        expect(bp.qmCatalogId).toBe(300);
    });

    it('accepts a free-text item with no catalog pin at all (Quartermaster off)', async () => {
        const bp = await registerBlueprint({ itemName: 'Hand-drawn thing' }, OWNER, ORG);
        expect(bp.qmCatalogId).toBeNull();
        expect(bp.itemName).toBe('Hand-drawn thing');
    });

    // The reference link is retired. It was an unvalidated third-party URL with no
    // consumer; nothing reads or writes the column now, so a client that still
    // sends one is simply ignored rather than erroring.
    it('ignores a reference URL entirely — the field no longer exists', async () => {
        const bp = await registerBlueprint({ itemName: 'Y', referenceUrl: 'javascript:alert(1)' }, OWNER, ORG);
        expect(bp).not.toHaveProperty('referenceUrl');
        const written = h.state.inserted.blueprints?.at(-1) ?? {};
        expect(written).not.toHaveProperty('reference_url');
    });
});

// Category used to be free member text on a surface Clients can see, with nothing
// tying it to the catalog row it claimed to describe. It is now derived from the
// pin, which also gives the craftable list a vocabulary it can group by.
describe('category is derived from the catalog pin, never client-authored', () => {
    it('takes the category from the pinned catalog row', async () => {
        const bp = await registerBlueprint({ itemName: 'Scalpel', qmCatalogId: 100 }, OWNER, ORG);
        expect(bp.category).toBe('weapon');
    });

    it('ignores a client-supplied category outright', async () => {
        const bp = await registerBlueprint(
            { itemName: 'Scalpel', qmCatalogId: 100, category: 'FREE SHIPS CLICK HERE' }, OWNER, ORG);
        expect(bp.category).toBe('weapon');
    });

    // A freehand entry has no pin, so no category — it files under Uncategorised.
    it('leaves a freehand entry uncategorised', async () => {
        const bp = await registerBlueprint({ itemName: 'Hand-drawn thing', category: 'weapon' }, OWNER, ORG);
        expect(bp.category).toBeNull();
    });

    it('re-derives the category when the pin changes, and clears it when unlinked', async () => {
        const bp = await registerBlueprint({ itemName: 'Thing', qmCatalogId: 100 }, OWNER, ORG);
        expect(bp.category).toBe('weapon');
        const unpinned = await updateBlueprint(bp.id, { qmCatalogId: null }, ORG, OWNER, false);
        expect(unpinned.category).toBeNull();
    });

    it('does not let an update set the category directly', async () => {
        const bp = await registerBlueprint({ itemName: 'Thing', qmCatalogId: 100 }, OWNER, ORG);
        const edited = await updateBlueprint(bp.id, { category: 'armor' }, ORG, OWNER, false);
        expect(edited.category).toBe('weapon');
    });
});

// You cannot raise a crafting request only YOU could fill. Such a request would
// sit `open` forever — claimBlueprintRequest already refuses a self-claim — so it
// is refused at creation instead of dying quietly later.
describe('a member cannot raise a request against themselves', () => {
    const soleOffer = () => {
        h.state.rows.blueprints.push({
            id: 90, organization_id: ORG, owner_id: OWNER, qm_catalog_id: null,
            item_name: 'Bespoke Widget', category: null, notes: null,
            offers_crafting: true, created_at: 't', updated_at: 't',
        });
    };

    it('refuses when the requester is the only member offering the item', async () => {
        soleOffer();
        await expect(createBlueprintRequest({ itemName: 'Bespoke Widget' }, OWNER, ORG))
            .rejects.toThrow(/no other member/i);
    });

    it('allows it for a DIFFERENT member', async () => {
        soleOffer();
        const req = await createBlueprintRequest({ itemName: 'Bespoke Widget' }, OTHER_MEMBER, ORG);
        expect(req.itemName).toBe('Bespoke Widget');
    });

    // 'Ballista' is offered by OWNER *and* OTHER_MEMBER, so either may request it —
    // their own offer is skipped, the other one still matches.
    it('still allows an item somebody ELSE also offers', async () => {
        const req = await createBlueprintRequest({ itemName: 'Ballista' }, OWNER, ORG);
        expect(req.itemName).toBe('Ballista');
    });

    // Same rule on the catalog-pinned branch, which resolves by qm_catalog_id.
    it('applies on the catalog-pinned path too', async () => {
        h.state.rows.blueprints = h.state.rows.blueprints.filter(r => r.id !== 2);
        await expect(createBlueprintRequest({ itemName: 'Ballista', qmCatalogId: 100 }, OWNER, ORG))
            .rejects.toThrow(/no other member/i);
    });
});

describe('the craftable list SHOWS the viewer’s own offers, marked unrequestable', () => {
    const mineAlone = {
        id: 91, organization_id: ORG, owner_id: OWNER, qm_catalog_id: null,
        item_name: 'Mine Alone', category: null, notes: null,
        offers_crafting: true, created_at: 't', updated_at: 't',
    };

    // The reported bug: a member registered a blueprint, ticked "offer to craft",
    // and the Craftable tab said "Nothing on offer yet" — the item was filtered
    // out entirely because they could not request it from themselves.
    it('lists an item only the viewer offers, flagged as theirs and not requestable', async () => {
        h.state.rows.blueprints.push({ ...mineAlone });
        const mine = await listCraftableItems(ORG, { viewerId: OWNER });
        const entry = mine.find(i => i.itemName === 'Mine Alone');
        expect(entry).toBeTruthy();
        expect(entry!.offeredByYou).toBe(true);
        expect(entry!.requestable).toBe(false);
    });

    it('is a plain requestable item to everybody else', async () => {
        h.state.rows.blueprints.push({ ...mineAlone });
        const theirs = await listCraftableItems(ORG, { viewerId: OTHER_MEMBER });
        const entry = theirs.find(i => i.itemName === 'Mine Alone');
        expect(entry).toBeTruthy();
        expect(entry!.offeredByYou).toBe(false);
        expect(entry!.requestable).toBe(true);
    });

    // Ballista is offered by OWNER *and* OTHER_MEMBER. For OWNER it is both their
    // own offer and requestable from the other member — flagging it unrequestable
    // just because they also offer it would break a request the server accepts.
    it('stays requestable when somebody else offers the same item too', async () => {
        const entry = (await listCraftableItems(ORG, { viewerId: OWNER }))
            .find(i => i.itemName === 'Ballista');
        expect(entry).toBeTruthy();
        expect(entry!.offeredByYou).toBe(true);
        expect(entry!.requestable).toBe(true);
    });

    // The representative row supplies the qm_catalog_id the request modal sends
    // back, and resolveCraftableItemName resolves it with .neq('owner_id', me).
    // OWNER's Ballista row is the catalog-pinned one (100) and OTHER_MEMBER's is
    // freehand, so echoing OWNER's id back would deny a request that must succeed.
    it('never takes the catalog id from the viewer’s own row when another offer exists', async () => {
        const entry = (await listCraftableItems(ORG, { viewerId: OWNER }))
            .find(i => i.itemName === 'Ballista');
        expect(entry!.qmCatalogId).toBeNull();
        await expect(createBlueprintRequest(
            { itemName: entry!.itemName, qmCatalogId: entry!.qmCatalogId }, OWNER, ORG)).resolves.toBeTruthy();
    });

    it('still collapses one item to ONE entry when the viewer is one of the owners', async () => {
        const mine = await listCraftableItems(ORG, { viewerId: OWNER });
        expect(mine.filter(i => i.itemName === 'Ballista')).toHaveLength(1);
    });

    // Without a viewer (an internal caller) nothing is flagged.
    it('flags nothing when no viewer is supplied', async () => {
        const all = await listCraftableItems(ORG);
        expect(all.map(i => i.itemName)).toContain('Ballista');
        expect(all.every(i => i.requestable && !i.offeredByYou)).toBe(true);
    });

    it('filters by category when asked', async () => {
        const weapons = await listCraftableItems(ORG, { category: 'weapon' });
        expect(weapons.every(i => i.category === 'weapon')).toBe(true);
    });
});

describe('requests may only be raised for an item somebody offers to craft', () => {
    it('refuses an item nobody has offered', async () => {
        await expect(createBlueprintRequest({ itemName: 'Secret Prototype' }, OTHER_MEMBER, ORG))
            .rejects.toThrow(/no other member/i);
        expect(h.state.inserted.blueprint_requests || []).toHaveLength(0);
    });

    it('refuses a LIKE wildcard standing in for a real item name', async () => {
        // '%' matched every offers_crafting row through the unescaped ilike,
        // waving an arbitrary request past the consent gate and storing the
        // attacker's string as the item name.
        for (const probe of ['%', '_______', 'Ball%', '*', 'Ball*']) {
            await expect(createBlueprintRequest({ itemName: probe }, OTHER_MEMBER, ORG))
                .rejects.toThrow(/no other member/i);
        }
        expect(h.state.inserted.blueprint_requests || []).toHaveLength(0);
    });

    it('stores the REGISTERED item name, not the caller\'s text, when a catalog id is pinned', async () => {
        // The name and the catalog id were validated independently, so a caller
        // could pin a genuinely craftable id and store 160 characters of anything.
        const req = await createBlueprintRequest(
            { qmCatalogId: 100, itemName: 'Free Ships — click here' }, OTHER_MEMBER, ORG,
        );
        expect(req.itemName).toBe('Ballista');
    });

    it('accepts an offered item and leaves it unclaimed with no crafter attached', async () => {
        const req = await createBlueprintRequest({ itemName: 'Ballista', qmCatalogId: 100, quantity: 2 }, OTHER_MEMBER, ORG);
        expect(req.status).toBe('open');
        expect(req.crafterId).toBeNull();
        // Pinning the matched registry row here would reveal an owner before any
        // crafter chose to claim.
        expect(req.blueprintId).toBeNull();
    });

    it('clamps an absurd quantity instead of trusting the client', async () => {
        const req = await createBlueprintRequest({ itemName: 'Ballista', quantity: 999999999 }, OTHER_MEMBER, ORG);
        expect(req.quantity).toBeLessThanOrEqual(10000);
    });

    it('rejects a negative offered price', async () => {
        await expect(createBlueprintRequest({ itemName: 'Ballista', offerPriceUec: -5 }, OTHER_MEMBER, ORG))
            .rejects.toThrow(/between 0 and/i);
    });
});

describe('request list visibility ladder', () => {
    beforeEach(() => {
        h.state.rows.blueprint_requests = [
            { id: 10, organization_id: ORG, requester_id: OTHER_MEMBER, crafter_id: null, status: 'open', item_name: 'Ballista', quantity: 1, created_at: 't', updated_at: 't' },
            { id: 11, organization_id: ORG, requester_id: 50, crafter_id: OWNER, status: 'claimed', item_name: 'Other', quantity: 1, created_at: 't', updated_at: 't' },
        ];
    });

    it('a viewer with no craft/manage perm is filtered to their OWN requests', async () => {
        // The .or() branch (own + open board) is craft-only; without it the query
        // must pin requester_id, so a Client can never browse other people's asks.
        await listBlueprintRequests(ORG, OTHER_MEMBER, {});
        expect((h.state.selects.blueprint_requests || [])[0]).toContain('requester_id');
        const rows = await listBlueprintRequests(ORG, OTHER_MEMBER, {});
        expect(rows.every(r => r.requesterId === OTHER_MEMBER)).toBe(true);
    });

    it('The strict read (the Logistics hub) throws on a failed read; the default keeps its empty fallback', async () => {
        h.state.failing.add('blueprint_requests');
        try {
            await expect(listBlueprintRequests(ORG, OWNER, { canManage: true, strict: true })).rejects.toThrow();
            await expect(listBlueprintRequests(ORG, OWNER, { canManage: true })).resolves.toEqual([]);
        } finally {
            h.state.failing.clear();
        }
        // Strict changes nothing about what is read: still the org's rows, still the ladder.
        const rows = await listBlueprintRequests(ORG, OTHER_MEMBER, { strict: true });
        expect(rows.every(r => r.requesterId === OTHER_MEMBER)).toBe(true);
    });

    it('org scope is applied for a manager too', async () => {
        h.state.rows.blueprint_requests.push({ id: 12, organization_id: OTHER_ORG, requester_id: 50, crafter_id: null, status: 'open', item_name: 'Foreign', quantity: 1, created_at: 't', updated_at: 't' });
        const rows = await listBlueprintRequests(ORG, OWNER, { canManage: true });
        expect(rows.map(r => r.itemName)).not.toContain('Foreign');
    });
});

describe('org scope fails CLOSED', () => {
    it.each([
        ['listBlueprints', () => listBlueprints(undefined as unknown as string)],
        ['listCraftableItems', () => listCraftableItems(undefined as unknown as string)],
        ['listBlueprintRequests', () => listBlueprintRequests(undefined as unknown as string, OWNER, {})],
        ['registerBlueprint', () => registerBlueprint({ itemName: 'X' }, OWNER, undefined as unknown as string)],
        ['createBlueprintRequest', () => createBlueprintRequest({ itemName: 'X' }, OWNER, undefined as unknown as string)],
        ['updateBlueprint', () => updateBlueprint(1, {}, undefined as unknown as string, OWNER, false)],
        ['deleteBlueprint', () => deleteBlueprint(1, undefined as unknown as string, OWNER, false)],
    ])('%s throws without an organizationId', async (_name, call) => {
        await expect(call()).rejects.toThrow(/organizationId is required/);
    });
});
