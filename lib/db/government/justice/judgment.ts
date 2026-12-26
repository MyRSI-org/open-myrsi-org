// The judgment.
//
// Every writer here sits on user:manage:self in the map; who may act is decided HERE every time: only the case's LIVE,
// UNCONFLICTED bench. At every act (the preview and a dissent included) each acting judge is checked again: still on the
// bench, still holding a live seat in an office that can judge, never on the system Client ROLE ID, not actively banned, not
// gone, not conflicted now (recusal run again for them). At the act that may enter (enter, sign) the whole bench is checked
// and recusal is run again: anyone who can no longer sit leaves the bench, the case is redrawn, and the act is refused in
// words (BENCH_REDRAWN, or NOT_BENCH when it was the actor), writing nothing else. No role, permission or ownership lifts any
// of it.
//
// THE DRAFT. One judgment row per case; its `version` is the compare-and-set. A Court's one judge enters in one call: the
// draft saved at the next version, its lines planned on the tracker (./actions.ts), then gov_enter_judgment (029) signs and
// enters it in one transaction. A Tribunal's judge saves the panel draft at the next version and signs it; the version's
// signatures are its own, so a new version voids every signature on the old one; the panel's others owe a sign or a dissent.
// The draft enters on two signatures of ONE version (gov_enter_judgment counts them under the org's lock). A dissent is
// signed and published with the judgment: the live bench's only (one by a judge who has left the bench is taken off before
// a sign that may enter). A version carries its own lines only: they are written after its compare-and-set and checked
// against the draft after (lines written once it entered or moved on are taken back, the act refused), and only the
// entered version's rows are carried out (./effects.ts).
//
// ENTRY then carries the judgment out in the same request (./effects.ts), closes every owed row about the case, tells the
// parties and whoever brought it (never the entering judge), and writes the judgment's line on a People Ops case.
// A missing, foreign or closed-to-you case is ONE 404 (CASE_GONE).

import { supabase, moduleSwitchOf } from '../../common.js';
import { actorIdOf } from '../seatAuthority.js';
import { liveSeatFilter, log, type GovActor } from '../internal.js';
import { recusalOf } from '../../recusal.js';
import { financesSwitchOn } from '../../ledgerSpine.js';
import { closeByJudgment } from '../../hrCases.js';
import {
    APPEAL_OUTCOMES, DISSENT_MAX, JUDGMENT_BODY_MAX, OFFICE_LABEL_MAX, SIGNATURES_TO_ENTER, TURN_HOLDER_WORDS, isJudgmentFinding,
    judgmentDueAt, judgmentNotDueWords, plannedTurnAt, sanctionsFor, signaturesShortWords, textFits,
    type AppealOutcome, type DrawRng, type JudgmentFinding,
} from '../../../justice.js';
import { SUSPENDABLE_PRIVILEGES, type SanctionKind, type SuspendablePrivilege } from '../../../sanctions.js';
import {
    noticeJudgmentEntered, noticeSignDue, resolveJudgeLeft, resolveJudgmentEntered, resolveOwnSignDue, resolveSignDueAll,
} from '../notices.js';
import { denialOfRaise, justiceDenial, justiceUnread } from './denial.js';
import { courtRecusalContext, mayReadCase, planOf, readCase, type CaseRead } from './caseRow.js';
import { activelyBannedAmong, readStanding, redrawCase } from './bench.js';
import {
    SUSPENSION_MODULE, draftLinesOf, peopleOpsRowsOf, planJudgment, readAppealed, readCaseFacts, withdrawPlannedRows, writePlannedRows,
    type DraftLineRefusal, type PlanInput, type PlannedLine,
} from './actions.js';
import { carryOutJudgment, concludeIfSettled, type CarryOutAnswer } from './effects.js';
import { relayCase, relayJudgment } from './relay.js';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
type Fields = Record<string, unknown>;

export interface JudgmentOptions { now?: Date; rng?: DrawRng }

/** A bench is three at most; a page well past it is refused. */
const BENCH_CAP = 50;
/** The fine's accounts the preview lists. */
const ACCOUNT_CAP = 100;

// ── The gate ─────────────────────────────────────────────────────────────────────

type LeaveReason = 'seat_ended' | 'left_org' | 'conflicted';

