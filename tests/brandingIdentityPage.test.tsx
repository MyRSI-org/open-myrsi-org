import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { AUDIENCES, BRAND_WORDS, FIELD_AUDIENCES, IDENTITY_BOUNDS, type Audience, type BrandField } from '../lib/brandIdentity';

// =============================================================================
// The one place the org's identity is set. Driven through the real page against mocked contexts. Pinned.
//   - each drawn part: the plate (banner, logo, name n of 60, tagline, founded, members from the roster), the tags (n of 12),
//     recruiting, the colour band, About, the links and the partner code's words;
//   - who sees what: a colour-only viewer gets the picture and the band and never asks for `branding_face`; a branding-only
//     viewer gets no band;
//   - "Seen by": a change marks exactly the audiences FIELD_AUDIENCES names, and the save bar counts the changes and says
//     their reach;
//   - Save: the identity's changed keys first, then the colour, then the app's address after a name or logo, stopping at
//     the first refusal with words that say what saved;
//   - the copy-behind line and its Update their copy; Recruiting pressed again goes back to not said; the server's refusal
//     words at the field; a save the server began and could not finish said as unfinished, never "nothing saved"; the
//     address's own Try again; a failed `branding_face` said, never an empty;
//   - the old editors' ways kept: a tag added on a comma and on leaving the field, a picture's link pasted, the logo
//     removed to the seeded mark, the more links moved up and down and given an icon;
//   - the wall paints the default and marks no colour change while "Use our own accent" is off; Discord's colour is fixed.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    branding: {} as Record<string, unknown>,
    page: {} as Record<string, unknown>,
    theme: { enabled: false } as Record<string, unknown>,
    face: null as null | Record<string, unknown>,
    faceFails: false,
    reads: [] as string[],
    opened: [] as string[],
    order: [] as string[],
    updateBrandingIdentity: vi.fn<(c: Record<string, unknown>) => Promise<void>>(),
    updateThemeConfig: vi.fn<(c: Record<string, unknown>) => Promise<void>>(),
    updateSystemConfig: vi.fn<(u: string) => Promise<void>>(),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            if (q.startsWith('branding_face')) {
                if (h.faceFails) throw new Error('read failed');
                return h.face;
            }
            if (q.startsWith('console_page_meta')) return { page: 'public.name', permission: 'admin:config:branding', label: null, others: { state: 'ok', data: 1 } };
            throw new Error(`no read for ${q}`);
        },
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
        brandingConfig: h.branding, publicPageConfig: h.page, themeConfig: h.theme, openGraphConfig: {}, heroCardConfig: {},
        updateBrandingIdentity: h.updateBrandingIdentity, updateThemeConfig: h.updateThemeConfig, updateSystemConfig: h.updateSystemConfig,
        undoBrandingMove: vi.fn(), dismissBrandingMove: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ consolePage: 'public.name', consoleItem: null, openConsole: (p: string) => { h.opened.push(p); }, replaceConsole: vi.fn() }),
}));
// Tiptap has no place in jsdom; the About is a textarea that reports a one-paragraph doc. A typed change comes with its key, as in
// a browser (BlurbEditor counts nothing the editor emits before the admin first touches it). `editor-redraw` is the editor
// answering the value it was handed with its own drawing of it, untouched.
vi.mock('../components/shared/editor/MinimalRichEditor', () => ({
    default: ({ onChange }: { onChange: (json: unknown) => void }) => {
        const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
        return (
            <>
                <textarea
                    aria-label="About text"
                    onChange={(e) => {
                        e.target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
                        onChange(doc(e.target.value));
                    }}
                />
                <button type="button" data-testid="editor-redraw" onClick={() => onChange(doc('Drawn by the editor'))} />
            </>
        );
    },
}));

const IdentityPage = (await import('../components/views/admin/console/publicFace/IdentityPage')).default;
const { setGroundChoice } = await import('../lib/ground');
const { clearKeptDrafts } = await import('../components/views/admin/console/publicFace/draftStore');
const { MOVE_WORDS, reachWords } = await import('../components/views/admin/console/publicFace/brandModel');

