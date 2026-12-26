/**
 * The emergency message heard on a net.
 *
 * A member with a net up in the dock is the one least able to look at a screen, so their own dock says the message:
 *   - every net is lowered 12 dB at once (the dock's duck, lib/audio/netMix.ts): lowered, never muted, nobody is cut off;
 *   - 1.2 s of the built-in tone (three 0.4 s steps), ONLY when the org chose a tone (nothing until the org sets one).
 *     Always the built-in steps, never the org's file: a net hears a fixed length. It goes to the dock's own output, not
 *     through the dock's volume slider.
 *   - the line spoken once by the browser's speech ("Emergency message from {sender}. {line}", or "Stood down by
 *     {name}. {line}");
 *   - the nets come back on the speech's end, an error, Acknowledge, voice off, or a 20 s ceiling, whichever is first:
 *     a lost `end` event never leaves a net low.
 * No speech in this browser: the tone only (when chosen), and the dock's band says so.
 *
 * Nothing here touches LiveKit: no track is published and nothing is sent to anybody. It plays in this member's own
 * dock, from their own gated read. A plain module (no React): the hook in contexts/EamContext.tsx (useEamNetVoice)
 * decides WHEN; this file only makes the sound and reports the end.
 */
import { EAM_ALARM_HIGH_HZ, EAM_ALARM_LEVEL, EAM_ALARM_LOW_HZ } from './eamTone.js';
import type { EamLine, LiveEam } from '../types.js';

/** The net's tone: three steps (hi, lo, hi) of 0.4 s. */
export const EAM_NET_TONE_STEP_S = 0.4;
export const EAM_NET_TONE_STEPS = 3;
export const EAM_NET_TONE_MS = Math.round(EAM_NET_TONE_STEP_S * EAM_NET_TONE_STEPS * 1000);
/** The longest the nets stay lowered, whatever the speech does. */
export const EAM_NET_VOICE_CEILING_MS = 20_000;
/** One voice per browser: the tab that takes this ring's lock speaks it. */
export const EAM_VOICE_LOCK_PREFIX = 'myrsi-eam-voice:';

/** What the dock's band says when this browser cannot speak. */
export const EAM_NET_VOICE_WORDS = {
    noSpeech: 'This browser can’t read the message aloud.',
} as const;

/** Why the nets came back. */
export type EamNetVoiceEnd = 'ended' | 'error' | 'stopped' | 'ceiling';

/** The browser's speech, as far as this file uses it. */
export interface EamSpeech {
    speak: (u: SpeechSynthesisUtterance) => void;
    cancel: () => void;
}
export type EamUtteranceCtor = new (text: string) => SpeechSynthesisUtterance;

/** This window's speech, or null where the browser has none. */
export function eamSpeechOf(win: Window | undefined = typeof window === 'undefined' ? undefined : window): { speech: EamSpeech; Utterance: EamUtteranceCtor } | null {
    const w = win as (Window & { speechSynthesis?: EamSpeech; SpeechSynthesisUtterance?: EamUtteranceCtor }) | undefined;
    const speech = w?.speechSynthesis;
    const Utterance = w?.SpeechSynthesisUtterance;
    if (!speech || typeof speech.speak !== 'function' || typeof Utterance !== 'function') return null;
    return { speech, Utterance };
}

const newestOf = (eam: LiveEam, pick: (l: EamLine) => boolean): EamLine | undefined => eam.lines.find(pick);

/**
 * The words said on the net: the stand-down, or the words the screen shows (the newest line that is not the
 * stand-down), each with its own writer's name.
 */
export function eamNetVoiceText(eam: LiveEam): string {
    if (eam.stoodDown) {
        const line = newestOf(eam, (l) => l.kind === 'stand_down');
        const said = line?.body.trim() ?? '';
        return said === '' ? `Stood down by ${eam.stoodDown.by.name}.` : `Stood down by ${eam.stoodDown.by.name}. ${said}`;
    }
    const lead = newestOf(eam, (l) => l.kind !== 'stand_down') ?? eam.lines[0];
    return `Emergency message from ${lead.sender.name}. ${lead.body.trim()}`;
}