/**
 * Which of these live bench members can no longer sit on the case, and why: gone or actively banned (`left_org`), on the
 * system Client ROLE ID or no longer holding the bench seat live in an office that can judge (`seat_ended`), and, with
 * `withRecusal`, a conflict found now (`conflicted`). STRICT: a failed read is a 503 in words, never a pass.
 */
async function unfitOnBench(organizationId: string, c: CaseRead, members: readonly number[], withRecusal: boolean, now: Date): Promise<Map<number, LeaveReason>> {
    const out = new Map<number, LeaveReason>();
    if (members.length === 0) return out;
    const nowIso = now.toISOString();
    try {
        const { data: rows, error } = await supabase.from('government_case_bench')
            .select('member_id, holder_id')
            .eq('organization_id', organizationId)
            .eq('case_id', c.row.id)
            .is('left_at', null)
            .in('member_id', [...members])
            .limit(BENCH_CAP);
        if (error) throw new Error(`unfitOnBench: ${error.code ?? 'read failed'}`);
        const seatOf = new Map(((rows ?? []) as Array<{ member_id: number; holder_id: number }>).map((r) => [r.member_id, r.holder_id] as const));
        const holderIds = [...new Set([...seatOf.values()].filter(isId))];
        const live = new Set<number>();
        if (holderIds.length > 0) {
            const { data: seats, error: seatError } = await liveSeatFilter(supabase.from('government_position_holders')
                .select('id, user_id, position:government_positions!inner(can_judge, archived_at)')
                .eq('organization_id', organizationId)
                .in('id', holderIds)
                .limit(BENCH_CAP), nowIso);
            if (seatError) throw new Error(`unfitOnBench: ${seatError.code ?? 'read failed'}`);
            for (const s of (seats ?? []) as Array<{ id: number; user_id: number; position: { can_judge: boolean | null; archived_at: string | null } | Array<{ can_judge: boolean | null; archived_at: string | null }> | null }>) {
                const office = Array.isArray(s.position) ? s.position[0] : s.position;
                if (office && office.can_judge === true && office.archived_at == null) live.add(s.id);
            }
        }
        const [standing, banned] = await Promise.all([readStanding(organizationId, members), activelyBannedAmong(organizationId, members, nowIso)]);
        for (const m of members) {
            const s = standing.get(m);
            const seat = seatOf.get(m);
            if (!s || s.gone || banned.has(m)) out.set(m, 'left_org');
            else if (s.client || seat === undefined || !live.has(seat)) out.set(m, 'seat_ended');
        }
        if (withRecusal) {
            const rest = members.filter((m) => !out.has(m));
            if (rest.length > 0) {
                const reasons = await recusalOf(organizationId, await courtRecusalContext(organizationId, c.row, nowIso), rest);
                for (const m of rest) if ((reasons.get(m) ?? []).length > 0) out.set(m, 'conflicted');
            }
        }
        return out;
    } catch (err) {
        log.warn('justice: the bench could not be checked at the judgment', { organizationId, caseId: c.row.id, err: (err as Error)?.message });
        throw justiceUnread('bench', { organizationId, caseId: c.row.id });
    }
}

/** The judges who can no longer sit leave the bench; the case is redrawn and the draw recorded. Never throws. */
async function takeOffAndRedraw(organizationId: string, caseId: string, unfit: ReadonlyMap<number, LeaveReason>, opts: JudgmentOptions, now: Date): Promise<void> {
    const nowIso = now.toISOString();
    try {
        for (const [memberId, reason] of unfit) {
            const { error } = await supabase.from('government_case_bench')
                .update({ left_at: nowIso, left_reason: reason })
                .eq('organization_id', organizationId)
                .eq('case_id', caseId)
                .eq('member_id', memberId)
                .is('left_at', null);
            if (error) throw new Error(`takeOffAndRedraw: ${error.code ?? 'write failed'}`);
            await resolveJudgeLeft(organizationId, caseId, memberId);
        }
        const reason = [...unfit.values()].includes('conflicted') ? 'conflicted' : 'seat_ended';
        await redrawCase(organizationId, caseId, reason, { now, ...(opts.rng ? { rng: opts.rng } : {}) });
    } catch (err) {
        log.warn('justice: a bench found unfit at the judgment could not be redrawn', { organizationId, caseId, err: (err as Error)?.message });
    }
}

interface Gate { c: CaseRead; actorId: number; fields: Fields; now: Date }

