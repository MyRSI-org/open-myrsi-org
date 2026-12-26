// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { timeBudget } from './helpers/timeBudget';
import { DmThrottles, dmThrottles, dmThrottleKey, DM_THROTTLE_MAX_KEYS } from '../lib/db/notificationDm';
import { ROOM_THROTTLE_MS } from '../lib/db/notificationRooms';

// One DM throttle per org: one busy org filling the bound evicts its own oldest key, never another org's, so a member of the
// other org already messaged is not messaged again inside the hour. The bound is the keys held across every org together:
// past it, keys whose hour has run out go first, then the oldest key of the org holding the most; an org is let go only when
// it holds no key.

const T0 = Date.UTC(2026, 10, 28, 10, 0, 0);
const keyOf = (org: string, member: number) => dmThrottleKey(org, 'work', 'operations', 'operation_live', member);

describe('the process throttle, at its real bounds', () => {
    it("org A past the bound: B's member already messaged stays throttled; A's oldest key goes", () => {
        const B = 'org-b-real';
        const A = 'org-a-real';
        expect(dmThrottles.claim(B, keyOf(B, 7), T0)).toBe(true);
        for (let m = 1; m <= DM_THROTTLE_MAX_KEYS + 1; m++) expect(dmThrottles.claim(A, keyOf(A, m), T0 + 1)).toBe(true);
        // Never more than the bound across every org.
        expect(dmThrottles.size).toBeLessThanOrEqual(DM_THROTTLE_MAX_KEYS);
        // B's member inside the hour: still throttled (one map for every org evicted this key first).
        expect(dmThrottles.claim(B, keyOf(B, 7), T0 + 2)).toBe(false);
        // A's oldest key was A's own to lose: it may be claimed again.
        expect(dmThrottles.claim(A, keyOf(A, 1), T0 + 3)).toBe(true);
        // A's newest is still held.
        expect(dmThrottles.claim(A, keyOf(A, DM_THROTTLE_MAX_KEYS + 1), T0 + 4)).toBe(false);
    });

    it('201 orgs with one message each inside the hour: no org is messaged a second time in its hour', () => {
        const t = new DmThrottles();
        expect(t.claim('org-0', keyOf('org-0', 7), T0)).toBe(true);
        for (let i = 1; i <= 200; i++) expect(t.claim(`org-${i}`, keyOf(`org-${i}`, 1), T0 + i * 1000)).toBe(true);
        expect(t.orgs).toBe(201);
        expect(t.claim('org-0', keyOf('org-0', 7), T0 + 10 * 60_000)).toBe(false);
        for (let i = 1; i <= 200; i++) expect(t.claim(`org-${i}`, keyOf(`org-${i}`, 1), T0 + 20 * 60_000)).toBe(false);
    });

    it("the real bound is the old single map's 20,000 keys, across every org", () => {
        expect(DM_THROTTLE_MAX_KEYS).toBe(20_000);
    });
});

