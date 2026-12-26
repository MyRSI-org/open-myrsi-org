import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An operation's notices (going live, seat asks, reminders, alerts, every notice whose audience is its roster or its
// operations:view holders) reach only members who can still SEE the operation now: the operation's own read (operationVerdict
// with the flags operationViewerFlags makes), each member judged strict as the roster drop judges them (their role grants,
// clearance, markers and office grants, the clearance lapse). The roster itself is not touched. A member who cannot be judged is
// left out, and a failed read sends to nobody, never to everyone. The real judge runs here: only the database answers and the
// spine's sink (notify, the push wrapper) are stood in.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000aa';
const OP = '11111111-1111-4111-8111-111111111111';
const CLEARED = 114; // level 3, marker 7: meets the operation
const LOWERED = 115; // level 1, marker 7: their clearance was lowered
const UNMARKED = 116; // level 3, marker 7 taken off them
const MANAGER = 117; // level 0, no markers, but operations:manage in the host org (the read's bypass)

type Res = { data: unknown; error: { code: string; message?: string } | null };
type Member = { id: number; level: number; markers: number[]; perms: string[] };

const h = vi.hoisted(() => ({
    op: {} as Record<string, unknown>,
    opFails: false,
    members: [] as Array<{ id: number; level: number; markers: number[]; perms: string[] }>,
    roster: [] as number[],
    rosterFails: false,
    policyFails: false,
    notices: [] as Array<{ organizationId: string; users: number[] }>,
    titles: [] as string[],
    pushes: [] as Array<{ ids: number[]; organizationId: string }>,
    deputies: [] as number[],
    guestSeatTold: null as number[] | null,
}));

const memberRow = (m: Member) => ({
    id: m.id, organization_id: ORG, role_id: m.id, clearance_reviewed_at: '2026-11-01T00:00:00Z',
    role: { id: m.id, role_permissions: m.perms.map((name) => ({ permission: { name } })) },
    clearance_level: m.level > 0 ? { id: m.level, level: m.level, name: `L${m.level}`, description: null } : null,
    limiting_markers: m.markers.map((id) => ({ marker: { id } })),
});

function answer(table: string, select: string, ins: Record<string, unknown[]>): Res {
    if (table === 'operations') {
        if (h.opFails) return { data: null, error: { code: '57014' } };
        return { data: { id: OP, organization_id: ORG, ...h.op }, error: null };
    }
    if (table === 'operation_participants') {
        if (h.rosterFails && ins.user_id) return { data: null, error: { code: '57014' } };
        const want = ins.user_id ? new Set(ins.user_id) : null;
        return { data: h.roster.filter((id) => !want || want.has(id)).map((user_id) => ({ user_id, rsvp_status: 'Accepted' })), error: null };
    }
    if (table === 'operation_allied_orgs' || table === 'operation_grants' || table === 'operation_alerts') return { data: [], error: null };
    if (table === 'operation_limiting_markers') return { data: [], error: null };
    if (table === 'users') {
        const want = ins.id ? new Set(ins.id) : null;
        return { data: h.members.filter((m) => !want || want.has(m.id)).map(memberRow), error: null };
    }
    // rolesHoldingOpRead: every member's role holds operations:view (the audience's older leg, unchanged).
    if (table === 'permissions') return { data: [{ id: 1 }], error: null };
    if (table === 'role_permissions') return { data: h.members.map((m) => ({ role_id: m.id })), error: null };
    if (table === 'office_grant_policy') return h.policyFails ? { data: null, error: { code: '57014' } } : { data: null, error: null };
    if (table === 'release_notices') return { data: [{ created_at: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString() }], error: null };
    if (table === 'security_clearances') return { data: [{ id: 3, level: 3, name: 'L3', description: null }], error: null };
    if (table === 'roles') return { data: [{ id: 9, name: 'Client', is_system: true }], error: null };
    void select;
    return { data: null, error: { code: 'XX000', message: `not in this test: ${table}` } };
}

