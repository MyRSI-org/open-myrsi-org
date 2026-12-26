import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, act, cleanup } from '@testing-library/react';
import React from 'react';
import type { PublicPageConfig } from '../types';
import { PREVIEW_STRIP } from '../components/public/doorCopy';
import {
    MAX_TAGS,
    CARD_FIELDS,
    CARD_KEYS,
    cardPayload,
    normaliseConfig,
    normaliseFounded,
    normaliseTags,
    PUBLISH_AUDIENCE,
    PURPOSE_CARDS,
    SAVED_FIELDS,
    switchPayload,
    unsavedFields,
    unsavedInCard,
    validateDraft,
} from '../components/views/admin/publicPage/publicPageForm';

// =============================================================================
// Branding › Public page: what anyone with the address sees before they sign in, the page's OWN settings only. The identity
// (banner, name, logo, tagline, About, tags, founded, links) is Branding › Identity's, never edited or sent from here.
// =============================================================================
// The real page against mocked contexts, pinned by driving the UI:
//   - the preview is FETCHED from `public-preview` and drawn by the DoorShell with `preview`; an edit in the form never
//     reaches it, and every write reads it back; the PREVIEW strip is drawn once (the shell's); the 390PX frame is a real
//     width switch; the Identity tag over it opens Identity;
//   - "On the web": Page is public and Listed on the open web, the kit's compact index rows. Two decisions: Listed is
//     offered with the page off, each writes ONLY its switch, neither moves the other.
//   - the Listed line, from `branding_face`: while Alliances is on and the card is not listed to other orgs, what it needs
//     (a link to Our face for alliance:manage alone); "Listed there" once both hold, the page on or off;
//   - the tab is BARE: no explainer line, no note under a switch or a card, no sentence under a choice; each switch's
//     confirm says its consequence in ONE sentence, in words (never "no one gains or loses").
//   - there is NO page save bar: each card counts and saves ONLY its own fields; referral writes on its own, and is offered
//     by the SAVED purpose, never the draft's; a server change lands under a dirty form.

const BASE: PublicPageConfig = {
    enabled: false,
    motto: 'Nobody stays stranded',
    blurb: '',
    heroImageUrl: '',
    profileImageUrl: '',
    modules: { stats: true, testimonials: false, services: true, links: false },
    links: [],
    featuredTestimonialIds: [],
};

const PROJECTION = {
    enabled: true,
    org: { name: 'Jim’s Rescue', iconUrl: '' },
    motto: 'SERVER MOTTO',
    heroImageUrl: '',
    profileImageUrl: '',
    notices: [],
    blurb: '',
    blurbHtml: '<p>We run crewed medical flights.</p>',
    modules: { stats: true, testimonials: false, services: true, links: false },
    links: [],
    purpose: 'both',
    listed: false,
    referral: false,
    tags: ['SEARCH & RESCUE'],
    founded: 2952,
    memberCount: 412,
    answering: true,
    openings: [],
    stats: { medianPickupMinutes: 6, totalCompleted: 1284, avgRatingTimes10: 47, last30Completed: 90 },
};

const h = vi.hoisted(() => ({
    config: {} as PublicPageConfig,
    branding: { name: 'Jim’s Rescue' },
    perms: new Set<string>(),
    listing: { alliancesOn: true, cardListed: true, acceptsApproaches: true } as { alliancesOn: boolean; cardListed: boolean; acceptsApproaches: boolean },
    reads: [] as string[],
    opened: [] as string[],
    update: vi.fn(async (_config: Partial<PublicPageConfig>) => {}),
    listCandidates: vi.fn(async () => ({ items: [], total: 0 })),
    addToast: vi.fn(),
    getPublicPreview: vi.fn(async () => ({})),
    shell: vi.fn(),
}));

vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.branding, publicPageConfig: h.config, updatePublicPageConfig: h.update, listTestimonialCandidates: h.listCandidates }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast }),
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 7, name: 'Jim', permissions: [...h.perms] }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }) };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 } }),
    useDataField: (k: string) => (k === 'orgMeta' ? { features: {}, clientRoleId: 1 } : undefined),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        consolePage: 'public.page', consoleItem: null, replaceConsole: vi.fn(),
        openConsole: (p: string) => { h.opened.push(p); },
        openAlliances: (tab: string) => { h.opened.push(`alliances:${tab}`); },
    }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getPublicPreview: (...args: unknown[]) => (h.getPublicPreview as (...a: unknown[]) => unknown)(...args),
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            if (q.startsWith('branding_face')) return { listing: h.listing, memberCount: 412, copyBehind: false, move: null };
            throw new Error(`no read for ${q}`);
        },
        uploadOrgMedia: vi.fn(async () => ({ url: null, key: '', visibility: 'public' })),
    },
}));
// Here only what the page HANDS it matters; the fetched projection, read-only. The mock keeps ONE piece of the shell's
// contract — it draws the PREVIEW strip itself whenever `preview` — so the page can be pinned to draw nothing over it.
vi.mock('../components/public/DoorShell', () => ({
    default: (props: { payload: { org: { name: string }; motto?: string; purpose?: string }; preview?: boolean; slug?: string }) => {
        h.shell(props);
        return (
            <div data-testid="door-shell" data-preview={String(props.preview === true)} data-slug={props.slug ?? ''}>
                {props.preview && <div data-testid="door-preview-strip">Preview · what a visitor sees</div>}
                {props.payload.org.name} · {props.payload.motto} · {props.payload.purpose}
            </div>
        );
    },
}));
// The console's frame is its own suite's (tests/adminConsole.test.tsx); here only what the page HANDS it.
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ chrome, explainer, meta, actions, children }: { chrome?: string; explainer?: React.ReactNode; meta?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode }) => (
        <section data-console-page-stub="" data-chrome={chrome ?? 'page'}>
            <div data-testid="console-explainer">{explainer}</div>
            <div data-testid="console-meta">{meta}</div>
            <div data-testid="console-actions">{actions}</div>
            {children}
        </section>
    ),
}));

const { default: PublicPagePage, PREVIEW_BEHIND_BUTTON } = await import('../components/views/admin/console/publicFace/PublicPagePage');
const OrgPublicPageTab = () => <PublicPagePage page="public.page" item={null} />;

let mounted: ReturnType<typeof render> | null = null;
const renderTab = () => { mounted = render(<OrgPublicPageTab />); return mounted; };

const region = (name: string) => screen.getByRole('region', { name });
const switchNamed = (name: string) => screen.getByRole('switch', { name });
const CARD_SAVE = /^(Save|Saving|Saved)$/;
/** A card's own Save — in its footer, never a page bar. */
const cardSave = (card: string) => within(region(card)).getByRole('button', { name: CARD_SAVE });
/** A card's own unsaved line. */
const cardStatus = (card: string) => within(region(card)).getByRole('status');

const PAGE = 'Page is public';
const PURPOSE = 'What the page is for';
const MODULES = 'Cards on the page';
const WORDED_ON = `${PUBLISH_AUDIENCE.audience} gains ${PUBLISH_AUDIENCE.gains}.`;
const NOBODY = 'No one gains or loses anything by this.';
/** A switch's consequence, in its one sentence, as the confirm says it flipping on (gains) or off (loses). */
const sentence = (c: { audience: string; gains: string }, on: boolean) => `${c.audience} ${on ? 'gains' : 'loses'} ${c.gains}.`;
/** The confirm's body: the one sentence, alone among its paragraphs. */
function confirmSays(dialog: HTMLElement, words: string) {
    const line = within(dialog).getByText(words);
    expect(line.tagName).toBe('P');
    expect(line.parentElement!.querySelectorAll('p')).toHaveLength(1);
}

/**
 * Flip a Setting, confirm its consequence dialog, and let the refreshed config land. In the app the ConfigContext provider
 * re-renders its consumers after the write lands; with the hook mocked, a re-render is how the page reads it.
 */
async function flip(name: string) {
    const before = h.update.mock.calls.length;
    fireEvent.click(switchNamed(name));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Turn (on|off)/ }));
    await waitFor(() => expect(h.update.mock.calls.length).toBeGreaterThan(before));
    await act(async () => { mounted?.rerender(<OrgPublicPageTab />); });
}

/** Save a card and let the refreshed config land, as `flip` does. */
async function saveCard(card: string) {
    const before = h.update.mock.calls.length;
    fireEvent.click(cardSave(card));
    await waitFor(() => expect(h.update.mock.calls.length).toBeGreaterThan(before));
    await act(async () => { mounted?.rerender(<OrgPublicPageTab />); });
}

const lastPayload = (): Partial<PublicPageConfig> & Record<string, unknown> => {
    const calls = h.update.mock.calls;
    if (calls.length === 0) throw new Error('updatePublicPageConfig was not called');
    return calls[calls.length - 1][0] as Partial<PublicPageConfig> & Record<string, unknown>;
};

