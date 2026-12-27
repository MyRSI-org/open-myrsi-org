import type { FinanceBooks, FinanceReadingSet, TreasuryAccountType } from '../../../../types';
import type { LedgerCategory } from '../../../../lib/ledger';
import { isValidRsiHandle, normaliseHandleInput } from '../../../../lib/rsiHandle';
import { ADJUSTMENT_UNREAD, TREASURY_ACCOUNT_NAME_MAX } from '../../../../lib/ledger';
import { blockOf } from '../shell/land';

/** No React. */

export const ACCOUNT_TYPE_ORDER: readonly TreasuryAccountType[] = ['general', 'reserve', 'ops', 'project'];

/** 1h, one sentence each (the drawing's, cut to what the account is for). */
export const ACCOUNT_TYPE_SENTENCE: Readonly<Record<TreasuryAccountType, string>> = {
    general: 'The org alt, for deposits and payments.',
    reserve: 'Money set aside: insurance cover, hull fund.',
    ops: 'Operating float: fuel, consumables, small repairs.',
    project: 'A fund with an end date: a contract, a build.',
};

/** 1f — what each category holds, in one line. */
export const CATEGORY_SENTENCE: Readonly<Record<LedgerCategory, string>> = {
    op_earnings: "Member's share of a run, paid to the org.",
    cargo_sale: "Commodities sold from org stock.",
    contract: 'Client payments.',
    dues_gifts: 'Subscriptions, donations, member funding.',
    fine: 'Confirmed fines paid to the org.',
    payout: 'Payments to members: op shares, bounties.',
    repairs: 'Hull repairs.',
    insurance: 'Claims and cover.',
    kit_supply: 'Armoury and stockroom purchases, fuel and consumables.',
    correction: 'Reversals and adjustments.',
};

/** One per opening of a dialog that moves money, sent on every retry: the server does it once. */
export const newRequestId = (): string => {
    const c = (globalThis as { crypto?: Crypto }).crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (d) => (Number(d) ^ (Math.random() * 16) >> (Number(d) / 4)).toString(16));
};

/**
 * What a failed adjustment means for its dialog: `refused` the server turned it down in words (a 4xx); `sent` its
 * request id already went on another entry (ADJUSTMENT_DONE); `lost` anything else (no answer, a gateway's page, a 5xx),
 * which may have landed: the dialog stays open, says to look first, and the next press sends the same request id.
 */
export type AdjustmentFailure = { kind: 'refused' | 'sent' | 'lost'; words: string };
export function adjustmentFailure(err: unknown): AdjustmentFailure {
    const { code, status } = (err ?? {}) as { code?: unknown; status?: unknown };
    const said = (err instanceof Error ? err.message : '').replace(/\s*\(ref: [^)]*\)\s*$/, '').trim();
    if (code === 'ADJUSTMENT_DONE') return { kind: 'sent', words: said || 'This adjustment was already sent. Check the ledger before recording another.' };
    if (typeof status === 'number' && status >= 400 && status < 500) return { kind: 'refused', words: said || 'Try again.' };
    return { kind: 'lost', words: ADJUSTMENT_UNREAD };
}

/** The entry an answer says this opening already recorded (an earlier answer was lost on the way back), or null. */
export function alreadyRecorded(answer: unknown): { amount: number | null; at: string | null } | null {
    if (!answer || typeof answer !== 'object') return null;
    const a = answer as { alreadyRecorded?: unknown; amount?: unknown; approvedAt?: unknown; createdAt?: unknown };
    if (a.alreadyRecorded !== true) return null;
    const at = typeof a.approvedAt === 'string' && a.approvedAt ? a.approvedAt : typeof a.createdAt === 'string' && a.createdAt ? a.createdAt : null;
    return { amount: typeof a.amount === 'number' && Number.isFinite(a.amount) ? a.amount : null, at };
}

/** The account's alt as typed (a pasted profile link or @handle is reduced to the handle), and whether it is one. */
export function altInput(raw: string): { value: string | null; problem: string | null } {
    const value = normaliseHandleInput(raw);
    if (value === '') return { value: null, problem: null };
    return isValidRsiHandle(value) ? { value, problem: null } : { value, problem: 'Letters, numbers, - and _ only, up to 60.' };
}

