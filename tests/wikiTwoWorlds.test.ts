import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

// =============================================================================
// The two-world differential harness (tests/fixtures/twoWorlds.ts). Two worlds differ ONLY in what a level-1 writer W may not
// read; the same seeded run of W's own actions (create, move, edit, reorder including one-page reorders and crowds about
// MAX_REORDER, delete, the tree, a page, the export, the import in each mode, the picker) must answer W identically in both:
// payloads, order, words, refusal or success, counts. The seed list is pinned; the fixed cases below are each oracle found so
// far, as two worlds. The crew runs a second script after the first (links, marks, withdrawals, checks, pages from Wanted,
// deletes), observing every reader's Wanted, the pages as each reads them (counts, own marks, Linked from and its withheld
// count, reasons) and every notice and resolve (tests/fixtures/twoWorlds.ts); builder 2 adds every observer's home (each
// block) and three searches after every step, over hidden pages that hold the words searched for, are flagged, helped, long
// unchecked, written by the crew and named in the home config. A third script imports v1 and v2 bundles (caveats by code,
// links remapped, red and withheld, home configs) and saves the home and Start here, observing each observer's home, `main`'s
// home config, the tools figure and the pages made.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// The notice spine's two calls, modelled over each world's own rows (every call drained as an observable); every crew member
// holds wiki:edit_page (the audience's read and Client filters are the module's own, over the world's rows).
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, _id: number, perm: string) => perm === 'wiki:edit_page',
}));

import { makeWorld, clientOf, type Row, type World } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { buildPair, differential, buildCrew, crewDifferential, crewTally, type Harness, type Observed } from './fixtures/twoWorlds';
import { createWikiPage, updateWikiPage, getWikiPages, exportWikiPages, reorderWikiPages, WIKI_REORDER_TOO_MANY_WORDS, wikiImportCaveatWords } from '../lib/db/wiki';
import { WIKI_HOME_PAGE_GONE_WORDS, WIKI_START_HERE_TEMPLATE_WORDS } from '../lib/db/system';
import { WIKI_GONE_WORDS, WIKI_WRITE_GONE_WORDS } from '../lib/db/wikiGate';
import { readWikiHome } from '../lib/db/wikiHome';
import { wikiHomeForReader } from '../lib/db/wikiLinks';
import { WIKI_PATH_STEP_GONE_WORDS } from '../lib/db/wikiPaths';
import { WIKI_DRAFTS_FULL_WORDS, WIKI_DRAFT_GONE_WORDS } from '../lib/db/wikiDrafts';
import { timeBudget } from './helpers/timeBudget';

const harness: Harness = {
    use: (world: World) => { h.world = world; h.spine = wikiNoticeSpine(() => world); },
    reset: () => { vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z')); },
    drain: () => h.spine.drain().map((c) => ({ fn: c.fn, args: c.args })),
};
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });

/** Pinned: change the list only to add seeds (a seed that once found a leak stays). */
const SEEDS = [703973, 351354, 825195, 830536, 710433, 618502, 279879, 969332, 606109, 231698, 983459, 346592, 158617, 184094, 786815,
    665676, 477269, 81002, 351259, 811128, 946129, 83894, 740727, 355044, 931341, 308226, 324179, 81616, 546313, 678094, 721007, 7868,
    198917, 924058, 289867, 585192, 14977, 524006, 606311, 253396, 789885, 509234, 618947, 305472, 406009, 157630, 445855, 503340,
    916789, 554634, 606011, 690200, 457201, 443222, 182679, 29060, 188397, 976930, 720435, 381616];

