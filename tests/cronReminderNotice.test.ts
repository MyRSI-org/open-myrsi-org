import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Operation reminders ride the spine (api/cron_reminders.ts)
// =============================================================================
// sendDueOperationReminders used to call the org-blind sendPushToUsers(ids, payload):
// a push that left no row. Pinned here.
//   - a row belongs to the recipient's OWN org, so a JOINT op's participants are
//     grouped by their org (opRecipientsByOrg, the rule broadcastOperationAlert uses)
//     and the wrapper is called once per org;
//   - the audience is the op's READ audience: live members of the op's HOST org
//     (read off the reminder's embedded operation row) and its ACCEPTED allies. A
//     former ally's member, a pending invitee's member, a deleted account and an
//     id the `users` read cannot place get nothing — nothing is filed under the
//     host by default. A failed recipient read sends nothing for that op, is
//     logged, and the reminder is not counted.
//   - the notice is `ops_duty`, about THIS operation, linking to the module
//     — so the 30-min and 5-min reminders for one op fold at read time.
//   - the restricted egress gate is untouched: a restricted op's NAME never rides,
//     and the notice is the same either way;
//   - ONE failed send costs ONE reminder, never the batch: the claim-first
//     UPDATE has already flipped every due row to `sent`, and the wrapper now
//     throws on a row-write failure, so the loop must contain it — the rest of
//     the batch is still attempted, the run resolves, the failure is logged with
//     ids only, and the failed reminder is not counted.
//   - A reminder goes out only for a published or live operation (a draft's is
//     claimed and dropped), and a member who DECLINED is not reminded.

const h = vi.hoisted(() => {
    const warn = vi.fn();
    const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn,
        error: vi.fn(),
        child: (): unknown => logger,
    };
    return {
        reminders: [] as Array<Record<string, unknown>>,
        opRows: [] as Array<{ id: string; clearance_level: number | null }>,
        markerRows: [] as Array<{ operation_id: string }>,
        participants: [] as Array<{ operation_id: string; user_id: number; rsvp_status?: string | null }>,
        /** The `users` rows opRecipientsByOrg resolves each participant's org from. */
        users: [] as Array<{ id: number; organization_id: string | null; deleted_at?: string | null; role_id?: number | null }>,
        /** The permission catalogue and role grants the audience's operations:view leg reads.
         *  A users row with no role_id stands for MEMBER_ROLE, which grants operations:view. */
        permissions: [{ id: 1, name: 'operations:view' }, { id: 2, name: 'request:create' }],
        rolePermissions: [{ role_id: 1, permission_id: 1 }, { role_id: 9, permission_id: 2 }],
        /** When set, every `role_permissions` read resolves this error. */
        grantsError: null as { code: string; message: string } | null,
        /** The org's placed Client role id (null: it cannot be placed). */
        clientRoleId: 99 as number | null,
        /** Members whose resolved set holds operations:view by a live office grant (the judge's answer), whatever their role. */
        officeHolders: [] as number[],
        /** operation_allied_orgs rows; operationAllowedOrgIds reads the ACCEPTED ones. */
        allies: [] as Array<{ operation_id: string; organization_id: string; accepted: boolean }>,
        /** When set, every `users` read resolves this error. */
        usersError: null as { code: string; message: string } | null,
        pushes: [] as Array<{ userIds: number[]; payload: Record<string, unknown>; organizationId: string | undefined }>,
        /** `[operationId, organizationId]` pairs the wrapper mock REJECTS for. */
        rejectFor: [] as Array<[string, string]>,
        warn,
        logger,
    };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: {
        from: (table: string) => {
            let isUpdate = false;
            // Honoured on `users` and `operation_allied_orgs` only: opRecipientsByOrg's
            // `.in('id', …)`, `.in('organization_id', …)` and `.is('deleted_at', null)`,
            // and operationAllowedOrgIds' `.eq('operation_id', …).eq('accepted', true)` —
            // so the test proves the read is scoped to the op's participants and its
            // allowed orgs rather than returning every row the fixture holds.
            const ins: Array<[string, Set<unknown>]> = [];
            const eqs: Array<[string, unknown]> = [];
            const iss: Array<[string, unknown]> = [];
            const b: Record<string, unknown> = {};
            const chain = () => b;
            Object.assign(b, {
                select: chain, lte: chain, limit: chain, order: chain,
                eq: (column: string, value: unknown) => { eqs.push([column, value]); return b; },
                is: (column: string, value: unknown) => { iss.push([column, value]); return b; },
                in: (column: string, values: unknown[]) => { ins.push([column, new Set(values)]); return b; },
                update: () => { isUpdate = true; return b; },
                then: (resolve: (v: unknown) => unknown) => {
                    if (table === 'operation_reminders') {
                        return resolve(isUpdate
                            ? { data: h.reminders.map(r => ({ id: r.id })), error: null }
                            : { data: h.reminders, error: null });
                    }
                    if (table === 'operations') return resolve({ data: h.opRows, error: null });
                    if (table === 'operation_limiting_markers') return resolve({ data: h.markerRows, error: null });
                    if (table === 'operation_participants') return resolve({ data: h.participants, error: null });
                    if (table === 'operation_allied_orgs') {
                        const rows = h.allies.filter(a => eqs.every(([c, v]) => (a as Record<string, unknown>)[c] === v));
                        return resolve({ data: rows.map(a => ({ organization_id: a.organization_id })), error: null });
                    }
                    if (table === 'users') {
                        if (h.usersError) return resolve({ data: null, error: h.usersError });
                        const rows = h.users.filter(u =>
                            ins.every(([c, set]) => set.has((u as Record<string, unknown>)[c]))
                            && iss.every(([c, v]) => ((u as Record<string, unknown>)[c] ?? null) === v));
                        return resolve({ data: rows.map(u => ({ id: u.id, organization_id: u.organization_id, role_id: u.role_id === undefined ? 1 : u.role_id })), error: null });
                    }
                    if (table === 'permissions') {
                        const rows = h.permissions.filter(p => ins.every(([c, set]) => set.has((p as Record<string, unknown>)[c])));
                        return resolve({ data: rows.map(p => ({ id: p.id })), error: null });
                    }
                    if (table === 'role_permissions') {
                        if (h.grantsError) return resolve({ data: null, error: h.grantsError });
                        const rows = h.rolePermissions.filter(g => ins.every(([c, set]) => set.has((g as Record<string, unknown>)[c])));
                        return resolve({ data: rows.map(g => ({ role_id: g.role_id })), error: null });
                    }
                    return resolve({ data: [], error: null });
                },
            });
            return b;
        },
    },
    // The org's placed system Client role (the audience leaves Clients out by its id): a role no participant here holds, so the
    // role leg below is the one each case tests.
    placedClientRoleId: async () => h.clientRoleId,
}));

