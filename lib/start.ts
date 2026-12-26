// The start-up gate. The server listens at once and answers /healthz; everything else waits here until the database is known to be
// ready. What is found and what is done about it: lib/setup/startUp.ts.
import type { NextFunction, Request, Response } from 'express';

let open = true;
const waiting: Array<() => void> = [];

/** Whether the app is open. Nothing may be written to the database, and no job may run, while this is false. */
export const isOpen = (): boolean => open;

/** Runs `work` once, as soon as the app is open: the jobs, the Discord connection and every background read start through here. */
export function whenOpen(work: () => void): void {
    if (open) work(); else waiting.push(work);
}

/** Opens the app and starts what was waiting. */
export function openNow(): void {
    if (open) return;
    open = true;
    for (const work of waiting.splice(0)) work();
}

/** Closed until openNow(). Called before the server listens. */
export function holdClosed(): void {
    open = false;
}

export type SetupDoor = (req: Request, res: Response) => void;
let door: SetupDoor | null = null;
/** Who answers the setup page and its own few addresses (lib/setup/door.ts). */
export function answerSetupWith(d: SetupDoor): void { door = d; }

export const NOT_READY_WORDS = 'This server is not ready yet. Try again in a minute.';
/** The one setup address that still answers once the app is open: a page left waiting asks it whether it may go in. */
export const SETUP_STATE_PATH = '/setup/state';

/** Before every page and door but /healthz. While closed an API answers 503 in words, and any page is the setup page. */
export function startGate(req: Request, res: Response, next: NextFunction): void {
    if (open && !(door && req.path === SETUP_STATE_PATH)) return next();
    res.setHeader('Cache-Control', 'no-store');
    const api = req.path === '/api' || req.path.startsWith('/api/');
    if (door && !api) return door(req, res);
    res.setHeader('Retry-After', '30');
    res.status(503);
    if (api) res.json({ success: false, message: NOT_READY_WORDS });
    else res.type('text/plain').send(NOT_READY_WORDS);
}
