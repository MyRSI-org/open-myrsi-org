// =============================================================================
// Bounding the shared pool.
// =============================================================================
// The rate (60 a minute per org and member) is lib/authRateLimit.ts searchLimiter, spent once a call by the action.
// Here: how many STATEMENTS the kind reads hold on the Data API's pool at once, and how long a kind may take.
//
//   - A slot is a statement, not a kind: a kind declares the most statements it holds at once (`statements`), and
//     takes that many. The measure proved no pool size, so the process holds at most SEARCH_PROCESS_STATEMENTS until
//     the owner reads the pool in the Supabase dashboard; one org holds at most SEARCH_ORG_STATEMENTS of them.
//   - A slot is released when its read REALLY settles, never at the deadline: a stuck pool can never be over-subscribed by
//     searches that gave up on it.
//   - No slot inside the deadline is a group that did not answer (`failed`), never an empty one.
// In memory, like every limiter in lib/authRateLimit.ts: each replica holds its own copy.
//
// The week is a LOWER LANE of this pool, never a rival for it: it adds no statement to the ceiling, holds at most
// WEEK_PROCESS_STATEMENTS of the process's statements (so a search always has one), counts against an org's
// SEARCH_ORG_STATEMENTS with the searches, and never goes ahead of a waiting search: on every release a waiting search kind is
// granted before any waiting week kind, and a week kind that fits still waits while a search it could pass is waiting. A
// search alone answers as before.

export const SEARCH_PROCESS_STATEMENTS = 3;
export const SEARCH_ORG_STATEMENTS = 2;
/** The longest a kind may take, the wait for its slot included (the longest a group waits). */
export const SEARCH_DEADLINE_MS = 2_500;
/** The most of the process's statements the week's kinds hold at once: never all of them. */
export const WEEK_PROCESS_STATEMENTS = 2;
/** The longest a week kind may take, the wait for its slot included (a page, not a typeahead). */
export const WEEK_DEADLINE_MS = 4_000;

/** Who asks for a slot: a search (the default) or the week's lower lane. */
export type SlotLane = 'search' | 'week';

interface Waiter { org: string; weight: number; lane: SlotLane; grant: (release: () => void) => void; dead: boolean }

let processInUse = 0;
let weekInUse = 0;
const orgInUse = new Map<string, number>();
const waiting: Waiter[] = [];

const fitsPool = (org: string, weight: number): boolean =>
    processInUse + weight <= SEARCH_PROCESS_STATEMENTS && (orgInUse.get(org) ?? 0) + weight <= SEARCH_ORG_STATEMENTS;

/**
 * A waiting search this week kind would pass: one in the same org (the org's statements are shared), or one held only by the
 * process ceiling (its org has room). A search waiting on another org's own cap is not one: the week taking a slot cannot hold it.
 */
const passesSearch = (org: string): boolean => waiting.some((w) => !w.dead && w.lane === 'search'
    && (w.org === org || (orgInUse.get(w.org) ?? 0) + w.weight <= SEARCH_ORG_STATEMENTS));

const fits = (org: string, weight: number, lane: SlotLane): boolean =>
    fitsPool(org, weight) && (lane === 'search' || (weekInUse + weight <= WEEK_PROCESS_STATEMENTS && !passesSearch(org)));

function take(org: string, weight: number, lane: SlotLane): () => void {
    processInUse += weight;
    if (lane === 'week') weekInUse += weight;
    orgInUse.set(org, (orgInUse.get(org) ?? 0) + weight);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        processInUse -= weight;
        if (lane === 'week') weekInUse -= weight;
        const left = (orgInUse.get(org) ?? 0) - weight;
        if (left > 0) orgInUse.set(org, left);
        else orgInUse.delete(org);
        drain();
    };
}

/**
 * Grant every waiter that now fits, oldest first (a waiter that does not fit does not hold up a smaller one behind it): every
 * waiting search first, then the week's waiters.
 */
function drain(): void {
    for (const lane of ['search', 'week'] as const) {
        for (let i = 0; i < waiting.length;) {
            const w = waiting[i];
            if (w.dead) { waiting.splice(i, 1); continue; }
            if (w.lane === lane && fits(w.org, w.weight, lane)) {
                waiting.splice(i, 1);
                w.grant(take(w.org, w.weight, lane));
                continue;
            }
            i++;
        }
    }
}

/** A kind's weight: its statements, at least one, never more than an org may hold (or it could never run). */
export const slotWeight = (statements: number): number =>
    Math.min(Math.max(Math.trunc(statements) || 1, 1), SEARCH_ORG_STATEMENTS);

/**
 * Wait for `statements` slots for this org until `waitMs` runs out: the release, or null when none came in time. `lane`
 * 'week' asks in the week's lower lane (the file's head).
 */
export function acquireSlots(org: string, statements: number, waitMs: number, lane: SlotLane = 'search'): Promise<(() => void) | null> {
    const weight = slotWeight(statements);
    // Granted at once whenever it fits, a queue or not: drain's own rule (a waiter that does not fit holds up nobody behind
    // it), so one org waiting on its own cap never holds up another org that the process has room for. Every release and
    // timeout drains, so no older waiter that fits is passed over.
    if (fits(org, weight, lane)) return Promise.resolve(take(org, weight, lane));
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
        const w: Waiter = { org, weight, lane, dead: false, grant: (release) => { clearTimeout(timer); resolve(release); } };
        const timer = setTimeout(() => { w.dead = true; resolve(null); drain(); }, waitMs);
        waiting.push(w);
    });
}

/** What the slots hold now (tests and the probe). */
export function searchSlotsInUse(): { process: number; byOrg: Record<string, number>; waiting: number } {
    return { process: processInUse, byOrg: Object.fromEntries(orgInUse), waiting: waiting.filter((w) => !w.dead).length };
}

/** What the week's lane holds now, and how many week kinds wait (tests and the probe). */
export function weekSlotsInUse(): { week: number; waiting: number } {
    return { week: weekInUse, waiting: waiting.filter((w) => !w.dead && w.lane === 'week').length };
}

/** Test-only: forget every slot and waiter. */
export function _resetSearchSlots(): void {
    processInUse = 0;
    weekInUse = 0;
    orgInUse.clear();
    for (const w of waiting) w.dead = true;
    waiting.length = 0;
}

export type Bounded<T> = { ok: true; value: T } | { ok: false; reason: 'no_slot' | 'late' | 'error'; error?: unknown };

/**
 * Run one kind's read inside its slots and the deadline. The slots are held until the read settles, whatever the deadline
 * did; an answer that lands after the deadline is dropped. Never throws.
 */
export async function runBounded<T>(org: string, statements: number, deadlineMs: number, read: () => Promise<T>, lane: SlotLane = 'search'): Promise<Bounded<T>> {
    const started = Date.now();
    const release = await acquireSlots(org, statements, deadlineMs, lane);
    if (!release) return { ok: false, reason: 'no_slot' };
    let settled: Promise<T>;
    try {
        settled = read();
    } catch (error) {
        release();
        return { ok: false, reason: 'error', error };
    }
    settled.then(release, release);
    const left = deadlineMs - (Date.now() - started);
    if (left <= 0) return { ok: false, reason: 'late' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), left); });
    try {
        const won = await Promise.race([settled.then((value) => ({ value })), late]);
        if (won === 'late') return { ok: false, reason: 'late' };
        return { ok: true, value: won.value };
    } catch (error) {
        return { ok: false, reason: 'error', error };
    } finally {
        clearTimeout(timer);
    }
}
