import React from 'react';
import type { ConsoleAreaFacts, ConsoleBlock, ConsoleHome, SetupSummary } from '../../../../../types';
import { areaPages, type ConsoleAreaId, type ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { Panel } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { SkeletonBar } from '../shell/ConsoleSkeleton';
import { AREA_DRESS, areaLabel, areaLanding, grouped, pageLabel } from '../shell/consoleNav';
import {
    connectionLines, modulesFigures, peopleFigures, publicLines, structureFigures,
    type Figure, type FigureTone,
} from './homeModel';

/**
 * The area cards (1b: six for an owner, two for 1c's comms officer). Only the areas the viewer opens are
 * drawn, and each carries only the figures that would make someone open it — a card with nothing wrong
 * says so in one quiet line. A card whose read failed says "Couldn't read this." with Try again; one
 * card's failure never blanks another. The chips are the area's pages the viewer opens.
 */
const VALUE_TONE: Record<FigureTone, string> = { ink: 'text-ink', ok: 'text-ok', warn: 'text-warn', risk: 'text-risk' };

function FigureLine({ f }: { f: Figure }) {
    if (f.value === undefined) {
        return <p className={cx('text-[13px] font-semibold leading-[1.4]', VALUE_TONE[f.tone])}>{f.words}</p>;
    }
    return (
        <p className="flex items-baseline gap-2 leading-[1.35]">
            <span className={cx('text-[17px] font-bold tabular-nums', VALUE_TONE[f.tone])}>{f.value}</span>
            <span className="text-[13px] text-ink-2">{f.words}</span>
        </p>
    );
}

const DOT: Record<'ok' | 'warn' | 'mute', string> = { ok: 'bg-ok', warn: 'bg-warn', mute: 'bg-trace' };
const WORD_TONE: Record<'ok' | 'mute' | 'warn', string> = { ok: 'text-ok', mute: 'text-faint', warn: 'text-warn' };

function Quiet({ children }: { children: React.ReactNode }) {
    return <p className="text-[12.5px] leading-[1.45] text-mute">{children}</p>;
}

/** What the card body says for its area, from the block the server sent. */
function AreaBody({ area, block, nowMs, setup, onRetry }: {
    area: ConsoleAreaId;
    block: ConsoleBlock<unknown> | undefined;
    nowMs: number;
    setup: ConsoleBlock<SetupSummary> | undefined;
    onRetry: () => Promise<void>;
}) {
    if (block === undefined) {
        return <div className="flex flex-col gap-2.5"><SkeletonBar className="h-4 w-1/2" /><SkeletonBar className="h-4 w-2/3" /></div>;
    }
    if (block.state === 'unavailable') return <ConsoleUnavailable compact onRetry={onRetry} />;
    switch (area) {
        case 'people': {
            const figures = peopleFigures(block.data as ConsoleAreaFacts['people']);
            return figures.length > 0 ? <div className="flex flex-col gap-1.5">{figures.map((f) => <FigureLine key={f.key} f={f} />)}</div> : <Quiet>Nothing here needs you.</Quiet>;
        }
        case 'structure': {
            const figures = structureFigures(block.data as ConsoleAreaFacts['structure']);
            return figures.length > 0 ? <div className="flex flex-col gap-1.5">{figures.map((f) => <FigureLine key={f.key} f={f} />)}</div> : <Quiet>Nothing here needs you.</Quiet>;
        }
        case 'modules': {
            const figures = modulesFigures(block.data as ConsoleAreaFacts['modules']);
            const s = setup && setup.state === 'ok' ? setup.data : null;
            // A viewer here by gov:admin alone is sent no count and no set-up list.
            if (figures.length === 0 && (s === null || s.total === 0)) return <Quiet>Nothing here needs you.</Quiet>;
            return (
                <div className="flex flex-col gap-1.5">
                    {figures.map((f) => <FigureLine key={f.key} f={f} />)}
                    {s !== null && s.total > 0 && (
                        <p className="text-[12.5px] text-mute">
                            {s.answered >= s.total ? 'Every set-up decision is answered.' : `Finish setting up: ${grouped(s.answered)} of ${grouped(s.total)} answered`}
                        </p>
                    )}
                </div>
            );
        }
        case 'connections': {
            const lines = connectionLines(block.data as ConsoleAreaFacts['connections']);
            // A viewer whose Connections pages carry no service (the client invite, Links members use) is sent no line.
            if (lines.length === 0) return <Quiet>Nothing here needs you.</Quiet>;
            return (
                <ul className="flex flex-col gap-1.5">
                    {lines.map((l) => (
                        <li key={l.key} className="flex items-center gap-2.5 text-[13px]">
                            <i className={cx(l.key === 'discord' ? 'fa-brands' : 'fa-solid', l.icon, 'w-4 text-center text-[12px] text-dim')} aria-hidden="true" />
                            <span className="flex-1 text-ink">{l.name}</span>
                            <span className={cx('font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em]', WORD_TONE[l.tone])}>{l.word}</span>
                        </li>
                    ))}
                </ul>
            );
        }
        case 'public': {
            const lines = publicLines(block.data as ConsoleAreaFacts['public']);
            // A Link preview holder alone is sent no line (the public page and the theme are other pages' facts).
            if (lines.length === 0) return <Quiet>Nothing here needs you.</Quiet>;
            // 1b: the live page names its address, and a custom theme shows its accent — this console wears the org's.
            const host = typeof window === 'undefined' ? '' : window.location.host;
            return (
                <ul className="flex flex-col gap-1.5">
                    {lines.map((l) => (
                        <li key={l.key} className="flex items-center gap-2.5 min-w-0 text-[13px] font-medium text-ink">
                            <span aria-hidden="true" className={cx('size-2 rounded-full flex-none', DOT[l.tone])} />
                            <span className="flex-none">{l.words}</span>
                            {l.key === 'page' && l.tone === 'ok' && host !== '' && (
                                <span className="min-w-0 truncate font-mono text-[11px] font-normal text-faint" data-testid="public-page-host">{host}</span>
                            )}
                            {l.key === 'theme' && l.tone === 'ok' && (
                                <span aria-hidden="true" className="flex-none size-3 rounded-[3px] bg-accent" data-testid="theme-swatch" />
                            )}
                        </li>
                    ))}
                </ul>
            );
        }
        // The export date is no nag, so the Platform card has nothing that needs you (its pages are its links).
        case 'platform':
            return <Quiet>Nothing here needs you.</Quiet>;
        default:
            return null;
    }
}

// 1b's chips: small on a desktop, 44px on a phone. 1b's chips are 22px on a
// desktop; 44px on a phone.
const CHIP = 'inline-flex items-center rounded-[6px] border border-line bg-transparent px-2.5 min-h-[22px] max-md:min-h-11 text-[11.5px] font-medium text-ink-2 transition-[border-color,color] duration-150 hover:border-line-strong hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
/** 1b's Structure card: five chips, then "+2" — the rest are on the area's index. */
const MAX_CHIPS = 5;

/** 1b at three across, 1c's two cards side by side; four read as two rows of two. */
function gridCols(n: number): string {
    if (n <= 1) return 'grid-cols-1';
    if (n === 2 || n === 4) return 'grid-cols-1 md:grid-cols-2';
    return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';
}

/**
 * 1b's grid is always full. A viewer with an odd count gets the last card taking what is left of its row instead of
 * sitting alone beside a hole. A card that wide lays its figures and its pages side by side (a container query on the
 * card, so only a wide card does).
 */
const LAST_SPAN: Readonly<Record<number, string>> = {
    3: 'md:col-span-2 xl:col-span-1',
    5: 'md:col-span-2 xl:col-span-2',
    7: 'md:col-span-2 xl:col-span-3',
};

export default function AreaCards({ areas, home, nowMs, canOpen, onOpen, onRetry }: {
    areas: ConsoleAreaId[];
    home: ConsoleHome | null;
    nowMs: number;
    canOpen: (page: ConsolePageId) => boolean;
    onOpen: (page: ConsolePageId) => void;
    onRetry: () => Promise<void>;
}) {
    const appeals = home?.areas.people?.state === 'ok' ? home.areas.people.data.appealsWaiting : undefined;
    return (
        <div className={cx('grid gap-4', gridCols(areas.length))} data-testid="area-cards">
            {areas.map((area, index) => {
                const block = home ? (home.areas[area] as ConsoleBlock<unknown> | undefined) ?? { state: 'unavailable' as const } : undefined;
                const pages = areaPages(area).filter((p) => canOpen(p.id));
                const landing = areaLanding(area, canOpen);
                // "+N" opens the area's index, so it is offered only where the area has one the viewer opens.
                const more = pages.length > MAX_CHIPS && landing !== null && landing !== pages[0].id ? pages.length - MAX_CHIPS : 0;
                const chips = more > 0 ? pages.slice(0, MAX_CHIPS) : pages;
                // The People card wears the rail's badge (1b): appeals waiting on a decision.
                const badge = area === 'people' && typeof appeals === 'number' && appeals > 0 ? appeals : null;
                return (
                    <Panel
                        key={area}
                        as="article"
                        padding="none"
                        aria-label={areaLabel(area)}
                        className={cx(
                            '@container transition-[opacity,translate] duration-300 starting:opacity-0 starting:translate-y-2',
                            index === areas.length - 1 && LAST_SPAN[areas.length],
                        )}
                        data-area={area}
                    >
                        <div className="flex flex-col @min-[40rem]:flex-row" data-testid="area-card-body">
                            <div className="flex-1 min-w-0 px-5 pt-[18px] pb-4">
                                <div className="flex items-start gap-3">
                                    <i className={cx('fa-solid', AREA_DRESS[area].icon, 'mt-[3px] w-4 text-center text-[14px] text-accent')} aria-hidden="true" />
                                    <div className="min-w-0 flex-1">
                                        <h2 className="text-[15px] leading-[1.3] font-semibold text-ink">
                                            {landing !== null
                                                ? <button type="button" onClick={() => onOpen(landing)} className="text-left hover:text-accent transition-colors duration-150 outline-hidden focus-visible:underline">{areaLabel(area)}</button>
                                                : areaLabel(area)}
                                        </h2>
                                        <p className="mt-0.5 text-[12.5px] leading-[1.4] text-mute">{AREA_DRESS[area].purpose}</p>
                                    </div>
                                    {badge !== null && (
                                        <span
                                            className="flex-none inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-accent px-1.5 font-mono text-[10.5px] font-bold text-on-accent tabular-nums"
                                            aria-label={`${grouped(badge)} waiting`}
                                        >
                                            {grouped(badge)}
                                        </span>
                                    )}
                                </div>
                                <div className="mt-4">
                                    <AreaBody area={area} block={block} nowMs={nowMs} setup={home?.setup} onRetry={onRetry} />
                                </div>
                            </div>
                            {pages.length > 0 && (
                                // 1b: the chips sit under a rule inset to the card's padding; a wide card puts them in a column of their own.
                                <div className="mx-5 border-t border-line-2 pt-3 pb-4 flex flex-wrap content-start gap-1.5 @min-[40rem]:mx-0 @min-[40rem]:px-5 @min-[40rem]:w-[44%] @min-[40rem]:flex-none @min-[40rem]:content-center @min-[40rem]:border-t-0 @min-[40rem]:border-l @min-[40rem]:py-[18px]">
                                    {chips.map((p) => (
                                        <button key={p.id} type="button" className={CHIP} onClick={() => onOpen(p.id)}>{pageLabel(p.id)}</button>
                                    ))}
                                    {more > 0 && landing !== null && (
                                        <button type="button" className={CHIP} onClick={() => onOpen(landing)} aria-label={`${grouped(more)} more in ${areaLabel(area)}`}>
                                            {`+${grouped(more)}`}
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </Panel>
                );
            })}
        </div>
    );
}
