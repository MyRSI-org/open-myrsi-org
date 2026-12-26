import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The author's warning before a page becomes required reading (1q, `wiki_reading_check`): "28 of 34 enrolled students
// cannot read this page". A count only, over the course's ACTIVE enrolments (enrolled or under way), each student read from
// the roster's own window (their clearance as it reads, the 12-month lapse applied there:
// tests/clearanceLapseEveryRead.test.ts), Clients (the system Client ROLE ID) and departed members out; a student reads the
// page when they hold wiki:view, clear its level and hold every caveat on it. A cut or failed window answers no number. ONE
// answer (gone) unless the caller may edit the course and read the page, and nothing is counted first.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    roster: null as unknown,
    rosterReads: 0,
    viewRoles: [] as number[],
    soloHolds: new Set<number>(),
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/users.js', () => ({
    readRosterCountWindow: async () => { h.rosterReads++; return h.roster; },
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    rolesHoldingPermission: async (_org: string, perm: string) => ({ roleIds: perm === 'wiki:view' ? h.viewRoles : [], saturated: false }),
    userHoldsPermission: async (_org: string, id: number, perm: string) => perm === 'wiki:view' && h.soloHolds.has(id),
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, ROLE, MARK, COURSE, OTHER, ALL_VIEW } from './fixtures/wikiWorldSeed';
import { readWikiReadingCheck, WIKI_READING_ACTIVE_ENROLMENTS } from '../lib/db/wikiReading';

const RUN = { a: 'e1000000-0000-4000-8000-000000000001', b: 'e1000000-0000-4000-8000-000000000002', other: 'e1000000-0000-4000-8000-000000000003' } as const;
const THEIR_COURSE = 'c0000000-0000-4000-8000-0000000000ff';
let org: string;
const row = (id: number, level: number | null, roleId: number = ROLE.member) => ({ id, role_id: roleId, clearance_level: level === null ? null : { level } });
const window = (rows: unknown[], saturated = false) => ({ failed: false, rows, meta: { cap: 10_000, returned: rows.length, saturated, oldestIncludedAt: null } });
let enrolSeq = 0;
const enrol = (student: number, session: string, status: string) => {
    enrolSeq += 1;
    return { id: `e2000000-0000-4000-8000-${String(enrolSeq).padStart(12, '0')}`, organization_id: org, session_id: session, student_id: student, status };
};

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
    h.world.tables.academy_courses.push({ id: THEIR_COURSE, organization_id: OTHER, title: 'Theirs', status: 'published' });
    h.world.tables.academy_course_instructors = [{ id: 1, course_id: COURSE.draft, user_id: U.high }, { id: 2, course_id: THEIR_COURSE, user_id: U.high }];
    h.world.tables.academy_sessions = [
        { id: RUN.a, organization_id: org, course_id: COURSE.draft, title: 'A', status: 'scheduled' },
        { id: RUN.b, organization_id: org, course_id: COURSE.draft, title: 'B', status: 'in_progress' },
        { id: RUN.other, organization_id: org, course_id: COURSE.published, title: 'Other course', status: 'scheduled' },
    ];
    // 21..24 on the course (enrolled or under way, across both runs); 25 a Client on it; 26 withdrawn, 27 completed; 28 on
    // another course; 29 departed (not in the roster window).
    h.world.tables.academy_enrollments = [
        enrol(21, RUN.a, 'enrolled'), enrol(22, RUN.a, 'in_progress'), enrol(23, RUN.b, 'enrolled'), enrol(24, RUN.b, 'enrolled'),
        enrol(25, RUN.a, 'enrolled'), enrol(26, RUN.a, 'withdrawn'), enrol(27, RUN.b, 'completed'), enrol(28, RUN.other, 'enrolled'),
        enrol(29, RUN.a, 'enrolled'), enrol(21, RUN.b, 'enrolled'),
    ];
    h.roster = window([row(21, null), row(22, 1), row(23, 3), row(24, 5), row(25, 5, ROLE.client), row(26, 0), row(27, 0), row(28, 0), row(30, 5)]);
    h.world.tables.user_limiting_markers = [{ user_id: 24, marker_id: MARK.alpha }, { user_id: 25, marker_id: MARK.alpha }];
    h.rosterReads = 0;
    h.viewRoles = [ROLE.member, ROLE.dispatcher];
    h.soloHolds = new Set();
});

const AUTHOR = (over = {}) => viewer(org, {
    id: U.high, permissions: [...ALL_VIEW, 'academy:instruct'], clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }], ...over,
});
const check = (pageId: string, who = AUTHOR(), courseId: string = COURSE.draft) => readWikiReadingCheck(org, who, { courseId, pageId });

