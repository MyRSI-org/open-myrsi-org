import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// The request caution check's decision record, from the ONE status writer
// =============================================================================
// updateRequestStatus (lib/db/requests.ts) hands every move to lib/db/requestIntel.ts afterRequestMove, so every path
// that takes a request into Accepted or Refused (accept, admin accept, a dispatch or an added responder that is the
// acceptance, a join, update_status, refuse) files ONE weightless `decision` record when the ACTOR's own caution check
// (readRiskVerdict, mocked here: its rules are tests/requestAssessmentField.test.ts's) reads WATCH or worse, carrying the
// rail's reason or "No reason given". None of it ever refuses or alters the move: a check that did not run, Intelligence
// off, an empty reason, a record write that fails (logged). A completed close, a refusal or a rating recomputes the
// client's subject, making a request-only one on a first completed job.
//
// Behaviour-true row store (the requestTransitions family): .eq()/.is()/.in() act as a WHERE, every INSERT is kept, and
// a fault can be set on one table's INSERT.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
        insertFault: {} as Record<string, { code: string; message: string }>,
    };

    function makeBuilder(table: string) {
        const preds: Array<(r: Record<string, unknown>) => boolean> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' | null = null;
        let payload: Record<string, unknown> | Array<Record<string, unknown>> = {};
        let countMode = false;
        const matched = () => (state.rows[table] || []).filter((r) => preds.every((p) => p(r)));
        const settle = (): { data: unknown; error: unknown; count?: number } => {
            if (verb === 'insert') {
                if (state.insertFault[table]) return { data: null, error: state.insertFault[table] };
                const ids: string[] = [];
                for (const p of Array.isArray(payload) ? payload : [payload]) {
                    state.inserted.push({ table, payload: p });
                    ids.push(`ins-${state.inserted.length}`);
                    (state.rows[table] ||= []).push({ id: ids[ids.length - 1], ...p });
                }
                return { data: ids.map((id) => ({ id })), error: null };
            }
            const rows = matched();
            if (verb === 'update') for (const r of rows) Object.assign(r, payload);
            if (verb === 'delete') state.rows[table] = (state.rows[table] || []).filter((r) => !rows.includes(r));
            return countMode ? { data: null, error: null, count: rows.length } : { data: rows, error: null, count: rows.length };
        };
        const builder: Record<string, unknown> = {
            select: (_c?: unknown, o?: { head?: boolean }) => { verb = verb ?? 'select'; if (o?.head) countMode = true; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            upsert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push((r) => String(r[c]) === String(v)); return builder; },
            is: (c: string, v: unknown) => { preds.push((r) => (v === null ? r[c] == null : r[c] === v)); return builder; },
            in: (c: string, vs: unknown[]) => { preds.push((r) => vs.map(String).includes(String(r[c]))); return builder; },
            or: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => { const s = settle(); return { data: Array.isArray(s.data) ? s.data[0] ?? null : s.data, error: s.error }; },
            maybeSingle: async () => { const s = settle(); return { data: Array.isArray(s.data) ? s.data[0] ?? null : s.data, error: s.error }; },
            then: (res: (v: unknown) => unknown) => Promise.resolve(settle()).then(res),
        };
        return builder;
    }

    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: (): unknown => logger };
    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        logger,
        broadcast: vi.fn(),
        isModuleOn: vi.fn(async () => true),
        readRiskVerdict: vi.fn(),
        /** The union of the subject's row the verdict was read from (readRiskVerdictDrawn's draws). */
        draws: { value: null as null | { level: number; markers: number[] } },
        findClientSubjects: vi.fn(),
        readRequestClient: vi.fn(),
        recompute: vi.fn(async () => ({ status: 'written', rev: 1, word: 'clear', changed: false })),
        broadcastSubject: vi.fn(),
        notify: vi.fn().mockResolvedValue(undefined),
    };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: h.broadcast,
    isModuleOn: h.isModuleOn,
    getSystemRoles: async () => ({ client: { id: 1 } }),
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/db/requestCaution.js', () => ({
    readRiskVerdict: h.readRiskVerdict,
    readRiskVerdictDrawn: async (...a: unknown[]) => ({ verdict: await h.readRiskVerdict(...a), draws: h.draws.value }),
    findClientSubjects: h.findClientSubjects,
    readRequestClient: h.readRequestClient,
}));
vi.mock('../lib/db/intelStandingStore.js', () => ({ recomputeSubject: h.recompute }));
vi.mock('../lib/db/intelCommon.js', () => ({ broadcastSubject: h.broadcastSubject }));
vi.mock('../lib/db/commsVoice.js', () => ({ closeNetRoom: vi.fn(async () => undefined) }));
vi.mock('../lib/db/notifications.js', () => ({ createNotification: h.notify, notify: h.notify, resolveNotifications: vi.fn(async () => undefined) }));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

