// =============================================================================
// The two taps (helped, out of date) and the out-of-date notice
// =============================================================================
// A mark is one per member, page and kind (034's key), written and withdrawn only by its member, through the page's read
// gate (ONE answer for missing, another org's and unreadable). Only counts leave with the viewer's own two marks: no read
// anywhere returns who marked, and a mark sends nothing over realtime. The reasons and notes of the out-of-date marks reach
// wiki:edit_page alone, newest first, never who.
//
// The owed type, written ONLY together with every path that resolves it: wiki_page_stale action, category work, source
// `wiki_page`, subject the page. A stale mark lands and the CLAIM is free.
//                    the claim first (one UPDATE of wiki_pages.stale_told_at, free when NULL or over a day old, so at
//                    most one notice a page a day however often a reader toggles), then the page's last editor and the
//                    member who started it, each only while a live member, not on the system Client ROLE ID, holding
//                    wiki:edit_page and reading the page (their clearance as it reads, every caveat held); never the
//                    flagger; never one already holding an open row on the page. Nobody left: nobody is told and the page
//                    waits on the home's Needs a person. Resolved by Mark as checked, the page deleted
//                    (`system:page_deleted`, wiki.ts deleteWikiPage), a save or an import that moves its level or caveats
//                    (`system:reclassified`, the claim cleared, so the next flag tells whoever can still read it), the
//                    last stale mark withdrawn (`system:flags_withdrawn`, the claim kept: flagging again tells nobody
//                    within the day), and a recipient's own open of the page failing its read gate or wiki:edit_page
//                    (`system:no_longer_reader`, their row only; wiki.ts getWikiPageDetail). The words are generic with
//                    the page's address: no title, no name, in the row or the push. A notice never fails the mark that
//                    caused it (logged).
import { supabase, getSystemRoles, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial } from '../errors.js';
import { notify, resolveNotifications } from './notifications.js';
import { userHoldsPermission } from './permissionHolders.js';
import { getActorClearance } from './actorClearance.js';
import { gateWikiPages, wikiPageIdOf, WIKI_GONE_WORDS, WIKI_WRITE_GONE_WORDS, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { wikiPageReadable } from './wikiLinks.js';
import { tellCourseAuthorsOfFlaggedPage } from './wikiReading.js';
import { selectFrom, rowsOf, oneOf, quotedInstant } from './intel/reads/common.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { log as baseLog } from '../log.js';
import { wikiUpdatePayload } from '../wikiRealtime.js';
import type { ResolvedBy } from '../notificationSpine.js';
import type { WikiMarksView, WikiStaleReason, WikiStaleReasonRow } from '../../types.js';

const log = baseLog.child({ module: 'db.wikiMarks' });

export const WIKI_MARK_KINDS = ['helped', 'stale'] as const;
export type WikiMarkKind = typeof WIKI_MARK_KINDS[number];
export const WIKI_STALE_REASONS: readonly WikiStaleReason[] = ['game_changed', 'not_how_we_do_it', 'specific'];
/** A note on an out-of-date mark, in characters (034's CHECK). */
export const WIKI_STALE_NOTE_MAX = 280;
/** The out-of-date reasons an editor is shown, newest first (the total is the page's count). */
export const WIKI_STALE_REASONS_SHOWN = 50;
/** The notice's subject word and row type. */
export const WIKI_STALE_SOURCE = 'wiki_page';
export const WIKI_STALE_TYPE = 'wiki_page_stale';
/** One notice a page this often at most (the claim). */
export const WIKI_STALE_CLAIM_MS = 24 * 60 * 60 * 1000;
/** The notice's words: generic, the page's address carries the rest. */
export const WIKI_STALE_WORDS = { title: 'A wiki page was flagged', body: 'A wiki page you look after was flagged out of date.' } as const;
/** A mark the wiki does not keep (a kind, a reason or a note of the wrong shape). */
export const WIKI_MARK_BAD_WORDS = 'That mark is not one the wiki keeps.';

/** The page's address (lib/addressable.ts `page`): an id, never a slug or a title. */
export const wikiPageLink = (pageId: string): string => `?view=wiki&page=${pageId}`;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

function markKindOf(raw: unknown): WikiMarkKind {
    if (raw === 'helped' || raw === 'stale') return raw;
    throw new Error(WIKI_MARK_BAD_WORDS);
}
function reasonOf(raw: unknown): WikiStaleReason | null {
    if (raw === undefined || raw === null || raw === '') return null;
    if ((WIKI_STALE_REASONS as readonly unknown[]).includes(raw)) return raw as WikiStaleReason;
    throw new Error(WIKI_MARK_BAD_WORDS);
}
function noteOf(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw new Error(WIKI_MARK_BAD_WORDS);
    return stripHtmlSingleLine(raw, WIKI_STALE_NOTE_MAX) || null;
}
/** The acting member (the dispatcher forces `userId` to the authed member). */
function memberOf(userId: unknown): number {
    if (!isId(userId)) throw new Error('A mark needs its member.');
    return userId;
}

/**
 * The page id through its read gate (the gate in SQL), or ONE refusal for missing, another org's and unreadable: the
 * same words; only the audit tells them apart.
 */
async function gatedPage(organizationId: string, viewer: WikiViewerCtx | null | undefined, rawId: unknown, words: string): Promise<string> {
    const id = wikiPageIdOf(rawId);
    if (id && viewer && await wikiPageReadable(organizationId, viewer, id)) return id;
    const exists = id ? oneOf<{ id: string }>(await selectFrom('wiki_pages', 'id').eq('id', id).eq('organization_id', organizationId).maybeSingle(), 'the page') !== null : false;
    if (exists) throw new SecurityDenial(words, { auditEvent: 'authz.clearance.denied', fields: { organizationId, pageId: id } });
    throw new SecurityDenial(words, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, pageId: id } });
}

