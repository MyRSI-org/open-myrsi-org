import React, { useCallback, useRef, useState, type ReactNode } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel, Panel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useNow } from '../../../../hooks/useNow';
import type { OpTab } from '../../../../lib/addressable';
import type { OpAbilities } from '../shell/shellModel';
import BoardHost from '../board/BoardHost';
import LedgerPayout from '../debrief/LedgerPayout';
import { announceDetailChanged } from '../debrief/debriefClient';
import { OpChannelPeople } from '../OpDiscordChannel';
import { HudCrew, HudJob } from './MemberHud';
import { Elements, Phases, ReadinessLedger } from './CommanderWall';
import { useWall } from './useWall';
import CommandBar, { type LivePanel } from './CommandBar';
import YouBar from './YouBar';
import LateJoin from './LateJoin';
import LiveStrip, { type LiveShow } from './LiveStrip';
import SeatDrawer from './SeatDrawer';
import { WallLog, WhatChanged } from './OpsLog';
import { crewOf, formationOf, liveBodyOf, seatOf } from './runModel';

export interface RunPhaseProps {
    operation: HydratedOperation;
    abilities: OpAbilities;
    timeZone?: string | null;
    /** Open another tab (the late joiner's "Read the full order", the closed log's "Open the debrief"). */
    onGoTo: (tab: OpTab) => void;
    /** Close (the shell's command control): the Command bar's on Live, never the header's. */
    close?: ReactNode;
    /** Fit Live to the screen where it can (false while a section of the page sits above it, Administer). */
    fit?: boolean;
}

/**
 * Live: the Command bar for the run staff, the strip, then the Desk or the Board, and the You bar along the foot for anyone on
 * the roster. The Desk is the default and holds no board: three columns on a wide screen (readiness and the elements, or your
 * crew and the formation; your job right now and the phases; the ops log), the join card for someone not on the operation yet.
 * The Board is one press away, with every behaviour and gate it had, and the detail is read again as it opens, so its marks are
 * current. Seat someone, Take a seat and the ledger fill the view, and Done brings the Desk back with the focus on the control
 * that opened them. The Desk stays mounted, hidden, while anything else fills the view: a line half typed, the log's filter and
 * page and what is new since you last looked all keep.
 *
 * The fit (the operator never scrolls the page on a screen that can hold Live): from lg, on a window at least 40rem tall, and
 * only while the Desk has two columns or more (Live's frame at least 51rem wide), Live fills the tab panel the shell's own
 * column sizes (its dvh chain, no pixel heights). The page does not scroll; each Desk column scrolls as one. Anywhere else it is
 * page flow, the You bar a sticky strip at the foot. Once closed it reads back: the board as it was left and the log as it ran.
 */
export default function RunPhase(props: RunPhaseProps) {
    // One operation per mount: a page opened from another (a bell or a search link, under a detail view that stays mounted)
    // starts fresh. The view, the open panel and who was nominated this visit all belong to the operation they were made on.
    return <RunPhaseOf key={props.operation.id} {...props} />;
}

// The fit, one condition everywhere it is spelt (Tailwind reads each class whole): Live's frame (the `live` container) at least
// 51rem wide, so the Desk has two columns (48rem inside the frame's padding), on an lg screen at least 40rem tall.
const FIT_ROOT = '@min-[51rem]/live:lg:[@media(min-height:40rem)]:min-h-0';
const FIT_BODY = '@min-[51rem]/live:lg:[@media(min-height:40rem)]:min-h-0 @min-[51rem]/live:lg:[@media(min-height:40rem)]:flex-1';
const FIT_SCROLL = '@min-[51rem]/live:lg:[@media(min-height:40rem)]:min-h-0 @min-[51rem]/live:lg:[@media(min-height:40rem)]:overflow-y-auto';
const FIT_GRID = '@min-[51rem]/live:lg:[@media(min-height:40rem)]:min-h-0 @min-[51rem]/live:lg:[@media(min-height:40rem)]:flex-1 @min-[51rem]/live:lg:[@media(min-height:40rem)]:grid-rows-[minmax(0,1fr)]';

