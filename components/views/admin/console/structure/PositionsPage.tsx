import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { HeldInputContext, useHeldInputs } from '../../../../shared/ui/surface/heldInput';
import type { StructurePositionRow } from '../../../../../types';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { moduleOn } from '../../../../../lib/modules';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, useStructureChart } from '../../../../../hooks/useStructure';
import { ActionButton, Chip, FilterBar, Modal, Pager, RowTable, Segmented, StatusChip, usePagedRows, usePageSize } from '../../../../shared/ui';
import type { BarFacet, Column } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage, { ConsoleFootnote } from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import PositionEditor from './PositionEditor';
import { aboutRow, keyOf, realOf, type Refusal, refusedEdits } from './saveQueue';
import { Refusals, SaveStatus, StaleChart } from './SaveReport';
import { useStillHere } from './useStillHere';
import { addPosition, deletePosition, editPosition, structureSaves, type RefusedForm } from './structureSaves';
import {
    ADVERTISE_WORDS, filterPositions, grouped, ladderOrder, plural, positionCounts, requirementLabel, unitTreeRows, vacancyWords,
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
 *
 * The saves go out behind the page, in the order they were made (structureSaves.ts): a new position and a delete are drawn
 * at once; an edit, and the delete of the open one, keep its editor until the server has answered, never longer.
 */
/** A row of the page: a unit's head (By unit; `continued` when the page starts inside it) or a position. */
type PositionItem = { kind: 'unit'; key: string; title: string; continued: boolean } | { kind: 'position'; p: StructurePositionRow };

export default function PositionsPage({ page, item }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const { certifications = [], specializationTags = [], sendStructure } = useMembers();
    const { rpcAction, orgMeta } = useData();
    const { addToast, confirm } = useNotification();
    const phone = useMediaQuery(PHONE_QUERY);

    // Re-read on the slices realtime refreshes: units and ranks (reference_update) and the roster (user_update — a member
    // given a position elsewhere moves its holders, Unfilled and what blocks a delete).
    const { read, retry, chart: subset, undeleted, stale, saves } = useStructureChart();
    const real = realOf(saves);
    const [filter, setFilter] = useState<PositionFilter>('all');
    const [byUnit, setByUnit] = useState(false);
    const [search, setSearch] = useState('');
    const [unitFilter, setUnitFilter] = useState<number | 'none' | null>(null);
    const [rankFilter, setRankFilter] = useState<number | 'any' | null>(null);
    const [pageSize, setPageSize] = usePageSize('console.positions');
    const headRef = useRef<HTMLHeadingElement>(null);

    const rows = useMemo(() => (subset ? blockData(subset.positions) : null), [subset]);
    // A unit or a rank made a moment ago can be chosen once it has its own id.
    const units = useMemo(() => (subset ? blockData(subset.units) ?? [] : []).filter((u) => u.id > 0), [subset]);
    const ladder = useMemo(() => ladderOrder(subset ? blockData(subset.ranks) ?? [] : []).filter((r) => r.id > 0), [subset]);
    const listingsShown = subset?.hrListings === 'shown';
    const hrOn = moduleOn(orgMeta?.features as Record<string, { enabled?: boolean }> | undefined, 'hr');

    const certificationNames = useMemo(() => new Map(certifications.map((c) => [c.id, c.name])), [certifications]);
    const specialisationNames = useMemo(() => new Map(specializationTags.map((s) => [s.id, s.name])), [specializationTags]);
    const names = { certifications: certificationNames, specialisations: specialisationNames };
    const unitName = (id: number | null) => (id === null ? null : units.find((u) => u.id === id)?.name ?? null);
    const rankName = (id: number | null) => (id === null ? null : ladder.find((r) => r.id === id)?.name ?? null);

    const creating = item === 'new';
    const editingId = item !== null && /^[1-9][0-9]{0,9}$/.test(item) ? Number(item) : null;
    const listed = rows && editingId !== null ? rows.find((r) => r.id === editingId) ?? null : null;
    // The open one stays while its delete is out: refused, what was typed in it is still there.
    const editing = listed ?? (undeleted && editingId !== null ? blockData(undeleted.positions)?.find((r) => r.id === editingId) ?? null : null);
    const leaving = editing !== null && listed === null;
    const missing = editingId !== null && rows !== null && editing === null;
    // It keeps the place it was opened at: its own save, drawn at once, never filters, sorts or pages it from under its editor.
    const [openedRow, setOpenedRow] = useState<StructurePositionRow | null>(null);
    if ((openedRow?.id ?? null) !== (editing?.id ?? null)) setOpenedRow(editing);
    const placed = editing !== null && openedRow?.id === editing.id ? openedRow : editing;
    /** A refused new position, back in its editor as it was. */
    const [draft, setDraft] = useState<{ key: number; values: Record<string, unknown> } | null>(null);
    // A new position opens once it has its own id, unless something else was opened meanwhile.
    const [made, setMade] = useState<{ id: number; over: string | null } | null>(null);
    if (made !== null && made.over !== item) setMade(null);
    const madeId = made !== null && made.over === item && real(made.id) > 0 ? real(made.id) : null;
    useEffect(() => { if (madeId !== null) setItem(String(madeId)); }, [madeId, setItem]);
    const stillHere = useStillHere(item);
    const canRoster = canOpenConsolePage('people.members', ctx);

    const sorted = useMemo(() => (rows ? [...rows.filter((r) => r.id !== placed?.id), ...(placed ? [placed] : [])]
        .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id) : []), [rows, placed]);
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

    const close = () => { setDraft(null); setItem(null); };
    // Asked before what the position editor holds is dropped: by the phone sheet, and by what puts another new position in its place.
    const held = useHeldInputs();
    const discardQuestion = useDiscardQuestion();
    const tell = (title: string, description: string) => addToast(title, null, '', { variant: 'error', description });
    const said = (words: string) => addToast(words, null, '', { variant: 'success' });

    const save = async (row: StructurePositionRow, fields: Record<string, unknown>, there: () => boolean) => {
        const out = await structureSaves.add({ ...editPosition(row, fields, sendStructure), tell });
        if (out.ok) {
            said(`Saved ${typeof fields.name === 'string' ? fields.name : row.name}`);
            if (there()) close();
            return;
        }
        // The editor that sent it is still open: it says why itself, with what was typed. Closed, the page says it, and the
        // editor open on it now takes what was typed.
        if (there()) structureSaves.dismiss(out.refusal.id);
        throw out.error;
    };

    const create = (fields: Record<string, unknown>, another: boolean) => {
        const temp = structureSaves.tempId();
        void structureSaves.add({ ...addPosition(temp, fields, sendStructure), tell })
            .then((out) => { if (out.ok && !another) said(`Created ${String(fields.name)}`); });
        if (another) return;
        setDraft(null);
        setItem(null, { replace: true });
        setMade({ id: temp, over: null });
    };

    const remove = async (row: StructurePositionRow) => {
        const ok = await confirm({ title: `Delete ${row.name}?`, message: 'Members’ records keep its name; its requirements are deleted. This can’t be undone.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        const out = await structureSaves.add({ ...deletePosition(row, sendStructure), tell });
        // Refused (409 POSITION_IN_USE: the counts and the way out), its words are where the delete is.
        if (!out.ok) return;
        said(`Deleted ${row.name}`);
        if (stillHere(String(realOf(structureSaves.get())(row.id)))) close();
    };

    const about = aboutRow(saves, editing ? `position:${editing.id}` : null);
    const elsewhere = saves.refusals.filter((r) => !about.includes(r));
    /** What was typed is dropped: so is what was refused about it. */
    const giveUp = () => { about.filter((r) => r.edits !== undefined).forEach((r) => structureSaves.dismiss(r.id)); close(); };
    const inPlace = async (next: () => void) => { if (!held.dirty || await discardQuestion()) next(); };
    const openNew = () => {
        if (creating && draft === null) return;
        void inPlace(() => { setDraft(null); setItem('new'); });
    };
    const reopen = (r: Refusal) => {
        const refused = r.draft as RefusedForm | undefined;
        // Its editor opens with what was typed, and why it was refused above it.
        if (refused?.form === 'position-edit' && rows?.some((p) => p.id === real(refused.id))) return () => { void inPlace(() => setItem(String(real(refused.id)))); };
        return refused?.form === 'position' ? () => { void inPlace(() => { structureSaves.dismiss(r.id); setDraft({ key: r.id, values: refused.values }); setItem('new'); }); } : null;
    };

    const editor = (row: StructurePositionRow | null) => (
        <HeldInputContext value={held.report}>
            <PositionEditor
                key={row ? `p${row.id}` : `new${draft?.key ?? ''}`}
                mode={row ? 'edit' : 'create'}
                row={row}
                units={units}
                ladder={ladder}
                certificationNames={certificationNames}
                specialisationNames={specialisationNames}
                hrOn={hrOn}
                listingsShown={listingsShown}
                preview={(proposed) => rpcAction('admin:preview_position_requirements', { positionId: row?.id, proposed })}
                draft={row ? refusedEdits(about)
                    : draft ? { id: draft.key, edits: draft.values } : null}
                save={(fields, there) => (row ? save(row, fields, there) : Promise.resolve())}
                create={create}
                report={<><SaveStatus saves={saves} /><Refusals refusals={saves.refusals} onDismiss={structureSaves.dismiss} /></>}
                onCancel={giveUp}
                onDelete={() => { if (row) void remove(row); }}
                deleting={leaving}
                refused={<Refusals refusals={about.filter((r) => r.act !== 'delete')} onDismiss={structureSaves.dismiss} />}
                deleteError={about.find((r) => r.act === 'delete')?.words ?? null}
                onOpenRoster={canRoster ? () => open('people.members') : null}
            />
        </HeldInputContext>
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
        items.push({ kind: 'position', p: p.id === editing?.id ? editing : p });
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
        if (rows === null) return <div className="px-4 py-6 md:px-6"><ConsoleUnavailable onRetry={retry} /></div>;
        return (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="positions-main">
                <div className="flex flex-col gap-4 px-4 pt-6 pb-4 md:px-8">
                    <div className="min-w-0">
                        {/* The area's header holds the page's h1; the tab names this page. */}
                        <h2 className="sr-only">Positions</h2>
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
                {missing && <p className="px-4 pb-3 text-[13px] text-mute md:px-8" role="status">Position not found</p>}
                <h2 ref={headRef} tabIndex={-1} className="sr-only">
                    {paged.total > 0 ? `Positions ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : 'Positions'}
                </h2>
                {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                <div key={paged.page} className="px-4 md:px-8 animate-rise" data-positions-page={paged.page}>
                    <RowTable<PositionItem>
                        caption="Positions"
                        columns={itemColumns}
                        rows={items}
                        rowKey={(i) => (i.kind === 'unit' ? `u-${i.key}` : keyOf(saves, i.p.id))}
                        groupRow={unitHead}
                        // 2d draws the positions at the ladder's pitch (2c): the kit's compact rows, never under its 44px floor.
                        density="compact"
                        selectedTone="accent"
                        selectedKey={editing ? keyOf(saves, editing.id) : undefined}
                        onRowClick={(i) => {
                            if (i.kind !== 'position' || i.p.id === editingId) return;
                            // One just made opens as soon as it has its own id.
                            if (i.p.id < 0) setMade({ id: i.p.id, over: item });
                            else setItem(String(i.p.id));
                        }}
                        renderExpanded={phone ? undefined : (i) => (i.kind === 'position' && i.p.id === editingId ? editor(i.p) : null)}
                        expandedKey={phone ? undefined : editing && !editingOffList ? keyOf(saves, editing.id) : null}
                        expandControl="none"
                        emptyState={anyNarrowing ? 'No results' : 'No positions'}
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
                <ConsoleFootnote page={page} className="px-4 pb-6 md:px-8" />
            </div>
        );
    };

    return (
        <ConsolePage
            page={page}
            chrome="split"
            barActions={(
                <>
                    <SaveStatus saves={saves} />
                    <ActionButton size="sm" onClick={openNew} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">New position</ActionButton>
                </>
            )}
        >
            <Refusals refusals={elsewhere} onDismiss={structureSaves.dismiss} reopen={reopen} className="px-4 pt-4 md:px-8" />
            <StaleChart stale={stale} onRetry={retry} className="px-4 pt-4 md:px-8" />
            {body()}
            {phone && (editing || creating) && rows && (
                <Modal open onClose={giveUp} title={editing ? editing.name : 'New position'} eyebrow={editing ? 'Position' : undefined} size="wide" dirty={held.dirty} confirmDiscard={discardQuestion}>
                    {/* The sheet covers the page's own words; a new position's editor says them itself. */}
                    {editing && <Refusals refusals={elsewhere} onDismiss={structureSaves.dismiss} className="mb-4" />}
                    {editor(editing)}
                </Modal>
            )}
        </ConsolePage>
    );
}
