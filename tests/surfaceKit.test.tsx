import { describe, it, expect } from 'vitest';
import { render, fireEvent, within } from '@testing-library/react';
import React from 'react';
import KitPreview from '../components/shared/ui/surface/KitPreview';
import { seatPct, seatTone } from '../components/shared/ui/surface/seat';
import SeatBar from '../components/shared/ui/surface/SeatBar';
import TabStrip from '../components/shared/ui/surface/TabStrip';

// Phase 0 primitive kit. The preview page is the fixture: it renders every primitive
// with example data under a console root and an operator root, so one render covers
// the whole kit.

describe('KitPreview', () => {
    it('renders a console and an operator surface root (plus the landing strip)', () => {
        const { container } = render(<KitPreview />);
        expect(container.querySelector('[data-surface="console"]')).not.toBeNull();
        expect(container.querySelector('[data-surface="operator"]')).not.toBeNull();
        expect(container.querySelector('[data-surface="landing"]')).not.toBeNull();
    });

    it('says it is a dev-only preview', () => {
        const { getByRole } = render(<KitPreview />);
        expect(getByRole('heading', { level: 1 })).toHaveTextContent(/dev-only preview/i);
    });
});

describe('TabStrip', () => {
    it('renders role=tablist with role=tab buttons and one selected tab', () => {
        const { getAllByRole } = render(<KitPreview />);
        const tablists = getAllByRole('tablist');
        expect(tablists.length).toBeGreaterThan(0);
        const tabs = within(tablists[0]).getAllByRole('tab');
        expect(tabs.length).toBeGreaterThan(1);
        const selected = tabs.filter((t) => t.getAttribute('aria-selected') === 'true');
        expect(selected).toHaveLength(1);
        expect(selected[0]).toBe(tabs[0]);
        // Roving tabindex: only the selected tab is in the tab order.
        expect(tabs[0].getAttribute('tabindex')).toBe('0');
        expect(tabs[1].getAttribute('tabindex')).toBe('-1');
    });

    it('ArrowRight moves aria-selected (and focus) to the next tab; ArrowLeft wraps', () => {
        const { getAllByRole } = render(<KitPreview />);
        const tablist = getAllByRole('tablist')[0];
        const before = within(tablist).getAllByRole('tab');

        fireEvent.keyDown(before[0], { key: 'ArrowRight' });
        const after = within(tablist).getAllByRole('tab');
        expect(after[0].getAttribute('aria-selected')).toBe('false');
        expect(after[1].getAttribute('aria-selected')).toBe('true');
        expect(document.activeElement).toBe(after[1]);

        fireEvent.keyDown(after[1], { key: 'ArrowLeft' });
        fireEvent.keyDown(within(tablist).getAllByRole('tab')[0], { key: 'ArrowLeft' });
        const wrapped = within(tablist).getAllByRole('tab');
        expect(wrapped[wrapped.length - 1].getAttribute('aria-selected')).toBe('true');
    });

    it('onKeySelect: a tab reached by an arrow key, Home or End goes there; a click still goes to onChange; absent, every way calls onChange', () => {
        const items = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }];
        const calls: string[] = [];
        const { getAllByRole, rerender } = render(
            <TabStrip aria-label="Ways" items={items} value="a" onChange={(k) => calls.push(`change:${k}`)} onKeySelect={(k) => calls.push(`key:${k}`)} />,
        );
        const tabs = getAllByRole('tab');
        fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
        fireEvent.keyDown(tabs[0], { key: 'ArrowLeft' });
        fireEvent.keyDown(tabs[0], { key: 'Home' });
        fireEvent.keyDown(tabs[0], { key: 'End' });
        fireEvent.click(tabs[1]);
        expect(calls).toEqual(['key:b', 'key:c', 'key:a', 'key:c', 'change:b']);
        calls.length = 0;
        rerender(<TabStrip aria-label="Ways" items={items} value="a" onChange={(k) => calls.push(`change:${k}`)} />);
        fireEvent.keyDown(getAllByRole('tab')[0], { key: 'ArrowRight' });
        fireEvent.click(getAllByRole('tab')[2]);
        expect(calls).toEqual(['change:b', 'change:c']);
    });

    it('keeps one focusable stop when value matches no item', () => {
        const { getAllByRole } = render(
            <TabStrip aria-label="Stale" items={[{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]} value="gone" onChange={() => undefined} />,
        );
        const tabs = getAllByRole('tab');
        expect(tabs.every((t) => t.getAttribute('aria-selected') === 'false')).toBe(true);
        expect(tabs[0].getAttribute('tabindex')).toBe('0');
        expect(tabs[1].getAttribute('tabindex')).toBe('-1');
    });
});

