import React, { useCallback, useMemo, useRef, useState } from 'react';
import type { User } from '../../../../../types';
import { useAuth, useFormatDate } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useBulkSelection } from '../../../../../hooks/useBulkSelection';
import { bandTone } from '../../../../../lib/reputation';
import { toChipData } from '../../../../../lib/memberChip';
import { ActionButton, Chip, FilterBar, MemberAvatar, Pager, RowTable, Segmented, usePagedRows, usePageSize, type Column } from '../../../../shared/ui';
import StandingMark from '../../../../shared/ui/surface/StandingMark';
import { isMarkedWord, useClientWords } from './clientWords';
import type { CountedFilterOption } from '../../../../shared/ui/surface/CountedFilter';
import { cx } from '../../../../shared/ui/surface/cx';
import BulkPromoteToMemberModal from '../../../../modals/BulkPromoteToMemberModal';
import BulkSetClientFlagModal from '../../../../modals/BulkSetClientFlagModal';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useNow } from '../shell/useNow';
import SelectMatching from './SelectMatching';
import { grouped } from '../shell/consoleNav';
import { bandWord, byNewest, byStanding, clientBand, matchesSearch, plural, seatWords, shortAge, spareSeats, statsFor } from './peopleModel';
import { BAND_TEXT, requestScopeNote, useClientFacts, type ClientFilterKey, type ClientOrder, type ClientsState } from './clientFacts';

/**
 * People › Clients — the register. Clients keep their own list: no rank, no unit — their standing, their requests,
 * their flags. One component for the console page and HR's Client Register.
 *
 * Reputation is never set by hand (no Adjust reputation), and "Watchful" is not a band. VIP stays beside the band as a hand-set flag: the chip and the bulk
 * action, as v15 had them. The bands are lib/reputation.ts's (POOR · NEUTRAL · GOOD · TRUSTED, NEW until there is history). A client's intel picture is the
 * SERVER's word (`intel_client_words`, the request queue's rule): a StandingMark at WATCH or worse, or Not checked, only for an intel:view holder while
 * Intelligence is on; nothing for anyone else.
 *
 * Request figures come from the requests this viewer holds, so they are said only as far as they are known: a viewer
 * who reads the whole board and whose window was not cut gets exact counts and "never filed"; a cut window is
 * labelled and drops "never filed"; a viewer who does not read the board gets no request figure at all.
 *
 * Everyone who signs in for the first time arrives here, so the Order control beside the count puts the newest accounts
 * first; lowest standing first stays the default.
 *
 * On the one filter bar and pager: the search first, the standing filters as the counted quick row, the kit Pager at the
 * foot (25 a page by default). The selection keeps across pages: "select every client shown" adds this page's rows
 * (unticked, takes them out), and once the page is all ticked the bar offers every client the filters leave.
 */

const CHECK = 'size-4 accent-accent cursor-pointer';

interface ClientsRegisterProps {
    state: ClientsState;
    onOpen: (client: User) => void;
    /** The client whose record is open beside the list (1f at full width): their row is the current one. */
    selectedId?: number | null;
}

