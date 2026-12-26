import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// A caseworker opens a vetting case by hand, hr:open_vetting
// =============================================================================
// The REAL writer (lib/db/vetting.ts openVetting) over the row-store fake, the notification spine captured. Pinned:
//   - ONE case: origin staff (the opener), at Requested, the org's vetting tier, the level under consideration in
//     vetting_data, nothing in `notes` (the subject's read shows it), the reason the first entry and internal; the opener owns
//     it; one id-only case signal; no notice;
//   - a decided vetting case, or an open case of another kind (a Sealed conduct case included), blocks nothing;
//   - no answer tells an opener of a case the casework gate holds from them: a recused opener is refused in the same
//     words and code whether a case about the member is open or not; an open case they read withheld blocks nothing: the
//     case opens beside it, as for a member with no case; only a case they may read is named, and the member's own ask
//     open beside a staff case is still said to be theirs.
//   - hr:decide_vetting then decides it.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
    notices: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [99], notificationIds: [1] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));

import { makeFakeDb, type Row } from './fixtures/sweepFakeDb';
import { openVetting, decideVetting, requestClearance, VETTING_WORDS } from '../lib/db/vetting';
import { readMyRequests } from '../lib/db/peopleOpsReads/myRequests';
import { readCaseAccess } from '../lib/db/caseAccess';
import { fullPermissionMap } from '../api/services';
import { hrActions } from '../api/actions/hr';
import { cache } from '../lib/cache';
import { SecurityDenial } from '../lib/errors';
import { resetClearanceFloors } from '../lib/db/clearanceLapse';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

const ORG = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const MEMBER_ROLE = 92;
const CLIENT_ROLE = 93;
const U = { recruiter: 40, a: 30, renew: 31, client: 33, gone: 34, led: 35, foreign: 50 } as const;
const rung = (id: number, org: string, level: number, name: string): Row => ({ id, organization_id: org, level, name, description: null });
const person = (id: number, org: string, roleId: number, levelId: number | null, extra: Row = {}): Row => ({
    id, organization_id: org, name: `m${id}`, display_name: null, rsi_handle: `h${id}`, role_id: roleId, deleted_at: null, departed_at: null,
    clearance_level_id: levelId, clearance_reviewed_at: null, unit_id: null, ...extra,
});
const RECRUITER = { userId: U.recruiter, permissions: ['hr:recruiter'] } as const;

