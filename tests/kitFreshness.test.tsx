import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import Freshness, { assertNotZero, FreshnessProps } from '../components/shared/ui/surface/Freshness';
import StatusChip from '../components/shared/ui/surface/StatusChip';
import type { FormatPrefs } from '../lib/time';

// Four truths about "now", one cell. The one rule under test: stale, frozen and unknowable
// never render as zero. Behaviour, not markup — what each state says, what the two value-less
// states can never say, where the pulse is, and that the cell does not announce (the board
// does).
//
// The fixture time is 19:48 UTC; the viewer's preference decides in the app.

const PREFS: FormatPrefs = { dateFormat: 'iso_24h', timezone: 'UTC' };
const AT = '2026-09-19T19:48:00Z';
const AT_ISO = new Date(AT).toISOString();
const NOW = Date.parse('2026-09-19T19:51:00Z'); // three minutes later

afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

const cell = (container: HTMLElement): HTMLElement => {
    const root = container.querySelector('[data-freshness]');
    if (!(root instanceof HTMLElement)) throw new Error('no Freshness cell rendered');
    return root;
};

const chip = (container: HTMLElement): HTMLElement => {
    const el = container.querySelector('[data-status]');
    if (!(el instanceof HTMLElement)) throw new Error('no status chip rendered');
    return el;
};

const valueSlot = (container: HTMLElement): HTMLElement => {
    const el = container.querySelector('[data-slot="value"]');
    if (!(el instanceof HTMLElement)) throw new Error('no value slot rendered');
    return el;
};

describe('Freshness — the four states', () => {
    it('live: the Live chip, the value, "updated continuously"', () => {
        const { container } = render(<Freshness state="live" value="6 on the net" prefs={PREFS} />);
        expect(chip(container)).toHaveAttribute('data-status', 'Live');
        expect(valueSlot(container)).toHaveTextContent('6 on the net');
        expect(cell(container).textContent).toContain('6 on the net · updated continuously');
        expect(cell(container)).toHaveAttribute('title', 'Live · 6 on the net · updated continuously');
    });

    it('live: a source, when given, follows an em dash', () => {
        const { container } = render(<Freshness state="live" value={6} source="streamed from the voice worker." prefs={PREFS} />);
        expect(cell(container).textContent).toContain('6 · updated continuously · streamed from the voice worker');
        expect(cell(container).textContent).not.toContain('worker.');
    });

    it('as-of: the As of chip with the absolute time first, then the value, the relative form and the source', () => {
        const { container } = render(<Freshness state="as-of" value="4 on the net" at={AT} source="polled, not streamed" now={NOW} prefs={PREFS} />);
        expect(chip(container)).toHaveAttribute('data-status', 'As of');
        const time = container.querySelector('time');
        expect(time).not.toBeNull();
        expect(time).toHaveAttribute('dateTime', AT_ISO);
        expect(time).toHaveTextContent('19:48');
        expect(cell(container).textContent).toContain('4 on the net · 3m ago · polled, not streamed');
        expect(cell(container)).toHaveAttribute('title', 'As of 19:48 · 4 on the net · 3m ago · polled, not streamed');
    });

    it('as-of: no source, no dash', () => {
        const { container } = render(<Freshness state="as-of" value={4} at={AT} now={NOW} prefs={PREFS} />);
        expect(cell(container).textContent).toContain('4 · 3m ago');
        expect(cell(container).textContent).not.toMatch(/3m ago ·/);
        expect(cell(container).textContent).not.toContain('—');
    });

    it('frozen: the Frozen chip, "Last known: … at <time>. <reason> — this is not zero."', () => {
        const { container } = render(<Freshness state="frozen" lastKnown="2 on the net" at={AT} reason="The worker is down." prefs={PREFS} />);
        expect(chip(container)).toHaveAttribute('data-status', 'Frozen');
        expect(cell(container).textContent).toBe('FrozenLast known: 2 on the net at 19:48. The worker is down. This is not zero.');
        expect(container.querySelector('time')).toHaveAttribute('dateTime', AT_ISO);
        expect(cell(container)).toHaveAttribute('title', 'Frozen · Last known: 2 on the net at 19:48. The worker is down. This is not zero.');
    });

    it('unknown: the Unknowable chip, a dash in the value slot, the reason and the because', () => {
        const { container } = render(<Freshness state="unknown" reason="We cannot see this net" because="It is on the board because a plan references it" />);
        expect(chip(container)).toHaveAttribute('data-status', 'Unknowable');
        expect(valueSlot(container)).toHaveTextContent('·');
        expect(cell(container).textContent).toBe('Unknowable· We cannot see this net. It is on the board because a plan references it.');
        expect(cell(container)).toHaveAttribute('title', 'Unknowable · We cannot see this net. It is on the board because a plan references it.');
    });

    it('unknown: without a because, just the reason as one sentence', () => {
        const { container } = render(<Freshness state="unknown" reason="We cannot see this net." />);
        expect(cell(container).textContent).toBe('Unknowable· We cannot see this net.');
    });

    it('unknown: the fourth truth is UNKNOWABLE — it never reads like an unrecognised status word', () => {
        // On a board, a net the app cannot see and a typo'd status must not be the same
        // chip.
        vi.stubEnv('DEV', false); // an unregistered word throws in dev; prod falls back
        const { container } = render(
            <>
                <StatusChip word="Onlien" />
                <Freshness state="unknown" reason="We cannot see this net" />
            </>,
        );
        const chips = Array.from(container.querySelectorAll('[data-status]')).map((el) => el.getAttribute('data-status'));
        expect(chips).toEqual(['Unknown', 'Unknowable']);
        expect(cell(container).textContent).not.toMatch(/\bUnknown\b/);
        expect(cell(container).getAttribute('title')).toMatch(/^Unknowable · /);
    });
});

