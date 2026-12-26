import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { existsSync } from 'node:fs';
import type { BrandingConfig, HeroCardConfig, OpenGraphConfig, PublicPageConfig, ThemeConfig } from '../types';
import { ACCENT_PRESETS } from '../lib/accentPresets';
import { fitAccentForGround } from '../lib/orgTheme';
import { consolePage, type ConsolePageId } from '../lib/adminConsole/pages';
import { DEFAULT_ACCENT } from '../components/views/admin/appearance/identityForm';
import { fullPermissionMap } from '../api/services';

// =============================================================================
// Branding: Identity, then Public page, Other orgs, Clients, Sounds and Link preview. Pinned here.
//   - each form page opens on the permission its write sits on (the registry), held equal to the server's map; a page the
//     viewer cannot save is not drawn, and its tab is not there (hide, never grey);
//   - the area's pages are its header's tabs: the page on screen is aria-current, a Fix where something is missing, a dot
//     for a draft not saved; one page draws no tab row; Identity stands apart from the audience tabs (a hairline);
//   - Sounds' one Save sends ONLY its own changed fields (the server merges them): never the bundle's blob, so a stale
//     tab never carries an old name or logo; another admin's save under an open draft is followed, never reverted;
//   - Link preview: the fallbacks are said where they apply, and its card draws the one chain the server follows;
//   - Identity's colour band (the old Colour page's parts): the switch takes effect at once; no colour is refused.
// =============================================================================

const SEEDED_EAM = 'https://www.myinstants.com/media/sounds/google-pixel-emergency-sos-sound.mp3';
const NAVY = '#1a2a6c';

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    branding: {} as Record<string, unknown>,
    theme: { enabled: false } as Record<string, unknown>,
    hero: {} as Record<string, unknown>,
    og: {} as Record<string, unknown>,
    page: {} as Record<string, unknown>,
    opened: [] as string[],
    reads: [] as string[],
    updateBrandingConfig: vi.fn<(c: unknown) => Promise<void>>(),
    updateBrandingIdentity: vi.fn<(c: unknown) => Promise<void>>(),
    updateSystemConfig: vi.fn<(u: string) => Promise<void>>(),
    updateThemeConfig: vi.fn<(c: unknown) => Promise<void>>(),
    updateHeroCardConfig: vi.fn<(c: unknown) => Promise<void>>(),
    updateOpenGraphConfig: vi.fn<(c: unknown) => Promise<void>>(),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            if (q.startsWith('console_page_meta')) return { page: 'public.name', permission: 'admin:config:branding', label: null, others: { state: 'ok', data: 2 } };
            if (q.startsWith('branding_face')) return { listing: { alliancesOn: true, cardListed: true, acceptsApproaches: true }, memberCount: 64, copyBehind: false, move: null };
            throw new Error(`no read for ${q}`);
        },
        getPublicPreview: vi.fn(async () => null),
        uploadOrgMedia: vi.fn(),
    },
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 7, name: 'Jim Halloran', roleId: 4, permissions: [...h.perms], timezone: 'UTC' },
            hasPermission: (p: string) => permissionSatisfied([...h.perms], p),
        }),
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 } }),
    useDataField: (k: string) => (k === 'orgMeta' ? { features: {}, clientRoleId: 1 } : undefined),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: h.branding,
        themeConfig: h.theme,
        heroCardConfig: h.hero,
        openGraphConfig: h.og,
        publicPageConfig: h.page,
        updateBrandingConfig: h.updateBrandingConfig,
        updateBrandingIdentity: h.updateBrandingIdentity,
        updateSystemConfig: h.updateSystemConfig,
        updateThemeConfig: h.updateThemeConfig,
        updateHeroCardConfig: h.updateHeroCardConfig,
        updateOpenGraphConfig: h.updateOpenGraphConfig,
        undoBrandingMove: vi.fn(),
        dismissBrandingMove: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ consolePage: 'public.name', consoleItem: null, openConsole: (p: string) => { h.opened.push(p); }, replaceConsole: vi.fn(), openAlliances: vi.fn() }),
}));

