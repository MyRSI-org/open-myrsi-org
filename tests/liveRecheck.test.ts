// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeSink, ORG_A, ORG_B, spec } from './helpers/liveSink';
import { trippedReads } from './helpers/sessionTripwire';

// =============================================================================
// Re-judging the live relay's streams. The cut door (lib/db/commsCutSignal.ts, the REAL one here) is lib/live/recheck.ts's
// second consumer: signalCutOff re-judges those members' streams, signalOrgCheck every stream of the org, signalRoomCheck
// the board streams of that room's operation in every org. A narrowing ends (`access`) or quiets (staff off) a stream at
// once; a widening shows at the minute pass, with one `resync`; a read that fails holds. revokeUserSessions closes the
// member's streams (`revoked`, or `signed_out` for their own sign-out); the force-logout writer closes every stream issued
// before its watermark; a close ends a held member's streams (`closed`, the closed answer) and keeps the operator's, at
// once from the operator and within the phase tick for a clock-driven close. The minute pass over the dispatcher's own
// fixtures: tests/liveAdmissionParity.
//
// Mutation-proved: the live consumer removed from signalCutOff (the narrowing cases go red), from signalOrgCheck, from
// signalRoomCheck; recheck's setStaff call removed (the quiet and widening cases); the 503 hold turned into an end (the
// failing-read case); revokeUserSessions' hub call removed; endStreamsSignedBefore's comparison inverted; closeHeldStreams'
// passesWindow filter removed (the operator's stream goes red); the phase ticker not registered; the hold bound removed (a
// board stream held for ever); claimVerdict always true (a slow pass undoes the cut's narrowing). The run's concurrency set to
// 1 (max in flight 1), the verdicts applied after every member is judged (the banned member waits on another's read), no
// deadline (a hung admission holds the pass for ever), the org-stream hold bound removed (staff kept after two holds), a
// refusal sequence-gated again (the stale admitted verdict drops it), the door's session-end memory removed (a revoke
// mid-admission leaves the stream). The keyless-lows review (MEDIUM): work added after the deadline dropped again (a late org
// read's refusal and a late member's board refusal never applied), and that work run outside the bound (max in flight past the
// concurrency). The relay's leftovers: the quiet's claimVerdict removed (the pre-move keep turns staff back on), claim
// resetting holds whatever the sequence (the board lives a pass longer, the late keep ends the run), a pass's slots made the
// run's own (40 judgements out). Their review: applyStaff's begun check removed (a keep read before a cut gives a Client staff
// signals, the cut held or still out), keyed to the counted hold (the cut still out), made to stop a narrowing, made to refuse
// the newest judgement's own late keep; the holds-first order removed (the same four members quiet on every pass, a member who
// left kept, slow passes quieting members for good), its count capped at the bound (the members of a short pass never come
// round). Their verify: a pass's slots made one run's worth (one blip quiets every org's staff and sends every board back
// through the door; two hung orgs quiet the rest), the run's own eight removed (twenty-four asked by one tick), a cut's run
// given the pass's slots (the ban waits behind it).
// =============================================================================

const CLIENT_ROLE = 9;
const OP = '30000000-0000-4000-8000-000000000003';
const OTHER_OP = '30000000-0000-4000-8000-000000000004';
const ISSUED_MS = Date.parse('2026-11-01T00:00:00Z');

const h = vi.hoisted(() => ({
    members: new Map<number, any>(),
    membersThrow: false,
    /** Set: the members read waits on it (an org read slower than the run's deadline). */
    membersGate: null as null | Promise<void>,
    bans: new Map<number, any>(),
    banThrows: false,
    enforcement: { suspended: false, locked: false, lockedSince: null } as any,
    forceLogout: null as string | null,
    settings: {} as Record<string, unknown>,
    boardAnswers: new Map<string, { status: number; body: unknown }>(),
    boardAsked: [] as Array<{ org: string; op: string; user: number; rejudge: boolean }>,
    /** Set: the next office-seat read waits on it (a slow judgement), then reads the row it was handed. */
    actingGate: null as null | Promise<void>,
    /** How long every office-seat read takes (a slow database, under fake timers). */
    actingMs: 0,
    /** Set: awaited by every office-seat read (a blip that hangs some of them). */
    acting: null as null | (() => Promise<void>),
    revokeWrites: [] as Array<Record<string, unknown>>,
}));

vi.unmock('../lib/db/commsCutSignal.js');
vi.mock('../lib/commsCut', () => ({
    cutOffMembers: async () => undefined,
    checkRoom: async () => ({}),
    checkOrgNets: async () => ({}),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/context', () => ({
    resolveContext: async () => ({ type: 'UNKNOWN' }),
    contextForOrg: async (org: string) => ({ type: 'TENANT', organizationId: org, ownerId: 'owner-auth', slug: 'x' }),
    // The org row once: the context and the enforcement fixture, judged when a gate asks.
    contextAndEnforcementForOrg: async (org: string) => ({
        ctx: { type: 'TENANT', organizationId: org, ownerId: 'owner-auth', slug: 'x' },
        enforcement: async () => h.enforcement,
    }),
}));
vi.mock('../lib/db', () => ({
    getMembersForLiveRecheck: async (org: string, ids: number[]) => {
        if (h.membersThrow) throw new Error('down');
        if (h.membersGate) await h.membersGate;
        const out = new Map<number, any>();
        for (const id of ids) {
            const u = h.members.get(id);
            // As re-judging hands them, a copy armed against LIVE_RECHECK_OMITS (a gate that reads one goes red).
            if (u && u.organizationId === org) out.set(id, (await import('./helpers/sessionTripwire')).sessionTripwire({ ...u }, (await import('../lib/sessionUser')).LIVE_RECHECK_OMITS));
        }
        return out;
    },
    getSessionRevocationWatermark: async () => ({ timestamp: h.forceLogout, degraded: false }),
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' } }),
    findActiveBansFor: async (_org: string, subjects: Array<{ userId: number }>) => {
        if (h.banThrows) throw new Error('down');
        return new Map(subjects.filter(s => h.bans.has(s.userId)).map(s => [s.userId, h.bans.get(s.userId)]));
    },
    getOrgEnforcement: async () => h.enforcement,
    grantingPolicyMemo: () => new Map(),
    batchedSeatSource: () => async () => [],
    LIVE_RECHECK_MEMBER_CHUNK: 200,
    resolveActingUser: async (u: any) => {
        const gate = h.actingGate;
        if (gate) {
            h.actingGate = null;
            await gate;
        }
        if (h.actingMs) await new Promise((r) => setTimeout(r, h.actingMs));
        if (h.acting) await h.acting();
        return { ...u, permissions: [...(u.permissions ?? []), ...(u.officeOnly ?? [])] };
    },
    getPlatformSettings: async () => h.settings,
}));
// revokeUserSessions runs for real: its write matched, then the hub.
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const chain: any = {
        update: (row: Record<string, unknown>) => { h.revokeWrites.push(row); return chain; },
        eq: () => chain,
        select: () => chain,
        maybeSingle: async () => ({ data: { id: 1 }, error: null }),
    };
    return { ...actual, supabase: { from: () => chain } };
});

const { signalCutOff, signalOrgCheck, signalRoomCheck } = await import('../lib/db/commsCutSignal');
const { liveHub } = await import('../lib/live/hub');
const recheck = await import('../lib/live/recheck');
const { revokeUserSessions } = await import('../lib/db/users');

const member = (id: number, over: Record<string, unknown> = {}) => ({
    id, organizationId: ORG_A, roleId: 2, permissions: [] as string[], role: 'Member', tokensValidFrom: null,
    discordId: `30000000000000000${id}`, auth_user_id: null, ...over,
});

