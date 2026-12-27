import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render, fireEvent, act, screen, cleanup } from '@testing-library/react';
import React, { useRef, useState } from 'react';
import Modal, { ModalProps } from '../components/shared/ui/surface/Modal';
import SectionSheet from '../components/shared/ui/surface/SectionSheet';

// jsdom ships HTMLDialogElement without showModal()/close(). This stub is the platform
// contract at its smallest — showModal flips `open` and dispatches nothing; close flips it
// back and fires `close`, the event the component listens to. Esc never maps to `cancel` in
// jsdom, so tests dispatch `cancel` themselves. Focus trapping, the inert background and
// ::backdrop are the browser's; what is asserted here is the attributes and the focus moves
// the component makes. Installed here (and restored) so the file does not depend on the
// equivalent stub in tests/setup.ts.
const proto = HTMLDialogElement.prototype;
let previousShowModal: typeof proto.showModal;
let previousClose: typeof proto.close;
beforeAll(() => {
    previousShowModal = proto.showModal;
    previousClose = proto.close;
    proto.showModal = function (this: HTMLDialogElement) { this.open = true; };
    proto.close = function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); };
});
afterAll(() => {
    proto.showModal = previousShowModal;
    proto.close = previousClose;
});

const cancelEvent = () => new Event('cancel', { cancelable: true });

const dialogOf = (container: HTMLElement): HTMLDialogElement => {
    const dialog = container.querySelector('dialog');
    if (!dialog) throw new Error('no <dialog> rendered');
    return dialog;
};

type HostProps = Partial<Omit<ModalProps, 'open' | 'onClose' | 'children'>> & {
    startOpen?: boolean;
    onClosed?: () => void;
    body?: React.ReactNode;
};

/** A caller: owns `open`, flips it on onClose, and has an opener button focus can return to. */
function Host({ startOpen = false, onClosed, body, ...props }: HostProps) {
    const [open, setOpen] = useState(startOpen);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>Open</button>
            <Modal
                open={open}
                onClose={() => { onClosed?.(); setOpen(false); }}
                title="Rename unit"
                {...props}
            >
                {body ?? <input aria-label="Name" defaultValue="Alpha" />}
            </Modal>
        </>
    );
}

describe('Modal — open and close follow the prop', () => {
    it('is closed until open is true, then showModal() has run', () => {
        const { container } = render(<Host />);
        const dialog = dialogOf(container);
        expect(dialog.open).toBe(false);
        fireEvent.click(screen.getByText('Open'));
        expect(dialog.open).toBe(true);
    });

    it('opens on mount when open starts true', () => {
        const { container } = render(<Host startOpen />);
        expect(dialogOf(container).open).toBe(true);
    });

    it('closes when the prop flips back, without reporting its own close as a second onClose', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} />);
        const dialog = dialogOf(container);
        fireEvent(dialog, cancelEvent());
        expect(onClosed).toHaveBeenCalledTimes(1);
        // The caller flipped open → the component called dialog.close() → the stub fired
        // `close`. That close is ours and must not be reported again.
        expect(dialog.open).toBe(false);
        expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('reports a browser-forced close (close without cancel) exactly once', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} />);
        const dialog = dialogOf(container);
        dialog.open = false;
        fireEvent(dialog, new Event('close'));
        expect(onClosed).toHaveBeenCalledTimes(1);
    });
});