/** What the runs exercised, so the harness is shown not to be vacuous. */
const seen = { accepted: new Map<string, number>(), refused: new Map<string, number>(), apartShown: 0, hiddenPages: 0, soldHulls: 0, crowd: 0 };
const tally = (obs: Observed[]) => {
    for (const o of obs) {
        const kind = o.action.split(' ')[0];
        const out = o.out as { ok?: unknown; refused?: string };
        if (out.refused !== undefined) seen.refused.set(`${kind}: ${out.refused}`, (seen.refused.get(`${kind}: ${out.refused}`) ?? 0) + 1);
        else seen.accepted.set(kind, (seen.accepted.get(kind) ?? 0) + 1);
        if (o.action === 'final tree') seen.apartShown += ((out.ok as { pages: Array<{ elsewhere?: boolean }> }).pages ?? []).filter((p) => p.elsewhere).length;
    }
};

describe('two worlds that differ only in what the writer may not read answer the writer alike', () => {
    it.each(SEEDS)('seed %i', async (seed) => {
        const pair = buildPair(seed, newOrg());
        const hiddenA = pair.a.wiki_pages.filter((p) => String(p.id).startsWith('7a')).length;
        const hiddenB = pair.b.wiki_pages.filter((p) => String(p.id).startsWith('7b')).length;
        seen.hiddenPages += hiddenA + hiddenB;
        seen.soldHulls += [...pair.a.user_ships, ...pair.b.user_ships].filter((x) => x.status === 'Sold').length;
        if (pair.a.wiki_pages.some((p) => String(p.id).startsWith('6e'))) seen.crowd += 1;
        const { a, b, first } = await differential(pair, harness);
        tally(a);
        if (first !== null) {
            expect({ seed, step: first, action: b[first]?.action, out: b[first]?.out }).toEqual({ seed, step: first, action: a[first]?.action, out: a[first]?.out });
        }
        expect(first).toBeNull();
    }, timeBudget(60_000));

    it('the runs were not vacuous: every kind of action both took and was refused, pages listed apart, hidden rows present', () => {
        for (const kind of ['create', 'move', 'edit', 'reorder', 'delete', 'import', 'picker', 'export', 'page']) expect(seen.accepted.get(kind) ?? 0).toBeGreaterThan(0);
        const refusals = [...seen.refused.keys()];
        for (const kind of ['create', 'move', 'reorder', 'delete', 'import']) expect(refusals.some((r) => r.startsWith(`${kind}:`))).toBe(true);
        expect(refusals.some((r) => r.includes('Elsewhere in the wiki'))).toBe(true);
        expect(refusals.some((r) => r.includes(WIKI_REORDER_TOO_MANY_WORDS))).toBe(true);
        expect(refusals.some((r) => r.includes('under itself'))).toBe(true);
        expect(seen.apartShown).toBeGreaterThan(SEEDS.length);
        expect(seen.hiddenPages).toBeGreaterThan(SEEDS.length * 4);
        expect(seen.soldHulls).toBeGreaterThan(SEEDS.length * 4);
        expect(seen.crowd).toBeGreaterThan(5);
    });
});

// ── The crew: four writers, three observers, worlds that differ only above every observer ─────────────────

/** Pinned: change the list only to add seeds. */
const CREW_SEEDS = [11, 4242, 90210, 31337, 2718, 16180, 57721, 14142, 17320, 22360, 26457, 30000, 33166, 36055, 38729, 41231, 43588,
    45825, 47958, 50000, 51961, 53851, 55677, 57445, 59160, 60827, 62449, 64031, 65574, 67082, 68556, 70000, 71414, 72801, 74161, 75498,
    76811, 78102, 79372, 80622, 708715, 881051];
const crewSeen = crewTally();
/** The crew's variants (hidden pages titled with the searched words; a crowd ahead of Featured in one world only). */
const crewVariants = { titled: 0, oneCrowded: 0 };
/** What the worlds seeded that no observer may read (both worlds of every seed). */
const crewSeeded = { hiddenSteps: 0, hiddenDrafts: 0, strays: 0, hiddenTicks: 0 };