function openStream(over: Parameters<typeof spec>[0] = {}) {
    const sink = new FakeSink();
    // As the door opens a member off the Client role: a crew seat opens a request to them (requestCrewVerdict).
    const opened = liveHub.open(spec({ sessionIssuedAtMs: ISSUED_MS, requestCrew: true, ...over }), sink);
    if (!opened.ok) throw new Error('not opened');
    return { sink, stream: opened.stream };
}

const lastControl = (sink: FakeSink) => sink.controls().at(-1);
const endedWith = (sink: FakeSink) => {
    const c = lastControl(sink);
    return sink.ended && c?.control === 'end' ? (c.data as { reason?: string } | undefined)?.reason : undefined;
};

beforeEach(() => {
    h.members = new Map([[1, member(1, { permissions: ['hr:view'] })], [2, member(2, { permissions: ['hr:view'] })], [7, member(7, { organizationId: ORG_B, permissions: ['operations:view'] })]]);
    h.membersThrow = false;
    h.membersGate = null;
    h.bans = new Map();
    h.banThrows = false;
    h.enforcement = { suspended: false, locked: false, lockedSince: null };
    h.forceLogout = null;
    h.settings = {};
    h.boardAnswers = new Map();
    h.boardAsked = [];
    h.revokeWrites = [];
    h.actingGate = null;
    h.actingMs = 0;
    h.acting = null;
    recheck.setBoardJudge(async ({ ctx, user, operationId, rejudge }) => {
        h.boardAsked.push({ org: ctx.organizationId as string, op: operationId, user: user.id, rejudge });
        return h.boardAnswers.get(`${ctx.organizationId}:${operationId}`) ?? { status: 200, body: { success: true, data: { admitted: true } } };
    });
});
afterEach(() => {
    liveHub.resetForTests();
    recheck.resetLiveRecheckForTests();
    recheck.setBoardJudge(null);
    vi.useRealTimers();
});

describe('the cut door re-judges at once (a narrowing)', () => {
    it('signalCutOff: a member who lost every staff permission stops hearing staff signals; another member keeps them', async () => {
        const one = openStream({ memberId: 1, staff: true });
        const two = openStream({ memberId: 2, staff: true, address: '198.51.100.2' });
        h.members.set(1, member(1, { permissions: [] }));
        h.members.set(2, member(2, { permissions: [] }));
        signalCutOff(ORG_A, [1], 'role_change');
        await vi.waitFor(() => expect(one.stream.staff).toBe(false));
        liveHub.publish(`db-staff-${ORG_A}`, 'hr_update', { id: 1 });
        expect(one.sink.events()).not.toContain('hr_update');
        expect(one.sink.ended).toBe(false);
        // Member 2 was not named: their verdict waits for the minute pass.
        expect(two.sink.events()).toContain('hr_update');
    });

    it('signalCutOff: a member moved to the Client role keeps the base stream with no staff signal', async () => {
        const one = openStream({ memberId: 1, staff: true });
        h.members.set(1, member(1, { roleId: CLIENT_ROLE, permissions: ['hr:view'] }));
        signalCutOff(ORG_A, 1, 'departure');
        await vi.waitFor(() => expect(one.stream.staff).toBe(false));
        expect(one.sink.ended).toBe(false);
    });

    it('signalCutOff: a responder moved to the Client role stops hearing the request board\'s news', async () => {
        const one = openStream({ memberId: 1, staff: false, requestBoard: true });
        liveHub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'SR-1' });
        expect(one.sink.events()).toEqual(['new_request']);
        h.members.set(1, member(1, { roleId: CLIENT_ROLE, permissions: ['request:accept'] }));
        signalCutOff(ORG_A, 1, 'departure');
        await vi.waitFor(() => expect(one.stream.requestBoard).toBe(false));
        liveHub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'SR-2' });
        expect(one.sink.events()).toEqual(['new_request']);
        expect(one.sink.ended).toBe(false);
    });

    it('signalCutOff: a banned member\'s streams end (`access`)', async () => {
        const one = openStream({ memberId: 1 });
        h.bans.set(1, { id: 4, reason: 'r', expiresAt: null, bannedAt: '2026-11-02' });
        signalCutOff(ORG_A, [1], 'banned');
        await vi.waitFor(() => expect(endedWith(one.sink)).toBe('access'));
    });

    it('signalCutOff: a removed member (no longer read in the org) ends (`access`)', async () => {
        const one = openStream({ memberId: 1 });
        h.members.delete(1);
        signalCutOff(ORG_A, [1], 'removed');
        await vi.waitFor(() => expect(endedWith(one.sink)).toBe('access'));
    });

    it('signalOrgCheck: a suspended org ends every stream of that org and no other', async () => {
        const one = openStream({ memberId: 1 });
        const two = openStream({ memberId: 2, address: '198.51.100.2' });
        const other = openStream({ memberId: 7, orgId: ORG_B, address: '198.51.100.3' });
        h.enforcement = { suspended: true, locked: false, lockedSince: null };
        signalOrgCheck(ORG_A, 'org_suspended');
        await vi.waitFor(() => expect(endedWith(one.sink)).toBe('access'));
        await vi.waitFor(() => expect(endedWith(two.sink)).toBe('access'));
        expect(other.sink.ended).toBe(false);
    });

    it('signalRoomCheck: the operation\'s board streams in EVERY org are re-judged by the board admission; a refused viewer ends', async () => {
        const host = openStream({ memberId: 1, operationId: OP });
        const ally = openStream({ memberId: 7, orgId: ORG_B, operationId: OP, address: '198.51.100.3' });
        const elsewhere = openStream({ memberId: 2, operationId: OTHER_OP, address: '198.51.100.2' });
        const orgStream = openStream({ memberId: 1, address: '198.51.100.4' });
        // The dispatcher's answer for an ally no longer accepted: the ONE 404 (operation:board_admit, tests/liveBoard.test.ts).
        h.boardAnswers.set(`${ORG_B}:${OP}`, { status: 404, body: { success: false, message: 'Operation not found or access denied.', code: 'OP_NOT_FOUND' } });
        signalRoomCheck(ORG_A, `op-radio-${OP}`, 'ally_removed');
        await vi.waitFor(() => expect(endedWith(ally.sink)).toBe('access'));
        expect(h.boardAsked.map(a => `${a.org}:${a.user}`).sort()).toEqual([`${ORG_A}:1`, `${ORG_B}:7`]);
        // The server's own re-judging: past the member's action throttle (api/liveBoard.ts rejudgeAsMember).
        expect(h.boardAsked.every(a => a.rejudge === true)).toBe(true);
        expect(host.sink.ended).toBe(false);
        expect(elsewhere.sink.ended).toBe(false);
        expect(orgStream.sink.ended).toBe(false);
    });

    it('a read that fails holds the stream as it is ("could not tell" is never "refused"); twice in a row it loses staff signals, never the stream', async () => {
        const one = openStream({ memberId: 1, staff: true });
        h.banThrows = true;
        h.bans.set(1, { id: 4, reason: 'r', expiresAt: null, bannedAt: '2026-11-02' });
        await recheck.onCutOff(ORG_A, [1]);
        expect(one.sink.ended).toBe(false);
        expect(one.stream.staff).toBe(true);
        h.banThrows = false;
        h.bans.clear();
        h.membersThrow = true;
        await recheck.onOrgCheck(ORG_A);
        expect(one.sink.ended).toBe(false);
        expect(one.stream.staff).toBe(false);
        liveHub.publish(`db-staff-${ORG_A}`, 'hr_update', { id: 1 });
        expect(one.sink.events()).not.toContain('hr_update');
    });

    it('a board admission that cannot tell holds the stream once; twice in a row it is told to come back (`reconnect`)', async () => {
        const host = openStream({ memberId: 1, operationId: OP });
        const held = { status: 503, body: { code: 'BAN_CHECK_UNAVAILABLE' } };
        h.boardAnswers.set(`${ORG_A}:${OP}`, held);
        await recheck.boardPass(liveHub);
        expect(host.sink.ended).toBe(false);
        // An admission between two holds starts the count again.
        h.boardAnswers.delete(`${ORG_A}:${OP}`);
        await recheck.boardPass(liveHub);
        h.boardAnswers.set(`${ORG_A}:${OP}`, { status: 429, body: { message: 'Too many requests.' } });
        await recheck.boardPass(liveHub);
        expect(host.sink.ended).toBe(false);
        h.boardAnswers.set(`${ORG_A}:${OP}`, held);
        await recheck.boardPass(liveHub);
        expect(host.sink.ended).toBe(true);
        expect(lastControl(host.sink)).toEqual({ control: 'reconnect' });
        // A refusal ends at once.
        const other = openStream({ memberId: 2, operationId: OP, address: '198.51.100.2' });
        h.boardAnswers.set(`${ORG_A}:${OP}`, { status: 403, body: { message: 'Insufficient permissions' } });
        await recheck.boardPass(liveHub);
        expect(endedWith(other.sink)).toBe('access');
    });

    it('a failed read holds an org stream as it is, and a board stream at most twice in a row', async () => {
        const board = openStream({ memberId: 1, operationId: OP });
        const org = openStream({ memberId: 2, staff: true, address: '198.51.100.2' });
        h.membersThrow = true;
        await recheck.onOrgCheck(ORG_A);
        expect(board.sink.ended).toBe(false);
        expect(org.stream.staff).toBe(true);
        await recheck.onOrgCheck(ORG_A);
        expect(lastControl(board.sink)).toEqual({ control: 'reconnect' });
        expect(board.sink.ended).toBe(true);
        // The org stream is bounded too: no staff signal after two holds, the base stream kept.
        expect(org.sink.ended).toBe(false);
        expect(org.stream.staff).toBe(false);
        // The read comes back: the minute pass gives the staff verdict back, with one resync.
        h.membersThrow = false;
        await recheck.minutePass(liveHub);
        expect(org.stream.staff).toBe(true);
        expect(org.sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
    });
});

