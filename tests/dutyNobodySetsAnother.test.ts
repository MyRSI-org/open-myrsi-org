// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';
import type { Row } from './fixtures/fleetDb';

// =============================================================================
// Nobody sets another member's duty or crew. The ONLY acts that write another member's shift or membership are exactly
// three, each attributed: the officer's clear (`admin:clear_duty`, cleared_by), the officer's crew stand-down
// (`duty:stand_down_crew`, stood_down_by) and the dispatcher's bring-on (`duty:bring_on`, the audit record names the
// actor).
//
// Executed, not read: every registered `duty:` action and `admin:clear_duty` runs through its REAL handler (the merged
// action map api/services.ts dispatches) and the REAL lib/db against the duty fake, called as the dispatcher calls it
// (userId and organizationId forced to the actor; tests/dutyActions.test.ts pins the forcing), with every target field
// the wire could carry naming ANOTHER member: their id, their crew, their shift, their hull. Their shift and membership
// rows are compared before and after. An action added to the namespace later is swept in by name.
// (Org-wide consequences that are not an act on a member's duty stay outside: the mode flip, a departure, a delete, a
// ban and a move to the Client role, each with its own test.)
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, notified: [] as Array<Record<string, unknown>>, audits: [] as Array<Record<string, unknown>> }));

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
vi.mock('../lib/audit.js', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HULL, PERMS, viewer } = W;
const { cache } = await import('../lib/cache');
const crews = await import('../lib/db/dutyCrews');
const { actions } = await import('../api/services');

/** The three, and nothing else. */
const CROSS_MEMBER_ACTS = ['admin:clear_duty', 'duty:bring_on', 'duty:stand_down_crew'];
const ACTOR = M.officer;
const OTHER_MEMBER = M.mate;
const SWEPT = [...Object.keys(actions).filter((a) => a.startsWith('duty:')), 'admin:clear_duty'].sort();

const rows = (t: string) => h.db.tables[t] ?? [];
/** The other member's duty, whole: their shift rows and every membership of those shifts. */
function dutyOf(userId: number): { shifts: Row[]; memberships: Row[] } {
    const shifts = rows('duty_shifts').filter((s) => s.user_id === userId).map((s) => ({ ...s }));
    const ids = new Set(shifts.map((s) => s.id));
    return { shifts, memberships: rows('duty_element_members').filter((m) => ids.has(m.shift_id)).map((m) => ({ ...m })) };
}

type Handler = (p: Record<string, unknown>) => Promise<unknown>;
async function run(action: string, target: Record<string, unknown>): Promise<void> {
    const handler = (actions as unknown as Record<string, Handler>)[action];
    const payload = { ...target, userId: ACTOR, organizationId: ORG, user: { ...viewer(ACTOR, [...PERMS.dispatcher, 'fleet:manage']), timezone: null, dateFormat: null } };
    try { await handler(payload); } catch { /* a refusal is fine: what matters is what it wrote */ }
}

/** The other member on duty, leading a crew; the actor on duty on a solo of their own. */
async function world(opts: { otherOnDuty: boolean }): Promise<Record<string, unknown>> {
    W.seedDutyWorld(h.db, { mode: 'elements', features: { fleet: true } });
    cache.clear();
    h.notified = [];
    h.audits = [];
    h.db.startShift(ACTOR);
    if (!opts.otherOnDuty) return { targetUserId: OTHER_MEMBER, memberId: OTHER_MEMBER, userShipId: HULL.mates };
    const shift = h.db.startShift(OTHER_MEMBER);
    h.db.startShift(M.third);
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: OTHER_MEMBER, callsign: 'Rescue 1', seat: 'pilot' });
    await crews.joinCrew({ organizationId: ORG, userId: M.third, elementId });
    return {
        targetUserId: OTHER_MEMBER, memberId: OTHER_MEMBER, actorId: OTHER_MEMBER, shiftId: shift.id, elementId,
        callsign: 'Other 2', capability: 'Medical', seat: 'pilot', netKey: null, userShipId: HULL.mates,
    };
}

beforeEach(() => { h.notified = []; h.audits = []; });

describe("Exactly three acts write another member's duty", () => {
    it('the every registered duty: action and the clear', () => {
        expect(SWEPT).toEqual(expect.arrayContaining(CROSS_MEMBER_ACTS));
        expect(SWEPT.length).toBeGreaterThan(CROSS_MEMBER_ACTS.length + 8);
    });

    it("no other action touches the other member's shift or membership, whatever the payload names", async () => {
        const wrote: string[] = [];
        for (const action of SWEPT) {
            for (const otherOnDuty of [true, false]) {
                const target = await world({ otherOnDuty });
                const before = dutyOf(OTHER_MEMBER);
                await run(action, target);
                if (JSON.stringify(dutyOf(OTHER_MEMBER)) !== JSON.stringify(before)) wrote.push(action);
            }
        }
        expect([...new Set(wrote)].sort()).toEqual(CROSS_MEMBER_ACTS);
    });
});

