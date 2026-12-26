// `gov_case?id=`, one case as its reader may see it. Not in the permission map: the reader decides, by the writers' own rule (././justice/caseRow.ts
// mayReadCase): anyone in the case, a challenge's respondent included, or gov:view on a hearing that is not closed. Everything else (missing, another
// org's, closed to you) is ONE 404 (null here); a Client never reaches this (refused by the system Client ROLE ID first, the same 404 bytes).
//
// THE DRAW: the record shows each draw's eligible COUNT and the drawn names only. The eligible ids are an audit record:
// the pool less them would tell the accused which judge was set aside, and in a small org that names the complainant
// People Ops withheld. They leave only in the org export and in `drawAudit`, for a gov:admin who is no party, referrer,
// putter, Advocate, member called, challenge's respondent or judge on the case.
//
// LINKS: a link is read back through its own target's gate; no kind has a gate yet, so every link is left out.
//
// STRICT: every read org-scoped; a failed read throws (the subset's 500), never a partial record.
import { supabase } from '../../../common.js';
import { actorHolds } from '../../seatAuthority.js';
import {
    caseRef, judgmentDueAt, plannedTurnAt, TURN_HOLDER_WORDS, ADVOCATE_MODE,
    type AdvocateState, type CaseEndReason, type HearingMode, type JusticeBasis, type JusticeCaseKind, type JusticeCaseState,
    type StatementRole,
} from '../../../../justice.js';
import {
    BENCH_CHECK_WORDS, caseStageOf, isJusticeUuid, type GovCaseDraw, type GovCaseDrawAudit, type GovCaseJudge, type GovCaseMay,
    type GovCaseRecord, type GovCaseStatement,
} from '../../../../justiceReads.js';
import { mayReadCase, caseMembers, firstCaseOf, holdsTurn, planOf, type CaseRead, type CaseRow } from '../../justice/caseRow.js';
import { GovReadError, oneOf, readOfficeRefs, readPeople, rowsOf, toGovPerson, toOfficeRef, type GovViewer } from '../common.js';
import { viewerOnClientRole } from './client.js';
import { readCaseSubjects } from './subject.js';

/** The record's columns. */
const RECORD_COLS = 'id, ref_year, ref_seq, kind, mode, state, basis, referred_by_id, putter_id, accused_id, other_party_id, order_id, '
    + 'election_id, hr_case_id, hearing_closed, advocate_id, advocate_state, advocate_answers, called_id, turn, turn_due_at, answer_due_at, '
    + 'paused_at, appeal_of_judgment_id, respondent_id, allegation, opened_at, lapse_due_at, ended_at, end_reason, holder_id';

interface RecordRow extends CaseRow {
    ref_year: number;
    /** The seat a removal would end (029: set only for office_removal); read for the subject alone. */
    holder_id: number | null;
    ref_seq: number;
    allegation: string;
    opened_at: string;
    lapse_due_at: string;
    ended_at: string | null;
    end_reason: CaseEndReason | null;
}

interface BenchRow { member_id: number; position_id: number; holder_id: number; seated_at: string }
interface DrawRow { draw_no: number; reason: GovCaseDraw['reason']; eligible: number[]; drawn: number[]; recused_count: number; drawn_at: string }
interface StatementRow { id: string; author_id: number; role: StatementRole; turn: number; body: string; created_at: string; edited_at: string | null }

/** A bench is three at most, a case a handful of draws; a page at these is refused rather than trusted. */
const BENCH_CAP = 50;
const DRAW_CAP = 50;
/** Statements on one case: 16 turns, a handful each (the writers' own bound). */
const STATEMENT_CAP = 1000;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const ids = (xs: readonly unknown[]): number[] => xs.filter(isId);

/** The case row, org-scoped, or null. Strict. */
async function readRecordRow(organizationId: string, caseId: string): Promise<RecordRow | null> {
    return oneOf<RecordRow>(await supabase.from('government_cases')
        .select(RECORD_COLS)
        .eq('organization_id', organizationId)
        .eq('id', caseId)
        .maybeSingle(), 'the case');
}

/** The live bench with each judge's seat. Strict; a page at the cap is refused. */
async function readLiveBench(organizationId: string, caseId: string): Promise<BenchRow[]> {
    const rows = rowsOf<BenchRow>(await supabase.from('government_case_bench')
        .select('member_id, position_id, holder_id, seated_at')
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .is('left_at', null)
        .order('member_id', { ascending: true })
        .limit(BENCH_CAP), 'the bench');
    if (rows.length >= BENCH_CAP) throw new GovReadError('the bench (too many rows)');
    return rows;
}

