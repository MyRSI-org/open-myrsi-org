import { describe, it, expect, beforeEach } from 'vitest';
import {
    checkAuthRateLimit,
    pruneAuthRateLimitBuckets,
    _resetAuthRateLimit,
    _authRateLimitBucketCount,
    createRateLimiter,
    aiSummaryLimiter,
    pruneAiSummaryBuckets,
    ipLimiterKey,
} from '../lib/authRateLimit';

const t0 = 1_700_000_000_000; // arbitrary fixed epoch ms

describe('auth rate limit', () => {
    beforeEach(() => {
        _resetAuthRateLimit();
    });

    it('allows the first 10 attempts in a 60s window', () => {
        for (let i = 0; i < 10; i++) {
            const r = checkAuthRateLimit('1.2.3.4', t0 + i * 100);
            expect(r.ok, `attempt ${i + 1} should pass`).toBe(true);
            expect(r.retryAfter).toBe(0);
        }
    });

    it('rejects the 11th attempt with a non-zero retryAfter', () => {
        for (let i = 0; i < 10; i++) checkAuthRateLimit('1.2.3.4', t0 + i * 100);
        const r = checkAuthRateLimit('1.2.3.4', t0 + 11 * 100);
        expect(r.ok).toBe(false);
        expect(r.retryAfter).toBeGreaterThan(0);
        expect(r.retryAfter).toBeLessThanOrEqual(60);
    });

    it('tracks separate IPs independently', () => {
        for (let i = 0; i < 10; i++) checkAuthRateLimit('1.1.1.1', t0 + i);
        // 1.1.1.1 is at the limit; 2.2.2.2 should still pass freely
        const a = checkAuthRateLimit('1.1.1.1', t0 + 11);
        expect(a.ok).toBe(false);
        const b = checkAuthRateLimit('2.2.2.2', t0 + 12);
        expect(b.ok).toBe(true);
    });

    it('resets the counter once the 60s window elapses', () => {
        for (let i = 0; i < 10; i++) checkAuthRateLimit('3.3.3.3', t0 + i);
        const blocked = checkAuthRateLimit('3.3.3.3', t0 + 100);
        expect(blocked.ok).toBe(false);
        // Advance past the window
        const fresh = checkAuthRateLimit('3.3.3.3', t0 + 60_001);
        expect(fresh.ok).toBe(true);
        expect(fresh.retryAfter).toBe(0);
    });

    it('fails open on missing IP', () => {
        // Spray many "unknown" or empty calls; none should ever 429.
        for (let i = 0; i < 50; i++) {
            expect(checkAuthRateLimit('', t0 + i).ok).toBe(true);
            expect(checkAuthRateLimit('unknown', t0 + i).ok).toBe(true);
        }
    });

    it('retryAfter shrinks as the window approaches its end', () => {
        for (let i = 0; i < 10; i++) checkAuthRateLimit('4.4.4.4', t0);
        const early = checkAuthRateLimit('4.4.4.4', t0 + 1_000); // ~59s left
        const late = checkAuthRateLimit('4.4.4.4', t0 + 55_000); // ~5s left
        expect(early.ok).toBe(false);
        expect(late.ok).toBe(false);
        expect(late.retryAfter).toBeLessThan(early.retryAfter);
        expect(late.retryAfter).toBeGreaterThanOrEqual(1); // always >= 1 even if window is about to flip
    });

    it('pruneAuthRateLimitBuckets removes expired buckets only', () => {
        checkAuthRateLimit('a', t0);
        checkAuthRateLimit('b', t0 + 30_000);
        expect(_authRateLimitBucketCount()).toBe(2);
        // 70s after t0: bucket 'a' is expired (window opened at t0, ends t0+60s),
        // bucket 'b' is still inside its window (opened at t0+30s, ends t0+90s).
        const removed = pruneAuthRateLimitBuckets(t0 + 70_000);
        expect(removed).toBe(1);
        expect(_authRateLimitBucketCount()).toBe(1);
    });
});

