// The two-world differential harness: the class-level guard against an order, a count or a refusal that names a page its
// writer may not read. Two wikiWorld instances are built that differ ONLY in what a writer W (level 1, no caveats) may
// not read: hidden siblings (above, between and tied with W's), hidden parents over readable children (the parent chain
// differing between the worlds), legacy tied stored orders, the stored orders of W's visible siblings spaced differently
// (a strictly rising map per sibling set, which is what a more cleared writer's history leaves), the stored orders of
// pages W sees only under a withheld ancestor (never consulted), hidden hulls (Sold, retired, private) and hidden
// operations. The SAME seeded sequence of W's own actions then runs in each, and every observable W receives (payloads,
// order, error words, refusal or success, counts) must be identical.
//
// The test file owns the mocks (vi.mock is hoisted per file): it points the fake Supabase client at a world through
// `Harness.use`, and makes the clock repeatable through `Harness.reset`, run before each world (a slug's random suffix is
// read as '#': it is never a function of another page).
import { makeWorld, type Row, type World } from './wikiWorld';
import { seedWiki, seedClearances, viewer, P, U, MARK, ROLE } from './wikiWorldSeed';
import {
    createWikiPage, updateWikiPage, deleteWikiPage, reorderWikiPages, getWikiPages, getWikiPageDetail, exportWikiPages, importWikiPages, countWikiPagesForReader,
} from '../../lib/db/wiki';
import { readWikiLinkTargets, wikiHomeForReader } from '../../lib/db/wikiLinks';
import { updateWikiHomeConfig } from '../../lib/db/system';
import { markWikiPage, unmarkWikiPage, markWikiPageChecked } from '../../lib/db/wikiMarks';
import { readWikiWanted, readWikiBacklinks, decodeWantedCursor, readWikiHome, type WikiWantedCursor } from '../../lib/db/wikiHome';
import { searchWikiPages } from '../../lib/db/wikiSearch';
import { setWikiPathStep } from '../../lib/db/wikiPaths';
import { saveWikiDraft, discardWikiDraft, readWikiDrafts, readWikiEditors, heartbeatWikiEdit, endWikiEdit, type WikiDraftInput } from '../../lib/db/wikiDrafts';
import { decodeKeyset, type IntelKeyset } from '../../lib/intelReads';
import type { WikiExportBundle, WikiExportPage, WikiHomeView, WikiImportMode, WikiImportResult, WikiPage, WikiPageDetail, WikiSearchResult, WikiWantedEntry } from '../../types';

/** mulberry32: a small seeded PRNG (floats in [0, 1)). */
export function prng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const pick = <T>(u: number, list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(u * list.length))];
const int = (u: number, lo: number, hi: number) => lo + Math.min(hi - lo, Math.floor(u * (hi - lo + 1)));
const uuid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export interface Harness {
    /** Point the mocked Supabase client at this world. */
    use(world: World): void;
    /** Make the clock repeatable (run before each world). */
    reset(): void;
    /** Every notice and resolve sent since the last drain (the test's model of the spine), in order. */
    drain?(): unknown[];
}

/** What both worlds share: the pages W may read (and the parts of the seed W cannot), and the action script. */
interface Common {
    /** Visible pages added to the seed: [id, stored parent, base order, title]. */
    visible: Array<{ id: string; parent: string | null; base: number; title: string }>;
    /** Readable pages under a withheld ancestor: [id, readable parent or null (then a hidden one, per world), base order]. */
    apart: Array<{ id: string; parent: string | null; title: string; base: number }>;
    /** Visible hulls (another member's, claim visible) and operations. */
    hulls: Row[];
}

/** A world's own hidden part (built from its own stream). */
interface HiddenPage { id: string; parent: string | null; level: number; slug: string; draw: number }
interface Hidden { pages: HiddenPage[]; markers: Row[]; hulls: Row[]; ops: Row[]; apartParent: Map<string, string>; orders: Map<string, number> }

const page = (org: string, id: string, parent: string | null, title: string, level: number, order: number, slug: string): Row => ({
    id, organization_id: org, parent_page_id: parent, title, slug, content: { type: 'doc', content: [] }, classification_level: level,
    sort_order: order, created_by_id: U.high, updated_by_id: U.high, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-02-01T00:00:00.000Z',
    menu_structure_locked: false, template: 'plain', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null,
    checked_by_id: null, reading_minutes: null, excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null,
});
const hull = (org: string, id: number, name: string, extra: Row = {}): Row => ({
    id, organization_id: org, user_id: U.high, ship_id: 41, custom_name: name, claim_level: 'visible', org_owned: false, archived_at: null, status: 'Active', ...extra,
});

/** Slugs a bundle may name (some held by hidden pages, in one world or both). */
export const BUNDLE_SLUGS = ['hidden-twin-slug', 'fresh-slug-one', 'fresh-slug-two', 'open-page-slug-x7', 'bound-since-slug-x7'] as const;
const TITLES = ['Briefing', 'Charter', 'Annex', 'briefing', 'Zulu notes', 'Annex'] as const;
/** The seed pages whose children W may see at the top of its tree, and the hidden pages of the seed. */
const SEED_SHOWN = [P.source, P.open, P.bound] as const;

function buildCommon(r: () => number, bulk: number): Common {
    const visible: Common['visible'] = [];
    const parents: Array<string | null> = [null, P.open, P.source, P.bound];
    const n = int(r(), 2, 7);
    for (let i = 0; i < n; i += 1) {
        const id = uuid('6c000000', i + 1);
        visible.push({ id, parent: pick(r(), parents), base: int(r(), 0, 3), title: pick(r(), TITLES) });
        parents.push(id);
    }
    // A legacy crowd near MAX_REORDER under P.bound (in some seeds): reorders and creates there straddle the bound.
    for (let i = 0; i < bulk; i += 1) visible.push({ id: uuid('6e000000', i + 1), parent: P.bound, base: i % 7, title: `Crowd ${i}` });
    const apart: Common['apart'] = [];
    const m = int(r(), 1, 3);
    for (let i = 0; i < m; i += 1) {
        const id = uuid('6f000000', i + 1);
        // Under a withheld parent (null here: each world names its own hidden one), or under an earlier page listed apart.
        apart.push({ id, parent: i > 0 && r() < 0.4 ? apart[int(r(), 0, i - 1)].id : null, title: pick(r(), TITLES), base: int(r(), 0, 2) });
    }
    const hulls = [hull('', 9001, 'Zed shared'), hull('', 9002, 'Zed loanable', { claim_level: 'loanable' })];
    return { visible, apart, hulls };
}

/** One world's hidden part, from its own stream (`tag` keeps its ids apart from the other world's). */
function buildHidden(r: () => number, tag: 'a' | 'b', common: Common, bulk: number): Hidden {
    const prefix = tag === 'a' ? '7a000000' : '7b000000';
    const pages: HiddenPage[] = [];
    const markers: Row[] = [];
    // Hidden parents of their own (some under another hidden page): the parents a page listed apart sits under.
    const hiddenParents: string[] = [P.l3, P.alpha];
    const k = int(r(), 0, 9);
    const parents: Array<string | null> = [null, ...SEED_SHOWN, ...common.visible.filter((v) => !v.id.startsWith('6e')).map((v) => v.id), ...common.apart.map((a) => a.id)];
    if (bulk > 0) parents.push(P.bound, P.bound);
    for (let i = 0; i < k; i += 1) {
        const id = uuid(prefix, i + 1);
        const underHidden = r() < 0.25;
        const parent = underHidden ? pick(r(), hiddenParents) : pick(r(), parents);
        const caveat = r() < 0.3;
        const slug = r() < 0.3 ? pick(r(), BUNDLE_SLUGS) : `hidden-${tag}-${i}`;
        pages.push({ id, parent, level: caveat ? 0 : int(r(), 2, 3), slug, draw: r() });
        if (caveat) markers.push({ page_id: id, marker_id: 2 });
        hiddenParents.push(id);
    }
    const apartParent = new Map<string, string>();
    for (const a of common.apart) if (a.parent === null) apartParent.set(a.id, pick(r(), hiddenParents));
    // The stored orders: W's visible siblings spaced by a strictly rising map per sibling set (ties kept), the hidden ones
    // dropped above, between and onto them, the pages listed apart anywhere.
    const orders = new Map<string, number>();
    const sets = new Map<string, Array<{ id: string; base: number }>>();
    for (const v of common.visible) sets.set(v.parent ?? '', [...(sets.get(v.parent ?? '') ?? []), { id: v.id, base: v.base }]);
    for (const s of SEED_SHOWN) sets.set('', [...(sets.get('') ?? []), { id: s, base: 0 }]);
    // A page listed apart under a READABLE parent keeps its place among the siblings W sees there (the writer could move that
    // parent into their tree); one directly under a withheld parent has no sibling set the two worlds share.
    for (const a of common.apart) if (a.parent !== null) sets.set(a.parent, [...(sets.get(a.parent) ?? []), { id: a.id, base: a.base }]);
    for (const [, members] of sets) {
        const distinct = [...new Set(members.map((m) => m.base))].sort((x, y) => x - y);
        const at = new Map<number, number>();
        let cur = int(r(), 0, 2);
        for (const b of distinct) { at.set(b, cur); cur += 1 + int(r(), 0, 3); }
        for (const m of members) orders.set(m.id, at.get(m.base)!);
    }
    for (const p of pages) {
        const set = sets.get(p.parent ?? '') ?? [];
        const vals = set.map((m) => orders.get(m.id)!);
        const lo = vals.length ? Math.min(...vals) - 1 : 0;
        const hi = vals.length ? Math.max(...vals) + 2 : 3;
        orders.set(p.id, Math.floor(lo + p.draw * (hi - lo + 1)));
    }
    for (const id of [...common.apart.filter((a) => a.parent === null).map((a) => a.id), P.child, P.l3, P.alpha]) orders.set(id, int(r(), 0, 40));
    const hulls = [
        ...Array.from({ length: int(r(), 0, 30) }, (_v, i) => hull('', 8000 + i, `Zed sold ${i}`, { status: 'Sold' })),
        ...Array.from({ length: int(r(), 0, 5) }, (_v, i) => hull('', 8100 + i, `Zed retired ${i}`, { archived_at: '2026-01-01T00:00:00Z' })),
        ...Array.from({ length: int(r(), 0, 5) }, (_v, i) => hull('', 8200 + i, `Zed private ${i}`, { claim_level: 'private' })),
        ...Array.from({ length: int(r(), 0, 4) }, (_v, i) => hull('', 8300 + i, `Zed org sold ${i}`, { status: 'Sold', org_owned: true })),
    ];
    const ops = Array.from({ length: int(r(), 0, 30) }, (_v, i) => ({
        id: uuid(tag === 'a' ? '0d0000aa' : '0d0000bb', i + 1), name: `Op Zed hidden ${i}`, status: 'Active', owner_id: U.high, clearance_level: 3,
    }));
    return { pages, markers, hulls, ops, apartParent, orders };
}

/** The seed of one world: the shared seed and visible pages, then this world's hidden part. */
function worldSeed(org: string, common: Common, hidden: Hidden): Record<string, Row[]> {
    const base = seedWiki(org);
    for (const p of base.wiki_pages) {
        if (p.organization_id !== org) continue;
        if (hidden.orders.has(p.id as string)) p.sort_order = hidden.orders.get(p.id as string);
    }
    for (const v of common.visible) base.wiki_pages.push(page(org, v.id, v.parent, v.title, v.id.endsWith('2') ? 1 : 0, hidden.orders.get(v.id)!, `${v.id.slice(0, 8)}-slug`));
    for (const a of common.apart) base.wiki_pages.push(page(org, a.id, a.parent ?? hidden.apartParent.get(a.id)!, a.title, 0, hidden.orders.get(a.id)!, `${a.id.slice(0, 8)}-slug`));
    for (const h of hidden.pages) base.wiki_pages.push(page(org, h.id, h.parent, `Hidden ${h.id}`, h.level, hidden.orders.get(h.id)!, h.slug));
    base.wiki_page_limiting_markers = [...base.wiki_page_limiting_markers, ...hidden.markers];
    base.user_ships = [...base.user_ships, ...common.hulls.map((x) => ({ ...x, organization_id: org })), ...hidden.hulls.map((x) => ({ ...x, organization_id: org }))];
    base.operations = [...base.operations, ...hidden.ops.map((o) => ({ ...o, organization_id: org }))];
    return base;
}

