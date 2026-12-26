import React, { useState } from 'react';
import type { FleetBookingView, FleetHull } from '../../../../types';
import { ActionButton, MemberChip, Modal, StatusChip } from '../../../shared/ui';
import { OperationPick } from '../hull/HullDialogs';
import { hullTitle, opLabel } from '../fleetModel';
import { useFleetTime } from '../fleetTime';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * The bookings calendar's two dialogs; asking for a hull on a free day, and one booking's detail. Each control is
 * offered only to a viewer the server would let through (the page decides from the permissions and the booking's own
 * facts; hidden, never greyed), and every refusal comes back in the server's words (useFleetAct).
 */

const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });

/**
 * A free day on a hull's row. A pledged or loan-out member's hull is REQUESTED; an org-owned hull, or the officer's
 * own, is booked outright; a Visible hull cannot be asked for an operation, so its owner is asked to pledge it
 * instead.
 */
export function CellDialog({ hull, day, busy, onClose, onRequest, onAskPledge }: {
    hull: FleetHull;
    day: Date;
    busy: boolean;
    onClose: () => void;
    onRequest: (operationId: string) => Promise<boolean>;
    onAskPledge: () => Promise<boolean>;
}) {
    const discardQuestion = useDiscardQuestion();
    const [op, setOp] = useState('');
    const name = hullTitle(hull);
    const direct = hull.orgOwned || hull.mine;
    const end = new Date(day); end.setDate(end.getDate() + 1);
    if (!direct && hull.claimLevel === 'visible') {
        return (
            <Modal open onClose={onClose} title={`${name} is Visible`} size="confirm" consequence="Its owner gets a notification."
                onSubmit={() => { void onAskPledge().then((ok) => ok && onClose()); }}
                footer={<><ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton><ActionButton type="submit" variant="primary" loading={busy} data-testid="cell-ask">Ask to pledge</ActionButton></>}>
                {null}
            </Modal>
        );
    }
    return (
        <Modal open onClose={onClose} title={`${direct ? 'Book' : 'Request'} ${name}`} size="standard" eyebrow={dayName.format(day)}
            consequence={direct ? undefined : 'Its owner answers it.'} dirty={op !== ''} confirmDiscard={discardQuestion}
            onSubmit={() => { if (op) void onRequest(op).then((ok) => ok && onClose()); }}
            footer={<><ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton><ActionButton type="submit" variant="primary" loading={busy} data-testid="cell-request">{direct ? 'Book it' : 'Send the request'}</ActionButton></>}>
            <OperationPick value={op} onChange={setOp} day={{ startMs: day.getTime(), endMs: end.getTime(), name: dayName.format(day) }} />
        </Modal>
    );
}

export interface BookingCan {
    /** Withdraw a request or cancel a held booking (fleet:manage_own at the door; its maker or fleet staff). */
    end: boolean;
    /** Answer a request on the viewer's own hull. */
    answer: boolean;
}

/** One booking, opened from its block: what holds the hull, when, who asked, and what this viewer may do with it. */
export function BookingDialog({ booking, hull, can, busy, onClose, onOpenOp, onEnd, onAnswer }: {
    booking: FleetBookingView;
    hull: FleetHull | null;
    can: BookingCan;
    busy: string | null;
    onClose: () => void;
    onOpenOp: (id: string) => void;
    onEnd: () => Promise<boolean>;
    onAnswer: (approve: boolean) => Promise<boolean>;
}) {
    const time = useFleetTime();
    const reserved = booking.holderKind === 'owner_reserved';
    const request = booking.state === 'requested';
    const op = booking.operation && booking.operation.visible ? booking.operation : null;
    const word = reserved ? 'Owner reserved' : request ? 'Requested' : 'Booked';
    const answer = request && booking.mineToAnswer && can.answer;
    const close = (p: Promise<boolean>) => { void p.then((ok) => ok && onClose()); };
    return (
        <Modal open onClose={onClose} title={hull ? hullTitle(hull) : 'A hull'} eyebrow={reserved ? 'Reserved by its owner' : opLabel(booking)} size="standard"
            footer={(
                <>
                    {can.end && !answer && (
                        <ActionButton type="button" variant="ghost" loading={busy === `end-${booking.id}`} onClick={() => close(onEnd())} data-testid="booking-end">
                            {request ? 'Withdraw the request' : reserved ? 'Cancel the reservation' : 'Cancel the booking'}
                        </ActionButton>
                    )}
                    {answer && (
                        <>
                            <ActionButton type="button" variant="ghost" loading={busy === `answer-${booking.id}`} onClick={() => close(onAnswer(false))}>Decline</ActionButton>
                            <ActionButton type="button" variant="primary" loading={busy === `answer-${booking.id}`} onClick={() => close(onAnswer(true))}>Approve</ActionButton>
                        </>
                    )}
                    {op && <ActionButton type="button" variant={answer ? 'ghost' : 'primary'} onClick={() => { onClose(); onOpenOp(op.id); }}>Open op</ActionButton>}
                    {!op && !answer && !can.end && <ActionButton type="button" variant="ghost" onClick={onClose}>Close</ActionButton>}
                </>
            )}>
            <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[13.5px]" data-testid="booking-detail">
                <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint pt-0.5">State</dt>
                <dd><StatusChip word={word} size="sm" /></dd>
                <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint pt-0.5">When</dt>
                <dd className="text-ink">{time.span(booking.startsAt, booking.endsAt)}</dd>
                {request && booking.requestedUntil && (
                    <>
                        <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint pt-0.5">Answer by</dt>
                        <dd className="text-warn">{time.short(booking.requestedUntil)}</dd>
                    </>
                )}
                {booking.createdBy !== null && (
                    <>
                        <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint pt-0.5">{request ? 'Asked by' : 'Booked by'}</dt>
                        <dd><MemberChip userId={booking.createdBy} density="inline" /></dd>
                    </>
                )}
            </dl>
        </Modal>
    );
}
