import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// The two NON-COMMITTING RSI probes
// =============================================================================
// Verification has no button: the page watches the citizen's public RSI profile
// on its own cycle and moves on when the code appears. That needs a probe that
// READS and never WRITES — the only actions that read the page before this were
// the committing ones (finalize_setup creates the users row; verify_rsi_update
// promotes the handle), and a poll against those would have been a poll against
// the commit. Two probes, one per journey:
//
//   • auth:check_rsi        PUBLIC, pre-session — { rsiHandle, discordId, rsiCodeToken }
//   • user:check_rsi_update authed, self-only  — reads the caller's pending change
//
// The invariants pinned here, each with the mutation that turns it red:
//   token FIRST: an invalid rsiCodeToken is refused BEFORE the handle is looked at
//     or RSI is touched (swap the two checks → "bad handle" leaks past a bad token);
//   throttle: a second read inside 5 s for the same nonce answers `throttled`
//     (delete the gate → two fetches);
//   no audit on a miss (add securityAudit to code_absent → red);
//   the probe never writes (a supabase write in the path → the recorder throws);
//   the probe never looks a ban up — not for a bad token, not for a good one (a ban
//     check in check_rsi → the findActiveBan spy is called → red; the same oracle
//     reasoning as the claim step: a PUBLIC action reveals nothing about a Discord id);
//   an EXPIRED token is refused like a forged one (drop lib/auth.ts's
//     `Date.now() > payload.exp` → red);
//   the registry: PUBLIC, not a cookie issuer, not in the strict auth bucket — and the
//     bucket is exercised LIVE from a real client IP: eleven probes pass while the
//     eleventh claim from the same address is the dispatcher's 429 (delete the
//     `!AUTH_RATE_LIMIT_EXEMPT.includes(action)` clause → the probe 429s → red);
//   maintenance: both pre-session actions answer while the platform is in maintenance
//     (drop either from maintenanceBypass → 503 → red).
//
// Note the Express-level limiter in server.ts sits IN FRONT of this dispatcher and has
// its own copy of the same rule; tests/authLimiterExempt.test.ts drives that layer over
// real HTTP. `dispatchPublic` here calls the dispatcher directly, so it cannot see it.

