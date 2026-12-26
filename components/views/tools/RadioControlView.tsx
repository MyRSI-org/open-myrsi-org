import React, { useRef, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useModalActions } from '../../../contexts/useModalActions';
import ModuleHeader, { type HeaderAct } from '../../shared/ui/surface/ModuleHeader';
import ActionButton from '../../shared/ui/surface/ActionButton';
import PageBody from '../../shared/ui/surface/PageBody';
import { dialogIntent } from '../../../lib/screenPreload';
import CommsNetsEditor from './CommsNetsEditor';
import CommsManagerBoard from './CommsManagerBoard';
import { refusalOf } from './commsNetsModel';
import { parseCommsBoardRead } from '../../../lib/commsVoice';
import { peopleOnTheNets } from '../../../lib/occupancy';

/**
 * OPERATE › Comms. The setup of the nets: what each is called, what it is for, what carries it, who
 * is expected on it. The live picture — who is on which net, moves, all stations — is the Dispatch
 * board, so the console that was here, and its Broadcast Alert, are gone.
 *
 * A comms manager without Dispatch has that board here, beside the nets (CommsManagerBoard): the same board, read
 * through the manager's door on comms:board, which admits comms:manage (radio:manage its alias) off the system Client
 * ROLE ID. A request:dispatch holder keeps it on Dispatch alone; a Client, or a viewer whose Client role cannot be
 * placed, never has it (the door refuses them). Hidden, never greyed.
 *
 * The page opens with the kit ModuleHeader, as every module's does. Two actions stay on it:
 *   - Issue EAM, the emergency message's door, hidden without it.
 *   - Drop everyone, one of the header's other acts (a button from md, in the More menu on a phone) ("Reboot Net" renamed and demoted, 19d): every room on the org's LiveKit is
 *     closed and everyone on them disconnected — for stuck sessions. The confirm names how many are connected ONLY from a reading taken as it opens (the board's own read, for a
 *     viewer it admits: Dispatch, or a comms manager off the Client role); without one it says what it does and gives no number. The server's guard and its audit line
 *     (comms.drop_everyone) are unchanged.
 *
 * Gated comms:manage (lib/navManifest.ts; radio:manage its alias). Hide, don't disable.
 */
const RadioControlView: React.FC = () => {
    const { rpcAction, orgMeta } = useData();
    const { hasPermission, currentUser } = useAuth();
    const { addToast, confirm } = useNotification();
    const { openIssueEamModal } = useModalActions();

    const canManage = hasPermission('comms:manage');
    // The emergency message is the sender permission's; a comms manager without it never sees it.
    const canSendEam = hasPermission('admin:broadcast:eam');
    // The board is here for a comms manager without Dispatch, off the system Client ROLE ID (a role id the boot bundle
    // does not carry counts as the Client's, so the board stays hidden; the door would refuse it).
    const clientRoleId = orgMeta?.clientRoleId;
    const isClientViewer = typeof clientRoleId !== 'number' || currentUser?.roleId === clientRoleId;
    const hasDispatch = hasPermission('request:dispatch');
    const boardHere = canManage && !hasDispatch && !isClientViewer;
    // The count in Drop everyone's confirm is read from the board's own answer (comms:board): asked only by a viewer
    // the read admits (Dispatch, or the manager's door), so nobody is refused for a number.
    const canReadBoard = hasDispatch || boardHere;

    const [dropping, setDropping] = useState(false);
    const droppingRef = useRef(false);

    /** How many are on the org's LiveKit nets now, from a live reading; null when there is none to give. */
    const connectedNow = async (): Promise<number | null> => {
        if (!canReadBoard) return null;
        try {
            const read = parseCommsBoardRead(await rpcAction('comms:board', {}));
            if (read === null || read.livekit.configured === false || read.livekit.source !== 'live') return null;
            return peopleOnTheNets(read.livekit);
        } catch {
            return null;
        }
    };

    const dropEveryone = async () => {
        if (droppingRef.current) return;
        droppingRef.current = true;
        setDropping(true);
        try {
            const n = await connectedNow();
            const ok = await confirm({
                title: 'Drop everyone and clear all nets?',
                message: n === null
                    ? "Everyone on the org's LiveKit nets is disconnected. Use it for stuck sessions."
                    : `Everyone on the org's LiveKit nets is disconnected (${n} now). Use it for stuck sessions.`,
                confirmText: 'Drop everyone',
                variant: 'danger',
            });
            if (!ok) return;
            const result: unknown = await rpcAction('radio:reboot', {});
            const count = typeof (result as { count?: unknown } | null)?.count === 'number' ? (result as { count: number }).count : null;
            addToast('Everyone was dropped', null, '', {
                variant: 'success',
                description: count === null ? 'The nets were cleared.' : `${count} ${count === 1 ? 'net was' : 'nets were'} cleared.`,
            });
        } catch (e) {
            addToast('Nobody was dropped', null, '', { variant: 'error', description: refusalOf(e).message });
        } finally {
            droppingRef.current = false;
            setDropping(false);
        }
    };

    const more: HeaderAct[] = canManage
        ? [{ key: 'drop', label: 'Drop everyone', icon: 'fa-power-off', busy: dropping, onSelect: () => { void dropEveryone(); } }]
        : [];

    return (
        <div className="h-full flex flex-col overflow-hidden">
            <ModuleHeader
                icon="fa-tower-broadcast"
                title="Comms"
                sections={[]}
                sectionsLabel="Comms"
                more={more}
                actions={canSendEam ? (
                    <ActionButton variant="alarm" size="sm" className="max-md:min-h-11" onClick={() => openIssueEamModal()} {...dialogIntent('eam')} icon={<i className="fa-solid fa-tower-broadcast text-[11px]" aria-hidden="true" />}>
                        Issue EAM
                    </ActionButton>
                ) : undefined}
            />

            {boardHere ? (
                <CommsManagerBoard>
                    <CommsNetsEditor />
                </CommsManagerBoard>
            ) : (
                <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
                    <PageBody className="py-5 md:py-6">
                        <CommsNetsEditor />
                    </PageBody>
                </div>
            )}
        </div>
    );
};

export default RadioControlView;
