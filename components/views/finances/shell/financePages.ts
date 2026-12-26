import type { FinancePage } from '../../../../lib/addressable';
import { FINANCES_NAV } from '../../../../lib/moduleNav';
import { pageBodyClass } from '../../../shared/ui/surface/pageFrame';

/**
 * Four destinations, re-aimed) and the permission each one needs. Pure, so the shell, the tests and a later slice read
 * one list. A page the viewer cannot open is not offered (hidden, never greyed) and its address lands on the viewer's
 * landing. Committed is the Treasury's own page (reached from its COMMITTED figure), so it is no section of its own: a
 * record page under the Treasury, with crumbs back to it.
 *
 * A member's money left the personnel record for Finances. My money (`money`) is every non-Client member's own
 * while Finances is on (`own`: no permission string, the server's `finance_my` decides the rest), so a member who
 * cannot read the treasury lands there. One member's money (`member`, `who=<id>`) is an approver's
 * (finance:approve): a record page, reached from where Finances names a member, never a link of its own.
 */
export interface FinancePageMeta {
    page: FinancePage;
    /** The page's word (its section on the module header, its crumb on a record page). */
    label: string;
    /** The permission the page sits on; null is the member's own money (any non-Client member while Finances is on). */
    permission: 'finance:view' | 'finance:approve' | 'finance:manage' | null;
    /** The section this page belongs to (Committed under the Treasury). Null: one member's money, under no section. */
    tab: FinancePage | null;
    /** The bar's crumbs before the page's own word. */
    parent?: FinancePage;
}

export const FINANCE_PAGE_META: Readonly<Record<FinancePage, FinancePageMeta>> = {
    treasury: { page: 'treasury', label: 'Treasury', permission: 'finance:view', tab: 'treasury' },
    committed: { page: 'committed', label: 'Committed', permission: 'finance:view', tab: 'treasury', parent: 'treasury' },
    ledger: { page: 'ledger', label: 'Ledger', permission: 'finance:view', tab: 'ledger' },
    money: { page: 'money', label: 'My money', permission: null, tab: 'money' },
    desk: { page: 'desk', label: 'The desk', permission: 'finance:approve', tab: 'desk' },
    accounts: { page: 'accounts', label: 'Accounts & rules', permission: 'finance:manage', tab: 'accounts' },
    member: { page: 'member', label: 'Money', permission: 'finance:approve', tab: null },
};

/**
 * Every Finances page sits in one column, so switching pages never moves it: the kit PageBody's 1480 cap, the one wide
 * cap of every module page. A page puts it inside its own scroller, so the scrollbar stays at the window's edge.
 */
export const FINANCE_BODY = pageBodyClass('default', false);

/**
 * The Treasury's and the desk's main column and rail, read on the page's own width (`@container/fin`, the page's
 * scroller). Under 64rem one column, the rail under the main content; from 64rem the rail beside it at 300px (the main
 * column keeps 42rem or more, so the desk's rows and the Treasury's position stay in their wide layout), 320px from
 * 72rem. Both pages split at the same width, so switching between them never moves the rail.
 */
export const FINANCE_SPLIT = '@5xl/fin:grid-cols-[minmax(0,1fr)_300px] @6xl/fin:grid-cols-[minmax(0,1fr)_320px]';

/** Once the page is wider than the 1480 cap, the frame draws its sides, so the rail closes against the frame's edge. */
export const FINANCE_FRAME_SIDES = '@min-[92.5rem]/fin:border-x border-line-2';

/** The rail itself: under the main content its top rule, beside it its left rule. */
export const FINANCE_RAIL = 'min-w-0 border-t border-line-2 bg-chrome/40 @5xl/fin:border-t-0 @5xl/fin:border-l';

/** The module's sections, in the drawing's order (My money after the Ledger; one member's money is no section). */
export const FINANCE_TABS: readonly FinancePage[] = ['treasury', 'ledger', 'money', 'desk', 'accounts'];

export interface FinanceSection {
    page: FinancePage;
    label: string;
    icon: string;
    purpose: string;
}

/**
 * The Finances ModuleHeader's sections, read from lib/moduleNav.ts FINANCES_NAV (its order, words, icons and the sheet's
 * purpose lines, the one list ⌘K reads too), each on the page's EXISTING gate (`canOpenFinancePage`, which
 * tests/moduleHeader.test.tsx holds equal to FINANCES_NAV's own for every permission set). A section the viewer cannot
 * open is not listed: hidden, never greyed.
 */
export function financeSections(hasPermission: (p: string) => boolean, own = false): FinanceSection[] {
    return FINANCES_NAV.sections.flatMap((s) => {
        const a = s.pages[0]?.address;
        const page = a && 'finance' in a ? a.finance : null;
        return page !== null && canOpenFinancePage(page, hasPermission, own) ? [{ page, label: s.label, icon: s.icon, purpose: s.purpose }] : [];
    });
}

/**
 * `own`: whether the viewer has money of their own here (Finances on, not a Client; useOwnMoneyOpen). One member's
 * money needs the same (a Client never reaches another member's money either).
 */
export function canOpenFinancePage(page: FinancePage, hasPermission: (p: string) => boolean, own = false): boolean {
    const p = FINANCE_PAGE_META[page].permission;
    return p === null ? own : hasPermission(p) && (page !== 'member' || own);
}

/** Where plain navigation into Finances lands: the Treasury for a reader, else My money, else the Treasury (closed). */
export function financeLanding(hasPermission: (p: string) => boolean, own = false): FinancePage {
    return !hasPermission('finance:view') && own ? 'money' : 'treasury';
}

/** The page drawn for an address: the one named when the viewer may open it (and `member` names someone), else the landing. */
export function resolveFinancePage(page: FinancePage, hasPermission: (p: string) => boolean, own = false, who: number | null = null): FinancePage {
    if (page === 'member' && who === null) return financeLanding(hasPermission, own);
    return canOpenFinancePage(page, hasPermission, own) ? page : financeLanding(hasPermission, own);
}