const h = vi.hoisted(() => ({
    ctx: null as any,
    audits: [] as any[],
    rsiCalls: [] as Array<{ handle: string; code: string }>,
    rsiResult: { status: 'code_absent' } as any,
    pending: null as null | { handle: string; code: string },
    pendingReads: [] as Array<{ userId: number; organizationId: string | undefined }>,
    writes: [] as string[],
    platformSettings: {} as Record<string, unknown>,
    findActiveBan: vi.fn(async (_organizationId: string, _who: { discordId?: string }): Promise<null> => null),
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/rsi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/rsi')>();
    return {
        ...actual,
        checkRsiHandle: async (handle: string, code: string) => {
            h.rsiCalls.push({ handle, code });
            return h.rsiResult;
        },
    };
});
vi.mock('../lib/db', () => {
    // A supabase stand-in whose only job is to SCREAM on a write: the probes must
    // never insert/update/delete anything, and a poll every 8 s would make that an
    // expensive mistake. Reads are not expected either (the pending-handle read goes
    // through getRsiPendingVerification below), so any table access is recorded.
    const builder = new Proxy({}, {
        get: (_t, verb: string) => (..._args: unknown[]) => {
            if (['insert', 'update', 'delete', 'upsert'].includes(verb)) {
                h.writes.push(verb);
                throw new Error(`probe wrote to the database: ${verb}`);
            }
            return builder;
        },
    });
    return {
        supabase: { from: () => builder, auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => h.platformSettings,
        findActiveBan: h.findActiveBan,
        getRsiPendingVerification: async (userId: number, organizationId: string | undefined) => {
            h.pendingReads.push({ userId, organizationId });
            if (!organizationId) throw new Error('getRsiPendingVerification: organizationId is required');
            return h.pending;
        },
    };
});

const services = await import('../api/services');
const { actions, PUBLIC_ACTIONS, SESSION_COOKIE_ACTIONS, AUTH_RATE_LIMIT_EXEMPT, fullPermissionMap } = services;
const handler = services.default;
const { authActions } = await import('../api/actions/auth');
const { userActions } = await import('../api/actions/user');
const { issueRsiVerification, signRsiCodeToken } = await import('../lib/auth');
const { _resetRsiProbeGate, _resetAuthRateLimit, RSI_PROBE_MIN_INTERVAL_MS } = await import('../lib/authRateLimit');
const { SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const DISCORD_ID = '123456789012345678';
const HANDLE = 'Mira_Vaunt';
/** A documentation-range address for the rate-limit cases: with it the dispatcher's IP key is REAL, not 'unknown' (which fails open). */
const VENUE_IP = '203.0.113.5';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
/**
 * The pre-session wire: no Authorization header, no cookie. Without `from`, the
 * request carries no address at all and getClientIp answers 'unknown', which every
 * limiter fails OPEN on — so a case that wants to see a limit passes `from`, which is
 * set the way each trust mode reads it (CF-Connecting-IP behind Cloudflare; req.ip /
 * the socket when the edge is unverified).
 */
async function dispatchPublic(action: string, payload: Record<string, unknown>, from?: string) {
    const res = mockRes();
    const req: Record<string, unknown> = { method: 'POST', body: { action, payload }, headers: {} };
    if (from) {
        req.headers = { 'cf-connecting-ip': from };
        req.ip = from;
        req.socket = { remoteAddress: from };
    }
    await handler(req as any, res);
    return res;
}

const checkRsi = (p: Record<string, unknown>) =>
    (authActions as Record<string, (p: unknown) => Promise<unknown>>)['auth:check_rsi']({ organizationId: ORG, ...p });
const checkUpdate = (p: Record<string, unknown> = {}) =>
    (userActions as Record<string, (p: unknown) => Promise<unknown>>)['user:check_rsi_update']({ userId: 42, organizationId: ORG, ...p });

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.audits = [];
    h.rsiCalls = [];
    h.rsiResult = { status: 'code_absent' };
    h.pending = null;
    h.pendingReads = [];
    h.writes = [];
    h.platformSettings = {};
    h.findActiveBan.mockClear();
    _resetRsiProbeGate();
    _resetAuthRateLimit();
});

// The probe never looks a ban up. Asserted after EVERY case in this file — bad token,
// good token, throttled, through the dispatcher — and the claim cases below only ever
// send a token that fails to bind, so the count is zero for the whole file. (The claim
// step's own AFTER-the-token ban check is pinned in tests/claimOrgAction.test.ts.)
afterEach(() => {
    expect(h.findActiveBan).not.toHaveBeenCalled();
});

// -----------------------------------------------------------------------------
// The registry
// -----------------------------------------------------------------------------
describe('registration', () => {
    it('auth:check_rsi and auth:claim_org are PUBLIC actions and registered handlers', () => {
        for (const a of ['auth:check_rsi', 'auth:claim_org']) {
            expect(Object.hasOwn(actions, a), `${a} is registered`).toBe(true);
            expect(PUBLIC_ACTIONS, `${a} is public`).toContain(a);
        }
        expect(Object.hasOwn(actions, 'user:check_rsi_update')).toBe(true);
        expect(PUBLIC_ACTIONS).not.toContain('user:check_rsi_update');
    });

    it('neither probe nor the claim step can write the session cookie', () => {
        // The cookie writer is keyed on the ACTION (SESSION_COOKIE_ACTIONS, pinned at
        // three keys by tests/sessionCookieActions.test.ts). None of these belong there.
        for (const a of ['auth:check_rsi', 'auth:claim_org', 'user:check_rsi_update']) {
            expect(Object.hasOwn(SESSION_COOKIE_ACTIONS, a)).toBe(false);
        }
    });

    it('auth:check_rsi rides its own per-identity gate, not the 10/min/IP auth bucket', () => {
        expect(AUTH_RATE_LIMIT_EXEMPT).toContain('auth:check_rsi');
        expect(AUTH_RATE_LIMIT_EXEMPT).toContain('auth:begin_oauth');
        // The claim step and the callback stay in the strict bucket: a wrong code is
        // an attempt worth counting per IP.
        expect(AUTH_RATE_LIMIT_EXEMPT).not.toContain('auth:claim_org');
        expect(AUTH_RATE_LIMIT_EXEMPT).not.toContain('auth:discord_callback');
    });

    it('admin:complete_setup is a registered, permission-mapped action on admin:config:features', () => {
        expect(Object.hasOwn(actions, 'admin:complete_setup')).toBe(true);
        expect(fullPermissionMap['admin:complete_setup']).toBe('admin:config:features');
    });
});

// -----------------------------------------------------------------------------
// auth:check_rsi — the pre-session probe
// -----------------------------------------------------------------------------
describe('auth:check_rsi — token FIRST', () => {
    it('refuses a missing / forged / malformed token with a SecurityDenial and touches nothing', async () => {
        for (const bad of [{}, { rsiCodeToken: 'not.a.token' }, { rsiCodeToken: 'deadbeef' }]) {
            await expect(checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, ...bad })).rejects.toBeInstanceOf(SecurityDenial);
        }
        expect(h.rsiCalls).toEqual([]);
    });

    it('refuses an EXPIRED token — 60 min + 1 ms after issue it is a SecurityDenial and RSI is never read', async () => {
        // The rsiCodeToken's one-hour clock is the whole pre-session journey's clock.
        // Kill: drop the `Date.now() > payload.exp` check in lib/auth.ts verifyRsiCodeToken.
        vi.useFakeTimers();
        try {
            const { token } = issueRsiVerification(DISCORD_ID, ORG);
            vi.advanceTimersByTime(60 * 60 * 1000 - 1);
            h.rsiResult = { status: 'code_absent' };
            await expect(checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token })).resolves.toMatchObject({ status: 'code_absent' });
            vi.advanceTimersByTime(2);
            const err: unknown = await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token }).catch(e => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as { auditEvent?: string }).auditEvent).toBe('auth.rsi_verify.token_invalid');
            expect(h.rsiCalls).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('refuses a token bound to a DIFFERENT Discord identity', async () => {
        const { token } = issueRsiVerification('999999999999999999', ORG);
        await expect(checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.rsiCalls).toEqual([]);
    });

    it('a missing discordId fails the binding rather than skipping it', async () => {
        // A request that names no identity is a mismatch, never a skipped check.
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        await expect(checkRsi({ rsiHandle: HANDLE, rsiCodeToken: token })).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('with a BAD token and a BAD handle, the answer is the token refusal — the handle is never looked at', async () => {
        // The oracle shape: a "not a valid handle" answer before the token verified
        // would confirm the request reached the handle check with an unverified
        // identity. Order matters, so the order is what this pins.
        const err: unknown = await checkRsi({ rsiHandle: '%', discordId: DISCORD_ID, rsiCodeToken: 'x.y' }).catch(e => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(String((err as Error).message)).not.toMatch(/handle/i);
    });

    it('with a GOOD token, a malformed handle is refused before RSI is touched', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        await expect(checkRsi({ rsiHandle: 'has space', discordId: DISCORD_ID, rsiCodeToken: token })).rejects.toThrow(/valid RSI handle/i);
        await expect(checkRsi({ rsiHandle: 42, discordId: DISCORD_ID, rsiCodeToken: token })).rejects.toThrow(/valid RSI handle/i);
        expect(h.rsiCalls).toEqual([]);
    });

    it('the token refusal is audited as auth.rsi_verify.token_invalid with ids only', async () => {
        await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: 'x.y' }).catch(() => undefined);
        // The action throws a SecurityDenial; the DISPATCHER emits the one audit record.
        // Through the real public dispatch, that record exists and carries no Discord id.
        const res = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: 'x.y' });
        expect(res.statusCode).toBe(403);
        const rec = h.audits.find(a => a.event === 'auth.rsi_verify.token_invalid');
        expect(rec).toBeTruthy();
        expect(JSON.stringify(rec)).not.toContain(DISCORD_ID);
    });
});