describe('a slow judgement never undoes a newer one', () => {
    it('a minute pass that read a member before a demotion does not make them staff again after the cut quietened them', async () => {
        const one = openStream({ memberId: 1, staff: true });
        let release: () => void = () => undefined;
        h.actingGate = new Promise<void>((r) => { release = r; });
        // The minute pass reads member 1 (still staff) and waits on the office-seat read.
        const pass = recheck.minutePass(liveHub);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        // The console demotes them; the role writer's cut re-judges at once.
        h.members.set(1, member(1, { permissions: [] }));
        await recheck.onCutOff(ORG_A, [1]);
        expect(one.stream.staff).toBe(false);
        // The pass finishes on the row it read before the demotion: its verdict is older, so it is not applied.
        release();
        await pass;
        expect(one.stream.staff).toBe(false);
        liveHub.publish(`db-staff-${ORG_A}`, 'hr_update', { id: 42 });
        expect(one.sink.events()).not.toContain('hr_update');
        expect(one.sink.controls().filter(c => c.control === 'resync')).toEqual([]);
    });

    it('a member moved to the Client role during a slow pass keeps no staff signal (a Client never hears one)', async () => {
        const one = openStream({ memberId: 1, staff: true });
        let release: () => void = () => undefined;
        h.actingGate = new Promise<void>((r) => { release = r; });
        const pass = recheck.minutePass(liveHub);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        h.members.set(1, member(1, { roleId: CLIENT_ROLE, permissions: ['hr:view'] }));
        signalCutOff(ORG_A, [1], 'departure');
        await vi.waitFor(() => expect(one.stream.staff).toBe(false));
        release();
        await pass;
        expect(one.stream.staff).toBe(false);
    });
});

describe('a run is bounded', () => {
    const boardMembers = (n: number) => Array.from({ length: n }, (_, i) => 101 + i);

    it('judges at most LIVE_RECHECK_CONCURRENCY at once and applies a refusal as soon as it lands', async () => {
        const ids = boardMembers(20);
        const opened = ids.map((id) => {
            h.members.set(id, member(id, { permissions: ['operations:view'] }));
            return openStream({ memberId: id, operationId: OP, address: `198.51.101.${id}` });
        });
        let inFlight = 0;
        let maxInFlight = 0;
        let victimEndedWhenLastStarted: boolean | undefined;
        recheck.setBoardJudge(async ({ user }) => {
            if (user.id === ids[ids.length - 1]) victimEndedWhenLastStarted = opened[0].sink.ended;
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 25));
            inFlight--;
            return user.id === ids[0]
                ? { status: 403, body: { message: 'Insufficient permissions' } }
                : { status: 200, body: { success: true, data: { admitted: true } } };
        });
        await recheck.boardPass(liveHub);
        expect(maxInFlight).toBe(8);
        expect(victimEndedWhenLastStarted).toBe(true);
        expect(endedWith(opened[0].sink)).toBe('access');
        expect(opened.slice(1).every(o => !o.sink.ended)).toBe(true);
    });

    it('a member\'s verdict applies as it lands: a banned member ends while another member\'s read is still out', async () => {
        const slow = openStream({ memberId: 2, staff: true, address: '198.51.100.2' });
        const banned = openStream({ memberId: 1, staff: true });
        let release: () => void = () => undefined;
        h.actingGate = new Promise<void>((r) => { release = r; });
        h.bans.set(1, { id: 4, reason: 'r', expiresAt: null, bannedAt: '2026-11-02' });
        const check = recheck.onOrgCheck(ORG_A);
        await vi.waitFor(() => expect(endedWith(banned.sink)).toBe('access'));
        expect(h.actingGate).toBeNull();
        expect(slow.sink.ended).toBe(false);
        release();
        await check;
        expect(slow.stream.staff).toBe(true);
    });

    it('a run has a deadline: an admission still out counts a hold, the pass ends, and the next pass can run', async () => {
        vi.useFakeTimers();
        const one = openStream({ memberId: 1, operationId: OP });
        recheck.setBoardJudge(() => new Promise<never>(() => undefined));
        let first = false;
        void recheck.boardPass(liveHub).then(() => { first = true; });
        await vi.advanceTimersByTimeAsync(recheck.LIVE_RECHECK_DEADLINE_MS - 100);
        expect(first).toBe(false);
        expect(one.stream.holds).toBe(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(first).toBe(true);
        expect(one.stream.holds).toBe(1);
        expect(one.sink.ended).toBe(false);
        let second = false;
        void recheck.boardPass(liveHub).then(() => { second = true; });
        await vi.advanceTimersByTimeAsync(recheck.LIVE_RECHECK_DEADLINE_MS + 100);
        expect(second).toBe(true);
        expect(lastControl(one.sink)).toEqual({ control: 'reconnect' });
    });

    it('a stream the deadline left unreached counts a hold, and goes first in the next run', async () => {
        vi.useFakeTimers();
        const ids = boardMembers(3);
        const opened = ids.map((id) => {
            h.members.set(id, member(id, { permissions: ['operations:view'] }));
            return openStream({ memberId: id, operationId: OP, address: `198.51.101.${id}` });
        });
        const order: number[] = [];
        recheck.setBoardJudge(({ user }) => {
            order.push(user.id);
            return new Promise<never>(() => undefined);
        });
        void recheck.rejudge(liveHub.streams(), { boards: true }, liveHub, { concurrency: 1, deadlineMs: 1_000 });
        await vi.advanceTimersByTimeAsync(1_100);
        // One admission ran and hung; all three count a hold (two were never reached).
        expect(order).toEqual([101]);
        expect(opened.map(o => o.stream.holds)).toEqual([1, 1, 1]);
        // 101 got a verdict at last; the next run starts with the two least recently judged.
        liveHub.claimVerdict(opened[0].stream, liveHub.beginJudgement());
        void recheck.rejudge(liveHub.streams(), { boards: true }, liveHub, { concurrency: 1, deadlineMs: 1_000 });
        await vi.advanceTimersByTimeAsync(1_100);
        expect(order).toEqual([101, 102]);
    });
});

