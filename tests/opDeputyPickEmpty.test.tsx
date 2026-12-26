import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// The Operations sweep: the two deputy pickers (Create operation's When step, Administer's RUN deputies) filter the
// org's roster by the server's eligible list. A roster still on its way, or one that could not be read, is never
// "Nobody matches.": it says so; only a read roster that leaves nobody to offer reads as nobody.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    update: vi.fn(),
    members: [] as Array<{ id: number; name: string }>,
    rosterState: 'loaded' as 'pending' | 'loaded' | 'missing',
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'Europe/London', dateFormat: 'iso_24h' } }),
}));

vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => ({ alliancePartners: { for: 'joint_ops', partners: [] } }), getOperation: vi.fn() } }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { clientRoleId: 1, features: { alliances: { enabled: false } } } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Rhea Voss', organizationId: 'org-1' }, hasPermission: () => true }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operationTemplates: [], createOperation: vi.fn(), operations: [], updateOperationDetails: h.update, deleteOperation: vi.fn(),
        extractTemplateFromOperation: vi.fn(), createOperationTemplate: vi.fn(), grantRun: vi.fn(), revokeRun: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), viewOperationDetails: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ securityClearances: [], limitingMarkers: [], members: h.members, rosterState: h.rosterState }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: {} }) }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <input aria-label="Where" value={value} onChange={(e) => onChange(e.target.value)} />,
}));

import CreateOperationView from '../components/views/operations/create/CreateOperationView';
import AdministerDialog from '../components/views/operations/shell/AdministerDialog';
import type { HydratedOperation } from '../types';

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => (action.startsWith('operation:get_eligible_') ? { deputy: [6], saturated: false } : {}));
    h.members = [];
    h.rosterState = 'loaded';
    h.update.mockReset();
    h.update.mockResolvedValue({ id: 'op-1' });
});
afterEach(() => cleanup());

async function openCreatePicker(): Promise<HTMLElement> {
    await act(async () => { render(<CreateOperationView />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /From scratch/ })); });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'OP LANTERN' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Next/ })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '+ Deputy' })); });
    return screen.findByRole('dialog', { name: 'Add a deputy' });
}

const OP = {
    id: 'op-1', name: 'IRON TIDE', status: 'Scheduled', organizationId: 'org-1', ownerId: 5, participants: [], log: [], alliedOrgs: [], runDeputies: [],
} as unknown as HydratedOperation;
const ABILITIES = { host: true, concluded: false, editSettings: true, staff: true } as never;

async function openAdministerPicker(): Promise<HTMLElement> {
    await act(async () => { render(<AdministerDialog operation={OP} abilities={ABILITIES} onClose={() => undefined} onDeleted={() => undefined} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add a deputy' })); });
    return screen.findByRole('dialog', { name: 'Add a deputy' });
}

describe.each([
    ['Create operation', openCreatePicker],
    ['Administer', openAdministerPicker],
])('%s: the deputy picker over a roster it does not hold', (_name, open) => {
    it('a roster still on its way reads as loading, never "Nobody matches."', async () => {
        h.rosterState = 'pending';
        const picker = await open();
        expect(await within(picker).findByRole('status', { name: 'Loading the members' })).toHaveAttribute('data-testid', 'member-pick-loading');
        expect(within(picker).queryByText(/Nobody/)).toBeNull();
    });

    it('a roster that could not be read says so, never "Nobody matches."', async () => {
        h.rosterState = 'missing';
        const picker = await open();
        expect(await within(picker).findByRole('alert')).toHaveTextContent("Couldn't read the members.");
        expect(within(picker).queryByText(/Nobody/)).toBeNull();
    });

    it('a read roster offers the eligible member; with nobody left it says nobody, and a search that misses says so', async () => {
        h.members = [{ id: 5, name: 'Rhea Voss' }, { id: 6, name: 'Kael Drexler' }, { id: 7, name: 'Ivo Marsh' }];
        const picker = await open();
        expect(await within(picker).findByRole('button', { name: /Kael Drexler/ })).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /Ivo Marsh/ })).toBeNull();
        fireEvent.change(within(picker).getByRole('searchbox', { name: 'Find a member' }), { target: { value: 'zzz' } });
        expect(within(picker).getByTestId('member-pick-none')).toHaveTextContent('Nobody matches.');
    });

    it('a read roster with nobody eligible names it plainly', async () => {
        h.members = [{ id: 5, name: 'Rhea Voss' }, { id: 7, name: 'Ivo Marsh' }];
        const picker = await open();
        expect(await within(picker).findByTestId('member-pick-none')).toHaveTextContent('Nobody else can be a deputy.');
    });
});

describe('Administer, Who can see it: what Discord could not be kept in step with (review fix 2026-11-21)', () => {
    const saveVisibility = async () => {
        await act(async () => { render(<AdministerDialog operation={OP} abilities={ABILITIES} onClose={() => undefined} onDeleted={() => undefined} />); });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save who can see it' })); });
        return screen.findByTestId('admin-visibility-note');
    };

    it('the op channel not renamed, or not taken away for PIN: Saved, and the words with it', async () => {
        h.update.mockResolvedValue({ id: 'op-1', discordChannelFailed: "The Discord channel couldn't be taken away. Check Connections." });
        const note = await saveVisibility();
        expect(note).toHaveTextContent("Saved. The Discord channel couldn't be taken away. Check Connections.");
        expect(note).toHaveClass('text-warn');
    });

    // A raise takes the uncleared off the roster, and whoever raised it is told how many.
    it('a raise that took members off the roster says how many under Saved, in the warn tone', async () => {
        h.update.mockResolvedValue({ rosterDropped: 2, rosterUnchecked: 0, rosterDropWords: '2 members no longer cleared were taken off the roster.' });
        const note = await saveVisibility();
        expect(note).toHaveTextContent('Saved. 2 members no longer cleared were taken off the roster.');
        expect(note).toHaveClass('text-warn');
    });

    it('nothing to say about Discord: Saved', async () => {
        const note = await saveVisibility();
        expect(note).toHaveTextContent(/^Saved\.$/);
        expect(note).toHaveClass('text-ok');
    });
});