vi.mock('../lib/push.js', () => ({
    sendPushToUsers: vi.fn(async (userIds: number[], payload: Record<string, unknown>, organizationId?: string) => {
        h.pushes.push({ userIds, payload, organizationId });
        const opId = String((payload.data as { operationId?: string } | undefined)?.operationId);
        if (h.rejectFor.some(([o, org]) => o === opId && org === organizationId)) {
            // What the real wrapper does on a row-write failure: notify() →
            // handleSupabaseError → throw. The reminder is recorded above as ATTEMPTED.
            throw new Error('Failed to create notifications');
        }
    }),
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

vi.mock('../lib/discord.js', () => ({ postOperationStartingEmbed: vi.fn(async () => null) }));
vi.mock('../api/actions/operations.js', () => ({ buildAnnouncementEmbedInput: vi.fn(async () => null) }));

// The notice audience also judges each member by the operation's own read, with the roster drop's strict judge
// (tests/opNoticeVisibility.test.ts drives the real one). Here the operation is open (no clearance, no markers, not a draft or
// PIN) and each member reads as themselves, so this file pins the audience's other legs as before.
vi.mock('../lib/db/opRosterDrop.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opRosterDrop')>()),
    MEMBER_JUDGE_SELECT: 'id, organization_id, role_id',
    readOperationVerdictSource: async (hostOrgId: string, operationId: string) => ({
        source: { id: operationId, status: 'Concluded', type: 'Other', organizationId: hostOrgId, clearanceLevel: null, limitingMarkers: [] },
        code: null,
    }),
    strictOperationReader: async (raw: Record<string, unknown>) => ({ id: raw.id, organizationId: raw.organization_id, permissions: h.officeHolders.includes(Number(raw.id)) ? ['operations:view'] : [] }),
}));

