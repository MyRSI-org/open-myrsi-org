import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// Vetting decided on the case, and every clearance grant files one
// =============================================================================
// The REAL writers (lib/db/users.ts updateUserClearance / bulkUpdateUserClearances, lib/db/vetting.ts) over the row-store
// fake; the notification spine is captured. Pinned:
//   - a direct grant files ONE vetting case decided in the same act (origin staff, outcome granted, the granter as decider,
//     their reason or the record's words as the decision line) and stamps clearance_reviewed_at; a bulk grant files one per
//     member; a lowering is a grant of the lower level; the held level again with a reason is a renewal;
//   - the held level again with NO reason (a marker edit), or no level sent, files nothing and stamps nothing; a removal files
//     nothing, clears the stamp and answers the member's owed clearance work; a failed level write leaves no case behind;
//   - the granter's own clearance is refused (the system Admin included): a grant or a renewal needs a second
//     person, unless nobody else holds admin:user:manage_clearance, and a capped or failed read refuses.
//   - hr:request_clearance is ONE write: a self-filed vetting case, Restricted by default, the level asked; refused in words
//     without a reason, for a level they hold below 4, a second open request; a foreign level is a SecurityDenial;
//   - hr:decide_vetting: a grant by a holder of admin:user:manage_clearance writes the clearance and its stamp, the clamp run
//     BEFORE the decision; any other grant leaves the clearance and owes it (clearance_grant, to that permission); a refusal
//     needs its reason and writes no clearance, and answers the review when it was for the level held.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    // Who else holds admin:user:manage_clearance (the gate's answer); every other permission reads the real way.
    writers: [20, 41] as number[],
    writersSaturated: false,
    writersThrow: false,
    caseworkers: null as number[] | null,
}));

function embedAware(db: import('./fixtures/sweepFakeDb').FakeDb) {
    return {
        ...db.client,
        from: (table: string) => {
            const b = db.client.from(table) as Record<string, (...a: unknown[]) => unknown>;
            const select = b.select;
            b.select = (cols?: unknown, o?: unknown) => select(typeof cols === 'string' && cols.includes('(') ? undefined : cols, o);
            return b;
        },
    };
}
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (embedAware(h.db) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [99], notificationIds: [1] }; }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 0; }),
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => {
    const real = await orig<typeof import('../lib/db/permissionHolders')>();
    const holders = vi.fn(async (org: string, perm: string, opts?: { excludeUserIds?: readonly number[] }) => {
        if (perm !== 'admin:user:manage_clearance') return (real.usersHoldingPermission as (...a: unknown[]) => unknown)(org, perm, opts);
        if (h.writersThrow) throw new Error('holders down');
        const out = new Set(opts?.excludeUserIds ?? []);
        return { ids: h.writers.filter((id) => !out.has(id)), saturated: h.writersSaturated };
    });
    // Who does casework (hr:recruiter), when a test names them; otherwise the real read.
    const holds = vi.fn(async (org: string, userId: number, perm: string) => (perm === 'hr:recruiter' && h.caseworkers
        ? h.caseworkers.includes(userId) : (real.userHoldsPermission as (...a: unknown[]) => Promise<boolean>)(org, userId, perm)));
    return { ...real, usersHoldingPermission: holders as unknown as typeof real.usersHoldingPermission, userHoldsPermission: holds as unknown as typeof real.userHoldsPermission };
});

import { makeFakeDb, type Call, type DbError, type Row } from './fixtures/sweepFakeDb';
import { updateUserClearance, bulkUpdateUserClearances, writeVettedClearance, CLIENT_CLEARANCE_WORDS, clearanceMarkersUnsavedWords } from '../lib/db/users';
import { requestClearance, decideVetting, RECORD_GRANT_LINE, VETTING_WORDS, CLEARANCE_DECIDED_NOTICE } from '../lib/db/vetting';
import { parseAddress } from '../lib/addressable';
import { claimCase, closeCase, reassignCase } from '../lib/db/hrCases';
import { cache } from '../lib/cache';
import { CLIENT_ROLE_UNPLACED_WORDS, WroteThenFailed } from '../lib/errors';
import { CLEARANCE_GRANT_SOURCE, CLEARANCE_GRANT_WORDS, CLEARANCE_REVIEW_SOURCE } from '../lib/db/clearanceNotices';
import { resetClearanceFloors } from '../lib/db/clearanceLapse';
import { SecurityDenial } from '../lib/errors';
import { capturedCutSignals } from './helpers/commsCutCapture';
import { updateApplicationData, VETTING_DECIDED_WORDS } from '../lib/db/hr';
import { adminActions } from '../api/actions/admin';

const ORG = '00000000-0000-4000-8000-0000000000d1';
const OTHER = '00000000-0000-4000-8000-0000000000d2';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const ADMIN_ROLE = 90;
const MEMBER_ROLE = 92;
const CLIENT_ROLE = 93;
const U = { admin: 20, a: 30, b: 31, c: 32, recruiter: 40, writer: 41, lowWriter: 42, foreign: 50 } as const;
const rung = (id: number, org: string, level: number, name: string): Row => ({ id, organization_id: org, level, name, description: null });
const RUNGS = [rung(1, ORG, 1, 'Official'), rung(3, ORG, 3, 'Secret'), rung(5, ORG, 5, 'Top Secret'), rung(71, OTHER, 5, 'Theirs')];
const person = (id: number, org: string, roleId: number, levelId: number | null, reviewedAt: string | null = null): Row => ({
    id, organization_id: org, name: `m${id}`, display_name: null, rsi_handle: `h${id}`, role_id: roleId, deleted_at: null, departed_at: null,
    clearance_level_id: levelId, clearance_reviewed_at: reviewedAt,
});
const PERMS = {
    recruiter: ['hr:recruiter'],
    writer: ['hr:recruiter', 'admin:user:manage_clearance'],
} as const;

