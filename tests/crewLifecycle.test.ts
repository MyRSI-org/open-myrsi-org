// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';

// =============================================================================
// A crew's life (lib/db/dutyCrews.ts + lib/db/duty.ts against 031's triggers and functions, modelled in
// tests/fixtures/dutyDb.ts).
//   - form and join from one's own live shift; one lead flag, which may sit on the pilot; a joiner is not the lead;
//   - every shift-ending path (the member's end, the officer's clear, a lapse recorded on the member's end, the sweep)
//     ends the membership; the lead passes to the earliest remaining member; the last end stands the crew down `empty`;
//   - a crew that ends puts nobody off duty: each member is back on a solo of their own;
//   - the officer's stand-down (any live crew of the org) is attributed and told, generically, never to the officer;
//     the lead's own is the lead's alone;
//   - a move to the Client role (leaveCrewOnDemote) leaves the crew and keeps the shift;
//   - every new write reads the mode strictly: below Elements refused in words; a failed read refuses, nothing written.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, notified: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async (input: Record<string, unknown>) => { h.notified.push(input); return { recipientIds: [], notificationIds: [] }; },
    resolveNotifications: async () => 0,
}));

const W = await import('./fixtures/dutyDb');
const { ORG, OTHER, M, ROLE, HOUR, isoIn } = W;
const { cache } = await import('../lib/cache');
const { SecurityDenial } = await import('../lib/errors');
const crews = await import('../lib/db/dutyCrews');
const duty = await import('../lib/db/duty');
const { CREW_WORDS, CREW_CALLSIGN_TAKEN, PILOT_SEAT_TAKEN } = await import('../lib/dutyCrew');

const rows = (t: string) => h.db.tables[t] ?? [];
const live = (userId: number) => h.db.liveShift(userId);
const membersOf = (elementId: string) => rows('duty_element_members').filter((m) => m.element_id === elementId && m.left_at === null);

async function crewOfThree(): Promise<string> {
    for (const id of [M.lead, M.mate, M.third]) h.db.startShift(id, { ends_at: isoIn((2 + id / 100) * HOUR) });
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1', seat: 'pilot' });
    await crews.joinCrew({ organizationId: ORG, userId: M.mate, elementId });
    await crews.joinCrew({ organizationId: ORG, userId: M.third, elementId });
    return elementId;
}

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    h.notified = [];
    cache.clear();
});

