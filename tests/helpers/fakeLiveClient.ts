// The live client's seam for the suites that drive DataCore's handlers. DataCore opens the tab's stream with createLiveClient
// (lib/liveClient.ts); a suite mocks that module through this helper and gets, in its own hoisted record, one entry per
// stream DataCore opened: its options (so `onRecover`, `onSessionEnd` and the rest can be driven), the handlers DataCore
// registered on it, whether it was started or stopped, and what `heldSince` answers (`held`, false unless a suite says the
// stream held while the tab was away) and what `takeReturnRead` answers (`returnTaken`, false unless a suite says the stream
// closed while hidden and its reopen reads for the return). The rest of the module stays real (the constants). `liveState`
// answers the last org stream's state, and each start and stop tells `onState`, as the real client does.
//
//   const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
//   vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));
//
// The entry keeps the name `live` and a `handlers` map, so a suite's `handlerOf(event)` reads it as it read a channel.

import type { LiveClient, LiveClientOptions, LiveState } from '../../lib/liveClient';

export interface FakeLiveStream {
    name: 'live';
    opts: LiveClientOptions;
    handlers: Map<string, (message: { payload?: unknown }) => unknown>;
    starts: number;
    /** Each start()'s options, in order. */
    startedWith: Array<{ recover?: boolean } | undefined>;
    stopped: boolean;
    state: LiveState;
    /** What heldSince answers (false by default: a return reads, as with no stream that held). */
    held: boolean;
    /** Each heldSince's `sinceMs`, in order. */
    heldAsked: number[];
    /** What takeReturnRead answers (false by default: the return reads for itself, as with no hidden close). */
    returnTaken: boolean;
    /** How many times takeReturnRead was asked. */
    returnAsked: number;
}

export function fakeLiveModule<T extends object>(actual: T, sink: { channels: unknown[] }): T {
    let org: FakeLiveStream | null = null;
    return {
        ...actual,
        liveState: (): LiveState | null => org?.state ?? null,
        createLiveClient: (opts: LiveClientOptions): LiveClient => {
            const entry: FakeLiveStream = { name: 'live', opts, handlers: new Map(), starts: 0, startedWith: [], stopped: false, state: 'closed', held: false, heldAsked: [], returnTaken: false, returnAsked: 0 };
            if (opts.path === undefined || opts.path === '/api/live') org = entry;
            sink.channels.push(entry);
            return {
                on(event, handler) {
                    entry.handlers.set(event, handler as (message: { payload?: unknown }) => unknown);
                    return () => { entry.handlers.delete(event); };
                },
                start(o) { entry.starts += 1; entry.startedWith.push(o); entry.stopped = false; setLiveState(entry, 'open'); },
                stop() { entry.stopped = true; setLiveState(entry, 'closed'); },
                state: () => entry.state,
                heldSince(sinceMs) { entry.heldAsked.push(sinceMs); return entry.held && entry.state === 'open'; },
                takeReturnRead() { entry.returnAsked += 1; return entry.returnTaken; },
            };
        },
    };
}

/** The stream's state moves (a drop's backoff, degraded mode, the reopen), told as the real client tells it. */
export function setLiveState(entry: FakeLiveStream, state: LiveState): void {
    if (entry.state === state) return;
    entry.state = state;
    entry.opts.onState?.(state);
}

/** The last stream DataCore opened in this suite's record. */
export function lastLive(sink: { channels: unknown[] }): FakeLiveStream {
    const s = (sink.channels as FakeLiveStream[]).filter((c) => c.name === 'live').at(-1);
    if (!s) throw new Error('DataCore opened no live stream');
    return s;
}
