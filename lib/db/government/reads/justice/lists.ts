// The SQL holds every rule: a closed hearing only to those in it (never a row, never a count, for anyone else), the search
// over the reference and the text, the partition with its exact counts, the kind facet and the keyset. This side checks
// what it is asked, passes the authenticated viewer (never a payload), and lands the answer field by field. The filter
// runs entirely in SQL, so the page carries a ListMeta.
//
// The belt: a closed row that says its viewer is not in it is not trusted (the read throws; nothing is shown from it).
import { supabase } from '../../../common.js';
import { listMetaOf } from '../../../../listMeta.js';
import { GOV_PAGE_SIZES } from '../../../../governmentReads.js';
import { caseRef, HEARING_MODES, JUSTICE_CASE_STATES, APPEAL_OUTCOMES, type HearingMode, type JusticeCaseKind, type JusticeCaseState, type AppealOutcome } from '../../../../justice.js';
import {
    CASE_STAGES, JUDGMENT_LIST_FINDINGS, decodeJusticeCursor, encodeJusticeCursor, isCaseKind, isCaseStage, isJudgmentListFinding,
    isJusticeUuid, isPgInstant,
    type CaseStage, type CaseStageCounts, type GovCaseRow, type GovCasesPage, type GovJudgmentRow, type GovJudgmentsPage,
    type JudgmentFindingCounts, type JudgmentListFinding,
} from '../../../../justiceReads.js';
import { GovReadError, readPeople, toGovPerson, type GovViewer } from '../common.js';
import { readSubjectsOfCases } from './subject.js';

/** The kinds whose row names what they are about (an order, an election, an office). */
const SUBJECT_KINDS: ReadonlySet<JusticeCaseKind> = new Set<JusticeCaseKind>(['order_or_election', 'office_removal']);

export interface CasesQuery {
    limit: number;
    /** The opaque cursor the last page handed out, or null for page 1. */
    after: string | null;
    q: string | null;
    stage: CaseStage | null;
    kind: JusticeCaseKind | null;
}

export interface JudgmentsQuery {
    limit: number;
    after: string | null;
    q: string | null;
    finding: JudgmentListFinding | null;
    kind: JusticeCaseKind | null;
}

const viewerIdOf = (viewer: GovViewer): number => {
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('justice list: the viewer is required');
    return viewer.id;
};
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The arguments both functions take, checked (exported for the gate tests: what the SQL is asked is the gate). */
function pageArgs(organizationId: string, viewer: GovViewer, q: { limit: number; after: string | null; q: string | null; kind: JusticeCaseKind | null }): Record<string, unknown> {
    if (!organizationId) throw new Error('justice list: organizationId is required');
    if (!(GOV_PAGE_SIZES as readonly number[]).includes(q.limit)) throw new Error('justice list: a page holds 25, 50 or 100');
    if (q.kind !== null && !isCaseKind(q.kind)) throw new Error('justice list: unknown kind');
    const cursor = decodeJusticeCursor(q.after);
    if (cursor === 'bad') throw new Error('justice list: not a cursor of ours');
    const args: Record<string, unknown> = { p_org: organizationId, p_viewer: viewerIdOf(viewer), p_limit: q.limit };
    if (q.q !== null) args.p_q = q.q;
    if (q.kind !== null) args.p_kind = q.kind;
    if (cursor) { args.p_after_at = cursor.at; args.p_after_id = cursor.id; }
    return args;
}

export function casesArgs(organizationId: string, viewer: GovViewer, q: CasesQuery): Record<string, unknown> {
    if (q.stage !== null && !isCaseStage(q.stage)) throw new Error('justice list: unknown stage');
    const args = pageArgs(organizationId, viewer, q);
    if (q.stage !== null) args.p_stage = q.stage;
    return args;
}

export function judgmentsArgs(organizationId: string, viewer: GovViewer, q: JudgmentsQuery): Record<string, unknown> {
    if (q.finding !== null && !isJudgmentListFinding(q.finding)) throw new Error('justice list: unknown finding');
    const args = pageArgs(organizationId, viewer, q);
    if (q.finding !== null) args.p_finding = q.finding;
    return args;
}

type Answer = { rows: Record<string, unknown>[]; next: string | null; counts: Record<string, number> };

