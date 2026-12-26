// `people_interviews?scope=mine|all`. `mine`: the interviews the viewer leads or sits on the panel of (any panellist), each through the seat's gate
// (authorizeInterview's seat branch: caseAccess with the seat standing in for the case's access list, full with write), so a recused seat, a party and the
// case's own subject or candidate read none of theirs here either; readable rows only, so a page fills past the ones left out. `all` (hr:recruiter, the
// handler's gate): the org's interviews, each through caseAccess on its application, a withheld application's interview kept in place as its time and a
// viewer-bound handle (lib/caseHandle.ts), never its id. Every `next` leaves sealed for its viewer, readable or not, and the handler takes back only a sealed
// one (a raw `scheduled_at|id` is a 400: no crafted cursor joins a held id to a row). Both newest slot first (an interview still awaiting a slot first of
// all), keyset-paged by `scheduled_at|id`. hr_interviews has no organization_id of its own: `mine` checks every interview's application is this org's before
// it is shown (fail closed), `all` reads through the application with an !inner embed scoped to the org. A row is when, who and which protocol: never a score,
// a note or an answer (those ride the interview itself). Strict; no meta (rows are left out after the read), so `next` is how a page says there is more.

import { supabase } from '../common.js';
import type { CaseAuthRow } from '../caseAccess.js';
import { CASE_AUTH_SELECT } from '../caseAccess.js';
import {
    interviewCursorOf, type InterviewCursor, type PeopleInterviewRow, type WithheldInterviewRow,
} from '../../peopleOpsReads.js';
import { chunks, isId, plainUuid, quotedInstant, readCaseNames, readReadableOnly, requireOrg, rowsOf, viewerOf, type CaseActor } from './common.js';
import { readCaseAccessDetailed, readCaseAccessMany, readSeatAccess, subjectOf } from './access.js';
import type { CaseAccess } from '../../caseAccess.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { sealCaseHandle } from '../../caseHandle.js';
import { authorizeCase } from '../hrCases.js';
import { PEOPLE_OPS_CASEWORK_PERMISSION } from '../../peopleOps.js';
import { SEQUENCED, type ReadPace } from '../readPace.js';
import { readExactlyAfter } from '../exactReads.js';
import { requireIntId } from '../../pgrest.js';
import { judgeCaseHolders, type HolderJudgement } from '../owedRouting.js';

/** One page's ceiling (the kit's largest page). */
export const INTERVIEWS_PAGE_MAX = 100;

const INTERVIEW_ROW_SELECT = 'id, application_id, template_id, interviewer_id, scheduled_at, completed_at, status';

interface InterviewSource {
    id: string;
    application_id: string | null;
    template_id: number | null;
    interviewer_id: number | null;
    scheduled_at: string | null;
    completed_at: string | null;
    status: string | null;
}

export interface InterviewsQuery {
    limit?: number; after?: InterviewCursor | null; openOnly?: boolean;
    /** Mine's two readers (the list, Needs you): keep a seat recusal now refuses as its withheld row (`seatRecused`). */
    recusedSeats?: boolean;
    /** Mine: the viewer's standing, as the caller is already reading it (Needs you reads it once for every band); else read here. */
    standing?: PromiseLike<Standing>;
}
/** Whether the viewer is a Client (by ROLE ID) and whether they departed (lib/db/caseAccess.ts readMemberStanding). */
type Standing = { isClient: boolean; departed: boolean };
export interface InterviewsPage<T> { rows: T[]; meta: null; next: string | null; /** Could not tell if there are more. */ unsure?: true }

const pageSize = (limit: number | undefined): number => Math.min(Math.max(Math.trunc(limit ?? INTERVIEWS_PAGE_MAX) || 25, 1), INTERVIEWS_PAGE_MAX);

const newestFirst = <Q extends { order(c: string, o: { ascending: boolean; nullsFirst?: boolean }): Q }>(q: Q): Q =>
    q.order('scheduled_at', { ascending: false, nullsFirst: true }).order('id', { ascending: false });

