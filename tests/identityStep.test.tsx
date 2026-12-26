import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import React from 'react';
import type { BrandingConfig, PublicPageConfig, ThemeConfig } from '../types';
import { ACCENT_PRESETS } from '../lib/accentPresets';
import { DONE_ROWS } from '../components/views/onboarding/setup/setupWizardCopy';
import {
    DEFAULT_ACCENT,
    draftFromServer,
    IDENTITY_WRITES,
    identityPatchOf,
    MAX_NAME,
    mergeServerIdentity,
    themePayload,
    validateIdentity,
    WRITE_FAILED,
    WRITE_FAILED_BODY,
    WRITE_LATER_IN,
} from '../components/views/admin/appearance/identityForm';

/**
 * The real step against mocked contexts and the REAL DoorShell, pinned by driving the UI.
 *   - SAVE AND CONTINUE writes in order — the identity (`admin:update_branding_identity`, ONLY
 *     the touched name, icon, motto and banner), then the theme — the page's switch untouched
 *     (it stays OFF), then `onContinue` once.
 *   - the draft reaches the door frame — name, motto, banner — and picking Light flips
 *     `data-ground` on the shell's OWN root, never on <body>;
 *   - a failed write stops the sequence and the risk banner names WHICH of the two did not save;
 *   - the banner's body names the console page where THAT write's fields live: Branding › Identity for
 *     both.
 *   - BACK never writes; an empty name and a 61-character name are refused before any write; a
 *     viewer without the theme permission sees neither picker and the theme write is skipped;
 *   - a server blob landing under a half-typed motto keeps the motto; once a write has LANDED its
 *     fields stop being dirty and a renamed server blob flows into them (clearDirty, per write).
 */

const BRANDING: BrandingConfig = {
    name: 'Jim’s Rescue',
    iconUrl: '/media/cross-swords.png',
    loginTitle: 'Welcome back',
    dutyMode: 'availability',
    bootSoundUrl: 'https://cdn.example/boot.mp3',
};

const PAGE: PublicPageConfig = {
    enabled: false,
    motto: '',
    blurb: '',
    heroImageUrl: '',
    profileImageUrl: '',
    modules: { stats: true, testimonials: false, services: true, links: false },
    links: [],
    featuredTestimonialIds: [],
};

const PROJECTION = {
    enabled: true,
    org: { name: 'SERVER NAME', iconUrl: '' },
    motto: 'SERVER MOTTO',
    heroImageUrl: '',
    profileImageUrl: '',
    notices: [],
    blurbHtml: '<p>We run crewed medical flights.</p>',
    modules: { stats: true, testimonials: false, services: true, links: false },
    links: [],
    purpose: 'both',
    tags: [],
    founded: 2952,
    memberCount: 412,
    answering: true,
    openings: [],
    stats: null,
};

const h = vi.hoisted(() => ({
    branding: {} as BrandingConfig,
    page: {} as PublicPageConfig,
    theme: { enabled: false } as Partial<ThemeConfig>,
    calls: [] as Array<[string, unknown]>,
    updateBranding: vi.fn(async (_c: unknown) => {}),
    updatePage: vi.fn(async (_c: unknown) => {}),
    updateIdentity: vi.fn(async (_c: unknown) => {}),
    updateTheme: vi.fn(async (_c: unknown) => {}),
    hasPermission: vi.fn((_p: string) => true),
    getPublicPreview: vi.fn(async (): Promise<unknown> => ({})),
}));

vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: h.branding,
        publicPageConfig: h.page,
        themeConfig: h.theme,
        updateBrandingConfig: h.updateBranding,
        updatePublicPageConfig: h.updatePage,
        updateBrandingIdentity: h.updateIdentity,
        updateThemeConfig: h.updateTheme,
    }),
}));
vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({ hasPermission: h.hasPermission }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getPublicPreview: (...args: unknown[]) => (h.getPublicPreview as (...a: unknown[]) => unknown)(...args),
        uploadOrgMedia: vi.fn(async () => ({ url: 'https://cdn.example/org/x.webp', key: 'org/x.webp', visibility: 'public' })),
    },
}));

