// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';

// =============================================================================
// The duty notices are generic: every one goes through notify(), an fyi (no owed work), addressed by member id, never
// to the actor, with a deep link the spine accepts, and words that carry nobody's name or handle, no callsign, no
// capability, no request reference and no text the actor chose; metadata, where there is any, is ids only.
//   - the officer's clear (`duty_cleared`), the officer's crew stand-down (`duty_crew_stood_down`), the dispatcher's
//     bring-on (`duty_brought_on`) and a tasking's responder notice (`responder`, the words a one-member add sends).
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
    createNotification: async () => null,
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/requestIntel.js', () => ({ afterRequestMove: async () => undefined, afterRequestRated: async () => undefined }));
vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HOUR, isoIn } = W;
const { cache } = await import('../lib/cache');
const duty = await import('../lib/db/duty');
const crews = await import('../lib/db/dutyCrews');
const { taskElement } = await import('../lib/db/requests');
const { isNotificationLink } = await import('../lib/notificationSpine');

const REQ = 'SR-BBBBBB';
const rows = (t: string) => h.db.tables[t] ?? [];
/** Every word on the seeded world a notice must never carry. */
const LEAKS = (): RegExp => {
    const names = rows('users').flatMap((u) => [String(u.name), String(u.rsi_handle)]);
    return new RegExp([...names, 'Rescue 1', 'Medical', REQ, 'SR-'].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
};

async function crewOfTwo(): Promise<string> {
    h.db.startShift(M.lead, { capability: 'Medical' });
    h.db.startShift(M.mate, { ends_at: isoIn(2.5 * HOUR) });
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1', seat: 'pilot' });
    await crews.joinCrew({ organizationId: ORG, userId: M.mate, elementId });
    return elementId;
}

function expectGeneric(n: Record<string, unknown>, opts: { type: string; actor: number; to: number[] }): void {
    expect(n.type).toBe(opts.type);
    expect(n.kind).toBe('fyi');
    expect(n.organizationId).toBe(ORG);
    expect(n.to).toEqual({ users: opts.to });
    expect((n.to as { users: number[] }).users).not.toContain(opts.actor);
    expect(isNotificationLink(n.link)).toBe(true);
    expect(`${n.title} ${n.body}`).not.toMatch(LEAKS());
    for (const v of Object.values((n.metadata ?? {}) as Record<string, unknown>)) expect(typeof v === 'number' || (typeof v === 'string' && /^SR-|^[0-9a-f-]{36}$/.test(v))).toBe(true);
}

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    h.notified = [];
    cache.clear();
});

describe('each duty notice sends', () => {
    it("the officer's clear", async () => {
        h.db.startShift(M.mate, { capability: 'Medical' });
        await duty.clearShift({ organizationId: ORG, targetUserId: M.mate, clearedBy: M.officer });
        expect(h.notified).toHaveLength(1);
        expectGeneric(h.notified[0], { type: 'duty_cleared', actor: M.officer, to: [M.mate] });
    });

    it("the officer's crew stand-down", async () => {
        const elementId = await crewOfTwo();
        h.notified = [];
        await crews.standDownCrewByOfficer({ organizationId: ORG, elementId, actorId: M.officer });
        expect(h.notified).toHaveLength(1);
        expectGeneric(h.notified[0], { type: 'duty_crew_stood_down', actor: M.officer, to: [M.lead, M.mate] });
    });

    it("the dispatcher's bring-on (no actor-chosen text: the capability the desk picked is not in it)", async () => {
        await duty.bringOnShift({ organizationId: ORG, targetUserId: M.mate, actorId: M.officer, capability: 'Medical' });
        expect(h.notified).toHaveLength(1);
        expectGeneric(h.notified[0], { type: 'duty_brought_on', actor: M.officer, to: [M.mate] });
    });

    it("a tasking's responder notice: one for the crew, the words a one-member add sends", async () => {
        const elementId = await crewOfTwo();
        rows('service_requests').push({ id: REQ, organization_id: ORG, status: 'Submitted', client_id: M.client, created_at: isoIn(-HOUR), service_type: 'Medical', lead_responder_id: null, updated_at: isoIn(-HOUR), queued_reason: null, accepted_at: null, triaged_at: null, closed_at: null, urgency: 'High' });
        h.notified = [];
        await taskElement(REQ, elementId, M.officer, ORG);
        expect(h.notified).toHaveLength(1);
        expectGeneric(h.notified[0], { type: 'responder', actor: M.officer, to: [M.lead, M.mate] });
        expect(h.notified[0]).toMatchObject({ title: 'Mission Assignment', body: 'You have been added as a responder to a service request.' });
    });
});