describe('the crew: every writer\'s actions answer every observer alike in two worlds that differ only in pages none of them may read', () => {
    it.each(CREW_SEEDS)('seed %i', async (seed) => {
        const pair = buildCrew(seed, newOrg());
        crewVariants.titled += pair.variants.titled;
        for (const k of ['hiddenSteps', 'hiddenDrafts', 'strays', 'hiddenTicks'] as const) crewSeeded[k] += pair.w3b[k];
        if ((pair.variants.crowd.a > 0) !== (pair.variants.crowd.b > 0)) crewVariants.oneCrowded += 1;
        const { a, b, first } = await crewDifferential(pair, harness, crewSeen);
        if (first !== null) {
            expect({ seed, step: b[first]?.step, action: b[first]?.action, out: b[first]?.out }).toEqual({ seed, step: a[first]?.step, action: a[first]?.action, out: a[first]?.out });
        }
        expect(first).toBeNull();
    }, timeBudget(60_000));

    it('the crew\'s runs were not vacuous: every writer created, moved and reordered; ties were reordered; observers saw apart', () => {
        for (const who of ['C', 'R2', 'K', 'W']) for (const kind of ['create', 'move', 'reorder']) expect(crewSeen.accepted.get(`${who} ${kind}`) ?? 0).toBeGreaterThan(0);
        for (const who of ['R2', 'K', 'W']) for (const kind of ['delete', 'import']) expect(crewSeen.accepted.get(`${who} ${kind}`) ?? 0).toBeGreaterThan(0);
        expect(crewSeen.tiedReorders).toBeGreaterThan(CREW_SEEDS.length / 4);
        expect(crewSeen.onlyR2).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeen.onlyK).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeen.refused.size).toBeGreaterThan(0);
    });

    it('The second script was not vacuous: every act both landed and (where it can) was refused; notices, resolves, binds, withheld rows and Wanted were seen', () => {
        for (const kind of ['link', 'mark', 'unmark', 'checked', 'wanted', 'delete']) expect(crewSeen.accepted.get(`W2 ${kind}`) ?? 0, kind).toBeGreaterThan(0);
        const refused = [...crewSeen.refused.keys()];
        for (const [kind, words] of [['link', WIKI_WRITE_GONE_WORDS], ['mark', WIKI_GONE_WORDS], ['unmark', WIKI_GONE_WORDS], ['checked', WIKI_WRITE_GONE_WORDS]] as const) {
            expect(refused, kind).toContain(`W2 ${kind}: ${words}`);
        }
        expect(crewSeen.notices).toBeGreaterThan(CREW_SEEDS.length / 4);
        for (const by of ['user', 'flags_withdrawn', 'no_longer_reader']) expect(crewSeen.resolves.get(by) ?? 0, by).toBeGreaterThan(0);
        expect(crewSeen.binds).toBeGreaterThan(CREW_SEEDS.length / 8);
        expect(crewSeen.withheld).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeen.wanted).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeen.flaggedSeen).toBeGreaterThan(CREW_SEEDS.length / 4);
    });

    it('The home and search were not vacuous; every block held something, searches hit sections and were cut', () => {
        for (const k of ['startHere', 'featured', 'used', 'needs', 'writers']) expect(crewSeen.home.get(k) ?? 0, k).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeen.searchHits).toBeGreaterThan(CREW_SEEDS.length * 10);
        expect(crewSeen.sectionHits).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeen.searchCut).toBeGreaterThan(CREW_SEEDS.length);
    });

    it('The variants were not vacuous; hidden pages held the searched words as title and summary; one world crowded Featured', () => {
        expect(crewVariants.titled).toBeGreaterThan(CREW_SEEDS.length * 2);
        expect(crewVariants.oneCrowded).toBeGreaterThan(CREW_SEEDS.length / 5);
    });

    it('The third script was not vacuous: v1 and v2 imports landed and were refused, links remapped and left red, the home saved and refused, Start here set and shown', () => {
        for (const kind of ['import', 'home', 'start']) expect(crewSeen.accepted.get(`W3 ${kind}`) ?? 0, kind).toBeGreaterThan(0);
        const refused = [...crewSeen.refused.keys()];
        expect(refused).toContain(`W3 import: ${wikiImportCaveatWords('ZULU')}`);
        expect(refused).toContain(`W3 home: ${WIKI_HOME_PAGE_GONE_WORDS}`);
        expect(refused).toContain(`W3 start: ${WIKI_HOME_PAGE_GONE_WORDS}`);
        expect(refused).toContain(`W3 start: ${WIKI_START_HERE_TEMPLATE_WORDS}`);
        const w3 = crewSeen.w3;
        expect(w3, JSON.stringify(w3)).toMatchObject({ v1: expect.any(Number), v2: expect.any(Number) });
        expect(w3.v1, JSON.stringify(w3)).toBeGreaterThan(CREW_SEEDS.length / 4);
        expect(w3.v2, JSON.stringify(w3)).toBeGreaterThan(CREW_SEEDS.length / 2);
        expect(w3.homeApplied, JSON.stringify(w3)).toBeGreaterThan(CREW_SEEDS.length / 8);
        expect(w3.remapped, JSON.stringify(w3)).toBeGreaterThan(CREW_SEEDS.length / 4);
        expect(w3.red, JSON.stringify(w3)).toBeGreaterThan(CREW_SEEDS.length / 4);
        expect(w3.startShown, JSON.stringify(w3)).toBeGreaterThan(CREW_SEEDS.length);
    });

    it('The fourth script was not vacuous; ticks, completes, drafts and heartbeats landed and were refused; each world seeded what no observer may read', () => {
        for (const kind of ['tick', 'complete', 'draft', 'discard', 'beat', 'end']) expect(crewSeen.accepted.get(`W3b ${kind}`) ?? 0, kind).toBeGreaterThan(0);
        const refused = [...crewSeen.refused.keys()];
        expect(refused).toContain(`W3b tick: ${WIKI_PATH_STEP_GONE_WORDS}`);
        expect(refused).toContain(`W3b tick: ${WIKI_GONE_WORDS}`);
        expect(refused).toContain(`W3b draft: ${WIKI_DRAFTS_FULL_WORDS}`);
        expect(refused).toContain(`W3b draft: ${WIKI_DRAFT_GONE_WORDS}`);
        expect(refused).toContain(`W3b draft: ${WIKI_WRITE_GONE_WORDS}`);
        expect(refused).toContain(`W3b beat: ${WIKI_WRITE_GONE_WORDS}`);
        const w3b = crewSeen.w3b;
        expect(w3b.pathsSeen, JSON.stringify(w3b)).toBeGreaterThan(CREW_SEEDS.length);
        expect(w3b.ticksSeen, JSON.stringify(w3b)).toBeGreaterThan(CREW_SEEDS.length);
        expect(w3b.editorsShown, JSON.stringify(w3b)).toBeGreaterThan(CREW_SEEDS.length / 4);
        expect(w3b.draftsShown, JSON.stringify(w3b)).toBeGreaterThan(CREW_SEEDS.length * 10);
        expect(crewSeeded.hiddenSteps).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeeded.hiddenDrafts).toBeGreaterThan(CREW_SEEDS.length);
        expect(crewSeeded.hiddenTicks).toBeGreaterThan(CREW_SEEDS.length / 2);
        expect(crewSeeded.strays).toBeGreaterThan(CREW_SEEDS.length);
    });
});

