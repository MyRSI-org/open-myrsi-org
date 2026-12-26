import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

/**
 * A session left idle past IDLE_LOGOUT_MS is logged out. Interaction resets the
 * idle clock; a logged-out session is never force-logged-out again.
 */
const h = vi.hoisted(() => ({ logout: vi.fn(), currentUser: { id: 1 } as { id: number } | null }));

vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({ currentUser: h.currentUser, sessionStartTime: { current: new Date(0).toISOString() }, logout: h.logout }),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(() => Promise.resolve({})) } }));

import { ActivityProvider, IDLE_LOGOUT_MS } from '../contexts/ActivityContext';

beforeEach(() => { h.logout.mockClear(); h.currentUser = { id: 1 }; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('idle auto-logout', () => {
    it('logs out after IDLE_LOGOUT_MS of no interaction', () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        act(() => { vi.advanceTimersByTime(IDLE_LOGOUT_MS + 60_000); });
        expect(h.logout).toHaveBeenCalled();
    });

    it('does NOT log out if interaction resets the idle clock before the threshold', () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        act(() => { vi.advanceTimersByTime(IDLE_LOGOUT_MS - 120_000); });
        act(() => { window.dispatchEvent(new Event('mousemove')); });          // reset
        act(() => { vi.advanceTimersByTime(IDLE_LOGOUT_MS - 120_000); });       // no single idle stretch hits the threshold
        expect(h.logout).not.toHaveBeenCalled();
    });

    it('does not run while no user is logged in', () => {
        h.currentUser = null;
        render(<ActivityProvider><div /></ActivityProvider>);
        act(() => { vi.advanceTimersByTime(IDLE_LOGOUT_MS + 60_000); });
        expect(h.logout).not.toHaveBeenCalled();
    });
});
