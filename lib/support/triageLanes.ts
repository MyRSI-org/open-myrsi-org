// One row of `support_triage` (Member reports' three lanes, 26h) and the read it comes in. Import-free and shared:
// lib/db/support/queue.ts builds these rows, the browser lands them (`landTriageRead`), so the two never drift. The browser trusts
// nothing it is sent: a lane holding a row that does not fit is a failed read, never a shorter lane.
import { SUPPORT_LANES, type SupportLane } from './vocabulary.js';

export interface TriageLaneRow {
    id: string;
    kind: 'bug' | 'ask';
    lane: SupportLane;
    words: string;
    whatInstead: string | null;
    screen: string | null;
    blocking: boolean;
    reporterId: number | null;
    createdAt: string;
    lastMovedAt: string;
    /** Nobody in the org has acted on it yet. */
    untouched: boolean;
    /** The seven-day valve was offered: the reporter may send it to the platform themselves while it stays untouched. */
    valveOffered: boolean;
    consoleLine: string | null;
    /** The first help answer for this screen, so it is offered before anything is escalated. */
    helpAnswerId: string | null;
    /** Every press: the reporter's own and each merged report's. */
    witnesses: number;
    /** The distinct members among them, and up to TRIAGE_WITNESS_IDS_MAX of their ids (the reporter first). */
    witnessMembers: number;
    witnessIds: number[];
    mergedCount: number;
    /**
     * A redacted picture rides with it that this triager is shown (support_report's screen rule, so the escalate tick is
     * never offered for a picture they cannot see). Never the picture itself.
     */
    hasFrame?: boolean;
    /**
     * The reporter's own name and picture, read for this row alone, so a reporter the triager's roster does not carry (a Client:
     * Clients are on no roster) is still named. Null for a reporter who was deleted.
     */
    reporter?: TriageReporter | null;
}

/** The reporter's display fields on their own report's row (MemberChip's `person`): nothing else of them. */
export interface TriageReporter { id: number; name: string; avatarUrl: string | null }

export interface LandedLane { rows: TriageLaneRow[]; next: string | null; saturated: boolean }
export type LandedTriage = Partial<Record<SupportLane, LandedLane>>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const strOrNull = (v: unknown): string | null | undefined => (v === null ? null : typeof v === 'string' ? v : undefined);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const memberId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** One row off the wire for `lane`, or null when it does not fit. */
export function landTriageRow(v: unknown, lane: SupportLane): TriageLaneRow | null {
    if (!isObj(v)) return null;
    const { id, kind, words } = v;
    if (typeof id !== 'string' || id === '' || (kind !== 'bug' && kind !== 'ask') || typeof words !== 'string' || v.lane !== lane) return null;
    // A lane holds its own kind: an ask only in Feature asks, a fault never there.
    if ((lane === 'ask') !== (kind === 'ask')) return null;
    const whatInstead = strOrNull(v.whatInstead);
    const screen = strOrNull(v.screen);
    const consoleLine = strOrNull(v.consoleLine);
    const helpAnswerId = strOrNull(v.helpAnswerId);
    if (whatInstead === undefined || screen === undefined || consoleLine === undefined || helpAnswerId === undefined) return null;
    if (v.reporterId !== null && !memberId(v.reporterId)) return null;
    if (!instant(v.createdAt) || !instant(v.lastMovedAt)) return null;
    if (!count(v.witnesses) || !count(v.witnessMembers) || !count(v.mergedCount)) return null;
    if (!Array.isArray(v.witnessIds) || !v.witnessIds.every(memberId)) return null;
    let reporter: TriageReporter | null = null;
    if (v.reporter !== undefined && v.reporter !== null) {
        const r = v.reporter;
        // The row's own reporter and nobody else: a person that is not this row's reporter fails the row.
        if (!isObj(r) || r.id !== v.reporterId || typeof r.name !== 'string' || r.name === '' || strOrNull(r.avatarUrl) === undefined) return null;
        reporter = { id: r.id as number, name: r.name, avatarUrl: r.avatarUrl as string | null };
    }
    return {
        id, kind, lane, words, whatInstead: kind === 'ask' ? whatInstead : null, screen, blocking: v.blocking === true,
        reporterId: v.reporterId as number | null, createdAt: v.createdAt, lastMovedAt: v.lastMovedAt,
        untouched: v.untouched === true, valveOffered: v.valveOffered === true, consoleLine, helpAnswerId,
        witnesses: v.witnesses, witnessMembers: v.witnessMembers, witnessIds: [...v.witnessIds] as number[], mergedCount: v.mergedCount, hasFrame: v.hasFrame === true,
        reporter,
    };
}

function landLane(raw: unknown, lane: SupportLane): LandedLane {
    if (!isObj(raw) || !Array.isArray(raw.rows) || !isObj(raw.meta)) throw new Error(`Member reports: ${lane} is not a lane`);
    const rows = raw.rows.map((r) => landTriageRow(r, lane));
    if (rows.some((r) => r === null)) throw new Error(`Member reports: a row of ${lane} could not be read`);
    const next = raw.next;
    if (next !== null && typeof next !== 'string') throw new Error('Member reports: not a cursor');
    return { rows: rows as TriageLaneRow[], next, saturated: raw.meta.saturated === true || next !== null };
}

/**
 * The read off the wire: every lane it names, each landed whole. `want` names the lanes it must hold (all three for the first
 * read, one for a lane's next page); a lane missing or unreadable throws, so the page says it could not load.
 */
export function landTriageRead(raw: unknown, want: readonly SupportLane[] = SUPPORT_LANES): LandedTriage {
    if (!isObj(raw) || !isObj(raw.supportTriage)) throw new Error('Member reports: not a read');
    const lanes = raw.supportTriage;
    const out: LandedTriage = {};
    for (const lane of want) out[lane] = landLane(lanes[lane], lane);
    return out;
}
