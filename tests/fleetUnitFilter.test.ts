// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// The register's list narrowed to one unit's members' hulls (lib/db/fleetReads.ts readUnitRegister), executed against
// the constraint-true fleet fake and its world. Pinned.
//   - org scoping: a unit of another org, or none, is ONE `gone`, and nothing of the register or the unit's members is read;
//   - a restricted unit is refused to an outsider (the unit page's own rule) and read by its lead and its members;
//   - withholding unchanged: every row through projectHull for this viewer (a private hull of a member is never a row, a
//     Client's or a departed member's hull leaves the list), and the private counts and the funnel stay the org's, never
//     counted per unit;
//   - The members unread, the list is `unavailable`, never the org's list and never an empty one.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    /** The unit a viewer sits in, as resolveUnitAccess reads it (its role embed answered here: the fake models no nested embed). */
    viewerUnit: new Map<number, number | null>(),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    h.db = makeFleetDb({
        columns: { units: ['id', 'organization_id', 'name', 'is_restricted', 'leader_id'], users: ['unit_id'] },
        intercept: (call) => {
            if (call.table !== 'users' || !call.columns?.includes('role:roles')) return null;
            const id = call.filters.find(([op, col]) => op === 'eq' && col === 'id')?.[2] as number;
            return { data: [{ unit_id: h.viewerUnit.get(id) ?? null, role: { role_permissions: [] } }], error: null };
        },
    });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const W = await import('./fixtures/fleetWorld');
const { ORG, OTHER, M, HULL, A, PRIVATE_WORDS } = W;
const { cache } = await import('../lib/cache');
const reads = await import('../lib/db/fleetReads');

const RESCUE = 70;
const SHUT = 71;
const THEIRS = 80;
const rows = (t: string): Row[] => h.db.tables[t] ?? [];
const ids = (v: Awaited<ReturnType<typeof reads.readRegister>>) => (v.hulls.status === 'ok' ? v.hulls.rows.map((r) => r.id).sort((a, b) => a - b) : null);
const leaks = (value: unknown, words: readonly string[] = PRIVATE_WORDS) => words.filter((w) => JSON.stringify(value).includes(w));

beforeEach(() => {
    W.seedWorld(h.db);
    cache.clear();
    // Rescue Wing: the owner (ALBATROSS, MERCY, and their private GHOST), a Client (CLIENTSHIP) and a member who left (LEFTOVER).
    // The restricted wing holds the peer (WORKHORSE, and their private HIDDEN), led by the officer.
    h.db.tables.units = [
        { id: RESCUE, organization_id: ORG, name: 'Rescue Wing', is_restricted: false, leader_id: null },
        { id: SHUT, organization_id: ORG, name: 'Quiet Wing', is_restricted: true, leader_id: M.officer },
        { id: THEIRS, organization_id: OTHER, name: 'Their Wing', is_restricted: false, leader_id: null },
    ];
    const unitOf: Record<number, number | null> = { [M.owner]: RESCUE, [M.client]: RESCUE, [M.gone]: RESCUE, [M.peer]: SHUT, [M.other]: THEIRS };
    for (const u of rows('users')) u.unit_id = unitOf[u.id as number] ?? null;
    h.viewerUnit = new Map(Object.entries(unitOf).map(([k, v]) => [Number(k), v]));
    h.viewerUnit.set(M.admin, null);
});

