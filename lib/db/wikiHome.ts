// =============================================================================
// The Wiki home's reads
// =============================================================================
//   - Wanted (`wiki_wanted`, 034's public.wiki_wanted): red words from source pages the reader may read (the gate in the
//     same SQL), the count of those pages and up to three of them named; a page they may not read gives no words, no count
//     and no place. Keyset on (count, words). A failure throws (Unavailable), never an empty list.
//   - Linked from (`wiki_backlinks`, and its first page on `wiki_page`): the page's own read gate first (ONE 404 for
//     missing, another org's and unreadable); then the source pages of live links to it that the reader may read, the
//     gate in the query, keyset on (updated_at, id), newest first; and the withheld row: how many pages the reader may
//     not read link here, a count in place (every linking page counted in SQL, less the readable ones). Sources of
//     other kinds join with their writers, each through its own gate, unreadable ones dropped uncounted.
//   - The home (`wiki_home`, readWikiHome): five blocks, each over the pages the reader may read (the gate in the SQL of
//     every list, so no list, count or `more` rests on a page they may not read), each failing alone, in words: Start
//     here and Featured from the home config (a page they may not read leaves nothing), What people use, Needs a person
//     (flagged, the top of Wanted, reference pages unchecked for 90 days) and the writers.
import { gateWikiPages, wikiPageIdOf, wikiViewerLevel, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { wikiPageReadable } from './wikiLinks.js';
import { selectFrom, rowsOf, oneOf, countOf, callRpc, applyTrees, beforeTree, IntelReadError, type PgQuery } from './intel/reads/common.js';
import { encodeKeyset, type IntelKeyset } from '../intelReads.js';
import { isWikiTemplate } from '../wiki/vocab.js';
import { log as baseLog } from '../log.js';
import { signDocMediaForClient, WIKI_MEDIA } from '../orgMediaDocs.js';
import type { WikiBacklink, WikiBacklinksView, WikiHomeBlock, WikiHomePageRef, WikiHomeView, WikiWantedEntry, WikiWantedView } from '../../types.js';

const log = baseLog.child({ module: 'db.wikiHome' });

/** Wanted entries a page, by default and at most. */
export const WIKI_WANTED_PAGE = 20;
export const WIKI_WANTED_PAGE_MAX = 50;
/** Linked from's sources a page, by default (the page's own read carries the first) and at most. */
export const WIKI_BACKLINKS_PAGE = 20;
export const WIKI_BACKLINKS_PAGE_MAX = 50;
/** Wanted's words, at most (034's label CHECK). */
const WANTED_LABEL_MAX = 200;
/** Source ids a gated title read takes at once. */
const ID_CHUNK = 100;

const clampLimit = (raw: unknown, dflt: number, max: number): number => Math.min(Math.max(Math.trunc(Number(raw)) || dflt, 1), max);
const heldOf = (viewer: WikiViewerCtx): number[] => [...new Set((viewer.limitingMarkers ?? []).map((m) => m.id).filter((n) => Number.isSafeInteger(n)))];

// ── Wanted ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Wanted's cursor: the last entry's count and words. */
export interface WikiWantedCursor { count: number; label: string }

export function encodeWantedCursor(c: WikiWantedCursor): string {
    return Buffer.from(JSON.stringify([c.count, c.label]), 'utf8').toString('base64url');
}

/** A cursor back from the client: null when none was sent, 'bad' when it is not one of ours. */
export function decodeWantedCursor(raw: unknown): WikiWantedCursor | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,1200}$/.test(raw)) return 'bad';
    try {
        const v: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
        if (!Array.isArray(v) || v.length !== 2) return 'bad';
        const [count, label] = v as [unknown, unknown];
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) return 'bad';
        if (typeof label !== 'string' || label.length === 0 || label.length > WANTED_LABEL_MAX) return 'bad';
        return { count, label };
    } catch {
        return 'bad';
    }
}

/**
 * Wanted: the red words of the pages this reader may read, most wanted first (the count of those pages), each with up to
 * three of them named (most recently updated first). Strict: a failed read throws.
 */
