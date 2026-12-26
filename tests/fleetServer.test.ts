// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// The fleet register's server, executed (lib/db/fleet*.ts, lib/db/sweeps/fleet.ts, the uplift steps)
// =============================================================================
// Against the constraint-true fake (tests/fixtures/fleetDb.ts: 020's CHECKs, the berth's composite key and 008's EXCLUDE
// written out independently), with an in-memory spine standing in for notify / resolveNotifications so every owed row
// and its resolution are visible. What is pinned:
//   - NO READ NAMES A PRIVATE HULL that is not the viewer's — register, hull record, groups, calendar, readiness,
//     maintenance, the legacy `fleet` reads and the cross-org participant lookup — fleet staff and Admin included.
//   - set_claim_level answers the owner only, and no other writer reaches claim_level;
//   - a booking request's owed row and its FIVE resolve paths (answer, withdraw, lapse, the hull leaving, the operation
//     ending) — and the approve that meets the EXCLUDE stays a request;
//   - A read that fails is `unavailable`, never an empty fleet or a zero.
//   - the uplift's carry (dry-run, apply, re-apply writes nothing) and its two notices.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    notified: [] as Array<Record<string, unknown>>,
    resolved: [] as Array<Record<string, unknown>>,
    ownerSees: true,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    // The Lent out marker goes through 039's loan functions (their witness: tests/fixtures/fleetLoanFns.ts).
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({ rpc: loanFnsFor(() => h.db) });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
// The spine, in memory: notify writes one row per named recipient; resolve stamps the open ACTION rows of the subject.
vi.mock('../lib/db/notifications.js', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.notified.push(input);
        const to = input.to as { users?: number[]; permission?: string };
        const ids = to.users ?? [-1];
        for (const userId of ids) {
            h.db.tables.notifications.push({
                id: 90_000 + h.db.tables.notifications.length, organization_id: input.organizationId, user_id: userId, type: input.type, title: input.title,
                body: input.body ?? null, link: input.link ?? null, metadata: null, kind: input.kind, category: input.category, source: input.source ?? null,
                source_id: input.sourceId ?? null, voice: null, resolved_at: null, resolved_by: null, created_at: new Date().toISOString(), read: false,
            });
        }
        return { recipientIds: ids, notificationIds: [] };
    },
    resolveNotifications: async (input: { organizationId: string; source: string; sourceId?: string; resolvedBy: { by: string; userId?: number; reason?: string }; scope: string }) => {
        h.resolved.push(input as unknown as Record<string, unknown>);
        let n = 0;
        for (const r of h.db.tables.notifications) {
            if (r.organization_id === input.organizationId && r.source === input.source && r.source_id === input.sourceId && r.kind === 'action' && r.resolved_at === null) {
                r.resolved_at = new Date().toISOString();
                r.resolved_by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
                n++;
            }
        }
        return n;
    },
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => h.ownerSees }));

const W = await import('./fixtures/fleetWorld');
const { ORG, OTHER, OP, OP_SECRET, M, HULL, BERTH, GROUP, A, HOUR, DAY, isoIn, dayIn, PRIVATE_WORDS } = W;
const { cache } = await import('../lib/cache');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const reads = await import('../lib/db/fleetReads');
const readiness = await import('../lib/db/fleetReadiness');
const reg = await import('../lib/db/fleetRegister');
const req = await import('../lib/db/fleetRequests');
const berths = await import('../lib/db/fleetBerths');
const fleet = await import('../lib/db/fleet');
const bookings = await import('../lib/db/fleetBookings');
const { runFleetClock } = await import('../lib/db/sweeps/fleet');
const { _resetSharedReads } = await import('../lib/sharedRead');
const steps = await import('../lib/db/uplift/steps/fleet');
const { CRON_JOBS } = await import('../lib/cronJobs');

const rows = (t: string): Row[] => h.db.tables[t] ?? [];
const hullRow = (id: number) => rows('user_ships').find((r) => r.id === id) as Row;
const leaks = (value: unknown, words: readonly string[] = PRIVATE_WORDS) => words.filter((w) => JSON.stringify(value).includes(w));
const actionRows = () => rows('notifications').filter((r) => r.kind === 'action');

beforeEach(() => {
    W.seedWorld(h.db);
    cache.clear();
    h.notified = [];
    h.resolved = [];
    h.ownerSees = true;
});

// ── 1. Who sees which hull ────────────────────────────────────────────────────────────────────────────────

