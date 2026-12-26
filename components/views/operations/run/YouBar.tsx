import React, { useRef, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel, Popover } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { announceDetailChanged } from '../debrief/debriefClient';
import { inServerWords } from '../plan/inPlaceWrite';
import type { OpAbilities } from '../shell/shellModel';
import { seatNameOf, useStandDown } from '../roster/useStandDown';
import { usePhone } from '../board/usePhone';
import OpRadioPanel from '../OpRadioPanel';
import { OpChannelPeople } from '../OpDiscordChannel';
import LiveStatusPicker from './LiveStatusPicker';
import { isLiveStatusWord, LIVE_STATUS_TEXT } from './liveStatus';
import { seatOf } from './runModel';
import { useEncounterSheet } from '../../intel/collection/useEncounterSheet';
import { opEncounterContext } from './opEncounter';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const TRIGGER = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-line bg-ground px-3 text-[12px] font-semibold text-ink-2 hover:border-line-strong hover:text-ink';

/**
 * The You bar: along the foot of Live for anyone on the roster, seated or not. Your seat (Stand down, or Take a seat without
 * one), your status, Ready, the op net (Talk, Listen, Leave), the Discord channel's people while the bot is on and a channel
 * exists, and Log contact for the host org's `intel:create` holders (never an ally's member, who files into their own org).
 * Not on the roster: no You bar (the join card leads the Desk).
 *
 * On a phone it is a compact strip over the bottom bar: Ready, your status (one tap opens the six), the net's acts, and the
 * rest under More. Your status and Ready show at the press and stand until the read after the write; a second Ready is held
 * until the first has settled.
 */