describe('the rule — stale, frozen and unknowable never render as zero', () => {
    it('frozen with a last-known of 0 prints "Last known: 0 at <time>" with the reason — the honest form — and no other 0', () => {
        const { container } = render(<Freshness state="frozen" lastKnown={0} at={AT} reason="The worker is down" prefs={PREFS} />);
        const text = cell(container).textContent ?? '';
        const honest = 'Last known: 0 at 19:48.';
        expect(text).toContain(honest);
        expect(text).toContain('The worker is down. This is not zero.');
        // The digit exists only inside that sentence: strip the sentence and no 0 is left.
        expect(text.replace(honest, '')).not.toMatch(/0/);
        // And the slot that holds it is not the "present" ink a live value gets.
        expect(valueSlot(container).className).not.toContain('text-ink ');
        expect(valueSlot(container).className).toContain('text-ink-2');
    });

    it('unknown prints "—" and never a number', () => {
        const { container } = render(<Freshness state="unknown" reason="We cannot see this net" because="A plan references it" />);
        const text = cell(container).textContent ?? '';
        expect(text).toContain('·');
        expect(text).not.toMatch(/\d/);
    });

    it('live and as-of may carry a real 0: a live net with nobody on it, a polled 0 with its time', () => {
        const live = render(<Freshness state="live" value={0} prefs={PREFS} />);
        expect(cell(live.container).textContent).toContain('0 · updated continuously');
        live.unmount();
        const asOf = render(<Freshness state="as-of" value={0} at={AT} now={NOW} prefs={PREFS} />);
        expect(cell(asOf.container).textContent).toContain('0 · 3m ago');
        expect(asOf.container.querySelector('time')).toHaveTextContent('19:48');
    });

    it('the type rejects a value on frozen and unknown; at runtime (prod) a stray one is never rendered', () => {
        vi.stubEnv('DEV', false);
        const { container } = render(
            <>
                {/* @ts-expect-error — frozen cannot carry a value: the union is the "never zero" rule */}
                <Freshness state="frozen" lastKnown={2} at={AT} reason="The worker is down" prefs={PREFS} value={0} />
                {/* @ts-expect-error — unknown cannot carry a value either */}
                <Freshness state="unknown" reason="We cannot see this net" value={0} />
            </>,
        );
        const cells = container.querySelectorAll('[data-freshness]');
        expect(cells).toHaveLength(2);
        expect(cells[0].textContent).toContain('Last known: 2 at 19:48.');
        expect(cells[0].textContent).not.toMatch(/0/);
        expect(cells[1].textContent).toContain('·');
        expect(cells[1].textContent).not.toMatch(/\d/);
    });

    it('a stray value built from data (no type to stop it) throws in development, from the component', () => {
        vi.stubEnv('DEV', true);
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const stray = { state: 'frozen', lastKnown: 2, at: AT, reason: 'The worker is down', value: 0 } as unknown as FreshnessProps;
        expect(() => render(<Freshness {...stray} />)).toThrow(/cannot carry a value/);
        quiet.mockRestore();
    });

    it('assertNotZero: throws in dev for frozen/unknown with any value, never for live/as-of, never for no value', () => {
        vi.stubEnv('DEV', true);
        expect(() => assertNotZero('frozen', 0)).toThrow(/never render as zero/);
        expect(() => assertNotZero('unknown', 0)).toThrow(/never render as zero/);
        expect(() => assertNotZero('frozen', 3)).toThrow();
        expect(() => assertNotZero('unknown', null)).toThrow();
        expect(() => assertNotZero('frozen', undefined)).not.toThrow();
        expect(() => assertNotZero('live', 0)).not.toThrow();
        expect(() => assertNotZero('as-of', 0)).not.toThrow();
    });

    it('assertNotZero is a no-op in production', () => {
        vi.stubEnv('DEV', false);
        expect(() => assertNotZero('frozen', 0)).not.toThrow();
        expect(() => assertNotZero('unknown', 0)).not.toThrow();
    });
});