import { ServiceRequestStatus as S } from '../types';

const R = await import('../lib/db/requests');

const ORG = 'org-1';
const REQ = 'SR-RISK01';
const CLIENT = 42;
const ACTOR = 9;
const SUBJECT = { id: '5ab1ec70-0000-4000-8000-000000000001', kind: 'person' as const, handle: 'Red_Wake' };
/** The acting member as the dispatcher resolved them (payload.user). */
const OFFICER = { id: ACTOR, roleId: 3, permissions: ['intel:view', 'request:dispatch', 'request:accept', 'request:triage'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const checked = (word: string) => ({ state: 'checked', subject: SUBJECT, word, confidence: 'single_source', records: 2 });

function seed(status: S) {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: CLIENT, service_type: 'Rescue', status, queued_reason: null, accepted_at: null, triaged_at: null, lead_responder_id: null }],
        users: [{ id: ACTOR, organization_id: ORG }, { id: CLIENT, organization_id: ORG }, { id: 11, organization_id: ORG }],
        request_responders: [],
        status_history: [],
        notifications: [],
        intel_reports: [],
        intel_subjects: [],
    };
    h.state.inserted = [];
    h.state.insertFault = {};
    h.readRiskVerdict.mockReset().mockResolvedValue(checked('watch'));
    h.draws.value = { level: 0, markers: [] };
    h.readRequestClient.mockReset().mockResolvedValue({ clientId: CLIENT, handle: 'Red_Wake' });
    h.findClientSubjects.mockReset().mockResolvedValue(new Map([['Red_Wake', SUBJECT]]));
    h.isModuleOn.mockReset().mockResolvedValue(true);
    h.recompute.mockClear();
    h.broadcastSubject.mockClear();
    h.logger.error.mockClear();
    h.logger.warn.mockClear();
}

const decisions = () => h.state.inserted.filter((i) => i.table === 'intel_reports').map((i) => i.payload);
const status = () => h.state.rows.service_requests[0].status;
const caution = (riskReason?: unknown) => ({ actor: OFFICER, riskReason });

/** Every path that moves a FILED / TRIAGED request into Accepted or Refused, each handed the same caution. */
const PATHS: Array<[string, S, S, (c: ReturnType<typeof caution>) => Promise<unknown>]> = [
    ['accept', S.Submitted, S.Accepted, (c) => R.acceptRequest(REQ, ACTOR, ACTOR, ORG, c)],
    ['admin accept', S.Triaged, S.Accepted, (c) => R.adminAcceptAndAssignRequest(REQ, 11, ACTOR, '', undefined, ORG, c)],
    ['dispatch as the acceptance', S.Submitted, S.Accepted, (c) => R.dispatchMembers(REQ, [11], ACTOR, ORG, c)],
    ['an added responder as the acceptance', S.Triaged, S.Accepted, (c) => R.addResponderToRequest(REQ, 11, ACTOR, ORG, c)],
    ['a join as the acceptance', S.Submitted, S.Accepted, (c) => {
        h.state.rows.notifications.push({ id: 1, organization_id: ORG, user_id: ACTOR, kind: 'action', source: 'request', source_id: REQ, type: 'crew_ask', resolved_at: null, metadata: {} });
        return R.joinRequest(REQ, ACTOR, ORG, c);
    }],
    ['update_status to Accepted', S.Triaged, S.Accepted, (c) => R.updateRequestStatus(REQ, S.Accepted, ACTOR, undefined, undefined, undefined, ORG, undefined, c)],
    ['refuse', S.Submitted, S.Refused, (c) => R.updateRequestStatus(REQ, S.Refused, ACTOR, undefined, undefined, undefined, ORG, 'Outside our range', c)],
];

describe('every path into Accepted or Refused files the decision at WATCH or worse, and none refuses', () => {
    it.each(PATHS)('%s', async (_label, from, to, run) => {
        for (const word of ['watch', 'caution', 'hostile']) {
            seed(from);
            h.readRiskVerdict.mockResolvedValue(checked(word));
            await run(caution('  Paid up front.  '));
            expect(status()).toBe(to);
            const filed = decisions();
            expect(filed).toHaveLength(1);
            expect(filed[0]).toMatchObject({
                organization_id: ORG, subject_id: SUBJECT.id, record_kind: 'decision', weightless: true, review_state: 'accepted',
                origin: 'local', classification_level: 0, created_by_id: ACTOR, request_id: REQ,
            });
            const verb = to === S.Accepted ? 'Accepted' : 'Refused';
            expect(filed[0].summary).toBe(`${verb} at ${word[0].toUpperCase()}${word.slice(1)}: Paid up front.`);
            // The ACTOR's own check, of this request's client.
            expect(h.readRiskVerdict).toHaveBeenCalledWith(ORG, { clientId: CLIENT, handle: 'Red_Wake' }, OFFICER);
            expect(h.broadcastSubject).toHaveBeenCalledWith(ORG, SUBJECT.id);
        }
    });

    it.each(PATHS)('%s: an empty or missing reason files "No reason given" and never refuses', async (_label, from, to, run) => {
        for (const reason of [undefined, '', '   ', 42]) {
            seed(from);
            await run(caution(reason));
            expect(status()).toBe(to);
            expect(decisions().map((d) => d.summary)).toEqual(['Accepted at Watch: No reason given'.replace('Accepted', to === S.Accepted ? 'Accepted' : 'Refused')]);
        }
    });
});