/** The page's two counts and the viewer's own marks, read again through the gate (a page gone meanwhile: the one refusal). */
async function readMarksView(organizationId: string, viewer: WikiViewerCtx | null | undefined, pageId: string, member: number, words: string): Promise<WikiMarksView> {
    const q = gateWikiPages(selectFrom('wiki_pages', `id, helped_count, stale_count, ${WIKI_UNHELD_EMBED}`).eq('id', pageId).eq('organization_id', organizationId), viewer);
    const row = oneOf<{ helped_count: number | null; stale_count: number | null }>(await q.maybeSingle(), 'the page');
    if (!row) throw new SecurityDenial(words, { auditEvent: 'authz.clearance.denied', fields: { organizationId, pageId } });
    const mine = new Set(rowsOf<{ kind: string }>(await selectFrom('wiki_page_marks', 'kind')
        .eq('organization_id', organizationId).eq('page_id', pageId).eq('user_id', member).limit(2), 'the viewer\'s marks').map((m) => m.kind));
    return { helpedCount: row.helped_count ?? 0, staleCount: row.stale_count ?? 0, myMarks: { helped: mine.has('helped'), stale: mine.has('stale') } };
}

export interface WikiMarkInput { pageId?: unknown; kind?: unknown; reason?: unknown; note?: unknown }

/**
 * wiki:mark (wiki:view). The page's read gate, then the member's own mark (one per page and kind: a second tap keeps one,
 * its reason and note replaced). An out-of-date mark then tries the claim and, when it wins, tells the page's people.
 * Answers the page's counts and the viewer's own marks. Nothing is broadcast.
 */
export async function markWikiPage(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: WikiMarkInput): Promise<WikiMarksView> {
    if (!organizationId) throw new Error('markWikiPage: organizationId is required');
    const kind = markKindOf(input?.kind);
    const reason = kind === 'stale' ? reasonOf(input?.reason) : null;
    const note = kind === 'stale' ? noteOf(input?.note) : null;
    const member = memberOf(userId);
    const pageId = await gatedPage(organizationId, viewer, input?.pageId, WIKI_GONE_WORDS);
    const { error } = await supabase.from('wiki_page_marks')
        .upsert({ organization_id: organizationId, page_id: pageId, user_id: member, kind, reason, note }, { onConflict: 'page_id,user_id,kind' });
    handleSupabaseError({ error, message: 'Failed to mark the page' });
    if (kind === 'stale') await afterStaleMark(organizationId, pageId, member);
    return readMarksView(organizationId, viewer, pageId, member, WIKI_GONE_WORDS);
}