const IdentityPage = (await import('../components/views/admin/console/publicFace/IdentityPage')).default;
const SoundsPage = (await import('../components/views/admin/console/publicFace/SoundsPage')).default;
const LinkPreviewPage = (await import('../components/views/admin/console/publicFace/LinkPreviewPage')).default;
const model = await import('../components/views/admin/console/publicFace/identityModel');
const { clearKeptDrafts } = await import('../components/views/admin/console/publicFace/draftStore');

const ALL = ['admin:config:branding', 'admin:config:theme', 'admin:config:metadata'];
const PAGES: Record<string, React.ComponentType<{ page: ConsolePageId; item: string | null }>> = {
    'public.name': IdentityPage, 'public.sounds': SoundsPage, 'public.preview': LinkPreviewPage,
};
const show = (id: keyof typeof PAGES) => {
    const Page = PAGES[id];
    return render(<Page page={id as ConsolePageId} item={null} />);
};
const tabs = () => screen.queryByRole('navigation', { name: 'Branding' });
const tab = (name: RegExp) => within(tabs() as HTMLElement).getByRole('link', { name });
const tabWords = () => within(tabs() as HTMLElement).getAllByRole('link').map((l) => l.textContent?.replace(/Fix|Unsaved/g, '').trim());
const accentRadios = () => within(screen.getByRole('radiogroup', { name: 'Accent' })).getAllByRole('radio');

beforeEach(() => {
    h.perms = new Set(ALL);
    h.opened = [];
    h.reads = [];
    h.branding = { name: 'Jim’s Rescue', iconUrl: '/media/cross-swords.png', dutyMode: 'availability', dutyTimeoutMinutes: 45, loginTitle: 'Old title' } satisfies Partial<BrandingConfig> & Record<string, unknown>;
    h.theme = { enabled: false } satisfies Partial<ThemeConfig>;
    h.hero = { title: 'Kept', subtitle: '', backgroundImageUrl: '', discordUrl: '', organizationUrl: '' } satisfies HeroCardConfig;
    h.og = { title: 'Jim’s Rescue', description: 'Search and rescue.', imageUrl: '', keywords: 'kept, too', twitterCard: 'summary' } satisfies OpenGraphConfig;
    h.page = { enabled: false, motto: 'Nobody stays stranded', heroImageUrl: '' } satisfies Partial<PublicPageConfig>;
    for (const f of [h.updateBrandingConfig, h.updateBrandingIdentity, h.updateSystemConfig, h.updateThemeConfig, h.updateHeroCardConfig, h.updateOpenGraphConfig]) f.mockReset().mockResolvedValue(undefined);
    clearKeptDrafts();
});
afterEach(cleanup);