const IdentityStep = (await import('../components/views/onboarding/setup/IdentityStep')).default;

const nameField = () => screen.getByLabelText(/^Org name/) as HTMLInputElement;
const mottoField = () => screen.getByLabelText(/^Motto/) as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: /Save and continue/i });
const shell = () => screen.getByTestId('door-shell');
const accentRadios = () => within(screen.getByRole('radiogroup', { name: 'Accent' })).getAllByRole('radio');
const surfaceRadios = () => within(screen.getByRole('radiogroup', { name: 'Surface' })).getAllByRole('radio');

const mount = (props: Partial<React.ComponentProps<typeof IdentityStep>> = {}) => {
    const onBack = vi.fn();
    const onContinue = vi.fn();
    const view = render(<IdentityStep onBack={onBack} onContinue={onContinue} stepIndex={2} stepCount={6} {...props} />);
    return { ...view, onBack, onContinue };
};

const settled = async () => {
    await waitFor(() => expect(screen.getByTestId('door-draft-frame').getAttribute('data-projection')).not.toBe('loading'));
};

beforeEach(() => {
    h.branding = { ...BRANDING };
    h.page = { ...PAGE, modules: { ...PAGE.modules } };
    h.theme = { enabled: false };
    h.calls = [];
    h.updateBranding.mockReset().mockImplementation(async (c: unknown) => { h.calls.push(['branding', c]); });
    h.updatePage.mockReset().mockImplementation(async (c: unknown) => { h.calls.push(['publicPage', c]); });
    h.updateIdentity.mockReset().mockImplementation(async (c: unknown) => { h.calls.push(['identity', c]); });
    h.updateTheme.mockReset().mockImplementation(async (c: unknown) => { h.calls.push(['theme', c]); });
    h.hasPermission.mockReset().mockImplementation(() => true);
    h.getPublicPreview.mockReset().mockResolvedValue(PROJECTION);
});