beforeEach(() => {
    resetClearanceFloors();
    h.notices.length = 0;
    h.resolves.length = 0;
    h.writers = [20, 41];
    h.writersSaturated = false;
    h.writersThrow = false;
    h.caseworkers = null;
    h.db = makeFakeDb({
        security_clearances: RUNGS,
        users: [
            person(U.admin, ORG, ADMIN_ROLE, 5), person(U.a, ORG, MEMBER_ROLE, 1), person(U.b, ORG, MEMBER_ROLE, 5, '2026-01-01T00:00:00.000Z'),
            person(U.c, ORG, MEMBER_ROLE, 3), person(U.recruiter, ORG, MEMBER_ROLE, 1), person(U.writer, ORG, ADMIN_ROLE, 5),
            person(U.lowWriter, ORG, MEMBER_ROLE, 3), person(U.foreign, OTHER, MEMBER_ROLE, 71),
        ],
        roles: [
            { id: ADMIN_ROLE, organization_id: ORG, name: 'Admin', is_system: true },
            { id: MEMBER_ROLE, organization_id: ORG, name: 'Member', is_system: true },
            { id: CLIENT_ROLE, organization_id: ORG, name: 'Client', is_system: true },
        ],
        hr_applications: [], hr_application_logs: [], hr_settings: [], hr_case_access: [], hr_case_glass: [], hr_case_overrides: [],
        user_limiting_markers: [], clearance_history: [], release_notices: [],
    }, { defaults: { hr_applications: () => ({ id: randomUUID() }) } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

const cases = () => h.db.tables.hr_applications ?? [];
const userRow = (id: number) => h.db.tables.users.find((u) => u.id === id) as Row;
const linesOf = (caseId: unknown) => (h.db.tables.hr_application_logs ?? []).filter((l) => l.application_id === caseId);
const nowIso = new Date(NOW).toISOString();

describe('the record\'s direct grant files a vetting case decided in the same act', () => {
    it('a grant: one case (origin staff, granted, the granter, their reason), the level and the stamp written', async () => {
        await updateUserClearance(U.a, U.admin, 5, [], ORG, '  Cleared for the deep op.  ');
        expect(cases()).toHaveLength(1);
        const c = cases()[0];
        expect(c).toMatchObject({
            organization_id: ORG, kind: 'vetting', outcome: 'granted', origin: 'staff', origin_id: String(U.admin), decided_by: U.admin,
            outcome_reason: 'Cleared for the deep op.', subject_user_id: U.a, linked_user_id: U.a, sensitivity: 'restricted',
            ladder_stage: 'sign_off', referral_source: 'SECURITY_VETTING',
        });
        expect(linesOf(c.id)).toHaveLength(1);
        expect(linesOf(c.id)[0]).toMatchObject({ entry_kind: 'decision', internal: true, user_id: U.admin });
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: nowIso });
        expect(h.db.tables.clearance_history).toHaveLength(1);
        // The clearance changed: the member's owed review and owed grant are answered.
        expect(h.resolves.map((r) => r.source).sort()).toEqual([CLEARANCE_GRANT_SOURCE, CLEARANCE_REVIEW_SOURCE]);
    });
    it('with no reason the decision line is the record\'s words', async () => {
        await updateUserClearance(U.a, U.admin, 3, [], ORG);
        expect(cases()[0].outcome_reason).toBe(RECORD_GRANT_LINE);
    });
    it('a lowering is a grant of the lower level: filed and stamped', async () => {
        await updateUserClearance(U.b, U.admin, 3, [], ORG);
        expect(cases()).toHaveLength(1);
        expect(cases()[0].vetting_data).toEqual({ requestedClearanceId: 3 });
        expect(userRow(U.b)).toMatchObject({ clearance_level_id: 3, clearance_reviewed_at: nowIso });
    });
    it('the held level again WITH a reason is a renewal: filed, stamped', async () => {
        await updateUserClearance(U.b, U.admin, 5, [], ORG, 'Reviewed, still needed.');
        expect(cases()).toHaveLength(1);
        expect(userRow(U.b).clearance_reviewed_at).toBe(nowIso);
    });
    it('the held level again with NO reason is a marker edit: nothing filed, nothing stamped, nothing answered', async () => {
        await updateUserClearance(U.b, U.admin, 5, [], ORG);
        expect(cases()).toHaveLength(0);
        expect(userRow(U.b).clearance_reviewed_at).toBe('2026-01-01T00:00:00.000Z');
        expect(h.resolves).toHaveLength(0);
    });
    it('no level sent (a marker edit on the record) writes no level: nothing filed, nothing stamped', async () => {
        await updateUserClearance(U.b, U.admin, undefined, [], ORG);
        expect(cases()).toHaveLength(0);
        expect(userRow(U.b)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: '2026-01-01T00:00:00.000Z' });
    });
    it('a lapsed (reads ): sent back writes nothing; the held picked again renews it (filed, stamped)', async () => {
        const later = Date.parse('2027-02-01T00:00:00.000Z'); // U.b reviewed 2026-01-01: lapsed
        vi.setSystemTime(later);
        await updateUserClearance(U.b, U.admin, 3, [], ORG);
        expect(cases()).toHaveLength(0);
        expect(userRow(U.b)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: '2026-01-01T00:00:00.000Z' });
        await updateUserClearance(U.b, U.admin, 5, [], ORG);
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({ outcome: 'granted', decided_by: U.admin, vetting_data: { requestedClearanceId: 5 } });
        expect(userRow(U.b)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: new Date(later).toISOString() });
    });
    it("the granter's own clearance is refused, the system Admin included: nothing filed or written; bulk skips them", async () => {
        await expect(updateUserClearance(U.admin, U.admin, 5, [], ORG, 'Still need it.')).rejects.toThrow(VETTING_WORDS.ownClearance);
        await expect(updateUserClearance(U.admin, U.admin, 3, [], ORG)).rejects.toThrow(VETTING_WORDS.ownClearance);
        expect(cases()).toHaveLength(0);
        expect(userRow(U.admin)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: null });
        expect(await bulkUpdateUserClearances([U.admin, U.a], U.admin, 3, [], 'replace', ORG)).toEqual({ updated: 1, total: 2 });
        expect(cases().map((c) => c.subject_user_id)).toEqual([U.a]);
        expect(userRow(U.admin).clearance_level_id).toBe(5);
    });
    it('the only clearance writer may grant or renew their own: one case, the granter as decider, the stamp written', async () => {
        h.writers = [U.admin];
        await updateUserClearance(U.admin, U.admin, 5, [], ORG, 'Still need it.');
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({ kind: 'vetting', outcome: 'granted', subject_user_id: U.admin, decided_by: U.admin });
        expect(userRow(U.admin)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: nowIso });
    });
    it('the own grant stays refused when the other writers could not be counted (a capped or a failed read)', async () => {
        h.writers = [U.admin];
        h.writersSaturated = true;
        await expect(updateUserClearance(U.admin, U.admin, 5, [], ORG, 'Still need it.')).rejects.toThrow(VETTING_WORDS.ownClearance);
        h.writersSaturated = false;
        h.writersThrow = true;
        await expect(updateUserClearance(U.admin, U.admin, 5, [], ORG, 'Still need it.')).rejects.toThrow(VETTING_WORDS.ownClearance);
        expect(cases()).toHaveLength(0);
        expect(userRow(U.admin)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: null });
    });
    // The accept's placement (markers kept) says what the writer did (12-10, fix 2): a level the member already reads at is
    // 'none', never reported as placed; a grant 'grant'; a removal 'removal'. The record's own callers ignore the answer.
    it('the writer answers what it wrote to the level: none for the level already read at (markers kept), grant, removal', async () => {
        expect(await updateUserClearance(U.b, U.admin, 5, [], ORG, '', { markers: 'keep' })).toBe('none');
        expect(cases()).toHaveLength(0);
        expect(userRow(U.b).clearance_reviewed_at).toBe('2026-01-01T00:00:00.000Z');
        expect(h.db.tables.clearance_history).toHaveLength(0);
        expect(await updateUserClearance(U.c, U.admin, 5, [], ORG, '', { markers: 'keep' })).toBe('grant');
        expect(userRow(U.c).clearance_level_id).toBe(5);
        expect(await updateUserClearance(U.a, U.admin, 3, [], ORG)).toBe('grant');
        expect(await updateUserClearance(U.c, U.admin, null, [], ORG)).toBe('removal');
        expect(await updateUserClearance(U.b, U.admin, undefined, [], ORG)).toBe('none');
    });
    it('a lapsed sent back as the it reads, markers kept, is none: nothing written', async () => {
        vi.setSystemTime(Date.parse('2027-02-01T00:00:00.000Z')); // U.b reviewed 2026-01-01: lapsed
        expect(await updateUserClearance(U.b, U.admin, 3, [], ORG, '', { markers: 'keep' })).toBe('none');
        expect(userRow(U.b)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: '2026-01-01T00:00:00.000Z' });
    });
    it('a removal files nothing, clears the stamp and answers the owed work', async () => {
        await updateUserClearance(U.b, U.admin, null, [], ORG);
        expect(cases()).toHaveLength(0);
        expect(userRow(U.b)).toMatchObject({ clearance_level_id: null, clearance_reviewed_at: null });
        expect(h.resolves.map((r) => r.source).sort()).toEqual([CLEARANCE_GRANT_SOURCE, CLEARANCE_REVIEW_SOURCE]);
    });
    it('a failed level write leaves no case behind', async () => {
        h.db.fail = (c) => (c.table === 'users' && c.verb === 'update' ? { code: 'XX000', message: 'boom' } : null);
        await expect(updateUserClearance(U.a, U.admin, 5, [], ORG, 'x')).rejects.toThrow();
        // The case is removed (its lines go with it in Postgres: hr_application_logs_case_fkey ON DELETE CASCADE).
        expect(cases()).toHaveLength(0);
        expect(h.db.writes('hr_applications').map((c) => c.verb)).toEqual(['insert', 'delete']);
    });
    it('a bulk grant files one case per member granted; another org\'s member is skipped with nothing filed', async () => {
        const r = await bulkUpdateUserClearances([U.a, U.c, U.foreign], U.admin, 5, [], 'add', ORG, 'Wing-wide.');
        expect(r).toEqual({ updated: 2, total: 3 });
        expect(cases().map((c) => c.subject_user_id).sort()).toEqual([U.a, U.c]);
        expect(cases().every((c) => c.outcome === 'granted' && c.outcome_reason === 'Wing-wide.' && c.decided_by === U.admin)).toBe(true);
        expect(userRow(U.a).clearance_reviewed_at).toBe(nowIso);
        expect(userRow(U.foreign).clearance_level_id).toBe(71);
    });
    it('a failed marker read after the level is written: the level keeps its history line, cut signal and answered work; not counted', async () => {
        // The failure used to skip the member after the level was written (no line, no cut, no answer).
        h.db.fail = (call) => (call.table === 'user_limiting_markers' && call.verb === 'select' ? { code: 'XX000', message: 'down' } : null);
        const r = await bulkUpdateUserClearances([U.a], U.admin, 5, [], 'replace', ORG, 'Wing-wide.');
        // Not counted, but written to: `changed` says so, and the console's line counts them (lib/db/auditLog.ts savedCount).
        expect(r).toEqual({ updated: 0, total: 1, changed: 1 });
        expect(userRow(U.a).clearance_level_id).toBe(5);
        expect(h.db.tables.clearance_history).toEqual([expect.objectContaining({
            user_id: U.a, old_level_id: 1, new_level_id: 5, changes_description: 'Updated Clearance Level. Markers not changed (bulk).',
        })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.a], reason: 'clearance' }]);
        expect(h.resolves.map((x) => x.source).sort()).toEqual([CLEARANCE_GRANT_SOURCE, CLEARANCE_REVIEW_SOURCE]);
    });
    it('"Updated N of M" counts only the members something happened to: the held level with no reason, Add with no marker', async () => {
        // U.c already holds level 3; U.a holds 1. The held level with no reason and Add with no marker changes nothing for U.c.
        const r = await bulkUpdateUserClearances([U.a, U.c], U.admin, 3, [], 'add', ORG);
        expect(r).toEqual({ updated: 1, total: 2 });
        expect(h.db.tables.clearance_history).toEqual([expect.objectContaining({ user_id: U.a, old_level_id: 1, new_level_id: 3, changes_description: 'Updated Clearance Level. (bulk).' })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.a], reason: 'clearance' }]);
        // The held level with a reason renews it: counted.
        expect(await bulkUpdateUserClearances([U.c], U.admin, 3, [], 'add', ORG, 'Renewed.')).toEqual({ updated: 1, total: 1 });
    });
    it('"Updated N of M" reads the markers held: Add of a marker one of two holds counts, lines and cuts only the other', async () => {
        h.db.tables.security_limiting_markers = [{ id: 7, organization_id: ORG, code: 'NOFORN', name: 'No foreign', description: null }];
        h.db.tables.user_limiting_markers = [{ user_id: U.c, marker_id: 7 }];
        const r = await bulkUpdateUserClearances([U.a, U.c], U.admin, undefined, [7], 'add', ORG);
        expect(r).toEqual({ updated: 1, total: 2 });
        expect(h.db.tables.user_limiting_markers.map((m) => [m.user_id, m.marker_id])).toEqual([[U.c, 7], [U.a, 7]]);
        expect(h.db.tables.clearance_history).toEqual([expect.objectContaining({ user_id: U.a, old_level_id: 1, new_level_id: 1, changes_description: 'Markers added: [7] (bulk).' })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.a], reason: 'clearance' }]);
    });
    it('"Updated N of M": the held level with no reason and only markers held (Add), or exactly the set held (Replace), counts nobody', async () => {
        h.db.tables.security_limiting_markers = [7, 8].map((id) => ({ id, organization_id: ORG, code: `M${id}`, name: `M${id}`, description: null }));
        h.db.tables.user_limiting_markers = [{ user_id: U.c, marker_id: 7 }, { user_id: U.c, marker_id: 8 }];
        expect(await bulkUpdateUserClearances([U.c], U.admin, 3, [7], 'add', ORG)).toEqual({ updated: 0, total: 1 });
        expect(await bulkUpdateUserClearances([U.c], U.admin, undefined, [8, 7], 'replace', ORG)).toEqual({ updated: 0, total: 1 });
        expect(h.db.tables.clearance_history).toEqual([]);
        expect(capturedCutSignals()).toEqual([]);
        expect(h.db.writes('user_limiting_markers')).toEqual([]);
        // A set that differs from the one held is a change: counted, its line, its cut.
        expect(await bulkUpdateUserClearances([U.c], U.admin, undefined, [7], 'replace', ORG)).toEqual({ updated: 1, total: 1 });
        expect(h.db.tables.user_limiting_markers).toEqual([{ user_id: U.c, marker_id: 7 }]);
        expect(h.db.tables.clearance_history).toEqual([expect.objectContaining({ user_id: U.c, changes_description: 'Markers set to: [7] (bulk).' })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.c], reason: 'clearance' }]);
    });
    it('a bulk marker change (no level) files nothing', async () => {
        await bulkUpdateUserClearances([U.a, U.c], U.admin, undefined, [], 'add', ORG);
        expect(cases()).toHaveLength(0);
    });
});

