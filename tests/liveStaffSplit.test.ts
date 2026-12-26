// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeSink, ORG_A, spec } from './helpers/liveSink';

// =============================================================================
// The staff split, judged on the SERVER. joinsStaffChannel moved to lib/liveWire.ts with the role REQUIRED; the live
// door's admission (lib/live/admit.ts admitMember) judges it from the resolved member and the org's system Client role
// id, and the hub (lib/live/hub.ts) never writes a staff signal to a stream that verdict left out.
//
// Mutation-proved: the Client role id check removed from joinsStaffChannel (the Client cases go red); the unplaced check
// removed (the unplaced cases go red); the hub's `!s.staff` skip removed (a Client's stream receives the staff event);
// admitMember's clientRoleIdOf answering a constant null (the staff member's verdict goes red).
//
// The request board's news: `new_request` reaches exactly the streams whose member reads the whole request board
// (requestBoardVerdict, canReadRequestBoard's rule), whatever their staff verdict: a responder holding request:accept alone
// hears it; a staff member who cannot read the board, and every Client, does not. Mutation-proved: the hub's
// REQUEST_BOARD_EVENTS branch removed (the responder goes red, the hr:view member and the base-topic Client hear it);
// requestBoardVerdict made the staff verdict (the responder goes red).
// =============================================================================

const h = vi.hoisted(() => ({
    user: null as any,
    systemRoles: { client: { id: 9, name: 'Client' } } as any,
    systemRolesThrow: false,
}));

vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: (t: string | undefined) => (t === 'tok' ? { userId: h.user?.id ?? 5, exp: Date.now() + 3_600_000 } : null) };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));
vi.mock('../lib/db', () => ({
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getUserById: async () => h.user,
    getUserByAuthId: async () => null,
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    resolveActingUser: async (u: any) => ({ ...u, permissions: [...(u.permissions ?? []), ...(u.officeOnly ?? [])] }),
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, locked: false, lockedSince: null }),
    getSystemRoles: async () => {
        if (h.systemRolesThrow) throw new Error('down');
        return h.systemRoles;
    },
}));

const { joinsStaffChannel, STAFF_JOIN_PERMS, REQUEST_BOARD_EVENTS } = await import('../lib/liveWire');
const { admitMember, staffVerdict, requestBoardVerdict, requestCrewVerdict } = await import('../lib/live/admit');
const { LiveHub } = await import('../lib/live/hub');

const TENANT = { type: 'TENANT', organizationId: ORG_A, slug: 'a' } as const;
const member = (over: Record<string, unknown> = {}) => ({
    id: 5, organizationId: ORG_A, roleId: 2, permissions: ['operations:view'], role: 'Member', tokensValidFrom: null, discordId: '300000000000000003', auth_user_id: null, ...over,
});

beforeEach(() => {
    h.user = member();
    h.systemRoles = { client: { id: 9, name: 'Client' } };
    h.systemRolesThrow = false;
});

describe('joinsStaffChannel (lib/liveWire.ts), the role required', () => {
    it('a staff permission on a role that is not the Client: staff', () => {
        expect(joinsStaffChannel(['operations:view'], { roleId: 2, clientRoleId: 9 })).toBe(true);
        for (const p of STAFF_JOIN_PERMS) expect(joinsStaffChannel([p], { roleId: 2, clientRoleId: 9 })).toBe(true);
    });

    it('an implied permission counts (the ladder): the clearance synonym joins through intel:view', () => {
        expect(joinsStaffChannel(['intel:view:clearance'], { roleId: 2, clientRoleId: 9 })).toBe(true);
    });

    it('the system Client role id: never staff, whatever the role holds', () => {
        expect(joinsStaffChannel(['operations:view', 'hr:view'], { roleId: 9, clientRoleId: 9 })).toBe(false);
    });

    it('an unplaced Client role (or no role on the member): nobody is staff', () => {
        expect(joinsStaffChannel(['operations:view'], { roleId: 2, clientRoleId: null })).toBe(false);
        expect(joinsStaffChannel(['operations:view'], { roleId: 2, clientRoleId: undefined })).toBe(false);
        expect(joinsStaffChannel(['operations:view'], { roleId: null, clientRoleId: 9 })).toBe(false);
    });

    it('no staff permission: not staff', () => {
        expect(joinsStaffChannel(['request:create', 'academy:view'], { roleId: 2, clientRoleId: 9 })).toBe(false);
        expect(joinsStaffChannel([], { roleId: 2, clientRoleId: 9 })).toBe(false);
    });

    it('the derived tier plays no part: an "Admin" tier with no staff permission is not staff', () => {
        expect(staffVerdict({ ...member({ role: 'Admin', permissions: [] }) } as never, 9)).toBe(false);
        expect(staffVerdict({ ...member({ role: 'Client', permissions: ['fleet:view'] }) } as never, 9)).toBe(true);
    });
});

