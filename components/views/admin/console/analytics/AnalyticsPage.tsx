import React, { useMemo, useState } from 'react';
import type { AdminAnalytics, AnalyticsRange, ConsoleBlock } from '../../../../../types';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useNavigation } from '../../../../../contexts/NavigationContext';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { ActionButton, MonoLabel, Panel, Segmented } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { subsetQuery, useConsoleRead } from '../shell/useConsoleRead';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import { HBars, Legend, OutcomeBar, StackedColumns, type Series, type StackColumn } from './charts';
import {
    ACTIVITY_TITLE, OUTCOMES, RANGES, RANGE_LABEL, applicationsTile, bucketLabel, bucketWords, clientsTile, landAnalytics,
    notRequestedLine, operationsTile, outcomeTotal, recruitmentOpenFor, successTile, type Tile,
} from './analyticsModel';

/**
 * Analytics. One range control above everything it scopes; four tiles (each only for a viewer who may read it);
 * the activity in stacked columns, the outcomes as one stacked bar, what clients ask for, and members joining
 * by month (1o's text keeps that fourth chart). Each chart can be read as a table. While a new range loads, the
 * old one stays on screen, dimmed (no skeleton flash).
 */
const OUTCOME_SERIES: readonly Series[] = OUTCOMES.map((o) => ({ key: o.key, label: o.label, tone: o.tone }));
const JOIN_SERIES: readonly Series[] = [{ key: 'joined', label: 'Joined', tone: 'accent' }];
const TOP_TYPES = 6;

/** A tile; with `onOpen` the whole tile is the way to the figure's records (never drawn for a viewer who may not open them). */
export function TileCard({ tile, onOpen }: { tile: Tile; onOpen?: () => void }) {
    const Root = onOpen ? 'button' : 'div';
    return (
        <Root
            {...(onOpen ? { type: 'button' as const, onClick: onOpen, 'data-tile-link': '' } : {})}
            className={cx('rounded-[11px] border px-4 py-3.5 min-w-0 text-left', onOpen && 'hover:border-accent/50 focus-visible:outline-2 max-md:min-h-11', tile.wholeOrg ? 'border-info/35 bg-info/5' : 'border-line bg-panel')} data-tile={tile.key}>
            {/* Spans inside, so the linked tile (a button) holds only phrasing content. */}
            <MonoLabel as="span" size="xs" tone={tile.wholeOrg ? 'info' : 'faint'} className="block">{tile.label}</MonoLabel>
            <span className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-[22px] leading-none font-semibold text-ink">{tile.value}</span>
                <span className="text-[12px] leading-[1.4] text-mute">{tile.sub}</span>
            </span>
        </Root>
    );
}

function TileUnavailable({ label, onRetry }: { label: string; onRetry: () => Promise<void> }) {
    return (
        <div className="rounded-[11px] border border-line bg-panel px-4 py-3.5 min-w-0">
            <MonoLabel as="div" size="xs" tone="faint">{label}</MonoLabel>
            <ConsoleUnavailable compact onRetry={onRetry} />
        </div>
    );
}

function ChartCard({ icon, title, meta, children, table, testId }: {
    icon: string;
    title: string;
    meta?: React.ReactNode;
    children: React.ReactNode;
    table?: React.ReactNode;
    testId?: string;
}) {
    const [asTable, setAsTable] = useState(false);
    return (
        <Panel as="section" padding="none" aria-label={title} data-testid={testId} className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-4">
                <i className={cx('fa-solid', icon, 'text-[12px] text-accent')} aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
                <span className="flex-1" />
                {meta}
                {table != null && (
                    <ActionButton variant="link" size="sm" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)} className="max-md:min-h-11">
                        {asTable ? 'Chart' : 'Table'}
                    </ActionButton>
                )}
            </div>
            <div className="px-5 pb-5 pt-4">{asTable && table != null ? table : children}</div>
        </Panel>
    );
}

