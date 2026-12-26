import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { HydratedServiceRequest } from '../types';
import { watchDialogCode } from './helpers/watchDialogCode';
import { ARRIVAL_DOOR_KEY, REPUTATION_EXPLAINER, formatPickupMinutes, homeNotice, sendHelp } from '../lib/clientThread';

// =============================================================================
// The client home
// =============================================================================
// Rendered against mocked contexts, the way the request detail and the queue are, and pinned
// by driving the UI — never by reading source. What is pinned:
//   - the service is a card grid with radio semantics and there is no <select> anywhere; the
//     chosen card is what `createRequest` receives; "Is anyone shooting at you?" Yes files a
//     High threat AND a High urgency, No files None / Medium;
//   - Nobody on duty and duty-off each get their own notice sentence and "Send it anyway";
//     somebody on duty gets no notice and "Send the request"
//   - the send is disabled until the terms are agreed (the form's own validity), a failed send
//     toasts and the form stays, a sent request lands the client on My requests;
//   - an active request is a live card on the org's face and the form leaves; a reputation of 10 or
//     under replaces it with the lock — in the client's word, "reputation", never "standing";
//   - the two columns: what the org does (and the form) and its About; the rail is the one rating
//     ask with its two exits (and none once dismissed or rated), the reputation card, YOUR PAST
//     REQUESTS (the newest three own rows with the registry's words, the stars, the two-segment
//     meta and the client's own words) and Help; the home never carries WHAT THIS ACCOUNT COSTS;
//   - The PUBLISHED numbers are read once from the same public stats resource the door shows and drawn (the hero's median and
//     track record, the cards' line) ONLY when they are numbers; the arrival door the public page stashed rides the first send,
//     once, and is cleared when that send succeeds.
//   - the words canvas 4d forbids are absent from the rendered page.

const NOW = Date.parse('2026-09-20T12:00:00.000Z');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const ORG = 'Lyra Org';

const client = { id: 7, name: 'Tala Renn', rsiHandle: 'tala', avatarUrl: '', role: 'Client', reputation: 92, permissions: ['request:create', 'request:cancel', 'request:rate'] };

function req(over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest {
    return {
        id: 'SR-ABC123',
        clientId: 7,
        serviceType: 'Medical evac',
        location: 'Daymar',
        description: 'Suit oxygen is critical.',
        status: ServiceRequestStatus.Success,
        urgency: UrgencyLevel.Medium,
        threatLevel: ThreatLevel.None,
        createdAt: at(-3 * DAY),
        updatedAt: at(-2 * DAY),
        closedAt: at(-2 * DAY),
        rated: false,
        assignedMembers: [],
        assignedMemberIds: [],
        door: 'client_home',
        queuedReason: null,
        statusHistory: [],
        ...over,
    } as HydratedServiceRequest;
}

const h = vi.hoisted(() => ({
    currentUser: null as Record<string, unknown> | null,
    rows: [] as unknown[],
    announcements: [] as unknown[],
    dutyMode: 'availability' as 'availability' | 'off',
    onDutyCount: 3,
    dutyUnknown: false,
    // Stable references: the form syncs its choice against this list during render, so a fresh
    // array per hook call would re-render it without end.
    brandingConfig: { name: 'Lyra Org', termsOfService: '<p>Be <strong>kind</strong> to the crew.</p>' } as Record<string, unknown>,
    serviceTypes: [] as unknown[],
    // The boot config's public-page blob as the server allowlists it.
    publicPageConfig: { enabled: true, referral: false } as Record<string, unknown>,
    // The session's org slug — what the public stats read is keyed on.
    slug: 'lyra' as string | undefined,
    createRequest: vi.fn(),
    settleRequest: vi.fn<(id: string) => Promise<void>>(async () => undefined),
    dismissRatingAsk: vi.fn(),
    setActiveView: vi.fn(),
    viewRequestDetails: vi.fn(),
    addToast: vi.fn(),
    // The one network read the home makes itself: the org's PUBLIC stats.
    fetch: vi.fn(),
    // The one request floor (lib/reputation.ts), moved by a test to prove the home reads it rather than its own number.
    floor: 10,
    // The org's face as the server reads it (`subset=org_face`, lib/db/public.ts readOrgFace); null: the read fails.
    face: null as Record<string, unknown> | null,
    // The membership card's own read (hr:my_application, self-scoped) and the org's module switches.
    rpcAction: vi.fn(async (_action: string, _payload: unknown): Promise<unknown> => null),
    orgMeta: { features: {} } as { features: Record<string, unknown> },
    confirm: vi.fn(async () => true),
}));
vi.mock('../lib/reputation', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/reputation')>();
    return { ...actual, get REQUEST_LOCK_FLOOR() { return h.floor; } };
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, slug: h.slug, hasPermission: (p: string) => Boolean((h.currentUser?.permissions as string[] | undefined)?.includes(p)) }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.rows, announcements: h.announcements, rpcAction: h.rpcAction, orgMeta: h.orgMeta }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ dutyMode: h.dutyMode, onDutyCount: h.onDutyCount, dutyUnknown: h.dutyUnknown }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.brandingConfig, serviceTypes: h.serviceTypes, publicPageConfig: h.publicPageConfig }),
}));
vi.stubGlobal('fetch', h.fetch);
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ createRequest: h.createRequest, dismissRatingAsk: h.dismissRatingAsk, settleRequest: h.settleRequest }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, viewRequestDetails: h.viewRequestDetails }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }),
}));
// The location field searches the platform over RPC as you type (its own pins are
// tests/locationInput.test.tsx); a plain input is enough here — one that adopts the Field's id
// the way the real one does, so the label "Where are you?" names it.
vi.mock('../components/ui/LocationInput', async () => {
    const { useFieldControl } = await import('../components/shared/ui/surface/Field');
    const Stub = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => {
        const field = useFieldControl();
        return <input id={field.id} value={value} onChange={(e) => onChange(e.target.value)} />;
    };
    return { default: Stub };
});

const ClientHomeView = (await import('../components/views/client/ClientHomeView')).default;
const ClientFooter = (await import('../components/views/client/ClientFooter')).default;
// The face is the server's read (`subset=org_face`): the one other read the home makes, through the app's own client.
const apiService = (await import('../services/apiService')).default;
const faceRead = vi.spyOn(apiService, 'getStateSubset');
/** An org with nothing on its face: the read's empty fields under its branding name. */
const BARE_FACE = { name: 'Lyra Org', iconUrl: '', motto: '', blurb: '', blurbHtml: '', heroImageUrl: '' };

const openRateRequestModal = vi.fn();
/**
 * Step 2 waits for the client's pick. Most suites test step 2, so the harness picks the first offered service the way a client
 * would (a click on its card); the steps suite renders with { pick: false } and makes its own.
 */
const renderHome = ({ pick = true }: { pick?: boolean } = {}) => {
    const out = render(<ClientHomeView openRateRequestModal={openRateRequestModal} />);
    if (pick) {
        const group = screen.queryByRole('radiogroup', { name: 'What do you need?' });
        const first = group ? within(group).queryAllByRole('radio')[0] : undefined;
        if (first && first.getAttribute('aria-checked') !== 'true') fireEvent.click(first);
    }
    return out;
};

const SERVICES = [
    { id: 1, name: 'Ship recovery', icon: 'fa-truck-ramp-box', color: '', description: 'Your hull is down, stranded or destroyed.', isActive: true },
    { id: 2, name: 'Medical evac', icon: 'fa-kit-medical', color: '', description: 'You are hurt, or somebody with you is.', isActive: true },
    { id: 3, name: 'Retired thing', icon: 'fa-x', color: '', description: 'Not offered any more.', isActive: false },
];

const picker = () => screen.getByRole('radiogroup', { name: 'What do you need?' });
const shooting = () => screen.getByRole('radiogroup', { name: 'Is anyone shooting at you?' });
const sendButton = () => screen.getByRole('button', { name: /Send the request|Send it anyway/ });

/** Location, description and the terms — the three the form needs before it will send. */
function fillForm(location = 'Daymar · canyon south of SCD-1', description = 'Suit oxygen is critical, maybe fifteen minutes.') {
    fireEvent.change(screen.getByLabelText('Where are you?'), { target: { value: location } });
    fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: description } });
    fireEvent.click(screen.getByLabelText('I agree to the Terms of Service'));
}

/** The substrate's notice is one paragraph; the page shows its first sentence bold and the rest under it. */
function splitAtSeam(notice: string): [string, string] {
    const i = notice.indexOf('. You can still send');
    if (i === -1) throw new Error('the notice lost its seam');
    return [notice.slice(0, i + 1), notice.slice(i + 2)];
}