import { sendDueOperationReminders } from '../api/cron_reminders';

const ORG = 'org-host';
const soon = () => new Date(Date.now() + 5 * 60 * 1000).toISOString();

const reminder = (id: string, opId: string, name = 'Operation Nightfall', status = 'Scheduled') => ({
    id,
    operation: { id: opId, name, organization_id: ORG, scheduled_start: soon(), status },
});

beforeEach(() => {
    h.reminders = [reminder('r-1', 'op-1')];
    h.opRows = [{ id: 'op-1', clearance_level: 0 }];
    h.markerRows = [];
    h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 6 }];
    h.users = [{ id: 5, organization_id: ORG }, { id: 6, organization_id: ORG }];
    h.allies = [];
    h.usersError = null;
    h.grantsError = null;
    h.clientRoleId = 99;
    h.officeHolders = [];
    h.pushes = [];
    h.rejectFor = [];
    h.warn.mockClear();
    h.logger.error.mockClear();
});

/** The wrapper calls as `[userIds, organizationId]`, ordered by org so a Map's insertion order is not under test. */
const callsByOrg = () => [...h.pushes].sort((a, b) => String(a.organizationId).localeCompare(String(b.organizationId))).map(p => [p.userIds, p.organizationId]);

describe('a due reminder becomes one ops_duty notice per participant, in the host org', () => {
    it('threads the op\'s organization_id and the spine notice', async () => {
        const sent = await sendDueOperationReminders();
        expect(sent).toBe(1);
        expect(h.pushes).toHaveLength(1);
        const p = h.pushes[0];
        expect(p.userIds).toEqual([5, 6]);
        expect(p.organizationId).toBe(ORG);
        expect(p.payload.notice).toEqual({ category: 'ops_duty', source: 'operation', sourceId: 'op-1', link: 'operations' });
        expect(p.payload.tag).toBe('op-reminder');
        expect(p.payload.data).toEqual({ type: 'operation_reminder', operationId: 'op-1' });
    });

    it('an unrestricted op keeps its name; a restricted one never ships it — the notice is identical', async () => {
        await sendDueOperationReminders();
        expect(String(h.pushes[0].payload.title)).toContain('Operation Nightfall');

        h.pushes = [];
        h.opRows = [{ id: 'op-1', clearance_level: 2 }];
        await sendDueOperationReminders();
        expect(String(h.pushes[0].payload.title)).not.toContain('Nightfall');
        expect(String(h.pushes[0].payload.body)).not.toContain('Nightfall');
        expect(h.pushes[0].payload.notice).toEqual({ category: 'ops_duty', source: 'operation', sourceId: 'op-1', link: 'operations' });
    });

    it('a markered op is restricted too (fail closed), and still carries the notice', async () => {
        h.markerRows = [{ operation_id: 'op-1' }];
        await sendDueOperationReminders();
        expect(String(h.pushes[0].payload.title)).not.toContain('Nightfall');
        expect(h.pushes[0].payload.notice).toEqual({ category: 'ops_duty', source: 'operation', sourceId: 'op-1', link: 'operations' });
    });

    it('the 30-min and 5-min reminders for one op share a subject, so they fold at read time', async () => {
        h.reminders = [reminder('r-30', 'op-1'), reminder('r-5', 'op-1')];
        const sent = await sendDueOperationReminders();
        expect(sent).toBe(2);
        expect(h.pushes).toHaveLength(2);
        const subjects = h.pushes.map(p => (p.payload.notice as { source: string; sourceId: string }));
        expect(subjects[0]).toEqual(subjects[1]);
        expect(h.pushes.every(p => p.organizationId === ORG)).toBe(true);
    });

    it('each op files under ITS OWN org when a batch spans tenants', async () => {
        h.reminders = [
            reminder('r-a', 'op-a'),
            { id: 'r-b', operation: { id: 'op-b', name: 'Other', organization_id: 'org-other', scheduled_start: soon(), status: 'Active' } },
        ];
        h.opRows = [{ id: 'op-a', clearance_level: 0 }, { id: 'op-b', clearance_level: 0 }];
        h.participants = [{ operation_id: 'op-a', user_id: 5 }, { operation_id: 'op-b', user_id: 50 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 50, organization_id: 'org-other' }];
        await sendDueOperationReminders();
        expect(h.pushes.map(p => [p.userIds, p.organizationId])).toEqual([[[5], ORG], [[50], 'org-other']]);
        expect(h.pushes.map(p => (p.payload.notice as { sourceId: string }).sourceId)).toEqual(['op-a', 'op-b']);
    });

    it('an op with no participants sends nothing (unchanged)', async () => {
        h.participants = [];
        const sent = await sendDueOperationReminders();
        expect(sent).toBe(1);
        expect(h.pushes).toHaveLength(0);
    });
});

