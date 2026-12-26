// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';
import type { Row } from './fixtures/fleetDb';

// =============================================================================
// Tasking an element (lib/db/requests.ts taskElement against 031's duty_task_element, modelled in
// tests/fixtures/dutyDb.ts).
//   - a solo and a crew are the same write: one duty_task_element statement writes every open member's responder row,
//     each carrying the element id and its callsign;
//   - The after-add half runs once per tasking
//   - a member who joins a TASKED crew is added the same way (signalled, not told: they are the actor; no second move);
//   - both ids in this org (another org's request or element, or a malformed id, is a SecurityDenial, nothing written);
//   - refused in words with nothing written: a closed request, a stood-down crew, the mode below Elements.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeDutyDb,
    notified: [] as Array<Record<string, unknown>>,
    told: [] as Array<{ userId: number; input: Record<string, unknown> }>,
    moves: [] as Array<{ requestId: string; next: string; caution?: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async (input: Record<string, unknown>) => { h.notified.push(input); return { recipientIds: [], notificationIds: [] }; },
    createNotification: async (_org: string, userId: number, input: Record<string, unknown>) => { h.told.push({ userId, input }); return null; },
    resolveNotifications: async () => 0,
}));
// The decision record's writer: what a move hands it is the boundary this file counts.
vi.mock('../lib/db/requestIntel.js', () => ({
    afterRequestMove: async (_org: string, m: { requestId: string; next: string; caution?: unknown }) => { h.moves.push(m); },
    afterRequestRated: async () => undefined,
}));

const W = await import('./fixtures/dutyDb');
const { ORG, OTHER, M, HOUR, isoIn } = W;
const { cache } = await import('../lib/cache');
const { SecurityDenial } = await import('../lib/errors');
const { taskElement } = await import('../lib/db/requests');
const crews = await import('../lib/db/dutyCrews');
const { CREW_WORDS } = await import('../lib/dutyCrew');
const { ServiceRequestStatus } = await import('../types');

const REQ = 'SR-AAAAAA';
const rows = (t: string) => h.db.tables[t] ?? [];
const responders = () => rows('request_responders').filter((r) => r.request_id === REQ);
const taskingStatements = () => h.db.calls.filter((c) => c.table === 'request_responders' && c.verb === 'insert');
const CAUTION = { actor: { id: M.officer, permissions: ['request:dispatch'] }, riskReason: 'Known pirate' };

function seedRequest(over: Row = {}): void {
    rows('service_requests').push({ id: REQ, organization_id: ORG, status: ServiceRequestStatus.Submitted, client_id: M.client, created_at: isoIn(-HOUR), service_type: 'Medical', lead_responder_id: null, updated_at: isoIn(-HOUR), queued_reason: null, accepted_at: null, triaged_at: null, closed_at: null, urgency: 'High', ...over });
}

async function crewOf(ids: number[]): Promise<string> {
    for (const id of ids) h.db.startShift(id, { ends_at: isoIn((2 + id / 100) * HOUR) });
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: ids[0], callsign: 'Rescue 1', seat: 'pilot' });
    for (const id of ids.slice(1)) await crews.joinCrew({ organizationId: ORG, userId: id, elementId });
    return elementId;
}

const nothingWritten = (before: number) => {
    expect(responders()).toEqual([]);
    expect(taskingStatements()).toHaveLength(before);
    expect(rows('service_requests').find((r) => r.id === REQ)!.status).toBe(ServiceRequestStatus.Submitted);
    expect(h.notified).toEqual([]);
    expect(h.moves).toEqual([]);
};

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    h.notified = [];
    h.told = [];
    h.moves = [];
    cache.clear();
});

