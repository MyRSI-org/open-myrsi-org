import React, { useId } from 'react';
import CrewRing from './CrewRing';
import { crewWords } from './crewWords';
import MonoLabel, { type MonoLabelTone } from './MonoLabel';
import ScaleTile from './ScaleTile';
import { cx } from './cx';

/**
 * The DIAGRAM GRID. Presentational: the screen owns the read, the writes and the keys; these parts only draw.
 *
 *   DiagramGrid         the cells (`sf-dgrid`, styles/surfaces.css): a wall on the canvas, a card in an operation and a
 *                       stacked list on a phone, by `@container`, from ONE DOM in sort order (so Tab reads the same).
 *   ElementFrame        a labelled area ("ALPHA · Search · 6 of 8 crew"), its head the accent (the card-header rule), its
 *                       tiles inside it; a hollow one (no ship that can fly) keeps a plain bar and says its count in risk.
 *   DiagramTile         a slot by its footprint: a ship (name, model and size, its rung word, the crew ring, its state:
 *                       Ready, Needs work, On loan, In repair …), an empty slot (what it wants, "Drop a ship or ask for
 *                       one"), or a ship kept private: ONE cell that names nothing (no hull, model, size or owner).
 *   DiagramLoose        the tiles in no group (its head shows only in the stacked list).
 *   DiagramScaleLegend  "Tile size = hull size", the six ScaleTiles.
 *
 * A part the screen makes interactive gets `control` (a `<button>`'s props: the Popover trigger's, the keys, the drag);
 * without it the part is read-only, never a greyed control.
 */
export interface DiagramArea { col: number; row: number; cols: number; rows: number }

export type DiagramTone = 'ok' | 'warn' | 'risk' | 'info' | 'neutral';

/** A button's props for a part the screen makes interactive (the Popover trigger's ref, aria and click; keys; drag). */
export type DiagramControl = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'type'> & {
    ref?: React.Ref<HTMLButtonElement> | React.RefCallback<HTMLElement>;
    [data: `data-${string}`]: string | undefined;
};

const cells = (a: DiagramArea, origin?: { col: number; row: number }) => ({
    '--c': a.col - (origin?.col ?? 0), '--r': a.row - (origin?.row ?? 0), '--w': a.cols, '--h': a.rows,
}) as React.CSSProperties;

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export interface DiagramGridProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    /** The cells drawn each way (the layout's extent and a margin). */
    cols: number;
    rows: number;
    /** The diagram's name, for the group's accessible name. */
    label: string;
    children?: React.ReactNode;
    wallRef?: React.Ref<HTMLDivElement>;
}

export default function DiagramGrid({ cols, rows, label, children, className, wallRef, ...rest }: DiagramGridProps) {
    return (
        <div className={cx('sf-dgrid rounded-xl border border-line bg-well', className)} data-diagram-grid="">
            <div ref={wallRef} role="group" aria-label={label} className="sf-dgrid-wall"
                style={{ '--dg-cols': cols, '--dg-rows': rows } as React.CSSProperties} {...rest}>
                {children}
            </div>
        </div>
    );
}

const LINE_TONE: Record<'ok' | 'warn' | 'risk' | 'mute', string> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', mute: 'text-mute' };

export interface ElementFrameProps {
    area: DiagramArea;
    /** The group's name (free text a member wrote: it carries the capture marking). */
    name: string;
    purpose?: string;
    /** "6 of 8 crew", "0 of 2 hulls". */
    line: string;
    lineTone?: 'ok' | 'warn' | 'risk' | 'mute';
    /** Reading 21: no ship in it can fly (null: could not tell, drawn as not hollow). */
    hollow?: boolean | null;
    control?: DiagramControl;
    children?: React.ReactNode;
    'data-testid'?: string;
    [data: `data-${string}`]: string | undefined;
}

export function ElementFrame({ area, name, purpose, line, lineTone = 'mute', hollow, control, children, ...rest }: ElementFrameProps) {
    const headId = useId();
    // One sentence for assistive tech (the spans only style it): "ALPHA · Search · 6 of 8 crew".
    const said = [name, purpose || null, line].filter(Boolean).join(" · ");
    const words = (
        <>
            <span className="font-bold" data-capture="classified">{name}</span>
            {purpose ? <span className="font-normal text-ink-2" data-capture="classified">{` · ${purpose}`}</span> : null}
            <span className={cx('font-medium', LINE_TONE[hollow ? 'risk' : lineTone])}>{` · ${line}`}</span>
        </>
    );
    return (
        <div role="group" aria-labelledby={headId} style={cells(area)} data-element-frame="" data-hollow={hollow ? 'true' : undefined}
            className={cx('sf-dframe rounded-[10px] border border-line border-l-2 bg-panel/40', hollow ? 'border-l-line-strong' : 'border-l-accent')} {...rest}>
            <h3 id={headId} aria-label={said} className="sf-dframe-head m-0 flex items-center px-2 text-[11px] leading-none tracking-[0.02em] text-accent">
                {control ? (
                    <button type="button" aria-label={said} {...control} className={cx('max-w-full truncate rounded-[4px] text-left text-accent', FOCUS)}>{words}</button>
                ) : <span className="max-w-full truncate">{words}</span>}
            </h3>
            {children}
        </div>
    );
}