function client() {
    return {
        from(table: string) {
            let select = '';
            const ins: Record<string, unknown[]> = {};
            const api: Record<string, unknown> = {
                select(s: string) { select = s; return api; },
                insert() { return api; },
                in(col: string, vals: unknown[]) { ins[col] = vals; return api; },
                eq() { return api; }, gt() { return api; }, is() { return api; }, lt() { return api; }, order() { return api; }, limit() { return api; },
                maybeSingle() { return Promise.resolve(answer(table, select, ins)); },
                single() { return Promise.resolve(table === 'operation_alerts' ? { data: { id: 'alert-1' }, error: null } : answer(table, select, ins)); },
                then(ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) { return Promise.resolve(answer(table, select, ins)).then(ok, bad); },
            };
            return api;
        },
        rpc() { return Promise.resolve({ data: null, error: { code: 'XX000' } }); },
    };
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: client(),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// The spine's sink: what notify() was asked to file, per org (the function under test decides who; notify files it).
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    notify: async (input: { organizationId: string; to: { users: number[] }; title: string }) => {
        h.notices.push({ organizationId: input.organizationId, users: [...input.to.users].sort((a, b) => a - b) });
        h.titles.push(input.title);
        return { recipientIds: input.to.users };
    },
    // The direct bell row (no judge): recorded alike, so a notice that skipped the operation's audience shows here.
    createNotification: async (organizationId: string, userId: number, input: { title: string }) => {
        h.notices.push({ organizationId, users: [userId] });
        h.titles.push(input.title);
        return null;
    },
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async (ids: number[], _payload: unknown, organizationId: string) => { h.pushes.push({ ids: [...ids].sort((a, b) => a - b), organizationId }); },
}));
// The live run deputies (the guest seat notice's audience and the judge's live run grant), and that notice's sink.
vi.mock('../lib/db/opGrants', async (orig) => ({ ...(await orig<typeof import('../lib/db/opGrants')>()), listRunDeputies: async () => h.deputies.map((userId) => ({ userId })) }));
// The task and command-role writers (the assignee guard is theirs, tests/jointOpGuestAnswers.test.ts) and the one write guard
// (lib/db/opPhase.ts loadOpForWrite, its own suites) are stood in, so the real handler's notice runs through the real judge.
vi.mock('../lib/db', async (orig) => ({
    ...(await orig<typeof import('../lib/db')>()),
    addOperationTask: async (_op: string, data: { assignedUserId?: number }) => ({ id: 1, assigned_user_id: data.assignedUserId ?? null }),
    addCommandNode: async (_op: string, data: { assignedUserId?: number }) => ({ id: 2, assigned_user_id: data.assignedUserId ?? null }),
    broadcastOpChange: async () => undefined,
    logLiveChange: async () => undefined,
    // The assignee as the old direct bell row read them (its own org), so a notice that skipped the judge would show here.
    getUserById: async (id: number) => ({ id, organizationId: ORG }),
}));
vi.mock('../lib/db/opPhase', async (orig) => ({
    ...(await orig<typeof import('../lib/db/opPhase')>()),
    loadOpForWrite: async () => ({ operationId: OP, hostOrgId: ORG, callerOrg: ORG, op: { status: 'Scheduled', ownerId: 900 } }),
}));
vi.mock('../lib/db/alliances/notices', async (orig) => ({
    ...(await orig<typeof import('../lib/db/alliances/notices')>()),
    tellGuestSeat: async (_org: string, a: { to: readonly number[] }) => { h.guestSeatTold = [...a.to].sort((x, y) => x - y); return a.to.length; },
}));

const { notifyOperationPeople, broadcastOperationAlert } = await import('../lib/db/ops');
const { tellGuestSeatTaken } = await import('../lib/db/opGuests');
const { operationActions } = await import('../api/actions/operations');
const { resetClearanceFloors } = await import('../lib/db/clearanceLapse');

const NOTICE = { type: 'operation_live', title: 'Your operation is live', body: 'Open it to see your job.', tab: 'live' as const, push: true };
const told = () => h.notices.flatMap((n) => n.users).sort((a, b) => a - b);

beforeEach(() => {
    h.op = { status: 'Scheduled', type: 'Other', owner_id: 900, is_special: false, clearance_level: 3, limiting_markers: [{ marker_id: 7 }] };
    h.opFails = false;
    h.rosterFails = false;
    h.policyFails = false;
    h.members = [
        { id: CLEARED, level: 3, markers: [7], perms: ['operations:view'] },
        { id: LOWERED, level: 1, markers: [7], perms: ['operations:view'] },
        { id: UNMARKED, level: 3, markers: [], perms: ['operations:view'] },
        { id: MANAGER, level: 0, markers: [], perms: ['operations:view', 'operations:manage'] },
    ];
    h.roster = [CLEARED, LOWERED, UNMARKED, MANAGER];
    h.notices = [];
    h.titles = [];
    h.pushes = [];
    h.deputies = [];
    h.guestSeatTold = null;
    resetClearanceFloors();
});

