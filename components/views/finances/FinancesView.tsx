import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useFinances } from '../../../contexts/FinancesContext';
import { useWatchSubset } from '../../../contexts/useWatchSubset';
import { useMembers } from '../../../contexts/MembersContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useOperations } from '../../../contexts/OperationsContext';
import { buildDeskView } from '../../../lib/ledgerSourceLine';
import type { FinancePage } from '../../../lib/addressable';
import { ActionButton, ModuleHeader, PageBar, Popover, type ModuleSection, type PageCrumb } from '../../shared/ui';
import { FINANCES_NAV } from '../../../lib/moduleNav';
import { FINANCE_BODY, FINANCE_PAGE_META, canOpenFinancePage, financeLanding, financeSections, resolveFinancePage } from './shell/financePages';
import { useOwnMoneyOpen } from './money/ownMoney';
import { takePageReads } from '../../../hooks/pagePrime';
import { BlockSkeleton } from './shell/states';
import { TreasuryClosed, TreasuryUnavailable } from './firstRun/TreasuryStates';
import { landPosition } from './shell/land';
import { useFinanceRead } from './useFinanceRead';
import { useBundleRevision } from './bundleRevision';
import { FINANCE_PAGE_REGISTRY, FirstRunEntry } from './registry';
import { buildDeskModel } from './desk/deskModel';
import type { FinanceShell } from './registry/types';
import type { LedgerSeed } from './ledger/ledgerQuery';
import { LEDGER_EXPORT_LIMIT, downloadLedgerCsv, exportedWords, isLedgerExportResult } from './ledger/exportLedger';
import RecordDepositDialog from './claim/RecordDepositDialog';
import RequestWithdrawalDialog from './claim/RequestWithdrawalDialog';

/**
 * Finances, one view with pages (1a; four destinations, re-aimed); the module's header and the page from the registry
 * (registry/index.ts) at `?view=finances&page=…` (+ `entry=` on the Ledger). A page the viewer cannot open lands on
 * the Treasury, correcting the address. Moving between pages is the app's one page transition (lib/motion.ts, through
 * NavigationContext.openFinances).
 *
 * A member's money is Finances' (it left the personnel record). My money is every non-Client member's own page, so a
 * member who cannot read the treasury lands there; one member's money is an approver's record page (`who=<id>`, crumbs
 * and no links). Both read on their own paths, so neither waits on the treasury bundle or its first run, and neither
 * needs finance:view (one member's money is finance:approve's, which does not imply view). The member page's crumbs
 * name the Finances page the officer came from, which takes them back.
 *
 * A Finances page opens with the kit ModuleHeader; the vault glyph, "Finances" as the page's h1, the page's own actions,
 * and the sections from lib/moduleNav.ts FINANCES_NAV (Treasury, Ledger, My money, The desk with what waits there,
 * Accounts & rules), each on its existing gate (`financeSections`), hidden never greyed; on a phone or a narrow tablet one
 * button opens the section sheet. Committed and one member's money are record pages: the crumbs-only PageBar with the way
 * back. A setup screen (the first run, a treasury this viewer cannot open) draws the header with no sections.
 *
 * Data: the finances bundle (FinancesContext, kept live by realtime) for the accounts, the recent entries, the desk and
 * the badges; the treasury reads (useFinanceRead) for the figures, the position read beside the bundle and every one of
 * them re-read once a burst of realtime patches to the bundle settles (useBundleRevision).
 */