export async function readWikiWanted(organizationId: string, viewer: WikiViewerCtx | null | undefined, after: WikiWantedCursor | null = null, rawLimit?: unknown): Promise<WikiWantedView> {
    if (!organizationId) throw new Error('readWikiWanted: organizationId is required');
    if (!viewer) throw new Error('readWikiWanted: the reader is required');
    const limit = clampLimit(rawLimit, WIKI_WANTED_PAGE, WIKI_WANTED_PAGE_MAX);
    const rows = rowsOf<{ label: string; page_count: number; source_ids: string[] | null }>(await callRpc('wiki_wanted', {
        p_org: organizationId, p_level: wikiViewerLevel(viewer), p_held: heldOf(viewer),
        p_after_count: after?.count ?? null, p_after_label: after?.label ?? null, p_limit: limit,
    }), 'Wanted');
    const page = rows.slice(0, limit);
    // The named pages, read again through the gate (a page reclassified since the function read it is not named).
    const ids = [...new Set(page.flatMap((r) => r.source_ids ?? []))];
    const titles = new Map<string, string>();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const q = gateWikiPages(selectFrom('wiki_pages', `id, title, ${WIKI_UNHELD_EMBED}`).eq('organization_id', organizationId).in('id', ids.slice(i, i + ID_CHUNK)), viewer);
        for (const p of rowsOf<{ id: string; title: string }>(await q, 'Wanted\'s pages')) titles.set(p.id, p.title);
    }
    const entries: WikiWantedEntry[] = page.map((r) => ({
        label: r.label,
        pageCount: r.page_count,
        sources: (r.source_ids ?? []).filter((id) => titles.has(id)).map((id) => ({ id, title: titles.get(id) as string })),
    }));
    const last = page[page.length - 1];
    return { entries, next: rows.length > limit && last ? encodeWantedCursor({ count: last.page_count, label: last.label }) : null };
}

// ── Linked from ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The inner embed that keeps a source page only when it holds a live link to the page (the org pair key). */
const INBOUND = 'inbound:wiki_page_links!inner(nid)';
/** The org's pages holding a live page link to `id` (never the page itself). The select must carry INBOUND. */
const linkingTo = (q: PgQuery, organizationId: string, id: string): PgQuery => q.eq('organization_id', organizationId).neq('id', id)
    .eq('inbound.from_kind', 'page').eq('inbound.to_kind', 'page').eq('inbound.to_id', id);

/**
 * Linked from: null (ONE 404) unless the reader may read the page; then the pages they may read that link here, the most
 * recently updated first (`after` the last page's cursor), and how many pages they may not read link here (a count in
 * place, the same on every page of the list). Strict: a failed read throws.
 */
