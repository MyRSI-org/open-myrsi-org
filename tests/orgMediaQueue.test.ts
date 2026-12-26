import { beforeEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Images are re-encoded two at a time
// =============================================================================
// sharp runs on libuv's four threads, the ones every request's DNS lookup, gzip and static file read wait on: four 24 MP
// uploads at once held them all, and a `main` read waited 636 ms. Two run; the rest wait their turn; a full queue answers the
// upload's own opaque failure and nothing of it is stored; a job that fails frees its slot.

interface Job { name: string; settle: (b: Buffer) => void; fail: (e: Error) => void }
const h = vi.hoisted(() => ({
    running: 0,
    most: 0,
    started: [] as string[],
    jobs: [] as Job[],
    tooBig: new Set<string>(),
    metadataThrows: new Set<string>(),
    /** A header read that answers only when released, or never. */
    metadataHangs: new Set<string>(),
    release: new Map<string, () => void>(),
    stored: [] as string[],
    warned: [] as string[],
    /** The fields of each transform failure's line. */
    warnedFields: [] as unknown[],
}));

vi.mock('sharp', () => ({
    default: (buf: Buffer) => {
        const name = buf.subarray(16).toString();
        const chain: Record<string, unknown> = {
            timeout: () => chain, rotate: () => chain, resize: () => chain, webp: () => chain,
            metadata: async () => {
                h.started.push(name);
                if (h.metadataHangs.has(name)) return new Promise((answer) => { h.release.set(name, () => answer({ width: 10, height: 10 })); });
                h.running++;
                h.most = Math.max(h.most, h.running);
                if (h.metadataThrows.has(name)) { h.running--; throw new Error('Input buffer contains unsupported image format'); }
                if (h.tooBig.has(name)) { h.running--; return { width: 10_000, height: 10_000 }; }
                return { width: 10, height: 10 };
            },
            toBuffer: () => new Promise<Buffer>((settle, fail) => {
                h.jobs.push({
                    name,
                    settle: (b) => { h.running--; settle(b); },
                    fail: (e) => { h.running--; fail(e); },
                });
            }),
        };
        return chain;
    },
}));
vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const recorder = (): import('../lib/log').Logger => ({ debug: () => undefined, info: () => undefined, warn: (msg, fields) => { h.warned.push(msg); if (msg === 'org media transform failed') h.warnedFields.push(fields); }, error: () => undefined, child: recorder });
    return { ...actual, log: recorder() };
});
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        storage: {
            from: () => ({
                list: async () => ({ data: [], error: null }),
                upload: async (key: string) => { h.stored.push(key); return { error: null }; },
                getPublicUrl: (key: string) => ({ data: { publicUrl: `https://cdn.example/${key}` } }),
                createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed.example/${key}` } }),
                remove: async () => ({ data: {}, error: null }),
            }),
        },
    },
    handleSupabaseError: () => undefined,
}));

const { uploadOrgMedia, IMAGE_TRANSFORM_SLOTS, IMAGE_TRANSFORM_WAITING_MAX, IMAGE_TRANSFORM_WAITING_PER_ORG } = await import('../lib/storage');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const image = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const upload = (name: string) => uploadOrgMedia('ORG1', 'branding', image(name));
const turns = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => { setImmediate(r); }); };
const done = Buffer.from('webp');

/** Every job that has started, and every one its end lets in, answers. */
async function drain(): Promise<void> {
    for (;;) {
        await turns();
        const next = h.jobs.shift();
        if (!next) return;
        next.settle(done);
    }
}

beforeEach(() => {
    h.running = 0;
    h.most = 0;
    h.started = [];
    h.jobs = [];
    h.tooBig.clear();
    h.metadataThrows.clear();
    h.metadataHangs.clear();
    h.release.clear();
    h.stored = [];
    h.warned = [];
    h.warnedFields = [];
});

describe('the re-encode queue', () => {
    it('two run at once, the rest wait in the order they came, and all are stored', async () => {
        const uploads = ['a', 'b', 'c', 'd', 'e', 'f'].map(upload);
        await turns();
        expect(h.started).toEqual(['a', 'b']);
        h.jobs.splice(1, 1)[0].settle(done);
        await turns();
        expect(h.started).toEqual(['a', 'b', 'c']);
        await drain();
        expect((await Promise.all(uploads)).map((u) => u.visibility)).toEqual(Array(6).fill('public'));
        expect(h.started).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
        expect(h.most).toBe(IMAGE_TRANSFORM_SLOTS);
        expect(h.stored).toHaveLength(6);
    });

    it('a job that throws, is refused for its size, or cannot be decoded frees its slot, in its own words', async () => {
        h.tooBig.add('big');
        h.metadataThrows.add('junk');
        // A picture over the pixels is told its dimensions (api/orgUpload.ts answers 413 in words).
        const big = expect(upload('big')).rejects.toThrow('Image dimensions too large');
        const junk = expect(upload('junk')).rejects.toThrow('Unsupported or invalid image');
        const breaks = expect(upload('breaks')).rejects.toThrow('Unsupported or invalid image');
        const after = [upload('one'), upload('two')];
        await turns();
        await Promise.all([big, junk]);
        h.jobs.splice(h.jobs.findIndex((j) => j.name === 'breaks'), 1)[0].fail(new Error('timeout: 20 seconds'));
        await breaks;
        await drain();
        await expect(Promise.all(after)).resolves.toHaveLength(2);
        expect(h.most).toBeLessThanOrEqual(IMAGE_TRANSFORM_SLOTS);
        expect(h.stored).toHaveLength(2);
    });

    it('a full queue answers the opaque failure at once, starts nothing, stores nothing, and takes uploads again once it drains', async () => {
        // Filled by several organisations, none past its own share of the waiting places.
        const held = Array.from({ length: IMAGE_TRANSFORM_SLOTS + IMAGE_TRANSFORM_WAITING_MAX }, (_, i) =>
            uploadOrgMedia(`ORG-${Math.floor(i / IMAGE_TRANSFORM_WAITING_PER_ORG)}`, 'branding', image(`held-${i}`)));
        await turns();
        await expect(uploadOrgMedia('ORG-NEW', 'branding', image('one too many'))).rejects.toThrow(/^Upload failed$/);
        // A picture waits in the same queue, and is refused by the same one.
        await expect(uploadOrgMedia('ORG1', 'support', image('picture'), { uploaderId: 7 })).rejects.toThrow(/^Upload failed$/);
        expect(h.started).not.toContain('one too many');
        expect(h.warned.filter((w) => w === 'org media transform queue full')).toHaveLength(2);
        await drain();
        await Promise.all(held);
        expect(h.stored).toHaveLength(held.length);
        const again = upload('again');
        await drain();
        await expect(again).resolves.toMatchObject({ visibility: 'public' });
    });

    // One organisation's burst holds at most its own share of the waiting places.
    it('one organisation holds at most its own waiting places; another organisation\'s upload then queues and runs', async () => {
        const fromA = Array.from({ length: 20 }, (_, i) => uploadOrgMedia('ORG-A', 'branding', image(`a-${i}`)).then(() => 'stored', (e: Error) => e.message));
        const fromB = uploadOrgMedia('ORG-B', 'branding', image('b-0'));
        await turns();
        expect(h.started).toEqual(['a-0', 'a-1']);
        await drain();
        const kept = IMAGE_TRANSFORM_SLOTS + IMAGE_TRANSFORM_WAITING_PER_ORG;
        expect(await Promise.all(fromA)).toEqual([...Array(kept).fill('stored'), ...Array(20 - kept).fill('Upload failed')]);
        await expect(fromB).resolves.toMatchObject({ visibility: 'public' });
        // B's one upload takes the first slot A frees, never the place behind A's whole burst; A's own in the order they came.
        expect(h.started).toEqual(['a-0', 'a-1', 'b-0', ...Array.from({ length: kept - 2 }, (_, i) => `a-${i + 2}`)]);
        expect(h.stored).toHaveLength(kept + 1);
        expect(h.most).toBe(IMAGE_TRANSFORM_SLOTS);
    });

    it('two organisations sending batches together take turns at the two slots', async () => {
        const uploads = [
            ...Array.from({ length: 6 }, (_, i) => uploadOrgMedia('ORG-A', 'branding', image(`a-${i}`))),
            ...Array.from({ length: 6 }, (_, i) => uploadOrgMedia('ORG-B', 'branding', image(`b-${i}`))),
        ];
        await turns();
        expect(h.started).toEqual(['a-0', 'a-1']);
        await drain();
        await expect(Promise.all(uploads)).resolves.toHaveLength(12);
        expect(h.started).toEqual(['a-0', 'a-1', 'b-0', 'a-2', 'b-1', 'a-3', 'b-2', 'a-4', 'b-3', 'a-5', 'b-4', 'b-5']);
        expect(h.most).toBe(IMAGE_TRANSFORM_SLOTS);
    });

    it('one organisation up to its share behaves as before, and once its waiting uploads start it may queue again', async () => {
        const first = Array.from({ length: IMAGE_TRANSFORM_SLOTS + IMAGE_TRANSFORM_WAITING_PER_ORG }, (_, i) => upload(`x-${i}`));
        await turns();
        await expect(upload('over')).rejects.toThrow(/^Upload failed$/);
        h.jobs.shift()?.settle(done);
        await turns();
        const again = upload('again');
        await drain();
        await expect(Promise.all(first)).resolves.toHaveLength(first.length);
        await expect(again).resolves.toMatchObject({ visibility: 'public' });
    });

    // The caller is answered at the bound, but the slot is held until sharp's read settles (its thread is still busy), so never
    // more than two read at once.
    it('two header reads that outlast the bound: both refused at the bound, a third waits until one read settles', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            h.metadataHangs.add('slow1');
            h.metadataHangs.add('slow2');
            const slow1 = upload('slow1').then(() => 'stored', (e: Error) => e.message);
            const slow2 = upload('slow2').then(() => 'stored', (e: Error) => e.message);
            const behind = upload('behind');
            await turns();
            expect(h.started).toEqual(['slow1', 'slow2']);
            await vi.advanceTimersByTimeAsync(19_999);
            await turns();
            expect(h.started).toEqual(['slow1', 'slow2']);
            await vi.advanceTimersByTimeAsync(1);
            expect(await slow1).toBe('Unsupported or invalid image');
            expect(await slow2).toBe('Unsupported or invalid image');
            // Both reads still run on sharp's threads: the third has not started.
            await turns();
            expect(h.started).toEqual(['slow1', 'slow2']);
            expect(h.warned.filter((w) => w === 'org media transform failed')).toHaveLength(2);
            // One read settles (late): its slot frees, and the upload behind it runs; nothing of the late one is stored.
            h.release.get('slow1')?.();
            await turns();
            expect(h.started).toEqual(['slow1', 'slow2', 'behind']);
            await drain();
            await expect(behind).resolves.toMatchObject({ visibility: 'public' });
            expect(h.stored).toHaveLength(1);
            // The other read settles too, and frees its slot (the queue is this file's for every test).
            h.release.get('slow2')?.();
            await drain();
            expect(h.stored).toHaveLength(1);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a header read that settles in time: as before, stored', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            h.metadataHangs.add('slow');
            const slow = upload('slow');
            await turns();
            await vi.advanceTimersByTimeAsync(19_000);
            h.release.get('slow')?.();
            await drain();
            await expect(slow).resolves.toMatchObject({ visibility: 'public' });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it("sharp's own words never reach the log: our label, and the kind", async () => {
        h.metadataThrows.add('bad');
        await expect(upload('bad')).rejects.toThrow('Unsupported or invalid image');
        expect(h.warnedFields).toEqual([expect.objectContaining({ organizationId: 'ORG1', code: null, name: 'Error' })]);
        expect(JSON.stringify(h.warnedFields)).not.toContain('unsupported image format');
    });

    it('a picture and an image share the two slots', async () => {
        const uploads = [upload('a'), uploadOrgMedia('ORG1', 'support', image('p'), { uploaderId: 7 }).catch(() => null), upload('b')];
        await turns();
        expect(h.started).toEqual(['a', 'p']);
        await drain();
        await Promise.all(uploads);
        expect(h.most).toBe(2);
    });
});

describe('the queue\'s turns', () => {
    // One slot, so no key ever has a job running when the slot is handed on: only the turn order decides.
    it('a key served goes to the back of the turn order, so two waiting keys alternate', async () => {
        const { createWorkQueue } = await import('../lib/workQueue');
        const queue = createWorkQueue(1, 32, 8);
        const order: string[] = [];
        const ends: Array<() => void> = [];
        const job = (name: string, key: string) => queue(() => new Promise<void>((end) => { order.push(name); ends.push(end); }), key);
        const all = [job('h', 'H'), job('b-0', 'B'), job('b-1', 'B'), job('c-0', 'C'), job('c-1', 'C')];
        for (let i = 0; i < all.length; i++) {
            await turns();
            ends.shift()?.();
        }
        await Promise.all(all);
        expect(order).toEqual(['h', 'b-0', 'c-0', 'b-1', 'c-1']);
    });

    it('jobs with no key wait together, in the order they came, and take their turn as one key', async () => {
        const { createWorkQueue } = await import('../lib/workQueue');
        const queue = createWorkQueue(1, 32, 1);
        const order: string[] = [];
        const ends: Array<() => void> = [];
        const job = (name: string, key?: string) => queue(() => new Promise<void>((end) => { order.push(name); ends.push(end); }), key);
        // No per-key share for jobs with no key: three wait though the share is one.
        const all = [job('first'), job('u-0'), job('u-1'), job('k-0', 'K'), job('u-2')];
        for (let i = 0; i < all.length; i++) {
            await turns();
            ends.shift()?.();
        }
        await Promise.all(all);
        expect(order).toEqual(['first', 'u-0', 'k-0', 'u-1', 'u-2']);
    });
});
