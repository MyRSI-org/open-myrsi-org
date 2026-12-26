// The update notice. It must.
//   - carry the static blue tape, the MYRSI plate and the UPDATE kind word, as the maintenance strip does;
//   - wear nothing of the org's: no accent or brand utility anywhere in it, its controls and focus rings included;
//   - reload and dismiss through its two named controls, read politely (role="status") and never take focus;
//   - in the shell, sit in the top stack as a square full-width strip; elsewhere, a rounded card.

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import UpdateNotice from '../components/shared/ui/surface/UpdateNotice';

const classesIn = (root: HTMLElement): string[] =>
    [root, ...root.querySelectorAll<HTMLElement>('*')].flatMap((el) => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));

describe('the update notice: the platform band, not the org accent card', () => {
    it.each(['card', 'strip'] as const)('%s: the blue tape, the MYRSI plate and the UPDATE word, read as a status', (variant) => {
        render(<UpdateNotice variant={variant} onReload={() => {}} onDismiss={() => {}} />);
        const band = screen.getByRole('status');
        expect(band).toHaveAttribute('data-update-notice', variant);
        expect(band.querySelector('[data-tape="info"]')?.className).toMatch(/\bsf-tape-info\b/);
        expect(band.querySelector('[data-voice="platform"]')).not.toBeNull();
        expect(band.querySelector('[data-kind-word]')?.textContent).toBe('UPDATE');
        expect(band.className).toMatch(/\bborder-l-info\b/);
        expect(band.textContent).toContain('A new version is available');
        expect(document.activeElement).toBe(document.body);
        cleanup();
    });

    it.each(['card', 'strip'] as const)('%s: no class matching accent or brand anywhere in it', (variant) => {
        render(<UpdateNotice variant={variant} onReload={() => {}} onDismiss={() => {}} />);
        expect(classesIn(screen.getByRole('status')).filter((c) => /accent|brand/.test(c))).toEqual([]);
        cleanup();
    });

    it('Reload reloads and Dismiss dismisses, each its own control', () => {
        const onReload = vi.fn();
        const onDismiss = vi.fn();
        render(<UpdateNotice onReload={onReload} onDismiss={onDismiss} />);
        fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
        expect(onReload).toHaveBeenCalledTimes(1);
        expect(onDismiss).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(onReload).toHaveBeenCalledTimes(1);
    });

    it('the strip is square and full width in the shell measure; the card is rounded', () => {
        const { rerender } = render(<UpdateNotice variant="strip" onReload={() => {}} onDismiss={() => {}} />);
        const strip = screen.getByRole('status');
        expect(strip.className).not.toMatch(/rounded/);
        expect(strip.querySelector('.max-w-7xl')).not.toBeNull();
        rerender(<UpdateNotice variant="card" onReload={() => {}} onDismiss={() => {}} />);
        const card = screen.getByRole('status');
        expect(card.className).toMatch(/\brounded-r-\[10px\]/);
        expect(card.querySelector('.max-w-7xl')).toBeNull();
    });
});
