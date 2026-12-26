// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// A vacancy inherits its requirements from its position.
//
// Run against the row-store fake (tests/fixtures/consoleDb.ts), so the REAL readers and writers run:
//   - a vacancy read carries its position's bar, read LIVE (a changed bar is the vacancy's next read), and a legacy
//     vacancy naming no position carries none and keeps its own text lines;
//   - a failed read of the bars says `unavailable`, never an empty bar.
//   - a NEW vacancy must name a position (refused in words, nothing written), and an update never clears one;
//   - the score an application stores at filing is the applicant against the position's bar (met of total); a vacancy
//     with no position, or a bar with no parts, stores nothing checked;
//   - the v15 writers still save (hr:update_job with the modal payload, hr:update_job_status), and another org's vacancy
//     is a cross-org denial on both, with nothing written.
// =============================================================================

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.db.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : k === 'removeChannel' ? () => undefined : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToPermission: async () => undefined }));

import { makeConsoleDb } from './fixtures/consoleDb';
import { withInheritedRequirements, storedMatchAtApply, withViewerMatch } from '../lib/db/vacancies';
import { readMemberFacts } from '../lib/db/structureMeets';
import { createJobPosting, updateJobPosting, updateJobPostingStatus } from '../lib/db/hr';
import { SecurityDenial } from '../lib/errors';
import { BadRequest } from '../api/actions/badRequest';
import { VACANCY_NEEDS_POSITION } from '../lib/vacancies';
import { cache } from '../lib/cache';
import type { JobPosting } from '../types';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const NOW = Date.UTC(2026, 9, 15, 12, 0, 0);
const LONG_AGO = '2024-01-01T00:00:00.000Z';
const V1 = '11111111-1111-4111-8111-111111111111';

const user = (id: number, org: string, over: Row = {}): Row => ({
    id, organization_id: org, name: `user${id}`, display_name: null, role_id: 2, unit_id: null, rank_id: null,
    tenure_start_date: LONG_AGO, created_at: LONG_AGO, deleted_at: null, ...over,
});

function seed() {
    h.db = makeConsoleDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: {} }],
        roles: [{ id: 1, organization_id: ORG, name: 'Client', is_system: true }, { id: 2, organization_id: ORG, name: 'Member', is_system: true }],
        ranks: [
            { id: 21, organization_id: ORG, name: 'Captain', sort_order: 10 },
            { id: 22, organization_id: ORG, name: 'Lieutenant', sort_order: 20 },
            { id: 23, organization_id: ORG, name: 'Ensign', sort_order: 30 },
        ],
        units: [{ id: 32, organization_id: ORG, name: 'Rescue 3', parent_unit_id: null, sort_order: 10 }],
        certifications: [{ id: 41, organization_id: ORG, name: 'Medic' }, { id: 42, organization_id: ORG, name: 'Pilot' }],
        personnel_positions: [
            { id: 61, organization_id: ORG, name: 'Flight Medic', unit_id: 32, min_rank_id: 22, want: 2, advertise: 'external' },
            { id: 62, organization_id: ORG, name: 'Greeter', unit_id: null, min_rank_id: null, want: null, advertise: 'none' },
            { id: 69, organization_id: OTHER, name: 'Theirs', unit_id: null, min_rank_id: null, want: null, advertise: 'none' },
        ],
        position_requirements: [
            { id: 71, organization_id: ORG, position_id: 61, kind: 'certification', certification_id: 41, specialisation_id: null, tenure_days: null },
            { id: 72, organization_id: ORG, position_id: 61, kind: 'certification', certification_id: 42, specialisation_id: null, tenure_days: null },
        ],
        users: [
            // In the unit, senior enough, holds Medic but not Pilot: meets 3 of 4.
            user(1001, ORG, { unit_id: 32, rank_id: 21 }),
            // A Client applicant (no unit, no rank) is still measured: meets 1 of 4 (Medic).
            user(1002, ORG, { role_id: 1 }),
            user(1009, OTHER),
        ],
        user_certifications: [{ user_id: 1001, certification_id: 41 }, { user_id: 1002, certification_id: 41 }],
        user_specializations: [],
        hr_job_postings: [{ id: V1, organization_id: ORG, position_id: 61, status: 'Open', title: 'Medic wanted', requirements: ['Own a Cutlass Red'] }],
    });
}

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

beforeEach(() => {
    cache.clear();
    seed();
});

const vacancy = (over: Partial<JobPosting>): JobPosting => ({
    id: V1, title: 'Medic wanted', department: 'Medical', description: '', requirements: ['Own a Cutlass Red'],
    status: 'Open' as JobPosting['status'], createdAt: LONG_AGO, ...over,
});
const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };

describe('a vacancy inherits its position\'s requirements, read live', () => {
    it('carries the position\'s bar; its own text lines stay as they are (never checked)', async () => {
        const [v] = await withInheritedRequirements(ORG, [vacancy({ positionId: 61 })]);
        expect(v.inheritedRequirements).toEqual({
            state: 'ok',
            data: {
                unitId: 32, minRankId: 22,
                requirements: [{ kind: 'certification', certificationId: 41 }, { kind: 'certification', certificationId: 42 }],
            },
        });
        expect(v.requirements).toEqual(['Own a Cutlass Red']);
    });

    it('is the position\'s CURRENT bar: a changed requirement is the vacancy\'s next read (never a copy)', async () => {
        h.db.tables.position_requirements = h.db.tables.position_requirements.filter((r) => r.id !== 72);
        h.db.tables.personnel_positions = h.db.tables.personnel_positions.map((p) => (p.id === 61 ? { ...p, min_rank_id: 23 } : p));
        const [v] = await withInheritedRequirements(ORG, [vacancy({ positionId: 61 })]);
        expect(v.inheritedRequirements).toEqual({
            state: 'ok', data: { unitId: 32, minRankId: 23, requirements: [{ kind: 'certification', certificationId: 41 }] },
        });
    });

    it('a legacy vacancy naming no position carries no bar and keeps its text', async () => {
        const legacy = vacancy({ positionId: undefined, requirements: ['Be nice'] });
        const [v] = await withInheritedRequirements(ORG, [legacy]);
        expect(v).toEqual(legacy);
        expect('inheritedRequirements' in v).toBe(false);
        expect(h.db.reads('personnel_positions')).toEqual([]);
    });

    it('a bar that cannot be read is unavailable, never an empty bar', async () => {
        h.db.fail = (call) => (call.table === 'position_requirements' ? { code: '57014', message: 'canceling statement' } : null);
        const [v, legacy] = await withInheritedRequirements(ORG, [vacancy({ positionId: 61 }), vacancy({ id: 'x', positionId: undefined })]);
        expect(v.inheritedRequirements).toEqual({ state: 'unavailable' });
        expect(legacy.inheritedRequirements).toBeUndefined();
    });
});

describe('a new vacancy names a position', () => {
    it('create without a position is refused in words and writes nothing', async () => {
        const e = await caught(createJobPosting({ title: 'T', department: 'D', organizationId: ORG, userId: 1001 }));
        expect((e as Error).message).toBe(VACANCY_NEEDS_POSITION);
        // A refusal the sender fixes is a 400 in words (BadRequest), never a plain 500.
        expect(e).toBeInstanceOf(BadRequest);
        expect(h.db.writes('hr_job_postings')).toEqual([]);
    });

    it('an update never clears the position a vacancy names', async () => {
        const e = await caught(updateJobPosting({ id: V1, positionId: null, title: 'T' }, ORG));
        expect((e as Error).message).toBe(VACANCY_NEEDS_POSITION);
        expect(e).toBeInstanceOf(BadRequest);
        expect(h.db.writes('hr_job_postings')).toEqual([]);
        expect(h.db.rows('hr_job_postings')[0].position_id).toBe(61);
    });

    it('a field that cannot be saved (a closing date gone by, seats out of range) is a 400 in words, nothing written', async () => {
        const past = await caught(createJobPosting({ title: 'T', department: 'D', organizationId: ORG, userId: 1001, positionId: 61, closesAt: '2020-01-01T00:00:00.000Z' }));
        expect(past).toBeInstanceOf(BadRequest);
        expect((past as Error).message).toBe('The closing date has to be in the future.');
        const seats = await caught(updateJobPosting({ id: V1, title: 'T', seats: 0 }, ORG));
        expect(seats).toBeInstanceOf(BadRequest);
        expect(h.db.writes('hr_job_postings')).toEqual([]);
    });
});

describe('the score stored at apply', () => {
    it('is the applicant against the position\'s bar: met of total', async () => {
        expect(await storedMatchAtApply(ORG, 61, 1001, NOW)).toEqual({ match_met: 3, match_total: 4 });
    });

    it('measures a Client applicant too (advice only, never a refusal)', async () => {
        expect(await storedMatchAtApply(ORG, 61, 1002, NOW)).toEqual({ match_met: 1, match_total: 4 });
    });

    it('follows the live bar: a requirement dropped from the position is not counted', async () => {
        h.db.tables.position_requirements = h.db.tables.position_requirements.filter((r) => r.id !== 72);
        expect(await storedMatchAtApply(ORG, 61, 1001, NOW)).toEqual({ match_met: 3, match_total: 3 });
    });

    it('checks nothing for a vacancy with no position, a bar with no parts, or another org\'s position', async () => {
        const none = { match_met: null, match_total: null };
        expect(await storedMatchAtApply(ORG, null, 1001, NOW)).toEqual(none);
        expect(await storedMatchAtApply(ORG, 62, 1001, NOW)).toEqual(none);
        expect(await storedMatchAtApply(ORG, 69, 1001, NOW)).toEqual(none);
    });

    it('refuses an applicant who is not this org\'s', async () => {
        const e = await caught(storedMatchAtApply(ORG, 61, 1009, NOW));
        expect((e as { auditEvent?: string }).auditEvent).toBe('authz.cross_org.denied');
    });
});