describe('a crew and a solo are the same write', () => {
    it('a crew of three: every member in ONE statement, each with the element and its callsign; the lead claimed; accepted', async () => {
        const elementId = await crewOf([M.lead, M.mate, M.third]);
        seedRequest();
        const result = await taskElement(REQ, elementId, M.officer, ORG, CAUTION);

        expect(result).toEqual({ added: [M.lead, M.mate, M.third], moved: true });
        expect(taskingStatements()).toHaveLength(1);
        expect(responders().map((r) => [r.user_id, r.element_id, r.crew_callsign])).toEqual([
            [M.lead, elementId, 'Rescue 1'], [M.mate, elementId, 'Rescue 1'], [M.third, elementId, 'Rescue 1'],
        ]);
        const req = rows('service_requests').find((r) => r.id === REQ)!;
        expect(req.status).toBe(ServiceRequestStatus.Accepted);
        expect(req.lead_responder_id).toBe(M.lead);
        const assigned = h.db.emits.filter((e) => e.event === 'responder_change').map((e) => e.payload);
        expect(assigned).toEqual([M.lead, M.mate, M.third].map((userId) => ({ requestId: REQ, userId, action: 'assigned' })));
        expect(h.db.emits.some((e) => e.event === 'duty_update')).toBe(true);
    });

    it("a solo: the same write, the member's one row with the element and no callsign", async () => {
        const shift = h.db.startShift(M.mate);
        const solo = h.db.elementOf(shift.id as string)!;
        seedRequest();
        const result = await taskElement(REQ, solo.id, M.officer, ORG);
        expect(result).toEqual({ added: [M.mate], moved: true });
        expect(taskingStatements()).toHaveLength(1);
        expect(responders().map((r) => [r.user_id, r.element_id, r.crew_callsign])).toEqual([[M.mate, solo.id, null]]);
        expect(rows('service_requests').find((r) => r.id === REQ)!.lead_responder_id).toBe(M.mate);
    });

    it('a member already responding keeps their row, gaining the element; only the others are new', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest({ status: ServiceRequestStatus.Accepted, lead_responder_id: M.mate });
        rows('request_responders').push({ request_id: REQ, user_id: M.mate, element_id: null, crew_callsign: null });
        const result = await taskElement(REQ, elementId, M.officer, ORG);
        expect(result).toEqual({ added: [M.lead], moved: false });
        expect(responders()).toHaveLength(2);
        expect(responders().find((r) => r.user_id === M.mate)).toMatchObject({ element_id: elementId, crew_callsign: 'Rescue 1' });
        expect(rows('service_requests').find((r) => r.id === REQ)!.lead_responder_id).toBe(M.mate);
        expect(h.notified).toHaveLength(1);
        expect(h.notified[0].to).toEqual({ users: [M.lead] });
    });
});

describe('the notice and the decision record', () => {
    it('one responder notice for the whole crew, generic, by id, linking the request; never to the actor', async () => {
        // The officer flies in the crew they task: everyone else is told, they are not.
        const elementId = await crewOf([M.lead, M.mate, M.officer]);
        seedRequest();
        await taskElement(REQ, elementId, M.officer, ORG);
        expect(h.notified).toHaveLength(1);
        const n = h.notified[0];
        expect(n).toMatchObject({
            to: { users: [M.lead, M.mate] }, excludeUserIds: [M.officer], kind: 'fyi', category: 'ops_duty',
            source: 'request', sourceId: REQ, type: 'responder', link: `?view=request-detail&request=${REQ}`,
        });
        expect(JSON.stringify([n.title, n.body])).not.toMatch(/Rescue|M7|M8|M10|SR-/);
    });

    it("one decision record per tasking on a cautioned requester, the actor's caution passed through, never one per member", async () => {
        const elementId = await crewOf([M.lead, M.mate, M.third]);
        seedRequest();
        await taskElement(REQ, elementId, M.officer, ORG, CAUTION);
        expect(h.moves).toEqual([{ requestId: REQ, next: ServiceRequestStatus.Accepted, caution: CAUTION }]);
    });
});