const RSI = 'https://robertsspaceindustries.com/orgs/LYRAR';
const FACE = { listing: { alliancesOn: true, cardListed: true, acceptsApproaches: true }, memberCount: 64, copyBehind: false, move: null };

const show = () => render(<IdentityPage page="public.name" item={null} />);
const save = () => screen.getByTestId('identity-save');
const unsaved = () => screen.getByTestId('identity-unsaved');
const tile = (a: Audience) => document.querySelector(`[data-audience="${a}"]`) as HTMLElement;
const changing = () => AUDIENCES.filter((a) => tile(a).getAttribute('data-changes') === 'true');
const expectReach = (fields: BrandField[]) => {
    const want = new Set<Audience>(fields.flatMap((f) => FIELD_AUDIENCES[f]));
    expect(changing()).toEqual(AUDIENCES.filter((a) => want.has(a)));
};

beforeEach(() => {
    h.perms = new Set(['admin:config:branding', 'admin:config:theme', 'admin:config:metadata', 'admin:config:discord', 'hr:admin']);
    h.branding = { name: 'Jim’s Rescue', iconUrl: '/media/cross-swords.png' };
    h.page = { motto: 'Nobody stays stranded', founded: 2952, tags: ['Rescue', 'Medical'], recruiting: 'Open', discordUrl: 'https://discord.gg/lyra', rsiUrl: RSI, websiteUrl: '', links: [], blurb: '', heroImageUrl: '' };
    h.theme = { enabled: true, accent: '#f0b429', surface: 'dark' };
    h.face = { ...FACE };
    h.faceFails = false;
    h.reads = [];
    h.opened = [];
    h.order = [];
    h.updateBrandingIdentity.mockReset().mockImplementation(async () => { h.order.push('identity'); });
    h.updateThemeConfig.mockReset().mockImplementation(async () => { h.order.push('theme'); });
    h.updateSystemConfig.mockReset().mockImplementation(async () => { h.order.push('address'); });
    clearKeptDrafts();
});
afterEach(cleanup);

