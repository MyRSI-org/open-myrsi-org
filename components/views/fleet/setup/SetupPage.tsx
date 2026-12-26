import React, { useState } from 'react';
import type { FleetBerthView, FleetBerthsView, FleetGroupsView, FleetHull } from '../../../../types';
import { ActionButton, Chip, Comb, MonoLabel, TabStrip, type TabItem } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useNotification } from '../../../../contexts/NotificationContext';
import { withViewTransition } from '../../../../lib/motion';
import { SIZE_WORDS } from '../../../../lib/fleet/sizes';
import { useFleetRead } from '../useFleetRead';
import { landBerths, landGroups, landRegister } from '../fleetReads';
import { useFleetAct } from '../useFleetAct';
import { BlockSkeleton, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import GroupsReading from '../groups/GroupsReading';
import BerthDialog, { type BerthFormValue } from './BerthDialog';
import { berthTotals, overBy, oversize, sitesOf, sizeLimitWords, type Site } from './berthModel';
import ClaimTimer from './ClaimTimer';

/**
 * Where the org's hulls live and how they are organised, as two page tabs (the kit TabStrip; the tab rides the
 * address, `tab=groups`, replaced in place).
 *
 *   Berths           (1l) the figure first (hulls in a berth against the places there are, the berths over capacity in
 *                    warn), then each catalogue site as a card whose berths are combs (one tooth a place, the
 *                    taken ones in the accent, an extra one over capacity in warn, never a percentage),
 *                    long-term storage marked, and "Somewhere else" for the hulls with no berth, a legitimate
 *                    answer. Command groups the chain of command (GroupsReading, 1m): create, nest, place and
 *                    order, by drag and by its keyboard twin (the same calls, groupMoves.ts). Its tab counts
 *                    the hulls in no group (in warn).
 *
 * Private hulls are never counted at a berth and never named in a group. Hulls keeps a Command group filter and a
 * Command group grouping; its "Arrange the chain of command" opens the second tab.
 */
type SetupTab = 'berths' | 'groups';

export default function SetupPage({ shell }: { shell: FleetShellApi }) {
    const groupsOpen = shell.has('fleet:view');
    const tab: SetupTab = groupsOpen && shell.query?.tab === 'groups' ? 'groups' : 'berths';
    // One groups read for the page: the tab's badge on either tab, and the chain on its own tab (never read twice).
    const groups = useFleetRead(groupsOpen ? 'fleet_groups' : null, landGroups);
    // The register's listed hulls, only on the groups tab (the hulls to place).
    const register = useFleetRead(tab === 'groups' ? 'fleet_register' : null, landRegister);
    const rv = register.state.status === 'ok' ? register.state.data : null;
    const listed = rv && rv.hulls.status === 'ok' ? rv.hulls.rows.filter((hl) => !hl.archived && (hl.orgOwned || hl.claimLevel !== 'private')) : null;
    const loose = looseCount(groups.state.status === 'ok' ? groups.state.data : null, tab === 'groups' ? listed : null);
    const items: TabItem[] = [
        { key: 'berths', label: 'Berths' },
        ...(groupsOpen ? [{ key: 'groups', label: 'Command groups', ...(loose !== null && loose > 0 ? { badge: loose, tone: 'warn' as const } : {}) }] : []),
    ];
    const choose = (k: string) => withViewTransition(() => shell.setQuery?.(k === 'groups' ? { tab: 'groups' } : {}));
    const tabs = items.length > 1;

    return (
        <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-5" data-testid="fleet-page-setup" data-setup-tab={tab}>
            {tabs && <TabStrip items={items} value={tab} onChange={choose} idPrefix="setup" aria-label="Setup" data-testid="setup-tabs" />}
            <div role={tabs ? 'tabpanel' : undefined} id={tabs ? 'setup-panel' : undefined} aria-labelledby={tabs ? `setup-tab-${tab}` : undefined}
                className="flex flex-col gap-5" style={{ viewTransitionName: 'fleet-setup' } as React.CSSProperties}>
                {tab === 'groups' ? (
                    register.state.status === 'loading' ? <BlockSkeleton rows={6} label="Loading the hulls" />
                        : <GroupsReading shell={shell} read={groups} hulls={listed} booked={rv && rv.funnel.status === 'ok' ? new Set(rv.funnel.bookedNowIds) : null} onRetryHulls={register.reload} />
                ) : (
                    <>
                        <BerthsTab />
                        {/* The org's claim timer (fleet:manage, Setup's own gate), under the berths. */}
                        {shell.has('fleet:manage') && <ClaimTimer />}
                    </>
                )}
            </div>
        </div>
    );
}

/**
 * The hulls in no group, as the groups tab's "Not in a group" head counts them: the listed hulls not placed, once the
 * register is read (on that tab); the server's count, by the same rule, before then. Null when neither is read.
 */
function looseCount(groups: FleetGroupsView | null, listed: readonly FleetHull[] | null): number | null {
    if (!groups) return null;
    if (listed && groups.groups.status === 'ok') {
        const placed = new Set(groups.groups.rows.flatMap((g) => g.hulls.map((x) => x.hull.id)));
        return listed.filter((h) => !placed.has(h.id)).length;
    }
    return groups.unplaced.status === 'ok' ? groups.unplaced.count : null;
}

function BerthsTab() {
    const read = useFleetRead('fleet_berths', landBerths);
    const { act, busy } = useFleetAct();
    const { confirm } = useNotification();
    const [dialog, setDialog] = useState<{ berth: FleetBerthView | null } | null>(null);

    const view: FleetBerthsView | null = read.state.status === 'ok' ? read.state.data : null;
    const save = (berth: FleetBerthView | null, v: BerthFormValue) => {
        const payload = { platformLocationId: v.platformLocationId, name: v.name, maxSize: v.maxSize, capacity: v.capacity, storageOnly: v.storageOnly };
        const run = berth
            ? act('berth-save', 'fleet:update_berth', { berthId: berth.id, ...payload }, berth.occupants > v.capacity ? `Saved. ${v.name} is over capacity.` : 'Saved.')
            : act('berth-save', 'fleet:create_berth', payload, `${v.name} added.`);
        void run.then((res) => {
            if (res === null) return;
            setDialog(null);
            read.reload();
        });
    };
    const remove = (b: FleetBerthView) => {
        const words = b.occupants === 0 ? 'Nothing is on it.' : `${b.occupants} ${b.occupants === 1 ? 'hull' : 'hulls'} will read Somewhere else.`;
        void confirm({ title: `Delete ${b.name}?`, message: words, confirmText: 'Delete', variant: 'danger' }).then((ok) => {
            if (!ok) return;
            void act('berth-delete', 'fleet:delete_berth', { berthId: b.id, expectedHulls: b.occupants }, `${b.name} deleted.`).then((res) => {
                if (res === null) return;
                setDialog(null);
                read.reload();
            });
        });
    };

    const newBerth = (
        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} onClick={() => setDialog({ berth: null })} data-testid="berth-new">
            New berth
        </ActionButton>
    );

    return (
        <>
            {read.state.status === 'loading' ? <BlockSkeleton rows={6} label="Loading the berths" /> : !view || view.berths.status !== 'ok' ? (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-line bg-panel px-5 py-4" data-testid="berths-unavailable">
                    <Unavailable what="the berths" onRetry={read.reload} />
                    {newBerth}
                </div>
            ) : (
                <Berths rows={view.berths.rows} unplaced={view.unplaced.status === 'ok' ? view.unplaced.count : null} newBerth={newBerth} onEdit={(b) => setDialog({ berth: b })} />
            )}
            {dialog && (
                <BerthDialog berth={dialog.berth} busy={busy === 'berth-save'} onClose={() => setDialog(null)} onSave={(v) => save(dialog.berth, v)} onDelete={remove} />
            )}
        </>
    );
}

