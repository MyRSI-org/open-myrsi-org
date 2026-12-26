import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// People Ops' could-not-read card: Try again says it is reading while the read it asked is out (the first read's kit skeleton,
// named, in the card's place: no Try again left to press twice); the read settling ends it, and a read that failed draws the card
// again with Try again.

const h = vi.hoisted(() => ({
    hrRead: { answered: false, failed: true },
    refreshHR: vi.fn<() => Promise<void> | void>(),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrRead: h.hrRead, refreshHR: h.refreshHR }) }));

const { default: NotYetRead } = await import('../components/views/hr/NotYetRead');

beforeEach(() => {
    h.hrRead = { answered: false, failed: true };
    h.refreshHR.mockReset();
});
afterEach(cleanup);

describe("People Ops' Try again", () => {
    it('the press: the place says it is reading, nothing left to press twice; the read failing draws the card again', async () => {
        let settle!: () => void;
        h.refreshHR.mockImplementation(() => new Promise<void>((done) => { settle = done; }));
        render(<NotYetRead what="Your applications" testId="apps-unread" />);
        const card = screen.getByTestId('apps-unread');
        expect(card).toHaveTextContent("Your applications couldn't be read");
        const again = screen.getByRole('button', { name: 'Try again' });
        fireEvent.click(again);
        // The failed words go at once, and so does Try again: it cannot be pressed twice while the read it asked is out.
        expect(screen.queryByText("Your applications couldn't be read")).toBeNull();
        expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
        const wait = await screen.findByRole('status', { name: 'Loading your applications' });
        expect(wait).toHaveAttribute('aria-busy', 'true');
        expect(wait).toHaveAttribute('data-testid', 'apps-unread');
        expect(wait).not.toHaveTextContent("couldn't be read");
        expect(h.refreshHR).toHaveBeenCalledTimes(1);
        await act(async () => { settle(); });
        expect(screen.queryByRole('status', { name: 'Loading your applications' })).toBeNull();
        expect(screen.getByTestId('apps-unread')).toHaveTextContent("Your applications couldn't be read");
        expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-busy');
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(h.refreshHR).toHaveBeenCalledTimes(2);
    });

    it('a refresh that returns nothing to wait on ends the wait at once', async () => {
        h.refreshHR.mockImplementation(() => undefined);
        render(<NotYetRead what="The vacancies" testId="vac-unread" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(screen.getByTestId('vac-unread')).toHaveTextContent("The vacancies couldn't be read");
    });
});