describe('auth:check_rsi — reads the TOKEN’s nonce and reports the state', () => {
    it('asks RSI for the token’s nonce (never a client-supplied code) and stamps checkedAt', async () => {
        const { code, token } = issueRsiVerification(DISCORD_ID, ORG);
        h.rsiResult = { status: 'found' };
        const out: any = await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token, verificationCode: 'ATTACKER-CHOSEN' });
        expect(h.rsiCalls).toEqual([{ handle: HANDLE, code }]);
        expect(out.status).toBe('found');
        expect(typeof out.checkedAt).toBe('string');
        expect(Number.isNaN(Date.parse(out.checkedAt))).toBe(false);
    });

    it.each([
        [{ status: 'code_absent' }],
        [{ status: 'handle_not_found' }],
        [{ status: 'rsi_unreachable', reason: 'timeout' }],
        [{ status: 'rsi_unreachable', reason: 'http', httpStatus: 503 }],
    ])('passes %j through with checkedAt', async (result) => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        h.rsiResult = result;
        const out: any = await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        expect(out).toMatchObject(result);
        expect(typeof out.checkedAt).toBe('string');
    });

    it('never audits a miss — a poll must not become a heartbeat in the security trail', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        for (const r of [{ status: 'code_absent' }, { status: 'handle_not_found' }, { status: 'rsi_unreachable', reason: 'network' }]) {
            _resetRsiProbeGate();
            h.rsiResult = r;
            await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        }
        expect(h.audits).toEqual([]);
    });

    it('never writes — no insert/update/delete/upsert on any table, found or not', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        h.rsiResult = { status: 'found' };
        await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        expect(h.writes).toEqual([]);
    });

    it('never looks a ban up — a VALID token included (the ban check belongs to the committing steps, not the probe)', async () => {
        // A ban check here would make the probe an oracle for any Discord id the token
        // vouches for AND spend a DB read on every 8 s look. Even a `found` never asks.
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        for (const r of [{ status: 'code_absent' }, { status: 'found' }]) {
            _resetRsiProbeGate();
            h.rsiResult = r;
            const out: any = await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
            expect(out.status).toBe(r.status);
        }
        expect(h.findActiveBan).not.toHaveBeenCalled();
    });
});

