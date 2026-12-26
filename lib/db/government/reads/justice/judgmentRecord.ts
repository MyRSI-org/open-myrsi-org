// `gov_judgment?id=`, one entered judgment as its reader may see it. Not in the permission map: the reader decides, by
// its case (././justice/caseRow.ts mayReadCase): gov:view, or anyone in the case; a closed hearing's judgment only to
// those in it. Missing, another org's, a draft and closed to you are ONE 404 (null here); a Client never reaches this
// (refused by the system Client ROLE ID first, the same 404 bytes). A judgment is published to whoever can open
// Government; it never rides a MemberChip peek, the directory or the roster: no reader but this and the Judgments page
// names one.
//
// The appeal block names another case or judgment only to a viewer who may read it; that this judgment was replaced
// is always said (it is a fact about this judgment).
//
// STRICT: every read org-scoped; a failed read throws (the subset's 500).
import { supabase } from '../../../common.js';
import { caseRef, judgmentKeyVersion, type AppealOutcome, type HearingMode, type JusticeCaseKind, type JusticeCaseState, type JudgmentFinding } from '../../../../justice.js';
import type { SanctionKind, SanctionMode } from '../../../../sanctions.js';
import { isJusticeUuid, type GovJudgmentAction, type GovJudgmentRecord, type GovJudgmentRef, type GovJudgmentSignature, type JudgmentListFinding } from '../../../../justiceReads.js';
import { liveBenchOf, mayReadCase, respondentOf, CASE_COLS, type CaseRead, type CaseRow } from '../../justice/caseRow.js';
import { remedyLineOf } from '../../justice/actions.js';
import { GovReadError, oneOf, readPeople, rowsOf, toGovPerson, type GovViewer } from '../common.js';
import { viewerOnClientRole } from './client.js';

const JUDGMENT_COLS = 'id, case_id, state, version, finding, lapsed, appeal_outcome, body, entered_at, appeal_due_at, replaced_by_judgment_id';
const ACTION_COLS = 'id, item_key, kind, mode, state, answered_at, answered_by, answered_reason';

interface JudgmentRow {
    id: string; case_id: string; state: string; version: number; finding: JudgmentFinding; lapsed: boolean;
    appeal_outcome: AppealOutcome | null; body: string | null; entered_at: string | null; appeal_due_at: string | null;
    replaced_by_judgment_id: string | null;
}
interface CaseRecordRow extends CaseRow { ref_year: number; ref_seq: number }
interface SignatureRow { member_id: number; kind: 'sign' | 'dissent'; dissent: string | null; office_label: string; signed_at: string }
interface ActionRow {
    id: string; item_key: string; kind: SanctionKind; mode: SanctionMode; state: string; answered_at: string | null;
    answered_by: number | null; answered_reason: string | null;
}

/** A judgment carries a handful of lines and signatures; a page at these is refused rather than trusted. */
const ACTION_CAP = 100;
const SIGNATURE_CAP = 50;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

async function readJudgmentRow(organizationId: string, judgmentId: string): Promise<JudgmentRow | null> {
    return oneOf<JudgmentRow>(await supabase.from('government_judgments')
        .select(JUDGMENT_COLS).eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle(), 'the judgment');
}

/** A case with its live bench, org-scoped, or null. Strict. */
async function readCaseOf(organizationId: string, caseId: string): Promise<{ read: CaseRead; ref: string } | null> {
    const row = oneOf<CaseRecordRow>(await supabase.from('government_cases')
        .select(`${CASE_COLS}, ref_year, ref_seq`).eq('organization_id', organizationId).eq('id', caseId).maybeSingle(), 'the case');
    if (!row) return null;
    return { read: { row, bench: await liveBenchOf(organizationId, row.id) }, ref: caseRef(row.ref_year, row.ref_seq) };
}

/** Another judgment, named only when the viewer may read its case. Strict. */
async function readableJudgmentRef(organizationId: string, viewer: GovViewer, judgmentId: string | null): Promise<GovJudgmentRef | null> {
    if (judgmentId === null) return null;
    const j = await readJudgmentRow(organizationId, judgmentId);
    if (!j || j.state !== 'entered') return null;
    const c = await readCaseOf(organizationId, j.case_id);
    return c && mayReadCase(c.read, viewer, viewer.id) ? { id: j.id, ref: c.ref } : null;
}

const findingWord = (j: JudgmentRow): JudgmentListFinding => (j.lapsed ? 'lapsed' : j.finding);

