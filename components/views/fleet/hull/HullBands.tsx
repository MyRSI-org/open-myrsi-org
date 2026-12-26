import React from 'react';
import type { FleetHullRecordView } from '../../../../types';
import { ActionButton, MonoLabel, Money, RepairCard, type RepairCardFact } from '../../../shared/ui';
import { REPAIR_STATE_WORDS } from '../../../../lib/fleet/repairs';
import { Unavailable } from '../shell/states';
import { heldWords } from '../../logistics/logisticsModel';
import { useFleetTime } from '../fleetTime';
import { hullTitle } from '../fleetModel';
import OpenLoanCard from '../loans/OpenLoanCard';
import type { LoanDialogKind } from '../loans/useLoanActs';
import { ageText, claimLeftWords, claimTimerDays, daysSince } from '../maintenance/maintenanceModel';
import { raisedWords } from '../maintenance/repairModel';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * The hull record's loan and claim bands (Fleet 1d), each exactly as `fleet_hull` sends it.
 *
 *   Loan    in full to the hull's owner, its borrower and fleet staff (the kit LoanCard: lent by, held by, out since, due
 *           back, went out, the note, "N days overdue"), with the loan's own acts where the record's `can` passes them AND the
 *           viewer holds fleet:manage_own (Record the return leads the rail, so it is not drawn twice); anyone else who may open
 *           the hull reads "On loan" and nothing more. A carried loan (a Lent out marker with nobody recorded) asks its one
 *           question, "Who has this, and when is it due?", with Name them and It's back. A borrower holds no loan flag, so the
 *           band draws them no control. Claim a destroyed hull's open insurance claim: destroyed how long ago, the timer it
 *           opened with (or settled by hand), its days left; Settle now where `can.reportOrMove` holds (settle_claim's own
 *           rule). The hull's one live repair, to anyone who may open the hull (the kit RepairCard); its state, when it was
 *           raised, the report in quotes, what is wrong, the estimate, the cost, ready by; Paid from only where the read carries
 *           the account (fleet staff and treasury viewers). Withdraw the report where `can.withdrawRepair` holds, behind the
 *           page's question; the member who holds the job reads its working card instead (HeldRepair.tsx), and fleet staff work
 *           any job on Maintenance › Repairs. What the org's places naming this hull hold, items and counts only, for a viewer
 *           who also holds qm:view with Quartermaster on (the key is absent for anyone else, and no band). No place names it: no
 *           band.
 *
 * A block the read could not fill says so with Try again; no band when there is nothing open.
 */
type Run = (action: string, payload: Record<string, unknown>, done: string) => Promise<boolean>;

export function LoanBand({ record, tends, busy, run, onDialog, onRetry }: {
    record: FleetHullRecordView; tends: boolean; busy: string | null; run: Run; onDialog: (kind: LoanDialogKind) => void; onRetry: () => void;
}) {
    const block = record.loan;
    if (!block) return null;
    if (block.status !== 'ok') {
        return (
            <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="loan-head" data-testid="hull-loan">
                <SectionHead rule title="On loan" id="loan-head" />
                <Unavailable what="its loan" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const loan = block.loan;
    if (loan === null) return null;
    if (!('id' in loan)) {
        return (
            <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="loan-head" data-testid="hull-loan" data-loan="on-loan">
                <SectionHead rule title="On loan" id="loan-head" />
                <p className="mt-2 text-[13.5px] text-ink-2">It is out on loan.</p>
            </section>
        );
    }
    const { can, hull } = record;
    const loanCan = { returnLoan: !!can.returnLoan, extendLoan: !!can.extendLoan, nudgeLoan: !!can.nudgeLoan, nameBorrower: !!can.nameBorrower };
    const carried = loan.source === 'unrecorded' && loan.borrowerId === null && loan.borrowerLabel === null;
    if (carried && tends && (loanCan.nameBorrower || loanCan.returnLoan)) {
        return (
            <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="loan-head" data-testid="hull-carried-loan">
                <SectionHead rule title="On loan" id="loan-head" />
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-dashed border-accent-line bg-panel px-4 py-3">
                    <p className="min-w-0 flex-1 basis-56 text-[14px] font-semibold text-ink">Who has this, and when is it due?</p>
                    <div className="flex shrink-0 items-center gap-2">
                        {loanCan.returnLoan && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'fleet:return_loan'} data-action="carried-back"
                                onClick={() => { void run('fleet:return_loan', { loanId: loan.id, outcome: 'as_left' }, `${hullTitle(hull)} is back.`); }}>It’s back</ActionButton>
                        )}
                        {loanCan.nameBorrower && <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => onDialog('name')} data-action="carried-name">Name them</ActionButton>}
                    </div>
                </div>
            </section>
        );
    }
    return (
        <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="loan-head" data-testid="hull-loan" data-loan="full">
            <SectionHead rule title="On loan" id="loan-head" />
            <OpenLoanCard hull={hull} loan={loan} can={loanCan} tends={tends} busy={busy} run={run} onDialog={onDialog} skip={['return']} testId="hull-loan-card" />
        </section>
    );
}

