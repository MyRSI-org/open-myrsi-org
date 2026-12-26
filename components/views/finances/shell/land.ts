import type { DepositTarget, FinanceBlock, FinanceBooksSummary, FinanceDeskForMember, FinanceMy, FinancePosition, FinanceTreasurers, LedgerEntryPage, LedgerPage, LedgerSearchGap } from '../../../../types';
import { pickListMeta } from '../../../../lib/listMeta';
import type { AltEntryCount, FinanceCheckAlt, FinanceChecks, FinanceDriftSummary, TreasuryStatement } from '../../../../lib/treasuryStatements';

/**
 * The treasury reads off the wire, or null. A body of the wrong shape is a failed read, never a partial one: a figure
 * is drawn only from a block that says `ok`.
 */
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A block is `{ state: 'ok', data }` or `{ state: 'unavailable' }`; anything else reads as unavailable. */
export function blockOf<T>(v: unknown, check: (data: unknown) => data is T): FinanceBlock<T> {
    if (isRecord(v) && v.state === 'ok' && check(v.data)) return { state: 'ok', data: v.data };
    return { state: 'unavailable' };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => isRecord(v);

export function landPosition(raw: unknown): FinancePosition | null {
    if (!isRecord(raw)) return null;
    const keys = ['held', 'committed', 'available', 'depositsWaiting', 'whereItWent', 'thirtyDayNet', 'comb'] as const;
    if (!keys.every((k) => isRecord(raw[k]))) return null;
    return {
        held: blockOf(raw.held, (d): d is { total: number; accounts: [] } => isObj(d) && isNum(d.total) && Array.isArray(d.accounts)),
        committed: blockOf(raw.committed, (d): d is { total: number; lines: [] } => isObj(d) && isNum(d.total) && Array.isArray(d.lines)),
        available: blockOf(raw.available, isNum),
        depositsWaiting: blockOf(raw.depositsWaiting, (d): d is { amount: number; entries: number; oldest: string | null } => isObj(d) && isNum(d.amount) && isNum(d.entries)),
        whereItWent: blockOf(raw.whereItWent, (d): d is { since: string; lines: [] } => isObj(d) && Array.isArray(d.lines)),
        thirtyDayNet: blockOf(raw.thirtyDayNet, isNum),
        comb: blockOf(raw.comb, (d): d is { weeks: [] } => isObj(d) && Array.isArray(d.weeks)),
    } as FinancePosition;
}

/**
 * Summary only's figures, block by block. A block of the wrong shape is unavailable, never a zero; a whole summary
 * of the wrong shape is unavailable too. Null: this reader is not under Summary only.
 */
export function landBooksSummary(raw: unknown): FinanceBlock<FinanceBooksSummary> | null {
    if (raw === null || raw === undefined) return null;
    return blockOf(raw, (d): d is FinanceBooksSummary => isObj(d)
        && ['held', 'committed', 'available', 'whereItWent', 'thirtyDayNet', 'comb', 'otherEntries'].every((k) => isRecord(d[k])));
}

const landEntryPage = (raw: unknown): LedgerEntryPage | null => (isRecord(raw) && Array.isArray(raw.entries) && isNum(raw.total)
    ? { entries: raw.entries as LedgerEntryPage['entries'], total: Math.max(raw.total, raw.entries.length) }
    : null);

/** The desk for one member. Both lists or a failed read; a meta that is not one is null. */
export function landDeskMember(raw: unknown): (Omit<FinanceDeskForMember, 'deskPendingMeta' | 'deskReceivablesMeta'> & { deskPendingMeta: FinanceDeskForMember['deskPendingMeta'] | null; deskReceivablesMeta: FinanceDeskForMember['deskReceivablesMeta'] | null }) | null {
    if (!isRecord(raw)) return null;
    const deskPending = landEntryPage(raw.deskPending);
    const deskReceivables = landEntryPage(raw.deskReceivables);
    if (!deskPending || !deskReceivables) return null;
    return { deskPending, deskReceivables, deskPendingMeta: pickListMeta(raw.deskPendingMeta), deskReceivablesMeta: pickListMeta(raw.deskReceivablesMeta) };
}

type TreasurersData = Extract<FinanceTreasurers['treasurers'], { state: 'ok' }>['data'];
const isTreasurers = (d: unknown): d is TreasurersData => isObj(d) && Array.isArray(d.people) && typeof d.more === 'boolean'
    && d.people.every((p) => isObj(p) && isNum(p.id) && typeof p.name === 'string');

/** Who keeps the treasury. A block of the wrong shape is unavailable, which the screen never draws as nobody. */
export function landTreasurers(raw: unknown): FinanceTreasurers | null {
    return isRecord(raw) && isRecord(raw.treasurers) ? { treasurers: blockOf(raw.treasurers, isTreasurers) } : null;
}

/** Each block lands on its own: one that failed never takes the others with it. */
export function landChecks(raw: unknown): FinanceChecks | null {
    if (!isRecord(raw) || !isRecord(raw.alts) || !isRecord(raw.drift) || !isRecord(raw.reviews)) return null;
    return {
        alts: blockOf(raw.alts, (d): d is FinanceCheckAlt[] => Array.isArray(d)),
        drift: blockOf(raw.drift, (d): d is FinanceDriftSummary => isObj(d) && Array.isArray(d.accounts) && isNum(d.total) && isNum(d.checked)
            && (d.verdict === 'agree' || d.verdict === 'drift' || d.verdict === 'unchecked')),
        reviews: blockOf(raw.reviews, (d): d is { count: number; items: TreasuryStatement[] } => isObj(d) && isNum(d.count) && Array.isArray(d.items)),
    };
}

export function landStatement(raw: unknown): TreasuryStatement | null {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.gameHandle !== 'string') return null;
    if (!isNum(raw.ledgerTotal) || !isNum(raw.typedTotal) || !isNum(raw.difference) || !isNum(raw.entryCount)) return null;
    return raw as unknown as TreasuryStatement;
}

