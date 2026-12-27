// The one question myrsi.org asks this server: whether the server that is connecting is the one at this address. Answered from
// memory, and only while a connect of this server's own is on its way.
import type { Request, Response } from 'express';
import { linkIsOn } from './wire.js';

let connecting: string | null = null;

/** `work`, with this server's id standing at its own address until it ends. */
export async function whileProving<T>(id: string, work: () => Promise<T>): Promise<T> {
    connecting = id;
    try { return await work(); } finally { connecting = null; }
}

export function answerProof(_req: Request, res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    if (connecting === null || !linkIsOn()) { res.status(404).type('text/plain').send('Not found'); return; }
    res.status(200).type('text/plain').send(connecting);
}
