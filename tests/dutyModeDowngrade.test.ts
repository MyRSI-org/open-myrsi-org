// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';

// =============================================================================
// The mode flip (lib/db/duty.ts reconcileDutyMode, run by admin:update_branding_config) and its preview
// (getDutyModePreview, `duty_mode_preview`), the REAL code against tests/fixtures/dutyDb.ts.
//   - elements → Availability and elements → Off: every live crew stands down `mode`, each member back on a solo of
//     their own; every held element booking (a solo's own hull too) released `stood_down` and signalled; live shifts
//     kept; nothing deleted; a re-run changes nothing;
//   - watches → Off (and watches → Elements): the open gap rows resolve `system:mode_changed`; from watches to Elements
//     the crews stay;
//   - the preview counts what a downgrade would end, in SQL, and says `unavailable` when any part cannot be read.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, resolved: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async (input: Record<string, unknown>) => { h.resolved.push(input); return 0; },
}));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HULL, PERMS, HOUR, isoIn } = W;
const { cache } = await import('../lib/cache');
const crews = await import('../lib/db/dutyCrews');
const duty = await import('../lib/db/duty');

const rows = (t: string) => h.db.tables[t] ?? [];
const live = (userId: number) => h.db.liveShift(userId);
const actor = (id: number, permissions = PERMS.member) => ({ id, permissions, timezone: 'UTC', dateFormat: null });
const setMode = (mode: string) => { (rows('settings')[0].value as Record<string, unknown>).dutyMode = mode; cache.clear(); };
const fleetSignals = () => h.db.emits.filter((e) => e.event === 'fleet_update').map((e) => e.payload);

/** Rescue 1 (lead and mate, the mate's hull) and a solo flying its own hull. */
async function inService(): Promise<string> {
    h.db.startShift(M.lead, { ends_at: isoIn(2 * HOUR) });
    h.db.startShift(M.mate, { ends_at: isoIn(2 * HOUR) });
    h.db.startShift(M.third, { ends_at: isoIn(2 * HOUR) });
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1' });
    await crews.joinCrew({ organizationId: ORG, userId: M.mate, elementId });
    await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
    h.db.tables.user_ships.push({ ...h.db.tables.user_ships.find((u) => u.id === HULL.leads)!, id: 50, user_id: M.third });
    await crews.setElementHull({ organizationId: ORG, userId: M.third, userShipId: 50, actor: actor(M.third) });
    return elementId;
}

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    h.resolved = [];
    cache.clear();
});

describe('lowering below Elements dissolves the crews and releases every element hull; shifts are kept', () => {
    for (const to of ['availability', 'off']) {
        it(`elements → ${to}`, async () => {
            const elementId = await inService();
            const before = { elements: rows('duty_elements').length, shifts: rows('duty_shifts').length, bookings: rows('fleet_bookings').length };
            setMode(to);
            h.db.emits = [];
            const out = await duty.reconcileDutyMode(ORG);
            expect(out.crewsStoodDown).toBe(1);
            expect(rows('duty_elements').find((e) => e.id === elementId)).toMatchObject({ stood_down_reason: 'mode', stood_down_by: null });
            for (const id of [M.lead, M.mate, M.third]) {
                expect(live(id), `member ${id} keeps their shift`).toBeDefined();
                expect(h.db.elementOf(live(id)!.id as string)).toMatchObject({ kind: 'solo', stood_down_at: null });
            }
            expect(rows('fleet_bookings').filter((b) => b.state === 'held')).toEqual([]);
            expect(rows('fleet_bookings').map((b) => b.ended_reason).sort()).toEqual(['stood_down', 'stood_down']);
            expect(fleetSignals()).toEqual(expect.arrayContaining([{ userShipId: HULL.mates }, { userShipId: 50 }]));
            // Nothing deleted: a stand-down is a stamp, a release is a state.
            expect(rows('duty_elements').length).toBeGreaterThanOrEqual(before.elements);
            expect(rows('duty_shifts')).toHaveLength(before.shifts);
            expect(rows('fleet_bookings')).toHaveLength(before.bookings);
            // The flag: off clears it, availability keeps whoever is live.
            expect(out.onDuty).toBe(to === 'off' ? 0 : 3);
        });
    }

    it('a re-run changes nothing', async () => {
        await inService();
        setMode('availability');
        await duty.reconcileDutyMode(ORG);
        const snapshot = JSON.stringify([rows('duty_elements'), rows('duty_element_members'), rows('fleet_bookings')]);
        await expect(duty.reconcileDutyMode(ORG)).resolves.toMatchObject({ crewsStoodDown: 0 });
        expect(JSON.stringify([rows('duty_elements'), rows('duty_element_members'), rows('fleet_bookings')])).toBe(snapshot);
    });

    it('staying at or above Elements touches no crew and no hull', async () => {
        const elementId = await inService();
        setMode('watches');
        await duty.reconcileDutyMode(ORG);
        expect(rows('duty_elements').find((e) => e.id === elementId)!.stood_down_at).toBeNull();
        expect(rows('fleet_bookings').filter((b) => b.state === 'held')).toHaveLength(2);
    });
});

