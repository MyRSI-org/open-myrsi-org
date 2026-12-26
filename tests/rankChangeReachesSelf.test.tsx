import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, waitFor } from '@testing-library/react';

// A rank given a new insignia (or a new name) reaches the signed-in member's own copy of themselves, which the avatar menu
// draws, from the roster refresh the change asks for: the member's rank id has not moved, so an id comparison missed it.
const h = vi.hoisted(() => ({
    roster: [] as Array<Record<string, unknown>>,
    detail: [] as number[],
    set: null as null | ((rows: Array<Record<string, unknown>>) => void),
    ui: { setIsTogglingDuty: () => undefined, addToast: () => undefined, playSound: () => undefined, setOperationAlert: () => undefined },
    requests: { registerRefreshUser: () => () => undefined },
    notification: { addToast: () => undefined, confirm: async () => true },
    members: { refreshDuty: async () => undefined },
    base: { setStateFromData: () => undefined, discordConfig: { clientId: 'c' }, brandingConfig: {} },
}));
const fetchUserDetail = async (id: number) => { h.detail.push(id); return null; };

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), { channels: [] }));
const me = (rank: Record<string, unknown>) => ({ id: 5, name: 'Me', avatarUrl: '', roleId: 3, role: 'Member', permissions: [], timezone: 'UTC', rank });
const HELD = { id: 21, name: 'Captain', iconUrl: 'https://art.example.org/old.webp', sortOrder: 10 };
vi.mock('../services/apiService', () => ({
    default: { rpc: async () => ({ data: null }), getStateSubset: async () => ({}), getInitialState: async () => ({ currentUser: me(HELD) }) },
}));
vi.mock('../contexts/DataContext', async () => {
    const { useState, useMemo } = await import('react');
    return { useData: () => {
        const [allUsers, setAllUsers] = useState(h.roster);
        h.set = setAllUsers;
        return useMemo(() => ({ ...h.base, allUsers, fetchUserDetail }), [allUsers]);
    } };
});
vi.mock('../contexts/UIContext', () => ({ useUI: () => h.ui }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => h.requests }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));

const { DataCoreProvider } = await import('../contexts/DataCoreContext');
const { SessionProvider, useSession } = await import('../contexts/SessionContext');
let session: ReturnType<typeof useSession>;
const Probe: React.FC = () => { const v = useSession(); React.useEffect(() => { session = v; }, [v]); return null; };
const land = async (rank: Record<string, unknown>) => { await act(async () => { h.set?.([me(rank)]); }); };

beforeEach(async () => {
    h.roster = [me(HELD)];
    h.detail = [];
    render(<DataCoreProvider><SessionProvider><Probe /></SessionProvider></DataCoreProvider>);
    await waitFor(() => expect(session.currentUser?.id).toBe(5));
    await act(async () => undefined);
});
afterEach(cleanup);

describe('a changed rank reaches the member who holds it', () => {
    it('a new insignia, a removed one and a new name, the rank id unmoved', async () => {
        await land({ ...HELD, iconUrl: 'https://art.example.org/new.webp' });
        await waitFor(() => expect(session.currentUser?.rank?.iconUrl).toBe('https://art.example.org/new.webp'));
        await land({ ...HELD, iconUrl: '' });
        await waitFor(() => expect(session.currentUser?.rank?.iconUrl).toBe(''));
        await land({ ...HELD, iconUrl: '', name: 'Group Captain' });
        await waitFor(() => expect(session.currentUser?.rank?.name).toBe('Group Captain'));
        // Each change is taken once: the copy then agrees with the roster.
        expect(h.detail).toEqual([5, 5, 5]);
    });

    it('a roster refresh that changed nothing reads nothing', async () => {
        await land({ ...HELD });
        expect(h.detail).toEqual([]);
    });
});
