import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Comb, Dial, EraConfirm, LevelBar, PlaceLabel, QueueRow, combFits, dialArc, levelTone, levelWords, placeLine } from '../components/shared/ui';

/**
 * The Logistics kit parts. Pins, by rendering them.
 *   - Comb: one tooth per unit up to 24, coloured by condition, empty teeth to the level, words beside; past 24 a strip;
 *   - LevelBar: "1,240 of 3,000 SCU", ok / warn / risk by the level, "No level" never short;
 *   - Dial: the --sf-arc angle from value of max, a required label (never a percentage), sizes 28 / 64 / 96;
 *   - PlaceLabel: path over label, the leaf said once, unpinned is the name alone;
 *   - QueueRow: the whole row is one button; an unreadable count draws no figure and says Unavailable.
 *   - EraConfirm: nothing starts until the name is given and the phrase typed exactly; only the button starts it.
 */

describe('Comb', () => {
    it('draws one tooth per unit by condition and empty teeth up to the level', () => {
        const { container } = render(<Comb held={{ good: 4, worn: 2, damaged: 1 }} level={12} words="7 here · 6 out" />);
        expect(container.querySelectorAll('[data-tooth="held"]')).toHaveLength(7);
        expect(container.querySelectorAll('[data-tooth="empty"]')).toHaveLength(5);
        expect(container.querySelectorAll('.bg-ok')).toHaveLength(4);
        expect(container.querySelectorAll('.bg-warn')).toHaveLength(2);
        const img = screen.getByRole('img');
        expect(img).toHaveAccessibleName('7 here · 6 out. 4 good · 2 worn · 1 damaged. 5 below level.');
        expect(screen.getByText('7 here · 6 out')).toBeInTheDocument();
    });

    it('defaults its words to the figure, and draws a strip past 24 units (never a rounded tooth)', () => {
        render(<Comb held={{ good: 3 }} level={4} />);
        expect(screen.getByText('3 of 4')).toBeInTheDocument();
        const { container } = render(<Comb held={{ good: 30 }} level={40} />);
        expect(container.querySelector('[data-fits="strip"]')).not.toBeNull();
        expect(container.querySelectorAll('[data-tooth]')).toHaveLength(0);
        expect(combFits(24, 24)).toBe(true);
        expect(combFits(3, 25)).toBe(false);
        expect(combFits(25, null)).toBe(false);
    });
});

describe('LevelBar', () => {
    it('says the figures and takes the status hue from the level', () => {
        expect(levelWords(1240, 3000, 'SCU')).toBe('1,240 of 3,000 SCU');
        expect(levelTone(3000, 3000)).toBe('ok');
        expect(levelTone(1240, 3000)).toBe('warn');
        expect(levelTone(700, 3000)).toBe('risk');
        render(<LevelBar held={1240} level={3000} unit="SCU" />);
        expect(screen.getByRole('group')).toHaveAccessibleName('1,240 of 3,000 SCU');
        expect(screen.getByRole('group')).toHaveAttribute('data-tone', 'warn');
    });

    it('an unset level is "No level", neutral, never short', () => {
        expect(levelTone(0, null)).toBe('neutral');
        render(<LevelBar held={800} level={null} unit="SCU" />);
        expect(screen.getByText('800 SCU · No level')).toBeInTheDocument();
    });
});

describe('Dial', () => {
    it('sets the arc from value of max and reads as its label, at each size', () => {
        expect(dialArc(29, 31)).toBeCloseTo(336.77, 1);
        expect(dialArc(5, 0)).toBe(0);
        expect(dialArc(40, 31)).toBe(360);
        for (const size of [28, 64, 96] as const) {
            const { unmount } = render(<Dial value={29} max={31} size={size} label="29 of 31 back on time">29/31</Dial>);
            const dial = screen.getByRole('img', { name: '29 of 31 back on time' });
            expect(dial).toHaveAttribute('data-size', String(size));
            expect(dial).toHaveAttribute('data-fill', 'once');
            expect(dial.style.getPropertyValue('--sf-dial-arc')).toMatch(/^336\.7\d*deg$/);
            expect(dial.textContent).not.toMatch(/%/);
            unmount();
        }
    });
});

describe('PlaceLabel', () => {
    it('path small above, the leaf and the org\'s own name below; the leaf said once; unpinned is the name', () => {
        render(<PlaceLabel name="Bay 3" path="Stanton > Crusader > Yela > Grim HEX" />);
        expect(screen.getByText('Stanton > Crusader > Yela')).toBeInTheDocument();
        expect(screen.getByText('Grim HEX · Bay 3')).toBeInTheDocument();
        expect(placeLine('Area18', 'Stanton > ArcCorp > Area18')).toBe('Area18');
        expect(placeLine('Aboard the Albatross', null)).toBe('Aboard the Albatross');
    });
});

describe('QueueRow', () => {
    it('is one button, and an unreadable count draws no figure', () => {
        const onClick = vi.fn();
        render(<QueueRow count={6} title="Kit requests" meta="Oldest waiting 2 days" onClick={onClick} />);
        fireEvent.click(screen.getByRole('button', { name: /Kit requests/ }));
        expect(onClick).toHaveBeenCalledTimes(1);
        render(<QueueRow count={null} title="Withdrawal requests" />);
        const row = screen.getByRole('button', { name: /Withdrawal requests/ });
        expect(row).toHaveTextContent('Unavailable');
        expect(row.textContent).not.toMatch(/\b0\b/);
    });
});

describe('EraConfirm', () => {
    const rows = [{ tone: 'risk' as const, icon: 'fa-arrow-down-long', title: '142 kit lines to zero' }];
    it('starts only from the button, once the name is given and the phrase typed', () => {
        const onStart = vi.fn();
        render(<EraConfirm next={4} phrase="START ERA 4" rows={rows} onStart={onStart} />);
        const start = screen.getByRole('button', { name: 'Start era 4' });
        expect(start).toBeDisabled();
        fireEvent.change(screen.getByRole('textbox', { name: 'Name the era' }), { target: { value: '  Alpha 4.3 ' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Type START ERA 4' }), { target: { value: 'start era 3' } });
        expect(start).toBeDisabled();
        // The field draws capitals, so a phrase typed in lower case is the phrase; the start sends it in capitals.
        fireEvent.change(screen.getByRole('textbox', { name: 'Type START ERA 4' }), { target: { value: ' start era 4 ' } });
        expect(start).not.toBeDisabled();
        expect(onStart).not.toHaveBeenCalled();
        fireEvent.click(start);
        expect(onStart).toHaveBeenCalledWith('Alpha 4.3', 'START ERA 4');
    });

    it('draws its rows, and the still tape is decoration', () => {
        const { container } = render(<EraConfirm next={4} phrase="START ERA 4" rows={rows} onStart={() => undefined} />);
        expect(screen.getByText('142 kit lines to zero')).toBeInTheDocument();
        const tape = container.querySelector('.sf-tape');
        expect(tape).toHaveAttribute('data-still');
        expect(tape).toHaveAttribute('aria-hidden', 'true');
    });
});
