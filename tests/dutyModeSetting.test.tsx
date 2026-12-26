import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// Duty shifts on Admin Console › Modules
// =============================================================================
// How the org uses duty is ONE native radio group of the four modes, each row the mode, what a member does, what
// the org gets and what it demands (Watches' demand in the bad tone). The rules pinned here:
//   - four rows, one group: four radios sharing one name inside the radiogroup named "Duty shifts", the server's
//     mode checked, each radio named by its mode and described by its three texts;
//   - a pick never writes by itself: it opens a confirm, and only the confirm writes, once, through
//     updateBrandingConfig with the picked dutyMode over the SERVER's blob;
//   - a pick that LOWERS the mode and ends something reads `duty_mode_preview` (and only then) and says its facts in
//     words; a preview that fails says Unavailable in words and the admin may still go ahead; Off says who loses the
//     duty control, from the server's count of its holders;
//   - a raise says what the org gets and what it demands, and reads no preview;
//   - hidden for a viewer without admin:config:branding (the write's and the preview's permission);
//   - the quiet-after minutes keep their own form and their meaning (nobody is switched off by them).

const h = vi.hoisted(() => ({
    brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 } as Record<string, unknown>,
    dutyMode: 'availability' as 'off' | 'availability' | 'elements' | 'watches',
    onDutyCount: 3,
    permissions: ['admin:config:branding', 'user:toggle_duty'] as string[],
    updateBrandingConfig: vi.fn(),
    getStateSubset: vi.fn(),
    setActiveView: vi.fn(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.brandingConfig, updateBrandingConfig: h.updateBrandingConfig }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], onDutyCount: h.onDutyCount, dutyMode: h.dutyMode }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, rpcAction: vi.fn(), refreshMainState: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, roleId: 4, permissions: h.permissions }, hasPermission: (p: string) => h.permissions.includes(p) }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset } }));

const { DutySetting: DutyRow } = await import('../components/views/admin/console/modules/moduleSettings');
// The page hands the row the server's count of the duty control's holders (console_modules `duty`): four here.
const DUTY = { permission: 'user:toggle_duty', holders: { state: 'ok' as const, data: 4 } };
const DutySetting = () => <DutyRow duty={DUTY} figures="ok" />;

const PREVIEW = { liveCrews: 2, crewMembers: 5, slotsNext7Days: 14, openGaps: 3 };

const group = () => screen.getByRole('radiogroup', { name: 'Duty shifts' });
const radio = (name: string) => within(group()).getByRole('radio', { name });
const dialog = (): HTMLDialogElement | null => document.querySelector('dialog');
const openDialog = (): HTMLDialogElement => {
    const d = dialog();
    if (!d) throw new Error('no confirm open');
    return d;
};
const lines = (root: ParentNode) => Array.from(root.querySelectorAll('[data-testid="duty-mode-confirm"] p')).map((p) => p.textContent?.trim());

beforeEach(() => {
    h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 };
    h.dutyMode = 'availability';
    h.onDutyCount = 3;
    h.permissions = ['admin:config:branding', 'user:toggle_duty'];
    h.updateBrandingConfig.mockReset().mockResolvedValue(undefined);
    h.getStateSubset.mockReset().mockResolvedValue(PREVIEW);
    h.setActiveView.mockReset();
    h.addToast.mockReset();
});
afterEach(cleanup);

