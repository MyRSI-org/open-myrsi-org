import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// A Discord post started beside an act: the act does not wait for it, a process told to stop does, at most as long as it is told
// to, and says how many it left. Each act's own post is held in the act's suite (discordNewRequestGeneric, craftingRequestDiscord,
// intelBulletinWrites); the process in serverProcess.
// =============================================================================

const h = vi.hoisted(() => ({ logged: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }> }));

vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => { h.logged.push({ level, msg, fields }); };
    const recorder = (): import('../lib/log').Logger => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: recorder });
    return { ...actual, log: recorder() };
});

const { startPost, postsSettled } = await import('../lib/startedPosts');

function post(): { out: Promise<string>; land: () => void; fail: (e: Error) => void } {
    let land = (): void => undefined;
    let fail = (_e: Error): void => undefined;
    const out = new Promise<string>((resolve, reject) => { land = () => resolve('message-1'); fail = reject; });
    return { out, land, fail };
}
/** Whether the wait is over, asked without waiting for it. */
function watch(wait: Promise<void>): { over: () => boolean } {
    let over = false;
    void wait.then(() => { over = true; });
    return { over: () => over };
}

beforeEach(() => { vi.useFakeTimers(); h.logged = []; });
afterEach(() => { vi.useRealTimers(); });

describe('postsSettled', () => {
    it('waits for nothing when no post is out', async () => {
        await postsSettled(5_000);
        expect(vi.getTimerCount()).toBe(0);
        expect(h.logged).toEqual([]);
    });

    it('waits for every post that is out, and no longer', async () => {
        const [one, two] = [post(), post()];
        startPost('new request', one.out);
        startPost('bulletin', two.out);
        const wait = watch(postsSettled(5_000));
        await vi.advanceTimersByTimeAsync(1_000);
        one.land();
        await vi.advanceTimersByTimeAsync(0);
        expect(wait.over()).toBe(false);
        two.land();
        await vi.advanceTimersByTimeAsync(0);
        expect(wait.over()).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        expect(h.logged).toEqual([]);
    });

    it('gives up at its bound and logs how many are left', async () => {
        const [slow, slower] = [post(), post()];
        startPost('new request', slow.out);
        startPost('new request', slower.out);
        const wait = watch(postsSettled(5_000));
        await vi.advanceTimersByTimeAsync(4_999);
        expect(wait.over()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(wait.over()).toBe(true);
        expect(h.logged).toEqual([{ level: 'warn', msg: 'discord posts still out, lost with the process', fields: { count: 2 } }]);
        slow.land();
        slower.land();
        await vi.advanceTimersByTimeAsync(0);
        h.logged = [];
        await postsSettled(5_000);
        expect(h.logged).toEqual([]);
    });

    it('a post that fails is logged once, thrown nowhere, and is out no longer', async () => {
        const bad = post();
        const err = new Error('discord is down');
        startPost('crafting request', bad.out);
        const wait = watch(postsSettled(5_000));
        bad.fail(err);
        await vi.advanceTimersByTimeAsync(0);
        expect(wait.over()).toBe(true);
        expect(h.logged).toEqual([{ level: 'warn', msg: 'discord post failed', fields: { what: 'crafting request', err } }]);
    });
});