beforeEach(() => {
    cache.clear();
    resetClearanceFloors();
    h.notices.length = 0;
    h.db = makeFakeDb({
        security_clearances: [rung(1, ORG, 1, 'Official'), rung(3, ORG, 3, 'Secret'), rung(5, ORG, 5, 'Top Secret'), rung(71, OTHER, 5, 'Theirs')],
        users: [
            person(U.recruiter, ORG, MEMBER_ROLE, 1), person(U.a, ORG, MEMBER_ROLE, 1),
            person(U.renew, ORG, MEMBER_ROLE, 5, { clearance_reviewed_at: '2026-11-01T00:00:00.000Z' }),
            person(U.client, ORG, CLIENT_ROLE, null), person(U.gone, ORG, MEMBER_ROLE, 1, { departed_at: '2026-11-01T00:00:00.000Z' }),
            person(U.led, ORG, MEMBER_ROLE, 1, { unit_id: 7 }), person(U.foreign, OTHER, MEMBER_ROLE, 71),
        ],
        roles: [
            { id: MEMBER_ROLE, organization_id: ORG, name: 'Member', is_system: true },
            { id: CLIENT_ROLE, organization_id: ORG, name: 'Client', is_system: true },
        ],
        units: [{ id: 7, organization_id: ORG, parent_unit_id: null, leader_id: U.recruiter, name: 'Wing' }],
        hr_applications: [], hr_application_logs: [], hr_settings: [], hr_case_access: [], hr_case_glass: [], hr_case_overrides: [],
        user_limiting_markers: [], clearance_history: [], release_notices: [],
        hr_pipeline_stages: [], hr_transfer_requests: [], hr_interviews: [], hr_job_postings: [],
    }, { defaults: { hr_applications: () => ({ id: randomUUID() }) } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

const cases = () => h.db.tables.hr_applications ?? [];
const linesOf = (caseId: unknown) => (h.db.tables.hr_application_logs ?? []).filter((l) => l.application_id === caseId);
const nowIso = new Date(NOW).toISOString();

describe('hr:open_vetting at the dispatcher', () => {
    it('sits on hr:recruiter and routes to the vetting writer', () => {
        expect(fullPermissionMap['hr:open_vetting']).toBe('hr:recruiter');
        expect(typeof hrActions['hr:open_vetting']).toBe('function');
    });
});

describe('hr:open_vetting opens ONE vetting case', () => {
    it('origin staff, at Requested, the vetting tier, the level asked; the reason internal; the opener owns it', async () => {
        const before = capturedRealtimeSignals().length;
        const { caseId } = await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: '  Up for the deep op.  ' });
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({
            id: caseId, organization_id: ORG, kind: 'vetting', ladder_stage: 'requested', outcome: null, origin: 'staff',
            origin_id: String(U.recruiter), subject_user_id: U.a, linked_user_id: U.a, sensitivity: 'restricted',
            assigned_recruiter_id: U.recruiter, claimed_at: nowIso, stage_entered_at: nowIso,
            stage_due_at: new Date(NOW + 7 * 86_400_000).toISOString(), vetting_data: { requestedClearanceId: 5 },
        });
        expect(cases()[0].notes ?? null).toBeNull();
        expect(linesOf(caseId)).toEqual([expect.objectContaining({
            entry_kind: 'note', internal: true, user_id: U.recruiter, message: 'Opened to consider L5 · Top Secret by m40. Reason: Up for the deep op.',
        })]);
        expect(h.notices).toEqual([]);
        expect(h.db.writes('users')).toHaveLength(0);
        expect(capturedRealtimeSignals().slice(before).map((s) => [s.event, s.payload])).toEqual([['hr_update', { kind: 'case' }]]);
    });

    it("opens at the org's vetting tier and SLA", async () => {
        h.db.tables.hr_settings.push({ organization_id: ORG, default_tier_vetting: 'routine', case_sla_days: 3 });
        await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 3, reason: 'Routine look.' });
        expect(cases()[0]).toMatchObject({ sensitivity: 'routine', stage_due_at: new Date(NOW + 3 * 86_400_000).toISOString() });
    });

    it('the held level again from is a renewal, and hr:decide_vetting decides it at Sign-off', async () => {
        const { caseId } = await openVetting(ORG, RECRUITER, { subjectUserId: U.renew, levelId: 5, reason: 'Annual review.' });
        expect(cases()[0]).toMatchObject({ subject_user_id: U.renew, vetting_data: { requestedClearanceId: 5 } });
        await decideVetting(ORG, RECRUITER, { caseId, decision: 'refused', reason: 'References did not check out.' });
        expect(cases()[0]).toMatchObject({ outcome: 'refused', ladder_stage: 'sign_off', stage_entered_at: nowIso });
    });
});

describe('hr:open_vetting refuses, with nothing written', () => {
    const refusedWith = async (actor: { userId: number; permissions: readonly string[] }, input: Record<string, unknown>, expected: string | typeof SecurityDenial) => {
        const run = openVetting(ORG, actor, { subjectUserId: U.a, levelId: 5, reason: 'Why.', ...input } as never);
        if (typeof expected === 'string') await expect(run).rejects.toThrow(expected);
        else await expect(run).rejects.toBeInstanceOf(expected);
        expect(cases()).toHaveLength(0);
        expect(h.db.tables.hr_application_logs).toHaveLength(0);
    };

    it('without hr:recruiter in the resolved set', () => refusedWith({ userId: U.recruiter, permissions: ['hr:view'] }, {}, VETTING_WORDS.noPermission));
    it('a member of another org', () => refusedWith(RECRUITER, { subjectUserId: U.foreign }, SecurityDenial));
    it('the opener themselves', () => refusedWith(RECRUITER, { subjectUserId: U.recruiter }, VETTING_WORDS.selfCase));
    it('a Client, by role id', () => refusedWith(RECRUITER, { subjectUserId: U.client }, VETTING_WORDS.notMember));
    it('a member who has left', () => refusedWith(RECRUITER, { subjectUserId: U.gone }, VETTING_WORDS.left));
    it("another org's level", () => refusedWith(RECRUITER, { levelId: 71 }, SecurityDenial));
    it('a level below what they hold', () => refusedWith(RECRUITER, { subjectUserId: U.renew, levelId: 3 }, VETTING_WORDS.theirLower));
    it('the level they hold, below', () => refusedWith(RECRUITER, { levelId: 1 }, VETTING_WORDS.theirHeld));
    it('no reason', () => refusedWith(RECRUITER, { reason: '   ' }, VETTING_WORDS.reasonRequired));
    it('a member id that is not an id', () => refusedWith(RECRUITER, { subjectUserId: '30' }, VETTING_WORDS.badInput));

    it('a second open vetting case about them', async () => {
        await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: 'First.' });
        await expect(openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 3, reason: 'Second.' })).rejects.toThrow(VETTING_WORDS.theirOpen);
        expect(cases()).toHaveLength(1);
    });
});