describe('no read names a private hull that is not the viewer\'s', () => {
    it('the register: shared hulls only, counted privates by capability, exclusions stated — for fleet staff and Admin alike', async () => {
        for (const viewer of [A.officer, A.admin, A.peer]) {
            const view = await reads.readRegister(ORG, viewer);
            expect(view.hulls.status).toBe('ok');
            const ids = view.hulls.status === 'ok' ? view.hulls.rows.map((r) => r.id).sort((a, b) => a - b) : [];
            // Peer sees their own private HIDDEN; nobody else's.
            const expected = viewer.id === M.peer ? [HULL.albatross, HULL.mercy, HULL.workhorse, HULL.apollo, HULL.hidden] : [HULL.albatross, HULL.mercy, HULL.workhorse, HULL.apollo];
            expect(ids, `viewer ${viewer.id}`).toEqual(expected);
            expect(leaks(view, viewer.id === M.peer ? ['GHOST', 'ghost notes'] : PRIVATE_WORDS), `viewer ${viewer.id}`).toEqual([]);
            expect(view.funnel).toMatchObject({
                status: 'ok', onPaper: 6, shared: 4, keptPrivate: 2, crewableTonight: 'not_assessed',
                exclusions: { archived: 1, departedOrClient: 2 },
            });
            expect(view.privateByCapability).toEqual({ status: 'ok', counts: { medical: 2 } });
            expect(view.hulls.status === 'ok' && view.hulls.hullsMeta).toEqual({ cap: 10_000, returned: expected.length, saturated: false, oldestIncludedAt: null });
        }
    });

    it('notes ride only Loan out and org-owned hulls (a Visible hull shows its name, never its notes)', async () => {
        const view = await reads.readRegister(ORG, A.officer);
        const byId = new Map(view.hulls.status === 'ok' ? view.hulls.rows.map((r) => [r.id, r]) : []);
        expect(byId.get(HULL.albatross)).toMatchObject({ name: 'ALBATROSS', ownerId: M.owner });
        expect(byId.get(HULL.albatross)).not.toHaveProperty('loadoutNotes');
        expect(byId.get(HULL.mercy)).not.toHaveProperty('loadoutNotes');
        expect(byId.get(HULL.workhorse)?.loadoutNotes).toBe('workhorse notes');
        expect(byId.get(HULL.apollo)).toMatchObject({ orgOwned: true, ownerId: null, owner: null, loadoutNotes: 'apollo notes' });
    });

    it('the groups: a private placement is counted as withheld, never drawn — and the unplaced count leaves privates out', async () => {
        const view = await reads.readGroups(ORG, A.officer);
        expect(view.groups.status).toBe('ok');
        const g = view.groups.status === 'ok' ? view.groups.rows[0] : null;
        expect(g?.hulls.map((x) => x.hull.id)).toEqual([HULL.mercy]);
        expect(g?.withheld).toBe(2);
        expect(view.unplaced).toEqual({ status: 'ok', count: 3 }); // albatross, workhorse, apollo
        expect(leaks(view)).toEqual([]);
    });

    it('the groups: a private hull is withheld from its OWN owner too (never a named row in the structure)', async () => {
        // owner holds GHOST, peer holds HIDDEN: both private, both placed in the group.
        for (const viewer of [A.owner, A.peer]) {
            const view = await reads.readGroups(ORG, viewer);
            const g = view.groups.status === 'ok' ? view.groups.rows[0] : null;
            expect(g?.hulls.map((x) => x.hull.id), `viewer ${viewer.id}`).toEqual([HULL.mercy]);
            expect(g?.withheld, `viewer ${viewer.id}`).toBe(2);
            expect(leaks(view, ['GHOST', 'HIDDEN']), `viewer ${viewer.id}`).toEqual([]);
        }
    });

    it('readiness, the calendar and maintenance never draw a private hull; readiness counts them apart', async () => {
        const w = { startMs: Date.now() + HOUR, endMs: Date.now() + 4 * HOUR };
        const r = await readiness.readReadiness(ORG, A.officer, w);
        expect(r.rows).toMatchObject({ status: 'ok', assessed: 4, privateCount: 2 });
        const cal = await readiness.readCalendar(ORG, A.admin, { startMs: Date.now(), endMs: Date.now() + 7 * DAY });
        const mx = await readiness.readMaintenance(ORG, A.officer);
        expect(leaks([r, cal, mx])).toEqual([]);
        // Test 4 is never a pass and never a number.
        if (r.rows.status === 'ok') for (const row of r.rows.rows) expect(row.crew).toEqual({ state: 'not_assessed', reason: 'no_operation' });
    });

    it('A not-flyable hull carries when and by whom it was marked, from its own history; a failed history read leaves the date out', async () => {
        await reg.setCondition({ organizationId: ORG, actor: A.officer, userShipId: HULL.albatross, condition: 'needs_work' });
        await new Promise((r) => setTimeout(r, 0));
        const w = { startMs: Date.now() + HOUR, endMs: Date.now() + 4 * HOUR };
        const r = await readiness.readReadiness(ORG, A.officer, w);
        const row = r.rows.status === 'ok' ? r.rows.rows.find((x) => x.hull.id === HULL.albatross) : undefined;
        expect(row?.marked).toMatchObject({ actorId: A.officer.id });
        const mx = await readiness.readMaintenance(ORG, A.officer);
        expect(mx.needsWork.status === 'ok' && mx.needsWork.marks?.map((m) => m.userShipId)).toEqual([HULL.albatross]);
        expect(mx.needsWork.status === 'ok' && mx.needsWork.marksUnread).toEqual([]);
        // Only this org's lines are read: a newer line on the same hull id in another org never becomes the mark.
        const mine = rows('fleet_hull_events').find((e) => e.user_ship_id === HULL.albatross && e.kind === 'condition') as Row;
        const later = new Date(Date.now() + DAY).toISOString();
        h.db.tables.fleet_hull_events.push({ ...mine, id: 990_001, organization_id: OTHER, actor_id: 4242, created_at: later });
        const scoped = await readiness.readReadiness(ORG, A.officer, w);
        const srow = scoped.rows.status === 'ok' ? scoped.rows.rows.find((x) => x.hull.id === HULL.albatross) : undefined;
        expect(srow?.marked).toMatchObject({ actorId: A.officer.id, at: mine.created_at });
        h.db.tables.fleet_hull_events = rows('fleet_hull_events').filter((e) => e.id !== 990_001);
        // A history read that fails names the hull as unread (its date is unknown, not missing), and leaks nothing.
        h.db.failNext.push({ table: 'fleet_hull_events', verb: 'select' });
        const failed = await readiness.readMaintenance(ORG, A.officer);
        expect(failed.needsWork).toMatchObject({ status: 'ok', marks: [], marksUnread: [HULL.albatross] });
        expect(JSON.stringify(failed)).not.toContain('<<DB-TEXT>>');
        // Capped: when the 1,000 newest lines belong to another hull, this hull's line was never reached: unread, not "none".
        const busy = 990_100;
        for (let i = 0; i < readiness.CONDITION_MARK_READ_MAX; i++) {
            h.db.tables.fleet_hull_events.push({ ...mine, id: 991_000 + i, user_ship_id: busy, created_at: new Date(Date.now() + HOUR + i).toISOString() });
        }
        const hullRows = rows('user_ships').filter((s) => s.id === HULL.albatross).concat([{ ...rows('user_ships').find((s) => s.id === HULL.albatross), id: busy } as Row]);
        const capped = await readiness.conditionMarks(ORG, hullRows as never);
        expect(capped.marks.has(busy)).toBe(true);
        expect([...capped.unread]).toEqual([HULL.albatross]);
        h.db.tables.fleet_hull_events = rows('fleet_hull_events').filter((e) => e.user_ship_id !== busy);
        // A mark naming another condition (it was marked flyable since) is no mark.
        h.db.tables.fleet_hull_events = rows('fleet_hull_events').map((e) => (e.user_ship_id === HULL.albatross ? { ...e, to_label: 'Flyable' } : e));
        const again = await readiness.readMaintenance(ORG, A.officer);
        expect(again.needsWork.status === 'ok' && again.needsWork.marks).toEqual([]);
        // Org-scoped: the lookup throws without an org (fail closed), and only this org's lines are read.
        await expect(readiness.conditionMarks(undefined as unknown as string, [])).rejects.toThrow('organizationId is required');
    });

    it('the hull record: ONE 404 for private-not-yours, archived-not-yours, another org\'s; staff may open a departed member\'s', async () => {
        expect(await reads.readHullRecord(ORG, A.officer, HULL.ghost, null)).toBeNull();
        expect(await reads.readHullRecord(ORG, A.admin, HULL.hidden, null)).toBeNull();
        expect(await reads.readHullRecord(ORG, A.owner, HULL.sold, null)).toBeNull();
        expect(await reads.readHullRecord(ORG, A.officer, HULL.foreign, null)).toBeNull();
        expect(await reads.readHullRecord(ORG, A.peer, HULL.leftover, null)).toBeNull();
        expect((await reads.readHullRecord(ORG, A.officer, HULL.leftover, null))?.can.retire).toBe(true);
        const own = await reads.readHullRecord(ORG, A.owner, HULL.ghost, null);
        expect(own?.hull).toMatchObject({ name: 'GHOST', loadoutNotes: 'ghost notes', mine: true });
        expect(own?.can).toMatchObject({ setClaim: true, edit: true, retire: true, requestBooking: false });
        const staff = await reads.readHullRecord(ORG, A.officer, HULL.mercy, null);
        expect(staff?.can).toMatchObject({ setClaim: false, edit: false, reportOrMove: true, requestBooking: true, askClaim: false });
    });

    it('the legacy reads are projected the same way (fleet, user_ship_detail, fleet_group_detail)', async () => {
        const state = await fleet.getFleetState(ORG, A.officer);
        const ids = state.userShips.map((s) => s.id).sort((a, b) => a - b);
        expect(ids).toEqual([HULL.albatross, HULL.mercy, HULL.workhorse, HULL.sold, HULL.apollo]);
        expect(leaks(state)).toEqual([]);
        expect(state.userShips.find((s) => s.id === HULL.albatross)?.loadoutNotes).toBeUndefined();
        expect(state.fleetGroups[0].assignedShips.map((s) => s.id)).toEqual([HULL.mercy]);
        expect(await fleet.getUserShipById(ORG, HULL.ghost, A.officer)).toBeNull();
        expect(await fleet.getUserShipById(ORG, HULL.ghost, A.owner)).toMatchObject({ id: HULL.ghost, loadoutNotes: 'ghost notes' });
        const g = await fleet.getFleetGroupById(ORG, GROUP, A.admin);
        expect(g?.assignedShips.map((s) => s.id)).toEqual([HULL.mercy]);
        // The owner's own view: their private hull, not the sold one they do not own.
        const mine = await fleet.getFleetState(ORG, A.owner);
        expect(mine.userShips.map((s) => s.id)).toContain(HULL.ghost);
        expect(mine.userShips.map((s) => s.id)).not.toContain(HULL.sold);
    });

    it('The participant lookup carries pledged and Loan out hulls only, never notes', async () => {
        const ships = await fleet.getUserShipsByUserIds(ORG, [M.owner, M.peer]);
        expect(ships.map((s) => s.id).sort((a, b) => a - b)).toEqual([HULL.mercy, HULL.workhorse]);
        expect(ships.every((s) => s.loadoutNotes === undefined)).toBe(true);
        expect(leaks(ships)).toEqual([]);
    });

    // An ally guessing raw ids read another org's members' hulls with their id, name and handle. The read is the caller's
    // own org's: another org's member named among the ids names no hull, and each org reads only its own.
    it("the participant lookup is the caller's own org's: another org's member's hull never crosses", async () => {
        const ours = await fleet.getUserShipsByUserIds(ORG, [M.owner, M.peer, M.other]);
        expect(ours.map((s) => s.id).sort((a, b) => a - b)).toEqual([HULL.mercy, HULL.workhorse]);
        expect(JSON.stringify(ours)).not.toContain('FOREIGNER');
        const theirs = await fleet.getUserShipsByUserIds(OTHER, [M.owner, M.peer, M.other]);
        expect(theirs.map((s) => s.id)).toEqual([HULL.foreign]);
        await expect(fleet.getUserShipsByUserIds('', [M.owner])).rejects.toThrow('organizationId is required');
    });

    it('A hull read that fails is unavailable — never an empty fleet, never a zero', async () => {
        h.db.failNext.push({ table: 'user_ships', verb: 'select' });
        const view = await reads.readRegister(ORG, A.officer);
        expect(view).toEqual({ hulls: { status: 'unavailable' }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } });
        h.db.failNext.push({ table: 'user_ships', verb: 'select' });
        await expect(fleet.getFleetState(ORG, A.officer)).rejects.toThrow();
        h.db.failNext.push({ table: 'user_ships', verb: 'select' });
        expect((await reads.readHangar(ORG, A.owner)).hulls).toEqual({ status: 'unavailable' });
        h.db.failNext.push({ table: 'user_ships', verb: 'select' });
        expect((await berths.readBerths(ORG)).unplaced).toEqual({ status: 'unavailable' });
        expect(JSON.stringify(view), 'no database text reaches a reader').not.toContain('DB-TEXT');
    });

    it('a read past PostgREST\'s cut is completed by paging, not cut unsaid', async () => {
        h.db.maxRows = 3;
        const view = await reads.readRegister(ORG, A.officer);
        expect(view.funnel).toMatchObject({ status: 'ok', onPaper: 6 });
    });
});

