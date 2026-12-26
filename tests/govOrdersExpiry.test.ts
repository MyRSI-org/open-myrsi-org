import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';
import type { GovTick } from '../lib/sweeps';

// =============================================================================
// Order expiry is a READ, recorded by the clock; the edit and revoke guards hold
// =============================================================================
// Before: listGovernmentOrders UPDATEd stale orders to `expired` on every page read (a write on a GET, its error
// dropped), the by-id read never applied expiry at all (so the detail showed `active` while the list said `expired`),
// `patch.status: 'active'` walked past the edit guard on an active, expired or revoked order, and a revoke racing an
// expiry overwrote it to `revoked`. Now every reader projects `expired` for an active order past `expires_at` without
// writing (the strict orders reader's read-time status is pinned in tests/govReadsHonest.test.ts), the clock records
// it, and the writers carry their status.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    broadcasts: [] as Array<{ org: unknown; event: string }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        broadcastToOrg: (org: unknown, event: string) => { h.broadcasts.push({ org, event }); return Promise.resolve(); },
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const orders = await import('../lib/db/government/orders');
const { tickOrders } = await import('../lib/db/government/govClock');
const { orderStatusAt } = await import('../lib/governmentReadTime');
const notifications = await import('../lib/db/notifications');

const ORG = 'org-1';
const AUTHOR = 5;
const DAY = 86_400_000;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

