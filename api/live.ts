// GET /api/live: the live relay's door. One Server-Sent Events stream per tab carries the org's signals from our own
// server, so no browser needs a Supabase key to hear them. Mounted in server.ts after the security headers and the
// request log (both still apply) and ahead of the global /api limiter, with its own limiter.
//
// In order, and the door grows no gate of its own:
//   0. the header: without `X-MyRSI-Live: 1` → 400 (a cross-origin page cannot add it without a preflight, and the door
//      answers none, so no other page can open a stream on a member's cookie and fill their caps);
//   1. the window, from the cached settings read: closed and the caller does not pass → 503 with the closed answer, before
//      any org lookup. The pause leaves streams alone (reads go on);
//   2. admission: the dispatcher's own (lib/live/admit.ts admitMember), the token from the session cookie alone (sessionTokenOf);
//      a refusal answers what the dispatcher answers;
//   3. the verdict: base always, staff when joinsStaffChannel says so (lib/liveWire.ts), decided here on the server;
//   4. the caps (the hub): a refusal is 503 with Retry-After, evicting nobody;
//   5. 200, the event-stream headers, flushed at once, then `ready`.
// Tenant hosts only: 404 anywhere else.

import type { Request, Response } from 'express';
import * as db from '../lib/db.js';
import { resolveContext } from '../lib/context.js';
import { getClientIp } from '../lib/clientIp.js';
import { abuseKeyOf } from '../lib/abuseBlackhole.js';
import { platformHostOf } from '../lib/platformHost.js';
import { passesMaintenance } from '../lib/maintenanceAdmin.js';
import { closedRefusal, maintenancePhase } from '../lib/maintenanceWindow.js';
import { log as baseLog } from '../lib/log.js';
import { readRequestToken } from './tenantAuth.js';
import { admitMember, type LiveAdmission } from '../lib/live/admit.js';
import { installLiveRecheck, rejudge } from '../lib/live/recheck.js';
import type { RequestContext } from '../lib/context.js';
import { liveHub, type LiveHub, type LiveSink } from '../lib/live/hub.js';
import { LIVE_HEADER, LIVE_HEADER_VALUE, LIVE_NOT_FOUND_WORDS, LIVE_RETRY_AFTER_S } from '../lib/liveWire.js';
import { requestHostOf } from '../lib/requestHost.js';

const log = baseLog.child({ module: 'api.live' });

// Re-judging (lib/live/recheck.ts): the minute pass, the board pass and the phase tick, registered on the process's hub.
// Registering starts no timer: they start with the first stream.
installLiveRecheck(liveHub);

/** The stream's headers. `no-transform` keeps compression() off it; no Access-Control-Allow-Origin, ever. */
export const LIVE_RESPONSE_HEADERS: Readonly<Record<string, string>> = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
};

/** The hub's view of an Express response. */
export function sinkOf(req: Request, res: Response): LiveSink {
    return {
        begin() {
            res.status(200);
            for (const [k, v] of Object.entries(LIVE_RESPONSE_HEADERS)) res.setHeader(k, v);
            res.removeHeader('Content-Length');
            req.socket?.setNoDelay?.(true);
            req.socket?.setKeepAlive?.(true);
            res.flushHeaders();
        },
        write: (chunk) => res.write(chunk),
        end: () => { res.end(); },
        get writableLength() { return res.writableLength ?? 0; },
        onDrain: (cb) => { res.on('drain', cb); },
        onClose: (cb) => { res.on('close', cb); },
    };
}

/** What the door's common steps hand on: an admitted member of a tenant org, and whether they pass the window. */
export interface LiveDoorPass {
    ctx: RequestContext & { type: 'TENANT'; organizationId: string };
    token: string | undefined;
    actorIp: string | undefined;
    passesWindow: boolean;
    admission: LiveAdmission;
    /** The hub's judgement sequence, taken before the admission's reads (the stream's first verdict). */
    judgementSeq: number;
    /** Whether the caller went away while the door was admitting (watched from before the first read). */
    gone: () => boolean;
}

/** Watch for the caller leaving from now on: a socket closed while the door admits is never opened into the hub. */
function watchGone(req: Request, res: Response): () => boolean {
    let closed = false;
    res.on('close', () => { closed = true; });
    return () => closed || res.destroyed || res.writableEnded || req.socket?.destroyed === true;
}

/**
 * The door's common steps, for the org stream and the board stream alike (the method, the header, tenant hosts only, a
 * draining process, the window, admission). Answers the refusal itself and returns null; otherwise hands on the pass.
 */