// ── 2. The claim ladder ──────────────────────────────────────────────────────────────────────────────────

describe('set_claim_level: the owner, and nobody else', () => {
    it('the owner moves their hull up and down the ladder; a signed line each time', async () => {
        await expect(reg.setClaimLevel({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, level: 'pledged' })).resolves.toEqual({ claimLevel: 'pledged' });
        expect(hullRow(HULL.albatross).claim_level).toBe('pledged');
        expect(rows('fleet_hull_events').at(-1)).toMatchObject({ user_ship_id: HULL.albatross, kind: 'claim', from_label: 'Visible', to_label: 'Pledge', actor_id: M.owner });
        await reg.setClaimLevel({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, level: 'private' });
        expect(hullRow(HULL.albatross).claim_level).toBe('private');
    });

    it('fleet staff, an Admin and a peer are refused — the hull untouched', async () => {
        for (const actor of [A.officer, A.admin, A.peer]) {
            const p = reg.setClaimLevel({ organizationId: ORG, actor, userShipId: HULL.albatross, level: 'loanable' });
            await expect(p).rejects.toBeInstanceOf(SecurityDenial);
            await expect(reg.setClaimLevel({ organizationId: ORG, actor, userShipId: HULL.albatross, level: 'loanable' })).rejects.toThrow("Only the ship's owner can change its claim level.");
        }
        expect(hullRow(HULL.albatross).claim_level).toBe('visible');
    });

    it('a private hull of someone else and another org\'s hull are ONE "Ship not found."; an org-owned hull is refused in words', async () => {
        await expect(reg.setClaimLevel({ organizationId: ORG, actor: A.officer, userShipId: HULL.hidden, level: 'visible' })).rejects.toThrow('Ship not found.');
        await expect(reg.setClaimLevel({ organizationId: ORG, actor: A.officer, userShipId: HULL.foreign, level: 'visible' })).rejects.toThrow('Ship not found.');
        const p = reg.setClaimLevel({ organizationId: ORG, actor: A.officer, userShipId: HULL.apollo, level: 'visible' });
        await expect(p).rejects.toBeInstanceOf(RenderableDenial);
        await expect(reg.setClaimLevel({ organizationId: ORG, actor: A.officer, userShipId: HULL.apollo, level: 'visible' })).rejects.toThrow(reg.FLEET_WORDS.claimOrgOwned);
        await expect(reg.setClaimLevel({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, level: 'shared' })).rejects.toThrow(reg.FLEET_WORDS.rungUnknown);
    });

    it('no other writer reaches claim_level', async () => {
        await expect(reg.updateHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, updates: { claimLevel: 'loanable' } })).rejects.toThrow('"claimLevel" can\'t be changed here.');
        await expect(fleet.updateUserShip(HULL.albatross, { claimLevel: 'loanable' } as never, ORG, A.owner)).rejects.toThrow();
        await reg.setCondition({ organizationId: ORG, actor: A.officer, userShipId: HULL.albatross, condition: 'needs_work' });
        await reg.setMarkers({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, inStorage: true });
        await reg.setCover({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, lti: true });
        await reg.moveBerth({ organizationId: ORG, actor: A.officer, userShipId: HULL.albatross, berthId: null });
        expect(hullRow(HULL.albatross).claim_level).toBe('visible');
        const claimWrites = h.db.writes('user_ships').filter((c) => c.patch && 'claim_level' in c.patch);
        expect(claimWrites).toEqual([]);
    });
});

// ── 3. The register's writers ────────────────────────────────────────────────────────────────────────────

