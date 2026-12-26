// What one caller may ask of /api in a minute (server.ts mounts it on '/api').
//
//   anyone   100 a minute per address: no session token, or one that does not verify, and every portal door whoever asks
//   page     100 a minute per address, of its own, for what another site's page made the browser send (a picture, a frame, a fetch)
//   member   300 a minute per member, wherever they ask from: the session token, read as the dispatcher reads it, verifies
//   address  1,500 a minute per address for its signed-in requests together, so many accounts behind one address are bounded too
//
// A signed-in request is counted on its member first, and on its address only if its member had room: one member past their own
// allowance spends none of their neighbours'. One the address refuses is taken off its member's count again, so an address spends at
// most its 1,500 on members, whoever's tokens it holds. The address's 100 is spent by the first row alone, so a household's signed-in
// members never close its sign-in page, and a flood without a session never reaches them.
//
// The token is verified by its signature and expiry, then asked whether it has ended by what this process already holds
// (lib/endedSessions.ts, the force sign-out's mark): no read, and nothing kept but that and express-rate-limit's own stores (a
// member's key exists only for a token we signed). It names a member and no org: `users.id` is one sequence over every org, so
// the id IS the member and their org. The request's host is never part of the key, or one token would be a fresh allowance per
// host it named. A session that has ended is nobody's: it spends its address's 100 and none of the member's, or whoever kept the
// token could hold the member out of the app, signing in again included.

import type { Request, RequestHandler, Response } from 'express';
import { MemoryStore, rateLimit, type RateLimitInfo } from 'express-rate-limit';
import { evaluateSessionRevocation, tokenIssuedAt, verifyToken, type AuthToken } from '../lib/auth.js';
import { lastKnownForceLogout } from '../lib/db.js';
import { sessionsEndedBefore } from '../lib/endedSessions.js';
import { readRequestToken } from './tenantAuth.js';
import { SIGN_OUT_ACTION } from './signOutAction.js';

export const API_WINDOW_MS = 60_000;
export const API_ANYONE_PER_MINUTE = 100;
export const API_MEMBER_PER_MINUTE = 300;
export const API_SIGNED_IN_PER_ADDRESS_PER_MINUTE = 1_500;
/** The longest token looked at. Ours is about 190 characters (lib/auth.ts signToken, memberCreatedAt included); a longer one is nobody's. */
export const API_TOKEN_MAX_CHARS = 512;
export const API_LIMIT_WORDS = 'Too many requests, please try again later.';

/**
 * A portal door, however Express reaches it (any case; leading slashes and backslashes collapsed, as a raw `/api\portal#` reaches
 * the portal's route and hands this limiter `//portal`): its session is the portal's own sealed one, never a member's.
 */