// The word may be set by a classified advisory, so the record that says it is classified at everything the subject's row
// draws on (its union); a level, and caveats written sealed (above every level until they are on it).
describe('the decision record is classified at what the word draws on, never level 0 below it', () => {
    const SEALED = 2147483647;

    it('a row drawn at level 3 files the record at level 3 (a level-0 board reader never reads it)', async () => {
        seed(S.Submitted);
        h.draws.value = { level: 3, markers: [] };
        await R.acceptRequest(REQ, ACTOR, ACTOR, ORG, caution('Known risk'));
        expect(decisions()).toEqual([expect.objectContaining({ classification_level: 3, summary: 'Accepted at Watch: Known risk', record_kind: 'decision' })]);
        expect(h.state.inserted.filter((i) => i.table === 'intel_report_limiting_markers')).toEqual([]);
        expect(h.state.rows.intel_reports[0].classification_level).toBe(3);
    });

    it('a caveated row: written sealed, its caveats put on, then unsealed to the level', async () => {
        seed(S.Submitted);
        h.draws.value = { level: 2, markers: [8, 9, 8] };
        await R.acceptRequest(REQ, ACTOR, ACTOR, ORG, caution('Known risk'));
        expect(decisions()).toEqual([expect.objectContaining({ classification_level: SEALED })]);
        const [stored] = h.state.rows.intel_reports;
        expect(h.state.inserted.filter((i) => i.table === 'intel_report_limiting_markers').map((i) => i.payload))
            .toEqual([{ report_id: stored.id, marker_id: 8 }, { report_id: stored.id, marker_id: 9 }]);
        expect(stored.classification_level).toBe(2);
        expect(status()).toBe(S.Accepted);
    });

    it('caveats that cannot be put on remove the sealed record (never half-written); the move stands, logged', async () => {
        seed(S.Submitted);
        h.draws.value = { level: 0, markers: [8] };
        h.state.insertFault.intel_report_limiting_markers = { code: '23503', message: 'fk' };
        await R.acceptRequest(REQ, ACTOR, ACTOR, ORG, caution('Known risk'));
        expect(h.state.rows.intel_reports).toEqual([]);
        expect(status()).toBe(S.Accepted);
        expect(h.logger.error).toHaveBeenCalled();
        expect(h.broadcastSubject).not.toHaveBeenCalled();
    });
});

