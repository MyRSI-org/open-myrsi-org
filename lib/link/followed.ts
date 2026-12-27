// What a partner protects better than when it sent it. Its list of what still stands says how each record is kept there now (share.ts
// listFor), and the copy here follows: a raised level, a marker added, a bulletin's other end. Never down, since one of us may have set
// more. A 15.x server says nothing of this.
import { FEED_IMPORT_SEALED_LEVEL, caveatsAllMatched, feedCaveatsWhole } from '../db/intel.js';
import { broadcastBulletin } from '../db/intelCommon.js';
import { feedLevelOf } from '../intelFeedImport.js';
import { ORG, handleSupabaseError, log, supabase } from './store.js';
import { everyRow, some } from './held.js';
import { bulletinIdFor, isNumber } from '../bulletinIds.js';
import { CURRENT_MAX } from './numbers.js';
import { markersOn, type Mark } from './share.js';
import { LINK_CEILING_MAX, type LinkChannels } from './types.js';
import { judgeAgain } from './withdrawn.js';

const DAY = 86_400_000;
/** The longest a bulletin runs here. */
const WEEK = 7 * DAY;
/** Ends moved in one go. The next answer brings the rest. */
const ENDS_AT_ONCE = 200;

/** Markers that cannot be read whole are one we do not have. */
const UNREAD = [''];
const markOf = (raw: unknown): Mark | null => (Array.isArray(raw) && isNumber(raw[0]) && feedLevelOf(raw[1]) !== null
    ? [raw[0].toLowerCase(), Math.min(feedLevelOf(raw[1])!, LINK_CEILING_MAX), Array.isArray(raw[2]) && feedCaveatsWhole(raw[2]) ? raw[2] as string[] : UNREAD, typeof raw[3] === 'string' ? raw[3] : null] : null);

/** The end a copy should have, or null when it is right as it is. What one of us did stays: renewed here, or ended, when both its moments are the same. */
function endFor(theirs: string | null, r: Record<string, unknown>): string | null {
    const [end, ours, now] = [Date.parse(theirs ?? ''), Date.parse(String(r.expires_at)), Date.now()];
    if (!Number.isFinite(end) || r.filed_at === r.expires_at || r.last_renewed_by) return null;
    // One that runs on without end there is a week long here, and is not written with every look
    return Math.abs(Math.min(end, now + WEEK) - ours) > (end > now + WEEK ? DAY : 1000) ? new Date(Math.min(end, now + WEEK)).toISOString() : null;
}

async function follow(kind: 'reports' | 'bulletins', partnerId: string, marks: ReadonlyMap<string, Mark>, ours: ReadonlyArray<{ id: number; code: string }>, hidden: Set<string>): Promise<void> {
    const [table, links, column] = kind === 'reports' ? ['intel_reports', 'intel_report_limiting_markers', 'report_id'] : ['intel_bulletins', 'intel_bulletin_limiting_markers', 'bulletin_id'];
    const cols = kind === 'reports' ? 'id, external_id, classification_level, subject_id' : 'id, classification_level, expires_at, filed_at, last_renewed_by';
    const rows = (await everyRow(() => supabase.from(table).select(cols).eq('organization_id', ORG).eq('source_feed_id', partnerId).neq('classification_level', FEED_IMPORT_SEALED_LEVEL)))
        .flatMap((r) => { const mark = marks.get(String(r.external_id ?? r.id).toLowerCase()); return mark ? [{ r, mark }] : []; });
    const on = await markersOn(links, column, rows.filter(({ mark }) => mark[2].length > 0).map(({ r }) => r.id));
    const raise = new Map<number, string[]>(), add: Array<Record<string, unknown>> = [], ends: Array<[string, string]> = [], changed = new Set<(typeof rows)[number]['r']>();
    for (const { r, mark: [number, level, codes, theirEnd] } of rows) {
        if (level > Number(r.classification_level ?? 0)) { raise.set(level, [...(raise.get(level) ?? []), r.id]); changed.add(r); }
        // One marker we do not have closes the copy. Those we have go on it either way.
        if (!caveatsAllMatched(codes, ours)) hidden.add(number);
        for (const { id } of ours.filter((m) => codes.includes(m.code) && !on.get(r.id)?.includes(m.id))) { add.push({ [column]: r.id, marker_id: id }); changed.add(r); }
        const end = kind === 'bulletins' && ends.length < ENDS_AT_ONCE ? endFor(theirEnd, r) : null;
        if (end) { ends.push([r.id, end]); changed.add(r); }
    }
    const wrote = ({ error }: { error: unknown }): void => handleSupabaseError({ error: error as Parameters<typeof handleSupabaseError>[0]['error'], message: 'What a partner changed was not taken over' });
    for (const [level, all] of raise) for (const ids of some(all)) wrote(await supabase.from(table).update({ classification_level: level }).eq('organization_id', ORG).eq('source_feed_id', partnerId).in('id', ids).lt('classification_level', level));
    for (const part of some(add)) wrote(await (kind === 'reports'
        ? supabase.from('intel_report_limiting_markers').upsert(part, { onConflict: 'report_id,marker_id', ignoreDuplicates: true })
        : supabase.from('intel_bulletin_limiting_markers').upsert(part, { onConflict: 'bulletin_id,marker_id', ignoreDuplicates: true })));
    for (const [id, end] of ends) wrote(await supabase.from(table).update({ expires_at: end }).eq('organization_id', ORG).eq('source_feed_id', partnerId).eq('id', id));
    if (changed.size === 0) return;
    log.info('what a partner changed was taken over', { partnerId, kind, changed: changed.size });
    if (kind === 'reports') await judgeAgain([...changed], 'record'); else for (const r of [...changed].slice(0, 20)) broadcastBulletin(ORG, r.id);
}

/** Answers the partner's numbers of those that carry a marker we do not have now: they are closed here like what it withdrew, until we have it. */
export async function followChanges(partnerId: string, want: LinkChannels, current: unknown, ours: ReadonlyArray<{ id: number; code: string }>): Promise<Set<string>> {
    const hidden = new Set<string>();
    const said = ((current as { marks?: unknown } | null | undefined)?.marks ?? {}) as Record<string, unknown>;
    for (const kind of ['reports', 'bulletins'] as const) {
        const list = said[kind];
        if (want[kind] !== true || !Array.isArray(list) || list.length > CURRENT_MAX) continue;
        const marks = new Map(list.map(markOf).filter((m): m is Mark => m !== null).map((m) => [kind === 'reports' ? m[0] : bulletinIdFor(partnerId, m[0])!, m]));
        if (marks.size === 0) continue;
        try { await follow(kind, partnerId, marks, ours, hidden); } catch (err) {
            // The next answer says it again
            log.warn('what a partner changed was not taken over', { partnerId, kind, err: err instanceof Error ? err.name : typeof err });
        }
    }
    return hidden;
}
