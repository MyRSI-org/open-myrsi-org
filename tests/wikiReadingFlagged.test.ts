import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';

// =============================================================================
// The flagged page's word to course authors (1q, the staleness chain: a reader taps, the link table knows, the right person
// hears). An out-of-date mark that wins the page's claim runs afterWikiPageFlagged, which tells the authors of the courses
// whose lessons REQUIRE the page (a reading card's row), once per claim, kind fyi through notify(): generic words and the
// page's address, no title, course or name. Each author only while a live member, off the Client ROLE ID, holding
// academy:instruct (they can edit the course) and reading the page (wiki:view, their stored clearance as it reads, every
// caveat held); never the flagger. Nothing else is written: no certificate, enrolment or course.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
    lacks: new Map<number, Set<string>>(),
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, id: number, perm: string) => !(h.lacks.get(id)?.has(perm) ?? false),
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, seedClearances, viewer, P, U, MARK, ROLE, COURSE } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { markWikiPage, WIKI_STALE_TYPE } from '../lib/db/wikiMarks';
import { WIKI_READING_FLAGGED_TYPE, WIKI_READING_FLAGGED_WORDS } from '../lib/db/wikiReading';

const FLAGGER = 19;
const AUTHOR_B = 20; // teaches course B only
const CLIENT_AUTHOR = 21;
const GONE_AUTHOR = 22;
const INLINE_AUTHOR = 23; // teaches a course whose lesson only LINKS the page
const COURSE_B = 'c0000000-0000-4000-8000-0000000000b2';
const COURSE_INLINE = 'c0000000-0000-4000-8000-0000000000c3';
let org: string;
const member = (id: number, roleId: number = ROLE.member, extra: Row = {}): Row => ({
    id, organization_id: org, name: `Member ${id}`, display_name: null, role_id: roleId, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null, ...extra,
});
const required = (id: number, lessonId: number, pageId: string, req = true): Row => ({
    id, organization_id: org, from_kind: 'lesson', from_page_id: null, from_id: String(lessonId), nid: `nidRead${String(id).padStart(4, '0')}`,
    to_kind: 'page', to_id: pageId, label: null, removed: false, required: req, created_at: '2026-01-01T00:00:00Z',
});

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    org = newOrg();
    const rows = seedWiki(org);
    rows.users.push(member(FLAGGER), member(AUTHOR_B), member(CLIENT_AUTHOR, ROLE.client), member(GONE_AUTHOR, ROLE.member, { deleted_at: '2026-09-01T00:00:00Z' }), member(INLINE_AUTHOR));
    h.world = makeWorld(seedClearances(rows, org, { [U.high]: 3, [U.owner]: 2, [FLAGGER]: 3, [AUTHOR_B]: 1, [CLIENT_AUTHOR]: 3, [GONE_AUTHOR]: 3, [INLINE_AUTHOR]: 3 },
        { [U.high]: [MARK.alpha], [AUTHOR_B]: [MARK.alpha] }));
    h.world.tables.academy_courses.push(
        { id: COURSE_B, organization_id: org, title: 'Medical II', status: 'published' },
        { id: COURSE_INLINE, organization_id: org, title: 'Inline only', status: 'published' },
    );
    h.world.tables.academy_modules = [
        { id: 401, course_id: COURSE.published, title: 'A', sort_order: 10 },
        { id: 402, course_id: COURSE_B, title: 'B', sort_order: 10 },
        { id: 403, course_id: COURSE_INLINE, title: 'C', sort_order: 10 },
    ];
    h.world.tables.academy_lessons = [
        { id: 501, module_id: 401, title: 'L1', content: null, sort_order: 10 },
        { id: 502, module_id: 402, title: 'L2', content: null, sort_order: 10 },
        { id: 503, module_id: 403, title: 'L3', content: null, sort_order: 10 },
    ];
    // Course A (Basic Flight): U.high, U.owner, the flagger, a Client and a departed member. Course B: U.high and AUTHOR_B.
    h.world.tables.academy_course_instructors = [
        ...[U.high, U.owner, FLAGGER, CLIENT_AUTHOR, GONE_AUTHOR].map((u, n) => ({ id: n + 1, course_id: COURSE.published, user_id: u })),
        { id: 10, course_id: COURSE_B, user_id: U.high }, { id: 11, course_id: COURSE_B, user_id: AUTHOR_B },
        { id: 12, course_id: COURSE_INLINE, user_id: INLINE_AUTHOR },
    ];
    h.world.tables.wiki_page_links.push(required(101, 501, P.open), required(102, 502, P.open), required(103, 503, P.open, false), required(104, 501, P.alpha));
    h.spine = wikiNoticeSpine(() => h.world);
    h.lacks = new Map();
});