describe('hr:request_clearance', () => {
    const actor = { userId: U.a, permissions: ['user:manage:self'] };
    it('ONE write: a self-filed vetting case, Restricted by default, the level asked, their reason the first entry', async () => {
        const { caseId } = await requestClearance(ORG, actor, { levelId: 5, reason: 'I fly the courier runs.' });
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({
            id: caseId, kind: 'vetting', ladder_stage: 'requested', outcome: null, origin: 'self', origin_id: String(U.a),
            subject_user_id: U.a, sensitivity: 'restricted', vetting_data: { requestedClearanceId: 5 },
        });
        expect(linesOf(caseId)).toHaveLength(1);
        expect(linesOf(caseId)[0]).toMatchObject({ entry_kind: 'statement', statement_by_user_id: U.a, internal: false });
        expect(h.db.writes('users')).toHaveLength(0);
    });
    it('refused in words: no reason, a level held below 4, a lower level, a second open request', async () => {
        await expect(requestClearance(ORG, actor, { levelId: 5, reason: '   ' })).rejects.toThrow(VETTING_WORDS.reasonRequired);
        await expect(requestClearance(ORG, actor, { levelId: 1, reason: 'x' })).rejects.toThrow(VETTING_WORDS.held);
        await expect(requestClearance(ORG, { userId: U.c, permissions: [] }, { levelId: 1, reason: 'x' })).rejects.toThrow(VETTING_WORDS.lower);
        await requestClearance(ORG, actor, { levelId: 5, reason: 'x' });
        await expect(requestClearance(ORG, actor, { levelId: 3, reason: 'y' })).rejects.toThrow(VETTING_WORDS.alreadyOpen);
        expect(cases()).toHaveLength(1);
    });
    it('another org\'s level is a SecurityDenial, with nothing written', async () => {
        await expect(requestClearance(ORG, actor, { levelId: 71, reason: 'x' })).rejects.toBeInstanceOf(SecurityDenial);
        expect(cases()).toHaveLength(0);
    });
});