describe('lowering below Watches resolves the open gap rows', () => {
    it('watches → off: the gaps resolve system:mode_changed, as a whole-source group resolve of the gap type', async () => {
        W.seedDutyWorld(h.db, { mode: 'watches' });
        setMode('off');
        await duty.reconcileDutyMode(ORG);
        expect(h.resolved).toEqual([expect.objectContaining({
            organizationId: ORG, source: duty.DUTY_WATCH_GAP_SOURCE, types: [duty.DUTY_WATCH_GAP_TYPE], scope: 'group',
            resolvedBy: { by: 'system', reason: 'mode_changed' },
        })]);
        expect(h.resolved[0]).not.toHaveProperty('sourceId');
    });

    it('watches → elements: the gaps resolve and the crews stay', async () => {
        W.seedDutyWorld(h.db, { mode: 'watches' });
        const elementId = await inService();
        setMode('elements');
        await duty.reconcileDutyMode(ORG);
        expect(h.resolved).toHaveLength(1);
        expect(rows('duty_elements').find((e) => e.id === elementId)!.stood_down_at).toBeNull();
    });

    it('at Watches nothing is resolved', async () => {
        W.seedDutyWorld(h.db, { mode: 'watches' });
        await duty.reconcileDutyMode(ORG);
        expect(h.resolved).toEqual([]);
    });
});

describe('the preview (duty_mode_preview)', () => {
    it('counts the live crews, their members, the slots in the next seven days and the open gaps (distinct slots)', async () => {
        await inService();
        h.db.tables.duty_watches.push(
            { id: 'w1', organization_id: ORG, capability: null, starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR), holder_id: null, claimed_at: null, reminded_at: null, gap_told_at: null, created_by: M.officer, created_at: isoIn(-HOUR) },
            { id: 'w2', organization_id: ORG, capability: null, starts_at: isoIn(8 * 24 * HOUR), ends_at: isoIn(8 * 24 * HOUR + HOUR), holder_id: null, claimed_at: null, reminded_at: null, gap_told_at: null, created_by: M.officer, created_at: isoIn(-HOUR) },
        );
        const gap = (userId: number, sourceId: string) => ({ id: 9000 + h.db.tables.notifications.length, organization_id: ORG, user_id: userId, type: 'duty_watch_gap', title: 'A watch needs cover', body: null, link: null, metadata: null, kind: 'action', category: 'ops_duty', source: 'duty_watch', source_id: sourceId, voice: null, resolved_at: null, resolved_by: null, created_at: isoIn(-HOUR), read: false });
        h.db.tables.notifications.push(gap(M.officer, 'w1'), gap(M.lead, 'w1'));
        await expect(duty.getDutyModePreview(ORG)).resolves.toEqual({ liveCrews: 1, crewMembers: 2, slotsNext7Days: 1, openGaps: 1 });
    });

    it('any part that cannot be read: unavailable, never zeros', async () => {
        await inService();
        h.db.failNext.push({ table: 'duty_watches', verb: 'select' });
        await expect(duty.getDutyModePreview(ORG)).resolves.toEqual({ unavailable: true });
        h.db.failNext.push({ table: 'duty_element_members', verb: 'select' });
        await expect(duty.getDutyModePreview(ORG)).resolves.toEqual({ unavailable: true });
    });
});
