// The personnel record's conduct links. Each conduct entry the court wrote names its judgment ("By judgment 2026-04"); each entry a member disputed
// names that case ("Disputed"), and once that Dispute's judgment kept the entry (Proven, or Proven with no sanction), that judgment. A link is given
// only where the viewer may read its case by the court's own rule (././justice/caseRow.ts mayReadCase: in it, a challenge's respondent included, or
// gov:view on a hearing not closed), so a closed hearing is never named to anyone outside it; the entry itself is the record's, unchanged. On the
// member's own record, each entry they may still Dispute (a People Ops finding that still stands, upheld, decided within DISPUTE_DAYS: the referral's
// own subject test) carries when that closes, so the record asks the court about those entries alone. STRICT: every read org-scoped; a failure throws
// (the record says its links could not be read).
import { supabase } from '../../../common.js';
import { isCaseId } from '../../../caseAccess.js';
import { caseRef, DISPUTE_DAYS } from '../../../../justice.js';
import { UPHELD_OUTCOMES } from '../../../../peopleOpsContract.js';
import { CASE_COLS, mayReadCase, type CaseRead, type CaseRow } from '../../justice/caseRow.js';
import { GovReadError, rowsOf, type GovViewer } from '../common.js';

export interface ConductLinks {
    judgment: Map<number, { id: string; ref: string }>;
    /** `state` is the dispute's case state: the record says "Disputed" while it is heard. */
    disputed: Map<number, { caseId: string; ref: string; state: string }>;
    /** The entered judgment of the Dispute `disputed` names, where it kept the entry (Proven, or Proven with no sanction). */
    upheld: Map<number, { id: string; ref: string }>;
    /** The member's own record only: when each entry they may still Dispute stops being disputable (ISO). */
    disputeClosesAt: Map<number, string>;
}

type Row = CaseRow & { ref_year: number; ref_seq: number; conduct_record_id: number | null };
type Entry = { id: number; judgment_id: string | null; case_id: string | null; withdrawn_at: string | null };
type Finding = { id: string; subject_user_id: number | null; outcome: string | null; decided_at: string | null };
type Kept = { id: string; case_id: string; finding: string; replaced_by_judgment_id: string | null };

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** A record shows a member's conduct entries; past this many the read is refused rather than cut. */
const ENTRY_CAP = 500;
const DAY_MS = 86_400_000;
/** A Dispute's findings that keep the entry (lib/justice.ts JUDGMENT_FINDINGS; Not proven withdraws it). */
const KEEPS_ENTRY: readonly string[] = ['proven', 'proven_no_sanction'];

