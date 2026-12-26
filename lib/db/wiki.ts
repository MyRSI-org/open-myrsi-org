
import { randomBytes, randomUUID } from 'node:crypto';
import { WikiPage, WikiPageDetail, WikiExportBundle, WikiExportPage, WikiHomeConfig, WikiImportMode, WikiImportResult, ListMeta } from '../../types.js';
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial, refusedDenial } from '../errors.js';
import { toWikiTreePage, toWikiPageDetail, type WikiTreeRow, type WikiDetailRow } from './mappers.js';
import { gateWikiPages, wikiPageIdOf, wikiViewerLevel, WIKI_UNHELD_EMBED, WIKI_WRITE_GONE_WORDS, type WikiViewerCtx } from './wikiGate.js';
import { wikiStaleOnDelete, wikiStaleOnReclassify, wikiStaleOnFailedOpen, readStaleReasons } from './wikiMarks.js';
import { readWikiBacklinks } from './wikiHome.js';
import { readWikiPath } from './wikiPaths.js';
import { readLessonBacklinks } from './wikiReading.js';
import { readOperationBacklinks } from './opTextLinks.js';
import { readStaffNoteBacklinks } from './staffNoteLinks.js';
import { projectDocForReader, projectDocsForReader, parentsForReader, wikiPageReadable, wikiHomeForReader, planWikiLinks, WIKI_LINKS_PER_SOURCE_MAX, WIKI_TOO_MANY_LINKS_WORDS, type WikiLinkRowWrite, type WikiLinkSource } from './wikiLinks.js';
import { selectFrom, selectCounted, rowsOf, oneOf, countOf, callRpc, type PgAnswer, type PgQuery } from './intel/reads/common.js';
import { firstPageWhole } from './keysetRead.js';
import { ownDraftContents } from './wikiDrafts.js';
import { assignHeadingIds, assignNids, collectWikiLinks, mapWikiLinks, WIKI_LINK_NODE } from '../wiki/linkNode.js';
import {
    isWikiTemplate, isWikiDoctrineStatus, WIKI_DELETE_HAS_CHILDREN_WORDS, WIKI_SUMMARY_MAX, WIKI_FACTS_MAX, WIKI_COVER_URL_MAX, WIKI_READING_MINUTES_MIN, WIKI_READING_MINUTES_MAX,
} from '../wiki/vocab.js';
import { sanitizeImageUrlOrLocalPath } from '../imageUrl.js';
import { pageText, pageTextChars, WIKI_PAGE_TEXT_MAX, type WikiPageText } from '../wiki/bodyText.js';
import { listMetaOf } from '../listMeta.js';
import { classifyDocMediaRef, signDocMediaForClient, bindDocMediaToSaver, bindScalarMediaToSaver, WIKI_MEDIA } from '../orgMediaDocs.js';
import { signOrgMediaUrl } from '../storage.js';
import { lapseClearanceRows } from './clearanceLapse.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { assertTiptapWalkBudget, sanitizeTiptapJson } from '../tiptapValidate.js';
import { normalizeDocMediaForStorage, assertDocImageCap, sanitizeDocKeepingOwnMedia } from '../orgMediaDocs.js';
import { updateWikiHomeConfig, WIKI_START_HERE_TEMPLATE_WORDS } from './system.js';
import { normalizeClassificationLevel } from './actorClearance.js';
import { normalizeSortOrderPairs, runChunked, REORDER_CONCURRENCY, MAX_REORDER } from './reorder.js';
import { log as baseLog } from '../log.js';
import { wikiUpdatePayload, type WikiUpdatePart } from '../wikiRealtime.js';
import { houseRuleFieldsOf } from '../help/houseRuleScreens.js';

const log = baseLog.child({ module: 'db.wiki' });

// The tree (getWikiPages) carries no body, no slug and no people: WIKI_TREE_COLS, shared with the detail read. It is read
// STRICT (a failure throws to the client's Unavailable, never an empty wiki), the read predicate in SQL (wikiGate.ts:
// level and the caveat anti-join, so the window never rests on a page the reader may not read), keyset-paged by id in
// pages of WIKI_PAGE_LIST_MAX (PostgREST's own ceiling) to an empty page, under WIKI_TREE_MAX, the import's ceiling
// pattern; `wikiPagesMeta` (listMetaOf) says when the ceiling cut it.
const WIKI_PAGE_LIST_MAX = 1000;
/** The tree's ceiling (and the export's): past it the tree says it is cut and the export refuses in words. */
export const WIKI_TREE_MAX = 10_000;

/** The tree's columns (no body, no slug, no people), shared with the detail read so the two never drift. */
export const WIKI_TREE_COLS = 'id, parent_page_id, title, template, doctrine_status, summary, excerpt, classification_level, sort_order, '
    + 'menu_structure_locked, updated_at, stale_count, wiki_page_limiting_markers(marker:security_limiting_markers(id, name, code))';
/** The page's own columns beside the tree's (the detail read). */
const WIKI_DETAIL_COLS = `${WIKI_TREE_COLS}, content, cover_image_url, facts, reading_minutes, checked_at, checked_by_id, word_count, `
    + 'helped_count, created_by_id, updated_by_id, created_at, show_in_help, help_screen, help_answers';

// The import's existing-slug map is NOT a list read and deliberately does not
// share the cap above. It is a CORRECTNESS lookup: it decides update-vs-insert
// for every page in the bundle, so a row missing from it does not shorten a list
// — it makes the importer INSERT a page that already exists (the page's history
// split in two). Truncating it silently is strictly worse than the unbounded scan
// it replaced. It holds only the pages the importer may READ: one they may not
// read is absent by design, never by a cut.
//
// So it is paged to completion instead of capped, with its own far higher
// ceiling, and the import FAILS CLOSED if that ceiling (or a read error) is hit
// rather than proceeding against a partial map. It can afford this: 2 scalar
// columns, no bodies, so a row here is a rounding error next to a getWikiPages row.
const WIKI_IMPORT_SLUG_MAP_MAX = 50_000;  // ~50x the largest wiki the page tree can render

// Camel-case page payload accepted by create/update (api/actions/wiki.ts); `content` is opaque Tiptap JSON, sanitised with
// the `wikiPage` profile. `expectedUpdatedAt` and `overwrite` are an update's.
export interface WikiPagePayload {
    title?: string;
    parentPageId?: string | null;
    content?: unknown;
    classificationLevel?: number;
    menuStructureLocked?: boolean;
    markerIds?: number[];
    expectedUpdatedAt?: string | null;
    overwrite?: boolean;
    /** The page's settings: the template and its fields, each written only when sent (`templateFieldsOf`). */
    template?: unknown;
    summary?: unknown;
    coverImageUrl?: unknown;
    facts?: unknown;
    doctrineStatus?: unknown;
    readingMinutes?: unknown;
    /** A house rule (an update's): Show this in Help, Pin it to a screen, the answers it sits under (`houseRuleFieldsOf`). */
    showInHelp?: unknown;
    helpScreen?: unknown;
    helpAnswers?: unknown;
    /**
     * An update's: the level and caveats the editor OPENED on (the body it holds was read at them). Sent, a page whose
     * level or caveats moved since answers a conflict and nothing is written, overwrite or not.
     */
    seenLevel?: number;
    seenMarkerIds?: number[];
    /**
     * A create's: the red words this page answers (Wanted's "Write it"). The create's own write binds the red rows with
     * those words (case-blind) on pages the writer reads whose readers can all read the new page; the rest stay red.
     */
    fromWanted?: string | null;
}

/** `wiki_update { part }`, id-less (lib/wikiRealtime.ts): what moved, never which page. */
function broadcastWikiUpdate(organizationId: string | undefined, part: WikiUpdatePart) {
    broadcastToOrg(organizationId, 'wiki_update', wikiUpdatePayload(part));
}

function generateSlug(title: string): string {
    return title
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .substring(0, 80);
}

// The viewer's clearance context — duck-typed to the mapped `currentUser` (User)
// passed from api/query.ts, so the read path can gate pages server-side (lib/db/wikiGate.ts).
export type { WikiViewerCtx } from './wikiGate.js';

// Server-side mirror of WikiView.visiblePages (components/views/wiki/WikiView.tsx):
// page.classificationLevel <= viewer level AND every limiting marker held by the
// viewer (AND-all). Fail-closed: absent viewer = level 0, no markers. No role
// bypass — the client applies the same rule to every user (incl. admins), so the
// server must NOT return a superset or it would re-leak classified bodies.
function viewerCanSeeWikiPage(page: WikiPage, viewer?: WikiViewerCtx): boolean {
    const userLevel = wikiViewerLevel(viewer);
    if ((page.classificationLevel ?? 0) > userLevel) return false;
    const lm = page.limitingMarkers;
    if (lm && lm.length > 0) {
        const userMarkers = new Set<number>((viewer?.limitingMarkers || []).map(m => m.id));
        return lm.every(m => userMarkers.has(m.id));
    }
    return true;
}

// Author's clearance level — used to bound classification writes so an editor can
// neither over-classify above their own authority nor declassify a page they are
// not cleared to see. Mirrors the intel author-clearance lookup.
export async function getAuthorClearanceLevel(userId: number, organizationId: string): Promise<number> {
    const { data } = await supabase.from('users')
        .select('organization_id, clearance_reviewed_at, clearance_level:security_clearances(level)')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    // The author's clearance as it READS.
    type AuthorRow = { organization_id: string; clearance_reviewed_at: string | null; clearance_level?: { level?: number | null } | null };
    const [author] = data ? await lapseClearanceRows([data as unknown as AuthorRow]) : [null];
    const lvl = author?.clearance_level?.level;
    return Math.max(0, Math.floor(Number(lvl) || 0));
}

// Reject marker ids that aren't this org's — without it a caller could attach
// another tenant's marker definitions (whose name/code/description then surface
// through the marker embed). Mirrors createIntelReport.
async function assertWikiMarkersInOrg(markerIds: number[] | undefined, organizationId: string): Promise<void> {
    if (!markerIds || markerIds.length === 0) return;
    const distinct = Array.from(new Set(markerIds));
    const { data } = await supabase.from('security_limiting_markers')
        .select('id')
        .in('id', distinct)
        .eq('organization_id', organizationId);
    if (!data || data.length !== distinct.length) {
        throw new SecurityDenial('One or more limiting markers do not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, markerIds: distinct },
        });
    }
}

/**
 * Reject a parent page id that isn't this org's. parentPageId is client-supplied
 * and the dispatcher does not force it, so without this a wiki:edit_page holder
 * could re-parent a page onto another tenant's page id — a cross-tenant FK and a
 * confirm/deny oracle on foreign page ids. Sibling of assertWikiMarkersInOrg.
 */
async function assertWikiParentInOrg(parentPageId: string | null | undefined, organizationId: string): Promise<void> {
    if (!parentPageId) return;
    const { data } = await supabase.from('wiki_pages')
        .select('id')
        .eq('id', parentPageId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!data) {
        throw new SecurityDenial('The selected parent page does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, parentPageId },
        });
    }
}

/**
 * "You may only WRITE a page you may READ." — the write-side mirror of
 * viewerCanSeeWikiPage, which until now ran on the READ path only.
 *
 * The BOLA check this replaces selected `id` alone, and the classification guard in
 * updateWikiPage reads only classification_level, so nothing on the write path ever
 * looked at the page's CURRENT limiting markers. Because the marker update is a
 * wholesale delete-and-reinsert, a wiki:edit_page holder who did NOT hold marker M
 * could post `markerIds: []` and permanently declassify that compartment for the whole
 * org — then read the page body back through subset=wiki. Mirrors lib/db/intel.ts
 * createContentReport, which re-runs viewerCanSeeReport before a far less sensitive
 * write.
 *
 * Fail-closed: an absent viewer is level 0 with no markers (viewerCanSeeWikiPage's own
 * contract), so a caller that forgets to thread the viewer loses access rather than
 * gaining it. Returns the current classification level so the caller can reuse it
 * instead of re-querying.
 */
async function assertViewerCanWritePage(
    id: string,
    organizationId: string,
    viewer?: WikiViewerCtx,
): Promise<number> {
    const { data } = await supabase.from('wiki_pages')
        .select('id, classification_level, wiki_page_limiting_markers(marker:security_limiting_markers(id))')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!data) throw new SecurityDenial('Wiki page does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, pageId: id },
    });

    const row = data as unknown as {
        classification_level?: number | null;
        wiki_page_limiting_markers?: ({ marker?: { id?: number } | null } | null)[] | null;
    };
    const currentLevel = Math.max(0, Math.floor(Number(row.classification_level) || 0));
    const limitingMarkers = (row.wiki_page_limiting_markers || [])
        .map(m => m?.marker?.id)
        .filter((v): v is number => typeof v === 'number')
        .map(markerId => ({ id: markerId }));

    const page = { classificationLevel: currentLevel, limitingMarkers } as unknown as WikiPage;
    if (!viewerCanSeeWikiPage(page, viewer)) {
        // Same message/shape as a missing page: a caller who cannot see it must not be
        // able to distinguish "exists but compartmented" from "does not exist".
        throw new SecurityDenial('Wiki page does not belong to this organization.', {
            auditEvent: 'authz.clearance.denied',
            fields: { organizationId, pageId: id },
        });
    }
    return currentLevel;
}