function textOutsideTheAllowedSentences(): string {
    return document.body.textContent!
        .replace(REPUTATION_EXPLAINER, '')
        .replace(/Ratings decide an org's standing in the public directory\./, '');
}

/** What `/api/public?resource=stats` answers: the org's public stats, or the bare 404 an org with its page or stats module off gets. */
const statsResponse = (body: Record<string, unknown>) => ({ ok: true, status: 200, json: async () => body });
const notFound = () => ({ ok: false, status: 404, json: async () => ({}) });
const STATS_URL = '/api/public?resource=stats&slug=lyra';
const publish = (medianPickupMinutes: unknown) =>
    h.fetch.mockResolvedValue(statsResponse({ totalCompleted: 40, avgRatingTimes10: 47, avgResponseMinutes: 15, last30Completed: 9, medianPickupMinutes }));

const pickupLines = () => within(picker()).queryAllByTestId('pickup-line').map((el) => el.textContent);

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    sessionStorage.clear();
    h.currentUser = { ...client };
    h.floor = 10;
    h.rows = [];
    h.announcements = [];
    h.dutyMode = 'availability';
    h.onDutyCount = 3;
    h.dutyUnknown = false;
    h.serviceTypes = SERVICES;
    h.publicPageConfig = { enabled: true, referral: false };
    h.slug = 'lyra';
    h.createRequest.mockResolvedValue('SR-NEW1');
    h.dismissRatingAsk.mockResolvedValue(undefined);
    // An org with nothing published is the default: the page is a 404 and nothing is drawn.
    h.fetch.mockResolvedValue(notFound());
    h.face = { ...BARE_FACE };
    faceRead.mockImplementation(async (subset: string) => {
        if (subset !== 'org_face') throw new Error(`unexpected read: ${subset}`);
        if (h.face === null) throw new Error('Failed to fetch state subset: org_face');
        return { face: h.face };
    });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the form — a card grid, never a dropdown', () => {
    it('offers the active services as radio cards under Choose a service, with no <select> anywhere and no pickup line without a published number', () => {
        const { container } = renderHome();
        expect(screen.getByRole('heading', { level: 2, name: 'Choose a service' })).toBeInTheDocument();
        // The page's one h1 welcomes the signed-in client.
        expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Welcome, Tala Renn']);
        expect(within(screen.getByTestId('org-hero')).getByRole('heading', { level: 1 })).toBeInTheDocument();
        expect(container.querySelector('select')).toBeNull();

        const cards = within(picker()).getAllByRole('radio');
        expect(cards.map((c) => c.textContent)).toEqual([
            'Ship recoveryYour hull is down, stranded or destroyed.',
            'Medical evacYou are hurt, or somebody with you is.',
        ]);
        // The retired service is not offered; the harness picked the first card, as a client would.
        expect(screen.queryByText('Retired thing')).toBeNull();
        expect(cards[0]).toHaveAttribute('aria-checked', 'true');
        expect(cards[1]).toHaveAttribute('aria-checked', 'false');
        expect(document.body.textContent).not.toMatch(/typically|median|booked ahead/i);
        expect(pickupLines()).toEqual([]);
    });

    it('the chosen service travels in createRequest, with No ⇒ threat None / urgency Medium, and lands the client on My requests', async () => {
        renderHome();
        fireEvent.click(within(picker()).getByRole('radio', { name: /Medical evac/ }));
        expect(within(picker()).getByRole('radio', { name: /Medical evac/ })).toHaveAttribute('aria-checked', 'true');
        // The panel's header names the pick and says where to change it — the canvas's one line.
        const panel = screen.getByRole('region', { name: 'Your request' });
        expect(within(panel).getByTestId('picked-service')).toHaveTextContent('Medical evac');
        expect(within(panel).getByText('Change above')).toBeInTheDocument();

        fillForm();
        fireEvent.click(sendButton());

        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        expect(h.createRequest).toHaveBeenCalledWith({
            serviceType: 'Medical evac',
            location: 'Daymar · canyon south of SCD-1',
            description: 'Suit oxygen is critical, maybe fifteen minutes.',
            urgency: UrgencyLevel.Medium,
            threatLevel: ThreatLevel.None,
        });
        await waitFor(() => expect(h.setActiveView).toHaveBeenCalledWith('requests'));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // createRequest no longer waits for the list, so the one just sent is read by its id before the page that lists it opens.
    it('My requests opens once the request just sent is in the list, never before', async () => {
        let land!: () => void;
        h.settleRequest.mockImplementationOnce(() => new Promise<void>((res) => { land = () => res(); }));
        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.settleRequest).toHaveBeenCalledWith('SR-NEW1'));
        expect(h.setActiveView).not.toHaveBeenCalled();
        land();
        await waitFor(() => expect(h.setActiveView).toHaveBeenCalledWith('requests'));
    });

    it('the keyboard picks a card too: ArrowRight moves the choice with focus', () => {
        renderHome();
        const cards = within(picker()).getAllByRole('radio');
        cards[0].focus();
        fireEvent.keyDown(cards[0], { key: 'ArrowRight' });
        expect(cards[1]).toHaveAttribute('aria-checked', 'true');
        expect(cards[0]).toHaveAttribute('aria-checked', 'false');
        expect(document.activeElement).toBe(cards[1]);
    });

    it('"Is anyone shooting at you?" Yes ⇒ threat High AND urgency High', async () => {
        renderHome();
        fireEvent.click(within(shooting()).getByRole('radio', { name: 'Yes' }));
        expect(within(shooting()).getByRole('radio', { name: 'Yes' })).toHaveAttribute('aria-checked', 'true');
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        expect(h.createRequest.mock.calls[0][0]).toMatchObject({ serviceType: 'Ship recovery', urgency: UrgencyLevel.High, threatLevel: ThreatLevel.High });
    });

    it('the description reaches the crew word for word — nothing trimmed', async () => {
        renderHome();
        fillForm('Yela', '  two ships down\n\n  please hurry  ');
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        expect(h.createRequest.mock.calls[0][0].description).toBe('  two ships down\n\n  please hurry  ');
        expect(screen.getByText('Whatever you write here is what the responders will see.')).toBeInTheDocument();
    });

    it('the send is disabled until the terms are agreed, and "Read them" opens the org\'s terms in a dialog', () => {
        renderHome();
        expect(sendButton()).toBeDisabled();
        fireEvent.click(screen.getByLabelText('I agree to the Terms of Service'));
        expect(sendButton()).toBeEnabled();

        const dialog = document.querySelector('dialog');
        if (!(dialog instanceof HTMLDialogElement)) throw new Error('no <dialog> rendered');
        expect(dialog.open).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Read them' }));
        expect(dialog.open).toBe(true);
        expect(within(dialog).getByRole('heading', { name: 'Terms of Service' })).toBeInTheDocument();
        expect(within(dialog).getByText('kind')).toBeInTheDocument();
    });

    it('a failed send toasts and the form stays', async () => {
        h.createRequest.mockRejectedValue(new Error('The org is not accepting requests.'));
        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][0]).toBe('The request was not sent');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'The org is not accepting requests.' });
        expect(h.setActiveView).not.toHaveBeenCalled();
        expect(screen.getByTestId('send-form')).toBeInTheDocument();
        expect(screen.getByLabelText('Where are you?')).toHaveValue('Daymar · canyon south of SCD-1');
    });

    // Every question is one named control — the Field's own label lands on the location input
    // (no placeholder-as-name, no named group around an unnamed input), and the shooting
    // question is the radiogroup's name alone, not a group named the same wrapped around it —
    // a screen reader hears each question once.
    it('names each question once: "Where are you?" is the input\'s label, the shooting question is the radiogroup\'s name and no group repeats it', () => {
        renderHome();
        const where = screen.getByLabelText('Where are you?');
        expect(where.tagName).toBe('INPUT');
        expect(screen.getByText('Where are you?').tagName).toBe('LABEL');
        expect(screen.getByText('Where are you?')).toHaveAttribute('for', where.id);

        const group = shooting();
        expect(group).toHaveAttribute('role', 'radiogroup');
        expect(screen.queryByRole('group', { name: 'Is anyone shooting at you?' })).toBeNull();
        expect(screen.getAllByRole('radiogroup')).toHaveLength(2);
        // The visible eyebrow is still there, the one line over the rail.
        expect(screen.getByText('Is anyone shooting at you?')).toBeInTheDocument();
    });

    // Re-read against the 4a markup: the storefront's form wears the accent on its FRAME only —
    // border accentBorder, body panel — and only its header band is tinted; a whole card in the
    // org's colour read as the entire card shaded. The rail's rating ask is the one card the canvas
    // tints whole. The form's header band is drawn at the canvas's 14px, not the Panel header
    // slot's 22px.
    it('the form panel is the accent frame on a plain body with the tinted band; the rating ask is tinted whole', () => {
        h.rows = [req({ id: 'SR-RATEME', status: ServiceRequestStatus.Success })];
        renderHome();
        const form = screen.getByRole('region', { name: 'Your request' });
        expect(form).toHaveClass('border-accent-line', 'bg-panel');
        expect(form).not.toHaveClass('bg-accent-soft');
        const head = within(form).getByTestId('request-form-head');
        expect(head).toHaveClass('bg-accent-soft', 'py-[14px]', 'px-5');
        // The band is the first thing in the panel: nothing (no Panel header slot) sits above it.
        expect(head.previousElementSibling).toBeNull();
        expect(form.firstElementChild?.contains(head)).toBe(true);
        expect(within(head).getByTestId('picked-service')).toBeInTheDocument();
        const rate = screen.getByRole('region', { name: 'Rate your last job' });
        expect(rate).toHaveClass('border-accent-line', 'bg-accent-soft');
        expect(rate).not.toHaveClass('bg-panel');
    });

    // An org may write a long description. An unchecked card clamps it to three lines; the
    // checked card shows it whole (the client picked it — they read all of it). The clamp is
    // visual only: nothing is trimmed from the DOM, so a screen reader hears every word.
    it('clamps every card\'s description to three lines, checked or not, and step 2 reads the chosen one whole', () => {
        // Five sentences cut at 400 characters — the cut lands on a word, so the text has no
        // edge whitespace for getByText's normaliser to trim away.
        const long = Array.from({ length: 5 }, () => 'Your hull is down, stranded or destroyed, and you need it back where it was, fast.').join(' ').slice(0, 400);
        expect(long).toHaveLength(400);
        expect(long).toBe(long.trim());
        h.serviceTypes = [{ ...SERVICES[0], description: long }, SERVICES[1]];
        renderHome({ pick: false });
        const cards = within(picker()).getAllByRole('radio');
        fireEvent.click(cards[1]);
        expect(cards[0]).toHaveAttribute('aria-checked', 'false');
        const unchecked = within(cards[0]).getByText(long);
        expect(unchecked).toHaveClass('line-clamp-3');
        expect(unchecked.textContent).toBe(long);

        fireEvent.click(cards[0]);
        expect(cards[0]).toHaveAttribute('aria-checked', 'true');
        // The chosen card keeps its three lines (the row never jumps); step 2 reads it in full.
        const checked = within(cards[0]).getByText(long);
        expect(checked).toHaveClass('line-clamp-3');
        expect(checked.textContent).toBe(long);
        expect(screen.getByTestId('picked-description')).toHaveTextContent(long);
        expect(screen.getByTestId('picked-description')).not.toHaveClass('line-clamp-3');
        // The other card, now unchecked, clamps its own short description the same way.
        expect(within(cards[1]).getByText(SERVICES[1].description)).toHaveClass('line-clamp-3');
    });

    it('an org that has listed no service shows the one line and no form panel', () => {
        h.serviceTypes = [SERVICES[2]];
        renderHome();
        expect(screen.getByTestId('service-picker-empty')).toHaveTextContent('This org has not listed a service yet.');
        expect(screen.queryByRole('radiogroup', { name: 'What do you need?' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Send the request|Send it anyway/ })).toBeNull();
    });
});

