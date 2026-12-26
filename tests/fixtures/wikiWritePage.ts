// It follows the SQL step for step: the argument checks, the writer in the org, the row (an update: the level and caveats
// the check saw, else a conflict, overwrite or not; then the expected updated_at unless overwrite; then the page as it is
// readable by the writer), the page as written (level within the writer's, caveats held and the org's, the parent the
// org's and not the page), the write, the caveat set, the sections, the link rows replaced by nid (a page target the
// org's, a nid once), the writer a contributor. This model only lets the TypeScript before it be tested end to end.
import type { Row, PgError, World } from './wikiWorld';

const FIELDS = new Set(['title', 'slug', 'content', 'classification_level', 'parent_page_id', 'sort_order', 'menu_structure_locked',
    'template', 'summary', 'cover_image_url', 'facts', 'doctrine_status', 'reading_minutes']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Answer = { data: unknown; error: PgError | null };
const refuse = (code: string, message: string): Answer => ({ data: null, error: { code, message } });
const ok = (data: unknown): Answer => ({ data, error: null });
const ints = (raw: unknown): number[] => [...new Set((Array.isArray(raw) ? raw : []).filter((x) => x !== null && x !== undefined).map(Number))].sort((a, b) => a - b);
const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function wikiWritePageModel(world: World, a: Record<string, unknown>): Answer {
    const t = world.tables;
    const org = a.p_org as string | null;
    const pageArg = (a.p_page ?? null) as string | null;
    const actor = a.p_actor as number | null;
    if (!org || actor === null || actor === undefined) return refuse('22004', 'wiki_write_page: p_org and p_actor are required');
    const fields = (a.p_fields ?? {}) as Row;
    if (typeof fields !== 'object' || Array.isArray(fields)) return refuse('22023', 'wiki_write_page: p_fields is an object');
    const bad = Object.keys(fields).find((k) => !FIELDS.has(k));
    if (bad) return refuse('22023', `wiki_write_page: p_fields has no column ${bad}`);
    const nul = (k: string) => a[k] === null || a[k] === undefined;
    if ((pageArg === null || 'content' in fields) && (nul('p_sections') || nul('p_excerpt') || nul('p_word_count') || nul('p_links'))) {
        return refuse('22004', 'wiki_write_page: a create, or new content, needs its sections, excerpt, word count and links');
    }
    if (pageArg !== null && !nul('p_from_wanted')) return refuse('22023', 'wiki_write_page: p_from_wanted is a create\'s');
    if (!(t.users ?? []).some((u) => u.id === actor && u.organization_id === org)) return refuse('P0001', 'NOT_IN_ORG');

    const held = ints(a.p_reader_held);
    const readerLevel = Math.max(Number(a.p_reader_level ?? 0) || 0, 0);
    const pages = (t.wiki_pages ??= []);
    const markers = (t.wiki_page_limiting_markers ??= []);
    const caveatsOf = (id: string) => ints(markers.filter((m) => m.page_id === id).map((m) => m.marker_id));
    const now = new Date(Date.UTC(2026, 9, 20, 12, 0, 0) + (world.tick += 1) * 1000).toISOString();

    let pageId: string | null = null;
    let level: number;
    let caveats: number[];
    if (pageArg !== null) {
        if (nul('p_seen_level') || nul('p_seen_caveats')) return refuse('22004', 'wiki_write_page: an update needs the level and caveats the check saw');
        if (a.p_overwrite !== true && nul('p_expected')) return refuse('22004', 'wiki_write_page: an update needs p_expected unless p_overwrite');
        const row = pages.find((p) => p.id === pageArg && p.organization_id === org);
        if (!row) return ok({ status: 'not_found' });
        pageId = row.id as string;
        const cur = caveatsOf(pageId);
        if (Number(row.classification_level ?? 0) !== Number(a.p_seen_level) || !same(cur, ints(a.p_seen_caveats))) {
            return ok({ status: 'conflict', at: row.updated_at, byId: row.updated_by_id, reclassified: true });
        }
        if (a.p_overwrite !== true && Date.parse(String(row.updated_at)) !== Date.parse(String(a.p_expected))) {
            return ok({ status: 'conflict', at: row.updated_at, byId: row.updated_by_id, reclassified: false });
        }
        if (Number(row.classification_level ?? 0) > readerLevel || cur.some((c) => !held.includes(c))) return refuse('P0001', 'NOT_CLEARED');
        level = 'classification_level' in fields ? Number(fields.classification_level) : Number(row.classification_level ?? 0);
        caveats = nul('p_caveats') ? cur : ints(a.p_caveats);
    } else {
        if (!('title' in fields && 'slug' in fields)) return refuse('22004', 'wiki_write_page: a create needs a title and a slug');
        level = Number(fields.classification_level ?? 0);
        caveats = nul('p_caveats') ? [] : ints(a.p_caveats);
    }
    if (level < 0) return refuse('22023', 'wiki_write_page: classification_level is at least 0');
    if (level > readerLevel || caveats.some((c) => !held.includes(c))) return refuse('P0001', 'NOT_CLEARED');
    if (caveats.some((c) => !(t.security_limiting_markers ?? []).some((m) => Number(m.id) === c && m.organization_id === org))) return refuse('P0001', 'NOT_IN_ORG');
    let parent: string | null = null;
    if ('parent_page_id' in fields && fields.parent_page_id !== null) {
        parent = String(fields.parent_page_id);
        if (parent === pageId || !pages.some((p) => p.id === parent && p.organization_id === org)) return refuse('P0001', 'NOT_IN_ORG');
    }
    const links = (a.p_links ?? null) as Row[] | null;
    if (links) {
        if (links.some((l) => l.to_kind === 'page' && l.to_id !== null && l.to_id !== undefined
            && !pages.some((p) => p.organization_id === org && UUID.test(String(l.to_id)) && p.id === l.to_id))) return refuse('P0001', 'NOT_IN_ORG');
        if (new Set(links.map((l) => l.nid)).size !== links.length) return refuse('22023', 'wiki_write_page: a nid appears twice in p_links');
    }

    if (pageId === null) {
        pageId = `5f000000-0000-4000-8000-${String(world.tick).padStart(12, '0')}`;
        const siblings = pages.filter((p) => p.organization_id === org && (p.parent_page_id ?? null) === parent);
        pages.push({
            id: pageId, organization_id: org, parent_page_id: parent, title: fields.title, slug: fields.slug,
            content: fields.content ?? { type: 'doc', content: [] }, classification_level: level,
            sort_order: fields.sort_order ?? (siblings.length ? Math.max(...siblings.map((p) => Number(p.sort_order))) + 1 : 0),
            created_by_id: actor, updated_by_id: actor, created_at: now, updated_at: now,
            menu_structure_locked: fields.menu_structure_locked ?? false, template: fields.template ?? 'plain', summary: fields.summary ?? null,
            cover_image_url: fields.cover_image_url ?? null, facts: fields.facts ?? [], doctrine_status: fields.doctrine_status ?? null,
            checked_at: null, checked_by_id: null, reading_minutes: fields.reading_minutes ?? null, excerpt: '', word_count: 0,
            helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null,
        });
    } else {
        const row = pages.find((p) => p.id === pageId)!;
        for (const [k, v] of Object.entries(fields)) row[k] = k === 'classification_level' ? level : k === 'parent_page_id' ? parent : v;
        row.updated_by_id = actor;
        row.updated_at = now;
    }
    if (!nul('p_caveats')) {
        t.wiki_page_limiting_markers = markers.filter((m) => m.page_id !== pageId || caveats.includes(Number(m.marker_id)));
        for (const c of caveats) if (!t.wiki_page_limiting_markers.some((m) => m.page_id === pageId && Number(m.marker_id) === c)) t.wiki_page_limiting_markers.push({ page_id: pageId, marker_id: c });
    }
    if (!nul('p_sections')) {
        t.wiki_page_sections = (t.wiki_page_sections ?? []).filter((s) => s.page_id !== pageId);
        for (const s of a.p_sections as Row[]) t.wiki_page_sections.push({ organization_id: org, page_id: pageId, ...s });
        const row = pages.find((p) => p.id === pageId)!;
        row.excerpt = a.p_excerpt;
        row.word_count = a.p_word_count;
    }
    if (links) {
        const all = (t.wiki_page_links ??= []);
        const nids = new Set(links.map((l) => l.nid));
        t.wiki_page_links = all.filter((l) => !(l.organization_id === org && l.from_kind === 'page' && l.from_id === pageId && !nids.has(l.nid)));
        let nextId = Math.max(0, ...t.wiki_page_links.map((l) => Number(l.id) || 0)) + 1;
        for (const l of links) {
            const have = t.wiki_page_links.find((r) => r.organization_id === org && r.from_kind === 'page' && r.from_id === pageId && r.nid === l.nid);
            const vals = { to_kind: l.to_kind, to_id: l.to_id ?? null, label: l.label ?? null, removed: l.removed === true };
            if (have) Object.assign(have, vals);
            else t.wiki_page_links.push({ id: nextId++, organization_id: org, from_kind: 'page', from_page_id: pageId, from_id: pageId, nid: l.nid, required: false, created_at: now, ...vals });
        }
    }
    // A create from Wanted: the red rows with these words (case-blind) on pages the writer reads become live, but only on a
    // source page whose level is at least the new page's and whose caveats include all of the new page's (so every reader of
    // a bound source reads the new page). Every other row stays red.
    if (pageArg === null && typeof a.p_from_wanted === 'string') {
        const words = a.p_from_wanted.toLowerCase();
        for (const l of t.wiki_page_links ?? []) {
            if (l.organization_id !== org || l.from_kind !== 'page' || l.to_kind !== 'page' || (l.to_id !== null && l.to_id !== undefined) || l.removed === true) continue;
            if (typeof l.label !== 'string' || l.label.toLowerCase() !== words) continue;
            const sp = pages.find((p) => p.id === l.from_page_id && p.organization_id === org);
            if (!sp || sp.id === pageId) continue;
            const spLevel = Math.max(Number(sp.classification_level ?? 0) || 0, 0);
            const spCaveats = caveatsOf(String(sp.id));
            const readsIt = spLevel <= readerLevel && spCaveats.every((c) => held.includes(c));
            if (!readsIt || spLevel < level || !caveats.every((c) => spCaveats.includes(c))) continue;
            Object.assign(l, { to_id: pageId, label: null });
        }
    }
    const contributors = (t.wiki_page_contributors ??= []);
    const mine = contributors.find((c) => c.page_id === pageId && c.user_id === actor);
    if (mine) mine.last_at = now;
    else contributors.push({ organization_id: org, page_id: pageId, user_id: actor, first_at: now, last_at: now, seeded: false });
    return ok({ status: 'written', id: pageId, updatedAt: now });
}