/**
 * Every row of a gated wiki_pages read, keyset-paged by id (a unique, total order) in pages of WIKI_PAGE_LIST_MAX to an
 * EMPTY page (never a short one: an operator may set max-rows lower), at most `ceiling`. The first page says how many rows
 * the read matches (`selectCounted`), so a first page holding them all is the whole read, one statement (firstPageWhole).
 * Strict: an error throws.
 */
async function readGatedPages<T extends { id: string }>(
    organizationId: string, viewer: WikiViewerCtx | null | undefined, cols: string, ceiling: number, what: string,
): Promise<{ rows: T[]; cut: boolean }> {
    const out: T[] = [];
    let after: string | null = null;
    for (;;) {
        const first = after === null;
        let q: PgQuery = gateWikiPages((first ? selectCounted : selectFrom)('wiki_pages', `${cols}, ${WIKI_UNHELD_EMBED}`).eq('organization_id', organizationId), viewer);
        if (after !== null) q = q.gt('id', after);
        const answer: PgAnswer = await q.order('id', { ascending: true }).limit(WIKI_PAGE_LIST_MAX);
        const page = rowsOf<T>(answer, what);
        if (page.length === 0) return { rows: out, cut: false };
        out.push(...page);
        after = page[page.length - 1].id;
        if (out.length >= ceiling) return { rows: out.slice(0, ceiling), cut: true };
        if (first && firstPageWhole(page.length, answer.count)) return { rows: out, cut: false };
    }
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Siblings in their stored order, the id breaking ties (the one order every reader's places and every reorder read). */
const siblingOrder = (a: { id: string; sortOrder: number }, b: { id: string; sortOrder: number }) => a.sortOrder - b.sortOrder || byId(a.id, b.id);
/** Titles as the elsewhere list sorts them (case aside, then exactly), the id breaking ties. */
const titleOrder = (a: { id: string; title: string }, b: { id: string; title: string }) =>
    a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) || byId(a.id, b.id);
/** A stored order as a number (a missing one reads as 0, as the tree's mapper reads it). */
const storedOrderOf = (v: unknown): number => Math.floor(Number(v)) || 0;

/** The stored parents of these pages that the reader may READ (the gate in SQL, a query a chunk); one not returned is withheld. */
async function readableParentsOf(organizationId: string, viewer: WikiViewerCtx | null | undefined, ids: readonly string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    for (let i = 0; i < ids.length; i += 100) {
        const q = gateWikiPages(selectFrom('wiki_pages', `id, parent_page_id, ${WIKI_UNHELD_EMBED}`).eq('organization_id', organizationId).in('id', ids.slice(i, i + 100)), viewer);
        for (const r of rowsOf<{ id: string; parent_page_id: string | null }>(await q, 'the parent pages')) out.set(r.id, r.parent_page_id ?? null);
    }
    return out;
}

/**
 * Which of these readable pages sit in the reader's TREE: every ancestor up to a true top-level page one the reader may read.
 * A page with a withheld ancestor (or in a loop that never reaches the top) is not in it: it is listed apart, by title
 * (readerPlaces). `pages` carry their STORED parent; `complete` says they are every page the reader may read (a parent
 * outside them is then withheld), else each parent outside them is looked up with the gate in SQL, up the chain.
 */
async function treeMembership(
    organizationId: string, viewer: WikiViewerCtx | null | undefined, pages: ReadonlyArray<{ id: string; parent: string | null }>, complete: boolean,
): Promise<Set<string>> {
    const parentOf = new Map<string, string | null>(pages.map((p) => [p.id, p.parent]));
    if (!complete) {
        const asked = new Set<string>();
        let unknown = [...new Set(pages.map((p) => p.parent))].filter((p): p is string => p !== null && !parentOf.has(p));
        while (unknown.length > 0) {
            for (const id of unknown) asked.add(id);
            const got = await readableParentsOf(organizationId, viewer, unknown);
            for (const [id, parent] of got) parentOf.set(id, parent);
            unknown = [...new Set(got.values())].filter((p): p is string => p !== null && !parentOf.has(p) && !asked.has(p));
        }
    }
    const inTree = new Map<string, boolean>();
    const walk = (start: string): boolean => {
        const path: string[] = [];
        const seen = new Set<string>();
        let cur: string | null = start;
        let rooted: boolean;
        for (;;) {
            if (cur === null) { rooted = true; break; }
            const known = inTree.get(cur);
            if (known !== undefined) { rooted = known; break; }
            if (!parentOf.has(cur) || seen.has(cur)) { rooted = false; break; }
            seen.add(cur);
            path.push(cur);
            cur = parentOf.get(cur) ?? null;
        }
        for (const id of path) inTree.set(id, rooted);
        return rooted;
    };
    return new Set(pages.filter((p) => walk(p.id)).map((p) => p.id));
}

/**
 * The order a reader is shown (the tree and the export), never a stored value. A page in their TREE (treeMembership) takes
 * the dense rank of the stored orders of the siblings they can see under its parent (0, 1, 2 …; a tie stays a tie, the id
 * ordering it), so neither a gap nor a high number names a page they may not read. A page with a withheld ancestor is listed
 * apart, in ONE flat list after the tree's pages, sorted by title then id (its stored order was measured among siblings the
 * reader may not read, so it is never consulted): its place continues the count of the tree's pages, and it says `elsewhere`.
 */
function readerPlaces<T extends { id: string; parentPageId: string | null; sortOrder: number; title: string }>(
    pages: readonly T[], inTree: ReadonlySet<string>,
): Array<T & { elsewhere: boolean }> {
    const groups = new Map<string, T[]>();
    const apart: T[] = [];
    for (const p of pages) {
        if (!inTree.has(p.id)) { apart.push(p); continue; }
        const key = p.parentPageId ?? '';
        const g = groups.get(key);
        if (g) g.push(p); else groups.set(key, [p]);
    }
    const tree: Array<T & { elsewhere: boolean }> = [];
    for (const g of groups.values()) {
        g.sort(siblingOrder);
        let rank = -1;
        let last: number | null = null;
        for (const p of g) {
            if (p.sortOrder !== last) { rank += 1; last = p.sortOrder; }
            tree.push({ ...p, sortOrder: rank, elsewhere: false });
        }
    }
    tree.sort((a, b) => a.sortOrder - b.sortOrder || byId(a.id, b.id));
    apart.sort(titleOrder);
    return [...tree, ...apart.map((p, n) => ({ ...p, sortOrder: tree.length + n, elsewhere: true }))];
}

/** The JS twin as a logged tripwire after the SQL gate (a page the gate let through that the rule refuses is dropped). */
function tripwire<T extends { id: string; classificationLevel: number; limitingMarkers: Array<{ id: number }> }>(organizationId: string, pages: T[], viewer: WikiViewerCtx | null | undefined): T[] {
    return pages.filter((p) => {
        if (viewerCanSeeWikiPage(p as unknown as WikiPage, viewer ?? undefined)) return true;
        log.error('wiki read gate tripwire: the query returned a page the read rule refuses (dropped)', { organizationId, pageId: p.id });
        return false;
    });
}

/**
 * The tree (subset `wiki`): every page this reader may read, without bodies, slugs or people, and its meta. Strict: a
 * failed read throws (the client's Unavailable). The meta is built on the SAME gated read as the rows.
 */
export async function getWikiPages(organizationId: string, viewer?: WikiViewerCtx | null): Promise<{ pages: WikiPage[]; meta: ListMeta }> {
    if (!organizationId) throw new Error('getWikiPages: organizationId is required');
    const { rows, cut } = await readGatedPages<WikiTreeRow>(organizationId, viewer, WIKI_TREE_COLS, WIKI_TREE_MAX, 'the wiki tree');
    const meta = listMetaOf(rows, WIKI_TREE_MAX);
    if (meta.saturated) log.warn('list cap saturated — payload is TRUNCATED', { list: 'wikiPages', cap: WIKI_TREE_MAX, organizationId });
    const readable = tripwire(organizationId, rows.map(toWikiTreePage), viewer);
    // In the reader's tree only when every ancestor is readable to them; the rest are listed apart (readerPlaces).
    const inTree = await treeMembership(organizationId, viewer, readable.map((p) => ({ id: p.id, parent: p.parentPageId })), !cut);
    // A parent the reader may not read is withheld (null); one in the window is readable.
    const shown = await parentsForReader(organizationId, viewer, readable, new Set(readable.map((p) => p.id)));
    // The order sent is the reader's place (readerPlaces), never the stored sort_order.
    const pages = readerPlaces(shown, inTree).map(({ elsewhere, ...p }) => (elsewhere ? { ...p, elsewhere: true } : p));
    return { pages, meta };
}

/**
 * The page as this reader may read it (subset `wiki_page`), or null: ONE answer for missing, another org's and
 * unreadable. The read predicate is in the query, so an unreadable page is never read at all. The body is projected for
 * the reader (lib/db/wikiLinks.ts, the page's own link rows applied); people leave as member ids; counts and the viewer's
 * own marks only, never who marked. Strict: a failed read throws.
 */
export async function getWikiPageDetail(organizationId: string, viewer: WikiViewerCtx | null | undefined, rawId: unknown): Promise<WikiPageDetail | null> {
    if (!organizationId) throw new Error('getWikiPageDetail: organizationId is required');
    const id = wikiPageIdOf(rawId);
    if (!id || !viewer) return null;
    const q = gateWikiPages(selectFrom('wiki_pages', `${WIKI_DETAIL_COLS}, ${WIKI_UNHELD_EMBED}`).eq('id', id).eq('organization_id', organizationId), viewer);
    const row = oneOf<WikiDetailRow>(await q.maybeSingle(), 'the page');
    // A member who fails the page's gate, or holds no wiki:edit_page, has their own open out-of-date notice on it
    // resolved (`system:no_longer_reader`); the answer is unchanged (the one 404, or the page).
    const editor = permissionSatisfied(viewer.permissions, 'wiki:edit_page');
    if (!row || tripwire(organizationId, [toWikiTreePage(row)], viewer).length === 0) {
        await wikiStaleOnFailedOpen(organizationId, viewer.id, id);
        return null;
    }
    const viewerId = typeof viewer.id === 'number' ? viewer.id : null;
    // A reader without wiki:edit_page has their own notice resolved beside the page's reads (it changes none of them, and it
    // never throws: wikiStaleOnFailedOpen logs a failure), one round trip fewer.
    const [content, firsts, total, marks, parentShown, linkedFrom, staleReasons, linkedFromLessons, linkedFromOperations, linkedFromStaffNotes] = await Promise.all([
        editor ? Promise.resolve() : wikiStaleOnFailedOpen(organizationId, viewer.id, id),
        projectDocForReader(organizationId, viewer, row.content, { kind: 'reader' }, { fromKind: 'page', fromId: id }),
        selectFrom('wiki_page_contributors', 'user_id, first_at').eq('organization_id', organizationId).eq('page_id', id)
            .order('first_at', { ascending: true }).order('user_id', { ascending: true }).limit(3),
        selectFrom('wiki_page_contributors', 'user_id', true).eq('organization_id', organizationId).eq('page_id', id),
        viewerId === null ? Promise.resolve({ data: [], error: null })
            : selectFrom('wiki_page_marks', 'kind').eq('organization_id', organizationId).eq('page_id', id).eq('user_id', viewerId).limit(2),
        parentsForReader(organizationId, viewer, [{ parentPageId: row.parent_page_id || null }]),
        // Linked from's first page with the withheld count; the out-of-date reasons to an editor alone, never who.
        readWikiBacklinks(organizationId, viewer, id),
        editor && (row.stale_count ?? 0) > 0 ? readStaleReasons(organizationId, id) : Promise.resolve(null),
        // Linked from's Lessons, each lesson's course through the catalogue rule (Unavailable alone, never the page).
        readLessonBacklinks(organizationId, viewer, id),
        // Linked from's Operations, each operation through the Operations module's verdict (Unavailable alone).
        readOperationBacklinks(organizationId, viewer, id),
        // Linked from's Staff notes, each note only where the viewer could read it (Unavailable alone).
        readStaffNoteBacklinks(organizationId, viewer, id),
    ]).then(([, ...reads]) => reads);
    const mine = new Set(rowsOf<{ kind: string }>(marks, 'the viewer\'s marks').map((m) => m.kind));
    const detail = toWikiPageDetail({ ...row, parent_page_id: parentShown[0].parentPageId }, {
        content,
        contributorIds: rowsOf<{ user_id: number }>(firsts, 'the contributors').map((c) => c.user_id),
        contributorCount: countOf(total, 'the contributors'),
        myMarks: { helped: mine.has('helped'), stale: mine.has('stale') },
    });
    if (linkedFrom) detail.linkedFrom = linkedFrom;
    detail.linkedFromLessons = linkedFromLessons;
    detail.linkedFromOperations = linkedFromOperations;
    detail.linkedFromStaffNotes = linkedFromStaffNotes;
    if (editor) detail.staleReasons = staleReasons ?? [];
    // An onboarding page's path from the body as projected for this reader (lib/db/wikiPaths.ts): only steps they may
    // read, their own ticks.
    if (row.template === 'onboarding') detail.path = await readWikiPath(organizationId, viewer, id, content);
    return detail;
}

/**
 * Sign a page's private media for its reader (ONLY behind the page's gate): own-org keys in the body and the cover become
 * short-lived URLs; a foreign-org ref is dropped.
 */
export async function signWikiPageMedia<T extends { content?: unknown; coverImageUrl?: string | null }>(organizationId: string, page: T): Promise<T> {
    const content = await signDocMediaForClient(organizationId, page.content, WIKI_MEDIA);
    let coverImageUrl = page.coverImageUrl ?? null;
    if (coverImageUrl) {
        const ref = classifyDocMediaRef(organizationId, coverImageUrl, WIKI_MEDIA);
        if (ref.kind === 'own-private') coverImageUrl = await signOrgMediaUrl(organizationId, ref.key);
        else if (ref.kind === 'foreign-private') coverImageUrl = null;
    }
    return { ...page, content, coverImageUrl };
}

/** A page row as the export's own read takes it. */
interface WikiExportRow {
    id: string;
    parent_page_id: string | null;
    title: string;
    slug: string;
    content: unknown;
    classification_level: number | null;
    sort_order: number | null;
    template: string | null;
    wiki_page_limiting_markers?: Array<{ marker?: { id: number; name: string; code: string | null } | null }> | null;
}
/** Bodies projected at once in the export. */
const WIKI_EXPORT_PROJECT_BATCH = 100;

/**
 * The export's own read (no longer the tree's): every page this reader may read, its body, its template and its caveats'
 * codes and names (the reader holds every one, by the gate), the gate in SQL, keyset-paged under WIKI_TREE_MAX (past it
 * the export refuses in words: an export is never silently partial). Each body passes projectDocForReader in reader mode
 * before it leaves, so a link the exporter may not read leaves as { kind, nid } and never carries a title above their
 * clearance or an id they may not read.
 */
/** The pages whose parent chain, through these pages alone, comes back to the page itself (each walked once). */
function pagesOnARing(parentOf: ReadonlyMap<string, string | null>): Set<string> {
    const done = new Set<string>();
    const ring = new Set<string>();
    for (const start of parentOf.keys()) {
        const path: string[] = [];
        const onPath = new Set<string>();
        let cur: string | null = start;
        while (cur !== null && parentOf.has(cur) && !done.has(cur) && !onPath.has(cur)) {
            onPath.add(cur);
            path.push(cur);
            cur = parentOf.get(cur) ?? null;
        }
        if (cur !== null && onPath.has(cur)) for (const id of path.slice(path.indexOf(cur))) ring.add(id);
        for (const id of path) done.add(id);
    }
    return ring;
}

export async function readWikiExportPages(organizationId: string, viewer: WikiViewerCtx | null | undefined): Promise<WikiExportPage[]> {
    if (!organizationId) throw new Error('readWikiExportPages: organizationId is required');
    const cols = 'id, parent_page_id, title, slug, content, classification_level, sort_order, template, wiki_page_limiting_markers(marker:security_limiting_markers(id, name, code))';
    const { rows, cut } = await readGatedPages<WikiExportRow>(organizationId, viewer, cols, WIKI_TREE_MAX, 'the pages to export');
    if (cut) throw new Error(`This wiki has more than ${WIKI_TREE_MAX} pages, more than one export holds. Nothing was exported.`);
    type ExportMarker = { id: number; name: string; code: string | null };
    const markersOf = (r: WikiExportRow) => (r.wiki_page_limiting_markers || []).map((m) => m?.marker).filter((m): m is ExportMarker => !!m && typeof m.id === 'number');
    const readable = tripwire(organizationId, rows.map((r) => ({
        id: r.id, row: r, classificationLevel: Math.max(0, Math.floor(Number(r.classification_level) || 0)), limitingMarkers: markersOf(r),
    })), viewer);
    // The whole readable set is here (a cut refused above), so a parent outside it is one the exporter may not read: withheld.
    const exported = new Set(readable.map((p) => p.id));
    const exportedParentOf = new Map<string, string | null>(readable.map((p) => [p.id, p.row.parent_page_id && exported.has(p.row.parent_page_id) ? p.row.parent_page_id : null]));
    // A page on a ring of pages each under the next leaves with no parent, so the file imports: measured on the exported pages
    // alone (a ring through a page the exporter may not read is already cut at it).
    const onRing = pagesOnARing(exportedParentOf);
    const inTree = await treeMembership(organizationId, viewer, readable.map((p) => ({ id: p.id, parent: p.row.parent_page_id ?? null })), true);
    const out: WikiExportPage[] = [];
    for (let i = 0; i < readable.length; i += WIKI_EXPORT_PROJECT_BATCH) {
        const batch = readable.slice(i, i + WIKI_EXPORT_PROJECT_BATCH);
        const bodies = await projectDocsForReader(organizationId, viewer, batch.map((p) => ({ doc: p.row.content, source: { fromKind: 'page' as const, fromId: p.id } })));
        batch.forEach((p, n) => out.push({
            id: p.id,
            parentPageId: onRing.has(p.id) ? null : exportedParentOf.get(p.id) ?? null,
            title: p.row.title,
            slug: p.row.slug,
            content: bodies[n],
            classificationLevel: p.classificationLevel,
            sortOrder: storedOrderOf(p.row.sort_order),
            caveats: p.limitingMarkers.map((m) => ({ code: typeof m.code === 'string' && m.code.trim() !== '' ? m.code.trim() : null, name: m.name })),
            template: isWikiTemplate(p.row.template) ? p.row.template : 'plain',
        }));
    }
    // The order exported is the exporter's tree's (readerPlaces: a page with a withheld ancestor after the tree, by title),
    // never the stored sort_order.
    return readerPlaces(out, inTree).map(({ elsewhere: _apart, ...p }) => p);
}

// ── The save path ────────────────────────────────────────────────────────
// Create and update both write through public.wiki_write_page (034): the row locked, the level and caveats the check
// below saw required (overwrite or not), the page as written readable by the writer, the sections, excerpt, word count
// and link rows replaced in the same transaction, the writer a contributor. Order: the gate → sanitise with `wikiPage` →
// the round trip and the links (wikiLinks.ts planWikiLinks) → heading ids → media to keys and the image cap → sections,
// excerpt and word count → wiki_write_page. Template fields are not taken yet.

/** The words a writer gets for a page that is missing, another org's or one they may not read. */
export { WIKI_WRITE_GONE_WORDS };
/** The server refuses to delete a page with pages under it (no count: a child may be unreadable). */
export { WIKI_DELETE_HAS_CHILDREN_WORDS };
export const WIKI_TOO_LONG_WORDS = 'This page is too long to save: a page holds at most 100,000 characters.';
export const WIKI_NOT_HELD_CAVEAT_WORDS = 'You can only mark a page with caveats you hold.';
/** An import that would put a page under itself (directly or through others) is refused before any write. */
export const WIKI_IMPORT_LOOP_WORDS = 'This file would put a page under itself. Nothing was imported.';
/** The most pages one import takes: what one export holds (WIKI_TREE_MAX), so an exporter's own file always imports. */
export const WIKI_IMPORT_PAGES_MAX = WIKI_TREE_MAX;
export const WIKI_IMPORT_TOO_MANY_WORDS = `A wiki file holds at most ${WIKI_IMPORT_PAGES_MAX.toLocaleString('en-GB')} pages. This one holds more. Nothing was imported.`;
/**
 * Skip and overwrite match a bundle page to a page here by its slug, so a slug naming two pages matches neither: two in the
 * file, or two of the pages the importer may read (both readable: no oracle). "Add as new" matches nothing.
 */
export const WIKI_IMPORT_SLUG_TWICE_WORDS = 'Two pages in this file share a slug, so they cannot be matched to pages here. Import them as new pages instead. Nothing was imported.';
export const WIKI_IMPORT_SLUG_SHARED_WORDS = 'Two pages you can read share a slug this file names, so it cannot be matched to one of them. Import it as new pages instead. Nothing was imported.';

/** A save that landed. */
export interface WikiPageWritten { id: string; updatedAt: string }
/** A save that did not: the page moved under the writer (who, when; `reclassified` when its level or caveats changed). */
export interface WikiPageConflict { conflict: { at: string | null; byId: number | null; reclassified: boolean } }
export type WikiSaveResult = WikiPageWritten | WikiPageConflict;

/** The page's caveat ids, sorted. */
const caveatIdsOf = (row: { wiki_page_limiting_markers?: Array<{ marker_id?: number | null } | null> | null }): number[] =>
    [...new Set((row.wiki_page_limiting_markers ?? []).map((m) => Number(m?.marker_id)).filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);

const gone = (organizationId: string, pageId: string | null, unreadable = false) => (unreadable
    ? new SecurityDenial(WIKI_WRITE_GONE_WORDS, { auditEvent: 'authz.clearance.denied', fields: { organizationId, pageId } })
    : new SecurityDenial(WIKI_WRITE_GONE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, pageId } }));

