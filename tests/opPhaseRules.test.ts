import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The rule every op-scoped action is held to (lib/operations/phase.ts), and that every handler
// actually passes the ONE write guard under its own name (lib/db/opPhase.ts loadOpForWrite).
// =============================================================================
//   - every `operation:*` action that names an operation has a rule, and every rule names a real action;
//   - every handler with a write rule reaches loadOpForWrite FIRST, under its own action name — so a
//     rule that exists but is never enforced cannot pass (the guard is mocked to record and refuse);
//   - RUN_SCOPE is exactly the ten RUN actions, each mapped to operations:manage (the deputy bypass is
//     the only way a member reaches them), and no money, delete, plan, deputy or debrief action is in it;
//   - the class rules against every status and the debrief lock (assertClassAdmits);
//   - the five status moves, and a deputy's two;
//   - the debrief window: clamped to 7–60, its lock stamped or derived, and fail closed with neither.

const h = vi.hoisted(() => ({ guarded: [] as Array<{ action: string; cls?: string; operationId: unknown; callerOrg: unknown }> }));

vi.mock('../lib/db/opPhase', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opPhase')>()),
    loadOpForWrite: async (input: { action: string; cls?: string; operationId: unknown; callerOrg: unknown }) => {
        h.guarded.push({ action: input.action, cls: input.cls, operationId: input.operationId, callerOrg: input.callerOrg });
        throw new Error('guard reached');
    },
}));

const { operationActions } = await import('../api/actions/operations');
const { fullPermissionMap } = await import('../api/services');
const {
    OPERATION_ACTION_RULES, RUN_SCOPE, RETIRED_OPERATION_ACTIONS, OPERATION_TRANSITIONS, DEPUTY_TRANSITIONS, transitionBetween,
    updateClassOf, ORDER_FIELDS, SETTINGS_FIELDS, debriefLock, debriefLockDaysOf, debriefLocksAtFrom, DEBRIEF_LOCK_DAYS, phaseOfStatus,
} = await import('../lib/operations/phase');
const { assertClassAdmits } = await import('../lib/db/opPhase');
const { checklistGaps, operationChecklist } = await import('../lib/operations/checklist');
const { OperationStatus } = await import('../types');

const OP = '20000000-0000-4000-8000-000000000001';
const ORG = 'org-1';
const USER = { id: 1, organizationId: ORG, permissions: ['operations:view', 'operations:manage'] };

/**
 * The `operation:*` actions that do not name one operation: creating one, an alert by its own id, the templates, and
 * the create page's deputy picker (there is no operation yet).
 */
const NOT_OP_SCOPED = [
    'operation:create', 'operation:get_alert', 'operation:get_eligible_deputies',
    'operation:template:create', 'operation:template:delete', 'operation:template:get', 'operation:template:import',
    'operation:template:list', 'operation:template:update',
];
/** Rules whose handler does not take the write guard: the reads (the projection decides) and an invitee's own answer. */
const UNGUARDED_CLASSES = ['read', 'invite'];

beforeEach(() => { h.guarded = []; });

describe('every op-scoped action has a rule, and every rule a handler', () => {
    const actions = Object.keys(operationActions).filter((a) => a.startsWith('operation:'));

    it('the action map and the rules agree exactly (no rule, no write)', () => {
        const scoped = actions.filter((a) => !NOT_OP_SCOPED.includes(a)).sort();
        expect(Object.keys(OPERATION_ACTION_RULES).sort()).toEqual(scoped);
        for (const a of NOT_OP_SCOPED) expect(actions, a).toContain(a);
    });

    it('every action in the map is in the dispatcher\'s permission map, and no retired one is in either', () => {
        for (const a of actions) expect(fullPermissionMap[a], a).toBeDefined();
        for (const a of RETIRED_OPERATION_ACTIONS) {
            expect(actions, a).not.toContain(a);
            expect(fullPermissionMap[a], a).toBeUndefined();
            expect(OPERATION_ACTION_RULES[a], a).toBeUndefined();
        }
    });

    const guardedActions = Object.entries(OPERATION_ACTION_RULES).filter(([, r]) => !UNGUARDED_CLASSES.includes(r.cls)).map(([a]) => a);

    it('the guarded list is not vacuous', () => {
        expect(guardedActions.length).toBeGreaterThan(50);
    });

    it.each(guardedActions)('%s reaches the write guard first, under its own name, with the session org', async (action) => {
        const handler = (operationActions as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>)[action];
        await expect(handler({ operationId: OP, organizationId: ORG, userId: 1, user: USER, updates: { name: 'x' }, status: 'Active', data: {} }))
            .rejects.toThrow('guard reached');
        expect(h.guarded).toHaveLength(1);
        expect(h.guarded[0]).toMatchObject({ action, operationId: OP, callerOrg: ORG });
    });
});