describe('the actor leading a crew the other member is in', () => {
    /** The actor leads; the other member and a third crew with them. */
    async function ledWorld(): Promise<Record<string, unknown>> {
        W.seedDutyWorld(h.db, { mode: 'elements', features: { fleet: true } });
        cache.clear();
        h.db.startShift(ACTOR);
        const shift = h.db.startShift(OTHER_MEMBER);
        h.db.startShift(M.third);
        const { elementId } = await crews.formCrew({ organizationId: ORG, userId: ACTOR, callsign: 'Rescue 1', seat: 'pilot' });
        await crews.joinCrew({ organizationId: ORG, userId: OTHER_MEMBER, elementId });
        await crews.joinCrew({ organizationId: ORG, userId: M.third, elementId });
        return {
            targetUserId: OTHER_MEMBER, memberId: OTHER_MEMBER, shiftId: shift.id, elementId,
            callsign: 'Other 2', capability: 'Medical', seat: 'pilot', netKey: null, userShipId: HULL.mates,
        };
    }

    it("outside the three their shift is never touched, and their membership moves only as the crew's own rules move it", async () => {
        // The lead's own stand-down puts them back on a solo; the lead leaving (leave, end, a new crew) hands them the lead.
        const consequences: Record<string, string> = {};
        for (const action of SWEPT) {
            if (CROSS_MEMBER_ACTS.includes(action)) continue;
            const target = await ledWorld();
            const before = dutyOf(OTHER_MEMBER);
            await run(action, target);
            const after = dutyOf(OTHER_MEMBER);
            expect(after.shifts, action).toEqual(before.shifts);
            if (JSON.stringify(after.memberships) === JSON.stringify(before.memberships)) continue;
            const [was] = before.memberships.filter((m) => m.left_at === null);
            const now = after.memberships.find((m) => m.id === was.id)!;
            if (now.left_at === null && now.is_lead === true && was.is_lead === false) consequences[action] = 'handed the lead';
            else if (now.left_at !== null && h.db.elementOf(String(after.shifts[0].id))?.kind === 'solo') consequences[action] = 'back on a solo';
            else consequences[action] = JSON.stringify({ was, now });
        }
        expect(consequences).toEqual({
            'duty:end': 'handed the lead', 'duty:form_crew': 'handed the lead', 'duty:leave_crew': 'handed the lead', 'duty:stand_down': 'back on a solo',
        });
    });
});

describe('each of the three is attributed', () => {
    it("the clear: the other member's shift ends `cleared`, cleared_by the actor; they are told", async () => {
        const target = await world({ otherOnDuty: true });
        await run('admin:clear_duty', target);
        expect(dutyOf(OTHER_MEMBER).shifts[0]).toMatchObject({ ended_reason: 'cleared', cleared_by: ACTOR });
        expect(h.notified.map((n) => n.to)).toContainEqual({ users: [OTHER_MEMBER] });
    });

    it("the stand-down: their crew stands down by the actor, their shift kept and back on a solo; they are told", async () => {
        const target = await world({ otherOnDuty: true });
        await run('duty:stand_down_crew', target);
        expect(rows('duty_elements').find((e) => e.id === target.elementId)).toMatchObject({ stood_down_reason: 'dispatch', stood_down_by: ACTOR });
        const after = dutyOf(OTHER_MEMBER);
        expect(after.shifts[0]).toMatchObject({ ended_at: null });
        expect(h.db.elementOf(String(after.shifts[0].id))).toMatchObject({ kind: 'solo' });
        expect(h.notified.map((n) => n.to)).toContainEqual({ users: [OTHER_MEMBER, M.third] });
    });

    it('the bring-on: a normal start for them; the one audit record names the actor; they are told', async () => {
        const target = await world({ otherOnDuty: false });
        await run('duty:bring_on', target);
        const [shift] = dutyOf(OTHER_MEMBER).shifts;
        expect(shift).toMatchObject({ ended_at: null, cleared_by: null });
        expect(h.audits).toEqual([expect.objectContaining({ event: 'duty.brought_on', actorUserId: ACTOR, targetUserId: OTHER_MEMBER, shiftId: shift.id })]);
        expect(h.notified.map((n) => n.to)).toEqual([{ users: [OTHER_MEMBER] }]);
    });
});
