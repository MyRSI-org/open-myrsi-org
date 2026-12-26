// The appeal.
//
// gov:appeal_judgment { judgmentId, grounds } sits on user:manage:self in the map, so who may appeal is decided HERE every
// time: the accused or respondent, or whoever brought the case, once, within the 14-day window (paused while Government is
// off), whatever the Justice mode (an appeal keeps its first case's mode and may be lodged while the mode is Off). Any other
// reader of the published judgment is NOT_APPELLANT; anyone who cannot read it gets the ONE 404 (JUDGMENT_GONE).
//
// Too few eligible is NO_BENCH, "The judgment stands.", and nothing is written. gov_open_case writes the appeal (basis
// appeal, appeal:<judgment>, the first case's kind, mode and subject), its draw and its bench in one call; a second
// appeal is ALREADY_APPEALED.
//
// The appellant puts the appeal, the other side answers (the appeal's respondent, ./caseRow.ts respondentOf), and in a
// Court the reply and the bench's questions. The appeal bench enters an Upheld judgment (nothing changes) or a Replacing
// one (./actions.ts planAppeal: every row of the first judgment put right per the table, carried out by ./effects.ts, then
// the replacement's own lines). A replacement never deletes the first judgment: gov_enter_judgment names the replacement
// on it.
//
// THE LAPSE: gov_lapse_case replaces a first judgment against the accused with "Lapsed on appeal: not proven";
// undoByLapsedAppeal writes the same undo rows on the lapsed judgment and carries them out, as a replacing appeal would.

import { randomInt } from 'crypto';
import { supabase } from '../../common.js';
import { actorIdOf } from '../seatAuthority.js';
import { log, type GovActor } from '../internal.js';
import {
    ALLEGATION_MAX, BENCH_SIZES, caseRef, caseShapeProblem, noBenchWords, subjectKey, textFits,
    type DrawRng, type HearingMode, type JudgmentFinding,
} from '../../../justice.js';
import { denialOfRaise, justiceDenial, justiceUnread } from './denial.js';
import { appealRecusalContext, everSatOnCase, isCaseUuid, mayReadCase, readCase, respondentOf, type CaseRow } from './caseRow.js';
import { benchSeatsFor, drawFrom, eligibleJudges } from './bench.js';
import { appealUndoLines, readCaseFacts } from './actions.js';
import { carryOutJudgment, judgmentRows, type CarryOutAnswer } from './effects.js';
import { noticeCaseAppealed, noticeTurn } from '../notices.js';
import { stampIfSwitchedOff } from './pause.js';
import { relayCase, relayJudgment } from './relay.js';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
type Fields = Record<string, unknown>;

/** A bench is three at most; the first judgment's signatures likewise. */
const SIGNATURE_CAP = 50;

interface AppealedRow {
    id: string;
    case_id: string;
    state: 'draft' | 'entered';
    version: number;
    finding: JudgmentFinding;
    drafted_by: number | null;
    appeal_due_at: string | null;
    replaced_by_judgment_id: string | null;
}
const APPEALED_COLS = 'id, case_id, state, version, finding, drafted_by, appeal_due_at, replaced_by_judgment_id';

async function readAppealedJudgment(organizationId: string, judgmentId: unknown, fields: Fields): Promise<AppealedRow | null> {
    if (!isCaseUuid(judgmentId)) return null;
    const { data, error } = await supabase.from('government_judgments').select(APPEALED_COLS)
        .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
    if (error) throw justiceUnread('hearing', fields);
    const j = data as AppealedRow | null;
    return j && j.state === 'entered' ? j : null;
}

/**
 * The other side of an appeal: in a challenge, the challenger against the one who made the decision; between the parties
 * to a dispute, the other one; else the accused when someone else appeals, and when the accused appeals whoever put the
 * case (People Ops' decider in a Dispute) or brought it.
 */
