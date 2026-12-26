import React, { useEffect, useRef, useState } from 'react';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNow } from '../../../../hooks/useNow';
import { moduleOn } from '../../../../lib/modules';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Banner from '../../../shared/ui/surface/Banner';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import Panel from '../../../shared/ui/surface/Panel';
import WhatHappened from './WhatHappened';
import DebriefPicks from './DebriefPicks';
import DebriefActions from './DebriefActions';
import WhoFlew from './WhoFlew';
import Contributions from './Contributions';
import LedgerPayout from './LedgerPayout';
import AwardsPanel, { NominatedRail } from './AwardsPanel';
import { AWARDS_PANEL_ID } from './awardsModel';
import { takeAwardsLanding } from './debriefClient';
import { useOperationAwards } from './useOperationAwards';
import WhoDidYouMeet from './WhoDidYouMeet';
import OnTheNet from './OnTheNet';
import { OpChannelRemoveOffer } from '../OpDiscordChannel';
import { DEBRIEF_COPY, abilitiesOf, auecWords, debriefHeadline, lockStateOf, seatLogStateOf } from './debriefModel';
import { withViewTransition } from '../../../../lib/motion';
import { cx } from '../../../shared/ui/surface/cx';

export interface DebriefPhaseProps {
    /**
     * The operation as the shell holds it: the list row merged with its DETAIL read
     * (`operation:get_details` → `debrief`, `aarEntries`, `log`). A Concluded operation whose detail
     * has not landed yet draws the skeleton ("Reading the debrief") where the facts go, never zeros.
     */
    operation: HydratedOperation;
    /** The shell's dimmed preview of a phase that is not open: every write is left out. */
    readOnly?: boolean;
}

type DebriefView = 'debrief' | 'ledger';

/**
 * The DEBRIEF phase. The report writes most of itself: what happened from the log and the seat log,
 * the facts in plain digits, who flew; the humans answer what to keep doing and what to fix by
 * picking from what the op noticed, and land actions on named people. The crew's money sits one step
 * away ("Ledger & payout"), the drawing's second screen, reached and left with a view transition.
 *
 * Reads nothing on its own: everything comes from `operation`. Writes go through OperationsContext,
 * then ask the shell to re-read the detail (`app:realtime:operation-detail-refresh`, the realtime
 * relay's own event). What is drawn follows the server's verdicts — `viewer.staff`, the lock, settled
 * — and the viewer's permissions: a control the viewer may not use is left out, never greyed.
 */
export default function DebriefPhase(props: DebriefPhaseProps) {
    // One operation per mount: a debrief opened from another (a bell or a search link, under a detail view that stays mounted)
    // starts fresh, its screen, its selection and its awards read all its own.
    return <DebriefPhaseOf key={props.operation.id} {...props} />;
}

