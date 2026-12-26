import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// Cases move along their stage ladders, hr:move_case_stage
// =============================================================================
// The REAL writer (lib/db/hrCases.ts moveCaseStage) over the row-store fake. Pinned:
//   - a vetting case moves one rung on or back among Requested, References out, Panel and Sign-off; a conduct case only
//     between Reported and Statement taken (the finding and the court keep their own acts); every other kind is refused;
//   - each move stamps stage_entered_at and a fresh stage_due_at from the org's SLA (a response the subject was asked for
//     keeps the date they were told), writes ONE attributed internal stage line (with the note), and one id-only signal;
//   - a compare-and-set on the stage the caller saw with no outcome yet: a stale view, and a move that lands between the
//     read and the write, are refused as a change with nothing written;
//   - refused with nothing written: without hr:recruiter, a caseworker the Restricted case is not open to in full, a
//     decided case, a case referred to command, a case with the court.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: vi.fn(async () => ({ recipientIds: [99], notificationIds: [1] })),
    resolveNotifications: vi.fn(async () => 0),
}));

import { makeFakeDb, type Row } from './fixtures/sweepFakeDb';
import { moveCaseStage, openCase, askCaseResponse, CASE_WORDS } from '../lib/db/hrCases';
import { openVetting } from '../lib/db/vetting';
import { stageMovesOf } from '../lib/peopleOps';
import { fullPermissionMap } from '../api/services';
import { hrActions } from '../api/actions/hr';
import { cache } from '../lib/cache';
import { resetClearanceFloors } from '../lib/db/clearanceLapse';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

const ORG = '00000000-0000-4000-8000-0000000000f1';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const DAY = 86_400_000;
const MEMBER_ROLE = 92;
const U = { recruiter: 40, other: 41, a: 30, b: 31 } as const;
const person = (id: number): Row => ({
    id, organization_id: ORG, name: `m${id}`, display_name: null, rsi_handle: `h${id}`, role_id: MEMBER_ROLE, deleted_at: null,
    departed_at: null, clearance_level_id: 1, clearance_reviewed_at: null, unit_id: null,
});
const RECRUITER = { userId: U.recruiter, permissions: ['hr:recruiter'] } as const;

