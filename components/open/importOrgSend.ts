// The upload of an org's export. It belongs to the tab and not to the card, so another page of the console does not stop it. A lost
// connection or a closed laptop does not either: the same request goes out again, and the server answers a part it has already.
import type { ImportOrgFacts, PartsTaken } from '../../lib/orgImport/state';
import { isTransportFailure, refusalWords } from '../shared/ui/surface/refusalWords';
import { requestsOf } from './importOrgFile';

export type Call = (action: string, payload: Record<string, unknown>) => Promise<unknown>;
export interface Sending {
    name: string;
    size: number;
    /** How far into the file the server has answered. */
    sent: number;
    org: ImportOrgFacts | null;
    /** `waiting`: no answer, and it is tried again. `checking`: all of it is there. */
    is: 'sending' | 'waiting' | 'checking';
}
/** `ended`: how many are over. What the server said before that is out of date. */
export interface Upload { now: Sending | null; failed: string | null; ended: number }

let upload: Upload = { now: null, failed: null, ended: 0 };
let turn = 0;
const listeners = new Set<() => void>();
function set(now: Sending | null, failed: string | null = null): void {
    upload = { now, failed, ended: upload.ended + (now === null && upload.now !== null ? 1 : 0) };
    for (const l of [...listeners]) l();
}
export const uploadNow = (): Upload => upload;
export function onUpload(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
/** Stops it here. What the server has stays there until Start over. */
export function stopUpload(): void {
    turn += 1;
    set(null);
}

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const longest = 30_000;
/** For a refusal a later try may pass: the picture store or the database did not answer. */
const TRIES = 6;
const UNREADABLE = "Couldn't read the file. Choose it again.";
const NOT_CHECKED = 'Check not started. Try again.';
const NOT_SENT = 'Upload interrupted. Choose the file again.';

/** Whether the same request may go out again: always where nobody answered or somebody in between did, some times where the server did. */
const goesAgain = (e: unknown): 'always' | 'some' | null => {
    const { status, message } = e as { status?: number; message?: string };
    if (status === undefined || status === 429) return 'always';
    if (status < 500) return null;
    return isTransportFailure(message ?? '') ? 'always' : 'some';
};

/** Sends the file from its start, then has it checked. The state of the server says what came of it. */
export async function sendFile(file: File, call: Call): Promise<void> {
    turn += 1;
    const mine = turn;
    const stopped = () => mine !== turn;
    let now: Sending = { name: file.name, size: file.size, sent: 0, org: null, is: 'sending' };
    const show = (more: Partial<Sending>) => { now = { ...now, ...more }; set(now); };
    const fail = (words: string) => { if (!stopped()) set(null, words); };
    show({});
    let after: string | null = null, whole = false;
    const send = async (parts: { text: string; seal: string }[]): Promise<PartsTaken | null> => {
        for (let tries = 1; ; tries += 1) {
            try {
                const taken = await call('admin:import_part', { parts, after }) as PartsTaken;
                return stopped() ? null : taken;
            } catch (e) {
                if (stopped()) return null;
                const again = goesAgain(e);
                if (again === null || (again === 'some' && tries === TRIES)) {
                    fail((e as { status?: number }).status === 413
                        ? 'A proxy in front of the server refused the upload. Raise its body size limit to 12 MB.'
                        : refusalWords(e, NOT_SENT));
                    return null;
                }
                show({ is: 'waiting' });
                await pause(Math.min(1_000 * 2 ** (tries - 1), longest));
                if (stopped()) return null;
            }
        }
    };
    try {
        for await (const parts of requestsOf(file)) {
            const taken = await send(parts.map(({ text, seal }) => ({ text, seal })));
            if (taken === null) return;
            after = taken.after;
            whole = taken.whole;
            show({ is: 'sending', sent: parts[parts.length - 1].to, org: taken.org ?? now.org });
            if (whole) break;
        }
    } catch {
        fail(UNREADABLE);
        return;
    }
    // The file ended with a seal and not with its last part. The server has the words for that.
    if (!whole && await send([{ text: '\n', seal: '' }]) === null) return;
    show({ is: 'checking', sent: file.size });
    try {
        await call('admin:import_check', {});
    } catch (e) {
        // Without an answer it may well be under way: the state says so.
        if (goesAgain(e) === null) { fail(refusalWords(e, NOT_CHECKED)); return; }
    }
    if (!stopped()) set(null);
}
