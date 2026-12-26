// =============================================================================
// Drafts and editor presence
// =============================================================================
// A DRAFT is the member's own (one per member and page, or of a new page). Saving one never touches the page, but runs the
// page's own pipeline up to the write: the `wikiPage` sanitiser, the link walk as the member (a link they may not see is
// kept only as the page already holds it; a new one to a page they may not read is red words), heading ids, media to
// storage keys, the image cap and the byte cap (WIKI_DRAFT_BYTES_MAX, measured as Postgres measures 034's CHECK). A page's
// draft asks wiki:edit_page and the page's gate, a new page's wiki:add_page and a parent this org's that the member may
// read. A member is SHOWN their drafts of pages they may still read and of new pages (a new page's parent they may not
// read reads as none); a draft of a page they may no longer read is withheld: not listed, not counted, not opened, kept
// until the 90-day prune (so nothing about it tells them the page still exists). At most WIKI_DRAFTS_MAX shown drafts;
// past it a new one is refused in words. Nothing is broadcast.
//
// PRESENCE is a claim a member's open editor heartbeats (wiki:edit_page and the page's gate): the heartbeat answers the
// other LIVE claims (within WIKI_EDIT_CLAIM_LIVE_MS) of members who may edit and read the page: a live member, not on the
// system Client ROLE ID, holding wiki:edit_page and reading it (their clearance as it reads, every caveat held). A claim
// that cannot be checked is not shown (logged). Nothing is broadcast; platform_daily deletes claims over a day old.
import { supabase, getSystemRoles, handleSupabaseError } from './common.js';
import { SecurityDenial } from '../errors.js';
import { gateWikiPages, wikiPageIdOf, WIKI_UNHELD_EMBED, WIKI_WRITE_GONE_WORDS, type WikiViewerCtx } from './wikiGate.js';
import { planWikiLinks, projectDocForReader, readableWikiPageIds, wikiPageReadable } from './wikiLinks.js';
import { selectFrom, rowsOf, oneOf } from './intel/reads/common.js';
import { userHoldsPermission } from './permissionHolders.js';
import { getActorClearance } from './actorClearance.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { sanitizeTiptapJson } from '../tiptapValidate.js';
import { normalizeDocMediaForStorage, assertDocImageCap, bindDocMediaToSaver, WIKI_MEDIA } from '../orgMediaDocs.js';
import { assignHeadingIds } from '../wiki/linkNode.js';
import { isWikiTemplate, WIKI_DRAFT_TITLE_MAX, WIKI_DRAFT_BYTES_MAX, type WikiTemplate } from '../wiki/vocab.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { log as baseLog } from '../log.js';
import type { WikiDraft, WikiDraftSummary, WikiDraftsView, WikiEditorsView } from '../../types.js';

const log = baseLog.child({ module: 'db.wikiDrafts' });

/** The drafts a member is shown at most (a new one past it is refused). */
export const WIKI_DRAFTS_MAX = 20;
/** A claim older than this is not read (the editor heartbeats every 30 s). */
export const WIKI_EDIT_CLAIM_LIVE_MS = 90_000;
export const WIKI_DRAFT_GONE_WORDS = 'That draft is not available.';
export const WIKI_DRAFTS_FULL_WORDS = `You can keep ${WIKI_DRAFTS_MAX} drafts at most. Discard one and save again.`;
export const WIKI_DRAFT_TOO_LARGE_WORDS = 'This draft is too large to keep. Shorten it and save again.';
export const WIKI_DRAFT_BAD_WORDS = 'That is not a draft the wiki keeps.';
export const WIKI_DRAFT_EDIT_WORDS = 'You need permission to edit wiki pages to keep a draft of one.';
export const WIKI_DRAFT_ADD_WORDS = 'You need permission to add wiki pages to keep a draft of a new one.';
export const WIKI_DRAFT_PARENT_WORDS = 'The selected parent page does not belong to this organization.';
export const WIKI_EDITOR_PERMISSION_WORDS = 'You need permission to edit wiki pages to open the editor.';