export function AboardBand({ record, onRetry }: { record: FleetHullRecordView; onRetry: () => void }) {
    const block = record.aboard;
    if (!block || (block.status === 'ok' && block.places === 0)) return null;
    return (
        <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="aboard-head" data-testid="hull-aboard">
            <SectionHead rule title="Aboard" id="aboard-head" />
            {block.status !== 'ok'
                ? <Unavailable what="what is aboard" onRetry={onRetry} className="mt-3" />
                : <p className="mt-3 text-[13.5px] leading-[1.55] text-ink-2">{block.lines.length > 0 ? heldWords(block.lines, block.more) : 'Nothing'}</p>}
        </section>
    );
}

export function RepairBand({ record, nowMs, busy, onWithdraw, onRetry }: {
    record: FleetHullRecordView; nowMs: number; busy: boolean; onWithdraw: (repairId: string) => void; onRetry: () => void;
}) {
    const time = useFleetTime();
    const block = record.repair;
    if (!block) return null;
    if (block.status !== 'ok') {
        return (
            <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="repair-head" data-testid="hull-repair">
                <SectionHead rule title="Repair" id="repair-head" />
                <Unavailable what="its repair" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const repair = block.repair;
    if (repair === null) return null;
    const open = repair.state === 'open';
    const days = daysSince(repair.raisedAt, nowMs);
    const facts: RepairCardFact[] = [];
    if (repair.fault) facts.push({ key: 'fault', label: 'What is wrong', value: repair.fault });
    if (repair.estimate !== null) facts.push({ key: 'estimate', label: 'Estimate', value: <Money amount={repair.estimate} size="inline" unit /> });
    if (repair.cost !== null) facts.push({ key: 'cost', label: 'Cost', value: <Money amount={repair.cost} size="inline" unit /> });
    if (repair.account !== undefined) {
        facts.push({ key: 'account', label: 'Paid from', value: repair.account === null ? 'Not named yet' : repair.account.name ?? 'Not loaded', tone: repair.account === null ? 'text-warn' : undefined });
    }
    if (repair.readyBy) facts.push({ key: 'readyBy', label: 'Ready by', value: time.date(`${repair.readyBy}T00:00:00Z`) });
    return (
        <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="repair-head" data-testid="hull-repair" data-repair-state={repair.state}>
            <SectionHead rule title="Repair" id="repair-head" />
            <RepairCard className="mt-3" hull={hullTitle(record.hull)} data-testid="hull-repair-card"
                mark={{ text: open ? `${REPAIR_STATE_WORDS.open} · ${raisedWords(days)}` : REPAIR_STATE_WORDS.in_hand, tone: open ? 'warn' : 'info' }}
                report={{ lead: 'Reported:', text: repair.report }} waitedDays={open ? days : null} facts={facts}
                acts={record.can.withdrawRepair ? [{ key: 'withdraw', label: 'Withdraw the report', primary: false, loading: busy, onClick: () => onWithdraw(repair.id) }] : []} />
        </section>
    );
}

export function ClaimBand({ record, nowMs, busy, onSettle, onRetry }: {
    record: FleetHullRecordView; nowMs: number; busy: boolean; onSettle: () => void; onRetry: () => void;
}) {
    const time = useFleetTime();
    const block = record.claim;
    if (!block) return null;
    if (block.status !== 'ok') {
        return (
            <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="claim-head" data-testid="hull-claim">
                <SectionHead rule title="Insurance claim" id="claim-head" />
                <Unavailable what="its claim" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const claim = block.claim;
    if (claim === null) return null;
    const timer = claimTimerDays(claim.openedAt, claim.dueAt);
    const ago = daysSince(claim.openedAt, nowMs);
    const left = claim.dueAt === null ? null : Math.max(0, Math.ceil((Date.parse(claim.dueAt) - nowMs) / 86_400_000));
    const settle = record.can.reportOrMove && !record.hull.archived;
    return (
        <section className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="claim-head" data-testid="hull-claim">
            <SectionHead rule title="Insurance claim" id="claim-head" />
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-risk/35 bg-panel px-4 py-3">
                <p className="min-w-0 flex-1 basis-64 text-[13.5px] text-ink-2">
                    <time dateTime={claim.openedAt} title={time.date(claim.openedAt)}>{ago <= 0 ? 'Destroyed today.' : `Destroyed ${ageText(ago)} ago.`}</time>
                    {' '}
                    {timer !== null ? `Claim timer set by the org at ${timer} ${timer === 1 ? 'day' : 'days'}.` : 'No claim timer: settled by hand.'}
                </p>
                {left !== null && (
                    <MonoLabel as="span" size="sm" tone={left <= 1 ? 'warn' : 'risk'} weight="bold" className="tracking-[0.1em] tabular-nums" data-claim-left="">{claimLeftWords(left)}</MonoLabel>
                )}
                {settle && <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy} onClick={onSettle} data-action="settle">Settle now</ActionButton>}
            </div>
        </section>
    );
}
