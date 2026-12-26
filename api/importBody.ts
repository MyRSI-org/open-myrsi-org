// What the server will hold of a JSON body before anybody's permission is known.
//
//   anyone   64 kB   every body on every route (the uploads, the webhooks and the beacons keep their own)
//   member   4 MB    POST /api/services with a signed session: the largest thing a screen saves is a document, held by its words and
//                    its nodes and not by its bytes (a page of 20,000 nodes with every cell of its table a link is under 3 MB)
//   import   10 MB   POST /api/services naming one of IMPORT_ACTIONS in the header, and only for a member of this org who holds
//                    that action's permission; read after the limiter, and it must carry the action it named
//
// This decides a size and nothing else: the dispatcher still runs every gate on what was read. A named import nobody may send
// is read at the member's size, so a small one meets the dispatcher's own refusal and a large one is 413.

import express, { type Request, type Response, type NextFunction, type RequestHandler } from 'express';
import * as db from '../lib/db.js';
import { resolveContext } from '../lib/context.js';
import { sessionMember, sessionRevocation } from '../lib/live/admit.js';
import { holdUploads } from '../lib/maintenanceAdmin.js';
import { permissionSatisfied } from '../lib/permissionImplications.js';
import { IMPORT_ACTION_HEADER, isImportAction, type ImportAction } from '../lib/importActions.js';
import { log as baseLog } from '../lib/log.js';
import { readRequestToken } from './tenantAuth.js';
import type { BodyPlace } from './bodyRoom.js';
import { liveSessionMemberId, memberSpentBeforeItsBody } from './requestAllowance.js';
import { fullPermissionMap } from './services.js';

const log = baseLog.child({ module: 'api.importBody' });

export const BODY_LIMIT_ANYONE = '64kb';
export const BODY_LIMIT_MEMBER = '4mb';
export const BODY_LIMIT_IMPORT = '10mb';

/** A parser's limit as written here ('64kb', '4mb', '2kb'), in bytes, as body-parser reads it (1 kb = 1,024). */
function limitBytes(limit: string): number {
    const m = /^(\d+)(kb|mb)$/.exec(limit);
    if (!m) throw new Error('A body limit is written in kb or mb.');
    return Number(m[1]) * (m[2] === 'mb' ? 1024 * 1024 : 1024);
}

/**
 * The parser behind a check of the declared length: a body it would read (one of `types`, sent unencoded) whose Content-Length is
 * over `limit` is refused 413 before a byte is read, to the server's body handler (bodyRefused's words). The parser alone refuses
 * it only once the declared body has all arrived (it waits for the stream to end), so a sender declaring 5 MB and sending 10 bytes
 * held the request open, before any sign-in on the 64 kB door. A body the parser would skip, or an encoded one (its length is not
 * the parsed size), goes to the parser as before.
 *
 * Only a POST's body is read: every door that reads one is a POST, and a body parsed on a page, a file or a live stream would be
 * held for as long as that answer lasts.
 */
export function declaredWithin(limit: string, types: string | readonly string[], parser: RequestHandler): RequestHandler {
    const max = limitBytes(limit);
    const kinds = typeof types === 'string' ? [types] : [...types];
    return (req, res, next) => {
        if (req.method !== 'POST') return next();
        const declared = req.headers['content-length'];
        const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
        if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > max
            && encoding === 'identity' && typeof req.is(kinds) === 'string') {
            return next(Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413, statusCode: 413, expose: true, limit: max }));
        }
        return parser(req, res, next);
    };
}

/**
 * The JSON parsers, one for each size below. None reads a compressed body (415, bodyRefused's words): 4 kB sent can be 4 MB held,
 * so its declared length says nothing of its room, and nothing of ours compresses what it sends.
 */
export const jsonAnyone = declaredWithin(BODY_LIMIT_ANYONE, 'application/json', express.json({ limit: BODY_LIMIT_ANYONE, inflate: false }));
export const jsonMember = declaredWithin(BODY_LIMIT_MEMBER, 'application/json', express.json({ limit: BODY_LIMIT_MEMBER, inflate: false }));
const jsonImport = declaredWithin(BODY_LIMIT_IMPORT, 'application/json', express.json({ limit: BODY_LIMIT_IMPORT, inflate: false }));

export const IMPORT_BODY_WORDS = {
    mismatch: 'This request names one action and carries another.',
    unread: 'Your access could not be checked. Try again.',
} as const;

/** The dispatcher's address as Express matches it: any case, with or without the last slash. */
const isDispatcherPost = (req: Request): boolean => req.method === 'POST' && /^\/api\/services\/?$/i.test(req.path);

const namedImport = (req: Request): ImportAction | null => {
    const named = req.headers[IMPORT_ACTION_HEADER.toLowerCase()];
    return isImportAction(named) ? named : null;
};