describe('Modal — Esc, backdrop, the X', () => {
    it('Esc (the cancel event) calls onClose and prevents the platform default', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} />);
        const dialog = dialogOf(container);
        const notPrevented = fireEvent(dialog, cancelEvent());
        expect(notPrevented).toBe(false);
        expect(onClosed).toHaveBeenCalledTimes(1);
        expect(dialog.open).toBe(false);
    });

    it('a click whose target is the dialog element (the backdrop) closes', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} />);
        fireEvent.click(dialogOf(container));
        expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('a click inside the panel does not close', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} />);
        fireEvent.click(screen.getByLabelText('Name'));
        fireEvent.click(screen.getByRole('heading', { name: 'Rename unit' }));
        expect(onClosed).not.toHaveBeenCalled();
        expect(dialogOf(container).open).toBe(true);
    });

    it('a press that starts inside the panel and ends on the backdrop does not close', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} />);
        const dialog = dialogOf(container);
        fireEvent.pointerDown(screen.getByLabelText('Name'));
        fireEvent.click(dialog);
        expect(onClosed).not.toHaveBeenCalled();
        // The next clean click on the backdrop still closes.
        fireEvent.click(dialog);
        expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('persistent: the backdrop does nothing, Esc still closes', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen persistent onClosed={onClosed} />);
        const dialog = dialogOf(container);
        fireEvent.click(dialog);
        expect(onClosed).not.toHaveBeenCalled();
        expect(dialog.open).toBe(true);
        fireEvent(dialog, cancelEvent());
        expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('the X is labelled "Close" and closes', () => {
        const onClosed = vi.fn();
        render(<Host startOpen onClosed={onClosed} />);
        const x = screen.getByRole('button', { name: 'Close' });
        expect(x).toHaveAttribute('type', 'button');
        fireEvent.click(x);
        expect(onClosed).toHaveBeenCalledTimes(1);
    });
});

