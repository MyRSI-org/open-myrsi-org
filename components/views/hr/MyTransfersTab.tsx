import React, { useMemo } from 'react';
import { useHR } from '../../../contexts/HRContext';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import type { TransferRequest } from '../../../types';
import { useNavActions } from '../../../contexts/useNavActions';
import { ActionButton, Chip, Panel, RowTable, type Column } from '../../shared/ui';
import { transferTone } from './hrTones';
import NotYetRead from './NotYetRead';
import HrSection from './HrSection';

/**
 * The member's posting and transfer history, the history on the kit RowTable; the same rows, columns and words as before.
 * A phone draws each row as RowTable's two lines (the unit over its status); the date and the reason ride under the unit
 * there, the reason wrapped whole.
 */
const MyTransfersTab: React.FC = () => {
    const { hrTransfers, hrRead } = useHR();
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    // A new transfer is asked for on Me › Requests (1c's sheet, the v16 writer), the one request flow.
    const { openMeRequest } = useNavActions();

    const myTransfers = useMemo(() => {
        return hrTransfers.filter(t => t.userId === currentUser?.id).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }, [hrTransfers, currentUser]);

    const columns: readonly Column<TransferRequest>[] = [
        {
            key: 'to', header: 'To', width: 'minmax(0,1.4fr)', render: (tr) => (
                <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[13.5px] font-semibold text-ink">{tr.targetUnit?.name || 'Unknown unit'}</span>
                    {/* A phone draws the unit over its status: the date and the reason ride here, the reason whole (no hover to read a cut one). */}
                    <span className="mt-0.5 flex min-w-0 items-baseline gap-2 text-[12px] text-ink-2 sm:hidden" data-phone-line="">
                        <span className="shrink-0 font-mono text-[10px] text-dim">{fmt(tr.createdAt)}</span>
                        <span className="min-w-0 whitespace-normal break-words">{tr.reason}</span>
                    </span>
                </span>
            ),
        },
        { key: 'date', header: 'Date', width: '150px', inRegion: false, render: (tr) => <span className="font-mono text-xs text-mute">{fmt(tr.createdAt)}</span> },
        { key: 'reason', header: 'Reason', width: 'minmax(0,2fr)', inRegion: false, render: (tr) => <span className="text-[13px] text-ink-2" title={tr.reason}>{tr.reason}</span> },
        { key: 'status', header: 'Status', width: '120px', align: 'end', render: (tr) => <Chip tone={transferTone(tr.status)} className="shrink-0">{tr.status}</Chip> },
    ];

    return (
        <div className="space-y-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                <h2 className="m-0 text-[15px] font-semibold text-ink">My posting</h2>
                <ActionButton size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-right-left" />} onClick={() => openMeRequest('transfer')}>Request a transfer</ActionButton>
            </div>

            <Panel padding="sm">
                <h3 className="m-0 mb-1 flex items-center gap-2.5 text-[13.5px] font-semibold text-accent">
                    <i className="fa-solid fa-map-pin text-[12px]" aria-hidden="true" />
                    Current assignment
                </h3>
                <p className="m-0 text-[17px] font-semibold text-ink">{currentUser?.unit?.name || 'Unassigned'}</p>
            </Panel>

            <HrSection id="my-transfers-history" icon="fa-clock-rotate-left" title="Transfer history">
                {myTransfers.length === 0 && !hrRead.transfers ? (
                    <NotYetRead what="Your transfers" testId="my-transfers-unread" />
                ) : (
                    <RowTable<TransferRequest>
                        caption="Transfer history"
                        columns={columns}
                        rows={myTransfers}
                        rowKey={(tr) => tr.id}
                        emptyState="No transfers yet"
                    />
                )}
            </HrSection>
        </div>
    );
};

export default MyTransfersTab;