export function landAltEntries(raw: unknown): AltEntryCount | null {
    return isRecord(raw) && typeof raw.handleKey === 'string' && isNum(raw.entries) ? { handleKey: raw.handleKey, entries: raw.entries } : null;
}

export function landLedgerPage(raw: unknown): LedgerPage | null {
    if (!isRecord(raw) || !Array.isArray(raw.entries) || !isNum(raw.total)) return null;
    if (raw.order !== 'created' && raw.order !== 'booking') return null;
    const next = isRecord(raw.next) && typeof raw.next.before === 'string' && typeof raw.next.beforeId === 'string' ? raw.next as unknown as LedgerPage['next'] : null;
    return {
        entries: raw.entries as LedgerPage['entries'],
        total: Math.max(raw.total, raw.entries.length),
        next,
        partners: Array.isArray(raw.partners) ? raw.partners as LedgerPage['partners'] : [],
        order: raw.order,
        balanceAfter: isRecord(raw.balanceAfter) ? raw.balanceAfter as Record<string, number> : undefined,
        search: landSearch(raw.search),
    };
}

/**
 * The search a page answered. A malformed one is read as partial and not the desk's: the page then says "some entries
 * could not be searched", never a confident "nothing matches". Only the gaps the screen knows are kept.
 */
function landSearch(raw: unknown): LedgerPage['search'] {
    if (!isRecord(raw) || typeof raw.q !== 'string') return undefined;
    const partial = raw.partial !== false;
    const gaps = Array.isArray(raw.gaps) ? raw.gaps.filter((g): g is LedgerSearchGap => g === 'names' || g === 'reads' || g === 'operations') : [];
    return { q: raw.q, partial, everything: raw.everything === true, ...(partial ? { gaps } : {}) };
}

export function landMy(raw: unknown): FinanceMy | null {
    if (!isRecord(raw)) return null;
    const targets = raw.depositTargets === null ? null : blockOf(raw.depositTargets, (d): d is DepositTarget[] => Array.isArray(d));
    return {
        owedToMe: blockOf(raw.owedToMe, (d): d is { amount: number; entries: number; latestAt: string | null } => isObj(d) && isNum(d.amount)),
        paidIn: blockOf(raw.paidIn, (d): d is { amount: number; entries: number } => isObj(d) && isNum(d.amount)),
        waiting: blockOf(raw.waiting, (d): d is { claims: { amount: number; entries: number }; requests: { amount: number; entries: number }; oldest: string | null } => isObj(d) && isObj(d.claims)),
        entries: blockOf(raw.entries, (d): d is { rows: []; total: number; next: null } => isObj(d) && Array.isArray(d.rows)),
        depositTargets: targets,
        confirmers: blockOf(raw.confirmers, isNum),
        ledgerOpenToMembers: blockOf(raw.ledgerOpenToMembers, (d): d is boolean => typeof d === 'boolean'),
        referenceSlug: typeof raw.referenceSlug === 'string' && raw.referenceSlug.trim() ? raw.referenceSlug : null,
    } as FinanceMy;
}