export async function readConductLinks(
    organizationId: string, subjectId: number, conductIds: readonly number[], viewer: GovViewer, nowMs: number = Date.now(),
): Promise<ConductLinks> {
    if (!organizationId) throw new Error('readConductLinks: organizationId is required');
    const out: ConductLinks = { judgment: new Map(), disputed: new Map(), upheld: new Map(), disputeClosesAt: new Map() };
    const ids = [...new Set(conductIds.filter(isId))];
    if (ids.length === 0) return out;
    if (ids.length >= ENTRY_CAP) throw new GovReadError('the conduct links (too many entries)');
    // Read in dependency order, each step's reads together: the entries; then their judgments, the Disputes of them and (the
    // member's own record) the People Ops findings behind them; then the judged cases and the judgments of every Dispute past
    // its hearing; then whether the viewer sits on any of those cases. Nothing is used before the viewer may read its case.
    // The subject's own entries only (an id of another member's entry names nothing here).
    const entries = rowsOf<Entry>(await supabase.from('conduct_records')
        .select('id, judgment_id, case_id, withdrawn_at').eq('organization_id', organizationId).eq('user_id', subjectId).in('id', ids)
        .order('id', { ascending: true }).limit(ids.length), 'the conduct entries');
    const judgmentIds = [...new Set(entries.map((e) => e.judgment_id).filter((j): j is string => typeof j === 'string'))];
    const cols = `${CASE_COLS}, ref_year, ref_seq, conduct_record_id`;
    // The member's own record: which entries they may still Dispute, by the referral's subject test (refer.ts
    // resolveSubject: a People Ops finding about them that still stands, upheld, decided inside the window).
    const candidates = viewer.id === subjectId ? entries.filter((e) => e.judgment_id === null && e.withdrawn_at === null && isCaseId(e.case_id)) : [];
    const hrIds = [...new Set(candidates.map((e) => e.case_id as string))];
    const [judgmentsRes, disputesRes, findingsRes] = await Promise.all([
        judgmentIds.length === 0 ? null : supabase.from('government_judgments')
            .select('id, case_id, state').eq('organization_id', organizationId).in('id', judgmentIds)
            .order('id', { ascending: true }).limit(judgmentIds.length),
        entries.length === 0 ? null : supabase.from('government_cases').select(cols)
            .eq('organization_id', organizationId).eq('basis', 'subject').in('conduct_record_id', entries.map((e) => e.id))
            .order('opened_at', { ascending: false }).limit(ENTRY_CAP),
        hrIds.length === 0 ? null : supabase.from('hr_applications')
            .select('id, subject_user_id, outcome, decided_at').eq('organization_id', organizationId).eq('subject_user_id', subjectId).in('id', hrIds)
            .order('id', { ascending: true }).limit(hrIds.length),
    ]);
    const judgments = judgmentsRes === null ? [] : rowsOf<{ id: string; case_id: string; state: string }>(judgmentsRes, 'the judgments');
    const disputes = disputesRes === null ? [] : rowsOf<Row>(disputesRes, 'the disputes');
    const findings = findingsRes === null ? [] : rowsOf<Finding>(findingsRes, 'the findings');
    const caseIds = [...new Set(judgments.map((j) => j.case_id))];
    // The judgments of every Dispute past its hearing (a hearing has none entered; a withdrawn one never will), read beside the
    // judged cases. Only those of a Dispute the viewer may read are ever used, and only then is the read judged (below, after
    // the bench): one that failed fails the links exactly where it always did.
    const heardIds = (ds: readonly { state: string; id: string }[]) => [...new Set(ds.filter((d) => d.state !== 'hearing' && d.state !== 'withdrawn').map((d) => d.id))];
    const keptOf = (caseIdList: string[], counted: boolean) => supabase.from('government_judgments')
        .select('id, case_id, finding, replaced_by_judgment_id', counted ? { count: 'exact' } : undefined).eq('organization_id', organizationId).eq('state', 'entered').in('case_id', caseIdList)
        .order('id', { ascending: true }).limit(ENTRY_CAP);
    const everyHeard = heardIds(disputes);
    const [judgedRes, keptRes] = await Promise.all([
        caseIds.length === 0 ? null : supabase.from('government_cases').select(cols)
            .eq('organization_id', organizationId).in('id', caseIds).order('id', { ascending: true }).limit(caseIds.length),
        everyHeard.length === 0 ? null : keptOf(everyHeard, true),
    ]);
    const judged = judgedRes === null ? [] : rowsOf<Row>(judgedRes, 'the cases');
    const all = [...judged, ...disputes];
    // Whether the viewer sits on any of them (a closed hearing reaches its live bench).
    const benchRows = all.length === 0 ? [] : rowsOf<{ case_id: string }>(await supabase.from('government_case_bench')
        .select('case_id').eq('organization_id', organizationId).eq('member_id', viewer.id).is('left_at', null)
        .in('case_id', [...new Set(all.map((c) => c.id))]).order('case_id', { ascending: true }).limit(ENTRY_CAP), 'the benches');
    const sits = new Set(benchRows.map((b) => b.case_id));
    const readable = (c: Row) => mayReadCase({ row: c, bench: sits.has(c.id) ? [viewer.id] : [] } as CaseRead, viewer, viewer.id);
    const caseById = new Map(judged.map((c) => [c.id, c]));
    for (const e of entries) {
        const j = judgments.find((x) => x.id === e.judgment_id && x.state === 'entered');
        const c = j ? caseById.get(j.case_id) : undefined;
        if (j && c && readable(c)) out.judgment.set(e.id, { id: j.id, ref: caseRef(c.ref_year, c.ref_seq) });
    }
    // The newest dispute of each entry THIS viewer may read (a withdrawn one may be followed by another). One they may not
    // read is passed over, never counted as the newest: a closed later dispute must not take the link from an older one,
    // or the missing link would tell them it exists.
    for (const d of disputes) {
        if (!isId(d.conduct_record_id) || out.disputed.has(d.conduct_record_id) || !readable(d)) continue;
        out.disputed.set(d.conduct_record_id, { caseId: d.id, ref: caseRef(d.ref_year, d.ref_seq), state: d.state });
    }
    // The judgment of each named Dispute that is past its hearing, where it kept the entry and no appeal replaced it: only the
    // Disputes named above, each one the viewer may read, ever reach it.
    const heard = heardIds([...out.disputed.values()].map((d) => ({ id: d.caseId, state: d.state })));
    if (heard.length > 0) {
        const named = new Set(heard);
        // Every named Dispute is among those asked for beside the cases. Unless that read holds every row its count says
        // (its limit, or a max-rows an operator set lower, may have cut one the named ones need), they are asked for alone,
        // exactly as they always were.
        const keptEvery = keptRes === null ? [] : rowsOf<Kept>(keptRes, "the disputes' judgments");
        const kept = keptRes !== null && keptRes.count === keptEvery.length
            ? keptEvery.filter((j) => named.has(j.case_id))
            : rowsOf<Kept>(await keptOf(heard, false), "the disputes' judgments");
        const keeping = new Map(kept.filter((j) => KEEPS_ENTRY.includes(j.finding) && j.replaced_by_judgment_id === null).map((j) => [j.case_id, j.id]));
        for (const [entryId, d] of out.disputed) {
            const judgmentId = keeping.get(d.caseId);
            if (judgmentId) out.upheld.set(entryId, { id: judgmentId, ref: d.ref });
        }
    }
    if (viewer.id === subjectId) {
        const findingById = new Map(findings.map((f) => [f.id, f]));
        for (const e of candidates) {
            const f = findingById.get(e.case_id as string);
            if (!f || f.subject_user_id !== subjectId || !(UPHELD_OUTCOMES as readonly (string | null)[]).includes(f.outcome) || !f.decided_at) continue;
            const decidedMs = Date.parse(f.decided_at);
            const closesMs = decidedMs + DISPUTE_DAYS * DAY_MS;
            if (Number.isFinite(decidedMs) && nowMs <= closesMs) out.disputeClosesAt.set(e.id, new Date(closesMs).toISOString());
        }
    }
    return out;
}