/** Strictly after `after` in newestFirst's order (shape-checked and quoted: nothing in a cursor is syntax). */
function pastCursor<Q extends { or(filters: string): Q }>(q: Q, after: InterviewCursor | null | undefined): Q {
    if (!after) return q;
    const id = plainUuid(after.id);
    if (after.at === null) return q.or(`scheduled_at.not.is.null,and(scheduled_at.is.null,id.lt.${id})`);
    const t = quotedInstant(after.at);
    return q.or(`scheduled_at.lt.${t},and(scheduled_at.eq.${t},id.lt.${id})`);
}

type SlotKey = Pick<InterviewSource, 'id' | 'scheduled_at'>;

/** An instant in microseconds, as Postgres compares it (Date.parse stops at the millisecond). */
const micros = (iso: string): number => Date.parse(iso) * 1000 + Number((/\.\d{3}(\d{1,3})/.exec(iso)?.[1] ?? '').padEnd(3, '0'));

/** newestFirst's order in JS (the seats, and the merge of `mine`'s two reads). */
function byNewest(a: SlotKey, b: SlotKey): number {
    if (a.scheduled_at === null || b.scheduled_at === null) {
        if (a.scheduled_at !== b.scheduled_at) return a.scheduled_at === null ? -1 : 1;
    } else {
        const d = micros(b.scheduled_at) - micros(a.scheduled_at);
        if (d !== 0) return d;
    }
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

const cursorOfSource = (r: InterviewSource): string => interviewCursorOf({ scheduledAt: r.scheduled_at ?? null, id: r.id });

/** Each interview's panel (member ids). */
async function readPanels(interviewIds: readonly string[]): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    for (const ids of chunks([...new Set(interviewIds)])) {
        const rows = rowsOf<{ interview_id: string; user_id: number }>(await supabase.from('hr_interview_panel')
            .select('interview_id, user_id')
            .in('interview_id', ids)
            .order('id', { ascending: true })
            .limit(1000), 'the interview panels');
        if (rows.length >= 1000) throw new Error('readPanels: too many panel seats to read whole');
        for (const r of rows) if (isId(r.user_id)) out.set(r.interview_id, [...(out.get(r.interview_id) ?? []), r.user_id]);
    }
    return out;
}

/** The applications behind these interviews, org-scoped (a missing one is another org's, or gone). */
async function readApplications(organizationId: string, ids: readonly string[], withNames: boolean): Promise<Map<string, CaseAuthRow & { applicant_name?: string | null }>> {
    const out = new Map<string, CaseAuthRow & { applicant_name?: string | null }>();
    for (const chunk of chunks([...new Set(ids)])) {
        const rows = rowsOf<CaseAuthRow & { applicant_name?: string | null }>(await supabase.from('hr_applications')
            .select(withNames ? `${CASE_AUTH_SELECT}, applicant_name` : CASE_AUTH_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the interviews\' applications');
        for (const r of rows) out.set(r.id, r);
    }
    return out;
}

/** The casework writers' gate (authorizeInterview 'casework' with write): the permission, and caseAccess full with write. */
const writes = (actor: CaseActor, access: CaseAccess | undefined): boolean =>
    permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION) && access?.level === 'full' && access.canWrite;

/** The casework reader's gate on the sheet (authorizeInterview 'casework', read): the permission, and caseAccess full. */
const views = (actor: CaseActor, access: CaseAccess | undefined): boolean =>
    permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION) && access?.level === 'full';

function toRow(r: InterviewSource, candidateName: string, panel: number[], mayWrite: boolean, mayView: boolean): PeopleInterviewRow {
    return {
        id: r.id,
        withheld: false,
        applicationId: String(r.application_id),
        candidateName,
        scheduledAt: r.scheduled_at ?? null,
        completedAt: r.completed_at ?? null,
        status: r.status ?? null,
        templateId: isId(r.template_id) ? r.template_id : null,
        interviewerId: isId(r.interviewer_id) ? r.interviewer_id : null,
        panelIds: panel,
        mayWrite,
        mayView,
    };
}

/**
 * Of these cases, the ones whose subject (caseAccess's: the subject, else the linked member) is a member of the org, or who
 * have none. A v15 application's linked_user_id carries no org-pair key, so a legacy row can name another org's user, and
 * caseAccess cannot place its recusal (readUnitOf refuses the whole page): it is left out on its own. Strict.
 */