export interface EamNetVoiceOptions {
    text: string;
    /** The org chose a tone: the 1.2 s built-in steps play first. */
    tone: boolean;
    /** The dock's audio context: the tone goes to its destination. Null: no tone. */
    ctx: BaseAudioContext | null;
    /** The browser's speech (eamSpeechOf); null: tone only. */
    speech: { speech: EamSpeech; Utterance: EamUtteranceCtor } | null;
    /** Lower every net (true) and lift them again (false): called once each way, or never when nothing plays. */
    duck: (on: boolean) => void;
    onEnd?: (why: EamNetVoiceEnd) => void;
}

export interface EamNetVoiceHandle {
    /** This browser has no speech: the tone only, and the band says so. */
    readonly noSpeech: boolean;
    /** Over (or nothing to play). */
    done(): boolean;
    /** Acknowledge, voice off, or the dock going away: everything stops and the nets come back. */
    stop(): void;
}

/** Say the message on this dock's nets, once. */
export function startEamNetVoice(opts: EamNetVoiceOptions): EamNetVoiceHandle {
    const noSpeech = opts.speech === null;
    let over = false;
    let ducked = false;
    let speaking = false;
    let osc: OscillatorNode | null = null;
    let toneTimer: ReturnType<typeof setTimeout> | null = null;
    let ceiling: ReturnType<typeof setTimeout> | null = null;

    const finish = (why: EamNetVoiceEnd) => {
        if (over) return;
        over = true;
        if (toneTimer !== null) clearTimeout(toneTimer);
        if (ceiling !== null) clearTimeout(ceiling);
        toneTimer = null;
        ceiling = null;
        if (osc) {
            try { osc.stop(); } catch { /* already stopped */ }
            try { osc.disconnect(); } catch { /* already apart */ }
            osc = null;
        }
        if (speaking && why !== 'ended') {
            try { opts.speech?.speech.cancel(); } catch { /* nothing speaking */ }
        }
        speaking = false;
        if (ducked) {
            ducked = false;
            opts.duck(false);
        }
        try { opts.onEnd?.(why); } catch { /* the caller's own */ }
    };

    const speak = () => {
        if (over) return;
        const s = opts.speech;
        if (!s) { finish('ended'); return; }
        let u: SpeechSynthesisUtterance;
        try {
            u = new s.Utterance(opts.text);
            u.volume = 1;
            u.onend = () => finish('ended');
            u.onerror = () => finish('error');
        } catch {
            finish('error');
            return;
        }
        speaking = true;
        try { s.speech.speak(u); } catch { finish('error'); }
    };

    const playTone = (): boolean => {
        const ctx = opts.ctx;
        if (!ctx) return false;
        try {
            const o = ctx.createOscillator();
            const gain = ctx.createGain();
            o.type = 'square';
            const t0 = ctx.currentTime + 0.02;
            for (let i = 0; i < EAM_NET_TONE_STEPS; i += 1) {
                o.frequency.setValueAtTime(i % 2 === 0 ? EAM_ALARM_HIGH_HZ : EAM_ALARM_LOW_HZ, t0 + i * EAM_NET_TONE_STEP_S);
            }
            gain.gain.setValueAtTime(EAM_ALARM_LEVEL, t0);
            o.connect(gain);
            // The destination, not the dock's master gain: the slider never makes the tone inaudible.
            gain.connect(ctx.destination);
            o.start(t0);
            o.stop(t0 + EAM_NET_TONE_STEPS * EAM_NET_TONE_STEP_S);
            osc = o;
            return true;
        } catch {
            return false;
        }
    };

    // Nothing to play at all (no tone chosen, no speech): the nets are never touched.
    if (noSpeech && !opts.tone) {
        finish('ended');
        return { noSpeech, done: () => true, stop: () => undefined };
    }

    ducked = true;
    opts.duck(true);
    ceiling = setTimeout(() => { ceiling = null; finish('ceiling'); }, EAM_NET_VOICE_CEILING_MS);
    if (opts.tone && playTone()) {
        toneTimer = setTimeout(() => {
            toneTimer = null;
            if (osc) {
                try { osc.disconnect(); } catch { /* already apart */ }
                osc = null;
            }
            speak();
        }, EAM_NET_TONE_MS);
    } else {
        speak();
    }

    return {
        noSpeech,
        done: () => over,
        stop: () => finish('stopped'),
    };
}