/**
 * The caveats a writer asks for: positive integers, this org's, and every one held by the writer (a writer must be able
 * to read what they write). Sorted, distinct.
 */
async function assertWriterCaveats(raw: unknown, organizationId: string, viewer: WikiViewerCtx | null | undefined): Promise<number[]> {
    if (!Array.isArray(raw) || raw.length > 100) throw new Error('Invalid caveats');
    const ids = [...new Set(raw.map(Number))].sort((a, b) => a - b);
    if (ids.some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new Error('Invalid caveats');
    await assertWikiMarkersInOrg(ids, organizationId);
    const held = new Set((viewer?.limitingMarkers ?? []).map((m) => m.id));
    if (ids.some((n) => !held.has(n))) {
        throw new SecurityDenial(WIKI_NOT_HELD_CAVEAT_WORDS, { auditEvent: 'authz.clearance.denied', fields: { organizationId, markerIds: ids } });
    }
    return ids;
}

/** A parent the writer names: this org's page (no BOLA) and one they may read, never the page itself. */
async function assertWriterParent(raw: unknown, organizationId: string, viewer: WikiViewerCtx | null | undefined, selfId: string | null): Promise<string | null> {
    if (raw === null || raw === undefined || raw === '') return null;
    const id = wikiPageIdOf(raw);
    const words = 'The selected parent page does not belong to this organization.';
    if (!id || id === selfId) throw new SecurityDenial(words, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, parentPageId: id } });
    await assertWikiParentInOrg(id, organizationId);
    if (!(await wikiPageReadable(organizationId, viewer, id))) throw new SecurityDenial(words, { auditEvent: 'authz.clearance.denied', fields: { organizationId, parentPageId: id } });
    return id;
}

/** A page moved under a page beneath it would leave both on a ring, under no top-level page, out of every tree. */
export const WIKI_MOVE_UNDER_ITSELF_WORDS = 'A page cannot be moved under one of the pages beneath it.';
/** A parent listed apart for the writer (a page above it they may not read): refused whatever lies above, never placing it. */
export const WIKI_MOVE_UNDER_ELSEWHERE_WORDS = 'A page cannot be moved under a page shown in Elsewhere in the wiki.';
/** A parent whose chain climbs past WIKI_DEPTH_MAX readable pages with no ring found: refused (fails closed), in its own words. */
export const WIKI_MOVE_TOO_DEEP_WORDS = 'That page sits too deep in the wiki to check the move, so the page stayed where it was.';
const WIKI_DEPTH_MAX = 64;

/**
 * Why a move of `pageId` under `from` is refused, or null. The walk climbs only the parents this writer may read (the gate
 * in SQL): reaching `pageId` is a ring; meeting a page they may not read refuses too, whether or not `pageId` lies above it,
 * so the answer never says where that page sits (the writer already sees `from` listed apart). Every ring is refused.
 */
async function moveRefusal(organizationId: string, viewer: WikiViewerCtx | null | undefined, from: string, pageId: string): Promise<string | null> {
    const seen = new Set<string>();
    let cur: string | null = from;
    for (let step = 0; cur !== null && step < WIKI_DEPTH_MAX; step++) {
        if (cur === pageId) return WIKI_MOVE_UNDER_ITSELF_WORDS;
        if (seen.has(cur)) return null;
        seen.add(cur);
        const parents = await readableParentsOf(organizationId, viewer, [cur]);
        if (!parents.has(cur)) return WIKI_MOVE_UNDER_ELSEWHERE_WORDS;
        cur = parents.get(cur) ?? null;
    }
    return cur !== null ? WIKI_MOVE_TOO_DEEP_WORDS : null;
}

