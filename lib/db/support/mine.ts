// `support_mine`, My account's Things I've reported. Any member, a Client included: the viewer's own bugs and asks and
// nobody else's, whatever they hold. Sorted by last movement, a page at a time.
//
// STRICT: org-scoped, a failed read throws (the subset's 500), never safeFetch. The filter is entirely in SQL (the org, the
// reporter, the two kinds), so the page carries a ListMeta; a row that is not the viewer's own is not trusted and the read
// throws rather than drop it. A billing ask never lists here (it has no reporter, and the kind filter says so too).
//
// A MERGED CHILD reads its parent's state, words and close (the org answered the report it was merged into), never the
// parent's id, words or reporter. A chain is followed to its root, at most MERGE_HOPS deep.
//
// UNTOUCHED ("Nobody has opened it yet"): still with the org and never moved. Every act but a witness moves last_moved_at
// (a witness is the reporter's own double press), so a row whose last movement is its filing has not been acted on.
//
// THE VALVE reads open only where support:go_direct would let the reporter through: untouched, offered, and the reporter still a
// member here (no departure, no delete; reporterStillHere, the one rule ./direct.ts holds too). A member who left signs in on the
// Client role and is never offered a door that refuses them.
import { supabase } from '../common.js';
import { beforeTree } from '../intel/reads/common.js';
import { decodeKeyset, encodeKeyset } from '../../intelReads.js';
import { listMetaOf } from '../../listMeta.js';
import { SUPPORT_STATES, type SupportState } from '../../support/vocabulary.js';
import { releaseLineKeyOf } from '../../changelog/releases.js';
import { MY_VOICED_SHOWN, type MyReportRow, type MyReportsPage, type MyVoiced, type MyVoicedRow } from '../../support/myReports.js';

export const MY_REPORTS_PAGE = 50;
const MERGE_HOPS = 5;
const KINDS = ['bug', 'ask'] as const;

/** What the row shows, and what it is decided on. The build is the envelope's one field this list draws. */
const MINE_COLS = 'id, kind, reporter_id, words, screen, build:envelope->build->>version, state, state_words, blocking, credit_ok, merged_into, valve_offered_at, thread_id, question, answer, last_moved_at, created_at, closed_at, frame_path';
const PARENT_COLS = 'id, merged_into, state, state_words, closed_at, thread_id';

export type { MyReportRow, MyReportsPage, MyVoiced };

interface StateRow { id: string; merged_into: string | null; state: string; state_words: string | null; closed_at: string | null; thread_id: string | null }

export class SupportReadError extends Error {
    constructor(what: string) {
        super(`support read: ${what}`);
        this.name = 'SupportReadError';
    }
}

export const isSupportState = (v: unknown): v is SupportState => typeof v === 'string' && (SUPPORT_STATES as readonly string[]).includes(v);

/**
 * The state each merged report reads: its root's, followed up `merged_into` within the org, at most MERGE_HOPS deep. A parent
 * that is gone, or not a bug or an ask, leaves the child its own state.
 */
export async function mergedStates(organizationId: string, childParents: ReadonlyMap<string, string>): Promise<Map<string, StateRow>> {
    if (!organizationId) throw new Error('mergedStates: organizationId is required');
    const out = new Map<string, StateRow>();
    if (childParents.size === 0) return out;
    const seen = new Map<string, StateRow>();
    let wanted = [...new Set(childParents.values())];
    for (let hop = 0; hop < MERGE_HOPS && wanted.length > 0; hop++) {
        const { data, error } = await supabase.from('support_reports')
            .select(PARENT_COLS)
            .eq('organization_id', organizationId)
            .in('id', wanted)
            .in('kind', [...KINDS])
            .order('id', { ascending: true })
            .limit(MY_REPORTS_PAGE);
        if (error) throw new SupportReadError('a merged report');
        for (const row of (data ?? []) as StateRow[]) seen.set(row.id, row);
        wanted = [...new Set((data ?? []).map((r) => (r as StateRow).merged_into).filter((id): id is string => !!id && !seen.has(id)))];
    }
    for (const [child, parent] of childParents) {
        let at = seen.get(parent);
        const walked = new Set<string>([child]);
        while (at && at.merged_into && !walked.has(at.id) && seen.has(at.merged_into)) {
            walked.add(at.id);
            at = seen.get(at.merged_into);
        }
        if (at) out.set(child, at);
    }
    return out;
}

/**
 * Who closed each report in words (answer, decline): the member on its latest `answered` or `declined` event, or null (none, or
 * a member who has since been deleted). Strict: a failed read throws. The org writes a report's closing act once (a closed
 * report refuses every org write), so twice the ids bounds the read.
 */