describe('hr:decide_vetting', () => {
    /** A member's open request, claimed by `owner` (a Restricted case is decided by its owner or the access list). */
    async function openRequest(memberId: number, levelId: number, owner: number): Promise<string> {
        const { caseId } = await requestClearance(ORG, { userId: memberId, permissions: [] }, { levelId, reason: 'Asked.' });
        const row = cases().find((c) => c.id === caseId) as Row;
        row.assigned_recruiter_id = owner;
        return caseId;
    }
    it('a grant by a holder of admin:user:manage_clearance writes the clearance and its stamp; nothing owed', async () => {
        const caseId = await openRequest(U.a, 5, U.writer);
        const r = await decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'granted' });
        expect(r).toEqual({ caseId, decision: 'granted', clearance: 'written' });
        expect(cases().find((c) => c.id === caseId)).toMatchObject({ outcome: 'granted', decided_by: U.writer });
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: nowIso });
        expect(h.notices.filter((n) => n.source === CLEARANCE_GRANT_SOURCE)).toHaveLength(0);
        // A decided grant files no second case.
        expect(cases()).toHaveLength(1);
    });
    it('a grant by a decider who cannot write clearances is decided, the clearance left, and the grant owed', async () => {
        const caseId = await openRequest(U.a, 5, U.recruiter);
        const r = await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted' });
        expect(r.clearance).toBe('owed');
        expect(cases().find((c) => c.id === caseId)?.outcome).toBe('granted');
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 1, clearance_reviewed_at: null });
        const owed = h.notices.filter((n) => n.source === CLEARANCE_GRANT_SOURCE);
        expect(owed).toHaveLength(1);
        expect(owed[0]).toMatchObject({
            kind: 'action', category: 'work', to: { users: [U.admin, U.writer] }, sourceId: String(U.a), push: false,
            body: CLEARANCE_GRANT_WORDS.body, signal: 'audience', signalAudience: { permission: 'admin:user:manage_clearance' },
        });
        // Generic words: no level, no reason, no name.
        expect(String(owed[0].body)).not.toMatch(/Top Secret|L5|m30/);
    });
    // No one is owed work they cannot act on. The clamp refuses a writer whose own clearance is below the level granted, so the
    // grant is owed only to the writers who could set it; none, to them all, told nobody can yet.
    it('the owed grant goes only to the writers whose own clearance reaches the level granted', async () => {
        h.writers = [U.lowWriter, U.b];
        const caseId = await openRequest(U.a, 5, U.recruiter);
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted' });
        const owed = h.notices.filter((n) => n.source === CLEARANCE_GRANT_SOURCE);
        expect(owed).toHaveLength(1);
        expect(owed[0]).toMatchObject({ to: { users: [U.b] }, body: CLEARANCE_GRANT_WORDS.body });
    });
    it('a level every writer reaches goes to them all, by name', async () => {
        h.writers = [U.lowWriter, U.b];
        const caseId = await openRequest(U.a, 3, U.recruiter);
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted' });
        expect(h.notices.filter((n) => n.source === CLEARANCE_GRANT_SOURCE)[0]).toMatchObject({ to: { users: [U.lowWriter, U.b] } });
    });
    it('no writer reaches the level: owed to them all, its body saying nobody can set it yet', async () => {
        h.writers = [U.lowWriter];
        const caseId = await openRequest(U.a, 5, U.recruiter);
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted' });
        const owed = h.notices.filter((n) => n.source === CLEARANCE_GRANT_SOURCE);
        expect(owed).toHaveLength(1);
        expect(owed[0]).toMatchObject({
            to: { permission: 'admin:user:manage_clearance' }, excludeUserIds: [U.a], body: CLEARANCE_GRANT_WORDS.nobody,
        });
        expect(String(owed[0].body)).not.toMatch(/Top Secret|L5|m30/);
    });
    it('the clamp runs BEFORE the decision: a writer granting above their own level is refused and the case stays open', async () => {
        const caseId = await openRequest(U.a, 5, U.lowWriter);
        await expect(decideVetting(ORG, { userId: U.lowWriter, permissions: [...PERMS.writer] }, { caseId, decision: 'granted' }))
            .rejects.toBeInstanceOf(SecurityDenial);
        expect(cases().find((c) => c.id === caseId)?.outcome).toBeNull();
        expect(userRow(U.a).clearance_level_id).toBe(1);
    });
    it('a refusal needs its reason, writes no clearance, and answers the review when it was for the level held', async () => {
        const caseId = await openRequest(U.b, 5, U.recruiter);
        await expect(decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'refused' }))
            .rejects.toThrow(VETTING_WORDS.reasonRequired);
        const r = await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'refused', reason: 'Not needed now.' });
        expect(r.clearance).toBeNull();
        expect(cases().find((c) => c.id === caseId)).toMatchObject({ outcome: 'refused', outcome_reason: 'Not needed now.' });
        expect(h.db.writes('users')).toHaveLength(0);
        // One close, both audiences a review may have been raised to told.
        expect(h.resolves.filter((x) => x.source === CLEARANCE_REVIEW_SOURCE && x.sourceId === String(U.b))
            .map((x) => (x.signalAudience as { permission: string }).permission)).toEqual(['hr:manager', 'admin:user:manage_clearance']);
    });
    // hr:update_application_data wrote vetting_data whole, so a caseworker could raise the level a member asked for before
    // a grant of "the level asked".
    it('hr:update_application_data keeps the level asked: one sent is dropped, and the grant writes the one asked', async () => {
        const caseId = await openRequest(U.a, 3, U.writer);
        await updateApplicationData(caseId, { requestedClearanceId: 5, checklist: { interview: true } }, ORG, {});
        expect(cases().find((c) => c.id === caseId)?.vetting_data).toEqual({ checklist: { interview: true }, requestedClearanceId: 3 });
        const r = await decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'granted' });
        expect(r.clearance).toBe('written');
        expect(userRow(U.a).clearance_level_id).toBe(3);
    });
    // The level granted is the decision's alone, and a decided case's record is kept as it was decided.
    it('hr:update_application_data never writes grantedClearanceId, and refuses a decided, withdrawn or closed case in words', async () => {
        const caseId = await openRequest(U.a, 3, U.recruiter);
        const row = cases().find((c) => c.id === caseId) as Row;
        await updateApplicationData(caseId, { grantedClearanceId: 5, checklist: { interview: true } }, ORG, {});
        expect(row.vetting_data).toEqual({ requestedClearanceId: 3, checklist: { interview: true } });
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted' });
        expect(row.vetting_data).toMatchObject({ grantedClearanceId: 3 });
        const kept = JSON.stringify(row.vetting_data);
        const writes = h.db.writes('hr_applications').length;
        for (const outcome of ['granted', 'refused', 'withdrawn', 'closed']) {
            row.outcome = outcome;
            const err = await updateApplicationData(caseId, { grantedClearanceId: 5, checklist: { interview: false } }, ORG, { checklist: { interview: true } })
                .then(() => null, (e: unknown) => e);
            expect(err).toMatchObject({ message: VETTING_DECIDED_WORDS, clientCode: 'VETTING_DECIDED', httpStatus: 409, auditEvent: 'hr.vetting.refused' });
        }
        expect(h.db.writes('hr_applications')).toHaveLength(writes);
        expect(JSON.stringify(row.vetting_data)).toBe(kept);
        // Referred to command is still open: its checks are still saved (the level granted still the decision's).
        row.outcome = 'referred_command';
        await updateApplicationData(caseId, { grantedClearanceId: 5, checklist: { interview: false } }, ORG, { checklist: { interview: true } });
        expect(row.vetting_data).toMatchObject({ checklist: { interview: false }, grantedClearanceId: 3 });
        // On hold is open too (the v15 file draws Save progress on a held application): its checks are still saved, judged
        // on the read and held by the write's own filter.
        row.outcome = 'on_hold';
        await updateApplicationData(caseId, { checklist: { interview: true } }, ORG, { checklist: { interview: false } });
        expect(row.vetting_data).toMatchObject({ checklist: { interview: true }, grantedClearanceId: 3 });
    });
    // A decision is always signed off, whatever stage was read.
    it('a decision always lands on Sign-off: a move back to Panel landing before the claim is written over', async () => {
        const caseId = await openRequest(U.b, 5, U.recruiter);
        const row = cases().find((c) => c.id === caseId) as Row;
        row.ladder_stage = 'sign_off';
        row.stage_entered_at = '2026-11-30T00:00:00.000Z';
        h.db.beforeWrite = (call) => {
            if (call.table === 'hr_applications' && call.verb === 'update' && call.patch && 'outcome' in call.patch) {
                row.ladder_stage = 'panel';
                row.stage_entered_at = '2026-12-01T11:59:00.000Z';
            }
        };
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'refused', reason: 'No.' });
        expect(row).toMatchObject({ outcome: 'refused', decided_by: U.recruiter, ladder_stage: 'sign_off', stage_entered_at: nowIso });
    });
    it('a refusal for another level than the one held leaves the review open', async () => {
        const caseId = await openRequest(U.a, 5, U.recruiter);
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'refused', reason: 'No.' });
        expect(h.resolves.filter((x) => x.source === CLEARANCE_REVIEW_SOURCE)).toHaveLength(0);
    });
    it('a decided case is not decided again; a grant naming another org\'s level is a SecurityDenial', async () => {
        const caseId = await openRequest(U.a, 5, U.writer);
        await expect(decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'granted', levelId: 71 }))
            .rejects.toBeInstanceOf(SecurityDenial);
        await decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'granted' });
        await expect(decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'refused', reason: 'x' }))
            .rejects.toThrow(VETTING_WORDS.decided);
    });
    it('the subject cannot decide their own vetting (caseAccess: the subject outranks every permission)', async () => {
        const caseId = await openRequest(U.writer, 5, U.writer);
        await expect(decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'granted' })).rejects.toThrow();
        expect(cases().find((c) => c.id === caseId)?.outcome).toBeNull();
    });
});