// -----------------------------------------------------------------------------
// Drafts get no reminders, and a declined RSVP is not reminded
// -----------------------------------------------------------------------------
describe('only a published or live operation is reminded, and never a member who declined', () => {
    it.each(['Planning', 'Concluded', '', 'scheduled'])('a reminder of an operation in %j is claimed and dropped: nothing is sent', async (status) => {
        h.reminders = [reminder('r-1', 'op-1', 'Operation Nightfall', status)];
        const sent = await sendDueOperationReminders();
        expect(sent).toBe(0);
        expect(h.pushes).toHaveLength(0);
    });

    it.each(['Scheduled', 'Active'])('a reminder of an operation that is %s goes out', async (status) => {
        h.reminders = [reminder('r-1', 'op-1', 'Operation Nightfall', status)];
        expect(await sendDueOperationReminders()).toBe(1);
        expect(h.pushes).toHaveLength(1);
    });

    it('a draft and a published op in one batch: only the published one is reminded', async () => {
        h.reminders = [reminder('r-1', 'op-1', 'Operation Nightfall', 'Planning'), reminder('r-2', 'op-2', 'Operation Dawn', 'Scheduled')];
        h.opRows = [{ id: 'op-1', clearance_level: 0 }, { id: 'op-2', clearance_level: 0 }];
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-2', user_id: 6 }];
        expect(await sendDueOperationReminders()).toBe(1);
        expect(h.pushes.map((p) => (p.payload.data as { operationId: string }).operationId)).toEqual(['op-2']);
    });

    it('a participant whose RSVP is Declined is left off; the rest are reminded', async () => {
        h.participants = [{ operation_id: 'op-1', user_id: 5, rsvp_status: 'Accepted' }, { operation_id: 'op-1', user_id: 6, rsvp_status: 'Declined' }];
        await sendDueOperationReminders();
        expect(h.pushes).toHaveLength(1);
        expect(h.pushes[0].userIds).toEqual([5]);
    });
});

// -----------------------------------------------------------------------------
// Joint operations — a row lives in the RECIPIENT'S org, so one call per org
// -----------------------------------------------------------------------------
describe('a joint op\'s reminder is filed once per participant org', () => {
    const ALLY = 'org-ally';
    beforeEach(() => {
        h.allies = [{ operation_id: 'op-1', organization_id: ALLY, accepted: true }];
    });

    it('a host and an allied participant → two wrapper calls, each with its own org', async () => {
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 50 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 50, organization_id: ALLY }];
        const sent = await sendDueOperationReminders();
        expect(sent).toBe(1);
        expect(callsByOrg()).toEqual([[[50], ALLY], [[5], ORG]]);
        // The same reminder either side of the alliance: one subject, one body.
        const [a, b] = h.pushes;
        expect(a.payload).toEqual(b.payload);
        expect(a.payload.notice).toEqual({ category: 'ops_duty', source: 'operation', sourceId: 'op-1', link: 'operations' });
    });

    it('several allied participants fold into ONE call for their org', async () => {
        h.participants = [
            { operation_id: 'op-1', user_id: 5 },
            { operation_id: 'op-1', user_id: 50 },
            { operation_id: 'op-1', user_id: 51 },
        ];
        h.users = [{ id: 5, organization_id: ORG }, { id: 50, organization_id: ALLY }, { id: 51, organization_id: ALLY }];
        await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[50, 51], ALLY], [[5], ORG]]);
    });

    it('an id the users read cannot place is dropped — never filed under the host', async () => {
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 77 }];
        h.users = [{ id: 5, organization_id: ORG }];
        const sent = await sendDueOperationReminders();
        expect(sent).toBe(1);
        expect(callsByOrg()).toEqual([[[5], ORG]]);
        expect(h.pushes.flatMap(p => p.userIds)).not.toContain(77);
    });
});

