// `support_triage`, Member reports' three lanes. support:triage at the subset gate (SUBSET_REQUIRED_PERMISSION) and never the
// system Client ROLE ID (SUBSET_DENIED_TO_CLIENTS).
//
// A lane holds the org's open reports in it: a bug or an ask, still with the org, not escalated and not merged (a merged report is
// one of its root's witnesses). Oldest first, 50 a page, keyset on (created_at, id) under PostgREST's 1,000 cut; with no lane named,
// the first page of each of the three. The filter is entirely in SQL, so each page carries a ListMeta. Everything needed to sort a
// row is on it: the words, the screen, the reporter (an id, for MemberChip), the age, the newest console line (rebuilt through the
// envelope's allowlist on the way out, and only under the reach rule, ./frames.ts triagerEnvelopeRule: a line is words off the
// reporter's screen), whether a help answer exists for the screen (lib/help/answerIds.ts), whether the valve was offered, and its
// own-org witnesses: the reporter's presses plus every report merged into it, and the members among them. Whether a picture rides
// with it that THIS triager is shown (`hasFrame`, for the escalate tick: the three layers of ./frames.ts triagerFrameRule, the
// screen, the recorded reach and its class, so a picture they cannot see is never offered to send), never the picture: a lane carries
// no URL and no thumbnail; the opened row reads it through `support_report`.
//
// STRICT: org-scoped, a failed read throws (the subset's 500), never safeFetch.
import { supabase } from '../common.js';
import { afterTree } from '../intel/reads/common.js';
import { decodeKeyset, encodeKeyset } from '../../intelReads.js';
import { listMetaOf } from '../../listMeta.js';
import { pickEnvelope } from '../../support/envelope.js';
import { HELP_ANSWER_ENTRIES } from '../../help/answerIds.js';
import { SUPPORT_LANES, type SupportLane } from '../../support/vocabulary.js';
import type { TriageLaneRow, TriageReporter } from '../../support/triageLanes.js';
import type { ListMeta } from '../../../types.js';
import { SupportReadError } from './mine.js';
import { triagerEnvelopeRule, triagerFrameRule, type FrameViewer } from './frames.js';

export const TRIAGE_PAGE = 50;
const CHILD_PAGE = 500;
const CHILD_MAX_PAGES = 20;
/** Members named on a row (MemberChips); the count beside them is exact. */
export const TRIAGE_WITNESS_IDS_MAX = 12;

/** What the row shows and sorts on; the console is the envelope's one line it draws. */
const LANE_COLS = 'id, kind, lane, reporter_id, words, what_instead, screen, blocking, witness_count, valve_offered_at, last_moved_at, created_at, frame_path, frame_reach, console:envelope->console';
const CHILD_COLS = 'id, merged_into, reporter_id, witness_count';

/** The row is the browser's shape too (lib/support/triageLanes.ts lands it), so the two never drift. */
export type { TriageLaneRow };

export interface TriageLanePage { rows: TriageLaneRow[]; meta: ListMeta; next: string | null }
export interface TriageRead { supportTriage: Partial<Record<SupportLane, TriageLanePage>> }

export const isSupportLane = (v: unknown): v is SupportLane => typeof v === 'string' && (SUPPORT_LANES as readonly string[]).includes(v);

interface LaneRow {
    id: string; kind: string; lane: string; reporter_id: number | null; words: string; what_instead: string | null; screen: string | null;
    blocking: boolean; witness_count: number; valve_offered_at: string | null; last_moved_at: string; created_at: string; console: unknown;
    frame_path: string | null; frame_reach: unknown;
}
interface ChildRow { id: string; merged_into: string | null; reporter_id: number | null; witness_count: number }

/** The newest console line, rebuilt through the envelope's reader. PostgREST hands the json back as an array; text is parsed. */
function newestConsoleLine(raw: unknown): string | null {
    let v = raw;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
    const lines = pickEnvelope({ console: v }).console;
    return lines && lines.length > 0 ? lines[lines.length - 1] : null;
}

const answerFor = (screen: string | null): string | null =>
    screen === null ? null : HELP_ANSWER_ENTRIES.find((a) => a.screens.includes(screen))?.id ?? null;

/**
 * Each row's reporter's own name and picture, read in the org for the page's reporters alone, so a Client reporter is named on
 * their report while staying off every roster. A deleted member reads nothing (the row says "A member who left"). Strict: a failed
 * read throws.
 */
async function reportersOf(organizationId: string, ids: readonly number[]): Promise<Map<number, TriageReporter>> {
    const out = new Map<number, TriageReporter>();
    const unique = [...new Set(ids)];
    if (unique.length === 0) return out;
    const { data, error } = await supabase.from('users')
        .select('id, name, display_name, avatar_url')
        .eq('organization_id', organizationId)
        .in('id', unique)
        .is('deleted_at', null)
        .limit(unique.length);
    if (error) throw new SupportReadError('the reporters');
    for (const u of (data ?? []) as Array<{ id: number; name: string | null; display_name: string | null; avatar_url: string | null }>) {
        const name = (typeof u.display_name === 'string' && u.display_name.trim() !== '' ? u.display_name.trim() : typeof u.name === 'string' ? u.name.trim() : '');
        if (typeof u.id === 'number' && unique.includes(u.id) && name !== '') out.set(u.id, { id: u.id, name, avatarUrl: typeof u.avatar_url === 'string' && u.avatar_url !== '' ? u.avatar_url : null });
    }
    return out;
}