const pickPurpose = (name: RegExp) => {
    const group = screen.getByRole('radiogroup', { name: 'What is the page for?' });
    fireEvent.click(within(group).getByRole('radio', { name }));
};
const cardOnPage = (name: RegExp) => screen.getByRole('checkbox', { name });

beforeEach(() => {
    vi.clearAllMocks();
    h.config = { ...BASE };
    h.perms = new Set(['admin:config:branding', 'alliance:manage']);
    h.listing = { alliancesOn: true, cardListed: true, acceptsApproaches: true };
    h.reads = [];
    h.opened = [];
    // The real `updatePublicPageConfig` merges the keys sent over the slice; the mock lands them the same way.
    h.update.mockImplementation(async (config: Partial<PublicPageConfig>) => { h.config = { ...h.config, ...config }; });
    h.listCandidates.mockResolvedValue({ items: [], total: 0 });
    h.getPublicPreview.mockResolvedValue({ ...PROJECTION });
});

describe('the preview is the server’s projection', () => {
    it('fetches public-preview once, hands the DoorShell the FETCHED payload read-only, and never the form', async () => {
        renderTab();
        const shell = await screen.findByTestId('door-shell');
        expect(h.getPublicPreview).toHaveBeenCalledTimes(1);
        expect(shell).toHaveAttribute('data-preview', 'true');
        expect(shell).toHaveTextContent('Jim’s Rescue · SERVER MOTTO · both');
        // The shell is handed no sign-in action: a preview is inert.
        expect(h.shell.mock.calls[0][0]).not.toHaveProperty('onSignIn');

        // An edit in the form is not in the preview; the card's own footer counts it (no line under the preview).
        pickPurpose(/RECRUITING/);
        expect(screen.getByTestId('door-shell')).toHaveTextContent('both');
        expect(h.getPublicPreview).toHaveBeenCalledTimes(1);
        expect(cardStatus(PURPOSE)).toHaveTextContent('1 unsaved change.');

        // The card's save reads it back.
        fireEvent.click(cardSave(PURPOSE));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(h.getPublicPreview).toHaveBeenCalledTimes(2));
    });

    it('draws the PREVIEW strip once — the shell’s own, nothing from the page over it', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        const preview = region('Preview');
        expect(within(preview).getAllByText(PREVIEW_STRIP)).toHaveLength(1);
        expect(within(preview).getByText(PREVIEW_STRIP).closest('[data-testid="door-shell"]')).not.toBeNull();
        expect(within(preview).queryByRole('heading')).toBeNull();
    });

    it('the 390PX frame caps the shell at 390px, rendered with `preview` so it reflows by container', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        const frame = screen.getByTestId('door-preview-frame');
        expect(frame).toHaveAttribute('data-width', 'desktop');
        expect(frame.className).not.toContain('max-w-[390px]');

        const widths = screen.getByRole('radiogroup', { name: 'Preview width' });
        fireEvent.click(within(widths).getByRole('radio', { name: '390px' }));
        expect(frame).toHaveAttribute('data-width', 'phone');
        expect(frame.className).toContain('max-w-[390px]');
        expect(screen.getByTestId('door-shell')).toHaveAttribute('data-preview', 'true');
        expect(h.getPublicPreview).toHaveBeenCalledTimes(1);
        for (const call of h.shell.mock.calls) expect(call[0].preview).toBe(true);
    });

    it('carries the real switch state beside the frame: Draft and NOBODY CAN SEE THIS while off', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        const preview = region('Preview');
        expect(within(preview).getByText('Draft')).toBeInTheDocument();
        expect(within(preview).getByText('Nobody can see this')).toBeInTheDocument();
        expect(screen.getByText('Draft · nobody can see this')).toBeInTheDocument();
    });

    it('says when the server has nothing to project, and when the fetch failed — never a page built here', async () => {
        h.getPublicPreview.mockResolvedValueOnce(null as unknown as Record<string, never>);
        const { unmount } = renderTab();
        expect(await screen.findByText('Nothing to project yet.')).toBeInTheDocument();
        expect(screen.queryByTestId('door-shell')).toBeNull();
        unmount();

        h.getPublicPreview.mockRejectedValueOnce(new Error('403'));
        renderTab();
        expect(await screen.findByText('The preview could not be fetched.')).toBeInTheDocument();
        expect(screen.queryByTestId('door-shell')).toBeNull();
    });

    it('the Identity tag over the preview opens Identity, with no sentence beside it', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        const strip = screen.getByTestId('public-page-from-identity');
        expect(strip.textContent).toBe('Identity');
        fireEvent.click(within(strip).getByTestId('identity-tag'));
        expect(h.opened).toEqual(['public.name']);
    });
});