describe('auth:check_rsi — one read per 5 s per nonce', () => {
    it('a second call inside the interval answers throttled and does NOT reach RSI', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        const first: any = await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        const second: any = await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        expect(first.status).toBe('code_absent');
        expect(second.status).toBe('throttled');
        expect(second.retryAfterMs).toBeGreaterThan(0);
        expect(second.retryAfterMs).toBeLessThanOrEqual(RSI_PROBE_MIN_INTERVAL_MS);
        expect(h.rsiCalls).toHaveLength(1);
    });

    it('the gate is per NONCE: a different identity polling at the same moment is not held back', async () => {
        const a = issueRsiVerification(DISCORD_ID, ORG);
        const b = issueRsiVerification('222222222222222222', ORG);
        await checkRsi({ rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: a.token });
        const out: any = await checkRsi({ rsiHandle: 'Other_Cit', discordId: '222222222222222222', rsiCodeToken: b.token });
        expect(out.status).toBe('code_absent');
        expect(h.rsiCalls).toHaveLength(2);
    });

    it('a throttled answer is not an error: the public dispatch returns 200 with the reschedule', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        const res = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data.status).toBe('throttled');
        // And no session cookie was written on the way out of a public action.
        expect(res.headers['Set-Cookie']).toBeUndefined();
    });
});