// Verify2 MEDIUM 1: the one-open check reads OPEN vetting cases only (an outcome of none, or referred to command).
describe('hr:open_vetting is blocked only by an open vetting case', () => {
    it('a refused vetting case does not block a second open', async () => {
        const { caseId } = await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: 'First.' });
        await decideVetting(ORG, RECRUITER, { caseId, decision: 'refused', reason: 'Not yet.' });
        const second = await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: 'Second.' });
        expect(second.caseId).not.toBe(caseId);
        expect(cases().map((c) => [c.kind, c.subject_user_id, c.outcome])).toEqual([['vetting', U.a, 'refused'], ['vetting', U.a, null]]);
    });

    it('an open Sealed conduct case about them neither blocks a vetting open nor changes its answer', async () => {
        const conductId = randomUUID();
        h.db.tables.hr_applications.push({
            id: conductId, organization_id: ORG, kind: 'conduct', subject_user_id: U.a, linked_user_id: null, complainant_user_id: null,
            complainant_withheld: false, outcome: null, ladder_stage: 'reported', court_from_stage: null, ban_id: null, stage_due_at: null,
            sensitivity: 'sealed', assigned_recruiter_id: null, origin: 'staff', origin_id: '41', created_at: nowIso,
        });
        expect((await readCaseAccess(ORG, conductId, RECRUITER))?.access.level).toBe('withheld');
        const beside = await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: 'Beside it.' });
        const none = await openVetting(ORG, RECRUITER, { subjectUserId: U.renew, levelId: 5, reason: 'No case.' });
        expect(Object.keys(beside)).toEqual(Object.keys(none));
        expect(cases().filter((c) => c.kind === 'vetting').map((c) => [c.subject_user_id, c.origin, c.outcome])).toEqual([[U.a, 'staff', null], [U.renew, 'staff', null]]);
        expect(cases().find((c) => c.id === conductId)).toMatchObject({ kind: 'conduct', outcome: null, sensitivity: 'sealed' });
    });

    it('an open conduct case about them that the opener may read does not block a vetting open either', async () => {
        const conductId = randomUUID();
        h.db.tables.hr_applications.push({
            id: conductId, organization_id: ORG, kind: 'conduct', subject_user_id: U.a, linked_user_id: null, complainant_user_id: null,
            complainant_withheld: false, outcome: null, ladder_stage: 'reported', court_from_stage: null, ban_id: null, stage_due_at: null,
            sensitivity: 'restricted', assigned_recruiter_id: U.recruiter, origin: 'staff', origin_id: '41', created_at: nowIso,
        });
        expect((await readCaseAccess(ORG, conductId, RECRUITER))?.access.level).toBe('full');
        await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: 'Beside it.' });
        expect(cases().filter((c) => c.kind === 'vetting').map((c) => [c.subject_user_id, c.origin, c.outcome])).toEqual([[U.a, 'staff', null]]);
    });
});