const DRAFT_COLS = 'id, page_id, parent_page_id, title, template, base_updated_at, saved_at, seen_level, seen_caveats';
/** A page of a member's drafts (PostgREST's own ceiling), and the most read in all (a member holds one a page at most). */
const DRAFT_PAGE = 1000;
const DRAFT_SCAN_MAX = 10_000;
/** Live claims on one page read at most (each passed the page's gate within the last 90 seconds). */
const CLAIMS_READ = 1000;
/** The seen pair's bounds: a column's integer, and more caveats than any page holds. */
const SEEN_LEVEL_MAX = 2_147_483_647;
const SEEN_CAVEATS_MAX = 200;

interface DraftRow {
    id: string; page_id: string | null; parent_page_id: string | null; title: string | null; template: string | null;
    base_updated_at: string | null; saved_at: string; seen_level: number | null; seen_caveats: number[] | null;
}

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidOf = (raw: unknown): string | null => (typeof raw === 'string' && UUID.test(raw.trim().toLowerCase()) ? raw.trim().toLowerCase() : null);
const given = (x: unknown): boolean => x !== undefined && x !== null;

function memberOf(userId: unknown): number {
    if (!isId(userId)) throw new Error('A draft needs its member.');
    return userId;
}

/** The bytes of a value's jsonb text (Postgres's `jsonb:text`. */
export function jsonbTextBytes(v: unknown): number {
    if (v === null || v === undefined || typeof v === 'function' || typeof v === 'symbol') return 4;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return Buffer.byteLength(JSON.stringify(v) ?? 'null', 'utf8');
    if (Array.isArray(v)) return 2 + v.reduce<number>((n, x) => n + jsonbTextBytes(x), 0) + 2 * Math.max(0, v.length - 1);
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined && typeof x !== 'function' && typeof x !== 'symbol');
    return 2 + entries.reduce((n, [k, x]) => n + Buffer.byteLength(JSON.stringify(k), 'utf8') + 2 + jsonbTextBytes(x), 0) + 2 * Math.max(0, entries.length - 1);
}

/**
 * The content of a member's own drafts, of one page (`pageId`), or of their new pages (one by `draftId`, else all), keyset-paged
 * like ownDraftRows. A picture they kept there stays theirs when they save it again or publish it: a key bound at a draft save,
 * or their own upload from before uploads were named. A failed read throws, so a save never drops a picture because a read
 * failed.
 */
export async function ownDraftContents(organizationId: string, member: unknown, pageId: string | null, draftId: string | null = null): Promise<unknown[]> {
    if (!organizationId) throw new Error('ownDraftContents: organizationId is required');
    if (!isId(member)) return [];
    const out: unknown[] = [];
    let after: string | null = null;
    for (;;) {
        let q = selectFrom('wiki_page_drafts', 'id, content').eq('organization_id', organizationId).eq('user_id', member);
        q = pageId ? q.eq('page_id', pageId) : q.is('page_id', null);
        if (draftId) q = q.eq('id', draftId);
        if (after !== null) q = q.gt('id', after);
        const page = rowsOf<{ id: string; content: unknown }>(await q.order('id', { ascending: true }).limit(DRAFT_PAGE), 'your draft');
        if (page.length === 0) return out;
        out.push(...page.map((r) => r.content));
        after = page[page.length - 1].id;
        if (out.length >= DRAFT_SCAN_MAX) throw new Error('The drafts could not all be read.');
    }
}

