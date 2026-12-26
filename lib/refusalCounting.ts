import type { Request, RequestHandler, Response } from 'express';
import type { RateLimitInfo, Store } from 'express-rate-limit';

// How a limit that counts refusals alone counts them, for a door another service calls (the Discord bot's).

/**
 * What does not count: an answer that is no refusal, a fault of our own (the caller will try again), and the limit's own 429,
 * which would otherwise hold a full window shut for as long as the flood goes on.
 */
export const isNoRefusal = (_req: Request, res: Response): boolean =>
    res.statusCode < 400 || res.statusCode >= 500 || res.statusCode === 429;

/**
 * A caller that goes away before its answer gives its place back. Mounted ahead of the limiter, on the same store: the limiter
 * itself hears only of answers that finish. The place is given back only inside the window it was taken in.
 */
export function releaseSlotOnAbort(store: Pick<Store, 'decrement'>): RequestHandler {
    return (req, res, next) => {
        res.once('close', () => {
            if (res.writableEnded) return;
            const info = (req as Request & { rateLimit?: RateLimitInfo }).rateLimit;
            if (!info || typeof info.key !== 'string') return;
            if (info.resetTime && Date.now() >= info.resetTime.getTime()) return;
            void Promise.resolve(store.decrement(info.key)).catch(() => undefined);
        });
        next();
    };
}