describe('SeatBar', () => {
    it('exposes role=progressbar with aria-valuenow / max / label', () => {
        const { getAllByRole } = render(<KitPreview />);
        const bar = getAllByRole('progressbar', { name: 'Internal members (example)' })[0];
        expect(bar.getAttribute('aria-valuenow')).toBe('412');
        expect(bar.getAttribute('aria-valuemax')).toBe('500');
        expect(bar.getAttribute('aria-valuemin')).toBe('0');
        expect(bar.getAttribute('aria-valuetext')).toBe('412 / 500 · 82%');
    });

    it('renders an unlimited cap without a percentage or a max', () => {
        const { getByRole, getByText } = render(<SeatBar label="Clients" used={126} cap={Infinity} />);
        const bar = getByRole('progressbar', { name: 'Clients' });
        expect(bar.getAttribute('aria-valuenow')).toBe('126');
        expect(bar.getAttribute('aria-valuemax')).toBeNull();
        expect(getByText('126 · UNLIMITED')).toBeInTheDocument();
    });

    it('clamps the fill at 100% when over the cap', () => {
        const { getByRole } = render(<SeatBar label="Seats" used={530} cap={500} />);
        const fill = getByRole('progressbar', { name: 'Seats' }).firstElementChild as HTMLElement;
        expect(fill.style.width).toBe('100%');
        expect(fill.className).toContain('bg-risk');
    });
});

describe('seatPct / seatTone', () => {
    it('seatPct rounds to a whole percentage and returns null for an unlimited cap', () => {
        expect(seatPct(69, 100)).toBe(69);
        expect(seatPct(412, 500)).toBe(82);
        expect(seatPct(1, 3)).toBe(33);
        expect(seatPct(530, 500)).toBe(106);
        expect(seatPct(0, 100)).toBe(0);
        expect(seatPct(5, Infinity)).toBeNull();
        expect(seatPct(5, 0)).toBeNull();
    });

    it('seatTone thresholds: 69 accent, 70 warn, 90 risk, over cap risk, unlimited accent', () => {
        expect(seatTone(69)).toBe('accent');
        expect(seatTone(70)).toBe('warn');
        expect(seatTone(89)).toBe('warn');
        expect(seatTone(90)).toBe('risk');
        expect(seatTone(50, true)).toBe('risk');
        expect(seatTone(seatPct(5, Infinity))).toBe('accent');
        expect(seatTone(null)).toBe('accent');
    });
});

// A tab can be set apart by a hairline (your own record's Learning and Settings). The hairline is decoration: hidden from
// assistive tech, never a tab stop, drawn from md only (on a phone the tabs wrap on their rules), and the arrows still walk
// every tab.
describe('TabStrip divider', () => {
    it('draws one hairline before the marked tab, aria-hidden and hidden under md, and roving focus walks past it', () => {
        let value = 'a';
        const items = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C', divider: true }];
        const { container, rerender } = render(<TabStrip aria-label="Mine" items={items} value={value} onChange={(k) => { value = k; }} />);
        const hairlines = container.querySelectorAll('[data-tab-divider]');
        expect(hairlines).toHaveLength(1);
        expect(hairlines[0]).toHaveAttribute('aria-hidden', 'true');
        expect(hairlines[0].className).toContain('max-md:hidden');
        expect((hairlines[0].nextElementSibling as HTMLElement).textContent).toBe('C');
        const tabs = within(container).getAllByRole('tab');
        expect(tabs).toHaveLength(3);
        fireEvent.keyDown(tabs[1], { key: 'ArrowRight' });
        expect(value).toBe('c');
        rerender(<TabStrip aria-label="Mine" items={items} value="c" onChange={() => undefined} variant="pills" />);
        expect(container.querySelectorAll('[data-tab-divider]')).toHaveLength(0);
    });
});
