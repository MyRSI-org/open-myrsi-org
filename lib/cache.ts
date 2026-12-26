
/**
 * Simple in-memory TTL cache for expensive, rarely-changing data.
 * Eliminates thousands of redundant DB round-trips per minute for
 * platform_settings, system_roles, and pricing_tiers.
 *
 * Each key has a generation, moved by every invalidate (of the key, a prefix of it, or the whole cache). A read begun before a
 * write's invalidate is of the old generation: its caller may still take its answer, but nobody who asks after the invalidate
 * joins it, and it may not put its answer back (setIfCurrent).
 */

interface CacheEntry<T> {
    data: T;
    expiresAt: number;
    /** Past expiresAt and up to this, getOrBuild may still answer with it while one rebuild runs (equal to expiresAt: never). */
    staleUntil: number;
}

/** getOrBuild's options: how long past the TTL a value may still answer while it is rebuilt, and which answers are held. */
export interface BuildOptions<T> {
    /** Past the TTL, for this long, the held value answers at once while ONE rebuild runs behind it. 0: a miss waits. */
    staleMs?: number;
    /** Which answers are held: a partial or empty-by-failure answer is handed to its callers and never kept. Default: every one. */
    keep?: (value: T) => boolean;
}

/** Past this many keys (or prefixes) remembered, every key's generation moves at once (a read in flight is then old, and
 *  reads again), and what was remembered is let go. */
const GENERATIONS_KEPT = 10_000;

class MemoryCache {
    private store = new Map<string, CacheEntry<any>>();
    private epoch = 0;
    /** Every key's generation is at least this (a clear, or the remembered keys let go). */
    private floor = 0;
    private keyGenerations = new Map<string, number>();
    private prefixGenerations = new Map<string, number>();
    /** getOrBuild's builds in flight, each with the generation it began at: only a caller at that generation joins it. */
    private building = new Map<string, { generation: number; promise: Promise<unknown> }>();

    get<T>(key: string): T | undefined {
        const entry = this.store.get(key);
        if (!entry) return undefined;
        const now = Date.now();
        if (now > entry.expiresAt) {
            if (now > entry.staleUntil) this.store.delete(key);
            return undefined;
        }
        return entry.data as T;
    }

    set<T>(key: string, data: T, ttlMs: number, staleMs = 0): void {
        const expiresAt = Date.now() + ttlMs;
        this.store.set(key, { data, expiresAt, staleUntil: expiresAt + Math.max(0, staleMs) });
    }

    /**
     * The held value while fresh; else ONE build per key and generation, shared by every caller that arrives while it runs (single
     * flight). Past the TTL but inside `staleMs`, the held value answers at once and one build runs behind it (stale while
     * revalidate); a build that fails there leaves the held value as it was. A write's invalidate drops the held value and moves the
     * generation: nobody after it is answered stale or joins a build begun before it, and that build puts nothing back. A failed
     * build is never held (its callers get its error); nor is an answer `keep` refuses.
     */
    getOrBuild<T>(key: string, ttlMs: number, build: () => Promise<T>, options: BuildOptions<T> = {}): Promise<T> {
        const entry = this.store.get(key);
        const now = Date.now();
        if (entry && now <= entry.expiresAt) return Promise.resolve(entry.data as T);
        const generation = this.generation(key);
        const running = this.building.get(key);
        const joined = running && running.generation === generation ? running.promise as Promise<T> : null;
        if (entry && now <= entry.staleUntil) {
            if (!joined) this.startBuild(key, ttlMs, build, options, generation).catch(() => undefined);
            return Promise.resolve(entry.data as T);
        }
        return joined ?? this.startBuild(key, ttlMs, build, options, generation);
    }

    private startBuild<T>(key: string, ttlMs: number, build: () => Promise<T>, options: BuildOptions<T>, generation: number): Promise<T> {
        const promise = Promise.resolve().then(build).then((value) => {
            if (!options.keep || options.keep(value)) this.setIfCurrent(key, value, ttlMs, generation, options.staleMs);
            return value;
        });
        const mine = { generation, promise };
        this.building.set(key, mine);
        const settle = () => { if (this.building.get(key) === mine) this.building.delete(key); };
        promise.then(settle, settle);
        return promise;
    }

    /** The key's generation now: a read begun at it is current until the key, a prefix of it or the cache is invalidated. */
    generation(key: string): number {
        let g = Math.max(this.floor, this.keyGenerations.get(key) ?? 0);
        for (const [prefix, pg] of this.prefixGenerations) if (pg > g && key.startsWith(prefix)) g = pg;
        return g;
    }