/**
 * A live session in the cookie (the one place a session is read), by the global limiter's own rule: its signature and expiry, and
 * not ended by what this process already holds (the member's sign-out mark, the platform's force sign-out). None leaves a large
 * save to be answered 401, not "too large"; a signed-out cookie earns the anyone's size.
 */
const holdsSession = (req: Request): boolean => liveSessionMemberId(req) !== null;

export type BodyCap = 'anyone' | 'member' | 'import';

/**
 * Which of the three a request is read under: its path, its session and its header, nothing that costs a read. A member the
 * limiter's body-free pass found past their own allowance is read at the anyone's size: all that can still pass is a sign-out.
 */
export function bodyCapOf(req: Request): BodyCap {
    if (!isDispatcherPost(req) || !holdsSession(req) || memberSpentBeforeItsBody(req)) return 'anyone';
    return namedImport(req) ? 'import' : 'member';
}

/** A body of this size or less takes no room (bodyRoom): every sign-in and every sign-out. */
export const BODY_UNCOUNTED_BYTES = 1024;
/** The largest of a member's small saves; nearly every save is one. */
const SMALL_BODY_BYTES = 8 * 1024;
/** What our parsers read. Any other body is an upload's (lib/uploadBody.ts, its own bounds) or is left unread. */
const PARSED_TYPES = ['application/json', 'application/csp-report', 'application/reports+json', 'application/x-www-form-urlencoded'];

/**
 * The room a request's body takes while it is held (bodyRoom): what it declares, the whole of its cap where it declares nothing
 * (sent in chunks), on its member's share, or its address's where it carries no live session. Only a POST's body is ever read.
 */
export function bodyPlaceOf(req: Request, addressOf: (req: Request) => string): BodyPlace | null {
    if (req.method !== 'POST') return null;
    const said = req.headers['content-length'];
    const declared = typeof said === 'string' && /^\d+$/.test(said) ? Number(said) : null;
    if (declared === null ? req.headers['transfer-encoding'] === undefined : declared <= BODY_UNCOUNTED_BYTES) return null;
    if (typeof req.is(PARSED_TYPES) !== 'string') return null;
    const cap = bodyCapOf(req);
    const max = limitBytes(cap === 'import' ? BODY_LIMIT_IMPORT : cap === 'member' ? BODY_LIMIT_MEMBER : BODY_LIMIT_ANYONE);
    const bytes = Math.min(declared ?? max, max);
    const member = liveSessionMemberId(req);
    if (member === null) return { room: 'anyone', who: addressOf(req), bytes };
    return { room: bytes > limitBytes(BODY_LIMIT_ANYONE) ? 'large' : bytes > SMALL_BODY_BYTES ? 'middling' : 'small', who: String(member), bytes };
}

/** Whether this session's member holds the permission the import asks, in the org the request reaches. A failed read throws. */
async function mayImport(req: Request, action: ImportAction): Promise<boolean> {
    const ctx = await resolveContext(req);
    // An org lookup that failed is a fault to retry (503, the caller's words), never "no org here" and a 413 at the member size.
    if (ctx.type === 'UNKNOWN' && ctx.unreadable) throw new Error('The organisation could not be read.');
    if (ctx.type !== 'TENANT' || !ctx.organizationId) return false;
    const session = await sessionMember(readRequestToken(req));
    if (session.kind !== 'member' || session.user.organizationId !== ctx.organizationId) return false;
    if (sessionRevocation(session, (await db.getSessionRevocationWatermark()).timestamp).revoked) return false;
    const user = await db.resolveActingUser(session.user);
    const required = fullPermissionMap[action];
    return !!required && permissionSatisfied(user?.permissions, required);
}

const hold = holdUploads('org');

/** The body of a named import, mounted behind the global limiter: held by the window, then judged, then read. Anything else passes. */
export async function readImportBody(req: Request, res: Response, next: NextFunction): Promise<void> {
    const named = bodyCapOf(req) === 'import' ? namedImport(req) : null;
    if (!named) return next();
    await hold(req, res, async (held?: unknown) => {
        if (held) return next(held);
        let admitted: boolean;
        try {
            admitted = await mayImport(req, named);
        } catch (err) {
            log.warn('an import sender could not be read', { action: named, err });
            res.setHeader('Cache-Control', 'private, no-store');
            res.status(503).json({ success: false, message: IMPORT_BODY_WORDS.unread });
            return;
        }
        (admitted ? jsonImport : jsonMember)(req, res, (err?: unknown) => {
            if (err) return next(err);
            if ((req.body as { action?: unknown } | undefined)?.action !== named) {
                res.setHeader('Cache-Control', 'private, no-store');
                res.status(400).json({ success: false, message: IMPORT_BODY_WORDS.mismatch });
                return;
            }
            next();
        });
    });
}
