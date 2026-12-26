import React, { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ActionButton, MonoLabel, SectionHead, useTooltip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { CHANGE_TYPE_WORDS } from '../../../../lib/changelog/releases';
import { forYouIdOf, kindIdOf, type RailNode, type RailRow } from '../../../../lib/changelog/pageShape';

/** The rail's top when it fits beside the reading, and the gap it keeps below when it does not. */
const RAIL_GAP = 16;

/**
 * The one measure the rail takes (it never clips and never scrolls on its own): while the whole rail fits the page scroller it
 * sticks 16px from the top; when it does not (a short window, the release band showing) its top goes negative by what it lacks,
 * so it scrolls with the page until its foot meets the scroller's foot and sticks there. Without a ResizeObserver (jsdom), 16px.
 * The scroller is the page's (`[data-page-scroll]`), found from the rail itself: a parent's ref is not yet set when a child's
 * layout effect runs.
 */
function useRailTop(railRef: RefObject<HTMLElement | null>, on: boolean): void {
    useLayoutEffect(() => {
        const rail = railRef.current;
        if (!on || !rail) return undefined;
        rail.style.setProperty('--rail-top', `${RAIL_GAP}px`);
        const scroller = rail.closest<HTMLElement>('[data-page-scroll]');
        if (!scroller || typeof ResizeObserver === 'undefined') return undefined;
        const fit = () => {
            const tall = rail.offsetHeight;
            const room = scroller.clientHeight;
            rail.style.setProperty('--rail-top', tall + 2 * RAIL_GAP <= room ? `${RAIL_GAP}px` : `${Math.round(room - tall - RAIL_GAP)}px`);
        };
        const ro = new ResizeObserver(fit);
        ro.observe(rail);
        ro.observe(scroller);
        fit();
        return () => ro.disconnect();
    }, [railRef, on]);
}

export interface ReleaseRailProps {
    variant: 'rail' | 'sheet';
    rows: readonly RailRow[];
    /** A filter narrows the page: counts read "2 of 16" and a node with nothing kept dims. */
    narrowed: boolean;
    /** What narrows it, in words ("Affects me, Intelligence, “voice”"), or null. */
    narrowing: string | null;
    onShowEverything: () => void;
    /** The release the reader is at, and the branch row. */
    active: string | null;
    activePart: string | null;
    /** A node pressed: the page scrolls to it (a modified click is the browser's). */
    onGo: (id: string, e?: React.MouseEvent<HTMLAnchorElement>) => void;
    /** A branch row pressed: its kind (or What changed for you) to the top. */
    onPart: (id: string) => void;
    /** The sheet focuses the node the reader is at as it opens. */
    activeNodeRef?: RefObject<HTMLAnchorElement | null>;
    className?: string;
}

const countWords = (node: Pick<RailNode, 'kept' | 'total'>, narrowed: boolean): string => (narrowed ? `${node.kept} of ${node.total}` : `${node.total}`);
const changes = (n: number) => (n === 1 ? 'change' : 'changes');

/** The node's accessible name: its own words in reading order, "16.0.3, Current, Loading outlines, 5 changes". */
function nameOf(node: RailNode, narrowed: boolean): string {
    const parts = [node.version];
    if (node.yanked) parts.push('Yanked');
    else if (node.current) parts.push('Current');
    if (node.isNew) parts.push('New since you last read');
    if (node.date !== null) parts.push(node.date);
    parts.push(node.title);
    parts.push(`${countWords(node, narrowed)} ${changes(node.total)}`);
    return parts.join(', ');
}

/**
 * The spine beside a row: solid through v16, dashed from Previous releases down, and the accent fill from the top down to the
 * release the reader is at (`fill`: the whole row, down to this row's dot, or none). It grows from the top on first paint.
 */
function Spine({ dashed, fill, dotAt, from = 0, settled }: { dashed: boolean; fill: 'all' | 'dot' | 'none'; dotAt: number; from?: number; settled: boolean }) {
    return (
        <>
            <span
                aria-hidden="true"
                className={cx('pointer-events-none absolute bottom-0 left-[11px]', dashed ? 'w-0 border-l-2 border-dashed border-line' : 'w-0.5 bg-line')}
                style={{ top: from }}
            />
            <span
                aria-hidden="true"
                data-spine-fill={fill}
                className={cx(
                    'pointer-events-none absolute left-[11px] w-0.5 origin-top bg-accent transition-transform ease-standard',
                    fill === 'none' ? 'scale-y-0' : 'scale-y-100',
                    fill !== 'dot' && 'bottom-0',
                )}
                style={{
                    top: from,
                    height: fill === 'dot' ? Math.max(dotAt - from, 0) : undefined,
                    transitionDuration: settled ? 'var(--dur-slow)' : '420ms',
                }}
            />
        </>
    );
}

function NodeRow({ node, props, index, activeIndex, dashed, first, painted, settled }: {
    node: RailNode;
    props: ReleaseRailProps;
    index: number;
    activeIndex: number;
    dashed: boolean;
    first: boolean;
    painted: boolean;
    settled: boolean;
}) {
    const { narrowed, active, activePart, onGo, onPart, variant } = props;
    const tip = useTooltip({ label: node.title, echo: true });
    const two = node.form === 'two';
    const sheet = variant === 'sheet';
    const lit = active === node.id;
    const partHere = lit && activePart !== null && node.branch !== null
        && ((node.branch.forYou !== null && activePart === forYouIdOf(node.id)) || node.branch.kinds.some((k) => kindIdOf(node.id, k.type) === activePart));
    const dim = narrowed && node.kept === 0;
    // The dot's centre down the row: on the first line of a two-line node; in the middle of a one-line row, which
    // is 24px beside the reading and 44px in the sheet.
    const dotAt = two ? 15 : sheet ? 22 : 12;
    const fill: 'all' | 'dot' | 'none' = !painted || activeIndex < 0 ? 'none' : index < activeIndex ? 'all' : index === activeIndex ? 'dot' : 'none';
    const count = (
        <MonoLabel size="xs" tone="faint" className="shrink-0 tabular-nums" aria-hidden="true">{countWords(node, narrowed)}</MonoLabel>
    );
    const dot = two
        ? <span aria-hidden="true" className={cx('absolute left-[7px] top-[10px] size-2.5 rounded-full border-2 transition-[scale,background-color,border-color] duration-(--dur-fast)', lit ? 'scale-125 border-accent bg-accent ring-4 ring-accent-soft' : dim ? 'border-line bg-ground' : 'border-line-strong bg-ground')} />
        : <span aria-hidden="true" className={cx('absolute top-1/2 left-[9px] size-1.5 -translate-y-1/2 rounded-full transition-[scale,background-color] duration-(--dur-fast)', lit ? 'scale-125 bg-accent ring-4 ring-accent-soft' : dim ? 'bg-line' : 'bg-line-strong')} />;

    return (
        <li className="relative" data-timeline-row="">
            <Spine dashed={dashed} fill={fill} dotAt={dotAt} from={first ? dotAt : 0} settled={settled} />
            <a
                href={`?view=changelog#${node.id}`}
                ref={lit && props.activeNodeRef ? props.activeNodeRef : undefined}
                data-timeline-node={node.version}
                data-dim={dim ? '' : undefined}
                aria-current={lit && !partHere ? 'location' : undefined}
                aria-label={nameOf(node, narrowed)}
                onClick={(e) => onGo(node.id, e)}
                {...tip.anchor}
                className={cx(
                    'relative block rounded-md pl-8 pr-2 outline-hidden transition-colors duration-(--dur-fast) hover:bg-ghost/60',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                    two ? 'min-h-9 py-1' : 'flex h-6 items-center gap-2',
                    sheet && 'min-h-11',
                    lit && 'bg-accent-soft/40',
                )}
            >
                {dot}
                {two ? (
                    <>
                        <span className="flex items-baseline gap-2">
                            <span className={cx('font-mono text-note font-semibold tabular-nums', lit ? 'text-accent' : dim ? 'text-faint' : 'text-ink')}>{node.version}</span>
                            {node.yanked
                                ? <MonoLabel size="xs" tone="risk" weight="bold" aria-hidden="true">Yanked</MonoLabel>
                                : node.current
                                    ? <MonoLabel size="xs" tone="accent" weight="bold" aria-hidden="true">Current</MonoLabel>
                                    : node.isNew && <MonoLabel size="xs" tone="ok" weight="bold" aria-hidden="true">New</MonoLabel>}
                            <span className="ml-auto">{count}</span>
                        </span>
                        <span className="flex min-w-0 items-baseline gap-1.5" aria-hidden="true">
                            {node.date !== null && (
                                <>
                                    <MonoLabel size="xs" tone="dim" className="shrink-0"><time dateTime={node.date}>{node.date}</time></MonoLabel>
                                    <span className="text-meta text-faint">·</span>
                                </>
                            )}
                            <span className={cx('min-w-0 truncate text-meta', dim ? 'text-faint' : 'text-mute')}>{node.title}</span>
                        </span>
                    </>
                ) : (
                    <>
                        <span className={cx('shrink-0 font-mono text-note tabular-nums', lit ? 'text-accent' : dim ? 'text-faint' : 'text-ink-2')}>{node.version}</span>
                        {node.isNew && !node.yanked && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-ok" />}
                        {node.yanked && <MonoLabel size="xs" tone="risk" weight="bold" aria-hidden="true">Yanked</MonoLabel>}
                        <span className="min-w-0 flex-1 truncate text-note text-faint" aria-hidden="true">{node.title}</span>
                        {count}
                    </>
                )}
                {tip.tip}
            </a>
            {node.branch !== null && (
                <ol data-timeline-branch="" className="m-0 mb-1 list-none p-0">
                    {node.branch.forYou !== null && (
                        <BranchRow
                            partId={forYouIdOf(node.id)}
                            kind="for-you"
                            label="For you"
                            count={node.branch.forYou === 'failed' ? null : node.branch.forYou}
                            lit={lit && activePart === forYouIdOf(node.id)}
                            onPart={onPart}
                            sheet={sheet}
                        />
                    )}
                    {node.branch.kinds.map((k) => (
                        <BranchRow
                            key={k.type}
                            partId={kindIdOf(node.id, k.type)}
                            kind={k.type}
                            label={CHANGE_TYPE_WORDS[k.type]}
                            count={k.kept}
                            lit={lit && activePart === kindIdOf(node.id, k.type)}
                            onPart={onPart}
                            sheet={sheet}
                        />
                    ))}
                </ol>
            )}
        </li>
    );
}

function BranchRow({ partId, kind, label, count, lit, onPart, sheet }: { partId: string; kind: string; label: string; count: number | null; lit: boolean; onPart: (id: string) => void; sheet: boolean }) {
    return (
        <li className="relative">
            <span aria-hidden="true" className={cx('pointer-events-none absolute left-[13px] top-1/2 h-px w-4', lit ? 'bg-accent' : 'bg-line')} />
            <button
                type="button"
                data-timeline-kind={kind}
                aria-current={lit ? 'location' : undefined}
                onClick={() => onPart(partId)}
                className={cx(
                    'flex h-6 w-full items-center gap-2 rounded-md pl-10 pr-2 text-left outline-hidden transition-colors duration-(--dur-fast) hover:bg-ghost/60',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                    sheet && 'min-h-11',
                    lit && 'bg-accent-soft/40',
                )}
            >
                <span className={cx('text-meta', lit ? 'text-accent' : 'text-mute')}>{label}</span>
                {count !== null && <MonoLabel size="xs" tone="faint" className="ml-auto tabular-nums">{count}</MonoLabel>}
            </button>
        </li>
    );
}

/**
 * The changelog's timeline (a page part, not the kit Timeline: this one is navigation). Every release a node and a plain link, one
 * Tab stop each: the newest three and every v16 x.y.0 on two lines, the rest on one; the newest headline release branches into
 * What changed for you and its kinds; "You last read 16.0.0" marks where the reader stopped; Previous releases starts the dashed
 * past. The accent fill runs down to the release the reader is at. Drawn sticky beside the reading (`rail`) and in the narrow
 * Releases sheet (`sheet`).
 */
export default function ReleaseRail(props: ReleaseRailProps) {
    const { variant, rows, narrowing, onShowEverything, active } = props;
    const navRef = useRef<HTMLElement>(null);
    useRailTop(navRef, variant === 'rail');
    // The fill grows from the top once, as the page first paints; after that it follows the reader.
    const [painted, setPainted] = useState(false);
    const [settled, setSettled] = useState(false);
    useEffect(() => {
        const frame = window.requestAnimationFrame(() => setPainted(true));
        const timer = window.setTimeout(() => setSettled(true), 500);
        return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
    }, []);
    const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set());

    // The rows as drawn, a fold opened in place, so the fill can count down to the node the reader is at.
    const drawn = rows.flatMap<RailRow>((r) => (r.kind === 'fold' && openFolds.has(r.id) ? r.nodes : [r]));
    const activeIndex = drawn.findIndex((r) => (r.kind === 'node' && r.id === active) || (r.kind === 'fold' && r.nodes.some((n) => n.id === active)));
    const eraAt = drawn.findIndex((r) => r.kind === 'era');
    const firstNode = drawn.findIndex((r) => r.kind === 'node' || r.kind === 'fold');

    return (
        <nav
            ref={navRef}
            aria-label="Releases"
            data-release-rail={variant}
            className={cx(variant === 'rail' && 'sticky top-(--rail-top) self-start', props.className)}
        >
            {/* In the sheet the dialog's own title names it. */}
            {variant === 'rail' && <SectionHead as="h2" size="xs" title="Releases" />}
            {narrowing !== null && (
                <p className={cx('m-0 flex flex-wrap items-center gap-x-2 text-note text-mute', variant === 'rail' && 'mt-2')} data-timeline-narrowing="">
                    <span className="min-w-0">{`Showing ${narrowing}`}</span>
                    <ActionButton variant="link" size="sm" className="min-h-11" onClick={onShowEverything}>Show everything</ActionButton>
                </p>
            )}
            <ol className={cx('relative m-0 list-none p-0', (variant === 'rail' || narrowing !== null) && 'mt-3')}>
                {drawn.map((row, i) => {
                    const dashed = eraAt >= 0 && i >= eraAt;
                    const fill: 'all' | 'dot' | 'none' = !painted || activeIndex < 0 ? 'none' : i < activeIndex ? 'all' : i === activeIndex ? 'dot' : 'none';
                    if (row.kind === 'node') {
                        return <NodeRow key={row.id} node={row} props={props} index={i} activeIndex={activeIndex} dashed={dashed} first={i === firstNode} painted={painted} settled={settled} />;
                    }
                    if (row.kind === 'marker') {
                        return (
                            <li key={`marker-${row.version}`} className="relative flex h-5 items-center pl-8" data-timeline-marker="">
                                <Spine dashed={dashed} fill={fill === 'dot' ? 'all' : fill} dotAt={10} settled={settled} />
                                <span aria-hidden="true" className="absolute left-1 top-1/2 h-0.5 w-4 -translate-y-1/2 rounded-xs bg-accent" />
                                <MonoLabel size="xs" tone="accent" weight="bold">{`You last read ${row.version}`}</MonoLabel>
                            </li>
                        );
                    }
                    if (row.kind === 'era') {
                        return (
                            <li key="era" className="relative flex h-6 items-center pl-8" data-timeline-era="">
                                <Spine dashed fill={fill === 'dot' ? 'all' : fill} dotAt={12} settled={settled} />
                                <MonoLabel size="xs" tone="accent" weight="bold">Previous releases</MonoLabel>
                            </li>
                        );
                    }
                    const lit = row.nodes.some((n) => n.id === active);
                    return (
                        <li key={row.id} className="relative" data-timeline-fold="">
                            <Spine dashed={dashed} fill={fill === 'dot' ? 'all' : fill} dotAt={12} settled={settled} />
                            <button
                                type="button"
                                aria-expanded={false}
                                onClick={() => {
                                    // The button gives way to its releases, so the focus moves to the first of them.
                                    setOpenFolds((s) => new Set([...s, row.id]));
                                    const first = row.nodes[0]?.version ?? '';
                                    window.requestAnimationFrame(() => navRef.current?.querySelector<HTMLElement>(`[data-timeline-node="${first}"]`)?.focus());
                                }}
                                className={cx(
                                    'flex h-6 w-full items-center gap-2 rounded-md pl-8 pr-2 text-left text-note outline-hidden hover:bg-ghost/60',
                                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                                    variant === 'sheet' && 'min-h-11',
                                    lit ? 'bg-accent-soft/40 text-accent' : 'text-mute',
                                )}
                            >
                                <span aria-hidden="true" className={cx('absolute top-1/2 left-[9px] size-1.5 -translate-y-1/2 rounded-full', lit ? 'bg-accent' : 'bg-line-strong')} />
                                {`${row.nodes.length} earlier patches`}
                            </button>
                        </li>
                    );
                })}
            </ol>
            <div aria-hidden="true" className="relative h-2">
                <span className={cx('absolute left-[11px] top-0 h-1', eraAt >= 0 ? 'border-l-2 border-dashed border-line' : 'w-0.5 bg-line')} />
                <span className="absolute left-[9px] top-1 size-1.5 rounded-xs bg-line" />
            </div>
        </nav>
    );
}