// -----------------------------------------------------------------------------
// The reminder reaches only members who may read the op back
// -----------------------------------------------------------------------------
describe('the reminder\'s audience is the op\'s read audience: the host and its ACCEPTED allies, live members only', () => {
    const ALLY = 'org-ally';
    beforeEach(() => {
        h.allies = [{ operation_id: 'op-1', organization_id: ALLY, accepted: true }];
    });

    it('a former ally\'s member gets nothing: its allied row is gone, its participant row is not', async () => {
        h.participants = [
            { operation_id: 'op-1', user_id: 5 },
            { operation_id: 'op-1', user_id: 50 },
            { operation_id: 'op-1', user_id: 60 },
        ];
        h.users = [{ id: 5, organization_id: ORG }, { id: 50, organization_id: ALLY }, { id: 60, organization_id: 'org-ex-ally' }];
        await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[50], ALLY], [[5], ORG]]);
        expect(h.pushes.map(p => p.organizationId)).not.toContain('org-ex-ally');
    });

    it('a member of an org whose invite was never accepted gets nothing', async () => {
        h.allies.push({ operation_id: 'op-1', organization_id: 'org-pending', accepted: false });
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 70 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 70, organization_id: 'org-pending' }];
        await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[5], ORG]]);
    });

    it('a member who deleted their account gets nothing', async () => {
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 8 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 8, organization_id: ORG, deleted_at: '2026-09-01T00:00:00.000Z' }];
        await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[5], ORG]]);
    });

    it('a participant whose role does not hold operations:view gets nothing (a member demoted to Client)', async () => {
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 9 }, { operation_id: 'op-1', user_id: 10 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 9, organization_id: ORG, role_id: 9 }, { id: 10, organization_id: ORG, role_id: null }];
        await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[5], ORG]]);
    });

    // The audience follows the read's gate. A member on the org's placed Client role is never told, whatever that role holds (an org
    // whose Client role cannot be placed tells nobody); a member whose role lacks operations:view but whose live office grant
    // confers it is told, as the read opens for them.
    it('a member on the placed Client role is not told, though the role holds operations:view', async () => {
        const grants = h.rolePermissions;
        h.rolePermissions = [...grants, { role_id: 99, permission_id: 1 }];
        try {
            h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 7 }];
            h.users = [{ id: 5, organization_id: ORG }, { id: 7, organization_id: ORG, role_id: 99 }];
            await sendDueOperationReminders();
            expect(callsByOrg()).toEqual([[[5], ORG]]);
        } finally {
            h.rolePermissions = grants;
        }
    });

    it('an org whose Client role cannot be placed tells none of its members', async () => {
        h.clientRoleId = null;
        await sendDueOperationReminders();
        expect(h.pushes).toHaveLength(0);
    });

    it('a member whose role lacks operations:view but whose office grant confers it is told', async () => {
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 9 }, { operation_id: 'op-1', user_id: 10 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 9, organization_id: ORG, role_id: 9 }, { id: 10, organization_id: ORG, role_id: 9 }];
        h.officeHolders = [9];
        await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[5, 9], ORG]]);
    });

    it('a failed role grant read sends nothing for that op, is logged, and the reminder is not counted', async () => {
        h.grantsError = { code: 'XX002', message: 'injected fault' };
        const sent = await sendDueOperationReminders();
        expect(h.pushes).toHaveLength(0);
        expect(sent).toBe(0);
        expect(h.logger.error).toHaveBeenCalledWith(
            'operation push role grant read failed; no push sent',
            expect.objectContaining({ operationId: 'op-1', code: 'XX002' }),
        );
    });

    it('a failed recipient read sends nothing for that op, is logged, and the reminder is not counted', async () => {
        h.usersError = { code: 'XX001', message: 'injected fault' };
        const sent = await sendDueOperationReminders();
        expect(h.pushes).toHaveLength(0);
        expect(sent).toBe(0);
        expect(h.logger.error).toHaveBeenCalledWith(
            'operation push recipient read failed; no push sent',
            expect.objectContaining({ operationId: 'op-1', code: 'XX001' }),
        );
    });

    it('an operation row with no host org sends nothing, is logged, and is not counted', async () => {
        h.reminders = [{ id: 'r-1', operation: { id: 'op-1', name: 'Operation Nightfall', organization_id: '', scheduled_start: soon(), status: 'Scheduled' } }];
        const sent = await sendDueOperationReminders();
        expect(h.pushes).toHaveLength(0);
        expect(sent).toBe(0);
        expect(h.logger.error).toHaveBeenCalledWith(
            'operation notice: the operation has no host org; nothing sent',
            expect.objectContaining({ operationId: 'op-1' }),
        );
    });

    it('the users read is scoped to THIS op\'s participants, not every member the org has', async () => {
        h.participants = [{ operation_id: 'op-1', user_id: 5 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 6, organization_id: ORG }, { id: 50, organization_id: ALLY }];
        await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[5], ORG]]);
    });
});

