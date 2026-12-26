// A bounded queue for work that must not all run at once: at most `slots` jobs run, at most `waitingMax` wait their turn, and
// one more is refused at once. A job may name a key (an organisation): one key holds at most `waitingPerKey` of the waiting
// places, and one more of its jobs is refused as a full queue's is, so one key's burst cannot take every place. The waiting
// keys take turns: a freed slot goes to the waiting key with the fewest jobs running, the one served longest ago among equals,
// and each key's own jobs start in the order they came. So another key's one job starts at the next free slot, never behind
// a whole burst. Jobs with no key wait together as one key. In process memory, one queue per caller. Imports nothing.

/** The queue had no room (or this key had none of its own): the job was never started. */
export class WorkQueueFull extends Error {
    constructor() {
        super('The work queue is full');
        this.name = 'WorkQueueFull';
    }
}

/** A job that throws, or rejects, frees its slot as one that answers does. */
export function createWorkQueue(slots: number, waitingMax: number, waitingPerKey: number = waitingMax): <T>(job: () => Promise<T>, key?: string) => Promise<T> {
    let running = 0;
    let waitingCount = 0;
    /** Each key's waiting jobs in the order they came; the map's own order is the turn order (a served key moves to the end). */
    const waiting = new Map<string | undefined, Array<() => void>>();
    const runningOf = new Map<string | undefined, number>();

    const startOne = (key: string | undefined): void => {
        running++;
        runningOf.set(key, (runningOf.get(key) ?? 0) + 1);
    };

    /** The waiting key whose turn it is: the fewest jobs running, then the earliest in the turn order; null when none waits. */
    const nextKey = (): { key: string | undefined } | null => {
        let best: { key: string | undefined } | null = null;
        let bestRunning = Infinity;
        for (const key of waiting.keys()) {
            const r = runningOf.get(key) ?? 0;
            if (r < bestRunning) { best = { key }; bestRunning = r; }
        }
        return best;
    };

    return async function run<T>(job: () => Promise<T>, key?: string): Promise<T> {
        if (running < slots) {
            startOne(key);
        } else {
            if (waitingCount >= waitingMax) throw new WorkQueueFull();
            const mine = waiting.get(key);
            if (key !== undefined && (mine?.length ?? 0) >= waitingPerKey) throw new WorkQueueFull();
            waitingCount++;
            // The job that ends hands its slot over (counted there), so `running` never drops between the two.
            await new Promise<void>((start) => {
                if (mine) mine.push(start); else waiting.set(key, [start]);
            });
        }
        try {
            return await job();
        } finally {
            running--;
            const left = (runningOf.get(key) ?? 1) - 1;
            if (left > 0) runningOf.set(key, left); else runningOf.delete(key);
            const turn = nextKey();
            if (turn) {
                const queue = waiting.get(turn.key) ?? [];
                const start = queue.shift();
                waiting.delete(turn.key);
                // A key with more waiting goes to the back of the turn order.
                if (queue.length > 0) waiting.set(turn.key, queue);
                waitingCount--;
                startOne(turn.key);
                start?.();
            }
        }
    };
}