describe('createRateLimiter factory', () => {
    it('trips at `max` and recovers after `windowMs`', () => {
        const rl = createRateLimiter({ windowMs: 60_000, max: 5 });
        for (let i = 0; i < 5; i++) {
            expect(rl.check('k', t0 + i).ok, `hit ${i + 1}`).toBe(true);
        }
        const blocked = rl.check('k', t0 + 6);
        expect(blocked.ok).toBe(false);
        expect(blocked.retryAfter).toBeGreaterThan(0);
        // Past the window the counter resets.
        const fresh = rl.check('k', t0 + 60_001);
        expect(fresh.ok).toBe(true);
        expect(fresh.retryAfter).toBe(0);
    });

    it('keeps independent buckets per key (no cross-talk between user/IP namespaces)', () => {
        const rl = createRateLimiter({ windowMs: 60_000, max: 5 });
        for (let i = 0; i < 5; i++) rl.check('u:1', t0 + i);
        expect(rl.check('u:1', t0 + 6).ok).toBe(false); // user bucket exhausted
        expect(rl.check('ip:9.9.9.9', t0 + 7).ok).toBe(true); // separate key unaffected
    });

    it('instances are isolated from one another', () => {
        const a = createRateLimiter({ windowMs: 60_000, max: 2 });
        const b = createRateLimiter({ windowMs: 60_000, max: 2 });
        a.check('k', t0); a.check('k', t0 + 1);
        expect(a.check('k', t0 + 2).ok).toBe(false);
        expect(b.check('k', t0 + 2).ok).toBe(true); // b has its own Map
    });

    it('fails open on a blank/unknown key', () => {
        const rl = createRateLimiter({ windowMs: 60_000, max: 2 });
        for (let i = 0; i < 10; i++) {
            expect(rl.check('', t0 + i).ok).toBe(true);
            expect(rl.check('unknown', t0 + i).ok).toBe(true);
        }
    });

    it('a brand-new key at maxBuckets is REFUSED while every tracked window is live (fails closed, never allow-all; 2026-11-03)', () => {
        const rl = createRateLimiter({ windowMs: 60_000, max: 1, maxBuckets: 2 });
        expect(rl.check('a', t0).ok).toBe(true);
        expect(rl.check('b', t0).ok).toBe(true);
        expect(rl._bucketCount()).toBe(2);
        // 'c' is brand-new and the cap is hit with both windows live → refused, not tracked, and again and again.
        for (let i = 0; i < 5; i++) {
            const r = rl.check('c', t0 + 10 + i * 2_000);
            expect(r.ok).toBe(false);
            expect(r.retryAfter).toBeGreaterThan(0);
        }
        expect(rl._bucketCount()).toBe(2);
        // The tracked keys stay limited meanwhile.
        expect(rl.check('a', t0 + 20).ok).toBe(false);
    });

    it('at the cap, an expired bucket makes room: the new key is then tracked and limited like any other', () => {
        const rl = createRateLimiter({ windowMs: 60_000, max: 1, maxBuckets: 2 });
        rl.check('a', t0);
        rl.check('b', t0 + 30_000);
        // 'a' has expired by now; 'b' is live.
        expect(rl.check('c', t0 + 61_000).ok).toBe(true);
        expect(rl._bucketCount()).toBe(2);
        expect(rl.check('c', t0 + 61_001).ok).toBe(false);
    });

    it('at the cap, the refusal names the time until the oldest tracked window ends, never a flat 1 s (2026-11-03 verify)', () => {
        const rl = createRateLimiter({ windowMs: 60_000, max: 10, maxBuckets: 2 });
        rl.check('a', t0);
        rl.check('b', t0 + 10_000);
        expect(rl.check('c', t0 + 20_000)).toEqual({ ok: false, retryAfter: 40 }); // 'a' ends at t0 + 60 s
        // 'a' re-opens at t0 + 61 s; the oldest window is now 'b' (ends t0 + 70 s), not the re-opened 'a' (ends t0 + 121 s).
        expect(rl.check('a', t0 + 61_000).ok).toBe(true);
        expect(rl.check('c', t0 + 61_500)).toEqual({ ok: false, retryAfter: 9 });
    });
});

