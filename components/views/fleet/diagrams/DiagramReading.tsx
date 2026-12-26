import React, { useId } from 'react';
import { ActionButton, DiagramTile, MemberChip, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { depthsOf, faceOf, keptPrivateWords, outsideWords, subtreeLines, type ReadingPlace, type ReadingTile } from './readingModel';

/**
 * A diagram read as its Chain of command or By berth, and the live chain and berth maps (Fleet 1m, "Same 9 hulls · re-laid, not redrawn"); each
 * place a labelled block, its tiles the kit DiagramTile at their size, read-only. What the reading places nowhere is "Not in this structure" with
 * Place them (fleet staff only: Setup's tab); a ship kept private is under nothing, only counted. Each tile keeps its slot's name (`fly`), so a
 * reading's View Transition flies the same tiles to their new places.
 */
const MAX_INDENT = 4;

export function ReadingTree({ label, places, outside, outsideNoun = 'slot', outsideCount, withheld, onPlace, 'data-testid': testId }: {
    label: string;
    places: readonly ReadingPlace[];
    outside: readonly ReadingTile[];
    outsideNoun?: 'hull' | 'slot';
    /** How many the reading places nowhere when they are counted, not drawn (the live chain). */
    outsideCount?: number;
    withheld: number;
    /** Place them (fleet staff): Setup's tab. Absent, the control is not drawn. */
    onPlace?: () => void;
    'data-testid'?: string;
}) {
    const depths = depthsOf(places);
    const lines = subtreeLines(places);
    const shownOutside = outsideCount ?? outside.length;
    return (
        <div className="sf-dtree flex flex-col gap-3" role="group" aria-label={label} data-testid={testId}>
            {places.length === 0 && shownOutside === 0 && withheld === 0 && <p className="m-0 text-[13px] text-mute" data-reading-empty="">Nothing to show.</p>}
            {places.map((p) => <Place key={p.key} place={p} depth={Math.min(depths.get(p.key) ?? 0, MAX_INDENT)} said={lines.get(p.key) ?? { line: '', withheld: 0 }} />)}
            {shownOutside > 0 && (
                <section className="rounded-[10px] border border-dashed border-line-strong px-3 py-2.5" aria-label={outsideWords(shownOutside, outsideNoun)} data-reading-outside="">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" className="m-0 tracking-[0.14em]">{outsideWords(shownOutside, outsideNoun)}</MonoLabel>
                        {onPlace && <ActionButton variant="ghost" size="sm" onClick={onPlace} data-testid="reading-place-them">Place them</ActionButton>}
                    </div>
                    {outside.length > 0 && <Tiles tiles={outside} />}
                </section>
            )}
            {withheld > 0 && <p className="m-0 text-[12.5px] text-mute" data-reading-withheld="">{keptPrivateWords(withheld)}</p>}
        </div>
    );
}

function Place({ place, depth, said }: { place: ReadingPlace; depth: number; said: { line: string; withheld: number } }) {
    const headId = useId();
    return (
        <section aria-labelledby={headId} style={{ marginInlineStart: `${depth}rem` }} data-reading-place={place.key} data-hollow={place.hollow ? 'true' : undefined}
            className={cx('rounded-[10px] border border-line border-l-2 bg-panel/40 px-3 py-2.5', place.hollow ? 'border-l-line-strong' : 'border-l-accent')}>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h3 id={headId} className="m-0 text-[13px] font-bold text-accent" data-capture="classified">{place.name}</h3>
                {place.type && <MonoLabel as="span" size="xs" tone="mute" className="tracking-[0.14em]">{place.type}</MonoLabel>}
                {place.hollow && <MonoLabel as="span" size="xs" tone="risk" weight="semibold" data-reading-hollow="">Hollow</MonoLabel>}
            </div>
            <p className="m-0 mt-1 flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-2">
                {place.kind === 'group' && (place.commanderId !== null
                    ? <><MemberChip userId={place.commanderId} density="inline" /><span>commanding ·</span></>
                    : <span>No commander set ·</span>)}
                {place.kind === 'berth' && place.site && <span>{`${place.site.name} ·`}</span>}
                <span data-reading-line="">{said.line}</span>
                {said.withheld > 0 && <span className="text-mute">{`· ${keptPrivateWords(said.withheld)}`}</span>}
            </p>
            {place.tiles.length > 0 && <Tiles tiles={place.tiles} />}
        </section>
    );
}

function Tiles({ tiles }: { tiles: readonly ReadingTile[] }) {
    return (
        <div className="sf-dtree-tiles mt-2">
            {tiles.map((t) => <DiagramTile key={t.id} area={t.area} fly={t.fly} data-diagram-tile={t.id} {...faceOf(t.tile)} />)}
        </div>
    );
}