/** An update that names no version it started from, and is not an Overwrite anyway, is refused (nothing saves blind). */
export const WIKI_SAVE_STAMP_WORDS = 'This save did not say which version of the page it started from, so it was not written. Open the page again and save.';
export const WIKI_TEMPLATE_WORDS = 'That is not one of the page templates.';
export const WIKI_COVER_WORDS = 'Use a cover image address starting https://, or upload one.';
export const WIKI_FACTS_WORDS = `A page holds at most ${WIKI_FACTS_MAX} facts, each a label and a value.`;
export const WIKI_DOCTRINE_STATUS_WORDS = 'A doctrine status is current, superseded or draft.';
export const WIKI_READING_MINUTES_WORDS = `Reading time is a whole number of minutes from ${WIKI_READING_MINUTES_MIN} to ${WIKI_READING_MINUTES_MAX}.`;
/** A fact's label and value, in characters (the infobox's two columns). */
export const WIKI_FACT_LABEL_MAX = 60;
export const WIKI_FACT_VALUE_MAX = 200;

const blank = (v: unknown) => v === null || v === '';

/**
 * The template fields a create or an update writes, from an allowlist, each only when sent (never a spread of the payload).
 * The template one of the five; the summary plain words (280); the cover an own-org media key (an upload's signed address
 * collapses to its key), else an https image address through `sanitizeImageUrlOrLocalPath`, never another org's key; the
 * facts rebuilt pair by pair as plain words (12 at most, an empty pair dropped); the doctrine status one of three; the
 * reading minutes a whole number from 1 to 240. Blank clears a field; anything else is refused in words.
 */
function templateFieldsOf(organizationId: string, payload: WikiPagePayload, saverId: number | null | undefined, storedCover: string | null): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (payload.template !== undefined) {
        if (!isWikiTemplate(payload.template)) throw new Error(WIKI_TEMPLATE_WORDS);
        out.template = payload.template;
    }
    if (payload.summary !== undefined) {
        if (!blank(payload.summary) && typeof payload.summary !== 'string') throw new Error('Invalid summary');
        out.summary = stripHtmlSingleLine(payload.summary, WIKI_SUMMARY_MAX) || null;
    }
    if (payload.coverImageUrl !== undefined) {
        let cover: string | null = null;
        if (!blank(payload.coverImageUrl)) {
            const raw = payload.coverImageUrl;
            if (typeof raw !== 'string' || raw.length > WIKI_COVER_URL_MAX) throw new Error(WIKI_COVER_WORDS);
            const ref = classifyDocMediaRef(organizationId, raw, WIKI_MEDIA);
            if (ref.kind === 'foreign-private') throw new Error(WIKI_COVER_WORDS);
            // A cover of ours new to the page is the saver's own upload, else refused as another's would be.
            cover = ref.kind === 'own-private' ? bindScalarMediaToSaver(organizationId, ref.key, saverId, storedCover) : sanitizeImageUrlOrLocalPath(raw);
            if (!cover) throw new Error(WIKI_COVER_WORDS);
        }
        out.cover_image_url = cover;
    }
    if (payload.facts !== undefined) {
        const raw = payload.facts;
        if (!Array.isArray(raw) || raw.length > WIKI_FACTS_MAX || raw.some((f) => !f || typeof f !== 'object')) throw new Error(WIKI_FACTS_WORDS);
        out.facts = (raw as Array<{ label?: unknown; value?: unknown }>)
            .map((f) => ({ label: stripHtmlSingleLine(f.label, WIKI_FACT_LABEL_MAX), value: stripHtmlSingleLine(f.value, WIKI_FACT_VALUE_MAX) }))
            .filter((f) => f.label !== '' || f.value !== '');
    }
    if (payload.doctrineStatus !== undefined) {
        if (!blank(payload.doctrineStatus) && !isWikiDoctrineStatus(payload.doctrineStatus)) throw new Error(WIKI_DOCTRINE_STATUS_WORDS);
        out.doctrine_status = blank(payload.doctrineStatus) ? null : payload.doctrineStatus;
    }
    if (payload.readingMinutes !== undefined) {
        const m = payload.readingMinutes;
        if (!blank(m) && (typeof m !== 'number' || !Number.isInteger(m) || m < WIKI_READING_MINUTES_MIN || m > WIKI_READING_MINUTES_MAX)) {
            throw new Error(WIKI_READING_MINUTES_WORDS);
        }
        out.reading_minutes = blank(m) ? null : m;
    }
    return out;
}

/** The body as it is stored, its words and its link rows (the save path from the sanitiser to the words). */
async function bodyForSave(
    organizationId: string, viewer: WikiViewerCtx | null | undefined, incoming: unknown, stored: unknown, source: WikiLinkSource | null,
): Promise<{ content: unknown; text: WikiPageText; links: WikiLinkRowWrite[] }> {
    const clean = incoming ? sanitizeTiptapJson(incoming, 'wikiPage') : { type: 'doc', content: [] };
    const plan = await planWikiLinks(organizationId, viewer, clean, stored, source);
    // The page's own folder only, and a picture new to the page only when it is the saver's own upload, or on the saver's own
    // draft of it (of a new page: their new pages' drafts), so publishing a draft keeps what it held.
    const ownDraft = await ownDraftContents(organizationId, viewer?.id, source?.fromId ?? null);
    const content = bindDocMediaToSaver(organizationId, normalizeDocMediaForStorage(organizationId, assignHeadingIds(plan.doc), WIKI_MEDIA), viewer?.id, stored, ...ownDraft);
    assertDocImageCap(content);
    const text = pageText(content);
    if (pageTextChars(text) > WIKI_PAGE_TEXT_MAX) throw new Error(WIKI_TOO_LONG_WORDS);
    return { content, text, links: plan.rows };
}

/**
 * A slug for a title: its words and a random suffix, the same shape whatever else the org holds (never sent by a read). A
 * suffix added only when another page held the plain slug told a writer that a page they may not read exists under a
 * title they guessed.
 */
function slugFor(title: string): string {
    return `${generateSlug(title) || 'page'}-${randomBytes(5).toString('hex')}`;
}

/** The siblings THIS reader may read under `parent` (null: the true top level, never a page under a withheld parent). */
const shownSiblings = (organizationId: string, viewer: WikiViewerCtx | null | undefined, parent: string | null, cols: string): PgQuery => {
    const q: PgQuery = gateWikiPages(selectFrom('wiki_pages', `${cols}, ${WIKI_UNHELD_EMBED}`).eq('organization_id', organizationId), viewer);
    return parent === null ? q.is('parent_page_id', null) : q.eq('parent_page_id', parent);
};

/**
 * The highest stored order among EVERY sibling under `parent` (a missing order reads as 0), or -1 when it has none. Read
 * here, never sent (readerPlaces sends ranks). A value above it lands after every sibling for EVERY reader, whatever they may
 * read, so a page placed there tells no reader of any clearance where a page they may not read sits. A value measured among
 * the siblings one writer reads did not: a more cleared reader compared it with values measured from other views. At the top,
 * the true top-level pages (a page under a withheld parent has a parent and is never among them).
 */
async function storedCeiling(organizationId: string, parent: string | null): Promise<number> {
    const q = supabase.from('wiki_pages').select('sort_order').eq('organization_id', organizationId)
        .order('sort_order', { ascending: false, nullsFirst: false }).limit(1);
    const { data, error } = await (parent === null ? q.is('parent_page_id', null) : q.eq('parent_page_id', parent));
    handleSupabaseError({ error, message: 'Failed to read the sibling order' });
    const top = (data ?? []) as Array<{ sort_order: number | null }>;
    return top.length === 0 ? -1 : Math.max(storedOrderOf(top[0].sort_order), 0);
}

/**
 * The stored order of a page placed under `parent` (a create, a move, an import): one past every sibling's there
 * (storedCeiling), as wiki_write_page's own fallback places it, so it is last for every reader in every world.
 */
async function nextSortOrder(organizationId: string, parent: string | null): Promise<number> {
    return (await storedCeiling(organizationId, parent)) + 1;
}

type WriteAnswer =
    | { status: 'written'; id: string; updatedAt: string }
    | { status: 'conflict'; at: string | null; byId: number | null; reclassified: boolean }
    | { status: 'not_found' };