describe('four rows, one radio group (2d)', () => {
    it('the four modes are four radios of one group, in the ladder order, the server’s mode checked', () => {
        render(<DutySetting />);
        const radios = within(group()).getAllByRole('radio');
        expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(['off', 'availability', 'elements', 'watches']);
        expect(new Set(radios.map((r) => (r as HTMLInputElement).name)).size).toBe(1);
        expect(radios.every((r) => r.tagName === 'INPUT' && (r as HTMLInputElement).type === 'radio')).toBe(true);
        expect(radio('Availability')).toBeChecked();
        expect(radio('Off')).not.toBeChecked();
        expect(screen.queryByRole('switch')).toBeNull();
    });

    it('each row says what a member does, what the org gets and what it demands, as its radio’s description', () => {
        render(<DutySetting />);
        expect(radio('Elements')).toHaveAccessibleDescription(
            'The same tap, plus Form a crew or Join Rescue 1 when it matters. '
            + 'Dispatch tasks a crew with a hull and a net instead of guessing who arrived together. '
            + 'Somebody has to form them. Nothing breaks if nobody does: it falls back to availability.',
        );
        expect(radio('Off')).toHaveAccessibleDescription(expect.stringMatching(/Nothing\.$/));
    });

    it('Watches’ demand is drawn in the bad tone, and only Watches’', () => {
        render(<DutySetting />);
        const tones = Array.from(group().querySelectorAll('[data-demand-tone]')).map((el) => el.getAttribute('data-demand-tone'));
        expect(tones).toEqual(['mute', 'ok', 'info', 'bad']);
        const watches = group().querySelector('[data-duty-mode="watches"] [data-demand-tone]') as HTMLElement;
        expect(watches).toHaveClass('text-risk-soft');
        expect(watches).toHaveTextContent('Real work. Somebody publishes the rota and chases the gaps, every week.');
        const avail = group().querySelector('[data-duty-mode="availability"] [data-demand-tone]') as HTMLElement;
        expect(avail).not.toHaveClass('text-risk-soft');
    });

    it('the live now and the door to the roster stay on the row', () => {
        render(<DutySetting />);
        const r = screen.getByRole('region', { name: 'Duty shifts' });
        expect(r.querySelector('[data-setting-now]')).toHaveTextContent('Right now: 3 on duty.');
        fireEvent.click(within(r).getByRole('button', { name: 'Open the duty roster' }));
        expect(h.setActiveView).toHaveBeenCalledWith('roster');
    });

    it('is not drawn for a viewer without admin:config:branding', () => {
        h.permissions = ['admin:config:features', 'user:toggle_duty'];
        render(<DutySetting />);
        expect(screen.queryByRole('region', { name: 'Duty shifts' })).toBeNull();
        expect(screen.queryByRole('radiogroup')).toBeNull();
    });
});