export async function liveDoorSteps(req: Request, res: Response, hub: LiveHub): Promise<LiveDoorPass | null> {
    res.setHeader('Cache-Control', 'no-store');
    const gone = watchGone(req, res);

    // A stream is a GET; a HEAD would hold a slot and carry nothing.
    if (req.method !== 'GET') {
        res.status(405).json({ message: 'Method not allowed' });
        return null;
    }

    // 0. The header.
    if (req.headers[LIVE_HEADER] !== LIVE_HEADER_VALUE) {
        res.status(400).json({ message: 'Bad request' });
        return null;
    }

    // Tenant hosts only: the landing page and the portal are told by the host alone (reads nothing).
    if (platformHostOf(requestHostOf(req)) !== null) {
        res.status(404).json({ message: LIVE_NOT_FOUND_WORDS });
        return null;
    }

    // A draining process turns the open away before any read: the caller comes back to the next process.
    if (hub.isDraining) {
        res.setHeader('Retry-After', String(LIVE_RETRY_AFTER_S));
        res.status(503).json({ message: 'Restarting. Try again shortly.', code: 'LIVE_DRAINING' });
        return null;
    }

    // 1. The window, from the cached settings read (never throws; it keeps the last known window through a failure).
    const token = readRequestToken(req);
    const settings = await db.getPlatformSettings();
    const nowMs = Date.now();
    const passesWindow = await passesMaintenance(token);
    if (maintenancePhase(settings, nowMs) === 'closed' && !passesWindow) {
        res.status(503).json(closedRefusal(settings, nowMs));
        return null;
    }

    // The judgement's sequence before its reads: a cut that begins after it, and so may have missed this stream, is seen
    // at the open (openLiveStream).
    const judgementSeq = hub.beginJudgement();
    const ctx = await resolveContext(req);
    if (ctx.type !== 'TENANT' || !ctx.organizationId) {
        res.status(404).json({ message: LIVE_NOT_FOUND_WORDS });
        return null;
    }

    // 2 and 3. Admission and the verdict.
    const actorIp = getClientIp(req);
    const admission = await admitMember({ ctx, token, actorIp });
    if (!admission.ok) {
        res.status(admission.status).json(admission.body);
        return null;
    }
    return { ctx: ctx as LiveDoorPass['ctx'], token, actorIp, passesWindow, admission, judgementSeq, gone };
}

/**
 * Steps 4 and 5: the caps, then the stream. A board stream (`operationId`) carries no staff signal and is found by its
 * operation. A cap refuses with 503 and Retry-After, evicting nobody. A caller who left while the door admitted holds
 * nothing. A cut that began while the admission ran found no stream to judge, so the admission may have read before it:
 * the stream opens with no staff signals (a board stream: no board delta) and is judged again at once, and that judgement
 * (the newest begun) gives them, with its one `resync`. A sign-out or revoke in that time ends the stream at the open
 * (hub.open).
 */
export function openLiveStream(req: Request, res: Response, hub: LiveHub, pass: LiveDoorPass, operationId?: string): void {
    const { ctx, admission, actorIp, passesWindow } = pass;
    if (pass.gone()) return;
    // Asked BEFORE the open, never after: no staff signal or board delta reaches the stream on a verdict a cut has passed.
    const cut = hub.cutSince(pass.judgementSeq, ctx.organizationId, !!operationId);
    const opened = hub.open({
        orgId: ctx.organizationId,
        memberId: admission.user.id,
        sessionIssuedAtMs: admission.sessionIssuedAtMs,
        expiresAtMs: admission.expiresAtMs,
        // One key per holder, as the abuse tracker and the limiters keep it: an IPv6 address by its /56.
        address: actorIp ? abuseKeyOf(actorIp) : 'unknown',
        staff: operationId || cut ? false : admission.staff,
        // The request board's news (lib/liveWire.ts REQUEST_BOARD_EVENTS) by the same rule as staff: a cut since the admission
        // gives it only from the judgement at the open on.
        requestBoard: operationId || cut ? false : admission.requestBoard,
        // A request's own news (REQUEST_ADDRESSED_EVENTS) for a request the member crews: the same rule.
        requestCrew: operationId || cut ? false : admission.requestCrew,
        passesWindow,
        // One Discord identity is bounded across every org it joined, and a Client's stream has a small share and makes way
        // for a member's at a cap. A Client role that cannot be placed counts as a Client (it fails closed).
        identity: admission.user.discordId || null,
        client: admission.clientRoleId === null || admission.user.roleId === admission.clientRoleId,
        verdictSeq: pass.judgementSeq,
        ...(operationId ? { operationId, boardQuiet: cut } : {}),
    }, sinkOf(req, res));
    if (opened.ok && cut) {
        void rejudge([opened.stream], { boards: true }, hub).catch(() => undefined);
    }
    if (!opened.ok) {
        log.warn('live stream refused by a cap', { reason: opened.reason, organizationId: ctx.organizationId, userId: admission.user.id });
        res.setHeader('Retry-After', String(LIVE_RETRY_AFTER_S));
        res.status(503).json(opened.reason === 'draining'
            ? { message: 'Restarting. Try again shortly.', code: 'LIVE_DRAINING' }
            : { message: 'Too many live connections. Try again shortly.', code: 'LIVE_CAPPED' });
    }
}

/** The door. `hub` is the process's own outside the tests. */
export async function handleLive(req: Request, res: Response, hub: LiveHub = liveHub): Promise<void> {
    const pass = await liveDoorSteps(req, res, hub);
    if (pass) openLiveStream(req, res, hub, pass);
}

export default handleLive;