describe('the bound on keys across every org', () => {
    it('an org whose only claim is given back is let go; a claim given back late (a newer claim) is kept', () => {
        const t = new DmThrottles(3);
        expect(t.claim('o1', 'k', T0)).toBe(true);
        t.release('o1', 'k', T0);
        expect(t.orgs).toBe(0);
        expect(t.size).toBe(0);
        expect(t.claim('o1', 'k', T0 + 1)).toBe(true);
        t.release('o1', 'k', T0);
        expect(t.claim('o1', 'k', T0 + 2)).toBe(false);
    });

    it('past the bound, keys whose hour has run out go first: the live keys of every org stay throttled', () => {
        const t = new DmThrottles(3);
        t.claim('old', 'k', T0);
        t.claim('busy', 'a', T0 + ROOM_THROTTLE_MS - 2);
        t.claim('busy', 'b', T0 + ROOM_THROTTLE_MS - 1);
        // Full: `old`'s key has run out, so it goes (and `old` with it), not `busy`'s oldest.
        expect(t.claim('new', 'k', T0 + ROOM_THROTTLE_MS)).toBe(true);
        expect(t.orgs).toBe(2);
        expect(t.size).toBe(3);
        expect(t.claim('busy', 'a', T0 + ROOM_THROTTLE_MS + 1)).toBe(false);
        expect(t.claim('busy', 'b', T0 + ROOM_THROTTLE_MS + 1)).toBe(false);
        expect(t.claim('new', 'k', T0 + ROOM_THROTTLE_MS + 1)).toBe(false);
    });

    it('then the oldest key of the org holding the most: a quiet org keeps its one key', () => {
        const t = new DmThrottles(4);
        t.claim('quiet', 'q', T0);
        t.claim('busy', 'a', T0 + 1);
        t.claim('busy', 'b', T0 + 2);
        t.claim('busy', 'c', T0 + 3);
        expect(t.claim('third', 'x', T0 + 4)).toBe(true);
        expect(t.size).toBe(4);
        // `quiet` holds the oldest key of all, but `busy` holds the most: its oldest went.
        expect(t.claim('quiet', 'q', T0 + 5)).toBe(false);
        expect(t.claim('busy', 'a', T0 + 5)).toBe(true);
        expect(t.claim('third', 'x', T0 + 6)).toBe(false);
    });

    it('a claim again after the hour moves the key to the newest, so it is not the next to go', () => {
        const t = new DmThrottles(2);
        t.claim('o', 'a', T0);
        t.claim('o', 'b', T0 + 1);
        expect(t.claim('o', 'a', T0 + ROOM_THROTTLE_MS)).toBe(true);
        // `b` is still inside its hour, but it is now the oldest: it goes, and `a` (claimed again) stays.
        expect(t.claim('o', 'c', T0 + ROOM_THROTTLE_MS)).toBe(true);
        expect(t.size).toBe(2);
        expect(t.claim('o', 'a', T0 + ROOM_THROTTLE_MS + 2)).toBe(false);
        expect(t.claim('o', 'c', T0 + ROOM_THROTTLE_MS + 2)).toBe(false);
    });
});

// The org that bursts pays for its burst, and a claim at the bound costs a lookup, never a walk of every org.
describe('the org that bursts pays, and the bound costs no walk', () => {
    it('B holds 15,000, A claims 6,000 a minute later: every key of B stays, A evicts its own oldest, a bystander is untouched', () => {
        const t = new DmThrottles(20_000);
        t.claim('bystander', 'k1', T0);
        t.claim('bystander', 'k2', T0);
        for (let m = 1; m <= 15_000; m++) t.claim('B', keyOf('B', m), T0 + 1);
        for (let m = 1; m <= 6_000; m++) expect(t.claim('A', keyOf('A', m), T0 + 60_000)).toBe(true);
        expect(t.size).toBe(20_000);
        expect(t.heldBy('B')).toBe(15_000);
        expect(t.heldBy('bystander')).toBe(2);
        expect(t.heldBy('A')).toBe(4_998);
        // Inside the hour: every member of B is still throttled; A's newest too, and A's oldest were A's to lose.
        expect(t.claim('B', keyOf('B', 1), T0 + 120_000)).toBe(false);
        expect(t.claim('B', keyOf('B', 15_000), T0 + 120_000)).toBe(false);
        expect(t.claim('bystander', 'k1', T0 + 120_000)).toBe(false);
        expect(t.claim('A', keyOf('A', 6_000), T0 + 120_000)).toBe(false);
    });

    it('2,000 claims at the bound over 20,000 one-key orgs: each a lookup (the old walk took about 750 ms)', () => {
        const t = new DmThrottles(20_000);
        for (let i = 0; i < 20_000; i++) t.claim(`one-${i}`, 'k', T0);
        const started = performance.now();
        for (let i = 0; i < 2_000; i++) expect(t.claim(`new-${i}`, 'k', T0 + 1_000)).toBe(true);
        expect(performance.now() - started).toBeLessThan(timeBudget(150));
        expect(t.size).toBe(20_000);
        expect(t.orgs).toBe(20_000);
    });
});