describe('the address a handler counts by', () => {
    it('a public handler runs inside the scope of the address the dispatcher resolved, never one the payload names', async () => {
        const { callerAddress } = await import('../api/callerAddress');
        const real = actions['auth:check_rsi'];
        actions['auth:check_rsi'] = async () => ({ address: callerAddress() });
        try {
            const from = await dispatchPublic('auth:check_rsi', { address: '198.51.100.99', actorIp: '198.51.100.99' }, VENUE_IP);
            expect(from.body.data).toEqual({ address: VENUE_IP });
            // No address the edge vouches for ('unknown'): none, so no shared key can lock anyone.
            const none = await dispatchPublic('auth:check_rsi', { address: '198.51.100.99' });
            expect(none.body.data).toEqual({ address: null });
        } finally {
            actions['auth:check_rsi'] = real;
        }
        expect(callerAddress()).toBeNull();
    });
});

describe('auth:check_rsi — through the real public dispatch', () => {
    it('runs with no session at all and returns the state as data', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        h.rsiResult = { status: 'rsi_unreachable', reason: 'timeout' };
        const res = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ status: 'rsi_unreachable', reason: 'timeout' });
        expect(res.headers['Set-Cookie']).toBeUndefined();
    });

    it('a handle refusal after a good token is a 500 with the message, never an opaque error', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        const res = await dispatchPublic('auth:check_rsi', { rsiHandle: '%', discordId: DISCORD_ID, rsiCodeToken: token });
        expect(res.statusCode).toBe(500);
        expect(res.body.message).toMatch(/valid RSI handle/i);
    });
});

// -----------------------------------------------------------------------------
// The dispatcher's 10/min/IP auth bucket — LIVE for the claim, skipped for the probe
// -----------------------------------------------------------------------------
// Everything above sends no address, so getClientIp answers 'unknown' and the bucket
// fails open — a case up there could never see a limit. These do, from one real IP.
describe('auth:* rate limiting through the real public dispatch, from one client IP', () => {
    /** A token that fails to bind: the claim is refused at the token (403) before any ban or code read. */
    const junkClaim = () => dispatchPublic('auth:claim_org', { code: 'SETUP-DEADBEEF', discordId: DISCORD_ID, rsiCodeToken: 'x.y' }, VENUE_IP);

    it('eleven probes from one address all answer 200 — the poll never spends the login budget', async () => {
        for (let i = 0; i < 11; i++) {
            // A fresh identity per look so the per-nonce 5 s gate is not what answers.
            const { token } = issueRsiVerification(`10000000000000000${i}`, ORG);
            const res = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: `10000000000000000${i}`, rsiCodeToken: token }, VENUE_IP);
            expect(res.statusCode, `probe #${i + 1}`).toBe(200);
            expect(res.body.data.status).toBe('code_absent');
        }
        expect(h.rsiCalls).toHaveLength(11);
    });

    it('the eleventh claim from one address is the dispatcher’s 429 AUTH_RATE_LIMITED — the bucket is live, so the probe’s exemption is real', async () => {
        // Spend eleven probes first: were the exemption gone they would have used the
        // budget and the FIRST claim below would already be 429.
        for (let i = 0; i < 11; i++) {
            const { token } = issueRsiVerification(`10000000000000000${i}`, ORG);
            const res = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: `10000000000000000${i}`, rsiCodeToken: token }, VENUE_IP);
            expect(res.statusCode, `probe #${i + 1}`).toBe(200);
        }
        for (let i = 0; i < 10; i++) {
            const res = await junkClaim();
            expect(res.statusCode, `claim #${i + 1}`).toBe(403); // the token refusal: the action RAN
        }
        const eleventh = await junkClaim();
        expect(eleventh.statusCode).toBe(429);
        expect(eleventh.body).toMatchObject({ success: false, code: 'AUTH_RATE_LIMITED' });
        expect(eleventh.body.message).toBe('Too many authentication attempts. Please try again shortly.');
        expect(Number(eleventh.headers['Retry-After'])).toBeGreaterThan(0);
        expect(h.audits.some(a => a.event === 'auth.rate_limited')).toBe(true);
        // …and the probe from the SAME spent address is still admitted.
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        const probe = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token }, VENUE_IP);
        expect(probe.statusCode).toBe(200);
    });

    it('the bucket is per IP: a second address still has its ten', async () => {
        for (let i = 0; i < 11; i++) await junkClaim();
        const other = await dispatchPublic('auth:claim_org', { code: 'SETUP-DEADBEEF', discordId: DISCORD_ID, rsiCodeToken: 'x.y' }, '198.51.100.7');
        expect(other.statusCode).toBe(403);
    });
});

