// One press, one issue (Issue kit, qm:issue_bulk). The dialog sends a press key with each member's issue and sends the SAME key
// again when the answer to that press was lost on the way back (a dropped connection, a proxy's 502), so a second press after a
// lost answer gets the first press's answer instead of issuing the kit a second time. The dialog keeps sending that key even when
// the kit was changed meanwhile: the changed kit waits for the first press and is refused (409 PRESS_REUSED) when the first kit
// went, or runs when it did not. Held in this process for 15 minutes: the app runs as one process (the live relay's hub is
// in-process too). A key that outlives a restart is a column (a migration), not built here. Only an answer is kept: a refused or
// failed press is forgotten, so the next press runs again.

import { createHash } from 'node:crypto';
import { RenderableDenial, refusedDenial } from '../errors.js';

const PRESS_TTL_MS = 15 * 60_000;
const PRESS_MAX = 5_000;
const PRESS_KEY_RE = /^[A-Za-z0-9-]{8,64}$/;

interface Press { fingerprint: string; at: number; answer: Promise<unknown> }

const presses = new Map<string, Press>();

/** The press key as a client sent it: absent is no key (the act runs as it always did); anything but a short token is refused, 400. */
export function pressKeyOf(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string' || !PRESS_KEY_RE.test(raw)) {
        throw refusedDenial('That press could not be read. Close the dialog and issue again.', { auditEvent: 'quartermaster.press_key.refused', httpStatus: 400, clientCode: 'PRESS_KEY' });
    }
    return raw;
}

function sweep(now: number): void {
    // Insertion order is age order: stop at the first press still fresh.
    for (const [key, press] of presses) {
        if (now - press.at < PRESS_TTL_MS && presses.size <= PRESS_MAX) break;
        presses.delete(key);
    }
}

/**
 * Runs `act` once per (scope, key). The same key again with the same request answers what the first run answered (awaiting it
 * while it is still running). The same key with a different request waits for the first run: if that went through, it is refused
 * in words (409 PRESS_REUSED) and never run; if it failed (and so was forgotten), this request runs under the key. No key: `act` runs.
 */
export async function oncePerPress<T>(scope: string, key: string | null, request: unknown, act: () => Promise<T>): Promise<T> {
    if (key === null) return act();
    const now = Date.now();
    sweep(now);
    const id = `${scope}\u0000${key}`;
    // A digest, never the request itself: a press is held 15 minutes, and a body of up to 4 MB kept 5,000 times is the server's memory.
    const fingerprint = createHash('sha256').update(JSON.stringify(request) ?? '').digest('hex');
    const seen = presses.get(id);
    if (seen) {
        if (seen.fingerprint !== fingerprint) {
            // The kit was changed after an answer was lost. Whether the first kit went decides: never a second issue on one press.
            const went = await seen.answer.then(() => true, () => false);
            if (!went) return oncePerPress(scope, key, request, act);
            throw new RenderableDenial('The kit as it was before the change was already issued with this press. Nothing more was issued.', {
                auditEvent: 'quartermaster.press_key.reused', outcome: 'refused', clientCode: 'PRESS_REUSED', httpStatus: 409, fields: {},
            });
        }
        return seen.answer as Promise<T>;
    }
    const answer = act();
    const press: Press = { fingerprint, at: now, answer };
    presses.set(id, press);
    // A press that did not go through is forgotten, so pressing again runs again.
    answer.catch(() => { if (presses.get(id) === press) presses.delete(id); });
    return answer;
}

/** Tests only: forget every press. */
export function forgetPressesForTests(): void {
    presses.clear();
}
