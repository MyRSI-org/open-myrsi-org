import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { PendingIdentity } from '../lib/pendingIdentity';
import type { ClaimOrgResult, RsiCheckResult } from '../services/apiService';
import { SETUP_STEPS, MEMBER_STEPS } from '../components/views/onboarding/setup/setupTypes';

// =============================================================================
// The onboarding wizard, driven through the DOM against mocked Session/Config hooks and
// fake timers. Pinned.
//   - the MEMBER journey: the four-step rail with DISCORD done and RSI HANDLE current; the
//     handle card greys CONTINUE for a bad shape and records the handle; VERIFY's rail and
//     eyebrow; the strip's honest states from a mocked probe (watching / handle_not_found /
//     rsi_unreachable / code_absent past the threshold); found → finalize ONCE with the handle;
//     EDIT returns to the handle card with the handle prefilled;
//   - the FOUNDING journey: six steps, CLAIM first and current, UNCLAIMED ORG in the header on
//     platform tokens (no org theme); the claim card's three phases (no identity + no clientId →
//     the banner and no OAuth start; no identity + clientId → the Discord button starts OAuth;
//     an identity → the code field); a refusal as data — `invalid` turns the attempts line risk
//     and counts down, any other reason is the server's sentence in a banner; success moves the
//     rail on and the header wears the org with CLAIMED;
//   - a 403 from the probe is the token dying, not a state of RSI: the watching stops and the
//     card offers a fresh sign-in; a 429 is us waiting — no error line, no attempt counted;
//   - the claim's facts row says what the server has SAID: the rule before a miss, the server's
//     count after one, no number at all on the signed-in org:claim path; a 403 on the claim is the
//     session dying (a fresh sign-in, no owner sentence); a throttle is a neutral "didn't go through";
//   - the found strip SURVIVES the finalize's pendingUser→null render (the founding journey is
//     re-rendered with a session and needsSetup still true until the authed bundle lands);
//   - the ROUTE-SWAP harness: flipping `journey` mid-flight remounts — nothing typed bleeds.
// =============================================================================

const h = vi.hoisted(() => ({
    pending: null as PendingIdentity | null,
    currentUser: null as null | { id: number; name: string; avatarUrl: string },
    login: vi.fn(),
    logout: vi.fn(),
    claimOrg: vi.fn<(code: string) => Promise<ClaimOrgResult>>(),
    claimAdminAccount: vi.fn<(code: string) => Promise<void>>(),
    checkRsi: vi.fn<(handle: string) => Promise<RsiCheckResult>>(),
    setPendingHandle: vi.fn<(handle: string) => void>(),
    handleNewUserSetup: vi.fn<(handle: string) => Promise<void>>(),
    branding: { name: 'Jim’s Rescue', iconUrl: '' } as { name: string; iconUrl: string },
    discord: { clientId: '123' } as { clientId?: string },
    theme: { enabled: false } as { enabled: boolean; accent?: string; surface?: 'dark' | 'light' },
    /** lib/themeGround.ts DASHBOARD_LIGHT_LIVE: true (live, the shipped state) unless a test sets it false (the held branch). */
    dashboardLight: true,
}));
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return h.dashboardLight; } };
});

vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({
        pendingUser: h.pending,
        currentUser: h.currentUser,
        login: h.login,
        logout: h.logout,
        claimOrg: h.claimOrg,
        claimAdminAccount: h.claimAdminAccount,
        checkRsi: h.checkRsi,
        setPendingHandle: h.setPendingHandle,
        handleNewUserSetup: h.handleNewUserSetup,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.branding, discordConfig: h.discord, themeConfig: h.theme }),
}));

const OnboardingWizard = (await import('../components/views/onboarding/OnboardingWizard')).default;

const T0 = 1_800_000_000_000;

const identity = (extra: Partial<PendingIdentity> = {}): PendingIdentity => ({
    discordId: '1234567890',
    name: 'mira.vaunt',
    avatarUrl: '',
    rsiVerificationCode: 'RSI-7K4QBX2N1234',
    rsiCodeToken: 'signed.token',
    isAdminSetup: false,
    exp: T0 + 3_600_000,
    ...extra,
});