export async function readWikiBacklinks(
    organizationId: string, viewer: WikiViewerCtx | null | undefined, rawId: unknown, after: IntelKeyset | null = null, rawLimit?: unknown,
): Promise<WikiBacklinksView | null> {
    if (!organizationId) throw new Error('readWikiBacklinks: organizationId is required');
    const id = wikiPageIdOf(rawId);
    if (!id || !viewer || !(await wikiPageReadable(organizationId, viewer, id))) return null;
    const limit = clampLimit(rawLimit, WIKI_BACKLINKS_PAGE, WIKI_BACKLINKS_PAGE_MAX);
    const shown = gateWikiPages(linkingTo(selectFrom('wiki_pages', `id, title, template, updated_at, ${WIKI_UNHELD_EMBED}, ${INBOUND}`), organizationId, id), viewer);
    const [rows, all, readable] = await Promise.all([
        applyTrees(shown, after ? [beforeTree('updated_at', after)] : []).order('updated_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1),
        linkingTo(selectFrom('wiki_pages', `id, ${INBOUND}`, true), organizationId, id),
        gateWikiPages(linkingTo(selectFrom('wiki_pages', `id, ${WIKI_UNHELD_EMBED}, ${INBOUND}`, true), organizationId, id), viewer),
    ]);
    const list = rowsOf<{ id: string; title: string; template: string | null; updated_at: string }>(rows, 'Linked from');
    const items: WikiBacklink[] = list.slice(0, limit).map((r) => ({
        kind: 'page', id: r.id, title: r.title, template: isWikiTemplate(r.template) ? r.template : 'plain', updatedAt: r.updated_at,
    }));
    const withheld = Math.max(0, countOf(all, 'the linking pages') - countOf(readable, 'the readable linking pages'));
    const last = items[items.length - 1];
    return { items, withheld, next: list.length > limit && last ? encodeKeyset({ at: last.updatedAt, id: last.id }) : null };
}

// ── The home ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What people use: the most helped pages, at most. */
export const WIKI_HOME_USED = 5;
/** Each list of Needs a person, at most (`more` when there are others). */
export const WIKI_HOME_NEEDS = 5;
/** The writers shown, at most. */
export const WIKI_HOME_WRITERS = 8;
/** A reference page goes unchecked this long before it needs a person. */
export const WIKI_UNCHECKED_DAYS = 90;
/**
 * Featured pages shown, at most: the first this many the reader may read, in the config's order (the editor keeps 24; a page
 * kept for a writer never shown it comes after). Every stored id goes through the gate before the cut, so how many pages the
 * reader may not read sit ahead of one changes nothing they are shown.
 */
export const WIKI_HOME_FEATURED = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a home block names a page by, with its marking: a page with a level or a caveat is drawn out of a report's picture. */
const REF_COLS = 'id, title, template, classification_level, wiki_page_limiting_markers(marker_id)';
type RefRow = {
    id: string; title: string; template: string | null;
    classification_level?: number | null; wiki_page_limiting_markers?: Array<{ marker_id?: number | null } | null> | null;
};
type BlurbRow = RefRow & { summary: string | null; excerpt: string | null };
/** A level above 0 or any caveat (the reader's isClassifiedPage, from the row). */
const classifiedRow = (r: RefRow): boolean => (Number(r.classification_level) || 0) > 0 || (r.wiki_page_limiting_markers ?? []).some((m) => m !== null);
const refOf = (r: RefRow): WikiHomePageRef => ({
    id: r.id, title: r.title, template: isWikiTemplate(r.template) ? r.template : 'plain', ...(classifiedRow(r) ? { classified: true } : {}),
});
const blurbOf = (r: BlurbRow): string => (r.summary && r.summary.trim() ? r.summary : r.excerpt ?? '');

/** A wiki_pages read narrowed to the pages this reader may read (the select carries WIKI_UNHELD_EMBED). */
const readablePages = (organizationId: string, viewer: WikiViewerCtx, cols: string): PgQuery =>
    gateWikiPages(selectFrom('wiki_pages', `${cols}, ${WIKI_UNHELD_EMBED}`).eq('organization_id', organizationId), viewer);

/** One block: its data, or Unavailable (logged); never a confident empty for "could not tell". */
async function block<T>(organizationId: string, name: string, read: () => Promise<T>): Promise<WikiHomeBlock<T>> {
    try {
        return { state: 'ok', data: await read() };
    } catch (err) {
        log.warn('wiki home: a block could not be read', { organizationId, block: name, err: err });
        return { state: 'unavailable' };
    }
}

/** The stored home config's two page lists and its welcome words (the blob as stored: read here, never taken from the client). */
async function readHomeIds(organizationId: string): Promise<{ startHere: string | null; featured: string[]; welcome: unknown }> {
    const row = oneOf<{ value: unknown }>(await selectFrom('settings', 'value').eq('organization_id', organizationId).eq('key', 'wikiHomeConfig').maybeSingle(), 'the home config');
    const value = row && row.value && typeof row.value === 'object' ? row.value as { startHerePageId?: unknown; featuredPageIds?: unknown; welcomeContent?: unknown } : {};
    // Every id, in order, each once: the list is cut only after the gate (WIKI_HOME_FEATURED), never here.
    const featured = [...new Set((Array.isArray(value.featuredPageIds) ? value.featuredPageIds : []).map(wikiPageIdOf).filter((id): id is string => id !== null))];
    return { startHere: wikiPageIdOf(value.startHerePageId), featured, welcome: value.welcomeContent ?? null };
}

/**
 * The Wiki home as this reader may read it (types.ts WikiHomeView). Every list is read with the gate in its SQL; every block
 * is read on its own and fails alone (Unavailable, logged).
 */
export async function readWikiHome(organizationId: string, viewer: WikiViewerCtx | null | undefined): Promise<WikiHomeView> {
    if (!organizationId) throw new Error('readWikiHome: organizationId is required');
    if (!viewer) throw new Error('readWikiHome: the reader is required');
    const ids = readHomeIds(organizationId);
    ids.catch(() => undefined); // each block that needs it reports its own failure
    const cutoff = new Date(Date.now() - WIKI_UNCHECKED_DAYS * DAY_MS).toISOString();
    const take = WIKI_HOME_NEEDS;

    const [startHere, featured, used, needs, writers, welcome] = await Promise.all([
        block(organizationId, 'start here', async () => {
            const id = (await ids).startHere;
            if (!id) return null;
            const rows = rowsOf<BlurbRow>(await readablePages(organizationId, viewer, `${REF_COLS}, summary, excerpt`).eq('id', id).limit(1), 'Start here');
            return rows[0] ? { ...refOf(rows[0]), blurb: blurbOf(rows[0]) } : null;
        }),
        block(organizationId, 'featured', async () => {
            // The stored ids through the gate a chunk a query, in the config's order, until the READABLE list is full.
            const want = (await ids).featured;
            const shown: Array<WikiHomePageRef & { blurb: string }> = [];
            for (let i = 0; i < want.length && shown.length < WIKI_HOME_FEATURED; i += ID_CHUNK) {
                const chunk = want.slice(i, i + ID_CHUNK);
                const rows = rowsOf<BlurbRow>(await readablePages(organizationId, viewer, `${REF_COLS}, summary, excerpt`).in('id', chunk), 'the featured pages');
                const byId = new Map(rows.map((r) => [r.id, r]));
                for (const id of chunk) {
                    const r = byId.get(id);
                    if (r && shown.length < WIKI_HOME_FEATURED) shown.push({ ...refOf(r), blurb: blurbOf(r) });
                }
            }
            return shown;
        }),
        block(organizationId, 'what people use', async () => {
            const rows = rowsOf<RefRow & { helped_count: number }>(await readablePages(organizationId, viewer, `${REF_COLS}, helped_count`)
                .gt('helped_count', 0).order('helped_count', { ascending: false }).order('updated_at', { ascending: false }).order('id', { ascending: true })
                .limit(WIKI_HOME_USED), 'What people use');
            return rows.map((r) => ({ ...refOf(r), helpedCount: r.helped_count }));
        }),
        block(organizationId, 'needs a person', async () => {
            const [flagged, wanted, never, lapsed] = await Promise.all([
                readablePages(organizationId, viewer, `${REF_COLS}, stale_count`).gt('stale_count', 0)
                    .order('stale_count', { ascending: false }).order('updated_at', { ascending: false }).order('id', { ascending: true }).limit(take + 1),
                readWikiWanted(organizationId, viewer, null, take),
                // Reference pages unchecked for 90 days: never checked and made before the cutoff, then last checked before it.
                // Two plain reads (no second logic tree beside the gate's), the never-checked first.
                readablePages(organizationId, viewer, `${REF_COLS}, checked_at`).eq('template', 'reference').is('checked_at', null)
                    .lt('created_at', cutoff).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(take + 1),
                readablePages(organizationId, viewer, `${REF_COLS}, checked_at`).eq('template', 'reference')
                    .lt('checked_at', cutoff).order('checked_at', { ascending: true }).order('id', { ascending: true }).limit(take + 1),
            ]);
            const flaggedRows = rowsOf<RefRow & { stale_count: number }>(flagged, 'the flagged pages');
            const unchecked = [
                ...rowsOf<RefRow & { checked_at: string | null }>(never, 'the reference pages never checked'),
                ...rowsOf<RefRow & { checked_at: string | null }>(lapsed, 'the reference pages checked long ago'),
            ];
            return {
                flagged: flaggedRows.slice(0, take).map((r) => ({ ...refOf(r), staleCount: r.stale_count })), flaggedMore: flaggedRows.length > take,
                wanted: wanted.entries, wantedMore: wanted.next !== null,
                unchecked: unchecked.slice(0, take).map((r) => ({ ...refOf(r), checkedAt: r.checked_at ?? null })), uncheckedMore: unchecked.length > take,
            };
        }),
        block(organizationId, 'writers', async () => {
            const rows = rowsOf<{ user_id: number; page_count: number; last_at: string }>(await callRpc('wiki_writers', {
                p_org: organizationId, p_level: wikiViewerLevel(viewer), p_held: heldOf(viewer), p_limit: WIKI_HOME_WRITERS,
            }), 'the writers');
            for (const r of rows) {
                if (!Number.isSafeInteger(r.user_id) || !Number.isSafeInteger(r.page_count) || typeof r.last_at !== 'string') throw new IntelReadError('the writers (a row of the wrong shape)');
            }
            return { writers: rows.slice(0, WIKI_HOME_WRITERS).map((r) => ({ userId: r.user_id, pageCount: r.page_count, lastAt: r.last_at })), more: rows.length > WIKI_HOME_WRITERS };
        }),
        // The welcome words, their private media signed for THIS read (the home is read each time it opens, so its
        // images never outlive their signature on screen); off the hot `main` path, which no longer carries them.
        block(organizationId, 'welcome', async () => {
            const doc = (await ids).welcome;
            return doc === null || doc === undefined ? null : await signDocMediaForClient(organizationId, doc, WIKI_MEDIA);
        }),
    ]);
    return { startHere, featured, used, needs, writers, welcome };
}