/** Every draft row of the member, keyset-paged by id to an EMPTY page (strict), at most DRAFT_SCAN_MAX. */
async function ownDraftRows(organizationId: string, member: number): Promise<DraftRow[]> {
    const out: DraftRow[] = [];
    let after: string | null = null;
    for (;;) {
        let q = selectFrom('wiki_page_drafts', DRAFT_COLS).eq('organization_id', organizationId).eq('user_id', member);
        if (after !== null) q = q.gt('id', after);
        const page = rowsOf<DraftRow>(await q.order('id', { ascending: true }).limit(DRAFT_PAGE), 'the member\'s drafts');
        if (page.length === 0) return out;
        out.push(...page);
        after = page[page.length - 1].id;
        if (out.length >= DRAFT_SCAN_MAX) throw new Error('The drafts could not all be read.');
    }
}

/** A page's draft's classification as its row keeps it (045), or null. */
function seenOfRow(r: DraftRow): WikiDraftSummary['seen'] {
    if (r.page_id === null || !Number.isSafeInteger(r.seen_level) || !Array.isArray(r.seen_caveats)) return null;
    return { level: r.seen_level as number, markerIds: r.seen_caveats.filter(isId) };
}

/**
 * The classification the editor last showed the draft's author, as the save sends it: both or neither. It decides nothing
 * here and is shown only to its author; the page's save measures it against the page, as it does any save's.
 */
function seenOfInput(input: WikiDraftInput): { seen_level: number | null; seen_caveats: number[] | null } {
    if (!given(input.seenLevel) && !given(input.seenMarkerIds)) return { seen_level: null, seen_caveats: null };
    const { seenLevel: level, seenMarkerIds: caveats } = input;
    if (typeof level !== 'number' || !Number.isSafeInteger(level) || level < 0 || level > SEEN_LEVEL_MAX) throw new Error(WIKI_DRAFT_BAD_WORDS);
    if (!Array.isArray(caveats) || caveats.length > SEEN_CAVEATS_MAX || !caveats.every((m) => isId(m) && m <= SEEN_LEVEL_MAX)) throw new Error(WIKI_DRAFT_BAD_WORDS);
    return { seen_level: level, seen_caveats: [...new Set(caveats as number[])] };
}

/** The drafts this member is shown (a page's while they may read it; a new page's always), newest first. */
async function shownDrafts(organizationId: string, viewer: WikiViewerCtx | null | undefined, rows: readonly DraftRow[]): Promise<WikiDraftSummary[]> {
    const ids = rows.flatMap((r) => (r.page_id ? [r.page_id] : r.parent_page_id ? [r.parent_page_id] : []));
    const readable = await readableWikiPageIds(organizationId, viewer, ids);
    return rows.filter((r) => r.page_id === null || readable.has(r.page_id)).map((r): WikiDraftSummary => ({
        id: r.id,
        pageId: r.page_id,
        parentPageId: r.page_id === null && r.parent_page_id && readable.has(r.parent_page_id) ? r.parent_page_id : null,
        title: r.title,
        template: isWikiTemplate(r.template) ? r.template : 'plain',
        baseUpdatedAt: r.page_id ? r.base_updated_at : null,
        seen: seenOfRow(r),
        savedAt: r.saved_at,
    })).sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * `wiki_drafts` (wiki:view): the member's own drafts they are shown, newest first, no bodies; with `id` (a draft) or
 * `pageId` (a page's draft) that one too with its body projected for them (each link through its kind's gate as they
 * read it; its media keys are signed by the route, behind this read), or null when it is not one they are shown. Strict:
 * a failed read throws.
 */
export async function readWikiDrafts(organizationId: string, viewer: WikiViewerCtx | null | undefined, which: { id?: unknown; pageId?: unknown } = {}): Promise<WikiDraftsView> {
    if (!organizationId) throw new Error('readWikiDrafts: organizationId is required');
    const vid = viewer?.id;
    if (!isId(vid)) return given(which.id) || given(which.pageId) ? { drafts: [], draft: null } : { drafts: [] };
    const drafts = await shownDrafts(organizationId, viewer, await ownDraftRows(organizationId, vid));
    if (!given(which.id) && !given(which.pageId)) return { drafts };
    const id = uuidOf(which.id);
    const pageId = wikiPageIdOf(which.pageId);
    const one = drafts.find((d) => (id !== null && d.id === id) || (pageId !== null && d.pageId === pageId)) ?? null;
    if (!one) return { drafts, draft: null };
    const row = oneOf<{ content: unknown }>(await selectFrom('wiki_page_drafts', 'content').eq('id', one.id).eq('organization_id', organizationId).eq('user_id', vid).maybeSingle(), 'the draft');
    if (!row) return { drafts, draft: null };
    const projected = await projectDocForReader(organizationId, viewer, row.content, { kind: 'reader' }, one.pageId ? { fromKind: 'page', fromId: one.pageId } : null);
    const draft: WikiDraft = { ...one, content: projected };
    return { drafts, draft };
}

export interface WikiDraftInput {
    pageId?: unknown; draftId?: unknown; parentPageId?: unknown; title?: unknown; template?: unknown; content?: unknown; baseUpdatedAt?: unknown;
    /** A page's draft: the level and caveats its words were read at (the editor sends them only while it can vouch for them). */
    seenLevel?: unknown; seenMarkerIds?: unknown;
}

/** One refusal for a page that is missing, another org's or unreadable; only the audit tells them apart. */
async function refuseGone(organizationId: string, id: string | null, words: string, field: string): Promise<never> {
    const exists = id ? oneOf<{ id: string }>(await selectFrom('wiki_pages', 'id').eq('id', id).eq('organization_id', organizationId).maybeSingle(), 'the page') !== null : false;
    if (exists) throw new SecurityDenial(words, { auditEvent: 'authz.clearance.denied', fields: { organizationId, [field]: id } });
    throw new SecurityDenial(words, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, [field]: id } });
}

