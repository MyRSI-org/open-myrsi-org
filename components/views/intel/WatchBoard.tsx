import React, { useEffect, useMemo, useState } from 'react';
import { ActionButton, EmptyNote, MonoLabel, Panel } from '../../shared/ui';
import { useMembers } from '../../../contexts/MembersContext';
import { useNow } from '../../../hooks/useNow';
import { MOTION_CHANGE_EVENT, prefersReducedMotion } from '../../../lib/motion';
import { INTEL_UPDATE_EVENT } from '../../../lib/intelRealtime';
import type { IntelAdvisoryRow, IntelWatchBoard } from '../../../lib/intelReads';
import WatchList from './WatchList';
import { useLiveBulletins } from './hub/liveBulletins';
import { landWatchBoard, type IndexFilter } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { useIntelRead } from './useIntelRead';
import PageBody from '../../shared/ui/surface/PageBody';
import { cx } from '../../shared/ui/surface/cx';
import { INTEL_PAGE_FRAME } from './shell/intelShellModel';
import { AlsoLive, BulletinHero } from './hub/BulletinHero';
import { AdvisoriesInForce, HUB_CARD_FILL, HubHead, ThisWeek, WaitingNote, type AdvisoriesRead, type FiguresRead } from './hub/HubPanels';
import { advisoriesInForce, grouped, waitingLine, worstFirst, type WaitingLine } from './hub/hubModel';

const BOARD_EVENTS = { events: [INTEL_UPDATE_EVENT] } as const;
/** The advisories' smallest page: the hub shows the most severe few and links to the rest. */
const ADVISORIES_QUERY = 'intel_advisories&state=open&limit=25';
const ADVISORIES_SHOWN = 3;
const ALSO_SHOWN = 3;

/**
 * The Intelligence hub (the watch board, `page=watch`) as the situation room (x6, the owner's option A, quieter). The picture
 * leads: the worst live bulletin this reader clears at full size with its window running down, the other live ones and the
 * open advisories beside it; then This week from the Index's own figures (the header's read, handed down) with a link to By
 * place, and the reader's watchlist. Owed work is the Review queue's page: the hub keeps one quiet line, the waiting count the
 * server gave an officer (intel:verify) and a link there; nobody else gets it. Every figure is from a read this page already
 * makes, and only what the server sent the reader is drawn: nothing withheld is named or counted here.
 */
export interface WatchBoardProps {
    onOpenSubject: (id: string) => void;
    onQueue: (() => void) | null;
    /** warrant:manage: the advisories due for review (the Index on its Advisory facet). */
    onAdvisories: (() => void) | null;
    /** Every open advisory (the Index's advisory filter); absent where the reader has none to open. */
    onAllAdvisories?: (() => void) | null;
    onBulletins: (() => void) | null;
    /** Opens the Index narrowed as a figure narrows it (the Index's own cards). */
    onIndex?: (narrow: Partial<IndexFilter>) => void;
    /** By place, where the reader has that page. */
    onPlaces?: (() => void) | null;
    /** The Index's figures, the header's own read; absent, This week is not drawn. */
    figures?: FiguresRead;
    /** intel:verify: the waiting reports are this reader's (the server's `awaiting`). */
    verifier: boolean;
    /** warrant:manage: the advisories due for review are this reader's (the server's `reviewsDue`). */
    reviewer: boolean;
}

/** The device or the member (Settings › Motion) asks for less motion; read again whenever either changes. */
function useReduceMotion(): boolean {
    const [reduce, setReduce] = useState(prefersReducedMotion);
    useEffect(() => {
        const again = () => setReduce(prefersReducedMotion());
        window.addEventListener(MOTION_CHANGE_EVENT, again);
        let query: MediaQueryList | null = null;
        try {
            query = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
        } catch {
            query = null;
        }
        query?.addEventListener?.('change', again);
        return () => {
            window.removeEventListener(MOTION_CHANGE_EVENT, again);
            query?.removeEventListener?.('change', again);
        };
    }, []);
    return reduce;
}

const landAdvisories = (data: unknown): { rows: IntelAdvisoryRow[]; count: number | null } | null => {
    const d = data as { intelAdvisories?: unknown; intelAdvisoriesCount?: unknown } | null;
    if (!d || !Array.isArray(d.intelAdvisories)) return null;
    return { rows: d.intelAdvisories as IntelAdvisoryRow[], count: typeof d.intelAdvisoriesCount === 'number' ? d.intelAdvisoriesCount : null };
};

