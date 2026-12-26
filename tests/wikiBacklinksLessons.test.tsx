import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';

// =============================================================================
// Linked from's Lessons on a wiki page (1q: required reading "shows in the page's backlinks"; lib/db/wikiReading.ts
// readLessonBacklinks, carried by `wiki_page` as `linkedFromLessons`). The lessons holding a live link to the page, each
// shown only where its course is readable to the viewer through the catalogue rule (Academy's course kind gate:
// academy:view, published, this org, the Academy on, never a Client); a lesson of a course they may not read is dropped
// uncounted. `required` when one of its links here is a reading card. A failed read is Unavailable, never an empty group;
// the page's own gate comes first (the one 404). On screen (WikiFoot LinkedFrom): the Lessons group under Linked from,
// each lesson opening its course, Required reading where it is a card, "and N more", Unavailable in words.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World, failCourses: false }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/wikiLinks.js', async (orig) => {
    const real = await orig<typeof import('../lib/db/wikiLinks')>();
    return {
        ...real,
        resolveRefs: async (...a: Parameters<typeof real.resolveRefs>) => {
            if (h.failCourses && a[2].some((r) => r.kind === 'course')) throw new Error('the linked courses could not be read');
            return real.resolveRefs(...a);
        },
    };
});

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, ROLE, COURSE, OTHER, ALL_VIEW } from './fixtures/wikiWorldSeed';
import { readLessonBacklinks, WIKI_LESSON_BACKLINKS_SHOWN } from '../lib/db/wikiReading';
import { getWikiPageDetail } from '../lib/db/wiki';
import { LinkedFrom } from '../components/views/wiki/reader/WikiFoot';
import { academyCourseLink } from '../lib/academyLinks';

const THEIRS = 'c0000000-0000-4000-8000-0000000000ff';
const MOD = { published: 501, draft: 502, theirs: 503 } as const;
const DRAFT_LESSON = 'Draft lesson nobody may see';
const THEIR_LESSON = 'Their lesson';
let org: string;
let nextLink = 900;
const lesson = (id: number, moduleId: number, title: string): Row => ({ id, module_id: moduleId, title, content: null, video_url: null, estimated_minutes: null, sort_order: id, created_at: '2026-01-01T00:00:00Z' });
const link = (lessonId: number, to: string | null, extra: Row = {}, orgId?: string): Row => ({
    id: nextLink++, organization_id: orgId ?? org, from_kind: 'lesson', from_page_id: null, from_id: String(lessonId), nid: `nidL${nextLink}xx`,
    to_kind: 'page', to_id: to, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z', ...extra,
});

beforeEach(() => {
    org = newOrg();
    nextLink = 900;
    h.failCourses = false;
    h.world = makeWorld(seedWiki(org));
    h.world.tables.academy_courses.push({ id: THEIRS, organization_id: OTHER, title: 'Their course', status: 'published' });
    h.world.tables.academy_modules = [
        { id: MOD.published, course_id: COURSE.published, title: 'One', description: null, sort_order: 10, created_at: '2026-01-01T00:00:00Z' },
        { id: MOD.draft, course_id: COURSE.draft, title: 'Two', description: null, sort_order: 10, created_at: '2026-01-01T00:00:00Z' },
        { id: MOD.theirs, course_id: THEIRS, title: 'Three', description: null, sort_order: 10, created_at: '2026-01-01T00:00:00Z' },
    ];
    h.world.tables.academy_lessons = [
        lesson(601, MOD.published, 'Taking a rescue call'),
        lesson(602, MOD.published, 'Beacons'),
        lesson(603, MOD.draft, DRAFT_LESSON),
        lesson(604, MOD.theirs, THEIR_LESSON),
        lesson(605, MOD.published, 'Removed since'),
    ];
    (h.world.tables.wiki_page_links as Row[]).push(
        link(601, P.open, { required: true }), // the card
        link(601, P.open), // and an inline link in the same lesson: one row on screen, required
        link(602, P.open), // an inline link alone
        link(603, P.open, { required: true }), // a draft course: never shown, never counted
        link(604, P.open, { required: true }, OTHER), // another org's row
        link(605, null, { removed: true }), // a removed row
        link(602, P.source), // a link to another page
    );
});

const READER = () => viewer(org);

