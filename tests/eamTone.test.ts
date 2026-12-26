// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    EAM_ALARM_HIGH_HZ, EAM_ALARM_LEVEL, EAM_ALARM_LOW_HZ, EAM_ALARM_MS, EAM_ALARM_STEPS, EAM_ALARM_STEP_S, EAM_RESUME_GRACE_MS,
    SEEDED_EAM_SOUND_URLS, eamToneChoiceOf, eamTonePrefetchUrl, eamToneSource, startEamTone, type EamTonePlayState,
} from '../lib/eamTone';

// =============================================================================
// As the owner set it — the emergency message's tone (lib/eamTone.ts). Pinned, by playing it
// against fakes of the two browser APIs it uses (jsdom has neither a playable HTMLAudioElement
// nor Web Audio — both are stubbed here, never in tests/setup.ts).
//   - the org CHOOSES: none (the default), the built-in tone or its own file. Built-in is never
//     inferred from an empty URL; the seeded third-party URL is never the org's choice;
//   - it plays ONCE: the file with no loop, the built-in tone one short cycle, then `ended`;
//   - the org's file plays at FULL volume whatever the app's slider says;
//   - a file that fails to load or play falls back to one built-in cycle;
//   - a browser that refuses to play (autoplay, NotAllowedError) is REPORTED as blocked;
//   - "playing" is said only once the browser started; stop() is idempotent.
// =============================================================================

const ORG_URL = 'https://cdn.example.org/sounds/eam.mp3';
const FILE = { kind: 'url', url: ORG_URL } as const;
const SYNTH = { kind: 'synth' } as const;

interface FakeAudio {
    src: string;
    loop: boolean;
    volume: number;
    preload: string;
    paused: boolean;
    play: () => Promise<void> | undefined;
    pause: () => void;
    removeAttribute: (name: string) => void;
    addEventListener: (type: string, fn: () => void) => void;
    removeEventListener: (type: string, fn: () => void) => void;
    fire: (type: string) => void;
}

const audios: FakeAudio[] = [];
let playResult: () => Promise<void> | undefined;

function installAudio() {
    playResult = () => Promise.resolve();
    class Audio implements FakeAudio {
        src = '';
        loop = false;
        volume = 0.37;
        preload = '';
        paused = true;
        private listeners = new Map<string, Set<() => void>>();
        constructor() { audios.push(this); }
        play() { this.paused = false; return playResult(); }
        pause() { this.paused = true; }
        removeAttribute(name: string) { if (name === 'src') this.src = ''; }
        addEventListener(type: string, fn: () => void) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set());
            this.listeners.get(type)?.add(fn);
        }
        removeEventListener(type: string, fn: () => void) { this.listeners.get(type)?.delete(fn); }
        fire(type: string) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn(); }
    }
    vi.stubGlobal('Audio', Audio);
}

interface FakeParam { calls: Array<[number, number]>; setValueAtTime: (v: number, t: number) => void }
const param = (): FakeParam => {
    const p: FakeParam = { calls: [], setValueAtTime: (v, t) => { p.calls.push([v, t]); } };
    return p;
};

interface FakeContext {
    state: 'running' | 'suspended' | 'closed';
    currentTime: number;
    destination: object;
    closed: boolean;
    oscillators: Array<{ type: string; frequency: FakeParam; started: number | null; scheduledStop: number | null; immediateStops: number }>;
    gains: Array<{ gain: FakeParam }>;
    resumeImpl: () => Promise<void>;
}

const contexts: FakeContext[] = [];
let contextState: 'running' | 'suspended' = 'running';
let resumeImpl: (ctx: FakeContext) => Promise<void> = () => Promise.resolve();

