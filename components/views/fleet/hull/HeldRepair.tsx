import React, { useEffect, useRef, useState } from 'react';
import type { FleetHullRecordView } from '../../../../types';
import { useData } from '../../../../contexts/DataContext';
import { moduleOn } from '../../../../lib/modules';
import SectionHead from '../../../shared/ui/surface/SectionHead';
import type { FleetShellApi } from '../shell/FleetShell';
import { hullTitle } from '../fleetModel';
import InHandCard from '../maintenance/InHandCard';
import { AssignDialog, CloseDialog, PartsDialog, type RepairDialogKind } from '../maintenance/RepairDialogs';
import { closedWords } from '../maintenance/repairModel';
import { useRepairWrites } from '../maintenance/useRepairWrites';
import { RepairBand } from './HullBands';

/**
 * The hull record's repair: to the member who holds the job (the read's `repairJob`, the server's word), Maintenance ›
 * Repairs' own in-hand card with its acts, so they work it where their notice opens; to anyone else, the band. A link that
 * opens the record lands on the holder's card. A refusal is the server's words on the card (in the dialog while one is
 * open), and stays when the job was given to someone else or ended meanwhile. Every write reads the record again.
 * Parts are asked only with warehouse:view too: the picker is the Warehouse's own stock read.
 */
export default function HeldRepair({ record, shell, nowMs, busy, onWithdraw, onReload }: {
    record: FleetHullRecordView; shell: FleetShellApi; nowMs: number; busy: boolean; onWithdraw: (repairId: string) => void; onReload: () => void;
}) {
    const { orgMeta } = useData();
    const [dialog, setDialog] = useState<RepairDialogKind | null>(null);
    const { busy: writing, run, write, refusal, clearRefusal } = useRepairWrites(onReload, true);
    const job = record.repairJob ?? null;
    const sectionRef = useRef<HTMLElement>(null);
    // Opened by a link (never from a Fleet page): the holder lands on their job, once.
    const landingRef = useRef(job !== null && !shell.from);
    useEffect(() => {
        if (landingRef.current) sectionRef.current?.scrollIntoView?.({ block: 'start' });
        landingRef.current = false;
    }, []);
    // The job left their hands with a dialog open: the dialog goes, what it was told stays.
    if (job === null && dialog !== null) setDialog(null);
    const said = refusal !== null && dialog === null ? (
        <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk" data-testid="repair-refusal">
            <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
            <span className="min-w-0 wrap-break-word">{refusal}</span>
        </p>
    ) : null;
    if (job === null) {
        return (
            <>
                <RepairBand record={record} nowMs={nowMs} busy={busy} onRetry={onReload} onWithdraw={onWithdraw} />
                {said && <div className="px-4 md:px-6 py-3 border-b border-line-2">{said}</div>}
            </>
        );
    }
    const row = { ...job.row, hull: record.hull };
    const warehouseOn = moduleOn(orgMeta?.features, 'warehouse');
    const open = (kind: RepairDialogKind | null) => { clearRefusal(); setDialog(kind); };
    const dialogProps = { row, busy: writing !== null, onClose: () => open(null), refusal };
    return (
        <section ref={sectionRef} className="px-4 md:px-6 py-5 border-b border-line-2" aria-labelledby="repair-head" data-testid="hull-repair" data-repair-state={row.state}>
            <SectionHead rule title="Repair" id="repair-head" />
            <InHandCard key={row.id} row={row} onRecord foot={said} ctx={{
                shell, busy: busy ? `withdraw-${row.id}` : writing, write, warehouseOn,
                asksParts: warehouseOn && shell.has('warehouse:request') && shell.has('warehouse:view'), own: shell.has('fleet:manage_own'),
                accounts: job.accounts, onDialog: (kind) => open(kind), onWithdraw: () => onWithdraw(row.id),
            }} />
            {dialog === 'assign' && <AssignDialog {...dialogProps} run={run} />}
            {dialog === 'parts' && <PartsDialog {...dialogProps} run={run} />}
            {dialog === 'close' && (
                <CloseDialog {...dialogProps} accounts={job.accounts} financesOn={job.financesOn} write={write}
                    onClosed={(res) => closedWords(res?.charge ?? null, hullTitle(record.hull))} />
            )}
        </section>
    );
}
