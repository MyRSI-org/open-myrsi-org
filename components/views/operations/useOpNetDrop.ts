import { useEffect, useRef } from 'react';
import { OperationStatus, type HydratedOperation } from '../../../types';
import { useRadio } from '../../../contexts/RadioContext';
import { netsFromCommsPlan } from '../../../lib/commsNets';

/** The op net: the comms plan's in-app line (`op_radio`, one room per op: `op-radio-<id>`), or null. */
export const opNetOf = (operation: Pick<HydratedOperation, 'id' | 'commsPlan'>) =>
    netsFromCommsPlan(operation).find((n) => n.room !== null) ?? null;

/**
 * When the operation leaves Active, its net is dropped from the dock's room set; only that room, and only if
 * it is in the set; the dock and every other net stay as they are. Mounted by the SHELL
 * (OperationDetailView), which stays mounted across the move: the op radio panel is unmounted BY that move
 * (RUN changes its body, the shell changes phase), so an effect inside the panel never saw the operation
 * leave Active. An operation opened after it closed drops nothing (no move was seen).
 */
export function useOpNetDrop(operation: Pick<HydratedOperation, 'id' | 'status' | 'commsPlan'>): void {
    const { nets, stopListening } = useRadio();
    const live = operation.status === OperationStatus.Active;
    const room = opNetOf(operation)?.room ?? null;
    const wasLiveRef = useRef(live);
    useEffect(() => {
        if (wasLiveRef.current && !live && room && nets.some((n) => n.room === room)) stopListening(room);
        wasLiveRef.current = live;
    }, [live, room, nets, stopListening]);
}
