import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';

// The two Star Comms surfaces: the key form under the Optional Features toggle, and the nets panel
// on Radio Control and the live operation view.

const h = vi.hoisted(() => ({
    rpc: null as unknown as Mock<(...args: any[]) => any>,
    perms: [] as string[],
    features: {} as Record<string, { enabled?: boolean }>,
    toast: null as unknown as Mock<(...args: any[]) => any>,
    confirm: null as unknown as Mock<(...args: any[]) => any>,
    updateFeatures: null as unknown as Mock<(...args: any[]) => any>,
}));
// Stable references, as the real contexts give: the panel re-polls if rpcAction changes identity.
const rpcAction = (...a: unknown[]) => h.rpc(...a);
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction, orgMeta: { features: h.features } }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.includes(p) }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ updateOrgFeatures: h.updateFeatures }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: null, refreshGovernment: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));

import StarCommsNetsPanel from '../components/views/tools/StarCommsNetsPanel';
import StarCommsSettings from '../components/views/admin/StarCommsSettings';
import FeaturesSettingsTab from '../components/views/admin/FeaturesSettingsTab';

const live = (over: object = {}) => ({
    state: 'live', asOf: '2026-12-24T10:00:00.000Z', operationOpen: true, acarsEnabled: true, membersMatched: true,
    nets: [{ uid: 'cmd', name: 'Command', occupancy: 1 }, { uid: 'alpha', name: 'Alpha', occupancy: null }],
    operators: [
        { name: 'Kitty', netUids: ['cmd'], onUnlistedNet: false, transmitting: true, service: false, userId: 7 },
        { name: 'Guest', netUids: [], onUnlistedNet: false, transmitting: false, service: false },
        { name: 'Guest', netUids: [], onUnlistedNet: false, transmitting: false, service: false },
    ],
    ...over,
});
/** Answer each action from a table; an Error is a rejected call. */
function answer(table: Record<string, unknown>) {
    h.rpc = vi.fn(async (action: string) => {
        const out = table[action];
        if (out instanceof Error) throw out;
        return out;
    });
}
const sent = (action: string) => h.rpc.mock.calls.filter(c => c[0] === action).map(c => c[1]);

beforeEach(() => {
    h.perms = ['radio:manage'];
    h.features = { starcomms: { enabled: true } };
    h.toast = vi.fn();
    h.confirm = vi.fn(async () => true);
    h.updateFeatures = vi.fn(async () => undefined);
    answer({ 'starcomms:status': live() });
});
afterEach(() => vi.useRealTimers());