describe('the count', () => {
    it("the course's active enrolments, every run, each student once; Clients, departed and finished out", async () => {
        expect(WIKI_READING_ACTIVE_ENROLMENTS).toEqual(['enrolled', 'in_progress']);
        expect(await check(P.open)).toEqual({ kind: 'ok', check: { enrolled: 4, cannotRead: 0 } });
    });

    it('a student below the level cannot read it, at the level read in the roster window (as it reads)', async () => {
        expect(await check(P.l3)).toEqual({ kind: 'ok', check: { enrolled: 4, cannotRead: 2 } });
        // The window reads 24 lapsed to level 1 (whatever is stored): now 3 of 4.
        h.roster = window([row(21, null), row(22, 1), row(23, 3), row(24, 1), row(25, 5, ROLE.client)]);
        expect(await check(P.l3)).toEqual({ kind: 'ok', check: { enrolled: 4, cannotRead: 3 } });
    });

    it('nor a student missing a caveat on it', async () => {
        expect(await check(P.alpha)).toEqual({ kind: 'ok', check: { enrolled: 4, cannotRead: 3 } });
    });

    it('nor a student without wiki:view (asked alone when their role does not hold it)', async () => {
        h.viewRoles = [ROLE.dispatcher];
        h.soloHolds = new Set([21, 22]);
        expect(await check(P.open)).toEqual({ kind: 'ok', check: { enrolled: 4, cannotRead: 2 } });
    });

    it('a Client on the course is never counted, whatever they could read', async () => {
        h.roster = window([row(25, 5, ROLE.client)]);
        expect(await check(P.open)).toEqual({ kind: 'ok', check: { enrolled: 0, cannotRead: 0 } });
    });

    it('a count only: never a name or a member id', async () => {
        const answer = await check(P.l3);
        expect(answer.kind === 'ok' && Object.keys(answer.check).sort()).toEqual(['cannotRead', 'enrolled']);
        expect(JSON.stringify(answer)).not.toMatch(/2[1-9]\b/);
    });
});

describe('honest results', () => {
    it('a cut roster window answers no number, never a smaller one', async () => {
        h.roster = window([row(21, 0)], true);
        expect(await check(P.open)).toEqual({ kind: 'ok', check: { enrolled: null, cannotRead: null, reason: 'cut' } });
    });

    it('a failed roster, or enrolments that could not be read, answer unavailable, never 0', async () => {
        h.roster = { failed: true };
        expect(await check(P.open)).toEqual({ kind: 'ok', check: { enrolled: null, cannotRead: null, reason: 'unavailable' } });
        h.roster = window([row(21, 0)]);
        h.world.failOn = (table) => (table === 'academy_enrollments' ? { code: 'XX000', message: 'boom' } : null);
        expect(await check(P.open)).toEqual({ kind: 'ok', check: { enrolled: null, cannotRead: null, reason: 'unavailable' } });
    });
});

describe('ONE answer unless the caller may edit the course and read the page; nothing counted first', () => {
    it('no academy:instruct, not one of its instructors, another org\'s course, a missing one: gone', async () => {
        expect(await check(P.open, AUTHOR({ permissions: [...ALL_VIEW] }))).toEqual({ kind: 'gone' });
        expect(await check(P.open, AUTHOR({ id: U.owner }))).toEqual({ kind: 'gone' });
        expect(await check(P.open, AUTHOR(), THEIR_COURSE)).toEqual({ kind: 'gone' });
        expect(await check(P.open, AUTHOR(), 'c0000000-0000-4000-8000-0000000000ee')).toEqual({ kind: 'gone' });
        expect(h.rosterReads).toBe(0);
    });

    it('a page the caller may not read, another org\'s, a missing one: the same gone', async () => {
        expect(await check(P.l3, AUTHOR({ clearanceLevel: { level: 1 } }))).toEqual({ kind: 'gone' });
        expect(await check(P.alpha, AUTHOR({ limitingMarkers: [] }))).toEqual({ kind: 'gone' });
        expect(await check(P.foreign)).toEqual({ kind: 'gone' });
        expect(await check(P.missing)).toEqual({ kind: 'gone' });
        expect(h.rosterReads).toBe(0);
    });

    it('a Learning Manager who teaches none of it may ask', async () => {
        expect((await check(P.open, AUTHOR({ id: U.owner, permissions: [...ALL_VIEW, 'academy:manage'] }))).kind).toBe('ok');
    });

    it('the Academy switched off: gone for its own author', async () => {
        h.world.tables.organizations.find((x) => x.id === org)!.features = { academy: { enabled: false } };
        expect(await check(P.open)).toEqual({ kind: 'gone' });
        expect(h.rosterReads).toBe(0);
    });
});