describe('the identity is Identity\'s: nothing of it is edited or sent from here', () => {
    it('offers no name, tagline, About, tags, founded, banner or link field', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        for (const label of [/^Motto/, /^Tagline/, /About text/, /^Tags/, /^Founded/, /banner/i, /^Org name/, /link/i]) {
            expect(screen.queryAllByLabelText(label).filter((el) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && el.getAttribute('type') !== 'checkbox'), String(label)).toEqual([]);
        }
        expect(document.body.textContent).not.toMatch(/Our profile/);
    });

    it('a card\'s save and a switch each send only their own keys: never a key of the identity\'s', async () => {
        h.config = { ...BASE, enabled: true } as PublicPageConfig;
        renderTab();
        await screen.findByTestId('door-shell');
        pickPurpose(/^BOTH/);
        await saveCard(PURPOSE);
        fireEvent.click(cardOnPage(/At a glance/));
        await saveCard(MODULES);
        await flip(PAGE);
        const identityKeys = ['motto', 'blurb', 'heroImageUrl', 'profileImageUrl', 'tags', 'founded', 'links', 'discordUrl', 'rsiUrl', 'websiteUrl', 'recruiting'];
        expect(h.update).toHaveBeenCalledTimes(3);
        for (const [payload] of h.update.mock.calls) for (const k of identityKeys) expect(payload).not.toHaveProperty(k);
    });
});

// Two switches, two decisions.
describe('the two switches: two decisions', () => {

    it('turning the page on writes the switch alone and leaves a card\'s edit pending', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        pickPurpose(/RECRUITING/);

        await flip(PAGE);
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(lastPayload()).toEqual({ enabled: true });
        // The pending pick is still in the form and still counted — on its own card.
        expect(within(screen.getByRole('radiogroup', { name: 'What is the page for?' })).getByRole('radio', { name: /RECRUITING/ })).toHaveAttribute('aria-checked', 'true');
        expect(cardStatus(PURPOSE)).toHaveTextContent('1 unsaved change.');
        // The preview was read back, and the refreshed config lands on the switch, the strip and the header.
        await waitFor(() => expect(h.getPublicPreview).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(switchNamed(PAGE)).toHaveAttribute('aria-checked', 'true'));
        expect(screen.getByText('Published')).toBeInTheDocument();
        expect(within(region('Preview')).getByText('Live')).toBeInTheDocument();
        expect(within(region('Preview')).queryByText('Nobody can see this')).toBeNull();
    });

    // Mutant: `listed: false` back in switchPayload's page-off write.
    it('turning the page off writes the page switch alone', async () => {
        h.config = { ...BASE, enabled: true, listed: true } as PublicPageConfig;
        renderTab();
        await screen.findByTestId('door-shell');
        await flip(PAGE);
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(lastPayload()).toEqual({ enabled: false });
        await waitFor(() => expect(switchNamed(PAGE)).toHaveAttribute('aria-checked', 'false'));
        expect(screen.getAllByRole('switch')).toHaveLength(1);
    });

    it('a refused switch write is reported and the switch stays where the server says', async () => {
        h.update.mockRejectedValueOnce(new Error('nope'));
        renderTab();
        await screen.findByTestId('door-shell');
        await flip(PAGE);
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Save failed', expect.anything(), expect.any(String), expect.objectContaining({ description: 'nope' })));
        expect(switchNamed(PAGE)).toHaveAttribute('aria-checked', 'false');
    });

    it('switchPayload: the flipped switch alone, the page off included (pure)', () => {
        expect(switchPayload({ enabled: true })).toEqual({ enabled: true });
        expect(switchPayload({ enabled: false })).toEqual({ enabled: false });
        expect(switchPayload({ listed: true })).toEqual({ listed: true });
        expect(switchPayload({ referral: false })).toEqual({ referral: false });
    });
});

