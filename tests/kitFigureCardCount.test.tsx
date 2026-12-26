import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { FigureCard, WeekGrid } from '../components/shared/ui';

// A whole split into its states, one card each with its exact count; and WeekGrid's live block.

describe('FigureCard with a count (a whole by its states)', () => {
    const cells = [
        { key: 'flyable', label: 'Flyable', value: 22, tone: 'ok' as const, sub: 'Counts everywhere.' },
        { key: 'work', label: 'Needs work', value: 0, tone: 'warn' as const },
        { key: 'gone', label: 'Destroyed', value: null, tone: 'risk' as const },
    ];
    const Group = ({ onSelect, selected }: { onSelect?: (k: string) => void; selected?: string }) => (
        <ul role="group" aria-label="Hulls by condition">
            {cells.map((c) => (
                <li key={c.key} data-cell={c.key}>
                    <FigureCard label={c.label} count={c.value} sub={c.sub} dot={c.tone} tone={c.value ? c.tone : 'neutral'}
                        onSelect={onSelect ? () => onSelect(c.key) : undefined} pressed={selected === c.key} />
                </li>
            ))}
        </ul>
    );

    it('draws each state with its word and exact count; a count it could not read has no figure, never a 0', () => {
        render(<Group />);
        const group = screen.getByRole('group', { name: 'Hulls by condition' });
        const flyable = group.querySelector('[data-cell="flyable"]') as HTMLElement;
        expect(flyable).toHaveTextContent('Flyable');
        expect(flyable).toHaveTextContent('Counts everywhere.');
        expect(flyable.querySelector('[data-figure-count]')).toHaveTextContent('22');
        expect(flyable.querySelector('[data-figure-card="ok"]')).not.toBeNull();
        // A zero stays quiet (neutral), and still says 0.
        expect((group.querySelector('[data-cell="work"] [data-figure-count]') as HTMLElement).textContent).toBe('0');
        expect(group.querySelector('[data-cell="work"] [data-figure-card="neutral"]')).not.toBeNull();
        expect(group.querySelector('[data-cell="gone"] [data-figure-count]')).toBeNull();
        // ...and says so in words, never an empty card.
        expect(group.querySelector('[data-cell="gone"]')).toHaveTextContent('DestroyedNot counted');
        expect(within(group).queryAllByRole('button')).toHaveLength(0);
    });

    it('with onSelect each card is a button named by its word and count, the chosen one pressed', () => {
        const onSelect = vi.fn();
        render(<Group onSelect={onSelect} selected="work" />);
        expect(screen.getByRole('button', { name: 'Needs work 0' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'Destroyed not counted' })).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(screen.getByRole('button', { name: 'Flyable 22' }));
        expect(onSelect).toHaveBeenCalledWith('flyable');
        // A button holds no heading.
        expect(screen.queryAllByRole('heading')).toHaveLength(0);
    });

    it('a focal count draws its tone rule flush along the top only while it is lit, and pads like its row', () => {
        const { unmount } = render(<FigureCard label="Needs work" count={3} tone="warn" focal />);
        const card = document.querySelector('[data-figure-card="warn"]') as HTMLElement;
        expect(card).toHaveAttribute('data-focal');
        expect(card.className).toContain('before:bg-warn');
        expect(card.className).toContain('before:inset-x-0');
        expect(card.className).toContain('px-4 py-4');
        unmount();
        // Unlit (a zero stays neutral): no rule.
        render(<FigureCard label="Needs work" count={0} tone="neutral" focal />);
        expect((document.querySelector('[data-figure-card="neutral"]') as HTMLElement).className).not.toMatch(/before:bg-/);
    });

    it('a focal money figure (no count) keeps its roomier card and draws no rule', () => {
        render(<FigureCard label="The org owes me" figure={<span>1,200</span>} tone="ok" focal />);
        const card = document.querySelector('[data-figure-card="ok"]') as HTMLElement;
        expect(card).toHaveAttribute('data-focal');
        expect(card.className).toContain('px-5 py-5');
        expect(card.className).not.toMatch(/before:bg-/);
    });
});

describe('WeekGrid live', () => {
    it('a block happening now carries a pulsing dot and says "now" in its cell; others do not', () => {
        const start = new Date(2026, 9, 5);
        const t = (d: number, hr: number) => new Date(start.getTime() + d * 86_400_000 + hr * 3_600_000).toISOString();
        render(
            <WeekGrid weekStart={start} caption="Week" rows={[{ key: 'a', label: 'ALBATROSS' }, { key: 'b', label: 'MERCY' }]}
                blocks={[
                    { key: '1', row: 'a', startsAt: t(0, 10), endsAt: t(0, 14), label: 'DAWN PATROL', state: 'held', live: true },
                    { key: '2', row: 'b', startsAt: t(2, 10), endsAt: t(2, 14), label: 'TIDE LINE', state: 'held' },
                ]} />,
        );
        expect(document.querySelectorAll('[data-block-live]')).toHaveLength(1);
        const cells = screen.getAllByRole('gridcell').map((c) => c.getAttribute('aria-label') ?? '');
        expect(cells.some((l) => l.startsWith('ALBATROSS') && l.includes('Booked, now: DAWN PATROL'))).toBe(true);
        expect(cells.some((l) => l.startsWith('MERCY') && l.includes('Booked: TIDE LINE'))).toBe(true);
    });
});