async function placedCases<R extends CaseAuthRow>(organizationId: string, rows: readonly R[]): Promise<R[]> {
    const want = [...new Set(rows.map(subjectOf).filter(isId))];
    const members = new Set<number>();
    for (const ids of chunks(want)) {
        const got = rowsOf<{ id: number }>(await supabase.from('users').select('id')
            .eq('organization_id', organizationId)
            .in('id', ids)
            .order('id', { ascending: true })
            .limit(ids.length), 'the cases\' members');
        for (const r of got) members.add(r.id);
    }
    return rows.filter((r) => { const who = subjectOf(r); return who === null || members.has(who); });
}

/** The most panel seats one member's read holds (past it, it throws; never a part). */
export const PANEL_SEATS_MAX = 5000;

/** A panel row carrying its interview (to-one, inner): the read is driven from the member's seats, never from the platform's interviews. */
const SEAT_INTERVIEW = 'interview:hr_interviews!hr_interview_panel_interview_id_fkey!inner';
const SEAT_SELECT = `id, created_at, ${SEAT_INTERVIEW}(${INTERVIEW_ROW_SELECT})`;
interface SeatRow { id: number; created_at: string; interview: InterviewSource | null }
/** Which of a member's seated interviews: the ones not yet complete, the ones inside a window, or (both absent) all of them. */
interface SeatAsk { openOnly?: boolean; window?: { from: string; to: string } }

/**
 * Every interview the member sits on the panel of, whole: ONE statement (readExactlyAfter: the count rides it), found through
 * the member's own seats (idx_interview_panel_user) and each interview by its key, so it costs what the member holds however
 * many interviews the platform does. hr_interviews led the read before: an inner embed on the panel scanned every org's.
 * Ordered by (created_at, id), which no index serves, so no plan walks the panel instead of the member's seats. A member
 * seated twice on one interview reads it once. Strict. The caller checks each seat again before a row is shown.
 */
async function readSeatedInterviews(userId: number, ask: SeatAsk): Promise<InterviewSource[]> {
    const page = (after: SeatRow | null, take: number) => {
        let q = supabase.from('hr_interview_panel').select(SEAT_SELECT, after === null ? { count: 'exact' } : undefined)
            .eq('user_id', userId)
            .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(take);
        if (ask.openOnly) q = q.is('interview.completed_at', null);
        if (ask.window) q = q.gte('interview.scheduled_at', ask.window.from).lt('interview.scheduled_at', ask.window.to);
        if (after === null) return q;
        const t = quotedInstant(after.created_at);
        return q.or(`created_at.gt.${t},and(created_at.eq.${t},id.gt.${requireIntId(after.id)})`);
    };
    const recount = () => {
        let q = supabase.from('hr_interview_panel').select(`id, ${SEAT_INTERVIEW}(id)`, { count: 'exact', head: true }).eq('user_id', userId);
        if (ask.openOnly) q = q.is('interview.completed_at', null);
        if (ask.window) q = q.gte('interview.scheduled_at', ask.window.from).lt('interview.scheduled_at', ask.window.to);
        return q;
    };
    const seats = await readExactlyAfter<SeatRow>('your panel interviews', PANEL_SEATS_MAX, (r) => r.id, page, recount);
    const byId = new Map<string, InterviewSource>();
    for (const s of seats) if (s.interview) byId.set(s.interview.id, s.interview);
    return [...byId.values()];
}

/** The member's seats, read once however many windows a page scans (each window is cut from the same answer). */
function seatsOnce(userId: number, ask: SeatAsk): () => Promise<InterviewSource[]> {
    let read: Promise<InterviewSource[]> | null = null;
    return () => (read ??= readSeatedInterviews(userId, ask));
}

/**
 * Up to `take` of the interviews the member leads or sits on, strictly after `after`, newest slot first. The led ones are a
 * keyset read of `take`; the seated ones are whole (`seats`) and cut past the same cursor; merged in the same order, the
 * union's first `take` are exact, and fewer than `take` means both ended.
 */
