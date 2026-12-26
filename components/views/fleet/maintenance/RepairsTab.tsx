import React, { useMemo, useState } from 'react';
import type { FleetMaintenanceView, FleetRepairJobRow, FleetRepairListRow, FleetRepairsView } from '../../../../types';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { moduleOn } from '../../../../lib/modules';
import { FigureCard, MonoLabel, Money, PAGE_SIZES, Pager, RepairCard, usePagedRows, usePageSize, type RepairCardAct, type RepairCardFact } from '../../../shared/ui';
import { withViewTransition } from '../../../../lib/motion';
import { useFleetRead, type FleetRead } from '../useFleetRead';
import { landMaintenance, landRepairs } from '../fleetReads';
import { useFleetTime } from '../fleetTime';
import { hullTitle } from '../fleetModel';
import { BlockSkeleton, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import { conditionCells } from './maintenanceModel';
import { useMaintenanceFact } from './useMaintenanceFact';
import InHandCard, { AccountFact, type InHandCtx } from './InHandCard';
import { AssignDialog, CloseDialog, PartsDialog, type RepairDialogKind, type RepairRun } from './RepairDialogs';
import { useRepairWrites } from './useRepairWrites';
import SectionHead from '../../../shared/ui/surface/SectionHead';
import {
    NOBODY_HAS_IT, chargeWords, closedOrder, closedWords, raisedWords, repairModelLine, repairOrder, reportLead, withdrawQuestion,
} from './repairModel';

/**
 * Maintenance › Repairs, from `fleet_repairs` and the `fleet_maintenance` block Hulls' repair view keeps.
 *
 *   Condition     the four condition cards, each an exact count (unread: Unavailable in words, never 0).
 *   Open repairs  one band, as 1k draws it: the open jobs oldest first, each a RepairCard: "Raised N days ago" with the
 *                 ageing stain, the report in quotes after the operation it followed only where the read names it, Take
 *                 the job, Assign someone, Withdraw; then the jobs in hand, oldest first: "<name> has it": What is wrong,
 *                 Parts, Estimate, Cost, Paid from, Ready by, each saved on change through the page's ordered writes on
 *                 the latest version it holds (STALE answered in the server's words and the latest shown); Close the
 *                 repair (the charge's sentence), Assign someone, Withdraw (InHandCard.tsx, the ship's page's too).
 *   Closed        the last 30 days, newest first: the cost, the account and the charge's state in words; Send it again
 *                 only where the row's `can.sendCharge` says so.
 *
 * Every control is drawn only where the row's `can` (the server's word, lib/fleet/claim.ts) allows it: hidden, never
 * greyed. A fleet:manage holder without fleet:manage_own gets no take, work or withdraw flag, so sees only Assign and the
 * account. A field nobody here may act on is said as text where the job records it, else left out. Parts only where the
 * viewer holds warehouse:request and Warehouse is on (the server refuses it otherwise). A repair on a hull the viewer may
 * not open is counted, never named. Each write re-reads both reads.
 */
type Row = FleetRepairListRow;
type Block = FleetRepairsView['open'];
type Dialog = { kind: RepairDialogKind; row: FleetRepairJobRow };

export default function RepairsTab({ shell }: { shell: FleetShellApi }) {
    const read = useFleetRead('fleet_repairs', landRepairs);
    const maint = useFleetRead('fleet_maintenance', landMaintenance);
    const maintView = maint.state.status === 'ok' ? maint.state.data : null;
    useMaintenanceFact(shell, maintView);
    const { confirm } = useNotification();
    const { orgMeta } = useData();
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const asksParts = shell.has('warehouse:request') && moduleOn(orgMeta?.features, 'warehouse');
    const warehouseOn = moduleOn(orgMeta?.features, 'warehouse');

    const { busy, run, write } = useRepairWrites(() => { read.reload(); maint.reload(); });
    // A dialog draws the job as last read (a field saved meanwhile changes the cost the close's sentence says).
    const liveRow = (row: FleetRepairJobRow): FleetRepairJobRow => {
        if (read.state.status !== 'ok') return row;
        const { open, inHand, closed } = read.state.data;
        for (const b of [inHand, open, closed]) {
            const hit = b.status === 'ok' ? b.rows.find((r) => r.id === row.id) : undefined;
            if (hit) return hit;
        }
        return row;
    };
    const withdraw = async (row: FleetRepairJobRow) => {
        const yes = await confirm(withdrawQuestion(row.hull));
        if (yes) await run(`withdraw-${row.id}`, 'fleet:withdraw_repair', { repairId: row.id }, 'Repair withdrawn.');
    };
    const ctx: CardCtx = {
        shell, busy, run, write, warehouseOn, asksParts, own: shell.has('fleet:manage_own'),
        accounts: read.state.status === 'ok' ? read.state.data.accounts : undefined,
        financesOn: read.state.status === 'ok' ? read.state.data.financesOn : null,
        onDialog: (kind, row) => setDialog({ kind, row }),
        onWithdraw: (row) => { void withdraw(row); },
    };

    return (
        <div className="flex flex-col gap-8" data-testid="fleet-repairs">
            <ConditionCards maint={maint} view={maintView} />
            {read.state.status === 'loading' ? <BlockSkeleton rows={4} label="Loading the repairs" />
                : read.state.status !== 'ok' ? <Unavailable what="the repairs" onRetry={read.reload} />
                    : (
                        <>
                            <Band band="open" block={read.state.data.open} inHand={read.state.data.inHand} ctx={ctx} onRetry={read.reload} />
                            <Band band="closed" block={read.state.data.closed} ctx={ctx} onRetry={read.reload} />
                        </>
                    )}
            {dialog?.kind === 'assign' && <AssignDialog row={dialog.row} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
            {dialog?.kind === 'parts' && <PartsDialog row={dialog.row} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
            {dialog?.kind === 'close' && (
                <CloseDialog row={liveRow(dialog.row)} accounts={ctx.accounts} financesOn={ctx.financesOn} busy={busy !== null} onClose={() => setDialog(null)} write={write}
                    onClosed={(res) => closedWords(res?.charge ?? null, hullTitle(dialog.row.hull))} />
            )}
        </div>
    );
}

// ── The four condition cards ─────────────────────────────────────────────────────────────────────────────────

function ConditionCards({ maint, view }: { maint: FleetRead<FleetMaintenanceView>; view: FleetMaintenanceView | null }) {
    if (maint.state.status === 'loading') return <BlockSkeleton rows={1} label="Loading the condition counts" />;
    if (!view || view.conditions.status !== 'ok') return <Unavailable what="the condition counts" onRetry={maint.reload} />;
    return (
        <section aria-label="Condition" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="repairs-conditions">
            {conditionCells(view.conditions).map((c) => (
                <FigureCard key={c.key} label={c.label} count={c.value} dot={c.tone} focal={c.focal} data-condition={c.key} />
            ))}
        </section>
    );
}

// ── The two bands ────────────────────────────────────────────────────────────────────────────────────────────

interface CardCtx extends InHandCtx {
    run: RepairRun;
    /** The read's Finances switch (null: not read). */
    financesOn: boolean | null;
}

type Kind = 'open' | 'in_hand' | 'closed';

/** Each block's words: unread, and a repair on a hull the viewer may not open (counted, never named). */
const PART: Readonly<Record<Kind, { unread: string; one: string; many: (n: number) => string }>> = {
    open: { unread: 'the open repairs', one: '1 more repair is open on a hull you can’t open.', many: (n) => `${n} more repairs are open on hulls you can’t open.` },
    in_hand: { unread: 'the repairs in hand', one: '1 more repair is in hand on a hull you can’t open.', many: (n) => `${n} more repairs are in hand on hulls you can’t open.` },
    closed: { unread: 'the closed repairs', one: '1 more was closed on a hull you can’t open.', many: (n) => `${n} more were closed on hulls you can’t open.` },
};

const BAND: Readonly<Record<'open' | 'closed', { title: string; none: string; pageKey: string; noun: string }>> = {
    open: { title: 'Open repairs', none: 'No repair is open.', pageKey: 'fleet.repairs.open', noun: 'repairs' },
    closed: { title: 'Closed in the last 30 days', none: 'None closed in the last 30 days.', pageKey: 'fleet.repairs.closed', noun: 'repairs' },
};

/**
 * One band. Open repairs carries both live blocks as 1k draws them, in one list: the open jobs oldest first, then the jobs
 * in hand oldest first. A block that could not be read is Unavailable in words beside the other's cards; "none" only when
 * every block read and holds nothing, not even a withheld one.
 */
function Band({ band, block, inHand, ctx, onRetry }: { band: 'open' | 'closed'; block: Block; inHand?: Block; ctx: CardCtx; onRetry: () => void }) {
    const words = BAND[band];
    const [size, setSize] = usePageSize(words.pageKey);
    const parts = useMemo(() => (band === 'open' && inHand
        ? [{ kind: 'open' as Kind, block }, { kind: 'in_hand' as Kind, block: inHand }]
        : [{ kind: band as Kind, block }]), [band, block, inHand]);
    const rows = useMemo(() => parts.flatMap(({ kind, block: b }) => (b.status !== 'ok' ? []
        : (kind === 'closed' ? closedOrder(b.rows) : repairOrder(b.rows)).map((row) => ({ kind, row })))), [parts]);
    const paged = usePagedRows(rows, size, band);
    const headRef = React.useRef<HTMLUListElement>(null);
    const id = `repairs-${band}-head`;
    const right = band === 'open' ? <MonoLabel as="span" size="xs" tone="faint" className="tracking-[0.14em]">Oldest first</MonoLabel> : undefined;
    const allRead = parts.every((p) => p.block.status === 'ok');
    const withheldOf = (b: Block) => (b.status === 'ok' ? b.withheld : 0);
    const none = allRead && rows.length === 0 && parts.every((p) => withheldOf(p.block) === 0);
    return (
        <section aria-labelledby={id} data-testid={`repairs-${band}`}>
            <SectionHead rule title={words.title} id={id} right={right} />
            {parts.map(({ kind, block: b }) => (b.status !== 'ok' ? <Unavailable key={kind} what={PART[kind].unread} onRetry={onRetry} className="mt-3" /> : null))}
            {none ? <p className="mt-3 text-[13px] text-mute" data-testid={`repairs-${band}-none`}>{words.none}</p> : rows.length > 0 && (
                <ul ref={headRef} tabIndex={-1} className="mt-3 flex flex-col gap-3 outline-hidden" aria-label={words.title}>
                    {paged.rows.map(({ kind, row }) => (
                        <li key={row.id} className="sf-enter" data-repair-state={kind}>
                            {kind === 'open' ? <OpenCard row={row} ctx={ctx} /> : kind === 'in_hand' ? <InHandCard row={row} ctx={ctx} /> : <ClosedCard row={row} ctx={ctx} />}
                        </li>
                    ))}
                </ul>
            )}
            {parts.map(({ kind, block: b }) => {
                const n = withheldOf(b);
                return n > 0 ? <p key={kind} className="mt-3 text-[12.5px] text-mute" data-testid={`repairs-${kind}-withheld`}>{n === 1 ? PART[kind].one : PART[kind].many(n)}</p> : null;
            })}
            {paged.total > PAGE_SIZES[0] && (
                <Pager page={paged.page} pages={paged.pages} total={paged.total} noun={words.noun} nounOne="repair" onPage={(n) => withViewTransition(() => paged.setPage(n))}
                    size={size} onSize={setSize} focusRef={headRef} label={`${words.title} pages`} className="mt-3" />
            )}
        </section>
    );
}

// ── The cards ────────────────────────────────────────────────────────────────────────────────────────────────

const busyOn = (ctx: CardCtx, key: string) => ctx.busy === key;

function OpenCard({ row, ctx }: { row: Row; ctx: CardCtx }) {
    const acts: RepairCardAct[] = [];
    if (ctx.own && row.can.take) {
        acts.push({ key: 'take', label: 'Take the job', primary: true, loading: busyOn(ctx, `take-${row.id}`),
            onClick: () => { void ctx.run(`take-${row.id}`, 'fleet:take_repair', { repairId: row.id }, 'The job is yours.'); } });
    }
    if (row.can.assign) acts.push({ key: 'assign', label: 'Assign someone', onClick: () => ctx.onDialog('assign', row) });
    if (ctx.own && row.can.withdraw) acts.push({ key: 'withdraw', label: 'Withdraw', loading: busyOn(ctx, `withdraw-${row.id}`), onClick: () => ctx.onWithdraw(row) });
    return (
        <RepairCard data-testid={`repair-${row.id}`} hull={hullTitle(row.hull)} model={repairModelLine(row.hull)} onOpen={() => ctx.shell.open(null, row.hull.id)}
            mark={{ text: raisedWords(row.daysWaited), tone: 'warn' }} waitedDays={row.daysWaited ?? 0}
            report={{ lead: reportLead(row.operation), text: row.report, tail: NOBODY_HAS_IT }} acts={acts} />
    );
}

function ClosedCard({ row, ctx }: { row: Row; ctx: CardCtx }) {
    const time = useFleetTime();
    const charge = row.charge ? chargeWords(row.charge) : null;
    const facts: RepairCardFact[] = [];
    if (row.closedAt) facts.push({ key: 'closed', label: 'Closed', value: <time dateTime={row.closedAt}>{time.date(row.closedAt)}</time> });
    if (row.cost !== null) facts.push({ key: 'cost', label: 'Cost', value: <Money amount={row.cost} size="inline" unit /> });
    if (row.can.setAccount || row.account) facts.push({ key: 'account', label: 'Paid from', value: <AccountFact row={row} ctx={ctx} /> });
    const acts: RepairCardAct[] = [];
    if (row.can.sendCharge) {
        acts.push({ key: 'send', label: 'Send it again', primary: true, loading: busyOn(ctx, `send-${row.id}`),
            onClick: () => { void ctx.run(`send-${row.id}`, 'fleet:send_repair_charge', { repairId: row.id }, 'The charge is waiting for Finance.'); } });
    }
    return (
        <RepairCard data-testid={`repair-${row.id}`} hull={hullTitle(row.hull)} model={repairModelLine(row.hull)} onOpen={() => ctx.shell.open(null, row.hull.id)}
            mark={charge ? { text: charge.text, tone: charge.tone === 'mute' ? 'neutral' : charge.tone } : { text: 'Closed', tone: 'neutral' }} facts={facts} acts={acts} />
    );
}