/** The function's answer, shape-checked: its rows (never more than a page), its next cursor and its counts. */
function landAnswer(data: unknown, limit: number, partition: readonly string[], what: string): Answer {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new GovReadError(what);
    const d = data as Record<string, unknown>;
    if (!Array.isArray(d.rows) || d.rows.length > limit) throw new GovReadError(what);
    if (!d.rows.every((r) => r !== null && typeof r === 'object' && !Array.isArray(r))) throw new GovReadError(what);
    let next: string | null = null;
    if (d.next !== null && d.next !== undefined) {
        const n = d.next as Record<string, unknown>;
        if (typeof n !== 'object' || !isPgInstant(n.at) || !isJusticeUuid(n.id)) throw new GovReadError(`${what} (the cursor)`);
        // `at` VERBATIM: the next page asks for exactly the instant the SQL compared.
        next = encodeJusticeCursor({ at: n.at, id: n.id.toLowerCase() });
    }
    const raw = d.counts;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new GovReadError(`${what} (the counts)`);
    const counts: Record<string, number> = {};
    for (const k of partition) {
        const v = (raw as Record<string, unknown>)[k];
        if (!isCount(v)) throw new GovReadError(`${what} (the counts)`);
        counts[k] = v;
    }
    if (Object.keys(raw).length !== partition.length) throw new GovReadError(`${what} (the counts)`);
    return { rows: d.rows as Record<string, unknown>[], next, counts };
}

/** A closed row reaches only a viewer in it (030 holds it; this is the tripwire, never the gate). */
function trustClosed(r: Record<string, unknown>, what: string): void {
    if (typeof r.closed !== 'boolean' || typeof r.involved !== 'boolean') throw new GovReadError(what);
    if (r.closed && !r.involved) throw new GovReadError(`${what} (a closed hearing for someone not in it)`);
}

const refOf = (r: Record<string, unknown>, what: string): string => {
    if (!isId(r.refYear) || !isId(r.refSeq)) throw new GovReadError(what);
    return caseRef(r.refYear, r.refSeq);
};
const memberOrNull = (v: unknown, what: string): number | null => {
    if (v === null || v === undefined) return null;
    if (!isId(v)) throw new GovReadError(what);
    return v;
};
const instantOrNull = (v: unknown, what: string): string | null => {
    if (v === null || v === undefined) return null;
    if (!isPgInstant(v)) throw new GovReadError(what);
    return v;
};
const isMode = (v: unknown): v is HearingMode => typeof v === 'string' && (HEARING_MODES as readonly string[]).includes(v);

/** `gov_cases`: one page for this viewer. Strict: a failed or malformed answer throws (the subset's 500). */
export async function readCasesPage(organizationId: string, viewer: GovViewer, q: CasesQuery): Promise<GovCasesPage> {
    const args = casesArgs(organizationId, viewer, q);
    const { data, error } = await supabase.rpc('gov_case_list_page', args as never);
    if (error) throw new GovReadError('the cases', error);
    const a = landAnswer(data, q.limit, CASE_STAGES, 'the cases');
    const what = 'a case row';
    const landed = a.rows.map((r) => {
        trustClosed(r, what);
        if (!isJusticeUuid(r.id) || !isCaseKind(r.kind) || !isMode(r.mode) || !isCaseStage(r.stage)) throw new GovReadError(what);
        if (typeof r.state !== 'string' || !(JUSTICE_CASE_STATES as readonly string[]).includes(r.state)) throw new GovReadError(what);
        if (!isPgInstant(r.openedAt) || typeof r.paused !== 'boolean' || !Array.isArray(r.bench) || !r.bench.every(isId)) throw new GovReadError(what);
        return {
            id: r.id.toLowerCase(), ref: refOf(r, what), kind: r.kind, mode: r.mode, stage: r.stage, state: r.state as JusticeCaseState,
            accusedId: memberOrNull(r.accusedId, what), otherPartyId: memberOrNull(r.otherPartyId, what),
            closed: r.closed as boolean, involved: r.involved as boolean, openedAt: r.openedAt, stageSince: instantOrNull(r.stageSince, what),
            paused: r.paused, benchIds: r.bench as number[],
        };
    });
    // What a challenge or a removal is about: read back for this page's own rows only (030 already chose them).
    const [people, subjects] = await Promise.all([
        readPeople(organizationId, landed.flatMap((r) => [r.accusedId, r.otherPartyId, ...r.benchIds])),
        readSubjectsOfCases(organizationId, viewerIdOf(viewer), landed.filter((r) => SUBJECT_KINDS.has(r.kind)).map((r) => r.id)),
    ]);
    const rows: GovCaseRow[] = landed.map((r) => ({
        id: r.id, ref: r.ref, kind: r.kind, mode: r.mode, stage: r.stage, state: r.state,
        accused: r.accusedId === null ? null : toGovPerson(people.get(r.accusedId)),
        otherParty: r.otherPartyId === null ? null : toGovPerson(people.get(r.otherPartyId)),
        subject: subjects.get(r.id) ?? null,
        closed: r.closed, involved: r.involved, openedAt: r.openedAt, stageSince: r.stageSince, paused: r.paused,
        bench: r.benchIds.map((id) => toGovPerson(people.get(id))).filter((p): p is NonNullable<typeof p> => p !== null),
    }));
    return {
        govCases: rows,
        govCasesMeta: listMetaOf(rows, q.limit, (r) => r.openedAt),
        govCasesNext: a.next,
        govCasesCounts: a.counts as CaseStageCounts,
    };
}

