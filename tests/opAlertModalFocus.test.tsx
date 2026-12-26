import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';

// =============================================================================
// The Operations sweep: the operation alert says aria-modal, so it holds focus as a modal does. Acknowledge takes focus
// as it opens, Tab and Shift+Tab stay inside it, Escape closes it, and focus goes back where it was.
// =============================================================================

vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ prefs: { dateFormat: 'iso_24h' } }) }));
vi.mock('../lib/audioCache', () => ({ playCachedSound: vi.fn() }));

import OperationAlertModal from '../components/modals/OperationAlertModal';

afterEach(() => { cleanup(); vi.useRealTimers(); });

function Host({ onClose }: { onClose: () => void }) {
    const [open, setOpen] = React.useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>Open it</button>
            {open && <OperationAlertModal message="Rally at the gate." senderName="Rhea" onClose={() => { onClose(); setOpen(false); }} />}
        </>
    );
}

describe('the operation alert holds focus', () => {
    it('Acknowledge takes focus; Tab and Shift+Tab wrap inside; Escape closes and focus goes back', () => {
        vi.useFakeTimers();
        const onClose = vi.fn();
        render(<Host onClose={onClose} />);
        const opener = screen.getByRole('button', { name: 'Open it' });
        opener.focus();
        fireEvent.click(opener);
        const dialog = screen.getByRole('alertdialog', { name: 'Operations alert' });
        const ack = screen.getByRole('button', { name: 'Acknowledge' });
        const close = screen.getByRole('button', { name: 'Close' });
        expect(ack).toHaveFocus();

        fireEvent.keyDown(ack, { key: 'Tab' });
        expect(close).toHaveFocus();
        fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
        expect(ack).toHaveFocus();

        // Past its first half second: a press sooner was made over what stood there before (tests/operationAlertsShow.test.tsx).
        act(() => { vi.advanceTimersByTime(500); });
        fireEvent.keyDown(dialog, { key: 'Escape' });
        act(() => { vi.advanceTimersByTime(250); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(opener).toHaveFocus();
    });

    // Light mode: once it shows, the dim behind the window is the scrim, the ground itself on dark (what bg-ground/80
    // drew) and a navy dim on light, never the light ground's white frost (tests/lightModals.test.ts).
    it('once it shows, the window dims the page with the scrim', async () => {
        render(<OperationAlertModal message="Rally at the gate." onClose={() => undefined} />);
        const dialog = screen.getByRole('alertdialog', { name: 'Operations alert' });
        await waitFor(() => expect(dialog).toHaveClass('bg-scrim/80'));
        expect(dialog.className).not.toMatch(/bg-ground\/\d+/);
    });
});