describe('the register\'s writers', () => {
    it('register: a model from the catalogue, at Visible unless the owner says; an org-owned hull is staff\'s and Loan out', async () => {
        const { userShipId } = await reg.registerHull({ organizationId: ORG, actor: A.owner, shipId: 4, customName: ' Big One ' });
        expect(hullRow(userShipId)).toMatchObject({ user_id: M.owner, claim_level: 'visible', condition: 'flyable', status: 'Active', custom_name: 'Big One', org_owned: false });
        expect(rows('fleet_hull_events').find((e) => e.user_ship_id === userShipId)).toMatchObject({ kind: 'registered', to_label: 'Big One' });
        await expect(reg.registerHull({ organizationId: ORG, actor: A.owner, shipId: 1, orgOwned: true })).rejects.toBeInstanceOf(SecurityDenial);
        const org = await reg.registerHull({ organizationId: ORG, actor: A.officer, shipId: 1, orgOwned: true, claimLevel: 'private' });
        expect(hullRow(org.userShipId)).toMatchObject({ org_owned: true, claim_level: 'loanable' });
        await expect(reg.registerHull({ organizationId: ORG, actor: A.owner, shipId: 999 })).rejects.toThrow(reg.FLEET_WORDS.modelUnknown);
        await expect(reg.registerHull({ organizationId: ORG, actor: A.owner, shipId: 1, berthId: BERTH.theirs })).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('a berth over size or capacity is a WARNING in the answer, never a refusal', async () => {
        // Hangar A takes up to large and holds 2: albatross and ghost are there already — ghost made Visible here, since
        // a private hull is never counted at a berth.
        hullRow(HULL.ghost).claim_level = 'visible';
        const out = await reg.registerHull({ organizationId: ORG, actor: A.owner, shipId: 4, berthId: BERTH.hangarA });
        expect(out.warnings.map((w) => w.kind).sort()).toEqual(['over_capacity', 'over_size']);
        expect(hullRow(out.userShipId).berth_id).toBe(BERTH.hangarA);
    });

    it('Fleet staff report damage and move a berth on a shared hull; never rename, never notes, never retire', async () => {
        await reg.setCondition({ organizationId: ORG, actor: A.officer, userShipId: HULL.mercy, condition: 'needs_work' });
        expect(hullRow(HULL.mercy)).toMatchObject({ condition: 'needs_work', status: 'Damaged' });
        expect(h.notified.at(-1)).toMatchObject({ to: { users: [M.owner] }, kind: 'fyi', category: 'about_me', source: 'fleet_hull', sourceId: String(HULL.mercy), push: false });
        await expect(reg.updateHull({ organizationId: ORG, actor: A.officer, userShipId: HULL.mercy, updates: { customName: 'X' } })).rejects.toThrow(reg.FLEET_WORDS.ownerOnly);
        await expect(reg.retireHull({ organizationId: ORG, actor: A.officer, userShipId: HULL.mercy, reason: 'sold', confirmName: 'MERCY' })).rejects.toThrow(reg.FLEET_WORDS.ownerOnly);
        await expect(reg.setCondition({ organizationId: ORG, actor: A.officer, userShipId: HULL.ghost, condition: 'needs_work' })).rejects.toThrow('Ship not found.');
        await expect(reg.setCondition({ organizationId: ORG, actor: A.peer, userShipId: HULL.mercy, condition: 'flyable' })).rejects.toThrow(reg.FLEET_WORDS.ownerOnly);
        // A status change through the legacy edit is refused in words.
        await expect(fleet.updateUserShip(HULL.mercy, { status: 'Sold' } as never, ORG, A.owner)).rejects.toThrow(reg.FLEET_WORDS.statusRetired);
        expect(hullRow(HULL.mercy).archived_at).toBeNull();
    });

    it('cover: a date or LTI, never both; any change resets the sweep\'s marker', async () => {
        hullRow(HULL.albatross).cover_told = 2;
        await reg.setCover({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, coverUntil: dayIn(30) });
        expect(hullRow(HULL.albatross)).toMatchObject({ cover_until: dayIn(30), cover_lti: false, cover_told: 0 });
        await expect(reg.setCover({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, coverUntil: dayIn(5), lti: true })).rejects.toThrow(reg.FLEET_WORDS.coverShape);
        await expect(reg.setCover({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, coverUntil: '2954-13-40' })).rejects.toThrow(reg.FLEET_WORDS.coverDate);
    });

    it('markers write the v15 status beside them', async () => {
        await reg.setMarkers({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, inStorage: true });
        expect(hullRow(HULL.albatross)).toMatchObject({ lent_out: false, in_storage: true, status: 'Stored' });
        await reg.setMarkers({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, inStorage: false });
        expect(hullRow(HULL.albatross)).toMatchObject({ lent_out: false, in_storage: false, status: 'Active' });
    });

    it('retire: the typed name, the open bookings and requests end FIRST, the bookers told; fails closed', async () => {
        const opBooking = await bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.mercy, holderKind: 'operation', operationId: OP, startsAt: isoIn(2 * DAY), endsAt: isoIn(2 * DAY + HOUR), actor: A.owner });
        await expect(reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, reason: 'sold', confirmName: 'MERC' })).rejects.toThrow(reg.FLEET_WORDS.confirmName);
        h.db.failNext.push({ table: 'fleet_bookings', verb: 'update' });
        await expect(reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, reason: 'sold', confirmName: 'mercy' })).rejects.toThrow();
        expect(hullRow(HULL.mercy).archived_at).toBeNull();
        expect(rows('fleet_bookings').find((b) => b.id === opBooking.id)?.state).toBe('held');
        const out = await reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, reason: 'destroyed', confirmName: ' mercy ' });
        expect(out).toEqual({ archived: true, bookingsEnded: 1 });
        expect(rows('fleet_bookings').find((b) => b.id === opBooking.id)).toMatchObject({ state: 'cancelled', ended_reason: 'hull_retired' });
        expect(hullRow(HULL.mercy)).toMatchObject({ archive_reason: 'destroyed', archived_by: M.owner, status: 'Sold' });
        await expect(bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.mercy, holderKind: 'owner_reserved', startsAt: isoIn(HOUR), endsAt: isoIn(2 * HOUR), actor: A.owner })).rejects.toThrow("A retired ship can't be booked.");
    });

    it('remove: only a hull with nothing behind it — anything else "Retire it instead."', async () => {
        await reg.setCondition({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, condition: 'needs_work' });
        await expect(fleet.removeUserShip(HULL.albatross, ORG, A.owner)).rejects.toThrow(reg.FLEET_WORDS.hasHistory);
        const { userShipId } = await reg.registerHull({ organizationId: ORG, actor: A.owner, shipId: 3 });
        await expect(fleet.removeUserShip(userShipId, ORG, A.officer)).rejects.toThrow(reg.FLEET_WORDS.ownerOnly);
        await fleet.removeUserShip(userShipId, ORG, A.owner);
        expect(hullRow(userShipId)).toBeUndefined();
        expect(hullRow(HULL.albatross)).toBeDefined();
    });
});

// ── 4. Booking requests and their five resolve paths ─────────────────────────────────────────────────────