describe('the live door judges staff on the server (admitMember)', () => {
    it('a member holding a staff permission: staff', async () => {
        const a = await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: '198.51.100.1' });
        expect(a).toMatchObject({ ok: true, staff: true, clientRoleId: 9 });
    });

    it('a member on the Client role id holding a staff permission: admitted, never staff', async () => {
        h.user = member({ roleId: 9, permissions: ['operations:view'] });
        const a = await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: '198.51.100.1' });
        expect(a).toMatchObject({ ok: true, staff: false });
    });

    it('the Client role cannot be placed (no Client, or the read failed): admitted, never staff', async () => {
        h.systemRoles = {};
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, staff: false, clientRoleId: null });
        h.systemRolesThrow = true;
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, staff: false, clientRoleId: null });
    });

    it('staff through a live office grant (resolveActingUser): staff', async () => {
        h.user = member({ permissions: [], officeOnly: ['gov:view'] });
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, staff: true });
    });
});

describe('a Client\'s stream never receives a staff event', () => {
    it('the staff signal reaches the staff stream only; the base signal reaches both', async () => {
        const hub = new LiveHub();
        const staffSink = new FakeSink();
        const clientSink = new FakeSink();
        const staff = await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined });
        h.user = member({ id: 6, roleId: 9 });
        const client = await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined });
        if (!staff.ok || !client.ok) throw new Error('admission failed');
        hub.open(spec({ memberId: 5, staff: staff.staff }), staffSink);
        hub.open(spec({ memberId: 6, staff: client.staff }), clientSink);

        hub.publish(`db-staff-${ORG_A}`, 'operation_update', { id: 'op-1' });
        hub.publish(`db-changes-${ORG_A}`, 'request_update', { id: 'r-1' });

        expect(staffSink.events()).toEqual(['operation_update', 'request_update']);
        expect(clientSink.events()).toEqual(['request_update']);
        hub.resetForTests();
    });

    it('a stream whose verdict changes: losing staff stops staff signals, gaining it starts them with one resync', () => {
        const hub = new LiveHub();
        const sink = new FakeSink();
        const opened = hub.open(spec({ staff: true }), sink);
        if (!opened.ok) throw new Error('refused');
        hub.setStaff(opened.stream, false);
        hub.publish(`db-staff-${ORG_A}`, 'hr_update', { id: 1 });
        expect(sink.events()).toEqual([]);
        hub.setStaff(opened.stream, true);
        hub.publish(`db-staff-${ORG_A}`, 'hr_update', { id: 2 });
        expect(sink.controls().map(c => c.control)).toEqual(['ready', 'resync']);
        expect(sink.signals()).toEqual([{ event: 'hr_update', payload: { id: 2 } }]);
        hub.resetForTests();
    });
});

