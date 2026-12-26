import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

// =============================================================================
// Enter held to acknowledge the last operation alert. A browser presses the focused button on every repeated Enter keydown it
// does not see prevented; once the window has gone, focus is back on the control that had it, and the repeats must not press it.
// And an alert sent on another day than the viewer's today shows the day it was sent, not a time alone.
// =============================================================================

// The viewer's zone: UTC unless a test says otherwise.
const viewer = vi.hoisted(() => ({ timezone: 'UTC' }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ prefs: { dateFormat: 'iso_24h', timezone: viewer.timezone } }) }));
vi.mock('../lib/audioCache', () => ({ playCachedSound: vi.fn() }));

import OperationAlertModal from '../components/modals/OperationAlertModal';

/** What a browser does with an Enter keydown on a button that nobody prevented: it presses it. */
const pressOnEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.defaultPrevented && e.target instanceof HTMLButtonElement) e.target.click();
};
beforeEach(() => { document.addEventListener('keydown', pressOnEnter); });
afterEach(() => { document.removeEventListener('keydown', pressOnEnter); cleanup(); vi.useRealTimers(); viewer.timezone = 'UTC'; });

let openAlert: (on: boolean) => void = () => undefined;
function Host({ onOther, sentAt }: { onOther: () => void; sentAt?: string }) {
    const [open, setOpen] = React.useState(false);
    React.useLayoutEffect(() => { openAlert = setOpen; }, []);
    return (
        <>
            <button type="button" onClick={onOther}>Delete the draft</button>
            {open && <OperationAlertModal message="Rally at the gate." senderName="Rhea" sentAt={sentAt} onClose={() => setOpen(false)} />}
        </>
    );
}

describe('a held Enter on the last alert', () => {
    it('closes it, and the button focus goes back to is not pressed by the repeats; a fresh Enter after the keyup presses it', () => {
        vi.useFakeTimers();
        const other = vi.fn();
        render(<Host onOther={other} />);
        const button = screen.getByRole('button', { name: 'Delete the draft' });
        button.focus();
        act(() => { openAlert(true); });
        const ack = screen.getByRole('button', { name: 'Acknowledge' });
        expect(ack).toHaveFocus();
        act(() => { vi.advanceTimersByTime(500); });
        fireEvent.keyDown(ack, { key: 'Enter' });
        fireEvent.keyDown(ack, { key: 'Enter', repeat: true });
        act(() => { vi.advanceTimersByTime(250); });
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(button).toHaveFocus();
        for (let i = 0; i < 5; i++) fireEvent.keyDown(button, { key: 'Enter', repeat: true });
        expect(other).not.toHaveBeenCalled();
        fireEvent.keyUp(button, { key: 'Enter' });
        fireEvent.keyDown(button, { key: 'Enter' });
        expect(other).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(button, { key: 'Enter', repeat: true });
        expect(other).toHaveBeenCalledTimes(2);
    });
});

describe('the time an alert was sent', () => {
    it('today: the time alone; sent yesterday: its date and time; past midnight with it open, the date comes', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(Date.parse('2026-11-26T09:00:00Z'));
        render(<OperationAlertModal message="Rally." sentAt="2026-11-26T08:15:00Z" onClose={() => undefined} />);
        const footer = () => screen.getByRole('button', { name: 'Acknowledge' }).parentElement!.textContent ?? '';
        expect(footer()).toContain('08:15');
        expect(footer()).not.toContain('2026');
        cleanup();
        render(<OperationAlertModal message="Rally." sentAt="2026-11-25T22:40:00Z" onClose={() => undefined} />);
        expect(footer()).toMatch(/2026.*11.*25|25.*11.*2026/);
        expect(footer()).toContain('22:40');
        cleanup();
        vi.setSystemTime(Date.parse('2026-11-26T23:59:30Z'));
        render(<OperationAlertModal message="Rally." sentAt="2026-11-26T23:50:00Z" onClose={() => undefined} />);
        expect(footer()).not.toContain('2026');
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(footer()).toMatch(/2026.*11.*26|26.*11.*2026/);
    });
});

// The day is judged in the VIEWER's zone, never UTC.
describe("an alert's day, judged where the viewer is", () => {
    const footer = () => screen.getByRole('button', { name: 'Acknowledge' }).parentElement!.textContent ?? '';
    beforeEach(() => {
        viewer.timezone = 'America/Los_Angeles';
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    });

    it('the same UTC day, but yesterday in Los Angeles: the date is shown', () => {
        // Now: 26 Nov 01:00 PST (09:00Z). Sent: 25 Nov 23:00 PST (07:00Z), the same UTC day.
        vi.setSystemTime(Date.parse('2026-11-26T09:00:00Z'));
        render(<OperationAlertModal message="Rally." sentAt="2026-11-26T07:00:00Z" onClose={() => undefined} />);
        expect(footer()).toMatch(/2026/);
        expect(footer()).toContain('07:00');
    });

    it('another UTC day, but today in Los Angeles: the time alone', () => {
        // Now: 26 Nov 17:00 PST (27 Nov 01:00Z). Sent: 26 Nov 15:00 PST (26 Nov 23:00Z).
        vi.setSystemTime(Date.parse('2026-11-27T01:00:00Z'));
        render(<OperationAlertModal message="Rally." sentAt="2026-11-26T23:00:00Z" onClose={() => undefined} />);
        expect(footer()).not.toMatch(/2026/);
        expect(footer()).toContain('23:00');
    });
});
