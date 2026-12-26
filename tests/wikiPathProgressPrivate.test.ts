import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An onboarding page's path and a member's progress on it (lib/db/wikiPaths.ts; `wiki_page`'s `path`,
// `wiki:set_path_step`).
//   - the steps are the page links of the body AS THE READER READS IT, in its order, each once, never the path itself; a
//     step the reader may not read is no step at all: no title, no minutes, no place, no count (two worlds that differ
//     only in hidden links answer alike);
//   - a step's minutes are the writer's override, else its words at 200 a minute;
//   - progress is the member's own: a tick writes their row only, a read shows their rows only, and no other read of the
//     ticks exists (every read of wiki_path_progress anywhere in the Wiki asks for the reader's own rows); the export
//     carries none;
//   - a tick on a step that is missing, another org's, unreadable or not linked answers ONE way, nothing written; a path
//     the reader may not read is the one 404's words; "Mark the path complete" needs no step ticked first;
//   - nothing is broadcast.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    broadcasts: [] as unknown[],
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async () => undefined,
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/common.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: (...a: unknown[]) => { h.broadcasts.push(a); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, link, P, U, MARK } from './fixtures/wikiWorldSeed';
import { getWikiPageDetail, getWikiPages, exportWikiPages } from '../lib/db/wiki';
import { setWikiPathStep, WIKI_PATH_STEP_GONE_WORDS, WIKI_NOT_A_PATH_WORDS } from '../lib/db/wikiPaths';
import { readWikiHome, readWikiWanted, readWikiBacklinks } from '../lib/db/wikiHome';
import { searchWikiPages } from '../lib/db/wikiSearch';
import { readWikiDrafts } from '../lib/db/wikiDrafts';
import { WIKI_GONE_WORDS } from '../lib/db/wikiGate';

let org: string;
const LOW = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
const said = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => `${(e as Error).constructor.name}: ${(e as Error).message}`);
const body = (...nodes: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: nodes }] });
/** The path's body: open, a level-3 page, bound, open again, a caveated page, itself, red words. */
const PATH_BODY = body(
    link('page', P.open, 'nidStep001'), link('page', P.l3, 'nidStep002'), link('page', P.bound, 'nidStep003'),
    link('page', P.open, 'nidStep004'), link('page', P.alpha, 'nidStep005'), link('page', P.source, 'nidStep006'),
    link('page', undefined, 'nidStep007', 'Red words'),
);
const fresh = (extra?: (rows: Record<string, Row[]>) => void) => {
    org = newOrg();
    const rows = seedWiki(org);
    const page = (id: string) => rows.wiki_pages.find((p) => p.id === id)!;
    Object.assign(page(P.source), { template: 'onboarding', content: PATH_BODY });
    Object.assign(page(P.open), { word_count: 450 });
    Object.assign(page(P.bound), { word_count: 30, reading_minutes: 7 });
    Object.assign(page(P.l3), { word_count: 2000 });
    rows.wiki_path_progress = [];
    extra?.(rows);
    h.world = makeWorld(rows);
    h.broadcasts = [];
};
beforeEach(() => fresh());
const pathOf = async (who: ReturnType<typeof viewer>) => (await getWikiPageDetail(org, who, P.source))!.path!;
const ticks = () => (h.world.tables.wiki_path_progress ?? []).map((r) => `${String(r.user_id)}:${String(r.step_page_id).slice(-2)}`).sort();

describe('the steps: the body\'s page links as the reader reads them', () => {
    it('in the body\'s order, each once, never the path itself, never a red link; the minutes are the override or the words', async () => {
        expect(await pathOf(LOW())).toEqual({
            steps: [
                { id: P.open, title: 'Open page', template: 'doctrine', minutes: 3, done: false },
                { id: P.bound, title: 'Bound since', template: 'plain', minutes: 7, done: false },
            ],
            complete: false,
        });
        expect((await pathOf(HIGH())).steps.map((s) => s.id)).toEqual([P.open, P.l3, P.bound, P.alpha]);
    });

    it('a step the reader may not read leaves no title, place or count: two worlds differing only in hidden links answer alike', async () => {
        const answers = [];
        for (const hidden of [[], [P.l3], [P.l3, P.alpha, P.l3, P.alpha]]) {
            fresh((rows) => {
                const page = rows.wiki_pages.find((p) => p.id === P.source)!;
                page.content = body(link('page', P.open, 'nidStep001'), ...hidden.map((id, n) => link('page', id, `nidHid00${n}`)), link('page', P.bound, 'nidStep003'));
            });
            const path = await pathOf(LOW());
            answers.push(path);
        }
        expect(answers[1]).toEqual(answers[0]);
        expect(answers[2]).toEqual(answers[0]);
        expect(answers[0].steps.map((s) => s.id)).toEqual([P.open, P.bound]);
    });

    it('a page that is not onboarding carries no path', async () => {
        expect((await getWikiPageDetail(org, LOW(), P.open))!.path).toBeUndefined();
    });
});