/** An action as drawn: its kind and a fixed number of draws, resolved against W's own view when it runs. */
export interface Drawn { kind: ActionKind; u: number[] }
export type ActionKind = 'create' | 'move' | 'reorder' | 'delete' | 'tree' | 'page' | 'export' | 'import' | 'picker' | 'edit';
const KINDS: ActionKind[] = ['create', 'create', 'create', 'move', 'reorder', 'reorder', 'reorder', 'delete', 'tree', 'page', 'export', 'import', 'import', 'picker', 'edit'];
const DRAWS = 10;

export interface Pair { org: string; a: Record<string, Row[]>; b: Record<string, Row[]>; script: Drawn[]; hiddenIds: string[] }

/** The two worlds and the script for a seed. `bulk` (0, or 199 to 201) seeds a crowd of visible siblings under P.bound. */
export function buildPair(seed: number, org: string, steps = 14): Pair {
    const r = prng(seed);
    const bulk = seed % 5 === 0 ? 199 + (seed % 3) : 0;
    const common = buildCommon(r, bulk);
    const hidA = buildHidden(prng(seed ^ 0x5bd1e995), 'a', common, bulk);
    const hidB = buildHidden(prng(seed ^ 0x27d4eb2f), 'b', common, bulk);
    const script: Drawn[] = Array.from({ length: steps }, () => ({ kind: pick(r(), KINDS), u: Array.from({ length: DRAWS }, () => r()) }));
    const hiddenIds = [...hidA.pages, ...hidB.pages].map((p) => p.id);
    return { org, a: worldSeed(org, common, hidA), b: worldSeed(org, common, hidB), script, hiddenIds };
}

/** One step's observable: what W was answered (a value, or the words of a refusal). */
export interface Observed { step: number; action: string; out: unknown }

const W = (org: string) => viewer(org);
const EMPTY = { type: 'doc', content: [] };
/**
 * A value as W receives it, with a slug's random suffix (slugFor: ten hex digits, never a function of any other page) read
 * as '#', so two worlds' runs compare on what carries information.
 */
const settled = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null, (k, x) => (k === 'slug' && typeof x === 'string' ? x.replace(/-[0-9a-f]{10}(?=-|$)/g, '-#') : x)));
const answer = async (f: () => Promise<unknown>): Promise<unknown> => {
    try { return { ok: settled(await f()) }; } catch (e) { return { refused: e instanceof Error ? e.message : String(e) }; }
};

/** Run the script in one world, as W, recording every observable. */
export async function runWorld(pair: Pair, which: 'a' | 'b', harness: Harness): Promise<Observed[]> {
    harness.reset();
    const world = makeWorld(which === 'a' ? pair.a : pair.b);
    harness.use(world);
    const { org } = pair;
    const created: string[] = [];
    const out: Observed[] = [];
    const tree = async () => (await getWikiPages(org, W(org))).pages;
    const targets = (pages: WikiPage[]) => [null, ...pages.map((p) => p.id), ...created, ...pair.hiddenIds, P.l3, P.alpha, P.foreign, P.missing, 'not-a-page'];
    for (const [step, d] of pair.script.entries()) {
        const u = d.u;
        const view = await tree();
        let action: string = d.kind;
        let result: unknown;
        switch (d.kind) {
            case 'create': {
                const parent = pick(u[0], targets(view));
                action = `create under ${String(parent)}`;
                result = await answer(async () => {
                    const made = await createWikiPage({ title: pick(u[1], TITLES), parentPageId: parent, content: EMPTY }, U.reader, org, W(org));
                    created.push(made.id);
                    return made;
                });
                break;
            }
            case 'move': case 'edit': {
                const pool = [...created, ...view.map((p) => p.id), ...pair.hiddenIds];
                const id = pick(u[0], pool);
                const payload = d.kind === 'move'
                    ? { parentPageId: pick(u[1], targets(view)) }
                    : { title: `${pick(u[1], TITLES)} edited`, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Edited words' }] }] }, ...(u[2] < 0.5 ? { classificationLevel: int(u[3], 0, 2) } : {}) };
                action = `${d.kind} ${id} ${JSON.stringify(payload).slice(0, 80)}`;
                result = await answer(() => updateWikiPage(id, { ...payload, overwrite: true }, U.reader, org, W(org)));
                break;
            }
            case 'delete': {
                const id = created.length > 0 && u[0] < 0.85 ? pick(u[1], created) : pick(u[1], pair.hiddenIds.length ? pair.hiddenIds : [P.l3]);
                action = `delete ${id}`;
                result = await answer(() => deleteWikiPage(id, org, W(org)));
                break;
            }
            case 'reorder': {
                const groups = new Map<string, WikiPage[]>();
                for (const p of view) {
                    const key = p.elsewhere ? 'apart' : (p.parentPageId ?? 'top');
                    groups.set(key, [...(groups.get(key) ?? []), p]);
                }
                const keys = [...groups.keys()].sort();
                const sibs = groups.get(pick(u[0], keys))!;
                const sub = prng(Math.floor(u[2] * 2 ** 32));
                let pairs: Array<{ id: string; sortOrder: number }>;
                if (u[1] < 0.35) pairs = [{ id: pick(sub(), sibs).id, sortOrder: int(sub(), 0, sibs.length + 1) }];
                else if (u[1] < 0.7) {
                    const order = [...sibs].map((p) => ({ p, k: sub() })).sort((x, y) => x.k - y.k).map((x) => x.p);
                    pairs = order.map((p, n) => ({ id: p.id, sortOrder: n }));
                } else if (u[1] < 0.8) pairs = [{ id: pick(sub(), sibs).id, sortOrder: 0 }, { id: pick(sub(), view).id, sortOrder: 1 }];
                else if (u[1] < 0.9) pairs = [...(groups.get('apart') ?? []).slice(0, 2), pick(sub(), sibs)].map((p, n) => ({ id: p.id, sortOrder: n }));
                else pairs = [{ id: pick(sub(), sibs).id, sortOrder: 0 }, { id: pick(sub(), pair.hiddenIds.length ? pair.hiddenIds : [P.l3]), sortOrder: 1 }];
                const seen = new Set<string>();
                pairs = pairs.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
                action = `reorder ${pairs.length} under ${pick(u[0], keys)}`;
                result = await answer(() => reorderWikiPages(pairs, org, W(org)));
                break;
            }
            case 'tree':
                result = await answer(() => getWikiPages(org, W(org)));
                break;
            case 'page': {
                const id = pick(u[0], [...view.map((p) => p.id), ...created, ...pair.hiddenIds, P.l3, P.child]);
                action = `page ${id}`;
                result = await answer(() => getWikiPageDetail(org, W(org), id));
                break;
            }
            case 'export':
                result = await answer(() => exportWikiPages(org, W(org)));
                break;
            case 'import': {
                const mode = pick(u[0], ['skip', 'overwrite', 'new'] as WikiImportMode[]);
                const bundle = await bundleFor(org, u);
                action = `import ${mode} ${bundle.pages.length}`;
                result = await answer(() => importWikiPages(bundle, mode, false, U.reader, org, W(org)));
                break;
            }
            case 'picker': {
                const q = pick(u[0], ['Zed', 'Op Zed', 'Zed s', 'Op']);
                action = `picker ${q}`;
                result = await answer(() => readWikiLinkTargets(org, W(org), q, ['hull', 'operation']));
                break;
            }
        }
        out.push({ step, action, out: result });
    }
    // Last, the whole tree and the export as W ends the run.
    out.push({ step: pair.script.length, action: 'final tree', out: await answer(() => getWikiPages(org, W(org))) });
    out.push({ step: pair.script.length + 1, action: 'final export', out: await answer(() => exportWikiPages(org, W(org))) });
    return out;
}

/** A bundle W builds: from its own export (a few pages, edited) or made up, naming slugs some hidden pages hold. */
async function bundleFor(org: string, u: number[]): Promise<WikiExportBundle> {
    let pages: WikiExportPage[];
    if (u[1] < 0.5) {
        const all = (await exportWikiPages(org, W(org))).pages;
        const from = int(u[2], 0, Math.max(0, all.length - 1));
        pages = all.slice(from, from + 5).map((p) => ({ ...p, title: `${p.title} again`, sortOrder: int(u[3], 0, 9) }));
    } else {
        const n = int(u[2], 1, 4);
        pages = Array.from({ length: n }, (_v, i) => ({
            id: `b-${i}`, parentPageId: i > 0 && u[4] < 0.5 ? `b-${i - 1}` : null, title: pick(u[5 + (i % 3)], TITLES), slug: pick(u[(6 + i) % DRAWS], BUNDLE_SLUGS),
            content: EMPTY, classificationLevel: u[8] < 0.1 ? 2 : int(u[(3 + i) % DRAWS], 0, 1), sortOrder: i, markerNames: u[9] < 0.08 ? ['Alpha'] : [],
        }));
    }
    if (pages.length > 0 && u[4] > 0.93) pages[0] = { ...pages[0], parentPageId: pages[0].id };
    else if (pages.length > 1 && u[4] > 0.88) pages = [{ ...pages[0], parentPageId: pages[1].id }, { ...pages[1], parentPageId: pages[0].id }, ...pages.slice(2)];
    // Pages of W's own export are bundle v2's (caveat codes, the template); made-up ones a v1 bundle's.
    return { version: u[1] < 0.5 ? 2 : 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null, pages };
}

/** Both worlds, the first step where W's observables differ (or null). */
export async function differential(pair: Pair, harness: Harness): Promise<{ a: Observed[]; b: Observed[]; first: number | null }> {
    const a = await runWorld(pair, 'a', harness);
    const b = await runWorld(pair, 'b', harness);
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i += 1) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return { a, b, first: i };
    return { a, b, first: null };
}


// ── The crew: every writer, and every reader between them and the hidden pages ─────────────────────────────
// The pair above has ONE actor and observer, W, and models a cleared writer's history as a rising map of the orders W sees,
// so an order one writer measured from their own view and a reader of another clearance compared with orders measured from
// other views could not occur in it. The crew's two worlds differ ONLY in pages no observer may read: level 3, or the Alpha
// caveat no observer holds (plus the seed's own two, whose orders differ per world). The pages they share (every page some
// observer may read) sit at stored orders that differ between the worlds only by a rising map per sibling set. Every
// observable and every writer's answer must be the same in both worlds. C acts on the shared pages only (its creates, its
// moves among them, its reorders keeping the hidden pages' places), so C's own action is the same in both worlds.

/** The caveat holder's member id (added to the crew's seed). */
export const KEEPER = 18;
export type CrewActor = 'C' | 'R2' | 'K' | 'W';
export const CREW_OBSERVERS = ['W', 'R2', 'K'] as const;
const CREW_LEVEL: Record<CrewActor, number> = { C: 3, R2: 2, K: 1, W: 1 };
export const crewViewer = (who: CrewActor, org: string) => {
    if (who === 'C') return viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.noforn }, { id: MARK.alpha }] });
    if (who === 'R2') return viewer(org, { id: U.owner, clearanceLevel: { level: 2 } });
    if (who === 'K') return viewer(org, { id: KEEPER, limitingMarkers: [{ id: MARK.noforn }] });
    return viewer(org);
};
const crewUser: Record<CrewActor, number> = { C: U.high, R2: U.owner, K: KEEPER, W: U.reader };
/** The classes a shared page may hold. */
const CREW_CLASSES = [{ level: 0, noforn: false }, { level: 1, noforn: false }, { level: 2, noforn: false }, { level: 0, noforn: true }, { level: 1, noforn: true }] as const;

interface CrewShared { id: string; parent: string | null; base: number; title: string; level: number; noforn: boolean }
interface CrewHidden { pages: HiddenPage[]; markers: Row[]; apartParent: Map<string, string>; orders: Map<string, number> }