beforeEach(() => {
    cache.clear();
    resetClearanceFloors();
    h.db = makeFakeDb({
        security_clearances: [{ id: 1, organization_id: ORG, level: 1, name: 'Official' }, { id: 5, organization_id: ORG, level: 5, name: 'Top Secret' }],
        users: [person(U.recruiter), person(U.other), person(U.a), person(U.b)],
        roles: [{ id: MEMBER_ROLE, organization_id: ORG, name: 'Member', is_system: true }, { id: 93, organization_id: ORG, name: 'Client', is_system: true }],
        units: [],
        hr_applications: [], hr_application_logs: [], hr_settings: [{ organization_id: ORG, default_tier_vetting: 'restricted', default_tier_conduct: 'routine', case_sla_days: 5 }],
        hr_case_access: [], hr_case_glass: [], hr_case_overrides: [], user_limiting_markers: [], release_notices: [],
    }, { defaults: { hr_applications: () => ({ id: randomUUID() }) } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

const caseOf = (id: string) => (h.db.tables.hr_applications ?? []).find((c) => c.id === id) as Row;
const stageLines = (id: string) => (h.db.tables.hr_application_logs ?? []).filter((l) => l.application_id === id && l.entry_kind === 'stage');
const vettingCase = async () => (await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: 'Up for it.' })).caseId;
const conductCase = async () => (await openCase(ORG, RECRUITER, { kind: 'conduct', subjectUserId: U.a, statement: 'It happened.' })).caseId;
const later = (days: number) => vi.setSystemTime(NOW + days * DAY);

describe('hr:move_case_stage at the dispatcher', () => {
    it('sits on hr:recruiter and routes to the writer', () => {
        expect(fullPermissionMap['hr:move_case_stage']).toBe('hr:recruiter');
        expect(typeof hrActions['hr:move_case_stage']).toBe('function');
    });
});

describe('the moves each kind may make', () => {
    it('vetting: one rung either way along its whole ladder; conduct: Reported and Statement taken only; nothing else', () => {
        expect(stageMovesOf('vetting', 'requested')).toEqual({ next: 'references_out', previous: null });
        expect(stageMovesOf('vetting', 'panel')).toEqual({ next: 'sign_off', previous: 'references_out' });
        expect(stageMovesOf('vetting', 'sign_off')).toEqual({ next: null, previous: 'panel' });
        expect(stageMovesOf('conduct', 'reported')).toEqual({ next: 'statement_taken', previous: null });
        expect(stageMovesOf('conduct', 'statement_taken')).toEqual({ next: null, previous: 'reported' });
        expect(stageMovesOf('conduct', 'finding')).toEqual({ next: null, previous: null });
        expect(stageMovesOf('transfer', 'requested')).toEqual({ next: null, previous: null });
        expect(stageMovesOf('ban_appeal', 'submitted')).toEqual({ next: null, previous: null });
    });
});

describe('a vetting case moves on and back', () => {
    it('on: the stage, its entry stamp and a fresh due date from the SLA; one internal attributed line; one signal', async () => {
        const id = await vettingCase();
        later(2);
        const before = capturedRealtimeSignals().length;
        const r = await moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out' });
        const at = new Date(NOW + 2 * DAY).toISOString();
        const due = new Date(NOW + 7 * DAY).toISOString();
        expect(r).toEqual({ caseId: id, stage: 'references_out', dueAt: due });
        expect(caseOf(id)).toMatchObject({ ladder_stage: 'references_out', stage_entered_at: at, stage_due_at: due, outcome: null });
        expect(stageLines(id)).toEqual([expect.objectContaining({
            action_type: 'stage_moved', internal: true, user_id: U.recruiter, message: 'Moved on to References out by m40.',
        })]);
        expect(capturedRealtimeSignals().slice(before).map((s) => [s.event, s.payload])).toEqual([['hr_update', { kind: 'case' }]]);
    });

    it('back, with a note on the line; the walk reaches Sign-off and goes no further', async () => {
        const id = await vettingCase();
        await moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out' });
        await moveCaseStage(ORG, id, RECRUITER, { from: 'references_out', to: 'requested', note: '  A referee came back late.  ' });
        expect(caseOf(id).ladder_stage).toBe('requested');
        expect(stageLines(id).map((l) => l.message)).toEqual(['Moved on to References out by m40.', 'Moved back to Requested by m40. Note: A referee came back late.']);
        for (const [from, to] of [['requested', 'references_out'], ['references_out', 'panel'], ['panel', 'sign_off']]) {
            await moveCaseStage(ORG, id, RECRUITER, { from, to });
        }
        expect(caseOf(id).ladder_stage).toBe('sign_off');
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'sign_off', to: 'requested' })).rejects.toThrow(CASE_WORDS.stageStep);
        expect(caseOf(id).ladder_stage).toBe('sign_off');
    });

    it('two rungs at once is refused, with nothing written', async () => {
        const id = await vettingCase();
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'panel' })).rejects.toThrow(CASE_WORDS.stageStep);
        expect(caseOf(id).ladder_stage).toBe('requested');
        expect(stageLines(id)).toEqual([]);
    });
});

describe('a conduct case moves between Reported and Statement taken only', () => {
    it('on and back; the finding is not a move', async () => {
        const id = await conductCase();
        await moveCaseStage(ORG, id, RECRUITER, { from: 'reported', to: 'statement_taken' });
        expect(caseOf(id).ladder_stage).toBe('statement_taken');
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'statement_taken', to: 'finding' })).rejects.toThrow(CASE_WORDS.stageStep);
        await moveCaseStage(ORG, id, RECRUITER, { from: 'statement_taken', to: 'reported' });
        expect(caseOf(id).ladder_stage).toBe('reported');
        expect(stageLines(id)).toHaveLength(2);
    });

    it('a response the subject was asked for keeps the date they were told', async () => {
        const id = await conductCase();
        const { dueAt } = await askCaseResponse(ORG, id, RECRUITER, 10);
        later(1);
        const r = await moveCaseStage(ORG, id, RECRUITER, { from: 'reported', to: 'statement_taken' });
        expect(r.dueAt).toBe(dueAt);
        expect(caseOf(id)).toMatchObject({ ladder_stage: 'statement_taken', stage_due_at: dueAt, stage_entered_at: new Date(NOW + DAY).toISOString() });
    });

    it('a case with the court is refused', async () => {
        const id = await conductCase();
        caseOf(id).ladder_stage = 'with_court';
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'with_court', to: 'reported' })).rejects.toThrow(CASE_WORDS.withCourt);
        expect(stageLines(id)).toEqual([]);
    });
});