/**
 * The bench gate. `full` (the acts that may enter: enter, sign) checks the whole live bench and runs recusal again, taking
 * anyone unfit off and redrawing before refusing; `self` (preview, dissent) checks the actor alone, recusal included, and
 * writes nothing (a judge conflicted after the draw neither dissents nor reads the preview: NOT_BENCH).
 */
async function benchGate(organizationId: string, actor: GovActor | undefined, caseId: unknown, mode: 'full' | 'self', opts: JudgmentOptions): Promise<Gate> {
    if (!organizationId) throw new Error('benchGate: organizationId is required');
    const now = opts.now ?? new Date();
    const actorId = actorIdOf(actor, organizationId);
    const base = { organizationId, userId: actorId };
    const c = await readCase(organizationId, caseId);
    if (!c || !mayReadCase(c, actor, actorId)) throw justiceDenial('CASE_GONE', base);
    const fields = { ...base, caseId: c.row.id };
    if (c.row.state !== 'hearing') throw justiceDenial('CASE_CLOSED', fields);
    if (c.row.paused_at !== null) throw justiceDenial('JUSTICE_PAUSED', fields);
    if (!c.bench.includes(actorId)) throw justiceDenial('NOT_BENCH', fields);
    const unfit = await unfitOnBench(organizationId, c, mode === 'full' ? c.bench : [actorId], true, now);
    if (unfit.size > 0) {
        if (mode === 'full') await takeOffAndRedraw(organizationId, c.row.id, unfit, opts, now);
        throw justiceDenial(unfit.has(actorId) ? 'NOT_BENCH' : 'BENCH_REDRAWN', fields);
    }
    return { c, actorId, fields, now };
}

// ── The draft and its signatures ─────────────────────────────────────────────────

interface DraftRow { id: string; state: 'draft' | 'entered'; version: number; finding: JudgmentFinding; appeal_outcome: AppealOutcome | null; drafted_by: number | null; body: string | null }
const DRAFT_COLS = 'id, state, version, finding, appeal_outcome, drafted_by, body';

async function readDraft(organizationId: string, caseId: string, fields: Fields): Promise<DraftRow | null> {
    const { data, error } = await supabase.from('government_judgments').select(DRAFT_COLS)
        .eq('organization_id', organizationId).eq('case_id', caseId).maybeSingle();
    if (error) throw justiceUnread('hearing', fields);
    return (data as DraftRow | null) ?? null;
}

/** The draft at its next version (compare-and-set on the version read), or the first draft. Answers its id. */
async function saveDraft(
    organizationId: string, caseId: string, draft: DraftRow | null,
    next: { version: number; finding: JudgmentFinding; body: string; appealOutcome: AppealOutcome | null; actorId: number }, fields: Fields,
): Promise<string> {
    const at = new Date().toISOString();
    const content = { finding: next.finding, body: next.body, appeal_outcome: next.appealOutcome, drafted_by: next.actorId, updated_at: at };
    if (draft) {
        const { data, error } = await supabase.from('government_judgments')
            .update({ ...content, version: next.version })
            .eq('organization_id', organizationId).eq('id', draft.id).eq('state', 'draft').eq('version', draft.version)
            .select('id');
        if (error) throw justiceUnread('hearing', fields);
        if (((data ?? []) as unknown[]).length === 0) throw justiceDenial('DRAFT_MOVED', fields);
        return draft.id;
    }
    const { data, error } = await supabase.from('government_judgments')
        .insert({ organization_id: organizationId, case_id: caseId, state: 'draft', version: 1, ...content })
        .select('id')
        .single();
    // Another judge wrote the first draft meanwhile (one judgment per case).
    if (error?.code === '23505') throw justiceDenial('DRAFT_MOVED', fields);
    if (error || !data) throw justiceUnread('hearing', fields);
    return (data as { id: string }).id;
}

/** The office the judge sits by on this case (the signature's snapshot). */
async function officeLabelOf(organizationId: string, caseId: string, memberId: number, fields: Fields): Promise<string> {
    const { data, error } = await supabase.from('government_case_bench').select('position_id')
        .eq('organization_id', organizationId).eq('case_id', caseId).eq('member_id', memberId).is('left_at', null).limit(1);
    if (error) throw justiceUnread('hearing', fields);
    const positionId = ((data ?? []) as Array<{ position_id: number | null }>)[0]?.position_id;
    if (!isId(positionId)) throw justiceUnread('hearing', fields);
    const { data: office, error: officeError } = await supabase.from('government_positions').select('name')
        .eq('organization_id', organizationId).eq('id', positionId).maybeSingle();
    if (officeError) throw justiceUnread('hearing', fields);
    const name = typeof (office as { name?: unknown } | null)?.name === 'string' ? ((office as { name: string }).name.trim()) : '';
    return [...(name || 'Judge')].slice(0, OFFICE_LABEL_MAX).join('');
}

