import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { abilitiesOf } from '../components/views/operations/shell/shellModel';
import { closed, lantern, thresher } from './fixtures/opShellFixtures';

// =============================================================================
// The tactical board at full width: who draws (the staff, a host deputy with a live RUN grant, never a member, never
// after close, never on a phone), the board's own bar with Full screen, and the phone's read-only sheet.
// =============================================================================

// The board stands in as its tools: drawn only when it may be drawn on (canManage), as TacticalBoard does.
vi.mock('../components/views/operations/board/TacticalBoard', () => ({
    default: ({ canManage }: { canManage: boolean }) => (
        <div data-testid="tactical-board" data-manage={canManage ? 'yes' : 'no'}>{canManage && <div role="toolbar" aria-label="Board tools" />}</div>
    ),
}));

const { default: BoardHost } = await import('../components/views/operations/board/BoardHost');
const { boardCanDraw, PHONE_QUERY } = await import('../components/views/operations/board/boardModel');

const MEMBER = { staff: false, deputy: false, onRoster: true };
const STAFF = { staff: true, deputy: false, onRoster: true };
const DEPUTY = { staff: false, deputy: true, onRoster: true };
const HOST = { id: 1, organizationId: 'org-1' };
const ALLY = { id: 40, organizationId: 'org-2' };