const railSteps = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem');
const railState = (name: string) => railSteps(name).map((li) => li.getAttribute('data-state'));
const stripState = () => screen.getByTestId('watch-strip').getAttribute('data-strip-state');
const tick = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    h.pending = null;
    h.currentUser = null;
    h.branding = { name: 'Jim’s Rescue', iconUrl: '' };
    h.discord = { clientId: '123' };
    h.theme = { enabled: false };
    h.dashboardLight = true;
    h.login.mockReset();
    h.logout.mockReset();
    h.claimOrg.mockReset();
    h.claimAdminAccount.mockReset();
    h.checkRsi.mockReset();
    h.checkRsi.mockResolvedValue({ status: 'code_absent', checkedAt: 'x' });
    h.setPendingHandle.mockReset();
    // The mocked Session records the handle the way the real one does, so VERIFY reads it back.
    h.setPendingHandle.mockImplementation((handle) => { if (h.pending) h.pending = { ...h.pending, rsiHandle: handle }; });
    h.handleNewUserSetup.mockReset();
    h.handleNewUserSetup.mockResolvedValue();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('the member journey — RSI HANDLE', () => {
    it("were the switch false (held), the body is dark for every member, so the arrival wears the org's ground on its own root, as before", () => {
        h.dashboardLight = false;
        h.theme = { enabled: true, accent: '#f0b429', surface: 'light' };
        h.pending = identity();
        render(<OnboardingWizard journey="member" />);
        const root = screen.getByTestId('wizard-shell');
        expect(root.getAttribute('data-ground')).toBe('light');
        expect(root.style.getPropertyValue('--sf-brand')).toMatch(/^oklch\(/);
    });

    it("declares no ground of its own: it is on the body's (the org's before a session, TenantSurface), whatever the theme", () => {
        h.dashboardLight = true;
        h.theme = { enabled: true, accent: '#f0b429', surface: 'light' };
        h.pending = identity();
        render(<OnboardingWizard journey="member" />);
        const root = screen.getByTestId('wizard-shell');
        expect(root.hasAttribute('data-ground')).toBe(false);
        expect(root.getAttribute('style')).toBeNull();
    });

    it('draws the four-step rail with DISCORD done and RSI HANDLE current, the org in the header, STEP 2 OF 4', () => {
        h.pending = identity();
        render(<OnboardingWizard journey="member" />);
        expect(railSteps('Your arrival')).toHaveLength(MEMBER_STEPS.length);
        expect(railState('Your arrival')).toEqual(['done', 'current', 'pending', 'pending']);
        expect(screen.getByTestId('wizard-org-name')).toHaveTextContent('Jim’s Rescue');
        expect(screen.getByTestId('wizard-plate').getAttribute('data-plate')).toBe('org');
        expect(screen.getByTestId('wizard-identity')).toHaveTextContent('mira.vaunt');
        expect(screen.getByText('STEP 2 OF 4')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'What’s your RSI handle?' })).toBeInTheDocument();
        expect(screen.getByText(/records who’s who by RSI handle/)).toHaveTextContent('Jim’s Rescue records who’s who');
        expect(screen.getByText('SEEN BY THIS ORG, AND BY PARTNERS IT SHARES WITH')).toBeInTheDocument();
        expect(screen.queryByTestId('wizard-claimed-chip')).toBeNull();
    });

    it('CONTINUE is greyed until the handle has the server’s shape; a bad shape says so; @ and spaces are forgiven', () => {
        h.pending = identity();
        render(<OnboardingWizard journey="member" />);
        const input = screen.getByLabelText(/^RSI handle/i);
        const go = screen.getByRole('button', { name: /continue/i });
        expect(go).toBeDisabled();
        fireEvent.change(input, { target: { value: 'Mira Vaunt' } });
        expect(go).toBeDisabled();
        expect(screen.getByRole('alert')).toHaveTextContent(/letters, numbers, underscores and hyphens/);
        fireEvent.change(input, { target: { value: ' @MiraVaunt ' } });
        expect(go).toBeEnabled();
        fireEvent.click(go);
        expect(h.setPendingHandle).toHaveBeenCalledWith('MiraVaunt');
    });

    it('SIGN OUT in the header is the session’s logout', () => {
        h.pending = identity();
        render(<OnboardingWizard journey="member" />);
        fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
        expect(h.logout).toHaveBeenCalledTimes(1);
    });
});