export interface CrewDrawn { actor: CrewActor; kind: 'create' | 'move' | 'reorder' | 'delete' | 'import'; u: number[] }
/** The second script's actions. */
export type CrewKind2 = 'link' | 'mark' | 'unmark' | 'checked' | 'wanted' | 'delete';
export interface CrewDrawn2 { actor: CrewActor; kind: CrewKind2; u: number[] }
const KINDS2: readonly CrewKind2[] = ['link', 'link', 'mark', 'mark', 'mark', 'unmark', 'checked', 'wanted', 'wanted', 'delete'];
/** What one hidden page links (a shared page, live) or holds (red words); the same list in both worlds. */
interface LinkSpec { to: string | null; label: string | null }
export interface CrewPair {
    org: string; a: Record<string, Row[]>; b: Record<string, Row[]>; script: CrewDrawn[]; hiddenIds: string[];
    /** The second script, and the ids of the hidden pages that hold links (in one world each). */
    script2: CrewDrawn2[]; linkerIds: string[];
    /** Hidden pages given the searched words as title and summary (both worlds), and each world's crowd ahead of Featured. */
    variants: { titled: number; crowd: { a: number; b: number } };
    /** The third script (imports v1 and v2, home saves, Start here), from a stream of its own. */
    script3: CrewDrawn3[];
    /** The fourth script (path ticks, drafts, presence), and what each world seeded that no observer may read. */
    script4: CrewDrawn4[];
    w3b: { hiddenSteps: number; hiddenDrafts: number; strays: number; hiddenTicks: number };
}

export type CrewKind4 = 'tick' | 'complete' | 'draft' | 'discard' | 'beat' | 'end';
export interface CrewDrawn4 { actor: CrewActor; kind: CrewKind4; u: number[] }
const KINDS4: readonly CrewKind4[] = ['tick', 'tick', 'tick', 'complete', 'draft', 'draft', 'draft', 'discard', 'beat', 'beat', 'end'];
/** Stored clearances as the crew's seed gives them (seedClearances below): who reads a shared page of a class. */
const STORED_LEVEL: Record<number, number> = { [U.high]: 3, [U.owner]: 2, [KEEPER]: 1, [U.reader]: 1 };
const HOLDS_NOFORN = new Set<number>([U.high, KEEPER]);
const storedReads = (user: number, page: { level: number; noforn: boolean }): boolean =>
    (STORED_LEVEL[user] ?? 0) >= page.level && (!page.noforn || HOLDS_NOFORN.has(user));

/** The third script's actions. */
export type CrewKind3 = 'import' | 'home' | 'start';
export interface CrewDrawn3 { actor: CrewActor; kind: CrewKind3; u: number[] }
const KINDS3: readonly CrewKind3[] = ['import', 'import', 'import', 'home', 'home', 'start'];
/** Slugs the third script's files name that hidden pages hold, in one world or both (an unreadable slug is absent). */
const CREW_TWIN_SLUGS = ['twin-slug-one', 'twin-slug-two'] as const;

function crewHidden(r: () => number, tag: 'a' | 'b', shared: CrewShared[], apart: CrewShared[]): CrewHidden {
    const pages: HiddenPage[] = [];
    const markers: Row[] = [];
    const hiddenParents: string[] = [P.l3, P.alpha];
    const parents: Array<string | null> = [null, ...SEED_SHOWN, ...shared.map((s) => s.id), ...apart.map((s) => s.id)];
    const k = int(r(), 1, 8);
    for (let i = 0; i < k; i += 1) {
        const id = uuid(tag === 'a' ? '7a100000' : '7b100000', i + 1);
        const parent = r() < 0.25 ? pick(r(), hiddenParents) : pick(r(), parents);
        const caveat = r() < 0.3;
        pages.push({ id, parent, level: caveat ? int(r(), 0, 3) : 3, slug: `hidden-${tag}-${i}`, draw: r() });
        if (caveat) markers.push({ page_id: id, marker_id: MARK.alpha });
        hiddenParents.push(id);
    }
    const apartParent = new Map<string, string>(apart.map((s) => [s.id, pick(r(), hiddenParents)]));
    // The shared pages' stored orders: a strictly rising map per sibling set (ties kept), its start and spacing per world.
    const orders = new Map<string, number>();
    const sets = new Map<string, Array<{ id: string; base: number }>>();
    for (const s of shared) sets.set(s.parent ?? '', [...(sets.get(s.parent ?? '') ?? []), { id: s.id, base: s.base }]);
    for (const s of SEED_SHOWN) sets.set('', [...(sets.get('') ?? []), { id: s, base: 0 }]);
    for (const [, members] of sets) {
        const distinct = [...new Set(members.map((m) => m.base))].sort((x, y) => x - y);
        const at = new Map<number, number>();
        let cur = int(r(), 0, 2);
        for (const b of distinct) { at.set(b, cur); cur += 1 + int(r(), 0, 3); }
        for (const m of members) orders.set(m.id, at.get(m.base)!);
    }
    // The hidden pages above, between and onto them; the pages only under hidden parents anywhere.
    for (const p of pages) {
        const vals = (sets.get(p.parent ?? '') ?? []).map((m) => orders.get(m.id)!);
        const lo = vals.length ? Math.min(...vals) - 1 : 0;
        const hi = vals.length ? Math.max(...vals) + 2 : 3;
        orders.set(p.id, Math.floor(lo + p.draw * (hi - lo + 1)));
    }
    for (const id of [...apart.map((s) => s.id), P.child, P.l3, P.alpha]) orders.set(id, int(r(), 0, 9));
    return { pages, markers, apartParent, orders };
}