describe('joining from the home: the membership card in the rail, the one My account carries', () => {
    afterEach(() => {
        h.orgMeta = { features: {} };
        h.rpcAction.mockReset();
        h.rpcAction.mockImplementation(async () => null);
    });

    it('with Desk & Openings on and no application: Apply to join in the rail, under the reputation card', async () => {
        renderHome({ pick: false });
        const rail = screen.getByTestId('client-rail');
        const card = within(rail).getByRole('region', { name: 'Membership' });
        await waitFor(() => expect(within(card).getByTestId('apply-to-join')).toHaveTextContent('Apply to join'));
        expect(h.rpcAction).toHaveBeenCalledWith('hr:my_application', {});
        const reputation = within(rail).getByTestId('reputation-card');
        expect(Boolean(reputation.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    });

    it('an application already made reads as its status, never a second Apply to join', async () => {
        h.rpcAction.mockImplementation(async (action: string) => (action === 'hr:my_application'
            ? { id: 'case-1', status: 'Pending', stage: 'Screening', createdAt: '2026-12-01T00:00:00Z', queuePlace: null, waitingOnCapacity: false }
            : null));
        renderHome({ pick: false });
        const card = within(screen.getByTestId('client-rail')).getByRole('region', { name: 'Membership' });
        await waitFor(() => expect(within(card).queryByTestId('application-reading')).toBeNull());
        expect(within(card).queryByTestId('apply-to-join')).toBeNull();
        expect(card).toHaveTextContent('YOUR APPLICATION');
    });

    it('with Desk & Openings off: no card and no read (it could only be refused)', async () => {
        h.orgMeta = { features: { hr: { enabled: false } } };
        renderHome({ pick: false });
        await waitFor(() => expect(faceRead).toHaveBeenCalledWith('org_face'));
        expect(screen.queryByRole('region', { name: 'Membership' })).toBeNull();
        expect(h.rpcAction).not.toHaveBeenCalledWith('hr:my_application', expect.anything());
    });
});

describe('the request in two steps: step 1 alone until the client picks, then step 2 rises in', () => {
    const stepTwo = () => screen.queryByTestId('request-step-two');
    const reduce = () => document.documentElement.setAttribute('data-motion', 'reduce');
    afterEach(() => document.documentElement.removeAttribute('data-motion'));

    it('arrives with nothing chosen: every card unchecked, the first one the tab stop, and no step 2 or send button', () => {
        renderHome({ pick: false });
        const cards = within(picker()).getAllByRole('radio');
        expect(cards.map((c) => c.getAttribute('aria-checked'))).toEqual(['false', 'false']);
        expect(cards.map((c) => c.tabIndex)).toEqual([0, -1]);
        expect(stepTwo()).toBeNull();
        expect(screen.queryByRole('region', { name: 'Your request' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Send the request|Send it anyway/ })).toBeNull();
        expect(screen.queryByTestId('duty-notice')).toBeNull();
    });

    it('a pick brings step 2 in, rising, under the name chosen and its words in full; a second pick changes it in place', () => {
        renderHome({ pick: false });
        const cards = within(picker()).getAllByRole('radio');
        fireEvent.click(cards[1]);
        const panel = stepTwo() as HTMLElement;
        expect(panel).toHaveClass('motion-safe:animate-rise');
        expect(screen.getByTestId('picked-service')).toHaveTextContent('Medical evac');
        expect(screen.getByTestId('picked-description')).toHaveTextContent('You are hurt, or somebody with you is.');
        expect(sendButton()).toBeInTheDocument();

        fireEvent.click(cards[0]);
        expect(stepTwo()).toBe(panel);
        expect(screen.getByTestId('picked-service')).toHaveTextContent('Ship recovery');
        expect(screen.getByTestId('picked-description')).toHaveTextContent('Your hull is down, stranded or destroyed.');
    });

    it('the first pick brings step 2 into view, gliding, and leaves focus on the cards; later picks do not move the page', async () => {
        const into = vi.fn();
        const was = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = into;
        try {
            renderHome({ pick: false });
            const cards = within(picker()).getAllByRole('radio');
            cards[0].focus();
            fireEvent.click(cards[0]);
            await waitFor(() => expect(into).toHaveBeenCalledTimes(1));
            expect(into).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
            expect(into.mock.instances[0]).toBe(stepTwo());
            expect(document.activeElement).toBe(cards[0]);

            fireEvent.click(cards[1]);
            await new Promise((r) => requestAnimationFrame(() => r(null)));
            expect(into).toHaveBeenCalledTimes(1);
        } finally {
            Element.prototype.scrollIntoView = was;
        }
    });

    it('under Reduce motion the first pick jumps rather than glides', async () => {
        reduce();
        const into = vi.fn();
        const was = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = into;
        try {
            renderHome({ pick: false });
            fireEvent.click(within(picker()).getAllByRole('radio')[0]);
            await waitFor(() => expect(into).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' }));
        } finally {
            Element.prototype.scrollIntoView = was;
        }
    });

    it('one offered service is the choice already: step 2 is there on arrival', () => {
        h.serviceTypes = [SERVICES[0], SERVICES[2]];
        renderHome({ pick: false });
        expect(within(picker()).getByRole('radio')).toHaveAttribute('aria-checked', 'true');
        expect(stepTwo()).not.toBeNull();
        expect(screen.getByTestId('picked-service')).toHaveTextContent('Ship recovery');
    });
});

describe('the one duty reading — the lede, the notice, the send button and its helper', () => {
    it('nobody on duty: the warn notice with the org\'s name, "Send it anyway", said once, and no referral link', () => {
        h.onDutyCount = 0;
        renderHome();
        // Nobody answering is said once up top (the hero's card) and once in step 2 (the notice), so the lede under Choose
        // a service and the line by the send button are not drawn.
        expect(screen.queryByTestId('home-lede')).toBeNull();
        expect(screen.queryByTestId('send-help')).toBeNull();

        const notice = screen.getByTestId('duty-notice');
        expect(notice).toHaveAttribute('role', 'alert');
        // Title + body together are the substrate's sentence, whole.
        const [title, body] = splitAtSeam(homeNotice('availability', ORG));
        expect(title).toBe(`No crews are on duty at ${ORG} right now.`);
        expect(within(notice).getByText(title)).toBeInTheDocument();
        expect(within(notice).getByText(body)).toBeInTheDocument();
        expect(screen.queryByRole('link')).toBeNull();

        expect(sendButton()).toHaveTextContent('Send it anyway');
        expect(document.body.textContent?.split(sendHelp(false).slice(0, 40)).length).toBe(2);
    });

    it('duty off: the org does not run shifts, and still "Send it anyway"', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 0;
        renderHome();
        const notice = screen.getByTestId('duty-notice');
        const [title, body] = splitAtSeam(homeNotice('off', ORG));
        expect(title).toBe(`${ORG} does not run duty shifts, so nobody is waiting for this.`);
        expect(within(notice).getByText(title)).toBeInTheDocument();
        expect(within(notice).getByText(body)).toBeInTheDocument();
        expect(sendButton()).toHaveTextContent('Send it anyway');
        // Nobody answering is said once up top (the hero's card) and once in step 2 (the notice), so the lede under Choose
        // a service and the line by the send button are not drawn.
        expect(screen.queryByTestId('home-lede')).toBeNull();
        expect(screen.queryByTestId('send-help')).toBeNull();
    });

    it('a reading that could not be taken: the notice says that, nothing claims nobody, no chip, no referral', () => {
        h.dutyUnknown = true;
        h.onDutyCount = 0;
        h.publicPageConfig = { enabled: true, referral: true };
        renderHome();
        expect(screen.getByTestId('duty-notice')).toHaveTextContent(`Couldn't read who is on duty at ${ORG}.`);
        // Nobody answering is said once up top (the hero's card) and once in step 2 (the notice), so the lede under Choose
        // a service and the line by the send button are not drawn.
        expect(screen.queryByTestId('home-lede')).toBeNull();
        expect(screen.queryByTestId('send-help')).toBeNull();
        expect(sendButton()).toHaveTextContent('Send the request');
        expect(screen.queryByTestId('referral-line')).toBeNull();
        expect(document.body.textContent).not.toMatch(/No crews are on duty|Nobody is on shift|No crews on duty|comes on shift/);
    });

    it('somebody on duty: no notice, "Send the request", the on-duty helper, the answering lede', () => {
        renderHome();
        expect(screen.queryByTestId('duty-notice')).toBeNull();
        expect(sendButton()).toHaveTextContent('Send the request');
        expect(screen.getByTestId('send-help')).toHaveTextContent(sendHelp(true));
        expect(screen.getByTestId('home-lede')).toHaveTextContent('Pick what went wrong and the nearest crew gets it.');
    });

    it('nobody on duty still SENDS — the warning is not a refusal', async () => {
        h.onDutyCount = 0;
        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        // Nothing about duty reaches the payload.
        expect(Object.keys(h.createRequest.mock.calls[0][0]).sort()).toEqual(['description', 'location', 'serviceType', 'threatLevel', 'urgency']);
    });
});

describe('the published number — read once from the public stats, drawn only when it is a number', () => {
    it('with a number: every card wears TYPICALLY N MIN and the hero says what the number is; the lede is the ask alone', async () => {
        publish(12);
        renderHome();
        await waitFor(() => expect(pickupLines()).toEqual(['TYPICALLY 12 MIN', 'TYPICALLY 12 MIN']));
        expect(screen.getByTestId('median-sentence')).toHaveTextContent('Median pickup over the last 90 days is 12 minutes.');
        expect(within(screen.getByTestId('org-hero')).getByTestId('median-sentence')).toBeInTheDocument();
        expect(screen.getByTestId('home-lede')).toHaveTextContent(/^Pick what went wrong and the nearest crew gets it\.$/);
        // The read is the org's PUBLIC stats — the same resource the front door shows — with no
        // session on it; the median and the track record (call 4) are taken from it, nothing else.
        expect(h.fetch).toHaveBeenCalledTimes(1);
        expect(h.fetch.mock.calls[0][0]).toBe(STATS_URL);
        expect(h.fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
        expect(document.body.textContent).not.toMatch(/15 min|\b9\b/);
    });

    it('is read once, not per interaction', async () => {
        publish(12);
        renderHome();
        await waitFor(() => expect(pickupLines()).toHaveLength(2));
        fireEvent.click(within(picker()).getByRole('radio', { name: /Medical evac/ }));
        fireEvent.change(screen.getByLabelText('Where are you?'), { target: { value: 'Yela' } });
        expect(pickupLines()).toEqual(['TYPICALLY 12 MIN', 'TYPICALLY 12 MIN']);
        expect(h.fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['null — under five samples', null],
        ['absent — an older server', undefined],
        ['not a number', '12'],
        ['negative', -3],
        ['NaN', Number.NaN],
    ])('draws nothing when the server publishes %s: no line, no sentence, no "typically" or "median" anywhere', async (_label, value) => {
        publish(value);
        renderHome();
        await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
        // Let the response land before asserting the absence.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(pickupLines()).toEqual([]);
        expect(screen.getByTestId('home-lede')).toHaveTextContent(/^Pick what went wrong and the nearest crew gets it\.$/);
        expect(screen.queryByTestId('median-sentence')).toBeNull();
        expect(document.body.textContent).not.toMatch(/typically|median/i);
    });

    it('draws nothing on the 404 an org with its page or stats module off gets', async () => {
        renderHome();
        await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
        expect(pickupLines()).toEqual([]);
        expect(document.body.textContent).not.toMatch(/typically|median/i);
    });

    it('nobody on duty: the cards keep the org\'s number, the lede does not promise it', async () => {
        h.onDutyCount = 0;
        publish(12);
        renderHome();
        await waitFor(() => expect(pickupLines()).toEqual(['TYPICALLY 12 MIN', 'TYPICALLY 12 MIN']));
        expect(screen.queryByTestId('home-lede')).toBeNull();
        // Nobody answering: the hero does not promise the number either.
        expect(screen.queryByTestId('median-sentence')).toBeNull();
    });

    it('the mono form and the sentence agree on the spellings: under a minute, an hour, hours and minutes', async () => {
        publish(0.4);
        const first = renderHome();
        await waitFor(() => expect(pickupLines()).toEqual(['TYPICALLY UNDER 1 MIN', 'TYPICALLY UNDER 1 MIN']));
        expect(screen.getByTestId('median-sentence')).toHaveTextContent('Median pickup over the last 90 days is under a minute.');
        first.unmount();

        publish(60);
        const second = renderHome();
        await waitFor(() => expect(pickupLines()).toEqual(['TYPICALLY 1 H', 'TYPICALLY 1 H']));
        expect(screen.getByTestId('median-sentence')).toHaveTextContent('Median pickup over the last 90 days is 1 hour.');
        second.unmount();

        publish(125.4);
        renderHome();
        await waitFor(() => expect(pickupLines()).toEqual(['TYPICALLY 2 H 5 MIN', 'TYPICALLY 2 H 5 MIN']));
        expect(screen.getByTestId('median-sentence')).toHaveTextContent('Median pickup over the last 90 days is 2 hours 5 minutes.');
    });

    // The cards carry the ONE short spelling the door's AT A GLANCE reads
    // (`formatPickupMinutes`), so 90 minutes is `1 H 30 MIN` here and `1 h 30 min` there; never
    // a rounded `2h` on the door and the minutes on the home.
    it('the cards\' line is the shared short spelling, uppercased: 90 minutes is 1 H 30 MIN, not a rounded 2 H', async () => {
        publish(90);
        renderHome();
        await waitFor(() => expect(pickupLines()).toEqual(['TYPICALLY 1 H 30 MIN', 'TYPICALLY 1 H 30 MIN']));
        expect(pickupLines()[0]).toBe(`TYPICALLY ${formatPickupMinutes(90)!.toUpperCase()}`);
        expect(screen.getByTestId('median-sentence')).toHaveTextContent('Median pickup over the last 90 days is 1 hour 30 minutes.');
        expect(document.body.textContent).not.toMatch(/\b2 ?h\b/i);
    });

    it.each([
        ['an open request', () => { h.rows = [req({ id: 'SR-OPEN01', status: ServiceRequestStatus.Accepted, closedAt: null })]; }],
        ['the lock', () => { h.currentUser = { ...client, reputation: 3 }; }],
        ['no request:create', () => { h.currentUser = { ...client, permissions: ['request:rate'] }; }],
    ])('without the form (%s) the numbers are still the face\'s: read once, on the hero and the service cards', async (_label, arrange) => {
        arrange();
        publish(12);
        renderHome();
        await waitFor(() => expect(screen.getByTestId('track-completed')).toHaveTextContent('40'));
        expect(h.fetch).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('send-form')).toBeNull();
        expect(within(screen.getByTestId('service-cards')).getAllByTestId('pickup-line').map((el) => el.textContent)).toEqual(['TYPICALLY 12 MIN', 'TYPICALLY 12 MIN']);
    });

    it('without a session slug the numbers are still asked for: every address is the one organisation', async () => {
        h.slug = undefined;
        publish(7);
        renderHome();
        await waitFor(() => expect(pickupLines()).toEqual(['TYPICALLY 7 MIN', 'TYPICALLY 7 MIN']));
        expect(h.fetch).toHaveBeenCalledTimes(1);
    });
});

describe('referral — the org\'s switch, and only where nobody is answering', () => {
    const line = () => screen.queryByTestId('referral-line');

    it('a referral switch saved by an older version sends nobody anywhere: the notice alone, the send still offered', () => {
        h.publicPageConfig = { enabled: true, referral: true };
        for (const mode of ['availability', 'off'] as const) {
            h.dutyMode = mode;
            h.onDutyCount = 0;
            renderHome();
            expect(within(screen.getByTestId('duty-notice')).queryByRole('link')).toBeNull();
            expect(line()).toBeNull();
            expect(sendButton()).toHaveTextContent('Send it anyway');
            cleanup();
        }
    });

    it('referral on but somebody is answering: no notice, no line', () => {
        h.publicPageConfig = { enabled: true, referral: true };
        renderHome();
        expect(screen.queryByTestId('duty-notice')).toBeNull();
        expect(line()).toBeNull();
        expect(screen.queryByRole('link')).toBeNull();
    });

    it.each([
        ['off', { enabled: true, referral: false }],
        ['absent from the config', { enabled: true }],
        ['a truthy non-boolean', { enabled: true, referral: 'yes' }],
        // The stored switch under a purpose that does not answer work; the projection and the wire
        // withhold it, and so does the home. An org that switched referral on, then changed its
        // purpose to recruiting, hands nobody on.
        ['on under a recruiting purpose', { enabled: true, purpose: 'recruiting', referral: true }],
        ['on under a presence purpose', { enabled: true, purpose: 'presence', referral: true }],
        ['on under a purpose this build does not know', { enabled: true, purpose: 'marketplace', referral: true }],
    ])('referral %s and nobody on duty: the notice alone — the org will not hand a client to a competitor', (_label, config) => {
        h.publicPageConfig = config;
        h.onDutyCount = 0;
        renderHome();
        expect(screen.getByTestId('duty-notice')).toBeInTheDocument();
        expect(line()).toBeNull();
        expect(screen.queryByRole('link')).toBeNull();
        expect(document.body.textContent).not.toMatch(/find an org/i);
    });
});

describe('the arrival door — the public page\'s word rides the first send, once', () => {
    it.each(['public_page', 'directory'] as const)('a stashed %s is sent beside the request and cleared once the send succeeds', async (door) => {
        sessionStorage.setItem(ARRIVAL_DOOR_KEY, door);
        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        expect(h.createRequest).toHaveBeenCalledWith(
            { serviceType: 'Ship recovery', location: 'Daymar · canyon south of SCD-1', description: 'Suit oxygen is critical, maybe fifteen minutes.', urgency: UrgencyLevel.Medium, threatLevel: ThreatLevel.None },
            door,
        );
        await waitFor(() => expect(h.setActiveView).toHaveBeenCalledWith('requests'));
        expect(sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull();
    });

    it('the second send after that carries no door', async () => {
        sessionStorage.setItem(ARRIVAL_DOOR_KEY, 'public_page');
        const first = renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull());
        first.unmount();

        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(2));
        expect(h.createRequest.mock.calls[1]).toHaveLength(1);
    });

    it('without a stash the payload is exactly what it was — no door argument at all', async () => {
        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        expect(h.createRequest.mock.calls[0]).toHaveLength(1);
    });

    it('a stash that is not one of the two words is not a door: nothing is sent, and it is cleared with the send', async () => {
        sessionStorage.setItem(ARRIVAL_DOOR_KEY, 'logged_by_member');
        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        expect(h.createRequest.mock.calls[0]).toHaveLength(1);
        await waitFor(() => expect(sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull());
    });

    it('a refused send keeps the stash — the request came through no door yet, and the retry still carries it', async () => {
        sessionStorage.setItem(ARRIVAL_DOOR_KEY, 'directory');
        h.createRequest.mockRejectedValueOnce(new Error('The org is not accepting requests.'));
        renderHome();
        fillForm();
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBe('directory');

        fireEvent.click(sendButton());
        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(2));
        expect(h.createRequest.mock.calls[1][1]).toBe('directory');
        await waitFor(() => expect(sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull());
    });
});

describe('the left column follows the viewer\'s permissions (hide, never disable)', () => {
    it('without request:create there is no form and no lede; the right column stays', () => {
        h.currentUser = { ...client, permissions: ['request:cancel', 'request:rate'] };
        renderHome();
        expect(screen.queryByTestId('send-form')).toBeNull();
        expect(screen.queryByTestId('home-lede')).toBeNull();
        expect(screen.queryByRole('region', { name: 'Requests locked' })).toBeNull();
        expect(screen.getByRole('region', { name: 'Your reputation here' })).toBeInTheDocument();
        expect(document.querySelectorAll('button:disabled')).toHaveLength(0);
    });

    it('without request:rate the rating ask is not offered', () => {
        h.currentUser = { ...client, permissions: ['request:create', 'request:cancel'] };
        h.rows = [req({ id: 'SR-DONE01', status: ServiceRequestStatus.Success, createdAt: at(-3 * DAY), closedAt: at(-2 * DAY), rated: false, ratingDismissedAt: null })];
        renderHome();
        expect(screen.queryByRole('region', { name: 'Rate your last job' })).toBeNull();
    });

    it('whitespace-only fields are told, never swallowed', () => {
        renderHome();
        fillForm('   ', '  ');
        fireEvent.click(sendButton());
        expect(h.createRequest).not.toHaveBeenCalled();
        expect(h.addToast).toHaveBeenCalledWith('Say where you are and what happened', null, '', expect.objectContaining({ variant: 'error' }));
    });
});

describe('the left column\'s other two states', () => {
    it('an active request is the live card and the form leaves: the headline, the service and place, the status, the stops, and Open the request', () => {
        const open = req({ id: 'SR-OPEN01', status: ServiceRequestStatus.Accepted, createdAt: at(-20 * MIN), updatedAt: at(-10 * MIN), acceptedAt: at(-10 * MIN), closedAt: null, location: 'Yela' });
        h.rows = [open, req({ id: 'SR-OLD001' })];
        renderHome();
        const panel = screen.getByRole('region', { name: 'Your open request' });
        expect(panel).toHaveTextContent('A crew has taken it.');
        expect(panel).toHaveTextContent('Medical evac · Yela');
        expect(panel).toHaveTextContent('REF-OPEN01');
        expect(within(panel).getByText('Accepted')).toBeInTheDocument();
        expect(within(panel).getByRole('list', { name: 'Progress' })).toBeInTheDocument();
        // The crew count is the org's answer, on its face; the card is the request's.
        expect(within(screen.getByTestId('org-hero')).getByTestId('crew-chip')).toHaveTextContent('3 crews on duty');
        expect(screen.queryByTestId('send-form')).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'What do you need?' })).toBeNull();
        // The lede is the form's ("Pick what went wrong…"); it points at nothing here.
        expect(screen.queryByTestId('home-lede')).toBeNull();
        expect(screen.getByTestId('what-we-do')).toHaveTextContent('You can send the next request once this one closes.');
        // With no form to fill the cards only say what the org does: no invitation to choose, no step mark.
        expect(screen.getByRole('heading', { level: 2, name: 'What we do' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 2, name: 'Choose a service' })).toBeNull();

        fireEvent.click(within(panel).getByRole('button', { name: 'Open the request' }));
        expect(h.viewRequestDetails).toHaveBeenCalledWith(open);
    });

    it('the open panel carries the queued headline for a queued row, and no chip when the org runs no shifts', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 0;
        h.rows = [req({ id: 'SR-Q00001', status: ServiceRequestStatus.Submitted, queuedReason: 'duty_off', closedAt: null })];
        renderHome();
        const panel = screen.getByRole('region', { name: 'Your open request' });
        expect(panel).toHaveTextContent('Nobody is on shift yet. It will wait.');
        expect(within(panel).queryByTestId('crew-chip')).toBeNull();
        expect(within(panel).getByText('Queued')).toBeInTheDocument();
    });

    it('a reputation of 10 or under locks the form behind the sentence — "reputation", never "standing"', () => {
        h.currentUser = { ...client, reputation: 10 };
        renderHome();
        const lock = screen.getByRole('region', { name: 'Requests locked' });
        expect(lock).toHaveTextContent(`Your reputation with this org is too low to send a request. Contact ${ORG} to review it.`);
        expect(screen.queryByTestId('send-form')).toBeNull();
        expect(screen.queryByTestId('home-lede')).toBeNull();
        expect(textOutsideTheAllowedSentences()).not.toMatch(/standing/i);
        // The right column is still theirs.
        expect(screen.getByRole('region', { name: 'Your reputation here' })).toBeInTheDocument();
    });

    it('a reputation of 11 is not locked', () => {
        h.currentUser = { ...client, reputation: 11 };
        renderHome();
        expect(screen.queryByRole('region', { name: 'Requests locked' })).toBeNull();
        expect(screen.getByTestId('send-form')).toBeInTheDocument();
    });

    // The Operations sweep: the home was a third copy of the floor (a literal 10) and of its sentence. It reads the one the
    // server refuses on (lib/reputation.ts), so a floor moved there moves here.
    it("the floor is the server's: moved to 20, a reputation of 15 locks and 21 does not", () => {
        h.floor = 20;
        h.currentUser = { ...client, reputation: 15 };
        renderHome();
        expect(screen.getByRole('region', { name: 'Requests locked' })).toBeInTheDocument();
        cleanup();
        h.currentUser = { ...client, reputation: 21 };
        renderHome();
        expect(screen.queryByRole('region', { name: 'Requests locked' })).toBeNull();
    });
});

