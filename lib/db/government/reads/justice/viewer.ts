// Justice as it reaches one viewer elsewhere in Government: the `government` bundle's governmentJustice, the citizen
// strip's Needs me lines (your answer, your turn, sign or dissent, judgment due), and the Overview's attention rows for
// whoever holds the act (judgment due; an owed unseat, revoke or void). Every read org-scoped and strict: a failure
// throws to the caller's block (unavailable) or answers null, never false or [] for "could not tell".
//
// Only cases the viewer is IN are read for their own lines (the seven columns or a live bench seat), so a closed hearing is
// never touched for anyone outside it; a desk row names its judgment only to a viewer who may read that case.
import { supabase } from '../../../common.js';
import { actorHolds } from '../../seatAuthority.js';
import { caseRef, judgmentDueAt, plannedTurnAt, ADVOCATE_MODE, type JusticeMode } from '../../../../justice.js';
import { standsInCount } from '../../../../governmentReadTime.js';
import type { GovernmentJustice, GovJusticeDeskRow, GovJusticeOwed } from '../../../../justiceReads.js';
import { readJusticeSetting } from '../../justice/mode.js';
import { CASE_COLS, caseMemberTerms, mayReadCase, planOf, respondentOf, type CaseRead, type CaseRow } from '../../justice/caseRow.js';
import { GovReadError, rowsOf, type GovViewer } from '../common.js';
import { startRead } from '../../../../startRead.js';

type Row = CaseRow & { ref_year: number; ref_seq: number };

/** A member is in a handful of cases; a page at this is refused rather than trusted. */
const MINE_CAP = 200;
const DESK_CAP = 100;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const viewerIdOf = (viewer: GovViewer): number => {
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('justice viewer: the viewer is required');
    return viewer.id;
};

/** The ids of the cases the viewer sits on now (a live bench row). Strict. */
export async function benchCaseIds(organizationId: string, viewerId: number): Promise<string[]> {
    const rows = rowsOf<{ case_id: string }>(await supabase.from('government_case_bench')
        .select('case_id').eq('organization_id', organizationId).eq('member_id', viewerId).is('left_at', null)
        .order('case_id', { ascending: true }).limit(MINE_CAP), 'the benches you sit on');
    if (rows.length >= MINE_CAP) throw new GovReadError('the benches you sit on (too many rows)');
    return [...new Set(rows.map((r) => r.case_id))];
}

const CASE_READ_COLS = `${CASE_COLS}, ref_year, ref_seq`;

/**
 * The cases in these states the viewer is in. Strict. Each case's `bench` is the viewer alone where they sit on it now, else
 * empty: every reader of it asks only whether the viewer sits (`bench.includes(viewerId)`), which benchCaseIds already says, so
 * no second bench read, as readJusticeDeskRows builds its own. The bench is read beside the named read (sent and unused when
 * the named read fails), and the named read's failure is still the one thrown.
 */
async function casesIn(organizationId: string, viewerId: number, states: readonly string[]): Promise<CaseRead[]> {
    const seatsRead = startRead(() => benchCaseIds(organizationId, viewerId));
    const named = rowsOf<Row>(await supabase.from('government_cases').select(CASE_READ_COLS)
        .eq('organization_id', organizationId).in('state', [...states])
        .or(caseMemberTerms(viewerId).join(','))
        .order('id', { ascending: true }).limit(MINE_CAP), 'your cases');
    if (named.length >= MINE_CAP) throw new GovReadError('your cases (too many rows)');
    const seats = await seatsRead;
    const sat = seats.length === 0 ? [] : rowsOf<Row>(await supabase.from('government_cases').select(CASE_READ_COLS)
        .eq('organization_id', organizationId).in('state', [...states]).in('id', seats)
        .order('id', { ascending: true }).limit(seats.length), 'the cases you judge');
    const byId = new Map<string, Row>();
    for (const r of [...named, ...sat]) byId.set(r.id, r);
    return [...byId.keys()].map((id) => ({ row: byId.get(id) as Row, bench: seats.includes(id) ? [viewerId] : [] }));
}

/**
 * The `government` bundle's Justice keys for this viewer. Each null when it could not be read, never false. mayRefer is a
 * hearing mode being on: the party basis lets any member bring a dispute, and the referral decides the rest.
 */