/**
 * wiki:save_draft (wiki:view by the map). A page's draft (`pageId`): wiki:edit_page and the page's gate; a new page's: wiki:add_page
 * and a parent this org's the member may read; `draftId` names a new page's draft of their own to replace. Runs the
 * page's pipeline up to the write; never touches the page. Answers the draft as listed.
 */
export async function saveWikiDraft(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: WikiDraftInput): Promise<WikiDraftSummary> {
    if (!organizationId) throw new Error('saveWikiDraft: organizationId is required');
    const member = memberOf(userId);
    const perms = viewer?.permissions ? [...viewer.permissions] : [];
    if (given(input?.title) && typeof input.title !== 'string') throw new Error(WIKI_DRAFT_BAD_WORDS);
    const title = stripHtmlSingleLine(input?.title, WIKI_DRAFT_TITLE_MAX) || null;
    if (given(input?.template) && !isWikiTemplate(input.template)) throw new Error(WIKI_DRAFT_BAD_WORDS);
    const template: WikiTemplate = isWikiTemplate(input?.template) ? input.template : 'plain';

    let pageId: string | null = null;
    let parent: string | null = null;
    let base: string | null = null;
    let stored: unknown = null;
    if (given(input?.pageId)) {
        if (!permissionSatisfied(perms, 'wiki:edit_page')) throw new SecurityDenial(WIKI_DRAFT_EDIT_WORDS, { auditEvent: 'authz.permission_denied', fields: { organizationId } });
        if (given(input.draftId) || given(input.parentPageId)) throw new Error(WIKI_DRAFT_BAD_WORDS);
        const id = wikiPageIdOf(input.pageId);
        const page = id && viewer
            ? oneOf<{ id: string; content: unknown }>(await gateWikiPages(selectFrom('wiki_pages', `id, content, ${WIKI_UNHELD_EMBED}`).eq('id', id).eq('organization_id', organizationId), viewer).maybeSingle(), 'the page')
            : null;
        if (!page || !id) return refuseGone(organizationId, id, WIKI_WRITE_GONE_WORDS, 'pageId');
        pageId = id;
        stored = page.content;
        if (given(input.baseUpdatedAt)) {
            if (typeof input.baseUpdatedAt !== 'string' || Number.isNaN(Date.parse(input.baseUpdatedAt))) throw new Error(WIKI_DRAFT_BAD_WORDS);
            base = new Date(input.baseUpdatedAt).toISOString();
        }
    } else {
        if (!permissionSatisfied(perms, 'wiki:add_page')) throw new SecurityDenial(WIKI_DRAFT_ADD_WORDS, { auditEvent: 'authz.permission_denied', fields: { organizationId } });
        if (given(input?.baseUpdatedAt) || given(input?.seenLevel) || given(input?.seenMarkerIds)) throw new Error(WIKI_DRAFT_BAD_WORDS);
        if (given(input?.parentPageId)) {
            const id = wikiPageIdOf(input.parentPageId);
            if (!id || !(await wikiPageReadable(organizationId, viewer, id))) return refuseGone(organizationId, id, WIKI_DRAFT_PARENT_WORDS, 'parentPageId');
            parent = id;
        }
    }

    // The page's pipeline, up to the write.
    const clean = given(input?.content) ? sanitizeTiptapJson(input.content, 'wikiPage') : { type: 'doc', content: [] };
    const plan = await planWikiLinks(organizationId, viewer, clean, stored, pageId ? { fromKind: 'page', fromId: pageId } : null);
    // The Wiki's folder only, and a picture new to the page only when the saver uploaded it, or already on their own draft of it
    // (a picture uploaded before uploads were named stays on the draft that holds it).
    const replaced = pageId ? null : uuidOf(input?.draftId);
    const ownDraft = pageId || replaced ? await ownDraftContents(organizationId, member, pageId, replaced) : [];
    const content = bindDocMediaToSaver(organizationId, normalizeDocMediaForStorage(organizationId, assignHeadingIds(plan.doc), WIKI_MEDIA), viewer?.id, stored, ...ownDraft);
    assertDocImageCap(content);
    if (jsonbTextBytes(content) > WIKI_DRAFT_BYTES_MAX) throw new Error(WIKI_DRAFT_TOO_LARGE_WORDS);

    // A re-kept draft the editor cannot vouch for loses any pair it held: the row never says more than the last save knew.
    const fields = { title, template, content, base_updated_at: base, parent_page_id: parent, ...seenOfInput(input ?? {}), saved_at: new Date().toISOString() };
    const update = async (draftId: string, alsoNewPage: boolean): Promise<DraftRow | null> => {
        let q = supabase.from('wiki_page_drafts').update(fields).eq('id', draftId).eq('organization_id', organizationId).eq('user_id', member);
        if (alsoNewPage) q = q.is('page_id', null);
        const { data, error } = await q.select(DRAFT_COLS);
        handleSupabaseError({ error, message: 'Failed to keep the draft' });
        return ((data ?? []) as unknown as DraftRow[])[0] ?? null;
    };
    const insert = async (): Promise<{ row: DraftRow | null; twin: boolean }> => {
        const shown = await shownDrafts(organizationId, viewer, await ownDraftRows(organizationId, member));
        if (shown.length >= WIKI_DRAFTS_MAX) throw new Error(WIKI_DRAFTS_FULL_WORDS);
        const { data, error } = await supabase.from('wiki_page_drafts')
            .insert({ ...fields, organization_id: organizationId, user_id: member, page_id: pageId }).select(DRAFT_COLS);
        if (error && (error as { code?: string }).code === '23505' && pageId) return { row: null, twin: true };
        handleSupabaseError({ error, message: 'Failed to keep the draft' });
        return { row: ((data ?? []) as unknown as DraftRow[])[0] ?? null, twin: false };
    };
    const pageDraftId = async (): Promise<string | null> => (pageId
        ? oneOf<{ id: string }>(await selectFrom('wiki_page_drafts', 'id').eq('organization_id', organizationId).eq('user_id', member).eq('page_id', pageId).maybeSingle(), 'the draft')?.id ?? null
        : null);

    let row: DraftRow | null;
    if (pageId) {
        const existing = await pageDraftId();
        if (existing) row = await update(existing, false);
        else {
            const made = await insert();
            // Two saves at once: the second meets the one-a-page key and replaces the first's.
            const twin = made.twin ? await pageDraftId() : null;
            row = made.twin ? (twin ? await update(twin, false) : null) : made.row;
        }
    } else if (given(input?.draftId)) {
        const id = uuidOf(input.draftId);
        row = id ? await update(id, true) : null;
        if (!row) throw new SecurityDenial(WIKI_DRAFT_GONE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, draftId: id } });
    } else {
        row = (await insert()).row;
    }
    if (!row) throw new Error('Failed to keep the draft');
    const [summary] = await shownDrafts(organizationId, viewer, [row]);
    if (!summary) throw new Error('Failed to keep the draft');
    return summary;
}

