import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { setOverSheetHost } from '../../../ui/radio/overSheetHost';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { announceDetailChanged } from '../debrief/debriefClient';
import CouldntLoad from '../CouldntLoad';
import type { OpAbilities } from '../shell/shellModel';
import { boardCanDraw } from './boardModel';
import { usePhone } from './usePhone';
import { useNarrow } from '../../../ui/radio/dockMedia';
import { preloadable } from '../../../../lib/preloadable';

// The board subscribes to its own realtime channel: it loads only where it is shown.
const TacticalBoard = preloadable(() => import('./TacticalBoard'), {
    fallback: <SkeletonRows rows={1} bar="h-full rounded-lg" label="Opening the board" delay={SKELETON_DELAY_MS} className="h-full p-4" />,
});

/** The two places the board lives: the C tab (70vh) and Live's Board view (the screen under the strip). */
export type BoardPlace = 'command' | 'live';

const HEIGHT: Readonly<Record<BoardPlace, string>> = Object.freeze({
    command: 'h-[70vh] min-h-[30rem]',
    live: 'h-[max(30rem,calc(100dvh-18rem))]',
});

/**
 * The tactical board at full width: one board, two hosts. Its own bar carries the title and Full screen (the Fullscreen API
 * where the browser gives it, a fixed sheet where it does not); the board's edit tools are drawn only for someone who may draw,
 * and never on a phone, where the board opens as a read-only sheet. With `fill` (Live's Board view), where Live fits the screen
 * (RunPhase's fit) it takes the height it is given.
 */
export default function BoardHost({ operation, abilities, place, fill = false, className }: {
    operation: HydratedOperation;
    abilities: Pick<OpAbilities, 'runStaff' | 'host' | 'concluded'>;
    place: BoardPlace;
    fill?: boolean;
    className?: string;
}) {
    const phone = usePhone();
    // The browser's full screen would hide the dock's sheet, which opens outside it below 768 (dockMedia): there the fixed sheet stands in.
    const dockSheet = useNarrow();
    const canDraw = boardCanDraw(abilities) && !phone;
    const [full, setFull] = useState(false);
    const headingId = useId();
    const marks = (operation.boardElements ?? []).length;
    const unread = operation.boardElementsUnavailable === true;
    // A re-read that fails closes the full-screen sheet for good: the next good read never reopens it unasked.
    if (unread && full) setFull(false);
    const onRefresh = useCallback(() => announceDetailChanged(operation.id), [operation.id]);

    const board = <TacticalBoard operation={operation} canManage={canDraw} onRefresh={onRefresh} />;

    return (
        <section
            aria-labelledby={headingId}
            data-op-home={place === 'live' ? 'board' : 'board-command'}
            data-testid={`board-host-${place}`}
            data-draw={canDraw ? '' : undefined}
            className={cx('min-w-0 overflow-hidden rounded-[13px] border border-line bg-panel', fill && '@min-[51rem]/live:lg:[@media(min-height:40rem)]:flex @min-[51rem]/live:lg:[@media(min-height:40rem)]:min-h-0 @min-[51rem]/live:lg:[@media(min-height:40rem)]:flex-1 @min-[51rem]/live:lg:[@media(min-height:40rem)]:flex-col', className)}
        >
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-2 px-4 py-2.5">
                <i className="fa-solid fa-map text-[12px] text-accent" aria-hidden="true" />
                <MonoLabel as="h3" id={headingId} size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Tactical board</MonoLabel>
                {!canDraw && <MonoLabel size="xs" tone="faint" className="tracking-[0.1em]" data-testid="board-read-only">Read only</MonoLabel>}
                <span className="flex-1" aria-hidden="true" />
                {phone && !unread && <span className="font-mono text-[10.5px] tabular-nums text-dim">{marks === 1 ? '1 mark' : `${marks} marks`}</span>}
                {!unread && (
                    <ActionButton variant="ghost" size="sm" icon={<i className={cx('fa-solid', phone ? 'fa-map' : 'fa-expand')} />} onClick={() => setFull(true)} data-testid="board-full">
                        {phone ? 'Open the board' : 'Full screen'}
                    </ActionButton>
                )}
            </div>
            {/* Marks that could not be read are said, with no board to draw over and no count. */}
            {unread && <CouldntLoad what="the board" operationId={operation.id} className="px-4 py-3" data-testid="board-unread" />}
            {/* One board mounted at a time: inline, or in the sheet while it is open. */}
            {!unread && !phone && !full && <div className={cx('bg-ground', HEIGHT[place], fill && '@min-[51rem]/live:lg:[@media(min-height:40rem)]:h-auto @min-[51rem]/live:lg:[@media(min-height:40rem)]:min-h-0 @min-[51rem]/live:lg:[@media(min-height:40rem)]:flex-1')} data-testid="board-inline">{board}</div>}
            {!unread && full && <BoardSheet title={operation.name} native={!phone && !dockSheet} onClose={() => setFull(false)}>{board}</BoardSheet>}
        </section>
    );
}