// A member hears the outcome of a clearance request they filed; one bell notice, generic.
describe('the member is told their own clearance request was decided', () => {
    const told = () => h.notices.filter((n) => n.type === CLEARANCE_DECIDED_NOTICE.type);
    async function openRequest(memberId: number, levelId: number, owner: number): Promise<string> {
        const { caseId } = await requestClearance(ORG, { userId: memberId, permissions: [] }, { levelId, reason: 'Asked for the courier runs.' });
        (cases().find((c) => c.id === caseId) as Row).assigned_recruiter_id = owner;
        return caseId;
    }
    it('granted or refused: one information notice to the requester, no level, reason or decider, opening Me > Requests', async () => {
        const granted = await openRequest(U.a, 5, U.writer);
        await decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId: granted, decision: 'granted' });
        expect(told()).toEqual([expect.objectContaining({
            to: { users: [U.a] }, kind: 'fyi', category: 'about_me', title: 'Your clearance request has been decided', link: '?view=me&tab=requests',
        })]);
        expect(told()[0].body).toBeUndefined();
        expect(told()[0].metadata).toBeUndefined();
        h.notices.length = 0;
        const refused = await openRequest(U.c, 5, U.recruiter);
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId: refused, decision: 'refused', reason: 'Not needed now.' });
        expect(told()).toHaveLength(1);
        expect(told()[0].to).toEqual({ users: [U.c] });
        expect(JSON.stringify(told())).not.toMatch(/Not needed|Top Secret|m40|Level/);
    });
    it('closed on the case: told once too', async () => {
        const caseId = await openRequest(U.a, 5, U.recruiter);
        await closeCase(ORG, caseId, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, 'Filed twice.');
        expect(told()).toEqual([expect.objectContaining({ to: { users: [U.a] }, kind: 'fyi' })]);
    });
    it('a grant made on the record (a staff-filed case) tells nobody this way', async () => {
        await updateUserClearance(U.a, U.admin, 5, [], ORG, 'Cleared.');
        expect(told()).toEqual([]);
    });
});

// A Client never holds clearance level 4 or above; people_ops_daily still raises one found there.
describe('a Client is never granted clearance level 4 or above', () => {
    beforeEach(() => { cache.clear(); });
    it('the record grant of + to a Client is refused in words, nothing written; a lower level passes', async () => {
        userRow(U.a).role_id = CLIENT_ROLE;
        await expect(updateUserClearance(U.a, U.admin, 5, [], ORG, 'Cleared.')).rejects.toThrow(CLIENT_CLEARANCE_WORDS);
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 1, clearance_reviewed_at: null });
        expect(cases()).toHaveLength(0);
        expect(h.db.tables.clearance_history).toHaveLength(0);
        await updateUserClearance(U.a, U.admin, 3, [], ORG);
        expect(userRow(U.a).clearance_level_id).toBe(3);
    });
    it('bulk: one Client among the targets refuses the whole + batch before any row is touched', async () => {
        userRow(U.c).role_id = CLIENT_ROLE;
        await expect(bulkUpdateUserClearances([U.a, U.c], U.admin, 5, [], 'replace', ORG, 'Cleared.')).rejects.toThrow(CLIENT_CLEARANCE_WORDS);
        expect(userRow(U.a).clearance_level_id).toBe(1);
        expect(userRow(U.c).clearance_level_id).toBe(3);
        expect(cases()).toHaveLength(0);
        await bulkUpdateUserClearances([U.a, U.c], U.admin, 3, [], 'replace', ORG);
        expect(userRow(U.a).clearance_level_id).toBe(3);
    });
    // True judges a send by every whole-batch refusal and writes nothing (the roster checks every send before its first
    // write). Through the action map, as the dispatcher calls it.
    it('check: true refuses the Client batch as the write would, and passes a clean one, writing nothing either way', async () => {
        const send = async (targetUserIds: number[], check: unknown) => adminActions['admin:bulk_update_user_clearances']({
            targetUserIds, userId: U.admin, levelId: 5, markerIds: [], markerMode: 'replace', organizationId: ORG, reason: 'Cleared.', check,
        } as never);
        const writesBefore = h.db.calls.filter((c) => c.verb !== 'select').length;
        expect(await send([U.a, U.c], true)).toEqual({ updated: 0, total: 2, checked: true });
        userRow(U.c).role_id = CLIENT_ROLE;
        await expect(send([U.a, U.c], true)).rejects.toThrow(CLIENT_CLEARANCE_WORDS);
        expect(h.db.calls.filter((c) => c.verb !== 'select').length).toBe(writesBefore);
        expect(userRow(U.a).clearance_level_id).toBe(1);
        expect(cases()).toHaveLength(0);
        await expect(send([U.a], 'yes')).rejects.toThrow('check is true or false.');
    });
    it('a vetted grant to a Client is refused by the writer too', async () => {
        userRow(U.a).role_id = CLIENT_ROLE;
        await expect(writeVettedClearance(ORG, U.a, 5, U.writer)).rejects.toThrow(CLIENT_CLEARANCE_WORDS);
        expect(userRow(U.a).clearance_level_id).toBe(1);
    });
    it('a Client role that cannot be placed refuses every + grant (fail closed); a lower level still passes', async () => {
        h.db.tables.roles = h.db.tables.roles.filter((r) => r.id !== CLIENT_ROLE);
        await expect(updateUserClearance(U.a, U.admin, 5, [], ORG, 'Cleared.')).rejects.toThrow(CLIENT_ROLE_UNPLACED_WORDS);
        expect(userRow(U.a).clearance_level_id).toBe(1);
        await updateUserClearance(U.a, U.admin, 3, [], ORG);
        expect(userRow(U.a).clearance_level_id).toBe(3);
    });
});

// A self-filed request lands unowned and Restricted, and taking a case needs full access, so nobody can take it; a manager
// gives it (hr:reassign_case at the row, the screens' Give), and its owner decides it.
describe('a self-filed request at the default tier is given by a manager, never stranded', () => {
    it('no caseworker or manager takes it; a manager gives it to a clearance writer, who decides it', async () => {
        const { caseId } = await requestClearance(ORG, { userId: U.a, permissions: [] }, { levelId: 5, reason: 'Courier runs.' });
        expect(cases().find((x) => x.id === caseId)).toMatchObject({ sensitivity: 'restricted', assigned_recruiter_id: null });
        const manager = { userId: U.recruiter, permissions: ['hr:manager', 'hr:recruiter'] };
        h.caseworkers = [U.recruiter, U.writer];
        await expect(claimCase(ORG, caseId, manager)).rejects.toMatchObject({ httpStatus: 403 });
        await expect(reassignCase(ORG, caseId, manager, U.recruiter)).rejects.toMatchObject({ httpStatus: 403 });
        await expect(decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'granted' })).rejects.toMatchObject({ httpStatus: 403 });
        expect(await reassignCase(ORG, caseId, manager, U.writer)).toEqual({ caseId });
        expect(cases().find((x) => x.id === caseId)).toMatchObject({ assigned_recruiter_id: U.writer });
        await decideVetting(ORG, { userId: U.writer, permissions: [...PERMS.writer] }, { caseId, decision: 'granted' });
        expect(userRow(U.a).clearance_level_id).toBe(5);
    });
});

describe('the clearance notice opens Me › Requests (owner, 2026-11-22)', () => {
    it("its link is the member's own Requests tab", () => {
        expect(parseAddress(CLEARANCE_DECIDED_NOTICE.link)).toMatchObject({ view: 'me', tab: 'requests' });
    });
});