describe('IP-keyed limiters bucket IPv6 by /56, as the global limiter does (2026-11-03 verify)', () => {
    beforeEach(() => {
        _resetAuthRateLimit();
    });

    it('ipLimiterKey: an IPv6 address by its /56, IPv4 and v4-mapped whole, blank and unknown unchanged', () => {
        expect(ipLimiterKey('2001:db8:0:100::1')).toBe(ipLimiterKey('2001:db8:0:1ff:ffff::2'));
        expect(ipLimiterKey('2001:db8:0:100::1')).not.toBe(ipLimiterKey('2001:db8:0:200::1'));
        expect(ipLimiterKey('1.2.3.4')).toBe('1.2.3.4');
        expect(ipLimiterKey('::ffff:1.2.3.4')).toBe('1.2.3.4');
        expect(ipLimiterKey('')).toBe('');
        expect(ipLimiterKey('unknown')).toBe('unknown');
    });

    it('sign-in: one /56 shares one bucket of 10; the next /56 is its own', () => {
        for (let i = 0; i < 10; i++) expect(checkAuthRateLimit(`2001:db8:0:1${i.toString(16).padStart(2, '0')}::${i + 1}`, t0 + i).ok).toBe(true);
        expect(checkAuthRateLimit('2001:db8:0:1ff::99', t0 + 20).ok).toBe(false);
        expect(checkAuthRateLimit('2001:db8:0:200::1', t0 + 21).ok).toBe(true);
    });

    it('sign-in: a flood of fresh addresses from one /48 cannot fill the cap and lock real users out', () => {
        for (let i = 0; i < 20_000; i++) {
            checkAuthRateLimit(`2001:db8:abcd:${(i % 65_536).toString(16)}:${(i >> 4).toString(16)}::1`, t0 + Math.floor(i / 400));
        }
        expect(_authRateLimitBucketCount()).toBeLessThanOrEqual(256);
        expect(checkAuthRateLimit('2001:db8:1::1', t0 + 100).ok).toBe(true);
        expect(checkAuthRateLimit('203.0.113.7', t0 + 101).ok).toBe(true);
    });
});

describe('aiSummaryLimiter — per-org cap on Gemini-backed generation', () => {
    beforeEach(() => {
        aiSummaryLimiter._reset();
    });

    it('allows 5 generations/min for an org then blocks the 6th', () => {
        for (let i = 0; i < 5; i++) {
            expect(aiSummaryLimiter.check('org-A', t0 + i).ok, `gen ${i + 1}`).toBe(true);
        }
        const blocked = aiSummaryLimiter.check('org-A', t0 + 6);
        expect(blocked.ok).toBe(false);
        expect(blocked.retryAfter).toBeGreaterThan(0);
        expect(blocked.retryAfter).toBeLessThanOrEqual(60);
    });

    it('is keyed per-org — one org hitting the cap does not throttle another', () => {
        for (let i = 0; i < 5; i++) aiSummaryLimiter.check('org-A', t0 + i);
        expect(aiSummaryLimiter.check('org-A', t0 + 6).ok).toBe(false);
        // A different org has its own bucket and is unaffected.
        expect(aiSummaryLimiter.check('org-B', t0 + 7).ok).toBe(true);
    });

    it('recovers after the 60s window and prunes expired buckets', () => {
        for (let i = 0; i < 5; i++) aiSummaryLimiter.check('org-A', t0 + i);
        expect(aiSummaryLimiter.check('org-A', t0 + 8).ok).toBe(false);
        expect(aiSummaryLimiter.check('org-A', t0 + 60_001).ok).toBe(true);
        // Prune drops a bucket whose window has fully elapsed.
        aiSummaryLimiter.check('org-stale', t0);
        const removed = pruneAiSummaryBuckets(t0 + 120_000);
        expect(removed).toBeGreaterThanOrEqual(1);
    });
});
