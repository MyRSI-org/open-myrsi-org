import { useState } from 'react';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { announceDetailChanged } from '../debrief/debriefClient';
import type { SeatRef } from '../run/runModel';

/** "Vanduul-Bait · Seat 1 · Pilot": the element first when the seat is one of its places. */
export function seatNameOf(seat: SeatRef | null): string | null {
    return seat ? (seat.element !== seat.seat ? `${seat.element.label} · ${seat.seatWords}` : seat.seatWords) : null;
}

/**
 * Stand down: off your seat, still on the operation (asked first). The intent bar's, and Live's You bar's (direction B).
 */
export function useStandDown(operationId: string, seatName: string | null) {
    const { releaseSeat } = useOperations();
    const { confirm } = useNotification();
    const [standing, setStanding] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const standDown = async () => {
        if (!seatName) return;
        const ok = await confirm({ title: 'Stand down?', message: `You leave ${seatName} and stay on the operation.`, confirmText: 'Stand down', variant: 'warning' });
        if (!ok) return;
        setStanding(true);
        setRefusal(null);
        try {
            // The seat's own write reads the row again (OperationsContext); the detail is read again here.
            await releaseSeat(operationId);
            announceDetailChanged(operationId);
        } catch (e) {
            setRefusal(opRefusalOf(e).message);
        } finally {
            setStanding(false);
        }
    };
    return { standDown, standing, refusal, setRefusal };
}