/** One call of public.wiki_write_page; its two plain refusals become SecurityDenials, anything else a generic failure. */
async function writePage(organizationId: string, pageId: string | null, args: Record<string, unknown>): Promise<WriteAnswer> {
    const { data, error } = await callRpc('wiki_write_page', { p_org: organizationId, p_page: pageId, p_from_wanted: null, ...args });
    if (error) {
        const message = String((error as { message?: unknown }).message ?? '');
        if (message === 'NOT_CLEARED') throw gone(organizationId, pageId, true);
        if (message === 'NOT_IN_ORG') throw new SecurityDenial('Something this page names does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, pageId } });
        handleSupabaseError({ error, message: 'Failed to save the wiki page' });
    }
    const a = (data ?? {}) as Record<string, unknown>;
    if (a.status === 'written' && typeof a.id === 'string') return { status: 'written', id: a.id, updatedAt: String(a.updatedAt) };
    if (a.status === 'conflict') {
        return { status: 'conflict', at: typeof a.at === 'string' ? a.at : null, byId: typeof a.byId === 'number' ? a.byId : null, reclassified: a.reclassified === true };
    }
    if (a.status === 'not_found') return { status: 'not_found' };
    log.error('wiki_write_page answered an unknown shape', { organizationId, pageId });
    throw new Error('Failed to save the wiki page');
}

const wordsArgs = (body: { text: WikiPageText; links: WikiLinkRowWrite[] }) => ({
    p_sections: body.text.sections, p_excerpt: body.text.excerpt, p_word_count: body.text.word_count, p_links: body.links,
});

/**
 * wiki:create_page. The author's authority: the level within their clearance as it reads, every caveat this org's and
 * held by them, the parent this org's and readable by them; then the save path. Answers the new page's id.
 */
export async function createWikiPage(payload: WikiPagePayload, userId: number, organizationId: string, viewer?: WikiViewerCtx | null): Promise<WikiPageWritten> {
    if (!organizationId) throw new Error('createWikiPage: organizationId is required');
    const title = stripHtmlSingleLine(payload.title, 200);
    if (!title) throw new Error('Wiki page title is required');
    const level = normalizeClassificationLevel(payload.classificationLevel);
    const readerLevel = wikiViewerLevel(viewer);
    if (level > readerLevel) {
        throw new SecurityDenial('You cannot classify a page above your own clearance level.', {
            auditEvent: 'authz.clearance.denied', fields: { organizationId, requestedClassification: level, authorClearance: readerLevel },
        });
    }
    const caveats = payload.markerIds === undefined ? [] : await assertWriterCaveats(payload.markerIds, organizationId, viewer);
    const parent = await assertWriterParent(payload.parentPageId, organizationId, viewer, null);
    // Wanted's words, as a red link stores them (stripHtmlSingleLine, 200); blank is no binding. Nothing binds by title.
    if (payload.fromWanted !== undefined && payload.fromWanted !== null && typeof payload.fromWanted !== 'string') throw new Error('Invalid fromWanted');
    const fromWanted = stripHtmlSingleLine(payload.fromWanted, 200) || null;
    const body = await bodyForSave(organizationId, viewer, payload.content, null, null);
    const fields: Record<string, unknown> = {
        title, slug: slugFor(title), content: body.content, classification_level: level, parent_page_id: parent,
        // One past every sibling's (storedCeiling): last for every reader, whatever they may read.
        sort_order: await nextSortOrder(organizationId, parent),
        ...templateFieldsOf(organizationId, payload, viewer?.id, null),
    };
    if (payload.menuStructureLocked !== undefined) fields.menu_structure_locked = payload.menuStructureLocked === true;
    const answer = await writePage(organizationId, null, {
        p_actor: userId, p_reader_level: readerLevel, p_reader_held: (viewer?.limitingMarkers ?? []).map((m) => m.id),
        p_seen_level: null, p_seen_caveats: null, p_expected: null, p_overwrite: false, p_fields: fields, p_caveats: caveats, ...wordsArgs(body),
        p_from_wanted: fromWanted,
    });
    if (answer.status !== 'written') throw new Error('Failed to create wiki page');
    broadcastWikiUpdate(organizationId, 'tree');
    return { id: answer.id, updatedAt: answer.updatedAt };
}

/** The page as a write reads it. */
interface WritePageRow {
    id: string;
    title: string;
    classification_level: number | null;
    content: unknown;
    cover_image_url: string | null;
    parent_page_id: string | null;
    menu_structure_locked: boolean | null;
    updated_at: string | null;
    updated_by_id: number | null;
    wiki_page_limiting_markers: Array<{ marker_id: number }> | null;
}

/** Whether a write moves a page's classification: a level sent that differs, or a caveat set sent that differs. */
function reclassifies(seenLevel: number, seenCaveats: readonly number[], level: unknown, caveats: readonly number[] | null): boolean {
    if (level !== undefined && normalizeClassificationLevel(level) !== seenLevel) return true;
    if (caveats === null) return false;
    const next = [...new Set(caveats)].sort((a, b) => a - b);
    return next.length !== seenCaveats.length || next.some((c, n) => c !== seenCaveats[n]);
}

/** The level an editor opened on, as sent: a whole number from 0, else a refusal (never a guess). */
function openedLevelOf(raw: unknown): number {
    const n = typeof raw === 'number' ? raw : Number.NaN;
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid seen classification');
    return n;
}

/** The caveats an editor opened on, as sent: positive whole numbers (at most 100), sorted and distinct, else a refusal. */
function openedCaveatsOf(raw: unknown): number[] {
    if (!Array.isArray(raw) || raw.length > 100 || raw.some((n) => typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0)) {
        throw new Error('Invalid seen classification');
    }
    return [...new Set(raw as number[])].sort((a, b) => a - b);
}

/**
 * wiki:update_page. then, when the editor sends the level and caveats it opened on, a conflict (nothing written, overwrite or not)
 * if either has moved; the classification authority when the level or caveats change (cleared for both the old and the new level,
 * every new caveat this org's and held); the parent this org's and readable (a hidden parent is kept when "no parent" comes back);
 * then the save path. The level and caveats this check saw go to the write, which answers a conflict if either moved meanwhile,
 * overwrite or not, so no caveat is ever stripped by a race. `expectedUpdatedAt` is required: a newer page answers a conflict, and
 * a save naming no version is refused in words, unless `overwrite` (Overwrite anyway). The template fields from their allowlist.
 */
export async function updateWikiPage(rawId: string, payload: WikiPagePayload, userId: number, organizationId: string, viewer?: WikiViewerCtx | null): Promise<WikiSaveResult> {
    if (!organizationId) throw new Error('updateWikiPage: organizationId is required');
    const id = wikiPageIdOf(rawId);
    if (!id) throw gone(organizationId, null);
    const row = oneOf<WritePageRow>(await selectFrom('wiki_pages', 'id, title, classification_level, content, cover_image_url, parent_page_id, menu_structure_locked, updated_at, updated_by_id, wiki_page_limiting_markers(marker_id)')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle(), 'the page');
    if (!row) throw gone(organizationId, id);
    const seenLevel = normalizeClassificationLevel(row.classification_level);
    const seenCaveats = caveatIdsOf(row);
    if (!viewerCanSeeWikiPage({ classificationLevel: seenLevel, limitingMarkers: seenCaveats.map((m) => ({ id: m })) } as unknown as WikiPage, viewer ?? undefined)) {
        throw gone(organizationId, id, true);
    }

    // The classification the editor OPENED on (the body it holds was read at it). If the page's level or caveats moved since,
    // the save answers a conflict and writes nothing, overwrite or not: a page declassified and redacted while an editor sat
    // open never has the words it removed written back at the lower level.
    if (payload.seenLevel !== undefined || payload.seenMarkerIds !== undefined) {
        const openedLevel = payload.seenLevel === undefined ? seenLevel : openedLevelOf(payload.seenLevel);
        const openedCaveats = payload.seenMarkerIds === undefined ? seenCaveats : openedCaveatsOf(payload.seenMarkerIds);
        if (openedLevel !== seenLevel || openedCaveats.length !== seenCaveats.length || openedCaveats.some((c, n) => c !== seenCaveats[n])) {
            return { conflict: { at: row.updated_at ?? null, byId: row.updated_by_id ?? null, reclassified: true } };
        }
    }

    // The version the editor started from is required. A save naming none is refused in words (nothing saves blind), unless
    // the writer chose Overwrite anyway after a conflict (`overwrite: true`), which never skips the classification condition
    // above or in the write.
    const overwrite = payload.overwrite === true;
    let expected: string | null = null;
    if (payload.expectedUpdatedAt !== undefined && payload.expectedUpdatedAt !== null) {
        if (typeof payload.expectedUpdatedAt !== 'string' || Number.isNaN(Date.parse(payload.expectedUpdatedAt))) throw new Error('Invalid expectedUpdatedAt');
        expected = payload.expectedUpdatedAt;
    } else if (!overwrite) {
        throw new Error(WIKI_SAVE_STAMP_WORDS);
    }

    const fields: Record<string, unknown> = templateFieldsOf(organizationId, payload, viewer?.id, row.cover_image_url ?? null);
    // The house rule's three fields, checked before anything is written (wiki_write_page takes no help column).
    const houseRule = houseRuleFieldsOf(payload);
    let caveats: number[] | null = null;
    if (payload.classificationLevel !== undefined || payload.markerIds !== undefined) {
        const readerLevel = wikiViewerLevel(viewer);
        const newLevel = payload.classificationLevel !== undefined ? normalizeClassificationLevel(payload.classificationLevel) : seenLevel;
        if (Math.max(seenLevel, newLevel) > readerLevel) {
            throw new SecurityDenial("You are not cleared to change this page's classification.", {
                auditEvent: 'authz.clearance.denied', fields: { organizationId, currentLevel: seenLevel, newLevel, authorClearance: readerLevel },
            });
        }
        if (payload.classificationLevel !== undefined) fields.classification_level = newLevel;
        if (payload.markerIds !== undefined) caveats = await assertWriterCaveats(payload.markerIds, organizationId, viewer);
    }

    if (payload.title !== undefined) {
        const title = stripHtmlSingleLine(payload.title, 200);
        if (!title) throw new Error('Wiki page title is required');
        fields.title = title;
        // A new slug only on a rename, so the export's key stays put across saves.
        if (title !== row.title) fields.slug = slugFor(title);
    }
    if (payload.menuStructureLocked !== undefined) fields.menu_structure_locked = payload.menuStructureLocked === true;

    // #16: the lock guards menu STRUCTURE (the parent), never sibling order (reorderWikiPages).
    if (payload.parentPageId !== undefined) {
        const oldParent = row.parent_page_id || null;
        const asked = payload.parentPageId || null;
        // A page under a parent the writer may not read is shown with no parent (parentsForReader; listed apart), so the "no
        // parent" their editor sends back means "where it is": the hidden parent is kept, never dropped.
        const keepHidden = asked === null && oldParent !== null && !(await wikiPageReadable(organizationId, viewer, oldParent));
        if (!keepHidden) {
            const parent = await assertWriterParent(asked, organizationId, viewer, id);
            if (parent !== oldParent) {
                if (row.menu_structure_locked) throw new Error('This page\'s menu position is locked. Unlock it from page settings before changing its parent.');
                const refused = parent !== null ? await moveRefusal(organizationId, viewer, parent, id) : null;
                if (refused) throw new Error(refused);
                fields.parent_page_id = parent;
                // A moved page lands after every sibling there, as a create does (storedCeiling): never the order it held
                // under its old parent, and never one measured among only the siblings this writer reads.
                fields.sort_order = await nextSortOrder(organizationId, parent);
            }
        }
    }

    let words: Record<string, unknown> = { p_sections: null, p_excerpt: null, p_word_count: null, p_links: null };
    if (payload.content !== undefined) {
        const body = await bodyForSave(organizationId, viewer, payload.content, row.content, { fromKind: 'page', fromId: id });
        fields.content = body.content;
        words = wordsArgs(body);
    }

    const answer = await writePage(organizationId, id, {
        p_actor: userId, p_reader_level: wikiViewerLevel(viewer), p_reader_held: (viewer?.limitingMarkers ?? []).map((m) => m.id),
        p_seen_level: seenLevel, p_seen_caveats: seenCaveats, p_expected: expected, p_overwrite: overwrite,
        p_fields: fields, p_caveats: caveats, ...words,
    });
    if (answer.status === 'not_found') throw gone(organizationId, id);
    if (answer.status === 'conflict') return { conflict: { at: answer.at, byId: answer.byId, reclassified: answer.reclassified } };
    // The house rule, written once the page's own write held; this org's page only.
    if (houseRule) {
        const { error: ruleError } = await supabase.from('wiki_pages').update(houseRule).eq('id', answer.id).eq('organization_id', organizationId);
        handleSupabaseError({ error: ruleError, message: 'Failed to save the house rule' });
    }
    // A save that moved the level or the caveats resolves the out-of-date notice and clears its claim.
    const reclassified = reclassifies(seenLevel, seenCaveats, fields.classification_level, caveats);
    if (reclassified) await wikiStaleOnReclassify(organizationId, id);
    // The tree's shape moved (a rename, a move, the lock, the classification, a tree field of the template), else only the
    // page's words.
    const shape = reclassified || (fields.title !== undefined && fields.title !== row.title) || 'parent_page_id' in fields
        || 'template' in fields || 'doctrine_status' in fields || 'summary' in fields
        || (fields.menu_structure_locked !== undefined && fields.menu_structure_locked !== (row.menu_structure_locked === true));
    broadcastWikiUpdate(organizationId, shape ? 'tree' : 'page');
    return { id: answer.id, updatedAt: answer.updatedAt };
}

/**
 * wiki:delete_page. Refused in words while any page sits under it (no count, since a child may be unreadable). The delete
 * is ONE direct row delete, so 034's trigger turns the inbound links red (a level 0 page with no caveat, under its last
 * title) or removed, and the page's own rows cascade.
 */
export async function deleteWikiPage(rawId: string, organizationId: string, viewer?: WikiViewerCtx | null) {
    if (!organizationId) throw new Error('deleteWikiPage: organizationId is required');
    const id = wikiPageIdOf(rawId);
    if (!id) throw gone(organizationId, null);
    // Destroying a compartmented page is strictly more damaging than declassifying it. Same gate as an update.
    await assertViewerCanWritePage(id, organizationId, viewer ?? undefined);
    const under = rowsOf<{ id: string }>(await selectFrom('wiki_pages', 'id').eq('organization_id', organizationId).eq('parent_page_id', id).limit(1), 'the pages under it');
    if (under.length > 0) throw new Error(WIKI_DELETE_HAS_CHILDREN_WORDS);
    const { error } = await supabase.from('wiki_pages').delete().eq('id', id).eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete wiki page' });
    // The page's open out-of-date notices resolve (`system:page_deleted`).
    await wikiStaleOnDelete(organizationId, id);
    broadcastWikiUpdate(organizationId, 'tree');
}

/** A reorder names pages under one parent (as the writer is shown it). */
export const WIKI_REORDER_ONE_PARENT_WORDS = 'Reorder the pages under one parent at a time.';
/** A page listed apart (a withheld ancestor) is in title order: no reorder places it. */
export const WIKI_REORDER_ELSEWHERE_WORDS = 'Pages under Elsewhere in the wiki are listed by title, so they cannot be reordered.';
/** A reorder rewrites every page shown under the parent, so one with more than MAX_REORDER is refused (whatever is hidden). */
export const WIKI_REORDER_TOO_MANY_WORDS = `Pages can be reordered under a parent that holds at most ${MAX_REORDER} pages. This one holds more.`;

/**
 * wiki:reorder_pages. Each pair is a page and the PLACE the writer asks for it among the siblings they are shown (0, 1, 2 …),
 * never a number to store. Then a page listed apart (a withheld ancestor; then every page under ONE parent
 * (WIKI_REORDER_ONE_PARENT_WORDS; the top level is the true top-level pages). The siblings are the ones the writer may READ
 * there (the gate in SQL), at most MAX_REORDER of them, else refused in words: the bound is the count SHOWN, whatever is
 * hidden or however the stored orders are spaced. The named pages take their places, the others keep their order, and every
 * value written is one of two kinds, each the same for every reader in every world: a stored order a shown sibling ALREADY
 * held (the distinct ones, rising, from the first place), and, where ties left too few, one past every sibling's under the
 * parent (storedCeiling) and up. Never a value in a gap: whether a gap is empty depends on pages a more cleared reader sees
 * and this writer does not. Every shown sibling's slot is written (the work is a function of the shown count). A hidden
 * sibling is never written; only the highest stored order among them all is read, and never sent.
 */
export async function reorderWikiPages(pages: { id: string; sortOrder: number }[], organizationId: string, viewer?: WikiViewerCtx) {
    if (!organizationId) throw new Error('reorderWikiPages: organizationId is required');
    // It took the client array verbatim — no shape check, no length cap, no duplicate
    // rejection — and then ran TWO sequential round-trips per element (the per-page
    // write guard, then the UPDATE), so one request could pin a service-role
    // connection for 2N trips with N unbounded, on the pool every tenant on the
    // process shares. That is the hazard MAX_REORDER and REORDER_CONCURRENCY were
    // introduced to bound.
    const ordered = normalizeSortOrderPairs(pages, 'reorderWikiPages');

    // Gate every id before writing ANY of them, so a batch containing one page the
    // caller cannot see is refused whole rather than partially applied. Chunked for
    // the same reason the writes are.
    await runChunked(ordered, REORDER_CONCURRENCY, (p) =>
        assertViewerCanWritePage(p.id, organizationId, viewer));

    // The named pages' stored parents, the gate in SQL (a page gone meanwhile answers as one the writer may not read).
    const parentOf = await readableParentsOf(organizationId, viewer, ordered.map((p) => p.id));
    const lost = ordered.find((p) => !parentOf.has(p.id));
    if (lost) throw gone(organizationId, lost.id, true);
    // Listed apart is asked of EVERY named page before the one-parent rule: two pages listed apart may sit under different
    // withheld parents, which the writer must not learn from the words.
    const inTree = await treeMembership(organizationId, viewer, ordered.map((p) => ({ id: p.id, parent: parentOf.get(p.id) ?? null })), false);
    if (ordered.some((p) => !inTree.has(p.id))) throw new Error(WIKI_REORDER_ELSEWHERE_WORDS);
    const parent = parentOf.get(ordered[0].id) ?? null;
    if (ordered.some((p) => (parentOf.get(p.id) ?? null) !== parent)) throw new Error(WIKI_REORDER_ONE_PARENT_WORDS);

    const shown = rowsOf<{ id: string; sort_order: number | null }>(
        await shownSiblings(organizationId, viewer, parent, 'id, sort_order').order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(MAX_REORDER + 1),
        'the pages under the parent');
    if (shown.length > MAX_REORDER) throw new Error(WIKI_REORDER_TOO_MANY_WORDS);
    const siblings = shown.map((r) => ({ id: r.id, sortOrder: storedOrderOf(r.sort_order) })).sort(siblingOrder);
    if (ordered.some((p) => !siblings.some((s) => s.id === p.id))) throw new Error(WIKI_REORDER_ONE_PARENT_WORDS);
    const asked = new Map(ordered.map((p, n) => [p.id, { at: p.sortOrder, n }]));
    const next = siblings.filter((p) => !asked.has(p.id));
    const moved = siblings.filter((p) => asked.has(p.id))
        .sort((a, b) => asked.get(a.id)!.at - asked.get(b.id)!.at || asked.get(a.id)!.n - asked.get(b.id)!.n);
    for (const p of moved) next.splice(Math.min(asked.get(p.id)!.at, next.length), 0, p);
    // Each value written keeps every comparison a reader of any clearance can make: a held value compares with any other
    // sibling as its holder did, and a value past the ceiling is after them all. A tie lifted into a gap did not (the gap's
    // width depends on pages the writer may not read, and a more cleared reader sees which of them it passed).
    const held = [...new Set(siblings.map((p) => p.sortOrder))].sort((a, b) => a - b);
    const ceiling = await storedCeiling(organizationId, parent);
    const slots = next.map((_p, n) => (n < held.length ? held[n] : ceiling + 1 + (n - held.length)));
    // Every shown sibling's slot, changed or not: how many rows are written never depends on how the stored orders are spaced.
    const writes = next.map((p, n) => ({ id: p.id, sortOrder: slots[n] }));

    // The UPDATE result was DISCARDED here — no handleSupabaseError ran at all, so a
    // rejected sort_order was a silent no-op and the caller was told the reorder
    // succeeded. Errors are inspected now.
    const results = await runChunked(writes, REORDER_CONCURRENCY, (w) =>
        supabase.from('wiki_pages')
            .update({ sort_order: w.sortOrder })
            .eq('id', w.id)
            .eq('organization_id', organizationId));
    for (const r of results) {
        handleSupabaseError({ error: (r as { error: unknown }).error, message: 'Failed to reorder wiki pages' });
    }
    broadcastWikiUpdate(organizationId, 'tree');
}

export async function exportWikiPages(organizationId: string, viewer?: WikiViewerCtx): Promise<WikiExportBundle> {
    // Export is clearance-gated per-viewer too: a wiki:edit_page holder with low
    // clearance must not be able to download classified page bodies. Its own gated
    // read, every body projected for the exporter (readWikiExportPages).
    const exportPages = await readWikiExportPages(organizationId, viewer);

    const { data: org } = await supabase
        .from('organizations')
        .select('id, name')
        .eq('id', organizationId)
        .single();

    // Read strictly: a failure refuses the export rather than leaving the home config out as if there were none.
    const { data: homeRow, error: homeError } = await supabase
        .from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'wikiHomeConfig')
        .maybeSingle();
    handleSupabaseError({ error: homeError, message: 'Failed to read the wiki home config' });

    return {
        // Bundle v2 (each caveat's code beside its name, the template); a v1 bundle still imports.
        version: 2,
        exportedAt: new Date().toISOString(),
        sourceOrg: { id: organizationId, name: org?.name || 'Unknown' },
        // A featured page or a Start here the exporter may not read leaves no id, as on `main`.
        wikiHomeConfig: homeRow?.value ? await wikiHomeForReader(organizationId, viewer, homeRow.value as unknown as WikiHomeConfig) : null,
        pages: exportPages,
    };
}