/**
 * wiki:discard_draft (wiki:view). The member's own draft, by id or by its page, deleted; nothing else is touched and the
 * answer is the same whether there was one (so it says nothing about a page they may no longer read).
 */
export async function discardWikiDraft(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: { draftId?: unknown; pageId?: unknown }): Promise<void> {
    if (!organizationId) throw new Error('discardWikiDraft: organizationId is required');
    const member = memberOf(userId);
    const id = uuidOf(input?.draftId);
    const pageId = wikiPageIdOf(input?.pageId);
    if ((id === null) === (pageId === null)) throw new Error(WIKI_DRAFT_BAD_WORDS);
    let q = supabase.from('wiki_page_drafts').delete().eq('organization_id', organizationId).eq('user_id', member);
    q = id !== null ? q.eq('id', id) : q.eq('page_id', pageId as string);
    const { error } = await q;
    handleSupabaseError({ error, message: 'Failed to discard the draft' });
}

// ── Presence ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface ClassRow { id: string; classification_level: number | null; wiki_page_limiting_markers: Array<{ marker_id: number }> | null }

/** The page through its read gate, with its level and caveats (null: missing, another org's or unreadable). */
async function gatedClassRow(organizationId: string, viewer: WikiViewerCtx | null | undefined, id: string | null): Promise<ClassRow | null> {
    if (!id || !viewer) return null;
    const q = gateWikiPages(selectFrom('wiki_pages', `id, classification_level, wiki_page_limiting_markers(marker_id), ${WIKI_UNHELD_EMBED}`)
        .eq('id', id).eq('organization_id', organizationId), viewer);
    return oneOf<ClassRow>(await q.maybeSingle(), 'the page');
}

