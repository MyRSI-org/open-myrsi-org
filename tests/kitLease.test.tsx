import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import Lease, {
    leaseState,
    leaseRemaining,
    DEFAULT_LAPSING_WITHIN_MS,
    LEASE_TICK_MS,
    type LeaseProps,
} from '../components/shared/ui/surface/Lease';

// v16 kit — Lease. One object, three states, one sweep. These tests pin the rules where the
// component can hold them: expiry is a read; lapsed is the clock and names nobody as the
// clearer; a lease always names who set it; a control appears only with its handler and
// only in a state where it can act; and nothing a caller passes can make it render a bare
// On / Off.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// A fixed evening, in UTC, so "17:28" means 17:28.
const T0 = Date.parse('2026-09-19T20:15:00Z');
const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as const;

const YOU = { name: 'you', at: Date.parse('2026-09-19T17:28:00Z'), self: true };
const MARA = { name: 'Mara Voss', at: Date.parse('2026-09-19T17:28:00Z') };

const status = () => screen.getByRole('status');
const chip = (word: string) => status().querySelector(`[data-status="${word}"]`);
const buttonNames = () => screen.queryAllByRole('button').map((b) => b.textContent);

const live = (over: Partial<LeaseProps> = {}) => (
    <Lease what="On duty" endsAt={T0 + 2 * HOUR + 46 * MIN} setBy={YOU} now={T0} prefs={PREFS} {...over} />
);

describe('leaseState — expiry is a read, not a write', () => {
    const endsAt = T0 + HOUR;
    const window = 15 * MIN;

    it('is live until the lapsing window opens, lapsing inside it, lapsed the instant endsAt passes', () => {
        expect(leaseState(endsAt, endsAt - window - 1, window)).toBe('live');
        expect(leaseState(endsAt, endsAt - window, window)).toBe('lapsing');
        expect(leaseState(endsAt, endsAt - 1, window)).toBe('lapsing');
        expect(leaseState(endsAt, endsAt, window)).toBe('lapsed');
        expect(leaseState(endsAt, endsAt + 1, window)).toBe('lapsed');
    });

    it('accepts an ISO string, epoch ms and a Date alike', () => {
        const iso = new Date(endsAt).toISOString();
        expect(leaseState(iso, T0, window)).toBe('live');
        expect(leaseState(endsAt, T0, window)).toBe('live');
        expect(leaseState(new Date(endsAt), T0, window)).toBe('live');
        expect(leaseState(iso, endsAt, window)).toBe('lapsed');
        expect(leaseState(new Date(endsAt), endsAt, window)).toBe('lapsed');
    });

    it('reads an unparseable end as lapsed, never as live (never claim more than you read)', () => {
        expect(leaseState('not a date', T0, window)).toBe('lapsed');
        expect(leaseState(Number.NaN, T0, window)).toBe('lapsed');
    });

    it('with a zero window it is live until the last millisecond', () => {
        expect(leaseState(endsAt, endsAt - 1, 0)).toBe('live');
        expect(leaseState(endsAt, endsAt, 0)).toBe('lapsed');
    });

    it('defaults to a 15 minute window', () => {
        expect(DEFAULT_LAPSING_WITHIN_MS).toBe(15 * MIN);
    });
});

describe('leaseRemaining — 7 shortest form', () => {
    it.each([
        [2 * HOUR + 46 * MIN, '2h 46m'],
        [2 * HOUR + 46 * MIN + 59_000, '2h 46m'],
        [3 * HOUR, '3h'],
        [HOUR + 59_000, '1h'],
        [40 * MIN, '40m'],
        [59_000, '<1m'],
        [1, '<1m'],
        [6 * DAY + 5 * HOUR, '6d'],
        [25 * HOUR, '1d'],
    ])('%i ms left reads as "%s"', (left, expected) => {
        expect(leaseRemaining(T0 + left, T0)).toBe(expected);
    });

    it('is "—" once lapsed and for an unreadable end — never "0m"', () => {
        expect(leaseRemaining(T0, T0)).toBe('·');
        expect(leaseRemaining(T0 - 1, T0)).toBe('·');
        expect(leaseRemaining(T0 - DAY, T0)).toBe('·');
        expect(leaseRemaining('nope', T0)).toBe('·');
        for (const left of [0, -1, 1, 999, 59_999, 60_000]) {
            expect(leaseRemaining(T0 + left, T0)).not.toMatch(/^0/);
        }
    });
});