describe('Identity and a tab per audience, each on its own write\'s permission (hide never grey)', () => {
    it('each form page opens on the permission its one write sits on on the server; Identity on both of its own', () => {
        for (const p of model.PUBLIC_FORM_PAGES) expect(consolePage(p).anyOf, p).toEqual([fullPermissionMap[model.PAGE_ACTION[p]]]);
        expect(consolePage('public.name').anyOf).toEqual([fullPermissionMap['admin:update_branding_identity'], fullPermissionMap['admin:update_theme_config']]);
        // The client invite is Clients' now, on the permission its write sits on.
        expect(model.CLIENT_INVITE_PERMISSION).toBe(fullPermissionMap[model.CLIENT_INVITE_ACTION]);
        expect(consolePage('public.legal').anyOf).toContain(model.CLIENT_INVITE_PERMISSION);
    });

    it('an owner: the area header with its six pages as tabs, the page on screen current; Identity stands apart', () => {
        show('public.sounds');
        expect(screen.getByRole('heading', { level: 1, name: 'Branding' })).toBeInTheDocument();
        expect(tabWords()).toEqual(['Identity', 'Public page', 'Clients', 'Sounds', 'Link preview']);
        expect(tab(/^Sounds/)).toHaveAttribute('aria-current', 'page');
        expect(tab(/^Identity/)).not.toHaveAttribute('aria-current');
        // A hairline (an aria-hidden list item) stands before the first audience tab, and only there.
        const links = within(tabs() as HTMLElement).getAllByRole('link');
        expect(links.map((l) => l.closest('li')?.previousElementSibling?.getAttribute('aria-hidden') === 'true')).toEqual([false, true, false, false, false]);
        for (const l of links) expect(l.className).not.toMatch(/\bfont-mono\b|\buppercase\b/);
        fireEvent.click(tab(/^Public page/));
        expect(h.opened).toEqual(['public.page']);
    });

    it('a theme holder alone: Identity with the colour band and the identity as a picture; no tab row, no Branding read', async () => {
        h.perms = new Set(['admin:config:theme']);
        show('public.name');
        expect(tabs()).toBeNull();
        expect(document.querySelector('[data-module-here]')).toHaveTextContent('Identity');
        expect(screen.getByTestId('identity-colour')).toBeInTheDocument();
        expect(screen.getByTestId('identity-picture')).toHaveTextContent('Jim’s Rescue');
        expect(screen.queryByLabelText(/^Org name/)).toBeNull();
        expect(screen.queryByTestId('identity-about')).toBeNull();
        expect(screen.queryByTestId('replace-logo')).toBeNull();
        await waitFor(() => expect(h.reads.some((q) => q.startsWith('console_page_meta'))).toBe(true));
        expect(h.reads.some((q) => q.startsWith('branding_face'))).toBe(false);
    });

    it('a branding holder alone: Identity and the four audience tabs it writes; never Link preview; no colour band', () => {
        h.perms = new Set(['admin:config:branding']);
        show('public.name');
        expect(tabWords()).toEqual(['Identity', 'Public page', 'Clients', 'Sounds']);
        expect(screen.queryByTestId('identity-colour')).toBeNull();
        expect(screen.getByLabelText(/^Org name/)).toBeInTheDocument();
    });

    it('a missing name and a link with no picture each say Fix on their tab', () => {
        h.branding = { ...h.branding, name: '' };
        show('public.sounds');
        expect(within(tab(/^Identity/)).getByText('Fix')).toBeInTheDocument();
        expect(within(tab(/^Link preview/)).getByText('Fix')).toBeInTheDocument();
        expect(within(tab(/^Sounds/)).queryByText('Fix')).toBeNull();
    });

    it('a public page with a banner gives a shared link its picture: no Fix on Link preview', () => {
        h.page = { ...h.page, enabled: true, heroImageUrl: 'https://cdn.example.org/banner.png' };
        show('public.sounds');
        expect(within(tab(/^Link preview/)).queryByText('Fix')).toBeNull();
    });

    it('the old pages are gone: no Name and logo, no Colour, no Identity & theme, no Discord invite section', () => {
        for (const f of ['NameLogoPage', 'ColourPage', 'IdentityThemePage', 'IdentitySection']) {
            expect(existsSync(`components/views/admin/console/publicFace/${f}.tsx`), f).toBe(false);
        }
        expect(existsSync('components/views/admin/console/connections/ClientInviteSection.tsx')).toBe(false);
    });

    it('fields that render nowhere are not offered: no welcome title, no keywords, no card size, no hero title', () => {
        const fields = (re: RegExp) => screen.queryAllByLabelText(re).filter((el) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName));
        for (const id of Object.keys(PAGES)) {
            const v = show(id);
            expect(fields(/welcome/i), id).toEqual([]);
            expect(fields(/keywords/i), id).toEqual([]);
            expect(fields(/card size/i), id).toEqual([]);
            expect(fields(/card title/i), id).toEqual([]);
            v.unmount();
        }
    });
});