function DataTable({ head, rows }: { head: string[]; rows: Array<{ key: string; cells: Array<{ col: string; value: string | number }> }> }) {
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
                <thead>
                    <tr>{head.map((h) => <th key={h} scope="col" className="pb-2 pr-4 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-faint">{h}</th>)}</tr>
                </thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.key} className="border-t border-line-2">
                            {r.cells.map((c) => (
                                <td key={c.col} className={cx('py-1.5 pr-4', typeof c.value === 'number' ? 'font-mono tabular-nums text-ink' : 'text-ink-2')}>
                                    {typeof c.value === 'number' ? grouped(c.value) : c.value}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export default function AnalyticsPage({ page }: ConsolePageRenderProps) {
    const [range, setRange] = useState<AnalyticsRange>('7d');
    const query = useMemo(() => subsetQuery('admin_analytics', { range }), [range]);
    const { read, retry } = useConsoleRead(query, landAnalytics);
    // The last body that landed, so a new range swaps in without a skeleton flash.
    const [shown, setShown] = useState<AdminAnalytics | null>(null);
    if (read.status === 'ok' && read.data !== shown) setShown(read.data);
    const data = read.status === 'ok' ? read.data : shown;
    const loadingNew = read.status === 'loading' && shown !== null;
    const ctx = useViewGateContext();
    const { open } = useConsoleAddress();
    const { openPeopleOps } = useNavigation();

    const segmented = (
        <Segmented
            label="Range"
            size="sm"
            // 44px targets on a phone: each segment fills the rail's height there.
            className="max-md:[&_[role=radio]]:min-h-[38px]"
            value={range}
            onChange={(v) => setRange(v as AnalyticsRange)}
            options={[
                { value: RANGES[0], label: RANGE_LABEL['7d'] },
                { value: RANGES[1], label: RANGE_LABEL['30d'] },
                { value: RANGES[2], label: RANGE_LABEL['6m'] },
            ]}
        />
    );

    let body: React.ReactNode;
    if (read.status === 'error') body = <ConsoleUnavailable onRetry={retry} />;
    else if (data === null) body = <ConsoleSkeleton rows={6} />;
    else {
        const requests = data.requests;
        const r = requests.state === 'ok' ? requests.data : null;
        const range0 = data.range;
        const tiles: React.ReactNode[] = [];
        tiles.push(r ? <TileCard key="success" tile={successTile(r, range0)} /> : <TileUnavailable key="success" label="Success rate" onRetry={retry} />);
        if (data.operations) {
            tiles.push(data.operations.state === 'ok'
                ? <TileCard key="operations" tile={operationsTile(data.operations.data)} />
                : <TileUnavailable key="operations" label="Active operations" onRetry={retry} />);
        }
        if (data.clients) {
            tiles.push(data.clients.state === 'ok'
                ? <TileCard key="clients" tile={clientsTile(data.clients.data, range0)} />
                : <TileUnavailable key="clients" label="Registered clients" onRetry={retry} />);
        }
        if (data.applications) {
            tiles.push(data.applications.state === 'ok'
                ? <TileCard key="applications" tile={applicationsTile(data.applications.data)} onOpen={recruitmentOpenFor(ctx) ? () => openPeopleOps('recruitment', { tab: 'board' }) : undefined} />
                : <TileUnavailable key="applications" label="Pending applications" onRetry={retry} />);
        }

        const columns: StackColumn[] = r ? r.activity.map((a) => ({
            key: a.bucket, label: bucketLabel(a.bucket, range0), words: bucketWords(a.bucket),
            values: { ...a.outcomes },
        })) : [];
        const counts = r ? { ...r.outcomes } : {};
        const typeRows = r ? r.byType.slice(0, TOP_TYPES).map((t) => ({ key: t.type, label: t.type, value: t.count })) : [];
        const totalTypes = r ? r.byType.length + r.typesNotRequested.length : 0;
        const notAsked = r ? notRequestedLine(r.typesNotRequested, r.scope) : null;
        const joins: ConsoleBlock<Array<{ month: string; joined: number }>> = data.memberJoins;
        const joinColumns: StackColumn[] = joins.state === 'ok'
            ? joins.data.map((m) => ({ key: m.month, label: bucketLabel(m.month, '6m'), words: bucketWords(m.month), values: { joined: m.joined } }))
            : [];
        const scopeNote = r && r.scope === 'yours' ? <MonoLabel size="xs" tone="mute">Requests you can see</MonoLabel> : null;

        body = (
            <div className={cx('flex flex-col gap-4 transition-opacity duration-200', loadingNew && 'opacity-60')} aria-busy={loadingNew || undefined}>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3" data-testid="analytics-tiles">{tiles}</div>

                <ChartCard
                    icon="fa-chart-column"
                    title={ACTIVITY_TITLE[range0]}
                    testId="activity-chart"
                    meta={r ? <div className="flex flex-wrap items-center gap-3">{scopeNote}<Legend series={OUTCOME_SERIES} /></div> : null}
                    table={r ? (
                        <DataTable
                            head={['Day', ...OUTCOMES.map((o) => o.label)]}
                            rows={columns.map((c) => ({ key: c.key, cells: [{ col: 'day', value: c.words }, ...OUTCOMES.map((o) => ({ col: o.key, value: c.values[o.key] ?? 0 }))] }))}
                        />
                    ) : undefined}
                >
                    {r ? (
                        <StackedColumns columns={columns} series={OUTCOME_SERIES} label={ACTIVITY_TITLE[range0]} everyNth={range0 === '30d' ? 5 : 1} />
                    ) : <ConsoleUnavailable onRetry={retry} />}
                </ChartCard>

                <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-4">
                    <ChartCard icon="fa-chart-simple" title="Request outcomes" testId="outcomes-chart" meta={scopeNote}>
                        {r ? <OutcomeBar series={OUTCOME_SERIES} values={counts} total={outcomeTotal(r.outcomes)} noun={r.scope === 'org' ? 'requests' : 'requests you can see'} />
                            : <ConsoleUnavailable onRetry={retry} />}
                    </ChartCard>
                    <ChartCard
                        icon="fa-list-ol"
                        title="What clients ask for"
                        testId="types-chart"
                        // The bars count the same requests as the rest of the block: a scoped viewer is told so here too.
                        meta={r && (totalTypes > 0 || scopeNote !== null) ? (
                            <div className="flex flex-wrap items-center gap-3">
                                {scopeNote}
                                {totalTypes > 0 && <MonoLabel size="xs" tone="faint">{`Top ${Math.min(TOP_TYPES, r.byType.length)} of ${grouped(totalTypes)} types`}</MonoLabel>}
                            </div>
                        ) : null}
                    >
                        {r ? (
                            <div className="flex flex-col gap-4">
                                {typeRows.length > 0
                                    ? <HBars rows={typeRows} label="Requests by service type" />
                                    : <p className="text-[13px] text-mute">No requests in this range.</p>}
                                {notAsked !== null && (
                                    <p className="border-t border-line-2 pt-3 text-[12.5px] text-mute">
                                        {notAsked}
                                        {/* A nudge to review service types only on the org's own count, never on a scoped one. */}
                                        {r.scope === 'org' && canOpenConsolePage('platform.servicetypes', ctx) && (
                                            <>
                                                {' '}
                                                <ActionButton variant="link" size="sm" onClick={() => open('platform.servicetypes')}>Review service types</ActionButton>
                                            </>
                                        )}
                                    </p>
                                )}
                            </div>
                        ) : <ConsoleUnavailable onRetry={retry} />}
                    </ChartCard>
                </div>

                <ChartCard
                    icon="fa-user-plus"
                    title="Members who joined"
                    testId="joins-chart"
                    meta={<MonoLabel size="xs" tone="faint">Last six months</MonoLabel>}
                    table={joins.state === 'ok' ? (
                        <DataTable head={['Month', 'Joined']} rows={joinColumns.map((c) => ({ key: c.key, cells: [{ col: 'month', value: c.words }, { col: 'joined', value: c.values.joined ?? 0 }] }))} />
                    ) : undefined}
                >
                    {joins.state === 'ok'
                        ? <StackedColumns columns={joinColumns} series={JOIN_SERIES} label="Members who joined, by month" height={120} valueOnCap />
                        : <ConsoleUnavailable onRetry={retry} />}
                </ChartCard>
            </div>
        );
    }

    return (
        <ConsolePage
            page={page}
            explainer="How the org has been doing."
            actions={segmented}
            footnoteVerb="see"
        >
            {body}
        </ConsolePage>
    );
}
