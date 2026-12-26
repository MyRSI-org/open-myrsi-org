import React from 'react';
import { EmptyNote, StatusChip, Panel } from '../../../shared/ui';
import PageBody from '../../../shared/ui/surface/PageBody';
import { useAuth } from '../../../../contexts/AuthContext';
import type { LinkOperation } from '../../../../lib/link/types';
import { useLinkRead } from '../shared/useLinkRead';
import { AllianceCard, AllianceSkeleton, AllianceUnavailable } from '../shared/allianceParts';
import { InviteAnswer } from './PartnerOperationView';
import { answersInvites, opNameOf, opStatusOf, startWords } from './partnerOperations';

/** What our partners run with us: the invitations first, for those who may answer them. */
export default function PartnerOperationsPage({ onOpen }: { onOpen: (id: string) => void }) {
    const { hasPermission } = useAuth();
    const read = useLinkRead<LinkOperation[]>('link_operations', 'linkOperations', true);
    const ops = read.data ?? [];
    const invites = answersInvites(hasPermission) ? ops.filter((o) => !o.accepted) : [];
    const joined = ops.filter((o) => o.accepted);
    return (
        <div className="flex-1 min-h-0 overflow-y-auto" data-testid="partner-operations-page">
            <PageBody className="flex flex-col gap-4 py-5">
                {read.status === 'loading' && <Panel padding="none"><AllianceSkeleton rows={5} label="Loading operations" /></Panel>}
                {(read.status === 'unavailable' || read.status === 'gone') && <Panel padding="none"><AllianceUnavailable what="our partners' operations" onRetry={read.reload} /></Panel>}
                {read.status === 'ready' && ops.length === 0 && <EmptyNote words="No partner has asked us to an operation yet." icon="fa-crosshairs" />}
                {invites.length > 0 && (
                    <AllianceCard title="Invitations" icon="fa-handshake" aside={invites.length.toLocaleString('en-GB')}>
                        <ul>
                            {invites.map((op) => (
                                <li key={op.id} className="flex flex-wrap items-center gap-3 border-b border-line-2 px-4 py-3 last:border-b-0">
                                    <OperationWords op={op} onOpen={onOpen} />
                                    <div className="w-full sm:w-[200px]"><InviteAnswer op={op} onDone={read.reload} /></div>
                                </li>
                            ))}
                        </ul>
                    </AllianceCard>
                )}
                {joined.length > 0 && (
                    <AllianceCard title="We are on" icon="fa-crosshairs" aside={joined.length.toLocaleString('en-GB')}>
                        <ul>
                            {joined.map((op) => (
                                <li key={op.id} className="flex flex-wrap items-center gap-3 border-b border-line-2 px-4 py-3 last:border-b-0">
                                    <OperationWords op={op} onOpen={onOpen} />
                                    <StatusChip word={opStatusOf(op)} />
                                </li>
                            ))}
                        </ul>
                    </AllianceCard>
                )}
            </PageBody>
        </div>
    );
}

function OperationWords({ op, onOpen }: { op: LinkOperation; onOpen: (id: string) => void }) {
    return (
        <button
            type="button"
            onClick={() => onOpen(op.id)}
            className="min-h-11 min-w-0 flex-1 basis-[200px] rounded-md text-left outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
            data-testid="partner-operation-row"
            data-capture={op.plan && op.plan.clearanceLevel > 0 ? 'classified' : undefined}
        >
            <span className="block truncate text-[13.5px] font-semibold text-ink">{opNameOf(op)}</span>
            <span className="block truncate text-[12px] text-mute">{op.partnerName} · {startWords(op)}</span>
        </button>
    );
}