async function readMySeats(userId: number, seats: () => Promise<InterviewSource[]>, after: InterviewCursor | null, take: number, openOnly: boolean): Promise<InterviewSource[]> {
    let lead = supabase.from('hr_interviews').select(INTERVIEW_ROW_SELECT).eq('interviewer_id', userId);
    if (openOnly) lead = lead.is('completed_at', null);
    const [leadRows, seated] = await Promise.all([newestFirst(pastCursor(lead, after)).limit(take), seats()]);
    const past = after === null ? seated : seated.filter((r) => byNewest({ id: after.id, scheduled_at: after.at }, r) < 0);
    const byId = new Map<string, InterviewSource>();
    for (const r of [...rowsOf<InterviewSource>(leadRows, 'your interviews'), ...past]) byId.set(r.id, r);
    return [...byId.values()].sort(byNewest).slice(0, take);
}

/**
 * Each of the member's interviews as a row, or null where the seat's gate refuses it. The seat's gate is the sheet's
 * (authorizeInterview, seat branch): caseAccess with the seat standing in for the case's access list (readCaseAccessMany's
 * `seated`: a writing row, no break glass), kept only at full with write, so a recused seat, a party, the case's subject and
 * a candidate seated on their own panel read nothing of it. An application not this org's is never a row (fail closed).
 * The seat itself is checked here again (the lead, or a seat on the panel read back), never taken from the seated read: it
 * stands in for the case's access list, so a row the member does not sit on is never one. `recusedSeats` (Mine, Needs you):
 * a seat on an open interview its gate reads withheld for recusal is kept as its slot and a sealed handle, `seatRecused`.
 */
async function projectMine(organizationId: string, actor: CaseActor, rows: InterviewSource[], pace?: ReadPace): Promise<Array<PeopleInterviewRow | null>>;
async function projectMine(
    organizationId: string, actor: CaseActor, rows: InterviewSource[], pace: ReadPace | undefined, recusedSeats: true, standing?: PromiseLike<Standing>,
): Promise<Array<PeopleInterviewRow | WithheldInterviewRow | null>>;
async function projectMine(
    organizationId: string, actor: CaseActor, rows: InterviewSource[], pace?: ReadPace, recusedSeats = false, standing?: PromiseLike<Standing>,
): Promise<Array<PeopleInterviewRow | WithheldInterviewRow | null>> {
    const me = actor.userId;
    const panels = await readPanels(rows.map((r) => r.id));
    const sits = rows.filter((r): r is InterviewSource & { application_id: string } =>
        typeof r.application_id === 'string' && (r.interviewer_id === me || (panels.get(r.id) ?? []).includes(me)));
    const apps = await readApplications(organizationId, sits.map((r) => r.application_id), true);
    const placed = await placedCases(organizationId, [...apps.values()]);
    // The seat's gate and the case's own access list, both decided from ONE read of their inputs (readSeatAccess: equal to a
    // seated and an unseated readCaseAccessMany).
    const access = await readSeatAccess(organizationId, actor, placed, standing, pace);
    const seatAccess = access.seat;
    const readable = new Set(placed.filter((r) => { const a = seatAccess.get(r.id); return a?.level === 'full' && a.canWrite; }).map((r) => r.id));
    const shown = new Set(sits.filter((r) => readable.has(r.application_id)).map((r) => r.id));
    // The writers' gate is the case's own access list, not the seat's: decided only for a caseworker, only where they sit.
    const casework = shown.size > 0 && permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION)
        ? access.unseated(readable)
        : new Map<string, CaseAccess>();
    // A seat recusal now refuses stays theirs to see (`recusedSeats`, Mine and Needs you): its slot and a handle sealed for
    // them, never its id, candidate or case, nor why (the seat's own gate read it withheld for recusal).
    const recused = new Set(recusedSeats ? sits.filter((r) => {
        const a = seatAccess.get(r.application_id);
        return !shown.has(r.id) && a?.level === 'withheld' && a.why === 'recused' && r.completed_at === null;
    }).map((r) => r.id) : []);
    const viewer = viewerOf(organizationId, actor);
    return rows.map((r) => {
        if (recused.has(r.id)) return { handle: sealCaseHandle(viewer, 'interview', r.id), withheld: true as const, scheduledAt: r.scheduled_at ?? null, seatRecused: true as const };
        if (!shown.has(r.id)) return null;
        const caseId = r.application_id as string;
        // Shown only where the seat reads it, so the seat opens it.
        return toRow(r, apps.get(caseId)?.applicant_name ?? '', panels.get(r.id) ?? [], writes(actor, casework.get(caseId)), true);
    });
}