describe('progress is the member\'s own', () => {
    it('a tick writes the ticker\'s row alone and each member reads only their own; nothing is broadcast', async () => {
        h.world.tables.wiki_path_progress.push(
            { organization_id: org, user_id: U.high, path_page_id: P.source, step_page_id: P.open, completed_at: '2026-10-01T00:00:00.000Z' },
            { organization_id: org, user_id: U.high, path_page_id: P.source, step_page_id: P.source, completed_at: '2026-10-01T00:00:00.000Z' },
        );
        expect(await pathOf(LOW())).toMatchObject({ steps: [{ id: P.open, done: false }, { id: P.bound, done: false }], complete: false });
        const answer = await setWikiPathStep(org, LOW(), U.reader, { pathPageId: P.source, stepPageId: P.bound, done: true });
        expect(answer).toMatchObject({ steps: [{ id: P.open, done: false }, { id: P.bound, done: true }], complete: false });
        expect(ticks()).toEqual([`${U.reader}:08`, `${U.high}:01`, `${U.high}:02`].sort());
        expect((await pathOf(HIGH())).steps.filter((s) => s.done).map((s) => s.id)).toEqual([P.open]);
        expect((await pathOf(HIGH())).complete).toBe(true);
        // Taken back: only the ticker's row goes.
        await setWikiPathStep(org, LOW(), U.reader, { pathPageId: P.source, stepPageId: P.bound, done: false });
        expect(ticks()).toEqual([`${U.high}:01`, `${U.high}:02`].sort());
        expect(h.broadcasts).toEqual([]);
    });

    it('"Mark the path complete" needs no step ticked first', async () => {
        const answer = await setWikiPathStep(org, LOW(), U.reader, { pathPageId: P.source, stepPageId: P.source, done: true });
        expect(answer).toMatchObject({ complete: true, steps: [{ done: false }, { done: false }] });
    });

    it('no read of the ticks but the reader\'s own exists: every Wiki read asks for their rows, the export for none', async () => {
        h.world.tables.wiki_path_progress.push({ organization_id: org, user_id: U.high, path_page_id: P.source, step_page_id: P.open, completed_at: '2026-10-01T00:00:00.000Z' });
        h.world.requests.length = 0;
        const bundle = await exportWikiPages(org, LOW());
        expect(h.world.reads('wiki_path_progress')).toEqual([]);
        expect(JSON.stringify(bundle)).not.toMatch(/completed_at|completedAt/);
        await getWikiPages(org, LOW());
        for (const p of [P.source, P.open, P.bound, P.child]) await getWikiPageDetail(org, LOW(), p);
        await readWikiHome(org, LOW());
        await readWikiWanted(org, LOW());
        await readWikiBacklinks(org, LOW(), P.open);
        await searchWikiPages(org, LOW(), 'page');
        await readWikiDrafts(org, LOW());
        const reads = h.world.reads('wiki_path_progress');
        expect(reads.length).toBeGreaterThan(0);
        for (const r of reads) {
            expect(r.calls).toContainEqual(['eq', 'user_id', U.reader]);
            expect(r.calls).toContainEqual(['eq', 'organization_id', org]);
        }
    });
});

describe('a tick is refused in one answer, nothing written', () => {
    it('a step missing, another org\'s, unreadable or not linked: the same words', async () => {
        const answers = [];
        for (const step of [P.missing, P.foreign, P.l3, P.alpha, P.child, 'not-a-page']) {
            answers.push(await said(setWikiPathStep(org, LOW(), U.reader, { pathPageId: P.source, stepPageId: step, done: true })));
        }
        expect(new Set(answers)).toEqual(new Set([`SecurityDenial: ${WIKI_PATH_STEP_GONE_WORDS}`]));
        expect(ticks()).toEqual([]);
    });

    it('a path the reader may not read is the one 404\'s words; a page that is not a path says so; a bad tick is refused', async () => {
        const gone = [];
        for (const path of [P.l3, P.foreign, P.missing]) gone.push(await said(setWikiPathStep(org, LOW(), U.reader, { pathPageId: path, stepPageId: P.open, done: true })));
        expect(new Set(gone)).toEqual(new Set([`SecurityDenial: ${WIKI_GONE_WORDS}`]));
        expect(await said(setWikiPathStep(org, LOW(), U.reader, { pathPageId: P.open, stepPageId: P.open, done: true }))).toBe(`Error: ${WIKI_NOT_A_PATH_WORDS}`);
        expect(await said(setWikiPathStep(org, LOW(), U.reader, { pathPageId: P.source, stepPageId: P.open, done: 'yes' }))).toMatch(/^Error: /);
        expect(ticks()).toEqual([]);
    });
});