// The bare tab: a consequence of an act is not an explainer, so each switch keeps its confirm, cut to ONE sentence in
// words (strangers are uncountable: never "no one gains or loses"). Mutant: a `not` or `alsoTrue` line back on a switch's
// consequence puts a second paragraph in its confirm.
describe('each switch\'s confirm says its consequence in one sentence', () => {
    it('Page is public: anyone with the address gains this page, or loses it', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        fireEvent.click(switchNamed(PAGE));
        let dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent(`Turn on: ${PAGE}`);
        confirmSays(dialog, WORDED_ON);
        expect(dialog).not.toHaveTextContent(NOBODY);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it off' }));
        expect(h.update).not.toHaveBeenCalled();
        cleanup();

        h.config = { ...BASE, enabled: true, listed: true } as PublicPageConfig;
        renderTab();
        await screen.findByTestId('door-shell');
        fireEvent.click(switchNamed(PAGE));
        dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent(`Turn off: ${PAGE}`);
        confirmSays(dialog, sentence(PUBLISH_AUDIENCE, false));
        // Turning the page off says nothing of the listing: it does not move.
        expect(dialog.textContent).not.toMatch(/listing|listed/i);
    });
});

describe('no page save bar: each card saves itself', () => {
    it('has no page-wide Save and no bar sentence; every card has its own footer', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        expect(screen.queryByRole('button', { name: /Save the page/ })).toBeNull();
        expect(screen.queryByText(/this saves the rest/)).toBeNull();
        for (const card of [PURPOSE, MODULES]) {
            expect(cardSave(card)).toBeDisabled();
            expect(cardStatus(card)).toHaveTextContent('Nothing unsaved.');
        }
    });

    it('a card counts only its own edits, and its save sends only its own field — never another card’s', async () => {
        renderTab();
        await screen.findByTestId('door-shell');

        fireEvent.click(cardOnPage(/At a glance/));
        pickPurpose(/RECRUITING/);

        expect(cardStatus(MODULES)).toHaveTextContent('1 unsaved change.');
        expect(cardStatus(PURPOSE)).toHaveTextContent('1 unsaved change.');

        await saveCard(MODULES);
        expect(h.update).toHaveBeenCalledTimes(1);
        expect(lastPayload()).toEqual({ modules: { stats: false, testimonials: false, services: true, links: false } });

        expect(cardStatus(MODULES)).toHaveTextContent('Nothing unsaved.');
        expect(cardStatus(PURPOSE)).toHaveTextContent('1 unsaved change.');

        await saveCard(PURPOSE);
        expect(h.update).toHaveBeenCalledTimes(2);
        expect(lastPayload()).toEqual({ purpose: 'recruiting' });
        expect(cardStatus(PURPOSE)).toHaveTextContent('Nothing unsaved.');
    });

    it('a failed server save keeps the card’s count and its Save', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        fireEvent.click(cardOnPage(/At a glance/));
        h.update.mockRejectedValueOnce(new Error('refused'));
        fireEvent.click(cardSave(MODULES));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Save failed', expect.anything(), expect.any(String), expect.objectContaining({ description: 'refused' })));
        expect(cardStatus(MODULES)).toHaveTextContent('1 unsaved change.');
        expect(cardSave(MODULES)).not.toBeDisabled();
    });

    it('a saved card says so briefly, and a new edit brings Save back at once', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        fireEvent.click(cardOnPage(/At a glance/));
        await saveCard(MODULES);
        expect(cardSave(MODULES)).toHaveTextContent('Saved');
        expect(cardSave(MODULES)).toBeDisabled();
        fireEvent.click(cardOnPage(/Services/));
        expect(cardSave(MODULES)).toHaveTextContent(/^Save$/);
        expect(cardSave(MODULES)).not.toBeDisabled();
        await saveCard(MODULES);
        expect(lastPayload()).toEqual({ modules: { stats: false, testimonials: false, services: false, links: false } });
        expect(cardSave(MODULES)).toHaveTextContent('Saved');
        await waitFor(() => expect(cardSave(MODULES)).toHaveTextContent(/^Save$/), { timeout: 3500 });
        expect(cardSave(MODULES)).toBeDisabled();
    });

    it('the cards partition the saved fields, and a card payload is the card alone (pure)', () => {
        const owned = CARD_KEYS.flatMap((card) => CARD_FIELDS[card]);
        expect([...owned].sort()).toEqual([...SAVED_FIELDS].sort());
        expect(new Set(owned).size).toBe(owned.length);

        const server = normaliseConfig({ ...BASE, enabled: true, listed: true, referral: true } as PublicPageConfig);
        const draft = { ...server, motto: 'Draft motto', purpose: 'both' as const, featuredTestimonialIds: ['t1'] };
        expect(cardPayload('purpose', draft)).toEqual({ purpose: 'both' });
        expect(cardPayload('modules', draft)).toEqual({ modules: server.modules });
        expect(cardPayload('testimonials', draft)).toEqual({ featuredTestimonialIds: ['t1'] });
        expect(unsavedInCard('purpose', draft, server)).toEqual(['purpose']);
        expect(unsavedInCard('modules', draft, server)).toEqual([]);
        expect(unsavedInCard('testimonials', draft, server)).toEqual(['featuredTestimonialIds']);
    });
});