describe('the lessons linking a page, each through its course\'s catalogue rule', () => {
    it('a reader: the published course\'s lessons, by lesson, required where a card is; the draft\'s and another org\'s dropped uncounted', async () => {
        const v = await readLessonBacklinks(org, READER(), P.open);
        expect(v).toEqual({
            state: 'ok',
            items: [
                { lessonId: 602, title: 'Beacons', courseId: COURSE.published, courseTitle: 'Basic Flight', required: false },
                { lessonId: 601, title: 'Taking a rescue call', courseId: COURSE.published, courseTitle: 'Basic Flight', required: true },
            ],
            more: 0,
        });
        expect(JSON.stringify(v)).not.toContain(DRAFT_LESSON);
        expect(JSON.stringify(v)).not.toContain(THEIR_LESSON);
        expect(JSON.stringify(v)).not.toContain('Draft Course');
    });

    it('no academy:view, or a Client: no lesson at all', async () => {
        const noAcademy = ALL_VIEW.filter((p) => p !== 'academy:view');
        expect(await readLessonBacklinks(org, viewer(org, { permissions: noAcademy }), P.open)).toEqual({ state: 'ok', items: [], more: 0 });
        expect(await readLessonBacklinks(org, viewer(org, { id: U.client, roleId: ROLE.client }), P.open)).toEqual({ state: 'ok', items: [], more: 0 });
    });

    it('the Academy off: no lesson at all', async () => {
        (h.world.tables.organizations.find((o) => o.id === org) as Row).features = { academy: { enabled: false } };
        expect(await readLessonBacklinks(org, READER(), P.open)).toEqual({ state: 'ok', items: [], more: 0 });
    });

    it('a page no lesson links: none; a removed row and a link elsewhere add nothing', async () => {
        expect(await readLessonBacklinks(org, READER(), P.alpha)).toEqual({ state: 'ok', items: [], more: 0 });
        const elsewhere = await readLessonBacklinks(org, READER(), P.source);
        expect(elsewhere.state === 'ok' && elsewhere.items.map((i) => i.lessonId)).toEqual([602]);
    });

    it('past the shown lessons, `more` counts the readable rest exactly', async () => {
        const extra = WIKI_LESSON_BACKLINKS_SHOWN + 3;
        for (let n = 0; n < extra; n++) {
            h.world.tables.academy_lessons.push(lesson(700 + n, MOD.published, `Lesson ${String(n).padStart(2, '0')}`));
            (h.world.tables.wiki_page_links as Row[]).push(link(700 + n, P.l3));
        }
        // and five of a draft course that count nowhere
        for (let n = 0; n < 5; n++) {
            h.world.tables.academy_lessons.push(lesson(800 + n, MOD.draft, `${DRAFT_LESSON} ${n}`));
            (h.world.tables.wiki_page_links as Row[]).push(link(800 + n, P.l3, { required: true }));
        }
        const v = await readLessonBacklinks(org, READER(), P.l3);
        expect(v.state === 'ok' && v.items.length).toBe(WIKI_LESSON_BACKLINKS_SHOWN);
        expect(v.state === 'ok' && v.more).toBe(3);
        expect(JSON.stringify(v)).not.toContain(DRAFT_LESSON);
    });

    it('a failed read is Unavailable, never an empty group', async () => {
        h.failCourses = true;
        expect(await readLessonBacklinks(org, READER(), P.open)).toEqual({ state: 'unavailable' });
    });
});

describe('the page\'s own read carries them', () => {
    it('`wiki_page` carries the group; an unreadable page is the one 404 with nothing behind it', async () => {
        const detail = await getWikiPageDetail(org, READER(), P.open);
        expect(detail?.linkedFromLessons).toEqual(await readLessonBacklinks(org, READER(), P.open));
        (h.world.tables.wiki_page_links as Row[]).push(link(601, P.l3, { required: true }));
        expect(await getWikiPageDetail(org, READER(), P.l3)).toBeNull();
    });

    it('a failed lesson read leaves the page standing, its group Unavailable', async () => {
        h.failCourses = true;
        const detail = await getWikiPageDetail(org, READER(), P.open);
        expect(detail?.id).toBe(P.open);
        expect(detail?.linkedFromLessons).toEqual({ state: 'unavailable' });
    });
});

describe('on screen: Linked from\'s Lessons', () => {
    const EMPTY = { items: [], withheld: 0, next: null };
    const LESSONS = {
        state: 'ok',
        items: [
            { lessonId: 602, title: 'Beacons', courseId: COURSE.published, courseTitle: 'Basic Flight', required: false },
            { lessonId: 601, title: 'Taking a rescue call', courseId: COURSE.published, courseTitle: 'Basic Flight', required: true },
        ],
        more: 3,
    };
    const group = () => document.querySelector('[data-wiki-linked-lessons]') as HTMLElement | null;

    it('each lesson opens its course; Required reading only on a card; and N more; the pages\' "No page links here" gives way', () => {
        const openCourse = vi.fn();
        render(<LinkedFrom view={EMPTY} pages={[]} lessons={LESSONS} openCourse={openCourse} />);
        const g = group() as HTMLElement;
        expect(within(g).getByText('Lessons')).toBeInTheDocument();
        const call = within(g).getByRole('link', { name: 'Taking a rescue call' });
        expect(call.getAttribute('href')).toBe(academyCourseLink(COURSE.published));
        fireEvent.click(call);
        expect(openCourse).toHaveBeenCalledWith(COURSE.published);
        const rows = within(g).getAllByRole('listitem');
        expect(rows.map((r) => r.textContent)).toEqual(['Beacons in Basic Flight', 'Taking a rescue call in Basic FlightRequired reading']);
        // The tag is glued to its lesson's course words (no space, so no line break, between them): at a narrow width it
        // never stands alone over the next lesson (review fix; re-rendered at 390).
        const tag = within(rows[1]).getByText('Required reading');
        expect(tag.previousSibling?.textContent).toBe('in Basic Flight');
        expect(within(g).getByText('and 3 more')).toBeInTheDocument();
        expect(screen.queryByText('No page links here')).toBeNull();
    });

    it('no lesson links here: no group, and the pages\' words stand', () => {
        render(<LinkedFrom view={EMPTY} pages={[]} lessons={{ state: 'ok', items: [], more: 0 }} />);
        expect(group()).toBeNull();
        expect(screen.getByText('No page links here')).toBeInTheDocument();
    });

    it('Unavailable in words, never an empty group; an answer not in its shape the same', () => {
        const r = render(<LinkedFrom view={EMPTY} pages={[]} lessons={{ state: 'unavailable' }} />);
        expect(group()?.getAttribute('data-wiki-linked-lessons')).toBe('unavailable');
        expect(within(group() as HTMLElement).getByText('Unavailable')).toBeInTheDocument();
        r.unmount();
        render(<LinkedFrom view={EMPTY} pages={[]} lessons={{ items: 'nope' }} />);
        expect(within(group() as HTMLElement).getByText('Unavailable')).toBeInTheDocument();
    });
});