describe('YOUR PAST REQUESTS (main column) and the rail', () => {
    const history = () => [
        req({ id: 'SR-AAAAAA', serviceType: 'Ship recovery', location: 'Yela', status: ServiceRequestStatus.Success, createdAt: at(-4 * DAY), closedAt: at(-2 * DAY), rated: true, clientRating: 4, ratingDismissedAt: null }),
        req({ id: 'SR-BBBBBB', serviceType: 'Escort', location: 'Crusader lane', status: ServiceRequestStatus.Cancelled, stoodDownReason: 'No longer needed', createdAt: at(-10 * DAY), closedAt: at(-10 * DAY) }),
        req({ id: 'SR-CCCCCC', serviceType: 'Medical evac', location: 'Lorville', status: ServiceRequestStatus.Success, createdAt: at(-20 * DAY), closedAt: at(-19 * DAY), rated: true, clientRating: 5 }),
        req({ id: 'SR-DDDDDD', serviceType: 'Medical evac', location: 'Daymar', status: ServiceRequestStatus.Failed, createdAt: at(-40 * DAY), closedAt: at(-39 * DAY) }),
    ];

    it('YOUR PAST REQUESTS: the newest three own rows, the registry words, the stars, the two-segment meta, "ALL N →"', () => {
        // Somebody else's row never counts, whatever the slice holds.
        h.rows = [...history(), req({ id: 'SR-THEIRS', clientId: 8, serviceType: 'Escort', location: 'Elsewhere' })];
        renderHome();
        const card = screen.getByRole('region', { name: 'Your past requests' });
        const rows = within(card).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0]).toHaveTextContent('Ship recovery · Yela');
        // A completed row's meta is the time alone — relative, then absolute — with no second
        // segment: on-scene minutes are not a datum the row carries.
        expect(within(rows[0]).getByTestId('past-meta')).toHaveTextContent(/^Closed 2d ago · 2026-09-18$/);
        expect(within(rows[0]).getByLabelText('Rated 4 of 5')).toHaveTextContent('★★★★☆');
        expect(within(rows[0]).getByText('Completed')).toBeInTheDocument();
        expect(rows[1]).toHaveTextContent('Escort · Crusader lane');
        // A stood-down row's second segment is the reason — the one ending the row does know.
        expect(within(rows[1]).getByTestId('past-meta')).toHaveTextContent(/^Closed 10d ago · 2026-09-10 · No longer needed$/);
        expect(within(rows[1]).getByText('Stood down')).toBeInTheDocument();
        expect(within(rows[1]).queryByLabelText(/Rated/)).toBeNull();
        expect(rows[2]).toHaveTextContent('Medical evac · Lorville');
        expect(within(rows[2]).getByLabelText('Rated 5 of 5')).toHaveTextContent('★★★★★');
        expect(card).not.toHaveTextContent('Elsewhere');
        expect(card).not.toHaveTextContent('Daymar');
        // Never the raw enum.
        expect(card.textContent).not.toMatch(/Success|Cancelled|In-Progress|Submitted/);

        fireEvent.click(within(rows[1]).getByRole('button'));
        expect(h.viewRequestDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-BBBBBB' }));
        fireEvent.click(within(card).getByRole('button', { name: 'All 4 →' }));
        expect(h.setActiveView).toHaveBeenCalledWith('requests');
    });

    // The stars are one picture with one name; the meta's time is a <time> with the absolute
    // value on the line (not a title only a pointer reaches), and the member-typed reason
    // keeps its own case — the CSS uppercase stops at the time segment.
    it('the stars are role="img"; the meta carries a <time> and the absolute value, and the reason is never CSS-uppercased', () => {
        h.rows = history();
        renderHome();
        const rows = within(screen.getByRole('region', { name: 'Your past requests' })).getAllByRole('listitem');
        expect(within(rows[0]).getByRole('img', { name: 'Rated 4 of 5' })).toBeInTheDocument();
        const meta = within(rows[1]).getByTestId('past-meta');
        const time = meta.querySelector('time');
        expect(time).toHaveAttribute('datetime', at(-10 * DAY));
        expect(time).toHaveTextContent('10d ago');
        expect(meta).toHaveTextContent('2026-09-10');
        expect(meta).not.toHaveTextContent('12:00');
        expect(meta.querySelector('[title]')).toBeNull();
        const reason = within(meta).getByText('No longer needed');
        expect(reason.className).not.toMatch(/uppercase/);
        expect(reason.closest('.uppercase')).toBeNull();
        // The time segment is the one that wears the canvas's uppercase.
        expect(time?.closest('.uppercase')).not.toBeNull();
    });

    it('YOUR PAST REQUESTS is the client\'s own, in the rail after the reputation card, beside the form', () => {
        h.rows = [req({ id: 'SR-RATEME', status: ServiceRequestStatus.Success })];
        renderHome();
        const form = screen.getByTestId('send-form');
        const past = screen.getByRole('region', { name: 'Your past requests' });
        const reputation = screen.getByRole('region', { name: 'Your reputation here' });
        const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        expect(follows(form, past)).toBe(true);
        expect(follows(reputation, past)).toBe(true);
        expect(form.contains(past)).toBe(false);
        expect(past.parentElement).toBe(screen.getByTestId('client-rail'));
    });

    it('with an open request the history is still in the rail, after the live card', () => {
        h.rows = [req({ id: 'SR-OPEN01', status: ServiceRequestStatus.Accepted, closedAt: null }), ...history()];
        renderHome();
        const open = screen.getByRole('region', { name: 'Your open request' });
        const past = screen.getByRole('region', { name: 'Your past requests' });
        expect(Boolean(open.compareDocumentPosition(past) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
        expect(past.parentElement).toBe(screen.getByTestId('client-rail'));
    });

    // The client reads their own words back with their rating (the server hands them to the author alone).
    it('a rated row carries the client\'s own words with the stars, in the reading face; a row without words carries none', () => {
        h.rows = [
            req({ id: 'SR-AAAAAA', status: ServiceRequestStatus.Success, closedAt: at(-2 * DAY), rated: true, clientRating: 4, clientFeedback: 'Calm, quick, professional.' }),
            req({ id: 'SR-CCCCCC', status: ServiceRequestStatus.Success, createdAt: at(-20 * DAY), closedAt: at(-19 * DAY), rated: true, clientRating: 5 }),
        ];
        renderHome();
        const rows = within(screen.getByRole('region', { name: 'Your past requests' })).getAllByRole('listitem');
        const words = within(rows[0]).getByTestId('past-feedback');
        expect(words).toHaveTextContent('Calm, quick, professional.');
        expect(words).toHaveClass('font-serif');
        expect(within(rows[1]).queryByTestId('past-feedback')).toBeNull();
    });

    it('an open row in the three reads its open word and when it was sent', () => {
        h.rows = [req({ id: 'SR-OPEN01', status: ServiceRequestStatus.InProgress, createdAt: at(-30 * MIN), closedAt: null }), ...history()];
        renderHome();
        const rows = within(screen.getByRole('region', { name: 'Your past requests' })).getAllByRole('listitem');
        expect(rows[0]).toHaveTextContent('Sent 30m ago');
        expect(within(rows[0]).getByText('En route')).toBeInTheDocument();
    });

    it('YOUR PAST REQUESTS empty: "Nothing yet." and no ALL button', () => {
        renderHome();
        const card = screen.getByRole('region', { name: 'Your past requests' });
        expect(card).toHaveTextContent('Nothing yet.');
        expect(within(card).queryByRole('button')).toBeNull();
    });

    it('RATE YOUR LAST JOB: the newest completed, unrated, undismissed row — Leave a rating and Dismiss are its two exits', () => {
        const pending = req({ id: 'SR-RATEME', serviceType: 'Fuel and repair', location: 'Lorville', status: ServiceRequestStatus.Success, createdAt: at(-3 * DAY), closedAt: at(-2 * DAY), rated: false, ratingDismissedAt: null });
        h.rows = [pending, ...history()];
        renderHome();
        const card = screen.getByRole('region', { name: 'Rate your last job' });
        expect(card).toHaveTextContent('Fuel and repair at Lorville, closed 2d ago. Ratings decide an org\'s standing in the public directory.');
        expect(card).toHaveTextContent('Asked once. Dismiss it and it will not come back for this job.');

        const started = watchDialogCode();
        fireEvent.pointerDown(within(card).getByRole('button', { name: 'Leave a rating' }));
        expect(started).toEqual(['rate']);
        fireEvent.click(within(card).getByRole('button', { name: 'Leave a rating' }));
        expect(openRateRequestModal).toHaveBeenCalledWith(pending);

        fireEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
        expect(h.dismissRatingAsk).toHaveBeenCalledWith('SR-RATEME');
    });

    it('no rating ask once dismissed, once rated, or for a failed close', () => {
        h.rows = [
            req({ id: 'SR-DISMIS', status: ServiceRequestStatus.Success, rated: false, ratingDismissedAt: at(-DAY) }),
            req({ id: 'SR-RATED0', status: ServiceRequestStatus.Success, rated: true, clientRating: 5 }),
            req({ id: 'SR-FAILED', status: ServiceRequestStatus.Failed, rated: false, ratingDismissedAt: null }),
        ];
        renderHome();
        expect(screen.queryByRole('region', { name: 'Rate your last job' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Leave a rating' })).toBeNull();
    });

    it('a dismiss the server refuses toasts', async () => {
        h.dismissRatingAsk.mockRejectedValue(new Error('Not yours.'));
        h.rows = [req({ id: 'SR-RATEME', status: ServiceRequestStatus.Success })];
        renderHome();
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'Not yours.' });
    });

    it('YOUR REPUTATION HERE: the score, the band, the marker at the score, the summary and the explainer', () => {
        h.rows = history();
        renderHome();
        const card = screen.getByRole('region', { name: 'Your reputation here' });
        expect(within(card).getByRole('heading', { name: 'YOUR REPUTATION HERE' })).toBeInTheDocument();
        expect(within(card).getByTestId('reputation-readout')).toHaveTextContent('92 / 100 · TRUSTED');
        const meter = within(card).getByRole('meter', { name: 'Reputation' });
        expect(meter).toHaveAttribute('aria-valuenow', '92');
        expect(meter).toHaveAttribute('aria-valuetext', '92 / 100 · TRUSTED');
        expect(within(card).getByTestId('reputation-marker')).toHaveStyle({ left: '92%' });
        expect(card).toHaveTextContent('POOR');
        expect(card).toHaveTextContent('NEUTRAL');
        expect(card).toHaveTextContent('TRUSTED');
        // The explainer is the substrate's sentence, whole — with the canvas's two phrases set heavier.
        expect(card).toHaveTextContent(`4 requests, 3 completed, 1 stood down. ${REPUTATION_EXPLAINER}`);
        expect(within(card).getByText('this org only', { selector: 'strong' })).toBeInTheDocument();
    });

    it('the readout: only the number carries the band hue; the "/ 100 · BAND" beside it is quiet', () => {
        h.rows = history();
        renderHome();
        const readout = screen.getByTestId('reputation-readout');
        const [number, suffix] = Array.from(readout.querySelectorAll('span'));
        expect(number).toHaveTextContent('92');
        expect(number).toHaveClass('text-ok');
        expect(suffix).toHaveTextContent('/ 100 · TRUSTED');
        expect(suffix).toHaveClass('text-dim');
        expect(suffix).not.toHaveClass('text-ok');
    });

    it('YOUR REPUTATION HERE with no history and the default score: NEW, a dash, no marker', () => {
        h.currentUser = { ...client, reputation: 50 };
        renderHome();
        const card = screen.getByRole('region', { name: 'Your reputation here' });
        expect(within(card).getByTestId('reputation-readout')).toHaveTextContent('· / 100 · NEW');
        expect(within(card).queryByTestId('reputation-marker')).toBeNull();
        expect(card).toHaveTextContent('No requests yet.');
    });

    // The reputation-as-ban workflow lowers a client who never filed; the lock and the card
    // must tell the same story, so a score the org has moved is history.
    it('a score the org has moved reads as history even with no rows — the lock and the card agree', () => {
        h.currentUser = { ...client, reputation: 10 };
        renderHome();
        expect(screen.getByRole('region', { name: 'Requests locked' })).toBeInTheDocument();
        const card = screen.getByRole('region', { name: 'Your reputation here' });
        expect(within(card).getByTestId('reputation-readout')).toHaveTextContent('10 / 100 · POOR');
        expect(within(card).getByTestId('reputation-marker')).toHaveStyle({ left: '10%' });
    });

    // The canvas's three words are the track's legend — its two ends and its middle — laid out
    // as one spaced row, not pinned to the four bands' floors.
    it('the band words are the track\'s legend: POOR · NEUTRAL · TRUSTED in one spaced row, none positioned', () => {
        renderHome();
        const bands = within(screen.getByRole('region', { name: 'Your reputation here' })).getByTestId('reputation-bands');
        expect(Array.from(bands.children).map((c) => c.textContent)).toEqual(['POOR', 'NEUTRAL', 'TRUSTED']);
        expect(bands).toHaveClass('justify-between');
        for (const word of Array.from(bands.children)) {
            expect(word).not.toHaveAttribute('style');
            expect(word).not.toHaveClass('absolute');
        }
    });

    it('YOUR REPUTATION HERE bands a low score POOR', () => {
        h.currentUser = { ...client, reputation: 18 };
        h.rows = history();
        renderHome();
        expect(screen.getByTestId('reputation-readout')).toHaveTextContent('18 / 100 · POOR');
    });

    // The home says nothing about money at all — the cost card is My account's.
    it('never carries WHAT THIS ACCOUNT COSTS — the home says nothing about money', () => {
        renderHome();
        expect(screen.queryByRole('region', { name: 'What this account costs' })).toBeNull();
        expect(document.body.textContent).not.toMatch(/costs|money/i);
    });

    it('the rail is the rating ask, the reputation card, membership, the past requests, then Help, in one column of their own', () => {
        h.rows = [req({ id: 'SR-RATEME', status: ServiceRequestStatus.Success })];
        renderHome();
        const rail = screen.getByTestId('client-rail');
        const names = Array.from(rail.children).map((el) => el.getAttribute('aria-label'));
        expect(names).toEqual(['Rate your last job', 'Your reputation here', 'Membership', 'Your past requests', 'Help']);
    });
});

describe('announcements', () => {
    it('shows an announcement whose audience names the client\'s role, above the grid, and not an expired or member-only one', () => {
        h.announcements = [
            { id: 'a1', title: 'Fuel is free this weekend', body: '', author: 'x', type: 'Information', audience: ['Client'], publishDate: at(-DAY) },
            { id: 'a2', title: 'Members only', body: '', author: 'x', type: 'Information', audience: ['Member'], publishDate: at(-DAY) },
            { id: 'a3', title: 'Gone', body: '', author: 'x', type: 'Information', audience: ['Client'], publishDate: at(-2 * DAY), expiryDate: at(-DAY) },
        ];
        renderHome();
        // The real card (tests/orgNotice.test.tsx pins it): one row per notice, headline as its heading.
        const notices = [...document.querySelectorAll<HTMLElement>('[data-org-notice]')];
        expect(notices.map((n) => n.querySelector('h3')?.textContent)).toEqual(['Fuel is free this weekend']);
        const heading = screen.getByRole('heading', { level: 2, name: 'Choose a service' });
        expect(Boolean(notices[0].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
        // The client home speaks as the org: the row sits under From {org} and says only when it was posted, never the poster.
        expect(notices[0].querySelector('[data-signed-line]')?.textContent).toMatch(/^Posted \S/);
        expect(notices[0].textContent).not.toMatch(/Posted by/);
        expect(screen.getByRole('region', { name: 'From Lyra Org' })).toContainElement(notices[0]);
    });
});

describe('never on a client surface (canvas 4d)', () => {
    // They are the org's PUBLISHED number now, and the describe above pins that they appear only
    // with one. An ETA the org did not type is still never said.
    const FORBIDDEN = /\bplans?\b|upgrade|billing|\bseats?\b|\branks?\b|roster|\bmodule\b|\boffice\b|\bETA\b/i;

    it.each([
        ['answering, the form', () => { h.onDutyCount = 3; }],
        ['nobody on duty, the form', () => { h.onDutyCount = 0; }],
        ['duty off, the form', () => { h.dutyMode = 'off'; h.onDutyCount = 0; }],
        ['an open request and a rating ask', () => {
            h.rows = [
                req({ id: 'SR-OPEN01', status: ServiceRequestStatus.InProgress, closedAt: null }),
                req({ id: 'SR-RATEME', status: ServiceRequestStatus.Success, rated: true, clientRating: 3 }),
                req({ id: 'SR-RATEM2', status: ServiceRequestStatus.Success }),
            ];
        }],
        ['the lock', () => { h.currentUser = { ...client, reputation: 3 }; }],
    ])('%s: no plan / upgrade / billing / seat / rank / roster / module / office / ETA word, and "standing" only where the names it as the org\'s', (_label, arrange) => {
        arrange();
        renderHome();
        const text = textOutsideTheAllowedSentences();
        expect(text).not.toMatch(FORBIDDEN);
        expect(text).not.toMatch(/standing/i);
    });

    it('nobody\'s duty state by name: "on duty" appears only as the crew count', () => {
        h.rows = [req({ id: 'SR-OPEN01', status: ServiceRequestStatus.Accepted, closedAt: null })];
        renderHome();
        expect(document.body.textContent!.match(/on duty/g)).toHaveLength(1);
        expect(within(screen.getByTestId('org-hero')).getByTestId('crew-chip')).toHaveTextContent('3 crews on duty');
    });
});

describe('direction A: the org\'s front desk', () => {
    /** The server's face for an org with its page switched off (the read answers whether or not it is on: call 2). */
    const FACE = {
        ...BARE_FACE,
        motto: 'First in, last out.',
        heroImageUrl: '/banner.png',
    };
    /** The face has landed: its banner is on the hero. */
    const faceLanded = () => screen.findByTestId('org-banner');

    it('call 2: the face is the server\'s read, shown to a signed-in client with the public page switched off: the banner under the client\'s own welcome, no tagline or focus', async () => {
        h.publicPageConfig = { enabled: false, referral: false };
        h.face = { ...FACE };
        renderHome();
        await faceLanded();
        expect(faceRead).toHaveBeenCalledWith('org_face');
        const hero = screen.getByTestId('org-hero');
        expect(within(hero).getByRole('heading', { level: 1 })).toHaveTextContent('Welcome, Tala Renn');
        // The client's avatar stands where the org's plate did; the top bar carries the org's mark.
        expect(within(hero).queryByTestId('org-plate')).toBeNull();
        expect(hero).toHaveAccessibleName('Welcome');
        expect(within(hero).getByTestId('org-banner')).toHaveAttribute('src', '/banner.png');
        // The org's tagline and focus are the public page's; the signed-in home leaves them out.
        expect(within(hero).queryByTestId('org-tagline')).toBeNull();
        expect(within(hero).queryByRole('list', { name: 'What we focus on' })).toBeNull();
        expect(document.body.textContent).not.toMatch(/Search and rescue/);
    });

    it('the face the server reads (the door\'s, from Branding) is the one shown, never the page fields the boot carries', async () => {
        // The boot's page blob can be older than the read; the read is the door's face.
        h.publicPageConfig = { enabled: true, referral: false, motto: 'Old motto', tags: ['Salvage'], heroImageUrl: '/old.png' };
        h.face = { ...BARE_FACE, name: 'Lyra Wing', motto: 'Old motto', heroImageUrl: '/profile-banner.png' };
        renderHome();
        await faceLanded();
        const hero = screen.getByTestId('org-hero');
        expect(within(hero).getByRole('heading', { level: 1 })).toHaveTextContent('Welcome, Tala Renn');
        expect(within(hero).getByTestId('org-banner')).toHaveAttribute('src', '/profile-banner.png');
        expect(within(hero).queryByRole('list', { name: 'What we focus on' })).toBeNull();
        expect(document.body.textContent).not.toContain('Salvage');
        expect(document.querySelector('img[src="/old.png"]')).toBeNull();
    });

    it('a face with nothing set draws the welcome and no tagline, focus or About', async () => {
        renderHome();
        await waitFor(() => expect(faceRead).toHaveBeenCalledWith('org_face'));
        const hero = screen.getByTestId('org-hero');
        expect(within(hero).getByTestId('client-welcome')).toHaveTextContent('Welcome, Tala Renn');
        expect(within(hero).queryByTestId('org-plate')).toBeNull();
        expect(within(hero).queryByTestId('org-tagline')).toBeNull();
        expect(within(hero).queryByRole('list', { name: 'What we focus on' })).toBeNull();
        expect(screen.queryByTestId('org-about-card')).toBeNull();
    });

    it('a face read that fails draws the welcome and nothing it could have replaced: no banner, tagline, focus or About', async () => {
        h.publicPageConfig = { enabled: true, referral: false, motto: 'Boot motto', tags: ['Salvage'], heroImageUrl: '/old.png' };
        h.face = null;
        renderHome();
        await waitFor(() => expect(faceRead).toHaveBeenCalledWith('org_face'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        const hero = screen.getByTestId('org-hero');
        expect(within(hero).getByRole('heading', { level: 1 })).toHaveTextContent('Welcome, Tala Renn');
        expect(within(hero).queryByTestId('org-banner')).toBeNull();
        expect(within(hero).queryByTestId('org-tagline')).toBeNull();
        expect(within(hero).queryByRole('list', { name: 'What we focus on' })).toBeNull();
        expect(screen.queryByTestId('org-about-card')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Boot motto|Salvage/);
    });

    it('call 4: the track record is the public read\'s jobs completed and average rating, on the face', async () => {
        publish(12);
        renderHome();
        await waitFor(() => expect(screen.getByTestId('track-completed')).toHaveTextContent('40'));
        expect(screen.getByTestId('track-rating')).toHaveTextContent('4.7');
        expect(screen.getByTestId('track-record')).toHaveTextContent('40jobs completed4.7average rating');
        expect(within(screen.getByTestId('org-hero')).getByTestId('track-record')).toBeInTheDocument();
    });

    it.each([
        ['the 404 of an org with its page or stats off', () => h.fetch.mockResolvedValue(notFound())],
        ['a read that throws', () => h.fetch.mockRejectedValue(new Error('offline'))],
        ['the zeros the server answers when its own read failed', () => h.fetch.mockResolvedValue(statsResponse({ totalCompleted: 0, avgRatingTimes10: 0, medianPickupMinutes: null }))],
        ['junk', () => h.fetch.mockResolvedValue(statsResponse({ totalCompleted: '40', avgRatingTimes10: null }))],
    ])('call 4: %s draws no track record at all: never a 0, never a confident empty', async (_label, arrange) => {
        arrange();
        renderHome();
        await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(screen.queryByTestId('track-record')).toBeNull();
        expect(screen.queryByText(/jobs completed|average rating/)).toBeNull();
    });

    it('call 5: the app\'s words on the home are not in the reading face (the tagline is the foot\'s, below)', async () => {
        h.face = { ...FACE };
        renderHome();
        await faceLanded();
        expect(screen.getByRole('heading', { level: 2, name: 'Choose a service' })).not.toHaveClass('font-serif');
        expect(screen.getByTestId('home-lede')).not.toHaveClass('font-serif');
        expect(screen.getByTestId('org-answering').querySelector('.font-serif')).toBeNull();
    });

    it('the About is the public page\'s alone: the home draws none, whatever the read or the boot carries', async () => {
        h.publicPageConfig = { enabled: true, referral: false, blurb: '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"RAW DOCUMENT"}]}]}' };
        h.face = { ...FACE, blurb: 'Plain words', blurbHtml: '<h2>Who we are</h2>' } as typeof FACE;
        renderHome();
        await faceLanded();
        expect(screen.queryByTestId('org-about-card')).toBeNull();
        expect(screen.queryByRole('region', { name: /^About / })).toBeNull();
        expect(document.body.textContent).not.toMatch(/RAW DOCUMENT|Plain words|Who we are/);
    });



    describe('call 6: on a phone, while a request is open, the live card is above the org\'s face', () => {
        const realMatchMedia = window.matchMedia;
        const phone = (matches: boolean) => {
            window.matchMedia = ((query: string) => ({
                matches, media: query, onchange: null,
                addEventListener: () => undefined, removeEventListener: () => undefined,
                addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
            })) as unknown as typeof window.matchMedia;
        };
        afterEach(() => { window.matchMedia = realMatchMedia; });
        const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

        it('a phone with an open request: the card first, then the face', () => {
            phone(true);
            h.rows = [req({ id: 'SR-OPEN01', status: ServiceRequestStatus.InProgress, closedAt: null })];
            renderHome();
            expect(before(screen.getByRole('region', { name: 'Your open request' }), screen.getByTestId('org-hero'))).toBe(true);
        });

        it('a desk with an open request: the face first, the card on its bottom edge', () => {
            phone(false);
            h.rows = [req({ id: 'SR-OPEN01', status: ServiceRequestStatus.InProgress, closedAt: null })];
            renderHome();
            expect(before(screen.getByTestId('org-hero'), screen.getByRole('region', { name: 'Your open request' }))).toBe(true);
        });

        it('a phone with nothing open: the face leads, and there is no card', () => {
            phone(true);
            renderHome();
            expect(screen.queryByRole('region', { name: 'Your open request' })).toBeNull();
            expect(screen.getByTestId('client-home').firstElementChild).toBe(screen.getByTestId('org-hero'));
        });
    });

    it('the live card names who is coming and carries the crew\'s newest words to the client, in the reading face', () => {
        const kael = { id: 22, name: 'Kael Drexler', avatarUrl: '/kael.png' };
        h.rows = [req({
            id: 'SR-OPEN01', status: ServiceRequestStatus.InProgress, closedAt: null, acceptedAt: at(-20 * MIN),
            leadResponderId: 22, leadResponder: kael as never, assignedMembers: [kael as never],
            statusHistory: [
                { status: ServiceRequestStatus.Accepted, updatedAt: at(-20 * MIN), updatedBy: kael as never, note: null, clientVisible: true },
                { status: ServiceRequestStatus.InProgress, updatedAt: at(-15 * MIN), updatedBy: kael as never, note: null, clientVisible: true },
                { status: ServiceRequestStatus.InProgress, updatedAt: at(-4 * MIN), updatedBy: kael as never, note: 'Pop a flare when you hear engines.', clientVisible: true },
            ] as never,
        })];
        renderHome();
        const card = screen.getByRole('region', { name: 'Your open request' });
        expect(within(card).getByTestId('crew-line')).toHaveTextContent('Kael Drexler');
        expect(within(card).getByTestId('crew-line')).toHaveTextContent('On the way since 11:45');
        const words = within(card).getByTestId('last-words');
        expect(words.querySelector('blockquote')).toHaveTextContent('Pop a flare when you hear engines.');
        expect(words.querySelector('blockquote')).toHaveClass('font-serif');
        expect(words).toHaveTextContent('Kael Drexler said to you · 4m ago');
        expect(card.querySelector('.animate-pulse-live')).not.toBeNull();
    });

    it('the rail ends with Help: the two answers about raising a request, opening in place', () => {
        renderHome();
        const help = screen.getByRole('region', { name: 'Help' });
        expect(within(help).getAllByTestId('client-help-answer').map((el) => el.querySelector('summary')?.textContent)).toEqual([
            'Raise a request for help', "Why I can't raise another request",
        ]);
    });

    it('the home draws no foot of its own: the client shell draws the bar under every page', () => {
        renderHome();
        expect(screen.queryByTestId('client-footer')).toBeNull();
    });

    it('the shell\'s foot names the org, says its tagline in the reading face and opens its Terms of Service', async () => {
        h.face = { ...FACE };
        const onTerms = vi.fn();
        render(<ClientFooter page="dashboard" onTerms={onTerms} />);
        const foot = screen.getByTestId('client-footer');
        await waitFor(() => expect(foot).toHaveTextContent('First in, last out.'));
        expect(foot).toHaveTextContent(ORG);
        expect(foot.querySelector('.font-serif')).toHaveTextContent('First in, last out.');
        expect(foot).toHaveTextContent('Powered by MyRSI');
        fireEvent.click(within(foot).getByRole('button', { name: 'Terms of Service' }));
        expect(onTerms).toHaveBeenCalledTimes(1);
    });
});
