import type { TransferLeadStage, TransferLeadView } from '../../../../lib/peopleOpsReads';
import { transferLeadDecisions, type Decision } from './caseFileModel';
import { dueLine, type NowView } from './caseProcedure';

/**
 * A unit lead's view of a transfer's case file, pure: the transfer's three steps (Losing unit, Joining unit, People Ops) as a
 * checklist in direction C's language, each with where it stands in words, the due date on the open lead stage, the Now box's
 * line, and the two acts on the viewer's own open step. Only what TransferLeadView carries: never an owner, a tier, the log
 * or anyone's reason. A lead stage is said in its unit's voice ("Squad endorsed it", "Waiting on Squad's answer"): the view
 * never says who answered for the unit, and a unit with no live lead has its stage answered by People Ops
 * (lib/db/transfers.ts ownerOf), so naming "the lead of Squad" would name someone who may not exist.
 */

export type LeadStepKey = 'losing' | 'gaining' | 'post';
/** `skipped`: the member had no unit, so no lead answers there; `ahead`: not reached (yet, or after a decline, ever). */
export type LeadStepState = 'done' | 'now' | 'ahead' | 'declined' | 'skipped';

export interface LeadStep {
    key: LeadStepKey;
    label: string;
    state: LeadStepState;
    /** The step's tag: Endorsed, Declined, Now, Next, Last, No unit or Not reached. */
    tag: string;
    /** Where it stands, in one line. */
    line: string;
    /** The open lead stage's due date ("Answer due 14 Dec · 3 days left"); null on any other step. */
    due: { text: string; overdue: boolean } | null;
    /** The viewer answers this step now (their unit's, open). */
    yours: boolean;
}

export const LEAD_STEP_LABELS: Readonly<Record<LeadStepKey, string>> = Object.freeze({
    losing: 'Losing unit', gaining: 'Joining unit', post: 'People Ops',
});

/** The lead's acts, drawn on their open step only. */
export const LEAD_ENDORSE_LABEL = 'Endorse transfer';
export const LEAD_DECLINE_LABEL = 'Decline';
/** A lead's own decline, said on the page it was made on (the case is decided, so no read of it answers them again). */
export const LEAD_DECLINED_BY_YOU = 'You declined it.';

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** The unit by its name, or the side's words where it has no name to give. */
const unitWords = (unit: string | null, side: 'losing' | 'joining'): string => unit ?? `the ${side} unit`;
const possessive = (words: string): string => (words.endsWith('s') ? `${words}'` : `${words}'s`);

/**
 * The view as it stands once this lead declined their stage here: that stage declined, nothing open, no due date. The page
 * draws it in place of a re-read, which would find the case decided (no lead reads a decided transfer: the ONE 404).
 */
export function declinedHere(v: TransferLeadView, stage: TransferLeadStage): TransferLeadView {
    const stages = stage === 'losing' ? { ...v.stages, losing: 'declined' as const } : { ...v.stages, gaining: 'declined' as const };
    return { ...v, stages: { ...stages, peopleOps: 'not_yet' }, answers: null, dueAt: null };
}