/**
 * The slug a page the import creates keeps: the bundle's own (the match key a later import of the same file finds it by)
 * when it has a slug's shape, else a fresh one for its title. Never a function of another page: a suffix added only when
 * a page the importer reads held the slug told whoever reads the copy that such a page exists.
 */
function bundleSlugOf(raw: unknown, title: string): string {
    return typeof raw === 'string' && /^[a-z0-9-]{1,120}$/.test(raw) ? raw : slugFor(title);
}

/**
 * A live link's title, as an export carries it, kept as its words, so a link the importer may not see, or one to a
 * page of another org that the file does not carry, becomes a red link (a page) or plain words (any other kind) rather
 * than nothing. Run on a body whose walk budget was asserted first.
 */
function withLinkWords(node: unknown): unknown {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const n = node as Record<string, unknown>;
    if (n.type === WIKI_LINK_NODE) {
        const a = n.attrs && typeof n.attrs === 'object' ? n.attrs as Record<string, unknown> : null;
        return a && typeof a.title === 'string' && a.label === undefined ? { ...n, attrs: { ...a, label: a.title } } : n;
    }
    return Array.isArray(n.content) ? { ...n, content: n.content.map(withLinkWords) } : n;
}

/**
 * Every existing page the importer may READ, as (id, slug): the gate in SQL, keyset-paged to completion under
 * WIKI_IMPORT_SLUG_MAP_MAX, or an exception. A page the importer may not read is not in it, so the import treats its slug
 * as absent: never skipped, never overwritten, never a reason to change a slug, and no count depends on it.
 *
 * Both exits throw, on purpose. An empty map makes every page in the bundle look new — an "import" that duplicates the
 * entire wiki. There is no safe partial answer here, so the import does not start unless the map is complete.
 */
async function loadReadableWikiSlugs(organizationId: string, importer: WikiViewerCtx | null | undefined): Promise<Array<{ id: string; slug: string }>> {
    let read: { rows: Array<{ id: string; slug: string }>; cut: boolean };
    try {
        read = await readGatedPages<{ id: string; slug: string }>(organizationId, importer, 'id, slug', WIKI_IMPORT_SLUG_MAP_MAX, 'the existing pages');
    } catch (err) {
        log.error('wiki import: failed to read the existing slug map', { organizationId, err });
        throw new Error('Wiki import aborted: the existing page list could not be read, so update-vs-create cannot be decided safely. Nothing was changed. Please retry.', { cause: err });
    }
    if (read.cut) {
        log.error('wiki import: existing-page count exceeded the slug-map ceiling', { organizationId, ceiling: WIKI_IMPORT_SLUG_MAP_MAX });
        throw new Error(`Wiki import aborted: this organization has more than ${WIKI_IMPORT_SLUG_MAP_MAX} wiki pages, which is more than the importer can reconcile in one pass. Nothing was changed.`);
    }
    return read.rows;
}

/** An import naming a caveat the importer does not hold; one this org does not have reads the same (no oracle). */
export const wikiImportCaveatWords = (said: string): string => `This file names a caveat you do not hold: ${said}. Nothing was imported.`;

/** A caveat a bundle page names: v2's code and name, v1's name alone. */
interface BundleCaveat { code: string | null; name: string }

/** A bundle page's caveats as it names them (v2 `caveats`, v1 `markerNames`), else a refusal of the whole bundle. */
function bundleCaveatsNamed(page: WikiExportPage, version: 1 | 2): BundleCaveat[] {
    const invalid = () => new Error('Invalid wiki export bundle');
    const raw: unknown = version === 2 ? (page as { caveats?: unknown }).caveats : (page as { markerNames?: unknown }).markerNames;
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > 100) throw invalid();
    const out: BundleCaveat[] = [];
    for (const c of raw as unknown[]) {
        let code: string | null = null;
        let name: string;
        if (version === 1) {
            if (typeof c !== 'string') throw invalid();
            name = c.trim();
        } else {
            if (!c || typeof c !== 'object') throw invalid();
            const x = c as { code?: unknown; name?: unknown };
            if ((x.code !== undefined && x.code !== null && typeof x.code !== 'string') || (x.name !== undefined && typeof x.name !== 'string')) throw invalid();
            code = typeof x.code === 'string' && x.code.trim() !== '' ? x.code.trim() : null;
            name = typeof x.name === 'string' ? x.name.trim() : '';
        }
        if (code !== null || name !== '') out.push({ code, name });
    }
    return out;
}

/**
 * Each bundle page's caveats as this org's marker ids, before anything of the org's pages is read or written: every caveat
 * it names matched among the caveats the IMPORTER holds, by code first (bundle v2), then by name. One they do not hold and
 * one this org does not have answer alike (`wikiImportCaveatWords`, naming the file's own words: no oracle on the org's
 * caveats), so an honest round trip keeps a page's compartment and no page is ever written without a caveat its bundle
 * names. A v1 bundle from before caveats carried none.
 */
async function bundleCaveats(pages: readonly WikiExportPage[], version: 1 | 2, organizationId: string, importer: WikiViewerCtx | null | undefined): Promise<number[][]> {
    const named = pages.map((p) => bundleCaveatsNamed(p, version));
    if (named.every((n) => n.length === 0)) return named.map(() => []);
    const held = [...new Set((importer?.limitingMarkers ?? []).map((m) => m.id).filter((n) => Number.isSafeInteger(n) && n > 0))];
    const byName = new Map<string, number[]>();
    const byCode = new Map<string, number[]>();
    if (held.length > 0) {
        const rows = rowsOf<{ id: number; name: string | null; code: string | null }>(
            await selectFrom('security_limiting_markers', 'id, name, code').eq('organization_id', organizationId).in('id', held), 'the caveats you hold');
        for (const r of rows) {
            const name = (r.name ?? '').trim();
            const code = (r.code ?? '').trim();
            if (name) byName.set(name, [...(byName.get(name) ?? []), Number(r.id)]);
            if (code) byCode.set(code, [...(byCode.get(code) ?? []), Number(r.id)]);
        }
    }
    return named.map((cs) => {
        const ids: number[] = [];
        for (const c of cs) {
            const got = (c.code !== null ? byCode.get(c.code) : undefined) ?? (c.name !== '' ? byName.get(c.name) : undefined);
            if (!got) {
                throw new SecurityDenial(wikiImportCaveatWords(stripHtmlSingleLine(c.code ?? c.name, 64)), { auditEvent: 'authz.clearance.denied', fields: { organizationId } });
            }
            ids.push(...got);
        }
        return [...new Set(ids)].sort((a, b) => a - b);
    });
}

/** The import's second gate: the map holds wiki:add_page, an import also overwrites, so wiki:edit_page too. */
export function assertWikiImporter(importer: WikiViewerCtx | null | undefined, organizationId: string): void {
    if (!permissionSatisfied(importer?.permissions ? [...importer.permissions] : [], 'wiki:edit_page')) {
        throw new SecurityDenial('You need permission to edit wiki pages to import them.', {
            auditEvent: 'authz.permission_denied', fields: { organizationId },
        });
    }
}

/**
 * The bundle's home config with its page ids remapped to the pages the import landed them on: a featured or Start here
 * page the file carries becomes the page it skipped, created or overwrote; an id it cannot map is dropped (a Start here
 * it cannot map leaves the key out, so the stored one stays, and so does a featured list none of whose ids maps: the file
 * named pages, so it never empties the org's list). The source org's ids are never stored.
 */
function homeConfigFor(raw: unknown, landed: ReadonlyMap<string, string>): Partial<WikiHomeConfig> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid wiki home config payload');
    const given = raw as Partial<WikiHomeConfig>;
    const cfg: Partial<WikiHomeConfig> = { ...given };
    const mapId = (id: unknown): string | undefined => (typeof id === 'string' ? landed.get(id) : undefined);
    if (given.featuredPageIds !== undefined) {
        const named = Array.isArray(given.featuredPageIds) ? given.featuredPageIds : [];
        const mapped = [...new Set(named.map(mapId).filter((id): id is string => !!id))];
        if (named.length > 0 && mapped.length === 0) delete cfg.featuredPageIds;
        else cfg.featuredPageIds = mapped;
    }
    delete cfg.startHerePageId;
    const start = mapId(given.startHerePageId);
    if (start) cfg.startHerePageId = start;
    return cfg;
}