/**
 * wiki:unmark (wiki:view). The page's read gate, then the member's own mark of that kind withdrawn. The last out-of-date
 * mark withdrawn resolves the notice (`system:flags_withdrawn`) and KEEPS the claim, so flagging again within the day tells
 * nobody. Nothing is broadcast.
 */
export async function unmarkWikiPage(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: WikiMarkInput): Promise<WikiMarksView> {
    if (!organizationId) throw new Error('unmarkWikiPage: organizationId is required');
    const kind = markKindOf(input?.kind);
    const member = memberOf(userId);
    const pageId = await gatedPage(organizationId, viewer, input?.pageId, WIKI_GONE_WORDS);
    const { data, error } = await supabase.from('wiki_page_marks').delete()
        .eq('organization_id', organizationId).eq('page_id', pageId).eq('user_id', member).eq('kind', kind).select('kind');
    handleSupabaseError({ error, message: 'Failed to take the mark back' });
    if (kind === 'stale' && (data ?? []).length > 0) await afterStaleWithdrawn(organizationId, pageId);
    return readMarksView(organizationId, viewer, pageId, member, WIKI_GONE_WORDS);
}

/**
 * wiki:mark_checked (wiki:edit_page). Every out-of-date mark on it clears, the page is stamped checked by the member and
 * the claim clears, then the notice resolves (the checker, every inbox). Re-running it is harmless, so a resolve that
 * failed is retried by checking again.
 */
export async function markWikiPageChecked(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: { pageId?: unknown }): Promise<WikiMarksView & { checkedAt: string; checkedById: number }> {
    if (!organizationId) throw new Error('markWikiPageChecked: organizationId is required');
    const member = memberOf(userId);
    const pageId = await gatedPage(organizationId, viewer, input?.pageId, WIKI_WRITE_GONE_WORDS);
    const { error: marksError } = await supabase.from('wiki_page_marks').delete()
        .eq('organization_id', organizationId).eq('page_id', pageId).eq('kind', 'stale');
    handleSupabaseError({ error: marksError, message: 'Failed to clear the out-of-date marks' });
    const checkedAt = new Date().toISOString();
    const { error: pageError } = await supabase.from('wiki_pages').update({ checked_at: checkedAt, checked_by_id: member, stale_told_at: null })
        .eq('id', pageId).eq('organization_id', organizationId);
    handleSupabaseError({ error: pageError, message: 'Failed to mark the page checked' });
    await resolveStale(organizationId, pageId, { by: 'user', userId: member });
    // The home's Needs a person and the tree's flagged dot moved (stale_count to 0): `home`, id-less.
    await broadcastToOrg(organizationId, 'wiki_update', wikiUpdatePayload('home'));
    return { ...(await readMarksView(organizationId, viewer, pageId, member, WIKI_WRITE_GONE_WORDS)), checkedAt, checkedById: member };
}

// ── The notice ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The claim: true when this call took it (it was free: never taken, or over a day old). One statement, so two flags at once tell once. */
async function claimStaleNotice(organizationId: string, pageId: string): Promise<boolean> {
    const now = Date.now();
    const { data, error } = await supabase.from('wiki_pages').update({ stale_told_at: new Date(now).toISOString() })
        .eq('id', pageId).eq('organization_id', organizationId)
        .or(`stale_told_at.is.null,stale_told_at.lt.${quotedInstant(new Date(now - WIKI_STALE_CLAIM_MS).toISOString())}`)
        .select('id');
    if (error) throw error;
    return (data ?? []).length > 0;
}

/**
 * Runs inside a won claim, once a flagged spell. The fyi to the authors of the courses whose lessons require the page,
 * never the flagger (lib/db/wikiReading.ts tellCourseAuthorsOfFlaggedPage). No certificate is touched.
 */
export async function afterWikiPageFlagged(organizationId: string, pageId: string, flaggerId: number | null = null): Promise<void> {
    if (!organizationId) throw new Error('afterWikiPageFlagged: organizationId is required');
    if (!pageId) throw new Error('afterWikiPageFlagged: pageId is required');
    await tellCourseAuthorsOfFlaggedPage(organizationId, pageId, flaggerId);
}