describe('RUN_SCOPE — what a live RUN grant reaches (the rework adds the board, seat building and the roster)', () => {
    it("is exactly the ten RUN actions, the board's three, building seats and the command list, adding people and answering a seat request", () => {
        expect([...RUN_SCOPE]).toEqual([
            'operation:add_board_element', 'operation:add_command_node', 'operation:add_participant', 'operation:add_ship_slot',
            'operation:advance_phase', 'operation:answer_seat_request', 'operation:assign_slot', 'operation:broadcast_alert',
            'operation:delete_board_element', 'operation:issue_order', 'operation:nudge', 'operation:remove_slot_assignment',
            'operation:reset_readiness', 'operation:set_element_status', 'operation:update_board_element',
            'operation:update_command_node', 'operation:update_live_status', 'operation:update_ship_slot', 'operation:update_status',
        ]);
    });

    it('every one sits on operations:manage, so the deputy bypass is the only way a member reaches it', () => {
        for (const a of RUN_SCOPE) expect(fullPermissionMap[a], a).toBe('operations:manage');
    });

    it('no money, delete, plan or debrief action (adding someone to the roster aside), and neither granting nor revoking a deputy, is in it', () => {
        for (const a of RUN_SCOPE) {
            const r = OPERATION_ACTION_RULES[a];
            expect(a === 'operation:add_participant' ? ['money'] : ['live', 'status'], a).toContain(r.cls);
            expect(r.hostOnly, a).toBe(true);
            expect(r.staffOnly, a).toBe(true);
        }
        for (const a of ['operation:grant_run', 'operation:revoke_run', 'operation:delete', 'operation:update', 'operation:add_uec', 'operation:save_debrief',
            'operation:delete_ship_slot', 'operation:delete_command_node', 'operation:add_phase', 'operation:update_participant', 'operation:add_logistics']) {
            expect(RUN_SCOPE, a).not.toContain(a);
        }
    });
});

describe("the rework's rules (Kestrel 2026-10-04)", () => {
    it("allyOwn is exactly the five roster acts an accepted ally's officer may do for their own org's members, and the picker's read of them", () => {
        expect(Object.entries(OPERATION_ACTION_RULES).filter(([, r]) => r.allyOwn).map(([a]) => a).sort()).toEqual([
            'operation:add_participant', 'operation:answer_seat_request', 'operation:assign_slot', 'operation:get_eligible_members', 'operation:leave', 'operation:remove_slot_assignment',
        ]);
    });
    it("the new actions: answering is any full reader's, live; answering a request is command's (host, staff, deputy, allyOwn)", () => {
        expect(OPERATION_ACTION_RULES['operation:set_intent']).toEqual({ cls: 'live', hostOnly: false, staffOnly: false, deputy: false, allyOwn: false });
        expect(OPERATION_ACTION_RULES['operation:request_seat']).toEqual({ cls: 'live', hostOnly: false, staffOnly: false, deputy: false, allyOwn: false });
        expect(OPERATION_ACTION_RULES['operation:withdraw_seat_request']).toEqual({ cls: 'live', hostOnly: false, staffOnly: false, deputy: false, allyOwn: false });
        expect(OPERATION_ACTION_RULES['operation:answer_seat_request']).toEqual({ cls: 'live', hostOnly: true, staffOnly: true, deputy: true, allyOwn: true });
        expect(fullPermissionMap['operation:set_intent']).toBe('operations:view');
        expect(fullPermissionMap['operation:request_seat']).toBe('operations:view');
        expect(fullPermissionMap['operation:withdraw_seat_request']).toBe('operations:view');
        expect(fullPermissionMap['operation:answer_seat_request']).toBe('operations:manage');
    });
    it('seats, the command list and logistics are built while it runs; their deletes stay PLAN (a seat that ran stays)', () => {
        for (const a of ['operation:add_ship_slot', 'operation:update_ship_slot', 'operation:add_command_node', 'operation:update_command_node', 'operation:add_logistics', 'operation:update_logistics']) {
            expect(OPERATION_ACTION_RULES[a].cls, a).toBe('live');
        }
        for (const a of ['operation:delete_ship_slot', 'operation:delete_command_node', 'operation:delete_logistics', 'operation:add_phase', 'operation:add_task', 'operation:add_schedule_entry']) {
            expect(OPERATION_ACTION_RULES[a].cls, a).toBe('plan');
        }
        expect(OPERATION_ACTION_RULES['operation:add_logistics'].deputy).toBe(false);
    });
    it('the retired list is unchanged: the RSVP and the seat application come back under new names only', () => {
        expect([...RETIRED_OPERATION_ACTIONS]).toEqual([
            'operation:rsvp', 'operation:join_with_role', 'operation:apply_for_slot', 'operation:decide_slot_application',
            'operation:withdraw_slot', 'operation:submit_aar', 'operation:reopen_aar', 'operation:toggle_payout_paid',
        ]);
    });
    it('Room for N and the additional places are fields of the update (settings and the order)', () => {
        expect(SETTINGS_FIELDS).toContain('maxParticipants');
        expect(ORDER_FIELDS).toContain('additionalLocationTexts');
        expect(updateClassOf({ maxParticipants: 12 })).toBe('live');
        expect(updateClassOf({ additionalLocationTexts: ['A'] })).toBe('plan');
    });
});