// People Ops granted a clearance it could not write, and an officer then set it from the member's record: the record filed a
// second "granted" vetting case beside the decided one, so the member's history showed one decision twice. Now a level that
// answers the open owed grant is a line on that case, and the owed row is resolved by the change.
describe('the record writes an owed People Ops grant on its own case', () => {
    async function owedGrant(levelId = 5): Promise<string> {
        const { caseId } = await requestClearance(ORG, { userId: U.a, permissions: [] }, { levelId, reason: 'Asked.' });
        (cases().find((c) => c.id === caseId) as Row).assigned_recruiter_id = U.recruiter;
        expect((await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted' })).clearance).toBe('owed');
        // What notify() writes for the owed grant (mocked here): its open action row.
        h.db.tables.notifications = [{ id: 1, organization_id: ORG, source: CLEARANCE_GRANT_SOURCE, source_id: String(U.a), kind: 'action', resolved_at: null }];
        h.resolves.length = 0;
        return caseId;
    }

    it('the level the case granted: a line on that case, no second case, the level written, the owed row resolved', async () => {
        const caseId = await owedGrant();
        const before = linesOf(caseId).length;
        const from = h.db.calls.length;
        await updateUserClearance(U.a, U.writer, 5, [], ORG, 'Written as granted.');
        expect(cases()).toHaveLength(1);
        expect(linesOf(caseId)).toHaveLength(before + 1);
        // The line says the level was written, so it is written after the level is.
        const after = h.db.calls.slice(from);
        const levelAt = after.findIndex((c) => c.table === 'users' && c.verb === 'update');
        const lineAt = after.findIndex((c) => c.table === 'hr_application_logs' && c.verb === 'insert');
        expect(levelAt).toBeGreaterThanOrEqual(0);
        expect(lineAt).toBeGreaterThan(levelAt);
        const line = linesOf(caseId)[before];
        expect(line).toMatchObject({ action_type: 'vetting_clearance_written', user_id: U.writer, internal: true });
        expect(String(line.message)).toBe('L5 · Top Secret written on the member’s record by m41. Reason: Written as granted.');
        expect(cases()[0]).toMatchObject({ outcome: 'granted', decided_by: U.recruiter });
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: nowIso });
        expect(h.resolves.map((r) => r.source)).toContain(CLEARANCE_GRANT_SOURCE);
    });

    it('another level than the case granted, or no grant owed, files its own case as before', async () => {
        await owedGrant();
        await updateUserClearance(U.a, U.writer, 3, [], ORG, 'A lower one.');
        expect(cases()).toHaveLength(2);
        expect(cases()[1]).toMatchObject({ origin: 'staff', outcome: 'granted', decided_by: U.writer });
        h.db.tables.notifications = [];
        await updateUserClearance(U.c, U.writer, 5, [], ORG, 'Nothing owed.');
        expect(cases()).toHaveLength(3);
    });

    // A case decided before 16.0 carries no grantedClearanceId; it still answers the grant owed from it.
    it('a case decided before 16.0 (no grantedClearanceId) answers its owed grant: a line on it, no second case', async () => {
        const caseId = await owedGrant();
        const row = cases().find((c) => c.id === caseId) as Row;
        row.vetting_data = { requestedClearanceId: 5 };
        await updateUserClearance(U.a, U.writer, 5, [], ORG, 'Written as granted.');
        expect(cases()).toHaveLength(1);
        row.vetting_data = {};
        (h.db.tables.notifications[0] as Row).resolved_at = null;
        await updateUserClearance(U.a, U.writer, 3, [], ORG, 'Lower.');
        expect(cases()).toHaveLength(1);
        // One that asked for another level is not this grant's case.
        row.vetting_data = { requestedClearanceId: 5 };
        await updateUserClearance(U.a, U.writer, 1, [], ORG, 'Another.');
        expect(cases()).toHaveLength(2);
    });

    it('a grant no longer owed (its row resolved) is a new decision: the record files its own case', async () => {
        await owedGrant();
        (h.db.tables.notifications[0] as Row).resolved_at = nowIso;
        await updateUserClearance(U.a, U.writer, 5, [], ORG, 'Later.');
        expect(cases()).toHaveLength(2);
    });

    // 028's hr_case_log_locked, as the real database answers: a case's lines are permanent (a direct DELETE of one is P0001
    // entry_permanent while its case stands; only a cascade from the case passes).
    const linesPermanent = (c: Call): DbError | null => (c.table === 'hr_application_logs' && c.verb === 'delete' ? { code: 'P0001', message: 'entry_permanent' } : null);
    const levelFails = (c: Call): DbError | null => (c.table === 'users' && c.verb === 'update' ? { code: 'XX000', message: 'boom' } : linesPermanent(c));

    it('a failed level write leaves no line on the case, and the case stays; a retry that writes it leaves one', async () => {
        const caseId = await owedGrant();
        const before = linesOf(caseId).length;
        const lineWrites = h.db.writes('hr_application_logs').length;
        h.db.fail = levelFails;
        await expect(updateUserClearance(U.a, U.writer, 5, [], ORG, 'x')).rejects.toThrow();
        expect(cases()).toHaveLength(1);
        expect(linesOf(caseId)).toHaveLength(before);
        expect(h.db.writes('hr_application_logs')).toHaveLength(lineWrites);
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 1 });
        await expect(updateUserClearance(U.a, U.writer, 5, [], ORG, 'x')).rejects.toThrow();
        expect(linesOf(caseId)).toHaveLength(before);
        h.db.fail = linesPermanent;
        await updateUserClearance(U.a, U.writer, 5, [], ORG, 'x');
        expect(linesOf(caseId)).toHaveLength(before + 1);
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 5 });
    });

    it('bulk: a failed level write leaves no line on the case either, and the member is not counted', async () => {
        const caseId = await owedGrant();
        const before = linesOf(caseId).length;
        const lineWrites = h.db.writes('hr_application_logs').length;
        h.db.fail = levelFails;
        const out = await bulkUpdateUserClearances([U.a], U.writer, 5, [], 'replace', ORG, 'Bulk.');
        expect(out).toMatchObject({ updated: 0 });
        expect(cases()).toHaveLength(1);
        expect(linesOf(caseId)).toHaveLength(before);
        expect(h.db.writes('hr_application_logs')).toHaveLength(lineWrites);
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 1 });
    });

    it('a line that fails to write once the level is written leaves the level and resolves the owed row', async () => {
        const caseId = await owedGrant();
        const before = linesOf(caseId).length;
        h.db.fail = (c) => (c.table === 'hr_application_logs' && c.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        await updateUserClearance(U.a, U.writer, 5, [], ORG, 'x');
        expect(linesOf(caseId)).toHaveLength(before);
        expect(cases()).toHaveLength(1);
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: nowIso });
        expect(h.resolves.map((r) => r.source)).toContain(CLEARANCE_GRANT_SOURCE);
    });

    it('the grant keeps the level beside the vetting record, the form’s own fields whole; a save landing meanwhile refuses', async () => {
        const { caseId } = await requestClearance(ORG, { userId: U.a, permissions: [] }, { levelId: 5, reason: 'Asked.' });
        const row = cases().find((c) => c.id === caseId) as Row;
        row.assigned_recruiter_id = U.recruiter;
        row.vetting_data = { requestedClearanceId: 5, background: { notes: 'Checked.' } };
        row.updated_at = '2026-12-01T11:00:00.000Z';
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted', levelId: 3 });
        expect(row.vetting_data).toEqual({ requestedClearanceId: 5, background: { notes: 'Checked.' }, grantedClearanceId: 3 });
        // A form save lands between the decide's read and its claim: the claim refuses, the save kept.
        const { caseId: second } = await requestClearance(ORG, { userId: U.c, permissions: [] }, { levelId: 5, reason: 'Asked.' });
        const other = cases().find((c) => c.id === second) as Row;
        other.assigned_recruiter_id = U.recruiter;
        other.updated_at = '2026-12-01T11:00:00.000Z';
        const realFrom = h.db.client.from.bind(h.db.client);
        let reads = 0;
        h.db.client.from = ((table: string) => {
            const b = realFrom(table) as Record<string, unknown>;
            if (table === 'hr_applications') {
                const select = b.select as (...a: unknown[]) => unknown;
                b.select = (cols?: unknown, o?: unknown) => {
                    if (cols === 'vetting_data, updated_at' && ++reads === 1) queueMicrotask(() => { other.vetting_data = { requestedClearanceId: 5, saved: true }; other.updated_at = '2026-12-01T11:30:00.000Z'; });
                    return select(cols, o);
                };
            }
            return b;
        }) as typeof h.db.client.from;
        try {
            await expect(decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId: second, decision: 'granted' })).rejects.toThrow(VETTING_WORDS.changed);
        } finally { h.db.client.from = realFrom; }
        expect(other).toMatchObject({ outcome: null, vetting_data: { requestedClearanceId: 5, saved: true } });
    });

    it('a bulk write of the granted level writes the line too, never a second case', async () => {
        const caseId = await owedGrant();
        const before = linesOf(caseId).length;
        await bulkUpdateUserClearances([U.a], U.writer, 5, [], 'replace', ORG, 'Bulk.');
        expect(cases()).toHaveLength(1);
        expect(linesOf(caseId)).toHaveLength(before + 1);
    });
});

