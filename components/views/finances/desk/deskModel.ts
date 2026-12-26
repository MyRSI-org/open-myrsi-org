import type { AgeingBucket } from '../../../shared/ui';
import type { FinancePosition, LedgerEntry, LedgerEntryPage, ReadyToSettlePage } from '../../../../types';
import {
    LEDGER_SOURCE_DELETED_OPERATION, LEDGER_SOURCE_UNLISTED_OPERATION, LEDGER_SOURCE_WITHHELD_OPERATION, type DeskView,
} from '../../../../lib/ledgerSourceLine';

/**
 * The desk worked out from the reads, pure so it is tested alone. The bands follow the work: deposits to match,
 * withdrawals to pay, payouts to send (one group per operation, 1j's officer side), money awaiting payment
 * (receivables) and operations ready to settle (finance:manage). Oldest first in each.
 *
 * Counts: a band's count is exact when the desk's page holds every pending entry; when the page was cut, the count
 * comes from the position's exact sums, and when that could not be read either the band shows no number.
 */
export type DeskBand = 'deposits' | 'withdrawals' | 'payouts' | 'receivables' | 'settle';

export const DESK_BANDS: readonly DeskBand[] = ['deposits', 'withdrawals', 'payouts', 'receivables', 'settle'];

export const DESK_BAND_WORDS: Readonly<Record<DeskBand, string>> = {
    deposits: 'Deposits',
    withdrawals: 'Withdrawals',
    payouts: 'Payouts',
    receivables: 'Awaiting payment',
    settle: 'Ready to settle',
};

/** The band a pending entry is worked in: money in is matched, money out is paid. */
export function bandOf(e: Pick<LedgerEntry, 'entryType' | 'amount'>): 'deposits' | 'withdrawals' | 'payouts' {
    if (e.entryType === 'payout') return 'payouts';
    if (e.entryType === 'deposit') return 'deposits';
    if (e.entryType === 'withdrawal') return 'withdrawals';
    return e.amount >= 0 ? 'deposits' : 'withdrawals';
}

/** Money coming in (worked as a deposit): the one predicate the band, the row and the toast share. */
export const isMoneyIn = (e: Pick<LedgerEntry, 'entryType' | 'amount'>): boolean => bandOf(e) === 'deposits';

/** A band this viewer may work: Ready to settle is finance:manage's, every other band finance:approve's. */
export const bandAllowed = (b: DeskBand, can: { approve: boolean; manage: boolean }): boolean => (b === 'settle' ? can.manage : can.approve);

/** The receivables whose payment claim already waits under Deposits (the claim names the receivable). */
export const claimedReceivables = (pending: readonly Pick<LedgerEntry, 'entryType' | 'relatedEntryId'>[]): Set<string> =>
    new Set(pending.filter((e) => e.entryType === 'deposit' && e.relatedEntryId).map((e) => e.relatedEntryId as string));

/** One operation's payouts on the desk (1j officer side: OWED · 11 PEOPLE). */
export interface PayoutGroup {
    key: string;
    name: string;
    entries: LedgerEntry[];
    total: number;
}

export interface DeskModel {
    /** Pending entries per band, oldest first. */
    entries: Record<'deposits' | 'withdrawals' | 'payouts', LedgerEntry[]>;
    /** Each band's count, or null when it could not be told (no number is drawn). */
    counts: Record<DeskBand, number | null>;
    /** The band shows fewer rows than its count. */
    capped: Record<DeskBand, boolean>;
    /** Every pending entry, the receivables and the ready ops (what waits on this viewer), or null if not known. */
    waiting: number | null;
    /** The oldest thing waiting on this viewer, or null. */
    oldest: string | null;
}

const sumEntries = (lines: { entries: number }[]) => lines.reduce((t, l) => t + l.entries, 0);