describe('the publish checklist (the rework: seats and comms block a scheduled publish only)', () => {
    const bare = { scheduledStart: null, description: 'Take the outpost.', seatCount: 0, commsPlanCount: 0, payoutMode: null };
    it('going live now needs only the mission line', () => {
        expect(checklistGaps(operationChecklist(bare, 'goLive'))).toEqual([]);
        expect(checklistGaps(operationChecklist({ ...bare, description: '' }, 'goLive'))).toEqual(['mission']);
    });
    it('publishing needs a start, the mission, a seat and a comms net', () => {
        expect(checklistGaps(operationChecklist(bare, 'publish'))).toEqual(['start', 'seat', 'comms']);
        expect(checklistGaps(operationChecklist({ ...bare, scheduledStart: '2026-11-01T20:00:00Z', seatCount: 1, commsPlanCount: 1 }, 'publish'))).toEqual([]);
    });
});

describe('the class rules (assertClassAdmits)', () => {
    const S = OperationStatus;
    type Lock = { locksAt: string | null; locked: boolean };
    const open: Lock = { locksAt: null, locked: false };
    const locked: Lock = { locksAt: '2026-09-01T00:00:00.000Z', locked: true };
    const verdict = (cls: string, status: string, lock: Lock = open): string => {
        try {
            assertClassAdmits(cls as never, { id: OP, status: status as never }, lock, null);
            return 'ok';
        } catch (e) {
            return (e as { clientCode?: string }).clientCode ?? 'threw';
        }
    };

    it('plan: Planning and Scheduled only — the order froze at go-live', () => {
        expect([S.Planning, S.Scheduled, S.Active, S.Concluded].map((s) => verdict('plan', s))).toEqual(['ok', 'ok', 'OP_ORDER_FROZEN', 'OP_ORDER_FROZEN']);
    });
    it('live: until it concludes', () => {
        expect([S.Planning, S.Scheduled, S.Active, S.Concluded].map((s) => verdict('live', s))).toEqual(['ok', 'ok', 'ok', 'OP_CONCLUDED']);
    });
    it('delete: an operation that ran stays on the record', () => {
        expect([S.Planning, S.Scheduled, S.Active, S.Concluded].map((s) => verdict('delete', s))).toEqual(['ok', 'ok', 'OP_RAN', 'OP_RAN']);
    });
    it('money: any status until the debrief locks', () => {
        expect([S.Planning, S.Scheduled, S.Active, S.Concluded].map((s) => verdict('money', s))).toEqual(['ok', 'ok', 'ok', 'ok']);
        expect(verdict('money', S.Concluded, locked)).toBe('OP_DEBRIEF_LOCKED');
    });
    it('debrief: Concluded, and before the lock', () => {
        expect([S.Planning, S.Scheduled, S.Active].map((s) => verdict('debrief', s))).toEqual(['OP_DEBRIEF_NOT_OPEN', 'OP_DEBRIEF_NOT_OPEN', 'OP_DEBRIEF_NOT_OPEN']);
        expect(verdict('debrief', S.Concluded)).toBe('ok');
        expect(verdict('debrief', S.Concluded, locked)).toBe('OP_DEBRIEF_LOCKED');
    });
    it('status, anytime, read and invite carry no status rule', () => {
        for (const cls of ['status', 'anytime', 'read', 'invite']) {
            expect([S.Planning, S.Scheduled, S.Active, S.Concluded].map((s) => verdict(cls, s, locked)), cls).toEqual(['ok', 'ok', 'ok', 'ok']);
        }
    });
    it('a refusal is a 409 in words, never Postgres text', () => {
        try {
            assertClassAdmits('plan', { id: OP, status: S.Active }, open, null);
            throw new Error('not refused');
        } catch (e) {
            expect(e).toMatchObject({ httpStatus: 409, message: 'The order locked at go-live. Issue an order instead.' });
        }
    });
});