describe('Lease — live', () => {
    it('reads "what · remaining left" and names who set it, with the consequence and the grant', () => {
        render(live({ consequence: 'Dispatch can assign you', grants: 'Grants qm:issue' }));
        const el = status();
        expect(el).toHaveAttribute('aria-live', 'polite');
        expect(el).toHaveAttribute('data-state', 'live');
        expect(el).toHaveTextContent('On duty · 2h 46m left');
        expect(el).toHaveTextContent('YOU SET THIS AT 17:28 · Dispatch can assign you · Grants qm:issue');
        expect(el.querySelector('[data-status]')).toBeNull();
        expect(el.querySelector('.tabular-nums')).toHaveTextContent('2h 46m');
    });

    it('omits the consequence and grant separators when neither is given', () => {
        render(live());
        expect(status()).toHaveTextContent(/YOU SET THIS AT 17:28$/);
    });

    it('says SET BY <name> for someone else, YOU SET THIS for self or the name "you"', () => {
        const { unmount } = render(live({ setBy: MARA }));
        expect(status()).toHaveTextContent('SET BY Mara Voss AT 17:28');
        expect(status()).not.toHaveTextContent('YOU SET THIS');
        unmount();

        const { unmount: unmount2 } = render(live({ setBy: { name: 'Mara Voss', at: MARA.at, self: true } }));
        expect(status()).toHaveTextContent('YOU SET THIS AT 17:28');
        unmount2();

        render(live({ setBy: { name: 'you', at: MARA.at } }));
        expect(status()).toHaveTextContent('YOU SET THIS AT 17:28');
        expect(status()).not.toHaveTextContent('SET BY you');
    });

    it('carries the date when the lease was set on another day', () => {
        render(live({ what: 'Quartermaster', endsAt: T0 + 6 * DAY, setBy: { name: 'the election', at: '2026-05-14T09:00:00Z' } }));
        expect(status()).toHaveTextContent('Quartermaster · 6d left');
        expect(status()).toHaveTextContent('SET BY the election AT 2026-05-14 09:00');
    });

    it('never renders a status chip while live — the sentence is the state', () => {
        render(live());
        expect(chip('Expiring')).toBeNull();
        expect(chip('Lapsed')).toBeNull();
        expect(chip('Live')).toBeNull();
    });
});

describe('Lease — lapsing', () => {
    it('reads the same sentence with an Expiring chip inside the window', () => {
        render(live({ what: 'TAC-1', endsAt: T0 + 10 * MIN }));
        expect(status()).toHaveAttribute('data-state', 'lapsing');
        expect(status()).toHaveTextContent('TAC-1 · 10m left');
        expect(chip('Expiring')).not.toBeNull();
        expect(chip('Lapsed')).toBeNull();
        expect(status()).toHaveTextContent('YOU SET THIS AT 17:28');
    });

    it('takes the window from the caller: a term with 6 days left is Expiring under a 7-day window', () => {
        render(live({ what: 'Quartermaster', endsAt: T0 + 6 * DAY, lapsingWithinMs: 7 * DAY }));
        expect(status()).toHaveAttribute('data-state', 'lapsing');
        expect(chip('Expiring')).not.toBeNull();
        expect(status()).toHaveTextContent('Quartermaster · 6d left');
    });
});

