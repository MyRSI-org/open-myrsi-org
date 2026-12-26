/**
 * Every card's header is the org's accent, never grey by default ("What to keep doing", "What to fix" and "Actions"
 * were grey beside the accent "What happened" and "Who did you meet?"). DebriefPanel draws every Debrief card's header,
 * so its default is the accent.
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DebriefPanel } from '../components/views/operations/debrief/debriefParts';

describe('Debrief card headers', () => {
    it('a card with no tone named draws its header in the accent', () => {
        render(<DebriefPanel icon="fa-clipboard-check" title="Actions · 1 assigned" />);
        const h = screen.getByRole('heading', { name: 'Actions · 1 assigned' });
        expect(h.className).toMatch(/\btext-accent\b/);
        expect(h.className).not.toMatch(/\btext-(dim|mute|faint)\b/);
    });

    it('the icon beside it is the accent too', () => {
        const { container } = render(<DebriefPanel icon="fa-flag" title="What to fix" />);
        expect(container.querySelector('i.fa-flag')?.className).toMatch(/\btext-accent\b/);
    });
});
