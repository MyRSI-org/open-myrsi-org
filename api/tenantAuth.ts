// Shared tenant request-authentication primitives.
//
// The tenant image-upload endpoint (api/orgUpload.ts) is served OUTSIDE the RPC
// dispatcher (it takes raw image bytes, not a JSON action), so it cannot ride the
// dispatcher's handler. It runs the dispatcher's OWN admission (lib/live/admit.ts, extracted
// once for every door: the browser's RPC, the Discord bot, the live stream and this): resolve
// the session token → verify (our own signed token, and no other) → load the user → enforce
// session revocation → tenant isolation → office grants → the org ban gate.
// tests/tenantAuth.test.ts pins the behaviour.

import { Request } from 'express';
import type { RequestContext } from '../lib/context.js';
import { getClientIp } from '../lib/clientIp.js';
import { sessionTokenOf } from '../lib/sessionCookie.js';
import { admitResolvedMember, identifySession, type AuthedUser } from '../lib/live/admit.js';
import { requestHostOf } from '../lib/requestHost.js';

/** The authenticated member shape (lib/live/admit.ts infers it from the db layer). */
export type { AuthedUser };

export type TenantAuthResult =
    | { ok: true; user: AuthedUser }
    | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Resolve the session token exactly as the dispatcher does: the HttpOnly session cookie, and nothing else
 * (lib/sessionCookie.ts sessionTokenOf; an Authorization header is never a session). Undefined when there is none.
 */
export function readRequestToken(req: Request): string | undefined {
    return sessionTokenOf(req.headers);
}

/**
 * STRICT same-origin CSRF check. Unlike checkPortalOrigin (which additionally allowlists the platform apex +
 * `manage.` host), this permits ONLY originHost === requestHost — the correct posture for a tenant endpoint that must
 * never accept a cross-subdomain POST (from `manage.*`, the apex, or another tenant). The session is the cookie
 * alone, which the browser sends for whoever asked, and every browser names the Origin of a POST, so a request with
 * no Origin is refused unless the browser's own mark says same-origin. An Authorization header earns nothing here, as
 * it authenticates nothing. Returns null when allowed, else a reason.
 */
export function checkSameOrigin(req: Request): string | null {
    const origin = req.headers['origin'] as string | undefined;
    if (!origin) {
        if (req.headers['sec-fetch-site'] === 'same-origin') return null;
        return 'Missing Origin header';
    }
    let originHost: string;
    try {
        originHost = new URL(origin).hostname.toLowerCase();
    } catch {
        return 'Invalid Origin header';
    }
    const rawHost = requestHostOf(req);
    const host = rawHost.split(':')[0].toLowerCase();
    if (!host) return null;
    if (originHost === host) return null;
    return `Cross-site request blocked (Origin: ${originHost}, Host: ${host})`;
}

/**
 * Authenticate a request against a resolved TENANT context with the dispatcher's own admission (lib/live/admit.ts, one
 * implementation for every door): who the session is (identifySession: our token and both revocation watermarks, since
 * this path runs no pre-context force-logout block), then admitResolvedMember (tenant isolation, the live office grants, the org ban gate). The SAME
 * securityAudit events on denial. Returns the resolved member, or a { status, body } the caller sends verbatim.
 *
 * The org's suspension and plan lock are not judged here, as they never were on this path (the upload's own gate).
 */
export async function authenticateTenantRequest(
    req: Request,
    ctx: RequestContext,
    opts: { auditAction?: string } = {},
): Promise<TenantAuthResult> {
    const action = opts.auditAction ?? 'org:request';
    const actorIp = getClientIp(req);

    const identity = await identifySession({
        token: readRequestToken(req), ctx, actorIp, action, watermark: 'read',
    });
    if (!identity.ok) return { ok: false, status: identity.status, body: identity.body };

    const admitted = await admitResolvedMember({
        ctx, user: identity.user, actorIp, action, banExempt: false, enforcement: 'skip',
    });
    if (!admitted.ok) return { ok: false, status: admitted.status, body: admitted.body };
    return { ok: true, user: admitted.user };
}