function otherSideOf(first: CaseRow, respondent: number | null, appellant: number): number | null {
    if (first.kind === 'order_or_election') return appellant === respondent ? first.referred_by_id : respondent;
    if (first.kind === 'member_dispute') return appellant === first.accused_id ? first.other_party_id : first.accused_id;
    if (appellant !== first.accused_id) return first.accused_id;
    return [first.putter_id, first.referred_by_id].find((id): id is number => isId(id) && id !== appellant) ?? null;
}

/** Who signed or dissented the appealed judgment (the first bench a lodged appeal tells). Best-effort: unread is nobody. */
async function firstSigners(organizationId: string, j: AppealedRow): Promise<number[]> {
    const { data, error } = await supabase.from('government_judgment_signatures').select('member_id')
        .eq('organization_id', organizationId).eq('judgment_id', j.id).eq('version', j.version)
        .order('signed_at', { ascending: true }).limit(SIGNATURE_CAP);
    if (error) return [];
    return [...new Set(((data ?? []) as Array<{ member_id: number }>).map((s) => s.member_id).filter(isId))];
}

export interface AppealInput { judgmentId?: unknown; grounds?: unknown }
export interface AppealResult { caseId: string; ref: string; mode: HearingMode; benchSize: number }

/**
 * gov:appeal_judgment. `opts.rng` is a test's only: the draw is crypto.randomInt. NO_BENCH ("The judgment stands.")
 * writes nothing; the first judgment and all it did stand until an appeal judgment replaces it.
 */
