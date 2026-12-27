import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// Pinned here, the part the Terms suite does not hold (consoleLegalPage.test.tsx): the Discord invite a client turned
// away is sent to.
//   - clients use the invite on Identity; the page says which, or that Identity has none;
//   - "Use a different invite" opens one field of its own (admin:update_hero_config, the hero blob with the invite on top);
//   - switching it off takes a stored different invite away at once, and a refusal is said beside the switch;
//   - the client shell is drawn beside the form, from what is saved.
// =============================================================================

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

const IDENTITY_INVITE = 'https://discord.gg/identity';
const HERO = { title: 'Kept title', subtitle: 'Kept', backgroundImageUrl: '', organizationUrl: 'https://example.org', discordUrl: '' };

const h = vi.hoisted(() => ({
    branding: {} as Record<string, unknown>,
    hero: {} as Record<string, unknown>,
    page: {} as Record<string, unknown>,
    updateHero: vi.fn<(c: Record<string, unknown>) => Promise<void>>(),
    updateBranding: vi.fn<(c: Record<string, unknown>) => Promise<void>>(),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: h.branding, heroCardConfig: h.hero, publicPageConfig: h.page, themeConfig: { enabled: false }, openGraphConfig: {},
        updateHeroCardConfig: h.updateHero, updateBrandingConfig: h.updateBranding,
    }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, name: 'Jim Halloran', timezone: 'UTC' }, hasPermission: () => true }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ children }: { children?: React.ReactNode }) => <section data-console-page-stub="">{children}</section>,
}));
vi.mock('../components/views/admin/console/publicFace/TermsEditor', () => ({
    default: ({ value, onChange }: { value: string; onChange: (html: string) => void }) => (
        <textarea aria-label="Terms of Service" value={value} onChange={(e) => onChange(e.target.value)} />
    ),
}));

const { default: ClientsPage } = await import('../components/views/admin/console/publicFace/ClientsPage');
const { clearKeptDrafts } = await import('../components/views/admin/console/publicFace/draftStore');

const mount = () => render(<ClientsPage page="public.legal" item={null} />);
const invite = () => screen.getByTestId('client-invite');
const toggle = () => within(invite()).getByRole('switch', { name: 'Use a different invite' });
const field = () => screen.queryByTestId('client-invite-input') as HTMLInputElement | null;

beforeEach(() => {
    h.branding = { name: 'Jim’s Rescue', iconUrl: '', termsOfService: '<p>Saved terms.</p>' };
    h.hero = { ...HERO };
    h.page = { discordUrl: IDENTITY_INVITE };
    h.updateHero.mockReset().mockImplementation(async (c) => { h.hero = { ...c }; });
    h.updateBranding.mockReset().mockResolvedValue(undefined);
    clearKeptDrafts();
});
afterEach(cleanup);

describe('the client invite', () => {
    it('with no different invite, clients use the one on Identity: said, the switch off, no field', () => {
        mount();
        expect(screen.getByTestId('client-invite-identity')).toHaveTextContent(IDENTITY_INVITE);
        expect(toggle()).toHaveAttribute('aria-checked', 'false');
        expect(field()).toBeNull();
    });

    it('says when Identity has no invite, so a client turned away is shown no button', () => {
        h.page = {};
        mount();
        expect(screen.getByTestId('client-invite-identity')).toHaveTextContent('No invite set in Identity, so clients see no Discord button.');
    });

    it('on: a field of its own; a link the server would drop is said and Save waits; a good one keeps the hero blob\'s other keys', async () => {
        mount();
        fireEvent.click(toggle());
        expect(h.updateHero).not.toHaveBeenCalled();
        fireEvent.change(field() as HTMLInputElement, { target: { value: 'javascript:alert(1)' } });
        expect(screen.getByText('Must be an https invite link.')).toBeInTheDocument();
        expect(within(invite()).getByRole('button', { name: 'Save invite' })).toBeDisabled();
        fireEvent.change(field() as HTMLInputElement, { target: { value: ' https://discord.gg/clients ' } });
        fireEvent.click(within(invite()).getByRole('button', { name: 'Save invite' }));
        await waitFor(() => expect(h.updateHero).toHaveBeenCalledTimes(1));
        expect(h.updateHero.mock.calls[0][0]).toEqual({ ...HERO, discordUrl: 'https://discord.gg/clients' });
        expect(h.updateBranding).not.toHaveBeenCalled();
    });

    it('a stored different invite opens switched on with its link; off takes it away at once', async () => {
        h.hero = { ...HERO, discordUrl: 'https://discord.gg/clients' };
        mount();
        expect(toggle()).toHaveAttribute('aria-checked', 'true');
        expect(field()?.value).toBe('https://discord.gg/clients');
        fireEvent.click(toggle());
        await waitFor(() => expect(h.updateHero).toHaveBeenCalledTimes(1));
        expect(h.updateHero.mock.calls[0][0]).toEqual({ ...HERO, discordUrl: '' });
    });

    it('switched on and off again with nothing stored: nothing is sent, the draft goes', () => {
        mount();
        fireEvent.click(toggle());
        fireEvent.change(field() as HTMLInputElement, { target: { value: 'https://discord.gg/half' } });
        fireEvent.click(toggle());
        expect(field()).toBeNull();
        expect(h.updateHero).not.toHaveBeenCalled();
    });

    it('a refused switch-off is said in the server\'s words, and the stored invite stays switched on', async () => {
        h.hero = { ...HERO, discordUrl: 'https://discord.gg/clients' };
        h.updateHero.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions.'));
        mount();
        fireEvent.click(toggle());
        expect(await within(invite()).findByText(/Forbidden: Insufficient permissions\./)).toBeInTheDocument();
        expect(toggle()).toHaveAttribute('aria-checked', 'true');
    });
});

describe('the client shell, beside the form', () => {
    it('draws the saved name and says the terms are there when they are', () => {
        mount();
        const preview = screen.getByTestId('clients-preview');
        expect(preview).toHaveTextContent('Jim’s Rescue');
        expect(within(preview).getByTestId('tile-terms')).toBeInTheDocument();
        cleanup();
        h.branding = { ...h.branding, termsOfService: '' };
        mount();
        expect(within(screen.getByTestId('clients-preview')).queryByTestId('tile-terms')).toBeNull();
    });
    it('draws the tagline with the page switched off, as the client pages do, and never the About', () => {
        h.page = { enabled: false, motto: 'Fuel, med and recovery', blurb: 'We fly when you call.' };
        mount();
        const preview = screen.getByTestId('clients-preview');
        expect(within(preview).getByTestId('tile-client-tagline')).toHaveTextContent('Fuel, med and recovery');
        expect(within(preview).queryByTestId('tile-client-about')).toBeNull();
        expect(preview).not.toHaveTextContent('We fly when you call.');
    });
});