describe('refused, with nothing written', () => {
    const untouched = (id: string, stage: string) => {
        expect(caseOf(id).ladder_stage).toBe(stage);
        expect(stageLines(id)).toEqual([]);
    };

    it('another kind of case moves by its own acts', async () => {
        const id = await vettingCase();
        Object.assign(caseOf(id), { kind: 'transfer', ladder_stage: 'requested' });
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'losing_unit' })).rejects.toThrow(CASE_WORDS.stageOwnActs);
        untouched(id, 'requested');
    });

    it('a decided case', async () => {
        const id = await vettingCase();
        Object.assign(caseOf(id), { outcome: 'refused' });
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out' })).rejects.toThrow(CASE_WORDS.decided);
        untouched(id, 'requested');
    });

    it('a case referred to command', async () => {
        const id = await conductCase();
        Object.assign(caseOf(id), { outcome: 'referred_command' });
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'reported', to: 'statement_taken' })).rejects.toThrow(CASE_WORDS.stageWithCommand);
        untouched(id, 'reported');
    });

    it('without hr:recruiter in the resolved set', async () => {
        const id = await vettingCase();
        await expect(moveCaseStage(ORG, id, { userId: U.recruiter, permissions: ['hr:view'] }, { from: 'requested', to: 'references_out' }))
            .rejects.toThrow(CASE_WORDS.noPermission);
        untouched(id, 'requested');
    });

    it('a caseworker the Restricted case is not open to in full', async () => {
        const id = await vettingCase();
        await expect(moveCaseStage(ORG, id, { userId: U.other, permissions: ['hr:recruiter'] }, { from: 'requested', to: 'references_out' }))
            .rejects.toMatchObject({ httpStatus: 403 });
        untouched(id, 'requested');
    });

    it("a caseworker on the Restricted case's list who may read it but not write it", async () => {
        const id = await vettingCase();
        h.db.tables.hr_case_access.push({ id: 1, organization_id: ORG, case_id: id, user_id: U.other, can_write: false, removed_at: null });
        const before = capturedRealtimeSignals().length;
        await expect(moveCaseStage(ORG, id, { userId: U.other, permissions: ['hr:recruiter'] }, { from: 'requested', to: 'references_out' }))
            .rejects.toMatchObject({ httpStatus: 403, clientCode: 'CASE_READ_ONLY' });
        untouched(id, 'requested');
        expect(caseOf(id).stage_entered_at).toBe(new Date(NOW).toISOString());
        expect(capturedRealtimeSignals().slice(before)).toEqual([]);
    });

    it('a stale view: the stage the caller saw is not the stage it is at', async () => {
        const id = await vettingCase();
        await moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out' });
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out' })).rejects.toThrow(CASE_WORDS.changed);
        expect(caseOf(id).ladder_stage).toBe('references_out');
        expect(stageLines(id)).toHaveLength(1);
    });

    it('the race: another move lands between the read and the write; the compare-and-set refuses it', async () => {
        const id = await vettingCase();
        h.db.beforeWrite = (call) => {
            if (call.table === 'hr_applications' && call.verb === 'update') caseOf(id).ladder_stage = 'references_out';
        };
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out' })).rejects.toThrow(CASE_WORDS.changed);
        h.db.beforeWrite = () => {};
        expect(stageLines(id)).toEqual([]);
        expect(caseOf(id).stage_entered_at).toBe(new Date(NOW).toISOString());
    });

    it('the race: a decision lands between the read and the write', async () => {
        const id = await vettingCase();
        h.db.beforeWrite = (call) => {
            if (call.table === 'hr_applications' && call.verb === 'update') caseOf(id).outcome = 'granted';
        };
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out' })).rejects.toThrow(CASE_WORDS.changed);
        h.db.beforeWrite = () => {};
        untouched(id, 'requested');
    });

    it('a note over 500 characters, or not words', async () => {
        const id = await vettingCase();
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out', note: 'x'.repeat(501) })).rejects.toThrow(CASE_WORDS.noteTooLong);
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 'references_out', note: 5 })).rejects.toThrow(CASE_WORDS.badInput);
        await expect(moveCaseStage(ORG, id, RECRUITER, { from: 'requested', to: 7 })).rejects.toThrow(CASE_WORDS.badInput);
        untouched(id, 'requested');
    });
});