// -----------------------------------------------------------------------------
// One failed send costs one reminder, never the batch
// -----------------------------------------------------------------------------
describe('a wrapper rejection is contained to the one send', () => {
    it('two reminders, the wrapper rejects for op-1 → op-2 is still attempted, the run resolves, count 1', async () => {
        h.reminders = [reminder('r-1', 'op-1'), reminder('r-2', 'op-2')];
        h.opRows = [{ id: 'op-1', clearance_level: 0 }, { id: 'op-2', clearance_level: 0 }];
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-2', user_id: 6 }];
        h.rejectFor = [['op-1', ORG]];

        const sent = await sendDueOperationReminders();

        expect(h.pushes.map(p => (p.payload.data as { operationId: string }).operationId)).toEqual(['op-1', 'op-2']);
        expect(sent).toBe(1);
    });

    it('the failure is logged with ids only — the op, the org, the error\'s kind and code; never the payload or its words', async () => {
        h.reminders = [reminder('r-1', 'op-1')];
        h.rejectFor = [['op-1', ORG]];
        await sendDueOperationReminders();
        expect(h.warn).toHaveBeenCalledTimes(1);
        const [msg, fields] = h.warn.mock.calls[0] as [string, Record<string, unknown>];
        expect(msg).toBe('op reminder notification failed');
        expect(fields.operationId).toBe('op-1');
        expect(fields.organizationId).toBe(ORG);
        // The send's error may carry another service's words; the line holds its kind and code alone.
        expect(fields).toMatchObject({ kind: 'Error', code: null });
        expect(Object.keys(fields).sort()).toEqual(['code', 'kind', 'operationId', 'organizationId']);
        expect(JSON.stringify(fields)).not.toContain('Failed to create notifications');
    });

    it('on a joint op, an allied org\'s failure does not cost the host\'s send (and vice versa)', async () => {
        h.allies = [{ operation_id: 'op-1', organization_id: 'org-ally', accepted: true }];
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-1', user_id: 50 }];
        h.users = [{ id: 5, organization_id: ORG }, { id: 50, organization_id: 'org-ally' }];
        h.rejectFor = [['op-1', 'org-ally']];
        const sent = await sendDueOperationReminders();
        expect(callsByOrg()).toEqual([[[50], 'org-ally'], [[5], ORG]]);
        // Partly delivered is not "sent": the count stays honest and the warn names the org that failed.
        expect(sent).toBe(0);
        expect(h.warn).toHaveBeenCalledTimes(1);
        expect((h.warn.mock.calls[0][1] as { organizationId: string }).organizationId).toBe('org-ally');
    });

    it('nothing rejects → nothing is logged and every reminder counts (unchanged)', async () => {
        h.reminders = [reminder('r-1', 'op-1'), reminder('r-2', 'op-2')];
        h.opRows = [{ id: 'op-1', clearance_level: 0 }, { id: 'op-2', clearance_level: 0 }];
        h.participants = [{ operation_id: 'op-1', user_id: 5 }, { operation_id: 'op-2', user_id: 6 }];
        const sent = await sendDueOperationReminders();
        expect(sent).toBe(2);
        expect(h.warn).not.toHaveBeenCalled();
    });
});

// The reminders are the in-process job's alone. A handler nothing mounts, and the secret that guarded it, were one route table line away
// from a door nobody had reviewed.
it('the module carries no request handler', async () => {
    expect(Object.keys(await import('../api/cron_reminders')).sort()).toEqual(['REMINDER_STATUSES', 'START_NOTICE_LEAD_MS', 'getDefaultAnnounceChannelId', 'sendDueOperationReminders', 'sendDueOperationStartNotices']);
});
