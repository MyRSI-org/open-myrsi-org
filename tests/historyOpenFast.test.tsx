import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, cleanup, fireEvent, act } from '@testing-library/react';

// =============================================================================
// Opening a service history entry (the owner, 5 Dec 2026: "Clicking a service-history item is slow to navigate.")
// =============================================================================
// The press used to wait on three legs in a row: the by-id row (`operation_detail`), then the operation screen's code,
// then the record's own read (`operation:get_details`) once it mounted. Now:
//   - the screen's code starts as the pointer rests on the row or focus reaches it, and again at the press (code only);
//   - an operation is read ONCE, the read an address opens it by, and handed to the record as its first answer, so the
//     record opens whole and reads nothing more;
//   - a request's code starts beside the bell's resolver read;
//   - a press opens only while the record that asked is on screen and no later press was made; a refusal and a failure
//     are still a toast with the record staying;
//   - the pressed row shows it is under way (the kit's spinner, aria-busy) until the record lands or the press is
//     refused, and a second press on it meanwhile sends nothing more.

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_action: string, _payload: unknown): Promise<unknown> => ({ data: null })),
    getOperation: vi.fn(async (_id: string): Promise<unknown> => null),
    openLink: vi.fn((_link: string): Promise<void> => Promise.resolve()),
    view: vi.fn(),
    toast: vi.fn(),
    gate: { hasPermission: (_p: string) => true, isClient: false, features: {}, governmentsEnabled: true } as Record<string, unknown>,
}));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getOperation: h.getOperation } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: h.view }) }));
vi.mock('../hooks/useOpenNotificationLink', () => ({
    useOpenNotificationLink: () => h.openLink, useOpenLinkSettled: () => h.openLink, LINK_FAILED_MESSAGE: 'failed', LINK_REFUSED_MESSAGE: 'refused',
}));
vi.mock('../components/views/personnel/record/useViewGate', () => ({ useViewGate: () => h.gate }));

import { useHistoryOpeners } from '../components/views/personnel/record/useHistoryOpeners';
import { HistoryEntry } from '../components/views/personnel/record/HistoryStream';
import { peekHandedRead, takeHandedRead } from '../components/views/operations/addressRead';
import { registerViewCode, HOVER_MS } from '../lib/screenPreload';

const OP = '00000000-0000-4000-8000-00000000002a';
const REQ = 'SR-AB12CD';
const DETAIL = { id: OP, name: 'Halo Sweep', status: 'Concluded' };

/** The member app's two record screens, each counting the starts of its code. */
const code = { operation: vi.fn(async () => undefined), request: vi.fn(async () => undefined) };
const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };

beforeEach(() => {
    h.rpc.mockReset();
    h.getOperation.mockReset();
    h.openLink.mockReset();
    h.view.mockReset();
    h.toast.mockReset();
    code.operation.mockClear();
    code.request.mockClear();
    h.gate = { hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: true };
    registerViewCode({
        'operation-detail': { preload: code.operation, isLoaded: () => false },
        'request-detail': { preload: code.request, isLoaded: () => false },
    }, {});
});
afterEach(() => {
    takeHandedRead(OP);
    cleanup();
    vi.useRealTimers();
});

