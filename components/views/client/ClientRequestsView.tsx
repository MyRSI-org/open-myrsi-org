import React, { useMemo } from 'react';
import type { HydratedServiceRequest } from '../../../types';
import { useAuth } from '../../../contexts/AuthContext';
import { useRequests } from '../../../contexts/RequestsContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNow } from '../../../hooks/useNow';
import { isActiveStatus, requestWord } from '../../../lib/requestStates';
import { ModuleHeader, MonoLabel, Pager, Panel, RowTable, StatusChip, usePagedRows, usePageSize, type Column } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { timeAgo } from '../operations/requests/requestStyles';
import PageBody from '../../shared/ui/surface/PageBody';

/**
 * My requests — the client's own rows on the kit table, open ones first. The shell header names
 * the place, so the view owns the content area only: the open count as the mono line over the
 * table (the queue's reqHead shape), then the rows. The slice a Client holds is already their own
 * (the server scopes it), so this view sorts and shows; it never filters by anything the client
 * could not read. Every status word is the registry's (`requestWord`), and a row opens the thread.
 * A long history ends in the kit page footer (25 a page, the reader's size), as every list does;
 * it states the total only while the slice is the client's whole history.
 */

/** The relative times re-read the clock once per half-minute — the queue's cadence. */
const TICK_MS = 30_000;

const newestFirst = (a: HydratedServiceRequest, b: HydratedServiceRequest): number =>
    Date.parse(b.createdAt) - Date.parse(a.createdAt);

/** Five glyphs as one picture with one name ("4 of 5") — `role="img"`, so the name is read where a bare span's would be dropped. */
const Stars: React.FC<{ rating: number }> = ({ rating }) => (
    <span role="img" className="inline-flex items-center gap-0.5" aria-label={`${rating} of 5`}>
        {[1, 2, 3, 4, 5].map((star) => (
            <i key={star} className={cx('fa-solid fa-star text-[11px]', rating >= star ? 'text-warn' : 'text-line-strong')} aria-hidden />
        ))}
    </span>
);

/**
 * WHAT leads and STATUS closes because the kit table shows only its first and last columns
 * on a phone: those two are what a client checks at a glance. The rest reappear from `md`.
 * `now` is the surface's tick, so the SENT cells read one clock with the rest of the frame.
 */
const columnsFor = (now: number): readonly Column<HydratedServiceRequest>[] => [
    {
        key: 'what',
        header: 'What',
        width: 'minmax(120px,1.2fr)',
        render: (r) => <span className="truncate text-ink font-semibold">{r.serviceType}</span>,
    },
    {
        key: 'where',
        header: 'Where',
        width: 'minmax(140px,1.4fr)',
        hideBelow: 'md',
        render: (r) => <span className="truncate">{r.location}</span>,
    },
    {
        key: 'sent',
        header: 'Sent',
        width: '96px',
        hideBelow: 'md',
        render: (r) => <MonoLabel size="xs" tone="dim" className="tabular-nums">{timeAgo(r.createdAt, now)}</MonoLabel>,
    },
    {
        key: 'rating',
        header: 'Rating',
        width: '92px',
        hideBelow: 'md',
        // The dash is a picture too: read as "Not rated", never as an empty cell.
        render: (r) => (typeof r.clientRating === 'number' && r.clientRating > 0
            ? <Stars rating={r.clientRating} />
            : <span role="img" className="text-dim" aria-label="Not rated">·</span>),
    },
    {
        key: 'status',
        header: 'Status',
        width: 'minmax(120px,1fr)',
        render: (r) => <StatusChip word={requestWord(r)} size="sm" dot />,
    },
];

const ClientRequestsView: React.FC = () => {
    const { currentUser } = useAuth();
    const { hydratedServiceRequests, requestsMeta } = useRequests();
    const { viewRequestDetails } = useNavActions();

    // "8m ago" has to move while the list is open: the SENT cells are re-read against the tick.
    const now = useNow(TICK_MS);
    const columns = useMemo(() => columnsFor(now.getTime()), [now]);

    // Their own rows (the server already scoped the slice; this is the same test, read here
    // so a row that is not theirs can never sit in their list), open first, newest first in
    // each half.
    const rows = useMemo(() => {
        const mine = currentUser ? hydratedServiceRequests.filter((r) => r.clientId === currentUser.id) : [];
        const open = mine.filter((r) => isActiveStatus(r.status)).sort(newestFirst);
        const closed = mine.filter((r) => !isActiveStatus(r.status)).sort(newestFirst);
        return { all: [...open, ...closed], open: open.length };
    }, [hydratedServiceRequests, currentUser]);

    const [pageSize, setPageSize] = usePageSize('client.requests');
    const paged = usePagedRows(rows.all, pageSize);
    // A slice the server cut (the window's cap) is not the whole history: no total, and no "One page" either.
    const complete = requestsMeta?.saturated !== true;

    if (!currentUser) return null;

    return (
        <div className="flex flex-col h-full bg-ground overflow-hidden">
            {/* The page's one h1 is its header (the top bar names no view). */}
            <ModuleHeader icon="fa-list-ul" title="My requests" sections={[]} sectionsLabel="My requests" />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <PageBody className="py-4 md:py-6 lg:py-8">
                    {/* The reading over the table. */}
                    <MonoLabel as="p" size="sm" tone="dim" className="mb-4 tabular-nums" data-testid="open-count">{rows.open} open</MonoLabel>
                    {rows.all.length === 0 ? (
                        <Panel as="section" padding="lg" aria-label="Nothing yet">
                            <p className="text-[14px] font-semibold text-ink">Nothing yet.</p>
                            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-mute">Send one from Home.</p>
                        </Panel>
                    ) : (
                        <>
                            <div key={paged.page} className="animate-rise">
                                <RowTable<HydratedServiceRequest>
                                    caption="My requests"
                                    density="house"
                                    columns={columns}
                                    rows={paged.rows}
                                    rowKey={(r) => r.id}
                                    onRowClick={viewRequestDetails}
                                />
                            </div>
                            {(complete || paged.pages > 1) && (
                                <Pager
                                    page={paged.page}
                                    pages={complete ? paged.pages : null}
                                    hasNext={!complete && paged.page < paged.pages}
                                    total={complete ? rows.all.length : null}
                                    noun="requests"
                                    nounOne="request"
                                    onPage={paged.setPage}
                                    size={pageSize}
                                    onSize={setPageSize}
                                    label="Request pages" className="mt-3"
                                />
                            )}
                        </>
                    )}
                </PageBody>
            </div>
        </div>
    );
};

export default ClientRequestsView;
