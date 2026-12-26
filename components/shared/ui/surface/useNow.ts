import { useEffect, useState } from 'react';

/**
 * The wall clock as state (a render never reads Date.now(), react-hooks/purity). One interval per period however
 * many components read it, so every reader of a period ticks at the same instant and agrees; held while the tab is
 * hidden, and read again the moment it shows.
 */
type Listener = (now: number) => void;
interface Clock { readonly listeners: Set<Listener>; timer: ReturnType<typeof setInterval> | null }

const clocks = new Map<number, Clock>();

const tabHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

function tick(clock: Clock): void {
    const now = Date.now();
    for (const listener of [...clock.listeners]) listener(now);
}

function startClock(period: number, clock: Clock): void {
    if (clock.timer !== null || tabHidden()) return;
    clock.timer = setInterval(() => tick(clock), period);
}

function stopClock(clock: Clock): void {
    if (clock.timer === null) return;
    clearInterval(clock.timer);
    clock.timer = null;
}

// Hidden: every clock stops. Shown: every clock reads at once (the minutes the tab was away), then ticks again.
function onVisibilityChange(): void {
    for (const [period, clock] of clocks) {
        if (tabHidden()) stopClock(clock);
        else {
            tick(clock);
            startClock(period, clock);
        }
    }
}

function joinClock(period: number, listener: Listener): () => void {
    let clock = clocks.get(period);
    if (!clock) {
        if (clocks.size === 0 && typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
        clock = { listeners: new Set(), timer: null };
        clocks.set(period, clock);
    }
    const joined = clock;
    joined.listeners.add(listener);
    startClock(period, joined);
    return () => {
        joined.listeners.delete(listener);
        if (joined.listeners.size > 0) return;
        stopClock(joined);
        clocks.delete(period);
        if (clocks.size === 0 && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
    };
}

/**
 * Now, re-read every `intervalMs` while mounted and the tab shows. `running: false` holds the last reading and joins
 * no clock (a panel that is shut, a list with nothing that expires).
 */
export function useNow(intervalMs = 60_000, running = true): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => (running ? joinClock(intervalMs, setNow) : undefined), [intervalMs, running]);
    return now;
}