export async function importWikiPages(
    bundle: WikiExportBundle,
    mode: WikiImportMode,
    importHomeConfig: boolean,
    userId: number,
    organizationId: string,
    importer?: WikiViewerCtx | null,
): Promise<WikiImportResult> {
    if (!organizationId) throw new Error('importWikiPages: organizationId is required');
    const version = bundle?.version;
    if (!bundle || (version !== 1 && version !== 2) || !Array.isArray(bundle.pages)) {
        throw new Error('Invalid wiki export bundle');
    }
    // The page count FIRST, before any walk of the file: every check below is linear in it, and the writes are one each.
    if (bundle.pages.length > WIKI_IMPORT_PAGES_MAX) {
        throw refusedDenial(WIKI_IMPORT_TOO_MANY_WORDS, {
            auditEvent: 'wiki.import.too_many_pages', httpStatus: 413, clientCode: 'WIKI_IMPORT_TOO_MANY',
            fields: { organizationId, pages: bundle.pages.length, cap: WIKI_IMPORT_PAGES_MAX },
        });
    }
    if (mode !== 'skip' && mode !== 'overwrite' && mode !== 'new') {
        throw new Error(`Invalid import mode: ${mode}`);
    }
    // Every page an object with an id of its own: the plan, the parents and the links are keyed on it.
    const bundleIds = new Set<string>();
    for (const page of bundle.pages as unknown[]) {
        const id = page && typeof page === 'object' ? (page as { id?: unknown }).id : undefined;
        if (typeof id !== 'string' || id === '' || id.length > 128 || bundleIds.has(id)) throw new Error('Invalid wiki export bundle');
        bundleIds.add(id);
    }

    // Its level within the importer's clearance as it reads, so a refusal never depends on what the org already holds.
    const importerLevel = wikiViewerLevel(importer);
    for (const page of bundle.pages) {
        const requested = Math.max(0, Math.floor(Number(page.classificationLevel) || 0));
        if (requested > importerLevel) {
            throw new SecurityDenial('You are not cleared to import a page at this classification level.', {
                auditEvent: 'authz.clearance.denied',
                fields: { organizationId, requestedClassification: requested, authorClearance: importerLevel },
            });
        }
    }
    // A bundle page under itself, or a ring of bundle pages each under the next, is refused in words before anything is read.
    // One linear pass (pagesOnARing walks each page once), never a walk per page: a long chain is n steps, not n squared.
    const bundleParentOf = new Map<string, string | null>(bundle.pages.map((page) => [page.id, typeof page.parentPageId === 'string' ? page.parentPageId : null]));
    if (pagesOnARing(bundleParentOf).size > 0) throw new Error(WIKI_IMPORT_LOOP_WORDS);
    // Skip and overwrite match by slug: a file naming one slug for two pages is refused in words (the file's own shape).
    const matchesBySlug = mode !== 'new';
    if (matchesBySlug) {
        const named = new Set<string>();
        for (const page of bundle.pages) {
            if (typeof page.slug !== 'string') continue;
            if (named.has(page.slug)) throw new Error(WIKI_IMPORT_SLUG_TWICE_WORDS);
            named.add(page.slug);
        }
    }
    // ... and every caveat it names one the importer holds (bundleCaveats: by code, then name), whatever it would become.
    const caveatList = await bundleCaveats(bundle.pages, version, organizationId, importer);
    const caveatsOf = new Map<WikiExportPage, number[]>(bundle.pages.map((page, n) => [page, caveatList[n]]));
    const importerHeld = (importer?.limitingMarkers ?? []).map((m) => m.id);
    /** Bundle v2's template (a v1 page carries none: a new page is plain, an overwritten one keeps its own). */
    const templateOf = (page: WikiExportPage): string | null => (version === 2 && isWikiTemplate(page.template) ? page.template : null);

    // COMPLETE or throw — see loadReadableWikiSlugs. This map is what decides update-vs-insert below; a page the importer
    // may not read is not in it, so it is never matched (its slug reads as absent: a new page beside it, never a skip or an
    // overwrite of it).
    const existingRows = await loadReadableWikiSlugs(organizationId, importer);
    const slugToExistingId = new Map<string, string>();
    const holdersOf = new Map<string, number>();
    for (const row of existingRows) {
        slugToExistingId.set(row.slug, row.id);
        holdersOf.set(row.slug, (holdersOf.get(row.slug) ?? 0) + 1);
    }
    // A slug the file names that two pages the importer reads hold matches neither: refused in words, never a guess.
    if (matchesBySlug && bundle.pages.some((page) => typeof page.slug === 'string' && (holdersOf.get(page.slug) ?? 0) > 1)) {
        throw new Error(WIKI_IMPORT_SLUG_SHARED_WORDS);
    }

    type Plan =
        | { kind: 'insert'; targetId: string; slug: string; source: WikiExportPage }
        | { kind: 'update'; targetId: string; source: WikiExportPage }
        | { kind: 'skip'; targetId: string };

    const plans = new Map<string, Plan>();
    for (const page of bundle.pages) {
        const existingId = typeof page.slug === 'string' ? slugToExistingId.get(page.slug) : undefined;
        if (mode === 'skip' && existingId) {
            plans.set(page.id, { kind: 'skip', targetId: existingId });
        } else if (mode === 'overwrite' && existingId) {
            plans.set(page.id, { kind: 'update', targetId: existingId, source: page });
        } else {
            // A new page (its id is wiki_write_page's; this one only keys the plan until the write answers). "Add as new"
            // takes a fresh slug; otherwise the file's own, so importing the same file again finds it.
            const title = stripHtmlSingleLine(page.title, 200) || 'Untitled';
            plans.set(page.id, { kind: 'insert', targetId: randomUUID(), slug: mode === 'new' ? slugFor(title) : bundleSlugOf(page.slug, title), source: page });
        }
    }
    // No two bundle pages land on one page here (the slug checks above see to it; held here before anything is read or written).
    const targeted = new Set<string>();
    for (const plan of plans.values()) {
        if (targeted.has(plan.targetId)) throw new Error(WIKI_IMPORT_SLUG_TWICE_WORDS);
        targeted.add(plan.targetId);
    }
    // A page link to a page of the file is remapped through the plan: to the page it skips or overwrites at once, to a page
    // it creates once that page exists (the linking page's words written again, after every page: below). Any other link
    // is the save's: live if the importer may see its target in this org, else its words.
    const planOfLink = new Map<string, Plan>();
    for (const page of bundle.pages) {
        const id = wikiPageIdOf(page.id);
        if (id && !planOfLink.has(id)) planOfLink.set(id, plans.get(page.id)!);
    }

    // The bodies, every one before ANY write (a failed read refuses the whole import, never half of it): a live link's title
    // kept as its words (withLinkWords), sanitised with the Wiki page's profile (the link node kept), the file's own-org media
    // keys kept through it (sanitizeDocKeepingOwnMedia) and all media normalised to the importing org, the image cap, every node a nid; the links remapped; then the save path's link walk as the importer
    // (planWikiLinks: a node kept from the page it overwrites by its nid; any other lives only if its target is this org's
    // and one the importer may see, else it is a red link's words or plain text; a withheld node, with no id, is dropped).
    // Legacy content the sanitiser rejects (old rows stored `{}`) imports as an empty doc rather than aborting the batch. A table
    // over its bounds (a body exported before them) is held inside them ('hold'), never a reason to empty the page.
    const emptyDoc = () => ({ type: 'doc', content: [] });
    const cleanOf = (c: unknown): unknown => {
        if (!c || typeof c !== 'object') return emptyDoc();
        try {
            assertTiptapWalkBudget(c);
            const safe = normalizeDocMediaForStorage(organizationId, sanitizeDocKeepingOwnMedia(organizationId, withLinkWords(c), 'wikiPage', 'hold', WIKI_MEDIA), WIKI_MEDIA);
            assertDocImageCap(safe);
            return assignNids(safe);
        } catch { return emptyDoc(); }
    };
    /** The body with its links to pages of the file remapped; `first`: a link to a page the import creates is left out. */
    const remapLinks = (cleaned: unknown, keptNids: ReadonlySet<string>, first: boolean): unknown => mapWikiLinks(cleaned, (a) => {
        if (!a) return null;
        const kept = a.nid !== undefined && keptNids.has(`${a.kind}:${a.nid}`);
        const to = a.kind === 'page' && a.id !== undefined && !kept ? planOfLink.get(a.id) : undefined;
        if (!to) return { type: WIKI_LINK_NODE, attrs: a };
        if (to.kind === 'insert' && first) return null;
        return { type: WIKI_LINK_NODE, attrs: { ...a, id: to.targetId } };
    });
    const updateIds = [...plans.values()].filter((p) => p.kind === 'update').map((p) => p.targetId);
    type StoredRow = { id: string; content: unknown; parent_page_id: string | null; classification_level: number | null; updated_at: string | null; wiki_page_limiting_markers: Array<{ marker_id: number }> | null };
    const storedRows = new Map<string, StoredRow>();
    for (let i = 0; i < updateIds.length; i += 100) {
        const chunk = updateIds.slice(i, i + 100);
        const q = gateWikiPages(selectFrom('wiki_pages', `id, content, parent_page_id, classification_level, updated_at, wiki_page_limiting_markers(marker_id), ${WIKI_UNHELD_EMBED}`)
            .eq('organization_id', organizationId).in('id', chunk), importer);
        for (const r of rowsOf<StoredRow>(await q, 'the pages to overwrite')) storedRows.set(r.id, r);
    }
    if (updateIds.some((id) => !storedRows.has(id))) {
        throw new Error('Wiki import aborted: a page changed while the import was being prepared. Nothing was changed. Please retry.');
    }
    const levelOf = (page: WikiExportPage) => Math.max(0, Math.floor(Number(page.classificationLevel) || 0));
    // Every page the import writes takes the save path's words (wiki_write_page: its sections, excerpt, word count and link
    // rows rebuilt in the same transaction as its body, level and caveats), measured here, before any write. A link to a page
    // the import creates holds no words, so the second write's words are the first's.
    interface Words { content: unknown; text: WikiPageText; links: WikiLinkRowWrite[]; cleaned: unknown; keptNids: Set<string>; later: boolean }
    const words = new Map<Plan, Words>();
    for (const plan of plans.values()) {
        if (plan.kind === 'skip') continue;
        if (plan.kind === 'update') {
            // Cleared for the level the page holds AND the one it takes (a lower bundle level declassifies only for an
            // importer who may set it; the write then rebuilds the excerpt).
            const seen = normalizeClassificationLevel(storedRows.get(plan.targetId)!.classification_level);
            if (Math.max(seen, levelOf(plan.source)) > importerLevel) {
                throw new SecurityDenial("You are not cleared to change this page's classification.", {
                    auditEvent: 'authz.clearance.denied', fields: { organizationId, currentLevel: seen, newLevel: levelOf(plan.source), authorClearance: importerLevel },
                });
            }
        }
        const stored = plan.kind === 'update' ? storedRows.get(plan.targetId)!.content : null;
        const keptNids = new Set(collectWikiLinks(stored).flatMap((a) => (a.nid === undefined ? [] : [`${a.kind}:${a.nid}`])));
        // Bound like a save. An overwrite keeps the page's own pictures; a page imported as new keeps only the importer's own
        // uploads, so a key taken from a page the importer could read is never signed for the new page's readers.
        const cleaned = bindDocMediaToSaver(organizationId, cleanOf(plan.source.content), userId, stored);
        if (collectWikiLinks(cleaned).length > WIKI_LINKS_PER_SOURCE_MAX) throw new Error(WIKI_TOO_MANY_LINKS_WORDS);
        const first = remapLinks(cleaned, keptNids, true);
        const later = collectWikiLinks(first).length !== collectWikiLinks(cleaned).length;
        const source: WikiLinkSource | null = plan.kind === 'update' ? { fromKind: 'page', fromId: plan.targetId } : null;
        const planned = await planWikiLinks(organizationId, importer, first, stored, source);
        const content = assignHeadingIds(planned.doc);
        const text = pageText(content);
        if (pageTextChars(text) > WIKI_PAGE_TEXT_MAX) throw new Error(WIKI_TOO_LONG_WORDS);
        words.set(plan, { content, text, links: planned.rows, cleaned, keptNids, later });
    }

    // The stored order (never the bundle's number, which is the exporter's place): each page the import places under a parent
    // lands after every sibling there (nextSortOrder), in the bundle's order among the pages placed with
    // it. An overwritten page the import leaves where it is keeps its order. All read before any write.
    const freshIds = new Set([...plans.values()].filter((p) => p.kind === 'insert').map((p) => p.targetId));
    const parentPlanOf = (page: WikiExportPage): Plan | undefined => (page.parentPageId ? plans.get(page.parentPageId) : undefined);
    /** An overwritten page moves when its bundle names a parent the import knows and that parent is not where it sits. */
    const moves = (page: WikiExportPage, self: Plan): boolean => {
        const parentPlan = parentPlanOf(page);
        return self.kind === 'update' && !!parentPlan && (storedRows.get(self.targetId)!.parent_page_id ?? null) !== parentPlan.targetId;
    };
    const groups = new Map<string, WikiExportPage[]>();
    for (const page of bundle.pages) {
        const self = plans.get(page.id);
        if (!self || self.kind === 'skip') continue;
        if (self.kind === 'update' && !moves(page, self)) continue;
        const key = parentPlanOf(page)?.targetId ?? '';
        const group = groups.get(key);
        if (group) group.push(page); else groups.set(key, [page]);
    }

    // No page under itself (WIKI_IMPORT_LOOP_WORDS), measured on the tree as it would stand after the import: each page the
    // import places takes its new parent, every other page its stored one, read with the gate in SQL. A stored page MOVED
    // whose walk meets a page the importer may not read is refused as updateWikiPage refuses it (moveRefusal), whatever lies
    // above, so a ring through a withheld page is never written. A new page's walk stops there, as a create may place one
    // under a page listed apart: a new ring through stored pages always holds a moved page, whose own walk refuses it.
    const newParentOf = new Map<string, string | null>();
    const movedIds = new Set<string>();
    for (const page of bundle.pages) {
        const self = plans.get(page.id);
        if (!self || self.kind === 'skip') continue;
        if (self.kind === 'insert' || moves(page, self)) newParentOf.set(self.targetId, parentPlanOf(page)?.targetId ?? null);
        if (self.kind === 'update' && moves(page, self)) movedIds.add(self.targetId);
    }
    const storedParentOf = new Map<string, string | null>([...storedRows.values()].map((r) => [r.id, r.parent_page_id ?? null]));
    // Each page's walk is remembered (`endOf`: what the chain from that page ends at), so every page is walked once, never
    // once per page placed under it (a chain of n pages was n squared steps). `ring`: the page is on a ring; `tail`: its chain
    // runs into a ring it is not on; `withheld`: into a page the importer may not read; `root`: to the top.
    type ChainEnd = 'root' | 'withheld' | 'ring' | 'tail';
    const endOf = new Map<string, ChainEnd>();
    const unreadable = new Set<string>();
    const parentAfter = async (id: string): Promise<string | null | undefined> => {
        if (newParentOf.has(id)) return newParentOf.get(id) ?? null;
        if (!storedParentOf.has(id)) {
            if (unreadable.has(id)) return undefined;
            const got = await readableParentsOf(organizationId, importer, [id]);
            if (!got.has(id)) { unreadable.add(id); return undefined; }
            storedParentOf.set(id, got.get(id) ?? null);
        }
        return storedParentOf.get(id) ?? null;
    };
    const chainEnd = async (start: string): Promise<ChainEnd> => {
        const path: string[] = [];
        const onPath = new Map<string, number>();
        let cur: string | null = start;
        let end: ChainEnd;
        for (;;) {
            if (cur === null) { end = 'root'; break; }
            const known = endOf.get(cur);
            if (known !== undefined) { end = known === 'ring' ? 'tail' : known; break; }
            const at = onPath.get(cur);
            if (at !== undefined) {
                for (const id of path.slice(at)) endOf.set(id, 'ring');
                path.length = at;
                end = 'tail';
                break;
            }
            const parent = await parentAfter(cur);
            if (parent === undefined) { endOf.set(cur, 'withheld'); end = 'withheld'; break; }
            onPath.set(cur, path.length);
            path.push(cur);
            cur = parent;
        }
        for (const id of path) endOf.set(id, end);
        return endOf.get(start) ?? end;
    };
    for (const selfId of newParentOf.keys()) {
        const end = await chainEnd(selfId);
        if (end === 'ring') throw new Error(WIKI_IMPORT_LOOP_WORDS);
        if (end === 'withheld' && movedIds.has(selfId)) throw new Error(WIKI_MOVE_UNDER_ELSEWHERE_WORDS);
    }

    const placedOrder = new Map<WikiExportPage, number>();
    for (const [key, members] of groups) {
        const parent = key === '' ? null : key;
        const base = parent !== null && freshIds.has(parent) ? 0 : await nextSortOrder(organizationId, parent);
        members
            .map((page, n) => ({ page, n, asked: Math.floor(Number(page.sortOrder)) || 0 }))
            .sort((a, b) => a.asked - b.asked || a.n - b.n)
            .forEach(({ page }, rank) => placedOrder.set(page, base + rank));
    }

    // The writes, a parent before the pages under it (the bundle has no loop: refused above), each ONE wiki_write_page: a
    // new page with its parent, level, caveats, template, words and link rows; an overwrite with the level and caveats the
    // gated read above saw and the version it read (a page reclassified or saved since answers a conflict and nothing of it
    // is written: counted in
    // `changedMeanwhile`), its caveats AND the bundle's (an import never strips one), its new parent and order when it moves.
    // No bare row write.
    const byBundleId = new Map(bundle.pages.map((page) => [page.id, page]));
    const writeOrder: WikiExportPage[] = [];
    const placed = new Set<WikiExportPage>();
    // Iterative (a chain of n pages is never n frames deep): climb to the first page already placed, then place the climb
    // top down, each parent before the pages under it.
    for (const page of bundle.pages) {
        const climb: WikiExportPage[] = [];
        for (let cur: WikiExportPage | undefined = page; cur && !placed.has(cur); cur = cur.parentPageId ? byBundleId.get(cur.parentPageId) : undefined) {
            placed.add(cur);
            climb.push(cur);
        }
        for (let i = climb.length - 1; i >= 0; i--) writeOrder.push(climb[i]);
    }

    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let changedMeanwhile = 0;
    const reader = { p_actor: userId, p_reader_level: importerLevel, p_reader_held: importerHeld };
    const done = new Set<Plan>();
    /** Each bundle page id and the page it landed on (skipped, created or overwritten): the home config's map. */
    const landed = new Map<string, string>();
    /** The pages whose words are written again once every page exists, at the level and caveats their write left. */
    const again: Array<{ plan: Plan; level: number; caveats: number[]; updatedAt: string }> = [];
    for (const page of writeOrder) {
        const plan = plans.get(page.id);
        if (!plan || done.has(plan)) continue;
        done.add(plan);
        if (plan.kind === 'skip') { skipped += 1; landed.set(page.id, plan.targetId); continue; }
        const body = words.get(plan)!;
        const title = stripHtmlSingleLine(plan.source.title, 200) || 'Untitled';
        const parentTarget = parentPlanOf(page)?.targetId ?? null;
        const template = templateOf(plan.source);
        if (plan.kind === 'insert') {
            const caveats = caveatsOf.get(plan.source) ?? [];
            const answer = await writePage(organizationId, null, {
                ...reader, p_seen_level: null, p_seen_caveats: null, p_expected: null, p_overwrite: false,
                p_fields: {
                    title, slug: plan.slug, content: body.content, classification_level: levelOf(plan.source),
                    parent_page_id: parentTarget, sort_order: placedOrder.get(page) ?? 0, ...(template ? { template } : {}),
                },
                p_caveats: caveats, ...wordsArgs(body),
            });
            if (answer.status !== 'written') throw new Error('Failed to import wiki pages');
            // The pages under it name it by the id the write gave it.
            plan.targetId = answer.id;
            landed.set(page.id, answer.id);
            if (body.later) again.push({ plan, level: levelOf(plan.source), caveats, updatedAt: answer.updatedAt });
            inserted += 1;
            continue;
        }
        const current = storedRows.get(plan.targetId)!;
        const seenCaveats = caveatIdsOf(current);
        const fields: Record<string, unknown> = { title, content: body.content, classification_level: levelOf(plan.source) };
        if (template) fields.template = template;
        if (placedOrder.has(page)) {
            fields.parent_page_id = parentTarget;
            fields.sort_order = placedOrder.get(page);
        }
        const nextCaveats = [...new Set([...seenCaveats, ...(caveatsOf.get(plan.source) ?? [])])].sort((a, b) => a - b);
        const answer = await writePage(organizationId, plan.targetId, {
            ...reader, p_seen_level: normalizeClassificationLevel(current.classification_level), p_seen_caveats: seenCaveats,
            // The version the gated read above saw (nothing saves blind): a page saved since answers a conflict, as a page
            // reclassified since does, and nothing of it is written.
            p_expected: current.updated_at, p_overwrite: false, p_fields: fields, p_caveats: nextCaveats, ...wordsArgs(body),
        });
        if (answer.status === 'written') {
            updated += 1;
            landed.set(page.id, plan.targetId);
            if (body.later) again.push({ plan, level: levelOf(plan.source), caveats: nextCaveats, updatedAt: answer.updatedAt });
            // An overwrite that moved the level or the caveats resolves the out-of-date notice and clears its claim.
            if (reclassifies(normalizeClassificationLevel(current.classification_level), seenCaveats, fields.classification_level, nextCaveats)) {
                await wikiStaleOnReclassify(organizationId, plan.targetId);
            }
        } else changedMeanwhile += 1;
    }

    // The links to the pages the import created, now that each exists: the linking page's words again, every other node kept
    // by its nid as the first write stored it (and its row as the row is), the remapped ones new (in this org and readable by
    // the importer, who wrote them: live). ONE wiki_write_page each, at the level, caveats and version its first write left:
    // a page reclassified or saved in between keeps the first write's words (logged; it is counted once, as imported).
    for (const { plan, level, caveats, updatedAt } of again) {
        const body = words.get(plan)!;
        const planned = await planWikiLinks(organizationId, importer, remapLinks(body.cleaned, body.keptNids, false), body.content, { fromKind: 'page', fromId: plan.targetId });
        const content = assignHeadingIds(planned.doc);
        const answer = await writePage(organizationId, plan.targetId, {
            ...reader, p_seen_level: level, p_seen_caveats: caveats, p_expected: updatedAt, p_overwrite: false,
            p_fields: { content }, p_caveats: null, ...wordsArgs({ text: pageText(content), links: planned.rows }),
        });
        if (answer.status !== 'written') log.warn('wiki import: a page changed before its links to the pages imported with it were written', { organizationId });
    }

    let homeConfigApplied: boolean | undefined;
    if (importHomeConfig && bundle.wikiHomeConfig) {
        // LAST step, after every page insert/update has already committed — and
        // updateWikiHomeConfig can legitimately throw (a bundle doc over the shared
        // image cap, a non-object payload). Letting that propagate reports the whole
        // import as failed when the pages are already in, which is both untrue and
        // misleading about what a retry would do (in 'new' mode it duplicates every
        // page it just created). Log, carry on, and REPORT the partial outcome — a
        // swallowed failure the admin is never told about is its own defect.
        try {
            // The ids remapped to the pages the import landed them on, or dropped (homeConfigFor). The importer is the
            // writer: a featured page they may not read is kept, after their list, as on the editor's save (never
            // replaced wholesale by a bundle that could not name it). No importer reads as level 0. A table over the
            // bound in the bundle's welcome is held, as the same table on a page is.
            const cfg = homeConfigFor(bundle.wikiHomeConfig, landed);
            try {
                await updateWikiHomeConfig(cfg, organizationId, importer ?? {}, { tables: 'hold' });
            } catch (err) {
                // A Start here that landed on a page that is not an onboarding page: the rest of the home is applied once
                // more without it, and the stored Start here stays.
                if (!(err instanceof Error && err.message === WIKI_START_HERE_TEMPLATE_WORDS) || cfg.startHerePageId === undefined) throw err;
                const rest: Partial<WikiHomeConfig> = { ...cfg };
                delete rest.startHerePageId;
                await updateWikiHomeConfig(rest, organizationId, importer ?? {}, { tables: 'hold' });
            }
            homeConfigApplied = true;
        } catch (err) {
            log.error('wiki import: failed to apply home config', { err });
            homeConfigApplied = false;
        }
    }

    broadcastWikiUpdate(organizationId, 'tree');
    return {
        inserted, updated, skipped,
        ...(changedMeanwhile > 0 ? { changedMeanwhile } : {}),
        ...(homeConfigApplied === undefined ? {} : { homeConfigApplied }),
    };
}

/** How many pages this reader may read (the gate in SQL, a count): the Wiki tools' figure (lib/db/console.ts). Strict. */
export async function countWikiPagesForReader(organizationId: string, viewer: WikiViewerCtx | null | undefined): Promise<number> {
    if (!organizationId) throw new Error('countWikiPagesForReader: organizationId is required');
    return countOf(await gateWikiPages(selectFrom('wiki_pages', `id, ${WIKI_UNHELD_EMBED}`, true).eq('organization_id', organizationId), viewer), 'the wiki pages');
}