export async function readGovernmentJustice(organizationId: string, viewer: GovViewer): Promise<GovernmentJustice> {
    if (!organizationId) throw new Error('readGovernmentJustice: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const [mode, involved] = await Promise.all([
        readJusticeSetting(organizationId).then((s) => s.mode as JusticeMode, () => null),
        isInCase(organizationId, viewerId, ['hearing', 'decided']).catch(() => null),
    ]);
    return { involvedOpen: involved, mayRefer: mode === null ? null : mode !== 'off' };
}

/**
 * Whether the viewer is in any case in these states: casesIn's rule, asked only for existence, so each read asks for one id. A
 * case that names them answers it (however many do: no cap to refuse at), and the cases they sit on are read only when none
 * does (so a bench read that fails does not matter then). The bench is read beside the named read. Strict: a read the answer
 * needs that fails throws.
 */
async function isInCase(organizationId: string, viewerId: number, states: readonly string[]): Promise<boolean> {
    const seatsRead = startRead(() => benchCaseIds(organizationId, viewerId));
    const named = rowsOf<{ id: string }>(await supabase.from('government_cases').select('id')
        .eq('organization_id', organizationId).in('state', [...states]).or(caseMemberTerms(viewerId).join(','))
        .order('id', { ascending: true }).limit(1), 'your cases');
    if (named.length > 0) return true;
    const seats = await seatsRead;
    if (seats.length === 0) return false;
    return rowsOf<{ id: string }>(await supabase.from('government_cases').select('id')
        .eq('organization_id', organizationId).in('state', [...states]).in('id', seats)
        .order('id', { ascending: true }).limit(1), 'the cases you judge').length > 0;
}

/**
 * What the cases being heard wait on from this viewer: their answer, their turn, a sign or dissent on the panel's draft,
 * or the judgment from the bench. A paused case waits on nobody. Strict (the caller's block is unavailable on a throw).
 */