/** The crew's two worlds and its scripts for a seed. */
export function buildCrew(seed: number, org: string, steps = 16, steps2 = 12): CrewPair {
    const r = prng(seed);
    const shared: CrewShared[] = [];
    const parents: Array<string | null> = [null, null, P.open, P.source, P.bound];
    const n = int(r(), 3, 8);
    for (let i = 0; i < n; i += 1) {
        const id = uuid('6d000000', i + 1);
        const c = pick(r(), CREW_CLASSES);
        shared.push({ id, parent: pick(r(), parents), base: int(r(), 0, 3), title: pick(r(), TITLES), ...c });
        parents.push(id);
    }
    const apart: CrewShared[] = Array.from({ length: int(r(), 0, 2) }, (_v, i) => ({ id: uuid('6d100000', i + 1), parent: null, base: 0, title: pick(r(), TITLES), ...pick(r(), CREW_CLASSES) }));
    const kinds = ['create', 'create', 'move', 'reorder', 'reorder', 'reorder', 'delete', 'import'] as const;
    const script: CrewDrawn[] = Array.from({ length: steps }, () => {
        const actor = pick(r(), ['C', 'R2', 'K', 'W'] as const);
        let kind: CrewDrawn['kind'] = pick(r(), kinds);
        // The cleared writer never deletes or imports (its own view of slugs).
        if (actor === 'C' && (kind === 'delete' || kind === 'import')) kind = 'reorder';
        return { actor, kind, u: Array.from({ length: DRAWS }, () => r()) };
    });
    const hidA = crewHidden(prng(seed ^ 0x5bd1e995), 'a', shared, apart);
    const hidB = crewHidden(prng(seed ^ 0x27d4eb2f), 'b', shared, apart);
    // From a stream of its own: what the hidden pages link (the same in both worlds) and the second script.
    const r2 = prng(seed ^ 0x2545f491);
    const linkTargets = [...SEED_SHOWN, ...shared.map((s) => s.id)];
    // The live links are the same in both worlds (the withheld count); red words on hidden pages are each world's own.
    const specs: LinkSpec[] = Array.from({ length: int(r2(), 1, 4) }, () => ({ to: pick(r2(), linkTargets), label: null }));
    const script2: CrewDrawn2[] = Array.from({ length: steps2 }, () => {
        const actor = pick(r2(), ['C', 'R2', 'K', 'W'] as const);
        let kind = pick(r2(), KINDS2);
        // The cleared writer writes no page from Wanted (it would bind words on pages only it reads) and deletes nothing.
        if (actor === 'C' && (kind === 'wanted' || kind === 'delete')) kind = 'link';
        return { actor, kind, u: Array.from({ length: DRAWS }, () => r2()) };
    });
    const linkerIds: string[] = [];
    const variants: CrewPair['variants'] = { titled: 0, crowd: { a: 0, b: 0 } };
    // What the shared pages hold for the home and search, the same in both worlds (sections, a reference template, who wrote
    // them), and the home config's shared half.
    const rc = prng(seed ^ 0x3c6ef372);
    const sharedAll = [...shared, ...apart];
    const sharedExtra = sharedAll.map((s) => ({
        id: s.id, sections: rc() < 0.6 ? crewSections(rc, s.id) : [], reference: rc() < 0.3, checked: rc() < 0.4 ? `2026-0${int(rc(), 1, 9)}-01T00:00:00.000Z` : null,
        writers: Array.from({ length: int(rc(), 0, 2) }, () => ({ user: pick(rc(), CREW_USERS), at: `2026-0${int(rc(), 1, 9)}-0${int(rc(), 1, 9)}T00:00:00.000Z` })),
    }));
    const featuredShared = sharedAll.filter(() => rc() < 0.4).map((s) => s.id);
    const startHereShared = rc() < 0.5 && sharedAll.length > 0 ? pick(rc(), sharedAll).id : null;
    // From a stream of its own (no earlier draw moves): onboarding pages among the shared ones (the same in both worlds;
    // Start here takes only those) and among the hidden ones (each world's own), and the third script.
    const r3 = prng(seed ^ 0x6a09e667);
    const onboardingShared = new Set(sharedAll.filter(() => r3() < 0.35).map((s) => s.id));
    const script3: CrewDrawn3[] = Array.from({ length: 8 }, () => {
        const actor = pick(r3(), ['C', 'R2', 'K', 'W'] as const);
        return { actor, kind: pick(r3(), KINDS3), u: Array.from({ length: DRAWS }, () => r3()) };
    });
    // Each shared onboarding page's body (live links to shared pages and slots that hold a hidden page, the same number and
    // places in both worlds; each world fills the slots with its own hidden pages, repeats among them), the drafts each
    // observer already keeps (new pages', and of shared pages some of them may not read), their ticks on shared steps, and
    // the fourth script.
    const r4 = prng(seed ^ 0x243f6a88);
    const linkable = [...SEED_SHOWN, ...sharedAll.map((x) => x.id)];
    const pathSpecs = new Map<string, Array<string | null>>([...onboardingShared].map((id) => [id, Array.from({ length: int(r4(), 2, 6) }, () => (r4() < 0.4 ? null : pick(r4(), linkable)))]));
    const OBSERVER_USERS: Array<[CrewActor, number]> = [['W', U.reader], ['R2', U.owner], ['K', KEEPER]];
    const keptDrafts = OBSERVER_USERS.map(([, user]) => ({ user, fresh: int(r4(), 14, 19), ofShared: sharedAll.filter(() => r4() < 0.25).map((x) => x.id) }));
    const sharedTicks = OBSERVER_USERS.flatMap(([, user]) => [...pathSpecs].flatMap(([path, nodes]) => [...new Set(nodes.filter((x): x is string => x !== null && r4() < 0.4))].map((step) => ({ user, path, step }))));
    const script4: CrewDrawn4[] = Array.from({ length: 10 }, () => {
        const actor = pick(r4(), ['C', 'R2', 'K', 'W'] as const);
        return { actor, kind: pick(r4(), KINDS4), u: Array.from({ length: DRAWS }, () => r4()) };
    });
    const w3b: CrewPair['w3b'] = { hiddenSteps: 0, hiddenDrafts: 0, strays: 0, hiddenTicks: 0 };
    const seedOf = (h: CrewHidden, tag: 'a' | 'b'): Record<string, Row[]> => {
        const base = seedWiki(org);
        base.users = [...base.users, { id: KEEPER, organization_id: org, name: 'Keeper Eighteen', display_name: null, role_id: ROLE.member, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null }];
        for (const p of base.wiki_pages) if (p.organization_id === org && h.orders.has(p.id as string)) p.sort_order = h.orders.get(p.id as string);
        for (const s of [...shared, ...apart]) {
            base.wiki_pages.push(page(org, s.id, s.parent ?? h.apartParent.get(s.id) ?? null, s.title, s.level, h.orders.get(s.id)!, `${apart.includes(s) ? 'crew-apart' : 'crew'}-${s.id.slice(-4)}`));
            if (s.noforn) base.wiki_page_limiting_markers.push({ page_id: s.id, marker_id: MARK.noforn });
        }
        for (const p of h.pages) base.wiki_pages.push(page(org, p.id, p.parent, `Hidden ${p.id}`, p.level, h.orders.get(p.id)!, p.slug));
        base.wiki_page_limiting_markers = [...base.wiki_page_limiting_markers, ...h.markers];
        // One hidden page per link spec, only under hidden parents, its id, level, caveat, parent, order and date this
        // world's own; and marks on hidden pages, a number of this world's own.
        const rw = prng(seed ^ (tag === 'a' ? 0x68e31da4 : 0x1b873593));
        const parents = [P.l3, P.alpha, ...h.pages.map((p) => p.id)];
        // Red words on hidden pages: this world's own number and words (a reader's Wanted never counts or names them).
        const own = [...specs, ...Array.from({ length: int(rw(), 0, 4) }, () => ({ to: null, label: pick(rw(), [...TITLES, `Hidden words ${tag}`]) }))];
        own.forEach((s, i) => {
            const id = uuid(tag === 'a' ? '7a200000' : '7b200000', i + 1);
            linkerIds.push(id);
            const caveat = rw() < 0.5;
            const nid = `hid${tag}${i}xx`;
            const row = page(org, id, pick(rw(), parents), `Hidden linker ${id}`, caveat ? int(rw(), 0, 3) : 3, int(rw(), 0, 9), `hidden-linker-${tag}-${i}`);
            row.updated_at = `2026-0${int(rw(), 1, 9)}-1${int(rw(), 0, 9)}T00:00:00.000Z`;
            row.content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'wikilink', attrs: s.to ? { kind: 'page', id: s.to, nid } : { kind: 'page', nid, label: s.label } }] }] };
            base.wiki_pages.push(row);
            if (caveat) base.wiki_page_limiting_markers.push({ page_id: id, marker_id: MARK.alpha });
            base.wiki_page_links.push({ id: 1000 + i, organization_id: org, from_kind: 'page', from_page_id: id, from_id: id, nid, to_kind: 'page', to_id: s.to, label: s.label, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
        });
        const markKeys = new Set<string>();
        for (let i = 0, n = int(rw(), 0, 4); i < n; i += 1) {
            const m = { page_id: pick(rw(), parents), kind: pick(rw(), ['helped', 'stale']) };
            if (markKeys.has(`${m.page_id}:${m.kind}`)) continue;
            markKeys.add(`${m.page_id}:${m.kind}`);
            base.wiki_page_marks.push({ organization_id: org, ...m, user_id: U.high, reason: null, note: null, created_at: '2026-01-01T00:00:00Z' });
        }
        for (const p of base.wiki_pages) {
            const mine = base.wiki_page_marks.filter((m) => m.page_id === p.id);
            p.helped_count = mine.filter((m) => m.kind === 'helped').length;
            p.stale_count = mine.filter((m) => m.kind === 'stale').length;
        }
        // The shared pages' sections, template and writers (the same in both worlds); then this world's own: sections on hidden
        // pages holding the words searched for (twice, so ranked above the shared pages), hidden reference pages long unchecked,
        // hidden pages written by the crew (the most recent writing of all), and the home config naming hidden pages between the
        // shared ones and, when the shared half names none, a hidden Start here.
        const rh = prng(seed ^ (tag === 'a' ? 0x7f4a7c15 : 0x0e3779b9));
        base.wiki_page_sections = [];
        for (const x of sharedExtra) {
            const row = base.wiki_pages.find((p) => p.id === x.id)!;
            base.wiki_page_sections.push(...x.sections.map((s) => ({ organization_id: org, page_id: x.id, ...s, search_tsv: null })));
            if (x.reference) Object.assign(row, { template: 'reference', checked_at: x.checked });
            for (const w of x.writers) base.wiki_page_contributors.push({ organization_id: org, page_id: x.id, user_id: w.user, first_at: w.at, last_at: w.at, seeded: false });
        }
        const hiddenIds = base.wiki_pages.filter((p) => String(p.id).startsWith(tag === 'a' ? '7a' : '7b')).map((p) => String(p.id));
        for (const id of hiddenIds) {
            const row = base.wiki_pages.find((p) => p.id === id)!;
            if (rh() < 0.7) base.wiki_page_sections.push(...crewSections(rh, id).map((s) => ({ organization_id: org, page_id: id, ...s, body_text: `${s.body_text} ${s.body_text}`, search_tsv: null })));
            if (rh() < 0.3) Object.assign(row, { template: 'reference', created_at: '2025-01-01T00:00:00.000Z' });
            if (rh() < 0.5) base.wiki_page_contributors.push({ organization_id: org, page_id: id, user_id: pick(rh(), CREW_USERS), first_at: '2026-10-19T00:00:00.000Z', last_at: '2026-10-19T00:00:00.000Z', seeded: false });
        }
        const featured: string[] = [];
        for (const id of featuredShared) {
            if (hiddenIds.length > 0 && rh() < 0.5) featured.push(pick(rh(), hiddenIds));
            featured.push(id);
        }
        if (hiddenIds.length > 0 && rh() < 0.5) featured.push(pick(rh(), hiddenIds));
        const startHere = startHereShared ?? (hiddenIds.length > 0 && rh() < 0.7 ? pick(rh(), hiddenIds) : null);
        // About half the hidden pages carry the words searched for as their title and summary (the search's own-page match, 034's
        // cand second arm), each world its own; and in some worlds a crowd of hidden pages (more than Featured shows, past one
        // read chunk) sits AHEAD of every featured page in the stored config, under a hidden parent of its own (no sibling set
        // any observer or writer acts in).
        const rv = prng(seed ^ (tag === 'a' ? 0x5851f42d : 0x14057b7e));
        for (const id of hiddenIds) {
            if (rv() >= 0.5) continue;
            Object.assign(base.wiki_pages.find((p) => p.id === id)!, { title: pick(rv(), HIDDEN_WORDS), summary: pick(rv(), HIDDEN_WORDS) });
            variants.titled += 1;
        }
        const crowd: string[] = [];
        if (rv() < 0.35) {
            const prefix = tag === 'a' ? '7a300000' : '7b300000';
            const parent = uuid(prefix, 0xfff);
            base.wiki_pages.push(page(org, parent, P.l3, `Hidden crowd ${tag}`, 3, int(rv(), 0, 9), `hidden-crowd-${tag}`));
            for (let i = 0, n = int(rv(), 50, 120); i < n; i += 1) {
                const id = uuid(prefix, i + 1);
                base.wiki_pages.push(page(org, id, parent, `Hidden crowd ${tag} ${i}`, 3, i, `hidden-crowd-${tag}-${i}`));
                crowd.push(id);
            }
        }
        variants.crowd[tag] = crowd.length;
        base.settings = [{ organization_id: org, key: 'wikiHomeConfig', value: { featuredPageIds: [...crowd, ...featured], ...(startHere ? { startHerePageId: startHere } : {}) } }];
        // The onboarding pages (a reference page stays one); hidden ones each world's own, from its own stream.
        const ro = prng(seed ^ (tag === 'a' ? 0x3c6ef373 : 0x510e527f));
        for (const p of base.wiki_pages) {
            if (onboardingShared.has(p.id as string) && p.template !== 'reference') p.template = 'onboarding';
            else if (hiddenIds.includes(p.id as string) && p.template !== 'reference' && ro() < 0.4) p.template = 'onboarding';
        }
        // ... and hidden pages holding the slugs the third script's files name (each world its own number of them).
        for (const id of hiddenIds) if (ro() < 0.3) base.wiki_pages.find((p) => p.id === id)!.slug = pick(ro(), CREW_TWIN_SLUGS);
        // The shared paths' bodies and link rows (hidden slots filled from this world's own stream), the observers' drafts
        // (the same in both worlds) and this world's own; drafts of hidden pages, ticks on hidden steps and hidden paths, and
        // editor claims no observer may be shown (a member who may not read the page, the Client, the departed, or a claim
        // past 90 seconds).
        const rp = prng(seed ^ (tag === 'a' ? 0x85a308d3 : 0x13198a2e));
        const filled = new Map<string, string[]>();
        let rowId = 6000;
        for (const [pathId, nodes] of pathSpecs) {
            const row = base.wiki_pages.find((x) => x.id === pathId);
            if (!row || row.template !== 'onboarding') continue;
            const targets: string[] = [];
            const content = nodes.map((to, n) => {
                const target = to ?? pick(rp(), hiddenIds);
                if (to === null) w3b.hiddenSteps += 1;
                targets.push(target);
                const nid = `pth${pathId.slice(-4)}n${n}`;
                base.wiki_page_links.push({ id: rowId++, organization_id: org, from_kind: 'page', from_page_id: pathId, from_id: pathId, nid, to_kind: 'page', to_id: target, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' });
                return { type: 'wikilink', attrs: { kind: 'page', id: target, nid } };
            });
            row.content = { type: 'doc', content: [{ type: 'paragraph', content }] };
            filled.set(pathId, targets);
        }
        base.wiki_page_drafts = [];
        let draftN = 0;
        const draftRow = (user: number, pageId: string | null, title: string, savedAt: string, prefix = 'dd100000'): Row => ({
            id: uuid(prefix, ++draftN), organization_id: org, user_id: user, page_id: pageId, parent_page_id: null, title, template: 'plain',
            content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: title }] }] }, base_updated_at: null, saved_at: savedAt,
        });
        for (const k of keptDrafts) {
            for (let i = 0; i < k.fresh; i += 1) base.wiki_page_drafts.push(draftRow(k.user, null, `Kept ${k.user} ${i}`, `2026-09-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`));
            for (const pageId of k.ofShared) base.wiki_page_drafts.push(draftRow(k.user, pageId, `Of ${pageId.slice(-4)}`, '2026-08-01T00:00:00.000Z'));
        }
        const hiddenDrafted = new Set<string>();
        for (const [, user] of OBSERVER_USERS) {
            for (let i = 0, n = int(rp(), 0, 6); i < n; i += 1) {
                const pageId = pick(rp(), hiddenIds);
                if (hiddenDrafted.has(`${user}:${pageId}`)) continue;
                hiddenDrafted.add(`${user}:${pageId}`);
                base.wiki_page_drafts.push(draftRow(user, pageId, `Hidden draft ${tag}`, `2026-10-${String(int(rp(), 1, 19)).padStart(2, '0')}T00:00:00.000Z`, tag === 'a' ? 'dda00000' : 'ddb00000'));
                w3b.hiddenDrafts += 1;
            }
        }
        base.wiki_path_progress = sharedTicks.filter((t) => filled.has(t.path)).map((t) => ({ organization_id: org, user_id: t.user, path_page_id: t.path, step_page_id: t.step, completed_at: '2026-10-01T00:00:00.000Z' }));
        const tickKeys = new Set(base.wiki_path_progress.map((t) => `${String(t.user_id)}:${String(t.path_page_id)}:${String(t.step_page_id)}`));
        const tick = (user: number, path: string, step: string) => {
            const key = `${user}:${path}:${step}`;
            if (tickKeys.has(key)) return;
            tickKeys.add(key);
            base.wiki_path_progress.push({ organization_id: org, user_id: user, path_page_id: path, step_page_id: step, completed_at: '2026-10-02T00:00:00.000Z' });
            w3b.hiddenTicks += 1;
        };
        const hiddenPaths = hiddenIds.filter((id) => base.wiki_pages.find((x) => x.id === id)?.template === 'onboarding');
        for (const [, user] of OBSERVER_USERS) {
            for (const [pathId, targets] of filled) for (const [n, to] of (pathSpecs.get(pathId) ?? []).entries()) if (to === null && rp() < 0.5) tick(user, pathId, targets[n]);
            for (const pathId of hiddenPaths) if (rp() < 0.4) tick(user, pathId, pathId);
        }
        const LIVE = '2026-10-20T11:59:50.000Z';
        const STALE = '2026-10-20T11:55:00.000Z';
        base.wiki_page_edit_claims = [];
        for (const x of sharedAll) {
            if (rp() >= 0.5) continue;
            for (const user of [U.reader, U.owner, KEEPER, U.high, U.client, U.departed]) {
                if (rp() >= 0.4) continue;
                const outsider = user === U.client || user === U.departed || !storedReads(user, x);
                base.wiki_page_edit_claims.push({ organization_id: org, page_id: x.id, user_id: user, heartbeat_at: outsider && rp() < 0.7 ? LIVE : STALE });
                w3b.strays += 1;
            }
        }
        for (const id of hiddenIds) if (rp() < 0.3) base.wiki_page_edit_claims.push({ organization_id: org, page_id: id, user_id: pick(rp(), [U.reader, U.owner, KEEPER, U.high]), heartbeat_at: LIVE });
        // The stored clearances the out-of-date notice's audience reads (the crew's viewers, as stored).
        return seedClearances(base, org, { [U.high]: 3, [U.owner]: 2, [KEEPER]: 1, [U.reader]: 1 }, { [U.high]: [MARK.noforn, MARK.alpha], [KEEPER]: [MARK.noforn] });
    };
    const a = seedOf(hidA, 'a');
    const b = seedOf(hidB, 'b');
    return { org, a, b, script, hiddenIds: [...hidA.pages, ...hidB.pages].map((p) => p.id), script2, linkerIds, variants, script3, script4, w3b };
}