function RunPhaseOf({ operation, abilities, timeZone, onGoTo, close, fit = true }: RunPhaseProps) {
    const nowMs = useNow(30_000).getTime();
    const [show, setShow] = useState<LiveShow>('desk');
    const [panel, setPanel] = useState<LivePanel | 'take-seat' | null>(null);
    // Done puts the focus back on what opened the panel (the Command bar and the You bar stay drawn).
    const openerRef = useRef<HTMLElement | null>(null);
    const openPanel = useCallback((next: LivePanel | 'take-seat' | null) => {
        if (next === null) {
            setPanel(null);
            return;
        }
        openerRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setPanel(next);
    }, []);
    const closePanel = useCallback(() => {
        setPanel(null);
        const opener = openerRef.current;
        openerRef.current = null;
        if (opener?.isConnected) opener.focus();
    }, []);
    const pickShow = useCallback((next: LiveShow) => {
        setPanel(null);
        setShow(next);
        // The board's stream carries the marks from now on; what changed while it was not drawn is the detail's to say.
        if (next === 'board') announceDetailChanged(operation.id);
    }, [operation.id]);
    const wall = useWall(operation, abilities, nowMs);
    const body = liveBodyOf(abilities);

    if (abilities.concluded) {
        return (
            <div className="@container flex min-h-full flex-col gap-4 px-4 py-5 @min-[40rem]:px-6 motion-safe:animate-rise" data-testid="run-phase">
                <Panel padding="lg" data-testid="run-closed">
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px] text-ink-2">
                        <i className="fa-solid fa-flag-checkered text-dim" aria-hidden="true" />
                        <span className="flex-1">The operation has closed. This is how it was left.</span>
                        <ActionButton variant="link" size="sm" trailing={<i className="fa-solid fa-arrow-right" />} onClick={() => onGoTo('debrief')}>Open the debrief</ActionButton>
                    </p>
                </Panel>
                <BoardHost operation={operation} abilities={abilities} place="live" />
                <WallLog operation={operation} timeZone={timeZone} canPost={false} />
            </div>
        );
    }

    const seated = !!seatOf(operation, abilities.meId);
    const ledger = panel === 'ledger' && abilities.runStaff && operation.tracksUec;
    const other = panel === 'seat' ? (
        <SeatDrawer operation={operation} title="Seat someone" onClose={closePanel} holderAction={wall.holderAction} />
    ) : panel === 'take-seat' ? (
        <SeatDrawer operation={operation} title="Take a seat" seated={seated} onClose={closePanel} />
    ) : ledger ? (
        <section aria-labelledby="live-ledger" className="rounded-[13px] border border-accent-line bg-panel px-4 py-4 @min-[40rem]:px-5 motion-safe:animate-rise" data-testid="live-ledger">
            <div className="mb-3.5 flex flex-wrap items-center gap-3">
                <MonoLabel as="h3" id="live-ledger" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Ledger &amp; payout</MonoLabel>
                <span className="flex-1" aria-hidden="true" />
                <ActionButton variant="ghost" size="sm" onClick={closePanel}>Done</ActionButton>
            </div>
            <div className="max-w-[760px]"><LedgerPayout operation={operation} /></div>
        </section>
    ) : show === 'board' ? (
        // Drawn only while shown: the board holds its own stream, never off screen.
        <BoardHost operation={operation} abilities={abilities} place="live" fill={fit} />
    ) : null;
    const filled = panel !== null && other !== null;

    return (
        // The frame is the `live` container the fit reads (an element cannot read its own width), the inner column its content.
        <div className={cx('@container/live flex flex-1 flex-col', fit && 'lg:[@media(min-height:40rem)]:min-h-0')} data-testid="run-phase-frame">
            <div
                className={cx('@container flex flex-1 flex-col gap-2.5 px-4 py-3 @min-[40rem]:px-6 motion-safe:animate-rise', abilities.onRoster && 'max-[40rem]:pb-0', fit && FIT_ROOT)}
                data-testid="run-phase"
                data-body={body}
                data-show={panel ?? show}
            >
                {abilities.runStaff && (
                    <CommandBar operation={operation} abilities={abilities} wall={wall} close={close}
                        panel={panel === 'seat' || panel === 'ledger' ? panel : null} onPanel={openPanel} />
                )}
                {/* The switch says Desk or Board; while a panel fills the view, neither. */}
                <LiveStrip operation={operation} abilities={abilities} show={panel !== null ? null : show} onShow={pickShow} />
                {/* The view: fitted, it takes what the bars leave and the page scrolls nothing; a panel scrolls inside itself. */}
                <div className={cx('flex min-w-0 flex-col', fit && FIT_BODY, filled && fit && FIT_SCROLL)} data-testid="live-view">
                    <Desk operation={operation} abilities={abilities} body={body} wall={wall} timeZone={timeZone} nowMs={nowMs} fit={fit} onGoTo={onGoTo} hidden={other !== null} />
                    {other}
                </div>
                {abilities.onRoster && <YouBar operation={operation} abilities={abilities} onTakeSeat={() => openPanel('take-seat')} />}
            </div>
        </div>
    );
}

