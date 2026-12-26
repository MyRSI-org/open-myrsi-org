/**
 * A fake of the parts of `livekit-client` the dock uses (contexts/RadioContext.tsx), for
 * `vi.mock('livekit-client', async () => (await import('./fixtures/fakeLiveKit')).fakeLiveKitModule)`.
 *
 * A Room joins whatever its token names (the tests' token IS the room name the server minted it for), records the
 * mic tracks published into it, and can be driven from outside: people join and leave, people talk, the server
 * closes the room. `lk` holds every Room made and every mic capture, so a test can ask "where is the mic open?".
 * A web-audio fake (`FakeAudioContext`) records every node, so a test can read a net's duck and placement.
 * Loading this file also gives the test file a BroadcastChannel of its own (`SameRealmChannel`, below).
 */
type Handler = (...args: unknown[]) => void;

export const DisconnectReason = {
    UNKNOWN_REASON: 0, CLIENT_INITIATED: 1, DUPLICATE_IDENTITY: 2, SERVER_SHUTDOWN: 3, PARTICIPANT_REMOVED: 4, ROOM_DELETED: 5,
} as const;

export const RoomEvent = {
    Connected: 'connected', Disconnected: 'disconnected', ActiveSpeakersChanged: 'activeSpeakersChanged',
    ParticipantConnected: 'participantConnected', ParticipantDisconnected: 'participantDisconnected',
    ParticipantAttributesChanged: 'participantAttributesChanged',
    TrackSubscribed: 'trackSubscribed', TrackUnsubscribed: 'trackUnsubscribed',
} as const;

export const Track = { Kind: { Audio: 'audio' }, Source: { Microphone: 'microphone' } } as const;

export class FakeMediaTrack {
    kind = 'audio';
    stopped = false;
    clone(): FakeMediaTrack {
        lk.clones += 1;
        const copy = new FakeMediaTrack();
        lk.cloned.push(copy);
        return copy;
    }
    stop(): void {
        this.stopped = true;
    }
}

export class LocalAudioTrack {
    muted = false;
    stopped = false;
    constructor(public mediaStreamTrack: FakeMediaTrack) { /* nothing to do */ }
    async mute(): Promise<this> {
        this.muted = true;
        return this;
    }
    async unmute(): Promise<this> {
        this.muted = false;
        return this;
    }
    /** As livekit-client's LocalTrack.stop(): the media track under it stops too (the device is let go). */
    stop(): void {
        this.stopped = true;
        this.mediaStreamTrack.stop();
    }
}

export async function createLocalAudioTrack(): Promise<LocalAudioTrack> {
    lk.captures += 1;
    // A test can hold the browser's permission prompt open.
    if (lk.captureGate) await lk.captureGate;
    if (lk.refuseMic) throw new Error('NotAllowedError');
    const track = new LocalAudioTrack(new FakeMediaTrack());
    lk.captured.push(track);
    return track;
}

interface FakePerson {
    identity: string;
    name: string;
    attributes: Record<string, string>;
}

export class FakeRoom {
    name = '';
    state: 'new' | 'connected' | 'gone' = 'new';
    remoteParticipants = new Map<string, FakePerson>();
    /** The mic tracks this tab published here. */
    published: LocalAudioTrack[] = [];
    localParticipant = {
        identity: '7',
        publishTrack: async (t: LocalAudioTrack) => {
            // A test can hold the publish open (LiveKit still negotiating) and decide how it ends.
            if (lk.publishGate) await lk.publishGate;
            if (lk.publishRejects) throw new Error('publishing rejected: the engine is not connected');
            this.published.push(t);
            return {};
        },
    };
    private handlers = new Map<string, Handler[]>();

    constructor() {
        lk.rooms.push(this);
    }

    on(event: string, fn: Handler): this {
        this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
        return this;
    }

    emit(event: string, ...args: unknown[]): void {
        for (const fn of this.handlers.get(event) ?? []) fn(...args);
    }

    async connect(_url: string, token: string): Promise<void> {
        if (lk.failConnect.has(token)) throw new Error('could not establish signal connection');
        this.name = token;
        this.state = 'connected';
    }