describe('Modal — dirty asks through confirmDiscard', () => {
    it('a false answer keeps it open; a true answer closes', async () => {
        const onClosed = vi.fn();
        const confirmDiscard = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
        const { container } = render(<Host startOpen dirty confirmDiscard={confirmDiscard} onClosed={onClosed} />);
        const dialog = dialogOf(container);

        await act(async () => { fireEvent(dialog, cancelEvent()); });
        expect(confirmDiscard).toHaveBeenCalledTimes(1);
        expect(onClosed).not.toHaveBeenCalled();
        expect(dialog.open).toBe(true);

        confirmDiscard.mockResolvedValue(true);
        await act(async () => { fireEvent.click(dialog); });
        expect(confirmDiscard).toHaveBeenCalledTimes(2);
        expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('a synchronous answer works too, and the X asks as well', () => {
        const onClosed = vi.fn();
        const confirmDiscard = vi.fn(() => false);
        render(<Host startOpen dirty confirmDiscard={confirmDiscard} onClosed={onClosed} />);
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(confirmDiscard).toHaveBeenCalledTimes(1);
        // The answer is awaited, so the sync path resolves in a microtask; either way the
        // question was asked and nothing closed before it was answered.
        expect(onClosed).not.toHaveBeenCalled();
    });

    it('requests once: a second Esc while the question is pending is ignored', async () => {
        let answer: ((v: boolean) => void) | null = null;
        const confirmDiscard = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen dirty confirmDiscard={confirmDiscard} onClosed={onClosed} />);
        const dialog = dialogOf(container);
        fireEvent(dialog, cancelEvent());
        fireEvent(dialog, cancelEvent());
        fireEvent.click(dialog);
        expect(confirmDiscard).toHaveBeenCalledTimes(1);
        await act(async () => { answer?.(true); });
        expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('persistent + dirty: Esc still routes through the question', async () => {
        const confirmDiscard = vi.fn(() => false);
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen dirty persistent confirmDiscard={confirmDiscard} onClosed={onClosed} />);
        await act(async () => { fireEvent(dialogOf(container), cancelEvent()); });
        expect(confirmDiscard).toHaveBeenCalledTimes(1);
        expect(onClosed).not.toHaveBeenCalled();
    });

    it('not dirty: confirmDiscard is never consulted', () => {
        const confirmDiscard = vi.fn(() => false);
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen confirmDiscard={confirmDiscard} onClosed={onClosed} />);
        fireEvent(dialogOf(container), cancelEvent());
        expect(confirmDiscard).not.toHaveBeenCalled();
        expect(onClosed).toHaveBeenCalledTimes(1);
    });
});

describe('Modal — a keep answer holds when the browser closes the dialog anyway', () => {
    // Chrome's close-watcher rule: an Esc with no user activation since the last prevented one fires a cancel that cannot be
    // prevented, and the browser then closes the dialog itself (if it is still open) whatever the handler did.
    const unpreventableEsc = () => new Event('cancel', { cancelable: false });
    const browserCloses = (dialog: HTMLDialogElement) => act(() => { if (dialog.open) dialog.close(); });

    /** A caller with words in its own state, dirty once anything is typed, the way the report sheet is. */
    function DraftHost({ confirmDiscard, onClosed }: { confirmDiscard: () => Promise<boolean> | boolean; onClosed: () => void }) {
        const [open, setOpen] = useState(true);
        const [words, setWords] = useState('');
        return (
            <>
                <button type="button" onClick={() => setOpen(true)}>Open</button>
                <button type="button" onClick={() => setOpen(false)}>Shut</button>
                <Modal open={open} onClose={() => { onClosed(); setOpen(false); }} title="Report a problem" dirty={words !== ''} confirmDiscard={confirmDiscard}>
                    <input aria-label="Before" />
                    <textarea aria-label="Words" value={words} onChange={(e) => setWords(e.target.value)} />
                </Modal>
            </>
        );
    }
    const mount = (confirmDiscard: () => Promise<boolean> | boolean) => {
        const onClosed = vi.fn();
        const { container } = render(<DraftHost confirmDiscard={confirmDiscard} onClosed={onClosed} />);
        const dialog = dialogOf(container);
        const words = screen.getByRole('textbox', { name: 'Words' });
        words.focus();
        fireEvent.change(words, { target: { value: 'The board froze' } });
        return { dialog, words, onClosed };
    };

    it('Cancel, then the close: the dialog is open again, the words as typed, focus back in them, nothing reported closed', async () => {
        const confirmDiscard = vi.fn(() => false);
        const { dialog, words, onClosed } = mount(confirmDiscard);
        await act(async () => { fireEvent(dialog, cancelEvent()); });
        await act(async () => { fireEvent(dialog, unpreventableEsc()); });
        browserCloses(dialog);
        expect(confirmDiscard).toHaveBeenCalledTimes(2);
        expect(onClosed).not.toHaveBeenCalled();
        expect(dialog.open).toBe(true);
        expect(words).toHaveValue('The board froze');
        expect(document.activeElement).toBe(words);
        // And again: every unpreventable Esc asks once, and every keep holds.
        await act(async () => { fireEvent(dialog, unpreventableEsc()); });
        browserCloses(dialog);
        expect(confirmDiscard).toHaveBeenCalledTimes(3);
        expect(dialog.open).toBe(true);
        expect(onClosed).not.toHaveBeenCalled();
    });

    it('a close that lands while the question is still open waits for the answer: keep opens it again', async () => {
        let answer: ((v: boolean) => void) | null = null;
        const confirmDiscard = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
        const { dialog, words, onClosed } = mount(confirmDiscard);
        fireEvent(dialog, cancelEvent());
        fireEvent(dialog, unpreventableEsc());
        browserCloses(dialog);
        expect(confirmDiscard).toHaveBeenCalledTimes(1);
        expect(onClosed).not.toHaveBeenCalled();
        await act(async () => { answer?.(false); });
        expect(dialog.open).toBe(true);
        expect(words).toHaveValue('The board froze');
        expect(onClosed).not.toHaveBeenCalled();
    });

    it('Discard still discards: once, whichever way the close lands', async () => {
        const sync = mount(() => true);
        await act(async () => { fireEvent(sync.dialog, unpreventableEsc()); });
        browserCloses(sync.dialog);
        expect(sync.onClosed).toHaveBeenCalledTimes(1);
        expect(sync.dialog.open).toBe(false);
        cleanup();

        let answer: ((v: boolean) => void) | null = null;
        const pending = mount(() => new Promise<boolean>((resolve) => { answer = resolve; }));
        fireEvent(pending.dialog, unpreventableEsc());
        browserCloses(pending.dialog);
        expect(pending.onClosed).not.toHaveBeenCalled();
        await act(async () => { answer?.(true); });
        expect(pending.onClosed).toHaveBeenCalledTimes(1);
        expect(pending.dialog.open).toBe(false);
    });

    it('a keep that lands after the caller closed it for its own reasons opens nothing, and leaves nothing behind', async () => {
        let answer: ((v: boolean) => void) | null = null;
        const { dialog, onClosed } = mount(() => new Promise<boolean>((resolve) => { answer = resolve; }));
        fireEvent(dialog, unpreventableEsc());
        browserCloses(dialog);
        fireEvent.click(screen.getByRole('button', { name: 'Shut' }));
        await act(async () => { answer?.(false); });
        expect(dialog.open).toBe(false);
        // Opened again, a close the browser makes with no question asked is reported, never taken for a stale keep.
        fireEvent.click(screen.getByRole('button', { name: 'Open' }));
        expect(dialog.open).toBe(true);
        fireEvent.change(screen.getByRole('textbox', { name: 'Words' }), { target: { value: '' } });
        browserCloses(dialog);
        expect(onClosed).toHaveBeenCalledTimes(1);
    });
});

describe('Modal — the footer', () => {
    // The soft dialog pass: the panel clips, so a footer row wider than a phone's sheet would run off its start edge, where
    // Cancel usually is. It wraps instead, its primary still last.
    it('wraps, right-aligned, with the primary last', () => {
        render(<Host startOpen onSubmit={() => {}} footer={<><button type="button">Cancel</button><button type="button">Save a draft</button><button type="submit">Send</button></>} />);
        const send = screen.getByRole('button', { name: 'Send' });
        const bar = send.parentElement as HTMLElement;
        expect(bar).toHaveClass('flex', 'flex-wrap', 'justify-end');
        expect(bar.lastElementChild).toBe(send);
    });
});

describe('Modal — focus', () => {
    const footer = (
        <>
            <button type="button">Cancel</button>
            <button type="submit">Rename</button>
        </>
    );

    it('lands on the first body control, not the footer primary', () => {
        render(<Host startOpen footer={footer} onSubmit={() => {}} />);
        expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    });

    it('honours initialFocusRef', () => {
        function WithRef() {
            const secondRef = useRef<HTMLInputElement>(null);
            return (
                <Host
                    startOpen
                    initialFocusRef={secondRef}
                    body={(
                        <>
                            <input aria-label="First" />
                            <input aria-label="Second" ref={secondRef} />
                        </>
                    )}
                />
            );
        }
        render(<WithRef />);
        expect(document.activeElement).toBe(screen.getByLabelText('Second'));
    });

    it('with no body control, focus lands on the panel wrapper — never the X, never the primary', () => {
        const { container } = render(<Host startOpen footer={footer} onSubmit={() => {}} body={<p>Sure?</p>} />);
        const active = document.activeElement;
        expect(active).not.toBe(screen.getByRole('button', { name: 'Rename' }));
        expect(active).not.toBe(screen.getByRole('button', { name: 'Close' }));
        expect(dialogOf(container).contains(active)).toBe(true);
    });

    it('returns to the opener on close', () => {
        const { container } = render(<Host />);
        const opener = screen.getByText('Open');
        opener.focus();
        fireEvent.click(opener);
        expect(document.activeElement).toBe(screen.getByLabelText('Name'));
        fireEvent(dialogOf(container), cancelEvent());
        expect(document.activeElement).toBe(opener);
    });

    it('returns to the opener when unmounted while open', () => {
        render(<button type="button">Elsewhere</button>);
        const elsewhere = screen.getByText('Elsewhere');
        elsewhere.focus();
        const { unmount } = render(<Host startOpen />);
        expect(document.activeElement).toBe(screen.getByLabelText('Name'));
        unmount();
        expect(document.activeElement).toBe(elsewhere);
    });
});

describe('Modal — a real form when onSubmit is given', () => {
    it('the body field and the footer primary share one form; submit calls onSubmit once and is prevented', () => {
        // jsdom does not implement implicit submission (Enter in a text field), so the test
        // proves the wiring Enter relies on in a browser: the field and the type="submit"
        // primary belong to the same <form>, and that form's submit reaches onSubmit once.
        const onSubmit = vi.fn();
        render(
            <Host
                startOpen
                onSubmit={onSubmit}
                footer={<button type="submit">Rename</button>}
            />,
        );
        const field = screen.getByLabelText<HTMLInputElement>('Name');
        const primary = screen.getByRole<HTMLButtonElement>('button', { name: 'Rename' });
        expect(field.form).not.toBeNull();
        expect(primary.form).toBe(field.form);
        expect(primary.type).toBe('submit');

        const form = field.form as HTMLFormElement;
        const notPrevented = fireEvent.submit(form);
        expect(notPrevented).toBe(false);
        expect(onSubmit).toHaveBeenCalledTimes(1);

        // The platform's own path: activating the submit button submits the form.
        fireEvent.click(primary);
        expect(onSubmit).toHaveBeenCalledTimes(2);
    });

    it('without onSubmit there is no form, and the X never submits', () => {
        const { container } = render(<Host startOpen footer={<button type="submit">Rename</button>} />);
        expect(container.querySelector('form')).toBeNull();
    });
});

describe('Modal — sizes, tones, labelling', () => {
    it.each([
        ['confirm', 'w-[min(420px,calc(100vw-32px))]'],
        ['standard', 'w-[min(560px,calc(100vw-32px))]'],
        ['wide', 'w-[min(760px,calc(100vw-32px))]'],
    ] as const)('size %s carries its width class', (size, cls) => {
        const { container } = render(<Host startOpen size={size} />);
        expect(dialogOf(container).className.split(' ')).toContain(cls);
    });

    it('defaults to standard', () => {
        const { container } = render(<Host startOpen />);
        expect(dialogOf(container).className.split(' ')).toContain('w-[min(560px,calc(100vw-32px))]');
    });

    // ONE scroll, the body (the Jump to dialog's two scrollbars). The UA makes a modal <dialog>
    // overflow:auto; an absolutely positioned descendant (sr-only text) whose containing block was the
    // dialog hung past the body and made the DIALOG scroll too. Now the dialog clips, its column
    // shrinks to the UA's max-height, and the body contains positioned descendants.
    it('the dialog clips and never scrolls; the body is the one scroll, and contains its positioned descendants', () => {
        const { container } = render(<Host startOpen footer={<button type="button">Save</button>} body={<p>Keep <span className="sr-only">hidden words</span> it</p>} />);
        const dialog = dialogOf(container);
        const cls = dialog.className.split(' ');
        expect(cls).toContain('overflow-clip');
        expect(cls.some((t) => /^overflow(-y)?-(auto|scroll)$/.test(t))).toBe(false);
        // The column exists only while open: a bare display utility would defeat dialog:not([open]).
        expect(cls).toEqual(expect.arrayContaining(['open:flex', 'open:flex-col']));
        expect(cls.some((t) => /^(flex|block|grid)$/.test(t))).toBe(false);

        const hidden = screen.getByText('hidden words');
        let scroller: HTMLElement | null = null;
        let block: HTMLElement | null = null;
        for (let el = hidden.parentElement; el && el !== dialog; el = el.parentElement) {
            const t = el.className.split(' ');
            if (!scroller && t.includes('overflow-y-auto')) scroller = el;
            if (!block && t.includes('relative')) block = el;
        }
        expect(scroller).not.toBeNull();
        expect(block).toBe(scroller);
        expect(scroller!.className.split(' ')).toEqual(expect.arrayContaining(['min-h-0', 'max-h-[60dvh]', 'max-md:max-h-none']));
    });

    it('danger and warn tint the border and add their own glyph (a stop, a warning); info has neither', () => {
        const danger = render(<Host startOpen tone="danger" />);
        const dangerDialog = dialogOf(danger.container);
        expect(dangerDialog.className.split(' ')).toContain('border-risk/40');
        expect(dangerDialog.querySelector('.fa-circle-xmark.text-risk')).not.toBeNull();
        expect(dangerDialog.querySelector('.fa-triangle-exclamation')).toBeNull();
        danger.unmount();

        const warn = render(<Host startOpen tone="warn" />);
        const warnDialog = dialogOf(warn.container);
        expect(warnDialog.className.split(' ')).toContain('border-warn/40');
        expect(warnDialog.querySelector('.fa-triangle-exclamation.text-warn')).not.toBeNull();
        warn.unmount();

        const info = render(<Host startOpen />);
        const infoDialog = dialogOf(info.container);
        expect(infoDialog.className.split(' ')).toContain('border-line-strong');
        expect(infoDialog.querySelector('.fa-triangle-exclamation, .fa-circle-xmark')).toBeNull();
    });

    it('is labelled by its title and described by its consequence', () => {
        const { container } = render(<Host startOpen consequence="Members keep their assignments." eyebrow="Rename" />);
        const dialog = dialogOf(container);
        const labelledBy = dialog.getAttribute('aria-labelledby');
        const describedBy = dialog.getAttribute('aria-describedby');
        expect(labelledBy).toBeTruthy();
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(labelledBy ?? '')).toHaveTextContent('Rename unit');
        expect(document.getElementById(describedBy ?? '')).toHaveTextContent('Members keep their assignments.');
        expect(screen.getByText('Rename')).toBeInTheDocument();
    });

    it('has no aria-describedby without a consequence', () => {
        const { container } = render(<Host startOpen />);
        expect(dialogOf(container).hasAttribute('aria-describedby')).toBe(false);
    });

    it('appends className last and spreads root attributes onto the dialog', () => {
        const { container } = render(<Host startOpen className="mt-2" data-testid="rename" />);
        const dialog = dialogOf(container);
        expect(dialog).toHaveAttribute('data-testid', 'rename');
        expect(dialog.className.endsWith('mt-2')).toBe(true);
    });
});