// ── The fixed cases: each oracle found so far, as two worlds ─────────────────────────────────────────────────────────────

let org = '';
const LOW = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const empty = { type: 'doc', content: [] };
const top = async () => (await getWikiPages(org, LOW())).pages.filter((p) => !p.parentPageId && !p.elsewhere).map((p) => [p.title, p.sortOrder]);
const tryReorder = async (pairs: Array<{ id: string; sortOrder: number }>) => {
    try { await reorderWikiPages(pairs, org, LOW()); return 'accepted'; } catch (e) { return (e as Error).message; }
};
/** Run `history` (the cleared writer's, k varies) then `lowActs` (the low writer's only) in a fresh world for each k. */
const worlds = async <T>(ks: number[], history: (k: number) => Promise<void>, lowActs: () => Promise<T>, extra?: (rows: Record<string, Row[]>, k: number) => void): Promise<T[]> => {
    const outs: T[] = [];
    for (const k of ks) {
        harness.reset();
        org = newOrg();
        const rows = seedWiki(org);
        extra?.(rows, k);
        h.world = makeWorld(rows);
        await history(k);
        outs.push(await lowActs());
    }
    return outs;
};

describe('A created page\'s order and the tree\'s gaps counted hidden siblings', () => {
    it('the same tree and export with two hidden pages beside the writer\'s as with none', async () => {
        const [a, b] = await worlds([0, 2], async (k) => {
            await createWikiPage({ title: 'Visible A', parentPageId: P.open, content: empty }, U.high, org, HIGH());
            for (let i = 0; i < k; i += 1) await createWikiPage({ title: `Hidden ${i}`, parentPageId: P.open, classificationLevel: 3, content: empty }, U.high, org, HIGH());
            await createWikiPage({ title: 'Visible B', parentPageId: P.open, content: empty }, U.high, org, HIGH());
        }, async () => {
            await createWikiPage({ title: 'Mine', parentPageId: P.open, content: empty }, U.reader, org, LOW());
            const under = (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open).map((p) => [p.title, p.sortOrder]);
            const exp = (await exportWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open).map((p) => [p.title, p.sortOrder]);
            return { under, exp };
        });
        expect(b).toEqual(a);
        expect(a.under).toEqual([['Visible A', 0], ['Visible B', 1], ['Mine', 2]]);
    });
});