/** The other live claims on the page of members who may edit and read it, as member ids (ascending). */
async function editorsOf(organizationId: string, page: ClassRow, self: number | null): Promise<number[]> {
    const since = new Date(Date.now() - WIKI_EDIT_CLAIM_LIVE_MS).toISOString();
    const claims = rowsOf<{ user_id: number }>(await selectFrom('wiki_page_edit_claims', 'user_id')
        .eq('organization_id', organizationId).eq('page_id', page.id).gte('heartbeat_at', since)
        .order('user_id', { ascending: true }).limit(CLAIMS_READ), 'the page\'s editors');
    if (claims.length >= CLAIMS_READ) log.warn('wiki presence: the claims read reached its ceiling', { organizationId });
    const want = [...new Set(claims.map((c) => c.user_id))].filter(isId).filter((id) => id !== self);
    if (want.length === 0) return [];
    const clientRoleId = (await getSystemRoles(organizationId).catch(() => null))?.client?.id;
    if (!isId(clientRoleId)) {
        log.warn('wiki presence: the Client role could not be placed; no editor shown', { organizationId });
        return [];
    }
    const live = rowsOf<{ id: number; role_id: number | null }>(await selectFrom('users', 'id, role_id')
        .eq('organization_id', organizationId).in('id', want).is('deleted_at', null), 'the editors');
    const level = Math.max(0, Math.floor(Number(page.classification_level) || 0));
    const caveats = (page.wiki_page_limiting_markers ?? []).map((m) => Number(m.marker_id));
    const out: number[] = [];
    for (const u of live) {
        if (!isId(u.id) || u.role_id === clientRoleId) continue;
        try {
            if (!(await userHoldsPermission(organizationId, u.id, 'wiki:edit_page'))) continue;
            const clearance = await getActorClearance(u.id, organizationId);
            if (!clearance || clearance.level < level || caveats.some((m) => !clearance.markerIds.has(m))) continue;
            out.push(u.id);
        } catch (err) {
            log.warn('wiki presence: an editor could not be checked; not shown', { organizationId, err });
        }
    }
    return out.sort((a, b) => a - b);
}