export function buildDeskModel(
    view: DeskView,
    position: FinancePosition | null,
    receivables: LedgerEntryPage | null,
    readyOps: ReadyToSettlePage | null,
    can: { approve: boolean; manage: boolean },
): DeskModel {
    const entries = { deposits: [] as LedgerEntry[], withdrawals: [] as LedgerEntry[], payouts: [] as LedgerEntry[] };
    if (can.approve) for (const e of view.entries) entries[bandOf(e)].push(e);

    const exactFromPage = view.fromPage && !view.capped;
    const committed = position?.committed.state === 'ok' ? position.committed.data.lines : null;
    const fromPosition = {
        deposits: position?.depositsWaiting.state === 'ok' ? position.depositsWaiting.data.entries : null,
        withdrawals: committed ? sumEntries(committed.filter((l) => l.entryType === 'withdrawal')) : null,
        payouts: committed ? sumEntries(committed.filter((l) => l.entryType === 'payout')) : null,
    };
    const pendingCount = (band: 'deposits' | 'withdrawals' | 'payouts'): number | null => {
        if (!can.approve) return 0;
        if (exactFromPage) return entries[band].length;
        const n = fromPosition[band];
        return n === null ? null : Math.max(n, entries[band].length);
    };
    const counts: Record<DeskBand, number | null> = {
        deposits: pendingCount('deposits'),
        withdrawals: pendingCount('withdrawals'),
        payouts: pendingCount('payouts'),
        receivables: !can.approve ? 0 : receivables ? receivables.total : null,
        settle: !can.manage ? 0 : readyOps ? readyOps.total : null,
    };
    const shown: Record<DeskBand, number> = {
        deposits: entries.deposits.length,
        withdrawals: entries.withdrawals.length,
        payouts: entries.payouts.length,
        receivables: receivables?.entries.length ?? 0,
        settle: readyOps?.ops.length ?? 0,
    };
    const capped = Object.fromEntries(DESK_BANDS.map((b) => [b, counts[b] !== null && (counts[b] as number) > shown[b]])) as Record<DeskBand, boolean>;
    const all = DESK_BANDS.map((b) => counts[b]);
    // A receivable whose claim already waits under Deposits is one payment: counted once, as the claim.
    const claimed = claimedReceivables(view.entries);
    const twice = can.approve ? (receivables?.entries ?? []).filter((e) => claimed.has(e.id)).length : 0;
    const waiting = all.some((n) => n === null) ? null : Math.max(0, all.reduce<number>((t, n) => t + (n ?? 0), 0) - twice);
    const stamps = [
        ...view.entries.filter(() => can.approve).map((e) => e.createdAt),
        ...(can.approve ? (receivables?.entries ?? []).map((e) => e.createdAt) : []),
        ...(can.manage ? (readyOps?.ops ?? []).map((o) => o.settleReadyAt) : []),
    ].filter((s) => Number.isFinite(Date.parse(s))).sort();
    return { entries, counts, capped, waiting, oldest: stamps[0] ?? null };
}

/** The band the desk opens on: the first with work in it, in the drawing's order; Deposits when nothing waits. */
export function firstBusyBand(model: DeskModel, can: { approve: boolean; manage: boolean }): DeskBand {
    for (const b of DESK_BANDS) {
        if (!bandAllowed(b, can)) continue;
        if ((model.counts[b] ?? 0) > 0) return b;
    }
    return !can.approve && can.manage ? 'settle' : 'deposits';
}

/**
 * Payouts grouped per operation, oldest group first. A payout's operation is named from the position's committed
 * lines (the desk's own read, gated per op) or the viewer's op list; otherwise as the ledger names it.
 */
