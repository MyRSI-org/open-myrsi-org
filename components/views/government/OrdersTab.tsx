import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNow } from '../../../hooks/useNow';
import apiService from '../../../services/apiService';
import { FilterBar, MonoLabel, Pager, RowTable, StatusChip, useCursorPages, usePageSize, type Column } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import type { GovOrderCounts, GovOrderCursor, GovOrderRow } from '../../../lib/governmentReads';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../lib/governmentRealtime';
import { GOV_LIST_SEARCH_MAX, isOrderCursor, landOrderCounts, landPage, liveOfficesOf, orderTotalsWords, ordersQuery, searchProblem } from './shell/govList';
import { useHeldCounts } from './shell/useHeldCounts';
import { appliesToWords, isOrderRow, orderNow, orderStatusWord } from './orders/orderModel';
import OrderEditor from './orders/OrderEditor';
import { BlockSkeleton, Unavailable } from './shell/states';

/**
 * Standing orders, every member's (gov:view): the server's own list (`gov_orders?scope=`, the scope in SQL, newest written
 * first) as a table (RowTable: Order, Issued by, In force, Applies to), on the kit FilterBar (a title search) and the kit
 * Pager. The page tab is the scope: In force, All orders, and My drafts for an issuer (a draft is its author's alone, on
 * every path). A revoked order stays, struck through, with its reason. "Applies to" is the order's explicit scope:
 * everyone, or its units by their snapshot labels. Each row opens the order's record address. The page's verb is the
 * header's Issue an order, for a member in a live seat that can issue orders (never `user.role`; the server decides
 * again). The first page carries the server's exact counts (`govOrdersCounts`): the list card's head says "7 in force · 3
 * revoked this year" over every order (each figure Unavailable in words when unread), and each page tab's count goes up to
 * the shell (`onCounts`).
 */
export type OrdersFilter = 'active' | 'all' | 'drafts';

const SCOPE: Readonly<Record<OrdersFilter, 'in_force' | 'all' | 'mine'>> = Object.freeze({ active: 'in_force', all: 'all', drafts: 'mine' });
// The list card's head (1k's "Standing orders · In force"; one noun, Orders, since the F verify round).
const SCOPE_LABEL: Readonly<Record<'in_force' | 'all' | 'mine', string>> = Object.freeze({ in_force: 'Orders · In force', all: 'Orders · All', mine: 'Orders · My drafts' });
const SEARCH_DELAY_MS = 300;
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

interface OrdersTabProps {
    /** The list the page shows (its page tab chose it). */
    filter?: OrdersFilter;
    /** Opens an order's record. */
    onOpenOrder?: (id: string | null) => void;
    /** Inside the module shell, whose header names the page and carries its verb. */
    embedded?: boolean;
    /** The shell's header asked to issue an order; the editor opens here. */
    createOpen?: boolean;
    onCreateClose?: () => void;
    /** Whether this viewer may issue an order (a live issuing seat), so the shell draws the verb. */
    onCanCreate?: (can: boolean) => void;
    /** The first page's exact counts (the page tabs' numbers), null while unread. */
    onCounts?: (counts: GovOrderCounts | null) => void;
}

