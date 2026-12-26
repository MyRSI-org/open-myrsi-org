
import * as db from '../../lib/db.js';
import { WikiExportBundle, WikiImportMode } from '../../types.js';
import type { WikiViewerCtx } from '../../lib/db/wikiGate.js';
import { markWikiPage, unmarkWikiPage, markWikiPageChecked, type WikiMarkInput } from '../../lib/db/wikiMarks.js';
import { setWikiPathStep, type WikiPathStepInput } from '../../lib/db/wikiPaths.js';
import { saveWikiDraft, discardWikiDraft, heartbeatWikiEdit, endWikiEdit, type WikiDraftInput } from '../../lib/db/wikiDrafts.js';

// Shape of the page payload sent to create/update. Mirrors the fields read by
// lib/db/wiki.ts (createWikiPage / updateWikiPage). `content` is Tiptap JSON,
// passed through sanitizeTiptapJson without being read here. `expectedUpdatedAt`
// and `overwrite` are an update's (the stamp is required unless `overwrite`, else
// refused in words; a conflict is an answer, `{ conflict: { at, byId,
// reclassified } }`, never a throw). The template fields are taken from an
// allowlist in lib/db/wiki.ts (`templateFieldsOf`), never spread.
interface WikiPageData {
    title?: string;
    parentPageId?: string | null;
    content?: unknown;
    classificationLevel?: number;
    menuStructureLocked?: boolean;
    markerIds?: number[];
    expectedUpdatedAt?: string | null;
    overwrite?: boolean;
    // The level and caveats the editor opened on: moved since, the save answers a conflict and writes nothing.
    seenLevel?: number;
    seenMarkerIds?: number[];
    // A create's: the red words this page answers (Wanted's Write it); the create binds the rows it may.
    fromWanted?: string | null;
    // The page's settings: the template and its fields.
    template?: unknown;
    summary?: unknown;
    coverImageUrl?: unknown;
    facts?: unknown;
    doctrineStatus?: unknown;
    readingMinutes?: unknown;
}

// The dispatcher-injected authed user (payload.user, never client-supplied), used as
// the clearance viewer so a write is gated by the SAME predicate as a read (you may
// only write a page you may read), the create's authority included, and a new link is
// checked against what this writer may see.
type WikiViewer = WikiViewerCtx;

interface CreateWikiPagePayload {
    data: WikiPageData;
    userId: number;
    organizationId: string;
    user?: WikiViewer;
}

interface UpdateWikiPagePayload {
    id: string;
    data: WikiPageData;
    userId: number;
    organizationId: string;
    user?: WikiViewer;
}

interface DeleteWikiPagePayload {
    id: string;
    organizationId: string;
    user?: WikiViewer;
}

interface ReorderWikiPagesPayload {
    pages: { id: string; sortOrder: number }[];
    organizationId: string;
    user?: WikiViewer;
}

interface ExportWikiPagesPayload {
    organizationId: string;
    // Injected by the dispatcher (the authed user) — used as the clearance viewer so
    // export is gated to the pages the requester is cleared to read.
    user?: WikiViewer;
}

interface ImportWikiPagesPayload {
    bundle: WikiExportBundle;
    mode: WikiImportMode;
    importHomeConfig?: boolean;
    userId: number;
    organizationId: string;
    user?: WikiViewer;
}

// A member's own mark (wiki:view) and Mark as checked (wiki:edit_page). `userId` is the dispatcher-forced authed member;
// `user` the dispatcher-injected reader the page's read gate runs as.
interface WikiMarkPayload extends WikiMarkInput {
    userId: number;
    organizationId: string;
    user?: WikiViewer;
}

// A path tick and a draft. `userId` is the dispatcher-forced member; `user` the dispatcher-injected reader.
interface WikiPathStepPayload extends WikiPathStepInput {
    userId: number;
    organizationId: string;
    user?: WikiViewer;
}
interface WikiDraftPayload extends WikiDraftInput {
    userId: number;
    organizationId: string;
    user?: WikiViewer;
}

export const wikiActions = {
    'wiki:create_page': ({ data, userId, organizationId, user }: CreateWikiPagePayload) => db.createWikiPage(data ?? {}, userId, organizationId, user),
    'wiki:update_page': ({ id, data, userId, organizationId, user }: UpdateWikiPagePayload) => db.updateWikiPage(id, data ?? {}, userId, organizationId, user),
    'wiki:delete_page': ({ id, organizationId, user }: DeleteWikiPagePayload) => db.deleteWikiPage(id, organizationId, user),
    'wiki:reorder_pages': ({ pages, organizationId, user }: ReorderWikiPagesPayload) => db.reorderWikiPages(pages, organizationId, user),
    'wiki:export_pages': ({ organizationId, user }: ExportWikiPagesPayload) => db.exportWikiPages(organizationId, user),
    // wiki:add_page by the map, wiki:edit_page here (an import also overwrites), never admin:access.
    'wiki:import_pages': async ({ bundle, mode, importHomeConfig, userId, organizationId, user }: ImportWikiPagesPayload) => {
        db.assertWikiImporter(user, organizationId);
        return db.importWikiPages(bundle, mode, !!importHomeConfig, userId, organizationId, user);
    },
    'wiki:mark': ({ pageId, kind, reason, note, userId, organizationId, user }: WikiMarkPayload) => markWikiPage(organizationId, user, userId, { pageId, kind, reason, note }),
    'wiki:unmark': ({ pageId, kind, userId, organizationId, user }: WikiMarkPayload) => unmarkWikiPage(organizationId, user, userId, { pageId, kind }),
    'wiki:mark_checked': ({ pageId, userId, organizationId, user }: WikiMarkPayload) => markWikiPageChecked(organizationId, user, userId, { pageId }),
    // A member's own path ticks (wiki:view; the path's and the step's gate in the handler), their own drafts (wiki:view by the
    // map; wiki:edit_page for a page's, wiki:add_page for a new page's, in the handler) and editor presence. None sends
    // realtime.
    'wiki:set_path_step': ({ pathPageId, stepPageId, done, userId, organizationId, user }: WikiPathStepPayload) =>
        setWikiPathStep(organizationId, user, userId, { pathPageId, stepPageId, done }),
    'wiki:save_draft': ({ pageId, draftId, parentPageId, title, template, content, baseUpdatedAt, seenLevel, seenMarkerIds, userId, organizationId, user }: WikiDraftPayload) =>
        saveWikiDraft(organizationId, user, userId, { pageId, draftId, parentPageId, title, template, content, baseUpdatedAt, seenLevel, seenMarkerIds }),
    'wiki:discard_draft': ({ pageId, draftId, userId, organizationId, user }: WikiDraftPayload) => discardWikiDraft(organizationId, user, userId, { pageId, draftId }),
    'wiki:edit_heartbeat': ({ pageId, userId, organizationId, user }: WikiMarkPayload) => heartbeatWikiEdit(organizationId, user, userId, { pageId }),
    'wiki:end_edit': ({ pageId, userId, organizationId, user }: WikiMarkPayload) => endWikiEdit(organizationId, user, userId, { pageId }),
};