describe('Lease — lapsed is the clock, not a decision', () => {
    const NOW = Date.parse('2026-09-19T22:15:00Z');
    const ENDED = Date.parse('2026-09-19T21:04:00Z');
    const HEARTBEAT = Date.parse('2026-09-19T20:31:00Z');

    const lapsed = (over: Partial<LeaseProps> = {}) => (
        <Lease what="On duty" endsAt={ENDED} setBy={YOU} lastSeenAt={HEARTBEAT} now={NOW} prefs={PREFS} {...over} />
    );

    it('says when it ended, blames the clock and shows the heartbeat', () => {
        render(lapsed());
        const el = status();
        expect(el).toHaveAttribute('data-state', 'lapsed');
        expect(el).toHaveTextContent('On duty ended at 21:04');
        expect(chip('Lapsed')).not.toBeNull();
        expect(chip('Expiring')).toBeNull();
        expect(el).toHaveTextContent('NOT CLEARED BY ANYONE · THE CLOCK DID IT · LAST HEARTBEAT 20:31');
        expect(el).not.toHaveTextContent('LAST SEEN');
    });

    it('says the word Lapsed once — on the chip — and never repeats it in the sentence', () => {
        render(lapsed());
        const text = status().textContent ?? '';
        expect(chip('Lapsed')).toHaveTextContent('Lapsed');
        expect(text).not.toContain('Lapsed ·');
        expect(text).not.toMatch(/Lapsed\s*Lapsed/);
        expect(text.match(/Lapsed/g)).toHaveLength(1);
    });

    it('names nobody as the one who ended it, and still names who set it', () => {
        render(lapsed({ setBy: MARA }));
        const text = status().textContent ?? '';
        expect(text).toContain('THE CLOCK DID IT');
        expect(text).toContain('SET BY Mara Voss AT 17:28');
        // "CLEARED BY" is followed only by ANYONE — never by a person.
        expect(text).not.toMatch(/CLEARED BY (?!ANYONE)/);
        expect(text).not.toMatch(/ended by|cleared it|went off/i);
    });

    it('never says "left" or shows a remaining time once lapsed', () => {
        render(lapsed());
        expect(status()).not.toHaveTextContent(/\bleft\b/);
        expect(status()).not.toHaveTextContent('· left');
    });

    it('omits the heartbeat when none is known', () => {
        render(lapsed({ lastSeenAt: undefined }));
        expect(status()).toHaveTextContent(/THE CLOCK DID IT$/);
        expect(status()).not.toHaveTextContent('LAST HEARTBEAT');
    });

    it('carries the date when it ended on another day', () => {
        render(lapsed({ endsAt: '2026-09-16T21:04:00Z', lastSeenAt: '2026-09-16T20:31:00Z' }));
        expect(status()).toHaveTextContent('ended at 2026-09-16 21:04');
        expect(status()).toHaveTextContent('LAST HEARTBEAT 2026-09-16 20:31');
    });

    it('reads as lapsed at the exact instant, before any sweep', () => {
        render(live({ endsAt: T0 }));
        expect(status()).toHaveAttribute('data-state', 'lapsed');
        expect(status()).toHaveTextContent('On duty ended at 20:15');
    });
});

describe('Lease — an unreadable end fails closed without blaming the clock', () => {
    const HEARTBEAT = Date.parse('2026-09-19T20:31:00Z');

    it('reads as Lapsed, says the end time is unreadable, and offers only Start again', () => {
        render(live({ endsAt: 'not a date', onExtend: vi.fn(), onClear: vi.fn(), onRestart: vi.fn() }));
        const el = status();
        const text = el.textContent ?? '';
        expect(el).toHaveAttribute('data-state', 'lapsed');
        expect(chip('Lapsed')).not.toBeNull();
        expect(el).toHaveTextContent('On duty · end time unreadable');
        expect(el).toHaveTextContent('END TIME UNREADABLE');
        expect(buttonNames()).toEqual(['Start again']);
        // The app could not read the end, so it cannot say the clock ended it, nor when.
        expect(text).not.toContain('THE CLOCK DID IT');
        expect(text).not.toContain('NOT CLEARED BY');
        expect(text).not.toMatch(/ended at/);
        expect(text).not.toContain('Lapsed ·');
        expect(text).not.toMatch(/\bleft\b/);
    });

    it('still names who set it and shows the heartbeat — the facts the app did read', () => {
        render(live({ endsAt: 'not a date', setBy: MARA, lastSeenAt: HEARTBEAT }));
        expect(status()).toHaveTextContent('SET BY Mara Voss AT 17:28 · END TIME UNREADABLE · LAST HEARTBEAT 20:31');
    });

    it('treats an invalid Date and a NaN the same as unparseable text', () => {
        const { unmount } = render(live({ endsAt: new Date('garbage') }));
        expect(status()).toHaveTextContent('On duty · end time unreadable');
        expect(status()).toHaveAttribute('data-state', 'lapsed');
        unmount();
        render(live({ endsAt: Number.NaN }));
        expect(status()).toHaveTextContent('On duty · end time unreadable');
        expect(status()).toHaveAttribute('data-state', 'lapsed');
    });
});