    disconnect(): void {
        if (this.state === 'gone') return;
        this.state = 'gone';
        this.emit(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
    }

    /** The server ends the room (LiveKit deleteRoom): everyone on it is disconnected. */
    serverClose(reason: number = DisconnectReason.ROOM_DELETED): void {
        this.state = 'gone';
        this.emit(RoomEvent.Disconnected, reason);
    }

    arrive(identity: string, name: string, listen?: 'talk' | 'monitor'): void {
        this.remoteParticipants.set(identity, { identity, name, attributes: listen ? { 'myrsi.listen': listen } : {} });
        this.emit(RoomEvent.ParticipantConnected);
    }

    depart(identity: string): void {
        this.remoteParticipants.delete(identity);
        this.emit(RoomEvent.ParticipantDisconnected);
    }

    speak(...names: string[]): void {
        this.emit(RoomEvent.ActiveSpeakersChanged, names.map((n) => ({ isLocal: false, name: n, identity: n })));
    }

    /** Is the member's mic open here? */
    get micOpen(): boolean {
        return this.published.some((t) => !t.muted);
    }
}

export const lk = {
    rooms: [] as FakeRoom[],
    failConnect: new Set<string>(),
    captures: 0,
    clones: 0,
    /** Every clone of the mic capture made: a clone left unstopped keeps the device open. */
    cloned: [] as FakeMediaTrack[],
    /** Every capture the browser handed over. */
    captured: [] as LocalAudioTrack[],
    refuseMic: false,
    /** While set, the browser's mic prompt waits for it. */
    captureGate: null as Promise<void> | null,
    /** While set, publishTrack waits for it; with publishRejects it then fails. */
    publishGate: null as Promise<void> | null,
    publishRejects: false,
    reset(): void {
        this.rooms = [];
        this.failConnect.clear();
        this.captures = 0;
        this.clones = 0;
        this.cloned = [];
        this.captured = [];
        this.refuseMic = false;
        this.captureGate = null;
        this.publishGate = null;
        this.publishRejects = false;
        SameRealmChannel.open.clear();
    },
    /** The live Room on `name` (never one that has gone). */
    room(name: string): FakeRoom {
        const r = this.rooms.find((x) => x.name === name && x.state === 'connected');
        if (!r) throw new Error(`no live room ${name} (rooms: ${this.rooms.map((x) => `${x.name}:${x.state}`).join(', ')})`);
        return r;
    },
    live(): string[] {
        return this.rooms.filter((x) => x.state === 'connected').map((x) => x.name);
    },
    /** Rooms with the member's mic open. */
    keyed(): string[] {
        return this.rooms.filter((x) => x.state === 'connected' && x.micOpen).map((x) => x.name);
    },
};

// ── The browser's other tabs ──────────────────────────────────────────────────────────────────

type ChannelListener = (e: MessageEvent) => void;

/**
 * The dock tells this browser's other tabs when it turns voice on (contexts/RadioContext.tsx, VOICE_TAB_CHANNEL), and a
 * tab that hears it goes off. A screen file is handed Node's BroadcastChannel, which reaches every worker thread of the
 * run: two radio files running at once in two workers each heard the other turn voice on and dropped its rooms, so they
 * passed alone and failed together. This one reaches only the channels of this test file, never the sender, on a
 * microtask (a tab's message arrives after the post). It is the global from the moment this fixture loads; a test that
 * plays the other tab itself stubs over it.
 */
export class SameRealmChannel {
    static open = new Set<SameRealmChannel>();
    onmessage: ChannelListener | null = null;
    private listeners = new Set<ChannelListener>();
    constructor(readonly name: string) {
        SameRealmChannel.open.add(this);
    }
    postMessage(data: unknown): void {
        if (!SameRealmChannel.open.has(this)) throw new DOMException('BroadcastChannel is closed', 'InvalidStateError');
        const to = [...SameRealmChannel.open].filter((c) => c !== this && c.name === this.name);
        queueMicrotask(() => { for (const c of to) c.deliver(data); });
    }
    addEventListener(type: string, fn: ChannelListener): void {
        if (type === 'message') this.listeners.add(fn);
    }
    removeEventListener(type: string, fn: ChannelListener): void {
        if (type === 'message') this.listeners.delete(fn);
    }
    close(): void {
        SameRealmChannel.open.delete(this);
    }
    private deliver(data: unknown): void {
        if (!SameRealmChannel.open.has(this)) return;
        const e = new MessageEvent('message', { data });
        this.onmessage?.(e);
        for (const fn of this.listeners) fn(e);
    }
}
(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = SameRealmChannel;

export const fakeLiveKitModule = {
    Room: FakeRoom, RoomEvent, Track, DisconnectReason, LocalAudioTrack, createLocalAudioTrack,
};

// ── Web audio ─────────────────────────────────────────────────────────────────────────────────

export class FakeParam {
    targets: number[] = [];
    constructor(public value: number) { /* initial */ }
    setTargetAtTime(v: number): void {
        this.value = v;
        this.targets.push(v);
    }
    cancelScheduledValues(): void { /* nothing scheduled ahead */ }
}

export class FakeNode {
    out: unknown[] = [];
    connect(n: unknown): unknown {
        this.out.push(n);
        return n;
    }
    disconnect(): void {
        this.out = [];
    }
}

export class FakeGain extends FakeNode {
    gain = new FakeParam(1);
}

export class FakePanner extends FakeNode {
    pan = new FakeParam(0);
}

export const audio = {
    contexts: [] as FakeAudioContext[],
    reset(): void {
        this.contexts = [];
    },
    get ctx(): FakeAudioContext {
        const c = this.contexts[this.contexts.length - 1];
        if (!c) throw new Error('no audio context');
        return c;
    },
};

export class FakeAudioContext {
    state = 'running';
    currentTime = 0;
    destination = new FakeNode();
    gains: FakeGain[] = [];
    panners: FakePanner[] = [];
    sources: FakeNode[] = [];
    constructor() {
        audio.contexts.push(this);
    }
    createGain(): FakeGain {
        const g = new FakeGain();
        this.gains.push(g);
        return g;
    }
    createStereoPanner(): FakePanner {
        const p = new FakePanner();
        this.panners.push(p);
        return p;
    }
    createMediaElementSource(): FakeNode {
        const s = new FakeNode();
        this.sources.push(s);
        return s;
    }
    resume(): Promise<void> {
        return Promise.resolve();
    }
    close(): Promise<void> {
        return Promise.resolve();
    }
    /** The bus (the duck) of the panner at `index`: the gain that feeds it. */
    busOf(panner: FakePanner): FakeGain {
        const bus = this.gains.find((g) => g.out.includes(panner));
        if (!bus) throw new Error('no bus feeds that panner');
        return bus;
    }
}
