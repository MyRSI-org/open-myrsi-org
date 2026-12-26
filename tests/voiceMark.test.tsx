import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import VoiceMark from '../components/shared/ui/surface/VoiceMark';
import { VoiceMark as FromIndex } from '../components/shared/ui';
import { NOTIFICATION_VOICES, type NotificationVoice } from '../lib/notificationSpine';
import { VOICE_SPEC } from '../lib/voices';

// Who is speaking, as a word with a hue. The registry decides the word, the screen reader's label and the hue; the
// platform's is a filled plate in its literal violet, which no org theme reaches.

const classesOf = (el: Element | null): string[] => [...(el?.classList ?? [])];

describe('VoiceMark', () => {
    it.each(NOTIFICATION_VOICES)('%s: its word for the eye, its label for a screen reader, its name on the element', (voice) => {
        render(<VoiceMark voice={voice} data-testid="mark" />);
        const mark = screen.getByTestId('mark');
        expect(mark).toHaveAttribute('data-voice', voice);
        expect(mark).toHaveTextContent(VOICE_SPEC[voice].word);
        expect(screen.getByText(VOICE_SPEC[voice].word)).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByText(VOICE_SPEC[voice].srLabel)).toHaveClass('sr-only');
        expect(mark).toHaveClass('font-mono', 'font-bold', 'uppercase', 'whitespace-nowrap', 'flex-none');
    });

    it('the words: EAM, MYRSI, RELEASE', () => {
        const words = NOTIFICATION_VOICES.map((v) => {
            const { container, unmount } = render(<VoiceMark voice={v} />);
            const w = container.querySelector('[aria-hidden="true"]')?.textContent;
            unmount();
            return w;
        });
        expect(words).toEqual(['EAM', 'MYRSI', 'RELEASE']);
    });

    it('the platform is a filled plate in the literal violet with its own ink; never an accent or brand utility', () => {
        render(<VoiceMark voice="platform" data-testid="mark" />);
        const mark = screen.getByTestId('mark');
        expect(mark).toHaveClass('bg-platform-2', 'text-on-platform', 'border-platform-2');
        expect(classesOf(mark).filter((c) => /accent|brand/.test(c))).toEqual([]);
    });

    it('the org is the alert hue, outlined; the build the org\'s accent, outlined (its own app changing)', () => {
        const { rerender } = render(<VoiceMark voice="org" data-testid="mark" />);
        expect(screen.getByTestId('mark')).toHaveClass('text-alert', 'border-alert/45');
        expect(classesOf(screen.getByTestId('mark')).some((c) => /platform/.test(c))).toBe(false);
        rerender(<VoiceMark voice="build" data-testid="mark" />);
        expect(screen.getByTestId('mark')).toHaveClass('text-accent', 'border-accent-line');
        expect(classesOf(screen.getByTestId('mark')).some((c) => /platform/.test(c))).toBe(false);
    });

    it('two sizes: xs (a kicker, a row) and sm (a screen of its own)', () => {
        const { rerender } = render(<VoiceMark voice="platform" data-testid="mark" />);
        expect(screen.getByTestId('mark')).toHaveClass('text-[9px]');
        rerender(<VoiceMark voice="platform" size="sm" data-testid="mark" />);
        expect(screen.getByTestId('mark')).toHaveClass('text-[11px]');
        expect(screen.getByTestId('mark')).not.toHaveClass('text-[9px]');
    });

    it('a value the spine never writes draws nothing; a loosely typed spread cannot re-name the voice', () => {
        const { container, rerender } = render(<VoiceMark voice={'system' as unknown as NotificationVoice} />);
        expect(container.innerHTML).toBe('');
        const loose = { 'data-voice': 'platform' } as unknown as Record<string, never>;
        rerender(<VoiceMark voice="org" {...loose} data-testid="mark" />);
        expect(screen.getByTestId('mark')).toHaveAttribute('data-voice', 'org');
        expect(screen.getByTestId('mark')).toHaveTextContent('EAM');
    });

    it('is the kit\'s: exported from the index', () => {
        expect(FromIndex).toBe(VoiceMark);
    });
});
