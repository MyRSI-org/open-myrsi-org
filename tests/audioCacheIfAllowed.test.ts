// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playCachedSoundIfAllowed } from '../lib/audioCache';

// =============================================================================
// A sound owed at a moment, before the page may have been used (lib/audioCache.ts; the sign-in sound). A page opened from a
// redirect has had no click or key, and the browser refuses play() (NotAllowedError). Played at the member's first click,
// after the dashboard had loaded, it was "a wasted sound at this point". So.
//   - a browser that allows it plays it at once, once, at the volume given;
//   - refused for want of a gesture, it is dropped without a word: the first click or key afterwards plays nothing;
//   - any other refusal (a file that will not load) is warned; nothing retries, nothing throws.
// =============================================================================

const URL_ = '/media/signin.mp3';

/** Each play() asked for: the file, the volume, and whether the browser let it sound. */
let plays: Array<{ src: string; volume: number; sounded: boolean }>;
/** What the browser answers the next play(): allowed, refused for want of a gesture, another failure, or a throw. */
let answer: 'allow' | 'no-gesture' | 'broken' | 'throws' | 'nothing';

const settle = () => vi.advanceTimersByTimeAsync(0);
const ours = () => plays.filter((p) => p.src.endsWith(URL_));
const sounded = () => ours().filter((p) => p.sounded);
/** The member's first click, key and finger: from here on the browser would let the page play. */
const gestures = () => {
    answer = 'allow';
    for (const [type, init] of [['pointerdown', { pointerType: 'mouse' }], ['keydown', { key: 'a' }], ['pointerup', { pointerType: 'touch' }], ['touchend', {}]] as const) {
        const e = new Event(type, { bubbles: true });
        Object.assign(e, init);
        document.body.dispatchEvent(e);
    }
};

beforeEach(() => {
    vi.useFakeTimers();
    plays = [];
    answer = 'no-gesture';
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
        const now = answer;
        plays.push({ src: this.src, volume: this.volume, sounded: now === 'allow' });
        if (now === 'throws') throw new Error('no audio here');
        if (now === 'nothing') return undefined as unknown as Promise<void>;
        if (now === 'allow') return Promise.resolve();
        return Promise.reject(now === 'no-gesture'
            ? new DOMException('play() failed because the user didn\'t interact with the document first.', 'NotAllowedError')
            : new DOMException('The element has no supported sources.', 'NotSupportedError'));
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('a sound owed at a moment, before the page may have been used', () => {
    it('a browser that allows it plays it at once, once, at the volume given; a later gesture plays nothing more', async () => {
        answer = 'allow';
        playCachedSoundIfAllowed(URL_, 50);
        await settle();
        expect(sounded()).toHaveLength(1);
        expect(sounded()[0].volume).toBeCloseTo(0.5);
        gestures();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(ours()).toHaveLength(1);
    });

    it('refused for want of a gesture: dropped without a word, and the first click or key afterwards plays nothing', async () => {
        playCachedSoundIfAllowed(URL_, 50);
        await settle();
        expect(ours()).toHaveLength(1);
        expect(sounded()).toHaveLength(0);
        // The refusal is the browser's rule, not a fault: no warning.
        expect(console.warn).not.toHaveBeenCalled();
        gestures();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(ours()).toHaveLength(1);
        expect(sounded()).toHaveLength(0);
    });

    it('any other refusal (a file that will not load) is warned once and dropped: nothing retries', async () => {
        answer = 'broken';
        playCachedSoundIfAllowed(URL_, 50);
        await settle();
        expect(console.warn).toHaveBeenCalledTimes(1);
        gestures();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(ours()).toHaveLength(1);
    });

    it('never throws: no URL, a play() that throws, a play() that answers nothing', async () => {
        expect(() => playCachedSoundIfAllowed(undefined, 50)).not.toThrow();
        expect(() => playCachedSoundIfAllowed('', 50)).not.toThrow();
        expect(ours()).toHaveLength(0);
        answer = 'throws';
        expect(() => playCachedSoundIfAllowed(URL_, 50)).not.toThrow();
        expect(console.warn).toHaveBeenCalledTimes(1);
        answer = 'nothing';
        expect(() => playCachedSoundIfAllowed(URL_, 50)).not.toThrow();
        await settle();
        expect(ours()).toHaveLength(2);
    });
});
