// `gov_my_cases`, the viewer's own cases, whatever they hold. `gov_cases` is gov:view's, so a member of a case with no
// gov:view could only follow a bell row back to it, and answering it resolves that row. This read keeps the way back, on
// their own record.
//
// WHO IS IN IT: caseMembers' one list (././justice/caseRow.ts), the logic tree below saying the same columns and the live
// bench, so nothing is listed that the open would refuse. Being in a case is the whole test here: gov:view adds nothing, so a
// holder's read never lists a hearing they merely may read, and never a closed one they are not in. A row that is not the
// viewer's own is not trusted: the read throws, it never quietly drops it, and that is what lets the page carry a ListMeta.
//
// THE NEED ENDURES while the case is open at any stage, and once its judgment is entered (concluded or lapsed) so they can
// read it again. A case that ended with no judgment (withdrawn, or the member left) stays only for someone it had reached:
// told at the opening or when asked, or, for the two told only when their turn opens (a challenge's respondent, a member
// called), once the hearing got to that turn. A BENCH SEAT lists a case only while it is live (BENCH_LISTS_WHILE): what this
// read LISTS is narrower than what the open admits, so a judge's concluded case is off the list and still opens.
//
// WHAT IT ANSWERS: reduced from what `gov_case?id=` shows this viewer, by the same readers (the subject, the turn), and the
// viewer's own part. No person and no allegation. STRICT: org-scoped, a failed read throws (the subset's 500), never safeFetch.
import { supabase } from '../../../common.js';
import { beforeTree } from '../../../intel/reads/common.js';
import { listMetaOf } from '../../../../listMeta.js';
import { caseRef, JUSTICE_CASE_STATES, type JusticeCaseState } from '../../../../justice.js';
import {
    MY_CASES_PAGE, caseStageOf, decodeJusticeCursor, encodeJusticeCursor, isPgInstant, type GovMyCaseRow, type GovMyCasesPage,
} from '../../../../justiceReads.js';
import { CASE_COLS, caseMemberTerm, caseMemberTerms, caseMembers, casePartOf, holdsTurn, type CaseMemberColumn, type CaseRead, type CaseRow } from '../../justice/caseRow.js';
import { GovReadError, rowsOf, type GovViewer } from '../common.js';
import { viewerOnClientRole } from './client.js';
import { readCaseSubjects, type SubjectSource } from './subject.js';
import { benchCaseIds } from './viewer.js';

/** What the row shows and what its turn is decided on. */
const MY_CASE_COLS = `${CASE_COLS}, ref_year, ref_seq, opened_at, holder_id`;

type MyCaseRow = CaseRow & SubjectSource & { ref_year: number; ref_seq: number; opened_at: string };

/** Open, or with an entered judgment. */
const STATES_THAT_LAST: readonly JusticeCaseState[] = ['hearing', 'decided', 'concluded', 'lapsed'];

/** Past these a judge's work on the case is done, so their seat stops listing it: it would pile up beside the cases against them. */
const BENCH_LISTS_WHILE: readonly JusticeCaseState[] = ['hearing', 'decided'];

/**
 * The turn from which a case that ended unjudged had reached each member. 1 is the opening. A respondent and a member
 * called hear nothing until their turn (`noticeTurn`), the same turn in every plan (tests/justiceYourCases.test.ts walks
 * them).
 */
export const REACHED_AT_TURN: Readonly<Record<CaseMemberColumn, number>> = Object.freeze({
    accused_id: 1, other_party_id: 1, referred_by_id: 1, putter_id: 1, advocate_id: 1, respondent_id: 2, called_id: 3,
});

const memberTree = (viewerId: number, seats: readonly string[]): string => {
    const seated = seats.length > 0 ? [`and(id.in.(${seats.join(',')}),state.in.(${BENCH_LISTS_WHILE.join(',')}))`] : [];
    return `or(${[...caseMemberTerms(viewerId), ...seated].join(',')})`;
};

const lastsTree = (viewerId: number): string => {
    const reached = (Object.entries(REACHED_AT_TURN) as Array<[CaseMemberColumn, number]>).map(([col, turn]) => `and(${caseMemberTerm(col, viewerId)},turn.gte.${turn})`);
    return `or(state.in.(${STATES_THAT_LAST.join(',')}),${reached.join(',')})`;
};

const nothing = (): GovMyCasesPage => ({ govMyCases: [], govMyCasesMeta: listMetaOf<GovMyCaseRow>([], MY_CASES_PAGE), govMyCasesNext: null });

/** `gov_my_cases`: one page of the viewer's own cases, newest opened first. */
export async function readMyCases(organizationId: string, viewer: GovViewer, q: { after: string | null }): Promise<GovMyCasesPage> {
    if (!organizationId) throw new Error('readMyCases: organizationId is required');
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('readMyCases: the viewer is required');
    const cursor = decodeJusticeCursor(q.after);
    if (cursor === 'bad') throw new Error('readMyCases: not a cursor of ours');
    // The Client belt (./client.ts), as the case's own read has it: a departed member, a Client and anyone not of the org.
    if (await viewerOnClientRole(organizationId, viewer)) return nothing();

    const viewerId = viewer.id;
    const seats = await benchCaseIds(organizationId, viewerId);
    const trees = [memberTree(viewerId, seats), lastsTree(viewerId), ...(cursor ? [beforeTree('opened_at', cursor)] : [])];
    const rows = rowsOf<MyCaseRow>(await supabase.from('government_cases')
        .select(MY_CASE_COLS)
        .eq('organization_id', organizationId)
        .or(`and(${trees.join(',')})`)
        .order('opened_at', { ascending: false }).order('id', { ascending: false })
        .limit(MY_CASES_PAGE + 1), 'your cases');

    const page = rows.slice(0, MY_CASES_PAGE);
    const read = page.map((row): CaseRead => ({ row, bench: seats.includes(row.id) ? [viewerId] : [] }));
    if (read.some((c) => !caseMembers(c).has(viewerId))) throw new GovReadError('your cases (a case you are not in)');
    const subjects = await readCaseSubjects(organizationId, viewerId, page);
    const govMyCases = page.map((r, i): GovMyCaseRow => {
        const part = casePartOf(read[i], viewerId);
        if (part === null || !isPgInstant(r.opened_at) || !(JUSTICE_CASE_STATES as readonly string[]).includes(r.state)) throw new GovReadError('a case of yours');
        return {
            id: r.id,
            ref: caseRef(r.ref_year, r.ref_seq),
            kind: r.kind,
            subject: subjects.get(r.id) ?? null,
            stage: caseStageOf(r.state),
            yourTurn: holdsTurn(read[i], viewerId),
            part,
            openedAt: r.opened_at,
        };
    });
    const last = page[page.length - 1];
    return {
        // A case where it is their turn comes first on its page; the turn is decided here, not in SQL, so the keyset (the cursor, the
        // meta's oldest) stays on the page as it was read, and a later page's turn comes first on that page.
        govMyCases: [...govMyCases.filter((r) => r.yourTurn), ...govMyCases.filter((r) => !r.yourTurn)],
        govMyCasesMeta: listMetaOf(govMyCases, MY_CASES_PAGE, (r) => r.openedAt),
        govMyCasesNext: rows.length > MY_CASES_PAGE ? encodeJusticeCursor({ at: last.opened_at, id: last.id.toLowerCase() }) : null,
    };
}
