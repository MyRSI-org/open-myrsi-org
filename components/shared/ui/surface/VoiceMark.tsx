import React from 'react';
import { cx } from './cx';
import type { NotificationVoice } from '../../../../lib/notificationSpine';
import { voiceSpecOf } from '../../../../lib/voices';

export type VoiceMarkSize = 'xs' | 'sm';

export interface VoiceMarkProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
    /** Who is speaking: `org` (EAM), `platform` (MYRSI), `build` (RELEASE). */
    voice: NotificationVoice;
    /** `xs` (9px: a band's kicker, a bell or rail row) or `sm` (11px: a screen of its own, the maintenance screen). */
    size?: VoiceMarkSize;
    className?: string;
}

const SIZE: Record<VoiceMarkSize, string> = {
    xs: 'text-[9px] px-[6px] py-[5px] rounded-[4px]',
    sm: 'text-[11px] px-[9px] py-[6px] rounded-[5px]',
};

/**
 * Each voice's hue. The platform is a FILLED plate in its literal violet with its own ink (`bg-platform-2
 * text-on-platform`, #140a26 on #c4b5fd, 10.3:1): utilities that carry the colour itself, which no org theme
 * reaches. The org and the build are outlined words: the alert hue, and the org's accent (the build is the org's own
 * app changing).
 */
const TONE: Record<NotificationVoice, string> = {
    platform: 'bg-platform-2 text-on-platform border-platform-2',
    org: 'text-alert border-alert/45',
    build: 'text-accent border-accent-line',
};

/**
 * Who is speaking, as a WORD with a hue. One component for all three voices, so the platform's plate is drawn one way
 * everywhere it appears: the top slot's band, the maintenance screen, the operator's preview. The word is decoration
 * to a screen reader, which hears the voice's label instead ("MyRSI notice"). The registry decides the word, the label
 * and the hue; a caller decides the size, and `className` is for placement (margins, alignment), never a hue.
 */
export default function VoiceMark({ voice, size = 'xs', className = '', ...rest }: VoiceMarkProps) {
    // A value the spine never writes (a loosely typed caller) draws nothing rather than a word that is not a voice.
    const spec = voiceSpecOf(voice);
    if (spec === null) return null;
    return (
        <span
            {...rest}
            /* After the spread: a loosely typed spread can never re-label the mark or re-hue it. */
            data-voice={voice}
            className={cx(
                'inline-flex items-center flex-none border font-mono font-bold uppercase leading-none tracking-[0.14em] whitespace-nowrap select-none',
                SIZE[size],
                TONE[voice],
                className,
            )}
        >
            <span aria-hidden="true">{spec.word}</span>
            <span className="sr-only">{spec.srLabel}</span>
        </span>
    );
}
