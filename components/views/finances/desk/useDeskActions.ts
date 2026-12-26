import { useCallback, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { LedgerEntry } from '../../../../types';
import { deskVerbs, ledgerRowLabels } from '../../../../lib/ledgerSourceLine';
import { formatAuec } from '../../../../lib/money';
import { isMoneyIn } from './deskModel';

/**
 * Every verdict is its own call: confirming several is one gesture and one question, then one call per row, so a refusal
 * part-way leaves the rest confirmed and the refused row named, on screen, with its reason. A row that went leaves with a
 * short collapse (`leaving`), then is dropped (`done`) until the bundle's next read has it gone too. A single row's Match or
 * Mark paid is asked in the row (PendingRow's InlineAsk), so `approveOne` writes at once; the row leaving is the answer (no
 * toast) and a refusal stays in the row in the server's words. A withdrawal or payout that would take its account below zero
 * is refused at approval; the row keeps those words and the desk reads the treasury again, since what the account holds moved
 * under it.
 */
const words = (e: unknown, fallback = 'Try again.'): string => {
    const raw = e instanceof Error ? e.message : '';
    return raw.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || fallback;
};

/** The account holds less than this would take out (409 ACCOUNT_BELOW_ZERO). */
const isBelowZero = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'ACCOUNT_BELOW_ZERO';

/** How a row is named in a toast or a refusal: its reference, else who it is about, and the amount. */
export function rowName(e: LedgerEntry): string {
    const who = e.memo?.trim() || ledgerRowLabels(e).party;
    return `${who} (${formatAuec(Math.abs(e.amount)) ?? ''} aUEC)`;
}

/** What a verdict answers: `withdrawn` where it changed nothing because the member took their request back first. */
type Verdict = { applied?: boolean; withdrawn?: boolean } | null;
/** The approver may have sent or seen the money already, and nothing was booked for it. */
const unbookedWords = (deposit: boolean): string =>
    `Nothing was booked. If ${deposit ? 'the money did arrive' : 'you already sent the money'}, it needs an adjustment on Accounts.`;

const LEAVE_MS = 200;

export function useDeskActions(refresh: () => Promise<void>) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
    const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
    const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
    const [refused, setRefused] = useState<ReadonlyMap<string, string>>(() => new Map());
    const timers = useRef<number[]>([]);
    // Ids asked about or being written: a second press (mouse or keyboard) while one runs is ignored, so a batch is
    // never run twice and its own rows never come back as "done by someone else".
    const inFlight = useRef<Set<string>>(new Set());
    const [running, setRunning] = useState(false);
    const claim = (ids: string[]): boolean => {
        if (ids.some((id) => inFlight.current.has(id))) return false;
        for (const id of ids) inFlight.current.add(id);
        return true;
    };
    const release = (ids: string[]) => { for (const id of ids) inFlight.current.delete(id); };

    const mark = (ids: string[], on: boolean) => setBusy((prev) => {
        const next = new Set(prev);
        for (const id of ids) if (on) next.add(id); else next.delete(id);
        return next;
    });
    const leave = useCallback((ids: string[]) => {
        if (ids.length === 0) return;
        setLeaving((prev) => new Set([...prev, ...ids]));
        setRefused((prev) => {
            const next = new Map(prev);
            for (const id of ids) next.delete(id);
            return next;
        });
        timers.current.push(window.setTimeout(() => setDone((prev) => new Set([...prev, ...ids])), LEAVE_MS));
    }, []);

    const alreadyDone = () => addToast('Already processed', null, '', { variant: 'info', description: 'Someone else already acted on this entry.' });
    const takenBack = (entry: LedgerEntry) => addToast('Withdrawn by the member', null, '', { variant: 'warning', description: `${rowName(entry)}: they took it back first. ${unbookedWords(isMoneyIn(entry))}` });

    /** One entry, already asked in its row (PendingRow's InlineAsk, in deskVerbs' words): the write goes at once. */
    const approveOne = async (entry: LedgerEntry): Promise<void> => {
        if (!claim([entry.id])) return;
        try {
            await approveOneClaimed(entry, false);
        } finally {
            release([entry.id]);
        }
    };
    /** `ask`: a batch of one asks its one question here (the row's own ask has already been answered otherwise). */
    const approveOneClaimed = async (entry: LedgerEntry, ask: boolean): Promise<void> => {
        if (ask) {
            const verbs = deskVerbs(entry);
            const ok = await confirm({ title: verbs.confirmTitle, message: verbs.confirmMessage, confirmText: verbs.confirmText, variant: 'info' });
            if (!ok) return;
        }
        mark([entry.id], true);
        setRefused((prev) => {
            if (!prev.has(entry.id)) return prev;
            const next = new Map(prev);
            next.delete(entry.id);
            return next;
        });
        try {
            const res = await rpcAction('finance:approve_entry', { entryId: entry.id }) as Verdict;
            // The row leaving is the answer; someone else having done it is not on screen, so that is said.
            if (res?.withdrawn) takenBack(entry);
            else if (!res?.applied) alreadyDone();
            leave([entry.id]);
            void refresh();
        } catch (err) {
            // Said in the row, in the server's words (PendingRow's alert): no toast over it.
            setRefused((prev) => new Map(prev).set(entry.id, words(err)));
            if (isBelowZero(err)) void refresh();
        } finally {
            mark([entry.id], false);
        }
    };

    /**
     * Several entries of one band: one question, then one call each. Returns the ids that were refused (they stay on
     * screen, selected, each with its reason).
     */
    const approveMany = async (entries: LedgerEntry[]): Promise<string[]> => {
        const all = entries.map((e) => e.id);
        if (entries.length === 0 || !claim(all)) return [];
        setRunning(true);
        try {
            if (entries.length === 1) {
                await approveOneClaimed(entries[0], true);
                return [];
            }
            return await approveManyClaimed(entries);
        } finally {
            release(all);
            setRunning(false);
        }
    };
    const approveManyClaimed = async (entries: LedgerEntry[]): Promise<string[]> => {
        const total = entries.reduce((t, e) => t + Math.abs(e.amount), 0);
        const deposits = isMoneyIn(entries[0]);
        const n = entries.length;
        const ok = await confirm({
            title: deposits ? `Mark ${n} deposits matched` : `Mark ${n} payments paid`,
            message: deposits
                ? `Confirm ${formatAuec(total)} aUEC from ${n} deposits has reached the org's in-game account.`
                : `Confirm you have sent ${formatAuec(total)} aUEC in game, ${n} payments in all.`,
            confirmText: deposits ? 'Matched' : 'I have paid these',
            variant: 'info',
        });
        if (!ok) return [];
        const ids = entries.map((e) => e.id);
        mark(ids, true);
        const went: string[] = [];
        const failed = new Map<string, string>();
        const withdrawn: LedgerEntry[] = [];
        let already = 0;
        let belowZero = false;
        for (const e of entries) {
            try {
                const res = await rpcAction('finance:approve_entry', { entryId: e.id }) as Verdict;
                if (res?.withdrawn) withdrawn.push(e);
                else if (!res?.applied) already += 1;
                went.push(e.id);
            } catch (err) {
                failed.set(e.id, words(err));
                if (isBelowZero(err)) belowZero = true;
            }
        }
        mark(ids, false);
        leave(went);
        const took = withdrawn.length > 0
            ? `Withdrawn by the member first: ${withdrawn.map(rowName).join(', ')}. ${unbookedWords(deposits)}`
            : null;
        if (failed.size > 0) {
            setRefused((prev) => {
                const next = new Map(prev);
                for (const [id, why] of failed) next.set(id, why);
                return next;
            });
            const named = entries.filter((e) => failed.has(e.id)).map((e) => `${rowName(e)}: ${failed.get(e.id)}`).join(' ');
            addToast(`${went.length - withdrawn.length} of ${n} done`, null, '', { variant: 'error', description: `Not done: ${named}${took ? ` ${took}` : ''}` });
        } else if (took) {
            const booked = n - withdrawn.length;
            addToast(deposits ? `${booked} of ${n} matched` : `${booked} of ${n} marked paid`, null, '', {
                variant: 'warning',
                description: `${took}${already > 0 ? ` ${already} had already been done by someone else.` : ''}`,
            });
        } else {
            addToast(deposits ? `${n} matched` : `${n} marked paid`, null, '', {
                variant: 'success',
                description: already > 0 ? `${already} had already been done by someone else.` : undefined,
            });
        }
        if (went.length > 0 || belowZero) void refresh();
        return [...failed.keys()];
    };

    const reject = async (entry: LedgerEntry, reason: string): Promise<boolean> => {
        mark([entry.id], true);
        try {
            const res = await rpcAction('finance:reject_entry', { entryId: entry.id, reason }) as Verdict;
            if (res?.withdrawn) addToast('Already withdrawn', null, '', { variant: 'info', description: 'The member took this request back first.' });
            else if (res && res.applied === false) alreadyDone();
            else addToast(isMoneyIn(entry) ? 'Marked not there' : 'Declined', null, '', { variant: 'success', description: rowName(entry) });
            leave([entry.id]);
            void refresh();
            return true;
        } catch (err) {
            addToast('Not saved', null, '', { variant: 'error', description: words(err) });
            return false;
        } finally {
            mark([entry.id], false);
        }
    };

    /** Money awaiting payment has arrived: a claim is written for the desk to match (finance:approve). */
    const markReceivablePaid = async (entry: LedgerEntry): Promise<void> => {
        const ok = await confirm({
            title: 'Mark as paid',
            message: `Confirm ${formatAuec(Math.abs(entry.amount))} aUEC has reached the org's in-game account.`,
            confirmText: 'Mark paid',
            variant: 'info',
        });
        if (!ok) return;
        mark([entry.id], true);
        try {
            const res = await rpcAction('finance:mark_receivable_paid', { receivableId: entry.id }) as { existed?: boolean } | null;
            addToast(res?.existed ? 'Already marked paid' : 'Marked paid', null, '', { variant: res?.existed ? 'info' : 'success', description: 'It waits under Deposits to be matched.' });
            void refresh();
        } catch (err) {
            addToast('Not marked paid', null, '', { variant: 'error', description: words(err) });
        } finally {
            mark([entry.id], false);
        }
    };

    /**
     * My money: the viewer takes back their own waiting request. Refused or not, the money is read again, so a row an
     * officer decided first shows what they decided.
     */
    const withdrawOwn = async (entry: LedgerEntry): Promise<void> => {
        if (!claim([entry.id])) return;
        try {
            const deposit = isMoneyIn(entry);
            const ok = await confirm({
                title: deposit ? 'Withdraw this deposit?' : 'Withdraw this request?',
                message: deposit
                    ? 'No officer will look for this payment after that, so leave it if you have already sent the money. It stays in your entries as withdrawn.'
                    : 'No officer will pay it after that, so leave it if the money has already reached you. It stays in your entries as withdrawn, and you can ask again.',
                confirmText: 'Withdraw',
                variant: 'warning',
            });
            if (!ok) return;
            mark([entry.id], true);
            try {
                await rpcAction('finance:withdraw_entry', { entryId: entry.id });
            } catch (err) {
                addToast('Not withdrawn', null, '', { variant: 'error', description: words(err) });
            }
            await refresh();
            mark([entry.id], false);
        } finally {
            release([entry.id]);
        }
    };

    /** Money that is not coming: written off with a reason (finance:manage). */
    const writeOff = async (entry: LedgerEntry, reason: string): Promise<boolean> => {
        mark([entry.id], true);
        try {
            await rpcAction('finance:withdraw_receivable', { receivableId: entry.id, reason });
            addToast('Written off', null, '', { variant: 'success', description: rowName(entry) });
            leave([entry.id]);
            void refresh();
            return true;
        } catch (err) {
            addToast('Not written off', null, '', { variant: 'error', description: words(err) });
            return false;
        } finally {
            mark([entry.id], false);
        }
    };

    return { busy, running, leaving, done, refused, approveOne, approveMany, reject, markReceivablePaid, writeOff, withdrawOwn };
}