export default function FinancesView() {
    const { currentUser, hasPermission } = useAuth();
    const { members } = useMembers();
    const own = useOwnMoneyOpen();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const {
        treasuryAccounts: accounts, treasuryLedger, treasuryPending, treasuryReceivables, treasuryReadyOps, refreshFinances,
    } = useFinances();
    const { operations } = useOperations();
    const { financePage, financeEntry, financeWho, financeSearch, financeStatement, setFinanceSearch, openFinances, replaceFinances } = useNavigation();

    const can = useMemo(() => ({
        view: hasPermission('finance:view'),
        deposit: hasPermission('finance:deposit'),
        withdraw: hasPermission('finance:withdraw_request'),
        approve: hasPermission('finance:approve'),
        manage: hasPermission('finance:manage'),
    }), [hasPermission]);

    // The bundle's and the position's reads the navigation into this page started (hooks/pagePrime.ts), taken once as it mounts,
    // for this viewer; each is landed by the page's own first read of it. Nothing taken: the page reads as before.
    const [primed] = useState(() => takePageReads('finances', currentUser?.id));
    const bundlePrimeRef = useRef(primed?.get('finances') ?? null);

    // First hydration: a forced bundle read marks the lazy subset loaded, so realtime patches flow from then on.
    const [loaded, setLoaded] = useState(false);
    useWatchSubset('finances', can.view);
    useEffect(() => {
        if (!can.view) return undefined;
        let cancelled = false;
        const started = bundlePrimeRef.current;
        bundlePrimeRef.current = null;
        void (async () => {
            try {
                await refreshFinances(started ? { started } : undefined);
            } finally {
                if (!cancelled) setLoaded(true);
            }
        })();
        return () => { cancelled = true; };
    }, [can.view, refreshFinances]);

    // The page's own reads re-read once, trailing, after realtime patched the bundle (useBundleRevision): a burst of
    // patches is one re-read of each, and the bundle's own landing none (they started beside it).
    const slices = useMemo(() => ({ ledger: treasuryLedger, accounts }), [treasuryLedger, accounts]);
    const refreshKey = useBundleRevision(loaded, slices);
    // Read beside the bundle, not after it (16.0.6). The bundle's read swallows a failure (DataContext), so an empty account
    // list alone cannot tell "no accounts yet" from "the read failed"; the position's held block can, and the page waits
    // for both (bundleState).
    const position = useFinanceRead(can.view ? 'finance_position' : null, landPosition, refreshKey, primed?.get('finance_position'));
    const heldAccounts = position.read.status === 'ok' && position.read.data.held.state === 'ok' ? position.read.data.held.data.accounts : null;
    const noBundleAccounts = loaded && accounts.length === 0;
    // First run only from a read that succeeded and found no account; anything else with an empty bundle is a
    // failed read (or one still landing), never "not set up".
    const firstRun = noBundleAccounts && heldAccounts !== null && heldAccounts.length === 0;
    const bundleState: 'loading' | 'failed' | 'ok' = !loaded || (noBundleAccounts && position.read.status === 'loading')
        ? 'loading'
        : noBundleAccounts && !firstRun ? 'failed' : 'ok';

    const page = resolveFinancePage(financePage, hasPermission, own, financeWho);
    const landing = financeLanding(hasPermission, own);
    useEffect(() => {
        if (page !== financePage) replaceFinances(page, null);
    }, [page, financePage, replaceFinances]);
    const who = page === 'member' ? financeWho : null;
    // The page the officer opened one member's money from (the Ledger, the desk): the member page's way back. Kept from
    // the previous render's page (React's "information from previous renders"), so a deep link has none.
    const [seenPage, setSeenPage] = useState<FinancePage>(page);
    const [cameFrom, setCameFrom] = useState<FinancePage | null>(null);
    if (page !== seenPage) {
        setSeenPage(page);
        if (seenPage !== 'member') setCameFrom(seenPage);
    }

    const operationName = useMemo(() => {
        const names = new Map(operations.map((o) => [o.id, o.name] as const));
        return (uuid: string) => names.get(uuid) ?? null;
    }, [operations]);

    // The tab's badge is the desk's own focal count (buildDeskModel.waiting): one number for one desk. When the desk
    // could not tell, no badge.
    const positionData = position.read.status === 'ok' ? position.read.data : null;
    const deskBadge = useMemo(
        () => (can.approve
            ? buildDeskModel(buildDeskView(treasuryPending, treasuryLedger), positionData, treasuryReceivables, treasuryReadyOps, { approve: can.approve, manage: can.manage }).waiting ?? 0
            : 0),
        [can.approve, can.manage, treasuryPending, treasuryLedger, positionData, treasuryReceivables, treasuryReadyOps],
    );

    const [dialog, setDialog] = useState<'deposit' | 'withdraw' | null>(null);
    const seedRef = useRef<LedgerSeed | null>(null);
    const [seedTick, setSeedTick] = useState(0);
    const retryPosition = position.retry;
    const refresh = useCallback(async () => {
        await refreshFinances();
        await retryPosition();
    }, [refreshFinances, retryPosition]);

    // Stable on their own (not rebuilt with the shell), so a page effect keyed on one never re-runs on a parent render.
    const openPage = useCallback((p: FinancePage, entry: string | null = null) => openFinances(p, entry), [openFinances]);
    const replacePage = useCallback((p: FinancePage, entry: string | null = null) => replaceFinances(p, entry), [replaceFinances]);
    const openStatement = useCallback((id: string | null) => openFinances('treasury', null, null, undefined, id), [openFinances]);
    const shell: FinanceShell = useMemo(() => ({
        page,
        entry: page === 'ledger' ? financeEntry : null,
        who,
        search: page === 'ledger' ? financeSearch ?? null : null,
        setSearch: setFinanceSearch,
        statement: page === 'treasury' ? financeStatement ?? null : null,
        openStatement,
        open: openPage,
        replace: replacePage,
        can,
        accounts,
        position,
        refreshKey,
        refresh,
        operationName,
        openLedger: (seed?: LedgerSeed) => {
            seedRef.current = seed ?? null;
            setSeedTick((t) => t + 1);
            openFinances('ledger', null);
        },
        takeLedgerSeed: () => {
            const s = seedRef.current;
            seedRef.current = null;
            return s;
        },
        ledgerSeedTick: seedTick,
        openDeposit: () => setDialog('deposit'),
        openWithdraw: () => setDialog('withdraw'),
    }), [page, financeEntry, who, financeSearch, financeStatement, setFinanceSearch, openStatement, openPage, replacePage, openFinances, can, accounts, position, refreshKey, refresh, operationName, seedTick]);

    const [exporting, setExporting] = useState(false);
    const exportAll = async () => {
        if (exporting) return;
        setExporting(true);
        try {
            const res = await rpcAction('finance:export_csv', { limit: LEDGER_EXPORT_LIMIT });
            if (!isLedgerExportResult(res)) throw new Error('The file did not arrive.');
            downloadLedgerCsv(res);
            addToast('Exported', null, '', { variant: 'success', description: exportedWords(res) });
        } catch (err) {
            addToast('The export did not run', null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setExporting(false);
        }
    };

    const Page = FINANCE_PAGE_REGISTRY[page];
    // My money and one member's money read on their own paths: never behind the treasury bundle or its first run.
    const moneyPage = page === 'money' || page === 'member';
    const memberName = who !== null ? members.find((m) => m.id === who)?.name ?? null : null;

    if (!can.view && !moneyPage) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="finances-view">
                <ModuleHeader icon={FINANCE_ICON} title={FINANCES_NAV.label} sections={[]} sectionsLabel={FINANCES_NAV.label} />
                <TreasuryClosed />
            </div>
        );
    }

    const meta = FINANCE_PAGE_META[page];
    // The module's sections (FINANCES_NAV, each on its own permission: hidden, never greyed), the one you are in marked,
    // what waits on the desk beside it (amber: the work is the viewer's). A setup screen (the first run) draws none.
    const sections: ModuleSection[] = firstRun && !moneyPage ? [] : financeSections(hasPermission, own).map((s) => ({
        key: s.page,
        label: s.label,
        icon: s.icon,
        purpose: s.purpose,
        current: s.page === meta.tab,
        count: s.page === 'desk' && deskBadge > 0 ? deskBadge : null,
        urgent: s.page === 'desk',
        onSelect: () => openFinances(s.page),
    }));
    // Record pages wear the crumbs-only PageBar. Committed is a page under the Treasury: Finances › Committed, Finances
    // going back to the Treasury. One member's money: Finances › (the page the officer came from) › Money · Name.
    const recordPage = page === 'member' || page === 'committed';
    const from = page === 'member' && cameFrom !== null && cameFrom !== landing && canOpenFinancePage(cameFrom, hasPermission, own)
        ? cameFrom
        : null;
    const barCrumbs: PageCrumb[] = page === 'member'
        ? [
            { label: 'Finances', onClick: () => openFinances(landing) },
            ...(from ? [{ label: FINANCE_PAGE_META[from].label, onClick: () => openFinances(from) }] : []),
            { label: memberName ? `${meta.label} · ${memberName}` : meta.label },
        ]
        : [{ label: 'Finances', onClick: () => openFinances(meta.parent ?? landing) }, { label: meta.label }];

    // On a phone the actions share the title's line: Export folds into More, so the section button follows the title.
    const treasuryActions = page === 'treasury' && bundleState === 'ok' && !firstRun ? (
        <>
            <ActionButton variant="ghost" size="sm" className={`${BAR_ACTION} max-md:hidden`} onClick={() => { void exportAll(); }} loading={exporting} icon={<i className="fa-solid fa-arrow-down text-[10px]" aria-hidden="true" />}>
                Export
            </ActionButton>
            {can.withdraw && !can.deposit && (
                <ActionButton variant="ghost" size="sm" className={BAR_ACTION} onClick={() => setDialog('withdraw')} data-testid="request-withdrawal-open">Request a withdrawal</ActionButton>
            )}
            {can.deposit && (
                <ActionButton variant="primary" size="sm" className={BAR_ACTION} onClick={() => setDialog('deposit')} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} data-testid="record-deposit-open">
                    Record a deposit
                </ActionButton>
            )}
            <MoreMenu onWithdraw={can.withdraw && can.deposit ? () => setDialog('withdraw') : undefined} onExport={() => { void exportAll(); }} exporting={exporting} />
        </>
    ) : undefined;

    const available = position.read.status === 'ok' && position.read.data.available.state === 'ok' ? position.read.data.available.data : null;
    // A treasury reader sees each account's balance in the request (v15 parity); the bundle carries it for finance:view.
    const balances = new Map(accounts.map((a) => [a.id, a.balanceCached] as const));

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="finances-view" data-finance-current={page}>
            {recordPage
                ? <PageBar icon={FINANCE_ICON} crumbs={barCrumbs} />
                : <ModuleHeader icon={FINANCE_ICON} title={FINANCES_NAV.label} sections={sections} sectionsLabel={FINANCES_NAV.label} actions={treasuryActions} />}
            {moneyPage ? (
                <Page shell={shell} />
            ) : bundleState === 'loading' ? (
                <div className="flex-1 px-4 py-6 md:px-6"><div className={FINANCE_BODY}><BlockSkeleton rows={6} label="Loading the treasury" /></div></div>
            ) : bundleState === 'failed' ? (
                <TreasuryUnavailable onRetry={refresh} />
            ) : firstRun ? (
                <FirstRunEntry shell={shell} />
            ) : (
                <Page shell={shell} />
            )}
            {dialog === 'deposit' && (
                <RecordDepositDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); void refresh(); }} />
            )}
            {dialog === 'withdraw' && (
                <RequestWithdrawalDialog available={available} balances={balances} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void refresh(); }} />
            )}
        </div>
    );
}