async function insertSignature(
    organizationId: string, judgmentId: string, memberId: number, version: number, kind: 'sign' | 'dissent', dissent: string | null,
    officeLabel: string, fields: Fields,
): Promise<void> {
    const { error } = await supabase.from('government_judgment_signatures').insert({
        organization_id: organizationId, judgment_id: judgmentId, member_id: memberId, version, kind, dissent, office_label: officeLabel,
        signed_at: new Date().toISOString(),
    });
    if (error?.code === '23505') throw justiceDenial('ALREADY_SIGNED', fields);
    if (error) throw justiceUnread('hearing', fields);
}

/** The signatures on one version (who signed, who dissented). */
async function signaturesOn(organizationId: string, judgmentId: string, version: number, fields: Fields): Promise<Array<{ member_id: number; kind: 'sign' | 'dissent' }>> {
    const { data, error } = await supabase.from('government_judgment_signatures').select('member_id, kind')
        .eq('organization_id', organizationId).eq('judgment_id', judgmentId).eq('version', version)
        .order('signed_at', { ascending: true }).limit(BENCH_CAP);
    if (error) throw justiceUnread('hearing', fields);
    return (data ?? []) as Array<{ member_id: number; kind: 'sign' | 'dissent' }>;
}

const shortDenial = (mode: CaseRead['row']['mode'], fields: Fields) => justiceDenial('SIGNATURES_SHORT', fields, { words: signaturesShortWords(mode) });

// ── Entry ────────────────────────────────────────────────────────────────────────

/** One line in words with its desk; `refused` on a stored draft line a switch now refuses (draftLinesOf). */
export interface LineWords { kind: SanctionKind; words: string; desk: string | null; refused?: DraftLineRefusal }
const wordsOf = (lines: readonly PlannedLine[]): LineWords[] => lines.map((l) => ({ kind: l.item.kind, words: l.words, desk: l.desk }));

export interface JudgmentAnswer {
    judgmentId: string;
    version: number;
    entered: boolean;
    signatures: number;
    needed: number;
    /** What each line does, as the bench was told before the click. */
    lines: LineWords[];
    /** Entered: what was done, what waits, what could not be (./effects.ts). */
    effects: CarryOutAnswer | null;
}

/** gov_enter_judgment: the signer's signature on the version, then the entry when enough have signed. 'short' when not. */
async function callEnter(organizationId: string, g: Gate, version: number): Promise<{ judgmentId: string } | 'short'> {
    const { data, error } = await supabase.rpc('gov_enter_judgment', {
        p_org: organizationId, p_case: g.c.row.id, p_signer: g.actorId, p_version: version, p_now: g.now.toISOString(),
    });
    if (error) {
        if (error.code === 'P0001' && error.message === 'signatures_short') return 'short';
        const denial = denialOfRaise(error, g.fields);
        if (denial) throw denial;
        log.error('justice: a judgment could not be entered', { organizationId, caseId: g.c.row.id, pgCode: error.code });
        throw justiceUnread('hearing', g.fields);
    }
    const judgmentId = (data as { judgmentId?: unknown } | null)?.judgmentId;
    if (typeof judgmentId !== 'string') throw justiceUnread('hearing', g.fields);
    return { judgmentId };
}