describe('form and join', () => {
    it('the former leads their crew from their own live shift; their solo stands down empty; a joiner is not the lead', async () => {
        const elementId = await crewOfThree();
        const crew = rows('duty_elements').find((e) => e.id === elementId)!;
        expect(crew).toMatchObject({ kind: 'crew', callsign: 'Rescue 1', organization_id: ORG, stood_down_at: null });
        const open = membersOf(elementId);
        expect(open).toHaveLength(3);
        expect(open.filter((m) => m.is_lead)).toHaveLength(1);
        // One lead flag, and it may sit on the pilot.
        expect(open.find((m) => m.is_lead)).toMatchObject({ shift_id: live(M.lead)!.id, seat: 'pilot' });
        expect(rows('duty_elements').filter((e) => e.kind === 'solo' && e.stood_down_at === null)).toHaveLength(0);
        expect(rows('duty_elements').filter((e) => e.kind === 'solo' && e.stood_down_reason === 'empty')).toHaveLength(3);
    });

    it('a member who is not on duty cannot form or join: refused in words, nothing written', async () => {
        await expect(crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1' })).rejects.toThrow(CREW_WORDS.notOnDuty);
        expect(rows('duty_elements')).toEqual([]);
    });

    it('a callsign is unique among the live crews of the org, whatever its case', async () => {
        await crewOfThree();
        h.db.startShift(M.officer);
        await expect(crews.formCrew({ organizationId: ORG, userId: M.officer, callsign: 'RESCUE 1' })).rejects.toThrow(CREW_CALLSIGN_TAKEN);
    });

    it('the pilot seat holds one: a second pilot is refused in words', async () => {
        const elementId = await crewOfThree();
        await expect(crews.setSeat({ organizationId: ORG, userId: M.mate, seat: 'pilot' })).rejects.toThrow(PILOT_SEAT_TAKEN);
        h.db.startShift(M.officer);
        await expect(crews.joinCrew({ organizationId: ORG, userId: M.officer, elementId, seat: 'pilot' })).rejects.toThrow(PILOT_SEAT_TAKEN);
    });

    it("another org's crew id is a SecurityDenial before anything is read through it", async () => {
        const elementId = await crewOfThree();
        h.db.tables.duty_elements.find((e) => e.id === elementId)!.organization_id = OTHER;
        h.db.startShift(M.officer);
        const before = h.db.calls.length;
        await expect(crews.joinCrew({ organizationId: ORG, userId: M.officer, elementId })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.db.calls.slice(before).filter((c) => c.table.startsWith('rpc:') || c.verb !== 'select')).toEqual([]);
    });
});

describe('the mode, read strictly', () => {
    it('below Elements every crew write is refused in words', async () => {
        W.seedDutyWorld(h.db, { mode: 'availability' });
        h.db.startShift(M.lead);
        await expect(crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1' })).rejects.toThrow(CREW_WORDS.noCrews);
        await expect(crews.setSeat({ organizationId: ORG, userId: M.lead, seat: 'crew' })).rejects.toThrow(CREW_WORDS.noCrews);
        expect(rows('duty_elements').filter((e) => e.kind === 'crew')).toEqual([]);
    });

    it('a settings read that fails refuses the write (never read as Availability or Elements)', async () => {
        h.db.startShift(M.lead);
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        await expect(crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1' })).rejects.toThrow();
        expect(rows('duty_elements').filter((e) => e.kind === 'crew')).toEqual([]);
    });
});

describe('every shift-ending path ends the membership', () => {
    it("the member's end: their membership leaves, the lead passes to the earliest remaining member, seat unchanged", async () => {
        const elementId = await crewOfThree();
        await duty.endShift({ organizationId: ORG, userId: M.lead });
        const open = membersOf(elementId);
        expect(open.map((m) => m.shift_id).sort()).toEqual([live(M.mate)!.id, live(M.third)!.id].sort());
        expect(open.find((m) => m.is_lead)).toMatchObject({ shift_id: live(M.mate)!.id, seat: 'crew' });
    });

    it("the officer's clear ends it too; the crew carries on with whoever is left", async () => {
        const elementId = await crewOfThree();
        await duty.clearShift({ organizationId: ORG, targetUserId: M.third, clearedBy: M.officer });
        expect(membersOf(elementId)).toHaveLength(2);
        expect(rows('duty_elements').find((e) => e.id === elementId)!.stood_down_at).toBeNull();
    });

    it("the sweep's bulk expiry ends every lapsed member's membership; the last end stands the crew down empty", async () => {
        const elementId = await crewOfThree();
        for (const id of [M.lead, M.mate, M.third]) live(id)!.ends_at = isoIn(-60_000);
        await duty.expireShifts();
        const crew = rows('duty_elements').find((e) => e.id === elementId)!;
        expect(membersOf(elementId)).toEqual([]);
        expect(crew).toMatchObject({ stood_down_reason: 'empty', stood_down_by: null });
        expect(crew.stood_down_at).not.toBeNull();
    });

    it('a lapse recorded by the member\'s own end ends it the same way', async () => {
        const elementId = await crewOfThree();
        live(M.mate)!.ends_at = isoIn(-60_000);
        await duty.endShift({ organizationId: ORG, userId: M.mate });
        expect(membersOf(elementId)).toHaveLength(2);
    });
});

describe('a crew that ends puts nobody off duty', () => {
    it("the lead's stand-down: every member is back on a solo of their own, every shift still live", async () => {
        const elementId = await crewOfThree();
        await crews.standDownOwnCrew({ organizationId: ORG, userId: M.lead, elementId });
        expect(rows('duty_elements').find((e) => e.id === elementId)).toMatchObject({ stood_down_reason: 'lead', stood_down_by: M.lead });
        for (const id of [M.lead, M.mate, M.third]) {
            expect(live(id), `member ${id} is still on duty`).toBeDefined();
            expect(h.db.elementOf(live(id)!.id as string)).toMatchObject({ kind: 'solo', stood_down_at: null });
        }
    });

    it("only the lead stands their crew down with the member's verb", async () => {
        const elementId = await crewOfThree();
        await expect(crews.standDownOwnCrew({ organizationId: ORG, userId: M.mate, elementId })).rejects.toBeInstanceOf(SecurityDenial);
        expect(rows('duty_elements').find((e) => e.id === elementId)!.stood_down_at).toBeNull();
    });

    it("the officer's stand-down: attributed, each member told generically by id, never the officer, shifts kept", async () => {
        const elementId = await crewOfThree();
        await crews.standDownCrewByOfficer({ organizationId: ORG, elementId, actorId: M.officer });
        expect(rows('duty_elements').find((e) => e.id === elementId)).toMatchObject({ stood_down_reason: 'dispatch', stood_down_by: M.officer });
        expect(h.notified).toHaveLength(1);
        expect(h.notified[0]).toMatchObject({
            kind: 'fyi', category: 'ops_duty', source: 'duty', sourceId: elementId, link: 'roster',
            title: 'Your crew was stood down', to: { users: [M.lead, M.mate, M.third] },
        });
        // Generic: no callsign, no officer's name in the words.
        expect(JSON.stringify([h.notified[0].title, h.notified[0].body])).not.toMatch(/Rescue|M10/);
        for (const id of [M.lead, M.mate, M.third]) expect(live(id)).toBeDefined();
    });

    it('a crew already stood down is refused in words, and nobody is told twice', async () => {
        const elementId = await crewOfThree();
        await crews.standDownCrewByOfficer({ organizationId: ORG, elementId, actorId: M.officer });
        await expect(crews.standDownCrewByOfficer({ organizationId: ORG, elementId, actorId: M.officer })).rejects.toThrow(CREW_WORDS.crewGone);
        expect(h.notified).toHaveLength(1);
    });
});

describe('leaving', () => {
    it('leave puts the member on a solo of their own; not in a crew is refused in words', async () => {
        const elementId = await crewOfThree();
        await crews.leaveCrew({ organizationId: ORG, userId: M.third });
        expect(h.db.elementOf(live(M.third)!.id as string)).toMatchObject({ kind: 'solo' });
        expect(membersOf(elementId)).toHaveLength(2);
        await expect(crews.leaveCrew({ organizationId: ORG, userId: M.third })).rejects.toThrow(CREW_WORDS.notInCrew);
    });

    it('a move to the Client role leaves the crew and keeps the shift (their solo is off every board by role id)', async () => {
        const elementId = await crewOfThree();
        h.db.tables.users.find((u) => u.id === M.mate)!.role_id = ROLE.client;
        await expect(crews.leaveCrewOnDemote(ORG, M.mate)).resolves.toBe(true);
        expect(membersOf(elementId).map((m) => m.shift_id)).not.toContain(live(M.mate)!.id);
        expect(live(M.mate)).toBeDefined();
        await expect(crews.leaveCrewOnDemote(ORG, M.mate)).resolves.toBe(false);
    });
});