export function nameProblem(raw: string): string | null {
    const t = raw.trim();
    if (!t) return 'Name required.';
    if (t.length > TREASURY_ACCOUNT_NAME_MAX) return `${TREASURY_ACCOUNT_NAME_MAX} characters max.`;
    return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** `finance_books`, block by block (a figure the server could not read stays unavailable, never a zero). */
export function landBooks(raw: unknown): FinanceBooks | null {
    if (!isRecord(raw) || !isRecord(raw.holders)) return null;
    const h = raw.holders;
    return {
        memberSet: blockOf(raw.memberSet, (d): d is { roleId: number; preset: Preset } =>
            isRecord(d) && isNum(d.roleId) && (d.preset === 'open_books' || d.preset === 'summary_only' || d.preset === 'officers_only')),
        otherReadingSets: blockOf(raw.otherReadingSets, (d): d is FinanceReadingSet[] => Array.isArray(d)),
        holders: {
            view: blockOf(h.view, isNum),
            deposit: blockOf(h.deposit, isNum),
            approve: blockOf(h.approve, isNum),
            manage: blockOf(h.manage, isNum),
        },
        mayChange: raw.mayChange === true,
        serviceFeeAccount: blockOf(raw.serviceFeeAccount, (d): d is number | null => d === null || (isNum(d) && Number.isSafeInteger(d) && d > 0)),
    };
}

export type Preset = 'open_books' | 'summary_only' | 'officers_only';

/**
 * What a change of preset writes (one permission, one server-side filter), in the only safe order. Only Open books gives
 * the Member set finance:view; the other two differ by the switch alone. Every order fails towards less: a move that
 * tightens the permission writes it first and turns the summary on last (a failure between them leaves Officers only), and
 * one that lands on Officers only turns the switch off before the set loses the ledger, so it never lands on Summary only.
 */
export type BooksStep = 'set' | 'summary_on' | 'summary_off';
export function presetSteps(from: Preset, to: Preset): BooksStep[] {
    if (from === to) return [];
    if (to === 'open_books') return ['set', 'summary_off'];
    if (from !== 'open_books') return [to === 'summary_only' ? 'summary_on' : 'summary_off'];
    return to === 'summary_only' ? ['set', 'summary_on'] : ['summary_off', 'set'];
}

/** The Member set's grants after choosing a preset: finance:view added or taken away, nothing else touched. */
export function presetGrants(current: readonly string[], preset: Preset): string[] {
    const rest = current.filter((p) => p !== 'finance:view');
    return preset === 'open_books' ? [...rest, 'finance:view'] : rest;
}

/** Each preset in one sentence; a consequence line only where it adds something (empty: none drawn). */
export const PRESET_WORDS: Readonly<Record<Preset, { title: string; sentence: string; consequence: string }>> = {
    open_books: {
        title: 'Open books',
        sentence: 'Members see the full ledger, including individual payments.',
        consequence: 'Members can record deposits and request withdrawals.',
    },
    summary_only: {
        title: 'Summary only',
        sentence: "Members see totals, categories and their own entries. Other members' amounts are withheld.",
        consequence: "On an operation's debrief, members see only their own payout.",
    },
    officers_only: {
        title: 'Officers only',
        sentence: 'Members see their own entries and can record deposits.',
        consequence: "On an operation's debrief, members see only their own payout.",
    },
};

/** "Officers · 12" lines for the other sets that read the ledger whatever the preset. */
export const readingSetLine = (s: FinanceReadingSet): string => `${s.name} · ${s.members.toLocaleString('en-GB')}`;

/** A field's "48 / 60" counter, shown only from 80% of its cap (an empty field never shows "0 / 60"). */
export const nearCap = (length: number, max: number): string | undefined => (length >= Math.ceil(max * 0.8) ? `${length} / ${max}` : undefined);

/** What the panel says; the tests import these. */
export const SERVICE_FEE_WORDS = Object.freeze({
    label: 'Service fee account',
    none: 'None',
    hintNone: 'No account selected. Completed jobs\' aUEC isn\'t booked.',
    hintChosen: 'Completed jobs\' aUEC goes to The desk as owed to this account.',
    hintArchived: 'This account is archived. Nothing is booked until you select another.',
    saved: 'Service fee account saved',
    notSaved: 'Service fee account not saved',
});