/** After entry: the case's owed rows close, the parties are told, a Dispute's People Ops case gets its line, then the carry-out. */
async function afterEntry(organizationId: string, g: Gate, judgmentId: string, finding: JudgmentFinding): Promise<CarryOutAnswer> {
    const r = g.c.row;
    await resolveJudgmentEntered(organizationId, r.id, g.actorId);
    // A challenge's respondent holds an appeal right too (its window runs from now), so they are told with the parties.
    await noticeJudgmentEntered(organizationId, r.id, judgmentId, [r.accused_id, r.other_party_id, r.referred_by_id, r.respondent_id].filter(isId), g.actorId);
    // A Dispute's People Ops case is already closed: the judgment's line, no outcome change (an hr basis closes in the carry-out).
    if (r.basis === 'subject' && r.hr_case_id !== null) {
        try {
            await closeByJudgment(organizationId, r.hr_case_id, judgmentId, finding);
        } catch (err) {
            log.error("justice: a Dispute's judgment did not write its People Ops line", { organizationId, caseId: r.id, err: (err as Error)?.message });
        }
    }
    let effects: CarryOutAnswer;
    try {
        effects = await carryOutJudgment(organizationId, judgmentId, { actorId: g.actorId });
    } catch (err) {
        log.error('justice: an entered judgment was not carried out; the retry takes it up', { organizationId, judgmentId, err: (err as Error)?.message });
        effects = { judgmentId, done: [], waiting: [], failed: [], concluded: false };
    }
    // The case decided and the judgment entered.
    relayCase(organizationId, r);
    relayJudgment(organizationId, judgmentId, r.hearing_closed);
    return effects;
}

export interface JudgmentInput extends PlanInput {
    caseId?: unknown;
    /** The draft's version the judge read (a Tribunal's compare-and-set; none for the first draft). */
    version?: unknown;
    finding?: unknown;
    body?: unknown;
    /** An appeal's judgment only: it upholds or replaces the first. */
    appealOutcome?: unknown;
}

/**
 * After a version's lines are written: when the draft entered or moved on meanwhile (two others signed this version, a
 * second submit saved the next), lines written after that can never enter. They are taken back, and the act refused in
 * words (CASE_CLOSED, DRAFT_MOVED) before it signs or tells anyone; an entered case concludes once its rows are settled.
 */
async function refuseLateLines(organizationId: string, judgmentId: string, version: number, fields: Fields): Promise<void> {
    let now: { state: string; version: number } | null;
    try {
        const { data, error } = await supabase.from('government_judgments').select('state, version')
            .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
        if (error) throw new Error(`refuseLateLines: ${error.code ?? 'read failed'}`);
        now = data as { state: string; version: number } | null;
        if (now && now.state === 'draft' && now.version === version) return;
        await withdrawPlannedRows(organizationId, judgmentId, (n) => n === version || now?.state === 'entered');
    } catch (err) {
        log.error("justice: a draft's lines could not be checked against the draft", { organizationId, judgmentId, err: (err as Error)?.message });
        throw justiceUnread('hearing', fields);
    }
    if (now?.state === 'entered') {
        await concludeIfSettled(organizationId, judgmentId);
        throw justiceDenial('CASE_CLOSED', fields);
    }
    throw justiceDenial('DRAFT_MOVED', fields);
}

function appealOutcomeOf(basis: string, raw: unknown, fields: Fields): AppealOutcome | null {
    if (basis === 'appeal') {
        if (!(APPEAL_OUTCOMES as readonly unknown[]).includes(raw)) throw justiceDenial('BAD_FINDING', fields);
        return raw as AppealOutcome;
    }
    if (raw !== undefined && raw !== null) throw justiceDenial('BAD_FINDING', fields);
    return null;
}

/**
 * gov:enter_judgment. A Court enters: the draft saved at its next version, its lines planned, then signed and entered in
 * one gov_enter_judgment call, and carried out. A Tribunal saves the panel draft at its next version and signs it; the
 * others owe a sign or a dissent. Refused before the bench's turn (JUDGMENT_NOT_DUE), on a draft that moved (DRAFT_MOVED),
 * and in words for a finding, text or sanction the case cannot carry.
 */
