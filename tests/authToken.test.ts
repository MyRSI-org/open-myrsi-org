import { describe, it, expect, vi, afterEach } from 'vitest';
import { signToken, verifyToken, signAdminSetupToken, verifyAdminSetupToken, issueRsiVerification, verifyRsiCodeToken, SETUP_TOKEN_LIFETIME_MS, evaluateSessionRevocation, instantMicros, tokenMemberBinding } from '../lib/auth';

afterEach(() => { vi.useRealTimers(); });

// Pins the session-token hardening: signature verification, the purpose
// domain-separation guard, post-parse schema validation, and the dropped roleId.
describe('session token (lib/auth)', () => {
    it('round-trips a valid token, surfacing only { userId, memberCreatedAt, exp }', () => {
        const decoded = verifyToken(signToken({ userId: 42, memberCreatedAt: '2026-01-01T00:00:00+00:00' }));
        expect(decoded).toEqual({ userId: 42, memberCreatedAt: '2026-01-01T00:00:00+00:00', exp: expect.any(Number) });
        // roleId was removed from the payload — it must never resurface.
        expect((decoded as Record<string, unknown> | null)?.roleId).toBeUndefined();
    });

    it('rejects a malformed token shape', () => {
        expect(verifyToken(undefined)).toBeNull();
        expect(verifyToken('no-dot')).toBeNull();
        expect(verifyToken('a.b.c')).toBeNull();
    });

    it('rejects a tampered signature', () => {
        const [data] = signToken({ userId: 42, memberCreatedAt: '2026-01-01T00:00:00+00:00' }).split('.');
        expect(verifyToken(`${data}.deadbeef`)).toBeNull();
    });

    it('rejects a forged payload (signature no longer matches)', () => {
        const [, sig] = signToken({ userId: 42, memberCreatedAt: '2026-01-01T00:00:00+00:00' }).split('.');
        const forged = Buffer.from(JSON.stringify({ userId: 999, exp: Date.now() + 1e6 })).toString('base64');
        expect(verifyToken(`${forged}.${sig}`)).toBeNull();
    });

    it('rejects a correctly-signed token whose userId is not a number (schema validation)', () => {
        // The signature is valid, but the payload shape is hostile — must not pass.
        const t = signToken({ userId: 'evil' as unknown as number, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        expect(verifyToken(t)).toBeNull();
    });
});

// The admin_setup token must be non-deterministic (random jti) so it isn't a
// byte-for-byte replayable constant for a fixed (org, discordId) within its window.
describe('admin_setup token (lib/auth)', () => {
    it('issues a DIFFERENT token each time for the same (org, discordId) — jti nonce', () => {
        const a = signAdminSetupToken('org-1', 'discord-1');
        const b = signAdminSetupToken('org-1', 'discord-1');
        expect(a).not.toBe(b);
    });

    it('still verifies to the bound org + identity', () => {
        const t = signAdminSetupToken('org-1', 'discord-1');
        expect(verifyAdminSetupToken(t)).toMatchObject({ purpose: 'admin_setup', organizationId: 'org-1', discordId: 'discord-1' });
    });

    it('is NOT accepted as a session token (purpose domain separation)', () => {
        expect(verifyToken(signAdminSetupToken('org-1', 'discord-1'))).toBeNull();
    });

    // The claim code is CONSUMED at the wizard's CLAIM step, before any user row
    // exists, and the RSI bio edit that follows runs on the rsiCodeToken's
    // 60-minute clock. A shorter admin token let an admin pass the RSI check and
    // then fail at finalize with the code already gone. One clock for the founding
    // journey: the two lifetimes are EQUAL.
    it('lives 60 minutes — the same clock as the rsiCodeToken it travels with', () => {
        expect(SETUP_TOKEN_LIFETIME_MS).toBe(60 * 60 * 1000);
        const before = Date.now();
        const admin = verifyAdminSetupToken(signAdminSetupToken('org-1', 'discord-1'));
        const rsi = verifyRsiCodeToken(issueRsiVerification('discord-1', 'org-1').token, 'discord-1', 'org-1');
        const after = Date.now();
        expect(admin?.exp).toBeGreaterThanOrEqual(before + SETUP_TOKEN_LIFETIME_MS);
        expect(admin?.exp).toBeLessThanOrEqual(after + SETUP_TOKEN_LIFETIME_MS);
        // Issued within the same tick window, the two expiries differ by no more than the clock skew.
        expect(Math.abs((admin?.exp ?? 0) - (rsi?.exp ?? 0))).toBeLessThanOrEqual(after - before + 1);
    });

    // The VALUE of exp above says nothing about whether a stale token is REFUSED. These
    // walk the clock past it. Kill: drop the `Date.now() > payload.exp` check in
    // verifyAdminSetupToken (or verifyRsiCodeToken) — a founder's hour-old admin token
    // would then grant Admin at finalize forever.
    it('a stale admin_setup token is null at 60 min + 1 ms, and its travelling rsiCodeToken expires on the same tick', () => {
        vi.useFakeTimers();
        const admin = signAdminSetupToken('org-1', 'discord-1');
        const rsi = issueRsiVerification('discord-1', 'org-1').token;
        vi.advanceTimersByTime(SETUP_TOKEN_LIFETIME_MS - 1);
        expect(verifyAdminSetupToken(admin)).not.toBeNull();
        expect(verifyRsiCodeToken(rsi, 'discord-1', 'org-1')).not.toBeNull();
        vi.advanceTimersByTime(2);
        expect(verifyAdminSetupToken(admin)).toBeNull();
        expect(verifyRsiCodeToken(rsi, 'discord-1', 'org-1')).toBeNull();
    });
});

// A token carrying the row's creation time names that row; one signed before tokens carried it (v15's) names a row made no later
// than it was issued (exp minus the 7-day lifetime).
describe('the member row a token names (lib/auth tokenMemberBinding)', () => {
    it('the creation time when the token carries one; otherwise its issue time, as the newest the row may be', () => {
        expect(tokenMemberBinding({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00', exp: Date.parse('2026-12-05T08:00:00Z') }))
            .toEqual({ memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        expect(tokenMemberBinding({ userId: 5, exp: Date.parse('2026-12-05T08:00:00Z') })).toEqual({ bornBy: '2026-11-28T08:00:00.000Z' });
        expect(tokenMemberBinding({ userId: 5, exp: Number.NaN })).toEqual({ bornBy: null });
    });
});

// Security stage 3 LOW 6: session revocation compares times as instants. As text, a watermark compared rightly only while it
// was spelled in UTC with three fractional digits; Postgres hands back six, and an offset other than UTC reordered everything.
// Kill: evaluateSessionRevocation back to comparing toISOString() with the watermark as strings (the first two cases go red).
describe('session revocation compares instants (lib/auth evaluateSessionRevocation)', () => {
    const issued = new Date('2026-11-28T12:30:00.000Z');

    it('a watermark in another zone: 14:00 at +02:00 is 12:00 UTC, so a session issued at 12:30 UTC lives', () => {
        expect(evaluateSessionRevocation(issued, { tokensValidFrom: '2026-11-28T14:00:00.000+02:00' })).toEqual({ revoked: false });
        expect(evaluateSessionRevocation(issued, { forceLogoutTimestamp: '2026-11-28T14:00:00+02:00' })).toEqual({ revoked: false });
        expect(evaluateSessionRevocation(issued, { tokensValidFrom: '2026-11-28T15:00:00+02:00' })).toEqual({ revoked: true, reason: 'user_revoked' });
    });

    it('a watermark with six fractional digits, in the same millisecond as the issue and after it, revokes', () => {
        expect(evaluateSessionRevocation(issued, { tokensValidFrom: '2026-11-28T12:30:00.000456+00:00' })).toEqual({ revoked: true, reason: 'user_revoked' });
        expect(evaluateSessionRevocation(issued, { forceLogoutTimestamp: '2026-11-28T12:30:00.000456+00:00' })).toEqual({ revoked: true, reason: 'force_logout' });
        expect(evaluateSessionRevocation(issued, { tokensValidFrom: '2026-11-28T12:30:00+00:00' })).toEqual({ revoked: false });
    });

    it('a watermark that is set but is not a time revokes (fail closed); none set revokes nothing', () => {
        expect(evaluateSessionRevocation(issued, { tokensValidFrom: 'not a time' })).toEqual({ revoked: true, reason: 'user_revoked' });
        expect(evaluateSessionRevocation(issued, { tokensValidFrom: null, forceLogoutTimestamp: null })).toEqual({ revoked: false });
    });

    it('reads Postgres\'s and JavaScript\'s spellings alike', () => {
        expect(instantMicros('2026-11-28T12:30:00.123456+00:00')).toBe(Date.parse('2026-11-28T12:30:00Z') * 1000 + 123456);
        expect(instantMicros('2026-11-28 14:30:00.123456+02')).toBe(Date.parse('2026-11-28T12:30:00Z') * 1000 + 123456);
        expect(instantMicros('2026-11-28T12:30:00.123Z')).toBe(Date.parse('2026-11-28T12:30:00.123Z') * 1000);
        expect(instantMicros('2026-11-28T12:30:00')).toBeNull();
        expect(instantMicros(undefined)).toBeNull();
    });
});
