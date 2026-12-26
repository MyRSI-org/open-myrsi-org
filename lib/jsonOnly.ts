// The doors that speak JSON take nothing else. A form on any page of a same-site host is carried by the browser WITH the
// member's cookie and asks no permission first; it can send urlencoded, multipart or plain text, never application/json,
// which is the one thing a page may not send across an origin without a preflight we never grant. So the media type is the
// check, and it is asked before the body is parsed, the session read or anything counted.
//
// The routes are named once here and mounted once in server.ts. Not here, each with its own rule: the two uploads (image
// bytes, the Origin), the Stripe webhook and the Discord interaction (signed raw bodies), the two report beacons (no
// session). tests/jsonOnlyRoutes.test.ts drives every one of them over the real server.

import type { Request, Response, NextFunction } from 'express';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'json-only' });

/** Every cookie-authenticated POST whose body is JSON. */
export const JSON_ONLY_ROUTES: readonly string[] = Object.freeze(['/api/services', '/api/portal', '/api/portal/auth/signout']);

export const JSON_ONLY_WORDS = 'This address takes JSON only (Content-Type: application/json).';

/** The essence alone, so `application/json; charset=utf-8` passes and `text/plain; application/json` does not. */
export function isJsonContentType(header: unknown): boolean {
    return typeof header === 'string' && header.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

// One line a minute for the whole process, with how many it stands for: a flood must not become a flood of lines.
const LOG_EVERY_MS = 60_000;
let lastLog = 0;
let refused = 0;

/** Answers 415 in words to anything but application/json. */
export function jsonOnly(req: Request, res: Response, next: NextFunction): void {
    if (isJsonContentType(req.headers['content-type'])) { next(); return; }
    refused += 1;
    const now = Date.now();
    if (now - lastLog >= LOG_EVERY_MS) {
        lastLog = now;
        log.warn('a body that is not JSON refused', { path: req.path, site: req.headers['sec-fetch-site'], refused });
        refused = 0;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(415).json({ success: false, code: 'JSON_ONLY', message: JSON_ONLY_WORDS });
}