describe('A marker Replace adds before it takes off; a failed addition leaves the markers as they were', () => {
    beforeEach(() => {
        h.db.tables.security_limiting_markers = [7, 8].map((id) => ({ id, organization_id: ORG, code: `M${id}`, name: `M${id}`, description: null }));
        // U.c holds 7; a Replace with [8] puts 8 on and takes 7 off.
        h.db.tables.user_limiting_markers = [{ user_id: U.c, marker_id: 7 }];
    });
    const markersOf = (id: number) => h.db.tables.user_limiting_markers.filter((m) => m.user_id === id).map((m) => m.marker_id).sort();
    const failOn = (verb: string) => { h.db.fail = (call: Call): DbError | null => (call.table === 'user_limiting_markers' && call.verb === verb ? { code: 'XX000', message: 'down' } : null); };
    /** The removal fails; the clean-up after it (the additions taken back off) goes through. */
    const failFirstDelete = () => {
        let deletes = 0;
        h.db.fail = (call: Call): DbError | null => (call.table === 'user_limiting_markers' && call.verb === 'delete' && ++deletes === 1 ? { code: 'XX000', message: 'down' } : null);
    };
    const history = () => h.db.tables.clearance_history ?? [];
    /** What the save threw: its words, and whether it says something landed (the dispatcher then files the console's line). */
    const thrownKind = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => ({ words: (e as Error).message, landed: e instanceof WroteThenFailed }));

    it('the addition is written before the removal, on the bulk and the single path', async () => {
        expect(await bulkUpdateUserClearances([U.c], U.admin, undefined, [8], 'replace', ORG)).toEqual({ updated: 1, total: 1 });
        expect(h.db.writes('user_limiting_markers').map((w) => w.verb)).toEqual(['insert', 'delete']);
        expect(markersOf(U.c)).toEqual([8]);
        await updateUserClearance(U.c, U.admin, undefined, [7], ORG);
        expect(h.db.writes('user_limiting_markers').map((w) => w.verb)).toEqual(['insert', 'delete', 'insert', 'delete']);
        expect(markersOf(U.c)).toEqual([7]);
    });

    it('bulk: a failed addition takes nothing off: no line, no cut, not counted', async () => {
        failOn('insert');
        expect(await bulkUpdateUserClearances([U.c], U.admin, undefined, [8], 'replace', ORG)).toEqual({ updated: 0, total: 1 });
        expect(markersOf(U.c)).toEqual([7]);
        expect(h.db.writes('user_limiting_markers').filter((w) => w.verb === 'delete')).toEqual([]);
        expect(history()).toEqual([]);
        expect(capturedCutSignals()).toEqual([]);
    });

    it('bulk: a removal that fails takes the addition back off: the markers as they were, no line, no cut, not counted', async () => {
        failFirstDelete();
        expect(await bulkUpdateUserClearances([U.c], U.admin, undefined, [8], 'replace', ORG)).toEqual({ updated: 0, total: 1 });
        expect(markersOf(U.c)).toEqual([7]);
        expect(history()).toEqual([]);
        expect(capturedCutSignals()).toEqual([]);
    });

    it('bulk: a removal that fails after a level grant keeps the level (lined, cut, counted as changed), never both marker sets', async () => {
        failFirstDelete();
        expect(await bulkUpdateUserClearances([U.c], U.admin, 5, [8], 'replace', ORG, 'Deep op.')).toEqual({ updated: 0, total: 1, changed: 1 });
        expect(userRow(U.c).clearance_level_id).toBe(5);
        expect(markersOf(U.c)).toEqual([7]);
        expect(history()).toEqual([expect.objectContaining({ user_id: U.c, changes_description: 'Updated Clearance Level. Markers not changed (bulk).' })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.c], reason: 'clearance' }]);
    });

    it('bulk: only when the addition cannot be taken back off either is it a change, said in its line (ids only), cut and counted as changed', async () => {
        failOn('delete');
        expect(await bulkUpdateUserClearances([U.c], U.admin, undefined, [8], 'replace', ORG)).toEqual({ updated: 0, total: 1, changed: 1 });
        expect(markersOf(U.c)).toEqual([7, 8]);
        expect(history()).toEqual([expect.objectContaining({ user_id: U.c, admin_id: U.admin, changes_description: 'Markers added: [8], not taken off: [7] (bulk).' })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.c], reason: 'clearance' }]);
    });

    it('single: a failed addition with no level change writes nothing and says so in words', async () => {
        failOn('insert');
        expect(await thrownKind(updateUserClearance(U.c, U.admin, undefined, [8], ORG))).toEqual({ words: clearanceMarkersUnsavedWords(false), landed: false });
        expect(markersOf(U.c)).toEqual([7]);
        expect(history()).toEqual([]);
        expect(capturedCutSignals()).toEqual([]);
    });

    it('single: a failed addition after a level grant keeps the level, its line and its cut, the markers as they were, and says so', async () => {
        failOn('insert');
        expect(await thrownKind(updateUserClearance(U.c, U.admin, 5, [8], ORG, 'Deep op.'))).toEqual({ words: clearanceMarkersUnsavedWords(true), landed: true });
        expect(userRow(U.c).clearance_level_id).toBe(5);
        expect(markersOf(U.c)).toEqual([7]);
        expect(history()).toEqual([expect.objectContaining({ user_id: U.c, old_level_id: 3, new_level_id: 5, changes_description: 'Updated Clearance Level. Markers not changed' })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.c], reason: 'clearance' }]);
    });

    it('single: a removal that fails takes the addition back off: nothing written, no line, no cut, said in words', async () => {
        failFirstDelete();
        expect(await thrownKind(updateUserClearance(U.c, U.admin, undefined, [8], ORG))).toEqual({ words: clearanceMarkersUnsavedWords(false), landed: false });
        expect(markersOf(U.c)).toEqual([7]);
        expect(history()).toEqual([]);
        expect(capturedCutSignals()).toEqual([]);
    });

    it('single: only when the addition cannot be taken back off either is it lined and cut, then said in words', async () => {
        failOn('delete');
        expect(await thrownKind(updateUserClearance(U.c, U.admin, undefined, [8], ORG))).toEqual({ words: clearanceMarkersUnsavedWords(false), landed: true });
        expect(markersOf(U.c)).toEqual([7, 8]);
        expect(history()).toEqual([expect.objectContaining({ user_id: U.c, changes_description: 'Markers added: [8], not taken off: [7]' })]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [U.c], reason: 'clearance' }]);
    });

    it('the words are plain and never start with a name and a colon', () => {
        for (const saved of [true, false]) expect(clearanceMarkersUnsavedWords(saved)).not.toMatch(/^w+: /);
    });
});

// The accept's placement writes the level through the record's own writer with `markers; 'keep'` (the member's limiting
// markers stay on their record, never set at the accept). The real writer, its keep branch pinned.
describe("updateUserClearance with markers: 'keep' (the accept's placement)", () => {
    const KEEP = { markers: 'keep' } as const;

    it('a grant keeps their markers exactly, files the decided vetting case and writes the level; the history says the markers were not changed', async () => {
        h.db.tables.user_limiting_markers = [{ user_id: U.a, marker_id: 7 }, { user_id: U.a, marker_id: 8 }];
        await updateUserClearance(U.a, U.admin, 5, [], ORG, '', KEEP);
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({ kind: 'vetting', outcome: 'granted', subject_user_id: U.a, decided_by: U.admin, outcome_reason: RECORD_GRANT_LINE });
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: nowIso });
        expect(h.db.tables.user_limiting_markers.map((m) => [m.user_id, m.marker_id])).toEqual([[U.a, 7], [U.a, 8]]);
        expect(h.db.writes('user_limiting_markers')).toEqual([]);
        expect(h.db.tables.clearance_history).toHaveLength(1);
        expect(h.db.tables.clearance_history[0]).toMatchObject({ user_id: U.a, admin_id: U.admin, old_level_id: 1, new_level_id: 5, changes_description: 'Updated Clearance Level. Markers not changed' });
    });

    it('the level they already read, with keep: nothing is written at all (no case, no level, no history, no markers)', async () => {
        h.db.tables.user_limiting_markers = [{ user_id: U.c, marker_id: 7 }];
        await updateUserClearance(U.c, U.admin, 3, [], ORG, '', KEEP);
        expect(cases()).toHaveLength(0);
        expect(h.db.writes('users')).toEqual([]);
        expect(h.db.writes('user_limiting_markers')).toEqual([]);
        expect(h.db.tables.clearance_history).toHaveLength(0);
        expect(userRow(U.c)).toMatchObject({ clearance_level_id: 3, clearance_reviewed_at: null });
    });

    it('a level above the granter is still a SecurityDenial with keep, and nothing is written', async () => {
        await expect(updateUserClearance(U.a, U.lowWriter, 5, [], ORG, '', KEEP)).rejects.toBeInstanceOf(SecurityDenial);
        expect(cases()).toHaveLength(0);
        expect(h.db.writes('users')).toEqual([]);
        expect(h.db.tables.clearance_history).toHaveLength(0);
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 1 });
    });
});