// A certificate the applicant holds but past its refresh interval is a gap that reads "needs review": counted unmet in
// the stored score and in the viewer's match, carried as `stale` so the card says so; a review renews it, and an
// interval set today leaves every holder current. Advice only: nothing here refuses.
describe('a held certificate past its refresh interval', () => {
    const setInterval41 = (setAt: string) => {
        h.db.tables.certifications = h.db.tables.certifications.map((c) => (c.id === 41 ? { ...c, refresh_months: 12, refresh_set_at: setAt } : c));
        h.db.tables.user_certifications = h.db.tables.user_certifications.map((r) => ({ ...r, awarded_at: '2024-02-01T00:00:00.000Z', reviewed_at: null }));
    };

    it('counts as unmet in the score stored at apply', async () => {
        setInterval41('2024-01-01T00:00:00.000Z');
        expect(await storedMatchAtApply(ORG, 61, 1001, NOW)).toEqual({ match_met: 2, match_total: 4 });
    });

    it("the viewer's match carries it as a stale gap beside the plain one", async () => {
        setInterval41('2024-01-01T00:00:00.000Z');
        const [v] = await withViewerMatch(ORG, 1001, await withInheritedRequirements(ORG, [vacancy({ positionId: 61 })]), NOW);
        expect(v.viewerMatch).toEqual({ met: 2, of: 4, gaps: [{ kind: 'certification', certificationId: 41, stale: true }, { kind: 'certification', certificationId: 42 }] });
    });

    it('a review renews it, and an interval set today leaves the holder current', async () => {
        setInterval41('2024-01-01T00:00:00.000Z');
        h.db.tables.user_certifications = h.db.tables.user_certifications.map((r) => ({ ...r, reviewed_at: '2026-10-01T00:00:00.000Z' }));
        expect(await storedMatchAtApply(ORG, 61, 1001, NOW)).toEqual({ match_met: 3, match_total: 4 });
        setInterval41(new Date(NOW).toISOString());
        expect(await storedMatchAtApply(ORG, 61, 1001, NOW)).toEqual({ match_met: 3, match_total: 4 });
    });

    it("the org-wide checker (structureMeets: the unit page, the console's preview) reads the same stale fact", async () => {
        setInterval41('2024-01-01T00:00:00.000Z');
        const facts = await readMemberFacts(ORG, [41, 42], [], NOW);
        const m = facts.find((f) => f.userId === 1001);
        expect([...(m?.certificationIds ?? [])]).toEqual([41]);
        expect([...(m?.staleCertificationIds ?? [])]).toEqual([41]);
        setInterval41(new Date(NOW).toISOString());
        expect([...((await readMemberFacts(ORG, [41], [], NOW)).find((f) => f.userId === 1001)?.staleCertificationIds ?? [])]).toEqual([]);
    });
});

describe('the v15 vacancy writers after', () => {
    const V2 = '22222222-2222-4222-8222-222222222222';
    const VX = '99999999-9999-4999-8999-999999999999';
    beforeEach(() => {
        h.db.tables.hr_job_postings.push(
            { id: V2, organization_id: ORG, position_id: null, status: 'Open', title: 'Legacy', requirements: [] },
            { id: VX, organization_id: OTHER, position_id: 69, status: 'Open', title: 'Theirs', requirements: [] },
        );
    });
    const row = (id: string) => h.db.rows('hr_job_postings').find((r) => r.id === id);

    it('hr:update_job with the v15 modal payload saves, for a named vacancy and for a legacy one with no position', async () => {
        await updateJobPosting({ id: V1, title: 'Medic wanted!', department: 'Medical', description: 'd', requirements: ['x'], status: 'Open', userId: 1001, positionId: 62 }, ORG);
        expect(row(V1)).toMatchObject({ title: 'Medic wanted!', department: 'Medical', requirements: ['x'], position_id: 62 });
        await updateJobPosting({ id: V2, title: 'Legacy 2', department: 'General Pool', description: '', requirements: [], status: 'Open', userId: 1001 }, ORG);
        expect(row(V2)).toMatchObject({ title: 'Legacy 2', department: 'General Pool' });
        // supabase-js drops an undefined key, so an update that sends no position leaves the column as it was.
        expect(row(V2)?.position_id ?? null).toBeNull();
    });

    it('hr:update_job_status saves', async () => {
        await updateJobPostingStatus({ id: V1, status: 'Closed' }, ORG);
        expect(row(V1)).toMatchObject({ status: 'Closed', position_id: 61 });
    });

    it('another org\'s vacancy is a cross-org denial on update and on status, and nothing is written', async () => {
        for (const p of [
            updateJobPosting({ id: VX, title: 'Mine now', status: 'Open' }, ORG),
            updateJobPostingStatus({ id: VX, status: 'Closed' }, ORG),
        ]) {
            const e = await caught(p);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect((e as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        }
        expect(h.db.writes('hr_job_postings')).toEqual([]);
        expect(row(VX)).toMatchObject({ title: 'Theirs', status: 'Open', position_id: 69 });
    });

    it('another org\'s position on an update is refused and nothing is written', async () => {
        const e = await caught(updateJobPosting({ id: V1, positionId: 69, title: 'T' }, ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.writes('hr_job_postings')).toEqual([]);
        expect(row(V1)).toMatchObject({ title: 'Medic wanted', position_id: 61 });
    });
});