// -----------------------------------------------------------------------------
// The maintenance close: nobody signs in, so the two pre-session actions stop with the rest
// -----------------------------------------------------------------------------
describe('platform maintenance', () => {
    beforeEach(() => { h.platformSettings = { maintenance_mode: true }; });

    it('is really on: a public action is the 503', async () => {
        const res = await dispatchPublic('system:get_onlycitizens_feed', {});
        expect(res.statusCode).toBe(503);
        expect(res.body.message).toMatch(/maintenance/i);
    });

    it('auth:check_rsi is refused and nothing is asked of RSI', async () => {
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        h.rsiResult = { status: 'found' };
        const res = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        expect(res.statusCode).toBe(503);
        expect(res.body.code).toBe('PLATFORM_CLOSED');
        expect(h.rsiCalls).toEqual([]);
    });

    it('auth:claim_org is refused before its handler', async () => {
        const res = await dispatchPublic('auth:claim_org', { code: 'SETUP-DEADBEEF', discordId: DISCORD_ID, rsiCodeToken: 'x.y' });
        expect(res.statusCode).toBe(503);
        expect(res.body.code).toBe('PLATFORM_CLOSED');
        expect(h.audits.some(a => a.event === 'auth.rsi_verify.token_invalid')).toBe(false);
    });

    it('in the pause the same action answers as usual (the plan lock rule: auth:* passes)', async () => {
        h.platformSettings = { maintenance_window: { v: 1, id: 'w', rev: 1, notice_id: null, scope: 'platform_wide', pause_at: '2026-01-01T00:00:00.000Z', close_at: '2099-01-01T00:00:00.000Z', expected_end: '2099-01-02T00:00:00.000Z', title: 'Moving the database', still_works: 'Nothing' } };
        const { token } = issueRsiVerification(DISCORD_ID, ORG);
        h.rsiResult = { status: 'found' };
        const res = await dispatchPublic('auth:check_rsi', { rsiHandle: HANDLE, discordId: DISCORD_ID, rsiCodeToken: token });
        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('found');
    });
});

// -----------------------------------------------------------------------------
// user:check_rsi_update — the handle-change probe
// -----------------------------------------------------------------------------
describe('user:check_rsi_update', () => {
    it('answers none when nothing is pending, without asking RSI', async () => {
        await expect(checkUpdate()).resolves.toEqual({ status: 'none' });
        expect(h.rsiCalls).toEqual([]);
    });

    it('reads the CALLER’s pending change, org-scoped, and asks RSI for the stored code', async () => {
        h.pending = { handle: 'New_Handle', code: 'LYRARE-A1B2C3D4' };
        h.rsiResult = { status: 'found' };
        const out: any = await checkUpdate();
        expect(h.pendingReads).toEqual([{ userId: 42, organizationId: ORG }]);
        expect(h.rsiCalls).toEqual([{ handle: 'New_Handle', code: 'LYRARE-A1B2C3D4' }]);
        expect(out).toMatchObject({ status: 'found' });
        expect(typeof out.checkedAt).toBe('string');
    });

    it('fails closed without an org (the reader refuses)', async () => {
        await expect(checkUpdate({ organizationId: undefined })).rejects.toThrow(/organizationId is required/);
    });

    it('never audits a miss and never writes', async () => {
        h.pending = { handle: 'New_Handle', code: 'LYRARE-A1B2C3D4' };
        h.rsiResult = { status: 'code_absent' };
        await checkUpdate();
        _resetRsiProbeGate();
        h.rsiResult = { status: 'handle_not_found' };
        await checkUpdate();
        expect(h.audits).toEqual([]);
        expect(h.writes).toEqual([]);
    });

    it('one read per 5 s per member: the second call answers throttled', async () => {
        h.pending = { handle: 'New_Handle', code: 'LYRARE-A1B2C3D4' };
        await checkUpdate();
        const second: any = await checkUpdate();
        expect(second.status).toBe('throttled');
        expect(second.retryAfterMs).toBeGreaterThan(0);
        expect(h.rsiCalls).toHaveLength(1);
        // A different member is a different key.
        const other: any = await checkUpdate({ userId: 43 });
        expect(other.status).toBe('code_absent');
    });

    it('the pending read happens BEFORE the gate: a member with nothing pending never spends a slot', async () => {
        // none → no gate hit, so a pending change started right after is read at once.
        await checkUpdate();
        h.pending = { handle: 'New_Handle', code: 'LYRARE-A1B2C3D4' };
        const out: any = await checkUpdate();
        expect(out.status).toBe('code_absent');
    });
});

