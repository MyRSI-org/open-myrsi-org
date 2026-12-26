// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import { FakeSink, ORG_A, ORG_B, spec } from './helpers/liveSink';

// =============================================================================
// `responder_change` goes to the staff streams AND to the streams of the member it names, so a responder holding
// request:accept alone (no staff join permission) keeps their own Assigned toast, the dock's own-net read and the request
// list's re-read, while a Client's stream and every other off-staff stream hear nothing.
//
// The REAL emit path runs: broadcastToOrg (its STAFF_EVENTS routing) -> publishOrgSignal (the transport tests/setup.ts
// stands in, unmocked here) -> the process's live hub (STAFF_NAMED_EVENTS addressing) -> the streams' sinks.
//
// Mutation-proved: responder_change taken out of STAFF_EVENTS (the Client's and the other member's streams hear it); the
// hub's named-member pass removed (the off-staff responder hears nothing).
// =============================================================================

vi.unmock('../lib/db/realtimePublish.js');

const { liveHub } = await import('../lib/live/hub');
const { broadcastToOrg } = await import('../lib/db/common');

afterEach(() => liveHub.resetForTests());

const STAFF = 1;
const RESPONDER = 2;   // request:accept alone: off staff
const CLIENT = 3;      // the system Client role: never staff
const MEMBER = 4;      // another off-staff member

function open(memberId: number, staff: boolean, orgId = ORG_A): FakeSink {
    const sink = new FakeSink();
    const r = liveHub.open(spec({ orgId, memberId, staff, address: `198.51.100.${memberId}` }), sink);
    expect(r.ok).toBe(true);
    return sink;
}

describe('responder_change: the staff streams and the named responder, nobody else', () => {
    it('a staff stream and the named off-staff responder hear it; a Client and another off-staff member do not', async () => {
        const staff = open(STAFF, true);
        const responder = open(RESPONDER, false);
        const client = open(CLIENT, false);
        const member = open(MEMBER, false);
        const otherOrgStaff = open(STAFF + 10, true, ORG_B);

        const payload = { requestId: 'SR-ABC123', userId: RESPONDER, action: 'assigned' };
        await broadcastToOrg(ORG_A, 'responder_change', payload);

        expect(staff.signals()).toEqual([{ event: 'responder_change', payload }]);
        expect(responder.signals(), 'the named responder lost their own toast').toEqual([{ event: 'responder_change', payload }]);
        expect(client.events(), 'a Client heard of a responder on the org\'s request').toEqual([]);
        expect(member.events(), 'an off-staff member heard of another member\'s assignment').toEqual([]);
        expect(otherOrgStaff.events()).toEqual([]);
    });

    it('naming nobody valid reaches the staff streams alone', async () => {
        const staff = open(STAFF, true);
        const responder = open(RESPONDER, false);
        await broadcastToOrg(ORG_A, 'responder_change', { requestId: 'SR-ABC123', userId: String(RESPONDER), action: 'unassigned' });
        expect(staff.events()).toEqual(['responder_change']);
        expect(responder.events()).toEqual([]);
    });

    it('another staff signal still reaches staff streams only, whatever member its payload names', async () => {
        const staff = open(STAFF, true);
        const responder = open(RESPONDER, false);
        await broadcastToOrg(ORG_A, 'hr_update', { userId: RESPONDER });
        expect(staff.events()).toEqual(['hr_update']);
        expect(responder.events()).toEqual([]);
    });
});