describe('Sounds: one Save, sending only its own changed fields', () => {
    it('the sounds\' Save sends the changed sound alone: no blob, no name, no address write', async () => {
        show('public.sounds');
        fireEvent.change(screen.getByLabelText('Radio squelch'), { target: { value: 'https://cdn.example.org/squelch.mp3' } });
        expect(screen.getByTestId('section-status')).toHaveTextContent('1 unsaved change');
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        expect(h.updateBrandingConfig).toHaveBeenCalledWith({ radioSquelchUrl: 'https://cdn.example.org/squelch.mp3' });
        expect(h.updateSystemConfig).not.toHaveBeenCalled();
        expect(h.updateBrandingIdentity).not.toHaveBeenCalled();
    });

    it('draws the sounds alone: no members shell beside them', () => {
        show('public.sounds');
        expect(screen.queryByTestId('members-preview')).toBeNull();
    });

    it('a draft outlives a move to another tab: the tab says Unsaved meanwhile, and the page opens on it again', () => {
        const v = show('public.sounds');
        fireEvent.change(screen.getByLabelText('Radio squelch'), { target: { value: 'https://cdn.example.org/squelch.mp3' } });
        v.unmount();
        const c = show('public.preview');
        expect(within(tab(/^Sounds/)).getByText('Unsaved')).toBeInTheDocument();
        c.unmount();
        show('public.sounds');
        expect((screen.getByLabelText('Radio squelch') as HTMLInputElement).value).toBe('https://cdn.example.org/squelch.mp3');
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        expect(within(tab(/^Sounds/)).queryByText('Unsaved')).toBeNull();
    });

    it('another admin\'s save lands under an open draft: a field typed and typed back follows it, and the next save never reverts it', async () => {
        h.branding = { ...h.branding, radioMicCueUrl: 'https://cdn.example.org/mic.mp3' };
        const v = show('public.sounds');
        const mic = () => screen.getByLabelText('Radio mic click') as HTMLInputElement;
        fireEvent.change(mic(), { target: { value: 'https://cdn.example.org/mic2.mp3' } });
        fireEvent.change(mic(), { target: { value: 'https://cdn.example.org/mic.mp3' } });
        expect(screen.getByTestId('section-status')).toHaveTextContent('Nothing unsaved.');
        fireEvent.change(screen.getByLabelText('Radio squelch'), { target: { value: 'https://cdn.example.org/squelch.mp3' } });
        h.branding = { ...h.branding, radioMicCueUrl: 'https://cdn.example.org/mic-new.mp3' };
        v.rerender(<SoundsPage page="public.sounds" item={null} />);
        expect(mic().value).toBe('https://cdn.example.org/mic-new.mp3');
        expect(screen.getByTestId('section-status')).toHaveTextContent('1 unsaved change');
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        // The mic click is not sent at all: the server keeps the other admin's.
        expect(h.updateBrandingConfig.mock.calls[0][0]).toEqual({ radioSquelchUrl: 'https://cdn.example.org/squelch.mp3' });
    });

    it('a refused page says the server\'s words there, and another page\'s draft stays kept, unsaved and unwritten', async () => {
        const n = show('public.sounds');
        fireEvent.change(screen.getByLabelText('Radio squelch'), { target: { value: 'https://cdn.example.org/squelch.mp3' } });
        n.unmount();
        show('public.preview');
        fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'New title' } });
        h.updateOpenGraphConfig.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions. (ref: 77aa)'));
        fireEvent.click(screen.getByRole('button', { name: 'Save link preview' }));
        const failed = await screen.findByTestId('section-save-failed');
        expect(failed).toHaveTextContent('The link preview did not save.');
        expect(failed).toHaveTextContent(/Forbidden: Insufficient permissions\.$/);
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
        expect(within(tab(/^Sounds/)).getByText('Unsaved')).toBeInTheDocument();
    });
});