/**
 * The Desk (direction B), in the order a viewer deals with them. The run staff: readiness and the elements; their job (on the
 * roster) and the phases; the ops log. A member: their crew and the formation (no column when they have neither); their job;
 * what changed. Off the roster: the join card. Two columns from a 51rem frame (the job and the log share the second), three
 * from 63rem; one below, in page flow. Fitted, each column scrolls as one: nothing inside it is squeezed.
 */
function Desk({ operation, abilities, body, wall, timeZone, nowMs, fit, onGoTo, hidden }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    body: ReturnType<typeof liveBodyOf>;
    wall: ReturnType<typeof useWall>;
    timeZone?: string | null;
    nowMs: number;
    fit: boolean;
    onGoTo: (tab: OpTab) => void;
    /** Something else fills the view: the Desk keeps its state, out of sight. */
    hidden: boolean;
}) {
    const seated = !!seatOf(operation, abilities.meId);
    if (body === 'join') {
        return (
            <div className={cx('flex min-w-0 flex-col gap-3', fit && FIT_SCROLL)} data-testid="live-desk" data-desk="join" hidden={hidden}>
                <LateJoin operation={operation} timeZone={timeZone} nowMs={nowMs} onReadOrder={() => onGoTo('mission')} />
                <OpChannelPeople operation={operation} />
            </div>
        );
    }
    const staff = body === 'wall';
    // A member with no crew and no formation has no first column (HudCrew draws nothing).
    const watch = staff || !!crewOf(operation, abilities.meId) || formationOf(operation).length > 0;
    const fitCol = fit && FIT_SCROLL;
    return (
        <div
            className={cx(
                'grid min-w-0 gap-3',
                watch
                    ? '@min-[51rem]/live:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] @min-[63rem]/live:grid-cols-[minmax(0,18rem)_minmax(0,1fr)_minmax(0,20rem)] @min-[83rem]/live:grid-cols-[minmax(0,22rem)_minmax(0,1fr)_minmax(0,26rem)]'
                    : '@min-[63rem]/live:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @min-[83rem]/live:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]',
                fit && FIT_GRID,
            )}
            // The Desk is the wall for the run staff and the HUD for a member: one name each for the tests and the tab map.
            data-testid={staff ? 'commander-wall' : 'member-hud'}
            data-desk={body}
            data-seated={seated ? '' : undefined}
            hidden={hidden}
        >
            {/* The first column: what the viewer watches. */}
            {watch && (
                <div className={cx('flex min-w-0 flex-col gap-3', !staff && '@max-[48rem]:order-last', fitCol)} data-desk-col="watch">
                    {staff ? (
                        <>
                            <ReadinessLedger operation={operation} wall={wall} meId={abilities.meId} />
                            <Elements operation={operation} />
                        </>
                    ) : <HudCrew operation={operation} abilities={abilities} />}
                </div>
            )}
            {/* The middle and the log: one column below a 63rem frame (scrolling together), two from 63rem. */}
            <div className={cx('min-w-0 space-y-3 @min-[63rem]/live:contents', fitCol)} data-desk-col="rest">
                <div className={cx('flex min-w-0 flex-col gap-3', fitCol)} data-desk-col="job">
                    {abilities.onRoster && <HudJob operation={operation} abilities={abilities} timeZone={timeZone} nowMs={nowMs} />}
                    {staff && abilities.onRoster && <HudCrew operation={operation} abilities={abilities} formation={false} />}
                    {staff && <Phases operation={operation} />}
                </div>
                <div className={cx('flex min-w-0 flex-col', fitCol)} data-desk-col="log">
                    {staff
                        // A run staff member on the roster keeps what is new since they last looked (the HUD's, before).
                        ? <WallLog operation={operation} timeZone={timeZone} canPost markNew={abilities.onRoster} />
                        : <WhatChanged operation={operation} timeZone={timeZone} nowMs={nowMs} canPost={abilities.onRoster || abilities.runStaff} />}
                </div>
            </div>
        </div>
    );
}