describe('the member journey — VERIFY', () => {
    it('moves to VERIFY with the rail advanced, the LINKING chip, the code, the new-tab deep link and the watching strip', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        render(<OnboardingWizard journey="member" />);
        expect(railState('Your arrival')).toEqual(['done', 'done', 'current', 'pending']);
        expect(screen.getByText('STEP 3 OF 4')).toBeInTheDocument();
        expect(screen.getByTestId('verify-linking')).toHaveTextContent('@MiraVaunt');
        expect(screen.getByRole('heading', { name: 'Prove the handle is yours' })).toBeInTheDocument();
        expect(screen.getByTestId('verify-code-box')).toHaveTextContent('RSI-7K4QBX2N1234');
        const link = screen.getByRole('link', { name: /open my RSI bio settings/i });
        expect(link).toHaveAttribute('href', 'https://robertsspaceindustries.com/account/profile');
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
        expect(stripState()).toBe('watching');
        expect(screen.getByTestId('wizard-stuck')).toHaveTextContent('Stuck? Ask an admin at Jim’s Rescue');
        // The law's 12px prose floor on the two sans sentences — a sentence is not a microlabel.
        expect(screen.getByTestId('wizard-stuck').className.split(/\s+/)).toContain('text-[12px]');
        expect(screen.getByTestId('verify-bio-note').className.split(/\s+/)).toContain('text-[12px]');
        expect(screen.getByTestId('verify-bio-note').className).not.toMatch(/11\.5px/);

        await tick(0);
        expect(h.checkRsi).toHaveBeenCalledWith('MiraVaunt');
        expect(stripState()).toBe('watching');
        expect(screen.getByText(/LAST CHECKED 0S AGO · NEXT IN 8S · ATTEMPT 1/)).toBeInTheDocument();
        expect(h.handleNewUserSetup).not.toHaveBeenCalled();
    });

    it('handle_not_found → the warn strip names the handle and its address; CHECK NOW looks again', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        h.checkRsi.mockResolvedValue({ status: 'handle_not_found', checkedAt: 'x' });
        render(<OnboardingWizard journey="member" />);
        await tick(0);
        expect(stripState()).toBe('handle_not_found');
        expect(screen.getByText('No RSI profile answers to @MiraVaunt')).toBeInTheDocument();
        expect(screen.getByText('RSI.COM/CITIZENS/MIRAVAUNT RETURNED NOTHING')).toBeInTheDocument();
        expect(screen.getByText(/EDIT the handle above/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /check now/i }));
        await tick(0);
        expect(h.checkRsi).toHaveBeenCalledTimes(2);
    });

    it('rsi_unreachable → the warn strip says waiting, not failing, with the last successful check', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        h.checkRsi.mockResolvedValueOnce({ status: 'code_absent', checkedAt: 'x' }).mockResolvedValue({ status: 'rsi_unreachable', reason: 'timeout', checkedAt: 'x' });
        render(<OnboardingWizard journey="member" />);
        await tick(0);
        await tick(8_000);
        expect(stripState()).toBe('rsi_unreachable');
        expect(screen.getByText('RSI isn’t answering. That’s us waiting, not you failing.')).toBeInTheDocument();
        expect(screen.getByText('CANNOT READ YOUR PROFILE · STATUS UNKNOWN, NOT FAILED')).toBeInTheDocument();
        expect(screen.getByText(/LAST SUCCESSFUL CHECK 8S AGO · RETRYING EVERY 30S/)).toBeInTheDocument();
        // The honest sentence for a PRE-SESSION journey: the identity + code live in THIS tab for an
        // hour and a fresh sign-in mints a new code, so "close the page and come back — nothing is
        // lost" is not a promise this card can keep.
        expect(screen.getByText('Leave the code in your bio and keep this tab open. This keeps trying. If you sign in again you’ll get a fresh code for the same place.')).toBeInTheDocument();
        expect(screen.queryByText(/nothing you’ve entered is lost/)).toBeNull();
        expect(screen.queryByText(/close the page/)).toBeNull();
    });

    it('a 429 from the probe is us waiting, not a failure: no error line, no attempt counted, the next look after the back-off', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        const limited = Object.assign(new Error('Too many authentication attempts. Please wait a minute and try again.'), { status: 429 });
        h.checkRsi.mockRejectedValueOnce(limited).mockResolvedValue({ status: 'code_absent', checkedAt: 'x' });
        render(<OnboardingWizard journey="member" />);
        await tick(0);
        expect(stripState()).toBe('watching');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByText(/Too many authentication attempts/)).toBeNull();
        expect(screen.queryByTestId('verify-expired')).toBeNull();
        // Not an attempt: the meta line is still on the FIRST look, rescheduled at the back-off (15 s), not the 8 s cadence.
        expect(screen.getByText(/FIRST LOOK · NEXT IN 15S · ATTEMPT 1/)).toBeInTheDocument();
        await tick(8_000);
        expect(h.checkRsi).toHaveBeenCalledTimes(1);
        await tick(7_000);
        expect(h.checkRsi).toHaveBeenCalledTimes(2);
        expect(screen.getByText(/LAST CHECKED 0S AGO · NEXT IN 8S · ATTEMPT 1/)).toBeInTheDocument();
    });

    it('code_absent past the threshold → the risk strip with the two fact rows, still watching', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        render(<OnboardingWizard journey="member" />);
        await tick(0);
        for (let i = 1; i < 8; i += 1) await tick(8_000);
        expect(stripState()).toBe('code_absent');
        expect(screen.getByText('Your profile loads, but the code isn’t in it yet')).toBeInTheDocument();
        expect(screen.getByText('PROFILE FOUND AT RSI.COM/CITIZENS/MIRAVAUNT')).toBeInTheDocument();
        expect(screen.getByText('THE CODE IS NOT IN THE BIO YET')).toBeInTheDocument();
        expect(screen.getByText(/We’re still watching/)).toBeInTheDocument();
    });

    it('found → the ok strip, and finalize is called ONCE with the handle (no button anywhere)', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        h.checkRsi.mockResolvedValue({ status: 'found', checkedAt: 'x' });
        render(<OnboardingWizard journey="member" />);
        expect(screen.queryByRole('button', { name: /verify/i })).toBeNull();
        await tick(0);
        expect(stripState()).toBe('found');
        expect(screen.getByText(/Found it\. The handle is yours/)).toBeInTheDocument();
        expect(screen.getByText('NOTHING ELSE WAS READ FROM YOUR PROFILE · TAKING YOU IN…')).toBeInTheDocument();
        expect(h.handleNewUserSetup).toHaveBeenCalledTimes(1);
        expect(h.handleNewUserSetup).toHaveBeenCalledWith('MiraVaunt');
        await tick(40_000);
        expect(h.handleNewUserSetup).toHaveBeenCalledTimes(1);
        expect(h.checkRsi).toHaveBeenCalledTimes(1);
    });

    it('EDIT returns to the handle card with the handle prefilled and the rail back on RSI HANDLE', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        render(<OnboardingWizard journey="member" />);
        await tick(0);
        fireEvent.click(screen.getByRole('button', { name: /edit handle/i }));
        expect(screen.getByRole('heading', { name: 'What’s your RSI handle?' })).toBeInTheDocument();
        expect(screen.getByLabelText(/^RSI handle/i)).toHaveValue('MiraVaunt');
        expect(railState('Your arrival')).toEqual(['done', 'current', 'pending', 'pending']);
        // The watcher is gone with the card: no further looks.
        await tick(30_000);
        expect(h.checkRsi).toHaveBeenCalledTimes(1);
    });

    it('a 403 from the probe is the token dying: the watching stops and the card offers a fresh sign-in', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        const denied = Object.assign(new Error('Your verification session expired. Please restart setup from the login screen.'), { status: 403 });
        h.checkRsi.mockRejectedValue(denied);
        render(<OnboardingWizard journey="member" />);
        await tick(0);
        expect(screen.getByTestId('verify-expired')).toHaveTextContent('Your verification session has expired');
        // A fresh sign-in mints a DIFFERENT code: the body says the bio edit is redone, never that "nothing is wasted".
        expect(screen.getByTestId('verify-expired')).toHaveTextContent('Sign in with Discord again and you’ll get a fresh code. Swap it for the old one in your bio, same place.');
        expect(screen.getByTestId('verify-expired')).not.toHaveTextContent(/wasted/);
        expect(screen.queryByTestId('watch-strip')).toBeNull();
        await tick(30_000);
        expect(h.checkRsi).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: /sign in with Discord again/i }));
        expect(h.login).toHaveBeenCalledTimes(1);
    });
});