describe('purpose · referral', () => {
    it('offers nowhere to list the organisation or to send clients on to, whatever the purpose', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        for (const purpose of [/RECRUITING/, /CLIENT SERVICES/, /PRESENCE ONLY/, /^BOTH/]) {
            pickPurpose(purpose);
            await saveCard(PURPOSE);
            expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label') ?? '')).not.toContainEqual(expect.stringMatching(/list|elsewhere/i));
            expect(screen.queryByText(/open web|elsewhere when nobody/i)).toBeNull();
        }
    });
});

describe('the server landing under a dirty form', () => {
    it('keeps a touched card when the server config changes, and takes the rest', async () => {
        const { rerender } = renderTab();
        await screen.findByTestId('door-shell');
        fireEvent.click(cardOnPage(/At a glance/));
        expect(cardStatus(MODULES)).toHaveTextContent('1 unsaved change.');

        // Another admin turned the page on and picked recruiting: the switch and the purpose take the server's value; the
        // card the admin is editing survives.
        h.config = { ...BASE, enabled: true, purpose: 'recruiting' } as PublicPageConfig;
        await act(async () => { rerender(<OrgPublicPageTab />); });
        expect(switchNamed(PAGE)).toHaveAttribute('aria-checked', 'true');
        expect(within(screen.getByRole('radiogroup', { name: 'What is the page for?' })).getByRole('radio', { name: /RECRUITING/ })).toHaveAttribute('aria-checked', 'true');
        expect(cardStatus(PURPOSE)).toHaveTextContent('Nothing unsaved.');
        expect(cardOnPage(/At a glance/)).not.toBeChecked();
        expect(cardStatus(MODULES)).toHaveTextContent('1 unsaved change.');
    });

    it('names no permission of its own: the console’s footnote under the page does, so it is never said twice', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        expect(screen.queryByText('admin:config:branding')).toBeNull();
        expect(document.body.textContent).not.toMatch(/gated by/i);
        expect(screen.queryByRole('heading', { name: 'Public page' })).toBeNull();
    });

    it('is a console page of its own: the page chrome, and where it stands alone on the console’s explainer row', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        const frame = document.querySelector('[data-console-page-stub]') as HTMLElement;
        expect(frame).toHaveAttribute('data-chrome', 'page');
        expect(within(screen.getByTestId('console-meta')).getByTestId('public-page-standing')).toHaveTextContent('Draft · nobody can see this');
        expect(frame.querySelector('.p-4, [class~="md:p-8"]')).toBeNull();
        cleanup();
        h.config = { ...BASE, enabled: true };
        renderTab();
        await screen.findByTestId('door-shell');
        expect(within(screen.getByTestId('console-meta')).getByTestId('public-page-standing')).toHaveTextContent('Published');
    });

    it('a listed draft whose card Our face does not list (Alliances on) says nobody can see it, as the line under the switch does', async () => {
        h.config = { ...BASE, enabled: false, listed: true };
        h.listing = { alliancesOn: true, cardListed: false, acceptsApproaches: false };
        renderTab();
        await screen.findByTestId('door-shell');
        const standing = () => within(screen.getByTestId('console-meta')).getByTestId('public-page-standing');
        await waitFor(() => expect(standing()).toHaveTextContent('Draft · nobody can see this'));
        expect(standing()).not.toHaveTextContent('only your card is listed');
    });
});