function installAudioContext() {
    class AudioContext implements FakeContext {
        state: 'running' | 'suspended' | 'closed' = contextState;
        currentTime = 0;
        destination = {};
        closed = false;
        oscillators: FakeContext['oscillators'] = [];
        gains: FakeContext['gains'] = [];
        resumeImpl = () => resumeImpl(this);
        constructor() { contexts.push(this); }
        createOscillator() {
            const osc = {
                type: 'sine', frequency: param(), started: null as number | null, scheduledStop: null as number | null, immediateStops: 0,
                connect: (n: unknown) => n,
                start: (t: number) => { osc.started = t; },
                // stop(t) schedules the end of the cap; stop() is "now".
                stop: (t?: number) => { if (t === undefined) osc.immediateStops += 1; else osc.scheduledStop = t; },
            };
            this.oscillators.push(osc);
            return osc;
        }
        createGain() {
            const g = { gain: param(), connect: (n: unknown) => n };
            this.gains.push(g);
            return g;
        }
        resume() { return this.resumeImpl(); }
        close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
    }
    vi.stubGlobal('AudioContext', AudioContext);
}

const states = (handle: { onChange: (cb: (s: EamTonePlayState) => void) => () => void }) => {
    const seen: EamTonePlayState[] = [];
    handle.onChange((s) => seen.push(s));
    return seen;
};

