import React, { useCallback } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import CallElectionModal, { type ElectionKind, type NewElection } from '../CallElectionModal';
import { WINDOW_LABELS, zonedTime } from '../electionView';

/**
 * Calling an election or a by-election, as ONE entry point any Government page can place: the Elections page's header
 * (Call an election; Call a by-election when an elected office has an empty seat) and, the office record's "Call a
 * by-election" for that vacant office (`kind="by-election" positionId={office.id}`). Whoever may call is the caller's to
 * decide (an electoral officer, or a live seat that can call: `canCallElection`, never `user.role`); the server decides
 * again. The offices and seats come from the government bundle; the server's words come back as the dialog's error.
 */
export interface CallElectionDialogProps {
    kind?: ElectionKind;
    positionId?: number;
    onClose: () => void;
    /** Called once the server took it. */
    onCalled?: () => void;
}

export default function CallElectionDialog({ kind = 'election', positionId, onClose, onCalled }: CallElectionDialogProps) {
    const { rpcAction } = useData();
    const { governmentConfig, governmentPositions, governmentPositionHolders, refreshGovernment } = useGovernment();
    const { addToast } = useNotification();
    const fmt = useFormatDate();
    const nowMs = useNow().getTime();

    const submit = useCallback(async (electionData: NewElection, chosen: ElectionKind) => {
        await rpcAction(chosen === 'by-election' ? 'gov:call_by_election' : 'gov:create_election', { electionData });
        const opens = electionData.candidacyStart;
        addToast(chosen === 'by-election' ? 'By-election called' : 'Election called', <i className="fa-solid fa-check" />, '', {
            variant: 'success',
            description: opens ? `${WINDOW_LABELS.candidacyStart} ${zonedTime(opens, fmt.prefs)}.` : 'It starts in Draft.',
        });
        onCalled?.();
        await Promise.resolve(refreshGovernment()).catch(() => undefined);
    }, [rpcAction, addToast, fmt.prefs, onCalled, refreshGovernment]);

    return (
        <CallElectionModal
            positions={governmentPositions}
            holders={governmentPositionHolders}
            officesUnread={governmentConfig === null}
            onRetryOffices={() => { void refreshGovernment(); }}
            nowMs={nowMs}
            initialKind={kind}
            initialPositionId={positionId}
            onClose={onClose}
            onSubmit={submit}
        />
    );
}