describe('the form substrate (pure)', () => {
    it('reads a pre- config with the contract defaults, and listed as stored, the page off included', () => {
        const d = normaliseConfig(BASE);
        expect(d).toMatchObject({ enabled: false, listed: false, purpose: 'client_services', referral: false, tags: [], founded: null });
        expect(normaliseConfig({ ...BASE, enabled: false, listed: true } as PublicPageConfig).listed).toBe(true);
        expect(normaliseConfig({ ...BASE, enabled: true, listed: 'yes' } as unknown as PublicPageConfig).listed).toBe(false);
        expect(normaliseConfig({ ...BASE, enabled: true, listed: true } as PublicPageConfig).listed).toBe(true);
        expect(normaliseConfig({ ...BASE, purpose: 'plan_tier' } as unknown as PublicPageConfig).purpose).toBe('client_services');
    });

    it('reads the stored tags and founded year as the server keeps them', () => {
        expect(normaliseTags(['<b>PVE</b>', ' pve ', 'Stanton', '', 7, 'EU / NA'])).toEqual(['PVE', 'Stanton', 'EU / NA']);
        expect(normaliseTags(Array.from({ length: MAX_TAGS + 1 }, (_, i) => String(i)))).toHaveLength(MAX_TAGS);
        expect(normaliseFounded(2952)).toBe(2952);
        expect(normaliseFounded('2952')).toBe(2952);
        expect(normaliseFounded(2899)).toBeNull();
        expect(normaliseFounded(3101)).toBeNull();
        expect(normaliseFounded(2952.5)).toBeNull();
        expect(normaliseFounded('')).toBeNull();
        expect(normaliseFounded(null)).toBeNull();
    });

    it('validates a card payload and counts the saved fields that differ', () => {
        const saved = normaliseConfig(BASE);
        expect(validateDraft(saved)).toBeNull();
        expect(validateDraft({ purpose: 'x' as never })).toMatch(/purposes/);
        expect(validateDraft({ featuredTestimonialIds: ['1', '2', '3', '4', '5', '6', '7'] })).toMatch(/At most 6/);
        expect(unsavedFields(saved, saved)).toEqual([]);
        expect(unsavedFields({ ...saved, purpose: 'both', founded: 2952, enabled: true }, saved)).toEqual(['purpose']);
    });
});

// What stays beside a control is a label, a count, an error, an empty state's few words, the Identity tag and the Listed line
// (a need or "Listed there"). Each mutant that puts an explainer back turns this red: the console's explainer line; a switch
// drawn as the card (its "What it is doing now" and its consequence paragraphs); a note under a card's header; a hint under a
// module or a purpose; the line under the preview; a sentence beside the Identity tag.
describe('the bare tab: labels, counts, errors and empty states, never an explainer', () => {
    const ALLOWED = new Set(['public-page-featured-count', 'public-page-featured-none', 'public-page-featured-unavailable']);
    /** Every paragraph a sighted viewer reads in this subtree, minus the allowed kinds and the door's own (a preview). */
    const proseIn = (root: HTMLElement) => [...root.querySelectorAll('p')]
        .filter((p) => !p.classList.contains('sr-only') && !p.closest('[data-testid="door-shell"]'))
        .filter((p) => !ALLOWED.has(p.getAttribute('data-testid') ?? '') && p.getAttribute('role') !== 'status')
        .map((p) => p.textContent);

    it('no explainer anywhere on the tab, whatever it holds', async () => {
        h.config = { ...BASE, enabled: true, listed: true, modules: { ...BASE.modules, testimonials: true } } as PublicPageConfig;
        h.listing = { alliancesOn: true, cardListed: false, acceptsApproaches: false };
        renderTab();
        await screen.findByTestId('door-shell');
        expect(screen.getByTestId('console-explainer')).toBeEmptyDOMElement();
        expect(screen.getByTestId('public-page-featured-none')).toHaveTextContent('None picked yet.');
        expect(screen.getByTestId('public-page-featured-count')).toHaveTextContent('0 of 6 featured');
        expect(proseIn(screen.getByTestId('public-page-controls'))).toEqual([]);
        expect(proseIn(region('Preview'))).toEqual([]);
        expect(screen.getByTestId('public-page-from-identity').textContent).toBe('Identity');
        // Each switch is an index row: its name and state chip, no card parts.
        for (const name of [PAGE]) {
            const row = region(name);
            expect(row, name).toHaveAttribute('data-setting-summary');
            expect(within(row).queryByText('What it is doing now'), name).toBeNull();
        }
        // A choice is its label alone.
        for (const label of ['At a glance', 'What clients say', 'Services', 'Elsewhere']) {
            expect(cardOnPage(new RegExp(`^${label}`)).closest('label')!.textContent).toBe(label);
        }
        const radios = within(screen.getByRole('radiogroup', { name: 'What is the page for?' })).getAllByRole('radio');
        expect(radios.map((r) => r.textContent)).toEqual(PURPOSE_CARDS.map((c) => c.label));
    });
});

