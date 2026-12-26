/**
 * The emergency message's tone, as the owner set it: "Nothing until the org sets one with the option for built in
 * tone, or external url. We don't want their users getting slammed with a tone they have to alt tab out of game to
 * silence. We just want it to play once."
 *
 * So the tone is the ORG'S CHOICE, stored explicitly in its branding (`eamTone`, beside `eamSoundUrl`): none the default: no
 * sound at all; builtin one short hi-lo cycle synthesised with Web Audio (no asset file, no request to anybody's server); file
 * the org's own file (`eamSoundUrl`: an https URL, or a path on this site), played once. Built-in is never inferred from an empty
 * URL. An org from before the choice existed reads `file` only when it set its own playable file (what v15 played for it), and
 * `none` otherwise. An org that stored `file` with that very link chose it: it is its file, like any other.
 *
 * Nothing loops. One play of the file, or one cycle of the built-in tone, then the handle is `ended`. When the org's
 * file fails to load or play, the built-in cycle plays once in its place (the org chose to be heard). Volume is 1
 * whatever the app's own slider says; the device's volume and mute are the operating system's. A browser that refuses
 * to play sound without a gesture (autoplay policy, NotAllowedError) is reported as `blocked`, and the takeover says
 * so. Nothing here claims "playing" until the browser has actually started.
 *
 * A plain module (no React): the provider (contexts/EamContext.tsx) decides WHEN to ring and owns the one-tone-per-
 * browser lock; this file only reads the choice, makes the sound and reports what happened.
 */

/**
 * An org still holding it with no stored choice never chose it, so it reads `none`; one that stored `file` with it did.
 * Exact match after trim.
 */
export const SEEDED_EAM_SOUND_URLS: readonly string[] = [
    'https://www.myinstants.com/media/sounds/google-pixel-emergency-sos-sound.mp3',
];

/** The org's choice, as stored in `brandingConfig.eamTone` (the write path keeps only these). */
export const EAM_TONE_CHOICES = ['none', 'builtin', 'file'] as const;
export type EamToneChoice = typeof EAM_TONE_CHOICES[number];

export const isEamToneChoice = (v: unknown): v is EamToneChoice =>
    typeof v === 'string' && (EAM_TONE_CHOICES as readonly string[]).includes(v);

/** The two branding keys the tone reads. */
export interface EamToneBranding {
    eamTone?: unknown;
    eamSoundUrl?: unknown;
}

/**
 * A URL the tone may play: https, or a path on this site. Anything else (http, data:, javascript:, //host) is not. The
 * seeded default only when `chosen`: the org stored `file` with it.
 */
function playableUrl(raw: unknown, chosen = false): string | null {
    const url = typeof raw === 'string' ? raw.trim() : '';
    if (url === '' || (!chosen && SEEDED_EAM_SOUND_URLS.includes(url))) return null;
    if (/^https:\/\/[^\s]+$/i.test(url) || /^\/(?!\/)[^\s]*$/.test(url)) return url;
    return null;
}

/**
 * What the org chose. A stored choice wins. Without one (an org from before it existed): its own playable file reads
 * `file`, everything else (empty, the seeded default, junk) reads `none`. Never `builtin` by inference.
 */
export function eamToneChoiceOf(b: EamToneBranding | null | undefined): EamToneChoice {
    const stored = b?.eamTone;
    if (isEamToneChoice(stored)) return stored;
    return playableUrl(b?.eamSoundUrl) !== null ? 'file' : 'none';
}

export type EamToneSource = { kind: 'none' } | { kind: 'synth' } | { kind: 'url'; url: string };

/**
 * What sounds: nothing, the built-in cycle, or the org's file. `file` with no playable URL is nothing; a stored `file`
 * plays the link the org saved, the seeded default included.
 */
export function eamToneSource(b: EamToneBranding | null | undefined): EamToneSource {
    const choice = eamToneChoiceOf(b);
    if (choice === 'builtin') return { kind: 'synth' };
    if (choice === 'file') {
        const url = playableUrl(b?.eamSoundUrl, b?.eamTone === 'file');
        return url !== null ? { kind: 'url', url } : { kind: 'none' };
    }
    return { kind: 'none' };
}