describe('the pulse, the layout, and what the cell does not do', () => {
    it('pulses only on live — the dot, not the pill', () => {
        const pulsing = (container: HTMLElement) => container.querySelector('[class*="animate-pulse-live"]') !== null;
        const live = render(<Freshness state="live" value={6} />);
        expect(pulsing(live.container)).toBe(true);
        live.unmount();
        for (const el of [
            <Freshness key="a" state="as-of" value={4} at={AT} now={NOW} prefs={PREFS} />,
            <Freshness key="f" state="frozen" lastKnown={2} at={AT} reason="The worker is down" prefs={PREFS} />,
            <Freshness key="u" state="unknown" reason="We cannot see this net" />,
        ]) {
            const r = render(el);
            expect(pulsing(r.container)).toBe(false);
            r.unmount();
        }
    });

    it('stacks by default, sits on one baseline when compact; className is appended', () => {
        const stacked = render(<Freshness state="live" value={6} className="w-40" />);
        expect(cell(stacked.container).className).toContain('flex-col');
        expect(cell(stacked.container).className).toContain('w-40');
        stacked.unmount();
        const compact = render(<Freshness state="frozen" lastKnown={2} at={AT} reason="The worker is down" prefs={PREFS} compact />);
        expect(cell(compact.container).className).toContain('items-baseline');
        expect(cell(compact.container).className).not.toContain('flex-col');
        // Compact loses no words: the time and the reason are still there.
        expect(cell(compact.container).textContent).toContain('at 19:48. The worker is down. This is not zero.');
    });

    it('is a cell, not an announcer: no role=status; the sentence is on title for hover', () => {
        render(<Freshness state="as-of" value={4} at={AT} now={NOW} prefs={PREFS} source="polled, not streamed" />);
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByTitle(/^As of 19:48 · 4 · 3m ago · polled, not streamed$/)).toBeInTheDocument();
    });
});

