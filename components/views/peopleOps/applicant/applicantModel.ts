import type { StepRailStep } from '../../../shared/ui';

/**
 * The applicant's card over `hr:my_application`. The applicant reads four things and only four: their stage in the org's
 * own name (on a rail of the org's stages), who holds it, their place in the queue (a real number, or nothing), and if
 * declined the line written for them with the date they may apply again. Beside them, two states the server says in a
 * word and one verb (Withdraw). Never notes, a score, the sponsor, the tier or another applicant: the landing below keeps
 * nothing else, whatever the wire carries.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export interface MyApplicationView {
    id: string;
    /** The outcome's word or the stage's; drives which state the card is in. */
    status: string;
    stage: string | null;
    holder: string | null;
    queuePlace: number | null;
    declinedLine: string | null;
    reapplyAfter: string | null;
    stages: string[];
    waitingOnCapacity: boolean | null;
}

/** hr:my_application's answer, rebuilt field by field; null when they never applied or it is not an application. */
export function landMyApplication(v: unknown): MyApplicationView | null {
    if (!isObj(v) || typeof v.id !== 'string') return null;
    const place = typeof v.queuePlace === 'number' && Number.isInteger(v.queuePlace) && v.queuePlace > 0 ? v.queuePlace : null;
    return {
        id: v.id,
        status: str(v.status) ?? '',
        stage: str(v.stage),
        holder: str(v.holder),
        queuePlace: place,
        declinedLine: str(v.declinedLine),
        reapplyAfter: str(v.reapplyAfter),
        stages: Array.isArray(v.stages) ? v.stages.filter((s): s is string => typeof s === 'string' && s !== '') : [],
        waitingOnCapacity: typeof v.waitingOnCapacity === 'boolean' ? v.waitingOnCapacity : null,
    };
}

const DECIDED = new Set(['Accepted', 'Declined', 'Withdrawn', 'Closed']);

export type ApplicantState = 'open' | 'on_hold' | 'accepted' | 'declined' | 'withdrawn' | 'closed';
export function applicantState(a: MyApplicationView): ApplicantState {
    switch (a.status) {
        case 'Accepted': return 'accepted';
        case 'Declined': return 'declined';
        case 'Withdrawn': return 'withdrawn';
        case 'Closed': return 'closed';
        case 'On hold': return 'on_hold';
        default: return 'open';
    }
}

/** "1st", "2nd", "3rd", "4th", "11th", "22nd". */
export function ordinal(n: number): string {
    const tens = n % 100;
    const s = tens >= 11 && tens <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
    return `${n.toLocaleString('en-GB')}${s}`;
}

export const reapplyDate = (iso: string): string =>
    new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * The rail: the org's stages by their own names. An open application is on its stage; an accepted one has walked the
 * rail to its end. One that ended without them (declined, withdrawn, closed) draws no rail: it never reached the stages
 * past its own, and 6b says a decline in its own panel. Null too when the org's stages are not known (the card says the
 * stage in words alone).
 */
export function railOf(a: MyApplicationView): { steps: StepRailStep[]; current: string; done: string[] } | null {
    if (a.stages.length === 0) return null;
    const state = applicantState(a);
    const keys = a.stages.map((_, i) => String(i));
    if (DECIDED.has(a.status)) {
        if (state !== 'accepted') return null;
        return { steps: a.stages.map((label, i) => ({ key: keys[i], label })), current: keys[keys.length - 1], done: keys };
    }
    const at = a.stage === null ? -1 : a.stages.indexOf(a.stage);
    if (at < 0) return null;
    return { steps: a.stages.map((label, i) => ({ key: keys[i], label })), current: keys[at], done: keys.slice(0, at) };
}

/** Who holds it, as the card says it: "Rhea Voss is reading it." or that nobody has picked it up yet. */
export function holderWords(a: MyApplicationView): string | null {
    const state = applicantState(a);
    if (state !== 'open' && state !== 'on_hold') return null;
    return a.holder ? `${a.holder} is reading it.` : 'Nobody has picked it up yet.';
}

/** May they apply again now? A decision with no date still to wait, or a withdrawal. */
export function mayApplyAgain(a: MyApplicationView, now: number): boolean {
    const state = applicantState(a);
    if (state === 'withdrawn' || state === 'closed') return true;
    if (state !== 'declined') return false;
    return !a.reapplyAfter || Date.parse(a.reapplyAfter) <= now;
}