describe('Modal — a refusal is said inside the dialog', () => {
    // The toast stack is under a modal dialog's backdrop and inert, so a dialog that stays open
    // after a refused act says why itself: one alert line above the footer, outside the body.
    it('draws the refusal as an alert between the body and the footer', () => {
        const { container } = render(<Host startOpen refusal="Quantity is more than was issued." footer={<button type="button">Save</button>} />);
        const dialog = dialogOf(container);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Quantity is more than was issued.');
        expect(dialog.contains(alert)).toBe(true);
        const footer = screen.getByRole('button', { name: 'Save' }).parentElement as HTMLElement;
        expect(alert.nextElementSibling).toBe(footer);
        const body = screen.getByLabelText('Name').parentElement as HTMLElement;
        expect(body.contains(alert)).toBe(false);
    });

    it('draws nothing without one (null, false or empty)', () => {
        for (const refusal of [undefined, null, false, ''] as const) {
            const { unmount } = render(<Host startOpen refusal={refusal} />);
            expect(screen.queryByRole('alert')).toBeNull();
            unmount();
        }
    });
});

describe('Modal — busy holds the dialog while its act runs', () => {
    it('Esc, the backdrop and the X keep it; an Esc the browser will not let us prevent opens it again; idle, Esc closes', async () => {
        const onClosed = vi.fn();
        const confirmDiscard = vi.fn(() => true);
        function BusyHost() {
            const [busy, setBusy] = useState(true);
            const [open, setOpen] = useState(true);
            return (
                <>
                    <button type="button" onClick={() => setBusy(false)}>Done</button>
                    <Modal open={open} onClose={() => { onClosed(); setOpen(false); }} title="Issue kit" busy={busy} dirty confirmDiscard={confirmDiscard}>
                        <input aria-label="Notes" />
                    </Modal>
                </>
            );
        }
        const { container } = render(<BusyHost />);
        const dialog = dialogOf(container);
        await act(async () => { fireEvent(dialog, cancelEvent()); });
        await act(async () => { fireEvent.pointerDown(dialog); fireEvent.click(dialog); });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })); });
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: false })); });
        act(() => { dialog.close(); });
        expect(onClosed).not.toHaveBeenCalled();
        expect(confirmDiscard).not.toHaveBeenCalled();
        expect(dialog.open).toBe(true);

        act(() => { fireEvent.click(screen.getByRole('button', { name: 'Done' })); });
        await act(async () => { fireEvent(dialog, cancelEvent()); });
        expect(confirmDiscard).toHaveBeenCalledTimes(1);
        expect(onClosed).toHaveBeenCalledTimes(1);
    });
});