export async function appealJudgment(
    organizationId: string,
    actor: GovActor | undefined,
    input: AppealInput,
    opts: { rng?: DrawRng; now?: Date } = {},
): Promise<AppealResult> {
    if (!organizationId) throw new Error('appealJudgment: organizationId is required');
    const now = opts.now ?? new Date();
    const nowIso = now.toISOString();
    const actorId = actorIdOf(actor, organizationId);
    const base = { organizationId, userId: actorId };
    const j = await readAppealedJudgment(organizationId, input.judgmentId, base);
    if (!j) throw justiceDenial('JUDGMENT_GONE', base);
    const first = await readCase(organizationId, j.case_id);
    if (!first) throw justiceDenial('JUDGMENT_GONE', base);
    const fields = { ...base, judgmentId: j.id, caseId: first.row.id };
    const r = first.row;

    // Who may appeal: the accused or respondent, or whoever brought it.
    const respondent = r.basis === 'appeal' ? null : respondentOf(r);
    if (![r.accused_id, r.other_party_id, r.referred_by_id, respondent].filter(isId).includes(actorId)) {
        // A reader of the case is told they may not appeal; anyone it is closed to gets the one 404.
        throw mayReadCase(first, actor, actorId) ? justiceDenial('NOT_APPELLANT', fields) : justiceDenial('JUDGMENT_GONE', base);
    }
    // Once (an appeal's own judgment has no window, a lapse none either), within the window, never while it is paused.
    if (j.replaced_by_judgment_id !== null) throw justiceDenial('ALREADY_APPEALED', fields);
    const { data: lodged, error: lodgedError } = await supabase.from('government_cases').select('id')
        .eq('organization_id', organizationId).eq('appeal_of_judgment_id', j.id).limit(1);
    if (lodgedError) throw justiceUnread('hearing', fields);
    if (((lodged ?? []) as unknown[]).length > 0) throw justiceDenial('ALREADY_APPEALED', fields);
    if (r.basis === 'appeal' || j.appeal_due_at === null) throw justiceDenial('APPEAL_CLOSED', fields);
    if (r.paused_at !== null) throw justiceDenial('JUSTICE_PAUSED', fields);
    if (Date.parse(j.appeal_due_at) <= now.getTime()) throw justiceDenial('APPEAL_CLOSED', fields);
    if (!textFits(input.grounds, ALLEGATION_MAX)) throw justiceDenial('BAD_GROUNDS', fields);
    const grounds = input.grounds.trim();

    // The appeal names what its first case named; the other side is its other party wherever the first had none.
    const facts = await readCaseFacts(organizationId, r);
    const otherSide = otherSideOf(r, respondent, actorId);
    const otherPartyId = r.kind === 'member_dispute' ? r.other_party_id : otherSide !== r.accused_id ? otherSide : null;
    const shape = {
        kind: r.kind, basis: 'appeal' as const, accusedId: r.accused_id, otherPartyId, orderId: r.order_id, electionId: r.election_id,
        holderId: facts.holderId, appealOfJudgmentId: j.id,
    };
    const problem = caseShapeProblem(shape);
    if (problem) throw new Error(`appealJudgment: the appeal does not fit 029 (${problem})`);

    // The bench: none of the first judges, on top of recusal, never a party to either case.
    let firstJudges: number[];
    let ctx;
    try {
        [firstJudges, ctx] = await Promise.all([
            everSatOnCase(organizationId, r.id),
            appealRecusalContext(organizationId, {
                id: null, referred_by_id: actorId, other_party_id: otherPartyId, advocate_id: null, called_id: null, appeal_of_judgment_id: j.id,
            }, nowIso),
        ]);
    } catch (err) {
        log.warn('justice: an appeal bench could not be read', { organizationId, judgmentId: j.id, err: (err as Error)?.message });
        throw justiceUnread('bench', fields);
    }
    const parties = [actorId, r.accused_id, otherPartyId, r.referred_by_id, r.putter_id, r.other_party_id].filter(isId);
    const choice = await eligibleJudges(organizationId, r.mode, ctx, parties, now);
    const sat = new Set(firstJudges);
    const eligible = choice.eligible.filter((id) => !sat.has(id));
    const draw = drawFrom({ ...choice, eligible, recusedCount: choice.poolSize - eligible.length }, opts.rng ?? ((n) => randomInt(n)));
    if (!draw.ok) throw justiceDenial('NO_BENCH', { ...fields, eligible: draw.eligibleCount, needed: draw.needed }, { words: noBenchWords('appeal') });
    const bench = (await benchSeatsFor(organizationId, draw.drawn, choice.offices, now)).map(({ memberId, holderId }) => ({ memberId, holderId }));

    const pCase: Record<string, unknown> = {
        kind: r.kind, mode: r.mode, basis: 'appeal', referredById: actorId, putterId: actorId, appealOfJudgmentId: j.id,
        subjectKey: subjectKey('appeal', j.id), allegation: grounds, inGame: true, hearingClosed: r.hearing_closed,
    };
    for (const [k, v] of Object.entries({ accusedId: r.accused_id, otherPartyId, orderId: r.order_id, electionId: r.election_id, holderId: facts.holderId })) {
        if (v !== null) pCase[k] = v;
    }
    const { data, error } = await supabase.rpc('gov_open_case', {
        p_org: organizationId, p_case: pCase,
        p_draw: { eligible: draw.eligible, recusedCount: choice.poolSize - eligible.length, bench },
        p_now: nowIso,
    });
    if (error) {
        const denial = denialOfRaise(error, fields);
        // The appeal's subject is the judgment: an open hearing on it is the appeal already lodged.
        if (denial?.clientCode === 'CASE_OPEN') throw justiceDenial('ALREADY_APPEALED', fields);
        if (denial) throw denial;
        log.error('justice: gov_open_case failed for an appeal', { organizationId, pgCode: error.code });
        throw new Error('appealJudgment: the appeal could not be opened');
    }
    const opened = data as { caseId?: unknown; refYear?: unknown; refSeq?: unknown } | null;
    if (!opened || typeof opened.caseId !== 'string' || typeof opened.refYear !== 'number' || typeof opened.refSeq !== 'number') {
        throw new Error('appealJudgment: gov_open_case answered without the case');
    }

    // Government switched off between the read and the open: this hearing is stamped like the rest (never fails).
    await stampIfSwitchedOff(organizationId);
    await noticeCaseAppealed(organizationId, opened.caseId, j.id, [...(await firstSigners(organizationId, j)), ...(isId(otherSide) ? [otherSide] : [])], actorId);
    await noticeTurn(organizationId, opened.caseId, actorId);
    // The appeal's case opened and the first judgment appealed.
    relayCase(organizationId, { id: opened.caseId, hearing_closed: r.hearing_closed });
    relayJudgment(organizationId, j.id, r.hearing_closed);
    return { caseId: opened.caseId, ref: caseRef(opened.refYear, opened.refSeq), mode: r.mode, benchSize: BENCH_SIZES[r.mode] };
}

