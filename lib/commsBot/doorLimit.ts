import { MemoryStore, rateLimit } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import { isNoRefusal, releaseSlotOnAbort } from '../refusalCounting.js';
import { readInteractionLink } from './link.js';
import { DISCORD_INTERACTION_MAX, DISCORD_INTERACTION_WINDOW_MS } from './verify.js';

/**
 * The bot door's limiter (server.ts mounts it behind the raw parser). Discord sends every org's interactions from a few shared addresses, so a count
 * kept on the address alone let one org's refusals (a bot moved to a second application, an org deleted with its application still pointing here) hold
 * every org's genuine commands for the rest of the minute.
 *
 * It counts refusals per address AND door. The door is the org in the path only when that org has a link AND the body names that link's application
 * (`application_id`, whatever its signature); everything else is one shared "unknown" door per address: a path that is no org id, an org with no link,
 * a link that could not be read, a body that names another application or none, a body the parser refused. What Discord relays for another application
 * always names that application: the endpoint check a stranger's URL save sends (signed with the stranger's key, or a bad signature on purpose) and an
 * org's own old application both land on the unknown door, so neither can hold the org's genuine deliveries. Discord's routine check of the org's own
 * URL names the org's application and keeps its 401 at the org's door. A sender that is not Discord only fills its own address's doors.
 *
 * So the door is known only once the body is read: the limiter runs behind `express.raw` (64 kb), and a capped caller's body is read before its 429.
 * The link comes from memory (lib/commsBot/link.ts), never a read per request. An aborted delivery gives its slot back (`releaseSlotOnAbort`, on the
 * limiter's own store), so a delivery Discord stopped waiting for is not counted as a refusal.
 */

const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The door every refusal shares when its path and body name no linked org's application. */
export const UNKNOWN_DOOR = 'unknown';

/** A body the parser refused, held until the limiter has counted it. */
const bodyRefusals = new WeakMap<Request, unknown>();

/** The org id the path names, lowercased, or null when it names none. */
function pathOrgOf(req: Request): string | null {
    const id = String(req.params?.orgId ?? '').toLowerCase();
    return ORG_ID.test(id) ? id : null;
}

/** The `application_id` the raw body names, or null. Read for counting only: nothing here is trusted, and the handler parses again after the signature. */
function applicationIdOf(req: Request): string | null {
    const body: unknown = req.body;
    if (bodyRefusals.has(req) || !Buffer.isBuffer(body)) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(body.toString('utf8'));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || !Object.hasOwn(parsed, 'application_id')) return null;
    const id = (parsed as { application_id: unknown }).application_id;
    return typeof id === 'string' ? id : null;
}

/** The door a request is counted at (see above). The body is read the same way whichever org the path names, linked or not. */
export async function interactionDoorOf(req: Request): Promise<string> {
    const named = applicationIdOf(req);
    const org = pathOrgOf(req);
    if (!org) return UNKNOWN_DOOR;
    try {
        const link = await readInteractionLink(org);
        return link && named !== null && named === link.applicationId ? org : UNKNOWN_DOOR;
    } catch {
        // A read that failed says nothing about the org: the route answers 503, which the limiter does not count.
        return UNKNOWN_DOOR;
    }
}

/**
 * The route's body parser (express.raw at 64 kb), wrapped: a body it refuses (past 64 kb, an encoding it cannot read) still meets the limiter, at the
 * unknown door, before its error is answered.
 */
export function interactionBody(parse: RequestHandler): RequestHandler {
    return (req, res, next) => parse(req, res, (err?: unknown) => {
        if (err) bodyRefusals.set(req, err);
        next();
    });
}

/** The bot door's two handlers (server.ts mounts the release first, the limiter behind `interactionBody`), on one store. `addressKey` is the server's client address key. */
export function discordDoorLimiters(addressKey: (req: Request) => string): [RequestHandler, RequestHandler] {
    const store = new MemoryStore();
    const refusalLimiter = rateLimit({
        windowMs: DISCORD_INTERACTION_WINDOW_MS,
        limit: DISCORD_INTERACTION_MAX,
        standardHeaders: true,
        keyGenerator: async (req) => `${addressKey(req)}|${await interactionDoorOf(req)}`,
        // Only refusals count (lib/refusalCounting.ts): a signed interaction is provably Discord's.
        skipSuccessfulRequests: true,
        requestWasSuccessful: isNoRefusal,
        message: 'Too many requests',
        store,
    });
    // Past the limiter, a body the parser refused goes on to its error (bodyRefused's words in server.ts), counted as the refusal it is.
    const counted: RequestHandler = (req, res, next) => {
        void refusalLimiter(req, res, (err?: unknown) => next(err ?? bodyRefusals.get(req)));
    };
    return [releaseSlotOnAbort(store), counted];
}