describe('Lease — a non-finite instant never throws in render', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(T0);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('now={NaN} is read as the wall clock: the component owns the clock as if no now were supplied', () => {
        render(live({ now: Number.NaN }));
        expect(status()).toHaveAttribute('data-state', 'live');
        expect(status()).toHaveTextContent('On duty · 2h 46m left');
        // …and it ticks, exactly as it would with no `now` at all.
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        act(() => { vi.advanceTimersByTime(LEASE_TICK_MS); });
        expect(status()).toHaveTextContent('On duty · 2h 45m left');
    });

    it('now={±Infinity} likewise', () => {
        const { unmount } = render(live({ now: Number.POSITIVE_INFINITY }));
        expect(status()).toHaveTextContent('On duty · 2h 46m left');
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        unmount();
        render(live({ now: Number.NEGATIVE_INFINITY }));
        expect(status()).toHaveTextContent('On duty · 2h 46m left');
    });

    it('an unreadable setBy.at prints "—" for the time and keeps the rest of the line', () => {
        for (const at of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 1e20, 'garbage', new Date('garbage')]) {
            const { unmount } = render(live({ setBy: { name: 'Mara Voss', at } }));
            expect(status()).toHaveTextContent('SET BY Mara Voss AT ·');
            expect(status()).toHaveTextContent('On duty · 2h 46m left');
            expect(status().textContent ?? '').not.toMatch(/Infinity|NaN/);
            unmount();
        }
    });

    it('endsAt of ±Infinity or a number past the Date range is an unreadable end — never "Infinityd"', () => {
        for (const endsAt of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e20]) {
            const { unmount } = render(live({ endsAt, onExtend: vi.fn(), onRestart: vi.fn() }));
            expect(status()).toHaveAttribute('data-state', 'lapsed');
            expect(status()).toHaveTextContent('On duty · end time unreadable');
            expect(status().textContent ?? '').not.toMatch(/Infinity|NaN|\bleft\b/);
            expect(buttonNames()).toEqual(['Start again']);
            unmount();
        }
        expect(leaseRemaining(Number.POSITIVE_INFINITY, T0)).toBe('·');
        expect(leaseRemaining(1e20, T0)).toBe('·');
        expect(leaseState(Number.POSITIVE_INFINITY, T0, 0)).toBe('lapsed');
        expect(leaseState(1e20, T0, 0)).toBe('lapsed');
    });

    it('an unreadable lastSeenAt prints "—" for the heartbeat', () => {
        render(live({ endsAt: T0 - MIN, lastSeenAt: Number.POSITIVE_INFINITY }));
        expect(status()).toHaveTextContent('LAST HEARTBEAT ·');
    });

    it('the pure reads treat a non-finite now as the wall clock too, so they never disagree with the component', () => {
        // Before: NaN compared false to everything, so a lease that ended a year ago read as live.
        expect(leaseState(T0 - 365 * DAY, Number.NaN, 0)).toBe('lapsed');
        expect(leaseState(T0 + HOUR, Number.NaN, 15 * MIN)).toBe('live');
        expect(leaseState(T0 + 10 * MIN, Number.POSITIVE_INFINITY, 15 * MIN)).toBe('lapsing');
        expect(leaseRemaining(T0 + HOUR, Number.NaN)).toBe('1h');
        expect(leaseRemaining(T0 - HOUR, Number.NEGATIVE_INFINITY)).toBe('·');
    });
});