/**
 * Who else has this page's editor open, for a viewer who may edit and read it (wiki:edit_page and the page's gate), else
 * null (the one answer for missing, another org's and unreadable). Reads only; the heartbeat's answer.
 */
export async function readWikiEditors(organizationId: string, viewer: WikiViewerCtx | null | undefined, rawPageId: unknown): Promise<WikiEditorsView | null> {
    if (!organizationId) throw new Error('readWikiEditors: organizationId is required');
    if (!permissionSatisfied(viewer?.permissions ? [...viewer.permissions] : [], 'wiki:edit_page')) return null;
    const page = await gatedClassRow(organizationId, viewer, wikiPageIdOf(rawPageId));
    if (!page) return null;
    const vid = viewer?.id;
    return { editorIds: await editorsOf(organizationId, page, isId(vid) ? vid : null) };
}

/** wiki:edit_heartbeat (wiki:edit_page). Nothing is broadcast. */
export async function heartbeatWikiEdit(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: { pageId?: unknown }): Promise<WikiEditorsView> {
    if (!organizationId) throw new Error('heartbeatWikiEdit: organizationId is required');
    const member = memberOf(userId);
    assertEditor(organizationId, viewer);
    const id = wikiPageIdOf(input?.pageId);
    const page = await gatedClassRow(organizationId, viewer, id);
    if (!page || !id) return refuseGone(organizationId, id, WIKI_WRITE_GONE_WORDS, 'pageId');
    const { error } = await supabase.from('wiki_page_edit_claims')
        .upsert({ organization_id: organizationId, page_id: id, user_id: member, heartbeat_at: new Date().toISOString() }, { onConflict: 'page_id,user_id' });
    handleSupabaseError({ error, message: 'Failed to keep the editor open' });
    return { editorIds: await editorsOf(organizationId, page, member) };
}

/** wiki:edit_page as the presence actions ask it (the map's, again in the handler: presence is an editor's alone). */
function assertEditor(organizationId: string, viewer: WikiViewerCtx | null | undefined): void {
    if (!permissionSatisfied(viewer?.permissions ? [...viewer.permissions] : [], 'wiki:edit_page')) {
        throw new SecurityDenial(WIKI_EDITOR_PERMISSION_WORDS, { auditEvent: 'authz.permission_denied', fields: { organizationId } });
    }
}

/** wiki:end_edit (wiki:edit_page). Nothing is broadcast. */
export async function endWikiEdit(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: { pageId?: unknown }): Promise<void> {
    if (!organizationId) throw new Error('endWikiEdit: organizationId is required');
    const member = memberOf(userId);
    assertEditor(organizationId, viewer);
    const id = wikiPageIdOf(input?.pageId);
    const page = await gatedClassRow(organizationId, viewer, id);
    if (!page || !id) return refuseGone(organizationId, id, WIKI_WRITE_GONE_WORDS, 'pageId');
    const { error } = await supabase.from('wiki_page_edit_claims').delete()
        .eq('organization_id', organizationId).eq('page_id', id).eq('user_id', member);
    handleSupabaseError({ error, message: 'Failed to close the editor' });
}
