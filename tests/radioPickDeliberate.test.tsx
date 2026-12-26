import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';

// The two console radio groups whose pick asks first (recorded item: they confirmed on every arrow-key step, so a
// keyboard could not get past the first neighbour). The browser's arrow key checks the next radio and fires its change;
// jsdom has no arrow navigation, so a step is drawn as the browser makes it: the key down on the focused radio, then the
// next radio checked (a click event, which React reads as the change). An arrow only moves; Space or a click picks.

const h = vi.hoisted(() => ({ rpcAction: vi.fn(), addToast: vi.fn(), getStateSubset: vi.fn() }));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentConfig: { justiceMode: 'off' }, refreshGovernment: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../components/views/admin/console/shell/useConsoleRead', () => ({
    useConsoleRead: () => ({
        read: {
            status: 'ok',
            data: {
                mode: 'off', hearsRemoval: false, saved: true,
                offices: { state: 'ok', data: [] }, judges: { state: 'ok', data: 0 }, openCases: { state: 'ok', data: 0 },
            },
        },
        retry: vi.fn(),
    }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: {}, updateBrandingConfig: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ onDutyCount: 0, dutyMode: 'off', dutyUnknown: false }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => false }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset } }));

const { default: JusticeModeSetting } = await import('../components/views/admin/console/modules/JusticeModeSetting');
const { DutySetting } = await import('../components/views/admin/console/modules/moduleSettings');

afterEach(() => { cleanup(); });

const radios = (container: HTMLElement) => [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
/** One arrow step as the browser takes it: the key on the focused radio, then the next one checked. */
const arrowTo = (from: HTMLInputElement, to: HTMLInputElement) => {
    fireEvent.keyDown(from, { key: 'ArrowDown' });
    fireEvent.click(to);
};
const spaceOn = (radio: HTMLInputElement) => {
    fireEvent.keyDown(radio, { key: ' ' });
    fireEvent.click(radio);
};

describe('Justice mode: an arrow moves, Space or a click picks', () => {
    it('arrowing over Tribunal to Court asks nothing; Space on Court asks about Court', () => {
        const { container } = render(<JusticeModeSetting />);
        const [off, tribunal, court] = radios(container);
        arrowTo(off, tribunal);
        expect(screen.queryByTestId('justice-mode-confirm-body')).toBeNull();
        arrowTo(tribunal, court);
        expect(screen.queryByTestId('justice-mode-confirm-body')).toBeNull();
        spaceOn(court);
        expect(screen.getByTestId('justice-mode-confirm')).toHaveTextContent(/court/i);
    });

    it('a pointer pick asks at once, even after an arrow that moved nothing (a key the browser kept)', () => {
        const { container } = render(<JusticeModeSetting />);
        const [off, , court] = radios(container);
        fireEvent.keyDown(off, { key: 'ArrowUp' });
        fireEvent.pointerDown(court);
        fireEvent.click(court);
        expect(screen.getByTestId('justice-mode-confirm')).toHaveTextContent(/court/i);
    });
});

describe('Duty shifts: an arrow moves, Space or a click picks', () => {
    it('arrowing through the modes asks nothing; Space on Watches asks about Watches', () => {
        const { container } = render(<DutySetting duty={undefined} figures="loading" />);
        const group = radios(container);
        expect(group).toHaveLength(4);
        arrowTo(group[0], group[1]);
        arrowTo(group[1], group[2]);
        arrowTo(group[2], group[3]);
        expect(screen.queryByTestId('duty-mode-confirm')).toBeNull();
        spaceOn(group[3]);
        expect(screen.getByTestId('duty-mode-confirm')).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toHaveTextContent(/watches/i);
    });
});