describe('Lease — buttons appear only with a handler, only where they can act', () => {
    const handlers = { onExtend: vi.fn(), onClear: vi.fn(), onRestart: vi.fn() };

    it('offers Extend and End now while live, never Start again', () => {
        render(live(handlers));
        expect(buttonNames()).toEqual(['Extend', 'End now']);
    });

    it('offers Extend and End now while lapsing', () => {
        render(live({ ...handlers, endsAt: T0 + 5 * MIN }));
        expect(buttonNames()).toEqual(['Extend', 'End now']);
    });

    it('offers only Start again once lapsed — there is no Extend for a lease that has gone', () => {
        render(live({ ...handlers, endsAt: T0 - MIN }));
        expect(buttonNames()).toEqual(['Start again']);
    });

    it('renders no button at all without handlers, in any state', () => {
        const { unmount } = render(live());
        expect(buttonNames()).toEqual([]);
        unmount();
        const { unmount: unmount2 } = render(live({ endsAt: T0 + 5 * MIN }));
        expect(buttonNames()).toEqual([]);
        unmount2();
        render(live({ endsAt: T0 - MIN }));
        expect(buttonNames()).toEqual([]);
    });

    it('renders each button alone when only its handler is given', () => {
        const { unmount } = render(live({ onClear: vi.fn() }));
        expect(buttonNames()).toEqual(['End now']);
        unmount();
        render(live({ onExtend: vi.fn() }));
        expect(buttonNames()).toEqual(['Extend']);
    });

    it('calls the handler on click; every button is type="button" so a stray click never submits', () => {
        const onExtend = vi.fn();
        const onClear = vi.fn();
        render(live({ onExtend, onClear }));
        for (const b of screen.getAllByRole('button')) expect(b).toHaveAttribute('type', 'button');
        fireEvent.click(screen.getByRole('button', { name: 'Extend' }));
        expect(onExtend).toHaveBeenCalledTimes(1);
        expect(onClear).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'End now' }));
        expect(onClear).toHaveBeenCalledTimes(1);
    });

    it('calls onRestart from Start again once lapsed', () => {
        const onRestart = vi.fn();
        render(live({ onRestart, endsAt: T0 - MIN }));
        fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
        expect(onRestart).toHaveBeenCalledTimes(1);
    });

    it('takes the labels from the caller', () => {
        const { unmount } = render(live({ ...handlers, extendLabel: 'Renew', clearLabel: 'Resign' }));
        expect(buttonNames()).toEqual(['Renew', 'Resign']);
        unmount();
        render(live({ ...handlers, endsAt: T0 - MIN, restartLabel: 'Go on duty' }));
        expect(buttonNames()).toEqual(['Go on duty']);
    });
});

