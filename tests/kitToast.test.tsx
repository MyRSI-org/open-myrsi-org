import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import ToastHost, { Toast, type ToastItem } from '../components/shared/ui/surface/Toast';

/**
 * The toast host as a pure renderer. Timing, pausing, Esc, ordering, the `max`
 * ceiling, the roles per tone and the action / dismiss paths.
 */

let seq = 0;
const mk = (over: Partial<ToastItem> = {}): ToastItem => {
    seq += 1;
    return {
        id: `t${seq}`,
        message: `Toast ${seq}`,
        icon: null,
        variant: 'success',
        durationMs: 5000,
        persistent: false,
        createdAt: seq,
        ...over,
    };
};

beforeEach(() => { seq = 0; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('auto-dismiss', () => {
    it('fires onDismiss for an ok toast exactly at durationMs', () => {
        const onDismiss = vi.fn();
        const t = mk({ variant: 'success', durationMs: 5000 });
        render(<ToastHost toasts={[t]} onDismiss={onDismiss} />);
        tick(4999);
        expect(onDismiss).not.toHaveBeenCalled();
        tick(1);
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(onDismiss).toHaveBeenCalledWith(t.id);
    });

    it('fires for info, neutral and warn after their own durationMs', () => {
        const onDismiss = vi.fn();
        const info = mk({ variant: 'info', durationMs: 1000 });
        const neutral = mk({ variant: 'neutral', durationMs: 2000 });
        const warn = mk({ variant: 'warning', durationMs: 3000 });
        render(<ToastHost toasts={[info, neutral, warn]} onDismiss={onDismiss} />);
        tick(1000);
        expect(onDismiss.mock.calls.map((c) => c[0])).toEqual([info.id]);
        tick(1000);
        expect(onDismiss.mock.calls.map((c) => c[0])).toEqual([info.id, neutral.id]);
        tick(1000);
        expect(onDismiss.mock.calls.map((c) => c[0])).toEqual([info.id, neutral.id, warn.id]);
    });

    it('never fires for risk, whatever durationMs says', () => {
        const onDismiss = vi.fn();
        render(<ToastHost toasts={[mk({ variant: 'error', durationMs: 1000 })]} onDismiss={onDismiss} />);
        tick(600_000);
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it('never fires for a persistent toast of a timed tone', () => {
        const onDismiss = vi.fn();
        render(<ToastHost toasts={[mk({ variant: 'success', durationMs: 1000, persistent: true })]} onDismiss={onDismiss} />);
        tick(600_000);
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it('clears its timer on unmount', () => {
        const onDismiss = vi.fn();
        const { unmount } = render(<ToastHost toasts={[mk({ durationMs: 1000 })]} onDismiss={onDismiss} />);
        unmount();
        tick(5000);
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it('shows a timer bar only for timed toasts', () => {
        render(
            <ToastHost
                toasts={[mk({ variant: 'success' }), mk({ variant: 'error' }), mk({ variant: 'info', persistent: true })]}
                onDismiss={vi.fn()}
            />,
        );
        const [ok, info] = screen.getAllByRole('status');
        const risk = screen.getByRole('alert');
        expect(ok.querySelector('.animate-progress-bar')).not.toBeNull();
        expect(risk.querySelector('.animate-progress-bar')).toBeNull();
        expect(info.querySelector('.animate-progress-bar')).toBeNull();
    });
});

describe('pausing', () => {
    it('hover pauses every timer; leaving resumes with the remaining time intact', () => {
        const onDismiss = vi.fn();
        const a = mk({ durationMs: 5000 });
        const b = mk({ durationMs: 5000 });
        render(<ToastHost toasts={[a, b]} onDismiss={onDismiss} />);
        tick(2000);
        fireEvent.mouseEnter(screen.getAllByRole('status')[0]);
        tick(60_000);
        expect(onDismiss).not.toHaveBeenCalled();
        fireEvent.mouseLeave(screen.getAllByRole('status')[0]);
        tick(2999);
        expect(onDismiss).not.toHaveBeenCalled();
        tick(1);
        expect(onDismiss.mock.calls.map((c) => c[0]).sort()).toEqual([a.id, b.id].sort());
    });

    it('pauses the bar while hovered and runs it again after', () => {
        render(<ToastHost toasts={[mk()]} onDismiss={vi.fn()} />);
        const toast = screen.getByRole('status');
        const bar = toast.querySelector('.animate-progress-bar') as HTMLElement;
        expect(bar.style.animationPlayState).toBe('running');
        expect(bar.style.animationDuration).toBe('5000ms');
        fireEvent.mouseEnter(toast);
        expect(bar.style.animationPlayState).toBe('paused');
        fireEvent.mouseLeave(toast);
        expect(bar.style.animationPlayState).toBe('running');
    });

    it('focus inside the stack pauses too (keyboard parity for hover)', () => {
        const onDismiss = vi.fn();
        render(<ToastHost toasts={[mk({ durationMs: 5000 })]} onDismiss={onDismiss} />);
        const dismiss = screen.getByRole('button', { name: 'Dismiss' });
        act(() => { dismiss.focus(); });
        expect(document.activeElement).toBe(dismiss);
        tick(60_000);
        expect(onDismiss).not.toHaveBeenCalled();
        act(() => { dismiss.blur(); });
        tick(5000);
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });
});

describe('Esc', () => {
    it('clears the whole stack, including persistent, risk and held-back toasts', () => {
        const onDismiss = vi.fn();
        const list = [
            mk({ variant: 'success' }),
            mk({ variant: 'error' }),
            mk({ variant: 'info', persistent: true }),
            mk(), mk(), mk(),
        ];
        render(<ToastHost toasts={list} onDismiss={onDismiss} max={4} />);
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onDismiss.mock.calls.map((c) => c[0]).sort()).toEqual(list.map((t) => t.id).sort());
    });

    it('ignores other keys', () => {
        const onDismiss = vi.fn();
        render(<ToastHost toasts={[mk()]} onDismiss={onDismiss} />);
        fireEvent.keyDown(window, { key: 'Enter' });
        fireEvent.keyDown(window, { key: 'a' });
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it('listens on window only while the stack is non-empty', () => {
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        const keydownAdds = () => add.mock.calls.filter((c) => c[0] === 'keydown').length;
        const keydownRemoves = () => remove.mock.calls.filter((c) => c[0] === 'keydown').length;

        const { rerender } = render(<ToastHost toasts={[]} onDismiss={vi.fn()} />);
        expect(keydownAdds()).toBe(0);
        rerender(<ToastHost toasts={[mk()]} onDismiss={vi.fn()} />);
        expect(keydownAdds()).toBe(1);
        rerender(<ToastHost toasts={[]} onDismiss={vi.fn()} />);
        expect(keydownRemoves()).toBe(1);
        add.mockRestore();
        remove.mockRestore();
    });
});

describe('ordering and the ceiling', () => {
    it('renders newest last regardless of the order given', () => {
        const oldest = mk({ createdAt: 100 });
        const middle = mk({ createdAt: 200 });
        const newest = mk({ createdAt: 300 });
        render(<ToastHost toasts={[newest, oldest, middle]} onDismiss={vi.fn()} />);
        const titles = screen.getAllByRole('status').map((el) => el.textContent);
        expect(titles[0]).toContain(oldest.message);
        expect(titles[1]).toContain(middle.message);
        expect(titles[2]).toContain(newest.message);
    });

    it('holds back the oldest non-persistent toasts beyond max, never a persistent one', () => {
        const onDismiss = vi.fn();
        const t1 = mk();
        const t2 = mk({ persistent: true });
        const t3 = mk();
        const t4 = mk();
        const t5 = mk();
        const t6 = mk();
        render(<ToastHost toasts={[t1, t2, t3, t4, t5, t6]} onDismiss={onDismiss} max={4} />);
        expect(screen.queryByText(t1.message)).toBeNull();
        expect(screen.queryByText(t3.message)).toBeNull();
        expect(screen.getByText(t2.message)).toBeInTheDocument();
        expect(screen.getByText(t4.message)).toBeInTheDocument();
        expect(screen.getByText(t5.message)).toBeInTheDocument();
        expect(screen.getByText(t6.message)).toBeInTheDocument();
        expect(screen.getAllByRole('status')).toHaveLength(4);

        // A held-back toast's clock does not run: only the visible timed ones expire.
        tick(5000);
        expect(onDismiss.mock.calls.map((c) => c[0]).sort()).toEqual([t4.id, t5.id, t6.id].sort());
    });

    it('shows every persistent toast even when they alone exceed max', () => {
        const list = [mk({ persistent: true }), mk({ persistent: true }), mk({ persistent: true })];
        render(<ToastHost toasts={list} onDismiss={vi.fn()} max={2} />);
        expect(screen.getAllByRole('status')).toHaveLength(3);
    });

    it('defaults max to four', () => {
        render(<ToastHost toasts={[mk(), mk(), mk(), mk(), mk()]} onDismiss={vi.fn()} />);
        expect(screen.getAllByRole('status')).toHaveLength(4);
    });
});

describe('roles per tone', () => {
    it('ok / warn / info / neutral are polite status; risk is an alert', () => {
        render(
            <ToastHost
                toasts={[mk({ variant: 'success' }), mk({ variant: 'warning' }), mk({ variant: 'info' }), mk({ variant: 'neutral' }), mk({ variant: 'error' })]}
                onDismiss={vi.fn()}
                max={5}
            />,
        );
        const statuses = screen.getAllByRole('status');
        expect(statuses).toHaveLength(4);
        for (const el of statuses) expect(el).toHaveAttribute('aria-live', 'polite');
        const alert = screen.getByRole('alert');
        expect(alert.textContent).toContain('Toast 5');
    });

    it('carries a tone glyph next to the colour, or the caller\'s icon', () => {
        render(
            <ToastHost
                toasts={[
                    mk({ variant: 'success' }),
                    mk({ variant: 'warning' }),
                    mk({ variant: 'info' }),
                    mk({ variant: 'error' }),
                    mk({ variant: 'success', icon: <span>custom-glyph</span> }),
                ]}
                onDismiss={vi.fn()}
                max={5}
            />,
        );
        const [ok, warn, info, custom] = screen.getAllByRole('status');
        expect(ok.querySelector('i.fa-circle-check')).not.toBeNull();
        expect(warn.querySelector('i.fa-triangle-exclamation')).not.toBeNull();
        expect(info.querySelector('i.fa-circle-info')).not.toBeNull();
        expect(screen.getByRole('alert').querySelector('i.fa-circle-xmark')).not.toBeNull();
        expect(custom.textContent).toContain('custom-glyph');
        expect(custom.querySelector('i.fa-circle-check')).toBeNull();
    });
});

describe('actions and dismissal', () => {
    it('the Dismiss button calls onDismiss with the id', () => {
        const onDismiss = vi.fn();
        const t = mk();
        render(<ToastHost toasts={[t]} onDismiss={onDismiss} />);
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        expect(onDismiss).toHaveBeenCalledWith(t.id);
    });

    it('an action calls through, then dismisses the toast', () => {
        const onDismiss = vi.fn();
        const onClick = vi.fn();
        const t = mk({ action: { label: 'Undo', onClick } });
        render(<ToastHost toasts={[t]} onDismiss={onDismiss} />);
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(onDismiss).toHaveBeenCalledWith(t.id);
    });

    it('requestId renders "View details" that hands the toast to onAction', () => {
        const onAction = vi.fn();
        const t = mk({ requestId: 'req-9' });
        render(<ToastHost toasts={[t]} onDismiss={vi.fn()} onAction={onAction} />);
        fireEvent.click(screen.getByRole('button', { name: 'View details' }));
        expect(onAction).toHaveBeenCalledWith(t);
    });

    it('requestId without an onAction renders no dead button', () => {
        render(<ToastHost toasts={[mk({ requestId: 'req-9' })]} onDismiss={vi.fn()} />);
        expect(screen.queryByRole('button', { name: 'View details' })).toBeNull();
    });

    it('an explicit action wins over requestId', () => {
        const onAction = vi.fn();
        const onClick = vi.fn();
        render(
            <ToastHost
                toasts={[mk({ requestId: 'req-9', action: { label: 'Undo', onClick } })]}
                onDismiss={vi.fn()}
                onAction={onAction}
            />,
        );
        expect(screen.queryByRole('button', { name: 'View details' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(onAction).not.toHaveBeenCalled();
    });

    it('renders the description as the line of specifics', () => {
        render(<ToastHost toasts={[mk({ message: 'Request completed', description: '12,400 aUEC posted to the ledger.' })]} onDismiss={vi.fn()} />);
        expect(screen.getByText('Request completed')).toBeInTheDocument();
        expect(screen.getByText('12,400 aUEC posted to the ledger.')).toBeInTheDocument();
    });
});

describe('focus', () => {
    it('never steals focus: nothing autofocuses and the container is not tabbable', () => {
        const before = document.activeElement;
        const { container } = render(<ToastHost toasts={[mk(), mk({ variant: 'error' })]} onDismiss={vi.fn()} />);
        expect(document.activeElement).toBe(before);
        const host = container.firstElementChild as HTMLElement;
        expect(host.hasAttribute('tabindex')).toBe(false);
        // The buttons are reachable by keyboard.
        const buttons = screen.getAllByRole('button', { name: 'Dismiss' });
        expect(buttons).toHaveLength(2);
        for (const b of buttons) expect(b).not.toHaveAttribute('tabindex', '-1');
    });
});

describe('Toast on its own', () => {
    it('honours paused and dismisses when the clock runs out', () => {
        const onDismiss = vi.fn();
        const t = mk({ durationMs: 1000 });
        const { rerender } = render(<Toast toast={t} paused onDismiss={onDismiss} />);
        tick(60_000);
        expect(onDismiss).not.toHaveBeenCalled();
        rerender(<Toast toast={t} paused={false} onDismiss={onDismiss} />);
        tick(1000);
        expect(onDismiss).toHaveBeenCalledWith(t.id);
    });

    it('accepts the context\'s shape, className included, without applying it', () => {
        const legacy = {
            id: 'x',
            message: 'Legacy',
            icon: null,
            className: 'bg-emerald-500/10 text-emerald-400',
            variant: 'success' as const,
            durationMs: 5000,
            persistent: false,
            createdAt: 1,
        };
        render(<Toast toast={legacy} onDismiss={vi.fn()} />);
        const el = screen.getByRole('status');
        expect(el.className).not.toContain('emerald');
    });
});

describe('what the runtime found', () => {
    /**
     * A click on Dismiss focuses the button (browsers focus buttons on mousedown) and hovers
     * the toast; the toast then unmounts and the browser announces NEITHER blur NOR
     * mouseleave for a node that is gone. The host used to keep "paused" from those events
     * alone, so one click froze every later toast for the session. The flags are now
     * re-derived from the DOM after each change to what is rendered.
     */
    const dismissUnderThePointer = async (via: 'hover' | 'focus' | 'esc') => {
        const onDismiss = vi.fn();
        const first = mk({ durationMs: 5000 });
        const { rerender } = render(<ToastHost toasts={[first]} onDismiss={onDismiss} />);
        const toastEl = screen.getByRole('status');
        const dismiss = screen.getByRole('button', { name: 'Dismiss' });
        if (via === 'hover') fireEvent.mouseEnter(toastEl);
        if (via === 'focus') { dismiss.focus(); fireEvent.focus(dismiss); }
        if (via === 'esc') { fireEvent.mouseEnter(toastEl); fireEvent.keyDown(window, { key: 'Escape' }); }
        else fireEvent.click(dismiss);
        expect(onDismiss).toHaveBeenCalledWith(first.id);
        // The caller removes it — no leave/blur fires for the vanished node.
        rerender(<ToastHost toasts={[]} onDismiss={onDismiss} />);
        await act(async () => { await Promise.resolve(); });
        // A later timed toast must still expire.
        const later = mk({ durationMs: 1000 });
        rerender(<ToastHost toasts={[later]} onDismiss={onDismiss} />);
        await act(async () => { await Promise.resolve(); });
        tick(1000);
        expect(onDismiss).toHaveBeenCalledWith(later.id);
    };

    it('a toast dismissed under the pointer does not pause the stack for ever', () => dismissUnderThePointer('hover'));
    it('a toast dismissed with focus on its button does not pause the stack for ever', () => dismissUnderThePointer('focus'));
    it('a stack cleared with Esc while hovered does not stay paused', () => dismissUnderThePointer('esc'));

    it('Esc leaves the stack alone when someone else already handled it, when the user is typing, or inside an open dialog', () => {
        const onDismiss = vi.fn();
        render(
            <div>
                <input aria-label="field" />
                <dialog open><button type="button">in dialog</button></dialog>
                <ToastHost toasts={[mk()]} onDismiss={onDismiss} />
            </div>,
        );
        const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        handled.preventDefault();
        window.dispatchEvent(handled);
        fireEvent.keyDown(screen.getByLabelText('field'), { key: 'Escape' });
        fireEvent.keyDown(screen.getByText('in dialog'), { key: 'Escape' });
        expect(onDismiss).not.toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('an offset moves the stack inline so it can sit beside the radio dock', () => {
        render(<ToastHost toasts={[mk()]} onDismiss={vi.fn()} offset={{ right: 356, bottom: 24 }} />);
        const host = screen.getByRole('status').parentElement as HTMLElement;
        expect(host.style.right).toBe('356px');
        expect(host.style.bottom).toBe('24px');
    });
});

describe('a modal dialog over the stack', () => {
    /**
     * A modal <dialog> sits in the top layer and makes everything else inert: the stack is
     * unreachable under it, so a timed toast raised meanwhile would expire unread. The host
     * watches the `open` attribute and holds every clock while one is open.
     */
    it('holds the clock while a dialog is open and runs it again once the dialog closes', async () => {
        const onDismiss = vi.fn();
        const toast = mk({ durationMs: 1000 });
        function Page({ dialog }: { dialog: boolean }) {
            return (
                <div>
                    {dialog && <dialog open><button type="button">in dialog</button></dialog>}
                    <ToastHost toasts={[toast]} onDismiss={onDismiss} />
                </div>
            );
        }
        const { rerender } = render(<Page dialog={false} />);
        await act(async () => { await Promise.resolve(); });
        tick(400);
        rerender(<Page dialog />);
        // The observer reports asynchronously (a microtask after the mutation record).
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        tick(5000);
        expect(onDismiss).not.toHaveBeenCalled();
        rerender(<Page dialog={false} />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        tick(600);
        expect(onDismiss).toHaveBeenCalledWith(toast.id);
    });

    it('A wall (the org lock, open for as long as the lock stands) does not hold the clock', async () => {
        const onDismiss = vi.fn();
        const toast = mk({ durationMs: 1000 });
        render(
            <div>
                <dialog open data-wall=""><p>Organisation over member limit</p></dialog>
                <ToastHost toasts={[toast]} onDismiss={onDismiss} />
            </div>,
        );
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        tick(1000);
        expect(onDismiss).toHaveBeenCalledWith(toast.id);
    });
});