    /** Sets only while the key is still at `generation` (no invalidate since the read began); true when it was set. */
    setIfCurrent<T>(key: string, data: T, ttlMs: number, generation: number, staleMs = 0): boolean {
        if (this.generation(key) !== generation) return false;
        this.set(key, data, ttlMs, staleMs);
        return true;
    }

    /**
     * Every invalidate so far, for a read that learns its key only from its answer (lib/context.ts: the org-by-slug lookup learns
     * the org's id): taken before the read begins, handed to setIfUnchangedSince with the key once it is known.
     */
    mark(): number {
        return this.epoch;
    }

    /** setIfCurrent for a key learnt from the answer: sets only when nothing has invalidated the key since `mark` was taken. */
    setIfUnchangedSince<T>(key: string, data: T, ttlMs: number, mark: number): boolean {
        const generation = this.generation(key);
        if (generation > mark) return false;
        return this.setIfCurrent(key, data, ttlMs, generation);
    }

    invalidate(key: string): void {
        this.store.delete(key);
        if (this.keyGenerations.size >= GENERATIONS_KEPT) this.raiseFloor();
        this.keyGenerations.set(key, ++this.epoch);
    }

    /** Invalidate all keys matching a prefix (e.g. 'system_roles:' clears all org role caches) */
    invalidatePrefix(prefix: string): void {
        for (const key of this.store.keys()) {
            if (key.startsWith(prefix)) this.store.delete(key);
        }
        if (this.prefixGenerations.size >= GENERATIONS_KEPT) this.raiseFloor();
        this.prefixGenerations.set(prefix, ++this.epoch);
    }

    /** Every key's generation moves past all it was: what was remembered (keys and prefixes alike, each now at or below the
     *  floor) is let go, and a read begun before this is old and puts nothing back. */
    private raiseFloor(): void {
        this.keyGenerations.clear();
        this.prefixGenerations.clear();
        this.floor = ++this.epoch;
    }

    clear(): void {
        this.store.clear();
        this.building.clear();
        this.keyGenerations.clear();
        this.prefixGenerations.clear();
        this.floor = ++this.epoch;
    }
}

export const cache = new MemoryCache();

// Cache TTLs
export const TTL = {
    PLATFORM_SETTINGS: 30_000,   // 30 seconds — balances freshness with savings
    SYSTEM_ROLES: 5 * 60_000,   // 5 minutes — roles almost never change
    PRICING_TIERS: 10 * 60_000, // 10 minutes — pricing rarely changes
    LANDING_STATS: 10 * 60_000, // 10 minutes — public counts, freshness isn't critical
    ONLYCITIZENS_FEED: 5 * 60_000, // 5 minutes — easter-egg meme feed, curated by admin
    OP_ACCESS: 30_000,           // 30 seconds — actively invalidated on ally membership changes
    // Public News/Roadmap (the list, each post, the board's cards), built through getOrBuild. Every write of them invalidates them,
    // so on the one origin an edit, an unpublish or a delete shows on the next request; the TTL and the stale window bound only a
    // second process's copy (at most TTL + stale behind a write it did not see).
    NEWS_PUBLISHED: 10 * 60_000,     // 10 minutes
    ROADMAP_PUBLISHED: 10 * 60_000,  // 10 minutes
    PUBLIC_STALE: 10 * 60_000,       // served while one rebuild runs, then rebuilt
    // The board's asked counts (support_threads.org_count, voice_orgs): 046's triggers move them on any support_reports write and
    // no writer invalidates them, so they are held briefly instead: this, then as long stale.
    ROADMAP_ASKED_COUNTS: 30_000,    // 30 seconds
};

/** The active pricing ladder (lib/db/organizations.ts getAllPricingTiers), held TTL.PRICING_TIERS. */
export const PRICING_TIERS_KEY = 'pricing_tiers:active';

/** The active member caps the org-gated sweeps judge from (lib/db/sweeps/orgSnapshot.ts readTierCaps), held TTL.PRICING_TIERS. */
export const SWEEP_TIER_CAPS_KEY = 'pricing_tiers:sweep_caps';

/**
 * Every writer of `pricing_tiers` calls this: the ladder, the sweeps' member caps and each tier's limits (`tier_limits:<tier>`) are
 * read again.
 */
export function invalidatePricingTiers(): void {
    cache.invalidate(PRICING_TIERS_KEY);
    cache.invalidate(SWEEP_TIER_CAPS_KEY);
    cache.invalidatePrefix('tier_limits:');
}
