import React, { useState } from 'react';
import { OperationStatus, type HydratedOperation } from '../../../types';
import { ActionButton, MonoLabel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useRadio } from '../../../contexts/RadioContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { opNetOf } from './useOpNetDrop';

export interface OpRadioPanelProps {
    operation: Pick<HydratedOperation, 'id' | 'status' | 'commsPlan'>;
    /**
     * 'card' (a column), 'bar': one wrapping line, the net's name over its state and the buttons beside them (Live's
     * You bar), or 'compact': the state and the three acts as icons (the You bar on a phone, a strip over the bottom bar).
     */
    layout?: 'card' | 'bar' | 'compact';
    className?: string;
}

/**
 * The operation's in-app net, through the dock's room set. Three things only: Talk on it (the op net
 * becomes the hot one), Listen (it joins the set, lowered under the hot net), Leave (that one net goes).
 * It never shuts the dock and never touches another net the member is on: the old op radio switched the
 * dock off to stop two transmitters, and the room set has one push-to-talk by design. While the
 * operation is not live there is no op net to be on; when it leaves Active the shell drops the net from
 * the set (`useOpNetDrop`; the minter refuses an op room outside Active anyway).
 *
 * The op net exists when the comms plan carries an in-app line (`op_radio`, one room per op:
 * `op-radio-<id>`); without one this renders nothing.
 */
export default function OpRadioPanel({ operation, layout = 'card', className }: OpRadioPanelProps) {
    const { nets, talkRoom, talkOn, listenTo, stopListening, error } = useRadio();
    const { radioConfig } = useConfig();
    const live = operation.status === OperationStatus.Active;
    const net = opNetOf(operation);
    const room = net?.room ?? null;
    const mine = room ? nets.find((n) => n.room === room) ?? null : null;
    const hot = !!room && talkRoom === room;
    const [asked, setAsked] = useState<'talk' | 'listen' | null>(null);

    if (!live || !net || !room) return null;
    const unconfigured = radioConfig?.configured === false;

    const ask = async (how: 'talk' | 'listen') => {
        setAsked(how);
        const target = { room, name: net.name };
        await (how === 'talk' ? talkOn(target) : listenTo(target));
    };
    // The dock says why a join failed; it is shown here only after this panel asked and the net is not in.
    const refused = asked !== null && !mine && error ? error : null;
    const state = mine ? (mine.joining ? 'Joining…' : hot ? 'Talking on it' : 'Listening') : 'Not on it';
    const stateTone = hot ? 'text-ok' : mine ? 'text-accent' : 'text-faint';
    const buttons = (
        <>
            {!hot && (
                <ActionButton size="sm" variant={mine ? 'ghost' : 'primary'} icon={<i className="fa-solid fa-microphone" />} onClick={() => { void ask('talk'); }}>
                    Talk on it
                </ActionButton>
            )}
            {!mine && (
                <ActionButton size="sm" variant="ghost" icon={<i className="fa-solid fa-headphones" />} onClick={() => { void ask('listen'); }}>
                    Listen
                </ActionButton>
            )}
            {mine && (
                <ActionButton size="sm" variant="ghost" icon={<i className="fa-solid fa-right-from-bracket" />} onClick={() => { setAsked(null); stopListening(room); }}>
                    Leave
                </ActionButton>
            )}
        </>
    );

    if (layout === 'compact') {
        // Each act keeps its words as its name; the net and its state are said once, for a screen reader, beside them.
        return (
            <section aria-label="Operation net" data-testid="op-radio" data-op-home="op-radio" data-layout="compact"
                className={cx('flex min-w-0 flex-wrap items-center gap-1.5', className)}>
                <i className={cx('fa-solid fa-tower-broadcast text-[13px]', hot ? 'text-ok' : mine ? 'text-accent' : 'text-dim')} aria-hidden="true" />
                <span role="status" aria-live="polite" className="sr-only" data-testid="op-radio-state">{net.name}: {state}</span>
                {unconfigured ? <span className="text-[11.5px] text-dim">No voice</span> : (
                    <>
                        {!hot && <ActionButton size="sm" variant={mine ? 'ghost' : 'primary'} aria-label="Talk on it" icon={<i className="fa-solid fa-microphone" />} onClick={() => { void ask('talk'); }} />}
                        {!mine && <ActionButton size="sm" variant="ghost" aria-label="Listen" icon={<i className="fa-solid fa-headphones" />} onClick={() => { void ask('listen'); }} />}
                        {mine && <ActionButton size="sm" variant="ghost" aria-label="Leave" icon={<i className="fa-solid fa-right-from-bracket" />} onClick={() => { setAsked(null); stopListening(room); }} />}
                    </>
                )}
                {refused && <p role="alert" className="basis-full text-[12px] text-risk">{refused}</p>}
            </section>
        );
    }

    if (layout === 'bar') {
        return (
            <section
                aria-label="Operation net"
                data-testid="op-radio"
                data-op-home="op-radio"
                data-layout="bar"
                className={cx('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[11px] border px-3 py-2 motion-safe:transition-colors duration-200', hot ? 'border-ok/40 bg-ok/6' : 'border-line bg-ground', className)}
            >
                <span className="flex min-w-0 items-center gap-2.5">
                    <i className={cx('fa-solid fa-tower-broadcast text-[13px]', hot ? 'text-ok' : 'text-dim')} aria-hidden="true" />
                    <span className="flex min-w-0 flex-col gap-1">
                        <span className="min-w-0 truncate font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-ink">{net.name}</span>
                        <span role="status" aria-live="polite" className={cx('font-mono text-[9.5px] uppercase tracking-[0.12em]', stateTone)} data-testid="op-radio-state">
                            <span className="text-faint">Op net · </span>{state}
                        </span>
                    </span>
                </span>
                {unconfigured
                    ? <span className="text-[11.5px] text-dim">Voice isn&apos;t set up for this org.</span>
                    : <span className="flex flex-wrap items-center gap-2">{buttons}</span>}
                {refused && <p role="alert" className="basis-full text-[12px] text-risk">{refused}</p>}
            </section>
        );
    }

    return (
        <section
            aria-label="Operation net"
            data-testid="op-radio"
            data-op-home="op-radio"
            className={cx('rounded-[13px] border bg-panel px-[17px] py-4', hot ? 'border-ok/30' : 'border-line', className)}
        >
            <div className="flex items-center gap-2.5 min-w-0">
                <i className={cx('fa-solid fa-tower-broadcast text-[12px]', hot ? 'text-ok' : 'text-dim')} aria-hidden="true" />
                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.16em] shrink-0">Op net</MonoLabel>
                <span className="min-w-0 truncate font-mono text-[11px] font-semibold uppercase text-ink">{net.name}</span>
                <span className="flex-1" aria-hidden="true" />
                <span role="status" aria-live="polite" className={cx('shrink-0 font-mono text-[10px] uppercase tracking-[0.12em]', stateTone)} data-testid="op-radio-state">
                    {state}
                </span>
            </div>
            {unconfigured ? (
                <p className="mt-2.5 text-[12px] text-dim">Voice isn&apos;t set up for this org.</p>
            ) : (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    {buttons}
                    {hot && <span className="text-[11.5px] text-dim">Your push-to-talk speaks here.</span>}
                </div>
            )}
            {refused && <p role="alert" className="mt-2 text-[12px] text-risk">{refused}</p>}
        </section>
    );
}
