import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within, renderHook } from '@testing-library/react';
import type { RsiUpdateCheckResult } from '../services/apiService';
import { HANDLE_CHANGE_DISMISS_KEY, isHandleChangeDismissed, clearHandleChangeDismissal } from '../lib/handleChangeDismiss';
import { useHandleChangeDismissed } from '../hooks/useHandleChangeDismissed';

// =============================================================================
// The handle change. The header's CHANGE PENDING chip and the two-handle rail (old done, new
// current, the sm size); the code and the new-tab link; the compact watching line; found →
// `user:verify_rsi_update` through verifyRsiHandleUpdate (refresh) exactly once; CANCEL CHANGE
// asks in a kit Modal first and only then calls cancelRsiHandleUpdate with the member's id;
// "Keep working as @old for now" sets the tab flag the DashboardApp gate reads (and the hook
// that reads it re-renders); a `none` reply is not a failure and keeps the 8 s cadence (bounded
// both ways).
// =============================================================================

const h = vi.hoisted(() => ({
    theme: { enabled: false } as Record<string, unknown>,
    currentUser: null as null | Record<string, unknown>,
    checkRsiUpdate: vi.fn<() => Promise<RsiUpdateCheckResult>>(),
    verifyRsiHandleUpdate: vi.fn<() => Promise<void>>(),
    cancelRsiHandleUpdate: vi.fn<(userId: number) => Promise<void>>(),
    logout: vi.fn(),
    /** lib/themeGround.ts DASHBOARD_LIGHT_LIVE: true (live, the shipped state) unless a test sets it false (the held branch). */
    dashboardLight: true,
}));
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return h.dashboardLight; } };
});

vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({
        currentUser: h.currentUser,
        checkRsiUpdate: h.checkRsiUpdate,
        verifyRsiHandleUpdate: h.verifyRsiHandleUpdate,
        cancelRsiHandleUpdate: h.cancelRsiHandleUpdate,
        logout: h.logout,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Jim’s Rescue', iconUrl: '' }, themeConfig: h.theme }),
}));

const HandleChangeJourney = (await import('../components/views/onboarding/HandleChangeJourney')).default;