describe('An operation notice reaches only the roster members who can still see it', () => {
    it('a member whose clearance was lowered, or whose marker was taken off, is not told; the cleared and the manager are', async () => {
        const sent = await notifyOperationPeople(ORG, OP, h.roster, NOTICE);
        expect(told()).toEqual([CLEARED, MANAGER]);
        expect(sent).toBe(2);
    });

    it('the alert push follows the same rule (the reminders share its audience, opRecipientsByOrg)', async () => {
        await broadcastOperationAlert(OP, 'Hold at the jump point', ORG, 'Command');
        expect(h.pushes).toEqual([{ ids: [CLEARED, MANAGER], organizationId: ORG }]);
    });

    it('an open operation still reaches every roster member who holds operations:view', async () => {
        h.op = { ...h.op, clearance_level: 0, limiting_markers: [] };
        await notifyOperationPeople(ORG, OP, h.roster, NOTICE);
        expect(told()).toEqual([CLEARED, LOWERED, UNMARKED, MANAGER]);
    });

    it('a draft is told only to whom it opens: its roster and its staff, never a cleared member off the roster', async () => {
        h.op = { ...h.op, status: 'Planning', clearance_level: 0, limiting_markers: [] };
        h.roster = [CLEARED];
        await notifyOperationPeople(ORG, OP, [CLEARED, UNMARKED, MANAGER], NOTICE);
        expect(told()).toEqual([CLEARED, MANAGER]);
    });

    it('a PIN operation reaches a cleared member off its roster (they read its card and enter the code), as the read shows it', async () => {
        h.op = { ...h.op, is_special: true };
        h.roster = [];
        await notifyOperationPeople(ORG, OP, [CLEARED, LOWERED], NOTICE);
        expect(told()).toEqual([CLEARED]);
    });

    it('a member who cannot be judged (the office grant policy read fails) is left out, never told on role grants alone', async () => {
        h.policyFails = true;
        expect(await notifyOperationPeople(ORG, OP, h.roster, NOTICE)).toBe(0);
        expect(h.notices).toEqual([]);
    });

    it('the operation cannot be read: nobody is told', async () => {
        h.opFails = true;
        expect(await notifyOperationPeople(ORG, OP, h.roster, NOTICE)).toBe(0);
        expect(h.notices).toEqual([]);
    });

    it('the roster cannot be read: nobody is told (never everyone)', async () => {
        h.rosterFails = true;
        expect(await notifyOperationPeople(ORG, OP, h.roster, NOTICE)).toBe(0);
        expect(h.notices).toEqual([]);
    });
});

describe('A guest taking a seat is told only to the owner and live deputies who can still see the operation', () => {
    const live = { hostOrgId: ORG, operationId: OP, op: { ownerId: MANAGER, status: 'Active' } };

    it('a live deputy whose clearance was lowered, or whose marker was taken off, is not told; the cleared deputy and the owner are', async () => {
        h.op = { ...h.op, status: 'Active', owner_id: MANAGER };
        h.roster = [];
        h.deputies = [CLEARED, LOWERED, UNMARKED];
        expect(await tellGuestSeatTaken(live, null)).toBe(2);
        expect(h.guestSeatTold).toEqual([CLEARED, MANAGER]);
    });

    it('the operation cannot be read: nobody is told, never the owner and deputies unjudged', async () => {
        h.op = { ...h.op, status: 'Active', owner_id: MANAGER };
        h.deputies = [CLEARED];
        h.opFails = true;
        expect(await tellGuestSeatTaken(live, null)).toBe(0);
        expect(h.guestSeatTold).toBeNull();
    });
});

describe('A task or a command role tells its assignee only when they can still see the operation', () => {
    type Act = (p: Record<string, unknown>) => Promise<unknown>;
    const acts = operationActions as unknown as Record<string, Act>;
    const assign = (action: string, assignedUserId: number) => acts[action]({
        operationId: OP, organizationId: ORG, userId: 900, user: { id: 900, organizationId: ORG, permissions: ['operations:view', 'operations:manage'] },
        data: action === 'operation:add_task' ? { title: 'Escort the hauler', assignedUserId } : { label: 'Wing 2 lead', nodeType: 'position', assignedUserId },
    });

    it.each([
        ['operation:add_task', 'New task assignment'],
        ['operation:add_command_node', 'Assigned a command role'],
    ])('%s: a member whose clearance was lowered, or whose marker was taken off, is not told; the cleared and the manager are', async (action, title) => {
        for (const id of [LOWERED, UNMARKED]) await assign(action, id);
        expect(h.notices, 'a member the operation hides from was told').toEqual([]);
        await assign(action, CLEARED);
        await assign(action, MANAGER);
        expect(told()).toEqual([CLEARED, MANAGER]);
        expect(h.titles).toEqual([title, title]);
    });

    it.each([['operation:add_task'], ['operation:add_command_node']])('%s: the operation cannot be read, so nobody is told and the assignment stands', async (action) => {
        h.opFails = true;
        expect(await assign(action, CLEARED)).toMatchObject({ assigned_user_id: CLEARED });
        expect(h.notices).toEqual([]);
    });
});