/**
 * The file worth warming in the audio cache ahead of an emergency (DataContext prefetches the org's sounds when its
 * branding lands): the org's own file when it chose it, or nothing.
 */
export function eamTonePrefetchUrl(b: EamToneBranding | null | undefined): string | null {
    const src = eamToneSource(b);
    return src.kind === 'url' ? src.url : null;
}

/**
 * What the tone is doing:
 *   starting  asked to play, the browser has not started yet (never said as "playing");
 *   playing   sounding;
 *   blocked   the browser refused to play without a gesture (autoplay policy);
 *   failed    nothing could sound (no Web Audio and the org's file failed, or no Web Audio at all);
 *   ended     it played through, once;
 *   stopped   stop() was called (acknowledged, or the takeover moved on).
 * The last four are final: a handle never sounds again once it reaches one.
 */
export type EamTonePlayState = 'starting' | 'playing' | 'blocked' | 'failed' | 'ended' | 'stopped';

const FINAL: ReadonlySet<EamTonePlayState> = new Set(['blocked', 'failed', 'ended', 'stopped']);

export interface EamToneHandle {
    state(): EamTonePlayState;
    /** Which path is sounding (or about to): the org's file, the built-in cycle, or nothing yet. */
    source(): 'url' | 'synth' | null;
    /** Stop now. Idempotent; a final state is kept (an `ended` tone stays `ended`). */
    stop(): void;
    /** Called on every change of state. Returns the unsubscribe. */
    onChange(cb: (state: EamTonePlayState) => void): () => void;
}

/** The built-in tone: two tones alternating (a "hi-lo") on a square wave. */
export const EAM_ALARM_HIGH_HZ = 960;
export const EAM_ALARM_LOW_HZ = 770;
/** Each tone lasts this long. */
export const EAM_ALARM_STEP_S = 0.35;
/** One cycle: hi, lo, hi, lo. About a second and a half, then silence. */
export const EAM_ALARM_STEPS = 4;
/** The built-in tone's whole length. */
export const EAM_ALARM_MS = Math.round(EAM_ALARM_STEPS * EAM_ALARM_STEP_S * 1000);
/** The level. A square wave at full scale clips and hurts; this is loud without clipping. */
export const EAM_ALARM_LEVEL = 0.2;
/** How long a suspended AudioContext gets to start before the tone is reported blocked. */
export const EAM_RESUME_GRACE_MS = 400;

const isNotAllowed = (e: unknown): boolean =>
    typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'NotAllowedError';

type AudioContextCtor = new () => AudioContext;

