import { formatAuec } from '../../../../lib/money';

/**
 * An archived account that still holds money. v15 archived accounts with a balance; today's rule refuses that on the
 * server (ACCOUNT_NOT_EMPTY), so only old data has one. The money is still held, so it stays in every total until a
 * signed entry moves it (Move the balance) or writes it off to zero (Write it off). An archived account at zero holds
 * nothing: it leaves the figures and the active lists and is kept under Archived. Pure.
 */
export interface ArchivedHeld {
    /** What the archived accounts hold between them (may be below zero). */
    total: number;
    /** How many archived accounts hold anything. */
    count: number;
    /** The account's name when exactly one holds anything (the line names it). */
    name: string | null;
    /** Whether any of them holds money above zero (only that can be moved out; below zero is only written off). */
    canMove: boolean;
}

/** Whether an account is archived and still holds money (above or below zero). */
export const holdsArchivedMoney = (a: { isActive: boolean; balance: number }): boolean => !a.isActive && a.balance !== 0;

/** What sits in archived accounts, or null when none holds anything (nothing is said then). */
export function archivedHeldOf(accounts: ReadonlyArray<{ isActive: boolean; balance: number; name?: string }>): ArchivedHeld | null {
    const holding = accounts.filter(holdsArchivedMoney);
    if (holding.length === 0) return null;
    return {
        total: holding.reduce((s, a) => s + a.balance, 0),
        count: holding.length,
        name: holding.length === 1 ? (holding[0].name ?? null) : null,
        canMove: holding.some((a) => a.balance > 0),
    };
}

const auec = (n: number): string => formatAuec(n) ?? String(Math.abs(n));
const accountsWord = (n: number): string => `${n} ${n === 1 ? 'account' : 'accounts'}`;

/** Every sentence these say, in one place (the tests read them). */
export const ARCHIVED_MONEY_WORDS = Object.freeze({
    /** The Treasury's line under the figures: what sits where, signed (a shortfall is said as one). */
    treasuryLine: (h: ArchivedHeld): string => {
        const where = h.count === 1 ? `${h.name ?? 'an account'} (archived)` : `${h.count} archived accounts`;
        if (h.total < 0) return h.count === 1 ? `${where} is ${auec(h.total)} aUEC short.` : `${where} are ${auec(h.total)} aUEC short between them.`;
        if (h.total === 0) return `${where} still hold money.`;
        return `${auec(h.total)} aUEC of what is held sits in ${where}.`;
    },
    /** The way there: Move only when something above zero can move. */
    treasuryAction: (h: ArchivedHeld): string => (h.canMove ? 'Move or write it off' : 'Write it off'),
    /** Accounts & rules: the panel over the archived rows that still hold money. */
    panelTitle: 'Archived, still holding money',
    panelLead: (balances: ReadonlyArray<number>): string => {
        if (balances.length !== 1) return 'Archived with money still in them. It is part of what is held.';
        const b = balances[0];
        return b < 0 ? `Archived ${auec(b)} aUEC short. The shortfall comes off what is held.` : `Archived with ${auec(b)} aUEC still in it. It is part of what is held.`;
    },
    move: 'Move the balance',
    writeOff: 'Write it off',
    /** The held caption when archived accounts hold some of it. */
    heldAcross: (active: number, archived: number): string => (active === 0
        ? `Held in ${archived} archived ${archived === 1 ? 'account' : 'accounts'}`
        : `Held across ${accountsWord(active)} and ${archived} archived`),
});
