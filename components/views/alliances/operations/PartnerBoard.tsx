import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Circle, Group, Layer, Line, Rect, Stage, Text as Words } from 'react-konva';
import type Konva from 'konva';
import { ActionButton } from '../../../shared/ui';
import { useDocumentGround } from '../../../../hooks/useDocumentGround';
import type { LinkBoardMark } from '../../../../lib/link/types';
import { BOARD_INK, BOARD_NEUTRAL, boardColour } from '../../operations/board/boardInk';
import { keyed } from '../shared/linkWords';
import { ZOOM_MAX, ZOOM_MIN, fitted, zoomedAt, type BoardView } from './partnerBoardView';

// A canvas has no icon font
const SYMBOLS: Readonly<Partial<Record<LinkBoardMark['kind'], string>>> = Object.freeze({ unit: '\u2694', waypoint: '\u25C9', ship: '\u2708' });

/** A partner's tactical board as it stood when they last sent it: moved about and zoomed, never drawn on. */
export default function PartnerBoard({ marks }: { marks: readonly LinkBoardMark[] }) {
    const boxRef = useRef<HTMLDivElement>(null);
    const ground = useDocumentGround();
    const ink = BOARD_INK[ground];
    const [size, setSize] = useState({ width: 0, height: 0 });
    const [moved, setMoved] = useState<BoardView | null>(null);
    useEffect(() => {
        const el = boxRef.current;
        if (!el) return undefined;
        const observer = new ResizeObserver(([entry]) => { setSize({ width: entry.contentRect.width, height: entry.contentRect.height }); });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    // Drawn whole until somebody moves it
    const whole = useMemo(() => fitted(marks, size), [marks, size]);
    const view = moved ?? whole;
    const zoom = (by: number, at = { x: size.width / 2, y: size.height / 2 }) => setMoved(zoomedAt(view, view.scale * by, at));
    const onWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
        e.evt.preventDefault();
        zoom(e.evt.deltaY > 0 ? 0.9 : 1.1, e.target.getStage()?.getPointerPosition() ?? undefined);
    };
    return (
        <div>
            <div ref={boxRef} className="h-[420px] max-h-[70vh] w-full overflow-hidden bg-ground" role="img" aria-label={`Tactical board: ${marks.length.toLocaleString('en-GB')} ${marks.length === 1 ? 'mark' : 'marks'}`} data-capture-label="Tactical board">
                <Stage width={size.width} height={size.height} x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale} draggable onWheel={onWheel} onDragEnd={(e) => setMoved({ ...view, x: e.target.x(), y: e.target.y() })}>
                    <Layer listening={false}>
                        {keyed(marks, (m) => `${m.kind}:${m.x}:${m.y}`).map(({ key, row: m }) => <Mark key={key} m={m} colour={(as) => boardColour(m.colour ?? BOARD_NEUTRAL, ground, as)} plate={ink.plate} labelInk={ink.labelInk} />)}
                    </Layer>
                </Stage>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-2.5">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11 max-md:min-w-11" disabled={view.scale >= ZOOM_MAX} onClick={() => zoom(1.25)} aria-label="Zoom in" icon={<i className="fa-solid fa-plus" />} />
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11 max-md:min-w-11" disabled={view.scale <= ZOOM_MIN} onClick={() => zoom(0.8)} aria-label="Zoom out" icon={<i className="fa-solid fa-minus" />} />
                {moved && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setMoved(null)}>Show all</ActionButton>}
            </div>
        </div>
    );
}

function Mark({ m, colour, plate, labelInk }: { m: LinkBoardMark; colour: (as?: 'symbol' | 'word') => string; plate: string; labelInk: string }) {
    if (m.kind === 'zone' && m.width !== null && m.height !== null) {
        return (
            <Group x={m.x} y={m.y}>
                <Rect width={m.width} height={m.height} stroke={`${colour()}60`} strokeWidth={2} dash={[8, 4]} fill={`${colour()}10`} cornerRadius={8} rotation={m.rotation} />
                {m.label && <Words text={m.label} fill={colour('word')} fontSize={10} fontStyle="bold" width={m.width} align="center" y={m.height / 2 - 5} />}
            </Group>
        );
    }
    if (m.kind === 'line') {
        const length = m.width ?? 200;
        return (
            <Group x={m.x} y={m.y}>
                <Line points={m.points ?? [0, 0, length, 0]} stroke={colour()} strokeWidth={m.freehand ? 3 : 2} lineCap="round" lineJoin="round" tension={m.freehand ? 0.5 : 0} rotation={m.rotation} />
                {m.label && !m.freehand && <Words text={m.label} fill={colour('word')} fontSize={9} fontStyle="bold" x={length + 8} y={-4} />}
            </Group>
        );
    }
    if (m.kind === 'text') return <Group x={m.x} y={m.y}><Words text={m.label ?? 'Text'} fill={colour('word')} fontSize={14} fontStyle="bold" rotation={m.rotation} /></Group>;
    const wide = Math.max((m.label ?? '').length * 5, 20);
    return (
        <Group x={m.x} y={m.y}>
            <Circle radius={22} fill={`${colour()}20`} stroke={`${colour()}80`} strokeWidth={2} />
            <Words text={SYMBOLS[m.kind] ?? '\u2605'} fontSize={16} fill={colour('symbol')} offsetX={8} offsetY={8} fontStyle="bold" />
            {m.label && (
                <>
                    <Rect x={-wide / 2} y={26} width={wide} height={14} fill={plate} cornerRadius={3} />
                    <Words text={m.label} fontSize={9} fontStyle="bold" fill={labelInk} y={28} x={-wide / 2} width={wide} align="center" wrap="none" />
                </>
            )}
        </Group>
    );
}
