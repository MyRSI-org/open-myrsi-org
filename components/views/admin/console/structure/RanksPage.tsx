import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { HeldInputContext, useHeldInputs } from '../../../../shared/ui/surface/heldInput';
import type { StructureRankRow } from '../../../../../types';
import { useData } from '../../../../../contexts/DataContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, useStructure, useStructureReads, useStructureRefreshKey } from '../../../../../hooks/useStructure';
import { ActionButton, Banner, Modal, RankInsignia, RowTable } from '../../../../shared/ui';
import type { Column } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage, { ConsoleFootnote } from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import RankForm, { type NewRank } from './RankForm';
import RankRail, { type RankEdits } from './RankRail';
import { codeOf, dropAt, grouped, ladderOrder, moveBy, refusalWords, seniorityLabel } from './structureModel';
import { PHONE_QUERY, useMediaQuery } from './useMedia';
import { moveKeysWords } from '../../../../../lib/readerKeys';

/**
 * Structure › Ranks: one ladder, most senior first, and beside it the rank open (the page's `item`). The order IS the
 * number: a drag, Move up / Move down in the rail, and ⌥↑ / ⌥↓ on a focused row all send the whole ladder's new order
 * through `admin:reorder_ranks` (one order, one call); the order column shows the steps of ten it is stored in and is
 * never typed. "Advises" counts the positions whose minimum it is — advice, never a gate. A 409 STALE_LIST reads the
 * ladder again and says so.
 *
 * Widths: the rail sits beside the ladder on a wide page, drops under it at 1024, and at 390 the rank opens in a bottom
 * sheet (the kit Modal) instead. The page sits at the console's 1480px cap; its name is an h2 under the area's header,
 * which owns the one h1. Each rank wears its insignia on the ladder once any rank has one, and an address naming a rank
 * that is gone says so above the ladder, where it is seen.
 */