describe("Sounds · all six, the emergency message's first: none, the built-in tone or its own file", () => {
    const choice = (name: string) => screen.getByRole('radio', { name });
    const note = () => screen.getByTestId('eam-sound-note');
    const fileField = () => screen.queryByLabelText('Emergency message file') as HTMLInputElement | null;

    it('the page holds the emergency message\'s sound and the five others, and counts how many play', () => {
        show('public.sounds');
        expect(screen.getByTestId('eam-tone-choice')).toBeInTheDocument();
        for (const label of ['Sign-in sound', 'New request sound', 'Assignment sound', 'Radio mic click', 'Radio squelch']) expect(screen.getByLabelText(label)).toBeInTheDocument();
        expect(screen.getByTestId('sounds-count')).toHaveTextContent('0 of 6 set');
    });

    it('an org that never chose reads None, the seeded third-party default included: no file field, nothing hot-linked', () => {
        h.branding = { ...h.branding, eamSoundUrl: SEEDED_EAM };
        show('public.sounds');
        expect(choice('None')).toHaveAttribute('aria-checked', 'true');
        expect(note()).toHaveTextContent('No sound. The message still takes over the screen.');
        expect(fileField()).toBeNull();
        expect(document.body.textContent).not.toContain('myinstants');
    });

    it('an org from before the choice that set its own https file reads Your own file; a stored choice wins over the URL', () => {
        h.branding = { ...h.branding, eamSoundUrl: 'https://cdn.example.org/eam.mp3' };
        const v = show('public.sounds');
        expect(choice('Your own file')).toHaveAttribute('aria-checked', 'true');
        expect(fileField()?.value).toBe('https://cdn.example.org/eam.mp3');
        v.unmount();
        h.branding = { ...h.branding, eamSoundUrl: 'https://cdn.example.org/eam.mp3', eamTone: 'none' };
        show('public.sounds');
        expect(choice('None')).toHaveAttribute('aria-checked', 'true');
        expect(fileField()).toBeNull();
    });

    it('a link saved under Your own file reads back after the save, never a blank field', async () => {
        // The server merges the keys sent; the landing merges them into the slice.
        h.updateBrandingConfig.mockImplementation(async (c) => { h.branding = { ...h.branding, ...(c as Record<string, unknown>) }; });
        const v = show('public.sounds');
        fireEvent.click(choice('Your own file'));
        fireEvent.change(fileField() as HTMLInputElement, { target: { value: SEEDED_EAM } });
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        expect(h.updateBrandingConfig.mock.calls[0][0]).toEqual({ eamTone: 'file', eamSoundUrl: SEEDED_EAM });
        v.rerender(<SoundsPage page={'public.sounds' as ConsolePageId} item={null} />);
        await waitFor(() => expect(fileField()?.value).toBe(SEEDED_EAM));
        v.unmount();
        show('public.sounds');
        expect(fileField()?.value).toBe(SEEDED_EAM);
    });

    it('choosing the built-in tone saves the choice itself, and nothing else', async () => {
        show('public.sounds');
        fireEvent.click(choice('Built-in tone'));
        expect(note()).toHaveTextContent('A short two-tone alarm, played once.');
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        expect(h.updateBrandingConfig).toHaveBeenCalledWith({ eamTone: 'builtin' });
    });

    it('its own file needs a file: an empty or non-https link is said and Save waits; a good one saves both keys', async () => {
        show('public.sounds');
        fireEvent.click(choice('Your own file'));
        expect(screen.getByText('Add an https link to an .mp3 file.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save sounds' })).toBeDisabled();
        fireEvent.change(fileField() as HTMLInputElement, { target: { value: 'http://cdn.example.org/eam.mp3' } });
        expect(screen.getByText('Use an https link to an .mp3 file.')).toBeInTheDocument();
        fireEvent.change(fileField() as HTMLInputElement, { target: { value: 'https://cdn.example.org/eam.mp3' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        expect(h.updateBrandingConfig.mock.calls[0][0]).toEqual({ eamTone: 'file', eamSoundUrl: 'https://cdn.example.org/eam.mp3' });
    });

    it('a CHANGED sound the server would drop is said first and Save waits; an untouched legacy one never blocks a save (and is not sent)', async () => {
        h.branding = { ...h.branding, bootSoundUrl: 'http://legacy.example.org/boot.mp3' };
        show('public.sounds');
        fireEvent.change(screen.getByLabelText('New request sound'), { target: { value: 'http://cdn.example.org/new.mp3' } });
        expect(screen.getByText('Use an https link to an .mp3 file.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save sounds' })).toBeDisabled();
        fireEvent.change(screen.getByLabelText('New request sound'), { target: { value: 'https://cdn.example.org/new.mp3' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBrandingConfig).toHaveBeenCalledTimes(1));
        expect(h.updateBrandingConfig.mock.calls[0][0]).toEqual({ newRequestSoundUrl: 'https://cdn.example.org/new.mp3' });
    });
});

describe('Link preview: the fallbacks said, and the one chain drawn', () => {
    it('says what its Fix is about, at the picture; the browser colour reads None while empty', () => {
        show('public.preview');
        expect(screen.getByTestId('preview-image-fix')).toHaveTextContent('No picture yet: a shared link shows the words alone.');
        expect(screen.getByLabelText('Browser colour')).toHaveAttribute('placeholder', 'None');
        cleanup();
        h.og = { ...h.og, imageUrl: 'https://cdn.example.org/card.png' };
        show('public.preview');
        expect(screen.queryByTestId('preview-image-fix')).toBeNull();
    });

    it('each empty field says its fallback: your name, the About or the tagline, the banner', () => {
        show('public.preview');
        expect(screen.getByLabelText('Page title')).toHaveAttribute('placeholder', 'Your name');
        expect(document.body.textContent).toContain('Empty: the start of your About while the page is public, else your tagline.');
        expect(document.body.textContent).toContain('Empty: your banner while the page is public.');
    });

    it('the card draws the fallback chain: an empty title is the name, an empty description the tagline while the page is off', () => {
        h.og = { ...h.og, title: '', description: '' };
        show('public.preview');
        const card = screen.getByTestId('preview-card');
        expect(card).toHaveTextContent('Jim’s Rescue');
        expect(card).toHaveTextContent('Nobody stays stranded');
    });

    it('a public page with a banner gives the card its picture, and the Fix line goes', () => {
        h.page = { ...h.page, enabled: true, heroImageUrl: 'https://cdn.example.org/banner.png' };
        show('public.preview');
        expect(screen.queryByTestId('preview-image-fix')).toBeNull();
        expect(within(screen.getByTestId('preview-card')).queryByTestId('preview-card-noimage')).toBeNull();
    });

    it('a picture that will not load is said on the card, never drawn broken', () => {
        h.page = { ...h.page, enabled: true, heroImageUrl: 'https://cdn.example.org/gone.png' };
        show('public.preview');
        const card = screen.getByTestId('preview-card');
        fireEvent.error(card.querySelector('img') as HTMLImageElement);
        expect(card.querySelector('img')).toBeNull();
        expect(within(card).getByTestId('preview-card-broken')).toHaveTextContent('The picture did not load from its address.');
    });

    it('writes the server\'s blob with the draft on top: the keywords and card size it no longer shows are kept', async () => {
        show('public.preview');
        fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Jim’s Rescue · SAR' } });
        fireEvent.change(screen.getByLabelText('Browser colour'), { target: { value: '#0E7490' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save link preview' }));
        await waitFor(() => expect(h.updateOpenGraphConfig).toHaveBeenCalledTimes(1));
        expect(h.updateOpenGraphConfig.mock.calls[0][0]).toMatchObject({ title: 'Jim’s Rescue · SAR', themeColor: '#0e7490', keywords: 'kept, too', twitterCard: 'summary' });
        expect(h.updateBrandingConfig).not.toHaveBeenCalled();
    });
});

describe('Identity\'s colour band (was the Colour page)', () => {
    it('the switch takes effect at once: on writes the colour in the picker; off keeps it for next time', async () => {
        const v = show('public.name');
        fireEvent.click(accentRadios()[0]);
        fireEvent.click(screen.getByRole('switch', { name: 'Use our own accent' }));
        await waitFor(() => expect(h.updateThemeConfig).toHaveBeenCalledWith({ enabled: true, accent: ACCENT_PRESETS[0].hex, surface: 'dark' }));
        v.unmount();
        clearKeptDrafts();
        h.theme = { enabled: true, accent: '#f0b429', surface: 'light' };
        h.updateThemeConfig.mockClear();
        show('public.name');
        fireEvent.click(screen.getByRole('switch', { name: 'Use our own accent' }));
        await waitFor(() => expect(h.updateThemeConfig).toHaveBeenCalledWith({ enabled: false, accent: '#f0b429', surface: 'light' }));
        expect(h.updateBrandingIdentity).not.toHaveBeenCalled();
    });

    it('opens on the saved colour even while switched off, and on the default cyan with none', () => {
        h.theme = { enabled: false, accent: '#d94f5c', surface: 'dark' };
        const v = show('public.name');
        expect(accentRadios().find((r) => r.getAttribute('aria-checked') === 'true')?.getAttribute('data-hex')).toBe('#d94f5c');
        v.unmount();
        h.theme = { enabled: false };
        show('public.name');
        expect(accentRadios().find((r) => r.getAttribute('aria-checked') === 'true')?.getAttribute('data-hex')).toBe(DEFAULT_ACCENT);
        expect(screen.queryByTestId('accent-reset')).toBeNull();
    });

    it('A low-contrast navy is not refused — the measure says the text was lightened, and Save sends the colour alone', async () => {
        h.theme = { enabled: true, accent: '#f0b429', surface: 'dark' };
        show('public.name');
        fireEvent.change(screen.getByLabelText('Or your own'), { target: { value: NAVY } });
        expect(fitAccentForGround(NAVY, 'dark')?.adjusted).toBe(true);
        expect(screen.getByTestId('theme-fit-note')).toHaveTextContent(/lightened until it clears 4\.5:1/);
        expect(screen.getByTestId('measure-text')).toHaveTextContent(/AA$/);
        const save = screen.getByTestId('identity-save');
        expect(save).not.toBeDisabled();
        fireEvent.click(save);
        await waitFor(() => expect(h.updateThemeConfig).toHaveBeenCalledWith({ enabled: true, accent: NAVY, surface: 'dark' }));
        expect(h.updateBrandingIdentity).not.toHaveBeenCalled();
    });

    it('Reset to the default puts the console cyan in the picker; the generated ramp is seven stops', () => {
        h.theme = { enabled: true, accent: '#f0b429', surface: 'dark' };
        show('public.name');
        expect(screen.getByTestId('theme-ramp').children).toHaveLength(7);
        fireEvent.click(screen.getByTestId('accent-reset'));
        expect(accentRadios().find((r) => r.getAttribute('aria-checked') === 'true')?.getAttribute('data-hex')).toBe(DEFAULT_ACCENT);
    });

    it('a refused switch says so in words beside it and changes nothing else', async () => {
        h.updateThemeConfig.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions.'));
        show('public.name');
        fireEvent.click(screen.getByRole('switch', { name: 'Use our own accent' }));
        expect(await screen.findByTestId('theme-switch-failed')).toHaveTextContent('Your accent was not switched on.');
        expect(screen.getByTestId('theme-switch-failed')).toHaveTextContent('Forbidden: Insufficient permissions.');
        expect(h.updateBrandingIdentity).not.toHaveBeenCalled();
    });
});
