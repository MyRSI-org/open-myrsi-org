import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueueChannelPost } from '../lib/discord';

// =============================================================================
// The 250 ms between two posts is the next post's wait, never the caller's. A member who publishes an operation is not held
// for a spacing that serves nobody.
// =============================================================================

let channel = 0;
const next = () => `chan-${++channel}`;
const ORG = 'org-a';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('enqueueChannelPost', () => {
    it('answers its caller when the post settles, with no timer run', async () => {
        await expect(enqueueChannelPost(next(), async () => ({ messageId: 'm1' }), ORG)).resolves.toEqual({ messageId: 'm1' });
    });

    it('keeps 250 ms between two posts on one channel, in order, and none between channels', async () => {
        const c = next();
        const ran: string[] = [];
        const post = (name: string, ch = c) => enqueueChannelPost(ch, async () => { ran.push(name); return name; }, ORG);
        const one = post('one');
        const two = post('two');
        const other = post('other', next());
        await Promise.all([one, other]);
        expect([...ran].sort()).toEqual(['one', 'other']);
        await vi.advanceTimersByTimeAsync(249);
        expect(ran).not.toContain('two');
        await vi.advanceTimersByTimeAsync(1);
        await expect(two).resolves.toBe('two');
    });

    it('a post sent later, once the channel is quiet, waits for nothing', async () => {
        const c = next();
        await enqueueChannelPost(c, async () => 1, ORG);
        await vi.advanceTimersByTimeAsync(250);
        await expect(enqueueChannelPost(c, async () => 2, ORG)).resolves.toBe(2);
    });

    it('a post that fails tells its caller and frees the channel at once, as before', async () => {
        const c = next();
        const failed = enqueueChannelPost(c, async () => { throw new Error('discord is down'); }, ORG);
        const after = enqueueChannelPost(c, async () => 'after', ORG);
        await expect(failed).rejects.toThrow('discord is down');
        await expect(after).resolves.toBe('after');
    });

    it('one org\'s posts never hold another\'s, though both name the same channel; the platform\'s are its own too', async () => {
        const c = next();
        const ran: string[] = [];
        const stuck = new Promise<void>(() => undefined);
        void enqueueChannelPost(c, () => stuck, ORG);
        const mine = enqueueChannelPost(c, async () => { ran.push('behind'); }, ORG);
        await enqueueChannelPost(c, async () => { ran.push('org-b'); }, 'org-b');
        await enqueueChannelPost(c, async () => { ran.push('platform'); }, null);
        await vi.advanceTimersByTimeAsync(1000);
        expect(ran).toEqual(['org-b', 'platform']);
        void mine;
    });
});