const PORTAL_DOOR = /^[\\/]+portal(?:[\\/#?]|$)/i;

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)?.trim().toLowerCase();

/**
 * A request another site's page made the browser send (Sec-Fetch-Site, which no page can set or remove), other than a top-level
 * navigation, which a person makes by following a link (Discord's sign-in return among them); and a picture (or any no-cors
 * load) a page on another of our hosts made it send, `same-site`. It is counted at the address in a count of its own, so a page
 * someone at the address has open, or a hundred pictures it links, cannot close that address's sign-in, signed-out boot and
 * portal. A same-site navigation or cors request stays the address's own. A tool that claims the mark only moves to that count.
 */
export function crossSitePageRequest(req: Request): boolean {
    const site = one(req.headers['sec-fetch-site']);
    const mode = one(req.headers['sec-fetch-mode']);
    if (site === 'same-site') return mode === 'no-cors';
    if (site !== 'cross-site') return false;
    return !(mode === 'navigate' && one(req.headers['sec-fetch-dest']) === 'document');
}

/** Whether this process has heard that the session ended, by the doors' own comparison. It picks a count; the doors judge the row. */
function hasEnded(session: AuthToken): boolean {
    const tokensValidFrom = sessionsEndedBefore(session.userId);
    const forceLogoutTimestamp = lastKnownForceLogout();
    if (!tokensValidFrom && !forceLogoutTimestamp) return false;
    return evaluateSessionRevocation(tokenIssuedAt(session), { tokensValidFrom, forceLogoutTimestamp }).revoked;
}

/**
 * The member a session token names when it verifies (signature and expiry) and this process has not heard that it ended: the
 * count's own rule, wherever the request goes. Null for no token, one past API_TOKEN_MAX_CHARS, a forged or expired one, or one
 * that has ended. No read.
 */
export function liveSessionMemberId(req: Request): number | null {
    const token = readRequestToken(req);
    if (!token || token.length > API_TOKEN_MAX_CHARS) return null;
    const session = verifyToken(token);
    return session && !hasEnded(session) ? session.userId : null;
}

/** The member a request is counted on, or null for its address. `req.path` is what is left after '/api'. */
export function countedMemberId(req: Request): number | null {
    if (PORTAL_DOOR.test(req.path)) return null;
    return liveSessionMemberId(req);
}

/**
 * sign-out, and only sign-out, as the dispatcher reads it (a POST to the services door whose parsed JSON body names SIGN_OUT_ACTION).
 * It spends none of the member's allowance and their spent allowance never refuses it; their address's signed-in count still holds
 * it. Anything else, a look-alike included, is counted as before.
 */
function isSignOut(req: Request): boolean {
    if (req.method !== 'POST' || !/^\/services\/?$/i.test(req.path)) return false;
    const body: unknown = req.body;
    return !!body && typeof body === 'object' && !Array.isArray(body) && (body as { action?: unknown }).action === SIGN_OUT_ACTION;
}

/** When the refusing count's window ends (the last limiter to count this request put its figures on it). */
function resetAtOf(req: Request): number {
    return (req as Request & { rateLimit?: RateLimitInfo }).rateLimit?.resetTime?.getTime() ?? Date.now() + API_WINDOW_MS;
}

/** Seconds until the refusing count's window ends. */
function waitSeconds(req: Request): number {
    return Math.max(1, Math.ceil((resetAtOf(req) - Date.now()) / 1000));
}

/**
 * The refusal: the words as JSON, when to come back, and never kept by a cache (it is this caller's own). The portal's sign-in
 * start and callback are top-level navigations: they go to the sign-in screen's words (portalAuthRateLimited), the wait kept.
 */
function refuse(req: Request, res: Response): void {
    res.setHeader('Retry-After', String(waitSeconds(req)));
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(429).json({ success: false, message: API_LIMIT_WORDS });
}

/** Whether a request carries a body to read (a declared length above 0, or one sent in chunks). */
function carriesBody(req: Request): boolean {
    const declared = req.headers['content-length'];
    if (typeof declared === 'string' && /^\d+$/.test(declared)) return Number(declared) > 0;
    return req.headers['transfer-encoding'] !== undefined;
}

/**
 * The requests whose member had spent their own allowance when the body-free pass saw them: their body is read at the 64 kB
 * anyone's size (api/importBody.ts bodyCapOf), since all that can still pass for them is a sign-out.
 */
const memberSpentBeforeBody = new WeakSet<Request>();

/** Whether the body-free pass found this request's member past their own allowance (its body is read at the anyone's size). */
export function memberSpentBeforeItsBody(req: Request): boolean {
    return memberSpentBeforeBody.has(req);
}

/** The global /api limiter, with its body-free first pass (`beforeBody`) to mount ahead of the body parsers. */
export type RequestAllowance = RequestHandler & { beforeBody: RequestHandler };

/** The global /api limiter. `addressKey` is server.ts's `clientIpKey`, which every other limiter keys on. */
export function requestAllowance(addressKey: (req: Request) => string): RequestAllowance {
    const members = new WeakMap<Request, number>();
    const signOuts = new WeakSet<Request>();
    const memberKey = (req: Request): string => `member:${members.get(req)}`;
    const memberCounts = new MemoryStore();
    // Each count's store is named so the body-free pass can read it (never counting): express-rate-limit keys a store by the
    // keyGenerator's own words.
    const anyoneCounts = new MemoryStore();
    const pageMadeCounts = new MemoryStore();
    const addressCounts = new MemoryStore();
    const anyone = rateLimit({
        windowMs: API_WINDOW_MS, limit: API_ANYONE_PER_MINUTE, standardHeaders: true, handler: refuse, keyGenerator: addressKey,
        store: anyoneCounts,
    });
    const pageMade = rateLimit({
        windowMs: API_WINDOW_MS, limit: API_ANYONE_PER_MINUTE, standardHeaders: true, handler: refuse, keyGenerator: addressKey,
        store: pageMadeCounts,
    });
    const member = rateLimit({
        windowMs: API_WINDOW_MS, limit: API_MEMBER_PER_MINUTE, standardHeaders: true, handler: refuse,
        keyGenerator: memberKey, store: memberCounts,
    });
    // No RateLimit headers of its own: a signed-in answer carries the member's figures, never what their neighbours spent.
    const address = rateLimit({
        windowMs: API_WINDOW_MS, limit: API_SIGNED_IN_PER_ADDRESS_PER_MINUTE, legacyHeaders: false, keyGenerator: addressKey,
        store: addressCounts,
        handler: (req, res) => {
            // The member is given their count back: what an address may not ask spends nobody's allowance. Their figures already on
            // the answer say none remain until the address's minute ends, never room the address will not give. A sign-out took none.
            if (!signOuts.has(req)) void memberCounts.decrement(memberKey(req));
            const wait = String(waitSeconds(req));
            res.setHeader('RateLimit-Remaining', '0');
            res.setHeader('RateLimit-Reset', wait);
            if (res.hasHeader('X-RateLimit-Remaining')) res.setHeader('X-RateLimit-Remaining', '0');
            // The legacy pair names the address's reset too, in express-rate-limit's own form (seconds since the epoch).
            if (res.hasHeader('X-RateLimit-Reset')) res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetAtOf(req) / 1000)));
            refuse(req, res);
        },
    });
    const handler: RequestHandler = (req, res, next) => {
        const id = countedMemberId(req);
        if (id === null) return (crossSitePageRequest(req) ? pageMade : anyone)(req, res, next);
        members.set(req, id);
        if (isSignOut(req)) {
            signOuts.add(req);
            return address(req, res, next);
        }
        return member(req, res, (err?: unknown) => (err ? next(err) : address(req, res, next)));
    };

    /** A count already at its limit: this request would be refused by it, whatever it carries. Reads, never counts. */
    const spent = async (store: MemoryStore, key: string, limit: number): Promise<{ resetTime: Date } | null> => {
        const info = await store.get(key);
        return info && info.totalHits >= limit && info.resetTime ? { resetTime: info.resetTime } : null;
    };
    /** Refused before its body is read: the words and the wait as the limiter gives them, and the connection closed after. */
    const refuseUnread = (req: Request, res: Response, at: { resetTime: Date }, limit: number): void => {
        (req as Request & { rateLimit?: Partial<RateLimitInfo> }).rateLimit = { limit, used: limit, remaining: 0, resetTime: at.resetTime };
        res.setHeader('Connection', 'close');
        refuse(req, res);
    };

    /**
     * The body-free first pass, mounted on '/api' ahead of the body parsers, for a request that carries a body. It reads the
     * counts the limiter keeps (never adding to them) and refuses, before a byte of the body is read, a request every count of its
     * kind would refuse whatever the body said: a caller with no live session whose address (or its page count) is spent, and a
     * member whose address's signed-in count is spent (sign-out included: the address holds it). A member past their own allowance
     * may still sign out, which only the body can say, so their body is read at the 64 kB anyone's size instead of 4 MB, and the
     * limiter decides after the parse as before. Everything it lets through is counted by the limiter itself, so for a caller
     * within the limits nothing changes.
     */
    const beforeBody: RequestHandler = (req, res, next) => {
        if (!carriesBody(req)) return next();
        const id = countedMemberId(req);
        const run = async (): Promise<void> => {
            const key = addressKey(req);
            if (id === null) {
                const store = crossSitePageRequest(req) ? pageMadeCounts : anyoneCounts;
                const full = await spent(store, key, API_ANYONE_PER_MINUTE);
                if (full) return refuseUnread(req, res, full, API_ANYONE_PER_MINUTE);
                return next();
            }
            const addressFull = await spent(addressCounts, key, API_SIGNED_IN_PER_ADDRESS_PER_MINUTE);
            if (addressFull) return refuseUnread(req, res, addressFull, API_SIGNED_IN_PER_ADDRESS_PER_MINUTE);
            if (await spent(memberCounts, `member:${id}`, API_MEMBER_PER_MINUTE)) memberSpentBeforeBody.add(req);
            return next();
        };
        run().catch(next);
    };

    return Object.assign(handler, { beforeBody });
}
