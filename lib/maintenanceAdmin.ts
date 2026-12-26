import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { tokenMemberBinding, verifyToken } from './auth.js';
import { getPlatformSettings, liveMemberRoleId } from './db.js';
import { holdsSystemAdminRole } from './db/clearanceGrant.js';
import { THE_ORG_ID } from './installation.js';
import { log as baseLog } from './log.js';
import { closedRefusal, maintenancePhase, maintenanceScopeOf, pausedRefusal, withinMs, type MaintenanceRefusal } from './maintenanceWindow.js';
import { sessionTokenOf } from './sessionCookie.js';

const log = baseLog.child({ module: 'maintenanceAdmin' });

/** How long the answer may wait on anything but the settings read. A database that is moving must not hold a page. */
export const MAINTENANCE_READ_BOUND_MS = 2_000;

/**
 * Does this caller pass while the site is closed? The one answer: the dispatcher, the read gate, the boot, the live streams and the upload
 * routes all ask here. The Admin role on a live member row passes, and nobody else. It never throws: no token, a read that fails or takes
 * too long, a member who is gone, and the caller is held.
 */
export async function passesMaintenance(token: string | undefined | null): Promise<boolean> {
    if (!token) return false;
    try {
        const decoded = verifyToken(token);
        if (!decoded) return false;
        // The role of the very member the token was signed for.
        return await withinMs((async () => {
            const roleId = await liveMemberRoleId(decoded.userId, tokenMemberBinding(decoded));
            return roleId !== null && holdsSystemAdminRole(THE_ORG_ID, roleId);
        })(), MAINTENANCE_READ_BOUND_MS);
    } catch (e) {
        log.warn('the maintenance pass could not be decided: the caller is held', { err: e });
        return false;
    }
}

/** The session token as the dispatcher reads it: the session cookie alone (lib/sessionCookie.ts sessionTokenOf). */
function requestToken(req: Request): string | undefined {
    return sessionTokenOf(req.headers);
}

/** The portal surface's caller, read as the dispatcher reads it. */
export type PortalHoldToken = (req: Request, res: Response) => Promise<string | null>;

/**
 * A write route outside the dispatcher honours the window: a held caller is refused in the pause and in the close, before
 * the body is parsed. Org uploads are tenant surface (either scope), passed on the tenant session; portal uploads are covered
 * by a platform-wide window and passed on the portal session as `portalToken` reads it, so an access cookie that lapsed is refreshed, never held. A portal hold with no reader passes nobody.
 */
export function holdUploads(surface: 'org' | 'portal', portalToken?: PortalHoldToken): RequestHandler {
    return async (req: Request, res: Response, next: NextFunction) => {
        const settings = await getPlatformSettings();
        const nowMs = Date.now();
        const phase = maintenancePhase(settings, nowMs);
        if (phase !== 'closed' && phase !== 'paused') return next();
        if (surface === 'portal' && maintenanceScopeOf(settings) !== 'platform_wide') return next();
        const token = surface === 'portal' ? (portalToken ? await portalToken(req, res) : null) : requestToken(req);
        if (await passesMaintenance(token)) return next();
        return phase === 'closed'
            ? res.status(503).json(closedRefusal(settings, nowMs))
            : res.status(403).json(pausedRefusal(settings, nowMs));
    };
}

/** A route with no caller to pass (/api/stripe, /api/public): refused in a platform-wide close, before any other read. */
export const holdInPlatformClose: RequestHandler = async (_req: Request, res: Response, next: NextFunction) => {
    const settings = await getPlatformSettings();
    const nowMs = Date.now();
    if (maintenancePhase(settings, nowMs) === 'closed' && maintenanceScopeOf(settings) === 'platform_wide') {
        return res.status(503).json(closedRefusal(settings, nowMs));
    }
    return next();
};

/**
 * The portal dispatcher's answer in a platform-wide close: the refusal for a held customer, null for anyone who goes on. The
 * token is the portal session's access token, refreshed if it had to be.
 */
export async function portalCloseRefusal(token: string | undefined | null): Promise<MaintenanceRefusal | null> {
    const settings = await getPlatformSettings();
    const nowMs = Date.now();
    if (maintenancePhase(settings, nowMs) !== 'closed' || maintenanceScopeOf(settings) !== 'platform_wide') return null;
    return (await passesMaintenance(token)) ? null : closedRefusal(settings, nowMs);
}
