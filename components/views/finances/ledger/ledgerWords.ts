import type { LedgerEntry, TreasuryAccountType } from '../../../../types';
import type { MoneyState } from '../../../shared/ui';
import { LEDGER_CATEGORY_WORDS } from '../../../../lib/ledger';
import { describeLedgerSource, ledgerStatusWord, type LedgerRegisterItem, type LedgerSourceContext } from '../../../../lib/ledgerSourceLine';

/**
 * How one ledger row reads on the Treasury and the Ledger; its glyph, the state its figure is drawn in, the mono meta
 * beside its title and its status word. Colour carries direction and state only; the glyph and the words say what kind
 * of row it is.
 */
export interface EntryGlyph {
    icon: string;
    tone: 'ok' | 'risk' | 'warn' | 'mute' | 'info';
    /** What the glyph means, for a reader that cannot see it. */
    label: string;
}

export function entryGlyph(e: Pick<LedgerEntry, 'status' | 'amount' | 'entryType' | 'relatedEntryId' | 'withdrawnByMember'>): EntryGlyph {
    if (e.status === 'pending') return { icon: 'fa-hourglass-half', tone: 'warn', label: 'Waiting' };
    if (e.status === 'receivable') return { icon: 'fa-hourglass-half', tone: 'info', label: 'Awaiting payment' };
    if (e.withdrawnByMember) return { icon: 'fa-xmark', tone: 'mute', label: 'Withdrawn by the member' };
    if (e.status === 'rejected') return { icon: 'fa-xmark', tone: 'mute', label: 'Rejected' };
    if (e.status === 'reversed' || (e.entryType === 'adjustment' && e.relatedEntryId)) return { icon: 'fa-rotate-left', tone: 'mute', label: 'Reversal' };
    if (e.entryType === 'transfer') return { icon: 'fa-right-left', tone: 'mute', label: 'Between accounts' };
    return e.amount >= 0 ? { icon: 'fa-arrow-down', tone: 'ok', label: 'Money in' } : { icon: 'fa-arrow-up', tone: 'risk', label: 'Money out' };
}

export const GLYPH_TONE: Record<EntryGlyph['tone'], string> = {
    ok: 'text-ok',
    risk: 'text-risk',
    warn: 'text-warn',
    mute: 'text-faint',
    info: 'text-info',
};

/** The state a row's figure is drawn in. A receivable waits (it moves no balance); a collected one is booked. */
export function moneyStateOf(e: Pick<LedgerEntry, 'status' | 'withdrawnByMember'>): MoneyState {
    if (e.withdrawnByMember) return 'withdrawn';
    switch (e.status) {
        case 'pending':
        case 'receivable':
            return 'pending';
        case 'rejected':
            return 'rejected';
        case 'reversed':
            return 'reversed';
        default:
            return 'confirmed';
    }
}

export const statusWord = ledgerStatusWord;

/**
 * The mono meta beside a row's title: a deposit's reference, else what produced it, then the category on the
 * Treasury's compact rows (the Ledger has its own category column).
 */
export function entryMeta(
    e: Pick<LedgerEntry, 'entryType' | 'memo' | 'source' | 'operationUuid' | 'operationWithheld' | 'category'>,
    ctx: LedgerSourceContext,
    withCategory: boolean,
): string | null {
    const parts: string[] = [];
    if (e.memo && e.memo.trim()) parts.push(e.memo.trim());
    else {
        const src = describeLedgerSource(e, ctx);
        if (src && e.operationWithheld !== true && e.source !== 'operation') parts.push(src);
    }
    if (withCategory && e.category) parts.push(LEDGER_CATEGORY_WORDS[e.category]);
    return parts.length ? parts.join(' · ') : null;
}

/** The account types' glyphs (1b's breakdown, the ledger's account filter). */
export const ACCOUNT_GLYPH: Record<TreasuryAccountType, string> = {
    general: 'fa-vault',
    reserve: 'fa-shield-halved',
    ops: 'fa-crosshairs',
    project: 'fa-flask',
};

export const ACCOUNT_TYPE_WORD: Record<TreasuryAccountType, string> = {
    general: 'General',
    reserve: 'Reserve',
    ops: 'Ops',
    project: 'Project',
};

/** A register line's key, and every entry id it holds (an address may name any of them). */
export const itemKey = (item: LedgerRegisterItem): string => {
    switch (item.kind) {
        case 'entry': return item.entry.id;
        case 'reversal': return item.correction.id;
        case 'batch': return `b-${item.groupId}`;
        case 'transfer': return `t-${item.groupId}`;
    }
};

/** Every entry id an item holds (an address may name any of them). */
export const itemIds = (item: LedgerRegisterItem): string[] => {
    switch (item.kind) {
        case 'entry': return [item.entry.id];
        case 'reversal': return [item.correction.id, ...(item.original ? [item.original.id] : [])];
        case 'batch': return item.entries.map((e) => e.id);
        case 'transfer': return item.legs.map((e) => e.id);
    }
};