function audioContextCtor(): AudioContextCtor | null {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
    return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Play the tone once. `source` is what eamToneSource resolved (the provider never calls this for `none`; if it does,
 * the handle is `ended` at once and nothing sounds).
 */
export function startEamTone(opts: { source: EamToneSource }): EamToneHandle {
    let state: EamTonePlayState = 'starting';
    let sounding: 'url' | 'synth' | null = null;
    const listeners = new Set<(s: EamTonePlayState) => void>();

    let audio: HTMLAudioElement | null = null;
    let onAudioError: (() => void) | null = null;
    let onAudioEnded: (() => void) | null = null;
    let synth: { ctx: AudioContext; osc: OscillatorNode } | null = null;
    let endTimer: ReturnType<typeof setTimeout> | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const set = (next: EamTonePlayState) => {
        if (state === next || FINAL.has(state)) return;
        state = next;
        for (const cb of [...listeners]) {
            try { cb(next); } catch { /* a listener's failure is its own */ }
        }
    };

    const dropAudio = () => {
        const a = audio;
        if (!a) return;
        audio = null;
        if (onAudioError) a.removeEventListener('error', onAudioError);
        if (onAudioEnded) a.removeEventListener('ended', onAudioEnded);
        onAudioError = null;
        onAudioEnded = null;
        try { a.pause(); } catch { /* already stopped */ }
        try { a.removeAttribute('src'); } catch { /* detached */ }
    };

    const dropSynth = () => {
        const s = synth;
        if (!s) return;
        synth = null;
        try { s.osc.stop(); } catch { /* not started, or already stopped */ }
        try { void s.ctx.close().catch(() => undefined); } catch { /* closing an already-closed context */ }
    };

    const finish = (next: 'blocked' | 'failed' | 'ended' | 'stopped') => {
        if (FINAL.has(state)) return;
        if (endTimer !== null) clearTimeout(endTimer);
        if (graceTimer !== null) clearTimeout(graceTimer);
        endTimer = null;
        graceTimer = null;
        dropAudio();
        dropSynth();
        set(next);
    };

    /** The built-in cycle sounds from now: it ends when its last step does. */
    const synthPlaying = () => {
        if (FINAL.has(state)) return;
        set('playing');
        if (endTimer === null) endTimer = setTimeout(() => { endTimer = null; finish('ended'); }, EAM_ALARM_MS + 50);
    };

    const startSynth = () => {
        if (FINAL.has(state)) return;
        const Ctor = audioContextCtor();
        if (!Ctor) { finish('failed'); return; }
        let ctx: AudioContext;
        try { ctx = new Ctor(); } catch { finish('failed'); return; }
        try {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'square';
            const t0 = ctx.currentTime + 0.02;
            for (let i = 0; i < EAM_ALARM_STEPS; i += 1) {
                osc.frequency.setValueAtTime(i % 2 === 0 ? EAM_ALARM_HIGH_HZ : EAM_ALARM_LOW_HZ, t0 + i * EAM_ALARM_STEP_S);
            }
            gain.gain.setValueAtTime(EAM_ALARM_LEVEL, t0);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(t0);
            osc.stop(t0 + EAM_ALARM_STEPS * EAM_ALARM_STEP_S);
            synth = { ctx, osc };
        } catch {
            try { void ctx.close().catch(() => undefined); } catch { /* nothing to close */ }
            finish('failed');
            return;
        }
        sounding = 'synth';
        if (ctx.state === 'running') { synthPlaying(); return; }
        // A context made without a gesture starts suspended (autoplay policy). Ask it to start;
        // if it has not started within the grace, the browser is refusing: say so.
        graceTimer = setTimeout(() => {
            graceTimer = null;
            if (synth?.ctx === ctx && ctx.state !== 'running') finish('blocked');
        }, EAM_RESUME_GRACE_MS);
        let resumed: Promise<void>;
        try { resumed = ctx.resume(); } catch { finish('blocked'); return; }
        resumed.then(
            () => {
                if (synth?.ctx !== ctx || FINAL.has(state)) return;
                if (ctx.state === 'running') {
                    if (graceTimer !== null) clearTimeout(graceTimer);
                    graceTimer = null;
                    synthPlaying();
                }
            },
            () => { if (synth?.ctx === ctx) finish('blocked'); },
        );
    };

    const startUrl = (url: string) => {
        let a: HTMLAudioElement;
        try { a = new Audio(); } catch { startSynth(); return; }
        audio = a;
        sounding = 'url';
        // The org's file failed to load or play: the built-in cycle plays once in its place.
        const fallBack = () => {
            if (audio !== a || FINAL.has(state)) return;
            dropAudio();
            startSynth();
        };
        const ended = () => { if (audio === a) finish('ended'); };
        onAudioError = fallBack;
        onAudioEnded = ended;
        a.addEventListener('error', fallBack);
        a.addEventListener('ended', ended);
        a.loop = false;
        a.volume = 1;
        a.preload = 'auto';
        a.src = url;
        let played: Promise<void> | undefined;
        try {
            played = a.play();
        } catch (e) {
            if (isNotAllowed(e)) finish('blocked');
            else fallBack();
            return;
        }
        if (played && typeof played.then === 'function') {
            played.then(
                () => { if (audio === a) set('playing'); },
                (e: unknown) => {
                    if (audio !== a || FINAL.has(state)) return;
                    if (isNotAllowed(e)) finish('blocked');
                    else fallBack();
                },
            );
        } else if (audio === a) {
            set('playing');
        }
    };

    const src = opts.source;
    if (src.kind === 'url') startUrl(src.url);
    else if (src.kind === 'synth') startSynth();
    else finish('ended');

    return {
        state: () => state,
        source: () => sounding,
        stop: () => finish('stopped'),
        onChange: (cb) => {
            listeners.add(cb);
            return () => { listeners.delete(cb); };
        },
    };
}