describe('the order and the settings (updateClassOf)', () => {
    it('any order field makes the edit a PLAN write; settings alone run until the end', () => {
        for (const f of ORDER_FIELDS) expect(updateClassOf({ [f]: 'x' }), f).toBe('plan');
        for (const f of SETTINGS_FIELDS) expect(updateClassOf({ [f]: 'x' }), f).toBe('live');
        expect(updateClassOf({ commanderNotes: 'x', situation: 'y' })).toBe('plan');
        expect(updateClassOf({ situation: undefined, commanderNotes: 'x' })).toBe('live');
        expect(updateClassOf(null)).toBe('live');
    });
    it('the two lists do not overlap, and neither holds the status or the money', () => {
        expect(ORDER_FIELDS.filter((f) => SETTINGS_FIELDS.includes(f))).toEqual([]);
        for (const f of ['status', 'totalUec', 'payoutMode', 'settledAt', 'debriefLocksAt', 'aarSummary', 'ownerId', 'organizationId']) {
            expect([...ORDER_FIELDS, ...SETTINGS_FIELDS], f).not.toContain(f);
        }
    });
});

describe('the status moves', () => {
    it('exist only as the five, and the same status is no move', () => {
        const S = OperationStatus;
        const all = [S.Planning, S.Scheduled, S.Active, S.Concluded];
        const table = all.flatMap((f) => all.map((t) => [f, t, transitionBetween(f, t)]));
        expect(table.filter(([, , m]) => m !== null)).toEqual([
            [S.Planning, S.Scheduled, 'publish'],
            [S.Planning, S.Active, 'goLive'],
            [S.Scheduled, S.Planning, 'unpublish'],
            [S.Scheduled, S.Active, 'goLive'],
            [S.Active, S.Concluded, 'close'],
            [S.Concluded, S.Active, 'reopen'],
        ]);
        expect(transitionBetween('Active', 'Done')).toBeNull();
        expect(transitionBetween(undefined, 'Active')).toBeNull();
        expect(Object.keys(OPERATION_TRANSITIONS).sort()).toEqual(['close', 'goLive', 'publish', 'reopen', 'unpublish']);
    });
    it('a deputy goes live and closes, nothing else', () => {
        expect([...DEPUTY_TRANSITIONS]).toEqual(['goLive', 'close']);
    });
    it('the status decides the phase, never the clock', () => {
        expect(['Planning', 'Scheduled', 'Active', 'Concluded', 'bogus', null].map((s) => phaseOfStatus(s))).toEqual(['plan', 'plan', 'run', 'debrief', 'plan', 'plan']);
    });
});

describe('the debrief window', () => {
    it('is the org\'s whole number of days, 7 to 60, else 14', () => {
        expect(DEBRIEF_LOCK_DAYS).toEqual({ min: 7, max: 60, default: 14 });
        expect([7, 30, 60, 6, 61, 14.5, '30', null, undefined, Number.NaN].map((v) => debriefLockDaysOf(v))).toEqual([7, 30, 60, 14, 14, 14, 14, 14, 14, 14]);
    });
    it('Locks at the stamp; with neither it reads as locked (fail closed)', () => {
        const now = Date.parse('2026-10-01T00:00:00.000Z');
        expect(debriefLock({ status: 'Concluded', debriefLocksAt: '2026-10-05T00:00:00.000Z' }, now)).toEqual({ locksAt: '2026-10-05T00:00:00.000Z', locked: false });
        expect(debriefLock({ status: 'Concluded', debriefLocksAt: '2026-09-05T00:00:00.000Z' }, now)).toEqual({ locksAt: '2026-09-05T00:00:00.000Z', locked: true });
        expect(debriefLock({ status: 'Concluded', debriefLocksAt: null, activeEndTime: '2026-09-25T00:00:00.000Z' }, now)).toEqual({ locksAt: '2026-10-09T00:00:00.000Z', locked: false });
        expect(debriefLock({ status: 'Concluded', debriefLocksAt: null, activeEndTime: null }, now)).toEqual({ locksAt: null, locked: true });
        expect(debriefLock({ status: 'Active', debriefLocksAt: '2020-01-01T00:00:00.000Z' }, now)).toEqual({ locksAt: null, locked: false });
    });
    it('the stamp is close + the org\'s days', () => {
        expect(debriefLocksAtFrom('2026-10-01T12:00:00.000Z', 7)).toBe('2026-10-08T12:00:00.000Z');
    });
});