/** `gov_judgment?id=` for this viewer, or null: ONE 404. */
export async function readJudgmentRecord(organizationId: string, viewer: GovViewer, judgmentId: unknown, now: Date = new Date()): Promise<GovJudgmentRecord | null> {
    if (!organizationId) throw new Error('readJudgmentRecord: organizationId is required');
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('readJudgmentRecord: the viewer is required');
    if (!isJusticeUuid(judgmentId)) return null;
    const j = await readJudgmentRow(organizationId, judgmentId.toLowerCase());
    // A draft is the bench's (its preview), never a judgment.
    if (!j || j.state !== 'entered' || j.entered_at === null) return null;
    const c = await readCaseOf(organizationId, j.case_id);
    if (!c || !mayReadCase(c.read, viewer, viewer.id)) return null;
    // The Client belt (./client.ts): by the system Client ROLE ID, even for a party.
    if (await viewerOnClientRole(organizationId, viewer)) return null;
    const row = c.read.row;

    const [signatures, actions, lodgedRow] = await Promise.all([
        (async () => {
            const rows = rowsOf<SignatureRow>(await supabase.from('government_judgment_signatures')
                .select('member_id, kind, dissent, office_label, signed_at')
                .eq('organization_id', organizationId).eq('judgment_id', j.id).eq('version', j.version)
                .order('signed_at', { ascending: true }).limit(SIGNATURE_CAP), 'the signatures');
            if (rows.length >= SIGNATURE_CAP) throw new GovReadError('the signatures (too many rows)');
            return rows;
        })(),
        (async () => {
            const rows = rowsOf<ActionRow>(await supabase.from('sanction_actions')
                .select(ACTION_COLS)
                .eq('organization_id', organizationId).eq('source', 'judgment').eq('judgment_id', j.id)
                .order('created_at', { ascending: true }).limit(ACTION_CAP), "the judgment's lines");
            if (rows.length >= ACTION_CAP) throw new GovReadError("the judgment's lines (too many rows)");
            return rows;
        })(),
        (async () => oneOf<CaseRecordRow & { state: JusticeCaseState }>(await supabase.from('government_cases')
            .select(`${CASE_COLS}, ref_year, ref_seq`)
            .eq('organization_id', organizationId).eq('appeal_of_judgment_id', j.id).maybeSingle(), 'the appeal'))(),
    ]);
    // The entered version's lines only (a line a draft planned and the entry withdrew is not the judgment's), and none still
    // planned. A put-right line (no version) is the judgment's own.
    const lines = actions.filter((a) => a.state !== 'planned' && (judgmentKeyVersion(a.item_key) === null || judgmentKeyVersion(a.item_key) === j.version));

    let lodged: GovJudgmentRecord['appeal']['lodged'] = null;
    if (lodgedRow) {
        const appealRead: CaseRead = { row: lodgedRow, bench: await liveBenchOf(organizationId, lodgedRow.id) };
        if (mayReadCase(appealRead, viewer, viewer.id)) lodged = { caseId: lodgedRow.id, ref: caseRef(lodgedRow.ref_year, lodgedRow.ref_seq), state: lodgedRow.state };
    }
    let appealOf: GovJudgmentRef | null = null;
    if (row.basis === 'appeal' && typeof row.appeal_of_judgment_id === 'string') {
        appealOf = await readableJudgmentRef(organizationId, viewer, row.appeal_of_judgment_id);
    }
    const replacedBy = await readableJudgmentRef(organizationId, viewer, j.replaced_by_judgment_id);

    const people = await readPeople(organizationId, [
        row.accused_id, row.other_party_id, ...signatures.map((s) => s.member_id), ...lines.map((a) => a.answered_by),
    ]);
    const person = (id: number | null) => (isId(id) ? toGovPerson(people.get(id)) : null);

    // May appeal (advice; the writer decides): the accused, the other party, whoever brought it, or a challenge's
    // respondent; inside the window; never an appeal's own judgment; never twice.
    const due = j.appeal_due_at === null ? NaN : Date.parse(j.appeal_due_at);
    const windowOpen = row.basis !== 'appeal' && lodgedRow === null && Number.isFinite(due) && due > now.getTime() && row.paused_at === null;
    let mayAppeal = false;
    if (windowOpen) {
        mayAppeal = [row.accused_id, row.other_party_id, row.referred_by_id].includes(viewer.id)
            || ((row.order_id !== null || row.election_id !== null) && respondentOf(row) === viewer.id);
    }

    return {
        judgment: {
            id: j.id,
            caseId: row.id,
            ref: c.ref,
            kind: row.kind as JusticeCaseKind,
            mode: row.mode as HearingMode,
            finding: findingWord(j),
            appealOutcome: j.appeal_outcome ?? null,
            body: j.lapsed ? null : j.body,
            enteredAt: j.entered_at,
            appealDueAt: j.appeal_due_at ?? null,
            accused: person(row.accused_id),
            otherParty: person(row.other_party_id),
        },
        signatures: signatures.map((s): GovJudgmentSignature => ({
            person: person(s.member_id), officeLabel: s.office_label, kind: s.kind, dissent: s.kind === 'dissent' ? s.dissent : null, signedAt: s.signed_at,
        })),
        actions: lines.map((a): GovJudgmentAction => {
            const line = remedyLineOf(a.kind, a.mode);
            return {
                id: a.id, kind: a.kind, mode: a.mode, state: a.state, words: line.words, desk: a.mode === 'owes' ? line.desk : null,
                answeredAt: a.answered_at ?? null, answeredBy: person(a.answered_by), answer: a.answered_reason ?? null,
            };
        }),
        appeal: { lodged, replaced: j.replaced_by_judgment_id !== null, replacedBy, appealOf },
        may: { appeal: mayAppeal },
    };
}