function Berths({ rows, unplaced, newBerth, onEdit }: { rows: FleetBerthView[]; unplaced: number | null; newBerth: React.ReactNode; onEdit: (b: FleetBerthView) => void }) {
    const totals = berthTotals(rows);
    const sites = sitesOf(rows);
    // One line at every width: the meta truncates before New berth leaves the crumb's line.
    const head = (
        <div className="flex items-center gap-x-4">
            <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="shrink-0 tracking-[0.16em]">Berths</MonoLabel>
            {rows.length > 0 && (
                <span className="min-w-0 truncate font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint tabular-nums" data-testid="berths-meta">
                    {totals.sites} {totals.sites === 1 ? 'site' : 'sites'} · {totals.berths} {totals.berths === 1 ? 'berth' : 'berths'} · {totals.placed} {totals.placed === 1 ? 'hull' : 'hulls'} placed
                </span>
            )}
            <span className="ml-auto shrink-0">{newBerth}</span>
        </div>
    );

    if (rows.length === 0) {
        return (
            <>
                {head}
                <section className="sf-enter relative overflow-clip rounded-xl border border-line bg-linear-to-br from-panel-2 to-panel px-6 py-10 md:px-10" data-testid="berths-empty">
                    <i aria-hidden="true" className="fa-solid fa-warehouse absolute -right-4 -bottom-6 text-[150px] text-accent/[0.06] -rotate-6" />
                    <h2 className="text-[24px] md:text-[28px] font-bold tracking-[-0.02em] text-ink">No berths yet.</h2>
                    {unplaced !== null && unplaced > 0 && (
                        <p className="relative mt-2 text-[13.5px] text-mute">{unplaced} {unplaced === 1 ? 'hull reads' : 'hulls read'} Somewhere else.</p>
                    )}
                </section>
            </>
        );
    }

    return (
        <>
            {head}
            {/* The focal figure: hulls in a berth, against the places there are. */}
            <div className="sf-enter flex flex-wrap items-end gap-x-8 gap-y-3" data-testid="berths-figure">
                <p className="flex items-baseline gap-2.5">
                    <span className="text-[44px] font-bold leading-none tracking-[-0.03em] text-ink tabular-nums">{totals.placed}</span>
                    <span className="text-[14px] text-ink-2">of {totals.capacity} places taken</span>
                </p>
                {unplaced !== null ? (
                    <p className="text-[13.5px] text-mute pb-1"><span className="font-semibold text-ink tabular-nums">{unplaced}</span> somewhere else</p>
                ) : <Unavailable what="the hulls with no berth" className="pb-1" />}
                {totals.over > 0 && (
                    <p className="inline-flex items-center gap-2 pb-1 text-[13.5px] font-semibold text-warn" data-testid="berths-over">
                        <i className="fa-solid fa-triangle-exclamation text-[12px]" aria-hidden="true" />
                        {totals.over} {totals.over === 1 ? 'berth is' : 'berths are'} over capacity
                    </p>
                )}
                {totals.oversize > 0 && (
                    <p className="inline-flex items-center gap-2 pb-1 text-[13.5px] font-semibold text-warn" data-testid="berths-oversize">
                        <i className="fa-solid fa-up-right-and-down-left-from-center text-[12px]" aria-hidden="true" />
                        {totals.oversize} {totals.oversize === 1 ? 'berth holds' : 'berths hold'} a hull too large for it
                    </p>
                )}
            </div>
            {/* Sites pack into rows of equal height: a site with many berths takes the whole row, the rest share one
                (Somewhere else among them) and grow to fill it, so no card sits beside a void. */}
            <div className="@container">
                <div className="flex flex-wrap items-stretch gap-4">
                    {sites.map((s) => <SiteCard key={s.key} site={s} onEdit={onEdit} />)}
                    <section className="sf-enter min-w-0 flex-1 basis-[19rem] rounded-xl border border-dashed border-line-strong px-5 py-4" data-testid="berths-nowhere">
                        <h3 className="flex items-center gap-2.5 text-[14.5px] font-semibold text-ink">
                            <i className="fa-solid fa-question text-[12px] text-mute" aria-hidden="true" />Somewhere else
                        </h3>
                        <p className="mt-2 text-[13px] leading-[1.5] text-mute">
                            {unplaced === null ? "Couldn't count them." : unplaced === 0 ? 'Every hull has a berth.' : `${unplaced} ${unplaced === 1 ? 'hull has' : 'hulls have'} no berth.`}
                        </p>
                    </section>
                </div>
            </div>
        </>
    );
}