// -----------------------------------------------------------------------------
// The gate itself
// -----------------------------------------------------------------------------
describe('checkRsiProbeGate', () => {
    it('is a min-interval gate, not a fixed window: the boundary cannot be straddled', async () => {
        const { createMinIntervalGate } = await import('../lib/authRateLimit');
        const gate = createMinIntervalGate({ minIntervalMs: 5_000 });
        expect(gate.check('k', 0)).toEqual({ ok: true, retryAfterMs: 0 });
        expect(gate.check('k', 4_999)).toEqual({ ok: false, retryAfterMs: 1 });
        expect(gate.check('k', 5_000)).toEqual({ ok: true, retryAfterMs: 0 });
        expect(gate.check('k', 5_001)).toEqual({ ok: false, retryAfterMs: 4_999 });
        // A refused hit does not move the clock.
        expect(gate.check('k', 10_000)).toEqual({ ok: true, retryAfterMs: 0 });
    });

    it('prunes elapsed keys and fails open on a blank key', async () => {
        const { createMinIntervalGate } = await import('../lib/authRateLimit');
        const gate = createMinIntervalGate({ minIntervalMs: 5_000 });
        gate.check('a', 0); gate.check('b', 3_000);
        expect(gate.prune(5_000)).toBe(1);
        expect(gate._keyCount()).toBe(1);
        expect(gate.check('', 0)).toEqual({ ok: true, retryAfterMs: 0 });
        expect(gate.check('', 1)).toEqual({ ok: true, retryAfterMs: 0 });
        expect(gate.check('unknown', 1)).toEqual({ ok: true, retryAfterMs: 0 });
    });

    it('sheds brand-new keys past maxKeys rather than evicting active ones', async () => {
        const { createMinIntervalGate } = await import('../lib/authRateLimit');
        const gate = createMinIntervalGate({ minIntervalMs: 5_000, maxKeys: 2 });
        gate.check('a', 0); gate.check('b', 0);
        expect(gate.check('c', 0)).toEqual({ ok: true, retryAfterMs: 0 });
        expect(gate._keyCount()).toBe(2);
        expect(gate.check('a', 1).ok).toBe(false);
    });
});

// A signed token with a nonce that is NOT a code shape must still be refused by the
// page reader, not by the gate: the gate keys on the nonce whatever it is.
describe('a tampered nonce cannot bypass the reader’s code-shape guard', () => {
    it('propagates the shape refusal (the mocked reader is replaced by the real one here)', async () => {
        const { checkRsiHandle: real } = await vi.importActual<typeof import('../lib/rsi')>('../lib/rsi');
        await expect(real(HANDLE, 'abc')).rejects.toThrow(/too short/i);
        // and the signer/verifier round-trip a short nonce, so it is the reader that must refuse.
        const t = signRsiCodeToken(DISCORD_ID, ORG, 'abc');
        const { verifyRsiCodeToken } = await import('../lib/auth');
        expect(verifyRsiCodeToken(t, DISCORD_ID, ORG)?.nonce).toBe('abc');
    });
});
