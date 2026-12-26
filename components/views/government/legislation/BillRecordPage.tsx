import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { useNow } from '../../../../hooks/useNow';
import { ActionButton, Banner, PageBar, type PageCrumb } from '../../../shared/ui';
import type { GovBillRecord } from '../../../../lib/governmentReads';
import type { GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import { useGovRecord } from '../shell/useGovRecord';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { billVerbs, landBillRecord } from './billModel';
import BillEditor from './BillEditor';
import { liveOfficesOf } from '../shell/govList';
import LegislationDetailView from '../LegislationDetailView';
import BillStatusChip from './BillStatusChip';

/**
 * A bill's record page, read from the strict `gov_bill` (never the bundle, which cannot tell a failed read from a gone record):
 * the crumbs-only PageBar with the ONE status chip as its fact ("Voting · stalled 16 days"), then the record. The server's ONE
 * 404 (missing, another org's, or another member's Draft) leaves for the list with a notice; any other failure is said in
 * place; a re-read that fails after a write keeps the record and says it may be out of date.
 */
export interface BillRecordPageProps {
    billId: number;
    crumbs: readonly PageCrumb[];
    icon: string;
    bodyClassName: string;
    onGone: () => void;
    /** Opens another bill's record (its parent, a bill that amends it, the act that repealed it). */
    onOpenBill: (id: number) => void;
    /** The address names Edit (`form=edit`); the author's Draft opens in its own page. */
    editing?: boolean;
    /** Opens (true) or leaves (false) the edit page. */
    onEdit?: (open: boolean) => void;
    /** The read says this viewer may not edit it: the form comes off the address (given once the bundle has answered). */
    onEditRefused?: () => void;
    /** The author discarded the draft; the page leaves (for the list). */
    onClosed?: () => void;
}

/** A bill re-reads on its own relay and on one that names an act in its chain (a veto puts its parent back). */
const relayed = (d: GovernmentUpdateDetail, r: GovBillRecord | null, id: number): boolean => {
    if (d.kind !== 'bill') return false;
    if (d.id === undefined || d.id === id) return true;
    if (!r) return false;
    const linked = [r.parent?.id, r.bill.repealedBy?.id, ...(r.children?.state === 'ok' ? r.children.data.map((c) => c.id) : [])];
    return linked.includes(d.id as number);
};

export default function BillRecordPage({ billId, crumbs, icon, bodyClassName, onGone, onOpenBill, editing = false, onEdit, onEditRefused, onClosed }: BillRecordPageProps) {
    const { state, reloading, stale, reload } = useGovRecord<GovBillRecord>('gov_bill', String(billId), landBillRecord, (d, r) => relayed(d, r, billId));
    const nowMs = useNow(60_000).getTime();
    useEffect(() => { if (state.status === 'gone') onGone(); }, [state.status, onGone]);

    const record = state.status === 'ok' ? state.record : null;
    const word = record?.bill.status ?? null;
    // An act re-reads this record alone; the bundle follows its own government_update signal.
    const after = reload;
    // Edit (the author's own Draft, billVerbs): the shell drives it from the address; a record mounted alone holds it here.
    const { currentUser, hasPermission } = useAuth();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const offices = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const mayEdit = !!record && billVerbs(record.bill, { id: currentUser?.id, canManage: hasPermission('gov:manage'), offices }).edit;
    const [editingHere, setEditingHere] = useState(false);
    const editOpen = onEdit ? editing : editingHere;
    const edit = onEdit ?? setEditingHere;
    if (!onEdit && editingHere && record && !mayEdit) setEditingHere(false);
    useEffect(() => {
        if (onEdit && editOpen && record && !mayEdit) onEditRefused?.();
    }, [editOpen, record, mayEdit, onEdit, onEditRefused]);
    if (editOpen && record && mayEdit) {
        const b = record.bill;
        return (
            <BillEditor
                page={{ icon, crumbs: [...crumbs, { label: b.title || 'Bill', onClick: () => edit(false) }], bodyClassName }}
                offices={offices.filter((p) => p.canProposeLegislation === true)}
                editing={{
                    id: b.id, title: b.title, summary: b.summary, body: b.body, sponsorOfficeId: b.sponsorOffice?.id ?? null, sponsorOfficeName: b.sponsorOffice?.name ?? null,
                    isConstitutionalAmendment: b.isConstitutionalAmendment,
                    parent: record.parent ? { id: record.parent.id, title: record.parent.title, action: b.parentAction === 'repeals' ? 'repeals' : 'amends' } : null,
                }}
                onClose={() => edit(false)}
                onSaved={() => { edit(false); void reload(); }}
            />
        );
    }

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-page="bills" data-gov-record="bill">
            <PageBar
                icon={icon}
                crumbs={[...crumbs, { label: record?.bill.title ?? 'Bill' }]}
                meta={(word || (reloading && record)) ? (
                    <span className="flex items-center gap-2">
                        {word && record && <BillStatusChip status={word} stalled={record.bill.stalled} votingStart={record.bill.votingStart} nowMs={nowMs} data-testid="government-record-status" />}
                        {reloading && record && <span className="text-[12px] text-mute">Syncing</span>}
                    </span>
                ) : undefined}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={`${bodyClassName} px-4 py-4 md:px-8 md:py-5`} data-gov-body="">
                    {state.status === 'loading' && <BlockSkeleton rows={8} label="Loading the bill" className="py-2" />}
                    {state.status === 'error' && (
                        <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="bill-unavailable">
                            <Unavailable words="This bill couldn't be read." onRetry={() => { void reload(); }} />
                        </div>
                    )}
                    {record && stale && !reloading && (
                        <Banner tone="warn" variant="boxed" className="mb-4" data-testid="bill-stale" icon={<i className="fa-solid fa-circle-exclamation" />}
                            title={"Couldn't refresh this bill. What you see may be out of date."}
                            action={<ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void reload(); }}>Try again</ActionButton>} />
                    )}
                    {record && <LegislationDetailView record={record} onChanged={after} onOpenBill={onOpenBill} onEdit={() => edit(true)} onDiscarded={onClosed} />}
                </div>
            </div>
        </div>
    );
}
