// =============================================================================
// The dossier's Cited by
// =============================================================================
// The wiki pages holding a live link to an Intelligence subject, as THIS reader may read them: the Wiki's gate in the query
// (gateWikiPages, the caveat half as the marker anti-join), so a page they may not read is dropped in the server before the
// cap and leaves no count, no place and no meta behind. At most WIKI_CITED_BY_MAX, the most recently updated first. Called
// only by the dossier read (lib/db/intel/reads/subject.ts readSubjectFile), AFTER the subject's own gate: a subject the
// reader cannot open reads nothing here.
//
// Null, not an empty list, for a reader who does not read the Wiki: no wiki:view, the Wiki switched off, or a Client (the
// system Client ROLE ID, failing closed when the role cannot be placed). Strict: a failed read throws (the dossier's 500).
// Kept apart from wikiHome.ts / wikiLinks.ts, which import the Intelligence reads (no import cycle through subject.ts).
import { gateWikiPages, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { selectFrom, rowsOf } from './intel/reads/common.js';
import { isClientCallerFailClosed, isModuleOn } from './common.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { listMetaOf } from '../listMeta.js';
import { isWikiTemplate } from '../wiki/vocab.js';
import type { IntelCitedBy } from '../intelReads.js';
import type { WikiBacklink } from '../../types.js';

/** Cited by's pages, at most. */
export const WIKI_CITED_BY_MAX = 10;

/** The inner embed that keeps a page only when it holds a live link to the subject (the org pair key, as Linked from's). */
const CITING = 'inbound:wiki_page_links!inner(nid)';

/** Does this reader read the Wiki at all (wiki:view through the ladder, the Wiki on, never a Client)? */
async function readsWiki(organizationId: string, viewer: WikiViewerCtx): Promise<boolean> {
    if (!permissionSatisfied(viewer.permissions ?? [], 'wiki:view')) return false;
    const [on, client] = await Promise.all([
        isModuleOn(organizationId, 'wiki'),
        isClientCallerFailClosed(organizationId, { roleId: viewer.roleId ?? null }),
    ]);
    return on && !client;
}

/**
 * The wiki pages citing `subjectId` that this reader may read, newest first, at most WIKI_CITED_BY_MAX; null when the reader
 * does not read the Wiki. The caller has already opened the subject for this reader.
 */
export async function readWikiCitedBy(organizationId: string, viewer: WikiViewerCtx | null | undefined, subjectId: string): Promise<IntelCitedBy | null> {
    if (!organizationId) throw new Error('readWikiCitedBy: organizationId is required');
    if (!viewer || !subjectId || !(await readsWiki(organizationId, viewer))) return null;
    const query = gateWikiPages(selectFrom('wiki_pages', `id, title, template, updated_at, ${WIKI_UNHELD_EMBED}, ${CITING}`)
        .eq('organization_id', organizationId)
        .eq('inbound.from_kind', 'page').eq('inbound.to_kind', 'subject').eq('inbound.to_id', subjectId), viewer)
        .order('updated_at', { ascending: false }).order('id', { ascending: false }).limit(WIKI_CITED_BY_MAX);
    const rows = rowsOf<{ id: string; title: string; template: string | null; updated_at: string }>(await query, 'Cited by');
    const pages: WikiBacklink[] = rows.slice(0, WIKI_CITED_BY_MAX).map((r) => ({
        kind: 'page', id: r.id, title: r.title, template: isWikiTemplate(r.template) ? r.template : 'plain', updatedAt: r.updated_at,
    }));
    return { pages, meta: listMetaOf(pages, WIKI_CITED_BY_MAX, (p) => p.updatedAt) };
}