const order = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Order ${id}`, body: 'Body', status: 'active', issuer_user_id: AUTHOR, issuer_position_id: 3,
    effective_at: iso(NOW - 10 * DAY), expires_at: null, issued_at: iso(NOW - 10 * DAY), created_at: iso(NOW - 10 * DAY), ...over,
});

beforeEach(() => {
    h.db = makeGovDb({
        government_orders: [
            order('o-past', { expires_at: iso(NOW - DAY) }),
            order('o-future', { expires_at: iso(NOW + DAY) }),
            order('o-forever'),
            order('o-draft', { status: 'draft', issued_at: null }),
            order('o-revoked', { status: 'revoked' }),
            order('o-other-org', { organization_id: 'org-2', expires_at: iso(NOW - DAY) }),
        ],
        government_positions: [
            { id: 3, organization_id: ORG, name: 'Chancellor', icon: null, can_issue_orders: true },
            { id: 4, organization_id: ORG, name: 'Marshal', icon: null, can_issue_orders: true },
        ],
        // The author holds the drafts' office (Chancellor, id 3) through a live, open-ended seat.
        government_position_holders: [
            { id: 1, organization_id: ORG, position_id: 3, user_id: AUTHOR, started_at: iso(NOW - 20 * DAY), ended_at: null, term_ends_at: null },
        ],
        users: [],
    });
    h.broadcasts = [];
    vi.mocked(notifications.notify).mockClear();
});

const tick = (over: Partial<GovTick> = {}): GovTick & { lines: unknown[] } => {
    const lines: unknown[] = [];
    return {
        organizationId: ORG, job: 'government_windows', nowIso: iso(NOW), watchingSince: iso(NOW - DAY), firstWatchedAt: iso(NOW - 30 * DAY),
        deadlineMs: Date.now() + 60_000, log: (e) => { lines.push(e); }, lines, ...over,
    };
};

describe('orderStatusAt', () => {
    it('only an ACTIVE order with a passed expiry reads expired', () => {
        expect(orderStatusAt({ status: 'active', expires_at: iso(NOW - 1) }, NOW)).toBe('expired');
        expect(orderStatusAt({ status: 'active', expires_at: iso(NOW) }, NOW)).toBe('expired');
        expect(orderStatusAt({ status: 'active', expires_at: iso(NOW + 1) }, NOW)).toBe('active');
        expect(orderStatusAt({ status: 'active', expires_at: null }, NOW)).toBe('active');
        expect(orderStatusAt({ status: 'revoked', expires_at: iso(NOW - 1) }, NOW)).toBe('revoked');
        expect(orderStatusAt({ status: 'draft', expires_at: iso(NOW - 1) }, NOW)).toBe('draft');
    });
});

describe('the clock records expiry', () => {
    it('records every due active order in this org as expired, sends nothing, and logs each', async () => {
        const t = tick();
        const result = await tickOrders(t);
        expect(result.changed).toBe(true);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-past' })[0].status).toBe('expired');
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-future' })[0].status).toBe('active');
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-forever' })[0].status).toBe('active');
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-revoked' })[0].status).toBe('revoked');
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-other-org' })[0].status).toBe('active');
        expect(t.lines).toEqual([{ subject: 'government_order', recordId: 'o-past', outcome: 'expired' }]);
        expect(notifications.notify).not.toHaveBeenCalled();
        expect(h.broadcasts).toEqual([]);   // the runner broadcasts, not the slice
    });

    it('a second tick finds nothing (idempotent under the fail-open lease)', async () => {
        await tickOrders(tick());
        const t = tick();
        expect(await tickOrders(t)).toEqual({ changed: false });
        expect(t.lines).toEqual([]);
    });

    it('a revoke that lands between the scan and the write is not overwritten', async () => {
        h.db.after = (c) => {
            if (c.table === 'government_orders' && c.verb === 'select') {
                const row = rowsWhere(h.db, 'government_orders', { id: 'o-past' })[0];
                row.status = 'revoked';
            }
        };
        const t = tick();
        expect(await tickOrders(t)).toEqual({ changed: false });
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-past' })[0].status).toBe('revoked');
        expect(t.lines).toEqual([]);
    });

    it('an expiry pushed out between the scan and the write is not recorded', async () => {
        h.db.after = (c) => {
            if (c.table === 'government_orders' && c.verb === 'select') rowsWhere(h.db, 'government_orders', { id: 'o-past' })[0].expires_at = iso(NOW + DAY);
        };
        expect(await tickOrders(tick())).toEqual({ changed: false });
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-past' })[0].status).toBe('active');
    });

    it('works the queue oldest-due first, at most PER_TICK', async () => {
        h.db.tables.government_orders = Array.from({ length: 150 }, (_, i) => order(`q-${String(i).padStart(3, '0')}`, { expires_at: iso(NOW - (200 - i) * 60_000) }));
        const t = tick();
        await tickOrders(t);
        const expired = h.db.tables.government_orders.filter((o) => o.status === 'expired').map((o) => o.id);
        expect(expired).toHaveLength(100);
        expect(expired).toContain('q-000');
        expect(expired).not.toContain('q-149');
    });

    it('does not start past the soft deadline', async () => {
        const t = tick({ deadlineMs: Date.now() - 1 });
        expect(await tickOrders(t)).toEqual({ changed: false });
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-past' })[0].status).toBe('active');
        expect(t.lines).toEqual([{ subject: 'government_order', recordId: null, outcome: 'deferred' }]);
    });

    it('refuses a tick with no org', async () => {
        await expect(tickOrders(tick({ organizationId: '' }))).rejects.toThrow(/organizationId is required/);
        expect(h.db.calls).toEqual([]);
    });
});

describe('the edit guard', () => {
    it("`patch.status: 'active'` no longer rewrites an active, expired or revoked order", async () => {
        for (const id of ['o-future', 'o-past', 'o-revoked']) {
            await expect(orders.updateGovernmentOrder(id, { status: 'active', title: 'Rewritten', expiresAt: null }, AUTHOR, ORG))
                .rejects.toThrow(/cannot be edited/);
            expect(rowsWhere(h.db, 'government_orders', { id })[0].title).toBe(`Order ${id}`);
        }
        expect(h.db.writes()).toEqual([]);
    });

    it('a draft is edited, and publishing it stamps issued_at', async () => {
        await orders.updateGovernmentOrder('o-draft', { title: 'Edited' }, AUTHOR, ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0]).toMatchObject({ title: 'Edited', status: 'draft' });
        await orders.updateGovernmentOrder('o-draft', { status: 'active' }, AUTHOR, ORG);
        const row = rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0];
        expect(row.status).toBe('active');
        expect(typeof row.issued_at).toBe('string');
    });

    // Publishing is issuing: the same live-seat gate create uses.
    const seat = () => rowsWhere(h.db, 'government_position_holders', { id: 1 })[0];
    const refusedPublish = async () => {
        const err = await orders.updateGovernmentOrder('o-draft', { status: 'active' }, AUTHOR, ORG).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        // A 403 in words (a RenderableDenial: the dispatcher answers it, never a 500), audited as a denial.
        expect((err as Error).name).toBe('RenderableDenial');
        expect((err as { httpStatus?: number }).httpStatus).toBe(403);
        expect((err as Error).message).toBe('You need a seat that can issue orders to do that.');
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0]).toMatchObject({ status: 'draft', issued_at: null });
        expect(h.db.writes('government_orders')).toEqual([]);
    };

    it('refuses to publish once the author\'s term has lapsed, recorded or not', async () => {
        seat().term_ends_at = iso(NOW - 1000);
        await refusedPublish();
    });

    it('refuses to publish once the author\'s seat was ended', async () => {
        seat().ended_at = iso(NOW - DAY);
        await refusedPublish();
    });

    it('refuses to publish once the office can no longer issue orders', async () => {
        rowsWhere(h.db, 'government_positions', { id: 3 })[0].can_issue_orders = false;
        await refusedPublish();
    });

    it('refuses to publish a draft in an office the author does not hold, even with another issuing seat', async () => {
        seat().position_id = 4;
        await refusedPublish();
    });

    // gov:issue_orders retired; editing a draft is issuing work, so it needs the live issuing seat too. Deleting your own
    // draft needs none (it confers nothing).
    it('a lapsed author can no longer edit the draft, and may still delete it', async () => {
        seat().term_ends_at = iso(NOW - 1000);
        const err = await orders.updateGovernmentOrder('o-draft', { title: 'Edited' }, AUTHOR, ORG).then(() => null, (e: unknown) => e);
        expect((err as Error).name).toBe('RenderableDenial');
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0]).toMatchObject({ title: 'Order o-draft', status: 'draft' });
        await orders.deleteGovernmentOrder('o-draft', AUTHOR, ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })).toHaveLength(0);
    });

    it('a draft published between the read and the write is not edited', async () => {
        h.db.after = (c) => {
            if (c.table === 'government_orders' && c.verb === 'select') rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0].status = 'active';
        };
        await expect(orders.updateGovernmentOrder('o-draft', { title: 'Late' }, AUTHOR, ORG)).rejects.toThrow(/no longer a draft/);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0].title).toBe('Order o-draft');
    });
});

describe('the revoke guard', () => {
    it('an order past its expiry cannot be revoked, recorded or not', async () => {
        await expect(orders.revokeGovernmentOrder('o-past', 'why', { id: AUTHOR, permissions: [] }, ORG)).rejects.toThrow(/already expired/);
        expect(h.db.writes()).toEqual([]);
    });

    it('an order that expires or is revoked between the read and the write is not overwritten', async () => {
        h.db.after = (c) => {
            if (c.table === 'government_orders' && c.verb === 'select') rowsWhere(h.db, 'government_orders', { id: 'o-future' })[0].status = 'expired';
        };
        await expect(orders.revokeGovernmentOrder('o-future', 'why', { id: AUTHOR, permissions: [] }, ORG)).rejects.toThrow(/no longer in force/);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-future' })[0].status).toBe('expired');
    });

    it('an order whose expiry passes between the read and the write is not revoked (it expired)', async () => {
        h.db.after = (c) => {
            if (c.table === 'government_orders' && c.verb === 'select') rowsWhere(h.db, 'government_orders', { id: 'o-future' })[0].expires_at = iso(NOW - 1000);
        };
        await expect(orders.revokeGovernmentOrder('o-future', 'why', { id: AUTHOR, permissions: [] }, ORG)).rejects.toThrow(/no longer in force/);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-future' })[0].status).toBe('active');
    });

    it('an order in force is revoked with its reason', async () => {
        await orders.revokeGovernmentOrder('o-future', ' Replaced. ', { id: AUTHOR, permissions: [] }, ORG);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-future' })[0]).toMatchObject({ status: 'revoked', revoked_reason: 'Replaced.', revoked_by_user_id: AUTHOR });
    });

    it('a draft published between the read and the delete is not deleted', async () => {
        h.db.after = (c) => {
            if (c.table === 'government_orders' && c.verb === 'select') rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0].status = 'active';
        };
        await expect(orders.deleteGovernmentOrder('o-draft', AUTHOR, ORG)).rejects.toThrow(/Only draft orders/);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })).toHaveLength(1);
    });
});
