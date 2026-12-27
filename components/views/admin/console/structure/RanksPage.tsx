import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { HeldInputContext, useHeldInputs } from '../../../../shared/ui/surface/heldInput';
import type { StructureRankRow } from '../../../../../types';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, useStructureChart, useStructureReads } from '../../../../../hooks/useStructure';
import { ActionButton, Banner, Modal, RankInsignia, RowTable } from '../../../../shared/ui';
import type { Column } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage, { ConsoleFootnote } from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import RankForm from './RankForm';
import RankRail from './RankRail';
import { aboutRow, keyOf, realOf, type Refusal, refusedEdits } from './saveQueue';
import { Refusals, SaveStatus, StaleChart } from './SaveReport';
import { useStillHere } from './useStillHere';
import { addRank, deleteRank, editRank, orderRanks, structureSaves, type NewRank, type RankEdits, type RefusedForm } from './structureSaves';
import { dropAt, grouped, ladderOrder, moveBy, seniorityLabel } from './structureModel';
import { PHONE_QUERY, useMediaQuery } from './useMedia';
import { moveKeysWords } from '../../../../../lib/readerKeys';

/**
 * Structure › Ranks: one ladder, most senior first, and beside it the rank open (the page's `item`). The order IS the
 * number: a drag, Move up / Move down in the rail, and ⌥↑ / ⌥↓ on a focused row all send the whole ladder's new order
 * through `admin:reorder_ranks` (one order, one call); the order column shows the steps of ten it is stored in and is
 * never typed. "Advises" counts the positions whose minimum it is — advice, never a gate. A 409 STALE_LIST reads the
 * ladder again and says so.
 *
 * Every act is drawn at once and saves behind the page, in the order it was made (structureSaves.ts): nothing here waits
 * for a save, and one that is refused goes back and says so.
 *
 * Widths: the rail sits beside the ladder on a wide page, drops under it at 1024, and at 390 the rank opens in a bottom
 * sheet (the kit Modal) instead. The page sits at the console's 1480px cap; its name is an h2 under the area's header,
 * which owns the one h1. Each rank wears its insignia on the ladder once any rank has one, and an address naming a rank
 * that is gone says so above the ladder, where it is seen.
 */
/** The rank a drag or a key event is over: its row's rank cell carries `data-rank-id`. */
function rankIdAt(target: EventTarget | null): number | null {
    const el = target instanceof Element ? target : null;
    const raw = el?.closest('[role="row"]')?.querySelector('[data-rank-id]')?.getAttribute('data-rank-id');
    const id = raw ? Number(raw) : NaN;
    return raw && Number.isSafeInteger(id) ? id : null;
}