describe('Lease — the clock', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(T0);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

    it('flips live → lapsing → lapsed on its own as time passes, and the buttons follow', () => {
        render(<Lease what="On duty" endsAt={T0 + 16 * MIN} setBy={YOU} prefs={PREFS} onExtend={vi.fn()} onRestart={vi.fn()} />);
        expect(status()).toHaveAttribute('data-state', 'live');
        expect(status()).toHaveTextContent('On duty · 16m left');
        expect(buttonNames()).toEqual(['Extend']);

        tick(90_000);
        expect(status()).toHaveAttribute('data-state', 'lapsing');
        expect(chip('Expiring')).not.toBeNull();
        expect(status()).toHaveTextContent('On duty · 14m left');

        tick(16 * MIN);
        expect(status()).toHaveAttribute('data-state', 'lapsed');
        expect(chip('Lapsed')).not.toBeNull();
        expect(status()).toHaveTextContent('On duty ended at 20:31');
        expect(buttonNames()).toEqual(['Start again']);
    });

    it('re-reads the clock every 30 s, not faster', () => {
        render(<Lease what="On duty" endsAt={T0 + HOUR} setBy={YOU} prefs={PREFS} />);
        tick(0);
        expect(status()).toHaveTextContent('On duty · 1h left');
        tick(LEASE_TICK_MS - 1);
        expect(status()).toHaveTextContent('On duty · 1h left');
        tick(1);
        expect(status()).toHaveTextContent('On duty · 59m left');
    });

    it('stops the clock once lapsed and clears it on unmount', () => {
        const { unmount } = render(<Lease what="On duty" endsAt={T0 + MIN} setBy={YOU} prefs={PREFS} />);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        tick(2 * MIN);
        expect(status()).toHaveAttribute('data-state', 'lapsed');
        expect(vi.getTimerCount()).toBe(0);

        const { unmount: unmountLive } = render(<Lease what="TAC-1" endsAt={T0 + DAY} setBy={YOU} prefs={PREFS} />);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        unmountLive();
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not tick at all when the caller supplies now — the caller owns that clock', () => {
        render(live());
        expect(vi.getTimerCount()).toBe(0);
        tick(10 * MIN);
        expect(status()).toHaveTextContent('On duty · 2h 46m left');
        expect(status()).toHaveAttribute('data-state', 'live');
    });

    it('a new endsAt after a lapse restarts the clock with a fresh read, not the stale tick', () => {
        const { rerender } = render(<Lease what="On duty" endsAt={T0 - HOUR} setBy={YOU} prefs={PREFS} />);
        expect(status()).toHaveAttribute('data-state', 'lapsed');
        expect(vi.getTimerCount()).toBe(0);

        tick(5 * MIN);
        rerender(<Lease what="On duty" endsAt={T0 + 5 * MIN + 8 * HOUR} setBy={YOU} prefs={PREFS} />);
        tick(0);
        expect(status()).toHaveAttribute('data-state', 'live');
        expect(status()).toHaveTextContent('On duty · 8h left');
        expect(vi.getTimerCount()).toBeGreaterThan(0);
    });
});

describe('Lease — never a bare boolean', () => {
    it('has no active / on / enabled prop at the type level', () => {
        // Built, not rendered: the point is the compile error the directives pin.
        const elements = [
            // @ts-expect-error A lease is endsAt + setBy, never a flag
            <Lease key="a" what="TAC-1" endsAt={T0 + HOUR} setBy={MARA} now={T0} active />,
            // @ts-expect-error on purpose
            <Lease key="b" what="TAC-1" endsAt={T0 + HOUR} setBy={MARA} now={T0} on={false} />,
            // @ts-expect-error on purpose
            <Lease key="c" what="TAC-1" endsAt={T0 + HOUR} setBy={MARA} now={T0} enabled={true} />,
        ];
        expect(elements).toHaveLength(3);
    });

    it('renders none of On / Off / true / false in any state, even when a flag is smuggled in at runtime', () => {
        // React reports the smuggled non-boolean attributes; that report is the expected noise here, not a failure.
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const smuggled = { active: true, on: true, enabled: false } as unknown as Partial<LeaseProps>;
            const boolish = /\b(on|off|true|false|active|enabled|inactive|disabled)\b/i;
            for (const endsAt of [T0 + HOUR, T0 + 5 * MIN, T0 - MIN]) {
                const { unmount } = render(
                    <Lease what="TAC-1" endsAt={endsAt} setBy={MARA} now={T0} prefs={PREFS} consequence="Dispatch can assign you" {...smuggled} />,
                );
                expect(status().textContent ?? '').not.toMatch(boolish);
                expect(status()).toHaveTextContent('TAC-1');
                expect(status()).toHaveTextContent('SET BY Mara Voss AT 17:28');
                unmount();
            }
        } finally {
            consoleError.mockRestore();
        }
    });

    it('accepts no children, so nothing foreign can be written into the sentence', () => {
        // @ts-expect-error the block is closed — its content is the lease, nothing else
        render(<Lease what="TAC-1" endsAt={T0 + HOUR} setBy={MARA} now={T0} prefs={PREFS}>On</Lease>);
        expect(status()).toHaveTextContent('TAC-1 · 1h left');
        expect(status().textContent ?? '').not.toMatch(/\bOn\b/);
    });

    it('is a polite status whose role and liveness the caller cannot change', () => {
        render(live());
        expect(status()).toHaveAttribute('role', 'status');
        expect(status()).toHaveAttribute('aria-live', 'polite');
        expect(screen.queryByRole('alert')).toBeNull();
    });
});