describe('booking requests: one owed row, written only with its resolve paths', () => {
    const ask = (userShipId: number = HULL.mercy, actor = A.officer, operationId = OP) => req.requestBooking({ organizationId: ORG, userShipId, operationId, actor });
    const ownedAction = (bookingId: string) => actionRows().filter((r) => r.source === 'fleet_booking' && r.source_id === bookingId);

    it('a request lands as `requested`, lapsing at the start or in 72 h, and the owner gets ONE action row (pushed)', async () => {
        const b = await ask();
        expect(b.state).toBe('requested');
        const row = rows('fleet_bookings').find((x) => x.id === b.id) as Row;
        expect(Date.parse(String(row.requested_until))).toBeLessThanOrEqual(Date.parse(String(row.starts_at)));
        expect(ownedAction(b.id)).toHaveLength(1);
        expect(ownedAction(b.id)[0]).toMatchObject({ user_id: M.owner, category: 'work', resolved_at: null });
        const n = h.notified.find((x) => x.kind === 'action') as Record<string, unknown>;
        expect(n.push).toBeUndefined(); // the default: pushed
        expect(String(n.title)).toContain('MERCY');
        expect(String(n.body)).not.toContain('RUSTED');
    });

    it('path 1 — the owner\'s yes: requested → held, resolved by the owner, the officer told', async () => {
        const b = await ask();
        const out = await req.answerBooking({ organizationId: ORG, bookingId: b.id, approve: true, actor: A.owner });
        expect(out.state).toBe('held');
        expect(rows('fleet_bookings').find((x) => x.id === b.id)).toMatchObject({ state: 'held', approved_by: M.owner });
        expect(ownedAction(b.id)[0]).toMatchObject({ resolved_by: `user:${M.owner}` });
        expect(h.notified.some((x) => x.type === 'fleet_booking_outcome' && (x.to as { users: number[] }).users[0] === M.officer)).toBe(true);
    });

    it('path 1b — the owner\'s no: declined, resolved, the officer told', async () => {
        const b = await ask();
        await req.answerBooking({ organizationId: ORG, bookingId: b.id, approve: false, actor: A.owner });
        expect(rows('fleet_bookings').find((x) => x.id === b.id)).toMatchObject({ state: 'declined', ended_reason: 'declined' });
        expect(ownedAction(b.id)[0].resolved_by).toBe(`user:${M.owner}`);
    });

    it('only the OWNER answers — not the officer who asked, not an Admin, not a peer', async () => {
        const b = await ask();
        for (const actor of [A.officer, A.admin, A.peer]) {
            await expect(req.answerBooking({ organizationId: ORG, bookingId: b.id, approve: true, actor })).rejects.toBeInstanceOf(SecurityDenial);
        }
        expect(rows('fleet_bookings').find((x) => x.id === b.id)?.state).toBe('requested');
        expect(ownedAction(b.id)[0].resolved_at).toBeNull();
    });

    it('an approve that meets the EXCLUDE is refused in words, and the request STAYS requested and owed', async () => {
        const b = await ask();
        await bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.mercy, holderKind: 'owner_reserved', startsAt: isoIn(2 * DAY + HOUR), endsAt: isoIn(2 * DAY + 2 * HOUR), actor: A.owner });
        await expect(req.answerBooking({ organizationId: ORG, bookingId: b.id, approve: true, actor: A.owner })).rejects.toThrow('That hull is already booked then.');
        expect(rows('fleet_bookings').find((x) => x.id === b.id)?.state).toBe('requested');
        expect(ownedAction(b.id)[0].resolved_at).toBeNull();
    });

    it('path 2 — withdrawn by the officer (cancel_booking on a request): cancelled `withdrawn`, resolved system:withdrawn', async () => {
        const b = await ask();
        await bookings.cancelFleetBooking({ organizationId: ORG, bookingId: b.id, actor: A.officer });
        expect(rows('fleet_bookings').find((x) => x.id === b.id)).toMatchObject({ state: 'cancelled', ended_reason: 'withdrawn' });
        expect(ownedAction(b.id)[0].resolved_by).toBe('system:withdrawn');
        // The owner cannot "withdraw" a request — they answer it.
        const b2 = await ask(HULL.mercy, A.officer, OP_SECRET);
        await expect(bookings.cancelFleetBooking({ organizationId: ORG, bookingId: b2.id, actor: A.owner })).rejects.toBeInstanceOf(SecurityDenial);
        expect(rows('fleet_bookings').find((x) => x.id === b2.id)?.state).toBe('requested');
    });

    it('path 3 — the lapse sweep: claim-first under two replicas, one resolve, the officer told once', async () => {
        const b = await ask();
        const later = Date.now() + 80 * HOUR;
        const [x, y] = await Promise.all([runFleetClock(later), runFleetClock(later)]);
        expect(x.lapsed + y.lapsed).toBe(1);
        expect(x.resolved + y.resolved).toBe(1);
        expect(rows('fleet_bookings').find((r) => r.id === b.id)).toMatchObject({ state: 'lapsed', ended_reason: 'lapsed' });
        expect(ownedAction(b.id)[0].resolved_by).toBe('system:expired');
        expect(h.notified.filter((n) => n.type === 'fleet_booking_outcome')).toHaveLength(1);
        expect(rows('sweep_actions')).toEqual([expect.objectContaining({ organization_id: ORG, job: 'fleet_clock', subject: 'fleet_bookings', outcome: 'lapsed', count: 1, record_id: null })]);
        await runFleetClock(later + HOUR);
        expect(h.resolved.filter((r) => r.sourceId === b.id)).toHaveLength(1);
    });

    it('path 4 — the hull leaves (retired, or its owner gone): cancelled, resolved system:withdrawn', async () => {
        const b = await ask();
        await reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, reason: 'sold', confirmName: 'MERCY' });
        expect(rows('fleet_bookings').find((x) => x.id === b.id)).toMatchObject({ state: 'cancelled', ended_reason: 'hull_retired' });
        expect(ownedAction(b.id)[0].resolved_by).toBe('system:withdrawn');
        expect(h.notified.some((n) => n.type === 'fleet_hull_gone' && (n.to as { users: number[] }).users.includes(M.officer))).toBe(true);
        W.seedWorld(h.db);
        const b2 = await ask();
        await bookings.cancelOwnerHullBookings(ORG, M.owner);
        expect(rows('fleet_bookings').find((x) => x.id === b2.id)).toMatchObject({ state: 'cancelled', ended_reason: 'owner_left' });
        expect(ownedAction(b2.id)[0].resolved_by).toBe('system:withdrawn');
    });

    it('path 5 — the operation concludes or is deleted: cancelled with its reason, resolved system:cancelled', async () => {
        const b = await ask();
        await bookings.releaseOperationBookings(ORG, OP, 'operation_concluded', M.officer);
        expect(rows('fleet_bookings').find((x) => x.id === b.id)).toMatchObject({ state: 'cancelled', ended_reason: 'operation_concluded' });
        expect(ownedAction(b.id)[0].resolved_by).toBe('system:cancelled');
        W.seedWorld(h.db);
        const b2 = await ask();
        await bookings.releaseBookingsOfDeletedOperations(ORG, [OP], M.officer);
        expect(rows('fleet_bookings').find((x) => x.id === b2.id)).toMatchObject({ state: 'cancelled', ended_reason: 'operation_deleted' });
        expect(ownedAction(b2.id)[0].resolved_by).toBe('system:cancelled');
    });

    it('what may be asked for: Visible refused in words, private not found, an op the owner cannot see refused; org-owned booked at once', async () => {
        await expect(ask(HULL.albatross)).rejects.toThrow(req.REQUEST_WORDS.visible);
        await expect(ask(HULL.ghost)).rejects.toThrow('Ship not found.');
        await expect(ask(HULL.foreign)).rejects.toThrow('Ship not found.');
        h.ownerSees = false;
        await expect(ask()).rejects.toThrow(req.REQUEST_WORDS.ownerCannotSee);
        h.ownerSees = true;
        await expect(ask(HULL.mercy, A.peer)).rejects.toThrow(req.REQUEST_WORDS.staffOnly);
        const held = await ask(HULL.apollo);
        expect(held.state).toBe('held');
        expect(actionRows()).toEqual([]);
        await ask();
        await expect(ask()).rejects.toThrow(req.REQUEST_WORDS.duplicate);
    });

    it('book: fleet staff book an org-owned hull; the officer who registered one is not its owner', async () => {
        const b = await bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.apollo, holderKind: 'operation', operationId: OP, startsAt: isoIn(2 * DAY), endsAt: isoIn(2 * DAY + HOUR), actor: A.officer });
        expect(b.state).toBe('held');
        const registrar = { ...A.officer, permissions: ['fleet:view', 'fleet:manage_own', 'operations:view'] };
        await expect(bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.apollo, holderKind: 'owner_reserved', startsAt: isoIn(5 * DAY), endsAt: isoIn(5 * DAY + HOUR), actor: registrar })).rejects.toBeInstanceOf(SecurityDenial);
        // A member's hull is still its owner's alone to book.
        await expect(bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.mercy, holderKind: 'owner_reserved', startsAt: isoIn(5 * DAY), endsAt: isoIn(5 * DAY + HOUR), actor: A.officer })).rejects.toThrow("Only the hull's owner can book it.");
    });

    it('a held booking of a member\'s hull cancelled by fleet staff tells its owner', async () => {
        const b = await bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.mercy, holderKind: 'operation', operationId: OP, startsAt: isoIn(2 * DAY), endsAt: isoIn(2 * DAY + HOUR), actor: A.owner });
        h.notified = [];
        await bookings.cancelFleetBooking({ organizationId: ORG, bookingId: b.id, actor: A.officer });
        expect(h.notified).toEqual([expect.objectContaining({ to: { users: [M.owner] }, type: 'fleet_hull_changed' })]);
    });
});

describe('asks to pledge', () => {
    it('one hull: the owner told, "Saying no tells nobody", once a day', async () => {
        expect(await req.askClaim({ organizationId: ORG, actor: A.officer, userShipId: HULL.albatross })).toEqual({ reach: 1, sent: 1 });
        expect(h.notified.at(-1)).toMatchObject({ to: { users: [M.owner] }, kind: 'fyi', source: 'fleet_ask', sourceId: `hull:${HULL.albatross}` });
        expect(String(h.notified.at(-1)?.body)).toContain('Saying no tells nobody.');
        expect(await req.askClaim({ organizationId: ORG, actor: A.officer, userShipId: HULL.albatross })).toEqual({ reach: 0, sent: 0 });
        await expect(req.askClaim({ organizationId: ORG, actor: A.officer, userShipId: HULL.mercy })).rejects.toThrow(req.REQUEST_WORDS.askPledged);
        await expect(req.askClaim({ organizationId: ORG, actor: A.officer, userShipId: HULL.ghost })).rejects.toThrow('Ship not found.');
    });

    it('a capability: private and Visible owners, unnamed, the reach first; nothing sent on a preview', async () => {
        expect(await req.askClaim({ organizationId: ORG, actor: A.officer, capability: 'medical', preview: true })).toEqual({ reach: 2, sent: 0 });
        expect(h.notified).toEqual([]);
        const out = await req.askClaim({ organizationId: ORG, actor: A.officer, capability: 'medical' });
        expect(out).toEqual({ reach: 2, sent: 2 });
        expect(h.notified.at(-1)).toMatchObject({ to: { users: [M.owner, M.peer] }, sourceId: 'cap:medical' });
        expect(leaks(h.notified)).toEqual([]);
    });
});

