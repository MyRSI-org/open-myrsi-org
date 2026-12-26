import React, { useMemo, useRef, useState } from 'react';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { HeldInputContext, useHeldInputs } from '../../../../shared/ui/surface/heldInput';
import type { StructurePositionRow } from '../../../../../types';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { moduleOn } from '../../../../../lib/modules';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, useStructure, useStructureRefreshKey } from '../../../../../hooks/useStructure';
import { ActionButton, Chip, FilterBar, Modal, Pager, RowTable, Segmented, StatusChip, usePagedRows, usePageSize } from '../../../../shared/ui';
import type { BarFacet, Column } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage, { ConsoleFootnote } from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import PositionEditor from './PositionEditor';
import {
    ADVERTISE_WORDS, filterPositions, grouped, ladderOrder, plural, positionCounts, refusalWords, requirementLabel, unitTreeRows, vacancyWords,
    type PositionFilter,
} from './structureModel';
import { PHONE_QUERY, useMediaQuery } from './useMedia';

/**
 * Structure › Positions: the one table. A position names the unit it sits in, the minimum rank it advises and the
 * certifications it asks for — and every one of them ADVISES. A row opens its editor in place (the page's `item`; at
 * 390 the editor is a bottom sheet), and a changed bar shows, before the save, who it leaves below it and how many
 * members HR would rank as meeting it.
 *
 * The positions' writers are `admin:*_position` on hr:manage:positions with NO module switch: this page works with
 * People Ops off. "In HR" is drawn only when the server sends HR's open listings (hr:view with HR on) — never inferred
 * here.
 *
 * On the one filter bar and pager: the search first, Unit and Min rank as round menus, All / Listed in HR / Unfilled
 * as the counted quick row, One list / By unit as the bar's view control, and the kit Pager at the foot (25 a page
 * by default); a unit that runs on past a page heads the next one "continued".
 */
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A row of the page: a unit's head (By unit; `continued` when the page starts inside it) or a position. */
type PositionItem = { kind: 'unit'; key: string; title: string; continued: boolean } | { kind: 'position'; p: StructurePositionRow };