/** The viewer's flags: what the writers would let them try now. Advice only: every writer decides again. */
function mayOf(c: CaseRead, viewerId: number, judgmentEntered: boolean, now: number): GovCaseMay {
    const r = c.row;
    const heard = r.state === 'hearing' && r.paused_at === null;
    const plan = planOf(r);
    const at = plannedTurnAt(plan, r.turn);
    const onBench = c.bench.includes(viewerId);
    const answerTurn = plan.find((t) => t.holder === 'accused')?.turn ?? null;
    const beforeAnswer = answerTurn !== null && r.turn <= answerTurn;
    const dueAt = r.turn_due_at === null ? NaN : Date.parse(r.turn_due_at);
    return {
        speak: holdsTurn(c, viewerId),
        proceed: heard && onBench && at !== null && at.holder !== 'bench' && Number.isFinite(dueAt) && dueAt <= now,
        callMember: heard && r.accused_id === viewerId && r.called_id === null && beforeAnswer,
        nameAdvocate: heard && r.mode === ADVOCATE_MODE && beforeAnswer
            && (r.accused_id === viewerId || (onBench && r.advocate_state === 'declined')),
        answerAdvocacy: heard && r.advocate_id === viewerId && r.advocate_state === 'asked',
        setHearingClosed: heard && r.accused_id === viewerId,
        withdraw: heard && r.referred_by_id === viewerId,
        enterJudgment: heard && onBench && !judgmentEntered && judgmentDueAt(plan, r.turn),
    };
}

/**
 * The judgment an appeal is about, only for a viewer who may read its case: an appeal re-opened over a closed first hearing never
 * hands a stranger the sealed judgment's id. A failed read of the first case withholds it too.
 */
async function appealedJudgmentFor(organizationId: string, viewer: GovViewer, row: Pick<CaseRow, 'id' | 'appeal_of_judgment_id'>): Promise<string | null> {
    if (typeof row.appeal_of_judgment_id !== 'string') return null;
    const first = await firstCaseOf(organizationId, row).catch(() => null);
    return first && mayReadCase(first, viewer, viewer.id) ? first.judgmentId : null;
}