export default function RanksPage({ page, item }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const { sendStructure } = useMembers();
    const { addToast, confirm } = useNotification();
    const phone = useMediaQuery(PHONE_QUERY);

    // Read on the slices realtime refreshes: the ladder (reference_update) and the roster (user_update — a promotion
    // elsewhere moves the holder counts and what blocks a delete).
    const { read, retry, chart, undeleted, stale, saves, readsKey } = useStructureChart();
    const real = realOf(saves);

    const [movedId, setMovedId] = useState<number | null>(null);
    const [creating, setCreating] = useState<{ draft: NewRank | null } | null>(null);
    // While the rank rail holds an edit, the phone sheet asks before it closes and "Open it again" before it takes its place.
    const railHeld = useHeldInputs();
    const discardQuestion = useDiscardQuestion();
    const [dragId, setDragId] = useState<number | null>(null);
    const [drop, setDrop] = useState<{ id: number; after: boolean } | null>(null);

    const ranks = chart ? blockData(chart.ranks) : null;
    const ladder = useMemo(() => (ranks ? ladderOrder(ranks) : null), [ranks]);
    const ids = useMemo(() => (ladder ?? []).map((r) => r.id), [ladder]);
    // The insignia column only once a rank has one: a ladder of glyphs alone says nothing.
    const insignia = (ladder ?? []).some((r) => !!r.iconUrl);

    const itemId = item !== null && /^[1-9][0-9]{0,9}$/.test(item) ? Number(item) : null;
    // A rank made or chosen before it has an id of its own is open here until it has one, then in the address, unless
    // another was opened meanwhile.
    const [pick, setPick] = useState<{ id: number; over: string | null } | null>(null);
    const picked = pick !== null && pick.over === item && ids.includes(real(pick.id)) ? real(pick.id) : null;
    if (pick !== null && pick.over !== item) setPick(null);
    useEffect(() => { if (picked !== null && picked > 0) setItem(String(picked)); }, [picked, setItem]);
    // On a wide page the top rank is open until one is chosen; on a phone the sheet opens only for one chosen. One being
    // deleted here leaves the ladder at once and stays open until the server has agreed: refused, what was typed is still there.
    const chosenId = picked ?? itemId;
    const selectedId = chosenId ?? (phone ? null : ladder?.[0]?.id ?? null);
    const onLadder = ladder?.find((r) => r.id === selectedId) ?? null;
    const selected = onLadder ?? (undeleted && selectedId !== null ? blockData(undeleted.ranks)?.find((r) => r.id === selectedId) ?? null : null);
    const leaving = selected !== null && onLadder === null;
    const missing = chosenId !== null && ladder !== null && selected === null;
    const select = (id: number) => {
        if (id < 0) { setPick({ id, over: item }); return; }
        setPick(null);
        setItem(String(id));
    };
    const stillHere = useStillHere(item);

    const reads = useStructureReads(selected && selected.id > 0 ? 'rank' : null, selected?.id ?? null, readsKey);
    const canRoster = canOpenConsolePage('people.members', ctx);

    // After a keyboard move the focus follows the row that moved.
    const tableRef = useRef<HTMLDivElement>(null);
    const refocusRef = useRef<number | null>(null);
    useEffect(() => {
        const id = refocusRef.current;
        if (id === null) return;
        refocusRef.current = null;
        const cell = tableRef.current?.querySelector(`[data-rank-id="${id}"]`);
        const row = cell?.closest('[role="row"]');
        if (row instanceof HTMLElement) row.focus();
    }, [ids]);

    const tell = (title: string, description: string) => addToast(title, null, '', { variant: 'error', description });
    const said = (words: string, description?: string) => addToast(words, null, '', { variant: 'success', ...(description ? { description } : {}) });

    const reorder = (next: number[], moved: number) => {
        setMovedId(moved);
        // The top rank is open by default: it stays open when the top changes, so a second press moves the same one.
        if (item === null && !phone && selectedId !== null && selectedId > 0) setItem(String(selectedId), { replace: true });
        void structureSaves.add({ ...orderRanks(ids, next, sendStructure), tell });
    };

    const move = (rankId: number, step: -1 | 1, fromKey = false) => {
        const next = moveBy(ids, rankId, step);
        if (!next) return;
        if (fromKey) refocusRef.current = rankId;
        reorder(next, rankId);
    };

    const save = async (rank: StructureRankRow, edits: RankEdits) => {
        const out = await structureSaves.add({ ...editRank(rank, edits, sendStructure), tell });
        if (out.ok) said(`Saved ${edits.name ?? rank.name}`);
    };

    const create = (r: NewRank, another: boolean) => {
        const temp = structureSaves.tempId();
        if (!another) setPick({ id: temp, over: item });
        void structureSaves.add({ ...addRank(temp, r, sendStructure), tell })
            .then((out) => { if (out.ok && !another) said(`Created ${r.name}`, 'Added at the bottom of the ladder.'); });
    };

    const remove = async (rank: StructureRankRow) => {
        const ok = await confirm({ title: `Delete ${rank.name}?`, message: 'Past records keep its name. This can’t be undone.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        // The top rank is open by default: it stays open while its delete is out.
        if (stillHere(null) && !phone && rank.id > 0) setItem(String(rank.id), { replace: true });
        const out = await structureSaves.add({ ...deleteRank(rank, sendStructure), tell });
        // Refused (409 RANK_IN_USE: the counts and the way out), its words are where the delete is.
        if (!out.ok) return;
        said(`Deleted ${rank.name}`);
        if (stillHere(String(realOf(structureSaves.get())(rank.id)))) setItem(null);
    };

    // -- Drag: the accelerator for the same order --
    const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
        if (dragId === null) return;
        const target = rankIdAt(e.target);
        if (target === null || target === dragId) { setDrop(null); return; }
        const row = (e.target instanceof Element ? e.target : null)?.closest('[role="row"]');
        const rect = row?.getBoundingClientRect();
        const after = rect ? e.clientY - rect.top > rect.height / 2 : false;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (drop?.id !== target || drop.after !== after) setDrop({ id: target, after });
    };
    const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
        if (dragId === null) return;
        e.preventDefault();
        const target = rankIdAt(e.target) ?? drop?.id ?? null;
        const after = drop?.id === target ? drop.after : false;
        const from = dragId;
        setDragId(null);
        setDrop(null);
        if (target === null) return;
        const next = dropAt(ids, real(from), target, after);
        if (next) reorder(next, real(from));
    };
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        const target = e.target instanceof Element ? e.target : null;
        if (!target || target.getAttribute('role') !== 'row') return;
        const id = rankIdAt(target);
        if (id === null) return;
        e.preventDefault();
        move(id, e.key === 'ArrowUp' ? -1 : 1, true);
    };

    const columns: Column<StructureRankRow>[] = [
        {
            key: 'sen', header: 'Sen', width: '64px',
            render: (r) => (
                <span className="inline-flex items-center gap-1.5">
                    <span
                        draggable
                        onDragStart={(e) => { setDragId(r.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.name); }}
                        onDragEnd={() => { setDragId(null); setDrop(null); }}
                        onClick={(e) => e.stopPropagation()}
                        title="Drag to reorder"
                        data-testid="rank-drag-handle"
                        className="inline-flex size-5 cursor-grab items-center justify-center text-faint hover:text-ink active:cursor-grabbing"
                    >
                        <i className="fa-solid fa-grip-vertical text-[10px]" aria-hidden="true" />
                        <span className="sr-only">{`Drag ${r.name} to reorder, or use the arrows`}</span>
                    </span>
                    <span className={cx('font-mono text-[12px] tabular-nums', selectedId === r.id ? 'text-accent' : 'text-mute')}>{seniorityLabel(ids.indexOf(r.id) + 1)}</span>
                </span>
            ),
        },
        {
            key: 'rank', header: 'Rank', width: 'minmax(0,1fr)', phone: true,
            render: (r) => (
                <span data-rank-id={r.id} className="flex min-w-0 items-center gap-2.5">
                    <span className="sm:hidden font-mono text-[11px] text-mute tabular-nums">{seniorityLabel(ids.indexOf(r.id) + 1)}</span>
                    {/* A rank without one draws the glyph, so the names stay in line. */}
                    {insignia && <RankInsignia src={r.iconUrl} size="md" fallback={<i className={cx('fa-solid fa-award text-[13px]', selectedId === r.id ? 'text-accent' : 'text-faint')} />} />}
                    <span className={cx('truncate text-[14px] font-semibold', selectedId === r.id ? 'text-accent' : 'text-ink')}>{r.name}</span>
                    {r.abbreviation && <span className="flex-none rounded-[5px] border border-line px-1.5 py-px font-mono text-[10px] text-mute">{r.abbreviation}</span>}
                </span>
            ),
        },
        { key: 'order', header: 'Order', width: '80px', numeric: true, hideBelow: 'md', render: (r) => <span className="text-faint">{grouped(r.sortOrder)}</span> },
        {
            key: 'holders', header: 'Holders', width: '96px', numeric: true, phone: true,
            render: (r) => (
                <>
                    <span className="block text-left sm:hidden text-[12px] text-mute">{`${grouped(r.holders)} ${r.holders === 1 ? 'holder' : 'holders'} · advises ${grouped(r.advises)}`}</span>
                    <span className="max-sm:hidden text-ink">{grouped(r.holders)}</span>
                </>
            ),
        },
        { key: 'advises', header: 'Advises', width: '96px', numeric: true, render: (r) => <span className={r.advises > 0 ? 'text-ink-2' : 'text-faint'}>{grouped(r.advises)}</span> },
    ];

    // What was refused about the rank that is open is said in its rail; the rest at the head of the page.
    const about = aboutRow(saves, selected ? `rank:${selected.id}` : null);
    const elsewhere = saves.refusals.filter((r) => !about.includes(r));
    /** What was typed is dropped: so is what was refused about it. */
    const dropRefused = () => about.filter((r) => r.edits !== undefined).forEach((r) => structureSaves.dismiss(r.id));
    const reopen = (r: Refusal) => {
        const draft = r.draft as RefusedForm | undefined;
        // Its rail opens with what was typed, and why it was refused beside it.
        if (draft?.form === 'rank-edit' && ids.includes(real(draft.id))) {
            return () => { void (async () => { if (!railHeld.dirty || await discardQuestion()) select(real(draft.id)); })(); };
        }
        return draft?.form === 'rank' ? () => { structureSaves.dismiss(r.id); setCreating({ draft: draft.values }); } : null;
    };

    const rail = selected ? (
        <RankRail
            key={keyOf(saves, selected.id)}
            rank={selected}
            ladder={ladder ?? []}
            reads={reads}
            onMove={(step) => move(selected.id, step)}
            onSave={(edits) => { void save(selected, edits); }}
            typed={refusedEdits(about) as { id: number; edits: RankEdits } | null}
            onDiscard={dropRefused}
            refused={<Refusals refusals={about.filter((r) => r.act !== 'delete')} onDismiss={structureSaves.dismiss} />}
            onDelete={() => { void remove(selected); }}
            deleting={leaving}
            deleteError={about.find((r) => r.act === 'delete')?.words ?? null}
            onOpenRoster={canRoster ? () => open('people.members') : null}
        />
    ) : null;

    const body = () => {
        if (read.status === 'loading') return <div className="p-6"><ConsoleSkeleton rows={7} /></div>;
        if (ladder === null) return <div className="px-4 py-6 md:px-6"><ConsoleUnavailable onRetry={retry} /></div>;
        return (
            // One scroll and one grid: the ladder, then the rail, then the footnote — on a wide page the rail spans beside both
            // and stays in view (sticky) while the ladder scrolls; narrower, it drops under the ladder and the footnote stays last.
            <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="ranks-main">
                <div className="grid w-full max-w-[1480px] @[1080px]:grid-cols-[minmax(0,1fr)_340px] @[1080px]:grid-rows-[auto_1fr]">
                    <div className="min-w-0 @[1080px]:col-start-1 @[1080px]:row-start-1">
                        <div className="px-4 pt-6 pb-4 md:px-6">
                            <h2 className="text-[20px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink">Ranks</h2>
                            <p className="mt-1.5 max-w-[560px] text-[13.5px] leading-[1.55] text-ink-2">
                                Most senior first. Drag a rank, or move it with {moveKeysWords()}.
                            </p>
                        </div>
                        {missing && <div className="px-4 pb-3 md:px-6"><Banner tone="info" variant="boxed" title="Rank not found" data-testid="rank-missing" /></div>}
                        <div ref={tableRef} onDragOver={onDragOver} onDrop={onDrop} onKeyDown={onKeyDown} className="border-t border-line-2">
                            <RowTable
                                caption="Rank ladder, most senior first"
                                columns={columns}
                                rows={ladder}
                                rowKey={(r) => keyOf(saves, r.id)}
                                frame="flush"
                                density="compact"
                                selectedTone="accent"
                                selectedKey={selected ? keyOf(saves, selected.id) : undefined}
                                onRowClick={(r) => select(r.id)}
                                rowClassName={(r) => cx(
                                    drop?.id === r.id && (drop.after ? 'shadow-[inset_0_-2px_0_var(--color-accent)]' : 'shadow-[inset_0_2px_0_var(--color-accent)]'),
                                    dragId === r.id && 'opacity-50',
                                    movedId !== null && real(movedId) === r.id && 'animate-rise',
                                )}
                                emptyState="No ranks"
                                data-testid="rank-ladder"
                            />
                        </div>
                        {ladder.length > 0 && (
                            <p className="px-4 py-4 text-[12px] leading-[1.5] text-faint md:px-6">
                                “Advises”: positions with this minimum rank.
                            </p>
                        )}
                    </div>
                    {rail && !phone && (
                        <div className="min-w-0 border-t border-line-2 max-sm:hidden @[1080px]:col-start-2 @[1080px]:row-span-2 @[1080px]:row-start-1 @[1080px]:border-t-0 @[1080px]:border-l">
                            <aside className="@[1080px]:sticky @[1080px]:top-0 @[1080px]:max-h-[calc(100dvh-6rem)] @[1080px]:overflow-y-auto @[1080px]:overscroll-contain" aria-label={`${selected?.name ?? 'Rank'}, selected`}>
                                <HeldInputContext value={railHeld.report}>{rail}</HeldInputContext>
                            </aside>
                        </div>
                    )}
                    <ConsoleFootnote page={page} className="min-w-0 px-4 pb-6 md:px-6 @[1080px]:col-start-1 @[1080px]:row-start-2" />
                </div>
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
                    <ActionButton size="sm" onClick={() => setCreating({ draft: null })} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">New rank</ActionButton>
                </>
            )}
        >
            <Refusals refusals={elsewhere} onDismiss={structureSaves.dismiss} reopen={reopen} className="px-4 pt-4 md:px-6" />
            <StaleChart stale={stale} onRetry={retry} className="px-4 pt-4 md:px-6" />
            {body()}
            {phone && selected && chosenId !== null && (
                <Modal open onClose={() => { dropRefused(); setPick(null); setItem(null); }} title={selected.name} eyebrow="Selected rank" size="standard" dirty={railHeld.dirty} confirmDiscard={discardQuestion}>
                    <HeldInputContext value={railHeld.report}>
                        <div className="-mx-5 -my-[18px] [&_[data-rail-head]]:hidden">
                            {/* The sheet covers the page's own words. Their line is always there: a tap on Move never finds it moved. */}
                            <div className="flex flex-col gap-3 px-5 pt-3">
                                <div className="min-h-5"><SaveStatus saves={saves} /></div>
                                <Refusals refusals={elsewhere} onDismiss={structureSaves.dismiss} />
                            </div>
                            {rail}
                        </div>
                    </HeldInputContext>
                </Modal>
            )}
            {creating && (
                <RankForm
                    draft={creating.draft}
                    report={<><SaveStatus saves={saves} /><Refusals refusals={saves.refusals} onDismiss={structureSaves.dismiss} /></>}
                    onClose={() => setCreating(null)}
                    onCreate={create}
                />
            )}
        </ConsolePage>
    );
}