describe('Modal — only its own cancel and close', () => {
    it('a file picker dismissed inside the body (a bubbling, non-cancelable cancel at the input) does not close it', async () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} body={<input type="file" aria-label="Icon file" />} />);
        const dialog = dialogOf(container);
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;
        await act(async () => { input.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: false })); });
        expect(onClosed).not.toHaveBeenCalled();
        expect(dialog.open).toBe(true);
        // The dialog's own Esc still closes it.
        await act(async () => { fireEvent(dialog, cancelEvent()); });
        expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('a close of a dialog inside its body, passed up by React, is not its own', () => {
        const onClosed = vi.fn();
        const { container } = render(<Host startOpen onClosed={onClosed} body={<dialog aria-label="Inner" />} />);
        const [outer, inner] = Array.from(container.querySelectorAll('dialog'));
        act(() => { inner.dispatchEvent(new Event('close')); });
        expect(onClosed).not.toHaveBeenCalled();
        expect(outer.open).toBe(true);
    });
});

// The dim behind a dialog is the scrim: the ground itself on dark, so nothing there moved; a navy dim on light, where the
// ground at 75% was a white frost (tests/lightKitControls.test.ts measures both on the built css).
describe('Modal — the dim behind it is the scrim, never the ground', () => {
    const backdrops = (el: Element) => el.className.split(/\s+/).filter((t) => t.startsWith('backdrop:bg-'));
    it('a dialog dims at 75, a wall at 85, and neither reads the ground', () => {
        const { container, unmount } = render(<Host startOpen />);
        expect(backdrops(dialogOf(container))).toEqual(['backdrop:bg-scrim/75']);
        unmount();
        const wall = render(<Host startOpen wall />);
        expect(backdrops(dialogOf(wall.container))).toEqual(['backdrop:bg-scrim/85']);
    });
});

