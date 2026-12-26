// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';

// =============================================================================
// The board's elements (lib/db/duty.ts getDutyBoard → lib/db/dutyCrews.ts readBoardElements), the REAL readers
// against tests/fixtures/dutyDb.ts.
//   - absent below Elements; in Elements every live element, crews and solos, each with its members' shift ids, seats
//     and the lead flag, a solo's capability read through its shift (031: a solo stores none), Free or Tasked;
//   - withheld (`elementsWithheld`, no list) for a viewer without user:toggle_duty or dispatch class, for a Client by
//     the Client ROLE ID whatever the role holds, and for everyone when the Client role could not be placed;
//   - a failed element read says `elementsUnknown` and keeps the reading (never "no crews");
//   - the read-time rule: a crew whose only member is on the Client role is not drawn;
//   - the hull only with Fleet on and fleet:view.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));

const W = await import('./fixtures/dutyDb');
const { ORG, M, ROLE, HULL, PERMS, HOUR, isoIn, viewer } = W;
const { cache } = await import('../lib/cache');
const crews = await import('../lib/db/dutyCrews');
const { getDutyBoard } = await import('../lib/db/duty');

const live = (userId: number) => h.db.liveShift(userId)!;
const actor = (id: number, permissions = PERMS.member) => ({ id, permissions, timezone: 'UTC', dateFormat: null });
const board = (v = viewer(M.lead, PERMS.member), clientRoleId: number | null = ROLE.client) => getDutyBoard(ORG, v, { clientRoleId });

async function world(): Promise<string> {
    h.db.startShift(M.lead, { ends_at: isoIn(2 * HOUR) });
    h.db.startShift(M.mate, { ends_at: isoIn(3 * HOUR) });
    h.db.startShift(M.third, { ends_at: isoIn(HOUR), capability: 'Medical' });
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1', capability: 'Medical', seat: 'pilot' });
    await crews.joinCrew({ organizationId: ORG, userId: M.mate, elementId });
    return elementId;
}

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    cache.clear();
});

describe('what the board carries', () => {
    it('below Elements there is no element at all', async () => {
        W.seedDutyWorld(h.db, { mode: 'availability' });
        h.db.startShift(M.lead);
        const b = await board();
        expect(b).not.toHaveProperty('elements');
        expect(b).not.toHaveProperty('elementsWithheld');
    });

    it("in Elements: the crew with its members' shifts, seats and one lead, then the solo with its shift's capability", async () => {
        const elementId = await world();
        const b = await board();
        expect(b.onDutyCount).toBe(3);
        expect(b.elements).toEqual([
            expect.objectContaining({
                id: elementId, kind: 'crew', callsign: 'Rescue 1', capability: 'Medical', state: 'free', net: null,
                standsDownAt: new Date(Date.parse(String(live(M.mate).ends_at))).toISOString(),
                members: [
                    { shiftId: live(M.lead).id, seat: 'pilot', isLead: true },
                    { shiftId: live(M.mate).id, seat: 'crew', isLead: false },
                ],
            }),
            expect.objectContaining({ kind: 'solo', callsign: null, capability: 'Medical', members: [{ shiftId: live(M.third).id, seat: 'pilot', isLead: true }] }),
        ]);
    });

    it('a crew with a responder row on an active request reads Tasked; on a closed one it is Free', async () => {
        const elementId = await world();
        h.db.tables.service_requests.push({ id: 'SR-1', organization_id: ORG, status: 'Accepted', client_id: M.client, created_at: isoIn(-HOUR) });
        h.db.tables.request_responders.push({ request_id: 'SR-1', user_id: M.lead, element_id: elementId, crew_callsign: 'Rescue 1' });
        expect((await board()).elements!.find((e) => e.id === elementId)!.state).toBe('tasked');
        h.db.tables.service_requests[0].status = 'Completed';
        expect((await board()).elements!.find((e) => e.id === elementId)!.state).toBe('free');
    });

    it('the hull rides only with Fleet on and fleet:view, as the viewer may see it', async () => {
        const elementId = await world();
        await crews.setElementHull({ organizationId: ORG, userId: M.mate, userShipId: HULL.mates, actor: actor(M.mate) });
        const seen = (await board()).elements!.find((e) => e.id === elementId)!;
        expect(seen.hull).toMatchObject({ until: new Date(Date.parse(String(live(M.mate).ends_at))).toISOString(), hull: expect.objectContaining({ id: HULL.mates }) });
        const noFleetView = (await board(viewer(M.lead, ['user:toggle_duty']))).elements!.find((e) => e.id === elementId)!;
        expect(noFleetView).not.toHaveProperty('hull');
    });
});

describe('who reads the elements', () => {
    it('a viewer with neither user:toggle_duty nor dispatch class: withheld, and the board says so', async () => {
        await world();
        const b = await board(viewer(M.lead, ['fleet:view']));
        expect(b.elementsWithheld).toBe(true);
        expect(b).not.toHaveProperty('elements');
    });

    it('a dispatch desk without user:toggle_duty reads them (the board exists for it)', async () => {
        await world();
        expect((await board(viewer(M.officer, PERMS.deskOnly, ROLE.dispatcher))).elements).toHaveLength(2);
    });

    it('a Client by the Client ROLE ID, whatever the role holds: withheld', async () => {
        await world();
        const b = await board(viewer(M.client, [...PERMS.dispatcher, 'admin:access'], ROLE.client));
        expect(b.elementsWithheld).toBe(true);
        expect(b).not.toHaveProperty('elements');
    });

    it('the Client role could not be placed (null, or not passed): withheld from everyone (fail closed)', async () => {
        await world();
        expect((await board(viewer(M.lead, PERMS.dispatcher), null)).elementsWithheld).toBe(true);
        expect((await getDutyBoard(ORG, viewer(M.lead, PERMS.dispatcher))).elementsWithheld).toBe(true);
        // The gate itself, for every caller of it (not only this board): no placed Client role, nobody.
        expect(crews.seesElements(viewer(M.lead, PERMS.dispatcher), null)).toBe(false);
        expect(crews.seesElements({ permissions: PERMS.dispatcher }, undefined)).toBe(false);
    });

    it("the read-time rule: a crew whose only member is on the Client role is not drawn", async () => {
        const elementId = await world();
        await crews.leaveCrew({ organizationId: ORG, userId: M.mate });
        h.db.tables.users.find((u) => u.id === M.lead)!.role_id = ROLE.client;
        const b = await board(viewer(M.mate, PERMS.member));
        expect(b.elements!.map((e) => e.id)).not.toContain(elementId);
    });
});

describe('honest when it cannot read', () => {
    it('a failed element read: elementsUnknown, the reading and the shifts still stand', async () => {
        await world();
        h.db.failNext.push({ table: 'duty_element_members', verb: 'select' });
        const b = await board();
        expect(b.elementsUnknown).toBe(true);
        expect(b).not.toHaveProperty('elements');
        expect(b.onDutyCount).toBe(3);
        expect(b.shifts).toHaveLength(3);
        expect(b.unknown).toBeUndefined();
    });
});