describe('a joiner while tasked', () => {
    it('is added the same way: a row with the element and callsign, signalled, not told (the actor), no second move', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest();
        await taskElement(REQ, elementId, M.officer, ORG, CAUTION);
        h.notified = [];
        h.db.emits = [];
        h.db.startShift(M.third);
        await crews.joinCrew({ organizationId: ORG, userId: M.third, elementId });

        expect(responders().find((r) => r.user_id === M.third)).toMatchObject({ element_id: elementId, crew_callsign: 'Rescue 1' });
        expect(h.db.emits.filter((e) => e.event === 'responder_change').map((e) => e.payload)).toEqual([{ requestId: REQ, userId: M.third, action: 'assigned' }]);
        expect(h.notified).toEqual([]);
        expect(h.moves).toHaveLength(1);
    });

    it('a crew answering no active request adds nobody on a join', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest();
        await taskElement(REQ, elementId, M.officer, ORG);
        rows('service_requests').find((r) => r.id === REQ)!.status = ServiceRequestStatus.Success;
        h.db.startShift(M.third);
        await crews.joinCrew({ organizationId: ORG, userId: M.third, elementId });
        expect(responders().map((r) => r.user_id)).toEqual([M.lead, M.mate]);
    });
});

describe('both ids in this org', () => {
    it("another org's request is a SecurityDenial; nothing written", async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest({ organization_id: OTHER });
        await expect(taskElement(REQ, elementId, M.officer, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(responders()).toEqual([]);
        expect(taskingStatements()).toHaveLength(0);
    });

    it("another org's element, and a malformed id, are a SecurityDenial; nothing written", async () => {
        await crewOf([M.lead, M.mate]);
        const foreign = h.db.startShift(M.outsider);
        const foreignSolo = h.db.elementOf(foreign.id as string)!;
        seedRequest();
        await expect(taskElement(REQ, foreignSolo.id, M.officer, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(taskElement(REQ, "1' OR 1=1", M.officer, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        nothingWritten(0);
    });
});

describe('refused in words, nothing written', () => {
    it('a closed request', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest({ status: ServiceRequestStatus.Success });
        await expect(taskElement(REQ, elementId, M.officer, ORG)).rejects.toThrow('This request is closed.');
        expect(responders()).toEqual([]);
        expect(taskingStatements()).toHaveLength(0);
    });

    it('a crew that has stood down', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        await crews.standDownOwnCrew({ organizationId: ORG, userId: M.lead, elementId });
        seedRequest();
        h.notified = [];
        await expect(taskElement(REQ, elementId, M.officer, ORG)).rejects.toThrow(CREW_WORDS.crewGone);
        nothingWritten(0);
    });

    it('the mode below Elements', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest();
        rows('settings')[0].value = { name: 'ORG', dutyMode: 'availability' };
        cache.clear();
        await expect(taskElement(REQ, elementId, M.officer, ORG)).rejects.toThrow(CREW_WORDS.noCrews);
        nothingWritten(0);
    });
});

describe('never a Client by the Client ROLE ID (defence beside the demote wires)', () => {
    const toClient = (id: number) => { rows('users').find((u) => u.id === id)!.role_id = W.ROLE.client; };
    const UNREAD = "MyRSI couldn't task that crew just now. Try again.";

    it('a crew still holding a member moved to the Client role: refused in words, nobody written', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest();
        h.notified = [];
        toClient(M.mate);
        await expect(taskElement(REQ, elementId, M.officer, ORG)).rejects.toThrow('They cannot accept requests.');
        nothingWritten(0);
    });

    it("a demoted Client's own solo: refused the same way", async () => {
        h.db.startShift(M.mate);
        const solo = h.db.elementOf(h.db.liveShift(M.mate)!.id as string)!;
        seedRequest();
        toClient(M.mate);
        await expect(taskElement(REQ, solo.id, M.officer, ORG)).rejects.toThrow('They cannot accept requests.');
        nothingWritten(0);
    });

    it('the members not readable, or the Client role not placed: refused (fail closed), nobody written', async () => {
        const elementId = await crewOf([M.lead, M.mate]);
        seedRequest();
        h.notified = [];
        h.db.failNext.push({ table: 'duty_element_members', verb: 'select' });
        await expect(taskElement(REQ, elementId, M.officer, ORG)).rejects.toThrow(UNREAD);
        nothingWritten(0);
        h.db.tables.roles = rows('roles').filter((r) => r.organization_id !== ORG);
        cache.clear();
        await expect(taskElement(REQ, elementId, M.officer, ORG)).rejects.toThrow(UNREAD);
        nothingWritten(0);
    });
});