// 16.0.7 platform-1: a featured quote that is not among the newest candidates used to be asked for again without end.
describe('the featured quotes\' previews', () => {
    const quote = (id: string) => ({ id, rating: 5, quote: `Words of ${id}`, serviceType: 'Rescue', ratedAt: '2026-10-01' });
    const answering = (items: Array<ReturnType<typeof quote>>) =>
        h.listCandidates.mockImplementation((async () => { await new Promise((r) => { setTimeout(r, 1); }); return { items, total: items.length }; }) as never);
    const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => { setTimeout(r, 5); }); }); };
    afterEach(() => { h.listCandidates.mockImplementation(async () => ({ items: [], total: 0 })); });

    it('one read answers the page: a quote it does not hold says Preview unavailable and is not asked for again', async () => {
        h.config = { ...BASE, modules: { ...BASE.modules, testimonials: true }, featuredTestimonialIds: ['new', 'old'] } as PublicPageConfig;
        h.listCandidates.mockClear();
        answering([quote('new')]);
        renderTab();
        await settle();
        expect(h.listCandidates).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Words of new')).toBeInTheDocument();
        expect(screen.getAllByTestId('public-page-featured-unavailable')).toHaveLength(1);
    });

    it('a quote added from the picker shows the picker\'s own preview, with no read for it', async () => {
        h.config = { ...BASE, modules: { ...BASE.modules, testimonials: true } } as PublicPageConfig;
        h.listCandidates.mockClear();
        answering([quote('older')]);
        renderTab();
        fireEvent.click(await screen.findByRole('button', { name: 'Add a testimonial' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(await within(dialog).findByRole('button', { name: 'Add' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
        await settle();
        expect(within(screen.getByTestId('public-page-controls')).getByText('Words of older')).toBeInTheDocument();
        expect(screen.queryByTestId('public-page-featured-unavailable')).toBeNull();
        // The picker's own read alone.
        expect(h.listCandidates).toHaveBeenCalledTimes(1);
    });
});

// The preview sits beside them where there is room, and waits behind Preview in a kit Modal where there is not. The
// projection is read once by the page either way.
describe('the controls first, the preview aside or behind Preview', () => {
    const narrowScreen = () => {
        const list = (query: string) => ({ matches: query === PREVIEW_BEHIND_BUTTON, media: query, addEventListener: () => undefined, removeEventListener: () => undefined });
        Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: list });
    };
    afterEach(() => {
        cleanup();
        Reflect.deleteProperty(window, 'matchMedia');
    });

    it('wide: the switches lead the controls, and the preview sits after them in its own column; no Preview button', async () => {
        renderTab();
        await screen.findByTestId('door-shell');
        const controls = screen.getByTestId('public-page-controls');
        const aside = screen.getByTestId('public-page-preview-aside');
        expect(controls.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(aside).getByRole('region', { name: 'Preview' })).toBeInTheDocument();
        expect(within(controls).queryByRole('region', { name: 'Preview' })).toBeNull();
        expect(within(controls).getAllByRole('switch')[0]).toBe(switchNamed(PAGE));
        for (const card of [PURPOSE, MODULES]) {
            expect(switchNamed(PAGE).compareDocumentPosition(region(card)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
        expect(within(screen.getByTestId('console-actions')).queryByRole('button', { name: 'Preview' })).toBeNull();
    });

    it('narrow: no preview on the page, Preview in the header opens it in a dialog, and the projection is read once', async () => {
        narrowScreen();
        renderTab();
        await waitFor(() => expect(h.getPublicPreview).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('public-page-preview-aside')).toBeNull();
        expect(screen.queryByRole('region', { name: 'Preview' })).toBeNull();
        expect(screen.queryByTestId('door-shell')).toBeNull();
        fireEvent.click(within(screen.getByTestId('console-actions')).getByRole('button', { name: 'Preview' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByTestId('door-shell')).toHaveTextContent('SERVER MOTTO');
        expect(h.getPublicPreview).toHaveBeenCalledTimes(1);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByTestId('door-shell')).toBeNull());
        fireEvent.click(cardOnPage(/At a glance/));
        await saveCard(MODULES);
        expect(lastPayload()).toEqual({ modules: { stats: false, testimonials: false, services: true, links: false } });
        await waitFor(() => expect(h.getPublicPreview).toHaveBeenCalledTimes(2));
    });
});