/** The module's glyph on every Finances page (one bar across the module). */
const FINANCE_ICON = FINANCES_NAV.icon;

/** The bar's actions reach the touch target on a phone, level with More. */
const BAR_ACTION = 'max-md:min-h-11';

const MENU_ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

/**
 * More: Request a withdrawal for a member who may also record a deposit, and on a phone Export (its own button from md),
 * so the actions fit the title's line. Holding Export alone, More is drawn on a phone only.
 */
function MoreMenu({ onWithdraw, onExport, exporting }: { onWithdraw?: () => void; onExport: () => void; exporting: boolean }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            role="menu"
            label="More"
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button
                    type="button"
                    {...p}
                    aria-label="More"
                    className={`inline-flex size-[34px] max-md:size-11 items-center justify-center rounded-lg border border-line bg-ghost text-mute transition-colors duration-150 hover:border-line-strong hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line${onWithdraw ? '' : ' md:hidden'}`}
                >
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            <button
                type="button"
                role="menuitem"
                aria-disabled={exporting || undefined}
                onClick={() => { setOpen(false); if (!exporting) onExport(); }}
                className={`${MENU_ITEM} md:hidden`}
                data-testid="treasury-export-menu"
            >
                <i className={`fa-solid ${exporting ? 'fa-circle-notch fa-spin' : 'fa-arrow-down'} text-[10px] text-mute`} aria-hidden="true" />
                Export
            </button>
            {onWithdraw && (
                <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setOpen(false); onWithdraw(); }}
                    className={MENU_ITEM}
                    data-testid="request-withdrawal-open"
                >
                    <i className="fa-solid fa-arrow-up text-[10px] text-risk" aria-hidden="true" />
                    Request a withdrawal
                </button>
            )}
        </Popover>
    );
}