/**
 * The interviews the member leads or sits on that their seat reads (projectMine), this org's only, a page newest slot
 * first. Readable rows only (readReadableOnly): the page fills past the ones left out, and `next` is set only when a
 * further readable one exists, so neither says a refused seat is there. `openOnly`: not yet complete (Needs you).
 */
export async function readMyInterviewRows(organizationId: string, actor: CaseActor, q: InterviewsQuery & { recusedSeats: true }): Promise<InterviewsPage<PeopleInterviewRow | WithheldInterviewRow>>;
export async function readMyInterviewRows(organizationId: string, actor: CaseActor, q?: InterviewsQuery & { recusedSeats?: false }): Promise<InterviewsPage<PeopleInterviewRow>>;
export async function readMyInterviewRows(organizationId: string, actor: CaseActor, q: InterviewsQuery = {}): Promise<InterviewsPage<PeopleInterviewRow | WithheldInterviewRow>> {
    requireOrg('readMyInterviewRows', organizationId);
    if (!isId(actor?.userId) || !Array.isArray(actor.permissions)) throw new Error('readMyInterviewRows: the actor is required');
    const seats = seatsOnce(actor.userId, { openOnly: q.openOnly === true });
    // A seat recusal now refuses is the member's own (`seatRecused`): carried as shown, so readReadableOnly keeps it in place.
    const page = await readReadableOnly<InterviewSource, { withheld: false; row: PeopleInterviewRow | WithheldInterviewRow }, InterviewCursor>({
        limit: pageSize(q.limit),
        after: q.after ?? null,
        read: (after, take) => readMySeats(actor.userId, seats, after, take, q.openOnly === true),
        project: async (rows) => (await projectMine(organizationId, actor, rows, undefined, true, q.standing))
            .map((r) => (r && (!r.withheld || q.recusedSeats === true) ? { withheld: false as const, row: r } : null)),
        cursorOf: (r) => ({ at: r.scheduled_at ?? null, id: r.id }),
    });
    const next = page.next ? interviewCursorOf({ scheduledAt: page.next.at, id: page.next.id }) : null;
    return { rows: page.rows.map((e) => e.row), meta: null, next: next ? sealCaseHandle({ organizationId, userId: actor.userId }, 'interviews-cursor', next) : null, ...(page.unsure ? { unsure: true as const } : {}) };
}

/**
 * The org's interviews, a page newest slot first, each through caseAccess on its application. A case whose subject is not a
 * member of the org (placedCases) is left out on its own, as Mine leaves it, so one legacy row never refuses the page.
 */
export async function readAllInterviewRows(organizationId: string, actor: CaseActor, q: InterviewsQuery = {}): Promise<InterviewsPage<PeopleInterviewRow | WithheldInterviewRow>> {
    requireOrg('readAllInterviewRows', organizationId);
    const limit = pageSize(q.limit);
    const query = supabase.from('hr_interviews')
        .select(`${INTERVIEW_ROW_SELECT}, application:hr_applications!hr_interviews_application_id_fkey!inner(organization_id)`)
        .eq('application.organization_id', organizationId);
    const read = rowsOf<InterviewSource & { application?: { organization_id?: string } | null }>(await newestFirst(pastCursor(query, q.after))
        .limit(limit + 1), 'the interviews');
    const window = read.slice(0, limit);
    // Fail closed: the embed is the only tenant boundary on the row, so a row whose application is not this org's is
    // never shown, whatever the filter did.
    const inOrg = window.filter((r) => r.application?.organization_id === organizationId && typeof r.application_id === 'string');
    const apps = await readApplications(organizationId, inOrg.map((r) => r.application_id as string), false);
    const { access, recusedWhy } = await readCaseAccessDetailed(organizationId, actor, await placedCases(organizationId, [...apps.values()]));
    const visible = inOrg.filter((r) => {
        const level = access.get(r.application_id as string)?.level;
        return level === 'full' || level === 'row';
    });
    // Names are read for the interviews the viewer may see only (a withheld application's are never read).
    const [panels, names] = await Promise.all([
        readPanels(visible.map((r) => r.id)),
        readCaseNames(organizationId, visible.map((r) => r.application_id as string)),
    ]);
    const viewer = viewerOf(organizationId, actor);
    const out: Array<PeopleInterviewRow | WithheldInterviewRow> = [];
    for (const r of inOrg) {
        const level = access.get(r.application_id as string)?.level;
        // A withheld interview is its slot and a handle sealed for this viewer: never its id. Why, for the one viewer the
        // override would lift on its case; for anyone else the plain withheld row.
        if (level === 'withheld') {
            const row: WithheldInterviewRow = { handle: sealCaseHandle(viewer, 'interview', r.id), withheld: true, scheduledAt: r.scheduled_at ?? null };
            const why = recusedWhy.get(r.application_id as string);
            if (why) row.recusal = { why: [...why] };
            out.push(row);
        }
        else if (level === 'full' || level === 'row') {
            const caseAccess = access.get(r.application_id as string);
            out.push(toRow(r, names.get(r.application_id as string)?.name ?? '', panels.get(r.id) ?? [], writes(actor, caseAccess), views(actor, caseAccess)));
        }
    }
    const last = window[window.length - 1];
    const cursor = read.length > limit && last ? cursorOfSource(last) : null;
    // A cursor names its row: it leaves sealed, readable or not, never its id.
    return { rows: out, meta: null, next: cursor ? sealCaseHandle(viewer, 'interviews-cursor', cursor) : null };
}

