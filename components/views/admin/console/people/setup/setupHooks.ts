import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { moveKeyStep } from '../../../../../../lib/readerKeys';
import { cx } from '../../../../../shared/ui/surface/cx';
import { useConsoleRead, type ConsoleRead } from '../../shell/useConsoleRead';
import { landPeopleSetup, type PeopleSetup } from './setupModel';

/** The three People setup pages read the one setup answer (`people_ops_setup`, hr:admin, People Ops on). */
export function usePeopleSetup(): ConsoleRead<PeopleSetup> {
    return useConsoleRead('people_ops_setup', landPeopleSetup);
}

/**
 * An ordered list the reader reorders by drag, by the move buttons and by the reader's keys (Alt+↑ / Alt+↓, or ⌥↑ / ⌥↓
 * on a Mac) on a focused row; one move, three ways. After a keyed move the row keeps the focus.
 */
export function useReorder<T>(keyOf: (item: T) => string, move: (key: string, step: -1 | 1) => void, drop: (from: string, to: string) => void) {
    const rowsRef = useRef(new Map<string, HTMLElement>());
    // The row a keyed move just moved: focused again once it is drawn in its new place.
    const pendingFocusRef = useRef<string | null>(null);
    const [dragging, setDragging] = useState<string | null>(null);
    useEffect(() => {
        const key = pendingFocusRef.current;
        if (key === null) return;
        pendingFocusRef.current = null;
        rowsRef.current.get(key)?.focus();
    });
    const rowProps = useCallback((item: T, movable: boolean) => {
        const key = keyOf(item);
        return {
            ref: (el: HTMLElement | null) => { if (el) rowsRef.current.set(key, el); else rowsRef.current.delete(key); },
            tabIndex: movable ? 0 : -1,
            draggable: movable,
            'data-row-key': key,
            'data-dragging': dragging === key || undefined,
            onKeyDown: (e: React.KeyboardEvent) => {
                const step = moveKeyStep(e);
                if (step === null || !movable) return;
                e.preventDefault();
                pendingFocusRef.current = key;
                move(key, step);
            },
            onDragStart: (e: React.DragEvent) => {
                if (!movable) return;
                setDragging(key);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', key);
            },
            onDragOver: (e: React.DragEvent) => { if (dragging !== null && movable) e.preventDefault(); },
            onDrop: (e: React.DragEvent) => {
                e.preventDefault();
                if (dragging !== null && dragging !== key) drop(dragging, key);
                setDragging(null);
            },
            onDragEnd: () => setDragging(null),
        };
    }, [keyOf, move, drop, dragging]);
    return { rowProps };
}

/** A row of a reorderable list, drawn the same on every setup page. */
export const ROW_CLASS = (dragging: boolean) => cx(
    'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-line-2 bg-well/40 px-3 py-2.5 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line',
    dragging && 'opacity-60',
);