export default function ClientsRegister({ state, onOpen, selectedId = null }: ClientsRegisterProps) {
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { orgMeta } = useData();
    const { rosterState, refreshRoster } = useMembers();
    const facts = useClientFacts();
    const now = useNow();
    const selection = useBulkSelection<number>();
    const [open, setOpen] = useState<'promote' | 'affiliate' | 'vip' | null>(null);
    const [pageSize, setPageSize] = usePageSize('console.clients');
    const headRef = useRef<HTMLHeadingElement>(null);

    const canPromote = hasPermission('admin:user:update_role');
    const canFlag = hasPermission('admin:user:update');
    const selecting = canPromote || canFlag;

    const all = useMemo(() => [...(facts.clients ?? [])].sort(state.order === 'newest' ? byNewest : byStanding), [facts.clients, state.order]);
    const bandOf = useCallback((u: User) => clientBand(u.reputation, statsFor(facts.stats, u.id).closed, facts.scope), [facts.stats, facts.scope]);
    const searched = useMemo(() => all.filter((u) => matchesSearch(u, state.search)), [all, state.search]);
    const counts = useMemo(() => ({
        all: searched.length,
        poor: searched.filter((u) => bandOf(u) === 'POOR').length,
        affiliates: searched.filter((u) => u.isAffiliate === true).length,
        never: searched.filter((u) => statsFor(facts.stats, u.id).filed === 0).length,
    }), [searched, bandOf, facts.stats]);
    // "Never filed" is only sayable over a complete board; otherwise the filter is not offered (and a stale choice reads as All).
    const filter = state.filter === 'never' && facts.scope !== 'complete' ? 'all' : state.filter;
    const rows = useMemo(() => searched.filter((u) => {
        if (filter === 'poor') return bandOf(u) === 'POOR';
        if (filter === 'affiliates') return u.isAffiliate === true;
        if (filter === 'never') return statsFor(facts.stats, u.id).filed === 0;
        return true;
    }), [searched, filter, bandOf, facts.stats]);
    const paged = usePagedRows(rows, pageSize, `${filter}|${state.order}|${state.search.trim()}`);
    const wordOf = useClientWords(paged.rows.map((u) => u.id));

    if (facts.clients === null || rosterState === 'missing') return <ConsoleUnavailable onRetry={refreshRoster} />;
    if (rosterState === 'pending') return <ConsoleSkeleton rows={6} />;

    const visibleIds = paged.rows.map((u) => u.id);
    const matchIds = rows.map((u) => u.id);
    const allVisible = visibleIds.length > 0 && visibleIds.every((id) => selection.isSelected(id));
    const selectedUsers = all.filter((u) => selection.isSelected(u.id));
    const spare = spareSeats(orgMeta?.memberCount, orgMeta?.memberLimit);
    const closeBulk = () => { setOpen(null); selection.clear(); };
    const showRequests = facts.scope !== 'none';

    const options: CountedFilterOption[] = [
        { key: 'all', label: 'All', count: counts.all },
        { key: 'poor', label: 'Poor standing', count: counts.poor },
        { key: 'affiliates', label: 'Affiliates', count: counts.affiliates },
        ...(facts.scope === 'complete' ? [{ key: 'never', label: 'No requests yet', count: counts.never }] : []),
    ];

    const columns: Column<User>[] = [
        ...(selecting ? [{
            key: 'select',
            header: (
                <input
                    type="checkbox"
                    className={CHECK}
                    aria-label="Select every client shown"
                    checked={allVisible}
                    disabled={visibleIds.length === 0}
                    onChange={() => (allVisible ? selection.removeMany(visibleIds) : selection.addMany(visibleIds))}
                />
            ),
            width: '20px',
            render: (u: User) => <input type="checkbox" className={CHECK} aria-label={`Select ${u.name}`} checked={selection.isSelected(u.id)} onChange={() => selection.toggle(u.id)} />,
        } satisfies Column<User>] : []),
        {
            key: 'client',
            header: 'Client',
            width: 'minmax(0,2.2fr)',
            phone: true,
            render: (u) => {
                const word = wordOf(u.id);
                return (
                    <span className="flex items-center gap-3 min-w-0">
                        <MemberAvatar person={toChipData(u)} size={32} />
                        <span className="min-w-0 flex flex-col">
                            <span className="flex items-center gap-2 min-w-0">
                                <span className="truncate text-[13.5px] font-semibold text-ink">{u.name}</span>
                                {isMarkedWord(word) && (
                                    <StandingMark standing={word === 'not_checked' ? null : word} size="sm" className="shrink-0" data-assessment={word} />
                                )}
                                {u.isVip && <Chip size="sm" tone="warn" className="shrink-0 gap-1" data-testid="client-vip-chip"><i className="fa-solid fa-crown text-[8px]" aria-hidden="true" />VIP</Chip>}
                                {u.isAffiliate && <Chip size="sm" tone="info" className="shrink-0">Affiliate</Chip>}
                            </span>
                            {u.rsiHandle && <span className="truncate font-mono text-[11px] text-faint">{u.rsiHandle}</span>}
                        </span>
                    </span>
                );
            },
        },
        ...(showRequests ? [{
            key: 'requests',
            header: 'Requests',
            width: 'minmax(80px,0.55fr)',
            // A count read across, under its header (1f) — not pushed against the standing beside it.
            render: (u: User) => <span className="font-mono tabular-nums text-ink-2">{grouped(statsFor(facts.stats, u.id).filed)}</span>,
        } satisfies Column<User>] : []),
        {
            key: 'standing',
            header: 'Standing',
            width: 'minmax(170px,1fr)',
            phone: true,
            render: (u) => {
                const band = bandOf(u);
                const s = statsFor(facts.stats, u.id);
                if (band === null) return <span className="text-dim">·</span>;
                return (
                    <span className="flex items-baseline gap-2 min-w-0" data-band={band}>
                        <span className={cx('font-mono text-[15px] font-bold tabular-nums', BAND_TEXT[bandTone(band)])}>{band === 'NEW' ? '·' : String(Math.round(u.reputation ?? 0))}</span>
                        <span className={cx('text-[12.5px] font-semibold', BAND_TEXT[bandTone(band)])}>{bandWord(band)}</span>
                        {showRequests && s.refused > 0 && <span className="font-mono text-[11px] text-faint">{plural(s.refused, 'refusal', 'refusals')}</span>}
                    </span>
                );
            },
        },
        {
            key: 'joined',
            header: 'Joined',
            width: '80px',
            hideBelow: 'md',
            render: (u) => <span className="font-mono text-[12px] text-faint" title={fmt.date(u.createdAt)}>{shortAge(u.createdAt, now)}</span>,
        },
        { key: 'open', header: <span className="sr-only">Open</span>, width: '16px', render: () => <i className="fa-solid fa-chevron-right text-[11px] text-dim" aria-hidden="true" /> },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="clients-register">
            <FilterBar
                label="Filter clients"
                search={{ value: state.search, onChange: state.setSearch, placeholder: 'Name or handle', label: 'Search clients' }}
                quick={{ label: 'Filter clients by standing', options, value: filter, onChange: (k) => state.setFilter(k as ClientFilterKey), defaultValue: 'all' }}
                count={{ shown: rows.length, total: all.length, noun: 'clients', nounOne: 'client', order: state.order === 'newest' ? 'newest first' : 'lowest standing first', narrowedOnly: true }}
                viewLabel="Order"
                view={(
                    <Segmented
                        label="Order"
                        size="sm"
                        value={state.order}
                        onChange={(v) => state.setOrder(v as ClientOrder)}
                        options={[{ value: 'standing', label: 'By standing' }, { value: 'newest', label: 'Newest' }]}
                    />
                )}
                onClearAll={() => {
                    state.setSearch('');
                    state.setFilter('all');
                }}
            />
            <div className="flex flex-col">
                {selectedUsers.length > 0 && (
                    // The selected who are still clients: one promoted meanwhile is no longer one of them.
                    <div className="flex flex-wrap items-center gap-2 rounded-t-[12px] border border-b-0 border-accent-line bg-accent-soft px-[18px] py-2.5" role="toolbar" aria-label="Selected clients" data-testid="clients-bulk-bar">
                        <span className="text-[13px] font-semibold text-accent tabular-nums mr-2">{`${grouped(selectedUsers.length)} selected`}</span>
                        {canPromote && (
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-arrow-up text-[11px]" />} className="max-md:min-h-11" onClick={() => setOpen('promote')}>Promote to member</ActionButton>
                        )}
                        {canFlag && (
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-handshake text-[11px]" />} className="max-md:min-h-11" onClick={() => setOpen('affiliate')}>Set affiliate</ActionButton>
                        )}
                        {canFlag && (
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-crown text-[11px]" />} className="max-md:min-h-11" onClick={() => setOpen('vip')}>Set VIP</ActionButton>
                        )}
                        {canPromote && spare !== null && (
                            <span className="ml-auto text-[12px] text-mute" data-testid="clients-seats">{seatWords(selectedUsers.length, spare)}</span>
                        )}
                        <ActionButton variant="link" size="sm" className={cx('max-md:min-h-11', !(canPromote && spare !== null) && 'ml-auto')} onClick={selection.clear}>Clear</ActionButton>
                        <SelectMatching pageIds={visibleIds} matchIds={matchIds} isSelected={selection.isSelected} onSelectAll={() => selection.addMany(matchIds)} onClear={selection.clear} />
                    </div>
                )}
                <h2 ref={headRef} tabIndex={-1} className="sr-only">
                    {paged.total > 0 ? `Clients ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : 'Clients'}
                </h2>
                <RowTable<User>
                    key={paged.page}
                    columns={columns}
                    rows={paged.rows}
                    rowKey={(u) => String(u.id)}
                    caption="Clients"
                    onRowClick={onOpen}
                    selectedKey={selectedId !== null ? String(selectedId) : undefined}
                    rowClassName={(u) => (selection.isSelected(u.id) ? 'bg-accent-soft/60' : undefined)}
                    emptyState={state.search.trim() || filter !== 'all' ? 'No client matches.' : 'No clients yet.'}
                    className={cx('animate-rise', selectedUsers.length > 0 && 'rounded-t-none')}
                />
                {rows.length > 0 && (
                    <Pager
                        page={paged.page}
                        pages={paged.pages}
                        total={paged.total}
                        noun="clients"
                        nounOne="client"
                        onPage={paged.setPage}
                        size={pageSize}
                        onSize={setPageSize}
                        focusRef={headRef}
                        label="Client pages"
                        className="mt-3"
                    />
                )}
                {/* The total is the Pager's; what the request figures rest on is said only when it is less than the board. */}
                {requestScopeNote(facts) !== null && (
                    <p className="mt-2.5 text-[12px] text-mute" data-testid="clients-scope">{requestScopeNote(facts)}</p>
                )}
            </div>

            {open === 'promote' && <BulkPromoteToMemberModal selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'affiliate' && <BulkSetClientFlagModal flag="is_affiliate" selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'vip' && <BulkSetClientFlagModal flag="is_vip" selectedUsers={selectedUsers} onClose={closeBulk} />}
        </div>
    );
}