beforeEach(() => {
    vi.useFakeTimers();
    audios.length = 0;
    contexts.length = 0;
    contextState = 'running';
    resumeImpl = () => Promise.resolve();
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('what the org chose', () => {
    it('nothing chosen is none: no key, an empty URL, the seeded default (however padded), junk', () => {
        expect(SEEDED_EAM_SOUND_URLS).toContain('https://www.myinstants.com/media/sounds/google-pixel-emergency-sos-sound.mp3');
        for (const b of [undefined, null, {}, { eamSoundUrl: '' }, { eamSoundUrl: '   ' }, ...SEEDED_EAM_SOUND_URLS.map((u) => ({ eamSoundUrl: `  ${u}\n` }))]) {
            expect(eamToneChoiceOf(b), JSON.stringify(b)).toBe('none');
            expect(eamToneSource(b), JSON.stringify(b)).toEqual({ kind: 'none' });
        }
    });

    it('built-in is only ever the stored choice, never inferred from an empty URL', () => {
        expect(eamToneSource({ eamTone: 'builtin' })).toEqual({ kind: 'synth' });
        expect(eamToneSource({ eamTone: 'builtin', eamSoundUrl: ORG_URL })).toEqual({ kind: 'synth' });
        expect(eamToneSource({ eamSoundUrl: '' })).toEqual({ kind: 'none' });
    });

    it('a stored choice wins over the URL; an unknown stored value is ignored', () => {
        expect(eamToneSource({ eamTone: 'none', eamSoundUrl: ORG_URL })).toEqual({ kind: 'none' });
        expect(eamToneSource({ eamTone: 'file', eamSoundUrl: ORG_URL })).toEqual({ kind: 'url', url: ORG_URL });
        expect(eamToneChoiceOf({ eamTone: 'loop', eamSoundUrl: '' })).toBe('none');
    });

    it('an org from before the choice with its own playable file reads file (what v15 played for it)', () => {
        expect(eamToneChoiceOf({ eamSoundUrl: ORG_URL })).toBe('file');
        expect(eamToneSource({ eamSoundUrl: '/media/eam.mp3' })).toEqual({ kind: 'url', url: '/media/eam.mp3' });
        // Another file on the seeded site is the org's own choice.
        expect(eamToneSource({ eamSoundUrl: 'https://www.myinstants.com/media/sounds/other.mp3' })).toEqual({ kind: 'url', url: 'https://www.myinstants.com/media/sounds/other.mp3' });
    });

    it('its own file is played only from https or this site; anything else is nothing', () => {
        for (const v of ['http://cdn.example.org/a.mp3', '//evil.example/a.mp3', 'data:audio/mp3;base64,AAAA', 'javascript:alert(1)', 'media/eam.mp3', '']) {
            expect(eamToneSource({ eamTone: 'file', eamSoundUrl: v }), v).toEqual({ kind: 'none' });
        }
    });

    it('an org that CHOSE its own file with the old default link chose it: that file is its sound (as the owner reported it, 2026-12-05)', () => {
        for (const seeded of SEEDED_EAM_SOUND_URLS) {
            expect(eamToneChoiceOf({ eamTone: 'file', eamSoundUrl: seeded })).toBe('file');
            expect(eamToneSource({ eamTone: 'file', eamSoundUrl: ` ${seeded} ` })).toEqual({ kind: 'url', url: seeded });
            expect(eamTonePrefetchUrl({ eamTone: 'file', eamSoundUrl: seeded })).toBe(seeded);
            // Any other choice, or none stored, is still never that file.
            expect(eamToneSource({ eamTone: 'none', eamSoundUrl: seeded })).toEqual({ kind: 'none' });
            expect(eamToneSource({ eamTone: 'builtin', eamSoundUrl: seeded })).toEqual({ kind: 'synth' });
        }
    });

    it('only the org\'s chosen file is ever warmed: never the seeded default it did not choose, never a file it did not choose', () => {
        for (const seeded of SEEDED_EAM_SOUND_URLS) expect(eamTonePrefetchUrl({ eamSoundUrl: seeded })).toBeNull();
        expect(eamTonePrefetchUrl(null)).toBeNull();
        expect(eamTonePrefetchUrl({ eamTone: 'none', eamSoundUrl: ORG_URL })).toBeNull();
        expect(eamTonePrefetchUrl({ eamTone: 'builtin', eamSoundUrl: ORG_URL })).toBeNull();
        expect(eamTonePrefetchUrl({ eamTone: 'file', eamSoundUrl: ` ${ORG_URL} ` })).toBe(ORG_URL);
    });
});

describe("the org's own file", () => {
    beforeEach(() => { installAudio(); installAudioContext(); });

    it('plays ONCE at full volume (no loop; the app slider is not consulted), says playing only once it started, ended when it ends', async () => {
        let release!: () => void;
        playResult = () => new Promise<void>((resolve) => { release = resolve; });
        const handle = startEamTone({ source: FILE });
        const seen = states(handle);
        expect(audios).toHaveLength(1);
        expect(audios[0].src).toBe(ORG_URL);
        expect(audios[0].volume).toBe(1);
        expect(audios[0].loop).toBe(false);
        expect(handle.state()).toBe('starting');
        expect(handle.source()).toBe('url');
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(handle.state()).toBe('playing');
        expect(seen).toEqual(['playing']);
        expect(contexts).toHaveLength(0);
        audios[0].fire('ended');
        expect(handle.state()).toBe('ended');
        expect(seen).toEqual(['playing', 'ended']);
        expect(audios[0].paused).toBe(true);
        // Nothing plays it again: no second element, no alarm after it.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(audios).toHaveLength(1);
        expect(contexts).toHaveLength(0);
    });

    it('a browser that refuses to play (NotAllowedError) is reported as blocked, with nothing else tried', async () => {
        playResult = () => Promise.reject(Object.assign(new Error('no gesture'), { name: 'NotAllowedError' }));
        const handle = startEamTone({ source: FILE });
        await vi.advanceTimersByTimeAsync(0);
        expect(handle.state()).toBe('blocked');
        expect(contexts).toHaveLength(0);
        expect(audios[0].paused).toBe(true);
    });

    it('a file that will not play falls back to one built-in cycle', async () => {
        playResult = () => Promise.reject(Object.assign(new Error('decode'), { name: 'NotSupportedError' }));
        const handle = startEamTone({ source: FILE });
        await vi.advanceTimersByTimeAsync(0);
        expect(contexts).toHaveLength(1);
        expect(contexts[0].oscillators[0].started).not.toBeNull();
        expect(handle.source()).toBe('synth');
        expect(handle.state()).toBe('playing');
        expect(audios[0].paused).toBe(true);
        expect(audios[0].src).toBe('');
        handle.stop();
    });

    it('a load error after it started also falls back to one built-in cycle (the org chose to be heard)', async () => {
        const handle = startEamTone({ source: FILE });
        await vi.advanceTimersByTimeAsync(0);
        expect(handle.state()).toBe('playing');
        audios[0].fire('error');
        expect(contexts).toHaveLength(1);
        expect(handle.source()).toBe('synth');
        expect(handle.state()).toBe('playing');
        handle.stop();
    });
});

describe('the built-in tone', () => {
    beforeEach(() => { installAudio(); installAudioContext(); });

    it('none makes no sound at all: no audio element, no context, ended at once', () => {
        const handle = startEamTone({ source: { kind: 'none' } });
        expect(audios).toHaveLength(0);
        expect(contexts).toHaveLength(0);
        expect(handle.state()).toBe('ended');
    });

    it('is ONE short cycle: two tones alternating on a square wave, at a level that does not clip, then it ends', async () => {
        const handle = startEamTone({ source: SYNTH });
        const ctx = contexts[0];
        const osc = ctx.oscillators[0];
        expect(osc.type).toBe('square');
        expect(osc.frequency.calls.map(([v]) => v)).toEqual([EAM_ALARM_HIGH_HZ, EAM_ALARM_LOW_HZ, EAM_ALARM_HIGH_HZ, EAM_ALARM_LOW_HZ]);
        expect(EAM_ALARM_STEPS).toBe(4);
        expect(EAM_ALARM_MS).toBeLessThanOrEqual(2_000);
        // Scheduled to stop at the end of the one cycle, not looped or held.
        expect(osc.scheduledStop).toBeCloseTo((osc.started ?? 0) + EAM_ALARM_STEPS * EAM_ALARM_STEP_S, 5);
        expect(ctx.gains[0].gain.calls[0][0]).toBe(EAM_ALARM_LEVEL);
        expect(EAM_ALARM_LEVEL).toBeLessThan(0.5);
        expect(handle.state()).toBe('playing');
        await vi.advanceTimersByTimeAsync(EAM_ALARM_MS + 50);
        expect(handle.state()).toBe('ended');
        expect(ctx.closed).toBe(true);
        expect(contexts).toHaveLength(1);
    });

    it('a context that will not start within the grace is reported as blocked (autoplay)', async () => {
        contextState = 'suspended';
        resumeImpl = () => new Promise<void>(() => { /* never: no gesture */ });
        const handle = startEamTone({ source: SYNTH });
        expect(handle.state()).toBe('starting');
        await vi.advanceTimersByTimeAsync(EAM_RESUME_GRACE_MS + 1);
        expect(handle.state()).toBe('blocked');
        expect(contexts[0].closed).toBe(true);
    });

    it('a suspended context that does start is playing', async () => {
        contextState = 'suspended';
        resumeImpl = (ctx) => { ctx.state = 'running'; return Promise.resolve(); };
        const handle = startEamTone({ source: SYNTH });
        await vi.advanceTimersByTimeAsync(0);
        expect(handle.state()).toBe('playing');
        handle.stop();
    });

    it('no Web Audio at all: failed — never a claim that something is playing', () => {
        vi.stubGlobal('AudioContext', undefined);
        const handle = startEamTone({ source: SYNTH });
        expect(handle.state()).toBe('failed');
    });

    it('the org file failing in a browser with no Web Audio is failed too', async () => {
        vi.stubGlobal('AudioContext', undefined);
        playResult = () => Promise.reject(Object.assign(new Error('404'), { name: 'NotSupportedError' }));
        const handle = startEamTone({ source: FILE });
        await vi.advanceTimersByTimeAsync(0);
        expect(handle.state()).toBe('failed');
    });
});

describe('the stop', () => {
    beforeEach(() => { installAudio(); installAudioContext(); });

    it('stop() is idempotent and final: one change, no sound after it, and the end no longer fires', async () => {
        const handle = startEamTone({ source: SYNTH });
        const seen = states(handle);
        handle.stop();
        handle.stop();
        expect(handle.state()).toBe('stopped');
        expect(seen).toEqual(['stopped']);
        expect(contexts[0].oscillators[0].immediateStops).toBe(1);
        expect(contexts[0].closed).toBe(true);
        await vi.advanceTimersByTimeAsync(EAM_ALARM_MS + 1_000);
        expect(handle.state()).toBe('stopped');
        expect(seen).toEqual(['stopped']);
    });

    it('stopping the file stops it where it is', async () => {
        const handle = startEamTone({ source: FILE });
        await vi.advanceTimersByTimeAsync(0);
        handle.stop();
        expect(handle.state()).toBe('stopped');
        expect(audios[0].paused).toBe(true);
        expect(audios[0].src).toBe('');
    });
});
