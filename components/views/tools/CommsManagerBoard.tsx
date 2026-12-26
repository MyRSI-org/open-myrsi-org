import React, { useMemo } from 'react';
import type { User } from '../../../types';
import { useMembers } from '../../../contexts/MembersContext';
import { MemberAvatar } from '../../shared/ui';
import PageBody from '../../shared/ui/surface/PageBody';
import Panel from '../../shared/ui/surface/Panel';
import CommsBoard from '../operations/dispatch/CommsBoard';
import { movingSentence } from '../operations/dispatch/commsBoardModel';
import { useCommsBoardActs } from '../operations/dispatch/useCommsBoardActs';
import { HeldStrip, OutcomeStrips, PendingStrip } from '../operations/dispatch/BoardStrips';

/**
 * The comms board on OPERATE › Comms, for a comms manager without Dispatch. The same board Dispatch draws as its third column
 * (useCommsBoardActs, one behaviour): who is on which net, Move here and Move everyone, All stations, Get their attention, the
 * log and Star Comms. The strips sit under the page's header as Dispatch's do; the board sits above the nets (`children`)
 * below xl and beside them from xl in a fixed 360 px track: beside the open sidebar that leaves the nets at least the Standing
 * table's 484 px row floor (RowTable), where lg would squeeze them to about 200 px at 1024. Its read is the manager's door on
 * comms:board (api/services.ts commsManagerOpensBoard); RadioControlView mounts it only for a viewer that door admits.
 */
const CommsManagerBoard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { allUsers } = useMembers();
    // O(1) user lookup: LiveKit identities are member ids as strings.
    const usersById = useMemo(() => {
        const map = new Map<string, User>();
        for (const u of allUsers) map.set(String(u.id), u);
        return map;
    }, [allUsers]);
    const acts = useCommsBoardActs({ enabled: true, usersById });
    const { heldUser, release, pending, undo, outcomes, dismissOutcome } = acts;

    return (
        <>
            {heldUser && (
                <HeldStrip lead={<MemberAvatar person={heldUser} size={28} />} title={`Moving ${heldUser.name}`} hint="Pick a net to move them to" onCancel={release} />
            )}
            {pending && <PendingStrip net message={movingSentence(pending.names, pending.net.name)} onUndo={undo} />}
            <OutcomeStrips outcomes={outcomes} onDismiss={dismissOutcome} />
            <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
                <PageBody className="py-5 md:py-6">
                    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start" data-testid="comms-board-layout">
                        <Panel padding="none" className="min-w-0 xl:col-start-2 xl:row-start-1" data-testid="comms-board-here">
                            <CommsBoard {...acts.boardProps} title="Comms board" />
                        </Panel>
                        <div className="min-w-0 xl:col-start-1 xl:row-start-1" data-testid="comms-board-nets">{children}</div>
                    </div>
                </PageBody>
            </div>
        </>
    );
};

export default CommsManagerBoard;
