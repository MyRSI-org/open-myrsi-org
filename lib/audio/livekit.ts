import type * as LiveKitClient from 'livekit-client';
import { buildMoved } from '../buildMoved.js';

/** The parts of livekit-client the dock uses (contexts/RadioContext.tsx). Its types are imported as types, its code only here. */
export type LiveKit = Pick<typeof LiveKitClient, 'DisconnectReason' | 'LocalAudioTrack' | 'Room' | 'RoomEvent' | 'Track' | 'createLocalAudioTrack'>;

/** The carrier's code did not load: never the browser's refusal of a microphone, and never LiveKit's own. */
export class LiveKitLoadError extends Error {
    constructor(cause: unknown) {
        super('The voice code did not load.', { cause });
        this.name = 'LiveKitLoadError';
    }
}

export interface LiveKitLoader {
    /** The module, once it is here: what a room, a track or a key press reads. No wait. */
    held: () => LiveKit | null;
    /** The module, asked for once however many wait on it. Throws `LiveKitLoadError`; a failure leaves nothing behind. */
    load: () => Promise<LiveKit>;
    /** Start it before it is needed. Silent, always handled, and nothing once the build has moved under the tab. */
    warm: () => void;
}

/** How long a join waits on the carrier's code before it is a failure: a stalled import never settles of itself. */
export const LIVEKIT_LOAD_BOUND_MS = 20_000;

/**
 * One memoised loader over an import. Vite answers a failed import with `undefined` (index.tsx holds its preloadError): the same
 * failure. An import still out at the bound is a failure too, and leaves nothing behind, so the next press asks again; if it lands
 * afterwards its module is kept.
 */
export function liveKitLoader(importModule: () => Promise<LiveKit | undefined>, boundMs: number = LIVEKIT_LOAD_BOUND_MS): LiveKitLoader {
    let module: LiveKit | null = null;
    let loading: Promise<LiveKit> | null = null;
    const fetchOnce = async (): Promise<LiveKit> => {
        try {
            const mod = await importModule();
            if (!mod?.Room) throw new Error('no module');
            module = mod;
            return mod;
        } catch (e) {
            throw new LiveKitLoadError(e);
        }
    };
    const load = (): Promise<LiveKit> => {
        if (module) return Promise.resolve(module);
        if (loading) return loading;
        const fetched = fetchOnce();
        // Past the bound nobody waits on it: a late failure is nobody's, a late module is kept by fetchOnce.
        fetched.catch(() => undefined);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const bounded = new Promise<LiveKit>((resolve, reject) => {
            timer = setTimeout(() => { reject(new LiveKitLoadError(new Error('the import did not settle'))); }, boundMs);
            fetched.then(resolve, reject);
        });
        const mine: Promise<LiveKit> = bounded.finally(() => {
            clearTimeout(timer);
            if (loading === mine) loading = null;
        });
        loading = mine;
        return mine;
    };
    return {
        held: () => module,
        load,
        warm: () => { if (!module && !buildMoved()) void load().catch(() => undefined); },
    };
}

/**
 * livekit-client (130 KB), off the first load: warmed in an idle moment for a member whose org has voice on, when the dock
 * opens and on a press, so that a join or a key never waits on it; awaited only by a join or a microphone that came first.
 */
export const liveKit = liveKitLoader(async () => {
    // Named, so the build keeps these and drops the rest. A failed import answers undefined: taking it apart throws, as it should.
    const { DisconnectReason, LocalAudioTrack, Room, RoomEvent, Track, createLocalAudioTrack } = await import('livekit-client');
    return { DisconnectReason, LocalAudioTrack, Room, RoomEvent, Track, createLocalAudioTrack };
});