export default function PositionsPage({ page, item }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const { certifications = [], specializationTags = [] } = useMembers();
    const { rpcAction, refreshMainState, orgMeta } = useData();
    const { addToast, confirm } = useNotification();
    const phone = useMediaQuery(PHONE_QUERY);

    // Re-read on the slices realtime refreshes: units and ranks (reference_update) and the roster (user_update — a member
    // given a position elsewhere moves its holders, Unfilled and what blocks a delete).
    const refreshKey = useStructureRefreshKey();
    const { read, retry } = useStructure(refreshKey);
    const [filter, setFilter] = useState<PositionFilter>('all');
    const [byUnit, setByUnit] = useState(false);
    const [search, setSearch] = useState('');
    const [unitFilter, setUnitFilter] = useState<number | 'none' | null>(null);
    const [rankFilter, setRankFilter] = useState<number | 'any' | null>(null);
    const [pageSize, setPageSize] = usePageSize('console.positions');
    const headRef = useRef<HTMLHeadingElement>(null);
    const [deleteState, setDeleteState] = useState<{ id: number; busy: boolean; error: string | null } | null>(null);

    const subset = read.status === 'ok' ? read.data : null;
    const rows = useMemo(() => (subset ? blockData(subset.positions) : null), [subset]);
    const units = useMemo(() => (subset ? blockData(subset.units) ?? [] : []), [subset]);
    const ladder = useMemo(() => ladderOrder(subset ? blockData(subset.ranks) ?? [] : []), [subset]);
    const listingsShown = subset?.hrListings === 'shown';
    const hrOn = moduleOn(orgMeta?.features as Record<string, { enabled?: boolean }> | undefined, 'hr');

    const certificationNames = useMemo(() => new Map(certifications.map((c) => [c.id, c.name])), [certifications]);
    const specialisationNames = useMemo(() => new Map(specializationTags.map((s) => [s.id, s.name])), [specializationTags]);
    const names = { certifications: certificationNames, specialisations: specialisationNames };
    const unitName = (id: number | null) => (id === null ? null : units.find((u) => u.id === id)?.name ?? null);
    const rankName = (id: number | null) => (id === null ? null : ladder.find((r) => r.id === id)?.name ?? null);

    const creating = item === 'new';
    const editingId = item !== null && /^[1-9][0-9]{0,9}$/.test(item) ? Number(item) : null;
    const editing = rows && editingId !== null ? rows.find((r) => r.id === editingId) ?? null : null;
    const missing = editingId !== null && rows !== null && editing === null;
    const canRoster = canOpenConsolePage('people.members', ctx);

    const sorted = useMemo(() => (rows ? [...rows].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id) : []), [rows]);
    // The unit a position is filed under here: its own when the org still has it, else No unit.
    const unitKey = (p: StructurePositionRow): number | 'none' => (p.unitId !== null && units.some((u) => u.id === p.unitId) ? p.unitId : 'none');
    const term = search.trim().toLowerCase();
    const bySearch = (p: StructurePositionRow) => !term || p.name.toLowerCase().includes(term);
    const byUnitFilter = (p: StructurePositionRow) => unitFilter === null || unitKey(p) === unitFilter;
    const byRank = (p: StructurePositionRow) => rankFilter === null || (rankFilter === 'any' ? p.minRankId === null : p.minRankId === rankFilter);
    const quickFilter: PositionFilter = filter === 'listed' && !listingsShown ? 'all' : filter;
    // The quick row counts what the search and the menus leave; each menu counts what the others leave.
    const narrowed = sorted.filter((p) => bySearch(p) && byUnitFilter(p) && byRank(p));
    const counts = positionCounts(narrowed, listingsShown);
    const visible = filterPositions(narrowed, quickFilter);
    const forUnit = filterPositions(sorted.filter((p) => bySearch(p) && byRank(p)), quickFilter);
    const forRank = filterPositions(sorted.filter((p) => bySearch(p) && byUnitFilter(p)), quickFilter);
    const facets: BarFacet[] = [
        {
            key: 'unit', name: 'Unit', icon: 'fa-people-group', value: unitFilter, anyCount: forUnit.length,
            options: [
                { value: 'none', label: 'No unit', count: forUnit.filter((p) => unitKey(p) === 'none').length },
                ...unitTreeRows(units).map((r) => ({ value: r.unit.id, label: r.unit.name, count: forUnit.filter((p) => unitKey(p) === r.unit.id).length })),
            ],
            onChange: (v) => setUnitFilter(v === null ? null : v === 'none' ? 'none' : Number(v)),
        },
        {
            key: 'rank', name: 'Min rank', icon: 'fa-award', value: rankFilter, anyCount: forRank.length,
            options: [
                { value: 'any', label: 'Any rank', count: forRank.filter((p) => p.minRankId === null).length },
                ...ladder.map((r) => ({ value: r.id, label: r.name, count: forRank.filter((p) => p.minRankId === r.id).length })),
            ],
            onChange: (v) => setRankFilter(v === null ? null : v === 'any' ? 'any' : Number(v)),
        },
    ];
    const anyNarrowing = term !== '' || unitFilter !== null || rankFilter !== null || quickFilter !== 'all';
    const clearAll = () => { setSearch(''); setUnitFilter(null); setRankFilter(null); setFilter('all'); };

    const close = () => setItem(null);
    // The phone sheet asks while the position editor in it holds a change.
    const held = useHeldInputs();
    const discardQuestion = useDiscardQuestion();
    const settle = async () => {
        await retry();
        void refreshMainState();
    };

    const save = async (row: StructurePositionRow | null, fields: Record<string, unknown>) => {
        if (row) {
            await rpcAction('admin:update_position', { positionId: row.id, ...fields });
            addToast(`Saved ${typeof fields.name === 'string' ? fields.name : row.name}`, null, '', { variant: 'success' });
            close();
            await settle();
            return;
        }
        const created = await rpcAction('admin:create_position', fields);
        addToast(`Created ${String(fields.name)}`, null, '', { variant: 'success' });
        await settle();
        const id = (created as { id?: unknown } | null)?.id;
        setItem(isId(id) ? String(id) : null);
    };

    const remove = async (row: StructurePositionRow) => {
        const ok = await confirm({ title: `Delete ${row.name}?`, message: 'Members’ records keep its name; its requirements go with it. This cannot be undone.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        setDeleteState({ id: row.id, busy: true, error: null });
        try {
            await rpcAction('admin:delete_position', { positionId: row.id });
            addToast(`Deleted ${row.name}`, null, '', { variant: 'success' });
            setDeleteState(null);
            close();
            await settle();
        } catch (err) {
            // 409 POSITION_IN_USE: the counts and the way out, in the server's words.
            setDeleteState({ id: row.id, busy: false, error: refusalWords(err, 'The position was not deleted. Try again.') });
        }
    };

    const editor = (row: StructurePositionRow | null) => (
        <PositionEditor
            key={row ? `p${row.id}` : 'new'}
            mode={row ? 'edit' : 'create'}
            row={row}
            units={units}
            ladder={ladder}
            certificationNames={certificationNames}
            specialisationNames={specialisationNames}
            hrOn={hrOn}
            listingsShown={listingsShown}
            preview={(proposed) => rpcAction('admin:preview_position_requirements', { positionId: row?.id, proposed })}
            save={(fields) => save(row, fields)}
            reload={retry}
            onCancel={close}
            onDelete={() => { if (row) void remove(row); }}
            deleteBusy={row !== null && deleteState !== null && deleteState.id === row.id && deleteState.busy}
            deleteError={row && deleteState?.id === row.id ? deleteState.error : null}
            onOpenRoster={canRoster ? () => open('people.members') : null}
        />
    );

    const columns: Column<StructurePositionRow>[] = [
        {
            key: 'position', header: 'Position', width: 'minmax(0,1.6fr)', phone: true,
            render: (p) => (
                // Where the column is narrow (1024) the Never filled chip drops under the name rather than cutting it.
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className={cx('min-w-0 max-w-full truncate text-[14px] font-semibold', editingId === p.id ? 'text-accent' : 'text-ink')}>{p.name}</span>
                    {p.filledOnRecord === false && <StatusChip word="Never filled" size="sm" />}
                </span>
            ),
        },
        { key: 'unit', header: 'Unit', width: 'minmax(0,1fr)', hideBelow: 'md', render: (p) => unitName(p.unitId) ?? <span className="text-faint">No unit</span> },
        { key: 'rank', header: 'Min rank', width: 'minmax(0,1fr)', render: (p) => rankName(p.minRankId) ?? <span className="text-faint">Any rank</span> },
        {
            key: 'requires', header: 'Requires', width: 'minmax(0,1.4fr)', hideBelow: 'lg',
            render: (p) => (p.requirements.length === 0
                ? <span className="text-faint">·</span>
                : (
                    <span className="flex min-w-0 flex-wrap gap-1">
                        {p.requirements.map((r) => <Chip key={`${r.kind}:${r.kind === 'certification' ? r.certificationId : r.kind === 'specialisation' ? r.specialisationId : r.days}`} size="sm">{requirementLabel(r, names)}</Chip>)}
                    </span>
                )),
        },
        {
            key: 'holders', header: 'Holders', width: '84px', numeric: true, phone: true,
            render: (p) => (
                <>
                    {/* The cell is nowrap (a numeric column); the phone line wraps whole, never clipped. */}
                    <span className="block text-left sm:hidden text-[12px] text-mute whitespace-normal break-words" data-position-phone-line="">

                        {[unitName(p.unitId) ?? 'No unit', rankName(p.minRankId) ? `${rankName(p.minRankId)}+` : 'Any rank', plural(p.holders, 'holder', 'holders'), vacancyWords(p.want, p.holders).words, listingsShown ? (p.listedInHr ? 'listed' : null) : null].filter(Boolean).join(' · ')}
                    </span>
                    <span className={cx('max-sm:hidden', p.holders === 0 && p.filledOnRecord === false ? 'text-warn' : 'text-ink')}>{grouped(p.holders)}</span>
                </>
            ),
        },
        // 7a: WANT is the one number the org types; Vacancies is arithmetic on it and the holders.
        {
            key: 'want', header: 'Want', width: '72px', numeric: true, hideBelow: 'md',
            render: (p) => (p.want === null ? <span className="text-faint">·</span> : <span className="text-ink">{grouped(p.want)}</span>),
        },
        {
            key: 'vacancies', header: 'Vacancies', width: '116px',
            render: (p) => {
                const v = vacancyWords(p.want, p.holders);
                return <Chip tone={v.tone === 'mute' ? 'neutral' : v.tone} size="sm" data-vacancy={v.words}>{v.words}</Chip>;
            },
        },
        {
            key: 'advertise', header: 'Advertised', width: '120px', hideBelow: 'lg',
            render: (p) => <span className={cx('text-[12.5px]', p.advertise === 'none' ? 'text-faint' : 'text-ink-2')} data-advertise={p.advertise}>{ADVERTISE_WORDS[p.advertise]}</span>,
        },
        ...(listingsShown ? [{
            key: 'hr', header: 'In Openings', width: '112px',
            render: (p: StructurePositionRow) => <StatusChip word={p.listedInHr ? 'Listed' : 'Not listed'} size="sm" />,
        }] : []),
    ];

    // By unit: the units in tree order, No unit last; one list: A to Z. Then paged.
    const unitOrder = [...unitTreeRows(units).map((r) => r.unit.id as number | 'none'), 'none' as const];
    const ordered = byUnit ? [...visible].sort((a, b) => unitOrder.indexOf(unitKey(a)) - unitOrder.indexOf(unitKey(b))) : visible;
    const resetKey = [byUnit, quickFilter, term, unitFilter, rankFilter].join('|');
    const paged = usePagedRows(ordered, pageSize, resetKey);

    // The position the address names opens its editor where its row is: an `item` past the page on screen (a reload,
    // Back, a link, a new position whose name sorts later) brings that page up, again when the filters move the row;
    // paging away by hand afterwards is the reader's own. One the filters leave out is drawn above the table, as New
    // position is, so an addressed editor is never nowhere.
    const editIndex = editing ? ordered.findIndex((p) => p.id === editing.id) : -1;
    const jumpKey = editing ? `${editing.id}|${resetKey}|${pageSize}` : null;
    const [jumpedFor, setJumpedFor] = useState<string | null>(null);
    if (jumpKey !== jumpedFor) {
        setJumpedFor(jumpKey);
        // Always set, even to the page on screen: a reset the pager queued this render must not win over it.
        if (editIndex >= 0) paged.setPage(Math.floor(editIndex / pageSize) + 1);
    }
    const editingOffList = editing !== null && editIndex < 0 && !phone;

    // One table at the page's inset (as Members and Clients): By unit, a group row heads each unit on the page,
    // "continued" when the page starts inside it.
    const items: PositionItem[] = [];
    paged.rows.forEach((p, i) => {
        const k = unitKey(p);
        if (byUnit && (i === 0 || unitKey(paged.rows[i - 1]) !== k)) {
            const before = i === 0 && paged.from > 1 ? ordered[paged.from - 2] : undefined;
            items.push({ kind: 'unit', key: String(k), title: k === 'none' ? 'No unit' : unitName(k) ?? 'Unit', continued: before !== undefined && unitKey(before) === k });
        }
        items.push({ kind: 'position', p });
    });
    const inUnitCount = (key: string) => ordered.filter((p) => String(unitKey(p)) === key).length;
    const itemColumns: Column<PositionItem>[] = columns.map((c) => ({ ...c, render: (i: PositionItem) => (i.kind === 'position' ? c.render(i.p) : null) }));
    const unitHead = (i: PositionItem) => (i.kind !== 'unit' ? null : (
        <div className="flex min-h-9 items-center gap-2.5 px-[18px] py-[7px]" data-unit-head={i.title} data-continued={i.continued || undefined}>
            <i className="fa-solid fa-people-group text-[10px] text-accent" aria-hidden="true" />
            <h3 className="min-w-0 truncate text-[12.5px] font-semibold text-ink">{i.title}</h3>
            <span className="font-mono text-[11px] tabular-nums text-faint">{`${grouped(inUnitCount(i.key))}${i.continued ? ' · continued' : ''}`}</span>
        </div>
    ));

    const filterOptions = [
        { key: 'all', label: 'All', count: counts.all },
        ...(counts.listed !== null ? [{ key: 'listed', label: 'Listed in Openings', count: counts.listed }] : []),
        { key: 'unfilled', label: 'Unfilled', count: counts.unfilled },
    ];

    const body = () => {
        if (read.status === 'loading') return <div className="p-6"><ConsoleSkeleton rows={8} /></div>;
        if (read.status === 'error' || rows === null) return <div className="px-4 py-6 md:px-6"><ConsoleUnavailable onRetry={retry} /></div>;
        return (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="positions-main">
                <div className="flex flex-col gap-4 px-4 pt-6 pb-4 md:px-8">
                    <div className="min-w-0">
                        {/* The area's header holds the page's h1; the tab names this page. */}
                        <h2 className="sr-only">Positions</h2>
                        <p className="max-w-[680px] text-[14px] leading-[1.6] text-ink-2">
                            The job a member does inside their unit, and how many of them the org wants. What a position asks for is advice: People Ops and Operations rank who fits it, and nobody is refused.
                        </p>
                    </div>
                    <FilterBar
                        label="Filter positions"
                        search={{ value: search, onChange: setSearch, placeholder: 'Position name', label: 'Search positions' }}
                        facets={facets}
                        quick={{ label: 'Show positions', options: filterOptions, value: quickFilter, onChange: (k) => setFilter(k as PositionFilter), defaultValue: 'all', tone: (k) => (k === 'unfilled' ? 'warn' : 'accent') }}
                        count={{ shown: visible.length, total: sorted.length, noun: 'positions', nounOne: 'position', order: byUnit ? 'by unit' : 'A to Z', narrowedOnly: true }}
                        viewLabel="Arrange"
                        view={(
                            <Segmented
                                label="Arrange"
                                size="sm"
                                value={byUnit ? 'unit' : 'list'}
                                onChange={(v) => setByUnit(v === 'unit')}
                                options={[{ value: 'list', label: 'One list' }, { value: 'unit', label: 'By unit' }]}
                            />
                        )}
                        onClearAll={clearAll}
                    />
                </div>
                {/* An editor of its own above the table: a new position, or one the filters leave out of the list. */}
                {((creating && !phone) || editingOffList) && (
                    <div className="px-4 pb-4 md:px-8">
                        <div className="rounded-[13px] border border-accent-line bg-panel p-4" data-testid="position-editor-above">
                            {editor(creating ? null : editing)}
                        </div>
                    </div>
                )}
                {missing && <p className="px-4 pb-3 text-[13px] text-mute md:px-8" role="status">That position isn’t here any more.</p>}
                <h2 ref={headRef} tabIndex={-1} className="sr-only">
                    {paged.total > 0 ? `Positions ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : 'Positions'}
                </h2>
                {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                <div key={paged.page} className="px-4 md:px-8 animate-rise" data-positions-page={paged.page}>
                    <RowTable<PositionItem>
                        caption="Positions"
                        columns={itemColumns}
                        rows={items}
                        rowKey={(i) => (i.kind === 'unit' ? `u-${i.key}` : String(i.p.id))}
                        groupRow={unitHead}
                        // 2d draws the positions at the ladder's pitch (2c): the kit's compact rows, never under its 44px floor.
                        density="compact"
                        selectedTone="accent"
                        selectedKey={editing ? String(editing.id) : undefined}
                        onRowClick={(i) => { if (i.kind === 'position' && i.p.id !== editingId) { setDeleteState(null); setItem(String(i.p.id)); } }}
                        renderExpanded={phone ? undefined : (i) => (i.kind === 'position' && i.p.id === editingId ? editor(i.p) : null)}
                        expandedKey={phone ? undefined : editing && !editingOffList ? String(editing.id) : null}
                        expandControl="none"
                        emptyState={anyNarrowing ? 'No position matches.' : 'No positions yet. Make the first with New position.'}
                    />
                </div>
                {visible.length > 0 && (
                    <div className="px-4 pt-3 md:px-8">
                        <Pager
                            page={paged.page}
                            pages={paged.pages}
                            total={paged.total}
                            noun="positions"
                            nounOne="position"
                            onPage={paged.setPage}
                            size={pageSize}
                            onSize={setPageSize}
                            focusRef={headRef}
                            label="Position pages"
                        />
                    </div>
                )}
                {listingsShown && (
                    <p className="px-4 pt-4 text-[12px] leading-[1.5] text-faint md:px-8">
                        “In Openings” means a recruiter has an open listing for it.
                    </p>
                )}
                <ConsoleFootnote page={page} className="px-4 pb-6 md:px-8" />
            </div>
        );
    };

    return (
        <ConsolePage
            page={page}
            chrome="split"
            barActions={(
                <ActionButton size="sm" onClick={() => setItem('new')} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">New position</ActionButton>
            )}
        >
            {body()}
            {phone && (editing || creating) && rows && (
                <Modal open onClose={close} title={editing ? editing.name : 'New position'} eyebrow={editing ? 'Position' : undefined} size="wide" dirty={held.dirty} confirmDiscard={discardQuestion}>
                    <HeldInputContext value={held.report}>{editor(editing)}</HeldInputContext>
                </Modal>
            )}
        </ConsolePage>
    );
}