describe('the founding journey — CLAIM', () => {
    it("six steps with CLAIM first and current; UNCLAIMED ORG in the header; the platform's dark on the root, no org colour", () => {
        render(<OnboardingWizard journey="founding" />);
        expect(railSteps('Setup progress')).toHaveLength(SETUP_STEPS.length);
        expect(railSteps('Setup progress').map((li) => li.textContent)).toEqual(['CLAIM', 'VERIFY', 'IDENTITY', 'ALERTS', 'FEATURES', 'DONE']);
        expect(railState('Setup progress')).toEqual(['current', 'pending', 'pending', 'pending', 'pending', 'pending']);
        expect(screen.getByTestId('wizard-org-name')).toHaveTextContent('UNCLAIMED ORG');
        expect(screen.getByTestId('wizard-plate').getAttribute('data-plate')).toBe('unclaimed');
        expect(screen.getByText('STEP 1 OF 6')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Claim this org' })).toBeInTheDocument();
        const root = screen.getByTestId('wizard-shell');
        expect(root.getAttribute('data-ground')).toBe('dark');
        expect(root.getAttribute('style')).toBeNull();
    });

    it('No identity and no Discord app; the honest banner, no button, no OAuth start', () => {
        h.discord = {};
        render(<OnboardingWizard journey="founding" />);
        expect(screen.getByTestId('claim-step').getAttribute('data-claim-phase')).toBe('no-discord');
        expect(screen.getByTestId('claim-no-discord')).toHaveTextContent(/Discord app isn’t set up yet/);
        expect(screen.getByTestId('claim-no-discord')).toHaveTextContent(/DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET/);
        expect(screen.queryByTestId('claim-discord-button')).toBeNull();
        expect(screen.queryByTestId('claim-code-input')).toBeNull();
        expect(h.login).not.toHaveBeenCalled();
    });

    it('No identity, an app; the Discord button starts the ordinary login; no code field yet', () => {
        render(<OnboardingWizard journey="founding" />);
        expect(screen.getByTestId('claim-step').getAttribute('data-claim-phase')).toBe('sign-in');
        expect(screen.getByText('Sign in with Discord to enter the code')).toBeInTheDocument();
        expect(screen.queryByTestId('claim-code-input')).toBeNull();
        expect(screen.queryByTestId('wizard-identity')).toBeNull();
        fireEvent.click(screen.getByTestId('claim-discord-button'));
        expect(h.login).toHaveBeenCalledTimes(1);
    });

    it('The code field, the facts row states the RULE (no count has been observed yet), the Discord-app foot', () => {
        h.pending = identity();
        render(<OnboardingWizard journey="founding" />);
        expect(screen.getByTestId('claim-step').getAttribute('data-claim-phase')).toBe('code');
        expect(screen.getByTestId('claim-code-input')).toHaveAttribute('autocomplete', 'one-time-code');
        expect(screen.getByText('CASE-INSENSITIVE')).toBeInTheDocument();
        // Before any miss the card has observed no count — it states the rule, never "10 LEFT".
        expect(screen.getByTestId('claim-attempts')).toHaveTextContent('10 ATTEMPTS, THEN AN HOUR’S WAIT');
        expect(screen.getByTestId('claim-attempts')).not.toHaveTextContent(/LEFT/);
        expect(screen.getByTestId('claim-attempts').getAttribute('data-attempts')).toBe('rule');
        expect(screen.getByText('You signed in through this org’s own Discord app')).toBeInTheDocument();
        expect(screen.getByText('KEYS SET IN THE SERVER SETTINGS')).toBeInTheDocument();
        expect(screen.getByTestId('wizard-identity')).toHaveTextContent('mira.vaunt');
    });

    it('typing uppercases; an empty submit asks for the code and sends nothing', () => {
        h.pending = identity();
        render(<OnboardingWizard journey="founding" />);
        const input = screen.getByTestId('claim-code-input');
        fireEvent.change(input, { target: { value: 'setup-4qx7t2' } });
        expect(input).toHaveValue('SETUP-4QX7T2');
        fireEvent.change(input, { target: { value: '   ' } });
        fireEvent.click(screen.getByRole('button', { name: /claim org/i }));
        expect(h.claimOrg).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent('Enter the setup code from your server’s console.');
    });

    it('invalid → the attempts line turns risk with the server’s count and the message; the code is sent uppercased', async () => {
        h.pending = identity();
        h.claimOrg.mockResolvedValue({ claimed: false, reason: 'invalid', attemptsLeft: 7, message: 'Invalid Claim Code. Please check and try again.' });
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'setup-wrong1' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(h.claimOrg).toHaveBeenCalledWith('SETUP-WRONG1');
        const attempts = screen.getByTestId('claim-attempts');
        expect(attempts).toHaveTextContent('7 ATTEMPTS LEFT BEFORE AN HOUR’S WAIT');
        expect(attempts.getAttribute('data-attempts')).toBe('left');
        expect(attempts.className.split(/\s+/)).toContain('text-risk');
        expect(screen.getByTestId('claim-invalid')).toHaveTextContent(/Invalid Claim Code/);
        expect(screen.queryByTestId('claim-refused')).toBeNull();
        expect(screen.queryByTestId('claim-failed')).toBeNull();
        // Still on CLAIM — nothing moved.
        expect(railState('Setup progress')[0]).toBe('current');
    });

    it('a 403 on the claim is the SESSION dying, not the code: the code field goes, a fresh sign-in is offered, no owner sentence', async () => {
        h.pending = identity();
        const denied = Object.assign(new Error('Your verification session expired. Please restart setup from the login screen.'), { status: 403 });
        h.claimOrg.mockRejectedValue(denied);
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-4QX7T2' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        const banner = screen.getByTestId('claim-expired');
        expect(banner).toHaveTextContent('Your verification session has expired');
        expect(banner).toHaveTextContent(/enter the setup code once more/);
        expect(banner).not.toHaveTextContent(/org owner/);
        expect(banner).not.toHaveTextContent(/can’t claim this org/);
        expect(screen.queryByTestId('claim-refused')).toBeNull();
        expect(screen.queryByTestId('claim-failed')).toBeNull();
        expect(screen.queryByTestId('claim-code-input')).toBeNull();
        // Still an identity in hand: the Discord-app foot stays; the rail did not move.
        expect(screen.getByText('KEYS SET IN THE SERVER SETTINGS')).toBeInTheDocument();
        expect(railState('Setup progress')[0]).toBe('current');
        fireEvent.click(screen.getByRole('button', { name: /sign in with Discord again/i }));
        expect(h.login).toHaveBeenCalledTimes(1);
    });

    it('a claim that reached no verdict (a 429, the network) is a neutral "didn’t go through" with the message — no owner sentence, no sign-in-again', async () => {
        h.pending = identity();
        const limited = Object.assign(new Error('Too many authentication attempts. Please try again shortly.'), { status: 429 });
        h.claimOrg.mockRejectedValueOnce(limited).mockRejectedValueOnce(new Error('RPC action auth:claim_org failed (HTTP 502)'));
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-4QX7T2' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        const banner = screen.getByTestId('claim-failed');
        expect(banner).toHaveTextContent('That didn’t go through');
        expect(banner).toHaveTextContent(/Too many authentication attempts/);
        expect(banner).not.toHaveTextContent(/org owner/);
        expect(screen.queryByTestId('claim-refused')).toBeNull();
        expect(screen.queryByTestId('claim-expired')).toBeNull();
        expect(screen.queryByRole('button', { name: /sign in with Discord again/i })).toBeNull();
        // The code field stays (nothing is known about the code) and the attempts row is untouched.
        expect(screen.getByTestId('claim-code-input')).toBeInTheDocument();
        expect(screen.getByTestId('claim-attempts')).toHaveTextContent('10 ATTEMPTS, THEN AN HOUR’S WAIT');
        expect(screen.getByTestId('claim-attempts').className.split(/\s+/)).not.toContain('text-risk');
        // A network failure wears the same neutral title.
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(screen.getByTestId('claim-failed')).toHaveTextContent(/HTTP 502/);
        expect(screen.getByTestId('claim-failed')).not.toHaveTextContent(/org owner/);
    });

    it('any other refusal → the server’s sentence in a warn banner with who fixes it; the attempts line stays dim', async () => {
        h.pending = identity();
        h.claimOrg.mockResolvedValue({ claimed: false, reason: 'used', message: 'This claim code has already been used. Please ask the organization owner to check the server settings for a new code.' });
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-AAAAAA' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        const banner = screen.getByTestId('claim-refused');
        expect(banner).toHaveTextContent(/already been used/);
        expect(banner).toHaveTextContent(/Whoever runs this server can see its console/);
        expect(screen.getByTestId('claim-attempts').className.split(/\s+/)).not.toContain('text-risk');
    });

    it('a claimant made to wait reads the server’s sentence alone: the code still works, so no owner sentence', async () => {
        h.pending = identity();
        h.claimOrg.mockResolvedValue({ claimed: false, reason: 'throttled', message: 'Too many wrong codes from this account. Try again in an hour.' });
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-AAAAAA' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        const banner = screen.getByTestId('claim-refused');
        expect(banner).toHaveTextContent(/Too many wrong codes from this account/);
        expect(banner).not.toHaveTextContent(/Whoever runs this server can see its console/);
    });

    // The owner sentence follows only the code's own outcomes; a refusal that names its own fixer is drawn alone.
    const NO_ADMIN_ROLE = 'This organisation has no Admin role yet, so nobody can claim it. Ask whoever runs this server to check its log. Your code has not been used.';
    const OWNER_SENTENCE = /Whoever runs this server can see its console/;

    it('An expired code wears the owner sentence; a code nobody can claim for want of an Admin role does not', async () => {
        h.pending = identity();
        h.claimOrg.mockResolvedValueOnce({ claimed: false, reason: 'expired', message: 'This claim code has expired. Please ask the organization owner to generate a fresh code in the server settings.' });
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-AAAAAA' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(screen.getByTestId('claim-refused')).toHaveTextContent(OWNER_SENTENCE);
        // auth:claim_org throws the role-state words: the card's own failure, drawn alone.
        h.claimOrg.mockRejectedValueOnce(Object.assign(new Error(NO_ADMIN_ROLE), { status: 500, body: { message: NO_ADMIN_ROLE } }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        const said = screen.getByTestId('claim-failed');
        expect(said).toHaveTextContent(NO_ADMIN_ROLE);
        expect(document.body.textContent).not.toMatch(OWNER_SENTENCE);
    });

    it('The member path: the role-state refusal is drawn without the owner sentence; the network is the neutral failure', async () => {
        h.currentUser = { id: 7, name: 'jim.dolan', avatarUrl: '' };
        h.claimAdminAccount.mockRejectedValueOnce(Object.assign(new Error(`${NO_ADMIN_ROLE} (ref: r2)`), { status: 500, body: { success: false, message: NO_ADMIN_ROLE, requestId: 'r2' } }));
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-AAAAAA' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        const refused = screen.getByTestId('claim-refused');
        expect(refused).toHaveTextContent(NO_ADMIN_ROLE);
        expect(refused).not.toHaveTextContent(OWNER_SENTENCE);

        h.claimAdminAccount.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(screen.getByTestId('claim-failed')).toHaveTextContent('Failed to fetch');
        expect(screen.queryByTestId('claim-refused')).toBeNull();
        expect(document.body.textContent).not.toMatch(OWNER_SENTENCE);
    });

    it('claimed → the rail moves to VERIFY (the handle card, STEP 2 OF 6) and the header wears the org with CLAIMED', async () => {
        h.pending = identity();
        h.claimOrg.mockImplementation(async () => {
            if (h.pending) h.pending = { ...h.pending, claimed: true, isAdminSetup: true, adminSetupToken: 'admin.token' };
            return { claimed: true, fresh: true, adminSetupToken: 'admin.token' };
        });
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-4QX7T2' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(railState('Setup progress')).toEqual(['done', 'current', 'pending', 'pending', 'pending', 'pending']);
        expect(screen.getByText('STEP 2 OF 6')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'What’s your RSI handle?' })).toBeInTheDocument();
        expect(screen.getByTestId('wizard-org-name')).toHaveTextContent('Jim’s Rescue');
        expect(screen.getByTestId('wizard-claimed-chip')).toHaveTextContent('CLAIMED');
    });

    it('a claimed identity with a handle resumes at the VERIFY card under the VERIFY dot, and found finalizes', async () => {
        h.pending = identity({ claimed: true, isAdminSetup: true, adminSetupToken: 'admin.token', rsiHandle: 'JimHalloway' });
        h.checkRsi.mockResolvedValue({ status: 'found', checkedAt: 'x' });
        render(<OnboardingWizard journey="founding" />);
        expect(railState('Setup progress')).toEqual(['done', 'current', 'pending', 'pending', 'pending', 'pending']);
        expect(screen.getByText('STEP 2 OF 6')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Prove the handle is yours' })).toBeInTheDocument();
        await tick(0);
        expect(h.handleNewUserSetup).toHaveBeenCalledWith('JimHalloway');
    });

    it('the member path: a maintenance close (503 in words) is the neutral failure, a lapsed session (401) its own outcome, a 409 in words the refusal', async () => {
        h.currentUser = { id: 7, name: 'jim.dolan', avatarUrl: '' };
        const CLOSED = 'MyRSI is closed for maintenance until 18:00 UTC. Nothing was saved.';
        h.claimAdminAccount.mockRejectedValueOnce(Object.assign(new Error(CLOSED), { status: 503, body: { message: CLOSED } }));
        render(<OnboardingWizard journey="founding" />);
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-AAAAAA' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(screen.getByTestId('claim-failed')).toHaveTextContent('That didn’t go through');
        expect(screen.queryByTestId('claim-refused')).toBeNull();
        expect(screen.queryByTestId('claim-invalid')).toBeNull();

        const TAKEN = 'This org already has an admin.';
        h.claimAdminAccount.mockRejectedValueOnce(Object.assign(new Error(TAKEN), { status: 409, body: { message: TAKEN } }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(screen.getByTestId('claim-refused')).toHaveTextContent(TAKEN);
        expect(screen.queryByTestId('claim-failed')).toBeNull();

        const LAPSED = 'Session expired. Please log in again.';
        h.claimAdminAccount.mockRejectedValueOnce(Object.assign(new Error(LAPSED), { status: 401, body: { message: LAPSED, force_logout: true } }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(screen.getByTestId('claim-expired')).toBeInTheDocument();
        expect(screen.queryByTestId('claim-refused')).toBeNull();
        expect(screen.queryByTestId('claim-failed')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /sign in with Discord again/i }));
        expect(h.login).toHaveBeenCalledTimes(1);
    });

    it('a signed-in member on an admin-less org claims through org:claim; its thrown "Invalid" is the risk line WITHOUT an invented count', async () => {
        h.currentUser = { id: 7, name: 'jim.dolan', avatarUrl: '' };
        // apiService.rpc keeps the JSON body our server answered with: a refusal in words.
        h.claimAdminAccount.mockRejectedValue(Object.assign(new Error('Invalid Claim Code. Please check and try again. (ref: r1)'), { status: 500, body: { success: false, message: 'Invalid Claim Code. Please check and try again.', requestId: 'r1' } }));
        render(<OnboardingWizard journey="founding" />);
        expect(screen.getByTestId('wizard-identity')).toHaveTextContent('jim.dolan');
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-NOPE00' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /claim org/i })); });
        expect(h.claimAdminAccount).toHaveBeenCalledWith('SETUP-NOPE00');
        expect(h.claimOrg).not.toHaveBeenCalled();
        // org:claim throws with no count: the server's failed_attempts may already hold a prior
        // person's misses, so the card names the limit and never a number of its own.
        const attempts = screen.getByTestId('claim-attempts');
        expect(screen.getByTestId('claim-facts')).toHaveTextContent('CASE-INSENSITIVE');
        expect(attempts).toHaveTextContent('ATTEMPTS ARE LIMITED');
        expect(screen.getByTestId('claim-facts').textContent).not.toMatch(/\d/);
        expect(attempts.getAttribute('data-attempts')).toBe('limited');
        expect(attempts.className.split(/\s+/)).toContain('text-risk');
        expect(screen.getByTestId('claim-invalid')).toHaveTextContent(/Invalid Claim Code/);
    });

    it('the found strip SURVIVES the finalize: pendingUser→null with a session and needsSetup still true keeps the card, the org and CLAIMED', async () => {
        h.pending = identity({ claimed: true, isAdminSetup: true, adminSetupToken: 'admin.token', rsiHandle: 'JimHalloway' });
        h.checkRsi.mockResolvedValue({ status: 'found', checkedAt: 'x' });
        const { rerender } = render(<OnboardingWizard journey="founding" />);
        await tick(0);
        expect(stripState()).toBe('found');
        expect(h.handleNewUserSetup).toHaveBeenCalledTimes(1);
        // The refuter's repro shape: SessionContext has cleared the identity and set the user, and
        // DashboardApp's needsSetup gate re-renders the SAME founding wizard while the bundle is
        // still in flight (or failed). The founder who just became Admin is not an unclaimed org.
        h.pending = null;
        h.currentUser = { id: 7, name: 'mira.vaunt', avatarUrl: '' };
        rerender(<OnboardingWizard journey="founding" />);
        expect(stripState()).toBe('found');
        expect(screen.getByText(/Found it\. The handle is yours/)).toBeInTheDocument();
        expect(screen.getByText('NOTHING ELSE WAS READ FROM YOUR PROFILE · TAKING YOU IN…')).toBeInTheDocument();
        expect(screen.getByTestId('verify-code-box')).toHaveTextContent('RSI-7K4QBX2N1234');
        expect(screen.getByTestId('wizard-org-name')).toHaveTextContent('Jim’s Rescue');
        expect(screen.getByTestId('wizard-plate').getAttribute('data-plate')).toBe('org');
        expect(screen.getByTestId('wizard-claimed-chip')).toHaveTextContent('CLAIMED');
        expect(screen.getByTestId('wizard-identity')).toHaveTextContent('mira.vaunt');
        expect(screen.queryByRole('heading', { name: 'Claim this org' })).toBeNull();
        // Settled: no further look, no second finalize.
        await tick(40_000);
        expect(h.checkRsi).toHaveBeenCalledTimes(1);
        expect(h.handleNewUserSetup).toHaveBeenCalledTimes(1);
    });

    it("the org theme is worn only once claimed (the unclaimed door has no colour: the platform's dark)", () => {
        h.theme = { enabled: true, accent: '#f0b429', surface: 'light' };
        h.pending = identity();
        const { unmount } = render(<OnboardingWizard journey="founding" />);
        expect(screen.getByTestId('wizard-shell').getAttribute('data-ground')).toBe('dark');
        expect(screen.getByTestId('wizard-shell').getAttribute('style')).toBeNull();
        unmount();
        h.pending = identity({ claimed: true, adminSetupToken: 't' });
        render(<OnboardingWizard journey="founding" />);
        const root = screen.getByTestId('wizard-shell');
        expect(root.getAttribute('data-ground')).toBe('light');
        expect(root.style.getPropertyValue('--sf-brand')).toMatch(/^oklch\(/);
    });

    it('Once claimed, a Light ground saved with the org accent off is worn, on the platform accent', () => {
        h.theme = { enabled: false, accent: '#f0b429', surface: 'light' };
        h.pending = identity({ claimed: true, adminSetupToken: 't' });
        render(<OnboardingWizard journey="founding" />);
        const root = screen.getByTestId('wizard-shell');
        expect(root.getAttribute('data-ground')).toBe('light');
        expect(root.style.getPropertyValue('--sf-brand')).toMatch(/^oklch\(/);
    });
});

describe('route swap — flipping the journey mid-flight bleeds nothing', () => {
    it('a handle typed on the member card is gone when the founding journey mounts, and again on the way back', () => {
        h.pending = identity();
        const { rerender } = render(<OnboardingWizard journey="member" />);
        fireEvent.change(screen.getByLabelText(/^RSI handle/i), { target: { value: 'MiraVaunt' } });
        expect(screen.getByLabelText(/^RSI handle/i)).toHaveValue('MiraVaunt');

        rerender(<OnboardingWizard journey="founding" />);
        expect(screen.queryByRole('list', { name: 'Your arrival' })).toBeNull();
        expect(railSteps('Setup progress')).toHaveLength(6);
        expect(screen.getByRole('heading', { name: 'Claim this org' })).toBeInTheDocument();
        expect(screen.queryByTestId('handle-input')).toBeNull();
        fireEvent.change(screen.getByTestId('claim-code-input'), { target: { value: 'SETUP-4QX7T2' } });

        rerender(<OnboardingWizard journey="member" />);
        expect(screen.queryByRole('list', { name: 'Setup progress' })).toBeNull();
        expect(railSteps('Your arrival')).toHaveLength(4);
        expect(screen.getByLabelText(/^RSI handle/i)).toHaveValue('');
        expect(screen.queryByTestId('claim-code-input')).toBeNull();
        expect(h.setPendingHandle).not.toHaveBeenCalled();
    });

    it('a VERIFY watcher on the member journey is torn down by the swap — no look lands on the founding claim card', async () => {
        h.pending = identity({ rsiHandle: 'MiraVaunt' });
        const { rerender } = render(<OnboardingWizard journey="member" />);
        await tick(0);
        expect(h.checkRsi).toHaveBeenCalledTimes(1);
        rerender(<OnboardingWizard journey="founding" />);
        expect(screen.queryByTestId('watch-strip')).toBeNull();
        await tick(30_000);
        expect(h.checkRsi).toHaveBeenCalledTimes(1);
    });
});