/**
 * Who the out-of-date notice reaches: the page's last editor and the member who started it, less the flagger; each only
 * while a live member of the org, not on the system Client ROLE ID (a Client role that cannot be placed: nobody), holding
 * wiki:edit_page (the gate's answer) and reading the page. A member who cannot be checked is not told (logged).
 */
export async function staleNoticeAudience(organizationId: string, pageId: string, flaggerId: number | null): Promise<number[]> {
    if (!organizationId) throw new Error('staleNoticeAudience: organizationId is required');
    type PageRow = { classification_level: number | null; created_by_id: number | null; updated_by_id: number | null; wiki_page_limiting_markers: Array<{ marker_id: number }> | null };
    const page = oneOf<PageRow>(await selectFrom('wiki_pages', 'classification_level, created_by_id, updated_by_id, wiki_page_limiting_markers(marker_id)')
        .eq('id', pageId).eq('organization_id', organizationId).maybeSingle(), 'the page');
    if (!page) return [];
    const want = [...new Set([page.updated_by_id, page.created_by_id])].filter(isId).filter((id) => id !== flaggerId);
    if (want.length === 0) return [];
    const clientRoleId = (await getSystemRoles(organizationId).catch(() => null))?.client?.id;
    if (!isId(clientRoleId)) {
        log.warn('wiki: the Client role could not be placed; nobody told of an out-of-date page', { organizationId });
        return [];
    }
    const live = rowsOf<{ id: number; role_id: number | null }>(await selectFrom('users', 'id, role_id')
        .eq('organization_id', organizationId).in('id', want).is('deleted_at', null), 'the members to tell');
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
            log.warn('wiki: a member to tell of an out-of-date page could not be checked; not told', { organizationId, err });
        }
    }
    return out.sort((a, b) => a - b);
}

/** Of `ids`, those already holding an open notice on the page (so a second spell never doubles their owed work). */
async function openStaleHolders(organizationId: string, pageId: string, ids: readonly number[]): Promise<Set<number>> {
    try {
        const rows = rowsOf<{ user_id: number }>(await selectFrom('notifications', 'user_id')
            .eq('organization_id', organizationId).eq('source', WIKI_STALE_SOURCE).eq('source_id', pageId).eq('type', WIKI_STALE_TYPE)
            .eq('kind', 'action').is('resolved_at', null).in('user_id', [...ids]).limit(ids.length * 4), 'the open notices');
        return new Set(rows.map((r) => r.user_id));
    } catch (err) {
        log.warn('wiki: the open out-of-date notices could not be read; told anyway', { organizationId, err });
        return new Set();
    }
}

/** A stale mark landed: the claim, then (when won) the hook and the notice. Never fails the mark (logged). */
async function afterStaleMark(organizationId: string, pageId: string, flaggerId: number): Promise<void> {
    let won = false;
    try {
        won = await claimStaleNotice(organizationId, pageId);
    } catch (err) {
        log.warn('wiki: the out-of-date claim could not be taken; nobody told', { organizationId, pageId, err });
    }
    if (!won) return;
    try {
        await afterWikiPageFlagged(organizationId, pageId, flaggerId);
    } catch (err) {
        log.warn('wiki: afterWikiPageFlagged failed', { organizationId, pageId, err });
    }
    try {
        const audience = await staleNoticeAudience(organizationId, pageId, flaggerId);
        if (audience.length === 0) return;
        const open = await openStaleHolders(organizationId, pageId, audience);
        const to = audience.filter((id) => !open.has(id));
        if (to.length === 0) return;
        await notify({
            organizationId, to: { users: to }, kind: 'action', category: 'work', source: WIKI_STALE_SOURCE, sourceId: pageId,
            type: WIKI_STALE_TYPE, title: WIKI_STALE_WORDS.title, body: WIKI_STALE_WORDS.body, link: wikiPageLink(pageId),
        });
    } catch (err) {
        log.warn('wiki: the out-of-date notice failed', { organizationId, pageId, err });
    }
}

