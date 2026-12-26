// people_openings at the reader. The audience is the handler's (tests/peopleOpsReadsDispatch pins who gets which);
// here, what each audience reads: a member internal and external openings (nominations included), a Client the
// external ones taking applications through an allowlist, anyone else nothing. The row store does not model the SQL
// filter on the embedded position, so these rows also prove the reader's second check holds on its own (a row it drops
// takes the page's meta with it).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type GovDb } from './fixtures/govClockDb';

const w = vi.hoisted(() => ({ db: null as unknown as GovDb }));
vi.mock('../lib/db/common', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    supabase: { from: (t: string) => w.db.client.from(t) },
}));

const { readPeopleOpenings } = await import('../lib/db/peopleOpsReads/openings');

const ORG = 'org-1';
const NOW = Date.parse('2026-10-16T12:00:00Z');
const posting = (id: string, positionId: number | null, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, title: `Role ${id}`, department: 'Ops', description: 'Fly with us', requirements: ['Rank 3'],
    status: 'Open', created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z', position_id: positionId,
    mode: 'open', seats: 2, closes_at: null, commitment: 'Weekends', reader_label: 'Pilot', ...over,
});

beforeEach(() => {
    w.db = makeGovDb({
        personnel_positions: [
            { id: 1, organization_id: ORG, name: 'Internal', advertise: 'internal' },
            { id: 2, organization_id: ORG, name: 'External', advertise: 'external' },
            { id: 3, organization_id: ORG, name: 'Both', advertise: 'both' },
            { id: 4, organization_id: ORG, name: 'Quiet', advertise: 'none' },
        ],
        hr_job_postings: [
            posting('v1', 1), posting('v2', 2), posting('v3', 3, { mode: 'nomination' }), posting('v4', 4),
            posting('v5', 2, { closes_at: '2026-10-01T00:00:00Z' }), posting('v6', null), posting('v7', 2, { status: 'Closed' }),
            { ...posting('v8', 2), organization_id: 'org-2' },
        ],
    });
});

describe('each audience reads its openings', () => {
    it('a member: internal and external, nominations included; never one advertised nowhere, closed or another org\'s', async () => {
        const o = await readPeopleOpenings(ORG, 'member', NOW);
        expect(o.audience).toBe('member');
        expect(o.rows.map((r) => r.id).sort()).toEqual(['v1', 'v2', 'v3', 'v6']);
    });

    // v15's Gazette listed an open vacancy naming no position and hr:apply still takes it (028 keeps them).
    it('a legacy vacancy naming no position is a member\'s to read while it is open, never a Client\'s', async () => {
        w.db.tables.hr_job_postings = [
            posting('legacy', null), posting('legacy-past', null, { closes_at: '2026-10-01T00:00:00Z' }),
            posting('legacy-closed', null, { status: 'Closed' }), { ...posting('legacy-other', null), organization_id: 'org-2' },
        ];
        const member = await readPeopleOpenings(ORG, 'member', NOW);
        expect(member.rows.map((r) => r.id)).toEqual(['legacy']);
        expect(member.rows[0]).toMatchObject({ requirements: ['Rank 3'] });
        expect(member.meta).toMatchObject({ returned: 1, saturated: false });
        expect((await readPeopleOpenings(ORG, 'client', NOW)).rows).toEqual([]);
    });

    it('a member\'s two reads merge newest first under one cap, and a cut is a saturated page', async () => {
        w.db.tables.hr_job_postings = [
            ...Array.from({ length: 100 }, (_, i) => posting(`p${String(i).padStart(3, '0')}`, 1)),
            posting('legacy', null, { created_at: '2026-10-10T00:00:00Z' }),
        ];
        const o = await readPeopleOpenings(ORG, 'member', NOW);
        expect(o.rows).toHaveLength(100);
        expect(o.rows[0].id).toBe('legacy');
        expect(o.meta).toMatchObject({ returned: 100, saturated: true });
    });

    it('a Client: the external openings taking applications, and only the allowlisted facts', async () => {
        const o = await readPeopleOpenings(ORG, 'client', NOW);
        expect(o.rows.map((r) => r.id)).toEqual(['v2']);
        expect(Object.keys(o.rows[0]).sort()).toEqual(['closesAt', 'commitment', 'department', 'description', 'id', 'readerLabel', 'title']);
        expect(JSON.stringify(o)).not.toContain('Rank 3');
    });

    it('anyone else: nothing, and nothing is read', async () => {
        expect(await readPeopleOpenings(ORG, 'none', NOW)).toEqual({ audience: 'none', rows: [], meta: null });
        expect(w.db.calls).toHaveLength(0);
    });

    it('a row the second check drops takes the meta with it', async () => {
        const o = await readPeopleOpenings(ORG, 'client', NOW);
        expect(o.meta).toBeNull();
        w.db.tables.hr_job_postings = [posting('v2', 2)];
        expect((await readPeopleOpenings(ORG, 'client', NOW)).meta).toMatchObject({ returned: 1, saturated: false });
    });

    it('a failed read throws, never an empty list', async () => {
        w.db.fail = () => ({ code: 'XX000', message: 'down' });
        await expect(readPeopleOpenings(ORG, 'member', NOW)).rejects.toThrow();
    });
});

// A member's read carries them measured against each bar, by the check the stored score uses at apply.
const { withViewerMatch } = await import('../lib/db/vacancies');
describe('a member reads themselves against each bar', () => {
    const v = (id: string, bar?: unknown) => ({
        id, title: id, department: '', description: '', requirements: [], status: 'Open', createdAt: '',
        ...(bar ? { inheritedRequirements: bar } : {}),
    }) as unknown as import('../types').JobPosting;
    beforeEach(() => {
        w.db = makeGovDb({
            users: [
                { id: 6, organization_id: ORG, unit_id: 3, rank_id: null, tenure_start_date: '2025-09-01T00:00:00Z', created_at: '2025-09-01T00:00:00Z', deleted_at: null },
                { id: 9, organization_id: 'org-2', unit_id: 3, rank_id: null, tenure_start_date: null, created_at: '2025-09-01T00:00:00Z', deleted_at: null },
            ],
            user_certifications: [{ user_id: 6, certification_id: 11 }],
            user_specializations: [],
        });
    });

    it('met of the parts with the gaps by kind; no bar, an unreadable one or an empty one carries no match (never "0 of 0")', async () => {
        const out = await withViewerMatch(ORG, 6, [
            v('a', { state: 'ok', data: { unitId: 3, minRankId: null, requirements: [{ kind: 'certification', certificationId: 11 }, { kind: 'certification', certificationId: 12 }, { kind: 'tenure_days', days: 365 }] } }),
            v('b'), v('c', { state: 'unavailable' }), v('d', { state: 'ok', data: { unitId: null, minRankId: null, requirements: [] } }),
        ], NOW);
        expect(out[0].viewerMatch).toEqual({ met: 3, of: 4, gaps: [{ kind: 'certification', certificationId: 12 }] });
        expect(out.slice(1).map((o) => o.viewerMatch)).toEqual([undefined, undefined, undefined]);
    });

    it('the viewer is read in this org only: another org\'s member is refused, never scored', async () => {
        await expect(withViewerMatch(ORG, 9, [v('a', { state: 'ok', data: { unitId: 3, minRankId: null, requirements: [] } })], NOW)).rejects.toThrow();
    });
});
