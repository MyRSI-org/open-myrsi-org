import type { HydratedOperation, HydratedServiceRequest, ReadEntityNow } from '../../../types';
import apiService from '../../../services/apiService';
import { createHandover } from '../../../lib/handover';
import { isOperationGone } from '../../../lib/operations/refusal';
import { OPERATION_DETAIL_REFRESH_EVENT, heardByOperation } from './debrief/debriefClient';

const isRow = <T extends { id: string }>(answer: unknown, id: string): answer is T =>
    !!answer && typeof answer === 'object' && (answer as { id?: unknown }).id === id;

/**
 * An operation an ADDRESS names (a push tap, a shared link, a reload, Back or Forward), read ONCE. Its record reads
 * `operation:get_details` when it opens, so that read is made here, before the record is on screen, and handed to it as its first
 * answer: the record opens whole and reads nothing more. The answer carries the row too (it is the same operation, read in full
 * through the same projection).
 *
 * A refusal is an answer, and the by-id row (`operation_detail`) is asked for after one only where it could say something else:
 *  - hidden (null): the row runs the same projection, so nothing more is asked;
 *  - no such operation, or another org's: nothing more is asked, but for an operations:manage holder, the one viewer the row sends
 *    the card of an invitation to;
 *  - saving is paused or the plan locked (`SAVES_HELD`): this read goes through the door saves go through, and the row does not;
 *  - signed out, refused, over the limit, closed: the link could not be followed, and nothing more is asked.
 * A read the server failed, or never answered, asks the row too. Where a row opens, what the server said is handed to the record as
 * its first answer, so it does not ask to be told again; a read nothing answered is the record's to make. Nothing is asked or kept
 * for a page that no longer waits.
 *
 * The record listens for its operation's refresh from the moment it mounts. A read begun before that listens here instead, from
 * before it is sent until the record takes it: an operation that changed in between is handed over as out of date, and the record
 * draws it and reads again, as it would have had it been on screen.
 */
export interface HandedRead {
    detail: HydratedOperation | null;
    /** What the record says instead, as its own read would have left it: no longer available, or could not be loaded. */
    refused: 'gone' | 'failed' | null;
}
const details = createHandover<{ read: HandedRead; changed: () => boolean }>();

function hear(id: string): { changed: () => boolean; stop: () => void } {
    let changed = false;
    const onRefresh = (e: Event) => { if (heardByOperation((e as CustomEvent).detail, id)) changed = true; };
    window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
    return { changed: () => changed, stop: () => window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh) };
}

/** The page that follows the address. */
export interface AddressAsker {
    /** The viewer may be sent an invitation's card (operations:manage). */
    mayHoldInvite: boolean;
    /** It still waits: not unmounted, the member not gone elsewhere, no newer Back. */
    stillWanted: () => boolean;
}

const SAVES_HELD: readonly unknown[] = ['PLATFORM_PAUSED', 'ORG_LOCKED'];

/** What a thrown first answer says: not theirs to read, could not be read just now, they are refused, or nothing answered. */
function saysOf(e: unknown): 'gone' | 'failed' | 'refused' | 'unanswered' {
    const { code, status } = (e !== null && typeof e === 'object' ? e : {}) as { code?: unknown; status?: unknown };
    if (SAVES_HELD.includes(code)) return 'failed';
    if (isOperationGone(e)) return 'gone';
    if (code === 'PLATFORM_CLOSED') return 'refused';
    if (typeof status !== 'number' || status === 408) return 'unanswered';
    return status >= 500 ? 'failed' : 'refused';
}

/** The operation as this viewer may read it: the record (handed over), the PIN stub, or the by-id row where that is asked; null for none. */
export async function readOperationForAddress(id: string, asker: AddressAsker): Promise<unknown> {
    const heard = hear(id);
    let kept = false;
    const hand = (read: HandedRead) => {
        kept = true;
        details.give(id, { read, changed: heard.changed }, heard.stop);
    };
    const opens = (row: unknown): row is HydratedOperation => isRow<HydratedOperation>(row, id) && (row as { withheld?: unknown }).withheld !== 'code';
    try {
        let refused: HandedRead['refused'] = null;
        try {
            const answer: unknown = (await apiService.rpc('operation:get_details', { operationId: id }) as { data?: unknown } | undefined)?.data;
            if (answer === null || isRow(answer, id)) {
                if (opens(answer) && asker.stillWanted()) hand({ detail: answer, refused: null });
                return answer;
            }
        } catch (e) {
            const says = saysOf(e);
            if (says === 'refused') throw e;
            if (says === 'gone' && !asker.mayHoldInvite) return null;
            if (says !== 'unanswered') refused = says;
        }
        if (!asker.stillWanted()) return null;
        const row: unknown = await apiService.getOperation(id);
        if (refused !== null && opens(row) && asker.stillWanted()) hand({ detail: null, refused });
        return row;
    } finally {
        if (!kept) heard.stop();
    }
}

/** What waits for this operation's record. */
export const peekHandedRead = (id: string): HandedRead | null => details.peek(id)?.read ?? null;

/** The record has drawn it: taken once, with whether the operation changed since it was read. */
export function takeHandedRead(id: string): { read: HandedRead; changed: boolean } | null {
    const taken = details.take(id);
    return taken === null ? null : { read: taken.read, changed: taken.changed() };
}

/** The record will not open after all. */
export const dropHandedRead = (id: string): void => details.drop(id);

/**
 * A request an address names, read once through the door an act reads its one row by (DataContext readEntityNow): it claims its
 * place among the reads that land requests and lands in the list's slice. The record asks for its own row once per open, for what
 * the list's rows never carry (the caution check, the client's history); this is that row, so it is handed over as the answer.
 */
const requests = createHandover<HydratedServiceRequest>();

export async function readRequestForAddress(readEntityNow: ReadEntityNow, id: string): Promise<unknown> {
    const row: unknown = await readEntityNow('requests', id);
    if (isRow<HydratedServiceRequest>(row, id)) requests.give(id, row);
    return row;
}

export const takeHandedRequest = (id: string): HydratedServiceRequest | null => requests.take(id);
export const dropHandedRequest = (id: string): void => requests.drop(id);