const T0 = 1_800_000_000_000;
const member = () => ({ id: 42, name: 'mira.vaunt', avatarUrl: '', rsiHandle: 'MiraVaunt', rsiHandlePending: 'MiraVaunt_SAR', rsiVerificationCode: 'LYRARE-3T9MQC7V' });
const tick = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const stripState = () => screen.getByTestId('watch-strip').getAttribute('data-strip-state');

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    sessionStorage.clear();
    clearHandleChangeDismissal();
    h.theme = { enabled: false };
    h.dashboardLight = true;
    h.currentUser = member();
    h.checkRsiUpdate.mockReset();
    h.checkRsiUpdate.mockResolvedValue({ status: 'code_absent', checkedAt: 'x' });
    h.verifyRsiHandleUpdate.mockReset();
    h.verifyRsiHandleUpdate.mockResolvedValue();
    h.cancelRsiHandleUpdate.mockReset();
    h.cancelRsiHandleUpdate.mockResolvedValue();
    h.logout.mockReset();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('HandleChangeJourney', () => {
    it('wears the org with CHANGE PENDING, a two-handle sm rail (old done, new current), and the CURRENT → NEW band', () => {
        render(<HandleChangeJourney />);
        expect(screen.getByTestId('wizard-org-name')).toHaveTextContent('Jim’s Rescue');
        expect(screen.getByTestId('change-pending-chip')).toHaveTextContent('CHANGE PENDING');
        const rail = screen.getByRole('list', { name: 'Handle change' });
        const items = within(rail).getAllByRole('listitem');
        expect(items.map((li) => li.textContent)).toEqual(['MIRAVAUNT', 'MIRAVAUNT_SAR']);
        expect(items.map((li) => li.getAttribute('data-state'))).toEqual(['done', 'current']);
        expect(rail.querySelector('.size-\\[22px\\]')).not.toBeNull();
        const band = screen.getByTestId('handle-change-band');
        expect(band).toHaveTextContent('CURRENT');
        expect(band).toHaveTextContent('@MiraVaunt');
        expect(band).toHaveTextContent('NEW');
        expect(band).toHaveTextContent('@MiraVaunt_SAR');
        expect(within(band).getByText('@MiraVaunt').className.split(/\s+/)).toContain('line-through');
        expect(screen.getByRole('heading', { name: 'Confirm the new handle' })).toBeInTheDocument();
        expect(screen.getByText(/You keep working as @MiraVaunt until this clears/)).toBeInTheDocument();
        expect(screen.getByTestId('verify-code-box')).toHaveTextContent('LYRARE-3T9MQC7V');
        expect(screen.getByRole('link', { name: /open my RSI bio settings/i })).toHaveAttribute('target', '_blank');
    });

    it("were the switch false (held), the body is dark for every member, so the page wears the org's ground on its own root (a Light saved with the accent off, on the platform accent)", () => {
        h.dashboardLight = false;
        h.theme = { enabled: false, accent: '#f0b429', surface: 'light' };
        const { unmount } = render(<HandleChangeJourney />);
        const root = screen.getByTestId('wizard-shell');
        expect(root.getAttribute('data-ground')).toBe('light');
        expect(root.style.getPropertyValue('--sf-brand')).toMatch(/^oklch\(/);
        unmount();
        h.theme = { enabled: false };
        render(<HandleChangeJourney />);
        expect(screen.getByTestId('wizard-shell').getAttribute('data-ground')).not.toBe('light');
    });

    it("declares no ground of its own: a signed-in member's page, on the ground the body wears (theirs, else the org's: lib/ground.ts)", () => {
        h.dashboardLight = true;
        h.theme = { enabled: false, accent: '#f0b429', surface: 'light' };
        const { unmount } = render(<HandleChangeJourney />);
        const root = screen.getByTestId('wizard-shell');
        expect(root.hasAttribute('data-ground')).toBe(false);
        expect(root.getAttribute('style')).toBeNull();
        unmount();
        h.theme = { enabled: true, accent: '#f0b429', surface: 'dark' };
        render(<HandleChangeJourney />);
        expect(screen.getByTestId('wizard-shell').hasAttribute('data-ground')).toBe(false);
        expect(screen.getByTestId('wizard-shell').getAttribute('style')).toBeNull();
    });

    it('a member with NO handle reads the no-handle words; nothing is struck', () => {
        h.currentUser = { ...member(), rsiHandle: '' };
        render(<HandleChangeJourney />);
        const rail = screen.getByRole('list', { name: 'Handle change' });
        expect(within(rail).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['NO HANDLE', 'MIRAVAUNT_SAR']);
        const band = screen.getByTestId('handle-change-band');
        expect(band.querySelector('.line-through')).toBeNull();
        expect(band).not.toHaveTextContent('CURRENT');
        expect(band).toHaveTextContent('NEW');
        expect(band).toHaveTextContent('@MiraVaunt_SAR');
        expect(screen.getByText('You keep working without a handle until this clears. Paste the code into the profile’s bio and we’ll add it.')).toBeInTheDocument();
        expect(screen.getByTestId('keep-working-link')).toHaveTextContent('Keep working without a handle for now →');
        // Nowhere does "@" stand alone.
        expect(document.body.textContent ?? '').not.toMatch(/@(?![A-Za-z0-9_-])/);
        fireEvent.click(screen.getByTestId('cancel-change'));
        expect(screen.getByTestId('cancel-change-modal')).toHaveTextContent('You stay without a handle. The code can come out of the profile’s bio. Nothing was changed on the record.');
    });

    it('watches @new through user:check_rsi_update with the compact NEXT CHECK line; there is no Verify button', async () => {
        render(<HandleChangeJourney />);
        expect(screen.queryByRole('button', { name: /^verify/i })).toBeNull();
        expect(stripState()).toBe('watching');
        expect(screen.getByText('Watching @MiraVaunt_SAR')).toBeInTheDocument();
        await tick(0);
        expect(h.checkRsiUpdate).toHaveBeenCalledTimes(1);
        expect(screen.getByText('NEXT CHECK IN 8S')).toBeInTheDocument();
        await tick(3_000);
        expect(screen.getByText('NEXT CHECK IN 5S')).toBeInTheDocument();
        expect(h.verifyRsiHandleUpdate).not.toHaveBeenCalled();
    });

    it('found → verifyRsiHandleUpdate (the refresh clears the page) exactly once, and the dismissal flag is cleared', async () => {
        sessionStorage.setItem(HANDLE_CHANGE_DISMISS_KEY, '1');
        h.checkRsiUpdate.mockResolvedValue({ status: 'found', checkedAt: 'x' });
        render(<HandleChangeJourney />);
        await tick(0);
        expect(stripState()).toBe('found');
        expect(screen.getByText('Found it. You’re @MiraVaunt_SAR now.')).toBeInTheDocument();
        expect(screen.getByText('NOTHING ELSE WAS READ FROM YOUR PROFILE · SWITCHING YOU OVER…')).toBeInTheDocument();
        expect(h.verifyRsiHandleUpdate).toHaveBeenCalledTimes(1);
        expect(isHandleChangeDismissed()).toBe(false);
        await tick(40_000);
        expect(h.verifyRsiHandleUpdate).toHaveBeenCalledTimes(1);
    });

    it('a `none` reply (cancelled elsewhere) is not a failure: the strip stays watching however long, never "code absent", nothing is promoted', async () => {
        h.checkRsiUpdate.mockResolvedValue({ status: 'none' });
        render(<HandleChangeJourney />);
        await tick(0);
        expect(stripState()).toBe('watching');
        // Past the code_absent threshold a real code_absent would escalate to the risk strip; a
        // `none` is not a look at the profile at all and must never be told as "the code isn't in it".
        for (let i = 0; i < 10; i += 1) await tick(8_000);
        // Bounded BOTH ways: 80 s of `none` at the 8 s cadence is 11 looks (t = 0, 8, …, 80) — a
        // reschedule at the 1 s floor would be ~81 and a stall would be 1.
        expect(h.checkRsiUpdate.mock.calls.length).toBeGreaterThanOrEqual(9);
        expect(h.checkRsiUpdate.mock.calls.length).toBeLessThanOrEqual(12);
        expect(screen.getByText('NEXT CHECK IN 8S')).toBeInTheDocument();
        expect(stripState()).toBe('watching');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(h.verifyRsiHandleUpdate).not.toHaveBeenCalled();
    });

    it('The pending handle and code are server-side', async () => {
        h.checkRsiUpdate.mockResolvedValue({ status: 'rsi_unreachable', reason: 'timeout', checkedAt: 'x' });
        render(<HandleChangeJourney />);
        await tick(0);
        expect(stripState()).toBe('rsi_unreachable');
        expect(screen.getByText('RSI isn’t answering. That’s us waiting, not you failing.')).toBeInTheDocument();
        expect(screen.getByText('Leave the code in your bio. This keeps trying, and you can close the page and come back to it. Nothing you’ve entered is lost.')).toBeInTheDocument();
        // Not the pre-session journeys' "keep this tab open" — there is no tab store to keep alive here.
        expect(screen.queryByText(/keep this tab open/)).toBeNull();
    });

    it('handle_not_found tells the member to cancel and start again — not to EDIT above', async () => {
        h.checkRsiUpdate.mockResolvedValue({ status: 'handle_not_found', checkedAt: 'x' });
        render(<HandleChangeJourney />);
        await tick(0);
        expect(stripState()).toBe('handle_not_found');
        expect(screen.getByText('No RSI profile answers to @MiraVaunt_SAR')).toBeInTheDocument();
        expect(screen.getByText(/Cancel this change and start it again/)).toBeInTheDocument();
        expect(screen.queryByText(/EDIT the handle above/)).toBeNull();
    });

    it('CANCEL CHANGE asks first (a warn Modal); Keep verifying closes it; confirming calls cancelRsiHandleUpdate with the member’s id', async () => {
        render(<HandleChangeJourney />);
        const dialog = screen.getByTestId('cancel-change-modal');
        expect(dialog).not.toHaveAttribute('open');
        fireEvent.click(screen.getByTestId('cancel-change'));
        expect(dialog).toHaveAttribute('open');
        expect(dialog).toHaveTextContent('Cancel the handle change?');
        expect(dialog).toHaveTextContent('You stay @MiraVaunt.');
        expect(h.cancelRsiHandleUpdate).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Keep verifying' }));
        expect(dialog).not.toHaveAttribute('open');
        expect(h.cancelRsiHandleUpdate).not.toHaveBeenCalled();

        fireEvent.click(screen.getByTestId('cancel-change'));
        await act(async () => { fireEvent.click(screen.getByTestId('cancel-change-confirm')); });
        expect(h.cancelRsiHandleUpdate).toHaveBeenCalledTimes(1);
        expect(h.cancelRsiHandleUpdate).toHaveBeenCalledWith(42);
        expect(dialog).not.toHaveAttribute('open');
    });

    it('a failed cancel stays in the dialog with the message', async () => {
        h.cancelRsiHandleUpdate.mockRejectedValue(new Error('Could not reach the server.'));
        render(<HandleChangeJourney />);
        fireEvent.click(screen.getByTestId('cancel-change'));
        await act(async () => { fireEvent.click(screen.getByTestId('cancel-change-confirm')); });
        const dialog = screen.getByTestId('cancel-change-modal');
        expect(dialog).toHaveAttribute('open');
        expect(within(dialog).getByRole('alert')).toHaveTextContent('Could not reach the server.');
    });

    it('"Keep working as @old for now" sets the tab flag the DashboardApp gate reads, and the hook re-renders', () => {
        const { result } = renderHook(() => useHandleChangeDismissed());
        expect(result.current).toBe(false);
        render(<HandleChangeJourney />);
        const link = screen.getByTestId('keep-working-link');
        expect(link).toHaveTextContent('Keep working as @MiraVaunt for now →');
        act(() => { fireEvent.click(link); });
        expect(sessionStorage.getItem(HANDLE_CHANGE_DISMISS_KEY)).toBe('1');
        expect(isHandleChangeDismissed()).toBe(true);
        expect(result.current).toBe(true);
        act(() => { clearHandleChangeDismissal(); });
        expect(result.current).toBe(false);
    });

    it('SIGN OUT in the header is the session’s logout; nothing renders without a pending handle', () => {
        const { unmount } = render(<HandleChangeJourney />);
        fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
        expect(h.logout).toHaveBeenCalledTimes(1);
        unmount();
        h.currentUser = { ...member(), rsiHandlePending: undefined };
        const { container } = render(<HandleChangeJourney />);
        expect(container).toBeEmptyDOMElement();
    });
});