/**
 * An appeal lapsed against a first judgment adverse to the accused (gov_lapse_case; replaced, "Lapsed on appeal; not
 * proven") undoes that judgment as a replacing appeal would. It writes the undo rows on the lapsed judgment once
 * (idempotent on their item keys) and carries them out. `actorId` is whom the undo is attributed to (default: the first
 * judgment's drafter). Answers null when the judgment is no such lapse.
 */
export async function undoByLapsedAppeal(organizationId: string, judgmentId: string, opts: { actorId?: number } = {}): Promise<CarryOutAnswer | null> {
    if (!organizationId) throw new Error('undoByLapsedAppeal: organizationId is required');
    if (!isCaseUuid(judgmentId)) return null;
    const { data, error } = await supabase.from('government_judgments').select('id, case_id, state, lapsed, appeal_outcome')
        .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
    if (error) throw new Error(`undoByLapsedAppeal: ${error.code ?? 'read failed'}`);
    const lapse = data as { case_id: string; state: string; lapsed: boolean | null; appeal_outcome: string | null } | null;
    if (!lapse || lapse.state !== 'entered' || lapse.lapsed !== true || lapse.appeal_outcome !== 'replaced') return null;
    const { data: c, error: caseError } = await supabase.from('government_cases').select('basis, appeal_of_judgment_id')
        .eq('organization_id', organizationId).eq('id', lapse.case_id).maybeSingle();
    if (caseError) throw new Error(`undoByLapsedAppeal: ${caseError.code ?? 'read failed'}`);
    const appealOf = (c as { basis: string; appeal_of_judgment_id: string | null } | null);
    if (!appealOf || appealOf.basis !== 'appeal' || typeof appealOf.appeal_of_judgment_id !== 'string') return null;
    const firstId = appealOf.appeal_of_judgment_id;
    let by = opts.actorId;
    if (!isId(by)) {
        const { data: f, error: firstError } = await supabase.from('government_judgments').select('drafted_by')
            .eq('organization_id', organizationId).eq('id', firstId).maybeSingle();
        if (firstError) throw new Error(`undoByLapsedAppeal: ${firstError.code ?? 'read failed'}`);
        by = (f as { drafted_by: number | null } | null)?.drafted_by ?? undefined;
    }
    if (!isId(by)) {
        log.warn('justice: a lapsed appeal has nobody to undo the first judgment in the name of', { organizationId, judgmentId });
        return null;
    }
    const lines = await appealUndoLines(organizationId, firstId, (rowId) => `lapse-undo-${rowId}`);
    const written = new Set((await judgmentRows(organizationId, judgmentId)).map((row) => row.item_key));
    for (const l of lines.filter((x) => !written.has(x.item.key))) {
        const { error: insertError } = await supabase.from('sanction_actions').insert({
            organization_id: organizationId, target_user_id: l.item.targetUserId, source: 'judgment', hr_case_id: null, judgment_id: judgmentId,
            item_key: l.item.key, kind: l.item.kind, mode: 'does', state: 'due', params: l.item.params, undoes_action_id: l.undoesActionId, created_by: by,
        });
        // Another run wrote it first (the item key is unique per judgment).
        if (insertError && insertError.code !== '23505') throw new Error(`undoByLapsedAppeal: ${insertError.code ?? 'write failed'}`);
    }
    return carryOutJudgment(organizationId, judgmentId, { actorId: by });
}