const FLAG = () => viewer(org, { id: FLAGGER, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
const flag = (pageId: string = P.open, who = FLAG()) => markWikiPage(org, who, who.id, { pageId, kind: 'stale' });
const fyis = () => h.spine.calls.filter((c) => c.fn === 'notify' && c.args.type === WIKI_READING_FLAGGED_TYPE).map((c) => c.args);

describe('the fyi: once per claim, to the authors of courses that require the page', () => {
    it('one notice, each author once however many of their courses require it; fyi, generic, the page\'s address', async () => {
        await flag();
        expect(fyis()).toHaveLength(1);
        expect(fyis()[0]).toMatchObject({
            organizationId: org, to: { users: [U.high, U.owner, AUTHOR_B] }, kind: 'fyi', category: 'work', source: 'wiki_page', sourceId: P.open,
            type: WIKI_READING_FLAGGED_TYPE, title: WIKI_READING_FLAGGED_WORDS.title, body: 'A wiki page required by one of your courses was flagged out of date.',
            link: `?view=wiki&page=${P.open}`,
        });
        const words = JSON.stringify(fyis()[0]);
        for (const name of ['Open page', 'Basic Flight', 'Medical II', 'Member']) expect(words).not.toContain(name);
    });

    it('more flags and toggling within the day tell nobody again; the next claim tells again', async () => {
        await flag();
        await flag(P.open, viewer(org));
        expect(fyis()).toHaveLength(1);
        vi.setSystemTime(new Date('2026-10-21T13:00:00.000Z'));
        await flag(P.open, viewer(org));
        expect(fyis()).toHaveLength(2);
    });

    it('it owes nothing: no action row, nothing to resolve, beside the out-of-date notice\'s own', async () => {
        await flag();
        const rows = (h.world.tables.notifications ?? []).filter((r) => r.type === WIKI_READING_FLAGGED_TYPE);
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((r) => r.kind === 'fyi')).toBe(true);
        expect(h.spine.calls.filter((c) => c.fn === 'notify' && c.args.type === WIKI_STALE_TYPE)).toHaveLength(1);
    });
});

describe('the audience: authors only while they can read the page and edit the course', () => {
    it('never the flagger, a Client, a departed member, or the author of a course that only links the page', async () => {
        await flag();
        const to = (fyis()[0].to as { users: number[] }).users;
        for (const id of [FLAGGER, CLIENT_AUTHOR, GONE_AUTHOR, INLINE_AUTHOR]) expect(to).not.toContain(id);
    });

    it('an author who cannot edit the course (no academy:instruct) or holds no wiki:view is not told', async () => {
        h.lacks.set(U.owner, new Set(['academy:instruct']));
        h.lacks.set(AUTHOR_B, new Set(['wiki:view']));
        await flag();
        expect((fyis()[0].to as { users: number[] }).users).toEqual([U.high]);
    });

    it('an author who cannot read the page (below its level, missing its caveat) is not told; nobody left, no notice', async () => {
        // P.alpha (caveat alpha) is required by course A only: U.high holds alpha, U.owner does not.
        await flag(P.alpha);
        expect((fyis()[0].to as { users: number[] }).users).toEqual([U.high]);
        Object.assign(h.world.tables.wiki_pages.find((p) => p.id === P.alpha)!, { classification_level: 3 });
        h.lacks.set(U.high, new Set(['academy:instruct']));
        vi.setSystemTime(new Date('2026-10-22T13:00:00.000Z'));
        await flag(P.alpha);
        expect(fyis()).toHaveLength(1);
    });

    it("an author below the page's level is not told", async () => {
        Object.assign(h.world.tables.wiki_pages.find((p) => p.id === P.open)!, { classification_level: 2 });
        await flag();
        expect((fyis()[0].to as { users: number[] }).users).toEqual([U.high, U.owner]);
    });

    it('the Academy switched off: nobody', async () => {
        h.world.tables.organizations.find((x) => x.id === org)!.features = { academy: { enabled: false } };
        await flag();
        expect(fyis()).toEqual([]);
    });
});

describe('no certification touched', () => {
    it('the flag writes nothing to a certificate, an enrolment, a course or a lesson', async () => {
        await flag();
        const writes = h.world.requests.filter((r) => r.calls.some(([verb]) => ['insert', 'update', 'upsert', 'delete'].includes(verb)));
        expect([...new Set(writes.map((r) => r.table))].sort()).toEqual(['wiki_page_marks', 'wiki_pages']);
    });
});