describe('the request board\'s news reaches the board\'s readers alone', () => {
    it('new_request is the board\'s news', () => {
        expect([...REQUEST_BOARD_EVENTS]).toEqual(['new_request']);
    });

    it('requestBoardVerdict: a board permission on a role that is not the Client; never the Client role, never unplaced', () => {
        expect(requestBoardVerdict(member({ permissions: ['request:accept'] }) as never, 9)).toBe(true);
        expect(requestBoardVerdict(member({ permissions: ['request:dispatch'] }) as never, 9)).toBe(true);
        expect(requestBoardVerdict(member({ permissions: ['hr:view', 'operations:view'] }) as never, 9)).toBe(false);
        expect(requestBoardVerdict(member({ roleId: 9, permissions: ['request:accept'] }) as never, 9)).toBe(false);
        expect(requestBoardVerdict(member({ permissions: ['request:accept'] }) as never, null)).toBe(false);
        expect(requestBoardVerdict(member({ roleId: null, permissions: ['request:accept'] }) as never, 9)).toBe(false);
    });

    it('admitMember: a responder holding request:accept alone is no staff, and reads the board', async () => {
        h.user = member({ permissions: ['request:accept'] });
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, staff: false, requestBoard: true });
        h.user = member({ roleId: 9, permissions: ['request:accept'] });
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, staff: false, requestBoard: false });
        h.user = member({ permissions: ['hr:view'] });
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, staff: true, requestBoard: false });
        h.systemRoles = {};
        h.user = member({ permissions: ['request:accept'] });
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, requestBoard: false });
    });

    it('the crew verdict: any member off the Client role, never a Client, nobody unplaced', async () => {
        expect(requestCrewVerdict(member({ permissions: [] }) as never, 9)).toBe(true);
        expect(requestCrewVerdict(member({ roleId: 9, permissions: ['request:accept'] }) as never, 9)).toBe(false);
        expect(requestCrewVerdict(member({ permissions: ['request:accept'] }) as never, null)).toBe(false);
        expect(requestCrewVerdict(member({ roleId: null }) as never, 9)).toBe(false);
        h.user = member({ permissions: [] });
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, staff: false, requestBoard: false, requestCrew: true });
        h.user = member({ roleId: 9, permissions: ['request:create'] });
        expect(await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined })).toMatchObject({ ok: true, requestCrew: false });
    });

    it('a stream gaining the crew verdict gets one resync; losing it is silent', () => {
        const hub = new LiveHub();
        const sink = new FakeSink();
        const opened = hub.open(spec({ requestCrew: false }), sink);
        if (!opened.ok) throw new Error('refused');
        hub.setVerdict(opened.stream, false, false, true);
        expect(sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
        hub.setVerdict(opened.stream, false, false, false);
        expect(sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
        expect(opened.stream.requestCrew).toBe(false);
        // Not given, the crew verdict stays as it is (setStaff).
        hub.setVerdict(opened.stream, false, false, true);
        hub.setStaff(opened.stream, true);
        expect(opened.stream.requestCrew).toBe(true);
        hub.resetForTests();
    });

    it('through the hub: the responder and the dispatcher hear { id }; a staff member off the board and a Client hear nothing', async () => {
        const hub = new LiveHub();
        const who = [
            { id: 11, roleId: 2, permissions: ['request:accept'] },
            { id: 12, roleId: 3, permissions: ['operations:view', 'request:dispatch'] },
            { id: 13, roleId: 4, permissions: ['hr:view'] },
            { id: 14, roleId: 9, permissions: ['request:accept', 'request:create'] },
        ];
        const sinks = new Map<number, InstanceType<typeof FakeSink>>();
        for (const [i, w] of who.entries()) {
            h.user = member(w);
            const a = await admitMember({ ctx: TENANT as never, token: 'tok', actorIp: undefined });
            if (!a.ok) throw new Error('admission failed');
            const sink = new FakeSink();
            sinks.set(w.id, sink);
            hub.open(spec({ memberId: w.id, address: `198.51.100.${20 + i}`, staff: a.staff, requestBoard: a.requestBoard, client: w.roleId === 9 }), sink);
        }
        hub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'SR-1' });
        // Whatever topic carries it: a base-topic new_request reaches the board's readers alone too.
        hub.publish(`db-changes-${ORG_A}`, 'new_request', { id: 'SR-2' });
        expect(sinks.get(11)!.signals()).toEqual([{ event: 'new_request', payload: { id: 'SR-1' } }, { event: 'new_request', payload: { id: 'SR-2' } }]);
        expect(sinks.get(12)!.signals()).toEqual([{ event: 'new_request', payload: { id: 'SR-1' } }, { event: 'new_request', payload: { id: 'SR-2' } }]);
        expect(sinks.get(13)!.signals()).toEqual([]);
        expect(sinks.get(14)!.signals()).toEqual([]);
        hub.resetForTests();
    });

    it('a stream whose board verdict changes: losing it stops the news, gaining it starts it with one resync', () => {
        const hub = new LiveHub();
        const sink = new FakeSink();
        const opened = hub.open(spec({ requestBoard: true }), sink);
        if (!opened.ok) throw new Error('refused');
        hub.setVerdict(opened.stream, false, false);
        hub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'SR-1' });
        expect(sink.events()).toEqual([]);
        expect(sink.controls().filter(c => c.control === 'resync')).toHaveLength(0);
        hub.setVerdict(opened.stream, false, true);
        expect(sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
        hub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'SR-2' });
        expect(sink.events()).toEqual(['new_request']);
        // Gaining both at once is one resync.
        hub.setVerdict(opened.stream, false, false);
        hub.setVerdict(opened.stream, true, true);
        expect(sink.controls().filter(c => c.control === 'resync')).toHaveLength(2);
        hub.resetForTests();
    });
});