const STALE_WORDS = 'The order changed while you were moving it, so the ladder was read again. Try the move again.';
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The rank a drag or a key event is over: its row's rank cell carries `data-rank-id`. */
function rankIdAt(target: EventTarget | null): number | null {
    const el = target instanceof Element ? target : null;
    const raw = el?.closest('[role="row"]')?.querySelector('[data-rank-id]')?.getAttribute('data-rank-id');
    const id = raw ? Number(raw) : NaN;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export default function RanksPage({ page, item }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const { rpcAction, refreshMainState } = useData();
    const { addToast, confirm } = useNotification();
    const phone = useMediaQuery(PHONE_QUERY);

    // Re-read on the slices realtime refreshes: the ladder (reference_update) and the roster (user_update — a promotion
    // elsewhere moves the holder counts and what blocks a delete).
    const refreshKey = useStructureRefreshKey();
    const { read, retry } = useStructure(refreshKey);

    const [pendingOrder, setPendingOrder] = useState<number[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [movedId, setMovedId] = useState<number | null>(null);
    const [creating, setCreating] = useState(false);
    // The phone sheet asks while the rank rail in it holds an edit.
    const railHeld = useHeldInputs();
    const discardQuestion = useDiscardQuestion();
    const [deleteError, setDeleteError] = useState<{ id: number; words: string } | null>(null);
    const [writes, setWrites] = useState(0);
    const [dragId, setDragId] = useState<number | null>(null);
    const [drop, setDrop] = useState<{ id: number; after: boolean } | null>(null);

    const serverRanks = read.status === 'ok' ? blockData(read.data.ranks) : null;
    const ladder = useMemo(() => {
        if (!serverRanks) return null;
        const sorted = ladderOrder(serverRanks);
        if (!pendingOrder) return sorted;
        const at = new Map(pendingOrder.map((id, i) => [id, i]));
        return [...sorted].sort((a, b) => (at.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (at.get(b.id) ?? Number.MAX_SAFE_INTEGER));
    }, [serverRanks, pendingOrder]);
    const ids = useMemo(() => (ladder ?? []).map((r) => r.id), [ladder]);
    // The insignia column only once a rank has one: a ladder of glyphs alone says nothing.
    const insignia = (ladder ?? []).some((r) => !!r.iconUrl);

    const itemId = item !== null && /^[1-9][0-9]{0,9}$/.test(item) ? Number(item) : null;
    // On a wide page the top rank is open until one is chosen; on a phone the sheet opens only for one chosen.
    const selectedId = itemId ?? (phone ? null : ladder?.[0]?.id ?? null);
    const selected = ladder && selectedId !== null ? ladder.find((r) => r.id === selectedId) ?? null : null;
    const missing = itemId !== null && ladder !== null && selected === null;

    const readsKey = useMemo(() => [writes, refreshKey], [writes, refreshKey]);
    const reads = useStructureReads(selected ? 'rank' : null, selected?.id ?? null, readsKey);
    const canRoster = canOpenConsolePage('people.members', ctx);

    const settle = async () => {
        setWrites((n) => n + 1);
        await retry();
        void refreshMainState();
    };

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

    const reorder = async (next: number[], moved: number) => {
        if (busy) return;
        setPendingOrder(next);
        setBusy(true);
        setNotice(null);
        setMovedId(moved);
        try {
            await rpcAction('admin:reorder_ranks', { ids: next });
            await settle();
        } catch (err) {
            if (codeOf(err) === 'STALE_LIST') {
                setNotice(STALE_WORDS);
                await retry();
            } else {
                addToast('The new order was not saved', null, '', { variant: 'error', description: refusalWords(err, 'Try again.') });
            }
        } finally {
            setPendingOrder(null);
            setBusy(false);
        }
    };

    const move = (rankId: number, step: -1 | 1, fromKey = false) => {
        const next = moveBy(ids, rankId, step);
        if (!next) return;
        if (fromKey) refocusRef.current = rankId;
        void reorder(next, rankId);
    };

    const save = async (rank: StructureRankRow, edits: RankEdits) => {
        await rpcAction('admin:update_rank', { id: rank.id, ...edits });
        addToast(`Saved ${edits.name ?? rank.name}`, null, '', { variant: 'success' });
        await settle();
    };

    const create = async (r: NewRank) => {
        const res = await rpcAction('admin:add_rank', { name: r.name, abbreviation: r.abbreviation, iconUrl: r.iconUrl });
        addToast(`Created ${r.name}`, null, '', { variant: 'success', description: 'It is at the bottom of the ladder.' });
        await settle();
        const id = (res as { id?: unknown } | null)?.id;
        if (isId(id)) setItem(String(id));
    };

    const remove = async (rank: StructureRankRow) => {
        if (busy) return;
        const ok = await confirm({ title: `Delete ${rank.name}?`, message: 'Past record lines keep its name. This cannot be undone.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        setBusy(true);
        setDeleteError(null);
        try {
            await rpcAction('admin:delete_rank', { rankId: rank.id });
            addToast(`Deleted ${rank.name}`, null, '', { variant: 'success' });
            setItem(null);
            await settle();
        } catch (err) {
            // 409 RANK_IN_USE: the counts and the way out, in the server's words, where the delete is.
            setDeleteError({ id: rank.id, words: refusalWords(err, 'The rank was not deleted. Try again.') });
            setWrites((n) => n + 1);
        } finally {
            setBusy(false);
        }
    };

    // -- Drag: the accelerator for the same order --
    const canDrag = !busy;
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
        const next = dropAt(ids, from, target, after);
        if (next) void reorder(next, from);
    };
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        const target = e.target instanceof Element ? e.target : null;
        if (!target || target.getAttribute('role') !== 'row') return;
        const id = rankIdAt(target);
        if (id === null || busy) return;
        e.preventDefault();
        move(id, e.key === 'ArrowUp' ? -1 : 1, true);
    };

    const columns: Column<StructureRankRow>[] = [
        {
            key: 'sen', header: 'Sen', width: '64px',
            render: (r) => (
                <span className="inline-flex items-center gap-1.5">
                    <span
                        draggable={canDrag}
                        onDragStart={(e) => { setDragId(r.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.name); }}
                        onDragEnd={() => { setDragId(null); setDrop(null); }}
                        onClick={(e) => e.stopPropagation()}
                        title={canDrag ? 'Drag to change seniority' : undefined}
                        data-testid="rank-drag-handle"
                        className={cx('inline-flex size-5 items-center justify-center text-faint', canDrag && 'cursor-grab hover:text-ink active:cursor-grabbing')}
                    >
                        <i className="fa-solid fa-grip-vertical text-[10px]" aria-hidden="true" />
                        <span className="sr-only">{`Drag ${r.name} to change its seniority, or use the arrows`}</span>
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

    const rail = selected ? (
        <RankRail
            key={selected.id}
            rank={selected}
            ladder={ladder ?? []}
            reads={reads}
            busy={busy}
            onMove={(step) => move(selected.id, step)}
            onSave={(edits) => save(selected, edits)}
            onDelete={() => { void remove(selected); }}
            deleteError={deleteError?.id === selected.id ? deleteError.words : null}
            onOpenRoster={canRoster ? () => open('people.members') : null}
        />
    ) : null;

    const body = () => {
        if (read.status === 'loading') return <div className="p-6"><ConsoleSkeleton rows={7} /></div>;
        if (read.status === 'error' || ladder === null) return <div className="px-4 py-6 md:px-6"><ConsoleUnavailable onRetry={retry} /></div>;
        return (
            // One scroll and one grid: the ladder, then the rail, then the footnote — on a wide page the rail spans beside both
            // and stays in view (sticky) while the ladder scrolls; narrower, it drops under the ladder and the footnote stays last.
            <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="ranks-main">
                <div className="grid w-full max-w-[1480px] @[1080px]:grid-cols-[minmax(0,1fr)_340px] @[1080px]:grid-rows-[auto_1fr]">
                    <div className="min-w-0 @[1080px]:col-start-1 @[1080px]:row-start-1">
                        <div className="px-4 pt-6 pb-4 md:px-6">
                            <h2 className="text-[20px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink">Ranks</h2>
                            <p className="mt-1.5 max-w-[560px] text-[13.5px] leading-[1.55] text-ink-2">
                                Top of the list is most senior. Drag a rank, or move it with {moveKeysWords()}.
                            </p>
                        </div>
                        {notice && <div className="px-4 pb-3 md:px-6"><Banner tone="warn" variant="boxed" title={notice} /></div>}
                        {missing && <div className="px-4 pb-3 md:px-6"><Banner tone="info" variant="boxed" title="That rank isn’t on the ladder any more." data-testid="rank-missing" /></div>}
                        <div ref={tableRef} onDragOver={onDragOver} onDrop={onDrop} onKeyDown={onKeyDown} className="border-t border-line-2">
                            <RowTable
                                caption="The rank ladder, most senior first"
                                columns={columns}
                                rows={ladder}
                                rowKey={(r) => String(r.id)}
                                frame="flush"
                                density="compact"
                                selectedTone="accent"
                                selectedKey={selected ? String(selected.id) : undefined}
                                onRowClick={(r) => { setDeleteError(null); setItem(String(r.id)); }}
                                rowClassName={(r) => cx(
                                    drop?.id === r.id && (drop.after ? 'shadow-[inset_0_-2px_0_var(--color-accent)]' : 'shadow-[inset_0_2px_0_var(--color-accent)]'),
                                    dragId === r.id && 'opacity-50',
                                    movedId === r.id && 'animate-rise',
                                )}
                                emptyState="No ranks yet. Make the first with New rank."
                                data-testid="rank-ladder"
                            />
                        </div>
                        {ladder.length > 0 && (
                            <p className="px-4 py-4 text-[12px] leading-[1.5] text-faint md:px-6">
                                “Advises” counts the positions that name the rank as their minimum.
                            </p>
                        )}
                    </div>
                    {rail && !phone && (
                        <div className="min-w-0 border-t border-line-2 max-sm:hidden @[1080px]:col-start-2 @[1080px]:row-span-2 @[1080px]:row-start-1 @[1080px]:border-t-0 @[1080px]:border-l">
                            <aside className="@[1080px]:sticky @[1080px]:top-0 @[1080px]:max-h-[calc(100dvh-6rem)] @[1080px]:overflow-y-auto @[1080px]:overscroll-contain" aria-label={`${selected?.name ?? 'Rank'}, selected`}>
                                {rail}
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
                <ActionButton size="sm" onClick={() => setCreating(true)} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">New rank</ActionButton>
            )}
        >
            {body()}
            {phone && selected && itemId !== null && (
                <Modal open onClose={() => setItem(null)} title={selected.name} eyebrow="Selected rank" size="standard" dirty={railHeld.dirty} confirmDiscard={discardQuestion}>
                    <HeldInputContext value={railHeld.report}><div className="-mx-5 -my-[18px] [&_[data-rail-head]]:hidden">{rail}</div></HeldInputContext>
                </Modal>
            )}
            {creating && <RankForm onClose={() => setCreating(false)} onCreate={create} />}
        </ConsolePage>
    );
}