describe('identityForm — the pure half', () => {
    it('draftFromServer reads the four blobs; a disabled theme gives the console default accent (a curated preset) on dark', () => {
        const d = draftFromServer({ brandingConfig: BRANDING, publicPageConfig: { ...PAGE, motto: 'Go', heroImageUrl: 'https://x/y.png' }, themeConfig: { enabled: false, accent: '#123456', surface: 'light' } });
        expect(d).toEqual({ name: 'Jim’s Rescue', iconUrl: '/media/cross-swords.png', motto: 'Go', heroImageUrl: 'https://x/y.png', accent: DEFAULT_ACCENT, surface: 'light' });
        expect(ACCENT_PRESETS.some((p) => p.hex === DEFAULT_ACCENT)).toBe(true);
        expect(draftFromServer({ brandingConfig: BRANDING, publicPageConfig: PAGE, themeConfig: { enabled: true, accent: '#ABCDEF' } }).accent).toBe('#abcdef');
        expect(draftFromServer({ brandingConfig: BRANDING, publicPageConfig: PAGE, themeConfig: { enabled: true, accent: 'nope', surface: 'sepia' as unknown as 'dark' } })).toMatchObject({ accent: DEFAULT_ACCENT, surface: 'dark' });
    });

    it('the identity patch carries ONLY the touched identity fields (the name trimmed), never a switch or a blob; the theme is enabled', () => {
        const draft = { ...draftFromServer({ brandingConfig: BRANDING, publicPageConfig: PAGE, themeConfig: undefined }), name: '  New Name ', motto: 'Nobody stays stranded', heroImageUrl: 'https://cdn.example/b.png', accent: '#f0b429', surface: 'light' as const };
        expect(identityPatchOf(draft, new Set(['name', 'motto', 'heroImageUrl', 'accent']))).toEqual({ name: 'New Name', motto: 'Nobody stays stranded', heroImageUrl: 'https://cdn.example/b.png' });
        expect(identityPatchOf(draft, new Set(['iconUrl']))).toEqual({ iconUrl: '/media/cross-swords.png' });
        // Nothing of the identity touched: no identity write at all.
        expect(identityPatchOf(draft, new Set(['accent', 'surface']))).toBeNull();
        expect(identityPatchOf(draft, new Set())).toBeNull();
        expect(themePayload(draft)).toEqual({ enabled: true, accent: '#f0b429', surface: 'light' });
    });

    it('mergeServerIdentity keeps only the dirty fields; validateIdentity refuses an empty name, an over-long motto and a non-https banner', () => {
        const draft = { name: 'Typed', motto: 'Typed motto', accent: '#f0b429', surface: 'dark' as const, iconUrl: '', heroImageUrl: '' };
        const server = { name: 'Server', motto: 'Server motto', accent: '#4cc3f5', surface: 'light' as const, iconUrl: '/media/i.png', heroImageUrl: '' };
        expect(mergeServerIdentity(draft, server, new Set(['motto']))).toEqual({ ...server, motto: 'Typed motto' });
        expect(validateIdentity(draft)).toBeNull();
        expect(validateIdentity({ ...draft, name: '   ' })).toMatch(/name/i);
        expect(validateIdentity({ ...draft, motto: 'x'.repeat(121) })).toMatch(/120/);
        expect(validateIdentity({ ...draft, heroImageUrl: 'http://insecure/b.png' })).toMatch(/https/);
        expect(validateIdentity({ ...draft, iconUrl: '/media/cross-swords.png' })).toBeNull();
        expect(validateIdentity({ ...draft, iconUrl: 'javascript:alert(1)' })).toMatch(/https/);
    });

    // Kill: drop the `name.length > MAX_NAME` line (the input's maxLength stops typing, never a
    // pasted or programmatic value) — the 61-char name would validate. Kill (boundary): `>=` —
    // the 60-char name would be refused.
    it('validateIdentity refuses a 61-character name by naming the cap, and takes exactly 60 (the brief: ORG NAME max 60)', () => {
        const draft = { name: 'Typed', motto: '', accent: '#f0b429', surface: 'dark' as const, iconUrl: '', heroImageUrl: '' };
        expect(MAX_NAME).toBe(60);
        expect(validateIdentity({ ...draft, name: 'x'.repeat(61) })).toMatch(/60/);
        expect(validateIdentity({ ...draft, name: 'x'.repeat(60) })).toBeNull();
        // The cap is on the TRIMMED name: padding never pushes a 60-char name over it.
        expect(validateIdentity({ ...draft, name: `  ${'x'.repeat(60)}  ` })).toBeNull();
    });

    // The stated location is the real one: every field the step writes is Branding › Identity's now.
    it('WRITE_FAILED_BODY names the console page where THAT write’s fields live: Identity for both', () => {
        expect(IDENTITY_WRITES).toEqual(['identity', 'theme']);
        expect(WRITE_LATER_IN).toEqual({ identity: 'Admin console › Branding › Identity', theme: 'Admin console › Branding › Identity' });
        for (const write of IDENTITY_WRITES) {
            expect(WRITE_FAILED_BODY[write]).toMatch(/^What saved before it is kept\. Fix it and try again, or finish this later in /);
            expect(WRITE_FAILED_BODY[write].endsWith(`${WRITE_LATER_IN[write]}.`)).toBe(true);
            expect(WRITE_FAILED_BODY[write]).not.toMatch(/Name and logo|Colour|Public page|Identity & theme/);
        }
        // Parity with the DONE step's where-rows — the two places that name the tabs move together.
        // Kill: rename the tab in one of them only.
        const whereOf = (key: string) => DONE_ROWS.find((r) => r.key === key)?.where;
        expect(WRITE_LATER_IN.identity).toBe(whereOf('identity'));
        expect(WRITE_LATER_IN.theme).toBe(whereOf('colour'));
    });
});