function DebriefPhaseOf({ operation, readOnly = false }: DebriefPhaseProps) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const fmt = useFormatDate();
    const now = useNow(30_000).getTime();
    const [view, setView] = useState<DebriefView>(() => (takeAwardsLanding(operation.id) ? 'ledger' : 'debrief'));
    // The host's concluded operation, for a holder of the award permission. Hidden for anyone else (a commander without it
    // nominates on the wall; an ally's officer has no award to give here); the read is asked only for them.
    const hostViewer = !!currentUser?.organizationId && currentUser.organizationId === operation.organizationId;
    const mayAward = !readOnly && hostViewer && operation.status === OperationStatus.Concluded && operation.withheld !== 'code' && hasPermission('admin:award:commendation');
    const awards = useOperationAwards(operation.id, mayAward);
    // "Issue awards & pay" and REVIEW NOMINATIONS land on the panel's heading, wherever the width has put it.
    const landingRef = useRef(view === 'ledger');
    useEffect(() => {
        if (view !== 'ledger' || !landingRef.current) return;
        landingRef.current = false;
        const heading = document.getElementById(AWARDS_PANEL_ID);
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView?.({ block: 'start' });
    }, [view]);
    // Who flew is a glance in the rail; "All N" opens the whole list in the wide column, and folding it back returns
    // the focus to "All N".
    const [whoFlew, setWhoFlew] = useState<'glance' | 'all' | 'back'>('glance');

    if (operation.withheld === 'code') return null;

    const lock = lockStateOf(operation, now);
    const abilities = abilitiesOf(operation, {
        id: currentUser?.id ?? null,
        organizationId: currentUser?.organizationId ?? null,
        financeManage: hasPermission('finance:manage'),
        financesOn: moduleOn(orgMeta?.features, 'finances'),
    }, lock, readOnly);
    const seatLog = seatLogStateOf(operation);
    const go = (next: DebriefView) => withViewTransition(() => setView(next));

    if (view === 'ledger' && (operation.tracksUec || mayAward)) {
        const net = (operation.totalUec || 0) - (operation.totalCosts || 0);
        const roster = operation.participants.length;
        const pending = awards.status === 'ok' && awards.data.open ? awards.data.nominations.length : 0;
        return (
            <div className="@container flex min-h-full flex-1 flex-col [view-transition-name:op-debrief]" data-testid="debrief-phase" data-view="ledger">
                <header className="flex flex-wrap items-center gap-x-[13px] gap-y-3 border-b border-line-2 bg-chrome px-4 py-[17px] @min-[40rem]:px-[22px]">
                    <span className="grid size-8 flex-none place-items-center rounded-[9px] border border-accent-line bg-accent-soft" aria-hidden="true">
                        <i className="fa-solid fa-coins text-[13px] text-accent" />
                    </span>
                    <div className="min-w-0 flex-1">
                        <h2 className="truncate text-[15px] font-bold leading-tight text-ink">
                            {abilities.concluded ? `Close out ${operation.name}` : `${operation.name} · ledger`}
                        </h2>
                        <MonoLabel as="p" size="xs" tone="faint" className="mt-[7px] tracking-[0.06em]" data-testid="ledger-subline">
                            {roster === 1 ? '1 participant' : `${roster} participants`}
                            {operation.tracksUec && <>{' · '}{net < 0 ? `a loss of ${auecWords(-net)} aUEC` : `${auecWords(net)} aUEC to split`}</>}
                            {pending > 0 && <>{' · '}{pending === 1 ? '1 nomination pending' : `${pending} nominations pending`}</>}
                        </MonoLabel>
                    </div>
                    {/* Pass 1l's quiet link at the header's end ("Skip for now"): here it goes back, nothing is skipped. */}
                    <button
                        type="button"
                        onClick={() => go('debrief')}
                        className="-my-2 rounded-md px-1 py-2 text-[11px] font-semibold text-dim hover:text-ink-2 motion-safe:transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                    >
                        Back to the debrief
                    </button>
                </header>
                <div className="px-4 py-[22px] @min-[40rem]:px-6">
                    {/* Canon 9h: pay the crew, then decorate them, on one screen; the two sides stack where they would not both fit. */}
                    <div className={mayAward && operation.tracksUec ? 'grid items-start gap-x-6 gap-y-8 @min-[68rem]:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]' : mayAward ? 'max-w-[720px]' : 'max-w-[680px]'}>
                        {operation.tracksUec && (
                            <div className="min-w-0 @container">
                                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="mb-4 tracking-[0.18em]">Ledger &amp; payout</MonoLabel>
                                <LedgerPayout operation={operation} readOnly={readOnly} />
                            </div>
                        )}
                        {mayAward && <AwardsPanel operation={operation} read={awards} />}
                    </div>
                </div>
            </div>
        );
    }

    const headline = abilities.concluded
        ? debriefHeadline({ closedAt: operation.activeEndTime, debrief: operation.debrief, seatLog, lock, now, formatDate: (iso) => fmt.date(iso) })
        : [];

    // The top line: the headline, the no-money mark and the step to the ledger. On a closed debrief it and the locked bar
    // open the main column, so the rail starts level with it under the page's tabs (drawn across both columns they left the
    // rail short of the header). Its own container: the line wraps by the width it has, not the page's.
    const topLine = (headline.length > 0 || operation.tracksUec) && (
        <div className="@container/debrief-top" data-testid="debrief-top">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                {/* In a narrow column the line takes the full width and what follows it wraps under (never a crushed column). */}
                <p className="min-w-0 flex-1 basis-full font-mono text-[11px] uppercase leading-[1.5] tracking-[0.04em] text-dim @min-[40rem]/debrief-top:basis-0" data-testid="debrief-headline">
                    {headline.join(' · ')}
                </p>
                {/* No money on it: the debrief says so first, the same mark whether it tracked aUEC or not (in ok once
                    final; "yet" while a take can still be recorded), and the ledger step goes quiet. */}
                {(abilities.nothingToPay || abilities.nothingYet) && (
                    <span className="inline-flex items-center gap-2 rounded-[7px] border border-line px-[11px] py-[7px] font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-mute animate-rise" data-testid="debrief-nothing-to-pay">
                        <i className={cx('fa-solid text-[11px]', abilities.nothingToPay ? 'fa-circle-check text-ok' : 'fa-hourglass-half text-dim')} aria-hidden="true" />
                        {!operation.tracksUec ? DEBRIEF_COPY.noUecTracked : abilities.nothingToPay ? DEBRIEF_COPY.nothingToPayMark : DEBRIEF_COPY.nothingYetMark}
                    </span>
                )}
                {operation.tracksUec && (
                    <ActionButton
                        size="sm"
                        variant={abilities.nothingToPay || abilities.nothingYet ? 'ghost' : 'primary'}
                        icon={<i className="fa-solid fa-coins" />}
                        onClick={() => go('ledger')}
                        data-testid="open-ledger"
                    >
                        Ledger &amp; payout
                    </ActionButton>
                )}
            </div>
        </div>
    );

    return (
        <div className="@container flex min-h-full flex-1 flex-col [view-transition-name:op-debrief]" data-testid="debrief-phase" data-view="debrief">
            {!abilities.concluded ? (
                <>
                    {topLine && <div className="px-4 pt-[18px] @min-[40rem]:px-6">{topLine}</div>}
                    <div className="px-4 py-[22px] @min-[40rem]:px-6">
                        <Panel padding="lg" data-testid="debrief-not-open">
                            <p className="flex items-center gap-3 text-[14px] text-ink-2">
                                <i className="fa-solid fa-flag-checkered text-dim" aria-hidden="true" />
                                {DEBRIEF_COPY.notOpen}
                            </p>
                        </Panel>
                    </div>
                </>
            ) : (
                <div className="grid flex-1 grid-cols-1 grid-rows-[auto_1fr] @min-[56rem]:grid-cols-[minmax(0,1fr)_330px] @min-[56rem]:grid-rows-1" data-testid="debrief-columns">
                    <div className="flex min-w-0 flex-col gap-4 px-4 py-[22px] @min-[40rem]:px-6" data-testid="debrief-main">
                        {topLine}
                        {abilities.locked && (
                            <Banner tone="info" title={DEBRIEF_COPY.locked(lock.locksAt ? fmt.date(lock.locksAt) : null)} data-testid="debrief-locked" icon={<i className="fa-solid fa-lock" />}>
                                Open actions can still be marked done.
                            </Banner>
                        )}
                        {whoFlew === 'all' && (
                            <WhoFlew operation={operation} abilities={abilities} onClose={() => withViewTransition(() => setWhoFlew('back'))} />
                        )}
                        <WhatHappened operation={operation} abilities={abilities} />
                        {/* The comms record is copied at conclude, so a running operation draws none yet. */}
                        <OnTheNet operation={operation} concluded={abilities.concluded} />
                        {!readOnly && abilities.concluded && <OpChannelRemoveOffer operation={operation} />}
                        <WhoDidYouMeet operation={operation} readOnly={readOnly} />
                        <DebriefPicks operation={operation} category="sustain" abilities={abilities} readOnly={readOnly} />
                        <DebriefPicks operation={operation} category="improve" abilities={abilities} readOnly={readOnly} />
                        <DebriefActions operation={operation} abilities={abilities} readOnly={readOnly} />
                    </div>
                    {/* The rail (330 px, as drawn) beside the content from 56rem; under it below that, its cards
                        side by side from 40rem so each keeps the drawn rail card's width; one column on a phone. */}
                    <aside
                        aria-label="Who flew and contributions"
                        className="flex min-w-0 flex-col gap-[14px] border-t border-line-2 bg-chrome px-4 py-[22px] @min-[40rem]:grid @min-[40rem]:grid-cols-2 @min-[40rem]:items-start @min-[40rem]:px-6 @min-[56rem]:flex @min-[56rem]:items-stretch @min-[56rem]:border-l @min-[56rem]:border-t-0 @min-[56rem]:px-[18px]"
                    >
                        {whoFlew !== 'all' && (
                            <WhoFlew operation={operation} abilities={abilities} onAll={() => withViewTransition(() => setWhoFlew('all'))} returning={whoFlew === 'back'} />
                        )}
                        <NominatedRail operation={operation} read={awards} onIssue={() => { landingRef.current = true; go('ledger'); }} />
                        <Contributions operation={operation} abilities={abilities} readOnly={readOnly} />
                        {!abilities.locked && lock.locksAt && (
                            <p className="mt-auto rounded-[12px] border border-line bg-ground px-[15px] py-[14px] text-[11px] leading-[1.55] text-dim text-pretty @min-[40rem]:col-span-2" data-testid="debrief-lock-note">
                                Locks {fmt.date(lock.locksAt)}. After that nothing here can be edited; open actions can still be marked done.
                            </p>
                        )}
                    </aside>
                </div>
            )}
        </div>
    );
}

export { LedgerPayout };