describe('A reorder stored the number the client sent', () => {
    it('a reorder to each place lands the same with three hidden siblings as with none', async () => {
        const outs = await worlds([0, 3], async (k) => {
            await createWikiPage({ title: 'V', parentPageId: P.open, content: empty }, U.high, org, HIGH());
            for (let i = 0; i < k; i += 1) await createWikiPage({ title: `Hidden ${i}`, parentPageId: P.open, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        }, async () => {
            const x = await createWikiPage({ title: 'X', parentPageId: P.open, content: empty }, U.reader, org, LOW());
            const got: string[][] = [];
            for (const place of [0, 1, 2, 3]) {
                await reorderWikiPages([{ id: x.id, sortOrder: place }], org, LOW());
                got.push((await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open).map((p) => p.title));
            }
            return got;
        });
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[0][0]).toEqual(['X', 'V']);
    });
});

describe('The top level merged pages under a withheld parent with the true top-level ones', () => {
    it('a create, a move and a reorder at the top answer alike whatever the withheld parent and the order it gave', async () => {
        const outs = await worlds([0, 7], async () => undefined, async () => {
            const mine = await createWikiPage({ title: 'Mine', parentPageId: null, content: empty }, U.reader, org, LOW());
            const moved = await createWikiPage({ title: 'Moved', parentPageId: P.open, content: empty }, U.reader, org, LOW());
            await updateWikiPage(moved.id, { overwrite: true, parentPageId: null }, U.reader, org, LOW());
            const firstTop = (await getWikiPages(org, LOW())).pages.filter((p) => !p.parentPageId && !p.elsewhere);
            const answer = await tryReorder([{ id: mine.id, sortOrder: 0 }, { id: P.child, sortOrder: 1 }]);
            return { top: await top(), answer, apart: (await getWikiPages(org, LOW())).pages.filter((p) => p.elsewhere).map((p) => p.title), n: firstTop.length };
        }, (rows, k) => {
            // World 7: P.child sits under a hidden page of its own (under the level-3 page) at stored order 7, below every
            // true top-level page's 0; world 0: under the level-3 page itself, at 0.
            if (k !== 7) return;
            const hp = { ...rows.wiki_pages.find((p) => p.id === P.l3)!, id: '7c000000-0000-4000-8000-000000000001', parent_page_id: P.l3, slug: 'hidden-own' };
            rows.wiki_pages.push(hp);
            Object.assign(rows.wiki_pages.find((p) => p.id === P.child)!, { parent_page_id: hp.id, sort_order: 7 });
        });
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[0].answer).toMatch(/Elsewhere in the wiki/);
        expect(outs[0].apart).toEqual(['Child page']);
    });
});