export async function enterJudgment(organizationId: string, actor: GovActor | undefined, input: JudgmentInput, opts: JudgmentOptions = {}): Promise<JudgmentAnswer> {
    const g = await benchGate(organizationId, actor, input.caseId, 'full', opts);
    const { c, actorId, fields } = g;
    const plan = planOf(c.row);
    if (!judgmentDueAt(plan, c.row.turn)) {
        throw justiceDenial('JUDGMENT_NOT_DUE', fields, { words: judgmentNotDueWords(TURN_HOLDER_WORDS[plannedTurnAt(plan, c.row.turn)?.holder ?? 'judgment']) });
    }
    const appealOutcome = appealOutcomeOf(c.row.basis, input.appealOutcome, fields);
    const facts = await readCaseFacts(organizationId, c.row);
    // An appeal that upholds keeps the first judgment's finding: the bench names no other.
    const finding = appealOutcome === 'upheld' ? (await readAppealed(organizationId, facts, fields)).finding : input.finding;
    if (!isJudgmentFinding(finding)) throw justiceDenial('BAD_FINDING', fields);
    if (!textFits(input.body, JUDGMENT_BODY_MAX)) throw justiceDenial('BAD_JUDGMENT', fields);
    const body = input.body.trim();
    const draft = await readDraft(organizationId, c.row.id, fields);
    if (draft && draft.state !== 'draft') throw justiceDenial('CASE_CLOSED', fields);
    const named = input.version !== undefined && input.version !== null;
    // A Tribunal names the version it read (none for the first draft); a Court's one judge may leave it out.
    if (draft ? ((named || c.row.mode === 'tribunal') && input.version !== draft.version) : named) throw justiceDenial('DRAFT_MOVED', fields);
    const version = draft ? draft.version + 1 : 1;
    const lines = await planJudgment(organizationId, facts, finding, input, version, fields);
    const judgmentId = await saveDraft(organizationId, c.row.id, draft, { version, finding, body, appealOutcome, actorId }, fields);
    try {
        await writePlannedRows(organizationId, judgmentId, actorId, version, lines);
    } catch (err) {
        log.error("justice: a draft's lines could not be planned", { organizationId, caseId: c.row.id, err: (err as Error)?.message });
        throw justiceUnread('hearing', fields);
    }
    await refuseLateLines(organizationId, judgmentId, version, fields);

    if (c.row.mode === 'court') {
        const entered = await callEnter(organizationId, g, version);
        if (entered === 'short') throw shortDenial(c.row.mode, fields);
        const effects = await afterEntry(organizationId, g, entered.judgmentId, finding);
        return { judgmentId: entered.judgmentId, version, entered: true, signatures: 1, needed: SIGNATURES_TO_ENTER.court, lines: wordsOf(lines), effects };
    }

    // A Tribunal: the drafter signs this version; every signature on the old one is void with it.
    await insertSignature(organizationId, judgmentId, actorId, version, 'sign', null, await officeLabelOf(organizationId, c.row.id, actorId, fields), fields);
    if (draft) await resolveSignDueAll(organizationId, c.row.id);
    await noticeSignDue(organizationId, c.row.id, c.bench.filter((id) => id !== actorId));
    relayCase(organizationId, c.row);
    return { judgmentId, version, entered: false, signatures: 1, needed: SIGNATURES_TO_ENTER.tribunal, lines: wordsOf(lines), effects: null };
}

/**
 * gov:sign_judgment { version }: a judge on the live bench signs the draft's current version; the second signature on ONE
 * version enters it (gov_enter_judgment counts them under the org's lock) and it is carried out. A version that moved is
 * DRAFT_MOVED; a judge who already signed or dissented on it is ALREADY_SIGNED (a Court's judge who dissented reads what
 * enters instead: a new version). A version with a line a switch now refuses (a fine while Finances is off, a suspension
 * while its module is off) is FINE_OFF or MODULE_OFF with nothing written: it would enter a line that can only fail, so a
 * new version is written instead, as a new draft of that line is refused.
 */
