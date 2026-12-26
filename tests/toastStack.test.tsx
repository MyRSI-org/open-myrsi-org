import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { useRef } from 'react';

// WHY THIS INVARIANT MATTERS
// --------------------------
// (1) an effect-driven loader that fails on every page change used to leave four
// identical red toasts on screen; the same notice raised again now refreshes the one
// already showing; (2) the stack cap evicted the OLDEST toast first, so an unread failure
// was the first casualty of five newer notices; timed toasts are evicted before sticky
// ones. The context still never schedules a removal itself.

vi.mock('../lib/audioCache', () => ({ playCachedSound: vi.fn() }));

import { NotificationProvider, useNotification, useToasts } from '../contexts/NotificationContext';

const RED = 'bg-red-500/10 text-red-400 border-red-500/50';
const GREEN = 'bg-emerald-500/10 text-emerald-400 border-emerald-500/50';

function Probe() {
    const { addToast } = useNotification();
    const toasts = useToasts();
    const nRef = useRef(0);
    return (
        <div>
            <ul data-testid="stack">{toasts.map(t => <li key={t.id}>{t.variant}:{t.message}</li>)}</ul>
            <button type="button" onClick={() => addToast('Failed to load inventory', null, RED, { description: 'Try again.' })}>fail</button>
            <button type="button" onClick={() => addToast('Saved', null, GREEN)}>ok</button>
            <button type="button" onClick={() => { nRef.current += 1; addToast(`Saved ${nRef.current}`, null, GREEN); }}>distinct</button>
        </div>
    );
}

const stack = () => Array.from(screen.getByTestId('stack').querySelectorAll('li')).map(li => li.textContent);

beforeEach(() => { vi.useRealTimers(); });

describe('NotificationContext — the stack under a host that owns the timers', () => {
    it('never removes a toast on its own any more', async () => {
        vi.useFakeTimers();
        render(<NotificationProvider><Probe /></NotificationProvider>);
        await act(async () => { screen.getByText('ok').click(); });
        expect(stack()).toEqual(['success:Saved']);
        await act(async () => { vi.advanceTimersByTime(120_000); });
        expect(stack()).toEqual(['success:Saved']);
        vi.useRealTimers();
    });

    it('coalesces the same notice into the one already showing, moved to the newest position', async () => {
        render(<NotificationProvider><Probe /></NotificationProvider>);
        await act(async () => { screen.getByText('fail').click(); });
        await act(async () => { screen.getByText('ok').click(); });
        await act(async () => { screen.getByText('fail').click(); });
        await act(async () => { screen.getByText('fail').click(); });
        expect(stack()).toEqual(['success:Saved', 'error:Failed to load inventory']);
    });

    it('evicts the oldest timed toast before an unread risk toast when the cap is hit', async () => {
        render(<NotificationProvider><Probe /></NotificationProvider>);
        await act(async () => { screen.getByText('fail').click(); });   // 1 risk, oldest
        for (let i = 0; i < 4; i++) {                                     // 2–5 timed, distinct
            await act(async () => { screen.getByText('distinct').click(); });
        }
        // Distinct messages so nothing coalesced: the stack is at the cap of five.
        expect(stack()).toHaveLength(5);
        // A sixth (timed) notice: the risk toast survives, the oldest TIMED one goes.
        await act(async () => { screen.getByText('distinct').click(); });
        const after = stack();
        expect(after).toHaveLength(5);
        expect(after[0]).toBe('error:Failed to load inventory');
        expect(after).not.toContain('success:Saved 1');
        expect(after[4]).toBe('success:Saved 5');
    });
});

describe('NotificationContext — one action on a toast (the Broadcasts desk\'s Undo)', () => {
    it('carries the action to the host, and two of the same notice stay two toasts, each with its own Undo', async () => {
        const first = vi.fn();
        const second = vi.fn();
        const held: { seen: Array<{ label: string; onClick: () => void } | undefined> } = { seen: [] };
        function ActionProbe() {
            const { addToast } = useNotification();
            const toasts = useToasts();
            React.useEffect(() => { held.seen = toasts.map(t => t.action); });
            return (
                <div>
                    <button type="button" onClick={() => addToast('Notice taken down', null, '', { variant: 'success', action: { label: 'Undo', onClick: first } })}>one</button>
                    <button type="button" onClick={() => addToast('Notice taken down', null, '', { variant: 'success', action: { label: 'Undo', onClick: second } })}>two</button>
                </div>
            );
        }
        render(<NotificationProvider><ActionProbe /></NotificationProvider>);
        await act(async () => { screen.getByText('one').click(); });
        expect(held.seen).toHaveLength(1);
        expect(held.seen[0]?.label).toBe('Undo');
        held.seen[0]?.onClick();
        expect(first).toHaveBeenCalledTimes(1);
        await act(async () => { screen.getByText('two').click(); });
        // Never coalesced: folding them would leave the first take-down with no Undo.
        expect(held.seen).toHaveLength(2);
        held.seen[1]?.onClick();
        expect(second).toHaveBeenCalledTimes(1);
        expect(first).toHaveBeenCalledTimes(1);
    });
});
