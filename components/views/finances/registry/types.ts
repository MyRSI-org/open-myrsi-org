import type { ComponentType } from 'react';
import type { FinancePage } from '../../../../lib/addressable';
import type { FinancePosition, TreasuryAccount } from '../../../../types';
import type { FinanceRead } from '../useFinanceRead';
import type { LedgerSourceContext } from '../../../../lib/ledgerSourceLine';
import type { LedgerSeed } from '../ledger/ledgerQuery';

/**
 * The registry contract slices 3 and 4 build on.
 *
 * Every Finances page (lib/addressable.ts FINANCE_PAGES) maps to ONE component in registry/index.ts, which receives the
 * shell below. The shell has already checked the viewer may open the page (shell/financePages.ts); a page still gates
 * each of its controls on its own permission (hidden, never greyed). A slice that rebuilds a page replaces that page's
 * registry file, exporting the same component, and nothing else here.
 */
export interface FinanceShell {
    page: FinancePage;
    /** The ledger entry the address names (`entry=`), or null. */
    entry: string | null;
    /** The member whose money the `member` page shows (`who=`), or null on every other page. */
    who: number | null;
    /** The Ledger's search the address carries (`q=`), or null; only on the ledger page. */
    search: string | null;
    /** The Ledger's search changed: the address is replaced (a filter change is not a history entry). */
    setSearch: (q: string | null) => void;
    /** The treasury statement the address names (`statement=`), or null; only on the Treasury. */
    statement: string | null;
    /** One statement opened on the Treasury, or null to close it: a history entry each. */
    openStatement: (id: string | null) => void;
    /** Another page, or one ledger entry: a history entry each. */
    open: (page: FinancePage, entry?: string | null) => void;
    /** A correction to what is drawn (an entry that is not there): the history entry is replaced. */
    replace: (page: FinancePage, entry?: string | null) => void;
    can: { view: boolean; deposit: boolean; withdraw: boolean; approve: boolean; manage: boolean };
    /** The finances bundle's accounts (every account, archived ones flagged), kept live by realtime. */
    accounts: TreasuryAccount[];
    /** The position read (finance_position), re-read whenever the bundle's ledger or accounts move. */
    position: FinanceRead<FinancePosition>;
    /** Changes whenever realtime patched the bundle: a page's own read keys on it. */
    refreshKey: unknown;
    /** After a write: the bundle and the position, read again. */
    refresh: () => Promise<void>;
    /** Names an operation only from the viewer's own op list (the ledger never carries an op's name). */
    operationName: NonNullable<LedgerSourceContext['operationName']>;
    /** Opens the Ledger with these filters set (the Treasury's account rows and category bar). */
    openLedger: (seed?: LedgerSeed) => void;
    /** The Ledger takes the seed once (null when there is none); the tick moves each time a seed is handed in. */
    takeLedgerSeed: () => LedgerSeed | null;
    ledgerSeedTick: number;
    openDeposit: () => void;
    openWithdraw: () => void;
}

export interface FinancePageProps {
    shell: FinanceShell;
}

export type FinancePageComponent = ComponentType<FinancePageProps>;