export async function signJudgment(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; version?: unknown }, opts: JudgmentOptions = {}): Promise<JudgmentAnswer> {
    const g = await benchGate(organizationId, actor, input.caseId, 'full', opts);
    const { c, actorId, fields } = g;
    const draft = await readDraft(organizationId, c.row.id, fields);
    if (!draft) throw justiceDenial('NO_DRAFT', fields);
    if (draft.state !== 'draft') throw justiceDenial('CASE_CLOSED', fields);
    if (input.version !== draft.version) throw justiceDenial('DRAFT_MOVED', fields);
    const signed = await signaturesOn(organizationId, draft.id, draft.version, fields);
    const mine = signed.find((s) => s.member_id === actorId);
    if (mine) {
        if (mine.kind === 'dissent' && c.row.mode === 'court') throw shortDenial(c.row.mode, fields);
        throw justiceDenial('ALREADY_SIGNED', fields);
    }
    // What this sign enters: the version's own lines, as the preview said them; never one a switch now refuses.
    let lines: LineWords[];
    try {
        lines = await draftLinesOf(organizationId, draft.id, draft.version);
    } catch {
        throw justiceUnread('hearing', fields);
    }
    const refused = lines.find((l) => l.refused !== undefined)?.refused;
    if (refused) throw justiceDenial(refused, fields);
    await dropOffBenchDissents(organizationId, draft.id, draft.version, signed, c.bench, fields);
    const entered = await callEnter(organizationId, g, draft.version);
    if (entered !== 'short') {
        const effects = await afterEntry(organizationId, g, entered.judgmentId, draft.finding);
        return { judgmentId: entered.judgmentId, version: draft.version, entered: true, signatures: SIGNATURES_TO_ENTER[c.row.mode], needed: SIGNATURES_TO_ENTER[c.row.mode], lines, effects };
    }
    if (c.row.mode === 'court') throw shortDenial(c.row.mode, fields);
    // Not enough yet (the drafter has left the bench): the signature stands on this version, waiting for another.
    await insertSignature(organizationId, draft.id, actorId, draft.version, 'sign', null, await officeLabelOf(organizationId, c.row.id, actorId, fields), fields);
    await resolveOwnSignDue(organizationId, c.row.id, actorId);
    const counted = (await signaturesOn(organizationId, draft.id, draft.version, fields)).filter((s) => s.kind === 'sign' && c.bench.includes(s.member_id)).length;
    relayCase(organizationId, c.row);
    return { judgmentId: draft.id, version: draft.version, entered: false, signatures: counted, needed: SIGNATURES_TO_ENTER.tribunal, lines, effects: null };
}

/**
 * A judgment publishes the dissents of its live bench only: before a sign that may enter, a dissent on the version by a
 * judge who has since left the bench (found unfit or conflicted, their seat ended) is taken off it. Strict.
 */
async function dropOffBenchDissents(
    organizationId: string, judgmentId: string, version: number, signed: ReadonlyArray<{ member_id: number; kind: 'sign' | 'dissent' }>,
    bench: readonly number[], fields: Fields,
): Promise<void> {
    const gone = signed.filter((s) => s.kind === 'dissent' && !bench.includes(s.member_id)).map((s) => s.member_id);
    if (gone.length === 0) return;
    const { error } = await supabase.from('government_judgment_signatures').delete()
        .eq('organization_id', organizationId).eq('judgment_id', judgmentId).eq('version', version).eq('kind', 'dissent')
        .in('member_id', gone);
    if (error) throw justiceUnread('hearing', fields);
}

/** gov:dissent_judgment { version, text }: a judge on the live bench records a signed dissent on the draft's current version. */
export async function dissentJudgment(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; version?: unknown; text?: unknown }, opts: JudgmentOptions = {}): Promise<{ judgmentId: string; version: number }> {
    const g = await benchGate(organizationId, actor, input.caseId, 'self', opts);
    const { c, actorId, fields } = g;
    const draft = await readDraft(organizationId, c.row.id, fields);
    if (!draft) throw justiceDenial('NO_DRAFT', fields);
    if (draft.state !== 'draft') throw justiceDenial('CASE_CLOSED', fields);
    if (input.version !== draft.version) throw justiceDenial('DRAFT_MOVED', fields);
    if (!textFits(input.text, DISSENT_MAX)) throw justiceDenial('BAD_DISSENT', fields);
    await insertSignature(organizationId, draft.id, actorId, draft.version, 'dissent', input.text.trim(), await officeLabelOf(organizationId, c.row.id, actorId, fields), fields);
    await resolveOwnSignDue(organizationId, c.row.id, actorId);
    relayCase(organizationId, c.row);
    return { judgmentId: draft.id, version: draft.version };
}

// ── The preview (the consequence said before the click) ────────────────────

export interface JudgmentPreview {
    caseId: string;
    mode: CaseRead['row']['mode'];
    kind: CaseRead['row']['kind'];
    /** The remedies this finding may carry here (a fine only while Finances is on; a suspension's privileges only while on). */
    offers: Array<{ kind: SanctionKind; preselected: boolean }>;
    privileges: SuspendablePrivilege[];
    /** The fine's accounts: the active accounts every member can already pay into (one is preselected by the screen). */
    accounts: Array<{ id: number; name: string }>;
    /** A Dispute: People Ops' sanctions, each kept unless unticked. */
    peopleOps: Array<{ sanctionId: string; kind: SanctionKind; state: string }>;
    /**
     * What each line will do, and its desk: the caller's picks when they draft (sanctions, unticked, an appeal's outcome,
     * a Dispute's finding), else the current draft's own lines.
     */
    lines: LineWords[];
    /**
     * The current draft, its signatures and its own stored lines: what a sign of this version enters (a line a switch now
     * refuses carries `refused`, and that version is never signed, signJudgment). With its text and an appeal's outcome, so
     * a judge reads what they sign or dissent from (the bench's own draft, to the live bench only: this preview's gate).
     */
    draft: {
        version: number; finding: JudgmentFinding; appealOutcome: AppealOutcome | null; body: string; signed: number[]; dissented: number[]; lines: LineWords[];
    } | null;
}