/**
 * One case's interviews (`people_interviews?case=`), for its case file. The case through authorizeCase at `full`
 * (hr:recruiter through the ladder, caseAccess with recusal computed), so the candidate, the subject, a party, a recused
 * caseworker and a Client read nothing of it: ONE 404 in the case's words. Newest slot first, read whole under the page's
 * ceiling (a case past it throws, never a confident short list). Rows are when, who and which protocol, as the lists send.
 */
export async function readCaseInterviewRows(organizationId: string, actor: CaseActor, caseId: string): Promise<PeopleInterviewRow[]> {
    requireOrg('readCaseInterviewRows', organizationId);
    const read = await authorizeCase('readCaseInterviewRows', organizationId, caseId, actor, { anyOf: [PEOPLE_OPS_CASEWORK_PERMISSION], level: 'full', write: false });
    // newestFirst's order, in the read's own chain with its cap (listQueryCaps reads the chain).
    const rows = rowsOf<InterviewSource>(await supabase.from('hr_interviews').select(INTERVIEW_ROW_SELECT)
        .eq('application_id', read.caseRow.id)
        .order('scheduled_at', { ascending: false, nullsFirst: true })
        .order('id', { ascending: false })
        .limit(INTERVIEWS_PAGE_MAX + 1), 'the case\'s interviews');
    if (rows.length > INTERVIEWS_PAGE_MAX) throw new Error('readCaseInterviewRows: past its ceiling');
    const [panels, names] = await Promise.all([
        readPanels(rows.map((r) => r.id)),
        readCaseNames(organizationId, [read.caseRow.id]),
    ]);
    const name = names.get(read.caseRow.id)?.name ?? '';
    // authorizeCase passed at full on its acting access, and break glass never writes: full with write here is the writers'.
    const mayWrite = writes(actor, read.access);
    // A seat on an open interview that recusal now refuses is named to the case's full reader (never why), so the seat can
    // be changed with the acts the row already has (Reschedule's panel, Reassign's lead).
    const open = rows.filter((r) => r.completed_at === null);
    const seatIds = [...new Set(open.flatMap((r) => [...(isId(r.interviewer_id) ? [r.interviewer_id] : []), ...(panels.get(r.id) ?? [])]))];
    const judged = seatIds.length > 0 ? await judgeCaseHolders(organizationId, read.recusalCtx, read.caseRow.id, seatIds) : new Map<number, HolderJudgement>();
    return rows.map((r) => {
        const row = toRow(r, name, panels.get(r.id) ?? [], mayWrite, true);
        if (r.completed_at !== null) return row;
        const seats = [...(isId(r.interviewer_id) ? [r.interviewer_id] : []), ...(panels.get(r.id) ?? [])];
        const off = [...new Set(seats.filter((id) => judged.get(id)?.free === false))];
        return off.length > 0 ? { ...row, recusedSeats: off } : row;
    });
}

// ── The week ─────────────────────────────