/** `gov_case?id=` for this viewer, or null: ONE 404 for missing, another org's and closed to you. */
export async function readCaseRecord(organizationId: string, viewer: GovViewer, caseId: unknown, now: Date = new Date()): Promise<GovCaseRecord | null> {
    if (!organizationId) throw new Error('readCaseRecord: organizationId is required');
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('readCaseRecord: the viewer is required');
    if (!isJusticeUuid(caseId)) return null;
    const row = await readRecordRow(organizationId, caseId.toLowerCase());
    if (!row) return null;
    const benchRows = await readLiveBench(organizationId, row.id);
    const c: CaseRead = { row, bench: [...new Set(benchRows.map((b) => b.member_id).filter(isId))].sort((a, b) => a - b) };
    if (!mayReadCase(c, viewer, viewer.id)) return null;
    // The Client belt (./client.ts): by the system Client ROLE ID, even for a member in the case.
    if (await viewerOnClientRole(organizationId, viewer)) return null;
    // In the case, a challenge's respondent among them: their own flags, and never the draw audit.
    const involved = caseMembers(c).has(viewer.id);

    const [draws, statements, holders, judgment, subjects] = await Promise.all([
        (async () => {
            const rows = rowsOf<DrawRow>(await supabase.from('government_case_draws')
                .select('draw_no, reason, eligible, drawn, recused_count, drawn_at')
                .eq('organization_id', organizationId).eq('case_id', row.id)
                .order('draw_no', { ascending: true }).limit(DRAW_CAP), 'the draws');
            if (rows.length >= DRAW_CAP) throw new GovReadError('the draws (too many rows)');
            return rows;
        })(),
        (async () => {
            const rows = rowsOf<StatementRow>(await supabase.from('government_case_statements')
                .select('id, author_id, role, turn, body, created_at, edited_at')
                .eq('organization_id', organizationId).eq('case_id', row.id)
                .order('turn', { ascending: true }).order('created_at', { ascending: true }).limit(STATEMENT_CAP), 'the statements');
            if (rows.length >= STATEMENT_CAP) throw new GovReadError('the statements (too many rows)');
            return rows;
        })(),
        benchRows.length === 0 ? Promise.resolve([] as Array<{ id: number; term_ends_at: string | null }>)
            : (async () => rowsOf<{ id: number; term_ends_at: string | null }>(await supabase.from('government_position_holders')
                .select('id, term_ends_at')
                .eq('organization_id', organizationId).in('id', benchRows.map((b) => b.holder_id))
                .order('id', { ascending: true }).limit(benchRows.length), "the judges' seats"))(),
        (async () => oneOf<{ id: string }>(await supabase.from('government_judgments')
            .select('id')
            .eq('organization_id', organizationId).eq('case_id', row.id).eq('state', 'entered')
            .maybeSingle(), 'the judgment'))(),
        // What a challenge or a removal is about, read only now that the reader has let this viewer in (./subject.ts).
        readCaseSubjects(organizationId, viewer.id, [row]),
    ]);

    // The eligible names leave only for a gov:admin outside the case, its respondent counted in it.
    const audit = actorHolds(viewer, 'gov:admin') && !involved;
    const people = await readPeople(organizationId, [
        row.accused_id, row.other_party_id, row.referred_by_id, row.putter_id, row.advocate_id, row.called_id,
        ...c.bench, ...draws.flatMap((d) => ids(d.drawn)), ...(audit ? draws.flatMap((d) => ids(d.eligible)) : []),
        ...statements.map((s) => s.author_id),
    ]);
    const offices = await readOfficeRefs(organizationId, benchRows.map((b) => b.position_id));
    const person = (id: number | null) => (id === null ? null : toGovPerson(people.get(id)));
    const termOf = new Map(holders.map((h) => [h.id, h.term_ends_at ?? null]));

    const bench: GovCaseJudge[] = benchRows.map((b) => ({
        person: person(b.member_id), office: toOfficeRef(offices.get(b.position_id)), termEndsAt: termOf.get(b.holder_id) ?? null, seatedAt: b.seated_at,
    }));
    const drawList: GovCaseDraw[] = draws.map((d) => ({
        drawNo: d.draw_no, reason: d.reason, eligibleCount: ids(d.eligible).length,
        drawn: ids(d.drawn).map((id) => person(id)).filter((p): p is NonNullable<typeof p> => p !== null),
        drawnAt: d.drawn_at,
    }));
    const statementList: GovCaseStatement[] = statements.map((s) => ({
        id: s.id, role: s.role, turn: s.turn, author: person(s.author_id), body: s.body, createdAt: s.created_at, editedAt: s.edited_at ?? null,
    }));
    const plan = planOf(row);
    const at = plannedTurnAt(plan, row.turn);
    const record: GovCaseRecord = {
        case: {
            id: row.id,
            ref: caseRef(row.ref_year, row.ref_seq),
            kind: row.kind as JusticeCaseKind,
            mode: row.mode as HearingMode,
            state: row.state as JusticeCaseState,
            stage: caseStageOf(row.state),
            basis: row.basis as JusticeBasis,
            allegation: row.allegation,
            links: [],
            accused: person(row.accused_id),
            otherParty: person(row.other_party_id),
            subject: subjects.get(row.id) ?? null,
            referredBy: person(row.referred_by_id),
            putter: person(row.putter_id),
            advocate: row.advocate_id === null || row.advocate_state === null ? null
                : { person: person(row.advocate_id), state: row.advocate_state as AdvocateState, answersForMember: row.advocate_answers === true },
            called: person(row.called_id),
            closed: row.hearing_closed,
            openedAt: row.opened_at,
            lapseDueAt: row.lapse_due_at,
            paused: row.paused_at !== null,
            endedAt: row.ended_at ?? null,
            endReason: row.end_reason ?? null,
            appealOfJudgmentId: await appealedJudgmentFor(organizationId, viewer, row),
        },
        bench,
        benchChecks: BENCH_CHECK_WORDS,
        draws: drawList,
        statements: statementList,
        plan: plan.map((t) => ({ turn: t.turn, holder: t.holder })),
        turn: row.state === 'hearing'
            ? { at: row.turn, dueAt: row.turn_due_at ?? null, awaiting: TURN_HOLDER_WORDS[at?.holder ?? 'judgment'] }
            : null,
        judgmentId: judgment?.id ?? null,
        involved,
        may: mayOf(c, viewer.id, judgment !== null, now.getTime()),
    };
    if (audit) {
        record.drawAudit = draws.map((d): GovCaseDrawAudit => ({
            drawNo: d.draw_no,
            eligible: ids(d.eligible).map((id) => person(id)).filter((p): p is NonNullable<typeof p> => p !== null),
            recusedCount: Number.isSafeInteger(d.recused_count) ? d.recused_count : 0,
        }));
    }
    return record;
}
