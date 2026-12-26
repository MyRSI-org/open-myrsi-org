import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// The doors to the report sheet. Alt+B is bound on window in the capture phase with its default prevented, so it fires
// inside a modal whose own handlers stop the key; never with Ctrl (AltGr types its character); never while push-to-talk is
// held (HIDPTTContext). On a phone the header help icon's long-press is the door: a tap opens Help, a held press opens the
// sheet and its click never also opens Help. Through the real provider, Alt+B opens the sheet with the screen the member is
// on named in its envelope.
// =============================================================================

const h = vi.hoisted(() => ({
    ptt: false,
    currentUser: { id: 7, name: 'Mira', roleId: 3, isDuty: true, clearanceLevel: { id: 2, level: 2, name: 'L2' }, permissions: [] } as Record<string, unknown> | null,
    activeView: 'dispatch',
    rpc: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../contexts/HIDPTTContext', () => ({ useHIDPTT: () => ({ isPTTActive: h.ptt }) }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ roles: [{ id: 3, name: 'Responder' }], orgMeta: { clientRoleId: 9 } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ activeView: h.activeView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], shifts: [], myElement: null }) }));
// The picture is its own suite (captureRules, reviewMandatory); here the sheet draws none.
vi.mock('../components/help/report/useReportFrame', () => ({ useReportFrame: () => null }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc } }));

const { useReportShortcut } = await import('../hooks/useReportShortcut');
const Modal = (await import('../components/shared/ui/surface/Modal')).default;
const HeaderHelpButton = (await import('../components/help/report/HeaderHelpButton')).default;
const { LONG_PRESS_MS } = await import('../components/help/report/HeaderHelpButton');
const { ReportSheetContext } = await import('../components/help/report/reportSheetContext');
const { ReportSheetProvider } = await import('../components/help/report/ReportSheetHost');
const { clearCapture } = await import('../lib/capture/envelope');
const MyReports = (await import('../components/views/account/MyReports')).default;

function InModal({ onOpen }: { onOpen: () => void }) {
    useReportShortcut(onOpen, true);
    const stopKeys = (el: HTMLInputElement | null) => {
        // The modal's field stops every key it sees, the way a widget with its own shortcuts does.
        el?.addEventListener('keydown', (e) => e.stopPropagation());
    };
    return (
        <Modal open onClose={() => {}} title="Assign a team">
            <input ref={stopKeys} aria-label="Callsign" />
        </Modal>
    );
}

const altB = (el: Element, extra: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(el, { code: 'KeyB', key: 'b', altKey: true, ...extra });

beforeEach(() => {
    h.ptt = false;
    h.activeView = 'dispatch';
    h.rpc.mockReset();
    h.addToast.mockReset();
    h.confirm.mockClear();
    clearCapture();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('Alt+B', () => {
    it('fires inside a modal whose field stops the key, and takes the key from the browser', () => {
        const onOpen = vi.fn();
        render(<InModal onOpen={onOpen} />);
        const field = screen.getByRole('textbox', { name: 'Callsign' });
        const notPrevented = altB(field);
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(notPrevented).toBe(false);
    });

    it('never while push-to-talk is held: the key is left alone', () => {
        h.ptt = true;
        const onOpen = vi.fn();
        render(<InModal onOpen={onOpen} />);
        const notPrevented = altB(screen.getByRole('textbox', { name: 'Callsign' }));
        expect(onOpen).not.toHaveBeenCalled();
        expect(notPrevented).toBe(true);
    });

    it('never with Ctrl, so AltGr (Ctrl+Alt) still types its character', () => {
        const onOpen = vi.fn();
        render(<InModal onOpen={onOpen} />);
        const notPrevented = altB(screen.getByRole('textbox', { name: 'Callsign' }), { ctrlKey: true });
        expect(onOpen).not.toHaveBeenCalled();
        expect(notPrevented).toBe(true);
    });

    it('a plain B, or Alt with another key, opens nothing', () => {
        const onOpen = vi.fn();
        render(<InModal onOpen={onOpen} />);
        const field = screen.getByRole('textbox', { name: 'Callsign' });
        fireEvent.keyDown(field, { code: 'KeyB', key: 'b' });
        fireEvent.keyDown(field, { code: 'KeyN', key: 'n', altKey: true });
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('through the provider it opens the report sheet with the screen the member is on, and the click before it in the envelope', () => {
        h.activeView = 'requests';
        render(
            <ReportSheetProvider>
                <button type="button">Refuse request</button>
            </ReportSheetProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Refuse request' }));
        altB(document.body);
        const sheet = screen.getByRole('dialog', { name: 'Report a problem' });
        const envelope = within(sheet).getByRole('region', { name: 'Attached automatically' });
        expect(within(envelope).getByRole('button', { name: /^Screen/ })).toHaveTextContent('Service requests');
        expect(within(envelope).getByRole('button', { name: /^Last 3/ })).toHaveTextContent('Refuse request');
        expect(within(envelope).getByRole('button', { name: /^Role/ })).toHaveTextContent('Responder · L2 · on duty');
    });

    it('signed out, the provider leaves the key alone', () => {
        h.currentUser = null;
        render(<ReportSheetProvider><p>Sign in</p></ReportSheetProvider>);
        const notPrevented = altB(document.body);
        expect(notPrevented).toBe(true);
        expect(screen.queryByRole('dialog')).toBeNull();
        h.currentUser = { id: 7, name: 'Mira', roleId: 3, isDuty: true, clearanceLevel: { id: 2, level: 2, name: 'L2' }, permissions: [] };
    });
});

describe("the header help icon's long-press, the second door", () => {
    const mount = () => {
        const openReport = vi.fn();
        const onHelp = vi.fn();
        render(
            <ReportSheetContext value={{ openReport, filed: 0 }}>
                <HeaderHelpButton onHelp={onHelp} />
            </ReportSheetContext>,
        );
        return { openReport, onHelp, button: screen.getByRole('button', { name: 'Help' }) };
    };

    it('a held press opens the report sheet, and the click that ends it does not also open Help', () => {
        vi.useFakeTimers();
        const { openReport, onHelp, button } = mount();
        fireEvent.pointerDown(button, { pointerType: 'touch', clientX: 10, clientY: 10 });
        act(() => { vi.advanceTimersByTime(LONG_PRESS_MS); });
        fireEvent.pointerUp(button, { pointerType: 'touch' });
        fireEvent.click(button, { detail: 1 });
        expect(openReport).toHaveBeenCalledWith('bug');
        expect(onHelp).not.toHaveBeenCalled();
    });

    it('a tap opens Help and never the sheet; a press that moves off is no long-press', () => {
        vi.useFakeTimers();
        const { openReport, onHelp, button } = mount();
        fireEvent.pointerDown(button, { pointerType: 'touch', clientX: 10, clientY: 10 });
        act(() => { vi.advanceTimersByTime(LONG_PRESS_MS - 200); });
        fireEvent.pointerUp(button, { pointerType: 'touch' });
        fireEvent.click(button, { detail: 1 });
        expect(onHelp).toHaveBeenCalledTimes(1);
        fireEvent.pointerDown(button, { pointerType: 'touch', clientX: 10, clientY: 10 });
        fireEvent.pointerMove(button, { pointerType: 'touch', clientX: 40, clientY: 10 });
        act(() => { vi.advanceTimersByTime(LONG_PRESS_MS * 2); });
        expect(openReport).not.toHaveBeenCalled();
    });
});

describe('the sheet once it is open, through the real provider', () => {
    const typeIn = (sheet: HTMLElement, words: string) =>
        fireEvent.change(within(sheet).getByRole('textbox', { name: /What went wrong\?/ }), { target: { value: words } });

    it('with words typed, closing asks the kit question (the app confirm, top layer over the sheet), never the browser box', async () => {
        const browser = vi.spyOn(window, 'confirm');
        h.confirm.mockResolvedValueOnce(false);
        try {
            render(<ReportSheetProvider><p>Dispatch</p></ReportSheetProvider>);
            altB(document.body);
            const sheet = screen.getByRole('dialog', { name: 'Report a problem' });
            typeIn(sheet, 'The board froze');
            fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
            await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard your changes?', confirmText: 'Discard' })));
            expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeInTheDocument();
            expect(within(sheet).getByRole('textbox', { name: /What went wrong\?/ })).toHaveValue('The board froze');
            fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
            expect(h.confirm).toHaveBeenCalledTimes(2);
            expect(browser).not.toHaveBeenCalled();
        } finally {
            browser.mockRestore();
        }
    });

    it('Cancel keeps the words through a second Esc the browser will not let be prevented; Discard still discards', async () => {
        // Chrome's close-watcher rule, as the platform runs it: the first Esc after typing can be prevented; the next, with no
        // user activation between, fires a cancel that cannot be, and the browser then closes the dialog if it is still open.
        const esc = async (dialog: HTMLDialogElement, cancelable: boolean) => {
            await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable })); });
            if (!cancelable) act(() => { if (dialog.open) dialog.close(); });
        };
        h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
        render(<ReportSheetProvider><p>Dispatch</p></ReportSheetProvider>);
        altB(document.body);
        const dialog = screen.getByRole('dialog', { name: 'Report a problem' }) as HTMLDialogElement;
        typeIn(dialog, 'The board froze');
        await esc(dialog, true);
        await esc(dialog, false);
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBe(dialog);
        expect(dialog.open).toBe(true);
        expect(within(dialog).getByRole('textbox', { name: /What went wrong\?/ })).toHaveValue('The board froze');
        await esc(dialog, false);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(h.confirm).toHaveBeenCalledTimes(3);
    });

    it("the sheet's own controls and its door never land in a report's clicks", () => {
        render(
            <ReportSheetProvider>
                <button type="button">Refuse request</button>
                <MyReports isClient={false} load={async () => ({ rows: [], next: null })} />
            </ReportSheetProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Refuse request' }));
        fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
        let sheet = screen.getByRole('dialog', { name: 'Report a problem' });
        let envelope = within(sheet).getByRole('region', { name: 'Attached automatically' });
        expect(within(envelope).getByRole('button', { name: /^Last 3/ })).toHaveTextContent('Refuse request');
        expect(within(envelope).getByRole('button', { name: /^Last 3/ })).not.toHaveTextContent('Report a problem');
        fireEvent.click(within(envelope).getByRole('button', { name: /^Role/ }));
        fireEvent.click(within(envelope).getByRole('button', { name: /^Screen/ }));
        fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        altB(document.body);
        sheet = screen.getByRole('dialog', { name: 'Report a problem' });
        envelope = within(sheet).getByRole('region', { name: 'Attached automatically' });
        const clicks = within(envelope).getByRole('button', { name: /^Last 3/ });
        expect(clicks).toHaveTextContent('Refuse request');
        expect(clicks).not.toHaveTextContent(/Responder|Cancel|Report a problem/);
    });

    it('a report sent from My reports appears in it: the list reads again', async () => {
        h.rpc.mockResolvedValue({ success: true, data: { reportId: 'r-9', witnessed: false } });
        const filed = {
            id: 'r-9', kind: 'bug' as const, words: 'The board froze', screen: 'dispatch', build: '16.0.0', state: 'with_org',
            stateWords: null, blocking: false, creditOk: false, merged: false, untouched: true, valveOpen: false,
            lastMovedAt: '2026-11-08T12:00:00.000Z', createdAt: '2026-11-08T12:00:00.000Z', closedAt: null, closedBy: null, fixedIn: null, alreadyIn: false, namedOn: null, canAnswer: false, answered: false,
        };
        const load = vi.fn()
            .mockResolvedValueOnce({ rows: [], next: null })
            .mockResolvedValue({ rows: [filed], next: null });
        render(<ReportSheetProvider><MyReports isClient={false} load={load} /></ReportSheetProvider>);
        expect(await screen.findByText("You haven't reported anything yet.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
        const sheet = screen.getByRole('dialog', { name: 'Report a problem' });
        typeIn(sheet, 'The board froze');
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send it' }));
        const list = await screen.findByRole('list', { name: "Things I've reported" });
        expect(within(list).getByText('The board froze')).toBeInTheDocument();
        expect(load).toHaveBeenCalledTimes(2);
        expect(screen.queryByText("You haven't reported anything yet.")).toBeNull();
        expect(h.addToast).toHaveBeenCalledWith("Sent to your org's admins", null, '', { variant: 'success' });
    });
});