// Verify HIGH 1: the one-open check never confirms, to an opener the casework gate holds it from, that a vetting case about
// the member is open.
describe('hr:open_vetting names no case the opener may not read', () => {
    type Refusal = { message: string; clientCode?: string; httpStatus?: number };
    const tryOpen = (subjectUserId: number) => openVetting(ORG, RECRUITER, { subjectUserId, levelId: 5, reason: 'Probe.' })
        .then(() => null, (e: unknown) => e as Refusal);
    const shape = (r: Refusal | null) => r && { message: r.message, clientCode: r.clientCode, httpStatus: r.httpStatus };

    it("a recused opener (they lead the member's unit) is refused alike with and without an open case about them", async () => {
        const without = await tryOpen(U.led);
        expect(cases()).toHaveLength(0);
        await requestClearance(ORG, { userId: U.led, permissions: [] }, { levelId: 3, reason: 'I would like Secret.' });
        expect((await readCaseAccess(ORG, String(cases()[0].id), RECRUITER))?.access.level).toBe('withheld');
        const withCase = await tryOpen(U.led);
        expect(shape(without)).toEqual({ message: VETTING_WORDS.openerRecused, clientCode: 'VETTING_RECUSED', httpStatus: 403 });
        expect(shape(withCase)).toEqual(shape(without));
        expect(cases()).toHaveLength(1);
        expect(linesOf(cases()[0].id)).toHaveLength(1);
    });

    it('an open Sealed case they are not on blocks nothing: one opens beside it, as for a member with no case', async () => {
        await requestClearance(ORG, { userId: U.a, permissions: [] }, { levelId: 3, reason: 'I would like Secret.' });
        const sealedId = cases()[0].id;
        cases()[0].sensitivity = 'sealed';
        expect((await readCaseAccess(ORG, String(sealedId), RECRUITER))?.access.level).toBe('withheld');
        const withSealed = await tryOpen(U.a);
        // The same act at the same level, no case about them.
        const withNone = await tryOpen(U.renew);
        expect(withSealed).toBeNull();
        expect(shape(withSealed)).toEqual(shape(withNone));
        const aboutA = cases().filter((c) => c.subject_user_id === U.a);
        expect(aboutA.map((c) => [c.origin, c.outcome, c.sensitivity])).toEqual([['self', null, 'sealed'], ['staff', null, 'restricted']]);
        expect(linesOf(sealedId)).toHaveLength(1);
    });

    it("the member's own ask open beside a staff case is still said to be theirs, whatever order the cases read in", async () => {
        const MEMBER = { userId: U.a, permissions: [] as string[] };
        await requestClearance(ORG, MEMBER, { levelId: 3, reason: 'I would like Secret.' });
        cases()[0].sensitivity = 'sealed';
        expect(await tryOpen(U.a)).toBeNull();
        expect(cases()).toHaveLength(2);
        for (const order of ['as filed', 'reversed']) {
            if (order === 'reversed') h.db.tables.hr_applications.reverse();
            await expect(requestClearance(ORG, MEMBER, { levelId: 5, reason: 'Or Top Secret.' }), order).rejects.toThrow(VETTING_WORDS.alreadyOpen);
        }
        expect(cases()).toHaveLength(2);
    });

    it('an open case they may read (Restricted, as a row) is named', async () => {
        await requestClearance(ORG, { userId: U.a, permissions: [] }, { levelId: 3, reason: 'I would like Secret.' });
        expect((await readCaseAccess(ORG, String(cases()[0].id), RECRUITER))?.access.level).toBe('row');
        expect(shape(await tryOpen(U.a))).toEqual({ message: VETTING_WORDS.theirOpen, clientCode: 'VETTING_OPEN', httpStatus: 409 });
        expect(cases()).toHaveLength(1);
    });
});