const OrdersTab: React.FC<OrdersTabProps> = ({ filter = 'active', onOpenOrder, embedded = false, createOpen = false, onCreateClose, onCanCreate, onCounts }) => {
    const { currentUser } = useAuth();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const fmt = useFormatDate();
    const nowMs = useNow().getTime();
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();
    const scope = SCOPE[filter];

    const issuing = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs).filter((p) => p.canIssueOrders === true),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const canIssue = issuing.length > 0;
    useEffect(() => { onCanCreate?.(canIssue); }, [onCanCreate, canIssue]);
    const creating = createOpen && canIssue;

    const [search, setSearch] = useState('');
    const [typed, setTyped] = useState('');
    const typedProblem = searchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setSearch(typed), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize('gov-orders');
    // The tabs' and the header's exact counts ride the first page (the tabs' under the search).
    const countsKey = search.trim();
    const { counts, hold } = useHeldCounts<GovOrderCounts>(countsKey);
    useEffect(() => { onCounts?.(counts); }, [onCounts, counts]);
    const load = useCallback(async (cursor: GovOrderCursor | null) => {
        const raw: unknown = await apiService.getStateSubset(ordersQuery(scope, search, size, cursor)).catch((e: unknown) => {
            if (cursor === null) hold(countsKey, null);
            throw e;
        });
        const page = landPage<GovOrderRow, GovOrderCursor>(raw, 'govOrders', isOrderRow, isOrderCursor);
        if (cursor === null) hold(countsKey, page ? landOrderCounts(raw) : null);
        if (!page) throw new Error('bad page');
        return { rows: page.rows, next: page.next };
    }, [scope, search, size, countsKey, hold]);
    const pages = useCursorPages<GovOrderRow, GovOrderCursor>(load, `${scope}|${search}|${size}`);
    const { refresh } = pages;

    useEffect(() => {
        const onUpdate = (ev: Event) => {
            const d = (ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {};
            if (!d.kind || d.kind === 'order' || d.kind === 'structure') refresh();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [refresh]);

    const rows = pages.rows.map((o) => orderNow(o, nowMs));
    const searched = search.trim() !== '';
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "This search couldn't be used. Clear it to see every order." : null;
    const date = (iso: string | null) => (iso ? fmt.date(iso) : '');

    const mine = scope === 'mine';
    const officeWords = (o: GovOrderRow) => (o.issuerOffice ? `${o.issuerOffice.name}${o.issuerOffice.abolished ? ' (abolished)' : ''}` : 'No office');
    /** The In force column's words, also the phone line's date: since when, revoked when, expired when, or a draft's start. */
    const whenWords = (o: GovOrderRow): string => {
        if (o.status === 'revoked') return `Revoked ${date(o.revokedAt)}`;
        if (o.status === 'expired') return o.expiresAt ? `Expired ${date(o.expiresAt)}` : 'Expired';
        if (o.status === 'draft') return `Drafted ${date(o.createdAt)}`;
        return `Since ${date(o.effectiveAt ?? o.issuedAt)}`;
    };
    const columns: Column<GovOrderRow>[] = [
        {
            key: 'order', header: 'Order', width: 'minmax(0,2.4fr)', phone: true,
            render: (o) => {
                const struck = o.status === 'revoked';
                return (
                    <span className="flex min-w-0 flex-col gap-0.5 py-1">
                        <span className={cx('flex min-w-0 items-baseline gap-2')}>
                            {o.number && <span className="shrink-0 font-mono text-[10.5px] text-mute">{o.number}</span>}
                            <span className={cx('min-w-0 truncate text-[14px] font-semibold', struck ? 'text-mute line-through decoration-1' : o.status === 'expired' ? 'text-ink-2' : 'text-ink')} data-testid="order-title">{o.title}</span>
                        </span>
                        {struck
                            ? <span className="truncate text-[12px] text-mute" data-testid="order-revoked-reason">{o.revokedReason ? `Revoked: “${o.revokedReason}”` : 'Revoked'}</span>
                            : o.preamble ? <span className="truncate text-[12px] text-mute">{o.preamble}</span> : null}
                        {/* Under md the columns fold into one line: who it binds, who signed it, since when. */}
                        <span className={cx('flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[12px] md:hidden', struck ? 'text-mute' : 'text-ink-2')} data-testid="order-phone-line">
                            {!mine && <span className={cx('font-semibold', !struck && 'text-ink')}>{appliesToWords(o)}</span>}
                            {!mine && <span aria-hidden="true" className="text-faint">·</span>}
                            <span className="min-w-0 truncate">{officeWords(o)}</span>
                            <span aria-hidden="true" className="text-faint">·</span>
                            <span className="whitespace-nowrap">{whenWords(o).replace(/^./, (c) => c.toLowerCase())}</span>
                        </span>
                    </span>
                );
            },
        },
        {
            key: 'issued', header: mine ? 'Office' : 'Issued by', width: 'minmax(0,1.3fr)', hideBelow: 'md', inRegion: false,
            render: (o) => (
                <span className="flex min-w-0 flex-col">
                    <span className={cx('truncate text-[13px] font-semibold', o.status === 'revoked' ? 'text-mute' : 'text-ink')}>{officeWords(o)}</span>
                    {!mine && <span className="truncate font-mono text-[10px] uppercase tracking-[0.08em] text-mute">{o.issuer?.name ?? 'A former member'}</span>}
                </span>
            ),
        },
        {
            key: 'inForce', header: mine ? 'Drafted' : 'In force', width: '150px', phone: true, hideBelow: 'md', inRegion: false,
            // F review: outside My drafts a draft is not in force, so it wears its Draft chip and when it was drafted (as an
            // expired order wears its chip), never a bare date that reads as "in force since".
            render: (o) => (o.status === 'expired' || (o.status === 'draft' && !mine)
                ? (
                    <span className="flex flex-col items-start gap-0.5" data-testid="order-in-force">
                        <StatusChip word={orderStatusWord(o.status)} size="sm" />
                        {o.status === 'expired'
                            ? o.expiresAt && <span className="font-mono text-[10.5px] text-mute">{date(o.expiresAt)}</span>
                            : <span className="font-mono text-[10.5px] text-mute">{whenWords(o)}</span>}
                    </span>
                )
                : <span className={cx('font-mono text-[11.5px] uppercase tracking-[0.06em] tabular-nums', o.status === 'revoked' ? 'text-mute' : 'text-ink-2')} data-testid="order-in-force">
                    {o.status === 'draft' ? date(o.createdAt) : whenWords(o)}
                </span>),
        },
        {
            key: 'applies', header: 'Applies to', width: '170px', align: 'end', hideBelow: 'md', inRegion: false,
            render: (o) => (o.status === 'revoked' || o.status === 'draft'
                ? <span className="text-mute" data-testid="order-applies">{appliesToWords(o)}</span>
                : <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-ink" data-testid="order-applies">{appliesToWords(o)}</span>),
        },
    ];

    const empty = scope === 'in_force' ? 'No order is in force.' : scope === 'mine' ? 'You have no drafts.' : 'No orders have been issued yet.';
    const totals = orderTotalsWords(counts);

    return (
        <div className="flex flex-col gap-4" data-testid="orders-page" data-scope={scope}>
            {!embedded && <h2 className="text-[15px] font-semibold text-ink">Orders</h2>}
            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter orders"
                    search={{ value: typed, onChange: setTyped, placeholder: 'Title', label: 'Search orders by title', maxLength: GOV_LIST_SEARCH_MAX, invalid: typedProblem !== null, describedBy: problemId }}
                    count={{ shown: null, noun: 'orders', nounOne: 'order', order: 'newest first', narrowedOnly: true }}
                    onClearAll={() => { setTyped(''); setSearch(''); }}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="orders-search-problem">{typedProblem}</p>}
            </div>

            {pages.status === 'error' && rows.length === 0 && (
                <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="orders-unreadable">
                    <Unavailable what="the orders" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && <BlockSkeleton rows={5} label="Loading the orders" className="rounded-xl border border-line bg-panel p-5" />}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="orders-empty">
                    <i className="fa-solid fa-gavel text-[16px] text-faint" aria-hidden="true" />
                    {searched ? 'No orders match.' : empty}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <div className="flex min-w-0 flex-col">
                <section aria-labelledby="orders-list-head" className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="orders-panel">
                    <h2 id="orders-list-head" ref={headRef} tabIndex={-1} className="sr-only">{`Orders, page ${pages.page}`}</h2>
                    {/* 1k's card head: which orders, and the two totals over every order (never cut at a page). */}
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line-2 px-4 py-2.5 md:px-5" data-testid="orders-head">
                        <MonoLabel size="sm" tone="accent" weight="bold">{SCOPE_LABEL[scope]}</MonoLabel>
                        <span className={cx('text-[12px] tabular-nums', totals.unread ? 'text-mute' : 'text-ink-2')} data-testid="orders-totals">{totals.text}</span>
                    </div>
                    <div key={pages.page} className="animate-rise" data-testid="orders-list" data-page={pages.page}>
                        <RowTable
                            caption="Orders"
                            columns={columns}
                            rows={rows}
                            rowKey={(o) => o.id}
                            frame="flush"
                            headFrom="md"
                            onRowClick={(o) => onOpenOrder?.(o.id)}
                            rowClassName={(o) => (o.status === 'revoked' ? 'opacity-90' : undefined)}
                        />
                    </div>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="border-t border-line-2 px-4 py-2 md:px-5" data-testid="orders-older-unavailable">
                            <Unavailable what="the next page" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                        </div>
                    )}
                </section>
                <Pager className="mt-3"
                    page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} noun="orders" nounOne="order" words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} size={size} onSize={setSize} focusRef={headRef} label="Orders pages"
                />
                </div>
            )}

            {creating && (
                <OrderEditor
                    offices={issuing}
                    onClose={() => onCreateClose?.()}
                    onSaved={(id) => { onCreateClose?.(); refresh(); if (id) onOpenOrder?.(id); }}
                />
            )}
        </div>
    );
};

export default OrdersTab;