export async function closersOf(organizationId: string, reportIds: readonly string[]): Promise<Map<string, number | null>> {
    if (!organizationId) throw new Error('closersOf: organizationId is required');
    const out = new Map<string, number | null>();
    const ids = [...new Set(reportIds)];
    if (ids.length === 0) return out;
    const { data, error } = await supabase.from('support_report_events')
        .select('report_id, actor, actor_user_id')
        .eq('organization_id', organizationId)
        .in('report_id', ids)
        .in('act', ['answered', 'declined'])
        .order('at', { ascending: false })
        .limit(ids.length * 2);
    if (error) throw new SupportReadError('who answered');
    for (const e of (data ?? []) as Array<{ report_id: string; actor: string; actor_user_id: number | null }>) {
        if (!out.has(e.report_id)) out.set(e.report_id, e.actor === 'member' && typeof e.actor_user_id === 'number' ? e.actor_user_id : null);
    }
    return out;
}

/**
 * go_direct's member rule (./direct.ts), for the door and for every reader that draws it: the reporter is still a member of
 * this org, neither departed nor deleted. Strict: a failed read throws.
 */
export async function reporterStillHere(organizationId: string, reporterId: number | null): Promise<boolean> {
    if (!organizationId) throw new Error('reporterStillHere: organizationId is required');
    if (reporterId === null) return false;
    const { data, error } = await supabase.from('users')
        .select('id, departed_at, deleted_at')
        .eq('organization_id', organizationId)
        .eq('id', reporterId)
        .maybeSingle();
    if (error) throw new SupportReadError('the reporter');
    const member = data as { departed_at: string | null; deleted_at: string | null } | null;
    return !!member && member.departed_at === null && member.deleted_at === null;
}

/**
 * The build each fixed thread names ("Fixed in 16.0.1"), and the changelog line a fixed or shipped thread names (a key of
 * lib/changelog/releases.ts, else null: a sentence names no line), by thread id; and the thread's kind, so an answered report on
 * an ask thread reads Already in MyRSI. Strict: a failed read throws. The platform's grouping has no organization_id; the ids
 * come from the viewer's own rows, and these three are the columns read.
 */
export interface DoneThread { build: string | null; line: string | null; kind: string }
export async function doneThreadsOf(threadIds: readonly string[]): Promise<Map<string, DoneThread>> {
    const out = new Map<string, DoneThread>();
    const ids = [...new Set(threadIds)];
    if (ids.length === 0) return out;
    const { data, error } = await supabase.from('support_threads')
        .select('id, kind, fixed_in_build, release_line')
        .in('id', ids)
        .limit(ids.length);
    if (error) throw new SupportReadError('the build it was fixed in');
    for (const t of (data ?? []) as Array<{ id: string; kind: string; fixed_in_build: string | null; release_line: string | null }>) {
        out.set(t.id, { build: typeof t.fixed_in_build === 'string' && t.fixed_in_build !== '' ? t.fixed_in_build : null, line: releaseLineKeyOf(t.release_line), kind: t.kind });
    }
    return out;
}

/**
 * 26s ("you've voiced 4 things" with their states): every voice the member holds in this org, counted exactly, and the newest
 * MY_VOICED_SHOWN of them with the card's title and its thread's state now. A voice taken back is gone (046 deletes it), and a
 * voice on a card that closed stays on it (046), so this is everything the member backed and still backs. Their own voices only,
 * by the session's member and org; each thread read by the ids off those rows, four columns. Strict: a failed read throws, and a
 * voice whose thread does not read throws rather than drop it.
 */