export async function readJusticeOwed(organizationId: string, viewer: GovViewer): Promise<GovJusticeOwed[]> {
    if (!organizationId) throw new Error('readJusticeOwed: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const cases = (await casesIn(organizationId, viewerId, ['hearing'])).filter((c) => c.row.paused_at === null);
    const benchCases = cases.filter((c) => c.bench.includes(viewerId) && judgmentDueAt(planOf(c.row), c.row.turn));
    // A Tribunal's panel draft: sign or dissent while the viewer has done neither on its version.
    const drafts = benchCases.length === 0 ? [] : rowsOf<{ id: string; case_id: string; version: number }>(await supabase.from('government_judgments')
        .select('id, case_id, version').eq('organization_id', organizationId).eq('state', 'draft').in('case_id', benchCases.map((c) => c.row.id))
        .order('case_id', { ascending: true }).limit(benchCases.length), 'the draft judgments');
    const signed = drafts.length === 0 ? [] : rowsOf<{ judgment_id: string; version: number }>(await supabase.from('government_judgment_signatures')
        .select('judgment_id, version').eq('organization_id', organizationId).eq('member_id', viewerId).in('judgment_id', drafts.map((d) => d.id))
        .order('judgment_id', { ascending: true }).limit(MINE_CAP), 'your signatures');
    const out: GovJusticeOwed[] = [];
    for (const c of cases) {
        const r = c.row as Row;
        const ref = caseRef(r.ref_year, r.ref_seq);
        const plan = planOf(r);
        const at = plannedTurnAt(plan, r.turn);
        if (c.bench.includes(viewerId) && judgmentDueAt(plan, r.turn)) {
            const draft = drafts.find((d) => d.case_id === r.id);
            if (r.mode === 'tribunal' && draft) {
                if (!signed.some((s) => s.judgment_id === draft.id && s.version === draft.version)) out.push({ kind: 'sign', caseId: r.id, ref, dueAt: null });
            } else {
                out.push({ kind: 'judgment', caseId: r.id, ref, dueAt: null });
            }
            continue;
        }
        if (!at || at.holder === 'bench') continue;
        const answers = at.holder === 'accused' && (r.accused_id === viewerId
            || (r.mode === ADVOCATE_MODE && r.advocate_id === viewerId && r.advocate_state === 'accepted' && r.advocate_answers));
        if (answers) { out.push({ kind: 'answer', caseId: r.id, ref, dueAt: r.answer_due_at ?? r.turn_due_at ?? null }); continue; }
        const holds = (at.holder === 'putter' && r.putter_id === viewerId) || (at.holder === 'called' && r.called_id === viewerId)
            || (at.holder === 'respondent' && respondentOf(r) === viewerId);
        if (holds) out.push({ kind: 'turn', caseId: r.id, ref, dueAt: r.turn_due_at ?? null });
    }
    return out;
}

/**
 * The owed desk rows of a judgment this viewer holds the act for (an unseat or a revoke: gov:admin; a void: an electoral
 * officer not standing in that election). Each names its judgment only to a viewer who may read its case. Strict.
 */
export async function readJusticeDeskRows(organizationId: string, viewer: GovViewer): Promise<GovJusticeDeskRow[]> {
    if (!organizationId) throw new Error('readJusticeDeskRows: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const kinds: GovJusticeDeskRow['kind'][] = [];
    if (actorHolds(viewer, 'gov:admin')) kinds.push('seat_removal', 'order_revoke');
    if (actorHolds(viewer, 'gov:electoral_officer')) kinds.push('election_void');
    if (kinds.length === 0) return [];
    const rows = rowsOf<{ id: string; kind: GovJusticeDeskRow['kind']; mode: string; election_id: number | null; judgment_id: string | null; created_at: string }>(
        await supabase.from('sanction_actions')
            .select('id, kind, mode, election_id, judgment_id, created_at')
            .eq('organization_id', organizationId).eq('source', 'judgment').eq('state', 'owed').in('kind', kinds)
            .order('created_at', { ascending: true }).limit(DESK_CAP), 'the court\'s owed acts');
    if (rows.length >= DESK_CAP) throw new GovReadError("the court's owed acts (too many rows)");
    // A void is never asked of an officer who stands in that election.
    const elections = [...new Set(rows.filter((r) => r.kind === 'election_void' && isId(r.election_id)).map((r) => r.election_id as number))];
    // Standing as the count reads it (standsInCount: a withdrawal at or after the polls closed still stands), as the void's
    // notice audience reads it (../../notices.ts).
    const [candidacies, polls] = elections.length === 0 ? [[], []] : await Promise.all([
        (async () => rowsOf<{ election_id: number; withdrawn_at: string | null }>(await supabase.from('government_election_candidates')
            .select('election_id, withdrawn_at').eq('organization_id', organizationId).eq('user_id', viewerId).in('election_id', elections)
            .order('election_id', { ascending: true }).limit(MINE_CAP), 'the elections you stand in'))(),
        (async () => rowsOf<{ id: number; polls_closed_at: string | null }>(await supabase.from('government_elections')
            .select('id, polls_closed_at').eq('organization_id', organizationId).in('id', elections)
            .order('id', { ascending: true }).limit(elections.length), 'the elections'))(),
    ]);
    const closedAt = new Map(polls.map((p) => [p.id, p.polls_closed_at ?? null]));
    const stands = new Set(candidacies.filter((c) => standsInCount(c.withdrawn_at, closedAt.get(c.election_id) ?? null)).map((c) => c.election_id));
    const mine = rows.filter((r) => (r.kind !== 'seat_removal' || r.mode === 'owes') && !(r.kind === 'election_void' && stands.has(r.election_id as number)));
    // Each judgment named only where its case is readable to this viewer.
    const judgmentIds = [...new Set(mine.map((r) => r.judgment_id).filter((j): j is string => typeof j === 'string'))];
    const judgments = judgmentIds.length === 0 ? [] : rowsOf<{ id: string; case_id: string }>(await supabase.from('government_judgments')
        .select('id, case_id').eq('organization_id', organizationId).in('id', judgmentIds).order('id', { ascending: true }).limit(judgmentIds.length), 'the judgments');
    const caseIds = [...new Set(judgments.map((j) => j.case_id))];
    const caseRows = caseIds.length === 0 ? [] : rowsOf<Row>(await supabase.from('government_cases').select(CASE_READ_COLS)
        .eq('organization_id', organizationId).in('id', caseIds).order('id', { ascending: true }).limit(caseIds.length), 'the cases');
    const seats = caseRows.some((c) => c.hearing_closed) ? await benchCaseIds(organizationId, viewerId) : [];
    const readable = new Map<string, string>();
    for (const c of caseRows) {
        const read: CaseRead = { row: c, bench: seats.includes(c.id) ? [viewerId] : [] };
        if (mayReadCase(read, viewer, viewerId)) readable.set(c.id, caseRef(c.ref_year, c.ref_seq));
    }
    return mine.map((r) => {
        const j = judgments.find((x) => x.id === r.judgment_id);
        const ref = j ? readable.get(j.case_id) : undefined;
        return { sanctionId: r.id, kind: r.kind, since: r.created_at, judgment: j && ref ? { id: j.id, ref } : null };
    });
}
