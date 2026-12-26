import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { perUserActionLimiter, PER_USER_ACTION_LIMIT, prunePerUserActionBuckets } from '../api/services';

/**
 * A per-USER action cap (in addition to the per-IP global limiter) so one
 * authenticated identity can't spam write/broadcast/delete actions across rotating
 * IPs, and the dispatcher enforces it with a 429.
 */
beforeEach(() => perUserActionLimiter._reset());

describe('per-user action limiter', () => {
    it('caps a single user at PER_USER_ACTION_LIMIT/min, independent per user', () => {
        for (let i = 0; i < PER_USER_ACTION_LIMIT; i++) {
            expect(perUserActionLimiter.check('u:1').ok, `call ${i + 1}`).toBe(true);
        }
        expect(perUserActionLimiter.check('u:1').ok).toBe(false);     // capped
        expect(perUserActionLimiter.check('u:2').ok).toBe(true);      // different user unaffected
    });

    it('is wired into the dispatcher: the enforcement guard returns a 429 in proximity', () => {
        const src = readFileSync(join(process.cwd(), 'api/services.ts'), 'utf8');
        expect(src).toContain('perUserActionLimiter.check(`u:');
        // Pin the ACTUAL enforcement block, not just any status(429) (the auth limiter
        // has an unrelated one): the guard on !userActionLimit.ok must return a 429 +
        // the rate_limited audit within its own block.
        const guardIdx = src.indexOf('!userActionLimit.ok');
        expect(guardIdx, 'enforcement guard missing').toBeGreaterThan(-1);
        const guardBlock = src.slice(guardIdx, guardIdx + 400);
        expect(guardBlock).toMatch(/status\(429\)/);
        expect(guardBlock).toContain('ratelimit.user.exceeded');
    });

    it('expired buckets are pruned (never reaches the 50k fail-open ceiling)', () => {
        const t0 = 1_700_000_000_000;
        perUserActionLimiter.check('u:prune-me', t0);
        expect(perUserActionLimiter._bucketCount()).toBe(1);
        const removed = prunePerUserActionBuckets(t0 + 120_000); // past the 60s window
        expect(removed).toBe(1);
        expect(perUserActionLimiter._bucketCount()).toBe(0);
    });
});