/** What a week leg is asked: the window's ends (ISO instants) and the rows it answers (it reads one more). */
export interface WeekInterviewAsk { from: string; to: string; cap: number }
/** One interview as the week draws it: when, and the opening its case applied to (never the candidate). */
export interface WeekInterviewRow { id: string; scheduledAt: string; applicationId: string; openingTitle: string | null }

const weekCap = (cap: number): number => Math.min(Math.max(Math.trunc(cap) || 1, 1), 999);

/**
 * Strictly after `after` in the week's order (the earliest slot first), to the microsecond, as the seats beside it are cut
 * (shape-checked and quoted, like pastCursor).
 */
function pastWeekCursor<Q extends { or(filters: string): Q }>(q: Q, after: InterviewCursor | null): Q {
    if (!after || after.at === null) return q;
    const t = quotedInstant(after.at);
    return q.or(`scheduled_at.gt.${t},and(scheduled_at.eq.${t},id.gt.${plainUuid(after.id)})`);
}

function byEarliest(a: SlotKey, b: SlotKey): number {
    const d = micros(a.scheduled_at ?? '') - micros(b.scheduled_at ?? '');
    if (d !== 0) return d;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * readMySeats inside the week: the interviews the member leads or sits on whose slot falls in it, the earliest first, one
 * statement after the other (the week's pace). The led ones take `take` and the seated ones (`seats`) are whole, so the
 * union's first `take` are exact.
 */
async function readMyWeekSeats(userId: number, seats: () => Promise<InterviewSource[]>, ask: WeekInterviewAsk, after: InterviewCursor | null, take: number): Promise<InterviewSource[]> {
    const lead = rowsOf<InterviewSource>(await pastWeekCursor(supabase.from('hr_interviews').select(INTERVIEW_ROW_SELECT)
        .eq('interviewer_id', userId)
        .gte('scheduled_at', ask.from)
        .lt('scheduled_at', ask.to).order('scheduled_at', { ascending: true }).order('id', { ascending: true }).limit(take), after), 'your interviews');
    const seated = await seats();
    const past = after === null || after.at === null ? seated : seated.filter((r) => byEarliest({ id: after.id, scheduled_at: after.at }, r) < 0);
    const byId = new Map<string, InterviewSource>();
    for (const r of [...lead, ...past]) byId.set(r.id, r);
    return [...byId.values()].sort(byEarliest).slice(0, take);
}

/** Each application's opening title (its vacancy's), org-scoped, read only for the rows shown. Strict. */
async function readOpeningTitles(organizationId: string, applicationIds: readonly string[]): Promise<Map<string, string>> {
    const vacancyOf = new Map<string, string>();
    for (const chunk of chunks([...new Set(applicationIds)])) {
        const rows = rowsOf<{ id: string; vacancy_id: string | null }>(await supabase.from('hr_applications').select('id, vacancy_id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the openings applied to');
        for (const r of rows) if (typeof r.vacancy_id === 'string') vacancyOf.set(r.id, r.vacancy_id);
    }
    const titleOf = new Map<string, string>();
    for (const chunk of chunks([...new Set(vacancyOf.values())])) {
        const rows = rowsOf<{ id: string; title: string | null }>(await supabase.from('hr_job_postings').select('id, title')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the openings');
        for (const r of rows) if (typeof r.title === 'string' && r.title.trim() !== '') titleOf.set(r.id, r.title.trim());
    }
    const out = new Map<string, string>();
    for (const [app, vacancy] of vacancyOf) {
        const t = titleOf.get(vacancy);
        if (t) out.set(app, t);
    }
    return out;
}

/** A readable page's rows as the week's, each with its opening named. */
async function weekRowsOf(organizationId: string, rows: ReadonlyArray<{ id: string; scheduledAt: string | null; applicationId: string }>): Promise<WeekInterviewRow[]> {
    const openings = rows.length > 0 ? await readOpeningTitles(organizationId, rows.map((r) => r.applicationId)) : new Map<string, string>();
    const out: WeekInterviewRow[] = [];
    for (const r of rows) {
        if (typeof r.scheduledAt === 'string') out.push({ id: r.id, scheduledAt: r.scheduledAt, applicationId: r.applicationId, openingTitle: openings.get(r.applicationId) ?? null });
    }
    return out;
}

/**
 * Mine: readMyInterviewRows inside the week. The interviews the member leads or sits on whose slot falls in it, each through
 * the seat's gate (projectMine: caseAccess with the seat standing in, so a recused seat, a party, the case's subject and a
 * candidate on their own panel read none), readable rows only (readReadableOnly fills past the ones left out, so a refused
 * seat takes no place and moves no row), the earliest first. `more`: a further readable one lies past `cap`; `partial`: the
 * bounded scan ran out before it could say. One statement at a time.
 */
export async function readWeekMyInterviews(organizationId: string, actor: CaseActor, ask: WeekInterviewAsk): Promise<{ rows: WeekInterviewRow[]; more: boolean; partial: boolean }> {
    requireOrg('readWeekMyInterviews', organizationId);
    if (!isId(actor?.userId) || !Array.isArray(actor.permissions)) throw new Error('readWeekMyInterviews: the actor is required');
    const seats = seatsOnce(actor.userId, { window: { from: ask.from, to: ask.to } });
    const page = await readReadableOnly<InterviewSource, PeopleInterviewRow, InterviewCursor>({
        limit: weekCap(ask.cap),
        after: null,
        read: (after, take) => readMyWeekSeats(actor.userId, seats, ask, after, take),
        project: (rows) => projectMine(organizationId, actor, rows, SEQUENCED),
        cursorOf: (r) => ({ at: r.scheduled_at ?? null, id: r.id }),
    });
    return { rows: await weekRowsOf(organizationId, page.rows), more: page.next !== null, partial: page.unsure };
}

/** A full-access interview as the org's week leg keeps it. */
interface WeekFullInterview { id: string; withheld: false; scheduledAt: string | null; applicationId: string }

/**
 * The org: readAllInterviewRows inside the week at FULL access only. The org's interviews whose slot falls in it (the
 * application an inner embed scoped to the org, kept on it again in JS), each through caseAccess on its case; a withheld or
 * row-level case's interview is never a week row (the list keeps a withheld slot in place; the week draws none, so nothing
 * withheld leaves a trace) and takes no place before the cut. The earliest first, one statement at a time.
 */
export async function readWeekAllInterviews(organizationId: string, actor: CaseActor, ask: WeekInterviewAsk): Promise<{ rows: WeekInterviewRow[]; more: boolean; partial: boolean }> {
    requireOrg('readWeekAllInterviews', organizationId);
    if (!isId(actor?.userId) || !Array.isArray(actor.permissions)) throw new Error('readWeekAllInterviews: the actor is required');
    type Sourced = InterviewSource & { application?: { organization_id?: string } | null };
    const page = await readReadableOnly<Sourced, WeekFullInterview, InterviewCursor>({
        limit: weekCap(ask.cap),
        after: null,
        read: async (after, take) => rowsOf<Sourced>(await pastWeekCursor(supabase.from('hr_interviews')
            .select(`${INTERVIEW_ROW_SELECT}, application:hr_applications!hr_interviews_application_id_fkey!inner(organization_id)`)
            .eq('application.organization_id', organizationId)
            .gte('scheduled_at', ask.from)
            .lt('scheduled_at', ask.to).order('scheduled_at', { ascending: true }).order('id', { ascending: true }).limit(take), after), 'the interviews'),
        project: async (rows) => {
            // Fail closed: the embed is the only tenant boundary on the row.
            const inOrg = new Set(rows.filter((r) => r.application?.organization_id === organizationId && typeof r.application_id === 'string').map((r) => r.id));
            const apps = await readApplications(organizationId, rows.filter((r) => inOrg.has(r.id)).map((r) => r.application_id as string), false);
            const access = await readCaseAccessMany(organizationId, actor, await placedCases(organizationId, [...apps.values()]), undefined, SEQUENCED);
            return rows.map((r) => (inOrg.has(r.id) && access.get(r.application_id as string)?.level === 'full'
                ? { id: r.id, withheld: false as const, scheduledAt: r.scheduled_at ?? null, applicationId: r.application_id as string }
                : null));
        },
        cursorOf: (r) => ({ at: r.scheduled_at ?? null, id: r.id }),
    });
    return { rows: await weekRowsOf(organizationId, page.rows), more: page.next !== null, partial: page.unsure };
}
