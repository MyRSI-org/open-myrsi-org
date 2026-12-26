import React, { useCallback, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { isClientTier } from '../../../../lib/clientTier';
import type { ContractBand, ContractCursor, ContractRow, MarketplaceBlock } from '../../../../lib/marketplaceReads';
import { FilterBar, Pager, RowTable, Segmented, useCursorPages, usePageSize, type Column } from '../../../shared/ui';
import { MarketSkeleton, MarketUnavailable, TraderMark } from '../shared/marketParts';
import { kindWord, uec } from '../shared/marketWords';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import ContractRail from './ContractRail';
import {
    BAND_WORDS, CONTRACT_SIZES, bandOptions, bandTotal, contractsPayload, landContractsPage, orgScopeAllowed, rowStanding,
    type BandChoice,
} from './contractModel';

/**
 * The viewer's own (their member side), or, for a member who may act for the org (marketplace:sell_as_org on their role,
 * never the Client role), the org's. The kit FilterBar's counted quick row is the status (All · Offers · Live · Complete ·
 * Cancelled, each its exact count over the scope, no number where the counts could not be read); the kit RowTable draws each
 * contract with its rail (the one rail of 1o, in the row) and the other side as the read gives it; the kit Pager walks the
 * keyset. A skeleton before page 1 lands, Unavailable in words when it could not be read, "none" only on a read that
 * succeeded. A row opens its contract.
 */
export default function ContractsPage() {
    const { rpcAction, orgMeta } = useData();
    const { currentUser, hasPermission } = useAuth();
    const { openMarketplace } = useNavActions();
    const ownOrgName = useOwnOrgName();
    const headRef = useRef<HTMLHeadingElement>(null);
    const orgAllowed = orgScopeAllowed({ maySellAsOrg: hasPermission('marketplace:sell_as_org'), isClient: isClientTier(currentUser, orgMeta) });
    const [scopeChoice, setScopeChoice] = useState<'mine' | 'org'>('mine');
    const scope = orgAllowed ? scopeChoice : 'mine';
    const [band, setBand] = useState<BandChoice>('all');
    const [size, setSize] = usePageSize('marketplace-contracts', CONTRACT_SIZES);
    const [counted, setCounted] = useState<{ scope: string; counts: MarketplaceBlock<Record<ContractBand, number>> } | null>(null);

    const load = useCallback(async (cursor: ContractCursor | null) => {
        const page = landContractsPage(await rpcAction('marketplace:contracts', contractsPayload(scope, band, size, cursor)));
        if (!page) throw new Error('marketplace:contracts: not the read');
        setCounted({ scope, counts: page.counts });
        return { rows: page.rows, next: page.next };
    }, [rpcAction, scope, band, size]);
    const pages = useCursorPages<ContractRow, ContractCursor>(load, `${scope}|${band}|${size}`);
    // The counts are the scope's, whatever band is shown; drawn only while they are this scope's.
    const counts = counted !== null && counted.scope === scope ? counted.counts : null;
    const total = bandTotal(counts, band);
    const rows = pages.rows;
    const open = (r: ContractRow) => openMarketplace(null, { record: { kind: 'contract', id: r.id } });

    const columns: Column<ContractRow>[] = [
        {
            key: 'what', header: 'Contract', width: 'minmax(0,1.4fr)', phone: true, inRegion: false,
            render: (r) => (
                <span className="flex min-w-0 flex-col gap-1">
                    <span className="truncate text-[13px] font-semibold leading-tight text-ink" data-testid="contract-row-title">{r.title}</span>
                    <span className="truncate font-mono text-[10px] uppercase tracking-[0.04em] text-dim">{`${r.reference} · ${kindWord(r.kind)} · ${rowStanding(r)}`}</span>
                    {/* Below md the With column is not drawn: the other side rides here instead. */}
                    <span className="flex min-w-0 md:hidden" data-testid="contract-row-with">
                        <TraderMark face={r.counterparty} ownOrgName={ownOrgName} link="none" className="max-w-full" />
                    </span>
                </span>
            ),
        },
        { key: 'with', header: 'With', width: 'minmax(0,0.9fr)', hideBelow: 'md', inRegion: false, render: (r) => <TraderMark face={r.counterparty} ownOrgName={ownOrgName} link="none" className="max-w-full" /> },
        { key: 'rail', header: 'Where it stands', width: 'minmax(0,1.5fr)', phone: true, inRegion: false, render: (r) => <ContractRail rail={r.rail} compact className="w-full" /> },
        { key: 'total', header: 'Total', width: '112px', numeric: true, hideBelow: 'lg', inRegion: false, render: (r) => <span className={r.totalUec === null ? 'text-[11.5px] text-dim' : 'text-ink-2'}>{r.totalUec !== null ? uec(r.totalUec) : 'No aUEC'}</span> },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="marketplace-contracts" data-contract-scope={scope}>
            <FilterBar
                label="Filter the contracts"
                quick={{
                    label: 'Where they stand',
                    options: bandOptions(counts),
                    value: band,
                    defaultValue: 'all',
                    onChange: (k) => setBand((['offered', 'live', 'completed', 'cancelled'] as const).find((b) => b === k) ?? 'all'),
                    tone: 'accent',
                }}
                view={orgAllowed ? (
                    <Segmented
                        label="Whose contracts"
                        options={[{ value: 'mine', label: 'Mine' }, { value: 'org', label: "The org's" }]}
                        value={scope}
                        onChange={(v) => setScopeChoice(v === 'org' ? 'org' : 'mine')}
                        data-testid="contracts-scope"
                    />
                ) : undefined}
                count={{ shown: total, noun: 'contracts', nounOne: 'contract', order: 'Newest first', narrowedOnly: true }}
                onClearAll={() => setBand('all')}
            />

            {pages.status === 'error' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><MarketUnavailable what="the contracts" onRetry={pages.retry} data-testid="contracts-unavailable" /></div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><MarketSkeleton rows={4} label="Loading the contracts" /></div>
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-[11px] border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="contracts-empty">
                    <i className="fa-solid fa-file-signature text-[16px] text-faint" aria-hidden="true" />
                    {band === 'all' ? (scope === 'org' ? 'The org has no contracts yet.' : 'You have no contracts yet.') : `Nothing under ${BAND_WORDS[band]}.`}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <section aria-labelledby="marketplace-contracts-head" className="flex flex-col gap-3" data-testid="contracts-list">
                    <h2 id="marketplace-contracts-head" ref={headRef} tabIndex={-1} className="sr-only">{`Contracts, page ${pages.page}`}</h2>
                    <div key={pages.page} className="animate-rise">
                        <RowTable columns={columns} rows={rows} rowKey={(r) => r.id} caption="Contracts" onRowClick={open} />
                    </div>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="rounded-[11px] border border-line bg-panel"><MarketUnavailable what="the next page" onRetry={pages.retry} /></div>
                    )}
                    <Pager
                        page={pages.page}
                        pages={total !== null ? Math.max(1, Math.ceil(total / size)) : null}
                        total={total}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        noun="contracts"
                        nounOne="contract"
                        words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={setSize}
                        sizes={CONTRACT_SIZES}
                        focusRef={headRef}
                        label="Contract pages"
                    />
                </section>
            )}
        </div>
    );
}