describe('what files nothing, and still moves the request', () => {
    it.each(PATHS)('%s: below WATCH, a check that did not run, no verdict at all, Intelligence off, or no actor', async (_label, from, to, run) => {
        const cases: Array<[string, () => void, ReturnType<typeof caution> | { actor?: undefined; riskReason?: unknown }]> = [
            ['unknown', () => h.readRiskVerdict.mockResolvedValue(checked('unknown')), caution('x')],
            ['clear', () => h.readRiskVerdict.mockResolvedValue(checked('clear')), caution('x')],
            ['not checked', () => h.readRiskVerdict.mockResolvedValue({ state: 'not_checked' }), caution('x')],
            ['no verdict', () => h.readRiskVerdict.mockResolvedValue(undefined), caution('x')],
            ['switch off', () => h.isModuleOn.mockResolvedValue(false), caution('x')],
            ['no actor', () => undefined, { riskReason: 'x' }],
        ];
        for (const [name, arrange, c] of cases) {
            seed(from);
            arrange();
            await run(c as ReturnType<typeof caution>);
            expect(status(), name).toBe(to);
            expect(decisions(), name).toEqual([]);
            if (name === 'switch off') expect(h.readRiskVerdict).not.toHaveBeenCalled();
        }
    });

    it('an actor without intel:view was never warned: no check is read and nothing is filed', async () => {
        seed(S.Submitted);
        await R.acceptRequest(REQ, ACTOR, ACTOR, ORG, { actor: { ...OFFICER, permissions: ['request:accept'] }, riskReason: 'x' });
        expect(status()).toBe(S.Accepted);
        expect(h.readRiskVerdict).not.toHaveBeenCalled();
        expect(decisions()).toEqual([]);
    });

    it.each(PATHS)('%s: a record write that fails is logged and the move stands', async (_label, from, to, run) => {
        seed(from);
        h.state.insertFault.intel_reports = { code: '57014', message: 'canceling statement due to statement timeout' };
        await run(caution('x'));
        expect(status()).toBe(to);
        expect(decisions()).toEqual([]);
        expect(h.logger.error).toHaveBeenCalledWith('the decision record was not filed; the request moved', expect.objectContaining({ organizationId: ORG, requestId: REQ }));
    });

    it('a check that throws is logged and the move stands', async () => {
        seed(S.Submitted);
        h.readRiskVerdict.mockRejectedValue(new Error('intel is down'));
        await R.acceptRequest(REQ, ACTOR, ACTOR, ORG, caution('x'));
        expect(status()).toBe(S.Accepted);
        expect(h.logger.error).toHaveBeenCalled();
    });

    it('a move into anything else files no decision (triage, launch, a completion, a stand-down that is not a refusal)', async () => {
        for (const [from, to, reason] of [[S.Submitted, S.Triaged, undefined], [S.Accepted, S.InProgress, undefined], [S.InProgress, S.Success, undefined], [S.Accepted, S.Cancelled, 'Weather']] as const) {
            seed(from);
            await R.updateRequestStatus(REQ, to, ACTOR, undefined, undefined, undefined, ORG, reason, caution('x'));
            expect(status()).toBe(to);
            expect(decisions()).toEqual([]);
        }
    });

    it('the reason is cut to its bound, never refused', async () => {
        seed(S.Submitted);
        await R.acceptRequest(REQ, ACTOR, ACTOR, ORG, caution('y'.repeat(900)));
        expect(String(decisions()[0].summary)).toBe(`Accepted at Watch: ${'y'.repeat(500)}`);
    });
});

describe('the positive half: a completed close, a refusal or a rating recomputes the client\'s subject (no notice)', () => {
    it('a completed close recomputes the existing subject; a refusal does too', async () => {
        for (const [from, to, reason] of [[S.InProgress, S.Success, undefined], [S.InProgress, S.Failed, undefined], [S.Submitted, S.Refused, 'No']] as const) {
            seed(from);
            await R.updateRequestStatus(REQ, to, ACTOR, undefined, undefined, undefined, ORG, reason);
            expect(h.recompute).toHaveBeenCalledWith(ORG, SUBJECT.id, { cause: 'commercial' });
            expect(h.state.inserted.filter((i) => i.table === 'intel_subjects')).toEqual([]);
        }
    });

    it('the client\'s subject is made request-only on their first completed job, never on a refusal', async () => {
        seed(S.InProgress);
        h.findClientSubjects.mockResolvedValueOnce(new Map([['Red_Wake', null]])).mockResolvedValueOnce(new Map([['Red_Wake', SUBJECT]]));
        await R.updateRequestStatus(REQ, S.Success, ACTOR, undefined, undefined, undefined, ORG);
        expect(h.state.inserted.filter((i) => i.table === 'intel_subjects').map((i) => i.payload))
            .toEqual([{ organization_id: ORG, kind: 'person', handle: 'Red_Wake', request_only: true }]);
        expect(h.recompute).toHaveBeenCalledWith(ORG, SUBJECT.id, { cause: 'commercial' });

        seed(S.Submitted);
        h.findClientSubjects.mockResolvedValue(new Map([['Red_Wake', null]]));
        await R.updateRequestStatus(REQ, S.Refused, ACTOR, undefined, undefined, undefined, ORG, 'No');
        expect(h.state.inserted.filter((i) => i.table === 'intel_subjects')).toEqual([]);
        expect(h.recompute).not.toHaveBeenCalled();
    });

    it('a rating recomputes; Intelligence off recomputes nothing; a failed recompute never fails the move', async () => {
        seed(S.Success);
        h.state.rows.service_requests[0].rated = false;
        await R.rateRequest(REQ, 5, 'Great', CLIENT, ORG);
        expect(h.recompute).toHaveBeenCalledTimes(1);

        seed(S.InProgress);
        h.isModuleOn.mockResolvedValue(false);
        await R.updateRequestStatus(REQ, S.Success, ACTOR, undefined, undefined, undefined, ORG);
        expect(h.recompute).not.toHaveBeenCalled();

        seed(S.InProgress);
        h.recompute.mockRejectedValueOnce(new Error('cas exhausted'));
        await R.updateRequestStatus(REQ, S.Success, ACTOR, undefined, undefined, undefined, ORG);
        expect(status()).toBe(S.Success);
    });
});