/** What the crew run tallies, so its test can show it is not vacuous. */
export interface CrewTally {
    accepted: Map<string, number>; refused: Map<string, number>; tiedReorders: number; onlyR2: number; onlyK: number;
    /** Notices sent, resolves by resolver, withheld counts seen above 0, pages written from Wanted that bound a link, Wanted entries seen. */
    notices: number; resolves: Map<string, number>; withheld: number; binds: number; wanted: number; flaggedSeen: number;
    /** Search hits seen (in a section), searches cut, and home blocks seen holding something. */
    searchHits: number; sectionHits: number; searchCut: number; home: Map<string, number>;
    w3: { v1: number; v2: number; homeApplied: number; homeNotApplied: number; remapped: number; red: number; startShown: number };
    /** Path views with steps and with a tick an observer saw, editors shown, drafts each observer was shown. */
    w3b: { pathsSeen: number; ticksSeen: number; editorsShown: number; draftsShown: number };
}
export const crewTally = (): CrewTally => ({
    accepted: new Map(), refused: new Map(), tiedReorders: 0, onlyR2: 0, onlyK: 0, notices: 0, resolves: new Map(), withheld: 0, binds: 0, wanted: 0, flaggedSeen: 0,
    searchHits: 0, sectionHits: 0, searchCut: 0, home: new Map(),
    w3: { v1: 0, v2: 0, homeApplied: 0, homeNotApplied: 0, remapped: 0, red: 0, startShown: 0 },
    w3b: { pathsSeen: 0, ticksSeen: 0, editorsShown: 0, draftsShown: 0 },
});

/** The words each observer searches for after every step, two hits a search (so a cut is seen). */
export const CREW_SEARCHES = ['briefing', 'annex', 'zulu notes'] as const;
/** A hidden page's title and summary, each holding words of CREW_SEARCHES. */
const HIDDEN_WORDS = ['Briefing plan', 'annex route', 'Zulu notes kit', 'briefing annex', 'zulu notes'] as const;
const CREW_USERS = [U.high, U.owner, KEEPER, U.reader];
/** A page's sections: the words before the first heading, and a heading with words, drawn from the titles' words. */
function crewSections(r: () => number, id: string): Array<{ ord: number; heading_id: string | null; heading: string | null; body_text: string }> {
    const said = () => `${pick(r(), TITLES)} ${pick(r(), ['plan', 'route', 'notes', 'kit'])}`;
    return [
        { ord: 0, heading_id: null, heading: null, body_text: `Words of ${id.slice(-4)}: ${said()}.` },
        { ord: 1, heading_id: `h${int(r(), 1, 3)}`, heading: pick(r(), TITLES), body_text: `${said()} and ${said()}.` },
    ];
}

/** Each observer's home and searches, recorded and tallied. */
async function homeAndSearch(org: string, step: number, out: Observed[], tally: CrewTally | undefined, prefix = '') {
    for (const o of CREW_OBSERVERS) {
        const who = crewViewer(o, org);
        const home = await answer(() => readWikiHome(org, who));
        out.push({ step, action: `${prefix}home as ${o}`, out: home });
        if (tally) {
            const v = (home as { ok?: WikiHomeView }).ok;
            for (const [k, b] of Object.entries(v ?? {}) as Array<[string, { state: string; data?: unknown }]>) {
                const d = b.data;
                const full = Array.isArray(d) ? d.length > 0 : d && typeof d === 'object'
                    ? Object.values(d as Record<string, unknown>).some((x) => (Array.isArray(x) ? x.length > 0 : typeof x === 'string'))
                    : false;
                if (b.state === 'ok' && full) tally.home.set(k, (tally.home.get(k) ?? 0) + 1);
            }
        }
        for (const q of CREW_SEARCHES) {
            const got = await answer(() => searchWikiPages(org, who, q, { limit: 2 }));
            out.push({ step, action: `${prefix}search "${q}" as ${o}`, out: got });
            const v = (got as { ok?: WikiSearchResult }).ok;
            if (tally && v) {
                tally.searchHits += v.pages.length;
                tally.sectionHits += v.pages.filter((x) => x.headingId !== null).length;
                if (v.truncated) tally.searchCut += 1;
            }
        }
    }
}

/** Every Wanted entry a reader is shown, walked a page of two at a time (the cursor's walk is itself observed). */
async function walkWanted(org: string, who: ReturnType<typeof crewViewer>): Promise<{ entries: WikiWantedEntry[]; pages: number }> {
    const entries: WikiWantedEntry[] = [];
    let after: WikiWantedCursor | null = null;
    for (let n = 1; n <= 80; n += 1) {
        const got = await readWikiWanted(org, who, after, 2);
        entries.push(...got.entries);
        if (!got.next) return { entries, pages: n };
        const c = decodeWantedCursor(got.next);
        if (c === null || c === 'bad') throw new Error('Wanted answered a cursor it cannot read');
        after = c;
    }
    throw new Error('Wanted did not end');
}

/** Linked from walked one source at a time (the keyset cursor), with the withheld count each page answered. */
async function walkBacklinks(org: string, who: ReturnType<typeof crewViewer>, id: string): Promise<unknown> {
    const ids: string[] = [];
    const withheld: number[] = [];
    let after: IntelKeyset | null = null;
    for (let n = 0; n < 60; n += 1) {
        const got = await readWikiBacklinks(org, who, id, after, 1);
        if (!got) return null;
        ids.push(...got.items.map((x) => x.id));
        withheld.push(got.withheld);
        if (!got.next) return { ids, withheld };
        const c = decodeKeyset(got.next);
        if (c === null || c === 'bad') throw new Error('Linked from answered a cursor it cannot read');
        after = c;
    }
    throw new Error('Linked from did not end');
}

/** Run the crew's script in one world, recording every writer's answer and every observer's tree after each step. */
export async function runCrew(pair: CrewPair, which: 'a' | 'b', harness: Harness, tally?: CrewTally): Promise<Observed[]> {
    harness.reset();
    const world = makeWorld(which === 'a' ? pair.a : pair.b);
    harness.use(world);
    const { org } = pair;
    const out: Observed[] = [];
    const created: string[] = [];
    const seen = new Map<string, WikiPage[]>();
    const tree = async (who: CrewActor) => (await getWikiPages(org, crewViewer(who, org))).pages;
    const look = async (step: number) => {
        for (const o of CREW_OBSERVERS) {
            const pages = await tree(o);
            seen.set(o, pages);
            out.push({ step, action: `tree as ${o}`, out: pages.map((p) => [p.id, p.parentPageId, p.sortOrder, p.elsewhere ?? false, p.title, p.flagged ?? false]) });
            if (tally) tally.flaggedSeen += pages.filter((p) => p.flagged).length;
        }
    };
    await look(-1);
    for (const [step, d] of pair.script.entries()) {
        const u = d.u;
        const who = crewViewer(d.actor, org);
        const user = crewUser[d.actor];
        const view = await tree(d.actor);
        // Every page some observer may read (the same set in both worlds).
        const shared = [...new Set(CREW_OBSERVERS.flatMap((o) => (seen.get(o) ?? []).map((p) => p.id)))];
        const sharedSet = new Set(shared);
        const cleared = d.actor === 'C';
        const targets = cleared ? [null, ...shared] : [null, ...view.map((p) => p.id), ...created, ...(u[9] < 0.15 ? pair.hiddenIds.slice(0, 2) : [])];
        let action: string = `${d.actor} ${d.kind}`;
        let result: unknown;
        switch (d.kind) {
            case 'create': {
                const parent = pick(u[0], targets);
                const level = cleared ? int(u[2], 0, 3) : int(u[2], 0, CREW_LEVEL[d.actor]);
                const markerIds = cleared ? (u[3] < 0.2 ? [MARK.noforn] : u[3] < 0.3 ? [MARK.alpha] : []) : (u[3] < (d.actor === 'K' ? 0.4 : 0.05) ? [MARK.noforn] : []);
                action += ` under ${String(parent)} at ${level} ${markerIds.join(',')}`;
                result = await answer(async () => {
                    const made = await createWikiPage({ title: pick(u[1], TITLES), parentPageId: parent, classificationLevel: level, markerIds, content: EMPTY }, user, org, who);
                    created.push(made.id);
                    return made;
                });
                break;
            }
            case 'move': {
                const pool = cleared ? shared : [...created, ...view.map((p) => p.id)];
                if (pool.length === 0) { result = { skipped: true }; break; }
                const id = pick(u[0], pool);
                const parent = pick(u[1], targets);
                action += ` ${id} under ${String(parent)}`;
                result = await answer(() => updateWikiPage(id, { overwrite: true, parentPageId: parent }, user, org, who));
                break;
            }
            case 'reorder': {
                const sub = prng(Math.floor(u[2] * 2 ** 32));
                let pairs: Array<{ id: string; sortOrder: number }>;
                if (cleared) {
                    // A group some observer is shown in their tree (its whole chain readable to them, so the same in both
                    // worlds); C's own siblings there in C's order, the shared pages permuted among the places they hold and
                    // every other page kept in its place.
                    const keys = [...new Set(CREW_OBSERVERS.flatMap((o) => (seen.get(o) ?? []).filter((p) => !p.elsewhere).map((p) => p.parentPageId ?? '')))].sort();
                    if (keys.length === 0) { result = { skipped: true }; break; }
                    const key = pick(u[0], keys);
                    const sibs = view.filter((p) => !p.elsewhere && (p.parentPageId ?? '') === key);
                    const places = sibs.flatMap((p, n) => (sharedSet.has(p.id) ? [n] : []));
                    const mixed = places.map((n) => sibs[n]).map((p) => ({ p, k: sub() })).sort((x, y) => x.k - y.k).map((x) => x.p);
                    const arranged = [...sibs];
                    places.forEach((n, j) => { arranged[n] = mixed[j]; });
                    pairs = arranged.map((p, n) => ({ id: p.id, sortOrder: n }));
                    action += ` under ${key || 'top'}: ${mixed.map((p) => p.id.slice(-4)).join(',')}`;
                } else {
                    const groups = new Map<string, WikiPage[]>();
                    for (const p of view) {
                        const key = p.elsewhere ? 'apart' : (p.parentPageId ?? 'top');
                        groups.set(key, [...(groups.get(key) ?? []), p]);
                    }
                    const keys = [...groups.keys()].sort();
                    if (keys.length === 0) { result = { skipped: true }; break; }
                    const key = pick(u[0], keys);
                    const sibs = groups.get(key)!;
                    if (key !== 'apart' && new Set(sibs.map((p) => p.sortOrder)).size < sibs.length && tally) tally.tiedReorders += 1;
                    if (u[1] < 0.4) pairs = [{ id: pick(sub(), sibs).id, sortOrder: int(sub(), 0, sibs.length) }];
                    else if (u[1] < 0.9) pairs = [...sibs].map((p) => ({ p, k: sub() })).sort((x, y) => x.k - y.k).map((x, n) => ({ id: x.p.id, sortOrder: n }));
                    else pairs = [{ id: pick(sub(), sibs).id, sortOrder: 0 }, { id: pick(sub(), view).id, sortOrder: 1 }];
                    const once = new Set<string>();
                    pairs = pairs.filter((x) => (once.has(x.id) ? false : (once.add(x.id), true)));
                    action += ` ${pairs.length} under ${key}`;
                }
                result = await answer(() => reorderWikiPages(pairs, org, who));
                break;
            }
            case 'delete': {
                // Only a page made in this run.
                if (created.length === 0) { result = { skipped: true }; break; }
                const id = pick(u[0], created);
                action += ` ${id}`;
                result = await answer(() => deleteWikiPage(id, org, who));
                break;
            }
            case 'import': {
                const mode = pick(u[0], ['skip', 'overwrite', 'new'] as WikiImportMode[]);
                let pages: WikiExportPage[];
                if (u[1] < 0.5) {
                    // A few pages of the writer's own export, retitled; the second put under the first (a move, on overwrite).
                    const all = (await exportWikiPages(org, who)).pages;
                    const from = int(u[2], 0, Math.max(0, all.length - 1));
                    pages = all.slice(from, from + 3).map((p) => ({ ...p, title: `${p.title} again` }));
                    if (pages.length > 1 && u[4] < 0.6) pages[1] = { ...pages[1], parentPageId: pages[0].id };
                } else {
                    const k = int(u[2], 1, 3);
                    pages = Array.from({ length: k }, (_v, i) => ({
                        id: `b-${i}`, parentPageId: i > 0 && u[4] < 0.5 ? `b-${i - 1}` : null, title: pick(u[5 + i], TITLES), slug: `crew-import-${step}-${i}`,
                        content: EMPTY, classificationLevel: int(u[3], 0, CREW_LEVEL[d.actor]), sortOrder: k - i, markerNames: [],
                    }));
                }
                action += ` ${mode} ${pages.length}`;
                const bundle: WikiExportBundle = { version: u[1] < 0.5 ? 2 : 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null, pages };
                result = await answer(() => importWikiPages(bundle, mode, false, user, org, who));
                break;
            }
        }
        if (tally) {
            const o = result as { ok?: unknown; refused?: string; skipped?: boolean };
            if (o.refused !== undefined) tally.refused.set(`${d.actor} ${d.kind}: ${o.refused}`, (tally.refused.get(`${d.actor} ${d.kind}: ${o.refused}`) ?? 0) + 1);
            else if (!o.skipped) tally.accepted.set(`${d.actor} ${d.kind}`, (tally.accepted.get(`${d.actor} ${d.kind}`) ?? 0) + 1);
        }
        out.push({ step, action, out: result });
        await look(step);
        if (tally) {
            const ids = (o: string) => new Set((seen.get(o) ?? []).map((p) => p.id));
            const w = ids('W');
            tally.onlyR2 += [...ids('R2')].filter((x) => !w.has(x)).length;
            tally.onlyK += [...ids('K')].filter((x) => !w.has(x)).length;
        }
    }
    await runCrewW2(pair, harness, out, created, seen, tree, look, tally);
    await runCrewW3(pair, world, harness, out, created, seen, tree, look, tally);
    await runCrewW3b(pair, harness, out, created, seen, tree, look, tally);
    for (const o of CREW_OBSERVERS) out.push({ step: pair.script.length, action: `export as ${o}`, out: await answer(() => exportWikiPages(org, crewViewer(o, org))) });
    return out;
}

