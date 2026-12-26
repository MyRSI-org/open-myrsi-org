import React, { useMemo } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useActionRequired, type OwedItem } from '../../../hooks/useActionRequired';
import { usePeopleNeedsOnOpening } from '../../../hooks/usePeopleNeeds';
import { ctaWordOf, tileOf } from './owedDress';
import { ActionButton, Chip, EmptyNote, OwedRow, Panel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { TAP_REACH } from '../../shared/ui/surface/tapReach';
import { needsStateOf, type NeedsState } from './needsState';
import { CLASSIFIED_MARK } from '../../../lib/capture/marks';
import { urgentFirst } from '../needsYou/needsYouGroups';

/**
 * Needs you on the member home (29c: the same feed as the bell, owed work only). A section under the band, its heading in
 * the accent with the count chip and the door to the Needs-you page.
 *
 * On Home it is CAPPED (`cap`, three): the critical rows first, then the rest the Needs-you page lists under Urgent
 * (`urgentFirst`, its own rule: owed work in Emergency messages or Operations and duty), then the feed's own order (spine
 * oldest-first, then the computed items by priority), each a kit OwedRow `tile` (the category tile and age, the title, the
 * one meta line, the open control's word, accent-filled when hot), and past the cap one more tile, "N more on Needs you", to
 * the page. With no cap it is the whole owed list on rail rows (the view's other callers).
 *
 * The count chip and the more tile count the server's whole owed figure, never only the rows held: the inbox carries at
 * most 100 open owed rows. While People Ops did not answer (`floor`) both read as a floor, "N+", as the page's do. The
 * figure is never fewer than the rows held.
 *
 * Until the inbox has answered it draws three waiting places and no count ("Nothing is waiting on you." is an answer,
 * never a wait); a first read that failed says so over whatever rows the page already holds; an inbox that answered with
 * nothing is still a wait, or a failure, until People Ops has answered (`needsStateOf`). Opening the page asks People Ops
 * again (`usePeopleNeedsOnOpening`), whether or not its widget is on the page.
 *
 * `useActionRequired()` reports exactly the items the viewer may open; it has no withheld count, so none is drawn.
 */

/** The door to the Needs-you page: its real address and the click that opens it in place (`useNeedsYouDoor`). */
export interface NeedsYouDoorProps {
    href: string;
    onOpen: (e: React.MouseEvent) => void;
}

interface RailViewProps {
    items: OwedItem[];
    state?: NeedsState;
    /** Ask again what could not be read. */
    onRetry?: () => void;
    /** How many tiles to draw; past it, "N more on Needs you". Omitted: every row, on rail rows. */
    cap?: number;
    /** The door to the Needs-you page (the heading's link and the more tile). Omitted: no door is drawn. */
    door?: NeedsYouDoorProps;
    /** The server's whole owed count (`openActionCount`). Omitted: the rows held. */
    count?: number;
    /** People Ops did not answer while rows are held (`needsFloorOf`): the count is a floor, drawn "N+". */
    floor?: boolean;
    /** Signature touch 06: what comes next on an answered empty, from what the page already holds (Home: the next operation). */
    nextUp?: React.ReactNode;
}

const WAITING = ['first', 'second', 'third'] as const;
const BAR = 'relative block overflow-hidden rounded-md bg-well';
const Sweep = () => <span className="absolute inset-y-0 left-0 w-1/3 bg-linear-to-r from-transparent via-line to-transparent animate-sweep" />;

/** A row not yet answered for: the rail row's tile, its two lines and their height (51px), so the answer takes its place. */
function WaitingRow() {
    return (
        <div aria-hidden="true" data-testid="needs-you-waiting" className="flex items-center gap-3.5 min-h-[51px] px-[18px] py-[7px]">
            <span className="size-[26px] flex-none rounded-[7px] bg-well" />
            <span className="flex flex-col gap-[7px] min-w-0 flex-1">
                <span className={`${BAR} h-3 w-2/5`}><Sweep /></span>
                <span className={`${BAR} h-2.5 w-1/4`}><Sweep /></span>
            </span>
        </div>
    );
}

/** A tile not yet answered for, at a tile's height. */
function WaitingTile() {
    return (
        <Panel as="div" aria-hidden="true" data-testid="needs-you-waiting" padding="none">
            <div className="flex min-h-[148px] flex-col gap-3 p-4">
                <span className="size-[26px] rounded-[7px] bg-well" />
                <span className={`${BAR} h-3 w-3/5`}><Sweep /></span>
                <span className={`${BAR} h-2.5 w-2/5`}><Sweep /></span>
            </div>
        </Panel>
    );
}

/** Tailwind cannot see a computed class: the grid's columns per number of cells (tiles plus the more tile). */
const GRID_COLS: Record<number, string> = {
    1: 'md:grid-cols-2 lg:grid-cols-3',
    2: 'md:grid-cols-2 lg:grid-cols-3',
    3: 'md:grid-cols-3',
    4: 'md:grid-cols-2 lg:grid-cols-4',
};

// A 13px link that takes a 44px tap on a touch screen (TAP_REACH).
const LINK = `rounded-sm text-[13px] font-semibold text-accent hover:underline outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line ${TAP_REACH}`;

/** Needs you from a list the page already holds (MemberHome takes the one feed for the band and this section). */
export function NeedsYouRailView({ items, state = 'read', onRetry, cap, door, count, floor = false, nextUp }: RailViewProps) {
    const fmt = useFormatDate();
    usePeopleNeedsOnOpening();
    const ordered = useMemo(() => urgentFirst(items), [items]);
    const capped = cap !== undefined;
    const shown = capped ? ordered.slice(0, Math.max(0, cap)) : ordered;
    // The whole owed figure: the server's count, never fewer than the rows held; nothing held answers nothing (the body's word).
    const whole = ordered.length === 0 ? 0 : Math.max(count ?? 0, ordered.length);
    const more = whole - shown.length;
    const figure = (n: number) => `${n.toLocaleString('en-GB')}${floor ? '+' : ''}`;

    const renderRow = (item: OwedItem) => {
        const shared = {
            role: 'listitem' as const,
            variant: capped ? 'tile' as const : 'rail' as const,
            density: 'compact' as const,
            title: item.title,
            detail: item.classified ? <span {...CLASSIFIED_MARK}>{item.detail}</span> : item.detail,
            at: item.at,
            prefs: fmt.prefs,
            onOpen: item.open,
            tile: tileOf(item.category),
            cta: { label: ctaWordOf(item.category), hot: item.critical === true },
            // Who is speaking (EAM · MYRSI · RELEASE), at the start of the row's one meta line.
            voice: item.voice,
        };
        if (item.kind === 'action') return <OwedRow key={item.key} {...shared} kind="action" others={item.others} />;
        if (item.kind === 'resolved') return <OwedRow key={item.key} {...shared} kind="resolved" resolvedBy={item.resolvedBy ?? { name: 'Somebody' }} />;
        return <OwedRow key={item.key} {...shared} kind="fyi" grouped={item.grouped} />;
    };

    const failed = state === 'failed' && (
        <Panel as="div" role="status" padding="none">
            <div className="flex flex-wrap items-center gap-3 min-h-14 px-[18px] py-[10px]">
                <p className="text-[12.5px] leading-[1.5] text-ink-2">{"Couldn't read what needs you."}</p>
                {onRetry && <ActionButton variant="ghost" size="sm" onClick={onRetry}>Try again</ActionButton>}
            </div>
        </Panel>
    );
    // Signature touch 06: an answered empty carries its drawing and, where the page holds one, what comes next.
    const empty = <Panel as="div" padding="sm"><EmptyNote density="row" drawing="horizon" words="Nothing is waiting on you." next={nextUp} data-testid="needs-you-empty" /></Panel>;

    let body: React.ReactNode;
    if (state === 'reading') {
        body = capped
            ? <div role="status" aria-label="Reading what needs you" className="grid grid-cols-1 gap-4 md:grid-cols-3">{WAITING.map((key) => <WaitingTile key={key} />)}</div>
            : <Panel as="div" role="status" aria-label="Reading what needs you" padding="rows">{WAITING.map((key) => <WaitingRow key={key} />)}</Panel>;
    } else if (shown.length === 0) {
        body = <>{failed}{state === 'read' && empty}</>;
    } else if (capped) {
        const cells = Math.min(4, shown.length + (more > 0 && door ? 1 : 0));
        body = (
            <>
                {failed}
                <div role="list" className={cx('grid grid-cols-1 gap-4', GRID_COLS[cells])}>
                    {shown.map(renderRow)}
                    {more > 0 && door && (
                        <a
                            href={door.href}
                            onClick={door.onOpen}
                            role="listitem"
                            data-testid="needs-you-more"
                            className="group flex min-h-[148px] flex-col justify-between gap-3 rounded-xl border border-dashed border-line-strong bg-panel/60 p-4 transition-colors duration-150 hover:border-accent-line hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line motion-reduce:transition-none"
                        >
                            <span className="flex flex-col gap-1">
                                <span className="font-mono text-[26px] font-bold leading-none tabular-nums text-ink">{figure(more)}</span>
                                <span className="text-[13.5px] font-semibold leading-[1.35] text-ink">more on Needs you</span>
                            </span>
                            <i aria-hidden="true" className="fa-solid fa-arrow-right self-end text-[12px] text-accent transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                        </a>
                    )}
                </div>
            </>
        );
    } else {
        body = (
            <>
                {failed}
                <Panel as="div" padding="none"><div role="list" className="divide-y divide-line-2">{shown.map(renderRow)}</div></Panel>
            </>
        );
    }

    return (
        <section aria-label="Needs you" data-needs-you={capped ? 'capped' : 'whole'} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h2 className="text-[19px] font-semibold leading-[1.3] tracking-[-0.01em] text-accent">Needs you</h2>
                {state === 'read' && <Chip tone="risk" size="sm" data-testid="needs-you-count">{figure(whole)}</Chip>}
                <span className="flex-1" />
                {door && (
                    <a href={door.href} onClick={door.onOpen} data-testid="needs-you-open" className={LINK}>
                        Open Needs you
                    </a>
                )}
            </div>
            {body}
        </section>
    );
}

/** Needs you on its own: the bell's list, owed work only, every row. */
export default function NeedsYouRail() {
    const feed = useActionRequired();
    return <NeedsYouRailView items={feed.needsYou} state={needsStateOf(feed, feed.needsYou.length)} onRetry={feed.readAgain} />;
}