describe('a judgement still in flight at the deadline finishes its work (keyless-lows review, MEDIUM)', () => {
    it('an org read that lands after the deadline still runs the member admissions it adds: a member who left the org ends (`access`)', async () => {
        const left = openStream({ memberId: 1, staff: true });
        h.members.set(1, member(1, { organizationId: ORG_B, permissions: ['hr:view'] }));
        let release: () => void = () => undefined;
        h.membersGate = new Promise<void>((r) => { release = r; });
        await recheck.rejudge([left.stream], { boards: true }, liveHub, { concurrency: 8, deadlineMs: 30 });
        expect(left.stream.holds).toBe(1);
        expect(left.sink.ended).toBe(false);
        release();
        await vi.waitFor(() => expect(endedWith(left.sink)).toBe('access'));
        liveHub.publish(`db-changes-${ORG_A}`, 'request_update', { id: 'r1' });
        expect(left.sink.events()).not.toContain('request_update');
    });

    it('a member admission that lands after the deadline still runs the board admission it adds: a viewer who lost the operation ends (`access`)', async () => {
        const b = openStream({ memberId: 1, operationId: OP });
        h.boardAnswers.set(`${ORG_A}:${OP}`, { status: 403, body: { message: 'Insufficient permissions' } });
        let release: () => void = () => undefined;
        h.actingGate = new Promise<void>((r) => { release = r; });
        await recheck.rejudge([b.stream], { boards: true }, liveHub, { concurrency: 8, deadlineMs: 30 });
        expect(b.stream.holds).toBe(1);
        expect(h.boardAsked).toEqual([]);
        release();
        await vi.waitFor(() => expect(endedWith(b.sink)).toBe('access'));
        expect(h.boardAsked).toEqual([{ org: ORG_A, op: OP, user: 1, rejudge: true }]);
        liveHub.publishBoard(OP, { operationId: OP, op: 'update', elementId: 1, changes: { label: 'after loss' } });
        expect(b.sink.events()).not.toContain('board_element_update');
    });

    it('that work runs inside the same bound, and its keeps apply by sequence; only a run begun after the hold ends the hold run', async () => {
        const ids = [101, 102, 103, 104];
        const opened = ids.map((id) => {
            h.members.set(id, member(id, { permissions: ['operations:view'] }));
            return openStream({ memberId: id, operationId: OP, address: `198.51.101.${id}` });
        });
        let inFlight = 0;
        let maxInFlight = 0;
        recheck.setBoardJudge(async ({ ctx, user, operationId, rejudge }) => {
            h.boardAsked.push({ org: ctx.organizationId as string, op: operationId, user: user.id, rejudge });
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 10));
            inFlight--;
            return user.id === ids[0]
                ? { status: 403, body: { message: 'Insufficient permissions' } }
                : { status: 200, body: { success: true, data: { admitted: true } } };
        });
        let release: () => void = () => undefined;
        h.membersGate = new Promise<void>((r) => { release = r; });
        await recheck.rejudge(liveHub.streams(), { boards: true }, liveHub, { concurrency: 2, deadlineMs: 30 });
        expect(opened.map(o => o.stream.holds)).toEqual([1, 1, 1, 1]);
        release();
        await vi.waitFor(() => expect(h.boardAsked).toHaveLength(4));
        await vi.waitFor(() => expect(endedWith(opened[0].sink)).toBe('access'));
        await vi.waitFor(() => expect(opened.slice(1).every(o => o.stream.verdictSeq === o.stream.holdSeq)).toBe(true));
        expect(maxInFlight).toBeLessThanOrEqual(2);
        expect(opened.slice(1).every(o => !o.sink.ended)).toBe(true);
        expect(opened.slice(1).map(o => o.stream.holds)).toEqual([1, 1, 1]);
        await recheck.boardPass(liveHub);
        expect(opened.slice(1).map(o => o.stream.holds)).toEqual([0, 0, 0]);
    });
});