// ── marks, the out-of-date notice, Wanted, Linked from ───────────────────────────────────────────
// The crew links pages (live to pages they see, red words, and pages they may not read), marks them helped and out of date,
// takes marks back, marks pages checked, writes pages from their own Wanted and deletes pages they made. After each step
// every observer's Wanted (walked two entries a page), the page as each observer reads it for the pages the step touched
// and two more (its counts and own marks, Linked from with its withheld count, an editor's reasons, its body's links, or
// the one 404), and every notice and resolve the step sent (to whom, the words, the subject) are recorded; at the end every
// page in every observer's tree, and Linked from walked one source a page. Hidden pages hold links in both worlds: the SAME
// number link each shared page, every other fact about them each world's own; and red words of each world's own number and
// wording, which no observer's Wanted may count or name. The cleared writer C acts only on pages some observer reads, links
// only those, and writes nothing from Wanted (a binding it made would reach words only it reads).

async function runCrewW2(
    pair: CrewPair, harness: Harness, out: Observed[], created: string[], seen: Map<string, WikiPage[]>,
    tree: (who: CrewActor) => Promise<WikiPage[]>, look: (step: number) => Promise<void>, tally?: CrewTally,
): Promise<void> {
    const { org } = pair;
    const noticed = (step: number, action: string) => {
        const sent = (harness.drain?.() ?? []) as Array<{ fn: string; args: Record<string, unknown> }>;
        if (tally) {
            for (const c of sent) {
                if (c.fn === 'notify') tally.notices += 1;
                else {
                    const by = c.args.resolvedBy as { by: string; reason?: string };
                    const key = by.by === 'user' ? 'user' : String(by.reason);
                    tally.resolves.set(key, (tally.resolves.get(key) ?? 0) + 1);
                }
            }
        }
        out.push({ step, action, out: settled(sent) });
    };
    noticed(pair.script.length, 'notices of the W1 script');
    const shownTo = () => [...new Set(CREW_OBSERVERS.flatMap((o) => (seen.get(o) ?? []).map((p) => p.id)))];
    const observe = async (step: number, focus: readonly string[]) => {
        for (const o of CREW_OBSERVERS) {
            const who = crewViewer(o, org);
            const wanted = await answer(() => walkWanted(org, who));
            if (tally) tally.wanted += ((wanted as { ok?: { entries: unknown[] } }).ok?.entries ?? []).length;
            out.push({ step, action: `wanted as ${o}`, out: wanted });
            for (const id of focus) {
                const got = await answer(() => getWikiPageDetail(org, who, id));
                const d = (got as { ok?: WikiPageDetail | null }).ok;
                if (tally && d?.linkedFrom && d.linkedFrom.withheld > 0) tally.withheld += 1;
                out.push({ step, action: `page ${id} as ${o}`, out: got });
            }
        }
        await homeAndSearch(org, step, out, tally);
        noticed(step, 'notices');
    };
    const base2 = pair.script.length + 1;
    const marked = new Map<CrewActor, Array<{ id: string; kind: 'stale' | 'helped' }>>();
    for (const [i, d] of pair.script2.entries()) {
        const step = base2 + i;
        const u = d.u;
        const who = crewViewer(d.actor, org);
        const user = crewUser[d.actor];
        const view = await tree(d.actor);
        const shared = shownTo();
        const cleared = d.actor === 'C';
        // C acts only on pages some observer reads (so its act is the same in both worlds); the others on their own view,
        // what was made in the run and, now and then, a page they may not read (one world's linker page).
        const pool = cleared ? shared : [...view.map((p) => p.id), ...created, ...(u[9] < 0.15 ? pair.linkerIds.slice(-2) : [])];
        const focus = new Set<string>();
        let action = `${d.actor} ${d.kind}`;
        let result: unknown;
        if (pool.length === 0 && d.kind !== 'wanted') result = { skipped: true };
        else {
            switch (d.kind) {
                case 'link': {
                    const id = pick(u[0], pool);
                    const targets = cleared ? shared : [...view.map((p) => p.id), ...created, ...pair.linkerIds.slice(-2)];
                    const nodes = Array.from({ length: int(u[1], 1, 3) }, (_v, j) => {
                        const nid = `w2s${step}n${j}x`;
                        return u[2 + j] < 0.4 || targets.length === 0
                            ? { type: 'wikilink', attrs: { kind: 'page', nid, label: pick(u[5 + j], TITLES) } }
                            : { type: 'wikilink', attrs: { kind: 'page', id: pick(u[5 + j], targets), nid, label: pick(u[8], TITLES) } };
                    });
                    focus.add(id);
                    for (const n of nodes) if ('id' in n.attrs && n.attrs.id) focus.add(n.attrs.id);
                    action += ` ${id}: ${nodes.map((n) => ('id' in n.attrs ? n.attrs.id : `red ${n.attrs.label}`)).join(', ')}`;
                    result = await answer(() => updateWikiPage(id, { overwrite: true, content: { type: 'doc', content: [{ type: 'paragraph', content: nodes }] } }, user, org, who));
                    break;
                }
                case 'mark': case 'unmark': {
                    // A withdrawal mostly takes back a mark the actor made in this run.
                    const own = d.kind === 'unmark' && u[7] < 0.8 ? (marked.get(d.actor) ?? []) : [];
                    const pickedOwn = own.length > 0 ? pick(u[0], own) : null;
                    const id = pickedOwn ? pickedOwn.id : pick(u[0], pool);
                    const kind = pickedOwn ? pickedOwn.kind : u[1] < 0.6 ? 'stale' : 'helped';
                    if (d.kind === 'mark') marked.set(d.actor, [...(marked.get(d.actor) ?? []), { id, kind }]);
                    focus.add(id);
                    action += ` ${kind} ${id}`;
                    result = await answer(() => (d.kind === 'mark'
                        ? markWikiPage(org, who, user, { pageId: id, kind, reason: u[2] < 0.3 ? null : pick(u[3], ['game_changed', 'not_how_we_do_it', 'specific']), note: u[4] < 0.3 ? `Note ${step}` : null })
                        : unmarkWikiPage(org, who, user, { pageId: id, kind })));
                    break;
                }
                case 'checked': {
                    const id = pick(u[0], pool);
                    focus.add(id);
                    action += ` ${id}`;
                    result = await answer(() => markWikiPageChecked(org, who, user, { pageId: id }));
                    break;
                }
                case 'wanted': {
                    // A writer reads their own Wanted and writes a page from one of its words (else from words of their own).
                    const mine = await walkWanted(org, who);
                    const entry = mine.entries.length > 0 ? pick(u[0], mine.entries) : null;
                    const label = entry ? entry.label : pick(u[0], TITLES);
                    for (const s of entry?.sources ?? []) focus.add(s.id);
                    const level = int(u[2], 0, CREW_LEVEL[d.actor]);
                    const markerIds = d.actor === 'K' && u[3] < 0.4 ? [MARK.noforn] : [];
                    const parent = u[4] < 0.6 ? null : pick(u[5], [...view.map((p) => p.id), ...created]);
                    action += ` "${label}" at ${level} ${markerIds.join(',')} under ${String(parent)}`;
                    result = await answer(async () => {
                        const made = await createWikiPage({ title: label, parentPageId: parent, classificationLevel: level, markerIds, content: EMPTY, fromWanted: label }, user, org, who);
                        created.push(made.id);
                        focus.add(made.id);
                        if (tally && ((await readWikiBacklinks(org, who, made.id))?.items.length ?? 0) > 0) tally.binds += 1;
                        return made;
                    });
                    break;
                }
                case 'delete': {
                    if (created.length === 0) { result = { skipped: true }; break; }
                    const id = pick(u[0], created);
                    action += ` ${id}`;
                    result = await answer(() => deleteWikiPage(id, org, who));
                    break;
                }
            }
        }
        if (tally) {
            const o = result as { refused?: string; skipped?: boolean };
            const key = `W2 ${d.kind}${o.refused !== undefined ? `: ${o.refused}` : ''}`;
            if (o.refused !== undefined) tally.refused.set(key, (tally.refused.get(key) ?? 0) + 1);
            else if (!o.skipped) tally.accepted.set(key, (tally.accepted.get(key) ?? 0) + 1);
        }
        out.push({ step, action, out: result });
        await look(step);
        if (shared.length > 0) { focus.add(pick(u[9], shared)); focus.add(pick(u[8], shared)); }
        await observe(step, [...focus]);
    }
    // Last, every page in every observer's tree as they read it, and Linked from walked for those that are linked.
    const end = base2 + pair.script2.length;
    for (const o of CREW_OBSERVERS) {
        const who = crewViewer(o, org);
        out.push({ step: end, action: `final wanted as ${o}`, out: await answer(() => walkWanted(org, who)) });
        for (const p of await tree(o)) {
            const got = await answer(() => getWikiPageDetail(org, who, p.id));
            out.push({ step: end, action: `final page ${p.id} as ${o}`, out: got });
            const d = (got as { ok?: WikiPageDetail | null }).ok;
            if (d?.linkedFrom && (d.linkedFrom.items.length > 1 || d.linkedFrom.withheld > 0)) {
                out.push({ step: end, action: `final linked from ${p.id} as ${o}`, out: await answer(() => walkBacklinks(org, who, p.id)) });
            }
        }
    }
    await homeAndSearch(org, end, out, tally, 'final ');
    noticed(end, 'final notices');
}

