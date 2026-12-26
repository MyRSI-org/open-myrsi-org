// `changelog_credits`, "Reported by" on a changelog line.
//
// A line is credited through the fault it fixed: the operator's Fixed decision names the build and the line's key
// (`support_threads.release_line`, lib/changelog/releases.ts), and `support_decide_thread` writes that state on every report of the
// thread and every report merged into one. So a credit is a report of THIS org, a bug or an ask, fixed (or shipped), its reporter
// still a member here (not departed, not deleted) who ticked "Name me on the changelog" (`credit_ok`), on a thread (its own, or
// its root's for a merged report, followed within the org) that is fixed with a line this build knows.
//
// Never anyone else: no other org's report, member or count, no report that did not opt in and no count of them. A Client reads
// none, by the system Client ROLE ID (a Client role that cannot be placed counts as it); the subset is also in
// SUBSET_DENIED_TO_CLIENTS. Strict: a read that fails throws (the subset's 500), never a quiet empty. Every list is paged under
// PostgREST's 1,000 cut, and every `in` list goes 100 ids a request.

import { supabase, isClientCaller } from '../common.js';
import { SupportReadError } from './mine.js';
import { releaseLineKeyOf } from '../../changelog/releases.js';
import type { ChangelogCredit, ChangelogCreditsRead, CreditPerson } from '../../changelog/credits.js';

const PAGE = 500;
/** At most this many pages of an org's credited reports (10,000): past it the read throws rather than drop a name. */
const MAX_PAGES = 20;
const IN_CHUNK = 100;
const MERGE_HOPS = 5;
const CREDITED_STATES = ['fixed', 'shipped'] as const;

interface ReportRow { id: string; reporter_id: number | null; thread_id: string | null; merged_into: string | null }

const chunks = <T>(xs: readonly T[]): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += IN_CHUNK) out.push(xs.slice(i, i + IN_CHUNK));
    return out;
};

/** The org's opted-in, fixed bug and ask reports with a reporter, paged by id to the end. */
async function creditedReports(organizationId: string): Promise<ReportRow[]> {
    const out: ReportRow[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = supabase.from('support_reports')
            .select('id, reporter_id, thread_id, merged_into')
            .eq('organization_id', organizationId)
            .in('kind', ['bug', 'ask'])
            .eq('credit_ok', true)
            .in('state', [...CREDITED_STATES])
            .not('reporter_id', 'is', null);
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        if (error) throw new SupportReadError('the credited reports');
        const rows = (data ?? []) as ReportRow[];
        out.push(...rows);
        if (rows.length < PAGE) return out;
        after = rows[rows.length - 1].id;
    }
    throw new SupportReadError('the credited reports (did not end)');
}

/** Each merged report's root thread, followed up `merged_into` inside the org, at most MERGE_HOPS deep. */
async function rootThreads(organizationId: string, merged: readonly ReportRow[]): Promise<Map<string, string>> {
    const threadOf = new Map<string, string>();
    let wanted = new Map<string, string[]>(); // parent id -> the credited reports waiting on it
    for (const r of merged) if (r.merged_into) wanted.set(r.merged_into, [...(wanted.get(r.merged_into) ?? []), r.id]);
    for (let hop = 0; hop < MERGE_HOPS && wanted.size > 0; hop++) {
        const next = new Map<string, string[]>();
        for (const ids of chunks([...wanted.keys()])) {
            const { data, error } = await supabase.from('support_reports')
                .select('id, thread_id, merged_into')
                .eq('organization_id', organizationId)
                .in('id', ids)
                .limit(ids.length);
            if (error) throw new SupportReadError('the reports merged into');
            for (const p of (data ?? []) as Array<{ id: string; thread_id: string | null; merged_into: string | null }>) {
                const waiting = wanted.get(p.id) ?? [];
                if (p.thread_id) for (const w of waiting) threadOf.set(w, p.thread_id);
                else if (p.merged_into) next.set(p.merged_into, [...(next.get(p.merged_into) ?? []), ...waiting]);
            }
        }
        wanted = next;
    }
    return threadOf;
}

/** Each fixed (or shipped) thread's line key, by thread id; a line this build does not know is left out. */
async function lineKeys(threadIds: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const ids of chunks([...new Set(threadIds)])) {
        const { data, error } = await supabase.from('support_threads')
            .select('id, release_line')
            .in('id', ids)
            .in('state', [...CREDITED_STATES])
            .limit(ids.length);
        if (error) throw new SupportReadError('the fixed threads');
        for (const t of (data ?? []) as Array<{ id: string; release_line: string | null }>) {
            const key = releaseLineKeyOf(t.release_line);
            if (key !== null) out.set(t.id, key);
        }
    }
    return out;
}

/** The reporters' own names in this org, members still here only (never departed, never deleted). */
async function namesOf(organizationId: string, ids: readonly number[]): Promise<Map<number, CreditPerson>> {
    const out = new Map<number, CreditPerson>();
    for (const chunk of chunks([...new Set(ids)])) {
        const { data, error } = await supabase.from('users')
            .select('id, name, display_name, avatar_url')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .is('departed_at', null)
            .is('deleted_at', null)
            .limit(chunk.length);
        if (error) throw new SupportReadError('the reporters');
        for (const u of (data ?? []) as Array<{ id: number; name: string | null; display_name: string | null; avatar_url: string | null }>) {
            const name = typeof u.display_name === 'string' && u.display_name.trim() !== '' ? u.display_name.trim() : typeof u.name === 'string' ? u.name.trim() : '';
            if (Number.isSafeInteger(u.id) && chunk.includes(u.id) && name !== '') {
                out.set(u.id, { id: u.id, name, avatarUrl: typeof u.avatar_url === 'string' && u.avatar_url !== '' ? u.avatar_url : null });
            }
        }
    }
    return out;
}

export async function readChangelogCredits(organizationId: string, viewer: { id: number; roleId?: number | null }): Promise<ChangelogCreditsRead> {
    if (!organizationId) throw new Error('readChangelogCredits: organizationId is required');
    if (await isClientCaller(organizationId, viewer)) return { changelogCredits: [] };

    const reports = await creditedReports(organizationId);
    if (reports.length === 0) return { changelogCredits: [] };
    const merged = reports.filter((r) => r.thread_id === null && r.merged_into !== null);
    const viaRoot = await rootThreads(organizationId, merged);
    const threadOf = (r: ReportRow): string | null => r.thread_id ?? viaRoot.get(r.id) ?? null;
    const keys = await lineKeys(reports.map(threadOf).filter((t): t is string => t !== null));

    const byKey = new Map<string, Set<number>>();
    for (const r of reports) {
        const thread = threadOf(r);
        const key = thread === null ? undefined : keys.get(thread);
        if (key === undefined || r.reporter_id === null) continue;
        byKey.set(key, (byKey.get(key) ?? new Set<number>()).add(r.reporter_id));
    }
    if (byKey.size === 0) return { changelogCredits: [] };
    const names = await namesOf(organizationId, [...byKey.values()].flatMap((s) => [...s]));

    const changelogCredits: ChangelogCredit[] = [];
    for (const [key, ids] of byKey) {
        const people = [...ids].map((id) => names.get(id)).filter((p): p is CreditPerson => p !== undefined)
            .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
        if (people.length > 0) changelogCredits.push({ key, people });
    }
    return { changelogCredits };
}
