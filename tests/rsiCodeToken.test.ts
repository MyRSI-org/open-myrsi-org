import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { issueRsiVerification, verifyRsiCodeToken, signRsiCodeToken, verifyToken, signToken } from '../lib/auth';

afterEach(() => { vi.useRealTimers(); });

/**
 * The RSI ownership-proof code must be SERVER-issued (crypto-random, identity-bound,
 * signed) and verified server-side against the token's nonce; never a client-chosen
 * value an attacker could pick from the victim's RSI page.
 */
describe('RSI verification code token', () => {
    it('issues a distinct crypto-random code each time, with a verifying token', () => {
        const a = issueRsiVerification('discord-1', 'org-1');
        const b = issueRsiVerification('discord-1', 'org-1');
        expect(a.code).not.toBe(b.code);
        expect(a.code).toMatch(/^RSI-[0-9A-F]+$/);
        expect(verifyRsiCodeToken(a.token, 'discord-1', 'org-1')?.nonce).toBe(a.code);
    });

    it('binds the token to the OAuth\'d Discord identity', () => {
        const { token } = issueRsiVerification('discord-1', 'org-1');
        expect(verifyRsiCodeToken(token, 'discord-1', 'org-1')).not.toBeNull();
        expect(verifyRsiCodeToken(token, 'discord-2', 'org-1')).toBeNull(); // wrong identity
    });

    it('rejects a tampered or missing token', () => {
        const { token } = issueRsiVerification('discord-1', 'org-1');
        const [data] = token.split('.');
        expect(verifyRsiCodeToken(`${data}.deadbeef`, 'discord-1', 'org-1')).toBeNull();
        expect(verifyRsiCodeToken(undefined, 'discord-1', 'org-1')).toBeNull();
    });

    it('expires: valid at 60 min − 1 ms, null at 60 min + 1 ms (the bio-edit clock)', () => {
        // Kill: drop the `Date.now() > payload.exp` check in verifyRsiCodeToken — an
        // expired token would then be accepted by check_rsi, claim_org and finalize forever.
        vi.useFakeTimers();
        const { token } = issueRsiVerification('discord-1', 'org-1');
        vi.advanceTimersByTime(60 * 60 * 1000 - 1);
        expect(verifyRsiCodeToken(token, 'discord-1', 'org-1')).not.toBeNull();
        vi.advanceTimersByTime(2);
        expect(verifyRsiCodeToken(token, 'discord-1', 'org-1')).toBeNull();
    });

    it('a forged, far-future exp does not rescue a token: the signature covers it', () => {
        const { token } = issueRsiVerification('discord-1', 'org-1');
        const [data, sig] = token.split('.');
        const payload = JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as Record<string, unknown>;
        const forged = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 365 * 24 * 60 * 60 * 1000 })).toString('base64');
        expect(verifyRsiCodeToken(`${forged}.${sig}`, 'discord-1', 'org-1')).toBeNull();
    });

    it('is domain-separated from session tokens (neither accepted as the other)', () => {
        expect(verifyToken(signRsiCodeToken('d', 'org-1', 'RSI-AB'))).toBeNull();
        expect(verifyRsiCodeToken(signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' }), 'd', 'org-1')).toBeNull();
    });

    it('finalize_setup verifies via the server token, not the client code', () => {
        const src = readFileSync(join(process.cwd(), 'api/actions/auth.ts'), 'utf8');
        expect(src).toContain('verifyRsiCodeToken(payload.rsiCodeToken');
    });
});