// ── Imports of v1 and v2 bundles, the home save, Start here ────────────────────────────────────
// A writer imports a bundle: pages of their own export (v2: caveat codes, the template), edited, or made up (some naming
// Noforn by its code, which K and C hold, some a caveat nobody holds, some onboarding), as v1 (names only) or v2, in each
// mode, with links among the file's pages, to shared pages and to hidden pages' ids (one world's), red words and withheld
// nodes, and (not C) a home config naming the file's pages, shared and hidden ids and a Start here. A writer saves the
// home: their own copy back untouched, or a list from their view with now and then a hidden id, another org's or a non-id,
// and a Start here from their view, a hidden id, null or nothing; or sets Start here alone (as a client sends it: their
// copy with the one key changed). After each step every observer's tree, home, the home config as `main` gives it, the Wiki
// tools' figure, every page the step made as each reads it, and every notice or resolve; at the end every observer's
// Wanted, every page they read, the home and searches. C (who reads the hidden pages) imports only made-up pages, as new,
// linking among them and to shared pages, never with a home config, and saves the home from shared pages only.

async function runCrewW3(
    pair: CrewPair, world: World, harness: Harness, out: Observed[], created: string[], seen: Map<string, WikiPage[]>,
    tree: (who: CrewActor) => Promise<WikiPage[]>, look: (step: number) => Promise<void>, tally?: CrewTally,
): Promise<void> {
    const { org } = pair;
    const shownTo = () => [...new Set(CREW_OBSERVERS.flatMap((o) => (seen.get(o) ?? []).map((p) => p.id)))];
    const storedHome = (): Record<string, unknown> =>
        ((world.tables.settings ?? []).find((s) => s.organization_id === org && s.key === 'wikiHomeConfig')?.value as Record<string, unknown> | undefined) ?? {};
    /** The home config as `main` gives this writer (their copy: what a client sends back). */
    const copyOf = async (who: ReturnType<typeof crewViewer>) => wikiHomeForReader(org, who, storedHome());
    const base3 = pair.script.length + pair.script2.length + 2;
    for (const [i, d] of pair.script3.entries()) {
        const step = base3 + i;
        const u = d.u;
        const sub = prng(Math.floor(u[0] * 2 ** 32));
        const who = crewViewer(d.actor, org);
        const user = crewUser[d.actor];
        const cleared = d.actor === 'C';
        const view = await tree(d.actor);
        const shared = shownTo();
        // C acts only on pages some observer reads; the others on their own view and what the run made.
        const pool = cleared ? shared : [...new Set([...view.map((p) => p.id), ...created])];
        const before = new Set(world.tables.wiki_pages.map((p) => p.id as string));
        let action = `W3 ${d.actor} ${d.kind}`;
        let result: unknown;
        switch (d.kind) {
            case 'import': {
                const mode: WikiImportMode = cleared ? 'new' : pick(sub(), ['skip', 'overwrite', 'new'] as const);
                const fileId = (n: number) => uuid(`6f${(step % 256).toString(16).padStart(2, '0')}0000`, n);
                let pages: WikiExportPage[];
                if (!cleared && sub() < 0.5) {
                    const all = (await exportWikiPages(org, who)).pages;
                    const from = int(sub(), 0, Math.max(0, all.length - 1));
                    pages = all.slice(from, from + int(sub(), 1, 4)).map((p) => ({ ...p, title: sub() < 0.5 ? `${p.title} again` : p.title, slug: sub() < 0.2 ? pick(sub(), CREW_TWIN_SLUGS) : p.slug }));
                } else {
                    const k = int(sub(), 1, 3);
                    pages = Array.from({ length: k }, (_v, n) => {
                        const c = sub();
                        return {
                            id: fileId(n + 1), parentPageId: n > 0 && sub() < 0.4 ? fileId(n) : null, title: pick(sub(), TITLES),
                            slug: sub() < 0.4 ? pick(sub(), CREW_TWIN_SLUGS) : `crew-w3-${step}-${n}`,
                            content: EMPTY, classificationLevel: int(sub(), 0, CREW_LEVEL[d.actor]), sortOrder: k - n,
                            caveats: c < 0.25 ? [{ code: 'NOFORN', name: 'Noforn' }] : c < 0.33 ? [{ code: 'ZULU', name: 'Zulu' }] : [],
                            template: sub() < 0.4 ? 'onboarding' as const : 'plain' as const,
                        };
                    });
                }
                const ids = pages.map((p) => p.id);
                const targets = [...ids, ...shared, ...(cleared ? [] : pair.hiddenIds.slice(0, 2))];
                pages = pages.map((p, n) => (sub() < 0.6 && targets.length > 0 ? {
                    ...p,
                    content: { type: 'doc', content: [{ type: 'paragraph', content: Array.from({ length: int(sub(), 1, 3) }, (_v, j) => {
                        const r = sub();
                        const nid = `w3s${step}p${n}n${j}`;
                        if (r < 0.15) return { type: 'wikilink', attrs: { kind: 'page', nid } };
                        if (r < 0.3) return { type: 'wikilink', attrs: { kind: 'page', nid, label: pick(sub(), TITLES) } };
                        return { type: 'wikilink', attrs: { kind: 'page', id: pick(sub(), targets), nid, title: pick(sub(), TITLES) } };
                    }) }] },
                } : p));
                const version: 1 | 2 = sub() < 0.3 ? 1 : 2;
                if (version === 1) pages = pages.map(({ caveats, template: _t, ...p }) => ({ ...p, markerNames: (caveats ?? []).map((c) => c.name) }));
                const withHome = !cleared && sub() < 0.5;
                const some = (list: readonly string[], p: number) => list.filter(() => sub() < p);
                const wikiHomeConfig = withHome ? {
                    featuredPageIds: [...some(ids, 0.6), ...some(shared, 0.3), ...some(pair.hiddenIds.slice(0, 3), 0.3)],
                    ...(sub() < 0.6 ? { startHerePageId: pick(sub(), [...ids, ...shared, ...pair.hiddenIds.slice(0, 2)]) } : {}),
                    hideRecentlyUpdated: false,
                } : null;
                action += ` v${version} ${mode} ${pages.length}${withHome ? ' with the home' : ''}`;
                const bundle: WikiExportBundle = { version, exportedAt: '2026-10-21T00:00:00Z', sourceOrg: { id: 'crew-source', name: 'Crew' }, wikiHomeConfig, pages };
                result = await answer(() => importWikiPages(bundle, mode, withHome, user, org, who));
                const ok = (result as { ok?: WikiImportResult }).ok;
                if (tally && ok) {
                    tally.w3[version === 1 ? 'v1' : 'v2'] += 1;
                    if (ok.homeConfigApplied === true) tally.w3.homeApplied += 1;
                    if (ok.homeConfigApplied === false) tally.w3.homeNotApplied += 1;
                }
                break;
            }
            case 'home': {
                const mine = await copyOf(who);
                let config: Record<string, unknown>;
                if (u[1] < 0.25) {
                    config = { ...mine, hideRecentlyUpdated: u[2] < 0.5 };
                    action += ' its copy back';
                } else {
                    const list = pool.filter(() => sub() < 0.35);
                    if (!cleared && sub() < 0.2) list.splice(int(sub(), 0, list.length), 0, pick(sub(), pair.hiddenIds));
                    if (!cleared && sub() < 0.1) list.push(pick(sub(), [P.foreign, P.missing, 'not-a-page']));
                    config = { ...mine, featuredPageIds: list };
                    const s = sub();
                    if (s < 0.3) delete config.startHerePageId;
                    else if (s < 0.45) config.startHerePageId = null;
                    else if (s < 0.6 && !cleared) config.startHerePageId = pick(sub(), pair.hiddenIds);
                    else if (pool.length > 0) config.startHerePageId = pick(sub(), pool);
                    action += ` ${list.join(',')} start ${String(config.startHerePageId)}`;
                }
                result = await answer(() => updateWikiHomeConfig(config, org, who));
                break;
            }
            case 'start': {
                const choices = cleared ? shared : pool;
                // C's own tree interleaves each world's hidden pages, so C's pick takes the observers' order.
                const onbSet = new Set(view.filter((p) => p.template === 'onboarding').map((p) => p.id));
                const onboarding = cleared ? choices.filter((id) => onbSet.has(id))
                    : view.filter((p) => p.template === 'onboarding' && choices.includes(p.id)).map((p) => p.id);
                const s = sub();
                const start = s < 0.5 && onboarding.length > 0 ? pick(sub(), onboarding)
                    : s < 0.7 && choices.length > 0 ? pick(sub(), choices)
                        : s < 0.85 && !cleared ? pick(sub(), pair.hiddenIds) : null;
                action += ` ${String(start)}`;
                const config = { ...(await copyOf(who)), startHerePageId: start };
                result = await answer(() => updateWikiHomeConfig(config as Record<string, unknown>, org, who));
                break;
            }
        }
        if (tally) {
            const o = result as { refused?: string };
            const key = `W3 ${d.kind}${o.refused !== undefined ? `: ${o.refused}` : ''}`;
            if (o.refused !== undefined) tally.refused.set(key, (tally.refused.get(key) ?? 0) + 1);
            else tally.accepted.set(key, (tally.accepted.get(key) ?? 0) + 1);
        }
        out.push({ step, action, out: result });
        await look(step);
        const made = world.tables.wiki_pages.filter((p) => !before.has(p.id as string)).map((p) => p.id as string);
        if (tally) {
            const fresh = new Set(made);
            for (const l of world.tables.wiki_page_links ?? []) {
                if (!fresh.has(l.from_id as string)) continue;
                if (l.to_id && fresh.has(l.to_id as string)) tally.w3.remapped += 1;
                if (!l.to_id && l.label) tally.w3.red += 1;
            }
        }
        for (const o of CREW_OBSERVERS) {
            const ow = crewViewer(o, org);
            const home = await answer(() => readWikiHome(org, ow));
            if (tally) {
                const start = (home as { ok?: WikiHomeView }).ok?.startHere;
                if (start?.state === 'ok' && start.data) tally.w3.startShown += 1;
            }
            out.push({ step, action: `w3 home as ${o}`, out: home });
            out.push({ step, action: `w3 main as ${o}`, out: await answer(() => copyOf(ow)) });
            out.push({ step, action: `w3 tools figure as ${o}`, out: await answer(() => countWikiPagesForReader(org, ow)) });
            for (const id of made) out.push({ step, action: `w3 page ${id} as ${o}`, out: await answer(() => getWikiPageDetail(org, ow, id)) });
        }
        out.push({ step, action: 'w3 notices', out: settled(harness.drain?.() ?? []) });
    }
    const end = base3 + pair.script3.length;
    for (const o of CREW_OBSERVERS) {
        const ow = crewViewer(o, org);
        out.push({ step: end, action: `w3 final wanted as ${o}`, out: await answer(() => walkWanted(org, ow)) });
        for (const p of await tree(o)) out.push({ step: end, action: `w3 final page ${p.id} as ${o}`, out: await answer(() => getWikiPageDetail(org, ow, p.id)) });
    }
    await homeAndSearch(org, end, out, tally, 'w3 final ');
}