/** `gov_judgments`: one page for this viewer. Strict. */
export async function readJudgmentsPage(organizationId: string, viewer: GovViewer, q: JudgmentsQuery): Promise<GovJudgmentsPage> {
    const args = judgmentsArgs(organizationId, viewer, q);
    const { data, error } = await supabase.rpc('gov_judgment_list_page', args as never);
    if (error) throw new GovReadError('the judgments', error);
    const a = landAnswer(data, q.limit, JUDGMENT_LIST_FINDINGS, 'the judgments');
    const what = 'a judgment row';
    const landed = a.rows.map((r) => {
        trustClosed(r, what);
        if (!isJusticeUuid(r.id) || !isJusticeUuid(r.caseId) || !isCaseKind(r.kind) || !isMode(r.mode) || !isJudgmentListFinding(r.finding)) throw new GovReadError(what);
        if (!(r.appealOutcome === null || (APPEAL_OUTCOMES as readonly unknown[]).includes(r.appealOutcome))) throw new GovReadError(what);
        if (typeof r.isAppeal !== 'boolean' || typeof r.replaced !== 'boolean' || !isPgInstant(r.enteredAt)) throw new GovReadError(what);
        return {
            id: r.id.toLowerCase(), caseId: r.caseId.toLowerCase(), ref: refOf(r, what), kind: r.kind, mode: r.mode, finding: r.finding,
            appealOutcome: r.appealOutcome as AppealOutcome | null, isAppeal: r.isAppeal, replaced: r.replaced, enteredAt: r.enteredAt,
            accusedId: memberOrNull(r.accusedId, what), otherPartyId: memberOrNull(r.otherPartyId, what),
        };
    });
    const people = await readPeople(organizationId, landed.flatMap((r) => [r.accusedId, r.otherPartyId]));
    const rows: GovJudgmentRow[] = landed.map(({ accusedId, otherPartyId, ...r }) => ({
        ...r,
        accused: accusedId === null ? null : toGovPerson(people.get(accusedId)),
        otherParty: otherPartyId === null ? null : toGovPerson(people.get(otherPartyId)),
    }));
    return {
        govJudgments: rows,
        govJudgmentsMeta: listMetaOf(rows, q.limit, (r) => r.enteredAt),
        govJudgmentsNext: a.next,
        govJudgmentsCounts: a.counts as JudgmentFindingCounts,
    };
}

/**
 * How many cases being heard this viewer may read. Strict: throws on a failed read. gov_overview's floor figure and the
 * setup page read it.
 */
export async function countReadableHearings(organizationId: string, viewer: GovViewer): Promise<number> {
    const args = casesArgs(organizationId, viewer, { limit: 25, after: null, q: null, stage: 'hearing', kind: null });
    const { data, error } = await supabase.rpc('gov_case_list_page', { ...args, p_limit: 1 } as never);
    if (error) throw new GovReadError('the open cases', error);
    return landAnswer(data, 1, CASE_STAGES, 'the open cases').counts.hearing;
}
