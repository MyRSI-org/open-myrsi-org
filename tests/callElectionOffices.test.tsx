import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// Call an election over a Government bundle that has not landed (the page's own strict read says a government exists)
// says the offices couldn't be read, never that no office is filled by election.

const h = vi.hoisted(() => ({
    config: null as null | Record<string, unknown>,
    positions: [] as unknown[],
    refresh: vi.fn(async () => undefined),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentConfig: h.config, governmentPositions: h.positions, governmentPositionHolders: [], refreshGovernment: h.refresh }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => ({}) }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ prefs: { timezone: 'UTC' } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));

const { default: CallElectionDialog } = await import('../components/views/government/elections/CallElectionDialog');
const mount = (kind: 'election' | 'by-election') => render(<CallElectionDialog kind={kind} onClose={() => undefined} />);

beforeEach(() => { h.config = null; h.positions = []; h.refresh.mockClear(); });
afterEach(cleanup);

describe('Call an election over offices not read', () => {
    for (const kind of ['election', 'by-election'] as const) {
        it(`${kind}: says so with Try again, and claims nothing of the offices`, () => {
            mount(kind);
            expect(screen.getByTestId('call-offices-unread')).toHaveTextContent("Couldn't read the offices.");
            expect(document.body.textContent).not.toMatch(/No office is filled by election yet|No elected office has an empty seat/);
            fireEvent.click(within(screen.getByTestId('call-offices-unread')).getByRole('button', { name: 'Try again' }));
            expect(h.refresh).toHaveBeenCalledTimes(1);
        });
    }

    it('read, none is said as none', () => {
        h.config = { id: 1 };
        mount('election');
        expect(screen.queryByTestId('call-offices-unread')).toBeNull();
        expect(document.body).toHaveTextContent('No office is filled by election yet.');
    });
});