type FullscreenEl = HTMLElement & { requestFullscreen?: () => Promise<void> };

const TABBABLE = 'a[href], button, input, select, textarea, [tabindex]';

/**
 * The board over the whole screen: a fixed sheet portalled to the body (a view's standing view-transition-name would
 * trap a fixed overlay under the header), raised to the browser's full screen when it allows it (`native`), never on a phone:
 * there the browser's full screen would draw the dock, the speaking tell and the toasts under it. Escape, the close
 * button or leaving the browser's full screen closes it. Where the fixed sheet stands in (a phone), it sits a layer
 * under the radio (`z-sheet`): the dock line, the dock it opens, the speaking tell and the open-mic latch stay over it, and
 * its foot clears the line. While it is open the dock line and the latch are drawn inside it (overSheetHost, RadioWidget), so
 * push-to-talk and Close mic are among the Tab stops below and in a screen reader's reach of this modal sheet.
 */
function BoardSheet({ title, native, onClose, children }: { title: string; native: boolean; onClose: () => void; children: React.ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    const closeRef = useRef<HTMLElement>(null);
    const nativeRef = useRef(false);
    const titleId = useId();
    // The host hands a new onClose on every render (each realtime read of the operation): the open/close effect must
    // run once per opening, or a refresh would leave the browser's full screen, close the sheet and take the focus.
    const onCloseRef = useRef(onClose);
    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

    // Asked once per opening, as the sheet opened.
    const askNativeRef = useRef(native);

    // What rides over the sheet is drawn inside it while it is open (RadioWidget's dock line and latch).
    useLayoutEffect(() => {
        const el = ref.current;
        setOverSheetHost(el);
        return () => setOverSheetHost(null, el);
    }, []);

    useEffect(() => {
        const el = ref.current as FullscreenEl | null;
        const back = document.activeElement as HTMLElement | null;
        closeRef.current?.focus();
        if (askNativeRef.current && el && typeof el.requestFullscreen === 'function') {
            el.requestFullscreen().then(() => { nativeRef.current = true; }).catch(() => { /* the fixed sheet stands in */ });
        }
        const onChange = () => { if (nativeRef.current && !document.fullscreenElement) { nativeRef.current = false; onCloseRef.current(); } };
        document.addEventListener('fullscreenchange', onChange);
        return () => {
            document.removeEventListener('fullscreenchange', onChange);
            if (nativeRef.current && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
                void document.exitFullscreen().catch(() => undefined);
            }
            back?.focus?.();
        };
    }, []);

    const onKey = (e: React.KeyboardEvent) => {
        // The board takes Escape to drop a tool or a selection (it marks it handled); any other Escape closes the sheet.
        if (e.key === 'Escape' && !e.defaultPrevented) { onClose(); return; }
        // A modal sheet: Tab wraps inside it, so nothing under it takes the focus.
        if (e.key === 'Tab' && ref.current) {
            const stops = Array.from(ref.current.querySelectorAll<HTMLElement>(TABBABLE)).filter((n) => !n.hasAttribute('disabled') && n.tabIndex >= 0);
            if (stops.length === 0) return;
            const first = stops[0];
            const last = stops[stops.length - 1];
            const at = document.activeElement;
            if (e.shiftKey && (at === first || at === ref.current)) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
        }
    };

    return createPortal(
        <div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            onKeyDown={onKey}
            className="fixed inset-0 z-sheet flex flex-col bg-chrome pt-(--shell-inset-top) motion-safe:animate-rise"
            data-testid="board-sheet"
        >
            <div className="flex shrink-0 items-center gap-3 border-b border-line bg-chrome px-4 py-2.5">
                <i className="fa-solid fa-map text-[12px] text-dim" aria-hidden="true" />
                <h2 id={titleId} className="min-w-0 flex-1 truncate font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-accent">
                    Tactical board <span className="text-faint">· {title}</span>
                </h2>
                <ActionButton ref={closeRef} variant="ghost" size="sm" icon={<i className="fa-solid fa-compress" />} onClick={onClose} data-testid="board-sheet-close">
                    Close
                </ActionButton>
            </div>
            {/* Its foot clears the home indicator and the phone's dock line over it (drawn inside the sheet, in the browser's full
                screen too), lifted over the bottom bar the sheet covers (the zoom box and the mark's card sit at the board's foot). */}
            <div className="min-h-0 flex-1 bg-ground pb-[calc(var(--dock-line-h)+max(var(--shell-inset-bottom),var(--dock-line-lift,0px)))]" data-testid="board-sheet-body">{children}</div>
        </div>,
        document.body,
    );
}
