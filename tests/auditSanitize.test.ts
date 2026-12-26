import { describe, it, expect } from 'vitest';
import { sanitizeAuditDetails } from '../lib/auditSanitize';

// Single redaction contract for both durable audit stores. The data-min rule
// forbids Discord ids / secrets / PII in any audit payload; over-redaction is
// acceptable, a leak is not.
describe('sanitizeAuditDetails', () => {
    it('redacts a Discord id — the platform-ban actions audit {discordId} via the backstop', () => {
        const out = sanitizeAuditDetails({ discordId: '123456789012345678', reason: 'ban evasion' });
        expect(out?.discordId).toBe('[redacted]');
        // Non-identifying context is kept so the audit record is still useful.
        expect(out?.reason).toBe('ban evasion');
    });

    it('redacts a snake_case discord_id too', () => {
        const out = sanitizeAuditDetails({ discord_id: '123456789012345678', note: 'x' });
        expect(out?.discord_id).toBe('[redacted]');
    });

    it('redacts secret-shaped keys (key/token/secret/…)', () => {
        const out = sanitizeAuditDetails({ apiKey: 'sk_live_x', webhookSecret: 'y', sessionToken: 'z' });
        expect(out?.apiKey).toBe('[redacted]');
        expect(out?.webhookSecret).toBe('[redacted]');
        expect(out?.sessionToken).toBe('[redacted]');
    });

    it('keeps safe scalars, caps long strings, summarizes objects/arrays', () => {
        const out = sanitizeAuditDetails({ count: 5, ok: true, name: 'org', list: [1, 2, 3], obj: { a: 1 }, big: 'x'.repeat(600) });
        expect(out).toMatchObject({ count: 5, ok: true, name: 'org', list: '[3 items]', obj: '[object]' });
        expect((out?.big as string).length).toBe(500);
    });
});
