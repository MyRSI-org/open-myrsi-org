/// <reference types="vite/client" />
// Types `import.meta.env` for the DEV-only unregistered-word guard below; nothing else here
// reads Vite env.
import React from 'react';
import Chip, { ChipSize } from './Chip';
import { resolveStatus, PULSING_WORDS, StatusTone } from '../../../../lib/statusVocabulary';

export interface StatusChipProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'role'> {
    /** The hue comes from the list, never from the caller. A null column renders as Unknown. */
    word: string | null | undefined;
    size?: ChipSize;
    /** The "● WORD" lifecycle shape (rows, record headers) instead of the boxed pill. */
    dot?: boolean;
    /**
     * The pulse is reserved for live-right-now. It is only honoured on the dot shape, on a word
     * in `PULSING_WORDS` (Live, and an open vote's Voting), and the caller still has to ask — a pulsing dot on a static state is a lie the eye
     * keeps checking.
     */
    live?: boolean;
    className?: string;
}

const WORD_TONE_TO_CHIP: Record<StatusTone, 'ok' | 'warn' | 'risk' | 'alert' | 'info' | 'neutral' | 'accent'> = {
    ok: 'ok', warn: 'warn', risk: 'risk', alert: 'alert', info: 'info', neutral: 'neutral', accent: 'accent',
};

/**
 * An unregistered word renders as "Unknown" in neutral — and throws in development, so a
 * new state gets registered (under an existing hue) in the same change that first renders
 * it.
 */
export default function StatusChip({ word, size = 'md', dot = false, live = false, className = '', ...rest }: StatusChipProps) {
    const status = resolveStatus(word);
    if (!status.registered && import.meta.env.DEV) {
        throw new Error(`"${word}" is not a registered status word (lib/statusVocabulary.ts). Add it under an existing hue; never relabel or invent a hue.`);
    }
    // Only the dot shape has a dot to pulse; a whole boxed pill breathing is not the pattern. And
    // only the word Live: Resolved and Complete are ok-toned and static.
    const pulse = live && dot && PULSING_WORDS.includes(status.word);
    return (
        <Chip
            {...rest}
            /* Set AFTER the spread so the registry always wins: a loosely typed spread cannot re-tone
               the chip or relabel the hook every kit test keys on. */
            tone={WORD_TONE_TO_CHIP[status.tone]}
            size={size}
            dot={dot}
            data-status={status.word}
            className={pulse ? `${className} [&>span:first-child]:animate-pulse-live`.trim() : className}
        >
            {status.word}
        </Chip>
    );
}
