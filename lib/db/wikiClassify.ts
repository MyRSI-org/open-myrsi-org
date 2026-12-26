// The Wiki's classification preview: before a writer sets a page's level and caveats, who could read it.
//
//   - Every page id it is given passes the page's read gate FIRST (one answer for missing, foreign and unreadable), so it
//     never says how widely an unreadable page reads and nothing is counted for one.
//   - The count runs over the roster's own window, Clients (the system Client ROLE ID) left out; a window that was cut or
//     could not be read answers no number ("Couldn't count all members"), never a smaller one.
//   - Member ids (for MemberChip) only to admin:user:manage_clearance; everyone else gets the count.
//   - With a source and a target page: how many readers of the source cannot open the target, as a count (1g's line).
import { getSystemRoles } from './common.js';
import { readRosterCountWindow } from './users.js';
import { selectFrom, rowsOf } from './intel/reads/common.js';
import { gateWikiPages, wikiPageIdOf, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { permissionSatisfied } from '../permissionImplications.js';
import type { WikiClassifyPreview } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.wikiClassify' });

/** Member ids named at most (the rest a count). */
export const WIKI_CLASSIFY_NAMES_MAX = 200;
/** Caveats one preview may name. */
export const WIKI_CLASSIFY_CAVEATS_MAX = 20;
/** Members a held-caveat read asks about at once, and caveats with them (one response stays under PostgREST's 1,000). */
const MEMBER_CHUNK = 200;
const CAVEAT_CHUNK = 5;

export interface WikiClassifyInput {
    level: number;
    caveatIds: readonly number[];
    sourcePageId?: string | null;
    targetPageId?: string | null;
}

export type WikiClassifyAnswer =
    | { kind: 'gone' }
    | { kind: 'bad'; message: string }
    | { kind: 'ok'; preview: WikiClassifyPreview };

interface Classification { level: number; caveats: number[] }

const levelOf = (v: unknown): number => Math.max(0, Math.floor(Number(v) || 0));

/**
 * The preview. `gone` when any page id fails the read gate (nothing else is read); `bad` for caveats that are not this
 * org's (missing and foreign alike). The count is exact over the window or absent. A failed read throws, except the roster
 * and the held caveats, which answer `readers: null` with reason 'unavailable'.
 */
export async function readWikiClassifyPreview(organizationId: string, viewer: WikiViewerCtx | null | undefined, input: WikiClassifyInput): Promise<WikiClassifyAnswer> {
    if (!organizationId) throw new Error('readWikiClassifyPreview: organizationId is required');
    if (!viewer) return { kind: 'gone' };
    // 1. Every page id through the read gate, before anything is counted.
    const named = [input.sourcePageId, input.targetPageId].filter((v): v is string => v !== undefined && v !== null);
    const pageIds = named.map(wikiPageIdOf);
    if (pageIds.some((id) => id === null)) return { kind: 'gone' };
    const pages = new Map<string, Classification>();
    const distinct = [...new Set(pageIds as string[])];
    if (distinct.length > 0) {
        const q = gateWikiPages(selectFrom('wiki_pages', `id, classification_level, wiki_page_limiting_markers(marker_id), ${WIKI_UNHELD_EMBED}`)
            .eq('organization_id', organizationId).in('id', distinct), viewer);
        for (const p of rowsOf<{ id: string; classification_level: number | null; wiki_page_limiting_markers: { marker_id: number }[] | null }>(await q, 'the pages')) {
            pages.set(p.id, { level: levelOf(p.classification_level), caveats: (p.wiki_page_limiting_markers ?? []).map((m) => m.marker_id) });
        }
        if (distinct.some((id) => !pages.has(id))) return { kind: 'gone' };
    }
    // 2. The caveats are this org's (missing and foreign read the same).
    const caveats = [...new Set(input.caveatIds)];
    if (caveats.length > 0) {
        const found = rowsOf<{ id: number }>(await selectFrom('security_limiting_markers', 'id').eq('organization_id', organizationId).in('id', caveats), 'the caveats');
        if (found.length !== caveats.length) return { kind: 'bad', message: 'Those caveats are not available.' };
    }
    // 3. The roster window, as it reads, Clients out.
    const [roster, roles] = await Promise.all([readRosterCountWindow(organizationId), getSystemRoles(organizationId)]);
    if (roster.failed) return { kind: 'ok', preview: { readers: null, reason: 'unavailable' } };
    if (roster.meta.saturated) return { kind: 'ok', preview: { readers: null, reason: 'cut' } };
    const clientRoleId = roles?.client?.id ?? null;
    if (clientRoleId === null) {
        log.warn('wiki classify preview: the Client role cannot be placed, so no count', { organizationId });
        return { kind: 'ok', preview: { readers: null, reason: 'unavailable' } };
    }
    type Member = { id: number; level: number; held: Set<number> };
    const members: Member[] = roster.rows
        .filter((u) => typeof u.id === 'number' && u.role_id !== clientRoleId)
        .map((u) => ({ id: u.id, level: levelOf(u.clearance_level?.level), held: new Set<number>() }));
    // 4. The caveats each member holds, among those any classification here names.
    const wanted = [...new Set([...caveats, ...[...pages.values()].flatMap((p) => p.caveats)])];
    if (wanted.length > 0 && members.length > 0) {
        const byId = new Map(members.map((m) => [m.id, m]));
        try {
            for (let i = 0; i < members.length; i += MEMBER_CHUNK) {
                const chunk = members.slice(i, i + MEMBER_CHUNK).map((m) => m.id);
                for (let j = 0; j < wanted.length; j += CAVEAT_CHUNK) {
                    const some = wanted.slice(j, j + CAVEAT_CHUNK);
                    const held = rowsOf<{ user_id: number; marker_id: number }>(await selectFrom('user_limiting_markers', 'user_id, marker_id')
                        .in('user_id', chunk).in('marker_id', some).order('user_id', { ascending: true }).limit(MEMBER_CHUNK * some.length), 'the held caveats');
                    for (const h of held) byId.get(h.user_id)?.held.add(h.marker_id);
                }
            }
        } catch (err) {
            log.error('wiki classify preview: the held caveats could not be read, so no count', { organizationId, err });
            return { kind: 'ok', preview: { readers: null, reason: 'unavailable' } };
        }
    }
    const clears = (m: Member, c: Classification): boolean => m.level >= c.level && c.caveats.every((x) => m.held.has(x));
    const readers = members.filter((m) => clears(m, { level: levelOf(input.level), caveats }));
    const preview: WikiClassifyPreview = { readers: readers.length };
    if (permissionSatisfied(viewer.permissions, 'admin:user:manage_clearance')) {
        const ids = readers.map((m) => m.id).sort((a, b) => a - b);
        preview.memberIds = ids.slice(0, WIKI_CLASSIFY_NAMES_MAX);
        if (ids.length > WIKI_CLASSIFY_NAMES_MAX) preview.memberIdsMore = ids.length - WIKI_CLASSIFY_NAMES_MAX;
    }
    const source = input.sourcePageId ? pages.get(wikiPageIdOf(input.sourcePageId) as string) : undefined;
    const target = input.targetPageId ? pages.get(wikiPageIdOf(input.targetPageId) as string) : undefined;
    if (source && target) preview.cannotOpenTarget = members.filter((m) => clears(m, source) && !clears(m, target)).length;
    return { kind: 'ok', preview };
}
