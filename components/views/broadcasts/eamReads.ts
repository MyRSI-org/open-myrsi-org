import apiService from '../../../services/apiService';
import type { EamDelivery, EamLogPage, EamThread } from '../../../types';
import { EAM_SUBSETS, isEamId } from '../../../lib/eam';
import { pickEamDelivery, pickEamLogPage, pickEamThread } from './eamModel';

/**
 * OPERATE › Broadcasts' two reads, through the api service (the session cookie and its 401
 * handling), never a bare fetch. Both subsets are gated on the SERVER (`admin:broadcast:eam`,
 * Client-denied); the parameters ride URL-encoded beside `subset`, so a cursor is sent exactly
 * as the server wrote it.
 *
 * A read that fails, or answers with something that is not the page asked for, THROWS: the screen
 * says it could not load, and never draws an empty log or a zero for "could not tell". The
 * server's one 404 for a message (missing, another org's, past its 90 days) throws EamGoneError,
 * so the screen can say that instead — a Try again that can never succeed is not offered.
 */
export class EamReadError extends Error {
    constructor(what: string) {
        super(`Couldn't read ${what}`);
        this.name = 'EamReadError';
    }
}

/** The server's one answer for a message this reader cannot have: it is no longer available. */
export class EamGoneError extends EamReadError {
    constructor() {
        super('that message');
        this.name = 'EamGoneError';
    }
}

/** `subset` plus its parameters, encoded, as `getStateSubset` appends it after `&subset=`. */
export function subsetWith(subset: string, params: Readonly<Record<string, string | null | undefined>>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) q.set(k, v);
    const s = q.toString();
    return s ? `${subset}&${s}` : subset;
}

/** One page of the log, newest first: the first page, or the one after `before` (the keyset cursor). */
export async function fetchEamLogPage(before: string | null): Promise<EamLogPage> {
    const raw: unknown = await apiService.getStateSubset(subsetWith(EAM_SUBSETS.log, { before }));
    const page = pickEamLogPage(raw);
    if (!page) throw new EamReadError('the log');
    return page;
}

/** One page of who has not acknowledged `eamId`: not reached first; `after` is the keyset cursor. */
export async function fetchEamDelivery(eamId: string, after: string | null): Promise<EamDelivery> {
    // Shape-checked before it becomes a request: a garbage id never reaches the server.
    if (!isEamId(eamId)) throw new EamReadError('that message');
    // The typed read: the server's one 404 is null; every other failure throws as it did.
    const raw: unknown = await apiService.getEamDelivery(eamId, after);
    if (raw === null) throw new EamGoneError();
    const delivery = pickEamDelivery(raw);
    // Only the thread asked for lands: an answer about another one is not this panel's.
    if (!delivery || delivery.eam.id.toLowerCase() !== eamId.toLowerCase()) throw new EamReadError('who got it');
    return delivery;
}

/** One message's whole thread, oldest first: the same one 404 as the delivery read. */
export async function fetchEamThread(eamId: string): Promise<EamThread> {
    if (!isEamId(eamId)) throw new EamReadError('that message');
    const raw: unknown = await apiService.getEamThread(eamId);
    if (raw === null) throw new EamGoneError();
    const thread = pickEamThread(raw);
    // Only the thread asked for lands.
    if (!thread || thread.eamId.toLowerCase() !== eamId.toLowerCase()) throw new EamReadError('the thread');
    return thread;
}
