import { COURT_FROM_STAGES, COURT_LADDER_STAGE, UPHELD_OUTCOMES } from '../../../../lib/peopleOps';
import { DISPUTE_DAYS } from '../../../../lib/justice';
import { PEOPLE_OPS_CASEWORK_PERMISSION } from '../../../../lib/peopleOpsContract';

/**
 * The court's two verbs in People Ops' case file: Refer to the court on the rail (`caseRailActions`) and the subject's
 * Dispute in the finding (`findingActions`). Pure: no React. These are the facts the screen holds BEFORE it asks the
 * server; the verb itself is offered only on the server's own forecast (`gov:preview_case`), and `gov:refer_case` decides
 * again every time.
 */

const DAY_MS = 86_400_000;

/** What the screen knows of Justice: Government's switch, a Client, and the bundle's `mayRefer` (null: not read yet). */
export interface CourtGate {
    governmentsEnabled?: boolean;
    isClient?: boolean;
    government?: { justice?: { mayRefer?: boolean | null } };
}

/** Justice may be on: Government on, never a Client, and the bundle has not said the mode is Off (unread asks the server). */
export const justiceMayBeOn = (gate: CourtGate): boolean =>
    gate.governmentsEnabled === true && gate.isClient !== true && gate.government?.justice?.mayRefer !== false;

/**
 * Refer to the court, before the forecast: an open conduct case at a stage the court takes it from (not with the court
 * already), that this caseworker may write (casework, full and writable access; the server also refuses a recused or
 * overriding reader), while Justice may be on.
 */
export function mayAskToRefer(
    f: { kind: string; outcome: string | null; ladderStage: string | null },
    canWrite: boolean,
    can: (permission: string) => boolean,
    gate: CourtGate,
): boolean {
    return justiceMayBeOn(gate) && canWrite && can(PEOPLE_OPS_CASEWORK_PERMISSION)
        && f.kind === 'conduct' && f.outcome === null && f.ladderStage !== COURT_LADDER_STAGE
        && (COURT_FROM_STAGES as readonly (string | null)[]).includes(f.ladderStage);
}

/** When the Dispute window shuts: `decided_at` + 14 days; null when the finding has no decision date. */
export function disputeClosesAt(decidedAt: string | null): number | null {
    const at = decidedAt ? Date.parse(decidedAt) : NaN;
    return Number.isFinite(at) ? at + DISPUTE_DAYS * DAY_MS : null;
}

/** The subject's Dispute, before the forecast: their upheld finding, inside its 14 days, while Justice may be on. */
export function mayAskToDispute(f: { kind: string; outcome: string | null; decidedAt: string | null }, nowMs: number, gate: CourtGate): boolean {
    const closes = disputeClosesAt(f.decidedAt);
    return justiceMayBeOn(gate) && f.kind === 'conduct'
        && (UPHELD_OUTCOMES as readonly (string | null)[]).includes(f.outcome)
        && closes !== null && nowMs <= closes;
}

/**
 * The member's Dispute from their own record (the Conduct card's `conductActions` slot), before the forecast: only an
 * entry the server marked disputable on the member's own record (`disputeClosesAt`: a People Ops finding about them that
 * still stands, upheld, decided inside DISPUTE_DAYS; never a Commendation, a hand-written entry or a judgment's), not
 * under a Dispute that is heard or was heard (a withdrawn one may be brought again), before that mark's close, while
 * Justice may be on. Nothing else is asked, so the court never refuses (and audits) a question the record could answer.
 * The server's forecast then decides.
 */
export function mayAskToDisputeEntry(
    e: { disputeClosesAt?: string; judgment?: unknown; disputed?: { state: string } },
    nowMs: number,
    gate: CourtGate,
): boolean {
    const closes = typeof e.disputeClosesAt === 'string' ? Date.parse(e.disputeClosesAt) : NaN;
    return justiceMayBeOn(gate) && !e.judgment && (!e.disputed || e.disputed.state === 'withdrawn')
        && Number.isFinite(closes) && nowMs <= closes;
}

/** "5 days left", "1 day left", "Closes today". */
export function disputeLeftWords(closesAtMs: number, nowMs: number): string {
    const left = Math.ceil((closesAtMs - nowMs) / DAY_MS);
    return left <= 1 ? (left === 1 ? '1 day left' : 'Closes today') : `${left} days left`;
}

/** The forecast or the refusal `gov:preview_case` answered, in its words; anything else is a check that failed. */
export type CourtForecast =
    | { status: 'forecast'; words: string; closesAt?: number }
    | { status: 'refused'; words: string };

export function landCourtForecast(raw: unknown): CourtForecast | null {
    if (!raw || typeof raw !== 'object') return null;
    const p = raw as { forecast?: unknown; refusal?: unknown };
    if (p.refusal && typeof p.refusal === 'object' && typeof (p.refusal as { words?: unknown }).words === 'string') {
        return { status: 'refused', words: (p.refusal as { words: string }).words };
    }
    if (typeof p.forecast !== 'string' || p.forecast === '') return null;
    // A Dispute's window, as the server worked it out; absent for every other basis.
    const raw2 = (p as { disputeClosesAt?: unknown }).disputeClosesAt;
    const closes = typeof raw2 === 'string' ? Date.parse(raw2) : NaN;
    return Number.isFinite(closes) ? { status: 'forecast', words: p.forecast, closesAt: closes } : { status: 'forecast', words: p.forecast };
}