/** The page's open notices, every inbox (group) or one recipient's (self). */
function resolveStale(organizationId: string, pageId: string, resolvedBy: ResolvedBy, userId?: number): Promise<number> {
    return resolveNotifications({
        organizationId, source: WIKI_STALE_SOURCE, sourceId: pageId, resolvedBy, types: [WIKI_STALE_TYPE],
        ...(userId === undefined ? { scope: 'group' as const } : { scope: 'self' as const, userId }),
    });
}

/** A stale mark withdrawn: when none is left, the notice resolves (`system:flags_withdrawn`); the claim is kept. */
async function afterStaleWithdrawn(organizationId: string, pageId: string): Promise<void> {
    try {
        const page = oneOf<{ stale_count: number | null }>(await selectFrom('wiki_pages', 'stale_count').eq('id', pageId).eq('organization_id', organizationId).maybeSingle(), 'the page');
        if (page && (page.stale_count ?? 0) > 0) return;
        await resolveStale(organizationId, pageId, { by: 'system', reason: 'flags_withdrawn' });
    } catch (err) {
        log.warn('wiki: the out-of-date notice could not be resolved after the last flag was withdrawn', { organizationId, pageId, err });
    }
}

/** The page deleted (wiki.ts deleteWikiPage): its open notices resolve, `system:page_deleted`. Logged, never thrown. */
export async function wikiStaleOnDelete(organizationId: string, pageId: string): Promise<void> {
    if (!organizationId) throw new Error('wikiStaleOnDelete: organizationId is required');
    try {
        await resolveStale(organizationId, pageId, { by: 'system', reason: 'page_deleted' });
    } catch (err) {
        log.warn('wiki: the out-of-date notice could not be resolved for a deleted page', { organizationId, pageId, err });
    }
}

/**
 * A save or an import moved the page's level or caveats: its open notices resolve (`system:reclassified`) and the claim
 * clears, so the next flag tells whoever can still read it. Logged, never thrown (the save landed).
 */
export async function wikiStaleOnReclassify(organizationId: string, pageId: string): Promise<void> {
    if (!organizationId) throw new Error('wikiStaleOnReclassify: organizationId is required');
    try {
        await resolveStale(organizationId, pageId, { by: 'system', reason: 'reclassified' });
        const { error } = await supabase.from('wiki_pages').update({ stale_told_at: null }).eq('id', pageId).eq('organization_id', organizationId);
        if (error) throw error;
    } catch (err) {
        log.warn('wiki: the out-of-date notice could not be resolved for a reclassified page', { organizationId, pageId, err });
    }
}

/**
 * A member opened the page and failed its read gate, or no longer holds wiki:edit_page: their own open notice on it
 * resolves (`system:no_longer_reader`). The answer they get is unchanged.
 */
export async function wikiStaleOnFailedOpen(organizationId: string, viewerId: unknown, pageId: string): Promise<void> {
    if (!organizationId) throw new Error('wikiStaleOnFailedOpen: organizationId is required');
    if (!isId(viewerId)) return;
    try {
        await resolveStale(organizationId, pageId, { by: 'system', reason: 'no_longer_reader' }, viewerId);
    } catch (err) {
        log.warn('wiki: a lapsed recipient\'s out-of-date notice could not be resolved', { organizationId, pageId, err });
    }
}

/**
 * Why readers flagged the page out of date, newest first, at most WIKI_STALE_REASONS_SHOWN (the total is the page's count):
 * the reason and the note, never who. The caller has already passed the page's gate and wiki:edit_page.
 */
export async function readStaleReasons(organizationId: string, pageId: string): Promise<WikiStaleReasonRow[]> {
    if (!organizationId) throw new Error('readStaleReasons: organizationId is required');
    const rows = rowsOf<{ reason: string | null; note: string | null }>(await selectFrom('wiki_page_marks', 'reason, note')
        .eq('organization_id', organizationId).eq('page_id', pageId).eq('kind', 'stale')
        .order('created_at', { ascending: false }).order('user_id', { ascending: true }).limit(WIKI_STALE_REASONS_SHOWN), 'the out-of-date reasons');
    return rows.map((r) => ({
        reason: (WIKI_STALE_REASONS as readonly unknown[]).includes(r.reason) ? r.reason as WikiStaleReason : null,
        note: typeof r.note === 'string' && r.note !== '' ? r.note : null,
    }));
}