describe('each drawn part', () => {
    it('the plate: banner and logo controls, the name with its count, tagline, founded and the roster\'s member count', async () => {
        show();
        expect(screen.getByTestId('replace-banner')).toBeInTheDocument();
        expect(screen.getByTestId('replace-logo')).toBeInTheDocument();
        expect(screen.getByTestId('identity-name')).toHaveValue('Jim’s Rescue');
        expect(screen.getByTestId('identity-plate')).toHaveTextContent(`12 / ${IDENTITY_BOUNDS.nameMax}`);
        expect(screen.getByTestId('identity-tagline')).toHaveValue('Nobody stays stranded');
        expect(screen.getByTestId('identity-founded')).toHaveValue('2952');
        expect(await screen.findByTestId('identity-members')).toHaveTextContent('64');
        expect(screen.getByTestId('identity-members')).toHaveTextContent('From the roster');
    });

    it('a member count the read cannot give is not drawn, never a 0', async () => {
        h.face = { ...FACE, memberCount: null };
        show();
        await waitFor(() => expect(h.reads.some((q) => q.startsWith('branding_face'))).toBe(true));
        expect(screen.queryByTestId('identity-members')).toBeNull();
    });

    it('tags: Enter, a comma and leaving the field add; a refused part stays typed with why; Backspace and the x remove', () => {
        show();
        const tags = screen.getByTestId('identity-tags');
        const list = () => within(tags).getByRole('list', { name: 'Focus tags' });
        expect(tags).toHaveTextContent(`2 of ${IDENTITY_BOUNDS.tagsMax}`);
        const add = screen.getByTestId('identity-tag-add');
        // Each part between commas is a tag; the one the server would refuse stays typed, with its words.
        fireEvent.change(add, { target: { value: 'Mining, hau"ling' } });
        fireEvent.keyDown(add, { key: 'Enter' });
        expect(tags).toHaveTextContent(BRAND_WORDS.tagRefused);
        expect(add).toHaveValue('hau"ling');
        expect(list()).toHaveTextContent('Mining');
        expect(tags).toHaveTextContent(`3 of ${IDENTITY_BOUNDS.tagsMax}`);
        fireEvent.change(add, { target: { value: 'Hauling' } });
        fireEvent.keyDown(add, { key: ',' });
        expect(add).toHaveValue('');
        expect(tags).toHaveTextContent(`4 of ${IDENTITY_BOUNDS.tagsMax}`);
        fireEvent.change(add, { target: { value: 'Salvage' } });
        fireEvent.blur(add);
        expect(tags).toHaveTextContent(`5 of ${IDENTITY_BOUNDS.tagsMax}`);
        // The same spelling in another case adds nothing.
        fireEvent.change(add, { target: { value: 'MINING' } });
        fireEvent.keyDown(add, { key: 'Enter' });
        expect(tags).toHaveTextContent(`5 of ${IDENTITY_BOUNDS.tagsMax}`);
        // Backspace in the empty field takes the last tag off.
        fireEvent.keyDown(add, { key: 'Backspace' });
        expect(tags).toHaveTextContent(`4 of ${IDENTITY_BOUNDS.tagsMax}`);
        expect(list()).not.toHaveTextContent('Salvage');
        fireEvent.click(within(tags).getByRole('button', { name: 'Remove Rescue' }));
        expect(tags).toHaveTextContent(`3 of ${IDENTITY_BOUNDS.tagsMax}`);
    });

    it('a tag typed and not yet added is sent by Save, never dropped', async () => {
        show();
        const add = screen.getByTestId('identity-tag-add');
        fireEvent.change(add, { target: { value: 'Mining' } });
        fireEvent.blur(add);
        fireEvent.click(save());
        await waitFor(() => expect(h.updateBrandingIdentity).toHaveBeenCalledWith({ tags: ['Rescue', 'Medical', 'Mining'] }));
    });

    it('pictures: a link pasted for the banner or the logo, checked as the save checks it; the logo removed to the seeded mark', async () => {
        h.branding = { ...h.branding, iconUrl: 'https://img.example.org/ours.png' };
        show();
        fireEvent.click(screen.getByTestId('paste-banner'));
        fireEvent.change(screen.getByTestId('paste-input'), { target: { value: 'http://img.example.org/banner.png' } });
        expect(screen.getByTestId('paste-field')).toHaveTextContent(BRAND_WORDS.banner);
        expect(save()).toBeDisabled();
        fireEvent.change(screen.getByTestId('paste-input'), { target: { value: 'https://img.example.org/banner.png' } });
        fireEvent.click(screen.getByTestId('paste-logo'));
        expect(screen.getByTestId('paste-input')).toHaveValue('https://img.example.org/ours.png');
        fireEvent.click(screen.getByTestId('remove-logo'));
        expect(screen.queryByTestId('remove-logo')).toBeNull();
        fireEvent.click(save());
        await waitFor(() => expect(h.updateBrandingIdentity).toHaveBeenCalledWith({ heroImageUrl: 'https://img.example.org/banner.png', iconUrl: '/media/cross-swords.png' }));
    });

    it('the seeded logo offers no Remove', () => {
        show();
        expect(screen.getByTestId('replace-logo')).toBeInTheDocument();
        expect(screen.queryByTestId('remove-logo')).toBeNull();
    });

    it('at twelve tags no field to add a thirteenth is offered', () => {
        h.page = { ...h.page, tags: Array.from({ length: IDENTITY_BOUNDS.tagsMax }, (_, i) => `T${i}`) };
        show();
        expect(screen.queryByTestId('identity-tag-add')).toBeNull();
    });

    it('About counts its plain text against 4,000', () => {
        show();
        expect(screen.getByTestId('about-count')).toHaveTextContent(`0 / ${IDENTITY_BOUNDS.aboutMax.toLocaleString('en-GB')}`);
        fireEvent.change(screen.getByLabelText('About text'), { target: { value: 'We fly.' } });
        expect(screen.getByTestId('about-count')).toHaveTextContent('7 / 4,000');
    });

    it('links: the three named ones, a more link added, and the count against ten', () => {
        show();
        const links = screen.getByTestId('identity-links');
        expect(links).toHaveTextContent(`2 of ${IDENTITY_BOUNDS.pageLinksMax}`);
        fireEvent.click(screen.getByTestId('add-link'));
        fireEvent.change(within(links).getByLabelText('Link label'), { target: { value: 'Guide' } });
        fireEvent.change(within(links).getByLabelText('Link address'), { target: { value: 'https://example.org/guide' } });
        expect(links).toHaveTextContent(`3 of ${IDENTITY_BOUNDS.pageLinksMax}`);
    });

    it('more links move up and down and carry an icon; Save sends them in that order', async () => {
        h.page = { ...h.page, links: [{ id: 'a', label: 'Forum', url: 'https://forum.example.org/' }, { id: 'b', label: 'Videos', url: 'https://video.example.org/' }] };
        show();
        const rows = () => screen.getAllByTestId('more-link');
        expect(within(rows()[0]).getByRole('button', { name: 'Move Forum up' })).toBeDisabled();
        expect(within(rows()[1]).getByRole('button', { name: 'Move Videos down' })).toBeDisabled();
        fireEvent.click(within(rows()[0]).getByRole('button', { name: 'Move Forum down' }));
        expect(within(rows()[0]).getByLabelText('Link label')).toHaveValue('Videos');
        fireEvent.change(within(rows()[0]).getByLabelText('Link icon'), { target: { value: 'fa-brands fa-youtube' } });
        fireEvent.click(save());
        await waitFor(() => expect(h.updateBrandingIdentity).toHaveBeenCalledWith({
            links: [
                { id: 'b', label: 'Videos', url: 'https://video.example.org/', icon: 'fa-brands fa-youtube' },
                { id: 'a', label: 'Forum', url: 'https://forum.example.org/' },
            ],
        }));
    });

    it('a link\'s icon is picked from a list, follows its address until one is chosen, and a saved class outside the list stays', () => {
        h.page = { ...h.page, links: [{ id: 'a', label: 'Clips', url: '' }, { id: 'b', label: 'Old', url: 'https://old.example.org/', icon: 'fa-solid fa-rocket' }] };
        show();
        const rows = () => screen.getAllByTestId('more-link');
        const icon = (i: number) => within(rows()[i]).getByLabelText('Link icon') as HTMLSelectElement;
        // Choices, never typed class names; the saved class outside the list is offered as itself.
        expect(within(icon(0)).getAllByRole('option').map((o) => o.textContent)).toContain('YouTube');
        expect(icon(1)).toHaveValue('fa-solid fa-rocket');
        expect(within(icon(1)).getByRole('option', { name: 'Your own' })).toBeInTheDocument();
        // An address brings its icon, and a new address brings the new one while the icon was the address's.
        fireEvent.change(within(rows()[0]).getByLabelText('Link address'), { target: { value: 'https://youtube.com/@lyra' } });
        expect(icon(0)).toHaveValue('fa-brands fa-youtube');
        fireEvent.change(within(rows()[0]).getByLabelText('Link address'), { target: { value: 'https://twitch.tv/lyra' } });
        expect(icon(0)).toHaveValue('fa-brands fa-twitch');
        // Once one is chosen, the address no longer moves it.
        fireEvent.change(icon(0), { target: { value: 'fa-solid fa-globe' } });
        fireEvent.change(within(rows()[0]).getByLabelText('Link address'), { target: { value: 'https://youtube.com/@lyra' } });
        expect(icon(0)).toHaveValue('fa-solid fa-globe');
        fireEvent.change(within(rows()[1]).getByLabelText('Link address'), { target: { value: 'https://youtube.com/@old' } });
        expect(icon(1)).toHaveValue('fa-solid fa-rocket');
    });

    it('at seven more links no eighth is offered', () => {
        h.page = { ...h.page, links: Array.from({ length: IDENTITY_BOUNDS.moreLinksMax }, (_, i) => ({ id: `l${i}`, label: `L${i}`, url: `https://example.org/${i}` })) };
        show();
        expect(screen.getAllByTestId('more-link')).toHaveLength(IDENTITY_BOUNDS.moreLinksMax);
        expect(screen.queryByTestId('add-link')).toBeNull();
    });

    it('People › Recruiting is a link only for a viewer who may open it', () => {
        const r = show();
        fireEvent.click(screen.getByTestId('recruiting-link'));
        expect(h.opened).toEqual(['people.recruiting']);
        r.unmount();
        h.perms = new Set(['admin:config:branding']);
        show();
        expect(screen.queryByTestId('recruiting-link')).toBeNull();
    });
});

