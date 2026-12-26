import { DECISION_WORDS_MAX, REPORT_WAITING_STATUSES } from '../../../../lib/marketplace';
import { count, spanWords } from '../shared/marketWords';

/**
 * The org's report desk (Marketplace 1k, "Reported listings"), the pure parts. The desk is `marketplace:admin`'s, never a
 * Client's (the dispatcher and the db layer refuse the Client role by id), and works while the Marketplace is off (live
 * work). Reads `report_desk` (the org's own queue, oldest first, no reporter ever: the reporter's words and a count of
 * the reports waiting on the listing); acts through `put_under_review`, `decide_report` (Leave up, Take down, Fix it,
 * each in words the reporter reads, 1 to 1,000 once trimmed) and `escalate_report` (Send to the platform, in words, once
 * and one way). A contract report opens its contract and its conversation read-only (`report_contract_view`, no money
 * state).
 *
 * The wire shapes mirror lib/db/marketplace/moderation.ts (DeskRow, ReportedContractView); the browser never imports the
 * server's code, so they are restated here and checked before they are drawn.
 */

export type DeskFilter = 'waiting' | 'decided';
export const DESK_FILTER_WORDS: Readonly<Record<DeskFilter, string>> = Object.freeze({ waiting: 'Waiting', decided: 'Decided' });

export interface DeskListing {
    id: string; title: string; kind: string; listingType: string; byOrg: boolean;
    ownerId: number | null; status: string; hidden: boolean; takenDown: boolean;
    waitingReports: number;
}
export interface DeskReport {
    reportId: number;
    status: string;
    reason: string;
    details: string | null;
    filedAt: string;
    decidedAt: string | null;
    decisionWords: string | null;
    listing: DeskListing | null;
    contract: { id: string; title: string; status: string; reference: string } | null;
}
export interface DeskPage { reports: DeskReport[]; next: number | null }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';

/** The desk read's answer checked before it is drawn; anything else is a read that failed. */
export function landDesk(raw: unknown): DeskPage | null {
    if (!isObj(raw) || !Array.isArray(raw.reports)) return null;
    const ok = raw.reports.every((r) => isObj(r) && typeof r.reportId === 'number' && typeof r.status === 'string' && typeof r.filedAt === 'string');
    if (!ok) return null;
    const next = typeof raw.next === 'number' ? raw.next : null;
    return { reports: raw.reports as DeskReport[], next };
}

export const deskPayload = (filter: DeskFilter, after: number | null): Record<string, unknown> =>
    (after !== null ? { status: filter, after } : { status: filter });

export const isWaiting = (status: string): boolean => (REPORT_WAITING_STATUSES as readonly string[]).includes(status);

/** A report's state as the desk says it. */
export const REPORT_STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({
    open: 'Waiting', reviewing: 'Under review', actioned: 'Acted on', dismissed: 'Left up',
});
export const reportStatusWord = (status: string): string => REPORT_STATUS_WORDS[status] ?? 'Unknown';

/** The acts on a report: a decision in words, under review (no words), or sent to the platform (in words, one way). */
export type Decision = 'leave_up' | 'take_down' | 'fix';
export type DeskAct = Decision | 'review';

export interface DeskActChoice {
    act: DeskAct;
    label: string;
    /** Words are required before it is sent (every act but Under review). */
    needsWords: boolean;
    tone: 'primary' | 'danger' | 'ghost';
}

/**
 * The acts the desk's writers accept on this report, and only those: none once it is decided; Under review only while it
 * is open; on a listing report Leave up, Take down and Fix it; on a contract report (no listing to change) its two closes,
 * the same writer's leave_up and fix; Send to the platform while it waits. `own`: the viewer's own listing, which someone
 * else leaves up or fixes (lib/ownRecord.ts).
 */
export function actsFor(r: Pick<DeskReport, 'status' | 'listing' | 'contract'>, own = false): DeskActChoice[] {
    if (!isWaiting(r.status)) return [];
    const out: DeskActChoice[] = [];
    if (r.contract !== null && r.listing === null) {
        out.push({ act: 'leave_up', label: 'Close, no action', needsWords: true, tone: 'ghost' });
        out.push({ act: 'fix', label: 'Close, acted on', needsWords: true, tone: 'primary' });
    } else {
        if (!own) out.push({ act: 'leave_up', label: 'Leave up', needsWords: true, tone: 'ghost' });
        out.push({ act: 'take_down', label: 'Take down', needsWords: true, tone: 'danger' });
        if (!own) out.push({ act: 'fix', label: 'Fix it', needsWords: true, tone: 'primary' });
    }
    if (r.status === 'open') out.push({ act: 'review', label: 'Under review', needsWords: false, tone: 'ghost' });
    return out;
}

/** The acts that decide a report (1k's Decision column); Under review and Send to the platform sit beside them as links. */
export const isDecision = (act: DeskAct): act is Decision => act === 'leave_up' || act === 'take_down' || act === 'fix';