describe('pages listed apart are refused as listed apart before the one-parent rule is asked', () => {
    it('two pages listed apart under one withheld parent or under two: the same words', async () => {
        const outs = await worlds([0, 1], async () => undefined, async () => tryReorder([{ id: P.child, sortOrder: 0 }, { id: '5a000000-0000-4000-8000-0000000000e2', sortOrder: 1 }]), (rows, k) => {
            const e2: Row = { ...rows.wiki_pages.find((p) => p.id === P.child)!, id: '5a000000-0000-4000-8000-0000000000e2', title: 'E2', slug: 'e2-slug' };
            rows.wiki_pages.push(e2);
            if (k === 1) {
                const hp = { ...rows.wiki_pages.find((p) => p.id === P.l3)!, id: '7c000000-0000-4000-8000-000000000002', slug: 'hidden-other' };
                rows.wiki_pages.push(hp);
                e2.parent_page_id = hp.id;
            }
        });
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[0]).toMatch(/Elsewhere in the wiki/);
    });
});

describe('A page under a withheld parent took its place among the writer\'s own top-level pages by an order counted among hidden siblings', () => {
    it.each(['create', 'move'] as const)('a cleared writer\'s %s under the withheld parent after k hidden siblings: the writer\'s top level alike for every k', async (how) => {
        const outs = await worlds([0, 1, 3, 5], async (k) => {
            for (let i = 0; i < k; i += 1) await createWikiPage({ title: `Hidden ${i}`, parentPageId: P.l3, classificationLevel: 3, content: empty }, U.high, org, HIGH());
        }, async () => {
            const w = how === 'move' ? await createWikiPage({ title: 'V', parentPageId: P.open, content: empty }, U.high, org, HIGH()) : null;
            for (let i = 0; i < 8; i += 1) await createWikiPage({ title: `L${i}`, parentPageId: null, content: empty }, U.reader, org, LOW());
            if (how === 'create') await createWikiPage({ title: 'V', parentPageId: P.l3, content: empty }, U.high, org, HIGH());
            else await updateWikiPage(w!.id, { overwrite: true, parentPageId: P.l3 }, U.high, org, HIGH());
            const tree = (await getWikiPages(org, LOW())).pages.map((p) => [p.title, p.sortOrder, p.elsewhere ?? false]);
            const exp = (await exportWikiPages(org, LOW())).pages.map((p) => [p.title, p.sortOrder]);
            return { tree, exp };
        });
        for (const o of outs) expect(o).toEqual(outs[0]);
        // V is listed apart, by title, after the tree: never among the ladder.
        expect(outs[0].tree.filter((t) => t[2]).map((t) => t[0])).toEqual(['Child page', 'V']);
    });
});

