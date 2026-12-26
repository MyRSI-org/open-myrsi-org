// `academy_catalogue`: the org's published courses, keyset by title (then id), at most ACADEMY_PAGE_MAX a page. `q` (a
// title search) and the delivery quick row run IN SQL, so the page carries listMetaOf's meta. Each row's duration
// (courseDuration over its outline), award, and the viewer's meets against its bar: computed per row, never a filter.
import { supabase } from '../../common.js';
import { signScalarMedia } from '../../../orgMediaScalar.js';
import { listMetaOf } from '../../../listMeta.js';
import { containsForOr } from '../../../pgrest.js';
import { meetsPosition, type PositionBar } from '../../../structure/requirements.js';
import { readMemberFacts } from '../../vacancies.js';
import { ACADEMY_PAGE_MAX, type AcademyCatalogueRow, type AcademyPage } from '../../../academyReads.js';
import type { AcademyDelivery } from '../../../academy.js';
import type { WikiViewerCtx } from '../../wikiGate.js';
import { requiredReadingMinutes } from '../../wikiReading.js';
import { matchWords, rowsOrThrow } from '../../search/text.js';
import {
    barOf, certRef, durationOf, lessonIdsOf, encodeCursor, keysetAfter, readCertRefs, readCourseRequirements, readOutlines, requireOrg, rowsOf,
} from './common.js';

export interface CatalogueQuery {
    limit: number;
    /** The last row's title and id (decoded and checked by the dispatcher). */
    after: [string, string] | null;
    q: string | null;
    delivery: AcademyDelivery | null;
    /** The acting member as the Wiki's gate reads them (each lesson's required reading they may read); absent, none. */
    reader?: WikiViewerCtx | null;
}

export const CATALOGUE_COLS = 'id, title, description, icon, image_url, delivery, access, certification_id, unit_id, min_rank_id';
export interface CatalogueCourseRow {
    id: string; title: string; description: string | null; icon: string | null; image_url: string | null; delivery: string; access: string;
    certification_id: number | null; unit_id: number | null; min_rank_id: number | null;
}

export const clampPage = (n: number, max: number = ACADEMY_PAGE_MAX): number => Math.min(Math.max(Math.trunc(n) || max, 1), max);

/**
 * The viewer measured against each bar (null where a course asks nothing): one facts read for the page, never per row.
 * Strict: a facts read that fails throws, so a meets line never reads "meets" for "could not tell".
 */
export async function meetsFor(
    organizationId: string, viewerId: number, bars: ReadonlyMap<string, PositionBar | null>, nowMs: number,
): Promise<Map<string, { met: number; of: number; gaps: ReturnType<typeof meetsPosition>['gaps'] }>> {
    const asked = [...bars.values()].filter((b): b is PositionBar => b !== null);
    const out = new Map<string, { met: number; of: number; gaps: ReturnType<typeof meetsPosition>['gaps'] }>();
    if (asked.length === 0) return out;
    const { facts, ladder } = await readMemberFacts(organizationId, viewerId, asked, nowMs);
    for (const [courseId, bar] of bars) {
        if (!bar) continue;
        const r = meetsPosition(facts, bar, ladder, nowMs);
        out.set(courseId, { met: r.met, of: r.of, gaps: r.gaps });
    }
    return out;
}

export async function readAcademyCatalogue(organizationId: string, viewerId: number, q: CatalogueQuery, nowMs: number = Date.now()): Promise<AcademyPage<AcademyCatalogueRow>> {
    requireOrg('readAcademyCatalogue', organizationId);
    const limit = clampPage(q.limit);
    let query = supabase.from('academy_courses').select(CATALOGUE_COLS)
        .eq('organization_id', organizationId).eq('status', 'published');
    if (q.delivery) query = query.eq('delivery', q.delivery);
    if (q.q) query = query.or(`title.imatch.${containsForOr(q.q)}`);
    if (q.after) query = query.or(keysetAfter([{ col: 'title', asc: true, value: q.after[0] }, { col: 'id', asc: true, value: q.after[1] }]));
    const rows = rowsOf<CatalogueCourseRow>(await query.order('title', { ascending: true }).order('id', { ascending: true }).limit(limit + 1), 'the catalogue');
    const cut = rows.slice(0, limit);
    const ids = cut.map((c) => c.id);
    const [outlines, certs, requirements] = await Promise.all([
        readOutlines(ids),
        readCertRefs(organizationId, cut.map((c) => c.certification_id)),
        readCourseRequirements(organizationId, ids),
    ]);
    // Each lesson's required reading, over the pages this reader may read.
    const required = await requiredReadingMinutes(organizationId, q.reader ?? null, lessonIdsOf(outlines.values()));
    const bars = new Map(cut.map((c) => [c.id, barOf(c, requirements.get(c.id))] as const));
    const meets = await meetsFor(organizationId, viewerId, bars, nowMs);
    const last = cut[cut.length - 1];
    // A cover of ours is its key, signed for this gated read (lib/orgMediaScalar.ts).
    const shown = await signScalarMedia(organizationId, 'academy', cut, (c) => c.image_url, (c, image_url) => ({ ...c, image_url }));
    return {
        rows: shown.map((c): AcademyCatalogueRow => {
            const row: AcademyCatalogueRow = {
                id: c.id, title: c.title, description: c.description ?? null, icon: c.icon ?? null, imageUrl: c.image_url ?? null,
                delivery: c.delivery as AcademyDelivery, access: c.access, duration: durationOf(c.delivery, outlines.get(c.id), required),
                award: c.certification_id == null ? null : certRef(certs.get(c.certification_id)),
            };
            const m = meets.get(c.id);
            if (m) row.meets = m;
            return row;
        }),
        meta: listMetaOf(cut, limit),
        next: rows.length > limit && last ? encodeCursor([last.title, last.id]) : null,
    };
}

// ── The courses a search finds ─────────────────────────────────────────────

/** What a course search matches, for the contract and searchMatrix: the title, as the catalogue's own search reads it. */
export const COURSE_SEARCH_COLUMNS: readonly string[] = Object.freeze(['title']);

/**
 * The org's PUBLISHED courses (the catalogue's rule, in SQL) holding every word in the title, in the catalogue's order and
 * select, at most `limit` (the caller asks one more than it shows); or, for the recents' re-check, these ids under the same
 * rule. A failure throws with its code alone (a message can quote the filter).
 */
export async function searchCatalogueCourses(organizationId: string, narrow: { words: readonly string[] } | { ids: readonly string[] }, limit: number): Promise<CatalogueCourseRow[]> {
    requireOrg('searchCatalogueCourses', organizationId);
    let query = supabase.from('academy_courses').select(CATALOGUE_COLS).eq('organization_id', organizationId).eq('status', 'published');
    if ('words' in narrow) query = matchWords(query, COURSE_SEARCH_COLUMNS, narrow.words);
    else query = query.in('id', narrow.ids.filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)));
    return rowsOrThrow<CatalogueCourseRow>(await query.order('title', { ascending: true }).order('id', { ascending: true }).limit(clampPage(limit, 51)), 'the courses searched');
}
