// An upload's bytes, read when the handler asks for them and not before: the handler has decided who is sending, that they may,
// and how often, while the body is still on the wire. A refused request is answered without a byte of it being held.

import express, { type Request, type Response } from 'express';

/** The image types an upload route reads; a body of any other type is not read at all. */
export const UPLOAD_IMAGE_TYPES: readonly string[] = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);

export type UploadBody = { kind: 'bytes'; bytes: Buffer } | { kind: 'empty' } | { kind: 'too_large' } | { kind: 'unread' };

const LIMIT_RE = /^(\d+)(b|kb|mb)$/i;
const UNIT_BYTES: Record<string, number> = { b: 1, kb: 1024, mb: 1024 * 1024 };

/** A route's limit ('750kb', '5mb') in bytes, as the body parser reads it. */
export function uploadLimitBytes(limit: string): number {
    const m = LIMIT_RE.exec(limit);
    if (!m) throw new Error('readUploadBody: a limit is a whole number of b, kb or mb');
    return Number(m[1]) * UNIT_BYTES[m[2].toLowerCase()];
}

/** A body with no byte for this long, or still arriving after UPLOAD_BODY_MS in all, is answered unread. */
export const UPLOAD_IDLE_MS = 15_000;
export const UPLOAD_BODY_MS = 120_000;

/**
 * The body under `limit`. A declared length over it is refused before a byte is read: the parser would read such a body to its
 * end before it answered, so a sender that declares 5 MB and sends 10 B was never answered. A body sent with no declared length
 * (chunked) is counted as it arrives and refused the moment it passes the limit, and one that stalls is answered unread after
 * `bounds`. The answer goes at once and the server discards whatever follows; the connection is not closed under a sender still
 * sending, which would reset it and lose the answer's words (a browser editor sends a picture without checking its size).
 */
export function readUploadBody(req: Request, res: Response, limit: string, bounds: { idleMs: number; totalMs: number } = { idleMs: UPLOAD_IDLE_MS, totalMs: UPLOAD_BODY_MS }): Promise<UploadBody> {
    const max = uploadLimitBytes(limit);
    const declared = req.headers['content-length'];
    if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > max) return Promise.resolve({ kind: 'too_large' });
    return new Promise((resolve) => {
        let settled = false;
        let counting = false;
        let seen = 0;
        const timers: { idle: ReturnType<typeof setTimeout> | null; total: ReturnType<typeof setTimeout> | null } = { idle: null, total: null };
        const settle = (answer: UploadBody): void => {
            if (settled) return;
            settled = true;
            if (timers.total) clearTimeout(timers.total);
            if (timers.idle) clearTimeout(timers.idle);
            if (counting) req.off('data', count);
            resolve(answer);
        };
        const armIdle = (): void => {
            if (timers.idle) clearTimeout(timers.idle);
            timers.idle = setTimeout(() => settle({ kind: 'unread' }), bounds.idleMs);
        };
        const count = (chunk: Buffer): void => {
            seen += chunk.length;
            if (seen > max) settle({ kind: 'too_large' });
            else armIdle();
        };
        timers.total = setTimeout(() => settle({ kind: 'unread' }), bounds.totalMs);
        // The parser attaches its own reader before it returns, so the count below never takes a chunk from it.
        express.raw({ type: [...UPLOAD_IMAGE_TYPES], limit })(req, res, (err?: unknown) => {
            if (err) return settle({ kind: (err as { type?: string }).type === 'entity.too.large' ? 'too_large' : 'unread' });
            const body: unknown = req.body;
            settle(Buffer.isBuffer(body) && body.length > 0 ? { kind: 'bytes', bytes: body } : { kind: 'empty' });
        });
        if (!settled) {
            counting = true;
            req.on('data', count);
            armIdle();
        }
    });
}