// The bound quieted a Client's stream, and a keep read before the move turned it back on.
describe('a keep read before a move never undoes the hold bound', () => {
    const gateNextJudgement = () => {
        let release: () => void = () => undefined;
        h.actingGate = new Promise<void>((r) => { release = r; });
        return () => release();
    };
    const SLOW = { concurrency: 8, deadlineMs: 30 };
    const door = () => openStream({ memberId: 1, staff: true, verdictSeq: liveHub.beginJudgement() });
    const hears = (sink: FakeSink, event: string) => {
        liveHub.publish(`db-staff-${ORG_A}`, event, { id: 41 });
        return sink.events().includes(event);
    };

    it('two slow judgements quiet a member moved to the Client role; the one that read before the move lands and staff stays off', async () => {
        const one = door();
        const releasePass = gateNextJudgement();
        // The pass reads member 1 as staff; its office-seat read is slow.
        const pass = recheck.rejudge([one.stream], { boards: false }, liveHub, SLOW);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        h.members.set(1, member(1, { roleId: CLIENT_ROLE, permissions: ['hr:view'] }));
        const releaseCut = gateNextJudgement();
        liveHub.noteCut(ORG_A);
        const cut = recheck.rejudge([one.stream], { boards: true }, liveHub, SLOW);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        await pass;
        await cut;
        expect(one.stream.holds).toBe(2);
        expect(one.stream.staff).toBe(false);

        // The pass's keep lands: older than the cut's hold, so it is not applied and no hold is forgotten.
        releasePass();
        await new Promise((r) => setTimeout(r, 20));
        expect(one.stream.staff).toBe(false);
        expect(one.stream.holds).toBe(2);
        expect(one.sink.controls().some(c => c.control === 'resync')).toBe(false);
        expect(hears(one.sink, 'hr_update')).toBe(false);
        releaseCut();
        await new Promise((r) => setTimeout(r, 20));
        expect(one.stream.staff).toBe(false);

        // A pass begun after the quiet gives the verdict, and ends the hold run: still a Client, then a member again.
        await recheck.minutePass(liveHub);
        expect(one.stream.staff).toBe(false);
        expect(one.stream.holds).toBe(0);
        h.members.set(1, member(1, { permissions: ['hr:view'] }));
        await recheck.minutePass(liveHub);
        expect(one.stream.staff).toBe(true);
        expect(one.sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
    });

    it('a cut that could only hold: the keep read before the move lands, and a further failing pass still finds the stream quiet', async () => {
        const one = door();
        const releasePass = gateNextJudgement();
        const pass = recheck.rejudge([one.stream], { boards: false }, liveHub, SLOW);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        await pass;
        expect(one.stream.holds).toBe(1);
        h.members.set(1, member(1, { roleId: CLIENT_ROLE, permissions: ['hr:view'] }));
        h.banThrows = true;
        await recheck.onCutOff(ORG_A, [1], liveHub);
        h.banThrows = false;
        expect(one.stream.holds).toBe(2);
        expect(one.stream.staff).toBe(false);

        releasePass();
        await new Promise((r) => setTimeout(r, 20));
        expect(one.stream.staff).toBe(false);
        expect(one.stream.holds).toBe(2);
        h.membersThrow = true;
        await recheck.minutePass(liveHub);
        expect(one.stream.staff).toBe(false);
        expect(hears(one.sink, 'intel_update')).toBe(false);
        // The bound moves with each hold: a pass begun before this last one and landing now is as stale.
        expect(one.stream.verdictSeq).toBe(one.stream.holdSeq);
    });

    it('the quiet is as new as the NEWEST hold counted, whichever came last: a keep read between the two lands and staff stays off', async () => {
        vi.useFakeTimers();
        const one = door();
        const releasePass = gateNextJudgement();
        void recheck.rejudge([one.stream], { boards: false }, liveHub, { concurrency: 8, deadlineMs: 600 });
        await vi.advanceTimersByTimeAsync(1);
        expect(h.actingGate).toBeNull();
        // A second run, begun after the pass and before the move, reads the member as staff too.
        const releaseBetween = gateNextJudgement();
        void recheck.rejudge([one.stream], { boards: false }, liveHub, { concurrency: 8, deadlineMs: 60_000 });
        await vi.advanceTimersByTimeAsync(1);
        expect(h.actingGate).toBeNull();
        h.members.set(1, member(1, { roleId: CLIENT_ROLE, permissions: ['hr:view'] }));
        h.banThrows = true;
        await recheck.onCutOff(ORG_A, [1], liveHub);
        h.banThrows = false;
        expect(one.stream.holds).toBe(1);
        // The older pass's deadline is the second hold.
        await vi.advanceTimersByTimeAsync(700);
        expect(one.stream.holds).toBe(2);
        expect(one.stream.staff).toBe(false);
        releaseBetween();
        await vi.advanceTimersByTimeAsync(20);
        expect(one.stream.staff).toBe(false);
        releasePass();
        await vi.advanceTimersByTimeAsync(20);
        expect(one.stream.staff).toBe(false);
        expect(hears(one.sink, 'hr_update')).toBe(false);
    });

    it("a board stream's hold run: a keep read before a cut that could not tell ends nothing, so the next failing pass sends it back through the door", async () => {
        const b = openStream({ memberId: 1, operationId: OP, verdictSeq: liveHub.beginJudgement() });
        const releasePass = gateNextJudgement();
        const pass = recheck.boardPass(liveHub);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        const held = { status: 503, body: { code: 'BAN_CHECK_UNAVAILABLE' } };
        h.boardAnswers.set(`${ORG_A}:${OP}`, held);
        await recheck.onCutOff(ORG_A, [1], liveHub);
        expect(b.stream.holds).toBe(1);
        // The pass, which read the member before the move, is admitted: kept, and the hold still counts.
        h.boardAnswers.delete(`${ORG_A}:${OP}`);
        releasePass();
        await pass;
        expect(b.sink.ended).toBe(false);
        expect(b.stream.holds).toBe(1);
        h.boardAnswers.set(`${ORG_A}:${OP}`, held);
        await recheck.boardPass(liveHub);
        expect(lastControl(b.sink)).toEqual({ control: 'reconnect' });
        expect(b.sink.ended).toBe(true);
    });
});

// live-lows review, HIGH: before the bound, a keep read before a cut still GAVE staff signals to a stream that had none.
describe('a keep gives staff signals only while no newer judgement of the stream has begun', () => {
    const gateNextJudgement = () => {
        let release: () => void = () => undefined;
        h.actingGate = new Promise<void>((r) => { release = r; });
        return () => release();
    };
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const door = (staff: boolean) => openStream({ memberId: 1, staff, verdictSeq: liveHub.beginJudgement() });
    const hears = (sink: FakeSink, event: string) => {
        liveHub.publish(`db-staff-${ORG_A}`, event, { id: 41 });
        return sink.events().includes(event);
    };
    const toClient = () => h.members.set(1, member(1, { roleId: CLIENT_ROLE, permissions: ['hr:view'] }));
    /** The minute pass has read member 1's row, and its office-seat read is still out; the answer lands it. */
    const passStillOut = async () => {
        const release = gateNextJudgement();
        const pass = recheck.minutePass(liveHub);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        return async () => { release(); await pass; await settle(); };
    };

    it('gained staff, then moved to the Client role by a cut that could only hold: the pass that read before it gives nothing', async () => {
        const one = door(false);
        const landPass = await passStillOut();
        toClient();
        h.banThrows = true;
        await recheck.onCutOff(ORG_A, [1], liveHub);
        h.banThrows = false;
        expect(one.stream.holds).toBe(1);

        await landPass();
        expect(one.stream.staff).toBe(false);
        expect(hears(one.sink, 'hr_update')).toBe(false);
        expect(one.sink.controls().some(c => c.control === 'resync')).toBe(false);
        // The passes that read decide: still a Client, then a member again (one resync).
        await recheck.minutePass(liveHub);
        expect(one.stream.staff).toBe(false);
        h.members.set(1, member(1, { permissions: ['hr:view'] }));
        await recheck.minutePass(liveHub);
        expect(one.stream.staff).toBe(true);
        expect(one.sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
    });

    it('the same while the cut is still out, before it counts a hold: the pass lands and gives nothing, and the cut that then fails leaves it so', async () => {
        const one = door(false);
        const landPass = await passStillOut();
        toClient();
        gateNextJudgement();
        const cut = recheck.rejudge([one.stream], { boards: true }, liveHub, { concurrency: 8, deadlineMs: 250 });
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        await landPass();
        expect(one.stream.holds).toBe(0);
        expect(one.stream.staff).toBe(false);
        await cut;
        expect(one.stream.holds).toBe(1);
        expect(one.stream.staff).toBe(false);
        expect(hears(one.sink, 'intel_update')).toBe(false);
    });

    it('it still takes staff signals away: a keep that read a demotion lands after a cut that could only hold', async () => {
        const one = door(true);
        h.members.set(1, member(1, { permissions: [] }));
        const landPass = await passStillOut();
        h.banThrows = true;
        await recheck.onCutOff(ORG_A, [1], liveHub);
        h.banThrows = false;
        expect(one.stream.staff).toBe(true);
        await landPass();
        expect(one.stream.staff).toBe(false);
    });

    it('the newest judgement gives them itself, landing after its own deadline', async () => {
        const one = door(false);
        const release = gateNextJudgement();
        await recheck.rejudge([one.stream], { boards: false }, liveHub, { concurrency: 8, deadlineMs: 20 });
        expect(one.stream.holds).toBe(1);
        expect(one.stream.staff).toBe(false);
        release();
        await vi.waitFor(() => expect(one.stream.staff).toBe(true));
    });
});

// live-lows review, MEDIUM: the quiet raised verdictSeq, so a held stream no longer came first and the same ones stayed behind.
describe('a pass that cannot reach everyone starts with whom it left behind', () => {
    const staffStreams = (n: number) => Array.from({ length: n }, (_, i) => i + 1).map((id) => {
        h.members.set(id, member(id, { permissions: ['hr:view'] }));
        return openStream({ memberId: id, staff: true, address: `198.51.100.${id}`, verdictSeq: liveHub.beginJudgement() });
    });
    /** One minute pass under these limits; what it left out lands before the next begins. */
    const pass = async (concurrency: number, deadlineMs: number) => {
        const p = recheck.rejudge(liveHub.streams(s => !s.operationId), { boards: false }, liveHub, { concurrency, deadlineMs });
        await vi.advanceTimersByTimeAsync(deadlineMs + 200);
        await p;
    };
    /** Two failing passes (all ten quiet), then the database is back at 40 ms an admission: a pass reaches six of the ten. */
    const tenQuiet = async () => {
        vi.useFakeTimers();
        const opened = staffStreams(10);
        h.banThrows = true;
        await pass(1, 250);
        await pass(1, 250);
        expect(opened.every(o => !o.stream.staff && o.stream.holds === 2)).toBe(true);
        h.banThrows = false;
        h.actingMs = 40;
        return opened;
    };

    it('after two failing passes every member has staff signals back within two passes, and keeps them', async () => {
        const opened = await tenQuiet();
        const quiet: number[] = [];
        for (let i = 0; i < 8; i++) {
            await pass(1, 250);
            quiet.push(opened.filter(o => !o.stream.staff).length);
        }
        expect(quiet).toEqual([4, 0, 0, 0, 0, 0, 0, 0]);
    });

    it('a member who left with no cut naming them is ended by the next pass to come round to them', async () => {
        const opened = await tenQuiet();
        await pass(1, 250);
        h.members.set(10, member(10, { organizationId: ORG_B }));
        await pass(1, 250);
        expect(endedWith(opened[9].sink)).toBe('access');
        expect(opened.slice(0, 9).every(o => !o.sink.ended)).toBe(true);
    });

    it.each([[10, 1, 250], [40, 4, 250], [100, 8, 350]] as const)('nothing fails and a pass reaches half or more (%i streams, %i at once, %i ms): nobody is ever quiet', async (n, concurrency, deadlineMs) => {
        vi.useFakeTimers();
        const opened = staffStreams(n);
        h.actingMs = 40;
        const quiet: number[] = [];
        for (let i = 0; i < 30; i++) {
            await pass(concurrency, deadlineMs);
            quiet.push(opened.filter(o => !o.stream.staff).length);
        }
        expect(quiet).toEqual(Array.from({ length: 30 }, () => 0));
    });

    it('a pass that reaches under half quiets a few, and never the same members two passes running', async () => {
        vi.useFakeTimers();
        const opened = staffStreams(100);
        h.actingMs = 40;
        let before = new Set<number>();
        for (let i = 0; i < 30; i++) {
            await pass(8, 250);
            const now = new Set(opened.filter(o => !o.stream.staff).map(o => o.stream.memberId));
            expect([...now].filter(id => before.has(id))).toEqual([]);
            expect(now.size).toBeLessThanOrEqual(4);
            before = now;
        }
    });

    it('a pass that reaches two of ten comes round to every member: whoever has waited longest goes first', async () => {
        vi.useFakeTimers();
        const opened = staffStreams(10);
        h.actingMs = 40;
        const waited = new Map<number, number>();
        let longest = 0;
        for (let i = 0; i < 30; i++) {
            await pass(1, 100);
            for (const o of opened) {
                const n = o.stream.holds === 0 ? 0 : (waited.get(o.stream.memberId) ?? 0) + 1;
                waited.set(o.stream.memberId, n);
                longest = Math.max(longest, n);
            }
        }
        expect(longest).toBe(4);
    });
});

// keyless-lows review-correctness LOW 2: the deadline released the tick's guard with eight judgements still out, so each
// tick of a stalled database added eight more ahead of a cut's reads. Bounded per pass (LIVE_RECHECK_PASS_BOUND).
describe('passes never pile up under a stall, and a cut never waits behind one', () => {
    const boards = (n: number) => Array.from({ length: n }, (_, i) => 101 + i).map((id) => {
        h.members.set(id, member(id, { permissions: ['operations:view'] }));
        return openStream({ memberId: id, operationId: OP, address: `198.51.101.${id}` });
    });

    it('a tick asks for its run\'s eight, a stalled database for the pass\'s bound however many ticks, and a tick that starts none still counts its holds', async () => {
        vi.useFakeTimers();
        recheck.installLiveRecheck(liveHub);
        openStream({ memberId: 1 });     // an org stream keeps the timers running while every board is away
        let asked = 0;
        const answers: Array<() => void> = [];
        recheck.setBoardJudge(() => {
            asked++;
            return new Promise((resolve) => { answers.push(() => resolve({ status: 200, body: { success: true, data: { admitted: true } } })); });
        });
        // Twelve boards in every pass: whoever is sent back comes straight back through the door.
        let opened = boards(12);
        const trail: Array<[number, number]> = [];
        await vi.advanceTimersByTimeAsync(30_000 + recheck.LIVE_RECHECK_DEADLINE_MS + 100);
        for (let tick = 0; tick < 8; tick++) {
            const holds = opened.map(o => o.stream.holds);
            expect(new Set(holds).size).toBe(1);
            trail.push([asked, holds[0]]);
            if (holds[0] === recheck.BOARD_HOLDS_BEFORE_RECONNECT) {
                expect(opened.every(o => lastControl(o.sink)?.control === 'reconnect')).toBe(true);
                opened = boards(12);
            }
            await vi.advanceTimersByTimeAsync(30_000);
        }
        expect(trail).toEqual([[8, 1], [16, 2], [24, 1], [24, 2], [24, 1], [24, 2], [24, 1], [24, 2]]);
        expect(recheck.LIVE_RECHECK_PASS_BOUND).toBe(24);
        // The stall ends: what was out lands, and the passes judge again.
        for (const answer of answers) answer();
        const back = openStream({ memberId: 101, operationId: OP, address: '198.51.100.9' });
        h.boardAnswers.set(`${ORG_A}:${OP}`, { status: 403, body: { message: 'Insufficient permissions' } });
        recheck.setBoardJudge(async () => h.boardAnswers.get(`${ORG_A}:${OP}`) as { status: number; body: unknown });
        await vi.advanceTimersByTimeAsync(30_000);
        expect(endedWith(back.sink)).toBe('access');
    });

    /** Twelve orgs, one staff member each. */
    const orgs = Array.from({ length: 12 }, (_, i) => `cccccccc-cccc-4ccc-8ccc-cccccccccc${String(10 + i)}`);
    const staffOfTwelveOrgs = () => orgs.map((orgId, i) => {
        h.members.set(201 + i, member(201 + i, { organizationId: orgId, permissions: ['hr:view'] }));
        return openStream({ memberId: 201 + i, orgId, staff: true, address: `198.51.102.${i + 1}`, verdictSeq: liveHub.beginJudgement() });
    });

    it('the minute pass the same: the bound\'s org reads out, and the next passes add none', async () => {
        vi.useFakeTimers();
        const opened = staffOfTwelveOrgs();
        const spy = vi.spyOn(await import('../lib/db'), 'getMembersForLiveRecheck');
        h.membersGate = new Promise<void>(() => undefined);
        const asked: number[] = [];
        for (let i = 0; i < 5; i++) {
            void recheck.minutePass(liveHub);
            await vi.advanceTimersByTimeAsync(recheck.LIVE_RECHECK_DEADLINE_MS + 100);
            asked.push(spy.mock.calls.length);
        }
        expect(asked).toEqual([8, 16, 24, 24, 24]);
        expect(opened.every(o => o.stream.staff === false && !o.sink.ended)).toBe(true);
        spy.mockRestore();
    });

    it('one slow org takes one of the eight: every other org is judged on the seven left', async () => {
        vi.useFakeTimers();
        const opened = staffOfTwelveOrgs();
        const slow = new Promise<void>(() => undefined);
        let calls = 0;
        const one = vi.spyOn(await import('../lib/db'), 'getMembersForLiveRecheck').mockImplementation((async (org: string, ids: number[]) => {
            calls++;
            if (org === orgs[0]) await slow;
            return new Map(ids.map(id => [id, h.members.get(id)]));
        }) as never);
        for (let i = 0; i < 2; i++) {
            void recheck.minutePass(liveHub);
            await vi.advanceTimersByTimeAsync(recheck.LIVE_RECHECK_DEADLINE_MS + 100);
        }
        expect(calls).toBe(24);
        expect(opened.map(o => o.stream.staff)).toEqual([false, ...Array.from({ length: 11 }, () => true)]);
        one.mockRestore();
    });

    it('a cut\'s judgement runs while the pass has its whole bound out and more queued', async () => {
        const opened = boards(12);
        let asked = 0;
        recheck.setBoardJudge(() => { asked++; return new Promise<never>(() => undefined); });
        for (let i = 0; i < 4; i++) void recheck.boardPass(liveHub);
        await new Promise((r) => setTimeout(r, 10));
        expect(asked).toBe(recheck.LIVE_RECHECK_PASS_BOUND);
        // The last of them is still in the pass's queue; the ban's cut ends it without waiting on the pass.
        h.bans.set(112, { id: 4, reason: 'r', expiresAt: null, bannedAt: '2026-11-02' });
        signalCutOff(ORG_A, [112], 'banned');
        await vi.waitFor(() => expect(endedWith(opened[11].sink)).toBe('access'));
        expect(opened[0].sink.ended).toBe(false);
    });
});

// The leftovers' verify (MEDIUM): with a pass's slots one run's worth, the eight reads one blip left hanging (300 s, no shorter
// timeout) took every tick after it from every org.
describe('the reads one blip leaves hanging cost the next passes nothing', () => {
    /** The first eight calls hang for the read timeout and fail; every later one answers in 40 ms. */
    const blip = () => {
        let n = 0;
        return async () => {
            if (++n > 8) { await new Promise((r) => setTimeout(r, 40)); return; }
            await new Promise((r) => setTimeout(r, 300_000));
            throw new Error('down');
        };
    };

    it('eight admissions hang once: every staff member of every org has staff signals after every minute pass', async () => {
        vi.useFakeTimers();
        const opened = Array.from({ length: 30 }, (_, i) => i + 1).map((id) => {
            const orgId = id <= 15 ? ORG_A : ORG_B;
            h.members.set(id, member(id, { organizationId: orgId, permissions: ['hr:view'] }));
            return openStream({ memberId: id, orgId, staff: true, address: `198.51.100.${id}`, verdictSeq: liveHub.beginJudgement() });
        });
        recheck.installLiveRecheck(liveHub);
        h.acting = blip();
        const staff: number[] = [];
        await vi.advanceTimersByTimeAsync(60_000);     // the first tick
        for (let tick = 0; tick < 8; tick++) {
            await vi.advanceTimersByTimeAsync(59_000);
            staff.push(opened.filter(o => o.stream.staff).length);
            await vi.advanceTimersByTimeAsync(1_000);
        }
        await vi.advanceTimersByTimeAsync(1_000);
        expect(staff).toEqual([30, 30, 30, 30, 30, 30, 30, 30]);
        expect(opened.every(o => o.stream.holds === 0 && !o.sink.ended)).toBe(true);
    });

    it('eight board admissions hang once: no board is sent back through the door', async () => {
        vi.useFakeTimers();
        const waits = blip();
        recheck.setBoardJudge(async () => { await waits(); return { status: 200, body: { success: true, data: { admitted: true } } }; });
        const opened = Array.from({ length: 20 }, (_, i) => 101 + i).map((id) => {
            h.members.set(id, member(id, { permissions: ['operations:view'] }));
            return openStream({ memberId: id, operationId: OP, address: `198.51.101.${id}`, verdictSeq: liveHub.beginJudgement() });
        });
        recheck.installLiveRecheck(liveHub);
        for (let tick = 0; tick < 12; tick++) await vi.advanceTimersByTimeAsync(30_000);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(opened.filter(o => o.sink.ended)).toEqual([]);
        expect(opened.every(o => o.stream.holds === 0)).toBe(true);
    });

    it('two orgs whose reads hang for the read timeout on every pass: no other org loses a staff signal', async () => {
        vi.useFakeTimers();
        const orgs = Array.from({ length: 12 }, (_, i) => `cccccccc-cccc-4ccc-8ccc-cccccccccc${String(10 + i)}`);
        const opened = orgs.map((orgId, i) => {
            h.members.set(201 + i, member(201 + i, { organizationId: orgId, permissions: ['hr:view'] }));
            return openStream({ memberId: 201 + i, orgId, staff: true, address: `198.51.102.${i + 1}`, verdictSeq: liveHub.beginJudgement() });
        });
        const spy = vi.spyOn(await import('../lib/db'), 'getMembersForLiveRecheck').mockImplementation((async (org: string, ids: number[]) => {
            const hung = org === orgs[0] || org === orgs[1];
            await new Promise((r) => setTimeout(r, hung ? 300_000 : 40));
            if (hung) throw new Error('down');
            return new Map(ids.map(id => [id, h.members.get(id)]));
        }) as never);
        recheck.installLiveRecheck(liveHub);
        const quiet: number[] = [];
        await vi.advanceTimersByTimeAsync(60_000);     // the first tick
        for (let tick = 0; tick < 10; tick++) {
            await vi.advanceTimersByTimeAsync(59_900);
            quiet.push(opened.slice(2).filter(o => !o.stream.staff).length);
            await vi.advanceTimersByTimeAsync(100);
        }
        spy.mockRestore();
        expect(quiet).toEqual(Array.from({ length: 10 }, () => 0));
        // The two themselves are quiet (the two-hold bound), never ended.
        expect(opened.slice(0, 2).every(o => !o.stream.staff && !o.sink.ended)).toBe(true);
    });
});

describe('a refusal is never dropped by a newer verdict', () => {
    it('a board pass that read before a cut and saw the refusal still ends the stream', async () => {
        const b = openStream({ memberId: 1, operationId: OP });
        let release: () => void = () => undefined;
        h.actingGate = new Promise<void>((r) => { release = r; });
        const p1 = recheck.boardPass(liveHub);
        await vi.waitFor(() => expect(h.actingGate).toBeNull());
        // A cut for another reason re-judges the board: admitted, a newer sequence.
        await recheck.onCutOff(ORG_A, [1]);
        expect(b.sink.ended).toBe(false);
        // The viewer loses the board by a write that signals nothing; the older pass's admission reads it.
        h.boardAnswers.set(`${ORG_A}:${OP}`, { status: 403, body: { message: 'Insufficient permissions' } });
        release();
        await p1;
        expect(endedWith(b.sink)).toBe('access');
        liveHub.publishBoard(OP, { operationId: OP, op: 'update', elementId: 1, changes: { label: 'after loss' } });
        expect(b.sink.events()).not.toContain('board_element_update');
    });
});

describe('a session ended while a door admits', () => {
    it('a revoke after the door began ends the stream it opens (`revoked`); a door that began after it opens', async () => {
        const doorSeq = liveHub.beginJudgement();
        await revokeUserSessions(1, ORG_A);
        const sink = new FakeSink();
        const opened = liveHub.open(spec({ memberId: 1, sessionIssuedAtMs: ISSUED_MS, verdictSeq: doorSeq }), sink);
        expect(opened.ok).toBe(true);
        expect(endedWith(sink)).toBe('revoked');
        expect(sink.controls().map(c => c.control)).toEqual(['end']);
        expect(liveHub.size).toBe(0);
        // Another member, and the same member's door that began after the revoke (a new sign-in), open as usual.
        const other = liveHub.open(spec({ memberId: 2, sessionIssuedAtMs: ISSUED_MS, verdictSeq: doorSeq, address: '198.51.100.2' }), new FakeSink());
        const later = new FakeSink();
        liveHub.open(spec({ memberId: 1, sessionIssuedAtMs: ISSUED_MS + 5_000, verdictSeq: liveHub.beginJudgement() }), later);
        expect(other.ok && other.stream.ended).toBe(false);
        expect(later.ended).toBe(false);
        expect(later.controls().map(c => c.control)).toEqual(['ready']);
    });

    it('a force sign-out after the door began ends a stream issued before its watermark, and keeps one issued after', () => {
        const doorSeq = liveHub.beginJudgement();
        recheck.endStreamsSignedBefore(new Date(ISSUED_MS + 1_000).toISOString());
        const before = new FakeSink();
        liveHub.open(spec({ memberId: 1, sessionIssuedAtMs: ISSUED_MS, verdictSeq: doorSeq }), before);
        expect(endedWith(before)).toBe('revoked');
        const after = new FakeSink();
        liveHub.open(spec({ memberId: 2, sessionIssuedAtMs: ISSUED_MS + 2_000, verdictSeq: doorSeq, address: '198.51.100.2' }), after);
        expect(after.ended).toBe(false);
    });
});

describe('a widening shows at the minute pass', () => {
    it('a member who gained a staff permission (an office grant, no signal) hears staff signals after the pass, with one resync', async () => {
        const one = openStream({ memberId: 1, staff: false });
        h.members.set(1, member(1, { permissions: [], officeOnly: ['operations:view'] }));
        liveHub.publish(`db-staff-${ORG_A}`, 'operation_update', { id: 'x' });
        expect(one.sink.events()).toEqual([]);
        await recheck.minutePass(liveHub);
        expect(one.stream.staff).toBe(true);
        expect(one.sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
        liveHub.publish(`db-staff-${ORG_A}`, 'operation_update', { id: 'x' });
        expect(one.sink.events()).toEqual(['operation_update']);
    });

    it('a member who gained a request board permission (off staff) hears the board\'s news after the pass, with one resync', async () => {
        const one = openStream({ memberId: 1, staff: false, requestBoard: false });
        h.members.set(1, member(1, { permissions: ['request:accept'] }));
        liveHub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'SR-1' });
        expect(one.sink.events()).toEqual([]);
        await recheck.minutePass(liveHub);
        expect(one.stream.requestBoard).toBe(true);
        expect(one.stream.staff).toBe(false);
        expect(one.sink.controls().filter(c => c.control === 'resync')).toHaveLength(1);
        liveHub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'SR-2' });
        liveHub.publish(`db-staff-${ORG_A}`, 'hr_update', { id: 1 });
        expect(one.sink.events()).toEqual(['new_request']);
    });

    it('the minute pass reads each org once, whatever the number of streams, and leaves board streams to the board pass', async () => {
        const spy = vi.spyOn(await import('../lib/db'), 'getMembersForLiveRecheck');
        openStream({ memberId: 1 });
        openStream({ memberId: 1, sessionIssuedAtMs: ISSUED_MS + 1, address: '198.51.100.5' });
        openStream({ memberId: 2, address: '198.51.100.2' });
        openStream({ memberId: 7, orgId: ORG_B, address: '198.51.100.3' });
        openStream({ memberId: 2, operationId: OP, address: '198.51.100.6' });
        await recheck.minutePass(liveHub);
        expect(spy.mock.calls.map(c => [c[0], [...c[1]].sort()])).toEqual([[ORG_A, [1, 2]], [ORG_B, [7]]]);
        expect(h.boardAsked).toEqual([]);
        spy.mockRestore();
    });

    it('the timers: the minute, board and phase passes start with the first stream and run on their intervals', async () => {
        vi.useFakeTimers();
        recheck.installLiveRecheck(liveHub);
        const board = openStream({ memberId: 1, operationId: OP });
        h.boardAnswers.set(`${ORG_A}:${OP}`, { status: 403, body: { message: 'Insufficient permissions' } });
        await vi.advanceTimersByTimeAsync(29_000);
        expect(board.sink.ended).toBe(false);
        await vi.advanceTimersByTimeAsync(1_500);
        expect(endedWith(board.sink)).toBe('access');
    });
});

