import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { WeekDayState } from '../types';
import { decodeWeek, encodeWeek } from '../lib/memberProfile';
import WeekStrip from '../components/views/personnel/profile/WeekStrip';
import { nextDayState, sevenDays } from '../components/views/personnel/profile/profileModel';

// =============================================================================
// The usual week strip. Seven aria-pressed buttons in one row, one tab stop, a tap cycling none →
// usually → sometimes → none; the read-only strip the profile draws. What bites: the cycle order,
// the roving focus (arrows, Home, End, wrap), that the strip's output encodes and decodes to
// itself (2 bits a day, Monday first), and that a disabled strip changes nothing.
// =============================================================================

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const WORD: Record<WeekDayState, string> = { 0: 'not marked', 1: 'usually', 2: 'sometimes' };

function Harness({ initial, onChange, disabled }: { initial: WeekDayState[]; onChange?: (d: WeekDayState[]) => void; disabled?: boolean }) {
    const [days, setDays] = useState<WeekDayState[]>(initial);
    return (
        <WeekStrip
            id="wk"
            days={days}
            disabled={disabled}
            onChange={(next) => { setDays(next); onChange?.(next); }}
        />
    );
}

const dayButton = (i: number) => screen.getByRole('button', { name: new RegExp(`^${DAYS[i]}: `) });

describe('the cycle', () => {
    it('a tap moves one day none → usually → sometimes → none, and only that day', () => {
        const seen: WeekDayState[][] = [];
        render(<Harness initial={[0, 0, 0, 0, 0, 0, 0]} onChange={(d) => seen.push(d)} />);
        const wed = dayButton(2);
        expect(wed).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(wed);
        expect(dayButton(2)).toHaveAccessibleName('Wednesday: usually');
        expect(dayButton(2)).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(dayButton(2));
        expect(dayButton(2)).toHaveAccessibleName('Wednesday: sometimes');
        expect(dayButton(2)).toHaveAttribute('aria-pressed', 'mixed');
        fireEvent.click(dayButton(2));
        expect(dayButton(2)).toHaveAccessibleName('Wednesday: not marked');
        expect(seen).toStrictEqual([
            [0, 0, 1, 0, 0, 0, 0],
            [0, 0, 2, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0],
        ]);
        expect(nextDayState(0)).toBe(1);
        expect(nextDayState(1)).toBe(2);
        expect(nextDayState(2)).toBe(0);
    });

    it('a disabled strip (a save in flight) changes nothing', () => {
        const onChange = vi.fn();
        render(<Harness initial={[1, 0, 0, 0, 0, 0, 0]} onChange={onChange} disabled />);
        fireEvent.click(dayButton(0));
        expect(onChange).not.toHaveBeenCalled();
        expect(dayButton(0)).toHaveAccessibleName('Monday: usually');
    });
});

describe('roving focus', () => {
    it('one tab stop; arrows move it and wrap; Home and End jump', () => {
        render(<Harness initial={[0, 0, 0, 0, 0, 0, 0]} />);
        const tabbable = () => DAYS.map((_, i) => dayButton(i)).filter((b) => b.tabIndex === 0);
        expect(tabbable()).toHaveLength(1);
        expect(tabbable()[0]).toBe(dayButton(0));

        dayButton(0).focus();
        fireEvent.keyDown(dayButton(0), { key: 'ArrowRight' });
        expect(document.activeElement).toBe(dayButton(1));
        expect(tabbable()).toStrictEqual([dayButton(1)]);

        fireEvent.keyDown(dayButton(1), { key: 'ArrowLeft' });
        fireEvent.keyDown(dayButton(0), { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(dayButton(6));

        fireEvent.keyDown(dayButton(6), { key: 'ArrowRight' });
        expect(document.activeElement).toBe(dayButton(0));

        fireEvent.keyDown(dayButton(0), { key: 'End' });
        expect(document.activeElement).toBe(dayButton(6));
        fireEvent.keyDown(dayButton(6), { key: 'Home' });
        expect(document.activeElement).toBe(dayButton(0));

        // Moving focus never changes a day.
        expect(DAYS.map((_, i) => dayButton(i).getAttribute('aria-pressed'))).toStrictEqual(Array(7).fill('false'));
    });

    it('the caller can reach a day by id (the "Mark your usual days" prompt)', () => {
        render(<Harness initial={[0, 0, 0, 0, 0, 0, 0]} />);
        expect(document.getElementById('wk-d0')).toBe(dayButton(0));
        expect(document.getElementById('wk-d6')).toBe(dayButton(6));
    });
});

describe('encode / decode round trip', () => {
    it('what the strip produces encodes and decodes to itself, Monday in bits 0-1', () => {
        const seen: WeekDayState[][] = [];
        render(<Harness initial={decodeWeek(null)} onChange={(d) => seen.push(d)} />);
        fireEvent.click(dayButton(0));                                // Mon usually
        fireEvent.click(dayButton(5)); fireEvent.click(dayButton(5)); // Sat sometimes
        fireEvent.click(dayButton(6));                                // Sun usually
        const week = seen[seen.length - 1];
        expect(week).toStrictEqual([1, 0, 0, 0, 0, 2, 1]);
        const n = encodeWeek(week);
        expect(n).toBe(1 | (2 << 10) | (1 << 12));
        expect(decodeWeek(n)).toStrictEqual(week);
    });

    it('every one of the 3^7 weeks round-trips, and an empty week is null', () => {
        for (let k = 0; k < 3 ** 7; k++) {
            const days = Array.from({ length: 7 }, (_, i): WeekDayState => (Math.floor(k / 3 ** i) % 3) as WeekDayState);
            const n = encodeWeek(days);
            if (k === 0) expect(n).toBeNull();
            expect(decodeWeek(n)).toStrictEqual(days);
        }
    });

    it('a stored value renders as its days', () => {
        const n = encodeWeek([2, 1, 0, 0, 1, 0, 2]);
        render(<Harness initial={decodeWeek(n)} />);
        expect(DAYS.map((_, i) => dayButton(i).getAttribute('aria-label'))).toStrictEqual(
            [2, 1, 0, 0, 1, 0, 2].map((s, i) => `${DAYS[i]}: ${WORD[s as WeekDayState]}`),
        );
    });

    it('anything but seven known states reads as none (never a throw)', () => {
        expect(sevenDays(null)).toStrictEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(sevenDays([1, 3, 'x', 2])).toStrictEqual([1, 0, 0, 2, 0, 0, 0]);
    });
});

describe('the read-only strip (the profile)', () => {
    it('is a list naming each day and its state, with no buttons', () => {
        render(<WeekStrip days={[1, 0, 0, 0, 0, 2, 0]} />);
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        const list = screen.getByRole('list', { name: 'Usual week' });
        expect(list).toHaveTextContent('Monday: usually');
        expect(list).toHaveTextContent('Saturday: sometimes');
        expect(list).toHaveTextContent('Sunday: not marked');
    });
});