describe('the clock', () => {
    it('Honours a `now` handed down by the board', () => {
        const at = (delta: number) => new Date(NOW - delta).toISOString();
        const forms: Array<[number, string]> = [
            [10_000, 'just now'],
            [3 * 60_000, '3m ago'],
            [2 * 3_600_000, '2h ago'],
            [5 * 86_400_000, '5d ago'],
        ];
        for (const [delta, expected] of forms) {
            const r = render(<Freshness state="as-of" value={1} at={at(delta)} now={NOW} prefs={PREFS} />);
            expect(cell(r.container).textContent).toContain(`1 · ${expected}`);
            r.unmount();
        }
        // Past thirty days the relative form gives way to the viewer's date format.
        const old = render(<Freshness state="as-of" value={1} at="2026-08-01T12:00:00Z" now={NOW} prefs={PREFS} />);
        expect(cell(old.container).textContent).toContain('1 · 2026-08-01');
    });

    it('with no `now`, an as-of cell reads the wall clock and re-reads it every 30 s', () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const { container } = render(<Freshness state="as-of" value={4} at={AT} prefs={PREFS} />);
        expect(cell(container).textContent).toContain('4 · 3m ago');
        act(() => { vi.advanceTimersByTime(5 * 60_000); });
        expect(cell(container).textContent).toContain('4 · 8m ago');
    });

    it('runs no timer when the board passes `now`, nor for a state with no relative form', () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const handed = render(<Freshness state="as-of" value={4} at={AT} now={NOW} prefs={PREFS} />);
        expect(vi.getTimerCount()).toBe(0);
        handed.unmount();
        const frozen = render(<Freshness state="frozen" lastKnown={2} at={AT} reason="The worker is down" prefs={PREFS} />);
        expect(vi.getTimerCount()).toBe(0);
        frozen.unmount();
    });

    it('a ticking cell runs the 0 ms first read plus the 30 s interval, then the interval alone; unmount clears both', () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const ticking = render(<Freshness state="as-of" value={4} at={AT} prefs={PREFS} />);
        expect(vi.getTimerCount()).toBe(2);
        act(() => { vi.advanceTimersByTime(0); });
        expect(vi.getTimerCount()).toBe(1);
        ticking.unmount();
        expect(vi.getTimerCount()).toBe(0);
        // Unmounted before the first read fires: the timeout is cleared too, not left to set
        // state on a cell that is gone.
        const brief = render(<Freshness state="as-of" value={4} at={AT} prefs={PREFS} />);
        expect(vi.getTimerCount()).toBe(2);
        brief.unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    // The clock is seeded at mount, so a cell whose ticking starts LATER must re-read it at
    // once rather than print the relative form against a clock that stopped at mount.
    it('a cell that becomes as-of after mounting re-reads the clock at once: "3m ago", never "in 7m"', () => {
        vi.useFakeTimers();
        const T = NOW;
        vi.setSystemTime(T);
        // Mounted live at T (no relative form, so no clock runs) …
        const { container, rerender } = render(<Freshness state="live" value={6} prefs={PREFS} />);
        // … ten minutes pass on the wall …
        act(() => { vi.advanceTimersByTime(10 * 60_000); });
        // … then the same element flips to as-of with a poll time newer than the mount.
        rerender(<Freshness state="as-of" value={4} at={new Date(T + 7 * 60_000).toISOString()} prefs={PREFS} />);
        act(() => { vi.advanceTimersByTime(0); });
        expect(cell(container).textContent).toContain('4 · 3m ago');
        expect(cell(container).textContent).not.toContain('in 7m');
        // And it stays right through the next tick rather than only at the first read.
        act(() => { vi.advanceTimersByTime(30_000); });
        expect(cell(container).textContent).toContain('4 · 3m ago');
        expect(cell(container).textContent).not.toMatch(/\bin \d/);
    });

    it('a board that stops passing `now` hands the cell to the wall clock at once, not at the next tick', () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const { container, rerender } = render(<Freshness state="as-of" value={4} at={AT} now={NOW} prefs={PREFS} />);
        expect(cell(container).textContent).toContain('4 · 3m ago');
        // Ten minutes pass; the board's clock is what the cell shows, so nothing ticks.
        act(() => { vi.advanceTimersByTime(10 * 60_000); });
        expect(cell(container).textContent).toContain('4 · 3m ago');
        // The board drops `now`: the mount-time seed (also 3m) must not stand for a tick.
        rerender(<Freshness state="as-of" value={4} at={AT} prefs={PREFS} />);
        act(() => { vi.advanceTimersByTime(0); });
        expect(cell(container).textContent).toContain('4 · 13m ago');
    });

    it('a fresh poll (`at` moves) under a ticking cell re-reads the clock: "just now", never "in a moment"', () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const { container, rerender } = render(<Freshness state="as-of" value={4} at={AT} prefs={PREFS} />);
        act(() => { vi.advanceTimersByTime(0); });
        // 25 s in: the clock last read 25 s ago and the interval is not due for another 5 s.
        act(() => { vi.advanceTimersByTime(25_000); });
        const fresh = new Date(NOW + 25_000).toISOString();
        rerender(<Freshness state="as-of" value={5} at={fresh} prefs={PREFS} />);
        act(() => { vi.advanceTimersByTime(0); });
        expect(cell(container).textContent).toContain('5 · just now');
        expect(cell(container).textContent).not.toContain('in a moment');
    });
});