// ── 5. The fleet_clock sweep: cover, twice then never ────────────────────────────────────────────────────

describe('fleet_clock: cover told twice, then never (claim-first)', () => {
    it('is a CRON_JOBS row every five minutes', () => {
        expect(CRON_JOBS.fleet_clock).toEqual({ schedule: '*/5 * * * *', intervalSeconds: 300, holdSeconds: 270, label: 'Fleet requests, cover, loans and claims' });
    });

    it('14 days out → told once (two replicas, one notice); on the day → once more; then never', async () => {
        Object.assign(hullRow(HULL.albatross), { cover_until: dayIn(10) });
        Object.assign(hullRow(HULL.apollo), { cover_until: dayIn(10) });
        const [a, b] = await Promise.all([runFleetClock(), runFleetClock()]);
        expect(a.coverTold + b.coverTold).toBe(2);
        expect(hullRow(HULL.albatross).cover_told).toBe(1);
        const owner = h.notified.find((n) => n.type === 'fleet_cover' && (n.to as { users?: number[] }).users?.[0] === M.owner);
        expect(owner).toMatchObject({ category: 'about_me', push: false });
        // An org-owned hull's cover goes to fleet staff.
        expect(h.notified.some((n) => n.type === 'fleet_cover' && (n.to as { permission?: string }).permission === 'fleet:manage')).toBe(true);
        await runFleetClock();
        expect(h.notified.filter((n) => n.type === 'fleet_cover')).toHaveLength(2);
        const onTheDay = Date.now() + 10 * DAY + HOUR;
        await Promise.all([runFleetClock(onTheDay), runFleetClock(onTheDay)]);
        expect(hullRow(HULL.albatross).cover_told).toBe(2);
        expect(h.notified.filter((n) => n.type === 'fleet_cover')).toHaveLength(4);
        await runFleetClock(onTheDay + 2 * DAY);
        expect(h.notified.filter((n) => n.type === 'fleet_cover')).toHaveLength(4);
    });

    it('a Client\'s, a departed member\'s and a private hull of nobody\'s business: claimed, told to nobody but its own owner; an org with Fleet off: nothing claimed', async () => {
        Object.assign(hullRow(HULL.clientShip), { cover_until: dayIn(3) });
        Object.assign(hullRow(HULL.leftover), { cover_until: dayIn(3) });
        const r = await runFleetClock();
        expect(r.coverTold).toBe(0);
        expect(hullRow(HULL.clientShip).cover_told).toBe(1);
        h.db.tables.organizations[0].features = { fleet: { enabled: false } };
        Object.assign(hullRow(HULL.albatross), { cover_until: dayIn(3) });
        // The next tick comes minutes later: the org gate's shared read (at most 15 s old, lib/sharedRead.ts) is long gone.
        _resetSharedReads();
        await runFleetClock();
        expect(hullRow(HULL.albatross).cover_told).toBe(0);
    });

    it('a lapse long past is claimed silently (a late "lapses today" would be untrue)', async () => {
        Object.assign(hullRow(HULL.albatross), { cover_until: dayIn(-20) });
        const r = await runFleetClock();
        expect(r.coverTold).toBe(0);
        expect(r.coverClaimedSilently).toBe(1);
        expect(hullRow(HULL.albatross).cover_told).toBe(2);
    });
});

// ── 6. Berths and groups ─────────────────────────────────────────────────────────────────────────────────

