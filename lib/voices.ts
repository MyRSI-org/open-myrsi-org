/**
 * The three voices: who is speaking, as a word AND a hue on every surface that carries one (the bell, the needs-you
 * rail, the top slot, the maintenance screen). Colour is never the only signal: the word is the meaning, the hue the
 * reinforcement.
 *
 *   org EAM your org, one instruction for right now. The alert hue. platform MYRSI us, about the software. The
 *   platform's own violet, a literal no org can produce or reach
 *                      (styles/surfaces.css `--color-platform*`). build RELEASE the build, once per version,
 *                      about what changed for you. The org's accent: it is the org's own app changing.
 *
 * The voices are the notification spine's (lib/notificationSpine.ts NOTIFICATION_VOICES, 001's CHECK). Plain module,
 * so it compiles under both tsconfigs.
 */
import { isNotificationVoice, NOTIFICATION_VOICES, type NotificationVoice } from './notificationSpine.js';

/** The hue a voice wears: the alert status hue, the platform's literal violet, or the org's accent. */
export type VoiceTone = 'alert' | 'platform' | 'accent';

export interface VoiceSpec {
    /** The mark's word, upper case. */
    word: string;
    /** What a screen reader hears in place of the word. */
    srLabel: string;
    tone: VoiceTone;
}

export const VOICE_SPEC = {
    org: { word: 'EAM', srLabel: 'Emergency message from your org', tone: 'alert' },
    platform: { word: 'MYRSI', srLabel: 'MyRSI notice', tone: 'platform' },
    build: { word: 'RELEASE', srLabel: 'Release notes', tone: 'accent' },
} as const satisfies Readonly<Record<NotificationVoice, VoiceSpec>>;

/** Every voice, in the spine's order. */
export const VOICES: readonly NotificationVoice[] = NOTIFICATION_VOICES;

/** The spec of a voice the spine wrote, or null for a row with no voice (a module's own notice) or a value it never writes. */
export function voiceSpecOf(voice: unknown): VoiceSpec | null {
    return isNotificationVoice(voice) ? VOICE_SPEC[voice] : null;
}