describe('The reorder bound counted rows the deal-out rewrote, which depended on gaps where hidden siblings sat', () => {
    it('one page named at its own place among 200 true top-level pages: the same answer with 0 or 3 hidden pages', async () => {
        const outs = await worlds([0, 3], async (k) => {
            for (let i = 0; i < k; i += 1) await createWikiPage({ title: `Hidden ${i}`, parentPageId: P.l3, classificationLevel: 3, content: empty }, U.high, org, HIGH());
            await createWikiPage({ title: 'C', parentPageId: P.l3, content: empty }, U.high, org, HIGH());
        }, async () => {
            for (let i = 0; i < 197; i += 1) await createWikiPage({ title: `M${i}`, parentPageId: null, content: empty }, U.reader, org, LOW());
            const before = await top();
            const first = (await getWikiPages(org, LOW())).pages.find((p) => !p.parentPageId && !p.elsewhere)!;
            const one = await tryReorder([{ id: first.id, sortOrder: 0 }]);
            await createWikiPage({ title: 'M197', parentPageId: null, content: empty }, U.reader, org, LOW());
            const over = await tryReorder([{ id: first.id, sortOrder: 0 }]);
            return { before, one, over, after: await top() };
        });
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[0].one).toBe('accepted');
        expect(outs[0].over).toBe(WIKI_REORDER_TOO_MANY_WORDS);
    }, timeBudget(120_000));

    it('the writer\'s own racing swaps leave a tie, then one reorder: the same answer whether a hidden page sits between the visible ones', async () => {
        const outs = await worlds([0, 1], async (k) => {
            await createWikiPage({ title: 'V0', parentPageId: P.open, content: empty }, U.high, org, HIGH());
            for (let i = 0; i < k; i += 1) await createWikiPage({ title: `Hidden ${i}`, parentPageId: P.open, classificationLevel: 3, content: empty }, U.high, org, HIGH());
            await createWikiPage({ title: 'V1', parentPageId: P.open, content: empty }, U.high, org, HIGH());
        }, async () => {
            for (let i = 0; i < 196; i += 1) await createWikiPage({ title: `Z${i}`, parentPageId: P.open, content: empty }, U.reader, org, LOW());
            const sib = (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open);
            const id = (t: string) => sib.find((p) => p.title === t)!.id;
            const last = sib.length - 1;
            const race = await Promise.all([
                tryReorder([{ id: id('Z194'), sortOrder: 0 }, { id: id('V0'), sortOrder: last - 1 }]),
                tryReorder([{ id: id('Z195'), sortOrder: 0 }, { id: id('V0'), sortOrder: last }]),
            ]);
            const view = (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === P.open).map((p) => [p.title, p.sortOrder]);
            const firstId = (await getWikiPages(org, LOW())).pages.find((p) => p.parentPageId === P.open)!.id;
            return { race, view, answer: await tryReorder([{ id: firstId, sortOrder: 0 }]) };
        });
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[0].answer).toBe('accepted');
    }, timeBudget(120_000));
});