// A writer ticks a step of a path they see (one of its steps as they read it, a page off it, or a hidden id), marks a path
// complete, saves a draft (of a page they see or a hidden id; of a new page under one; replacing one of their own new pages'
// drafts or another writer's), discards one, heartbeats a page's editor (or a hidden id) and ends it. Each world seeded what
// no observer may read: the shared paths' hidden steps, drafts of hidden pages, ticks on hidden steps and hidden paths, and
// editor claims of members who may not read the page, the Client, the departed, or past 90 seconds. After each step, every
// observer's drafts, and for the page the step touched their page (its path and own ticks), its editors and their draft of it;
// at the end every page in each observer's tree with its editors, and every draft they are shown, opened. C (who reads the
// hidden pages) acts on shared pages only, and its tick's answer (its path, hidden steps and all) is recorded as landed or
// refused alone.

async function runCrewW3b(
    pair: CrewPair, harness: Harness, out: Observed[], created: string[], seen: Map<string, WikiPage[]>,
    tree: (who: CrewActor) => Promise<WikiPage[]>, look: (step: number) => Promise<void>, tally?: CrewTally,
): Promise<void> {
    const { org } = pair;
    const shownTo = () => [...new Set(CREW_OBSERVERS.flatMap((o) => (seen.get(o) ?? []).map((p) => p.id)))];
    const hiddenIds = new Set(pair.hiddenIds);
    const newDrafts = new Map<CrewActor, string[]>();
    const beaten = new Map<CrewActor, string[]>();
    const observeDrafts = async (step: number, prefix: string, ow: ReturnType<typeof crewViewer>, o: string) => {
        const got = await answer(() => readWikiDrafts(org, ow));
        if (tally) tally.w3b.draftsShown += ((got as { ok?: { drafts: unknown[] } }).ok?.drafts ?? []).length;
        out.push({ step, action: `${prefix}drafts as ${o}`, out: got });
        return ((got as { ok?: { drafts: Array<{ id: string }> } }).ok?.drafts ?? []).map((d) => d.id);
    };
    const observePage = async (step: number, prefix: string, ow: ReturnType<typeof crewViewer>, o: string, id: string) => {
        const page = await answer(() => getWikiPageDetail(org, ow, id));
        const path = (page as { ok?: WikiPageDetail | null }).ok?.path;
        if (tally && path && path.steps.length > 0) tally.w3b.pathsSeen += 1;
        if (tally && path) tally.w3b.ticksSeen += path.steps.filter((x) => x.done).length + (path.complete ? 1 : 0);
        out.push({ step, action: `${prefix}page ${id} as ${o}`, out: page });
        const editors = await answer(() => readWikiEditors(org, ow, id));
        if (tally && ((editors as { ok?: { editorIds: number[] } | null }).ok?.editorIds.length ?? 0) > 0) tally.w3b.editorsShown += 1;
        out.push({ step, action: `${prefix}editors ${id} as ${o}`, out: editors });
    };
    const base4 = pair.script.length + pair.script2.length + pair.script3.length + 3;
    for (const [i, d] of pair.script4.entries()) {
        const step = base4 + i;
        const sub = prng(Math.floor(d.u[0] * 2 ** 32));
        const who = crewViewer(d.actor, org);
        const user = crewUser[d.actor];
        const cleared = d.actor === 'C';
        const view = await tree(d.actor);
        const shared = shownTo();
        // C acts only on pages some observer reads; the others on their own view and what the run made, and now and then a
        // hidden id (the union of both worlds': missing in one, unreadable in the other).
        const pool = cleared ? shared : [...new Set([...view.map((p) => p.id), ...created])];
        const hiddenOne = () => pick(sub(), pair.hiddenIds);
        let action = `W3b ${d.actor} ${d.kind}`;
        let result: unknown;
        let focus: string | null = null;
        let draftFocus: string | null = null;
        switch (d.kind) {
            case 'tick': case 'complete': {
                // C's tree interleaves the hidden pages, so its order differs per world: C picks among the shared ones in their own order.
                const onboarding = new Set(view.filter((p) => p.template === 'onboarding').map((p) => p.id));
                const paths = cleared ? shared.filter((id) => onboarding.has(id)) : view.filter((p) => onboarding.has(p.id)).map((p) => p.id);
                const pathId = !cleared && sub() < 0.15 ? hiddenOne() : paths.length > 0 ? pick(sub(), paths) : null;
                if (!pathId) { result = { skipped: true }; break; }
                let stepId = pathId;
                if (d.kind === 'tick') {
                    const detail = (await answer(() => getWikiPageDetail(org, who, pathId))) as { ok?: WikiPageDetail | null };
                    const steps = (detail.ok?.path?.steps ?? []).map((x) => x.id).filter((id) => !cleared || shared.includes(id));
                    const r = sub();
                    stepId = r < 0.7 && steps.length > 0 ? pick(sub(), steps) : !cleared && r < 0.85 ? hiddenOne() : pick(sub(), pool.length > 0 ? pool : [pathId]);
                }
                const done = sub() < 0.8;
                if (!hiddenIds.has(pathId)) focus = pathId;
                action += ` ${pathId} ${stepId} ${String(done)}`;
                const got = await answer(() => setWikiPathStep(org, who, user, { pathPageId: pathId, stepPageId: stepId, done }));
                result = cleared && (got as { ok?: unknown }).ok !== undefined ? { ok: 'landed' } : got;
                break;
            }
            case 'draft': {
                const r = sub();
                const mine = newDrafts.get(d.actor) ?? [];
                const theirs = [...newDrafts].filter(([a]) => a !== d.actor).flatMap(([, ids]) => ids);
                const input: WikiDraftInput = {};
                if (r < 0.45 && pool.length > 0) {
                    input.pageId = !cleared && sub() < 0.12 ? hiddenOne() : pick(sub(), pool);
                    if (sub() < 0.5) input.baseUpdatedAt = '2026-10-20T00:00:00.000Z';
                } else if (r < 0.6 && mine.length > 0) {
                    input.draftId = pick(sub(), mine);
                } else if (r < 0.7 && !cleared) {
                    input.draftId = theirs.length > 0 && sub() < 0.7 ? pick(sub(), theirs) : 'dd000000-0000-4000-8000-0000000fffff';
                } else if (sub() < 0.5 && pool.length > 0) {
                    input.parentPageId = !cleared && sub() < 0.2 ? hiddenOne() : pick(sub(), pool);
                }
                input.title = pick(sub(), TITLES);
                input.template = sub() < 0.3 ? 'onboarding' : 'plain';
                const targets = cleared ? shared : [...pool, ...pair.hiddenIds.slice(0, 3)];
                const nodes: unknown[] = [{ type: 'text', text: `Draft words ${step}` }];
                for (let j = 0, n = int(sub(), 0, 3); j < n; j += 1) {
                    const nid = `w3bs${step}n${j}x`;
                    nodes.push(sub() < 0.3 || targets.length === 0
                        ? { type: 'wikilink', attrs: { kind: 'page', nid, label: pick(sub(), TITLES) } }
                        : { type: 'wikilink', attrs: { kind: 'page', id: pick(sub(), targets), nid, label: pick(sub(), TITLES) } });
                }
                const imageSrc = sub() < 0.3 ? `org/${org}/wiki/draft-${step}.webp` : null;
                input.content = { type: 'doc', content: [{ type: 'paragraph', content: nodes }, ...(imageSrc ? [{ type: 'image', attrs: { src: imageSrc } }] : [])] };
                action += ` page ${String(input.pageId ?? null)} draft ${String(input.draftId ?? null)} parent ${String(input.parentPageId ?? null)}`;
                result = await answer(() => saveWikiDraft(org, who, user, input));
                const made = (result as { ok?: { id: string; pageId: string | null } }).ok;
                if (made && made.pageId === null && !mine.includes(made.id)) newDrafts.set(d.actor, [...mine, made.id]);
                if (typeof input.pageId === 'string' && !hiddenIds.has(input.pageId)) focus = input.pageId;
                if (made) draftFocus = made.id;
                break;
            }
            case 'discard': {
                const mine = newDrafts.get(d.actor) ?? [];
                const r = sub();
                const input = r < 0.5 && mine.length > 0 ? { draftId: pick(sub(), mine) }
                    : r < 0.8 && pool.length > 0 ? { pageId: pick(sub(), pool) }
                        : { draftId: [...newDrafts.values()].flat()[0] ?? 'dd000000-0000-4000-8000-0000000fffff' };
                action += ` ${JSON.stringify(input)}`;
                result = await answer(() => discardWikiDraft(org, who, user, input));
                if ('draftId' in input) newDrafts.set(d.actor, mine.filter((x) => x !== input.draftId));
                if ('pageId' in input && input.pageId) focus = input.pageId;
                break;
            }
            case 'beat': {
                const pageId = !cleared && sub() < 0.15 ? hiddenOne() : pool.length > 0 ? pick(sub(), pool) : null;
                if (!pageId) { result = { skipped: true }; break; }
                action += ` ${pageId}`;
                result = await answer(() => heartbeatWikiEdit(org, who, user, { pageId }));
                if ((result as { ok?: unknown }).ok !== undefined) beaten.set(d.actor, [...(beaten.get(d.actor) ?? []), pageId]);
                if (!hiddenIds.has(pageId)) focus = pageId;
                break;
            }
            case 'end': {
                const mine = beaten.get(d.actor) ?? [];
                const pageId = mine.length > 0 ? pick(sub(), mine) : pool.length > 0 ? pick(sub(), pool) : null;
                if (!pageId) { result = { skipped: true }; break; }
                action += ` ${pageId}`;
                result = await answer(() => endWikiEdit(org, who, user, { pageId }));
                beaten.set(d.actor, mine.filter((x) => x !== pageId));
                focus = pageId;
                break;
            }
        }
        if (tally) {
            const o = result as { refused?: string; skipped?: boolean };
            const key = `W3b ${d.kind}${o.refused !== undefined ? `: ${o.refused}` : ''}`;
            if (o.refused !== undefined) tally.refused.set(key, (tally.refused.get(key) ?? 0) + 1);
            else if (!o.skipped) tally.accepted.set(key, (tally.accepted.get(key) ?? 0) + 1);
        }
        out.push({ step, action, out: result });
        await look(step);
        for (const o of CREW_OBSERVERS) {
            const ow = crewViewer(o, org);
            await observeDrafts(step, 'w3b ', ow, o);
            if (focus) {
                await observePage(step, 'w3b ', ow, o, focus);
                out.push({ step, action: `w3b draft of ${focus} as ${o}`, out: await answer(async () => (await readWikiDrafts(org, ow, { pageId: focus })).draft ?? null) });
            }
            if (draftFocus) out.push({ step, action: `w3b draft ${draftFocus} as ${o}`, out: await answer(async () => (await readWikiDrafts(org, ow, { id: draftFocus })).draft ?? null) });
        }
        out.push({ step, action: 'w3b notices', out: settled(harness.drain?.() ?? []) });
    }
    const end = base4 + pair.script4.length;
    for (const o of CREW_OBSERVERS) {
        const ow = crewViewer(o, org);
        for (const p of await tree(o)) await observePage(end, 'w3b final ', ow, o, p.id);
        for (const id of await observeDrafts(end, 'w3b final ', ow, o)) {
            out.push({ step: end, action: `w3b final draft ${id} as ${o}`, out: await answer(async () => (await readWikiDrafts(org, ow, { id })).draft ?? null) });
        }
    }
    out.push({ step: end, action: 'w3b final notices', out: settled(harness.drain?.() ?? []) });
}

/** The crew's two worlds, the first observable that differs (or null). */
export async function crewDifferential(pair: CrewPair, harness: Harness, tally?: CrewTally): Promise<{ a: Observed[]; b: Observed[]; first: number | null }> {
    const a = await runCrew(pair, 'a', harness, tally);
    const b = await runCrew(pair, 'b', harness);
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i += 1) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return { a, b, first: i };
    return { a, b, first: null };
}