/** 1k tones a report's reason: the harms to a trader (a scam, real-money trading, a rigged price) in the risk tone. */
const RISK_REASONS: ReadonlySet<string> = new Set(['scam', 'rmt_violation', 'price_manipulation']);
export const reasonTone = (reason: string): 'risk' | 'mute' => (RISK_REASONS.has(reason) ? 'risk' : 'mute');

/**
 * What an act does to the listing, said before it is sent; a contract report's closes change no listing and say nothing.
 * A fix says a category may be picked only where the picker is drawn (`categoryOffered`; not while the module is off).
 */
export function actSays(act: DeskAct, contractReport: boolean, categoryOffered = true): string | null {
    if (contractReport) return act === 'review' ? 'Marked under review while you decide.' : null;
    switch (act) {
        case 'leave_up': return 'The listing is shown again.';
        case 'take_down': return 'The listing closes. Its owner cannot reopen it.';
        case 'fix': return categoryOffered ? 'The listing is shown again, in a new category if you pick one.' : 'The listing is shown again.';
        case 'review': return 'The listing is hidden while you decide. Its live contracts carry on.';
        default: return null;
    }
}

/** Why the words cannot be sent yet; null when they can. Asked before anything is sent, as the server asks. */
export function wordsProblem(words: string): string | null {
    const t = words.trim();
    if (t.length === 0) return 'Write the words the reporter will read.';
    if (t.length > DECISION_WORDS_MAX) return `At most ${count(DECISION_WORDS_MAX)} characters.`;
    return null;
}

/** The writer and payload for an act. */
export function actCall(act: DeskAct, reportId: number, words: string, categoryId: number | null): { action: string; payload: Record<string, unknown> } {
    if (act === 'review') return { action: 'marketplace:put_under_review', payload: { reportId } };
    const payload: Record<string, unknown> = { reportId, decision: act, words: words.trim() };
    if (act === 'fix' && categoryId !== null) payload.categoryId = categoryId;
    return { action: 'marketplace:decide_report', payload };
}

/** "Waiting 4h" since it was filed; nothing said for a date that could not be read. */
export function waitingWords(filedAt: string, now: number): string | null {
    const t = Date.parse(filedAt);
    return Number.isNaN(t) ? null : spanWords(now - t);
}
export function waitingDays(filedAt: string, now: number): number {
    const t = Date.parse(filedAt);
    return Number.isNaN(t) ? 0 : Math.max(0, Math.floor((now - t) / 86_400_000));
}

/** "2 reports": how many wait on this desk naming the listing; a count, never who. */
export const reportsWord = (n: number): string => `${count(n)} ${n === 1 ? 'report' : 'reports'}`;

// ── A contract report, read-only (report_contract_view) ─────────────────────────────────────────

export interface ReportedSide { memberId: number | null; isOrg: boolean; orgId: string | null }
export interface ReportedContract {
    reportId: number;
    contract: {
        id: string; reference: string; title: string; kind: string; status: string; quantity: number | null;
        agreedPriceUec: number | null; termsNote: string | null; listingId: string | null;
        seller: ReportedSide; buyer: ReportedSide;
        proposedById: number | null; proposedAt: string; acceptedAt: string | null; deliveredAt: string | null;
        completedAt: string | null; cancelledAt: string | null; cancelReason: string | null;
    };
    stages: Array<{ id: number; sortOrder: number; quantity: number | null; amountUec: number | null; deliveredAt: string | null; receivedAt: string | null }>;
    milestones: Array<{ id: number; sortOrder: number; title: string; description: string | null; completedAt: string | null }>;
    acts: Array<{ id: number; orgId: string; actorId: number | null; side: string; asOrg: boolean; act: string; stageId: number | null; at: string }>;
    messages: Array<{ id: number; orgId: string; authorId: number | null; body: string; at: string }>;
    nextMessage: number | null;
}

/** The contract read's answer checked before it is drawn. It carries no money state, and none is drawn. */
export function landReportedContract(raw: unknown): ReportedContract | null {
    if (!isObj(raw) || !isObj(raw.contract)) return null;
    const c = raw.contract;
    const ok = typeof c.id === 'string' && typeof c.reference === 'string' && isObj(c.seller) && isObj(c.buyer)
        && Array.isArray(raw.stages) && Array.isArray(raw.milestones) && Array.isArray(raw.acts) && Array.isArray(raw.messages);
    return ok ? raw as unknown as ReportedContract : null;
}

/** An act as the contract's record says it. */
export const ACT_WORDS: Readonly<Record<string, string>> = Object.freeze({
    proposed: 'Proposed', accepted: 'Accepted', stage_delivered: 'Delivered a stage', stage_received: 'Received a stage',
    received: 'Confirmed received', cancelled: 'Ended it early', rated: 'Rated',
});
export const actWord = (act: string): string => ACT_WORDS[act] ?? 'Acted';
