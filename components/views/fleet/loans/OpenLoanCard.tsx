import React from 'react';
import type { FleetHull, FleetLoanView } from '../../../../types';
import { LoanCard, MemberChip, OrgActorMark } from '../../../shared/ui';
import { guestLabelText } from '../../../../lib/guestLabel';
import { nameMark } from '../../../../lib/capture/marks';
import { useFleetTime } from '../fleetTime';
import { conditionWord, hullTitle } from '../fleetModel';
import { WENT_TONE, modelOf, useLoanActs, type LoanDialogKind, type LoanRun, type LoanTendCan } from './useLoanActs';

/**
 * A loan to an allied org is held by the org (the org-as-actor mark) until its officers name who flies it; then by that
 * person's guest label alone (callsign or RSI handle, and the org's code), never a name.
 */
export function PartnerHeldBy({ loan }: { loan: FleetLoanView }) {
    if (loan.guest) return <span data-held="guest" className="font-mono text-[12px] text-ink" {...nameMark()}>{guestLabelText(loan.guest)}</span>;
    if (loan.borrowerLabel) return <span data-held="org"><OrgActorMark name={loan.borrowerLabel} /></span>;
    return null;
}

/**
 * One open loan as the kit LoanCard, with the loan's own acts: Maintenance › Loans' cards and the hull record's loan
 * band draw it the same way. Each act (Record the return, Nudge, Extend the loan; a carried loan's Name them and It's
 * back) only where the read's `can` allows it AND the viewer holds fleet:manage_own (`tends`), the key every loan act
 * is mapped to: hidden, never greyed. `skip` leaves out an act the screen draws elsewhere (the record's rail leads
 * with Record the return).
 */
export default function OpenLoanCard({ hull, loan, can, tends, busy, run, onDialog, onOpen, skip = [], testId }: {
    hull: FleetHull; loan: FleetLoanView; can: LoanTendCan; tends: boolean; busy: string | null; run: LoanRun;
    onDialog: (kind: LoanDialogKind) => void; onOpen?: () => void; skip?: readonly string[]; testId?: string;
}) {
    const time = useFleetTime();
    const acts = useLoanActs({ hull, loan, can, tends, busy, run, onDialog });
    const overdue = loan.state === 'overdue' ? Math.max(0, loan.daysOverdue) : null;
    return (
        <LoanCard
            data-testid={testId}
            hull={hullTitle(hull)}
            model={modelOf(hull)}
            onOpen={onOpen}
            lentBy={loan.lentById !== null ? <MemberChip userId={loan.lentById} density="inline" /> : null}
            heldBy={loan.borrowerId !== null ? <MemberChip userId={loan.borrowerId} density="inline" /> : (loan.guest || loan.borrowerLabel) ? <PartnerHeldBy loan={loan} /> : null}
            outSince={loan.issuedAt ? time.date(loan.issuedAt) : null}
            dueBack={loan.dueAt ? time.date(loan.dueAt) : null}
            wentOut={loan.conditionOut ? { word: conditionWord(loan.conditionOut), tone: WENT_TONE[loan.conditionOut] } : null}
            note={loan.note ? { text: loan.note, fromOwner: !hull.orgOwned && loan.lentById !== null && loan.lentById === hull.ownerId } : null}
            overdueDays={overdue}
            acts={acts.filter((a) => !skip.includes(a.key))}
        />
    );
}
