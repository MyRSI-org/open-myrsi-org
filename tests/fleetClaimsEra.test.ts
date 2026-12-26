// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// Fleet's open claims read the org's newest live era
// =============================================================================
// The REAL lib/db/fleetReadiness.ts readMaintenance over the constraint-true fleet fake: with Logistics on, the claims block carries the
// newest live era (the eras list's columns), so a claim opened before it can say so; a reversed era is not it; Logistics off, or an era
// read that failed, leaves the key out (no line, never a guess). Nothing is settled or written: the claim and the hull stand as they were.

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    h.db = makeFleetDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OTHER, HULL, A, isoIn, DAY } = W;
const { cache } = await import('../lib/cache');
const { readMaintenance } = await import('../lib/db/fleetReadiness');

const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Row;
const destroyed = (id: number, openedDaysAgo: number) => Object.assign(hull(id), {
    condition: 'destroyed', status: 'Damaged', lent_out: false, in_storage: false, insurance_opened_at: isoIn(-openedDaysAgo * DAY), insurance_due_at: null,
});
const era = (over: Row) => ({ id: 700, organization_id: ORG, number: 2, name: 'Patch 4.1', started_at: isoIn(-5 * DAY), reversed_at: null, ...over });
const logistics = (on: boolean) => { (h.db.tables.organizations.find((o) => o.id === ORG) as Row).features = on ? { logistics: { enabled: true } } : {}; };
const claims = async () => {
    const v = await readMaintenance(ORG, A.officer);
    if (v.claims?.status !== 'ok') throw new Error('claims unread');
    return v.claims;
};

beforeEach(() => {
    W.seedLoanWorld(h.db);
    h.db.tables.org_eras = [];
    cache.clear();
    h.sent = [];
    destroyed(HULL.albatross, 10);
    logistics(true);
});

describe('the claims block reads the era', () => {
    it('with Logistics on: the newest live era of this org, by the eras list\'s columns; a reversed one and another org\'s are not it', async () => {
        h.db.tables.org_eras = [
            era({ id: 701, number: 2, name: 'Patch 4.1' }),
            era({ id: 702, number: 3, name: 'Undone', started_at: isoIn(-1 * DAY), reversed_at: isoIn(-0.5 * DAY) }),
            era({ id: 703, organization_id: OTHER, number: 9, name: 'Theirs', started_at: isoIn(-1 * DAY) }),
        ];
        const c = await claims();
        expect(c.era).toEqual({ number: 2, name: 'Patch 4.1', startedAt: expect.any(String) });
        expect(Date.parse(c.era!.startedAt)).toBeGreaterThan(Date.parse(c.rows[0].openedAt));
        const read = h.db.calls.filter((x) => x.table === 'org_eras');
        expect(read).toHaveLength(1);
        expect(read[0].columns).toBe('id, number, name, started_at, reversed_at');
    });

    it('no live era: null (era 1), and nothing else changes', async () => {
        const c = await claims();
        expect(c.era).toBeNull();
        expect(c.rows.map((r) => r.hull.id)).toEqual([HULL.albatross]);
    });

    it('Logistics off: no era key and no era read', async () => {
        logistics(false);
        h.db.tables.org_eras = [era({})];
        const c = await claims();
        expect('era' in c).toBe(false);
        expect(h.db.calls.some((x) => x.table === 'org_eras')).toBe(false);
    });

    it('an era read that failed leaves the key out; the claims still read (no line, never a guess)', async () => {
        h.db.tables.org_eras = [era({})];
        h.db.failNext.push({ table: 'org_eras', verb: 'select' });
        const c = await claims();
        expect('era' in c).toBe(false);
        expect(c.rows).toHaveLength(1);
    });

    it('no open claim: the era is not read', async () => {
        Object.assign(hull(HULL.albatross), { insurance_opened_at: null, condition: 'flyable', status: 'Active' });
        h.db.tables.org_eras = [era({})];
        const c = await claims();
        expect(c.rows).toEqual([]);
        expect(h.db.calls.some((x) => x.table === 'org_eras')).toBe(false);
    });

    it('a display line only: reading it writes nothing and settles nothing', async () => {
        h.db.tables.org_eras = [era({})];
        const before = JSON.stringify(hull(HULL.albatross));
        await claims();
        expect(JSON.stringify(hull(HULL.albatross))).toBe(before);
        expect(h.db.calls.filter((x) => x.verb !== 'select')).toEqual([]);
        expect(h.sent).toEqual([]);
    });
});
