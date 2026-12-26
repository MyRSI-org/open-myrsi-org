import apiService from '../services/apiService';
import type { PersonnelRecord } from '../types';
import { createHandover } from '../lib/handover';

/**
 * The record's one read, and the press that starts it.
 *
 * `personnel_record` is read by the record itself (hooks/usePersonnelRecord.ts). A press that opens a record (a chip, a roster
 * row, the avatar's My record, an address applied at boot or on Back) starts that same read at the press, beside the record's
 * code, instead of after the code has come and the record has mounted. The record's FIRST read takes it as its own, once
 * (lib/handover.ts: one at a time, 10 s at most, a later press replaces it). A retry, a realtime re-read, another member's record
 * or a record already on screen never takes it. Nothing is remembered: this is not read memory (lib/readMemory.ts keeps personnel
 * records out), and the answer is the same read through the same server gate; only when it was sent moves.
 *
 * It starts only where the shell has said who the viewer is and that they may open the place (`setRecordPrimeHost`, the
 * manifest's gate, so a Client, refused `me` and `member-record` by the system Client role id, never starts one), and only
 * when the press will mount a record that is not on screen (a record mounted already reads nothing on a press). A change to
 * the member heard before the record takes it (an id-ful or bulk `user_update`, or a write this tab made about them:
 * DataCore's member watch, `setRecordPrimeEars`) drops it, so the record reads for itself and never lands an answer older
 * than a change it would otherwise have seen.
 */

/** `users.id` as the server accepts it (api/query.ts personnel_record: `^[1-9][0-9]{0,9}$`). */
export const isRecordId = (id: number): boolean =>
    Number.isSafeInteger(id) && id > 0 && id <= 9_999_999_999;

/**
 * The one read, through the api service (the session cookie and its 401 handling).
 * 404 → null (not found); any other non-2xx → throws; a body that is not the record asked for → null.
 */
export async function fetchPersonnelRecord(userId: number, signal?: AbortSignal): Promise<PersonnelRecord | null> {
    if (!isRecordId(userId)) return null;
    const body: unknown = await apiService.getPersonnelRecord(userId, signal);
    // Only the record we asked for opens: an envelope, or somebody else's subject, is not it.
    if (!body || typeof body !== 'object') return null;
    const subject = (body as { subject?: { id?: unknown } }).subject;
    if (!subject || subject.id !== userId) return null;
    return body as PersonnelRecord;
}

/** The two places that draw a record: your own surface (`me`) and a member's record (`member-record`, yours when it names you). */
export type RecordView = 'me' | 'member-record';

/** Where the viewer is: the view on screen and the member `member-record` names (null: your own). */
export interface RecordPlace {
    view: string;
    memberId: number | null;
}

/** The signed-in shell's facts: who the viewer is, and whether the manifest lets them open a view. */
export interface RecordPrimeHost {
    selfId: number;
    mayOpen: (view: string) => boolean;
}

/** DataCore's member watch (`watchMember`): an id-ful update naming the member, a write this tab made, a bulk one. */
export type MemberWatch = (userId: number, onUpdate: () => void, onBulk?: () => void) => () => void;

let host: RecordPrimeHost | null = null;
let ears: MemberWatch | null = null;
const primed = createHandover<Promise<PersonnelRecord | null>>();
/** Who the held read was started for, and the member it reads (null: nothing held). */
let held: { viewer: number; key: string } | null = null;

/**
 * The shell says who the viewer is and what they may open (null: signed out, nothing starts). A read started for one viewer is
 * never taken by another: a different viewer drops it.
 */
export function setRecordPrimeHost(next: RecordPrimeHost | null): void {
    if (next !== null && held !== null && held.viewer !== next.selfId) primed.drop(held.key);
    host = next;
}
/** DataCore lends its member watch (null: no stream, nothing to hear). */
export function setRecordPrimeEars(next: MemberWatch | null): void { ears = next; }

/**
 * The record a place draws, as the shell mounts it: `me` is its own page, and `member-record` draws your own surface for you
 * (or nobody named) and a record per member otherwise (MemberRecordView keys it on the member). Null: no record.
 */
function drawnRecord(place: RecordPlace, selfId: number): string | null {
    if (place.view === 'me') return 'me';
    if (place.view !== 'member-record') return null;
    return place.memberId === null || place.memberId === selfId ? 'member-record:self' : `member-record:${place.memberId}`;
}

/**
 * A press is about to move from `from` to `to`: start the record's read now when `to` mounts a record that `from` does not
 * draw, and the viewer may open it.
 */
export function primePersonnelRecord(from: RecordPlace, to: { view: RecordView; memberId: number | null }): void {
    const viewer = host;
    if (viewer === null || !viewer.mayOpen(to.view)) return;
    const next = drawnRecord(to, viewer.selfId);
    if (next === null || next === drawnRecord(from, viewer.selfId)) return;
    const userId = to.view === 'me' || to.memberId === null ? viewer.selfId : to.memberId;
    if (!isRecordId(userId)) return;
    const read = fetchPersonnelRecord(userId);
    // Taken or not, a failure here is never an unhandled rejection: the taker lands it as its own error.
    read.catch(() => undefined);
    const key = String(userId);
    const drop = () => primed.drop(key);
    const unwatch = ears?.(userId, drop, drop);
    const mine = { viewer: viewer.selfId, key };
    primed.give(key, read, () => {
        unwatch?.();
        if (held === mine) held = null;
    });
    held = mine;
}

/**
 * True when `member-record` naming `memberId` draws the viewer's own surface (their own id) and they may open both places, as
 * the shell knows them: the press may start that surface's code (only code; lib/screenPreload.ts).
 */
export function opensOwnSurface(memberId: number): boolean {
    return host !== null && host.selfId === memberId && host.mayOpen('member-record') && host.mayOpen('me');
}

/** The record's first read for `userId` takes the read its press started, if one is held (once). */
export function takePrimedPersonnelRecord(userId: number): Promise<PersonnelRecord | null> | null {
    // Only for the viewer it was started for (no shell: nobody to vouch for it, so it is dropped and the record reads itself).
    if (held !== null && held.viewer !== host?.selfId) primed.drop(held.key);
    return primed.take(String(userId));
}