describe('berths', () => {
    it('created at a pickable site, one name per site whatever its case; an internal site refused', async () => {
        const { berthId } = await berths.createBerth({ organizationId: ORG, actorId: M.officer, platformLocationId: 1, name: 'Pad 7', maxSize: 'small', capacity: 1 });
        expect(rows('fleet_berths').find((b) => b.id === berthId)).toMatchObject({ organization_id: ORG, name: 'Pad 7', created_by: M.officer });
        await expect(berths.createBerth({ organizationId: ORG, actorId: M.officer, platformLocationId: 1, name: 'pad 7', maxSize: 'small', capacity: 1 })).rejects.toThrow(berths.BERTH_WORDS.duplicate);
        await expect(berths.createBerth({ organizationId: ORG, actorId: M.officer, platformLocationId: 2, name: 'X', maxSize: 'small', capacity: 1 })).rejects.toThrow('Pick a location from the list.');
        await expect(berths.updateBerth({ organizationId: ORG, actorId: M.officer, berthId: BERTH.theirs, name: 'Mine now' })).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('occupancy never counts a private hull (it would locate it); delete says the count first and refuses a moved one', async () => {
        const view = await berths.readBerths(ORG);
        expect(view.berths.status === 'ok' && view.berths.rows.find((b) => b.id === BERTH.hangarA)?.occupants).toBe(1); // albatross; ghost is private
        const stale = berths.deleteBerth({ organizationId: ORG, actorId: M.officer, berthId: BERTH.hangarA, expectedHulls: 2 });
        await expect(stale).rejects.toMatchObject({ clientCode: 'STALE_COUNT', httpStatus: 409, clientData: { hulls: 1 } });
        await berths.deleteBerth({ organizationId: ORG, actorId: M.officer, berthId: BERTH.hangarA, expectedHulls: 1 });
        expect(hullRow(HULL.albatross).berth_id).toBeNull();
        expect(hullRow(HULL.ghost)).toMatchObject({ berth_id: null, organization_id: ORG });
    });

    it('a berth states the largest size it holds, from shared hulls only (a private hull is never sized at a berth)', async () => {
        const at = async () => { const v = await berths.readBerths(ORG); return v.berths.status === 'ok' ? v.berths.rows.find((b) => b.id === BERTH.hangarA)?.largestHeld : 'unread'; };
        // ALBATROSS (Carrack, large) is shared; GHOST (Cutlass Red, small) is private.
        expect(await at()).toBe('large');
        hullRow(HULL.albatross).berth_id = null;
        expect(await at()).toBeNull();
    });
});

describe('groups', () => {
    it('a private hull is not placed (not found to staff), a shared one is and its owner is told', async () => {
        await expect(fleet.assignShipToGroup(GROUP, HULL.ghost, ORG, A.officer)).rejects.toThrow('Ship not found.');
        await fleet.assignShipToGroup(GROUP, HULL.albatross, ORG, A.officer);
        expect(h.notified.at(-1)).toMatchObject({ to: { users: [M.owner] }, type: 'fleet_hull_changed' });
        await expect(fleet.assignShipToGroup(GROUP, HULL.foreign, ORG, A.officer)).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('a foreign parent is a SecurityDenial and writes nothing; a move under a descendant is refused', async () => {
        h.db.tables.fleet_groups.push({ id: 60, organization_id: OTHER, name: 'Theirs', type: 'Wing', parent_id: null, commander_id: null, description: null, icon: null, sort_order: 0, updated_at: isoIn(0), created_at: isoIn(0) });
        h.db.tables.fleet_groups.push({ id: 51, organization_id: ORG, name: 'Child', type: 'Flight', parent_id: GROUP, commander_id: null, description: null, icon: null, sort_order: 0, updated_at: isoIn(0), created_at: isoIn(0) });
        await expect(fleet.reparentFleetGroup(GROUP, 60, 0, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(rows('fleet_groups').find((g) => g.id === GROUP)?.parent_id).toBeNull();
        await expect(fleet.reparentFleetGroup(GROUP, 51, 0, ORG)).rejects.toThrow(fleet.FLEET_GROUP_WORDS.cycle);
        await expect(fleet.reparentFleetGroup(60, null, 0, ORG)).rejects.toBeInstanceOf(SecurityDenial);
    });
});

// ── 7. The hangar and the record ─────────────────────────────────────────────────────────────────────────

describe('the hangar and the hull record', () => {
    it('the hangar: every hull of the member (retired apart), what is ahead with its operation named through the gate', async () => {
        const b = await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        const view = await reads.readHangar(ORG, A.owner);
        expect(view.hulls.status === 'ok' && view.hulls.rows.map((r) => r.id).sort((a, x) => a - x)).toEqual([HULL.albatross, HULL.ghost, HULL.mercy]);
        expect(view.summary).toMatchObject({ status: 'ok', registered: 3, private: 1, retired: 0 });
        expect(view.ahead).toEqual({ status: 'ok', rows: [expect.objectContaining({ id: b.id, state: 'requested', mineToAnswer: true, operation: { visible: true, id: OP, name: 'RUSTED CROWN' } })] });
        // A member without operations:view reads "Another operation".
        const blind = await reads.readHangar(ORG, { ...A.owner, permissions: ['fleet:manage_own'] });
        expect(blind.ahead.status === 'ok' && blind.ahead.rows[0].operation).toEqual({ visible: false });
    });

    it('Each hangar row carries the record\'s own four flags (hullCan), so My hangar never offers what the record would not; none without fleet:manage_own', async () => {
        const view = await reads.readHangar(ORG, A.owner);
        if (view.hulls.status !== 'ok') throw new Error('hangar unread');
        expect(Object.keys(view.hulls.can).sort()).toEqual(view.hulls.rows.map((r) => String(r.id)).sort());
        for (const row of view.hulls.rows) {
            const rec = await reads.readHullRecord(ORG, A.owner, row.id, null);
            if (!rec) throw new Error(`record ${row.id} unread`);
            // And the two a live repair takes away (Flyable, the Private rung), as the record decides them.
            const { setClaim, edit, reportOrMove, retire, markFlyable, setPrivate } = rec.can;
            expect(view.hulls.can[String(row.id)], String(row.id)).toEqual({ setClaim, edit, reportOrMove, retire, markFlyable, setPrivate });
        }
        // The member's own live hull with no repair: every control is theirs.
        expect(view.hulls.can[String(HULL.mercy)]).toEqual({ setClaim: true, edit: true, reportOrMove: true, retire: true, markFlyable: true, setPrivate: true });
        // The dispatcher gates these writes on fleet:manage_own: without it no row offers one.
        const blind = await reads.readHangar(ORG, { ...A.owner, permissions: ['fleet:view'] });
        if (blind.hulls.status !== 'ok') throw new Error('hangar unread');
        for (const c of Object.values(blind.hulls.can)) expect(c).toEqual({ setClaim: false, edit: false, reportOrMove: false, retire: false, markFlyable: false, setPrivate: false });
    });

    it('the record\'s history is paged, newest first, and "flown on" counts concluded operations', async () => {
        await bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.mercy, holderKind: 'operation', operationId: OP, startsAt: isoIn(2 * DAY), endsAt: isoIn(2 * DAY + HOUR), actor: A.owner });
        await bookings.releaseOperationBookings(ORG, OP, 'operation_concluded', M.officer);
        for (let i = 0; i < 55; i++) await reg.setMarkers({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, inStorage: i % 2 === 0 });
        const rec = await reads.readHullRecord(ORG, A.owner, HULL.mercy, null);
        expect(rec?.flownOn).toEqual({ status: 'ok', count: 1 });
        expect(rec?.history.status).toBe('ok');
        if (rec?.history.status !== 'ok') return;
        expect(rec.history.rows).toHaveLength(50);
        expect(rec.history.next).not.toBeNull();
        const page2 = await reads.readHullRecord(ORG, A.owner, HULL.mercy, rec.history.next);
        expect(page2?.history.status === 'ok' && page2.history.rows.length).toBe(57 - 50);
        expect(page2?.history.status === 'ok' && page2.history.next).toBeNull();
    });
});

// ── 8. The uplift ────────────────────────────────────────────────────────────────────────────────────────

describe('the uplift (FYI only, counts and a link, frozen)', () => {
    const ctx = () => ({ org: { id: ORG, slug: 'org', name: 'Org', suspended: false }, db: h.db.client as never, write: h.db.client as never });

    it('carry: dry-run counts what is uncarried; apply writes condition and markers; a re-apply writes nothing', async () => {
        for (const r of rows('user_ships')) r.condition = null;
        Object.assign(hullRow(HULL.albatross), { status: 'Damaged' });
        Object.assign(hullRow(HULL.mercy), { status: 'Lent' });
        Object.assign(hullRow(HULL.workhorse), { status: 'Stored' });
        const planned = await steps.conditionCarryStep.plan(ctx());
        expect(planned.carried).toBe(8); // every live hull of the org (sold excluded)
        expect(planned.notices).toEqual([]);
        const writesBefore = h.db.writes().length;
        expect(writesBefore).toBe(0);
        const applied = await steps.conditionCarryStep.apply!(ctx(), planned);
        expect(applied.carried).toBe(8);
        expect(hullRow(HULL.albatross)).toMatchObject({ condition: 'needs_work', lent_out: false, status: 'Damaged' });
        expect(hullRow(HULL.mercy)).toMatchObject({ condition: 'flyable', lent_out: true });
        expect(hullRow(HULL.workhorse)).toMatchObject({ condition: 'flyable', in_storage: true });
        expect(hullRow(HULL.sold).condition).toBeNull();
        const again = await steps.conditionCarryStep.plan(ctx());
        expect(again.carried).toBe(0);
        const n = h.db.writes().length;
        await steps.conditionCarryStep.apply!(ctx(), again);
        expect(h.db.writes().length).toBe(n);
        // A hull edited since (its condition set by a person) is never overwritten by a later carry.
        Object.assign(hullRow(HULL.albatross), { condition: 'in_repair', status: 'Damaged' });
        Object.assign(hullRow(HULL.workhorse), { condition: null, status: 'Damaged' });
        const third = await steps.conditionCarryStep.plan(ctx());
        expect(third.carried).toBe(1);
        await steps.conditionCarryStep.apply!(ctx(), third);
        expect(hullRow(HULL.albatross).condition).toBe('in_repair');
        expect(hullRow(HULL.workhorse).condition).toBe('needs_work');
    });

    it('the two notices: counts, past tense, a link — and none where nothing moved', async () => {
        const shared = await steps.sharedAsVisibleStep.plan(ctx());
        expect(shared.notices).toEqual([expect.objectContaining({ module: 'fleet', key: 'shared_as_visible', audiencePermission: 'fleet:manage_own', link: '?view=fleet&page=hangar' })]);
        expect(shared.notices[0].body).toBe('Every registered ship arrived Visible, as before. You can now pledge a ship for operations, offer one for loan, or keep one private.');
        Object.assign(hullRow(HULL.albatross), { status: 'Damaged' });
        const changed = await steps.registerChangedStep.plan(ctx());
        expect(changed.notices[0].body).toBe('1 ship marked Damaged now reads Needs work. 1 sold ship left the strength count and kept its history. Berths and cover started as not recorded.');
        expect(steps.registerChangedNotice({ lent: 0, damaged: 0, sold: 0, emptyGroups: 0 })).toBeNull();
        expect(steps.registerChangedNotice({ lent: 2, damaged: 1, sold: 0, emptyGroups: 3 })?.body)
            .toBe('2 ships marked Lent stayed Lent, and 1 marked Damaged now reads Needs work. 3 fleet groups hold no ships. Berths and cover started as not recorded.');
        expect(steps.registerChangedNotice({ lent: 3, damaged: 0, sold: 0, emptyGroups: 0 })?.body)
            .toBe('3 ships marked Lent stayed Lent. Berths and cover started as not recorded.');
        for (const notice of [...shared.notices, ...changed.notices]) expect(leaks(notice, ['ALBATROSS', 'Mira', 'MERCY'])).toEqual([]);
    });
});

// ── 7. What the officer's register reads per row ─────────────────────────────────────────────────

describe('The register says which shown hull is booked now; a berth carries its catalogue site', () => {
    const held = (id: string, userShipId: number) => ({
        id, organization_id: ORG, user_ship_id: userShipId, holder_kind: 'operation', holder_id: OP, starts_at: isoIn(-HOUR), ends_at: isoIn(HOUR),
        state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: M.officer, created_at: isoIn(-DAY), requested_until: null, approved_at: null, approved_by: null,
    });

    it('bookedNowIds names only hulls the viewer\'s list carries: a private hull held right now is never in it', async () => {
        h.db.tables.fleet_bookings.push(held('00000000-0000-4000-8000-0000000000b1', HULL.albatross), held('00000000-0000-4000-8000-0000000000b2', HULL.ghost));
        for (const viewer of [A.officer, A.admin]) {
            const view = await reads.readRegister(ORG, viewer);
            expect(view.funnel.status === 'ok' && view.funnel.bookedNowIds).toEqual([HULL.albatross]);
            expect(view.funnel).toMatchObject({ bookedNow: 1 });
        }
        // The owner of the private hull sees it in their own list, so its booking is theirs to see.
        const own = await reads.readRegister(ORG, A.owner);
        expect(own.funnel.status === 'ok' && [...own.funnel.bookedNowIds].sort((a, b) => a - b)).toEqual([HULL.albatross, HULL.ghost].sort((a, b) => a - b));
    });

    it('a berth reads with its site\'s name and path (two columns), and a berth with no site reads null', async () => {
        const view = await berths.readBerths(ORG);
        const a = view.berths.status === 'ok' ? view.berths.rows.find((b) => b.id === BERTH.hangarA) : null;
        expect(a?.site).toEqual({ name: 'Area18', path: 'Stanton > ArcCorp > Area18' });
        expect(berths.berthSiteOf(null)).toBeNull();
        expect(berths.berthSiteOf([{ name: 'Area18', path: '' }])).toEqual({ name: 'Area18', path: null });
        const record = await reads.readHullRecord(ORG, A.owner, HULL.albatross, null);
        expect(record?.berth).toEqual({ status: 'ok', berth: { id: BERTH.hangarA, name: 'Hangar A', site: { name: 'Area18', path: 'Stanton > ArcCorp > Area18' } } });
    });
});

describe('the calendar: a loan still out after its hold ended', () => {
    it('sends the ended hold of a lent hull, so a week after the due date draws it Overdue, never On loan', async () => {
        const { weekBlocks } = await import('../components/views/fleet/bookings/bookingsModel');
        hullRow(HULL.mercy).lent_out = true;
        const loanHold = (id: string, ship: number, extra: Row = {}): Row => ({
            id, organization_id: ORG, user_ship_id: ship, holder_kind: 'loan', holder_id: `cafe0000-0000-4000-8000-${id.slice(-12)}`,
            starts_at: isoIn(-9 * DAY), ends_at: isoIn(-6 * DAY), state: 'held', ended_at: null, ended_reason: null, ended_by: null,
            created_by: M.owner, created_at: isoIn(-9 * DAY), requested_until: null, approved_at: null, approved_by: null, ...extra,
        });
        const OVERDUE = 'beef0000-0000-4000-8000-0000000000a1';
        h.db.tables.fleet_bookings.push(
            loanHold(OVERDUE, HULL.mercy),
            // An earlier loan on the same hull, returned (its hold released), and a held loan hold on a hull not lent: neither rides.
            loanHold('beef0000-0000-4000-8000-0000000000a2', HULL.mercy, { state: 'released', ended_at: isoIn(-15 * DAY), ended_reason: 'released', starts_at: isoIn(-20 * DAY), ends_at: isoIn(-15 * DAY) }),
            loanHold('beef0000-0000-4000-8000-0000000000a3', HULL.apollo),
            // Another org's lent hull with the same id: never read.
            loanHold('beef0000-0000-4000-8000-0000000000a4', HULL.mercy, { organization_id: OTHER }),
        );
        const startMs = Date.parse(`${dayIn(0)}T00:00:00Z`);
        const cal = await readiness.readCalendar(ORG, A.admin, { startMs, endMs: startMs + 7 * DAY });
        if (cal.bookings.status !== 'ok' || cal.hulls.status !== 'ok') throw new Error('unavailable');
        expect(cal.bookings.rows.map((b) => b.id)).toEqual([OVERDUE]);
        const drawn = weekBlocks(cal.hulls.rows, cal.bookings.rows, new Date(startMs), Date.now()).filter((b) => b.row === String(HULL.mercy));
        expect(drawn.map((b) => b.label)).toEqual(['Overdue']);
        // Returned (the hold released, the hull home): nothing is sent, nothing is drawn.
        hullRow(HULL.mercy).lent_out = false;
        const home = await readiness.readCalendar(ORG, A.admin, { startMs, endMs: startMs + 7 * DAY });
        expect(home.bookings.status === 'ok' && home.bookings.rows).toEqual([]);
    });
});

// ── A write on a missing record answers as a missing record, and nothing is signalled or told ──────

const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

describe('a write on a missing record (the success-on-missing sweep)', () => {
    const outcome = (p: Promise<unknown>) => p.then(() => 'ok' as const, (e: unknown) => ({ status: (e as { httpStatus?: number }).httpStatus ?? 500, words: (e as Error).message }));

    it('fleet:remove_ship_from_group: a ship not in the group (a missing id, another org\'s hull) is the one 404, nothing signalled; a placed one is removed', async () => {
        const before = h.db.emits.length;
        const missing = await outcome(fleet.removeShipFromGroup(GROUP, 999_999, ORG));
        expect(missing).toEqual({ status: 404, words: RECORD_GONE_WORDS });
        expect(await outcome(fleet.removeShipFromGroup(GROUP, HULL.foreign, ORG))).toEqual(missing);
        expect(h.db.emits.length).toBe(before);
        expect(rows('fleet_group_ships')).toHaveLength(3);
        expect(await outcome(fleet.removeShipFromGroup(GROUP, HULL.mercy, ORG))).toBe('ok');
        expect(rows('fleet_group_ships').map((r) => r.user_ship_id)).not.toContain(HULL.mercy);
        expect(h.db.emits.length).toBeGreaterThan(before);
    });

    it('fleet:delete_berth that lost the race (deleted between its read and its delete): answered as a missing berth, no line, notice or signal', async () => {
        const berthRows = rows('fleet_berths');
        Object.defineProperty(h.db.tables, 'fleet_berths', {
            configurable: true,
            get: () => (h.db.calls.some((c) => c.table === 'fleet_berths' && c.verb === 'delete') ? [] : berthRows),
            set: () => undefined,
        });
        const before = h.db.emits.length;
        const lost = await outcome(berths.deleteBerth({ organizationId: ORG, actorId: M.officer, berthId: BERTH.hangarA, expectedHulls: 1 }));
        const missing = await outcome(berths.deleteBerth({ organizationId: ORG, actorId: M.officer, berthId: 999_999, expectedHulls: 0 }));
        expect(lost).toEqual(missing);
        expect(lost).toMatchObject({ words: berths.BERTH_WORDS.notFound });
        expect(rows('fleet_hull_events')).toEqual([]);
        expect(h.notified).toEqual([]);
        expect(h.db.emits.length).toBe(before);
    });
});
