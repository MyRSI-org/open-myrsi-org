import React, { useEffect, useMemo, useState } from 'react';
import type { FleetHull, FleetLoanView, FleetLoansView } from '../../../../types';
import { MemberChip, PAGE_SIZES, Pager, usePagedRows, usePageSize } from '../../../shared/ui';
import { withViewTransition } from '../../../../lib/motion';
import { useFleetRead } from '../useFleetRead';
import { landLoans } from '../fleetReads';
import { useFleetAct } from '../useFleetAct';
import { useFleetTime } from '../fleetTime';
import { hullTitle } from '../fleetModel';
import { BlockSkeleton, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import { ExtendDialog, NameBorrowerDialog, ReturnDialog } from '../loans/LoanDialogs';
import { loanOrder, loansMeta } from '../loans/loanModel';
import OpenLoanCard from '../loans/OpenLoanCard';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * Maintenance › Loans: the open loans as LoanCards, overdue first, then due soonest (a carried loan with no due date
 * last), and below them the loans returned in the last 30 days, paged. The module header says "3 out · 1 overdue" from the
 * read's exact counts. Each act (Record the return, Nudge, Extend the loan; a carried loan's Name them and It's back) is
 * drawn only where the row's `can` allows it AND the viewer holds fleet:manage_own, the key every loan act is mapped to
 * (the both-permissions rule): hidden, never greyed. A loan on a hull this viewer may not open is counted, never named. A
 * read that failed says so, never 0 or "nothing out"; empty only on a success.
 */
type Dialog = { kind: 'return' | 'extend' | 'name'; row: { hull: FleetHull; loan: FleetLoanView } };
type ReturnedRow = Extract<FleetLoansView['returned'], { status: 'ok' }>['rows'][number];

const OUTCOME_WORD: Readonly<Record<string, string>> = { as_left: 'As it left', needs_work: 'Needs work', did_not: 'Did not come back', retired: 'Retired' };

export default function LoansTab({ shell }: { shell: FleetShellApi }) {
    const read = useFleetRead('fleet_loans', landLoans);
    const { act, busy } = useFleetAct();
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const view = read.state.status === 'ok' ? read.state.data : null;

    const setMeta = shell.setMeta;
    const meta = loansMeta(view);
    useEffect(() => { setMeta?.(meta); }, [setMeta, meta]);
    useEffect(() => () => setMeta?.(null), [setMeta]);

    const run = async (action: string, payload: Record<string, unknown>, done: string): Promise<boolean> => {
        const res = await act(action, action, payload, done);
        read.reload();
        return res !== null;
    };

    if (read.state.status === 'loading') return <BlockSkeleton rows={5} label="Loading the loans" />;
    if (!view) return <Unavailable what="the loans" onRetry={read.reload} />;

    const tends = shell.has('fleet:manage_own');
    return (
        <div className="flex flex-col gap-8" data-testid="fleet-loans">
            <OpenLoans view={view} tends={tends} busy={busy} run={run} onDialog={setDialog} onOpen={(id) => shell.open(null, id)} onRetry={read.reload} />
            <ReturnedLoans view={view} onOpen={(id) => shell.open(null, id)} onRetry={read.reload} />
            {dialog?.kind === 'return' && <ReturnDialog loan={dialog.row.loan} hull={dialog.row.hull} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
            {dialog?.kind === 'extend' && <ExtendDialog loan={dialog.row.loan} hull={dialog.row.hull} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
            {dialog?.kind === 'name' && <NameBorrowerDialog loan={dialog.row.loan} hull={dialog.row.hull} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
        </div>
    );
}

function OpenLoans({ view, tends, busy, run, onDialog, onOpen, onRetry }: {
    view: FleetLoansView; tends: boolean; busy: string | null;
    run: (action: string, payload: Record<string, unknown>, done: string) => Promise<boolean>;
    onDialog: (d: Dialog) => void; onOpen: (hullId: number) => void; onRetry: () => void;
}) {
    const [size, setSize] = usePageSize('fleet.loans');
    const rows = useMemo(() => (view.open.status === 'ok' ? loanOrder(view.open.rows) : []), [view.open]);
    const paged = usePagedRows(rows, size, 'open');
    const headRef = React.useRef<HTMLUListElement>(null);
    if (view.open.status !== 'ok') {
        return (
            <section aria-labelledby="loans-open-head">
                <SectionHead rule title="On loan" id="loans-open-head" />
                <Unavailable what="the loans out" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const withheld = view.open.withheld;
    return (
        <section aria-labelledby="loans-open-head" data-testid="loans-open">
            <SectionHead rule title="On loan" id="loans-open-head" />
            {rows.length === 0 && withheld === 0 ? <p className="mt-3 text-[13px] text-mute" data-testid="loans-none">Nothing is out on loan.</p> : (
                <ul ref={headRef} tabIndex={-1} className="mt-3 flex flex-col gap-3 outline-hidden" aria-label={paged.pages > 1 ? `Loans out, page ${paged.page} of ${paged.pages}` : 'Loans out'}>
                    {paged.rows.map((r) => (
                        <li key={r.loan.id} className="sf-enter">
                            <OpenLoanCard testId={`loan-${r.loan.id}`} hull={r.hull} loan={r.loan} can={r.can} tends={tends} busy={busy} run={run}
                                onDialog={(kind) => onDialog({ kind, row: r })} onOpen={() => onOpen(r.hull.id)} />
                        </li>
                    ))}
                </ul>
            )}
            {withheld > 0 && (
                <p className="mt-3 text-[12.5px] text-mute" data-testid="loans-withheld">
                    {withheld === 1 ? '1 more loan is on a hull you can’t open.' : `${withheld} more loans are on hulls you can’t open.`}
                </p>
            )}
            {paged.total > PAGE_SIZES[0] && (
                <Pager page={paged.page} pages={paged.pages} total={paged.total} noun="loans" nounOne="loan" onPage={(n) => withViewTransition(() => paged.setPage(n))}
                    size={size} onSize={setSize} focusRef={headRef} label="Loan pages" className="mt-3" />
            )}
        </section>
    );
}

function ReturnedLoans({ view, onOpen, onRetry }: { view: FleetLoansView; onOpen: (hullId: number) => void; onRetry: () => void }) {
    const time = useFleetTime();
    const [size, setSize] = usePageSize('fleet.loans.returned');
    const rows: readonly ReturnedRow[] = view.returned.status === 'ok' ? view.returned.rows : [];
    const paged = usePagedRows(rows, size, 'returned');
    const headRef = React.useRef<HTMLUListElement>(null);
    if (view.returned.status !== 'ok') {
        return (
            <section aria-labelledby="loans-back-head">
                <SectionHead rule title="Returned in the last 30 days" id="loans-back-head" />
                <Unavailable what="the loans returned" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const withheld = view.returned.withheld;
    return (
        <section aria-labelledby="loans-back-head" data-testid="loans-returned">
            <SectionHead rule title="Returned in the last 30 days" id="loans-back-head" />
            {rows.length === 0 && withheld === 0 ? <p className="mt-3 text-[13px] text-mute">None came back in the last 30 days.</p> : (
                <ul ref={headRef} tabIndex={-1} className="mt-2 flex flex-col outline-hidden" aria-label="Loans returned">
                    {paged.rows.map((r) => (
                        <li key={r.loan.id} className="sf-enter flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line-2 py-2.5 last:border-b-0" data-testid={`returned-${r.loan.id}`}>
                            <button type="button" onClick={() => onOpen(r.hull.id)} className="text-[13.5px] font-semibold text-ink hover:underline underline-offset-2 rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">{hullTitle(r.hull)}</button>
                            {r.loan.borrowerId !== null && <span className="text-[12.5px] text-mute">held by <MemberChip userId={r.loan.borrowerId} density="inline" /></span>}
                            <span className="ml-auto flex items-baseline gap-3 text-[12.5px]">
                                <span className={r.loan.outcome === 'as_left' ? 'text-ok' : r.loan.outcome === 'needs_work' ? 'text-warn' : r.loan.outcome === 'did_not' ? 'text-risk' : 'text-mute'}>{OUTCOME_WORD[r.loan.outcome] ?? 'Returned'}</span>
                                <time dateTime={r.loan.returnedAt} className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{time.date(r.loan.returnedAt)}</time>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {withheld > 0 && (
                <p className="mt-3 text-[12.5px] text-mute">{withheld === 1 ? '1 more came back to a hull you can’t open.' : `${withheld} more came back to hulls you can’t open.`}</p>
            )}
            {paged.total > PAGE_SIZES[0] && (
                <Pager page={paged.page} pages={paged.pages} total={paged.total} noun="loans" nounOne="loan" onPage={(n) => withViewTransition(() => paged.setPage(n))}
                    size={size} onSize={setSize} focusRef={headRef} label="Returned loan pages" className="mt-3" />
            )}
        </section>
    );
}