// Vetting's opener refusal follows the org's chain-of-command recusal scope, read strictly with the units. The recruiter
// leads the wing (7); the member sits in a squad (8) under it, which U.a leads: the recruiter is in the member's chain,
// U.a is the member's direct lead.
describe('hr:open_vetting follows the org\'s recusal scope', () => {
    const setScope = (scope: string) => { h.db.tables.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope } }]; };
    const refusalOf = (actor: { userId: number; permissions: readonly string[] }) => openVetting(ORG, actor as never, { subjectUserId: U.led, levelId: 5, reason: 'Probe.' })
        .then(() => null, (e: unknown) => { const r = e as { message: string; clientCode?: string; httpStatus?: number }; return { message: r.message, clientCode: r.clientCode, httpStatus: r.httpStatus }; });
    const RECUSED = { message: VETTING_WORDS.openerRecused, clientCode: 'VETTING_RECUSED', httpStatus: 403 };
    beforeEach(() => {
        h.db.tables.units.push({ id: 8, organization_id: ORG, parent_unit_id: 7, leader_id: U.a, name: 'Squad' });
        h.db.tables.users.find((u) => u.id === U.led)!.unit_id = 8;
    });

    it('whole chain (no row, or any value but direct): the wing lead above the member is refused, nothing written', async () => {
        expect(await refusalOf(RECRUITER)).toEqual(RECUSED);
        setScope('sideways');
        expect(await refusalOf(RECRUITER)).toEqual(RECUSED);
        expect(cases()).toHaveLength(0);
    });

    it('direct lead only: the wing lead opens it; the member\'s direct lead is still refused', async () => {
        setScope('direct');
        expect(await refusalOf({ userId: U.a, permissions: ['hr:recruiter'] })).toEqual(RECUSED);
        expect(cases()).toHaveLength(0);
        expect(await refusalOf(RECRUITER)).toBeNull();
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({ kind: 'vetting', subject_user_id: U.led, assigned_recruiter_id: U.recruiter });
    });

    it('the scope unreadable: refused, nothing written (never a guessed scope)', async () => {
        setScope('direct');
        const read = h.db.client.from;
        h.db.client.from = ((table: string) => {
            if (table !== 'settings') return read(table);
            const fail = { data: null, error: { code: '57014', message: 'timeout' } };
            const chain: Record<string, unknown> = {};
            for (const k of ['select', 'eq', 'in', 'order', 'limit']) chain[k] = () => chain;
            chain.maybeSingle = async () => fail;
            chain.single = async () => fail;
            chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(fail).then(ok);
            return chain;
        }) as typeof read;
        await expect(openVetting(ORG, RECRUITER, { subjectUserId: U.led, levelId: 5, reason: 'Probe.' })).rejects.toThrow(/readRecusalScope/);
        expect(cases()).toHaveLength(0);
    });
});

// While staff hold a vetting case about a member, the member's own ask is refused in words that claim no request of theirs
// and name no case (nor does the code); their Requests list shows nothing open.
describe("the member's own ask while staff hold a vetting case about them", () => {
    const MEMBER = { userId: U.a, permissions: [] as string[] };

    it('is refused as not now, never as a request of theirs, and nothing is written', async () => {
        await openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 3, reason: 'Put up for Secret.' });
        const refusal = await requestClearance(ORG, MEMBER, { levelId: 5, reason: 'I would like Top Secret.' }).then(() => null, (e: unknown) => e as { message: string; clientCode?: string; httpStatus?: number });
        expect(refusal?.message).toBe(VETTING_WORDS.notNow);
        expect(refusal?.message).not.toBe(VETTING_WORDS.alreadyOpen);
        expect(refusal?.clientCode).toBe('VETTING_NOT_NOW');
        expect(refusal?.httpStatus).toBe(409);
        expect(cases()).toHaveLength(1);
        expect((await readMyRequests(ORG, U.a, NOW)).open).toEqual([]);
    });

    it('their own ask open is still said to be theirs', async () => {
        await requestClearance(ORG, MEMBER, { levelId: 3, reason: 'I would like Secret.' });
        await expect(requestClearance(ORG, MEMBER, { levelId: 5, reason: 'Or Top Secret.' })).rejects.toThrow(VETTING_WORDS.alreadyOpen);
        expect((await readMyRequests(ORG, U.a, NOW)).open).toHaveLength(1);
    });
});

// One open vetting case a member is a read before the write, held by no index. Two filings past the read at once both
// write; the earlier stands and the later is taken back, refused in the read's own words.
describe('two filings at once leave one open case', () => {
    const MEMBER_A = { userId: U.a, permissions: [] } as const;
    const open = () => cases().filter((c) => c.kind === 'vetting' && c.outcome === null);

    it('two asks of their own at once: one case, the other refused as already open', async () => {
        const results = await Promise.allSettled([
            requestClearance(ORG, MEMBER_A, { levelId: 3, reason: 'I would like Secret.' }),
            requestClearance(ORG, MEMBER_A, { levelId: 5, reason: 'Or Top Secret.' }),
        ]);
        expect(open()).toHaveLength(1);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toBe(VETTING_WORDS.alreadyOpen);
        expect(linesOf(open()[0].id)).toHaveLength(1);
    });

    it('two staff openings at once: one case, the other refused as already open', async () => {
        const results = await Promise.allSettled([
            openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 5, reason: 'Up for the deep op.' }),
            openVetting(ORG, RECRUITER, { subjectUserId: U.a, levelId: 3, reason: 'Or Secret.' }),
        ]);
        expect(open()).toHaveLength(1);
        expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toBe(VETTING_WORDS.theirOpen);
    });
});
