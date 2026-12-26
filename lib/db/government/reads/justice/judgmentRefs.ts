// A judgment's reference ("2026-04") for a screen outside Government that names it (Admin › People › Bans: "Removal
// recommended by judgment 2026-04"). Named only where the viewer may read its case by the court's own rule
// (././justice/caseRow.ts mayReadCase: in it, or gov:view on a hearing not closed), so a closed hearing is never named to
// anyone outside it. Only entered judgments are named. Ids never leave: the map is keyed by the judgment id the caller
// already holds on the server. STRICT: every read org-scoped; a failure throws. Government switched off (or its switch
// unread) names nothing, before any read: the module's reads are off everywhere (featureGateParity's rule).
import { supabase, isGovernmentEnabled } from '../../../common.js';
import { caseRef } from '../../../../justice.js';
import { CASE_COLS, mayReadCase, type CaseRead, type CaseRow } from '../../justice/caseRow.js';
import { GovReadError, rowsOf, type GovViewer } from '../common.js';

type Row = CaseRow & { ref_year: number; ref_seq: number };

/** At most this many judgments are named in one call; past it the call is refused rather than cut. */
export const JUDGMENT_REFS_CAP = 200;

export async function readableJudgmentRefs(organizationId: string, viewer: GovViewer, judgmentIds: readonly string[]): Promise<Map<string, string>> {
    if (!organizationId) throw new Error('readableJudgmentRefs: organizationId is required');
    const out = new Map<string, string>();
    const ids = [...new Set(judgmentIds.filter((j) => typeof j === 'string' && j !== ''))];
    if (ids.length === 0) return out;
    if ((await isGovernmentEnabled(organizationId)) !== true) return out;
    if (ids.length > JUDGMENT_REFS_CAP) throw new GovReadError('the judgments (too many)');
    const judgments = rowsOf<{ id: string; case_id: string; state: string }>(await supabase.from('government_judgments')
        .select('id, case_id, state').eq('organization_id', organizationId).in('id', ids)
        .order('id', { ascending: true }).limit(ids.length), 'the judgments');
    const entered = judgments.filter((j) => j.state === 'entered');
    const caseIds = [...new Set(entered.map((j) => j.case_id))];
    if (caseIds.length === 0) return out;
    const cases = rowsOf<Row>(await supabase.from('government_cases').select(`${CASE_COLS}, ref_year, ref_seq`)
        .eq('organization_id', organizationId).in('id', caseIds).order('id', { ascending: true }).limit(caseIds.length), 'the cases');
    // A closed hearing reaches its live bench: whether the viewer sits on any of these.
    const closed = cases.filter((c) => c.hearing_closed).map((c) => c.id);
    const benchRows = closed.length === 0 ? [] : rowsOf<{ case_id: string }>(await supabase.from('government_case_bench')
        .select('case_id').eq('organization_id', organizationId).eq('member_id', viewer.id).is('left_at', null)
        .in('case_id', closed).order('case_id', { ascending: true }).limit(closed.length), 'the benches');
    const sits = new Set(benchRows.map((b) => b.case_id));
    const byId = new Map(cases.map((c) => [c.id, c]));
    for (const j of entered) {
        const c = byId.get(j.case_id);
        if (!c) continue;
        const read: CaseRead = { row: c, bench: sits.has(c.id) ? [viewer.id] : [] };
        if (mayReadCase(read, viewer, viewer.id)) out.set(j.id, caseRef(c.ref_year, c.ref_seq));
    }
    return out;
}
