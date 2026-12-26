import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The reverse direction (1q: "a doctrine page can point at the course that teaches it"): a page's link to a course reads
// LIVE through Academy's catalogue rule (published, academy:view, the Academy on, never a Client), its title as the
// catalogue shows it. A course not in the catalogue (a draft, one in review, an archived one), another org's and a missing
// one read the ONE withheld shape, `{ kind, nid }`, no title or id. On save a writer links only a course they may see; any
// other saves as their words in plain text, foreign, missing and unpublished alike (no oracle).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, ROLE, COURSE, OTHER, ALL_VIEW, link, doc } from './fixtures/wikiWorldSeed';
import { projectDocForReader, planWikiLinks } from '../lib/db/wikiLinks';

/** Every link node's attributes as sent (the projection's title and meta included). */
const rawLinks = (d: unknown): Array<Record<string, unknown>> => {
    const out: Array<Record<string, unknown>> = [];
    const visit = (n: unknown) => {
        if (!n || typeof n !== 'object') return;
        const o = n as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
        if (o.type === 'wikilink' && o.attrs) out.push(o.attrs);
        for (const c of o.content ?? []) visit(c);
    };
    visit(d);
    return out;
};

const C = {
    review: 'c0000000-0000-4000-8000-000000000003', archived: 'c0000000-0000-4000-8000-000000000004',
    theirs: 'c0000000-0000-4000-8000-000000000005', missing: 'c0000000-0000-4000-8000-000000000006',
} as const;
const UNPUBLISHED_TITLES = ['Draft Course', 'Still In Review', 'Old Archived'];
let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
    h.world.tables.academy_courses.push(
        { id: C.review, organization_id: org, title: 'Still In Review', status: 'in_review' },
        { id: C.archived, organization_id: org, title: 'Old Archived', status: 'archived' },
        { id: C.theirs, organization_id: OTHER, title: 'Their Published', status: 'published' },
    );
});

const BODY = doc(
    link('course', COURSE.published, 'nidCourse001'), link('course', COURSE.draft, 'nidCourse002'), link('course', C.review, 'nidCourse003'),
    link('course', C.archived, 'nidCourse004'), link('course', C.theirs, 'nidCourse005'), link('course', C.missing, 'nidCourse006'),
);
const SOURCE = { fromKind: 'page' as const, fromId: P.source };
const shapes = async (who: ReturnType<typeof viewer>) => rawLinks(await projectDocForReader(org, who, BODY, { kind: 'reader' }, SOURCE));

describe('a page\'s link to a course reads through the catalogue rule', () => {
    it('a published course of this org reads live, its title; every other course the one withheld shape', async () => {
        const out = await shapes(viewer(org));
        expect(out[0]).toEqual({ kind: 'course', id: COURSE.published, nid: 'nidCourse001', title: 'Basic Flight', meta: null });
        expect(out.slice(1)).toEqual(['nidCourse002', 'nidCourse003', 'nidCourse004', 'nidCourse005', 'nidCourse006'].map((nid) => ({ kind: 'course', nid })));
        const text = JSON.stringify(out);
        for (const words of [...UNPUBLISHED_TITLES, 'Their Published', COURSE.draft, C.review, C.archived, C.theirs]) expect(text).not.toContain(words);
    });

    it('no academy:view, a Client (by the Client ROLE ID, whatever the role holds), the Academy off: withheld', async () => {
        const without = ALL_VIEW.filter((p) => p !== 'academy:view');
        expect((await shapes(viewer(org, { permissions: without })))[0]).toEqual({ kind: 'course', nid: 'nidCourse001' });
        expect((await shapes(viewer(org, { id: U.client, roleId: ROLE.client })))[0]).toEqual({ kind: 'course', nid: 'nidCourse001' });
        const fresh = newOrg();
        h.world.tables.organizations.push({ id: fresh, name: 'Off', slug: 'off', features: {} });
        h.world.tables.academy_courses.push({ id: C.missing, organization_id: fresh, title: 'Off Course', status: 'published' });
        const off = rawLinks(await projectDocForReader(fresh, viewer(fresh), doc(link('course', C.missing, 'nidCourse009'))));
        expect(off).toEqual([{ kind: 'course', nid: 'nidCourse009' }]);
    });
});

describe('on save, a writer links only a course they may see', () => {
    it('a published course lives; unpublished, foreign and missing all save as the writer\'s words in plain text', async () => {
        const incoming = { type: 'doc', content: [{ type: 'paragraph', content: [
            { type: 'wikilink', attrs: { kind: 'course', id: COURSE.published, label: 'Basic Flight' } },
            ...[COURSE.draft, C.archived, C.theirs, C.missing].map((id) => ({ type: 'wikilink', attrs: { kind: 'course', id, label: 'Words' } })),
        ] }] };
        const plan = await planWikiLinks(org, viewer(org), incoming, null, null);
        const para = (plan.doc as { content: Array<{ content: Array<{ type: string; text?: string; attrs?: Record<string, unknown> }> }> }).content[0].content;
        expect(para[0]).toMatchObject({ type: 'wikilink', attrs: { kind: 'course', id: COURSE.published } });
        expect(para.slice(1)).toEqual([1, 2, 3, 4].map(() => ({ type: 'text', text: 'Words' })));
        expect(plan.rows.map((r) => [r.to_kind, r.to_id])).toEqual([['course', COURSE.published]]);
    });
});
