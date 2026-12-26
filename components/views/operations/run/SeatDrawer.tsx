import React, { useEffect, useRef } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton } from '../../../shared/ui';
import SeatBoard, { type SeatBoardProps } from '../seats/SeatBoard';

/**
 * The seat board as a panel of Live: "Take a seat" for a member on the roster without one, "Seat someone" on the wall for a
 * late arrival. The same seat board as the A tab (it decides what the viewer may do on each seat). It opens in place,
 * scrolled to with its heading focused; Done closes it, and a member's closes itself once they hold a seat.
 */
export default function SeatDrawer({ operation, title, seated, onClose, holderAction }: {
    operation: HydratedOperation;
    title: string;
    /** The viewer holds a seat now: a member's panel has done its job. Absent for the wall's. */
    seated?: boolean;
    onClose: () => void;
    /** The wall's: what command may do on a seat's holder beside seating them. */
    holderAction?: SeatBoardProps['holderAction'];
}) {
    const wasRef = useRef(seated);
    const headRef = useRef<HTMLHeadingElement>(null);
    useEffect(() => {
        if (seated && wasRef.current === false) onClose();
        wasRef.current = seated;
    }, [seated, onClose]);
    useEffect(() => {
        const head = headRef.current;
        head?.focus({ preventScroll: true });
        head?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    }, []);
    return (
        <section aria-labelledby="seat-panel-title" data-testid="seat-drawer"
            className="scroll-mt-28 rounded-[13px] border border-accent-line bg-panel px-4 py-4 @min-[40rem]:px-5 motion-safe:animate-rise">
            <div className="mb-3.5 flex flex-wrap items-center gap-3">
                <h3 id="seat-panel-title" ref={headRef} tabIndex={-1} className="scroll-mt-28 text-[15px] font-semibold text-accent outline-hidden">{title}</h3>
                <span className="flex-1" aria-hidden="true" />
                <ActionButton variant="ghost" size="sm" onClick={onClose}>Done</ActionButton>
            </div>
            <SeatBoard operation={operation} mode="live" holderAction={holderAction} />
        </section>
    );
}