/** The steps, in order, as this lead reads them. `now` for the due date's words; `byYou`: the stage this lead declined here. */
export function leadStepsOf(v: TransferLeadView, now: number, byYou: TransferLeadStage | null = null): LeadStep[] {
    const losingUnit = unitWords(v.fromUnit, 'losing');
    const joiningUnit = unitWords(v.toUnit, 'joining');
    const declined = v.stages.losing === 'declined' || v.stages.gaining === 'declined';
    const due = (): LeadStep['due'] => {
        const text = dueLine(v.dueAt, now, 'Answer due');
        if (text === null || v.dueAt === null) return null;
        return { text, overdue: now > Date.parse(v.dueAt) };
    };
    const notReached = { state: 'ahead' as const, tag: 'Not reached', line: "A unit declined it, so it won't reach this step." };
    const declinedLine = (stage: TransferLeadStage, unit: string) => (byYou === stage ? LEAD_DECLINED_BY_YOU : `${cap(unit)} declined it.`);

    const losing: LeadStep = { key: 'losing', label: LEAD_STEP_LABELS.losing, due: null, yours: false, ...(
        v.stages.losing === 'none' ? { state: 'skipped' as const, tag: 'No unit', line: "They weren't in a unit, so no lead answers here." }
            : v.stages.losing === 'endorsed' ? { state: 'done' as const, tag: 'Endorsed', line: `${cap(losingUnit)} endorsed it.` }
                : v.stages.losing === 'declined' ? { state: 'declined' as const, tag: 'Declined', line: declinedLine('losing', losingUnit) }
                    : { state: 'now' as const, tag: 'Now', line: v.answers === 'losing' ? 'Waiting on you.' : `Waiting on ${possessive(losingUnit)} answer.` }
    ) };
    if (losing.state === 'now') { losing.due = due(); losing.yours = v.answers === 'losing'; }

    const losingAnswered = v.stages.losing === 'none' || v.stages.losing === 'endorsed';
    const gaining: LeadStep = { key: 'gaining', label: LEAD_STEP_LABELS.gaining, due: null, yours: false, ...(
        v.stages.gaining === 'endorsed' ? { state: 'done' as const, tag: 'Endorsed', line: `${cap(joiningUnit)} endorsed it.` }
            : v.stages.gaining === 'declined' ? { state: 'declined' as const, tag: 'Declined', line: declinedLine('gaining', joiningUnit) }
                : declined ? notReached
                    : losingAnswered ? { state: 'now' as const, tag: 'Now', line: v.answers === 'gaining' ? 'Waiting on you.' : `Waiting on ${possessive(joiningUnit)} answer.` }
                        : { state: 'ahead' as const, tag: 'Next', line: `${cap(joiningUnit)} answers once ${losingUnit} has.` }
    ) };
    if (gaining.state === 'now') { gaining.due = due(); gaining.yours = v.answers === 'gaining'; }

    const post: LeadStep = { key: 'post', label: LEAD_STEP_LABELS.post, due: null, yours: false, ...(
        v.stages.peopleOps === 'waiting' ? { state: 'now' as const, tag: 'Now', line: 'Both units endorsed it. People Ops posts the move or declines it.' }
            : declined ? notReached
                : { state: 'ahead' as const, tag: 'Last', line: 'People Ops posts the move once both units have endorsed it.' }
    ) };
    return [losing, gaining, post];
}

/** The Now box: the step it is at, whose move it is, and the open lead stage's due date. `byYou` as leadStepsOf's. */
export function leadNowOf(v: TransferLeadView, steps: readonly LeadStep[], byYou: TransferLeadStage | null = null): NowView {
    const base: NowView = { step: 'Now', prefix: '', userId: null, name: null, suffix: '', due: null, overdue: false };
    const at = steps.findIndex((s) => s.state === 'now');
    const step = steps[at];
    if (!step) {
        const which = steps.find((s) => s.state === 'declined');
        if (which && which.key === byYou) return { ...base, step: 'Declined', prefix: LEAD_DECLINED_BY_YOU };
        const by = which?.key === 'gaining' ? unitWords(v.toUnit, 'joining') : unitWords(v.fromUnit, 'losing');
        return { ...base, step: 'Declined', prefix: `${cap(by)} declined it.` };
    }
    const head = { ...base, step: `Now · step ${at + 1} of ${steps.length}` };
    if (step.key === 'post') return { ...head, prefix: 'With People Ops, to post the move or decline it' };
    const due = step.due ? { due: step.due.text, overdue: step.due.overdue } : {};
    if (step.yours) return { ...head, prefix: 'Your move: endorse or decline', ...due };
    return { ...head, prefix: `Waiting on ${possessive(step.key === 'losing' ? unitWords(v.fromUnit, 'losing') : unitWords(v.toUnit, 'joining'))} answer`, ...due };
}

/** The two acts on the viewer's own open step (caseFileModel's transferLeadDecisions, the full file's too). */
export function leadActsOf(stage: TransferLeadStage): Decision[] {
    return transferLeadDecisions(stage);
}
