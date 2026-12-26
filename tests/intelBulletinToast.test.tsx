import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// The "New intel bulletin" toast says nothing about a bulletin the reader cannot read. The relay (`bulletin_update {
// bulletinId, kind }`) reaches every intel:view holder, cleared or not: a toast on the relay alone told a member below a
// bulletin's level that it exists and when it was raised. The toast now waits for THIS reader's own clearance-gated
// re-read (the live-bulletins slice) to carry the bulletin, and a relay that names no bulletin (a coalesced burst) has
// nothing to check against, so it toasts nothing.
// =============================================================================

const h = vi.hoisted(() => ({
    currentUser: null as Record<string, unknown> | null,
    activeBulletins: [] as Array<{ id: string }>,
    toasts: [] as string[],
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: [], activeBulletins: h.activeBulletins }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: {} }) }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({
        addToast: (title: string) => { h.toasts.push(title); },
        playSound: () => {},
    }),
}));

const NotificationListener = (await import('../components/utility/NotificationListener')).default;

const READER = { id: 5, organizationId: 'org-1', name: 'Reader', role: 'Member', permissions: ['intel:view'] };
const BULLETIN = 'b0000000-0000-4000-8000-00000000c001';
const bulletinToasts = () => h.toasts.filter((t) => t === 'New intel bulletin');

function relay(detail: Record<string, unknown>) {
    act(() => { window.dispatchEvent(new CustomEvent('app:realtime:bulletin-update', { detail })); });
}

beforeEach(() => { h.toasts = []; h.activeBulletins = []; h.currentUser = READER; });
afterEach(cleanup);

describe('the new-bulletin toast waits for the reader\'s own read', () => {
    it('a bulletin the reader\'s read never carries (above their clearance) is never announced', () => {
        const view = render(<NotificationListener />);
        relay({ bulletinId: BULLETIN, kind: 'raised' });
        h.activeBulletins = [{ id: 'b0000000-0000-4000-8000-00000000c0ff' }];
        view.rerender(<NotificationListener />);
        expect(bulletinToasts()).toEqual([]);
    });

    it('a bulletin the reader\'s read carries is announced once, when it lands', () => {
        const view = render(<NotificationListener />);
        relay({ bulletinId: BULLETIN, kind: 'raised' });
        expect(bulletinToasts()).toEqual([]);
        h.activeBulletins = [{ id: BULLETIN }];
        view.rerender(<NotificationListener />);
        expect(bulletinToasts()).toEqual(['New intel bulletin']);
        h.activeBulletins = [{ id: BULLETIN }, { id: 'b0000000-0000-4000-8000-00000000c0ee' }];
        view.rerender(<NotificationListener />);
        expect(bulletinToasts()).toEqual(['New intel bulletin']);
    });

    it('a relay that names no bulletin toasts nothing, whatever lands', () => {
        const view = render(<NotificationListener />);
        relay({ kind: 'raised' });
        relay({});
        h.activeBulletins = [{ id: BULLETIN }];
        view.rerender(<NotificationListener />);
        expect(bulletinToasts()).toEqual([]);
    });

    // intel-verify LOW: the reader is judged through the ladder (permissionSatisfied), so a role holding Manage/Delete Reports
    // or Accept and review intel, which reads Intelligence, hears of a bulletin its read carries as an intel:view holder does.
    it.each([['intel:manage'], ['intel:verify'], ['intel:view:clearance']])('a reader who reads Intelligence through %s is announced to', (perm) => {
        h.currentUser = { ...READER, permissions: [perm] };
        const view = render(<NotificationListener />);
        relay({ bulletinId: BULLETIN, kind: 'raised' });
        h.activeBulletins = [{ id: BULLETIN }];
        view.rerender(<NotificationListener />);
        expect(bulletinToasts()).toEqual(['New intel bulletin']);
    });

    it('a reader without intel:view is never announced to', () => {
        h.currentUser = { ...READER, permissions: ['admin:access', 'request:dispatch'] };
        const view = render(<NotificationListener />);
        relay({ bulletinId: BULLETIN, kind: 'raised' });
        h.activeBulletins = [{ id: BULLETIN }];
        view.rerender(<NotificationListener />);
        expect(bulletinToasts()).toEqual([]);
    });
});