/** gov:preview_judgment: from the server's own reads, for the live bench only. Writes nothing. */
export async function previewJudgment(organizationId: string, actor: GovActor | undefined, input: JudgmentInput, opts: JudgmentOptions = {}): Promise<JudgmentPreview> {
    const g = await benchGate(organizationId, actor, input.caseId, 'self', opts);
    const { c, fields } = g;
    const facts = await readCaseFacts(organizationId, c.row);
    const finding = isJudgmentFinding(input.finding) ? input.finding : null;
    let financesOn: boolean;
    try {
        financesOn = await financesSwitchOn(organizationId);
    } catch {
        throw justiceUnread('hearing', fields);
    }
    const privileges: SuspendablePrivilege[] = [];
    for (const p of SUSPENDABLE_PRIVILEGES) {
        const on = await moduleSwitchOf(organizationId, SUSPENSION_MODULE[p]);
        if (on === null) throw justiceUnread('hearing', fields);
        if (on) privileges.push(p);
    }
    const subject = c.row.order_id !== null ? 'order' as const : c.row.election_id !== null ? 'election' as const : undefined;
    // An appeal offers the case's remedies only to a judgment that replaces the first; one that upholds carries none.
    const noRemedies = finding === null || c.row.basis === 'subject' || (c.row.basis === 'appeal' && input.appealOutcome !== 'replaced');
    const offers = noRemedies ? [] : sanctionsFor(c.row.kind, finding, subject)
        .filter((o) => (o.kind !== 'fine' || financesOn) && (o.kind !== 'suspension' || privileges.length > 0))
        .map((o) => ({ kind: o.kind, preselected: o.preselected }));
    let accounts: Array<{ id: number; name: string }> = [];
    if (financesOn && offers.some((o) => o.kind === 'fine')) {
        const { data, error } = await supabase.from('treasury_accounts').select('id, name')
            .eq('organization_id', organizationId).eq('is_active', true).order('id', { ascending: true }).limit(ACCOUNT_CAP);
        if (error) throw justiceUnread('hearing', fields);
        accounts = (data ?? []) as Array<{ id: number; name: string }>;
    }
    const peopleOps = c.row.basis === 'subject' && c.row.hr_case_id !== null
        ? (await peopleOpsRowsOf(organizationId, c.row.hr_case_id)).filter((r) => r.kind !== 'conduct').map((r) => ({ sanctionId: r.id, kind: r.kind, state: r.state }))
        : [];
    const draftRow = await readDraft(organizationId, c.row.id, fields);
    let draft: JudgmentPreview['draft'] = null;
    if (draftRow && draftRow.state === 'draft') {
        const sigs = await signaturesOn(organizationId, draftRow.id, draftRow.version, fields);
        let stored: LineWords[];
        try {
            stored = await draftLinesOf(organizationId, draftRow.id, draftRow.version);
        } catch {
            throw justiceUnread('hearing', fields);
        }
        draft = {
            version: draftRow.version, finding: draftRow.finding, appealOutcome: draftRow.appeal_outcome ?? null, body: draftRow.body ?? '',
            signed: sigs.filter((s) => s.kind === 'sign').map((s) => s.member_id), dissented: sigs.filter((s) => s.kind === 'dissent').map((s) => s.member_id),
            lines: stored,
        };
    }
    const wantsLines = finding !== null && (input.sanctions !== undefined || input.unticked !== undefined || c.row.basis === 'subject'
        || (c.row.basis === 'appeal' && input.appealOutcome === 'replaced'));
    const lines = wantsLines ? wordsOf(await planJudgment(organizationId, facts, finding as JudgmentFinding, input, (draftRow?.version ?? 0) + 1, fields)) : (draft?.lines ?? []);
    return { caseId: c.row.id, mode: c.row.mode, kind: c.row.kind, offers, privileges, accounts, peopleOps, lines, draft };
}
