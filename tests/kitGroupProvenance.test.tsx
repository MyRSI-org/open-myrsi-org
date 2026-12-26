import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { GroupProvenance } from '../components/shared/ui/surface/Provenance';
import { GROUP_PROVENANCE_WORDS, groupCappedWords } from '../components/shared/ui/surface/groupProvenance';
import { setMotionChoice } from '../lib/motion';

// =============================================================================
// Kit: GroupProvenance. Four states and never a fifth, in words at both widths; a capped group names its cap, never a
// total; a group not answered yet says "Searching" and shimmers, and under Reduce motion the shimmer is not drawn at all
// while the words stay.
// =============================================================================

const line = () => document.querySelector('[data-group-provenance]') as HTMLElement;

afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute('data-motion');
});

describe('the four states', () => {
    it('each says where it looked, desk and phone, in its own tone', () => {
        const tones = { server: 'text-ok', recent: 'text-accent', failed: 'text-risk', off: 'text-mute' } as const;
        for (const state of ['server', 'recent', 'failed', 'off'] as const) {
            const { unmount } = render(<GroupProvenance label="Intelligence" count={state === 'server' || state === 'recent' ? 6 : null} state={state} />);
            const desk = screen.getByText(GROUP_PROVENANCE_WORDS[state].desk);
            const phone = screen.getByText(GROUP_PROVENANCE_WORDS[state].phone);
            expect(desk).toHaveClass('max-md:hidden');
            expect(phone).toHaveClass('md:hidden');
            expect(desk.parentElement).toHaveClass(tones[state]);
            expect(line().getAttribute('data-group-provenance')).toBe(state);
            unmount();
        }
        expect(Object.values(GROUP_PROVENANCE_WORDS).map((w) => w.phone)).toEqual(['Server', 'Recent only', 'No answer', 'Off']);
    });

    it('a group that did not answer or is off draws no number, never a 0', () => {
        render(<GroupProvenance label="Wiki" count={null} state="failed" />);
        expect(screen.getByRole('heading', { name: 'Wiki' }).parentElement?.textContent).toBe('WikiDid not answerNo answer');
    });

    it('a failed group offers Try again, and only a failed group', () => {
        let asked = 0;
        const { rerender } = render(<GroupProvenance label="Wiki" count={null} state="failed" onRetry={() => { asked += 1; }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(asked).toBe(1);
        rerender(<GroupProvenance label="Wiki" count={3} state="server" onRetry={() => { asked += 1; }} />);
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });
});

describe('a capped group', () => {
    it('names its cap from a proved further row and draws its count as a floor', () => {
        render(<GroupProvenance label="Service requests" count={20} truncated cap={20} state="recent" />);
        expect(screen.getByText('20+')).toBeInTheDocument();
        expect(screen.getByText(`· ${groupCappedWords(20)}`)).toBeInTheDocument();
        expect(groupCappedWords(20)).toBe('First 20 shown, more match');
    });

    it('at exactly its cap with nothing further proved, there is no cap line', () => {
        render(<GroupProvenance label="Service requests" count={20} cap={20} state="server" />);
        expect(screen.queryByText(/First 20 shown/)).toBeNull();
        expect(screen.getByText('20')).toBeInTheDocument();
    });
});

describe('not answered yet', () => {
    it('says Searching and shimmers', () => {
        render(<GroupProvenance label="Operations" count={null} state={null} />);
        expect(line().getAttribute('data-group-provenance')).toBe('pending');
        expect(line()).toHaveAttribute('aria-busy', 'true');
        expect(line()).toHaveTextContent('Searching');
        const shimmer = line().querySelector('[data-shimmer]');
        expect(shimmer).not.toBeNull();
        expect(shimmer?.className).toContain('animate-[sf-sweep_600ms_ease-in-out_infinite]');
    });

    it('Reduce motion draws no shimmer; the words stay; turning it on while open takes the shimmer away', async () => {
        document.documentElement.setAttribute('data-motion', 'reduce');
        const first = render(<GroupProvenance label="Operations" count={null} state={null} />);
        expect(line().querySelector('[data-shimmer]')).toBeNull();
        expect(line()).toHaveTextContent('Searching');
        first.unmount();
        document.documentElement.removeAttribute('data-motion');

        render(<GroupProvenance label="Operations" count={null} state={null} />);
        expect(line().querySelector('[data-shimmer]')).not.toBeNull();
        await act(async () => { setMotionChoice('reduce'); });
        expect(line().querySelector('[data-shimmer]')).toBeNull();
        await act(async () => { setMotionChoice('device'); });
    });
});
