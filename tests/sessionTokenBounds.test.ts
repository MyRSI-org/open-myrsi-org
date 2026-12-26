import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';

// =============================================================================
// Every door reads a session through verifyToken and sessionMember (lib/live/admit.ts: the dispatcher, the reads, the live
// stream, the uploads and the board; the import body and the request allowance through verifyToken).
// =============================================================================

const h = vi.hoisted(() => ({ deleted: true }));
vi.mock('../lib/db.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db.js')>()),
    getUserById: async (id: number, _org?: string, includeDeleted = true) =>
        (h.deleted && !includeDeleted ? null : { id, organizationId: 'org-1', roleId: 3, permissions: [], tokensValidFrom: null }),
}));

const { signToken, verifyToken, TOKEN_CLOCK_SKEW_MS } = await import('../lib/auth');
const { sessionMember } = await import('../lib/live/admit');

const DAY = 24 * 60 * 60 * 1000;
const LIFETIME = 7 * DAY;
function signed(payload: Record<string, unknown>): string {
    // Every session token names its member's row; a case that is about something else carries one.
    const data = Buffer.from(JSON.stringify({ memberCreatedAt: '2026-01-01T00:00:00+00:00', ...payload })).toString('base64');
    return `${data}.${createHmac('sha256', process.env.JWT_SECRET as string).update(data).digest('hex')}`;
}

afterEach(() => { h.deleted = true; });

describe('the expiry upper bound (LOW 1)', () => {
    it('a token we issue verifies; one signed with an expiry past the lifetime plus skew does not, whatever its signature', () => {
        expect(verifyToken(signToken({ userId: 42, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))).toMatchObject({ userId: 42 });
        const now = Date.now();
        expect(verifyToken(signed({ userId: 42, exp: now + LIFETIME + TOKEN_CLOCK_SKEW_MS - 60_000 }))).toMatchObject({ userId: 42 });
        expect(verifyToken(signed({ userId: 42, exp: now + LIFETIME + TOKEN_CLOCK_SKEW_MS + 60_000 }))).toBeNull();
        expect(verifyToken(signed({ userId: 42, exp: now + 10 * 365 * DAY }))).toBeNull();
    });

    it('a non-finite expiry is refused (1e400 parses to Infinity)', () => {
        const data = Buffer.from('{"userId":42,"memberCreatedAt":"2026-01-01T00:00:00+00:00","exp":1e400}').toString('base64');
        const token = `${data}.${createHmac('sha256', process.env.JWT_SECRET as string).update(data).digest('hex')}`;
        expect(verifyToken(token)).toBeNull();
    });

    it('the session door refuses the far-future token (refused, nobody read)', async () => {
        expect(await sessionMember(signed({ userId: 42, exp: Date.now() + 10 * 365 * DAY }))).toEqual({ kind: 'refused' });
    });
});

describe('the deleted mark (LOW 3)', () => {
    it('a member carrying the deleted mark is gone at the session door, with a valid token and no cut-off stamp', async () => {
        expect(await sessionMember(signToken({ userId: 42, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))).toEqual({ kind: 'gone' });
        h.deleted = false;
        expect(await sessionMember(signToken({ userId: 42, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))).toMatchObject({ kind: 'member' });
    });
});