export default function YouBar({ operation, abilities, onTakeSeat }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    /** Open the seat board on Live (Take a seat). */
    onTakeSeat: () => void;
}) {
    const { readOperationNow } = useOperations();
    const { rpcAction } = useData();
    const phone = usePhone();
    const [error, setError] = useState<string | null>(null);
    const [statusOpen, setStatusOpen] = useState(false);
    const [moreOpen, setMoreOpen] = useState(false);
    const mine = (operation.participants ?? []).find((p) => p.userId === abilities.meId && !p.timeLeft) ?? null;
    const seat = seatOf(operation, abilities.meId);
    const seatName = seatNameOf(seat);
    const stand = useStandDown(operation.id, seatName);
    // The viewer's own status and Ready are the LIST row's (its roster): two acts over the one row, so the read of one, sent
    // before the other was written, never takes its paint.
    const send = inServerWords(rpcAction);
    const minePaint = usePendingAct<string | boolean>({ slice: operation.participants, send, settlesOn: 'read' });
    const keyOf = (act: 'status' | 'ready') => `${operation.id}:${act}`;
    const myStatus = minePaint.shown(keyOf('status'), mine?.liveStatus) as string | undefined;
    const ready = minePaint.shown(keyOf('ready'), !!mine?.isReady) === true;
    // A contact logged from the live op. The host org's members only.
    const encounter = useEncounterSheet();
    const logsContact = abilities.host && encounter.may;

    const setMyStatus = async (liveStatus: string) => {
        setStatusOpen(false);
        if (liveStatus === myStatus) return;
        setError(null);
        const res = await minePaint.act({
            key: keyOf('status'), paint: liveStatus, action: 'operation:update_participant_live_status', payload: { operationId: operation.id, liveStatus },
            reconcile: () => {
                announceDetailChanged(operation.id);
                return readOperationNow(operation.id);
            },
        });
        if (!res.ok) setError(res.words);
    };
    // Ready carries no target (the server flips it), so a second press is held until the first has settled: its answer and the
    // read after it. The ref holds it inside one frame, before the button is drawn disabled.
    const readyHeldRef = useRef(false);
    const [readyHeld, setReadyHeld] = useState(false);
    const toggleReady = async () => {
        if (readyHeldRef.current) return;
        readyHeldRef.current = true;
        setReadyHeld(true);
        setError(null);
        let read: Promise<void> | undefined;
        const res = await minePaint.act({
            key: keyOf('ready'), paint: !ready, action: 'operation:toggle_ready', payload: { operationId: operation.id },
            reconcile: () => {
                announceDetailChanged(operation.id);
                read = readOperationNow(operation.id);
                return read;
            },
        });
        if (!res.ok) setError(res.words);
        await read;
        readyHeldRef.current = false;
        setReadyHeld(false);
    };

    const statusWord = myStatus && isLiveStatusWord(myStatus) ? myStatus : null;
    const readyButton = (
        <button
            type="button"
            aria-pressed={ready}
            onClick={() => { void toggleReady(); }}
            disabled={readyHeld}
            data-testid="live-ready"
            className={cx(
                'inline-flex min-h-11 items-center justify-center gap-2.5 rounded-[11px] px-5 text-[12.5px] font-semibold uppercase tracking-[0.06em] motion-safe:transition-[background-color,color,transform] duration-200 motion-safe:active:scale-[0.99]',
                phone && 'flex-1',
                ready ? 'bg-ok text-ground' : 'bg-linear-to-br from-brand-2 to-brand-deep text-on-brand shadow-accent',
                FOCUS,
            )}
        >
            <i className={cx('fa-solid', ready ? 'fa-circle-check' : 'fa-check')} aria-hidden="true" />
            {ready ? 'You’re ready' : 'I’m ready'}
        </button>
    );
    // Seats the detail could not read are said, never "No seat" (and nothing to take).
    const seatLine = (
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="you-seat">
            <span className={cx('min-w-0 truncate text-[13px] font-semibold', seat ? 'text-ink' : 'text-mute')}>
                {seatName ?? (operation.seatsUnavailable ? 'Seat unknown' : 'No seat')}
            </span>
            {seat ? (
                <ActionButton size="sm" variant="ghost" loading={stand.standing} onClick={() => { setMoreOpen(false); void stand.standDown(); }} data-testid="you-stand-down">Stand down</ActionButton>
            ) : !operation.seatsUnavailable && (
                <ActionButton size="sm" variant="ghost" icon={<i className="fa-solid fa-chair" />} onClick={() => { setMoreOpen(false); onTakeSeat(); }} data-testid="you-take-seat">Take a seat</ActionButton>
            )}
        </span>
    );
    const logContact = logsContact && (
        <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-crosshairs" />} onClick={() => { setMoreOpen(false); encounter.open(opEncounterContext(operation)); }} data-testid="live-log-contact">
            Log contact
        </ActionButton>
    );
    const said = error ?? stand.refusal;

    return (
        <section
            aria-labelledby="you-bar"
            data-testid="you-bar"
            data-look={phone ? 'compact' : 'bar'}
            className={cx(
                'sticky bottom-0 z-sticky shrink-0 pb-[max(0px,var(--bar-inset-bottom))]',
                phone ? '-mx-4 border-t border-line bg-chrome shadow-[0_-8px_24px_-12px_rgb(0_0_0/calc(0.5*var(--sf-drop-scale)))]' : 'rounded-[13px] border border-accent-line bg-chrome shadow-[0_-8px_24px_-16px_rgb(0_0_0/calc(0.6*var(--sf-drop-scale)))]',
            )}
        >
            {phone ? (
                <div className="flex items-center gap-2 px-4 py-2">
                    <MonoLabel as="h2" id="you-bar" size="xs" weight="bold" tone="accent" className="sr-only">You</MonoLabel>
                    {readyButton}
                    <Popover
                        open={statusOpen}
                        onOpenChange={setStatusOpen}
                        label="Your status"
                        placement="top-start"
                        className="w-[min(320px,calc(100vw-32px))]"
                        trigger={(p) => (
                            <button {...p} type="button" data-testid="you-status-open" className={cx(TRIGGER, FOCUS)}>
                                <span className="sr-only">Your status: </span>
                                <span className={statusWord ? LIVE_STATUS_TEXT[statusWord] : 'text-mute'}>{statusWord ?? 'Status'}</span>
                                <i className="fa-solid fa-chevron-up text-[9px] text-dim" aria-hidden="true" />
                            </button>
                        )}
                    >
                        <div className="@container p-1">
                            <LiveStatusPicker variant="grid" label="Your status" value={myStatus} onChange={(s) => { if (s) void setMyStatus(s); }} />
                        </div>
                    </Popover>
                    <OpRadioPanel operation={operation} layout="compact" />
                    <Popover
                        open={moreOpen}
                        onOpenChange={setMoreOpen}
                        label="More for you"
                        placement="top-end"
                        className="w-[min(320px,calc(100vw-32px))]"
                        trigger={(p) => (
                            <button {...p} type="button" aria-label="More for you" data-testid="you-more" className={cx(TRIGGER, 'min-w-11 justify-center px-0', FOCUS)}>
                                <i className="fa-solid fa-ellipsis" aria-hidden="true" />
                            </button>
                        )}
                    >
                        <div className="flex flex-col items-start gap-3 p-2">
                            {seatLine}
                            {logContact}
                            <OpChannelPeople operation={operation} look="chip" />
                        </div>
                    </Popover>
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-2.5">
                    <MonoLabel as="h2" id="you-bar" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">You</MonoLabel>
                    {seatLine}
                    <span className="h-6 w-px bg-line-2" aria-hidden="true" />
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5" data-testid="live-mine">
                        {/* Grey on purpose: a field label beside its buttons, not a card's header. */}
                        <MonoLabel as="h3" id="live-your-status" size="xs" weight="bold" tone="faint" className="shrink-0 whitespace-nowrap tracking-[0.16em]">Your status</MonoLabel>
                        <LiveStatusPicker variant="row" label="Your status" value={myStatus} onChange={(s) => { if (s) void setMyStatus(s); }} />
                    </div>
                    <OpRadioPanel operation={operation} layout="bar" />
                    <OpChannelPeople operation={operation} look="chip" />
                    {logContact}
                    <span className="flex-1" aria-hidden="true" />
                    {readyButton}
                </div>
            )}
            {said && <p role="alert" className="border-t border-line-2 px-4 py-2 text-[12px] text-risk">{said}</p>}
            {logsContact && encounter.sheet}
        </section>
    );
}