export async function readMyVoiced(organizationId: string, viewerId: number): Promise<MyVoiced> {
    if (!organizationId) throw new Error('readMyVoiced: organizationId is required');
    if (!Number.isSafeInteger(viewerId) || viewerId <= 0) throw new Error('readMyVoiced: the viewer is required');
    const counted = await supabase.from('support_voices')
        .select('thread_id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('user_id', viewerId);
    if (counted.error || typeof counted.count !== 'number') throw new SupportReadError('what you backed');
    if (counted.count === 0) return { count: 0, items: [] };
    const { data, error } = await supabase.from('support_voices')
        .select('thread_id, created_at')
        .eq('organization_id', organizationId)
        .eq('user_id', viewerId)
        .order('created_at', { ascending: false }).order('thread_id', { ascending: false })
        .limit(MY_VOICED_SHOWN);
    if (error) throw new SupportReadError('what you backed');
    const ids = [...new Set(((data ?? []) as Array<{ thread_id: string }>).map((v) => v.thread_id))];
    if (ids.length === 0) return { count: counted.count, items: [] };
    const threads = await supabase.from('support_threads')
        .select('id, kind, state, title, fixed_in_build')
        .in('id', ids)
        .limit(ids.length);
    if (threads.error) throw new SupportReadError('the cards you backed');
    const byId = new Map(((threads.data ?? []) as Array<{ id: string; kind: string; state: string; title: string | null; fixed_in_build: string | null }>).map((t) => [t.id, t]));
    const items = ids.map((id): MyVoicedRow => {
        const t = byId.get(id);
        if (!t || (t.kind !== 'fault' && t.kind !== 'ask') || !isSupportState(t.state)) throw new SupportReadError('a card you backed');
        return {
            threadId: t.id,
            kind: t.kind,
            title: typeof t.title === 'string' && t.title.trim() !== '' ? t.title : null,
            state: t.state,
            fixedIn: t.state === 'fixed' && typeof t.fixed_in_build === 'string' && t.fixed_in_build !== '' ? t.fixed_in_build : null,
        };
    });
    return { count: Math.max(counted.count, items.length), items };
}

/** The states a member closes in words, so the row can say who. */
export const closedInWords = (state: string): boolean => state === 'answered' || state === 'declined';

/** `support_mine`: one page of the viewer's own reports, by last movement; the first page also carries what they backed. */
export async function readMyReports(organizationId: string, viewerId: number, q: { after: string | null }): Promise<MyReportsPage> {
    if (!organizationId) throw new Error('readMyReports: organizationId is required');
    if (!Number.isSafeInteger(viewerId) || viewerId <= 0) throw new Error('readMyReports: the viewer is required');
    const cursor = decodeKeyset(q.after);
    if (cursor === 'bad') throw new Error('readMyReports: not a cursor of ours');

    let query = supabase.from('support_reports')
        .select(MINE_COLS)
        .eq('organization_id', organizationId)
        .eq('reporter_id', viewerId)
        .in('kind', [...KINDS]);
    if (cursor) query = query.or(beforeTree('last_moved_at', cursor));
    const { data, error } = await query
        .order('last_moved_at', { ascending: false }).order('id', { ascending: false })
        .limit(MY_REPORTS_PAGE + 1);
    if (error) throw new SupportReadError('your reports');

    type Row = {
        id: string; kind: string; reporter_id: number | null; words: string; screen: string | null; build: string | null; state: string;
        state_words: string | null; blocking: boolean; credit_ok: boolean; merged_into: string | null; valve_offered_at: string | null;
        thread_id: string | null; question: string | null; answer: string | null; last_moved_at: string; created_at: string; closed_at: string | null;
        frame_path: string | null;
    };
    const rows = (data ?? []) as Row[];
    const page = rows.slice(0, MY_REPORTS_PAGE);
    if (page.some((r) => r.reporter_id !== viewerId || (r.kind !== 'bug' && r.kind !== 'ask'))) throw new SupportReadError('your reports (a report not yours)');

    const parents = await mergedStates(organizationId, new Map(page.filter((r) => r.merged_into).map((r) => [r.id, r.merged_into as string])));
    const answeredIds = page.map((r) => parents.get(r.id) ?? r).filter((r) => closedInWords(r.state)).map((r) => r.id);
    const closers = await closersOf(organizationId, answeredIds);
    const offered = page.some((r) => r.merged_into === null && r.valve_offered_at !== null);
    const here = offered ? await reporterStillHere(organizationId, viewerId) : false;
    const doneThread = (r: Row): string | null => {
        const root = parents.get(r.id);
        const state = root ? root.state : r.state;
        return state === 'fixed' || state === 'shipped' || state === 'answered' ? (root ? root.thread_id : r.thread_id) : null;
    };
    const done = await doneThreadsOf(page.map(doneThread).filter((id): id is string => id !== null));
    const supportMine = page.map((r): MyReportRow => {
        const root = parents.get(r.id);
        const state = root ? root.state : r.state;
        if (!isSupportState(state)) throw new SupportReadError('a report of yours');
        const merged = r.merged_into !== null;
        const untouched = !merged && state === 'with_org' && Date.parse(r.last_moved_at) === Date.parse(r.created_at);
        return {
            id: r.id,
            kind: r.kind as 'bug' | 'ask',
            words: r.words,
            screen: r.screen,
            build: typeof r.build === 'string' && r.build !== '' ? r.build : null,
            state,
            stateWords: root ? root.state_words : r.state_words,
            blocking: r.blocking === true,
            creditOk: r.credit_ok === true,
            merged,
            untouched,
            valveOpen: untouched && r.valve_offered_at !== null && here,
            lastMovedAt: r.last_moved_at,
            createdAt: r.created_at,
            closedAt: root ? root.closed_at : r.closed_at,
            closedBy: closedInWords(state) ? closers.get(root ? root.id : r.id) ?? null : null,
            fixedIn: state === 'fixed' ? done.get(doneThread(r) ?? '')?.build ?? null : null,
            alreadyIn: state === 'answered' && done.get(doneThread(r) ?? '')?.kind === 'ask',
            namedOn: r.credit_ok === true ? done.get(doneThread(r) ?? '')?.line ?? null : null,
            canAnswer: r.state === 'cant_reproduce' && state === 'cant_reproduce' && r.question !== null && r.answer === null,
            answered: r.answer !== null,
            hasFrame: r.kind === 'bug' && typeof r.frame_path === 'string' && r.frame_path !== '',
        };
    });
    const last = page[page.length - 1];
    return {
        supportMine,
        supportMineMeta: listMetaOf(supportMine, MY_REPORTS_PAGE, (r) => r.lastMovedAt),
        supportMineNext: rows.length > MY_REPORTS_PAGE ? encodeKeyset({ at: last.last_moved_at, id: last.id.toLowerCase() }) : null,
        supportVoiced: cursor ? null : await readMyVoiced(organizationId, viewerId),
    };
}