// With his own Theme on Light, flipping the org's surface changed nothing he could see, and nothing said why. The line
// under Surface says so while a member's own choice stands over the org's, and is gone on Org default.
describe('the surface says when your own Theme stands over it', () => {
    afterEach(() => { setGroundChoice('org'); });

    it('on Org default: no line', () => {
        setGroundChoice('org');
        show();
        expect(screen.queryByTestId('surface-own-choice')).toBeNull();
    });

    it('on your own Light or Dark: the line names it and where to change it', () => {
        setGroundChoice('light');
        const v = show();
        expect(screen.getByTestId('surface-own-choice')).toHaveTextContent('Your own Theme on this device is Light, so you keep seeing Light whatever you pick here.');
        expect(screen.getByTestId('surface-own-choice')).toHaveTextContent('set Theme to Org default in Settings');
        v.unmount();
        setGroundChoice('dark');
        show();
        expect(screen.getByTestId('surface-own-choice')).toHaveTextContent('Your own Theme on this device is Dark');
    });
});

describe('who sees what (hide, never grey)', () => {
    it('colour only: the identity as a picture, the band and the wall; never the branding_face read, the copy line or a field', async () => {
        h.perms = new Set(['admin:config:theme']);
        h.face = { ...FACE, copyBehind: true };
        show();
        expect(screen.getByTestId('identity-picture')).toHaveTextContent('Jim’s Rescue');
        expect(screen.getByTestId('links-picture')).toHaveTextContent('https://discord.gg/lyra');
        expect(screen.getByTestId('identity-colour')).toBeInTheDocument();
        expect(screen.getByTestId('seen-by')).toBeInTheDocument();
        expect(screen.queryByTestId('identity-name')).toBeNull();
        expect(screen.queryByTestId('replace-logo')).toBeNull();
        expect(screen.queryByTestId('identity-tag-add')).toBeNull();
        expect(screen.queryByTestId('identity-about')).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Recruiting' })).toBeNull();
        await waitFor(() => expect(h.reads.length).toBeGreaterThan(0));
        expect(h.reads.some((q) => q.startsWith('branding_face'))).toBe(false);
        expect(screen.queryByTestId('copy-behind')).toBeNull();
        expect(screen.queryByTestId('identity-members')).toBeNull();
    });

    it('branding only: every identity field and no colour band', () => {
        h.perms = new Set(['admin:config:branding']);
        show();
        expect(screen.getByTestId('identity-name')).toBeInTheDocument();
        expect(screen.queryByTestId('identity-colour')).toBeNull();
    });

    it('the wall\'s Open goes to each audience\'s tab, drawn only where the viewer may open it', () => {
        h.perms = new Set(['admin:config:branding']);
        show();
        fireEvent.click(within(tile('clients')).getByRole('button', { name: 'Open the Clients tab' }));
        expect(h.opened).toEqual(['public.legal']);
        // Link preview is admin:config:metadata's, Discord admin:config:discord's: neither held here.
        expect(within(tile('preview')).queryByRole('button')).toBeNull();
        expect(within(tile('discord')).queryByRole('button')).toBeNull();
    });
});