describe('a pick confirms first; only the confirm writes', () => {
    it('a raise says what the org gets and what it demands, reads no preview, and writes the mode over the server blob', async () => {
        render(<DutySetting />);
        fireEvent.click(radio('Watches'));
        const d = openDialog();
        expect(within(d).getByRole('heading', { name: 'Change to Watches: Duty shifts' })).toBeInTheDocument();
        expect(lines(d)).toEqual([
            'Cover you can see a week out, handovers, and who was on when it happened.',
            'Real work. Somebody publishes the rota and chases the gaps, every week.',
        ]);
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
        // The radio stays on the server's mode until the write lands.
        expect(radio('Availability')).toBeChecked();

        fireEvent.click(within(d).getByRole('button', { name: 'Change to Watches' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        expect(h.updateBrandingConfig).toHaveBeenCalledWith({ dutyMode: 'watches' });
        await waitFor(() => expect(dialog()).toBeNull());
    });

    it('off → availability says who gains the duty control', () => {
        h.dutyMode = 'off';
        render(<DutySetting />);
        fireEvent.click(radio('Availability'));
        const d = openDialog();
        expect(lines(d)[0]).toBe('4 people gain the duty control.');
        expect(within(d).getByRole('button', { name: 'Turn on for 4 people' })).toBeInTheDocument();
    });

    it('Keep → nothing is written', () => {
        render(<DutySetting />);
        fireEvent.click(radio('Elements'));
        fireEvent.click(within(openDialog()).getByRole('button', { name: 'Keep Availability' }));
        expect(dialog()).toBeNull();
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
    });

    it('a refused write is said in the question, which stays open (no toast under it); Keep closes it; the radio stays on the server’s mode', async () => {
        h.updateBrandingConfig.mockRejectedValue(new Error('nope'));
        render(<DutySetting />);
        fireEvent.click(radio('Elements'));
        fireEvent.click(within(openDialog()).getByRole('button', { name: 'Change to Elements' }));
        await waitFor(() => expect(within(openDialog()).getByRole('alert')).toHaveTextContent('nope'));
        expect(h.addToast).not.toHaveBeenCalled();
        expect(radio('Availability')).toBeChecked();
        fireEvent.click(within(openDialog()).getByRole('button', { name: 'Keep Availability' }));
        expect(dialog()).toBeNull();
        expect(radio('Availability')).toBeChecked();
        // Asked again, the question opens without the last refusal.
        fireEvent.click(radio('Elements'));
        expect(within(openDialog()).queryByRole('alert')).toBeNull();
    });
});

describe('a lowering says what it ends, from the server’s preview', () => {
    it('watches → availability: the crews, the next week’s watches and their gaps, in words, then writes', async () => {
        h.dutyMode = 'watches';
        render(<DutySetting />);
        fireEvent.click(radio('Availability'));
        const d = openDialog();
        expect(h.getStateSubset).toHaveBeenCalledWith('duty_mode_preview');
        // While the read is out, nothing is claimed and the change cannot be confirmed.
        expect(within(d).getByRole('button', { name: 'Change to Availability' })).toBeDisabled();
        await waitFor(() => expect(lines(d)).toEqual([
            '2 crews stand down.',
            '14 watches in the next week are hidden.',
            '3 open gaps close.',
            'Nothing is deleted.',
        ]));
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
        fireEvent.click(within(d).getByRole('button', { name: 'Change to Availability' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledWith({ dutyMode: 'availability' }));
    });

    it('watches → elements says only what Watches ends; singular facts read singular', async () => {
        h.dutyMode = 'watches';
        h.getStateSubset.mockResolvedValue({ liveCrews: 3, crewMembers: 7, slotsNext7Days: 1, openGaps: 1 });
        render(<DutySetting />);
        fireEvent.click(radio('Elements'));
        const d = openDialog();
        await waitFor(() => expect(lines(d)).toEqual(['1 watch in the next week is hidden.', '1 open gap closes.', 'Nothing is deleted.']));
    });

    it('elements → off: who loses the duty control, the crews standing down, Turn off for the people it reaches', async () => {
        h.dutyMode = 'elements';
        h.getStateSubset.mockResolvedValue({ liveCrews: 1, crewMembers: 3, slotsNext7Days: 0, openGaps: 0 });
        render(<DutySetting />);
        fireEvent.click(radio('Off'));
        const d = openDialog();
        expect(within(d).getByRole('heading', { name: 'Turn off: Duty shifts' })).toBeInTheDocument();
        await waitFor(() => expect(lines(d)).toEqual(['4 people lose the duty control.', '1 crew stands down.', 'Nothing is deleted.']));
        fireEvent.click(within(d).getByRole('button', { name: 'Turn off for 4 people' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledWith({ dutyMode: 'off' }));
    });

    it('availability → off ends nothing the preview counts: no read, and the loss said', () => {
        render(<DutySetting />);
        fireEvent.click(radio('Off'));
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(lines(openDialog())).toEqual(['4 people lose the duty control.', 'Nothing is deleted.']);
    });

    it('a preview the server could not count says Unavailable in words, and the admin may still go ahead', async () => {
        h.dutyMode = 'elements';
        h.getStateSubset.mockResolvedValue({ unavailable: true });
        render(<DutySetting />);
        fireEvent.click(radio('Availability'));
        const d = openDialog();
        await waitFor(() => expect(within(d).getByRole('status')).toHaveTextContent('Unavailable'));
        expect(within(d).getByRole('status')).toHaveTextContent('What this ends couldn’t be counted. Nothing is deleted.');
        expect(d).not.toHaveTextContent(/crews? stands? down/);
        fireEvent.click(within(d).getByRole('button', { name: 'Change to Availability' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledWith({ dutyMode: 'availability' }));
    });

    it('a preview read that fails (or answers something else) is Unavailable too, never a zero', async () => {
        h.dutyMode = 'watches';
        h.getStateSubset.mockRejectedValue(new Error('offline'));
        render(<DutySetting />);
        fireEvent.click(radio('Off'));
        const d = openDialog();
        await waitFor(() => expect(within(d).getByRole('status')).toHaveTextContent('Unavailable'));
        expect(d).not.toHaveTextContent(/\b0\b/);
        cleanup();
        h.getStateSubset.mockReset().mockResolvedValue({ liveCrews: 'two' });
        render(<DutySetting />);
        fireEvent.click(radio('Availability'));
        await waitFor(() => expect(within(openDialog()).getByRole('status')).toHaveTextContent('Unavailable'));
    });
});

describe('Quiet after (minutes) — the inactivity threshold, not a shift length', () => {
    // The number saves itself on Enter or leaving the box, once it is a whole number in range; anything else is refused in
    // words and never sent; the line under it says where the save stands; no toast.
    it('takes a whole number from 5 to 720 and saves it on leaving the box; anything else is refused in words and never sent', async () => {
        render(<DutySetting />);
        const input = screen.getByLabelText('Quiet after (minutes)');
        expect(input).toHaveAttribute('id', 'dutyTimeoutMinutes');
        expect(input).toHaveValue('30');
        expect(document.body.textContent).toMatch(/Nobody is taken off duty by it\./);
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
        for (const v of ['4', '721', '12.5', 'abc']) {
            fireEvent.change(input, { target: { value: v } });
            fireEvent.blur(input);
            expect(screen.getByText('Enter a whole number from 5 to 720')).toBeInTheDocument();
        }
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: '45' } });
        // Typing alone sends nothing: a number goes on Enter or leaving.
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
        await act(async () => { fireEvent.blur(input); });
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        expect(h.updateBrandingConfig).toHaveBeenCalledWith({ dutyTimeoutMinutes: 45 });
        expect(screen.queryByText('Enter a whole number from 5 to 720')).toBeNull();
        await waitFor(() => expect(screen.getByText(/^Saved/)).toBeInTheDocument());
        expect(h.addToast).not.toHaveBeenCalled();
        expect(dialog()).toBeNull();
    });

    it("a refused save says Not saved in the server's words with Try again beside the box; no toast", async () => {
        h.updateBrandingConfig.mockRejectedValueOnce(new Error('Settings are locked.'));
        render(<DutySetting />);
        const input = screen.getByLabelText('Quiet after (minutes)');
        fireEvent.change(input, { target: { value: '60' } });
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        const line = await screen.findByText(/Not saved\. Settings are locked\./);
        expect(line.closest('[role="alert"]')).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(input).toHaveValue('60');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // Lane 8 review (ui-behaviour 1): a box that unmounts sends what it holds, so the send reads the blob as it stands then.
    it('a minute count held when another admin turns shifts off goes with its box, unsent; their mode stays off', async () => {
        h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30, dutyMode: 'availability' };
        const { rerender } = render(<DutySetting />);
        // Typed, not committed: no Enter, the box keeps focus.
        fireEvent.change(screen.getByLabelText('Quiet after (minutes)'), { target: { value: '45' } });
        h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30, dutyMode: 'off' };
        h.dutyMode = 'off';
        await act(async () => { rerender(<DutySetting />); });
        expect(screen.queryByLabelText('Quiet after (minutes)')).toBeNull();
        await act(async () => { await Promise.resolve(); });
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
    });

    it('a minute count held as the page closes is sent alone (the server merges it): a rename landed meanwhile is never carried back', async () => {
        h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30, dutyMode: 'availability' };
        const { rerender, unmount } = render(<DutySetting />);
        fireEvent.change(screen.getByLabelText('Quiet after (minutes)'), { target: { value: '45' } });
        // Another admin renames the org meanwhile; the settings read lands.
        h.brandingConfig = { name: 'Lyra Rescue', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30, dutyMode: 'availability' };
        await act(async () => { rerender(<DutySetting />); });
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
        await act(async () => { unmount(); });
        expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1);
        expect(h.updateBrandingConfig).toHaveBeenCalledWith({ dutyTimeoutMinutes: 45 });
    });

    // A mode confirmed while the minutes save is still out carries the minutes sent with it, so whichever lands second
    // keeps them.
    it('a mode confirmed while the minutes save is out carries the minutes sent, not the blob as rendered', async () => {
        h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30, dutyMode: 'availability' };
        let release: () => void = () => undefined;
        h.updateBrandingConfig.mockReset()
            .mockImplementationOnce(() => new Promise<void>((r) => { release = r; }))
            .mockResolvedValue(undefined);
        render(<DutySetting />);
        const input = screen.getByLabelText('Quiet after (minutes)');
        fireEvent.change(input, { target: { value: '45' } });
        // Leaving the box for a mode sends the minutes; that save (the write and its read) is still out.
        await act(async () => { fireEvent.blur(input); });
        expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1);
        fireEvent.click(radio('Watches'));
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Change to Watches' })); });
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(2));
        expect(h.updateBrandingConfig.mock.calls[1][0]).toEqual({ dutyTimeoutMinutes: 45, dutyMode: 'watches' });
        await act(async () => { release(); });
    });

    it('a refused minutes save is not sent on with the next mode', async () => {
        h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30, dutyMode: 'availability' };
        h.updateBrandingConfig.mockRejectedValueOnce(new Error('Settings are locked.'));
        render(<DutySetting />);
        const input = screen.getByLabelText('Quiet after (minutes)');
        fireEvent.change(input, { target: { value: '45' } });
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        await screen.findByText(/Not saved\. Settings are locked\./);
        fireEvent.click(radio('Watches'));
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Change to Watches' })); });
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(2));
        expect(h.updateBrandingConfig.mock.calls[1][0]).toEqual({ dutyMode: 'watches' });
    });

    it('once a read lands after the minutes save, the mode is sent alone (another admin’s minutes stand)', async () => {
        h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30, dutyMode: 'availability' };
        const { rerender } = render(<DutySetting />);
        const input = screen.getByLabelText('Quiet after (minutes)');
        fireEvent.change(input, { target: { value: '45' } });
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        // The read after it carries another admin's later 60.
        h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 60, dutyMode: 'availability' };
        await act(async () => { rerender(<DutySetting />); });
        fireEvent.click(radio('Watches'));
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Change to Watches' })); });
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(2));
        expect(h.updateBrandingConfig.mock.calls[1][0]).toEqual({ dutyMode: 'watches' });
    });

    it('mode off: the quiet time is not offered and nothing claims anyone is on duty', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 0;
        render(<DutySetting />);
        expect(radio('Off')).toBeChecked();
        expect(screen.getByRole('region', { name: 'Duty shifts' })).not.toHaveTextContent(/on duty\./);
        expect(screen.queryByLabelText('Quiet after (minutes)')).toBeNull();
    });
});