export function payoutGroups(
    payouts: readonly LedgerEntry[],
    position: FinancePosition | null,
    operationName: (uuid: string) => string | null | undefined,
): PayoutGroup[] {
    const named = new Map<string, string>();
    if (position?.committed.state === 'ok') {
        for (const l of position.committed.data.lines) if (l.operationId && l.operationName) named.set(l.operationId, l.operationName);
    }
    const groups = new Map<string, PayoutGroup>();
    for (const e of payouts) {
        const key = e.operationWithheld ? 'withheld' : e.operationUuid ?? (e.source === 'operation' ? 'deleted' : 'none');
        let g = groups.get(key);
        if (!g) {
            const name = e.operationWithheld
                ? LEDGER_SOURCE_WITHHELD_OPERATION
                : e.operationUuid
                    ? named.get(e.operationUuid) ?? operationName(e.operationUuid)?.trim() ?? LEDGER_SOURCE_UNLISTED_OPERATION
                    : e.source === 'operation' ? LEDGER_SOURCE_DELETED_OPERATION : 'Other payouts';
            g = { key, name: name || LEDGER_SOURCE_UNLISTED_OPERATION, entries: [], total: 0 };
            groups.set(key, g);
        }
        g.entries.push(e);
        g.total += Math.abs(e.amount);
    }
    return [...groups.values()];
}

/** How old the waiting work is (1d AGEING): four buckets, green to red. */
export function ageingBuckets(stamps: readonly string[], now: number): AgeingBucket[] {
    const DAY = 86_400_000;
    const buckets: AgeingBucket[] = [
        { key: 'day', label: '< 24h', count: 0, tone: 'ok' },
        { key: 'days', label: '1–3d', count: 0, tone: 'warn' },
        { key: 'week', label: '3–7d', count: 0, tone: 'warn' },
        { key: 'old', label: '> 7d', count: 0, tone: 'risk' },
    ];
    for (const s of stamps) {
        const t = Date.parse(s);
        if (!Number.isFinite(t)) continue;
        const age = Math.max(0, now - t);
        const i = age < DAY ? 0 : age < 3 * DAY ? 1 : age < 7 * DAY ? 2 : 3;
        buckets[i].count += 1;
    }
    return buckets;
}

/** Whole days since a time, never below zero. */
export function ageDays(iso: string, now: number): number {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86_400_000)) : 0;
}

/** "6 hours" / "1 day" / "3 days": how long an entry has waited, beside its date. */
export function waitingWords(iso: string, now: number): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const hours = Math.max(0, Math.floor((now - t) / 3_600_000));
    if (hours < 1) return 'Under an hour';
    if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
    const days = Math.floor(hours / 24);
    return `${days} ${days === 1 ? 'day' : 'days'}`;
}

/**
 * What confirming these entries does to the treasury (1d IF YOU CONFIRM): a deposit adds to held and to available;
 * paying a withdrawal or a payout takes it from held, and available stays (it was already committed). Null when the
 * position could not be read (the rail says so, never a zero).
 */
export function ifConfirmed(
    selected: readonly Pick<LedgerEntry, 'amount' | 'entryType'>[],
    position: FinancePosition | null,
): { heldBefore: number; heldAfter: number; availableBefore: number; availableAfter: number } | null {
    if (!position || position.held.state !== 'ok' || position.available.state !== 'ok') return null;
    const held = position.held.data.total;
    const available = position.available.data;
    let moveHeld = 0;
    let moveAvailable = 0;
    for (const e of selected) {
        moveHeld += e.amount;
        if (isMoneyIn(e)) moveAvailable += e.amount;
    }
    return { heldBefore: held, heldAfter: held + moveHeld, availableBefore: available, availableAfter: available + moveAvailable };
}

/**
 * Who a confirm tells (the server's rule, api/actions/finances.ts approve_entry): the member who wrote a hand entry
 * (not the confirmer), the payee of a payout, or another member the entry names. Distinct people.
 */
export function membersTold(
    selected: readonly Pick<LedgerEntry, 'entryType' | 'source' | 'createdByUserId' | 'counterpartyUserId'>[],
    viewerId: number | null,
): number {
    const told = new Set<number>();
    for (const e of selected) {
        if (!e.source && e.createdByUserId !== viewerId) told.add(e.createdByUserId);
        const payee = e.counterpartyUserId;
        if (e.entryType === 'payout') {
            if (payee && payee !== viewerId) told.add(payee);
        } else if (payee && payee !== e.createdByUserId && payee !== viewerId) {
            told.add(payee);
        }
    }
    return told.size;
}