describe('the list narrows to the unit; withholding and the figures are the register\'s', () => {
    it('only the unit\'s members\' hulls, each through projectHull: no private row, no Client\'s or departed hull; the unit named', async () => {
        const whole = await reads.readRegister(ORG, A.officer);
        const answer = await reads.readUnitRegister(ORG, A.officer, RESCUE);
        expect(answer.kind).toBe('ok');
        if (answer.kind !== 'ok') return;
        const view = answer.view;
        expect(ids(view)).toEqual([HULL.albatross, HULL.mercy]);
        expect(view.unit).toEqual({ id: RESCUE, name: 'Rescue Wing' });
        expect(leaks(view)).toEqual([]);
        expect(view.hulls.status === 'ok' && view.hulls.hullsMeta).toEqual({ cap: 10_000, returned: 2, saturated: false, oldestIncludedAt: null });
        // Never per unit: the private counts and the funnel are the whole register's (a unit of one would be per owner).
        expect(view.privateByCapability).toEqual(whole.privateByCapability);
        expect(view.funnel.status === 'ok' && whole.funnel.status === 'ok' && { ...view.funnel, bookedNowIds: [] }).toEqual(whole.funnel.status === 'ok' && { ...whole.funnel, bookedNowIds: [] });
    });

    it('the owner reads their own private hull in it, as the register shows it them; nobody else does', async () => {
        const mine = await reads.readUnitRegister(ORG, A.owner, RESCUE);
        expect(mine.kind === 'ok' && ids(mine.view)).toEqual([HULL.albatross, HULL.ghost, HULL.mercy]);
        const admin = await reads.readUnitRegister(ORG, A.admin, RESCUE);
        expect(admin.kind === 'ok' && ids(admin.view)).toEqual([HULL.albatross, HULL.mercy]);
        expect(admin.kind === 'ok' && leaks(admin.view)).toEqual([]);
    });

    it('An org-owned hull a Client registered (it passes ownerExcluded) is never listed under the Client\'s unit', async () => {
        const ship = rows('user_ships').find((r) => r.id === HULL.clientShip) as Row;
        Object.assign(ship, { org_owned: true, claim_level: 'loanable' });
        const whole = await reads.readRegister(ORG, A.officer);
        // The org's register shows it (an org-owned hull is the org's), so only the unit's member read can leave it out.
        expect(ids(whole)).toContain(HULL.clientShip);
        const answer = await reads.readUnitRegister(ORG, A.officer, RESCUE);
        expect(answer.kind === 'ok' && ids(answer.view)).toEqual([HULL.albatross, HULL.mercy]);
    });

    it('The members unread, the list is unavailable (never the org\'s list, never empty) and the figures still stand', async () => {
        h.db.failNext.push({ table: 'users', verb: 'select' });
        const answer = await reads.readUnitRegister(ORG, A.officer, RESCUE);
        expect(answer.kind).toBe('ok');
        if (answer.kind !== 'ok') return;
        expect(answer.view.hulls).toEqual({ status: 'unavailable' });
        expect(answer.view.funnel.status).toBe('ok');
        expect(answer.view.funnel.status === 'ok' && answer.view.funnel.bookedNowIds).toEqual([]);
    });
});

describe('the unit is this org\'s, and its members are read only by who may read them', () => {
    it('another org\'s unit, or none, is ONE gone, and neither the register nor anyone\'s unit is read', async () => {
        for (const unit of [THEIRS, 999]) {
            h.db.calls = [];
            expect(await reads.readUnitRegister(ORG, A.officer, unit), String(unit)).toEqual({ kind: 'gone' });
            expect(h.db.calls.filter((c) => c.table === 'user_ships' || (c.table === 'users' && c.columns === 'id')), String(unit)).toEqual([]);
        }
        // Their own unit, read from their own org, is theirs.
        const theirs = await reads.readUnitRegister(OTHER, A.other, THEIRS);
        expect(theirs.kind === 'ok' && ids(theirs.view)).toEqual([HULL.foreign]);
    });

    it('an id that is not one is gone before any read', async () => {
        h.db.calls = [];
        for (const bad of [0, -1, 1.5, Number.NaN]) expect(await reads.readUnitRegister(ORG, A.officer, bad)).toEqual({ kind: 'gone' });
        expect(h.db.calls).toEqual([]);
    });

    it('a restricted unit: refused to an outsider before its members are read; its lead and its members read it', async () => {
        h.db.calls = [];
        expect(await reads.readUnitRegister(ORG, A.owner, SHUT)).toEqual({ kind: 'restricted' });
        expect(h.db.calls.filter((c) => c.table === 'user_ships' || (c.table === 'users' && c.columns === 'id'))).toEqual([]);
        const lead = await reads.readUnitRegister(ORG, A.officer, SHUT);
        expect(lead.kind === 'ok' && ids(lead.view)).toEqual([HULL.workhorse]);
        const member = await reads.readUnitRegister(ORG, A.peer, SHUT);
        expect(member.kind === 'ok' && ids(member.view)).toEqual([HULL.workhorse, HULL.hidden]);
    });
});