const realMatchMedia = window.matchMedia;
function phone(on: boolean) {
    window.matchMedia = ((q: string) => ({
        matches: on && q === PHONE_QUERY, media: q, onchange: null,
        addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
}
afterEach(() => { cleanup(); window.matchMedia = realMatchMedia; });

function host(op: HydratedOperation, me = HOST, place: 'command' | 'live' = 'command') {
    return render(<BoardHost operation={op} abilities={abilitiesOf(op, me)} place={place} />);
}

describe('who draws on the board', () => {
    it('the staff in every status before the close; a deputy whose grant is live; never a member, an ally deputy or after close', () => {
        const can = (op: HydratedOperation, me = HOST) => boardCanDraw(abilitiesOf(op, me));
        expect(can(lantern({ status: OperationStatus.Planning, viewer: STAFF }))).toBe(true);
        expect(can(lantern({ viewer: STAFF }))).toBe(true);
        expect(can(thresher({ viewer: STAFF }))).toBe(true);
        // The server sends `deputy` only while the RUN grant is live (Scheduled, Active).
        expect(can(lantern({ viewer: DEPUTY }))).toBe(true);
        expect(can(thresher({ viewer: DEPUTY }))).toBe(true);
        expect(can(lantern({ status: OperationStatus.Planning, viewer: MEMBER }))).toBe(false);
        expect(can(thresher({ viewer: MEMBER }))).toBe(false);
        expect(can(thresher({ viewer: DEPUTY }), ALLY)).toBe(false);
        expect(can(closed({ viewer: STAFF }))).toBe(false);
        expect(can(closed({ viewer: DEPUTY }))).toBe(false);
    });

    it('a deputy gets the tools; a member reads the board, said once in its bar, with no tools', async () => {
        host(thresher({ viewer: DEPUTY }), { id: 10, organizationId: 'org-1' }, 'live');
        expect(await screen.findByRole('toolbar', { name: 'Board tools' })).toBeInTheDocument();
        expect(screen.queryByTestId('board-read-only')).toBeNull();
        cleanup();
        host(thresher({ viewer: MEMBER }), { id: 2, organizationId: 'org-1' }, 'live');
        expect(await screen.findByTestId('tactical-board')).toHaveAttribute('data-manage', 'no');
        expect(screen.queryByRole('toolbar', { name: 'Board tools' })).toBeNull();
        expect(screen.getByTestId('board-read-only')).toHaveTextContent('Read only');
    });
});

describe('full width, tall, its own bar', () => {
    it('open from the start (no "Open the board"), sized for its place', async () => {
        host(lantern({ viewer: STAFF }));
        const inline = screen.getByTestId('board-inline');
        expect(inline.className).toContain('h-[70vh]');
        expect(await within(inline).findByTestId('tactical-board')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Open the board' })).toBeNull();
        cleanup();
        host(thresher({ viewer: STAFF }), HOST, 'live');
        expect(screen.getByTestId('board-inline').className).toContain('100dvh');
        expect(screen.getByTestId('board-host-live')).toHaveAttribute('data-op-home', 'board');
    });

    it('Full screen raises it over the page (a fixed sheet where the browser has no full screen); Close and Escape bring it back', async () => {
        host(thresher({ viewer: STAFF }));
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        const sheet = await screen.findByRole('dialog', { name: /Tactical board/ });
        expect(sheet.parentElement).toBe(document.body);
        // Its title in the accent, as the inline board's (the Operations sweep: it was ink).
        expect(within(sheet).getByRole('heading', { name: /Tactical board/ })).toHaveClass('text-accent');
        expect(await within(sheet).findByTestId('tactical-board')).toHaveAttribute('data-manage', 'yes');
        // One board at a time: the inline one is not mounted under the sheet.
        expect(screen.queryByTestId('board-inline')).toBeNull();
        fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(await within(screen.getByTestId('board-inline')).findByTestId('tactical-board')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('where the browser has full screen it asks for it, and leaving it closes the sheet', async () => {
        const request = vi.fn(async function (this: HTMLElement) {
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => this });
        });
        (HTMLElement.prototype as unknown as { requestFullscreen: unknown }).requestFullscreen = request;
        try {
            host(thresher({ viewer: STAFF }));
            fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
            await screen.findByRole('dialog');
            expect(request).toHaveBeenCalledTimes(1);
            await act(async () => {
                Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
                document.dispatchEvent(new Event('fullscreenchange'));
            });
            expect(screen.queryByRole('dialog')).toBeNull();
        } finally {
            delete (HTMLElement.prototype as unknown as { requestFullscreen?: unknown }).requestFullscreen;
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
        }
    });
});

describe("below the dock's 768", () => {
    it("Full screen opens the fixed sheet and never asks the browser, so the dock's sheet stays in sight", async () => {
        window.matchMedia = ((q: string) => ({
            matches: q === '(max-width: 767px)', media: q, onchange: null,
            addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        const request = vi.fn(async () => {});
        (HTMLElement.prototype as unknown as { requestFullscreen: unknown }).requestFullscreen = request;
        try {
            host(thresher({ viewer: STAFF }));
            fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
            await screen.findByRole('dialog');
            await act(async () => { await Promise.resolve(); });
            expect(request).not.toHaveBeenCalled();
        } finally {
            delete (HTMLElement.prototype as unknown as { requestFullscreen?: unknown }).requestFullscreen;
        }
    });
});

describe('a refresh while the board is full screen (review)', () => {
    it('a new read of the operation (a mark drawn, a delta) keeps the sheet and the browser full screen, and focus stays put', async () => {
        const request = vi.fn(async function (this: HTMLElement) {
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => this });
        });
        const exit = vi.fn(async () => {
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
            document.dispatchEvent(new Event('fullscreenchange'));
        });
        (HTMLElement.prototype as unknown as { requestFullscreen: unknown }).requestFullscreen = request;
        (document as unknown as { exitFullscreen: unknown }).exitFullscreen = exit;
        try {
            const op = thresher({ viewer: STAFF });
            const { rerender } = render(<BoardHost operation={op} abilities={abilitiesOf(op, HOST)} place="command" />);
            fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
            const sheet = await screen.findByRole('dialog');
            await act(async () => { await Promise.resolve(); });
            const board = await within(sheet).findByTestId('tactical-board');
            board.tabIndex = 0;
            board.focus();
            const next = { ...op, boardElements: [{ id: 9 }] } as unknown as HydratedOperation;
            await act(async () => { rerender(<BoardHost operation={next} abilities={abilitiesOf(next, HOST)} place="command" />); });
            expect(screen.getByRole('dialog')).toBeInTheDocument();
            expect(exit).not.toHaveBeenCalled();
            expect(request).toHaveBeenCalledTimes(1);
            expect(document.activeElement).toBe(within(screen.getByRole('dialog')).getByTestId('tactical-board'));
        } finally {
            delete (HTMLElement.prototype as unknown as { requestFullscreen?: unknown }).requestFullscreen;
            delete (document as unknown as { exitFullscreen?: unknown }).exitFullscreen;
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
        }
    });

    it('Tab stays inside the sheet', async () => {
        host(thresher({ viewer: STAFF }));
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        const sheet = await screen.findByRole('dialog');
        const board = await within(sheet).findByTestId('tactical-board');
        board.tabIndex = 0;
        const close = within(sheet).getByRole('button', { name: 'Close' });
        // The last stop wraps to the first, and Shift+Tab on the first to the last: nothing behind the sheet takes focus.
        board.focus();
        fireEvent.keyDown(board, { key: 'Tab' });
        expect(document.activeElement).toBe(close);
        fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(board);
    });
});

describe('on a phone (under 40rem)', () => {
    it('the board is a sheet: a count and Open the board; read only, no tools even for the staff', async () => {
        phone(true);
        host(thresher({ viewer: STAFF, boardElements: [{ id: 1 }, { id: 2 }] } as Partial<HydratedOperation>), HOST, 'live');
        expect(screen.queryByTestId('board-inline')).toBeNull();
        expect(screen.getByTestId('board-host-live')).toHaveTextContent('2 marks');
        expect(screen.getByTestId('board-read-only')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Open the board' }));
        const sheet = await screen.findByRole('dialog');
        expect(await within(sheet).findByTestId('tactical-board')).toHaveAttribute('data-manage', 'no');
        expect(within(sheet).queryByRole('toolbar', { name: 'Board tools' })).toBeNull();
    });
});

describe('Marks that could not be read are said, never an empty board to draw on', () => {
    it('the staff see "Couldn\'t load the board." with Try again; no board, no tools, no Full screen, no count on a phone', async () => {
        host(thresher({ viewer: STAFF, boardElementsUnavailable: true, boardElements: [] }));
        expect(screen.getByTestId('board-unread')).toHaveTextContent("Couldn't read the board.");
        expect(screen.queryByTestId('tactical-board')).toBeNull();
        expect(screen.queryByTestId('board-inline')).toBeNull();
        expect(screen.queryByRole('toolbar', { name: 'Board tools' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Full screen' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        cleanup();
        phone(true);
        host(thresher({ viewer: MEMBER, boardElementsUnavailable: true, boardElements: [] }), { id: 2, organizationId: 'org-1' });
        expect(screen.getByTestId('board-unread')).toHaveTextContent("Couldn't read the board.");
        expect(screen.queryByText(/\d+ marks?/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Open the board' })).toBeNull();
    });

    it('…and a board that was read draws as before (the flag is the only switch)', async () => {
        host(thresher({ viewer: STAFF, boardElements: [] }));
        expect(screen.queryByTestId('board-unread')).toBeNull();
        expect(await within(screen.getByTestId('board-inline')).findByTestId('tactical-board')).toBeInTheDocument();
    });
});

describe('A failed re-read while the board is full screen', () => {
    it('closes the sheet, and the next good read does not reopen it unasked', async () => {
        const op = thresher({ viewer: STAFF });
        const { rerender } = render(<BoardHost operation={op} abilities={abilitiesOf(op, HOST)} place="command" />);
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        const unread = { ...op, boardElementsUnavailable: true, boardElements: [] } as HydratedOperation;
        rerender(<BoardHost operation={unread} abilities={abilitiesOf(unread, HOST)} place="command" />);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByTestId('board-unread')).toHaveTextContent("Couldn't read the board.");
        rerender(<BoardHost operation={op} abilities={abilitiesOf(op, HOST)} place="command" />);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(await within(screen.getByTestId('board-inline')).findByTestId('tactical-board')).toBeInTheDocument();
    });
});