export default function WatchBoard({ onOpenSubject, onQueue, onAdvisories, onAllAdvisories = null, onBulletins, onIndex, onPlaces = null, figures, verifier, reviewer }: WatchBoardProps) {
    const { securityClearances } = useMembers();
    const levels = useMemo(() => securityClearances.map((c) => ({ level: c.level, name: c.name })), [securityClearances]);
    const now = useNow(15_000).getTime();
    const reduce = useReduceMotion();

    const state = useIntelRead<IntelWatchBoard>('intel_watch_board', landWatchBoard, BOARD_EVENTS);
    const board = state.data;
    const bulletins = useLiveBulletins();
    const advisories = useIntelRead(ADVISORIES_QUERY, landAdvisories, BOARD_EVENTS);

    const live = useMemo(() => worstFirst(bulletins.data?.rows ?? [], now), [bulletins.data, now]);
    const [hero, ...others] = live;
    // A count only when one is live; none live while the read was cut is said in words, never "0+ live".
    const liveFacts = bulletins.data && live.length > 0 ? `${grouped(live.length)}${bulletins.data.more ? '+' : ''} live` : null;
    const noneLiveWords = bulletins.data?.more ? 'None of the bulletins read is live now, and more were not read.' : 'No bulletin is live.';
    const shownAdvisories = useMemo(() => advisoriesInForce(advisories.data?.rows ?? [], ADVISORIES_SHOWN), [advisories.data]);
    const advisoriesRead: AdvisoriesRead = { status: advisories.status, rows: advisories.data?.rows ?? null, count: advisories.data?.count ?? null, retry: advisories.retry };

    const needs = board?.needsYou ?? null;
    // The board's last read failed: the owed counts it carries cannot be told, so each owed line says so, and a held watchlist
    // is drawn beside the words that it could not be read again, never as if current.
    const boardFailed = state.status === 'error';
    const waiting: WaitingLine | null = !onQueue ? null : boardFailed ? (verifier ? { kind: 'uncounted' } : null) : waitingLine(needs, verifier);
    // A reviewer's count the server could not read (null) is said so, never drawn as nothing.
    const reviewsDue = !reviewer ? null : boardFailed ? 'uncounted' : needs ? (needs.reviewsDue ?? 'uncounted') : null;
    const bulletinsFailed = bulletins.status === 'error';
    // A failed read says so beside whatever it still holds, as the Index's strip does (held rows are never drawn as live news).
    const bulletinsUnavailable = bulletinsFailed ? <IntelUnavailable what="the live bulletins" onRetry={bulletins.retry} testId="hub-bulletins-unavailable" /> : null;
    const week = figures !== undefined && onIndex !== undefined;

    return (
        <div className="h-full overflow-y-auto bg-ground" data-testid="intel-watch-board">
            <PageBody className={cx('flex flex-col gap-6', INTEL_PAGE_FRAME)}>
                {/* Named by its page tab above (the shell's, in one place for the Index section's pages). */}
                <h2 className="sr-only">Watch board</h2>
                {waiting && onQueue && <WaitingNote line={waiting} onQueue={onQueue} />}

                <section aria-labelledby="hub-moving" className="flex flex-col gap-3" data-hub-moving="">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <MonoLabel as="h3" id="hub-moving" size="sm" weight="semibold" tone="accent">Moving now</MonoLabel>
                        {liveFacts && <span className="text-[12px] text-mute tabular-nums">{liveFacts}</span>}
                        <span aria-hidden="true" className="h-px min-w-6 flex-1 bg-line-2" />
                        {onBulletins && bulletins.status === 'ready' && live.length > 0 && (
                            <ActionButton variant="link" size="sm" onClick={onBulletins}>All bulletins</ActionButton>
                        )}
                    </div>
                    {/* Each row's cards are equal: two equal columns, and the last card of each column
                           fills it to the row's height (HUB_CARD_FILL), an empty one with its note in the middle.  */}
                    <div className="grid gap-4 lg:grid-cols-2" data-hub-row="moving">
                        <div className="flex min-w-0 flex-col gap-3">
                            {hero ? (
                                <>
                                    {bulletinsUnavailable}
                                    <BulletinHero b={hero} now={now} levels={levels} reduce={reduce} onOpenSubject={onOpenSubject} />
                                </>
                            ) : (
                                <Panel padding="sm" data-hub-hero-none="" className={HUB_CARD_FILL}>
                                    {bulletins.status === 'loading' && !bulletins.data && <IntelSkeleton rows={3} label="Loading the live bulletins" />}
                                    {bulletinsUnavailable}
                                    {bulletins.data && !bulletinsFailed && <EmptyNote density="line" words={noneLiveWords} className="my-auto" data-testid="bulletins-none" />}
                                </Panel>
                            )}
                        </div>
                        <div className="flex min-w-0 flex-col gap-4">
                            {others.length > 0 && <AlsoLive rows={others.slice(0, ALSO_SHOWN)} now={now} levels={levels} onBulletins={onBulletins} more={Math.max(0, others.length - ALSO_SHOWN)} cut={bulletins.data?.more === true} />}
                            <AdvisoriesInForce
                                read={advisoriesRead}
                                shown={shownAdvisories}
                                now={now}
                                levels={levels}
                                onAll={onAllAdvisories}
                                reviewsDue={reviewsDue}
                                onReviewsDue={onAdvisories}
                                onOpenSubject={onOpenSubject}
                            />
                        </div>
                    </div>
                </section>

                <div className={week ? 'grid gap-4 lg:grid-cols-2' : 'grid gap-4'} data-hub-row="week">
                    {figures && onIndex && <ThisWeek read={figures} onIndex={onIndex} onPlaces={onPlaces} />}
                    <div className="flex min-w-0 flex-col" data-hub-watchlist="">
                        {board ? (
                            <>
                                {boardFailed && <IntelUnavailable what="your watchlist" onRetry={state.retry} className="mb-2" testId="watch-board-unavailable" />}
                                <WatchList first={board} onOpen={onOpenSubject} head={<HubHead id="hub-watchlist" title="Your watchlist" />} headId="hub-watchlist" />
                            </>
                        ) : (
                            <Panel as="section" padding="none" aria-labelledby="hub-watchlist" className={HUB_CARD_FILL}>
                                <HubHead id="hub-watchlist" title="Your watchlist" />
                                <div className="flex-1 border-t border-line-2">
                                    {state.status === 'loading' && <IntelSkeleton rows={4} label="Loading your watchlist" className="p-3" />}
                                    {state.status === 'error' && <IntelUnavailable what="your watchlist" onRetry={state.retry} className="px-4 py-3 md:px-5" testId="watch-board-unavailable" />}
                                </div>
                            </Panel>
                        )}
                    </div>
                </div>
            </PageBody>
        </div>
    );
}