/** Every report merged into these roots, paged to its end. */
async function childrenOf(organizationId: string, rootIds: readonly string[]): Promise<ChildRow[]> {
    if (rootIds.length === 0) return [];
    const out: ChildRow[] = [];
    let after: string | null = null;
    for (let page = 0; page < CHILD_MAX_PAGES; page++) {
        let q = supabase.from('support_reports')
            .select(CHILD_COLS)
            .eq('organization_id', organizationId)
            .in('merged_into', [...rootIds])
            .in('kind', ['bug', 'ask']);
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(CHILD_PAGE);
        if (error) throw new SupportReadError('the merged reports');
        const rows = (data ?? []) as ChildRow[];
        out.push(...rows);
        if (rows.length < CHILD_PAGE) return out;
        after = rows[rows.length - 1].id;
    }
    throw new SupportReadError('the merged reports (did not end)');
}

type Sees = ReturnType<typeof triagerFrameRule>;
type SeesLines = ReturnType<typeof triagerEnvelopeRule>;

async function readLane(organizationId: string, lane: SupportLane, after: string | null, sees: Sees, seesLines: SeesLines): Promise<TriageLanePage> {
    const cursor = decodeKeyset(after);
    if (cursor === 'bad') throw new Error('readTriageLanes: not a cursor of ours');
    let q = supabase.from('support_reports')
        .select(LANE_COLS)
        .eq('organization_id', organizationId)
        .in('kind', ['bug', 'ask'])
        .eq('state', 'with_org')
        .eq('lane', lane)
        .is('merged_into', null)
        .is('escalated_at', null);
    if (cursor) q = q.or(afterTree('created_at', cursor));
    const { data, error } = await q.order('created_at', { ascending: true }).order('id', { ascending: true }).limit(TRIAGE_PAGE + 1);
    if (error) throw new SupportReadError('a lane');
    const all = (data ?? []) as LaneRow[];
    const page = all.slice(0, TRIAGE_PAGE);
    if (page.some((r) => (r.kind !== 'bug' && r.kind !== 'ask') || r.lane !== lane)) throw new SupportReadError('a lane (a row not of it)');

    const children = await childrenOf(organizationId, page.map((r) => r.id));
    const reporters = await reportersOf(organizationId, page.map((r) => r.reporter_id).filter((id): id is number => typeof id === 'number'));
    const byRoot = new Map<string, ChildRow[]>();
    for (const c of children) if (c.merged_into) byRoot.set(c.merged_into, [...(byRoot.get(c.merged_into) ?? []), c]);

    const shown = new Map<string, boolean>();
    for (const r of page) {
        if (r.kind === 'bug' && typeof r.frame_path === 'string' && r.frame_path !== '') shown.set(r.id, (await sees({ screen: r.screen, reach: r.frame_reach })) === 'shown');
    }
    // The newest console line carries words off the reporter's screen: only under the reach rule (frames.ts triagerEnvelopeRule).
    const consoleLines = new Map<string, string>();
    for (const r of page) {
        const line = newestConsoleLine(r.console);
        if (line !== null && (await seesLines(r.frame_reach)) === 'shown') consoleLines.set(r.id, line);
    }
    const rows = page.map((r): TriageLaneRow => {
        const kids = byRoot.get(r.id) ?? [];
        const members = [...new Set([r.reporter_id, ...kids.map((k) => k.reporter_id)].filter((id): id is number => typeof id === 'number'))];
        return {
            id: r.id,
            kind: r.kind as 'bug' | 'ask',
            lane,
            words: r.words,
            whatInstead: r.kind === 'ask' ? r.what_instead : null,
            screen: r.screen,
            blocking: r.blocking === true,
            reporterId: r.reporter_id,
            createdAt: r.created_at,
            lastMovedAt: r.last_moved_at,
            untouched: Date.parse(r.last_moved_at) === Date.parse(r.created_at),
            valveOffered: r.valve_offered_at !== null,
            consoleLine: consoleLines.get(r.id) ?? null,
            helpAnswerId: answerFor(r.screen),
            witnesses: r.witness_count + kids.reduce((n, k) => n + k.witness_count, 0),
            witnessMembers: members.length,
            witnessIds: members.slice(0, TRIAGE_WITNESS_IDS_MAX),
            mergedCount: kids.length,
            reporter: r.reporter_id === null ? null : reporters.get(r.reporter_id) ?? null,
            hasFrame: shown.get(r.id) === true,
        };
    });
    const last = page[page.length - 1];
    return {
        rows,
        meta: listMetaOf(rows, TRIAGE_PAGE, (row) => row.createdAt),
        next: all.length > TRIAGE_PAGE ? encodeKeyset({ at: last.created_at, id: last.id.toLowerCase() }) : null,
    };
}

/** `support_triage`: one lane's page (lane and cursor named), or the first page of all three, as this triager reads it. */
export async function readTriageLanes(organizationId: string, q: { lane: SupportLane | null; after: string | null }, viewer: FrameViewer): Promise<TriageRead> {
    if (!organizationId) throw new Error('readTriageLanes: organizationId is required');
    const sees = triagerFrameRule(organizationId, viewer);
    const seesLines = triagerEnvelopeRule(organizationId, viewer);
    if (q.lane === null) {
        if (q.after !== null) throw new Error('readTriageLanes: a cursor needs its lane');
        const [ours, app, ask] = await Promise.all(SUPPORT_LANES.map((l) => readLane(organizationId, l, null, sees, seesLines)));
        return { supportTriage: { ours, app, ask } };
    }
    return { supportTriage: { [q.lane]: await readLane(organizationId, q.lane, q.after, sees, seesLines) } };
}