describe('Seen by: the marks and the counts come from FIELD_AUDIENCES', () => {
    it('nothing changed marks nothing', () => {
        show();
        expect(changing()).toEqual([]);
        expect(unsaved()).toHaveTextContent('Nothing unsaved.');
        expect(screen.queryByTestId('seen-by-focus')).toBeNull();
    });

    it('the editor drawing the saved About is no change; a typed edit is, and typing it back is none again', () => {
        h.page = { ...h.page, blurb: 'We fly.' };
        show();
        fireEvent.click(screen.getByTestId('editor-redraw'));
        expect(unsaved()).toHaveTextContent('Nothing unsaved.');
        fireEvent.change(screen.getByLabelText('About text'), { target: { value: 'We fly far.' } });
        expect(unsaved()).toHaveTextContent('1 unsaved');
        fireEvent.change(screen.getByLabelText('About text'), { target: { value: 'Drawn by the editor' } });
        expect(unsaved()).toHaveTextContent('Nothing unsaved.');
    });

    it.each<[BrandField, (s: typeof screen) => void]>([
        ['tagline', (s) => fireEvent.change(s.getByTestId('identity-tagline'), { target: { value: 'Always on' } })],
        ['founded', (s) => fireEvent.change(s.getByTestId('identity-founded'), { target: { value: '2950' } })],
        ['name', (s) => fireEvent.change(s.getByTestId('identity-name'), { target: { value: 'Jim’s Rescue Wing' } })],
        ['website', (s) => fireEvent.change(s.getByTestId('link-website'), { target: { value: 'https://example.org' } })],
        ['about', (s) => fireEvent.change(s.getByLabelText('About text'), { target: { value: 'We fly.' } })],
    ])('a %s change marks its audiences, and the focus line counts them of six', (field, change) => {
        show();
        change(screen);
        expectReach([field]);
        expect(screen.getByTestId('seen-by-focus')).toHaveTextContent(`changes ${FIELD_AUDIENCES[field].length} of ${AUDIENCES.length}`);
        expect(screen.getByTestId('identity-reach')).toHaveTextContent(reachWords([field]));
        expect(unsaved()).toHaveTextContent('1 unsaved');
    });

    it('"Use our own accent" off: the wall paints the default and a colour change marks no tile; Discord\'s colour never follows', () => {
        h.theme = { enabled: false, accent: '#f0b429', surface: 'dark' };
        show();
        fireEvent.change(screen.getByLabelText('Or your own'), { target: { value: '#1a2a6c' } });
        expect(unsaved()).toHaveTextContent('1 unsaved');
        expect(changing()).toEqual([]);
        expect(screen.queryByTestId('seen-by-focus')).toBeNull();
        expect(screen.getByTestId('tile-discord-embed')).toHaveClass('border-l-platform');
        expect((screen.getByTestId('tile-discord-embed') as HTMLElement).style.borderLeftColor).toBe('');
    });

    it('two changes mark the union, and the colour joins as one more', () => {
        show();
        fireEvent.change(screen.getByTestId('identity-founded'), { target: { value: '2950' } });
        fireEvent.change(screen.getByTestId('link-website'), { target: { value: 'https://example.org' } });
        expectReach(['founded', 'website']);
        expect(unsaved()).toHaveTextContent('2 unsaved');
        fireEvent.change(screen.getByLabelText('Or your own'), { target: { value: '#1a2a6c' } });
        expectReach(['founded', 'website', 'colour']);
        expect(unsaved()).toHaveTextContent('3 unsaved');
    });

    it('a field typed and typed back is no change; Discard puts every field back', () => {
        show();
        fireEvent.change(screen.getByTestId('identity-tagline'), { target: { value: 'Other' } });
        fireEvent.change(screen.getByTestId('identity-tagline'), { target: { value: 'Nobody stays stranded' } });
        expect(changing()).toEqual([]);
        fireEvent.change(screen.getByTestId('identity-name'), { target: { value: 'Scratch' } });
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        expect(screen.getByTestId('identity-name')).toHaveValue('Jim’s Rescue');
        expect(unsaved()).toHaveTextContent('Nothing unsaved.');
    });
});

