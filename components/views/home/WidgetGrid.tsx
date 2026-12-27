import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HomeWidgetKey } from '../../../lib/homeLayout';
import type { PlacedWidget } from './useHomeLayout';
import WidgetFrame, { type HomeWidgetSpan, type WidgetFrameDrag } from './WidgetFrame';
import { cx } from '../../shared/ui/surface/cx';
import { proseTitle } from './widgetTitle';

/**
 * The widget grid (design 1a): twelve columns on lg, one at phone width. The ORDERED visible
 * list is packed into full rows — the member's order is the input and is never reordered (edit
 * mode's up · down · hide and a drag move the order, the packer only fills it).
 *
 *   - a wide + narrow pair is 7 + 5, narrow + wide is 5 + 7, a same-width pair is 6 + 6;
 *   - three narrow leftovers are 4 + 4 + 4 (the closing row of the default nine);
 *   - one alone is the full 12.
 *
 * Every row sums to twelve, so nothing is left as a hole and no widget sits alone on a short
 * row — the two things the static spec spans (7 / 5, dense flow) produced with nine widgets:
 * a 5 + 5 row with a two-column hole and then one alone. The span belongs to the grid and is
 * handed to each frame; the frame never reads its spec's width for its own class. Nothing
 * else lives in the grid: adding a widget is the tray's job (rendered above the grid in edit
 * mode). A member with nothing placed and nothing to arrange sees one honest line rather than
 * an empty grid.
 *
 * On a wide page (MemberHome, from 100rem) the spans give way to equal columns, two, three or four by the room
 * (`.home-widget-grid`, styles/surfaces.css): the first widgets across the top in the member's order, the next under them,
 * each at its own height and never stretched to a neighbour's. A widget's height is measured into `--widget-rows`, the
 * rows it takes; its column is its place in the order, so a widget that fills in late never changes column.
 *
 * In edit mode the grid holds the drag (which widget is moving, which one it is over): a widget
 * dropped on another takes its place (`onMoveTo`, the session's `moveToPlaceOf`). Only a widget's
 * own drag is taken; a file or text dragged in from elsewhere is not dropped. The ring is on a widget
 * only while the pointer is over it: it goes in the gaps between widgets (the grid's own dragover),
 * when the pointer leaves the grid (a dragleave into a child is not a leave), on the drop and at the
 * drag's end.
 */

interface WidgetGridProps {
    placed: PlacedWidget[];
    now: number;
    arranging: boolean;
    onMoveUp: (key: HomeWidgetKey) => void;
    onMoveDown: (key: HomeWidgetKey) => void;
    onMoveTo: (key: HomeWidgetKey, target: HomeWidgetKey) => void;
    onHide: (key: HomeWidgetKey) => void;
}

/**
 * One span per placement, in the order given. Pure: the same list packs the same way, and the
 * list is never reordered.
 */
function packSpans(placed: readonly PlacedWidget[]): HomeWidgetSpan[] {
    const spans: HomeWidgetSpan[] = [];
    const n = placed.length;
    let i = 0;
    while (i < n) {
        const rest = n - i;
        if (rest === 3 && placed.slice(i).every((w) => w.spec.width === 'narrow')) {
            spans.push(4, 4, 4);
            i += 3;
        } else if (rest === 1) {
            spans.push(12);
            i += 1;
        } else {
            const a = placed[i].spec.width;
            const b = placed[i + 1].spec.width;
            if (a === 'wide' && b === 'narrow') spans.push(7, 5);
            else if (a === 'narrow' && b === 'wide') spans.push(5, 7);
            else spans.push(6, 6);
            i += 2;
        }
    }
    return spans;
}

/** The wide grid's row unit and the gap under a widget (styles/surfaces.css `.home-widget-grid`). */
const ROW_PX = 4;
const GAP_PX = 16;

/** Each widget's height as rows of the wide grid, kept as it loads, folds or grows. Read only by the wide grid. */
function useWidgetRows(gridRef: React.RefObject<HTMLDivElement | null>, order: string) {
    useLayoutEffect(() => {
        const frames = Array.from(gridRef.current?.querySelectorAll<HTMLElement>(':scope > [data-widget]') ?? []);
        const measure = (el: HTMLElement) => el.style.setProperty('--widget-rows', String(Math.ceil((el.offsetHeight + GAP_PX) / ROW_PX)));
        frames.forEach(measure);
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver((entries) => entries.forEach((e) => measure(e.target as HTMLElement)));
        frames.forEach((el) => observer.observe(el));
        return () => observer.disconnect();
    }, [gridRef, order]);
}

export default function WidgetGrid({ placed, now, arranging, onMoveUp, onMoveDown, onMoveTo, onHide }: WidgetGridProps) {
    const spans = useMemo(() => packSpans(placed), [placed]);
    const gridRef = useRef<HTMLDivElement>(null);
    useWidgetRows(gridRef, placed.map((w) => w.key).join(' '));
    const [dragKey, setDragKey] = useState<HomeWidgetKey | null>(null);
    const [overKey, setOverKey] = useState<HomeWidgetKey | null>(null);
    const endDrag = useCallback(() => {
        setDragKey(null);
        setOverKey(null);
    }, []);

    const dragOf = (w: PlacedWidget): WidgetFrameDrag => ({
        dragging: dragKey === w.key,
        target: overKey === w.key,
        onDragStart: (e) => {
            setDragKey(w.key);
            e.dataTransfer.effectAllowed = 'move';
            // Firefox starts no drag without data.
            e.dataTransfer.setData('text/plain', proseTitle(w.spec.title));
        },
        onDragEnd: endDrag,
        onDragOver: (e) => {
            if (dragKey === null) return;
            if (dragKey === w.key) {
                if (overKey !== null) setOverKey(null);
                return;
            }
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (overKey !== w.key) setOverKey(w.key);
        },
        onDrop: (e) => {
            if (dragKey === null) return;
            e.preventDefault();
            const moving = dragKey;
            endDrag();
            if (moving !== w.key) onMoveTo(moving, w.key);
        },
    });

    // In a gap the pointer is over the grid itself, so no widget is the target; out of the grid, none is either.
    const clearOver = () => { if (overKey !== null) setOverKey(null); };
    const onGridDragOver = (e: React.DragEvent<HTMLDivElement>) => { if (e.target === e.currentTarget) clearOver(); };
    const onGridDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
        const to = e.relatedTarget;
        if (to instanceof Node && e.currentTarget.contains(to)) return;
        clearOver();
    };

    return (
        <div
            ref={gridRef}
            className={cx('grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch', placed.length > 0 && 'home-widget-grid')}
            data-testid="widget-grid"
            onDragOver={arranging ? onGridDragOver : undefined}
            onDragLeave={arranging ? onGridDragLeave : undefined}
        >
            {placed.map((w, i) => (
                <WidgetFrame
                    key={w.key}
                    spec={w.spec}
                    span={spans[i]}
                    size={w.size}
                    now={now}
                    arranging={arranging}
                    isFirst={i === 0}
                    isLast={i === placed.length - 1}
                    onMoveUp={() => onMoveUp(w.key)}
                    onMoveDown={() => onMoveDown(w.key)}
                    onHide={() => onHide(w.key)}
                    drag={arranging ? dragOf(w) : undefined}
                />
            ))}
            {placed.length === 0 && !arranging && (
                <p className="col-span-1 lg:col-span-12 text-[12.5px] leading-[1.5] text-mute px-1">
                    No widgets added
                </p>
            )}
        </div>
    );
}