function SiteCard({ site, onEdit }: { site: Site; onEdit: (b: FleetBerthView) => void }) {
    const wide = site.berths.length >= 3;
    const over = site.used > site.capacity;
    const span = Math.max(site.used, site.capacity) || 1;
    const storage = site.berths.every((b) => b.storageOnly);
    return (
        <section className={cx('@container sf-enter flex min-w-0 flex-col rounded-xl border border-line bg-panel overflow-hidden', wide ? 'basis-full' : 'flex-1 basis-[19rem]')} aria-labelledby={`site-${site.key}`} data-site={site.key}>
            {/* The region sits under the site's name and wraps there, never cut; the count never leaves the head. */}
            <header className="flex items-center gap-x-3 px-5 py-3.5 border-b border-line-2 bg-panel-2/50">
                <i className={cx('fa-solid shrink-0 self-start mt-[3px] text-[14px] text-accent', site.name === null ? 'fa-tag' : 'fa-city')} aria-hidden="true" />
                <span className="min-w-0 flex flex-col">
                    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <h3 id={`site-${site.key}`} className="text-[15px] font-bold tracking-[-0.005em] text-ink">{site.name ?? 'No site set'}</h3>
                        {storage && <Chip size="sm" boxed>Storage</Chip>}
                    </span>
                    {site.above && <span className="text-[12px] leading-[1.35] text-dim">{site.above}</span>}
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-3">
                    <span className={cx('font-mono text-[11px] font-semibold uppercase tracking-[0.12em] tabular-nums whitespace-nowrap', over ? 'text-warn' : 'text-mute')}>{site.used} of {site.capacity}</span>
                    <span aria-hidden="true" className="relative hidden @lg:block h-1.5 w-28 rounded-full bg-well">
                        <span className="sf-level-fill absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${(Math.min(site.used, site.capacity) / span) * 100}%` }} />
                        {over && <span className="sf-level-fill absolute inset-y-0 rounded-r-full bg-warn" style={{ left: `${(site.capacity / span) * 100}%`, width: `${((site.used - site.capacity) / span) * 100}%` }} />}
                    </span>
                </span>
            </header>
            <ul className="-mr-px -mb-px flex-1 grid grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
                {site.berths.map((b) => <BerthCell key={b.id} berth={b} siteStorage={storage} onEdit={() => onEdit(b)} />)}
            </ul>
        </section>
    );
}

