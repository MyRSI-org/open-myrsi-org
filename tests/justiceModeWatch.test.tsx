import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

// The console's Justice mode setting re-reads its own answer when the government bundle's justiceMode moves (another admin's
// change, through the structure relay). The bundle is lazy: a signal re-reads it only while a screen that shows it holds a
// watch, so the setting holds one while drawn, on the bundle's own read permission (gov:view), and lets it go when it leaves.

const h = vi.hoisted(() => ({ perms: new Set<string>() }));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentConfig: { justiceMode: 'off' }, refreshGovernment: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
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

const { default: JusticeModeSetting } = await import('../components/views/admin/console/modules/JusticeModeSetting');
const { SubsetWatchContext } = await import('../contexts/useWatchSubset');
const { countingWatch } = await import('./helpers/countingWatch');

afterEach(() => { cleanup(); h.perms.clear(); });

describe('the Justice mode setting follows the government bundle while drawn', () => {
    it('holds a government watch for a gov:view holder while mounted and releases it on unmount', () => {
        h.perms = new Set(['gov:admin', 'gov:view']);
        const w = countingWatch();
        const view = render(<SubsetWatchContext value={w.watch}><JusticeModeSetting /></SubsetWatchContext>);
        expect(view.getByTestId('justice-mode-setting')).toBeInTheDocument();
        expect(w.held('government')).toBe(1);
        view.unmount();
        expect(w.held('government')).toBe(0);
    });

    it('holds none without gov:view (the bundle would refuse the read)', () => {
        h.perms = new Set(['gov:admin']);
        const w = countingWatch();
        render(<SubsetWatchContext value={w.watch}><JusticeModeSetting /></SubsetWatchContext>);
        expect(w.held('government')).toBe(0);
    });
});
