import React, { useEffect, useRef } from 'react';
import type { HydratedServiceRequest, User } from '../../../../types';
import { MonoLabel } from '../../../shared/ui';
import { useNotification } from '../../../../contexts/NotificationContext';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { toChipData } from '../../../../lib/memberChip';
import { useCrewPaint } from './useCrewPaint';

interface CrewInPlaceProps {
    request: HydratedServiceRequest;
    /** The crew line's words for a crew of this shape: the record's own, so the line reads the same with or without this. */
    lineOf: (lead: User | undefined, count: number) => string | null;
    /** `request:manage_responders` or the lead's bypass: the server's rule for a removal. */
    canRemove: boolean;
    /** `request:set_lead`. */
    canSetLead: boolean;
    /** The viewer, when they are on this active request's crew: their own row carries Leave the crew. */
    leaver?: number | null;
    /** After the server took the viewer's leave (they may no longer read the request). */
    onLeft?: () => void;
}

// outline-hidden zeroes --tw-outline-style, so the ring restores it with outline-solid (the kit's own recipe).
const ROW_ACT = 'shrink-0 rounded-[5px] px-1.5 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-dim transition-colors hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

/**
 * The request record's crew, edited in place. Each person on the crew is a row with their chip, the lead marked in words,
 * and the acts the viewer may make on it: Make lead (`request:set_lead`) and Remove (the crew permission or the lead's
 * bypass, the server's rule); the viewer's own row carries Leave the crew instead of Remove (`request:leave_crew`, any
 * responder's, asked first). Each act paints at once through `useCrewPaint` and the line above moves with it; a refusal
 * takes the paint back and says the server's words here. Adding someone is the picker (Responders), the one part that stays
 * a dialog. Where a crew was tasked, its people sit under its callsign, then the rest; from `responderElements` alone, which
 * only a board viewer is sent.
 */
export default function CrewInPlace({ request, lineOf, canRemove, canSetLead, leaver = null, onLeft }: CrewInPlaceProps) {
    const { confirm } = useNotification();
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const { crew, leadId, change, refusal } = useCrewPaint(request);
    // The lead the server named may be off the crew (set_lead does not require it): the row's own lead stands in.
    const lead = crew.find((m) => m.id === leadId) ?? (leadId !== null && leadId === request.leadResponderId ? request.leadResponder : undefined);
    const line = lineOf(lead, crew.length);
    const callsignOf = new Map<number, string>();
    for (const r of request.responderElements ?? []) {
        if (typeof r.callsign === 'string' && r.callsign !== '') callsignOf.set(r.userId, r.callsign);
    }
    const groups = new Map<string, User[]>();
    const rest: User[] = [];
    for (const m of crew) {
        const callsign = callsignOf.get(m.id);
        if (callsign === undefined) { rest.push(m); continue; }
        groups.set(callsign, [...(groups.get(callsign) ?? []), m]);
    }

    const leave = async (memberId: number) => {
        const confirmed = await confirm({
            title: 'Leave the crew?',
            message: crew.length > 1
                ? `You come off this request and the rest of the crew stay on it.${memberId === leadId ? ' It has no lead until somebody is named.' : ''}`
                // A lead need not be on the crew.
                : leadId !== null && leadId !== memberId
                    ? 'You come off this request and its lead stays on it.'
                    : 'You are the only one on this request. It stays open with nobody on it.',
            confirmText: 'Leave the crew',
            cancelText: 'Stay on it',
            variant: 'danger',
        });
        if (!confirmed) return;
        const res = await change({ kind: 'leave', memberId });
        if (res.ok && mountedRef.current) onLeft?.();
    };

    const row = (m: User) => {
        const isLead = m.id === leadId;
        return (
            <li key={m.id} className="flex min-w-0 items-center gap-1.5" data-testid="crew-row">
                <MemberChip userId={m.id} person={toChipData(m)} density="inline" mark={isLead ? 'Lead' : undefined} className="min-w-0 flex-1" />
                {canSetLead && !isLead && (
                    <button type="button" className={ROW_ACT} aria-label={`Make ${m.name} lead`} onClick={() => { void change({ kind: 'lead', memberId: m.id }); }}>
                        Make lead
                    </button>
                )}
                {m.id === leaver ? (
                    <button type="button" className={`${ROW_ACT} hover:text-risk`} onClick={() => { void leave(m.id); }}>
                        Leave the crew
                    </button>
                ) : canRemove && (
                    <button type="button" className={`${ROW_ACT} hover:text-risk`} aria-label={`Remove ${m.name} from the crew`} onClick={() => { void change({ kind: 'remove', memberId: m.id }); }}>
                        <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                    </button>
                )}
            </li>
        );
    };

    return (
        <>
            {line && (
                <p className="mt-[9px] font-mono text-[12px] uppercase leading-none text-dim" data-testid="crew-line">{line}</p>
            )}
            {crew.length > 0 && (
                <div className="mt-3 flex flex-col gap-3" data-testid="crew-in-place">
                    {groups.size > 0 && (
                        <div className="flex flex-col gap-3" data-testid="responders-by-callsign">
                            {[...groups].map(([callsign, members]) => (
                                <section key={callsign} aria-label={callsign} data-callsign-group={callsign}>
                                    <MonoLabel as="h4" size="xs" tone="accent" data-capture="classified">{`${callsign} · ${members.length} crew`}</MonoLabel>
                                    <ul className="mt-1.5 flex flex-col gap-1">{members.map(row)}</ul>
                                </section>
                            ))}
                        </div>
                    )}
                    {rest.length > 0 && (
                        <ul className={groups.size > 0 ? 'flex flex-col gap-1 border-t border-line-2 pt-2.5' : 'flex flex-col gap-1'} aria-label="Crew">{rest.map(row)}</ul>
                    )}
                </div>
            )}
            {refusal && <p role="alert" className="mt-2 text-[12px] text-risk" data-testid="crew-refusal">{refusal}</p>}
        </>
    );
}