const TILE_EDGE: Record<DiagramTone, string> = {
    ok: 'border-line-strong',
    neutral: 'border-line-strong',
    warn: 'border-warn/55',
    risk: 'border-risk/60',
    info: 'border-info/55',
};
const STATE_TONE: Record<DiagramTone, MonoLabelTone> = { ok: 'ok', neutral: 'mute', warn: 'warn', risk: 'risk', info: 'info' };

export type DiagramTileProps = {
    /** The footprint, in cells; `origin` is its group's anchor when it sits in one. */
    area: DiagramArea;
    origin?: { col: number; row: number };
    control?: DiagramControl;
    /**
     * The name the tile keeps across a diagram's readings (Formation, Chain of command, By berth): while a reading's View
     * Transition runs (`:root[data-transition='reading']`, styles/surfaces.css) the same tile flies to its new place.
     */
    fly?: string;
    'data-testid'?: string;
    [data: `data-${string}`]: string | undefined;
} & (
    | { kind: 'hull'; name: string; model: string; rung: string; state: { word: string; tone: DiagramTone }; crew?: { have: number; of: number | null } | null }
    | { kind: 'empty'; want: string; hint?: string }
    | { kind: 'withheld' }
);

export function DiagramTile(props: DiagramTileProps) {
    const { area, origin, control, kind, fly, ...rest } = props;
    const data = Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith('data-')));
    let face: React.ReactNode;
    let shell: string;
    if (props.kind === 'hull') {
        const crew = props.crew ?? null;
        shell = cx('bg-panel-2 border text-left', TILE_EDGE[props.state.tone]);
        // The parts sit in `sf-dtile-face`'s areas (styles/surfaces.css): a one-cell tile on the wall keeps its name, its
        // state and the ring; its model and rung are in the inspector and on the stacked list.
        face = (
            <span className="sf-dtile-face">
                <span data-part="name" className="block truncate text-[12.5px] font-bold leading-tight text-ink" data-capture="classified">{props.name}</span>
                <span data-part="model" className="block truncate text-[10.5px] leading-snug text-mute" data-tile-detail="">{props.model}</span>
                {crew && crew.of !== null ? <span data-part="ring" data-tile-detail=""><CrewRing have={crew.have} of={crew.of} /></span> : null}
                <span data-part="foot" className="flex min-w-0 items-center justify-between gap-2">
                    <MonoLabel as="span" size="xs" tone="mute" className="truncate" data-tile-detail="" data-tile-rung="">
                        {crew && crew.of === null ? `${props.rung} · ${crewWords(crew.have, null)}` : props.rung}
                    </MonoLabel>
                    <MonoLabel as="span" size="xs" tone={STATE_TONE[props.state.tone]} weight="semibold" className="truncate" data-tile-state="">{props.state.word}</MonoLabel>
                </span>
            </span>
        );
    } else if (props.kind === 'empty') {
        shell = 'border border-dashed border-line-strong bg-transparent items-center justify-center text-center';
        face = (
            <>
                <span className="block max-w-full truncate text-[11px] text-ink-2" data-tile-want="">{props.want}</span>
                {props.hint ? <span className="line-clamp-2 block max-w-full text-[10px] leading-tight text-mute" data-tile-detail="">{props.hint}</span> : null}
            </>
        );
    } else {
        // A ship kept private: one cell whatever it is, and nothing of it said.
        shell = 'border border-line bg-[repeating-linear-gradient(135deg,transparent_0_6px,var(--sf-line-2)_6px_8px)] items-center justify-center text-center';
        face = <span className="block max-w-full truncate text-[10.5px] text-mute">Kept private</span>;
    }
    const cls = cx('sf-dtile flex flex-col gap-1 overflow-hidden rounded-[9px] p-2', shell);
    const style = fly ? { ...cells(area, origin), '--fly': fly } as React.CSSProperties : cells(area, origin);
    return control ? (
        <button type="button" {...control} {...data} data-tile-kind={kind} data-span={area.cols} data-fly={fly ? '' : undefined} style={style} className={cx(cls, FOCUS, 'cursor-pointer')}>{face}</button>
    ) : (
        <div {...data} data-tile-kind={kind} data-span={area.cols} data-fly={fly ? '' : undefined} style={style} className={cls}>{face}</div>
    );
}

export function DiagramLoose({ label = 'In no group', children }: { label?: string; children?: React.ReactNode }) {
    return (
        <div className="sf-dloose" data-diagram-loose="">
            <MonoLabel as="div" size="xs" tone="mute" className="sf-dloose-head">{label}</MonoLabel>
            {children}
        </div>
    );
}

const SIZE_STEPS = ['Vehicle', 'Snub', 'Small', 'Medium', 'Large', 'Capital'] as const;

export function DiagramScaleLegend({ className }: { className?: string }) {
    return (
        <div className={cx('flex flex-wrap items-end gap-2', className)} data-diagram-legend="">
            <MonoLabel as="span" size="xs" tone="faint">Tile size = hull size</MonoLabel>
            <span className="flex items-end gap-1">
                {SIZE_STEPS.map((label, step) => <ScaleTile key={label} step={step} label={label} />)}
            </span>
        </div>
    );
}