function BerthCell({ berth, siteStorage, onEdit }: { berth: FleetBerthView; siteStorage: boolean; onEdit: () => void }) {
    const over = overBy(berth);
    const big = oversize(berth, berth.maxSize);
    const teeth = Math.max(berth.capacity, berth.occupants);
    return (
        <li className="group/berth relative flex flex-col gap-2.5 px-5 py-4 border-b border-r border-line-2" data-berth-cell={berth.id} data-over={over > 0 || undefined} data-oversize={big ?? undefined}>
            <div className="flex items-center gap-2 pr-10">
                <span className="truncate text-[14px] font-semibold text-ink">{berth.name}</span>
                <Chip size="sm">{SIZE_WORDS[berth.maxSize]}</Chip>
                {berth.storageOnly && !siteStorage && <Chip size="sm" boxed>Storage</Chip>}
            </div>
            {/* Up to 12 places the teeth share the cell's width; past that they are small teeth, as many as it holds. */}
            <Comb capacity={berth.capacity} held={berth.occupants} size={teeth > 12 ? 'sm' : 'md'} fill={teeth <= 12} words={over > 0 ? `${berth.occupants} of ${berth.capacity} · ${over} over` : `${berth.occupants} of ${berth.capacity}`} />
            <p className="text-[12px] text-dim">
                {sizeLimitWords(berth.maxSize)}
                {big && (
                    <span className="text-warn"> · holds a {SIZE_WORDS[big].toLowerCase()} hull</span>
                )}
            </p>
            <button type="button" onClick={onEdit} aria-label={`Edit ${berth.name}`} data-testid={`berth-edit-${berth.id}`}
                className="absolute right-3 top-3 inline-flex size-8 max-md:size-11 items-center justify-center rounded-md text-faint opacity-70 transition-[opacity,background-color,color] duration-150 hover:bg-ghost hover:text-ink group-hover/berth:opacity-100 focus-visible:opacity-100 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                <i className="fa-solid fa-pen text-[11px]" aria-hidden="true" />
            </button>
        </li>
    );
}
