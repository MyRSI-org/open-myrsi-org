// The one counted compare for a guessable secret a caller types against one we store: the org's claim code
// (api/actions/auth.ts) and a special operation's code (api/actions/operations.ts).
//
// Misses count per KEY, and a key is one caller on one secret (a Discord identity on an org's claim code, a member on an
// operation): a key that misses `maxMisses` times inside `windowMs` is locked for `lockMs`, and while locked even the right
// secret is refused, so a lock cannot be tested for. One key's misses never change another key's answer, and nothing here
// deletes, replaces or reveals the secret, so a stranger can lock only themselves. The compare is constant-time over digests
// (no timing oracle on a shared prefix), and the caller answers a miss in the same words whatever was typed.
//
// In-memory, single instance, as lib/authRateLimit.ts: a restart forgets every count, which only ever gives a caller their
// tries back. At the key cap, expired keys are dropped first; with every tracked key still live the oldest is dropped (a
// spray of fresh keys can only cost its own oldest entries their count, never lock anyone).
import { createHash, timingSafeEqual } from 'node:crypto';

export interface GuessBoundOptions {
    maxMisses: number;
    /** A miss older than this no longer counts toward the lock. */
    windowMs: number;
    /** How long a key stays locked once it reaches maxMisses. */
    lockMs: number;
    maxKeys?: number;
}

export type GuessVerdict =
    /** The secret matched; the key's misses are forgotten. */
    | { ok: true }
    /** The secret did not match (or there is none). `lockedNow`: this miss locked the key. */
    | { ok: false; locked: false; missesLeft: number; lockedNow: false }
    | { ok: false; locked: true; retryAfterMs: number; lockedNow: boolean };

interface Entry { misses: number; windowStart: number; lockedUntil: number }

export interface GuessBound {
    /**
     * Compares `submitted` with `stored`, counting a miss against `key`. A locked key is refused before the compare. A missing
     * stored secret is a miss (counted), so "no secret" and "wrong secret" read alike.
     */
    attempt(key: string, submitted: string, stored: string | null | undefined, now?: number): GuessVerdict;
    /** Is the key locked now (no attempt counted)? */
    lockedFor(key: string, now?: number): number;
    /** Test-only. */
    _reset(): void;
    _size(): number;
}

/** Constant-time equality over SHA-256 digests (equal length whatever was typed). */
export function secretsEqual(submitted: string, stored: string): boolean {
    const a = createHash('sha256').update(submitted, 'utf8').digest();
    const b = createHash('sha256').update(stored, 'utf8').digest();
    return timingSafeEqual(a, b);
}

export function createGuessBound({ maxMisses, windowMs, lockMs, maxKeys = 20_000 }: GuessBoundOptions): GuessBound {
    const entries = new Map<string, Entry>();
    const live = (e: Entry, now: number) => e.lockedUntil > now || now - e.windowStart < windowMs;
    const room = (now: number) => {
        if (entries.size < maxKeys) return;
        for (const [k, e] of entries) if (!live(e, now)) entries.delete(k);
        while (entries.size >= maxKeys) {
            const oldest = entries.keys().next().value as string;
            entries.delete(oldest);
        }
    };
    const lockedFor = (key: string, now: number): number => {
        const e = entries.get(key);
        return e && e.lockedUntil > now ? e.lockedUntil - now : 0;
    };
    return {
        attempt(key, submitted, stored, now = Date.now()) {
            const wait = lockedFor(key, now);
            if (wait > 0) return { ok: false, locked: true, retryAfterMs: wait, lockedNow: false };
            const match = typeof stored === 'string' && stored.length > 0 && secretsEqual(submitted, stored);
            if (match) {
                entries.delete(key);
                return { ok: true };
            }
            let e = entries.get(key);
            if (!e || now - e.windowStart >= windowMs) {
                if (e) entries.delete(key);
                else room(now);
                e = { misses: 0, windowStart: now, lockedUntil: 0 };
                entries.set(key, e);
            }
            e.misses += 1;
            if (e.misses >= maxMisses) {
                e.lockedUntil = now + lockMs;
                e.misses = 0;
                e.windowStart = now;
                return { ok: false, locked: true, retryAfterMs: lockMs, lockedNow: true };
            }
            return { ok: false, locked: false, missesLeft: maxMisses - e.misses, lockedNow: false };
        },
        lockedFor(key, now = Date.now()) { return lockedFor(key, now); },
        _reset() { entries.clear(); },
        _size() { return entries.size; },
    };
}

/** Minutes, rounded up, for a refusal's words ("Try again in 15 minutes."). */
export function minutesOf(ms: number): number {
    return Math.max(1, Math.ceil(ms / 60_000));
}