// The owed grant goes to the clearance desk, but the level lives on the vetting case, which a desk holder who does no casework
// cannot read. The desk's Needs you row now carries the member and the level (readClearanceGrantFacts: its id and name, never
// the vetting's reason), and its Set writes exactly that level through updateUserClearance (admin:write_owed_clearance,
// lib/db/users.ts writeOwedClearance), markers kept.
describe("the owed grant's row: the level to set, and its Set", () => {
    const DESK = { userId: U.writer, permissions: ['admin:user:manage_clearance'] };
    async function owed(levelId = 5): Promise<string> {
        const { caseId } = await requestClearance(ORG, { userId: U.a, permissions: [] }, { levelId, reason: 'A private reason, never on the row.' });
        (cases().find((c) => c.id === caseId) as Row).assigned_recruiter_id = U.recruiter;
        await decideVetting(ORG, { userId: U.recruiter, permissions: [...PERMS.recruiter] }, { caseId, decision: 'granted' });
        h.db.tables.notifications = [{ id: 1, organization_id: ORG, source: CLEARANCE_GRANT_SOURCE, source_id: String(U.a), kind: 'action', resolved_at: null }];
        h.resolves.length = 0;
        return caseId;
    }

    it('a clearance writer reads the member and the level owed, never the reason; anyone else reads nothing', async () => {
        await owed();
        const { readClearanceGrantFacts } = await import('../lib/db/peopleOpsReads/clearanceGrant');
        const facts = await readClearanceGrantFacts(ORG, DESK, [String(U.a)]);
        expect(facts.get(String(U.a))).toEqual({ member: { userId: U.a, name: `m${U.a}` }, level: { id: 5, name: 'L5 · Top Secret' }, held: false, mayGrant: true });
        expect(JSON.stringify([...facts])).not.toContain('private reason');
        expect((await readClearanceGrantFacts(ORG, { userId: U.recruiter, permissions: ['hr:manager'] }, [String(U.a)])).size).toBe(0);
        // No grant owed: no level to say.
        h.db.tables.notifications = [];
        expect((await readClearanceGrantFacts(ORG, DESK, [String(U.a)])).get(String(U.a))?.level).toBeNull();
    });

    it('a writer whose own clearance is below the level owed reads mayGrant false (the clamp would refuse their Set); at or above, true', async () => {
        await owed();
        const { readClearanceGrantFacts } = await import('../lib/db/peopleOpsReads/clearanceGrant');
        const LOW = { userId: U.lowWriter, permissions: ['admin:user:manage_clearance'] };
        const low = (await readClearanceGrantFacts(ORG, LOW, [String(U.a)])).get(String(U.a));
        expect(low).toMatchObject({ level: { id: 5 }, mayGrant: false });
        const { writeOwedClearance } = await import('../lib/db/users');
        await expect(writeOwedClearance(ORG, U.lowWriter, U.a, 5)).rejects.toThrow('You cannot grant a clearance level above your own.');
        const FRESH = { userId: U.b, permissions: ['admin:user:manage_clearance'] };
        expect((await readClearanceGrantFacts(ORG, FRESH, [String(U.a)])).get(String(U.a))?.mayGrant).toBe(true);
        // The writer's own clearance as it reads.
        Object.assign(userRow(U.b), { clearance_reviewed_at: '2025-06-01T00:00:00.000Z' });
        expect((await readClearanceGrantFacts(ORG, FRESH, [String(U.a)])).get(String(U.a))?.mayGrant).toBe(false);
    });

    it('Set writes exactly the level owed, markers kept, on the owed case (no second case), and the owed row is resolved', async () => {
        const caseId = await owed();
        h.db.tables.user_limiting_markers = [{ user_id: U.a, marker_id: 7, organization_id: ORG }];
        const answer = await adminActions['admin:write_owed_clearance']({ targetUserId: U.a, userId: U.writer, levelId: 5, organizationId: ORG } as never);
        expect(answer).toEqual({ wrote: 'set', changed: 1 });
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: nowIso });
        expect(cases()).toHaveLength(1);
        expect(linesOf(caseId).some((l) => l.action_type === 'vetting_clearance_written')).toBe(true);
        expect(h.db.tables.user_limiting_markers).toHaveLength(1);
        expect(h.resolves.map((r) => r.source)).toContain(CLEARANCE_GRANT_SOURCE);
    });

    it('a level other than the one owed, or no grant owed, is refused in words with nothing written', async () => {
        await owed();
        const { writeOwedClearance, OWED_CLEARANCE_WORDS } = await import('../lib/db/users');
        await expect(writeOwedClearance(ORG, U.writer, U.a, 3)).rejects.toMatchObject({ message: OWED_CLEARANCE_WORDS.changed, httpStatus: 409 });
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 1 });
        h.db.tables.notifications = [];
        await expect(writeOwedClearance(ORG, U.writer, U.a, 5)).rejects.toMatchObject({ message: OWED_CLEARANCE_WORDS.notOwed, httpStatus: 404 });
        expect(userRow(U.a)).toMatchObject({ clearance_level_id: 1 });
        expect(h.resolves).toEqual([]);
    });

    it("the member record's owed grant: the writer reads the level, never the reason; nothing on their own record, without the permission, or with none owed", async () => {
        await owed();
        const { readRecordOwedClearance } = await import('../lib/db/peopleOpsReads/clearanceGrant');
        const got = await readRecordOwedClearance(ORG, DESK, U.a);
        expect(got).toEqual({ level: { id: 5, name: 'L5 · Top Secret' }, held: false, mayGrant: true });
        expect(JSON.stringify(got)).not.toContain('private reason');
        // The clamp's answer for THIS writer: below the level owed, no Set.
        expect(await readRecordOwedClearance(ORG, { userId: U.lowWriter, permissions: ['admin:user:manage_clearance'] }, U.a)).toMatchObject({ mayGrant: false });
        expect(await readRecordOwedClearance(ORG, { userId: U.a, permissions: ['admin:user:manage_clearance'] }, U.a)).toBeNull();
        expect(await readRecordOwedClearance(ORG, { userId: U.recruiter, permissions: ['hr:manager'] }, U.a)).toBeNull();
        h.db.tables.notifications = [];
        expect(await readRecordOwedClearance(ORG, DESK, U.a)).toBeNull();
    });

    it('a member who already holds the level: the row says so, and Set writes nothing and closes the grant alone', async () => {
        await owed();
        Object.assign(userRow(U.a), { clearance_level_id: 5, clearance_reviewed_at: nowIso });
        const { readClearanceGrantFacts } = await import('../lib/db/peopleOpsReads/clearanceGrant');
        expect((await readClearanceGrantFacts(ORG, DESK, [String(U.a)])).get(String(U.a))?.held).toBe(true);
        const { writeOwedClearance } = await import('../lib/db/users');
        const history = h.db.tables.clearance_history.length;
        expect(await writeOwedClearance(ORG, U.writer, U.a, 5)).toEqual({ wrote: 'held', changed: 0 });
        expect(h.db.tables.clearance_history).toHaveLength(history);
        expect(h.resolves.map((r) => r.source)).toEqual([CLEARANCE_GRANT_SOURCE]);
    });
});