describe('Featured read the first 50 stored ids before the gate, so pages the reader may not read pushed a readable one out', () => {
    it.each([50, 130])('%i pages they may not read stored ahead of the readable featured pages: the same home and `main` as with none', async (n) => {
        const featured = [P.open, P.source];
        const outs = await worlds([0, n], async () => undefined, async () => {
            const stored = (h.world.tables.settings[0].value as { featuredPageIds: string[] });
            return {
                home: (await readWikiHome(org, LOW())).featured,
                main: (await wikiHomeForReader(org, LOW(), stored)).featuredPageIds,
            };
        }, (rows, k) => {
            const ahead = Array.from({ length: k }, (_v, i) => `5e100000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
            for (const id of ahead) rows.wiki_pages.push({ ...rows.wiki_pages.find((p) => p.id === P.l3)!, id, title: `Hidden ${id}`, slug: `hidden-${id.slice(-4)}` });
            rows.settings = [{ organization_id: org, key: 'wikiHomeConfig', value: { featuredPageIds: [...ahead, ...featured] } }];
        });
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[0].main).toEqual(featured);
        expect(outs[0].home).toEqual({ state: 'ok', data: featured.map((id) => expect.objectContaining({ id })) });
    });
});

describe('A lower writer\'s create, move or tie reorder, seen by a reader between them and the hidden page', () => {
    const R2 = () => viewer(org, { id: U.owner, clearanceLevel: { level: 2 } });
    const under = async (who: ReturnType<typeof viewer>, parent: string) =>
        (await getWikiPages(org, who)).pages.filter((p) => p.parentPageId === parent).map((p) => [p.title, p.sortOrder]);
    const exported = async (who: ReturnType<typeof viewer>, parent: string) =>
        (await exportWikiPages(org, who)).pages.filter((p) => p.parentPageId === parent).map((p) => [p.title, p.sortOrder]);

    it.each(['create', 'move'] as const)('the level-1 writer\'s %s after a level-3 page and a level-2 page: the level-2 reader sees alike', async (how) => {
        let parent = '';
        const outs = await worlds([0, 1], async (k) => {
            parent = (await createWikiPage({ title: 'Parent', parentPageId: null, content: empty }, U.high, org, HIGH())).id;
            await createWikiPage({ title: 'V', parentPageId: parent, content: empty }, U.high, org, HIGH());
            if (k === 1) await createWikiPage({ title: 'H3', parentPageId: parent, classificationLevel: 3, content: empty }, U.high, org, HIGH());
            await createWikiPage({ title: 'S2', parentPageId: parent, classificationLevel: 2, content: empty }, U.high, org, HIGH());
        }, async () => {
            if (how === 'create') await createWikiPage({ title: 'X', parentPageId: parent, content: empty }, U.reader, org, LOW());
            else {
                const x = await createWikiPage({ title: 'X', parentPageId: null, content: empty }, U.reader, org, LOW());
                await updateWikiPage(x.id, { overwrite: true, parentPageId: parent }, U.reader, org, LOW());
            }
            return { w: await under(LOW(), parent), r2: await under(R2(), parent), r2Export: await exported(R2(), parent) };
        });
        expect(outs[1]).toEqual(outs[0]);
        expect(outs[0].r2).toEqual([['V', 0], ['S2', 1], ['X', 2]]);
    });

    it.each([2, 3])('%i pages tied by the level-1 writer\'s racing creates, then its reorder: the level-2 reader sees alike', async (tied) => {
        let parent = '';
        const outs = await worlds([0, 1], async (k) => {
            parent = (await createWikiPage({ title: 'Parent', parentPageId: null, content: empty }, U.high, org, HIGH())).id;
            await Promise.all(Array.from({ length: tied }, (_v, i) => createWikiPage({ title: `V${i + 1}`, parentPageId: parent, content: empty }, U.reader, org, LOW())));
            if (k === 1) await createWikiPage({ title: 'H3', parentPageId: parent, classificationLevel: 3, content: empty }, U.high, org, HIGH());
            await createWikiPage({ title: 'S', parentPageId: parent, content: empty }, U.high, org, HIGH());
            await createWikiPage({ title: 'L2', parentPageId: parent, classificationLevel: 2, content: empty }, U.owner, org, R2());
        }, async () => {
            const r2Before = await under(R2(), parent);
            const first = (await getWikiPages(org, LOW())).pages.filter((p) => p.parentPageId === parent)[0];
            await reorderWikiPages([{ id: first.id, sortOrder: 0 }], org, LOW());
            return { r2Before, w: await under(LOW(), parent), r2: await under(R2(), parent), r2Export: await exported(R2(), parent) };
        });
        expect(outs[1]).toEqual(outs[0]);
        // The racing creates did tie (the case is not vacuous).
        expect(outs[0].r2Before.filter((t) => String(t[0]).startsWith('V')).map((t) => t[1])).toEqual(Array.from({ length: tied }, () => 0));
        // The distinct orders the writer's siblings held go to the first places.
        expect(outs[0].r2.map((t) => t[0])).toEqual(tied === 2 ? ['V1', 'V2', 'L2', 'S'] : ['V1', 'V2', 'L2', 'V3', 'S']);
        expect(outs[0].w.map((t) => t[0])).toEqual(tied === 2 ? ['V1', 'V2', 'S'] : ['V1', 'V2', 'V3', 'S']);
    });
});
