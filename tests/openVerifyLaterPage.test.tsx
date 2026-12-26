// "Verify later" on the page that watches for the code, and the page that proves the first admin's handle afterwards.
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearHandleChangeDismissal, isHandleChangeDismissed } from '../lib/handleChangeDismiss';

const h = vi.hoisted(() => ({ pending: null as Record<string, unknown> | null, currentUser: null as Record<string, unknown> | null, setup: vi.fn() }));
vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({
        pendingUser: h.pending, currentUser: h.currentUser, login: vi.fn(), logout: vi.fn(), claimOrg: vi.fn(), claimAdminAccount: vi.fn(), setPendingHandle: vi.fn(),
        checkRsi: async () => ({ status: 'code_absent', checkedAt: 'x' }), checkRsiUpdate: async () => ({ status: 'code_absent', checkedAt: 'x' }),
        verifyRsiHandleUpdate: vi.fn(), cancelRsiHandleUpdate: vi.fn(), handleNewUserSetup: h.setup,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Rescue', iconUrl: '' }, discordConfig: { clientId: '1' }, themeConfig: { enabled: false } }) }));
const { default: OnboardingWizard } = await import('../components/views/onboarding/OnboardingWizard');
const { default: HandleChangeJourney } = await import('../components/views/onboarding/HandleChangeJourney');

const pending = (more: object) => ({ discordId: '1', name: 'mira', avatarUrl: '', rsiVerificationCode: 'RSI-7K4QBX2N1234', rsiCodeToken: 't', rsiHandle: 'Mira', exp: Date.now() + 3_600_000, ...more });
const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
beforeEach(() => { sessionStorage.clear(); clearHandleChangeDismissal(); h.currentUser = null; h.setup.mockReset(); });
afterEach(() => { clearHandleChangeDismissal(); });

it('the first admin finishes without RSI, and is not asked again in this tab', async () => {
    h.pending = pending({ isAdminSetup: true, claimed: true, adminSetupToken: 'proof' });
    h.setup.mockResolvedValue(undefined);
    render(<OnboardingWizard journey="founding" />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Verify later' }));
    await settle();
    expect(h.setup).toHaveBeenCalledExactlyOnceWith('Mira', true);
    expect(isHandleChangeDismissed()).toBe(true);
});
it('a refusal is said, and the page to prove it is not put away', async () => {
    h.pending = pending({ isAdminSetup: true, claimed: true, adminSetupToken: 'proof' });
    h.setup.mockRejectedValue(new Error('Somebody else has that handle.'));
    render(<OnboardingWizard journey="founding" />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Verify later' }));
    await settle();
    expect(screen.getByText('Somebody else has that handle.')).toBeInTheDocument();
    expect(isHandleChangeDismissed()).toBe(false);
});
it('a member who joins is never offered it', async () => {
    h.pending = pending({ isAdminSetup: false });
    render(<OnboardingWizard journey="member" />);
    await settle();
    expect(screen.queryByRole('button', { name: 'Verify later' })).toBeNull();
});
it('at the next visit the page asks for the proof of the one handle, with no change to cancel', async () => {
    h.currentUser = { id: 1, name: 'mira', avatarUrl: '', rsiHandle: 'Mira', rsiHandlePending: 'Mira', rsiVerificationCode: 'RSI-7K4QBX2N1234' };
    render(<HandleChangeJourney />);
    await settle();
    expect(screen.getByTestId('change-pending-chip')).toHaveTextContent('HANDLE NOT PROVEN');
    expect(screen.queryByTestId('cancel-change')).toBeNull();
});
