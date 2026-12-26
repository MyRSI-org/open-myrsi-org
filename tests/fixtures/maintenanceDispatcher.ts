// Shared by maintenancePauseGate and maintenanceCloseGate: what a caller is, the window, and the mock response.
export const ORG = 'org-1';
export const OTHER_ORG = 'org-2';
export const OPERATOR_UID = 'operator-uid';
/** ADMIN_DISCORD_ID in these suites: the owner, signed in to an org as himself. */
export const OWNER_DISCORD_ID = '111111111111111111';

/** A Supabase access token shape: three parts, the middle one the claims. Unsigned; the auth call is what proves it. */
export const jwtClaiming = (sub: string): string => `h.${Buffer.from(JSON.stringify({ sub, iat: 1 })).toString('base64url')}.s`;

const HOUR = 3_600_000;

/** A window relative to now, in the stored shape, so the phase comes from the clock as it does in production. */
export function storedWindow(phase: 'announced' | 'paused' | 'closed', over: Record<string, unknown> = {}): Record<string, unknown> {
    const now = Date.now();
    const offset = { announced: 2 * HOUR, paused: -HOUR, closed: -3 * HOUR }[phase];
    return {
        v: 1,
        id: 'win-1',
        rev: 3,
        notice_id: 'notice-9',
        scope: 'platform_wide',
        pause_at: new Date(now + offset).toISOString(),
        close_at: new Date(now + offset + 2 * HOUR).toISOString(),
        expected_end: new Date(now + offset + 4 * HOUR).toISOString(),
        first_expected_end: new Date(now + offset + 4 * HOUR).toISOString(),
        paused_at: null,
        closed_at: null,
        title: 'Moving the database',
        still_works: 'Nothing else changes.',
        update: null,
        created_at: new Date(now - 24 * HOUR).toISOString(),
        created_by: OPERATOR_UID,
        ...over,
    };
}

export function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