describe('nets panel', () => {
    it('renders nothing and asks nothing when the feature is off or the viewer is not a radio manager', () => {
        h.features = { starcomms: { enabled: false } };
        const off = render(<StarCommsNetsPanel />);
        expect(off.container.innerHTML).toBe('');
        h.features = { starcomms: { enabled: true } };
        h.perms = ['radio:view'];
        const noPerm = render(<StarCommsNetsPanel />);
        expect(noPerm.container.innerHTML).toBe('');
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('shows who is on each net, and who is connected to none', async () => {
        render(<StarCommsNetsPanel />);
        expect(await screen.findByText('Command')).toBeTruthy();
        expect(screen.getByText('Operation open')).toBeTruthy();
        expect(screen.getByText('3 connected')).toBeTruthy();
        expect(screen.getByRole('button', { name: /Kitty/ }).textContent).toContain('Transmitting');
        expect(screen.getByText('Nobody on this net')).toBeTruthy();
        const offNet = screen.getByText('Connected, no net').parentElement!;
        expect(screen.queryByText('On a net not listed here')).toBeNull();
        // Not matched to a member, so listed but not manageable.
        expect(within(offNet).getAllByText('Guest')).toHaveLength(2);
        expect(within(offNet).queryByRole('button')).toBeNull();
    });

    it('does not say "no net" of someone on a net the shard leaves out of its list', async () => {
        answer({ 'starcomms:status': live({ operators: [{ name: 'Rook', netUids: [], onUnlistedNet: true, transmitting: false, service: false }] }) });
        render(<StarCommsNetsPanel />);
        expect(within((await screen.findByText('On a net not listed here')).parentElement!).getByText('Rook')).toBeTruthy();
        expect(screen.queryByText('Connected, no net')).toBeNull();
    });

    it('opens the controls inside the row that was clicked', async () => {
        const both = { name: 'Kitty', netUids: ['cmd', 'alpha'], onUnlistedNet: false, transmitting: false, service: false, userId: 7 };
        answer({ 'starcomms:status': live({ operators: [both] }) });
        render(<StarCommsNetsPanel />);
        const row = (await screen.findByText('Alpha')).parentElement!.parentElement!;
        fireEvent.click(within(row).getByRole('button', { name: 'Kitty' }));
        expect(within(row).getByRole('group', { name: 'Manage Kitty' })).toBeTruthy();
        expect(screen.getAllByRole('group')).toHaveLength(1);
        fireEvent.click(within(row).getByRole('button', { name: 'Kitty' }));
        expect(screen.queryByRole('group')).toBeNull();
    });

    // The live operation view: an open board there pushes Push to Talk off a phone screen.
    it('starts as one line, without reading the shard, where there is no room to spare', async () => {
        render(<StarCommsNetsPanel startHidden />);
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Show Star Comms nets' }));
        expect(await screen.findByText('Command')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
        expect(screen.queryByText('Command')).toBeNull();
    });

    it('adds a member to another net and removes them from one they are on', async () => {
        render(<StarCommsNetsPanel />);
        fireEvent.click(await screen.findByRole('button', { name: /Kitty/ }));
        // Only nets they are not already on are offered.
        expect(within(screen.getByLabelText('Net to add Kitty to')).getAllByRole('option').map(o => o.textContent)).toEqual(['Alpha']);
        fireEvent.click(screen.getByRole('button', { name: 'Add to net' }));
        await waitFor(() => expect(sent('starcomms:assign')).toEqual([{ targetUserId: 7, netUid: 'alpha', mode: 'assign' }]));
        await waitFor(() => expect((screen.getByRole('button', { name: 'Remove from Command' }) as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(screen.getByRole('button', { name: 'Remove from Command' }));
        await waitFor(() => expect(sent('starcomms:assign')[1]).toEqual({ targetUserId: 7, netUid: 'cmd', mode: 'unassign' }));
    });

    it('asks before closing the operation, and does nothing on cancel', async () => {
        h.confirm = vi.fn(async () => false);
        render(<StarCommsNetsPanel />);
        fireEvent.click(await screen.findByRole('button', { name: 'Close operation' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalled());
        expect(sent('starcomms:operation')).toEqual([]);
        h.confirm.mockResolvedValue(true);
        answer({ 'starcomms:status': live({ operationOpen: false }), 'starcomms:operation': { success: true } });
        fireEvent.click(screen.getByRole('button', { name: 'Close operation' }));
        await waitFor(() => expect(sent('starcomms:operation')).toEqual([{ open: false }]));
        // Shown straight away, not at the next poll, and with the success look and sound.
        expect(await screen.findByText('Operation closed')).toBeTruthy();
        expect(h.toast.mock.calls[0][0]).toBe('Operation Closed');
        expect(h.toast.mock.calls[0][2]).toContain('emerald');
    });

    it('sends an alert as routine unless told otherwise, and keeps the text when it fails', async () => {
        answer({ 'starcomms:status': live(), 'starcomms:acars': new Error('Star Comms refused this.') });
        render(<StarCommsNetsPanel />);
        fireEvent.click(await screen.findByRole('button', { name: 'Send alert' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText('Message'), { target: { value: ' Form up ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Send alert' }));
        await waitFor(() => expect(sent('starcomms:acars')).toEqual([{ text: 'Form up', alertType: 'non-emergency' }]));
        // In the dialog: a toast would be under its overlay.
        expect((await within(dialog).findByRole('alert')).textContent).toBe('Star Comms refused this.');
        expect(h.toast).not.toHaveBeenCalled();
        expect((within(screen.getByRole('dialog')).getByLabelText('Message') as HTMLTextAreaElement).value).toBe(' Form up ');
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it.each([
        [{ state: 'unconfigured' }, /no shard key is saved/],
        [{ state: 'unavailable', reason: 'refused' }, /refused our key/],
        [{ state: 'unavailable', reason: 'unreachable' }, /didn’t answer/],
        [live({ operators: null, rosterReason: 'refused', membersMatched: false }), /read:roster permission/],
        [live({ membersMatched: false }), /Couldn’t match operators/],
        [live({ nets: [], operators: [] }), /has no nets yet/],
    ])('says what is wrong: %j', async (status, copy) => {
        answer({ 'starcomms:status': status });
        render(<StarCommsNetsPanel />);
        expect(await screen.findByText(copy)).toBeTruthy();
    });

    it('polls every 15 seconds while visible, and says when what it shows is old', async () => {
        vi.useFakeTimers();
        const view = render(<StarCommsNetsPanel />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(sent('starcomms:status')).toHaveLength(1);
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(sent('starcomms:status')).toHaveLength(1);
        visibility.mockReturnValue('visible');
        await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
        expect(sent('starcomms:status')).toHaveLength(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(sent('starcomms:status')).toHaveLength(2);
        answer({ 'starcomms:status': new Error('offline') });
        await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
        expect(screen.getByText(/Couldn’t refresh. Showing the nets as of/)).toBeTruthy();
        expect(screen.getByText('Command')).toBeTruthy();
        view.unmount();
        const before = h.rpc.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.rpc.mock.calls.length).toBe(before);
        visibility.mockRestore();
    });
});

describe('key form', () => {
    const none = { source: 'none', baseUrl: null, hasKey: false, canEdit: true };
    const saved = { source: 'settings', baseUrl: 'https://shard.example.org', hasKey: true, canEdit: true };
    const field = (name: RegExp) => screen.getByLabelText(name) as HTMLInputElement;

    it('sends the address and key together, then forgets the key', async () => {
        answer({ 'admin:get_starcomms_config': none, 'admin:update_starcomms_config': saved });
        const { container } = render(<StarCommsSettings />);
        await screen.findByLabelText(/Shard address/);
        const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
        expect(field(/Owner API key/).type).toBe('password');
        expect(field(/Owner API key/).autocomplete).toBe('new-password');
        fireEvent.change(field(/Shard address/), { target: { value: 'https://shard.example.org' } });
        expect(save.disabled).toBe(true);
        fireEvent.change(field(/Owner API key/), { target: { value: 'scok_typed_secret' } });
        fireEvent.click(save);
        await waitFor(() => expect(sent('admin:update_starcomms_config')).toEqual([{ baseUrl: 'https://shard.example.org', apiKey: 'scok_typed_secret' }]));
        await waitFor(() => expect(field(/Owner API key/).value).toBe(''));
        expect(screen.getByText('(saved)')).toBeTruthy();
        expect(container.innerHTML).not.toContain('scok_typed_secret');
        // Changing the address alone cannot be submitted.
        fireEvent.change(field(/Shard address/), { target: { value: 'https://other.example.org' } });
        expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('tests the saved connection and reports in plain words', async () => {
        answer({ 'admin:get_starcomms_config': saved, 'starcomms:status': live() });
        render(<StarCommsSettings />);
        fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
        expect(await screen.findByText('Connected: 2 nets, 3 operators online.')).toBeTruthy();
        answer({ 'starcomms:status': { state: 'unavailable', reason: 'address_refused' } });
        fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
        expect(await screen.findByText(/isn’t a public one/)).toBeTruthy();
        // It tests what is saved, so it must not appear to approve an unsaved edit.
        fireEvent.change(field(/Owner API key/), { target: { value: 'scok_new' } });
        expect(screen.queryByText(/isn’t a public one/)).toBeNull();
        expect((screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('removes the key only after confirming', async () => {
        answer({ 'admin:get_starcomms_config': saved, 'admin:clear_starcomms_config': none });
        h.confirm = vi.fn(async () => false);
        render(<StarCommsSettings />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove key' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalled());
        expect(sent('admin:clear_starcomms_config')).toEqual([]);
        h.confirm.mockResolvedValue(true);
        fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
        await waitFor(() => expect(sent('admin:clear_starcomms_config')).toHaveLength(1));
        expect(screen.queryByText('(saved)')).toBeNull();
    });

    it.each([
        ['.env-managed', { source: 'env', baseUrl: 'https://shard.example.org', hasKey: true, canEdit: false }, /Set in this server’s .env file/],
        ['not an Admin', { ...saved, canEdit: false }, /Only an Admin can change/],
        ['undecryptable', { ...saved, hasKey: false, problem: 'decrypt_failed', canEdit: false }, /can’t be decrypted/],
    ])('explains a locked form: %s', async (_what, summary, copy) => {
        answer({ 'admin:get_starcomms_config': summary });
        render(<StarCommsSettings />);
        expect(await screen.findByText(copy)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
        expect(field(/Shard address/).disabled).toBe(true);
    });

    it('says so when the settings cannot be loaded', async () => {
        answer({ 'admin:get_starcomms_config': new Error('no') });
        render(<StarCommsSettings />);
        expect(await screen.findByText(/Couldn’t load the Star Comms settings/)).toBeTruthy();
    });

    it('appears under the Optional Features toggle only while it is on, and turning it off asks first', async () => {
        answer({ 'admin:get_starcomms_config': none });
        h.features = {};
        const off = render(<FeaturesSettingsTab />);
        expect(screen.getByText('Star Comms')).toBeTruthy();
        expect(screen.queryByLabelText(/Shard address/)).toBeNull();
        const toggle = () => screen.getByText('Star Comms').closest('.flex-1')!.querySelector('button')!;
        fireEvent.click(toggle());
        await waitFor(() => expect(h.updateFeatures).toHaveBeenCalledWith({ starcomms: { enabled: true } }));
        expect(h.confirm).not.toHaveBeenCalled();
        off.unmount();

        h.features = { starcomms: { enabled: true } };
        render(<FeaturesSettingsTab />);
        expect(await screen.findByLabelText(/Shard address/)).toBeTruthy();
        fireEvent.click(toggle());
        await waitFor(() => expect(h.updateFeatures).toHaveBeenCalledWith({ starcomms: { enabled: false } }));
        expect(h.confirm.mock.calls[0][0].message).toMatch(/use Remove key before switching off/);
    });
});
