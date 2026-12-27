import type { FleetHull, FleetHullCan, FleetLoanView } from '../../../../types';
import type { HullCondition } from '../../../../lib/fleet/condition';
import type { LoanCardAct, LoanWentOutTone } from '../../../shared/ui';
import { hullTitle } from '../fleetModel';
import { usePersonName } from './loanModel';

/**
 * An open loan's own acts for one viewer, as Maintenance › Loans' cards, the hull record's loan band and My hangar's Out
 * on loan draw them: Record the return, Nudge <name>, Extend the loan; a carried loan's Name them and It's back. Each
 * only where the read's `can` allows it AND the viewer holds fleet:manage_own (`tends`), the key every loan act is mapped
 * to: hidden, never greyed.
 */
export type LoanDialogKind = 'return' | 'extend' | 'name';
export type LoanTendCan = Pick<FleetHullCan, 'returnLoan' | 'extendLoan' | 'nudgeLoan' | 'nameBorrower'>;
export type LoanRun = (action: string, payload: Record<string, unknown>, done: string) => Promise<boolean>;

export const WENT_TONE: Readonly<Record<HullCondition, LoanWentOutTone>> = { flyable: 'ok', needs_work: 'warn', in_repair: 'warn', destroyed: 'risk' };

export const modelOf = (h: FleetHull): string | null => (h.ship ? `${h.ship.manufacturer} ${h.ship.name}` : null);

export function useLoanActs({ hull, loan, can, tends, busy, run, onDialog }: {
    hull: FleetHull; loan: FleetLoanView; can: LoanTendCan; tends: boolean; busy: string | null; run: LoanRun; onDialog: (kind: LoanDialogKind) => void;
}): LoanCardAct[] {
    const borrowerName = usePersonName(loan.borrowerId);
    const name = hullTitle(hull);
    const carried = loan.source === 'unrecorded';
    const acts: LoanCardAct[] = [];
    if (!tends) return acts;
    if (carried) {
        if (can.nameBorrower) acts.push({ key: 'name', label: 'Add borrower', primary: true, onClick: () => onDialog('name') });
        if (can.returnLoan) {
            acts.push({ key: 'back', label: 'Mark returned', loading: busy === 'fleet:return_loan', onClick: () => { void run('fleet:return_loan', { loanId: loan.id, outcome: 'as_left' }, `${name} returned.`); } });
        }
        return acts;
    }
    if (can.returnLoan) acts.push({ key: 'return', label: 'Record return', primary: true, onClick: () => onDialog('return') });
    if (can.nudgeLoan) {
        acts.push({
            key: 'nudge', label: borrowerName ? `Remind ${borrowerName}` : 'Remind borrower', loading: busy === 'fleet:nudge_loan',
            onClick: () => { void run('fleet:nudge_loan', { loanId: loan.id }, borrowerName ? `${borrowerName} reminded.` : 'Reminder sent.'); },
        });
    }
    if (can.extendLoan) acts.push({ key: 'extend', label: 'Extend loan', onClick: () => onDialog('extend') });
    return acts;
}