describe('Save: the identity, then the colour, then the address; stops at the first refusal', () => {
    it('sends only the changed identity keys, then the colour, then the address after a name change', async () => {
        show();
        fireEvent.change(screen.getByTestId('identity-name'), { target: { value: '  Jim’s Rescue Wing  ' } });
        fireEvent.change(screen.getByTestId('identity-founded'), { target: { value: '2950' } });
        fireEvent.change(screen.getByLabelText('Or your own'), { target: { value: '#1a2a6c' } });
        fireEvent.click(save());
        await waitFor(() => expect(h.order).toEqual(['identity', 'theme', 'address']));
        expect(h.updateBrandingIdentity).toHaveBeenCalledWith({ name: 'Jim’s Rescue Wing', founded: 2950 });
        expect(h.updateThemeConfig).toHaveBeenCalledWith({ enabled: true, accent: '#1a2a6c', surface: 'dark' });
        await waitFor(() => expect(unsaved()).toHaveTextContent('Saved.'));
    });

    it('a change that is not the name or logo writes no address', async () => {
        show();
        fireEvent.change(screen.getByTestId('identity-tagline'), { target: { value: 'Always on' } });
        fireEvent.click(save());
        await waitFor(() => expect(h.order).toEqual(['identity']));
        expect(h.updateBrandingIdentity).toHaveBeenCalledWith({ motto: 'Always on' });
        expect(h.updateSystemConfig).not.toHaveBeenCalled();
    });

    it('the identity refused with a colour waiting: nothing saved, the colour never sent, the draft kept', async () => {
        h.updateBrandingIdentity.mockRejectedValueOnce(new Error('That is not a Discord invite.'));
        show();
        fireEvent.change(screen.getByTestId('identity-tagline'), { target: { value: 'Always on' } });
        fireEvent.change(screen.getByLabelText('Or your own'), { target: { value: '#1a2a6c' } });
        fireEvent.click(save());
        const banner = await screen.findByTestId('identity-save-failed');
        expect(banner).toHaveTextContent('Nothing saved. The identity was refused, so the colour was not sent.');
        expect(banner).toHaveTextContent('That is not a Discord invite.');
        expect(h.updateThemeConfig).not.toHaveBeenCalled();
        expect(screen.getByTestId('identity-tagline')).toHaveValue('Always on');
        expect(unsaved()).toHaveTextContent('2 unsaved');
    });

    it('the identity refused alone says the identity did not save', async () => {
        h.updateBrandingIdentity.mockRejectedValueOnce(new Error('No.'));
        show();
        fireEvent.change(screen.getByTestId('identity-tagline'), { target: { value: 'Always on' } });
        fireEvent.click(save());
        expect(await screen.findByTestId('identity-save-failed')).toHaveTextContent('The identity did not save.');
    });

    it('the colour refused after the identity saved says so, and the address is not written', async () => {
        h.updateThemeConfig.mockRejectedValueOnce(new Error('No colour.'));
        show();
        fireEvent.change(screen.getByTestId('identity-name'), { target: { value: 'Jim’s Rescue Wing' } });
        fireEvent.change(screen.getByLabelText('Or your own'), { target: { value: '#1a2a6c' } });
        fireEvent.click(save());
        expect(await screen.findByTestId('identity-save-failed')).toHaveTextContent('The identity saved. The colour did not.');
        expect(h.order).toEqual(['identity']);
        expect(h.updateThemeConfig).toHaveBeenCalledTimes(1);
        expect(h.updateSystemConfig).not.toHaveBeenCalled();
    });

    it('the identity saved but other orgs\' copy did not: "did not finish" in the server\'s words, the colour still sent, the notice re-read', async () => {
        h.updateBrandingIdentity.mockRejectedValueOnce(Object.assign(new Error('Saved. Partner orgs still see the old card. Update their copy on Identity. (ref: r1)'), { code: 'BRANDING_COPY_BEHIND' }));
        show();
        await waitFor(() => expect(h.reads.filter((q) => q.startsWith('branding_face'))).toHaveLength(1));
        fireEvent.change(screen.getByTestId('identity-tagline'), { target: { value: 'Always on' } });
        fireEvent.change(screen.getByLabelText('Or your own'), { target: { value: '#1a2a6c' } });
        fireEvent.click(save());
        const banner = await screen.findByTestId('identity-save-failed');
        expect(banner).toHaveTextContent('The save did not finish.');
        expect(banner).toHaveTextContent('Saved. Partner orgs still see the old card. Update their copy on Identity.');
        expect(banner).not.toHaveTextContent('Nothing saved');
        expect(banner).not.toHaveTextContent('did not save');
        expect(h.updateThemeConfig).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(h.reads.filter((q) => q.startsWith('branding_face'))).toHaveLength(2));
    });

    it('the page saved, the name did not: said as unfinished, the name stays unsaved for Save, and no address is written', async () => {
        h.updateBrandingIdentity.mockRejectedValueOnce(Object.assign(new Error('The page saved, the name and logo did not. Save again.'), { code: 'BRANDING_PART_SAVED' }));
        show();
        fireEvent.change(screen.getByTestId('identity-name'), { target: { value: 'Jim’s Rescue Wing' } });
        fireEvent.change(screen.getByTestId('identity-tagline'), { target: { value: 'Always on' } });
        fireEvent.click(save());
        const banner = await screen.findByTestId('identity-save-failed');
        expect(banner).toHaveTextContent('The save did not finish.');
        expect(banner).toHaveTextContent('The page saved, the name and logo did not. Save again.');
        expect(screen.getByTestId('identity-name')).toHaveValue('Jim’s Rescue Wing');
        expect(save()).not.toBeDisabled();
        expect(h.updateSystemConfig).not.toHaveBeenCalled();
    });

    it('the address alone failed: the banner\'s Try again sends it and nothing else', async () => {
        h.updateSystemConfig.mockRejectedValueOnce(new Error('No.'));
        show();
        fireEvent.change(screen.getByTestId('identity-name'), { target: { value: 'Jim’s Rescue Wing' } });
        fireEvent.click(save());
        const banner = await screen.findByTestId('identity-save-failed');
        expect(banner).toHaveTextContent('Saved, but the app’s address was not recorded.');
        fireEvent.click(within(banner).getByTestId('address-retry'));
        await waitFor(() => expect(unsaved()).toHaveTextContent('Saved.'));
        expect(h.updateSystemConfig).toHaveBeenCalledTimes(2);
        expect(h.updateBrandingIdentity).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('identity-save-failed')).toBeNull();
    });

    it('a field the server would refuse is said at it in the server\'s words, and Save waits', () => {
        show();
        fireEvent.change(screen.getByTestId('identity-name'), { target: { value: '   ' } });
        expect(screen.getByText(BRAND_WORDS.nameRequired)).toBeInTheDocument();
        expect(save()).toBeDisabled();
        fireEvent.change(screen.getByTestId('identity-name'), { target: { value: 'Jim' } });
        fireEvent.change(screen.getByTestId('identity-founded'), { target: { value: '1999' } });
        expect(screen.getByText(BRAND_WORDS.founded)).toBeInTheDocument();
        expect(save()).toBeDisabled();
        fireEvent.change(screen.getByTestId('identity-founded'), { target: { value: '2952' } });
        fireEvent.change(screen.getByTestId('link-discord'), { target: { value: 'https://example.org/not-discord' } });
        expect(screen.getByText(BRAND_WORDS.discord)).toBeInTheDocument();
        expect(save()).toBeDisabled();
    });
});

