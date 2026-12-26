import { describe, it, expect } from 'vitest';
import { evaluateSessionRevocation } from '../lib/auth';

// Unit tests for the shared session-revocation helper that the dispatcher
// (api/services.ts), the portal handler, and the read paths (api/query.ts)
// all call — centralised so a revocation check present on one surface can't
// silently be missing on another.

const BEFORE = new Date('2026-06-01T00:00:00.000Z');
const WATERMARK = '2026-06-10T00:00:00.000Z';
const AFTER = new Date('2026-06-15T00:00:00.000Z');

describe('evaluateSessionRevocation', () => {
    it('fails OPEN when issuedAt is null (non-decodable token), even with watermarks set', () => {
        const r = evaluateSessionRevocation(null, { tokensValidFrom: WATERMARK, forceLogoutTimestamp: WATERMARK });
        expect(r.revoked).toBe(false);
    });

    it('no watermarks ⇒ not revoked', () => {
        expect(evaluateSessionRevocation(BEFORE, {}).revoked).toBe(false);
        expect(evaluateSessionRevocation(BEFORE, { tokensValidFrom: null, forceLogoutTimestamp: null }).revoked).toBe(false);
    });

    describe('per-user tokensValidFrom', () => {
        it('issued BEFORE the watermark ⇒ revoked (user_revoked)', () => {
            const r = evaluateSessionRevocation(BEFORE, { tokensValidFrom: WATERMARK });
            expect(r).toEqual({ revoked: true, reason: 'user_revoked' });
        });
        it('issued AFTER the watermark ⇒ not revoked', () => {
            expect(evaluateSessionRevocation(AFTER, { tokensValidFrom: WATERMARK }).revoked).toBe(false);
        });
        it('issued EQUAL to the watermark ⇒ not revoked (strict less-than)', () => {
            expect(evaluateSessionRevocation(new Date(WATERMARK), { tokensValidFrom: WATERMARK }).revoked).toBe(false);
        });
    });

    describe('platform forceLogoutTimestamp', () => {
        it('issued BEFORE the watermark ⇒ revoked (force_logout)', () => {
            const r = evaluateSessionRevocation(BEFORE, { forceLogoutTimestamp: WATERMARK });
            expect(r).toEqual({ revoked: true, reason: 'force_logout' });
        });
        it('issued AFTER the watermark ⇒ not revoked', () => {
            expect(evaluateSessionRevocation(AFTER, { forceLogoutTimestamp: WATERMARK }).revoked).toBe(false);
        });
    });

    it('per-user watermark takes precedence when both would trigger', () => {
        const r = evaluateSessionRevocation(BEFORE, { tokensValidFrom: WATERMARK, forceLogoutTimestamp: WATERMARK });
        expect(r).toEqual({ revoked: true, reason: 'user_revoked' });
    });
});