describe('an operation opened from the history', () => {
    it('starts the screen\'s code with ONE read, the record\'s own, handed over so the record reads nothing more', async () => {
        h.rpc.mockResolvedValue({ data: DETAIL });
        const { result } = renderHook(() => useHistoryOpeners());
        act(() => { result.current.operation!(OP.toUpperCase()); });
        // The code starts at the press, beside the read, never after it.
        expect(code.operation).toHaveBeenCalledTimes(1);
        expect(h.view).not.toHaveBeenCalled();
        await settle();
        expect(h.rpc.mock.calls).toEqual([['operation:get_details', { operationId: OP }]]);
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(h.view).toHaveBeenCalledWith(DETAIL);
        // What the record takes as its first answer when it mounts: the same read, so it asks for nothing more.
        expect(peekHandedRead(OP)).toEqual({ detail: DETAIL, refused: null });
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('one the viewer may not read opens nothing and says so; one the server did not answer says that', async () => {
        h.rpc.mockResolvedValue({ data: null });
        const { result } = renderHook(() => useHistoryOpeners());
        act(() => { result.current.operation!(OP); });
        await settle();
        expect(h.view).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalledWith('refused', null, '', { variant: 'warning' });
        expect(peekHandedRead(OP)).toBeNull();

        h.toast.mockReset();
        h.rpc.mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
        h.getOperation.mockRejectedValue(new Error('down'));
        act(() => { result.current.operation!(OP); });
        await settle();
        await settle();
        expect(h.view).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalledWith('failed', null, '', { variant: 'warning' });
    });

    it('a record left before the read lands opens nothing over the next page, and keeps nothing for it', async () => {
        let land: (v: unknown) => void = () => undefined;
        h.rpc.mockReturnValue(new Promise((r) => { land = r; }));
        const { result, unmount } = renderHook(() => useHistoryOpeners());
        act(() => { result.current.operation!(OP); });
        unmount();
        await act(async () => { land({ data: DETAIL }); });
        await settle();
        expect(h.view).not.toHaveBeenCalled();
        expect(h.toast).not.toHaveBeenCalled();
        expect(peekHandedRead(OP)).toBeNull();
    });

    it('a later press is the one that opens', async () => {
        const OTHER = '00000000-0000-4000-8000-00000000002b';
        const lands: Array<(v: unknown) => void> = [];
        h.rpc.mockImplementation(() => new Promise((r) => { lands.push(r); }));
        const { result } = renderHook(() => useHistoryOpeners());
        act(() => { result.current.operation!(OP); });
        act(() => { result.current.operation!(OTHER); });
        await act(async () => { lands[1]({ data: { ...DETAIL, id: OTHER } }); });
        await act(async () => { lands[0]({ data: DETAIL }); });
        await settle();
        expect(h.view.mock.calls).toEqual([[{ ...DETAIL, id: OTHER }]]);
        takeHandedRead(OTHER);
    });
});

describe('a request opened from the history', () => {
    it('starts the request screen\'s code beside the resolver\'s read', () => {
        const { result } = renderHook(() => useHistoryOpeners());
        act(() => { result.current.request!(REQ.toLowerCase()); });
        expect(code.request).toHaveBeenCalledTimes(1);
        expect(h.openLink).toHaveBeenCalledWith(`?view=request-detail&request=${REQ}`);
    });
    it('answers when the resolver has landed or refused it, and an operation when its read has', async () => {
        let resolved: () => void = () => undefined;
        h.openLink.mockReturnValueOnce(new Promise<void>((r) => { resolved = r; }));
        const { result } = renderHook(() => useHistoryOpeners());
        let done = false;
        act(() => { void result.current.request!(REQ)?.then(() => { done = true; }); });
        await settle();
        expect(done).toBe(false);
        await act(async () => { resolved(); });
        expect(done).toBe(true);

        let land: (v: unknown) => void = () => undefined;
        h.rpc.mockReturnValue(new Promise((r) => { land = r; }));
        let opened = false;
        act(() => { void result.current.operation!(OP)?.then(() => { opened = true; }); });
        await settle();
        expect(opened).toBe(false);
        await act(async () => { land({ data: null }); });
        await settle();
        expect(opened).toBe(true);
        expect(h.toast).toHaveBeenCalledWith('refused', null, '', { variant: 'warning' });
    });
});

describe('the history row', () => {
    const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as never;

    it('starts its record\'s code when the pointer rests on it or focus reaches it, before the press', () => {
        vi.useFakeTimers();
        const open = { operation: vi.fn(), request: vi.fn() };
        render(
            <ul>
                <HistoryEntry row={{ key: 'op', kind: 'operations', id: OP, at: '2026-09-01T00:00:00Z', title: 'Halo Sweep', detail: null, status: 'Concluded' }} prefs={PREFS} openers={open} />
                <HistoryEntry row={{ key: 'req', kind: 'requests', id: REQ, at: '2026-09-02T00:00:00Z', title: 'Medical', detail: null, status: 'Completed' }} prefs={PREFS} openers={open} />
            </ul>,
        );
        const opRow = screen.getByRole('button', { name: /^Halo Sweep, / });
        fireEvent.pointerEnter(opRow);
        expect(code.operation).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(HOVER_MS); });
        expect(code.operation).toHaveBeenCalledTimes(1);
        expect(code.request).not.toHaveBeenCalled();
        fireEvent.focus(screen.getByRole('button', { name: /^Medical, / }));
        expect(code.request).toHaveBeenCalledTimes(1);
        // Nothing is read until the press.
        expect(open.operation).not.toHaveBeenCalled();
        expect(open.request).not.toHaveBeenCalled();
        fireEvent.click(opRow);
        expect(open.operation).toHaveBeenCalledWith(OP);
    });

    it('a pressed row is under way until its open settles: the spinner and aria-busy, and a second press sends nothing', async () => {
        let settleOpen: () => void = () => undefined;
        const open = { operation: vi.fn((_id: string) => new Promise<void>((r) => { settleOpen = r; })), request: vi.fn() };
        render(
            <ul>
                <HistoryEntry row={{ key: 'op', kind: 'operations', id: OP, at: '2026-09-01T00:00:00Z', title: 'Halo Sweep', detail: null, status: 'Concluded' }} prefs={PREFS} openers={open} />
            </ul>,
        );
        const row = screen.getByRole('button', { name: /^Halo Sweep, / });
        expect(row).not.toHaveAttribute('aria-busy');
        expect(row.querySelector('.fa-spin')).toBeNull();
        fireEvent.click(row);
        expect(row).toHaveAttribute('aria-busy', 'true');
        expect(row.querySelector('.fa-circle-notch.fa-spin')).not.toBeNull();
        fireEvent.click(row);
        expect(open.operation).toHaveBeenCalledTimes(1);
        // Refused (the record stays): the row is itself again and can be pressed again.
        await act(async () => { settleOpen(); });
        expect(row).not.toHaveAttribute('aria-busy');
        expect(row.querySelector('.fa-spin')).toBeNull();
        fireEvent.click(row);
        expect(open.operation).toHaveBeenCalledTimes(2);
    });

    it('a failed open clears the row too, and an opener with no answer to wait on shows nothing under way', async () => {
        let fail: (e: unknown) => void = () => undefined;
        const open = { operation: vi.fn((_id: string) => new Promise<void>((_r, j) => { fail = j; })), request: vi.fn(() => undefined) };
        render(
            <ul>
                <HistoryEntry row={{ key: 'op', kind: 'operations', id: OP, at: '2026-09-01T00:00:00Z', title: 'Halo Sweep', detail: null, status: 'Concluded' }} prefs={PREFS} openers={open} />
                <HistoryEntry row={{ key: 'req', kind: 'requests', id: REQ, at: '2026-09-02T00:00:00Z', title: 'Medical', detail: null, status: 'Completed' }} prefs={PREFS} openers={open} />
            </ul>,
        );
        const row = screen.getByRole('button', { name: /^Halo Sweep, / });
        fireEvent.click(row);
        expect(row).toHaveAttribute('aria-busy', 'true');
        await act(async () => { fail(new Error('down')); });
        expect(row).not.toHaveAttribute('aria-busy');
        const req = screen.getByRole('button', { name: /^Medical, / });
        fireEvent.click(req);
        expect(open.request).toHaveBeenCalledWith(REQ);
        expect(req).not.toHaveAttribute('aria-busy');
    });
});
