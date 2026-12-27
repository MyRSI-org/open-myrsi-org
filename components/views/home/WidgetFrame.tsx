import React from 'react';
import { useMembers } from '../../../contexts/MembersContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import type { HomeWidgetSize } from '../../../lib/homeLayout';
import { canOpenView } from '../../../lib/viewGates';
import { ActionButton, MonoLabel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { widgetToneText } from './widgetTones';
import { proseTitle } from './widgetTitle';
import type { HomeWidgetSpec } from './widgetRegistry';

/**
 * One widget's frame (design 1a). The header: in edit mode a grip glyph leads; then the spec's icon in its tint · the
 * title in sentence case in the accent (a widget whose read can fail says so in its own `sourceWord`) · a spacer · in
 * view mode the right affordance (or, for ON DUTY NOW, the on-duty COUNT in the widget's tint) / in edit mode the up ·
 * down · hide buttons (24px, bordered; hide risk-bordered), every one a real button with an `aria-label` (arranging is a
 * mode with buttons). Drag is the pointer's accelerant for the same order: in edit mode the whole frame is draggable (the
 * grid holds the drag, `drag`), and a widget dropped on another takes its place; the buttons stay the keyboard's and a
 * phone's way. The body is the registry's component; the frame never reaches into it.
 *
 * The SPAN is the grid's decision, not the frame's: `WidgetGrid` packs the ordered visible list
 * into rows (a wide + narrow pair is 7 + 5, a same-width pair 6 + 6, three narrow leftovers
 * 4 + 4 + 4, one alone 12) and hands each frame its span. The spec's `width` is the packer's
 * input, and the frame only reports it (`data-width`) — it never reads it for its own class.
 * Never a member's size control (1a has none); the stored `size` is forwarded to the body untouched.
 */

/** The column spans the packer can hand a frame, out of the twelve on lg. */
export type HomeWidgetSpan = 4 | 5 | 6 | 7 | 12;

/** A frame's part in a drag, handed down by the grid in edit mode only. */
export interface WidgetFrameDrag {
    /** This is the widget being dragged. */
    dragging: boolean;
    /** A dragged widget is over this one: dropped here, it takes this one's place. */
    target: boolean;
    onDragStart: (e: React.DragEvent<HTMLElement>) => void;
    onDragEnd: () => void;
    onDragOver: (e: React.DragEvent<HTMLElement>) => void;
    onDrop: (e: React.DragEvent<HTMLElement>) => void;
}

interface WidgetFrameProps {
    spec: HomeWidgetSpec;
    /** The packer's span for this placement (see WidgetGrid). */
    span: HomeWidgetSpan;
    /** The stored placement size — ignored by the page, forwarded to the body (HomeWidgetBodyProps is unchanged). */
    size: HomeWidgetSize;
    now: number;
    arranging: boolean;
    /** Position among the PLACED widgets, for the end-of-list disables. */
    isFirst: boolean;
    isLast: boolean;
    onMoveUp: () => void;
    onMoveDown: () => void;
    onHide: () => void;
    /** Edit mode's drag (the grid's); omitted, the frame is not draggable. */
    drag?: WidgetFrameDrag;
}

/** Tailwind cannot see a computed class, so every span the packer can produce is written out. */
const SPAN_CLASS: Record<HomeWidgetSpan, string> = {
    4: 'lg:col-span-4',
    5: 'lg:col-span-5',
    6: 'lg:col-span-6',
    7: 'lg:col-span-7',
    12: 'lg:col-span-12',
};

const ARRANGE_BUTTON = 'inline-flex items-center justify-center size-6 rounded-md border text-[9px] cursor-pointer transition-colors disabled:opacity-30 disabled:pointer-events-none';

/** ON DUTY NOW's header affordance: the server's one reading, in the widget's tint; nothing when the org runs no shifts or the reading could not be taken (the body says so). */
function OnDutyCount({ tint }: { tint: HomeWidgetSpec['tint'] }) {
    const { dutyMode, onDutyCount, dutyUnknown } = useMembers();
    if (dutyMode === 'off' || dutyUnknown) return null;
    return (
        <MonoLabel size="xs" tone={tint} className="tabular-nums" data-testid="widget-count">
            {onDutyCount}
            <span className="sr-only"> on duty</span>
        </MonoLabel>
    );
}

export default function WidgetFrame({ spec, span, size, now, arranging, isFirst, isLast, onMoveUp, onMoveDown, onHide, drag }: WidgetFrameProps) {
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    const Body = spec.body;
    const link = spec.link;
    const Affordance = spec.affordance;
    const SourceWord = spec.sourceWord;
    const linkOpen = link !== undefined && canOpenView(link.view, gate);

    return (
        <section
            aria-label={proseTitle(spec.title)}
            data-widget={spec.key}
            data-width={spec.width}
            data-span={span}
            data-drop-target={drag?.target ? 'true' : undefined}
            draggable={drag ? true : undefined}
            onDragStart={drag?.onDragStart}
            onDragEnd={drag?.onDragEnd}
            onDragOver={drag?.onDragOver}
            onDrop={drag?.onDrop}
            className={cx(
                'col-span-1 min-w-0 flex flex-col rounded-xl border bg-panel overflow-hidden transition-[border-color,box-shadow,opacity] duration-(--dur-fast) ease-standard motion-reduce:transition-none',
                SPAN_CLASS[span],
                drag?.target ? 'border-accent ring-2 ring-accent' : arranging ? 'border-accent-line' : 'border-line',
                drag && 'cursor-grab active:cursor-grabbing',
                drag?.dragging && 'opacity-50',
            )}
        >
            <header className="flex flex-wrap items-center gap-x-[11px] gap-y-2 px-[17px] py-[13px] border-b border-line-2">
                {arranging && <i aria-hidden="true" title={drag ? 'Drag to move' : undefined} className="fa-solid fa-grip-vertical text-[11px] text-faint flex-none" />}
                <i aria-hidden="true" className={cx('fa-solid text-[12px] flex-none', spec.icon, widgetToneText(spec.tint))} />
                <h2 className="min-w-[72px] truncate whitespace-nowrap text-[15px] font-semibold leading-[1.35] text-accent">{proseTitle(spec.title)}</h2>
                {/* A widget whose read can fail says so in its own word (spec.sourceWord). */}
                {SourceWord && <SourceWord source={spec.source} />}
                <span className="flex-1 min-w-1.5" />
                {!arranging && spec.key === 'on_duty_now' && <OnDutyCount tint={spec.tint} />}
                {!arranging && Affordance && <Affordance />}
                {!arranging && link && linkOpen && (
                    <ActionButton variant="link" size="sm" aria-label={`View all: ${proseTitle(spec.title)}`} onClick={() => setActiveView(link.view)} className="inline-flex items-center gap-1">
                        View all
                        <i aria-hidden="true" className="fa-solid fa-chevron-right ml-1 text-[10px]" />
                    </ActionButton>
                )}
                {arranging && (
                    <span className="inline-flex items-center gap-1.5 flex-none">
                        <button type="button" aria-label={`Move ${spec.title} up`} disabled={isFirst} onClick={onMoveUp} className={cx(ARRANGE_BUTTON, 'border-line-strong text-ink-2 hover:bg-ghost')}>
                            <i aria-hidden="true" className="fa-solid fa-arrow-up" />
                        </button>
                        <button type="button" aria-label={`Move ${spec.title} down`} disabled={isLast} onClick={onMoveDown} className={cx(ARRANGE_BUTTON, 'border-line-strong text-ink-2 hover:bg-ghost')}>
                            <i aria-hidden="true" className="fa-solid fa-arrow-down" />
                        </button>
                        <button type="button" aria-label={`Hide ${spec.title}`} onClick={onHide} className={cx(ARRANGE_BUTTON, 'border-risk/35 text-risk hover:bg-risk/10')}>
                            <i aria-hidden="true" className="fa-solid fa-xmark" />
                        </button>
                    </span>
                )}
            </header>
            <Body size={size} now={now} />
        </section>
    );
}
