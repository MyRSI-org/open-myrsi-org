import type { FinancePage } from '../../../../lib/addressable';
import type { FinancePageComponent } from './types';
import { TreasuryEntry, CommittedEntry } from './treasury';
import { LedgerEntry } from './ledger';
import { DeskEntry } from './desk';
import { AccountsEntry } from './accounts';
import { MemberMoneyEntry, MyMoneyEntry } from './money';

export { FirstRunEntry } from './firstRun';

/** Every Finances page id → its ONE component (registry/types.ts). */
export const FINANCE_PAGE_REGISTRY: Readonly<Record<FinancePage, FinancePageComponent>> = {
    treasury: TreasuryEntry,
    committed: CommittedEntry,
    ledger: LedgerEntry,
    desk: DeskEntry,
    accounts: AccountsEntry,
    money: MyMoneyEntry,
    member: MemberMoneyEntry,
};