describe('IdentityStep — the card', () => {
    it('draws the eyebrow, the title and lede, the six fields, BACK + SAVE AND CONTINUE, the OFF note, and the door frame wearing the SERVER identity', async () => {
        mount();
        // The eyebrow is the rail's own (VerifyBits.Eyebrow): a mono label in the org's ACCENT, as every
        // other card on the rail paints it — never the dim tone. Kill: `tone="dim"` on the eyebrow.
        const eyebrow = screen.getByText('STEP 3 OF 6');
        expect(eyebrow.className.split(/\s+/)).toContain('text-accent');
        expect(eyebrow.className.split(/\s+/)).not.toContain('text-dim');
        expect(eyebrow.className.split(/\s+/)).toContain('font-mono');
        // The card title is the page's h1 — one heading register per shell (the shell has none). Kill: `<h2>`.
        expect(screen.getByRole('heading', { level: 1, name: 'Make it look like your org' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 2, name: 'Make it look like your org' })).toBeNull();
        expect(screen.getByText('Everything here is changeable later from settings. Members see it the moment you finish.')).toBeInTheDocument();
        expect(nameField().value).toBe('Jim’s Rescue');
        expect(nameField()).toBeRequired();
        expect(mottoField().value).toBe('');
        expect(accentRadios()).toHaveLength(7);
        expect(surfaceRadios()).toHaveLength(2);
        expect(screen.getByText('Used for buttons, links, the plate and the banner glow.')).toBeInTheDocument();
        // The two ImageFields: the label names the drop zone (Upload mode), and the zone is the kit's.
        expect(screen.getByLabelText('Icon')).toHaveAttribute('data-testid', 'image-field-zone');
        expect(screen.getByLabelText('Banner')).toHaveAttribute('data-testid', 'image-field-zone');
        // The icon is SET (the seed) so its zone reads Replace; the banner is empty so its zone carries the drop word.
        expect(within(screen.getByLabelText('Icon')).getByText('Replace')).toBeInTheDocument();
        expect(screen.getByLabelText('Icon').querySelector('img')).toHaveAttribute('src', '/media/cross-swords.png');
        expect(within(screen.getByLabelText('Banner')).getByText('Drop an image · 1600×420')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
        expect(saveButton()).toBeInTheDocument();
        expect(screen.getByTestId('identity-page-state').getAttribute('data-page-on')).toBe('false');
        expect(screen.getByText('Public page is off')).toBeInTheDocument();
        expect(screen.getByText(/Finishing setup never publishes anybody/)).toBeInTheDocument();
        expect(screen.getByText('Live preview')).toBeInTheDocument();
        expect(screen.getByText('Front door')).toBeInTheDocument();
        await settled();
        expect(screen.getByTestId('door-draft-frame').getAttribute('data-projection')).toBe('server');
        expect(h.getPublicPreview).toHaveBeenCalledTimes(1);
        // The server's base, the DRAFT identity on top: the org's saved name, not the projection's.
        expect(screen.getByTestId('door-name')).toHaveTextContent('Jim’s Rescue');
        expect(screen.queryByTestId('door-motto')).toBeNull();
        // The page is OFF on the server, so the door is forced off whatever the preview projection says.
        expect(shell().getAttribute('data-door-mode')).toBe('off');
        // ...and drawn as the sign-in door a visitor gets while the page is off: no band, no banner, and the card
        // speaks the private page's words although the preview projection reads as published.
        expect(shell().getAttribute('data-door-face')).toBe('sign-in');
        expect(screen.queryByTestId('door-band-name')).toBeNull();
        expect(screen.queryByTestId('door-hero')).toBeNull();
        expect(screen.getByTestId('door-signin-body')).toHaveTextContent('Sign in with Discord to submit a service request, join the org, or access restricted areas.');
        expect(screen.getByTestId('door-preview-strip')).toBeInTheDocument();
    });

    it('the draft reaches the sign-in door (name, motto; never the banner) and picking Light flips data-ground on the shell root, never on <body>', async () => {
        mount();
        await settled();
        fireEvent.change(nameField(), { target: { value: 'Halloway Rescue' } });
        fireEvent.change(mottoField(), { target: { value: 'Nobody stays stranded' } });
        expect(screen.getByTestId('door-name')).toHaveTextContent('Halloway Rescue');
        expect(screen.getByTestId('door-motto')).toHaveTextContent('Nobody stays stranded');
        // The banner is the public page's: pasted with the page off, the sign-in door draws no hero and no band.
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Banner source' })).getAllByRole('radio')[1]);
        fireEvent.change(screen.getByLabelText('Banner'), { target: { value: 'https://cdn.example/banner.png' } });
        expect(screen.queryByTestId('door-hero')).toBeNull();
        expect(screen.queryByTestId('door-band-name')).toBeNull();
        // The ground flips on the shell's own root — and DARK is written too.
        expect(shell().getAttribute('data-ground')).toBe('dark');
        expect(shell().style.getPropertyValue('--sf-brand')).toMatch(/^oklch\(/);
        fireEvent.click(surfaceRadios()[1]);
        expect(shell().getAttribute('data-ground')).toBe('light');
        expect(document.body.hasAttribute('data-ground')).toBe(false);
        expect(document.body.style.getPropertyValue('--sf-brand')).toBe('');
        fireEvent.click(surfaceRadios()[0]);
        expect(shell().getAttribute('data-ground')).toBe('dark');
        expect(document.body.hasAttribute('data-ground')).toBe(false);
        // A swatch re-tints the frame: the brand var follows the picked hex.
        const before = shell().style.getPropertyValue('--sf-brand');
        fireEvent.click(accentRadios()[2]);
        expect(shell().style.getPropertyValue('--sf-brand')).not.toBe(before);
    });

    it('SAVE AND CONTINUE writes the identity patch → theme, the page untouched, then onContinue once', async () => {
        const { onContinue } = mount();
        await settled();
        fireEvent.change(nameField(), { target: { value: 'Halloway Rescue' } });
        fireEvent.change(mottoField(), { target: { value: 'Nobody stays stranded' } });
        fireEvent.click(accentRadios()[0]);
        fireEvent.click(surfaceRadios()[1]);
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.calls.map(([w]) => w)).toEqual(['identity', 'theme']);
        // Only the two fields typed: never the icon or the banner left as they were, never a blob or a switch.
        expect(h.calls[0][1]).toEqual({ name: 'Halloway Rescue', motto: 'Nobody stays stranded' });
        expect(h.updateBranding).not.toHaveBeenCalled();
        expect(h.updatePage).not.toHaveBeenCalled();
        expect(h.calls[1][1]).toEqual({ enabled: true, accent: ACCENT_PRESETS[0].hex, surface: 'light' });
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a refused identity write stops the sequence: the risk banner names it (with the server’s reason), the theme write is not attempted, onContinue is not called', async () => {
        h.updateIdentity.mockImplementation(async () => { throw new Error('heroImageUrl must be an https URL ending in .png, .jpg, .jpeg, .gif, .webp, or .avif'); });
        const { onContinue } = mount();
        await settled();
        fireEvent.change(nameField(), { target: { value: 'Halloway Rescue' } });
        fireEvent.click(saveButton());
        const banner = await screen.findByTestId('identity-save-failed');
        expect(banner).toHaveAttribute('role', 'alert');
        expect(banner.getAttribute('data-write')).toBe('identity');
        expect(banner).toHaveTextContent(WRITE_FAILED.identity);
        expect(banner).toHaveTextContent(/heroImageUrl must be an https URL/);
        expect(banner).toHaveTextContent(/What saved before it is kept/);
        expect(banner).toHaveTextContent(WRITE_FAILED_BODY.identity);
        expect(banner).toHaveTextContent(/finish this later in Admin console › Branding › Identity\./);
        expect(banner).not.toHaveTextContent(/Name and logo|Public page|Identity & theme/);
        expect(h.updateIdentity).toHaveBeenCalledTimes(1);
        expect(h.updateTheme).not.toHaveBeenCalled();
        expect(onContinue).not.toHaveBeenCalled();
        // The button is usable again.
        expect(saveButton()).not.toBeDisabled();
    });

    it('with no identity field touched the identity write is not sent; the theme still is', async () => {
        const { onContinue } = mount();
        await settled();
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.calls.map(([w]) => w)).toEqual(['theme']);
        expect(h.updateIdentity).not.toHaveBeenCalled();
    });

    it('a failed SECOND write names the theme half and Identity; the first stays landed and onContinue is not called', async () => {
        h.updateTheme.mockImplementation(async () => { throw new Error('theme refused'); });
        const { onContinue } = mount();
        await settled();
        fireEvent.change(mottoField(), { target: { value: 'Go' } });
        fireEvent.click(saveButton());
        const banner = await screen.findByTestId('identity-save-failed');
        expect(banner.getAttribute('data-write')).toBe('theme');
        expect(banner).toHaveTextContent(WRITE_FAILED.theme);
        expect(banner).toHaveTextContent(/theme refused/);
        expect(banner).toHaveTextContent(WRITE_FAILED_BODY.theme);
        expect(banner).toHaveTextContent(/finish this later in Admin console › Branding › Identity\./);
        expect(banner).not.toHaveTextContent(/Public page/);
        expect(h.calls.map(([w]) => w)).toEqual(['identity']);
        expect(h.updateTheme).toHaveBeenCalledTimes(1);
        expect(onContinue).not.toHaveBeenCalled();
    });

    it('BACK calls onBack and writes nothing; an emptied name is refused before any write', async () => {
        const { onBack, onContinue } = mount();
        await settled();
        fireEvent.change(mottoField(), { target: { value: 'half typed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(h.calls).toEqual([]);
        fireEvent.change(nameField(), { target: { value: '   ' } });
        fireEvent.click(saveButton());
        expect(await screen.findByRole('alert')).toHaveTextContent(/Give the org a name/);
        expect(h.calls).toEqual([]);
        expect(onContinue).not.toHaveBeenCalled();
    });

    it('without admin:config:theme the accent and surface are rendered OUT and the theme write is skipped (hide, don’t disable)', async () => {
        h.hasPermission.mockImplementation((p: string) => p !== 'admin:config:theme');
        const { onContinue } = mount();
        await settled();
        expect(screen.queryByRole('radiogroup', { name: 'Accent' })).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Surface' })).toBeNull();
        fireEvent.change(nameField(), { target: { value: 'Halloway Rescue' } });
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.calls.map(([w]) => w)).toEqual(['identity']);
    });

    it('the first step of a shell has no BACK; the step reads its position from the props', () => {
        mount({ onBack: undefined, stepIndex: 0, stepCount: 4 });
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
        expect(screen.getByText('STEP 1 OF 4')).toBeInTheDocument();
    });

    it('a server blob landing under a half-typed motto keeps the motto and takes the server’s name (the dirty merge)', async () => {
        const view = mount();
        await settled();
        fireEvent.change(mottoField(), { target: { value: 'Half typed' } });
        h.branding = { ...BRANDING, name: 'Renamed Elsewhere' };
        await act(async () => { view.rerender(<IdentityStep onBack={vi.fn()} onContinue={vi.fn()} stepIndex={2} stepCount={6} />); });
        expect(mottoField().value).toBe('Half typed');
        expect(nameField().value).toBe('Renamed Elsewhere');
    });

    // Kill: never call `clearDirty(write)` after a landed write — the typed name would stay dirty and the
    // renamed server blob could never reach the field. Kill (granularity): clear EVERY field on any success
    // instead of WRITE_FIELDS[write] — the accent, whose write FAILED, would follow the server's theme.
    it('once a write has LANDED its fields stop being dirty: a renamed server blob flows into the name, while the accent — whose write failed — stays the typed one (clearDirty, per write)', async () => {
        h.updateTheme.mockImplementation(async () => { throw new Error('theme refused'); });
        const view = mount();
        await settled();
        fireEvent.change(nameField(), { target: { value: 'Halloway Rescue' } });
        fireEvent.change(mottoField(), { target: { value: 'Nobody stays stranded' } });
        fireEvent.click(accentRadios()[3]);
        fireEvent.click(saveButton());
        // The identity lands; the theme is refused, so the step stays mounted with the banner.
        const banner = await screen.findByTestId('identity-save-failed');
        expect(banner.getAttribute('data-write')).toBe('theme');
        expect(h.calls.map(([w]) => w)).toEqual(['identity']);
        expect(nameField().value).toBe('Halloway Rescue');
        // The landed writes come back as the server's blobs (the refresh), then another admin renames the org
        // and a theme lands from elsewhere: the name is no longer dirty and FOLLOWS; the accent is still dirty and HOLDS.
        h.branding = { ...BRANDING, name: 'Renamed Elsewhere' };
        h.page = { ...PAGE, modules: { ...PAGE.modules }, motto: 'Nobody stays stranded' };
        h.theme = { enabled: true, accent: ACCENT_PRESETS[5].hex, surface: 'dark' };
        await act(async () => { view.rerender(<IdentityStep onBack={vi.fn()} onContinue={vi.fn()} stepIndex={2} stepCount={6} />); });
        expect(nameField().value).toBe('Renamed Elsewhere');
        expect(mottoField().value).toBe('Nobody stays stranded');
        expect(accentRadios()[3]).toHaveAttribute('aria-checked', 'true');
        expect(accentRadios()[5]).toHaveAttribute('aria-checked', 'false');
    });

    it('with the page ON the draft reaches the published page: the band carries the name and the hero draws a pasted banner', async () => {
        h.page = { ...PAGE, enabled: true };
        mount();
        await settled();
        fireEvent.change(nameField(), { target: { value: 'Halloway Rescue' } });
        expect(shell().getAttribute('data-door-face')).toBeNull();
        expect(screen.getByTestId('door-band-name')).toHaveTextContent('Halloway Rescue');
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Banner source' })).getAllByRole('radio')[1]);
        fireEvent.change(screen.getByLabelText('Banner'), { target: { value: 'https://cdn.example/banner.png' } });
        expect(screen.getByTestId('door-hero').querySelector('img')).toHaveAttribute('src', 'https://cdn.example/banner.png');
    });

    it('re-entered on an org whose page is ON: the note says so and the door is drawn as published', async () => {
        h.page = { ...PAGE, enabled: true };
        mount();
        await settled();
        expect(screen.getByTestId('identity-page-state').getAttribute('data-page-on')).toBe('true');
        expect(screen.getByText('Public page is on')).toBeInTheDocument();
        expect(shell().getAttribute('data-door-mode')).toBe('on');
    });

    it('A published page wears Branding alone, so the draft name is drawn and no other source is named', async () => {
        h.page = { ...PAGE, enabled: true };
        h.getPublicPreview.mockResolvedValue({ ...PROJECTION, org: { name: 'SERVER NAME', iconUrl: '' } });
        mount();
        await settled();
        expect(screen.getByTestId('door-name')).toHaveTextContent(nameField().value);
        expect(screen.queryByTestId('door-draft-face')).toBeNull();
    });

    it('With the page off the sign-in card keeps the branding, so the draft name is drawn over the profile\'s', async () => {
        h.getPublicPreview.mockResolvedValue({ ...PROJECTION, org: { name: 'PROFILE NAME', iconUrl: '' } });
        mount();
        await settled();
        expect(screen.getByTestId('door-name')).toHaveTextContent(nameField().value);
        expect(screen.queryByTestId('door-draft-face')).toBeNull();
    });

    it('when the preview cannot be fetched the door still draws, from the local OFF projection with the draft on it', async () => {
        h.getPublicPreview.mockRejectedValue(new Error('offline'));
        mount();
        await settled();
        expect(screen.getByTestId('door-draft-frame').getAttribute('data-projection')).toBe('local');
        expect(screen.getByTestId('door-name')).toHaveTextContent('Jim’s Rescue');
        expect(shell().getAttribute('data-door-mode')).toBe('off');
    });
});