describe('sessions close their streams', () => {
    it('a manager\'s revoke ends every stream of that member in the org (`revoked`); another member keeps theirs', async () => {
        const one = openStream({ memberId: 1 });
        const board = openStream({ memberId: 1, operationId: OP, address: '198.51.100.5' });
        const two = openStream({ memberId: 2, address: '198.51.100.2' });
        await revokeUserSessions(1, ORG_A);
        expect(h.revokeWrites).toHaveLength(1);
        expect(endedWith(one.sink)).toBe('revoked');
        expect(endedWith(board.sink)).toBe('revoked');
        expect(two.sink.ended).toBe(false);
    });

    it('the member\'s own sign-out ends them `signed_out`', async () => {
        const one = openStream({ memberId: 1 });
        await revokeUserSessions(1, ORG_A, 'signed_out');
        expect(endedWith(one.sink)).toBe('signed_out');
    });

    it('the force-logout writer ends every stream issued before the watermark and keeps one issued after', () => {
        const before = openStream({ memberId: 1 });
        const otherOrg = openStream({ memberId: 7, orgId: ORG_B, address: '198.51.100.3' });
        const after = openStream({ memberId: 2, sessionIssuedAtMs: ISSUED_MS + 2 * 86_400_000, address: '198.51.100.2' });
        const n = recheck.endStreamsSignedBefore(new Date(ISSUED_MS + 86_400_000).toISOString());
        expect(n).toBe(2);
        expect(endedWith(before.sink)).toBe('revoked');
        expect(endedWith(otherOrg.sink)).toBe('revoked');
        expect(after.sink.ended).toBe(false);
    });

    it('a member\'s watermark stamped after the session is seen by the minute pass (`revoked`)', async () => {
        const one = openStream({ memberId: 1 });
        h.members.set(1, member(1, { tokensValidFrom: new Date(ISSUED_MS + 1_000).toISOString() }));
        await recheck.minutePass(liveHub);
        expect(endedWith(one.sink)).toBe('revoked');
    });
});

