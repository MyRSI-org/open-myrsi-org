// =============================================================================
// The pages a signer may put in a wiki-pages term
// =============================================================================
// The ONE predicate the term's page picker (pages.ts readPageScopeOptions) and the term's write (terms.ts proposeTerm)
// share, so the server holds what the picker shows: a page goes in the scope only when the signer may read it in our own
// Wiki (wiki:view; the Wiki's reader gate, gateWikiPages, at the LOWER of their level and the term's limit, their caveats
// held or not) and it bears no caveat that does not travel (gateOutsiderCaveats over the org's travelling caveats). The
// term's limit is never above the signer's own level: a page reclassified upward later is then withheld from the partner
// by the limit, never shared above the clearance of whoever signed. No permission bypasses it ("you may only share a page
// you may read"). Kept apart from pages.ts and terms.ts (pages.ts reads terms.ts) so both take it without an import cycle.

import { SecurityDenial } from '../../errors.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { selectFrom, rowsOf } from '../intel/reads/common.js';
import { gateOutsiderCaveats, WIKI_OUTSIDER_EMBED } from '../wikiLinks.js';
import { gateWikiPages, wikiViewerLevel, WIKI_UNHELD_EMBED, type WikiViewerCtx } from '../wikiGate.js';
import type { IntelReaderSource } from '../../intelReader.js';

const MARKER_PAGE = 1000;
const MARKER_MAX_PAGES = 20;

/** A caveat travels to a partner only when its org marked it so (sync_restricted false); NULL or unread is restricted. */
export const travels = (m: { sync_restricted: boolean | null }): boolean => m.sync_restricted === false;

/** Every caveat of the org that travels (the picker's and the write's allow-list), paged by id to an empty page. Strict. */
export async function travellingOfOrg(org: string): Promise<Set<number>> {
    const out = new Set<number>();
    let cursor: number | null = null;
    for (let page = 0; ; page++) {
        if (page >= MARKER_MAX_PAGES) throw new Error('travellingOfOrg: the caveat listing did not end');
        let q = selectFrom('security_limiting_markers', 'id, sync_restricted').eq('organization_id', org);
        if (cursor !== null) q = q.gt('id', cursor);
        const marks = rowsOf<{ id: number; sync_restricted: boolean | null }>(await q.order('id', { ascending: true }).limit(MARKER_PAGE), 'the caveats');
        if (marks.length === 0) return out;
        for (const m of marks) if (travels(m)) out.add(Number(m.id));
        cursor = Number(marks[marks.length - 1].id);
    }
}

/** The signer as the session carries them (the dispatcher's resolved member, or the query's). */
export type PageSigner = WikiViewerCtx | IntelReaderSource;

/** The signer as the Wiki's reader gate reads them, at the lower of their level and the term's limit: their own caveats
 *  (only well-formed ids), never a bypass. */
export function signerAtLimit(viewer: PageSigner | null | undefined, ceiling: number): WikiViewerCtx {
    const level = wikiViewerLevel({ clearanceLevel: viewer?.clearanceLevel ?? null });
    const limitingMarkers = (viewer?.limitingMarkers ?? []).flatMap((m) => {
        const id = (m as { id?: unknown } | null | undefined)?.id;
        return typeof id === 'number' && Number.isSafeInteger(id) ? [{ id }] : [];
    });
    return { id: viewer?.id ?? null, permissions: viewer?.permissions ?? null, limitingMarkers, clearanceLevel: { level: Math.min(level, ceiling) } };
}

/**
 * The words a signer reads when a page they named may not go in the term: one answer for a page that is missing, another
 * org's or one they may not read (they read the same, so no refusal tells a page above them exists).
 */
export const SCOPE_PAGES_WORDS = "Name only your own org's pages, and only pages you may read at the term's limit.";
/** The term's limit above the signer's own clearance. */
export const SCOPE_CEILING_WORDS = 'The classification limit cannot be above your own clearance.';
/** A signer who cannot use our Wiki names no page. */
export const SCOPE_WIKI_WORDS = 'Naming wiki pages in a term needs access to the Wiki.';

/**
 * Refuse a signer who may not grant wiki pages at `ceiling` at all: no wiki:view, or a limit above their own level. Reads
 * nothing, so it runs before any page id is looked up (a signer without the Wiki learns nothing of our pages). A
 * SecurityDenial (audited).
 */
export function assertSignerMayGrantPages(organizationId: string, viewer: PageSigner | null | undefined, ceiling: number): void {
    if (!organizationId) throw new Error('assertSignerMayGrantPages: organizationId is required');
    const fields = { fn: 'proposeTerm', organizationId };
    if (!permissionSatisfied(viewer?.permissions ?? null, 'wiki:view')) {
        throw new SecurityDenial(SCOPE_WIKI_WORDS, { auditEvent: 'authz.permission.denied', fields: { ...fields, permission: 'wiki:view' } });
    }
    if (!Number.isSafeInteger(ceiling) || ceiling > wikiViewerLevel({ clearanceLevel: viewer?.clearanceLevel ?? null })) {
        throw new SecurityDenial(SCOPE_CEILING_WORDS, { auditEvent: 'authz.clearance.denied', fields: { ...fields, field: 'ceiling' } });
    }
}

/**
 * Refuse any page that is not one the picker would offer the signer at `ceiling`: read in `organizationId` through the
 * Wiki's reader gate at the lower of their level and the limit, and the travelling-caveat allow-list. A miss is a
 * SecurityDenial in SCOPE_PAGES_WORDS (the words another org's page gets too) before anything is written. A failed read
 * throws.
 */
export async function assertScopePagesReadable(
    organizationId: string, viewer: PageSigner | null | undefined, pageIds: readonly string[], ceiling: number,
): Promise<void> {
    if (!organizationId) throw new Error('assertScopePagesReadable: organizationId is required');
    const ids = [...new Set(pageIds)];
    if (ids.length === 0) return;
    const got = rowsOf<{ id: string }>(await gateOutsiderCaveats(
        gateWikiPages(selectFrom('wiki_pages', `id, ${WIKI_UNHELD_EMBED}, ${WIKI_OUTSIDER_EMBED}`)
            .eq('organization_id', organizationId).in('id', ids), signerAtLimit(viewer, ceiling)),
        await travellingOfOrg(organizationId),
    ).limit(ids.length), 'the term\'s pages');
    const found = new Set(got.map((r) => String(r.id)));
    if (ids.some((id) => !found.has(id))) {
        throw new SecurityDenial(SCOPE_PAGES_WORDS, { auditEvent: 'authz.clearance.denied', fields: { fn: 'proposeTerm', organizationId, field: 'pageIds' } });
    }
}
