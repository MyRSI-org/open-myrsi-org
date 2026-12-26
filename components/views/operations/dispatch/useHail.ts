import { useCallback } from 'react';
import type { User } from '../../../../types';
import { useNotification } from '../../../../contexts/NotificationContext';
import apiService from '../../../../services/apiService';
import { answerDataOf } from '../../../../services/rpcAnswer';
import { refusalOf } from '../../tools/commsNetsModel';
import type { BoardRow } from './commsBoardModel';

/** The row's "Get their attention": one member told, the sender and the net named to them alone. */
export type Hail = (user: User, row: BoardRow) => void;

/**
 * comms:hail from the Dispatch board (the board draws, DispatchCenterView owns the write, as with a move). Its reach is said
 * after in the answer's words: one person, nobody else; an answer that is not one person is never claimed as sent; a refusal is
 * the server's sentence.
 */
export function useHail(): Hail {
    const { addToast } = useNotification();
    return useCallback((user, row) => {
        const name = user.name || 'They';
        apiService.rpc('comms:hail', { targetUserId: user.id, roomName: row.net.room }).then(
            (r: unknown) => {
                const reached = (answerDataOf(r) as { reached?: unknown } | undefined)?.reached;
                if (reached !== 1) {
                    addToast('MyRSI answered and the answer could not be read.', null, '', { variant: 'warning', description: 'Check with them before you try again.' });
                    return;
                }
                addToast(`${name} knows you want them on ${row.net.name}`, null, '', { variant: 'success', description: 'Nobody else was told.' });
            },
            (e: unknown) => addToast(refusalOf(e).message, null, '', { variant: 'error' }),
        );
    }, [addToast]);
}