// One sheet for every dialog. Under md (768px, where the phone's navigation starts) the dialog is a bottom sheet with ONE
// 14px top radius, and the body takes the sheet's own height (the sheet's 88dvh is the one ceiling) instead of a 60dvh cap
// inside it. SectionSheet is the same sheet, with no override of its own.
describe('Modal — one sheet under md', () => {
    const tokens = (el: Element) => el.className.split(/\s+/).filter(Boolean);
    const sheetOf = (dialog: HTMLElement) => tokens(dialog).filter((t) => /^max-(sm|md|lg):/.test(t));

    it('every size is a bottom sheet under md: full width, at the foot, a 14px top radius, 88dvh at most', () => {
        for (const size of ['confirm', 'standard', 'wide', 'split'] as const) {
            const { container, unmount } = render(<Host startOpen size={size} footer={<button type="button">Save</button>} />);
            const dialog = dialogOf(container);
            expect(sheetOf(dialog), size).toEqual(expect.arrayContaining([
                'max-md:w-full', 'max-md:max-w-none', 'max-md:m-0', 'max-md:mt-auto', 'max-md:rounded-b-none', 'max-md:rounded-t-[14px]', 'max-md:max-h-[88dvh]',
            ]));
            // ONE breakpoint: nothing in the dialog switches at sm, and one top radius.
            const all = [dialog, ...Array.from(dialog.querySelectorAll('*'))].flatMap(tokens);
            expect(all.filter((t) => t.startsWith('max-sm:')), size).toEqual([]);
            expect(all.filter((t) => /rounded-t-/.test(t)), size).toEqual(['max-md:rounded-t-[14px]']);
            // The grab handle, the 44px close and the sticky footer change with it.
            expect(dialog.querySelector('[aria-hidden="true"].hidden')?.className).toContain('max-md:block');
            expect(tokens(screen.getByRole('button', { name: 'Close' }))).toContain('max-md:size-11');
            const foot = screen.getByRole('button', { name: 'Save' }).parentElement as HTMLElement;
            expect(tokens(foot)).toEqual(expect.arrayContaining(['max-md:sticky', 'max-md:bottom-0']));
            // The footer clears the home indicator through the bar token, and the dialog sets that token back to the
            // indicator's: never portalled, it would otherwise inherit the 0 a full-screen view's <main> sets.
            expect(tokens(foot)).toContain('max-md:pb-[max(14px,var(--bar-inset-bottom))]');
            expect(tokens(dialog)).toContain('[--bar-inset-bottom:var(--shell-inset-bottom)]');
            unmount();
        }
    });

    it('as a sheet the body is not capped inside the sheet: the sheet height is the one ceiling', () => {
        for (const size of ['confirm', 'standard', 'wide', 'split', 'page'] as const) {
            const { unmount } = render(<Host startOpen size={size} body={<p>Body words</p>} />);
            const body = screen.getByText('Body words').closest('.overflow-y-auto') as HTMLElement;
            expect(tokens(body), size).toContain('max-md:max-h-none');
            expect(tokens(body), size).toEqual(expect.arrayContaining(['min-h-0']));
            unmount();
        }
    });

    it('the page-sized sheet is the full screen under the same breakpoint', () => {
        const { container } = render(<Host startOpen size="page" />);
        expect(tokens(dialogOf(container))).toEqual(expect.arrayContaining(['max-md:h-[100dvh]', 'max-md:max-h-none', 'max-md:rounded-none']));
        // From the top of the screen, so its title and Close clear the status bar (viewport-fit=cover); only the page size.
        expect(tokens(dialogOf(container))).toContain('max-md:pt-(--shell-inset-top)');
    });

    it('a sheet at the foot of the screen does not pad for the status bar', () => {
        for (const size of ['confirm', 'standard', 'wide', 'split'] as const) {
            const { container, unmount } = render(<Host startOpen size={size} />);
            expect(tokens(dialogOf(container)).filter((t) => t.includes('--shell-inset-top')), size).toEqual([]);
            unmount();
        }
    });

    it('SectionSheet is the same sheet, with no breakpoint or radius of its own', () => {
        const { unmount } = render(<SectionSheet open onClose={() => {}} icon="fa-boxes-stacked" title="Logistics" sections={[]} sectionsLabel="Logistics" />);
        const section = document.querySelector('dialog[data-section-sheet]') as HTMLElement;
        const sectionSheet = sheetOf(section);
        unmount();
        const { container } = render(<Host startOpen />);
        expect(sectionSheet).toEqual(sheetOf(dialogOf(container)));
        expect(tokens(section).filter((t) => /rounded-t-/.test(t))).toEqual(['max-md:rounded-t-[14px]']);
    });
});