describe('recruiting and the copy line', () => {
    it('pressing the chosen one again goes back to not said, and Save sends null', async () => {
        show();
        const group = screen.getByRole('radiogroup', { name: 'Recruiting' });
        const open = within(group).getByRole('radio', { name: 'Open' });
        expect(open).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(open);
        for (const r of within(group).getAllByRole('radio')) expect(r).toHaveAttribute('aria-checked', 'false');
        expectReach(['recruiting']);
        fireEvent.click(save());
        await waitFor(() => expect(h.updateBrandingIdentity).toHaveBeenCalledWith({ recruiting: null }));
    });

    it('says Invite only for Selective', () => {
        show();
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Recruiting' })).getByRole('radio', { name: 'Invite only' }));
        expect(within(screen.getByRole('radiogroup', { name: 'Recruiting' })).getByRole('radio', { name: 'Invite only' })).toHaveAttribute('aria-checked', 'true');
    });

    it('the read that carries the notice failed: said, with Try again, never an empty', async () => {
        h.faceFails = true;
        show();
        expect(await screen.findByTestId('identity-face-failed')).toHaveTextContent(/Try again/);
        h.faceFails = false;
        fireEvent.click(within(screen.getByTestId('identity-face-failed')).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.queryByTestId('identity-face-failed')).toBeNull());
        expect(await screen.findByTestId('identity-members')).toHaveTextContent('64');
    });
});