describe('the close', () => {
    it('the operator\'s close ends a held member\'s streams with `closed` and the closed answer, and keeps the operator\'s', async () => {
        const held = openStream({ memberId: 1 });
        const operator = openStream({ memberId: 2, passesWindow: true, address: '198.51.100.2' });
        expect(await recheck.closeHeldStreams(liveHub)).toBe(0);
        expect(held.sink.ended).toBe(false);
        h.settings = { maintenance_mode: true, maintenance_message: 'Back at six.' };
        expect(await recheck.closeHeldStreams(liveHub)).toBe(1);
        const last = lastControl(held.sink);
        expect(held.sink.ended).toBe(true);
        expect(last?.control).toBe('closed');
        expect(last?.data).toMatchObject({ code: 'PLATFORM_CLOSED', message: 'Back at six.' });
        expect(operator.sink.ended).toBe(false);
    });

    it('a clock-driven close is seen within the 15 s phase tick', async () => {
        vi.useFakeTimers();
        recheck.installLiveRecheck(liveHub);
        const held = openStream({ memberId: 1 });
        h.settings = { maintenance_mode: true };
        await vi.advanceTimersByTimeAsync(15_100);
        expect(lastControl(held.sink)?.control).toBe('closed');
    });
});

// No gate the suite drives reads a field the member read leaves out (a gate's catch would hide the throw: the record shows it).
beforeEach(() => { trippedReads.length = 0; });
afterEach(() => { expect(trippedReads).toEqual([]); });
