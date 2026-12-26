import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { HydratedServiceRequest, RequestHistoryEntry, User } from '../types';

// =============================================================================
// The client thread
// =============================================================================
// Rendered against mocked contexts with a PROJECTED row — the shape projectRequestForViewer
// leaves a client: visible history only, identities as { id, name, avatarUrl }. What is pinned:
//   - the org's strip, then the record bar with the way back and the ref, then the regions in
//     order — the headline block, the conversation, the explainer down the main column; WHAT YOU
//     ASKED FOR, the stand-down and Help in the rail;
//   - the headline block: the headline (`clientHeadline` per status), the crew line and the
//     four stops with when each was reached, in the hue of where it stands — no status chip;
//   - the four stops light from the row (a stand-down before a crew moved never lights COMING);
//   - the entries are the client's words, OLDEST first, from the projected history; the system
//     notes read as no note; words said sit in a quote block (a bubble), movements are lines;
//   - the composer exists only while the request is active (and for the owner holding
//     request:create), sends the trimmed text through addClientNote, and toasts a failure;
//   - the stand-down card exists only through Accepted (and for request:cancel), confirms
//     first, then cancels; a refusal toasts;
//   - the rating ask has exactly two exits, and neither once rated or dismissed;
//   - never a ship, never an ETA, never a plan / seat / rank / roster / duty-state word.

const NOW = Date.parse('2026-09-20T12:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const ORG = "Jim's Rescue";
const CLIENT_PERMS = ['request:create', 'request:cancel', 'request:rate'];

/** The wire identity on a client's row: three fields, nothing about the member. */
const who = (id: number, name: string, avatarUrl = ''): User => ({ id, name, avatarUrl } as User);
const tala = who(7, 'Tala Renn', '/tala.png');
const mira = who(21, 'Mira Sovik');
const kael = who(22, 'Kael Drexler', '/kael.png');

const entry = (status: ServiceRequestStatus, updatedAt: string, updatedBy?: User, note?: string | null): RequestHistoryEntry =>
    ({ status, updatedAt, updatedBy, note, clientVisible: true });

/** The canvas's thread: received → looked → accepted → on the way with a note → a word back. */
const canvasHistory = (): RequestHistoryEntry[] => [
    entry(ServiceRequestStatus.Submitted, at(-41 * MIN), tala, 'Request created'),
    entry(ServiceRequestStatus.Triaged, at(-30 * MIN), mira),
    entry(ServiceRequestStatus.Accepted, at(-19 * MIN), mira, 'Request accepted'),
    entry(ServiceRequestStatus.InProgress, at(-8 * MIN), kael, 'Taking the Cutlass Red, coming in from the north rim.'),
    entry(ServiceRequestStatus.InProgress, at(-2 * MIN), tala, 'I can see your lights.'),
];

function req(over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest {
    const history = over.statusHistory ?? [entry(ServiceRequestStatus.Submitted, at(-41 * MIN), tala, 'Request created')];
    return {
        id: 'SR-9F4D2E',
        clientId: 7,
        client: tala,
        serviceType: 'Medical evac',
        location: 'Daymar',
        description: 'Suit oxygen is critical,  maybe fifteen minutes.\n  Beacon is lit.',
        status: ServiceRequestStatus.Submitted,
        urgency: UrgencyLevel.Medium,
        threatLevel: ThreatLevel.None,
        createdAt: at(-41 * MIN),
        updatedAt: at(-2 * MIN),
        rated: false,
        assignedMembers: [],
        assignedMemberIds: [],
        door: 'client_home',
        queuedReason: null,
        statusHistory: history,
        ...over,
    } as HydratedServiceRequest;
}

/** En route with a named crew — the canvas's row. */
const enRoute = (over: Partial<HydratedServiceRequest> = {}) => req({
    status: ServiceRequestStatus.InProgress,
    triagedAt: at(-30 * MIN),
    acceptedAt: at(-19 * MIN),
    leadResponderId: kael.id,
    leadResponder: kael,
    assignedMembers: [kael, mira, who(23, 'Ren Ashby')],
    assignedMemberIds: [22, 21, 23],
    statusHistory: canvasHistory(),
    ...over,
});

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    currentUser: { id: 7, name: 'Tala Renn', avatarUrl: '/tala.png', reputation: 92, role: 'Client' } as Record<string, unknown>,
    rows: [] as unknown[],
    orgName: '' as string,
    /** The org's face as the server reads it (`subset=org_face`); null: the read fails. */
    face: null as Record<string, unknown> | null,
    iconUrl: '' as string,
    cancelRequest: vi.fn(),
    addClientNote: vi.fn(),
    settleRequest: vi.fn(),
    dismissRatingAsk: vi.fn(),
    confirm: vi.fn(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { ...h.currentUser, permissions: h.permissions },
        hasPermission: (p: string) => h.permissions.includes(p),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        hydratedServiceRequests: h.rows,
        cancelRequest: h.cancelRequest,
        addClientNote: h.addClientNote,
        settleRequest: h.settleRequest,
        dismissRatingAsk: h.dismissRatingAsk,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: h.orgName, iconUrl: h.iconUrl } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.addToast }) }));

const ClientThreadView = (await import('../components/views/client/ClientThreadView')).default;
// The org's face on the band is the server's read (`subset=org_face`), through the app's own client.
const apiService = (await import('../services/apiService')).default;
const faceRead = vi.spyOn(apiService, 'getStateSubset');

const onBack = vi.fn();
const openRateRequestModal = vi.fn();
const renderThread = (request: HydratedServiceRequest) =>
    render(<ClientThreadView request={request} onBack={onBack} openRateRequestModal={openRateRequestModal} />);

const stops = () => within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem');
const entries = () => screen.getAllByTestId('thread-entry');
const standDownButton = () => screen.queryByRole('button', { name: /I no longer need this/i });
const composer = () => screen.queryByLabelText('Tell the crew something…');
const region = (name: string) => screen.getByRole('region', { name });
/** True when `a` comes before `b` in the document — the canvas's order, pinned without pinning markup. */
const precedes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** The words the app's own copy never carries on a client surface; "standing" is checked separately. */
const FORBIDDEN = /\bplan\b|\bplans\b|\bseat|upgrade|billing|\brank\b|roster|\bmodule\b|\boffice\b|on duty|typically|median|\beta\b/i;
/**
 * The surface's own words: the body text minus what PEOPLE wrote — a note said to the client
 * (a crew may name their own ship and their own time) and the client's verbatim description.
 */
const surfaceCopy = (): string => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('blockquote, [data-testid="verbatim"]').forEach((el) => el.remove());
    return clone.textContent ?? '';
};
/** The one sentence that names standing as the ORG's — the only place the word may appear. */
const STANDING_SENTENCE = 'Ratings decide an org’s standing in the public directory.';

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    h.permissions = [...CLIENT_PERMS];
    h.currentUser = { id: 7, name: 'Tala Renn', avatarUrl: '/tala.png', reputation: 92, role: 'Client' };
    h.rows = [];
    h.orgName = ORG;
    h.face = null;
    h.iconUrl = '';
    faceRead.mockImplementation(async (subset: string) => {
        if (subset !== 'org_face' || h.face === null) throw new Error(`Failed to fetch state subset: ${subset}`);
        return { face: h.face };
    });
    h.confirm.mockResolvedValue(true);
    h.cancelRequest.mockResolvedValue(undefined);
    h.addClientNote.mockResolvedValue(undefined);
    h.settleRequest.mockResolvedValue(undefined);
    h.dismissRatingAsk.mockResolvedValue(undefined);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the top line and the headline block', () => {
    it('opens with the record page\'s bar: My requests, the way back, then the request as the page\'s one h1; the ref on its right; no status chip', () => {
        renderThread(enRoute());
        expect(screen.getByTestId('thread-ref')).toHaveTextContent('REF-9F4D2E');
        const bar = document.querySelector('header[data-page-bar]') as HTMLElement;
        expect(bar).not.toBeNull();
        expect(bar.contains(screen.getByTestId('thread-ref'))).toBe(true);
        const h1s = screen.getAllByRole('heading', { level: 1 });
        expect(h1s).toHaveLength(1);
        expect(bar.contains(h1s[0])).toBe(true);
        expect(document.querySelector('[data-status]')).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'My requests' }));
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('lays the canvas out in its order: the headline block, THIS REQUEST, the explainer; then WHAT YOU ASKED FOR and the stand-down', () => {
        renderThread(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        const stands = region('Where it stands');
        const thread = region(`Between you and ${ORG}`);
        const notHere = region('What is not here');
        const asked = region('What you asked for');
        const standDown = region('If this is no longer needed');
        expect(precedes(stands, thread)).toBe(true);
        expect(precedes(thread, notHere)).toBe(true);
        expect(precedes(notHere, asked)).toBe(true);
        expect(precedes(asked, standDown)).toBe(true);
        // The block holds the headline, the crew line and the strip together — one row, not three sections.
        expect(within(stands).getByRole('heading', { level: 2 })).toBeInTheDocument();
        expect(within(stands).getByRole('list', { name: 'Progress' })).toBeInTheDocument();
        expect(within(region('Where it stands')).queryByTestId('crew-line')).toBeNull();
    });

    it.each([
        ['coming', () => enRoute(), 'info'],
        ['waiting', () => req(), 'info'],
        ['done', () => enRoute({ status: ServiceRequestStatus.Success, closedAt: at(-MIN) }), 'ok'],
        ['not completed', () => enRoute({ status: ServiceRequestStatus.Failed, closedAt: at(-MIN) }), 'warn'],
        ['stood down', () => req({ status: ServiceRequestStatus.Cancelled, closedAt: at(-MIN) }), 'mute'],
    ])('wears the hue of where it stands, and pulses only while a crew is coming — %s', (_label, make, tone) => {
        renderThread(make());
        const stands = region('Where it stands');
        expect(stands).toHaveAttribute('data-tone', tone);
        // PULSE is live-right-now: the dot breathes at COMING and holds still everywhere else.
        expect(stands.querySelector('.animate-pulse-live') !== null).toBe(_label === 'coming');
    });

    it.each([
        [ServiceRequestStatus.Submitted, null, 'Sent. Waiting for the org to look at it.'],
        [ServiceRequestStatus.Submitted, 'no_units', 'Nobody is on shift yet. It will wait.'],
        [ServiceRequestStatus.Triaged, null, 'Somebody has seen it.'],
        [ServiceRequestStatus.Accepted, null, 'A crew has taken it.'],
        [ServiceRequestStatus.InProgress, null, 'Somebody is on the way.'],
        [ServiceRequestStatus.Success, null, 'Done.'],
        [ServiceRequestStatus.Failed, null, 'The crew could not complete it.'],
        [ServiceRequestStatus.Cancelled, null, 'Stood down.'],
    ] as const)('says whether anyone is coming: %s (%s) ⇒ "%s"', (status, queuedReason, line) => {
        renderThread(req({ status, queuedReason }));
        expect(screen.getByTestId('headline')).toHaveTextContent(line);
    });

    it('names the lead and counts the crew — never their ship, never a time', () => {
        renderThread(enRoute());
        const crew = screen.getByTestId('crew-line');
        expect(crew).toHaveTextContent('Kael Drexler · 3 crew');
        expect(crew).not.toHaveTextContent(/cutlass|min|about/i);
    });

    it('a lead alone is just the name; a crew with no lead named is a count; nobody yet is nothing', () => {
        const { unmount } = renderThread(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN), leadResponderId: kael.id, leadResponder: kael, assignedMembers: [kael], assignedMemberIds: [22] }));
        expect(screen.getByTestId('crew-line')).toHaveTextContent(/^Kael Drexler$/);
        unmount();
        const r2 = renderThread(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN), assignedMembers: [kael, mira], assignedMemberIds: [22, 21] }));
        expect(screen.getByTestId('crew-line')).toHaveTextContent(/^2 crew$/);
        r2.unmount();
        renderThread(req());
        expect(screen.queryByTestId('crew-line')).toBeNull();
    });

    it('reads the live row from the slice, so a movement after opening flows in', () => {
        h.rows = [enRoute()];
        const { rerender } = renderThread(req());
        expect(screen.getByTestId('headline')).toHaveTextContent('Somebody is on the way.');
        h.rows = [enRoute({ status: ServiceRequestStatus.Success, closedAt: at(-MIN) })];
        rerender(<ClientThreadView request={req()} onBack={onBack} openRateRequestModal={openRateRequestModal} />);
        expect(screen.getByTestId('headline')).toHaveTextContent('Done.');
    });
});

describe('the four stops light from the row', () => {
    it('SENT · SEEN · COMING lit and COMING current while a crew is on the way', () => {
        renderThread(enRoute());
        const li = stops();
        expect(li.map((el) => el.textContent?.replace(/\d{2}:\d{2}|Not yet/, ''))).toEqual(['SENT', 'SEEN', 'COMING', 'DONE']);
        expect(li.map((el) => el.hasAttribute('data-lit'))).toEqual([true, true, true, false]);
        expect(li[2]).toHaveAttribute('aria-current', 'step');
        expect(li.filter((el) => el.hasAttribute('aria-current'))).toHaveLength(1);
    });

    it('Accepted is COMING too — one promise', () => {
        renderThread(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        expect(stops()[2]).toHaveAttribute('aria-current', 'step');
        expect(stops().map((el) => el.hasAttribute('data-lit'))).toEqual([true, true, true, false]);
    });

    it('stood down before anyone moved lights SENT and DONE only — COMING never lies', () => {
        renderThread(req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'Outside our range tonight.', closedAt: at(-MIN) }));
        expect(stops().map((el) => el.hasAttribute('data-lit'))).toEqual([true, false, false, true]);
        expect(stops()[3]).toHaveAttribute('aria-current', 'step');
    });

    it('a completion lights all four with DONE current', () => {
        renderThread(enRoute({ status: ServiceRequestStatus.Success, closedAt: at(-MIN) }));
        expect(stops().map((el) => el.hasAttribute('data-lit'))).toEqual([true, true, true, true]);
        expect(stops()[3]).toHaveAttribute('aria-current', 'step');
    });

    it('is the strip: a bar over each word, and beside the word when the row reached it, from its own stamps', () => {
        renderThread(enRoute());
        for (const li of stops()) {
            expect(li.children[0]).toHaveAttribute('aria-hidden');
            expect(li.children[0].textContent).toBe('');
        }
        // NOW is 12:00 UTC: sent 41m ago, triaged 30m ago, accepted 19m ago; DONE is still ahead of an open request.
        expect(screen.getAllByTestId('stop-time').map((el) => el.textContent)).toEqual(['11:19', '11:30', '11:41', 'Not yet']);
        expect(stops()[0].querySelector('time')).toHaveAttribute('dateTime', at(-41 * MIN));
    });

    it('a stop a closed request never reached has no time and no "Not yet": never a guess', () => {
        renderThread(req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'Outside our range tonight.', closedAt: at(-MIN) }));
        expect(screen.getAllByTestId('stop-time').map((el) => el.textContent)).toEqual(['11:19', '', '', '11:59']);
    });

    it('says since when the crew is moving, from the row, beside who is coming', () => {
        renderThread(enRoute());
        const crew = screen.getByTestId('crew-line');
        // The first In-Progress row is 8m before NOW.
        expect(crew).toHaveTextContent('On the way since 11:52');
        expect(crew.querySelector('img')).toHaveAttribute('src', '/kael.png');
    });
});

describe('BETWEEN YOU AND THE ORG — the conversation, in the client\'s words', () => {
    it('renders the projected history oldest first, counted, with the system notes silent', () => {
        renderThread(enRoute());
        expect(screen.getByTestId('update-count')).toHaveTextContent('5 updates');
        const lines = entries().map((el) => el.textContent ?? '');
        expect(lines[0]).toContain("Jim's Rescue received it");
        expect(lines[1]).toContain('Mira Sovik looked at it');
        expect(lines[2]).toContain('Mira Sovik accepted your request');
        expect(lines[3]).toContain('Kael Drexler is on the way');
        expect(lines[3]).toContain('Taking the Cutlass Red, coming in from the north rim.');
        expect(lines[4]).toContain('You');
        expect(lines[4]).toContain('I can see your lights.');
        // The writer's fixed notes are movements, not words said.
        expect(screen.queryByText('Request created')).toBeNull();
        expect(screen.queryByText('Request accepted')).toBeNull();
        // A movement says its clock time; words said carry how long ago, from the row.
        expect(lines[0]).toContain('11:19');
        expect(lines[4]).toContain('2m ago');
    });

    it('a movement is a quiet line; words said are a bubble in a quote block, the crew\'s in the reading face and the client\'s own not', () => {
        renderThread(enRoute());
        const quotes = Array.from(document.querySelectorAll('[data-testid="conversation"] blockquote'));
        expect(quotes.map((q) => q.textContent)).toEqual(['Taking the Cutlass Red, coming in from the north rim.', 'I can see your lights.']);
        expect(within(entries()[2]).queryByRole('blockquote')).toBeNull();
        expect(entries()[2]).toHaveAttribute('data-kind', 'movement');
        expect(entries()[4]).toHaveAttribute('data-kind', 'words');
        // The org's words in Newsreader, the app's (and the client's own) in sans.
        expect(quotes[0]).toHaveClass('font-serif');
        expect(quotes[1]).not.toHaveClass('font-serif');
    });

    it('a bubble shows the speaker\'s face (the picture, else initials); a movement line shows none', () => {
        renderThread(enRoute());
        const [org, miraLooked, , kaelLine, you] = entries();
        expect(you.querySelector('img')).toHaveAttribute('src', '/tala.png');
        expect(kaelLine.querySelector('img')).toHaveAttribute('src', '/kael.png');
        expect(miraLooked.querySelector('img')).toBeNull();
        expect(org.querySelector('img')).toBeNull();
        expect(org).toHaveTextContent(/^Jim's Rescue received it/);
    });

    it("a movement sits between two hairlines with its hue as a dot; the org receiving the request wears the org's mark", () => {
        const first = renderThread(enRoute());
        const dotOf = (el: HTMLElement) => within(el).getByTestId('thread-movement').querySelector('[data-tone]');
        const [received, looked, accepted, onTheWay] = entries();
        expect(dotOf(received)).toHaveAttribute('data-tone', 'org');
        expect(dotOf(looked)).toHaveAttribute('data-tone', 'info');
        expect(dotOf(accepted)).toHaveAttribute('data-tone', 'ok');
        expect(dotOf(onTheWay)).toHaveAttribute('data-tone', 'info');
        // The words carry the movement; the dot and the hairlines are drawings.
        expect(dotOf(looked)).toHaveAttribute('aria-hidden', 'true');
        expect(within(looked).getByTestId('thread-movement').querySelectorAll('[aria-hidden="true"].h-px')).toHaveLength(2);
        first.unmount();
        // An org with an icon: its mark on the receipt, and on no other movement.
        h.iconUrl = '/icon.png';
        renderThread(enRoute());
        expect(within(entries()[0]).getByTestId('thread-movement').querySelector('img')).toHaveAttribute('src', '/icon.png');
        expect(within(entries()[1]).getByTestId('thread-movement').querySelector('img')).toBeNull();
    });

    it('words said to the client name who said them; a second entry from the org is named', () => {
        renderThread(req({ statusHistory: [
            entry(ServiceRequestStatus.Submitted, at(-10 * MIN), tala, 'Request created'),
            entry(ServiceRequestStatus.Submitted, at(-5 * MIN), mira, 'We have eyes on you.'),
        ] }));
        expect(screen.getByTestId('update-count')).toHaveTextContent('2 updates');
        expect(entries()[1]).toHaveAttribute('data-kind', 'words');
        // No picture on the row: the initials stand for the face.
        expect(entries()[1]).toHaveTextContent(/^MSMira Sovik/);
        expect(entries()[1]).toHaveTextContent('We have eyes on you.');
    });

    it('says nothing has moved when the history is empty — never a placeholder count', () => {
        renderThread(req({ statusHistory: [] }));
        expect(screen.getByTestId('update-count')).toHaveTextContent('0 updates');
        expect(screen.getByText('Nothing has moved yet.')).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'Updates' })).toBeNull();
    });

    // The canvas's paragraph about the org's own log was a designer's note; one sentence stays.
    it('carries the one-sentence explainer — what the client sees, and nothing about what they do not', () => {
        renderThread(enRoute());
        const card = screen.getByRole('region', { name: 'What is not here' });
        expect(card).toHaveTextContent('You see what moves your job along and anything said to you.');
        expect(card).not.toHaveTextContent(/keeps its own log|not blurred|internal chatter/);
        // The lock glyph sits beside the words, as on the canvas.
        expect(card.querySelector('.fa-lock')).not.toBeNull();
    });

    it('is headed with the org\'s name and the count beside it, over the entries', () => {
        renderThread(enRoute());
        const card = region(`Between you and ${ORG}`);
        const title = within(card).getByRole('heading', { level: 2 });
        expect(title).toHaveTextContent(`Between you and ${ORG}`);
        const count = screen.getByTestId('update-count');
        expect(precedes(title, count)).toBe(true);
        expect(precedes(count, entries()[0])).toBe(true);
    });

    it('the newest sits last: the client\'s own words, their face, then the time and how long ago', () => {
        renderThread(enRoute());
        const last = entries()[entries().length - 1];
        expect(last.querySelector('img')).toHaveAttribute('src', '/tala.png');
        expect(last).toHaveTextContent(/You11:58 · 2m agoI can see your lights\./);
    });
});

describe('the composer — only while active, the owner\'s own words', () => {
    it.each([
        ServiceRequestStatus.Submitted, ServiceRequestStatus.Triaged, ServiceRequestStatus.Accepted, ServiceRequestStatus.InProgress,
    ])('exists while the request is %s', (status) => {
        renderThread(req({ status }));
        expect(composer()).toBeInTheDocument();
    });

    it.each([
        ServiceRequestStatus.Success, ServiceRequestStatus.Failed, ServiceRequestStatus.Cancelled, ServiceRequestStatus.Refused, ServiceRequestStatus.Aborted,
    ])('is gone once the request is %s — a closed thread takes no more', (status) => {
        renderThread(req({ status, closedAt: at(-MIN) }));
        expect(composer()).toBeNull();
        expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    });

    it('is the card\'s footer row: the client\'s own face, one line whose label is read not seen, and SEND', () => {
        renderThread(enRoute());
        const card = region(`Between you and ${ORG}`);
        const form = within(card).getByRole('form', { name: 'Tell the crew something' });
        // After the entries, inside the same card — the canvas's footer, not a box among the updates.
        expect(precedes(entries()[entries().length - 1], form)).toBe(true);
        expect(form.querySelector('img')).toHaveAttribute('src', '/tala.png');
        const box = composer() as HTMLTextAreaElement;
        expect(box).toHaveAttribute('rows', '1');
        expect(box).toHaveAttribute('placeholder', 'Tell the crew something…');
        expect(within(form).getByRole('button', { name: 'Send' })).toBeInTheDocument();
    });

    it('shows the client\'s initials in the row when they have no picture', () => {
        h.currentUser = { ...h.currentUser, avatarUrl: '' };
        renderThread(enRoute());
        const form = screen.getByRole('form', { name: 'Tell the crew something' });
        expect(form.querySelector('img')).toBeNull();
        expect(form).toHaveTextContent(/^TR/);
    });

    it('sends the trimmed text through addClientNote and clears', async () => {
        renderThread(enRoute());
        const box = composer() as HTMLTextAreaElement;
        expect(box).toHaveAttribute('maxlength', '1000');
        const send = screen.getByRole('button', { name: 'Send' });
        expect(send).toBeDisabled();
        fireEvent.change(box, { target: { value: '   ' } });
        expect(send).toBeDisabled();
        fireEvent.change(box, { target: { value: '  On my way to the beacon.  ' } });
        expect(send).toBeEnabled();
        fireEvent.click(send);
        await vi.waitFor(() => expect(h.addClientNote).toHaveBeenCalledWith('SR-9F4D2E', 'On my way to the beacon.'));
        await vi.waitFor(() => expect(box.value).toBe(''));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // A control that becomes disabled drops focus to the document, so the box is read-only
    // (never disabled) while the send is out, says so (aria-busy), and the caret comes back to
    // it when the send lands — whichever way it was sent.
    it('keeps the box enabled but read-only while sending, and returns focus to it after', async () => {
        let settle: () => void = () => {};
        h.addClientNote.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve; }));
        renderThread(enRoute());
        const box = composer() as HTMLTextAreaElement;
        fireEvent.change(box, { target: { value: 'Still here.' } });
        const send = screen.getByRole('button', { name: 'Send' });
        send.focus();
        fireEvent.click(send);
        await vi.waitFor(() => expect(box).toHaveAttribute('readonly'));
        expect(box).not.toBeDisabled();
        expect(box).toHaveAttribute('aria-busy', 'true');
        expect(send).toHaveAttribute('aria-busy', 'true');
        settle();
        await vi.waitFor(() => expect(box).not.toHaveAttribute('aria-busy'));
        expect(box.value).toBe('');
        expect(box).not.toHaveAttribute('readonly');
        expect(document.activeElement).toBe(box);
    });

    // The client's words show on their thread at once, marked Sending, while the write is out; the next read of the slice
    // replaces them with the server's row.
    it('shows the words on the thread at once as Sending, until the next read of the slice', async () => {
        h.addClientNote.mockImplementation(() => new Promise<void>(() => undefined));
        renderThread(enRoute());
        const box = composer() as HTMLTextAreaElement;
        fireEvent.change(box, { target: { value: 'Still here.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        const updates = screen.getByRole('list', { name: 'Updates' });
        const all = within(updates).getAllByTestId('thread-entry');
        const last = all[all.length - 1];
        expect(last).toHaveTextContent('You');
        expect(last).toHaveTextContent('Still here.');
        expect(within(last).getByTestId('thread-sending')).toHaveTextContent('Sending');
        expect(box.value).toBe('');
    });

    // The verify fixes: another act's list, begun before these words were written, is a new slice. It never takes them off.
    // (The second verify) A read that already shows them, their own signal's, takes the Sending line off: they never stand twice.
    it('the words stay on the thread through a list that lands before their own read, and a read that shows them takes the line off', async () => {
        let read: () => void = () => undefined;
        h.settleRequest.mockImplementation(() => new Promise<void>((resolve) => { read = resolve; }));
        const row = enRoute();
        h.rows = [row];
        const view = renderThread(row);
        const again = (rows: unknown[]) => { h.rows = rows; view.rerender(<ClientThreadView request={row} onBack={onBack} openRateRequestModal={openRateRequestModal} />); };
        fireEvent.change(composer() as HTMLTextAreaElement, { target: { value: 'Still here.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await vi.waitFor(() => expect(h.settleRequest).toHaveBeenCalledWith('SR-9F4D2E'));
        again([{ ...row }]);
        expect(screen.getByTestId('thread-sending')).toBeInTheDocument();
        const said = { status: row.status, updatedAt: at(0), updatedBy: { id: 7, name: 'Tala Renn', avatarUrl: '/tala.png' }, note: 'Still here.', clientVisible: true };
        const served = { ...row, statusHistory: [...(row.statusHistory ?? []), said] };
        again([served]);
        expect(screen.queryByTestId('thread-sending')).toBeNull();
        expect(screen.getAllByText('Still here.')).toHaveLength(1);
        await act(async () => { read(); });
        expect(screen.queryByTestId('thread-sending')).toBeNull();
        expect(screen.getAllByText('Still here.')).toHaveLength(1);
    });

    it('the same words sent twice are two entries; another person\'s same words are not theirs', async () => {
        h.settleRequest.mockImplementation(() => new Promise<void>(() => undefined));
        const row = enRoute();
        const said = (id: number, n: number) => ({ status: row.status, updatedAt: at(n), updatedBy: { id, name: id === 7 ? 'Tala Renn' : 'Lead Four', avatarUrl: '/a.png' }, note: 'Still here.', clientVisible: true });
        const with_ = (...notes: unknown[]) => ({ ...row, statusHistory: [...(row.statusHistory ?? []), ...notes] });
        h.rows = [row];
        const view = renderThread(row);
        const again = (rows: unknown[]) => { h.rows = rows; view.rerender(<ClientThreadView request={row} onBack={onBack} openRateRequestModal={openRateRequestModal} />); };
        const send = async () => {
            fireEvent.change(composer() as HTMLTextAreaElement, { target: { value: 'Still here.' } });
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            await vi.waitFor(() => expect(composer()).not.toHaveAttribute('aria-busy'));
        };
        await send();
        again([with_(said(4, 0))]);
        expect(screen.getByTestId('thread-sending')).toBeInTheDocument();
        await send();
        // The first lands: the second is still on its way. Then the second.
        again([with_(said(4, 0), said(7, 1))]);
        expect(screen.getByTestId('thread-sending')).toBeInTheDocument();
        expect(screen.getAllByText('Still here.')).toHaveLength(3);
        again([with_(said(4, 0), said(7, 1), said(7, 2))]);
        expect(screen.queryByTestId('thread-sending')).toBeNull();
        expect(screen.getAllByText('Still here.')).toHaveLength(3);
    });

    it('submits on the form (Enter in the box submits nothing on its own; the button is the send)', async () => {
        renderThread(enRoute());
        const box = composer() as HTMLTextAreaElement;
        fireEvent.change(box, { target: { value: 'Still here.' } });
        fireEvent.submit(box.closest('form') as HTMLFormElement);
        await vi.waitFor(() => expect(h.addClientNote).toHaveBeenCalledWith('SR-9F4D2E', 'Still here.'));
    });

    it("a refused send leaves the thread, keeps the words, and says the server's words under the box, never a toast", async () => {
        h.addClientNote.mockRejectedValue(new Error('That request is closed.'));
        renderThread(enRoute());
        const box = composer() as HTMLTextAreaElement;
        fireEvent.change(box, { target: { value: 'Hello?' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await vi.waitFor(() => expect(screen.getByTestId('note-refusal')).toHaveTextContent('That request is closed.'));
        expect(screen.queryByTestId('thread-sending')).toBeNull();
        expect(box.value).toBe('Hello?');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // The review fixes: the box cleared at the press, so a refusal landing after the client left the thread has nowhere on
    // screen to go back to; a toast says it, with the server's words.
    it('a refusal that lands after the client has left the thread is said by a toast', async () => {
        let refuse: (e: unknown) => void = () => undefined;
        h.addClientNote.mockImplementation(() => new Promise<void>((_resolve, reject) => { refuse = reject; }));
        const view = renderThread(enRoute());
        fireEvent.change(composer() as HTMLTextAreaElement, { target: { value: 'Hello?' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await vi.waitFor(() => expect(h.addClientNote).toHaveBeenCalledTimes(1));
        view.unmount();
        expect(h.addToast).not.toHaveBeenCalled();
        refuse(new Error('That request is closed.'));
        await vi.waitFor(() => expect(h.addToast).toHaveBeenCalledWith('The note was not sent', null, '', expect.objectContaining({ variant: 'error', description: 'That request is closed.' })));
        expect(h.addToast).toHaveBeenCalledTimes(1);
    });

    it('is rendered out — not disabled — without request:create, or for a viewer who is not the owner', () => {
        h.permissions = CLIENT_PERMS.filter((p) => p !== 'request:create');
        const { unmount } = renderThread(enRoute());
        expect(composer()).toBeNull();
        expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
        unmount();
        h.permissions = [...CLIENT_PERMS];
        h.currentUser = { ...h.currentUser, id: 99 };
        renderThread(enRoute());
        expect(composer()).toBeNull();
    });
});

describe('IF THIS IS NO LONGER NEEDED — through Accepted, with a confirm', () => {
    it.each([ServiceRequestStatus.Submitted, ServiceRequestStatus.Triaged, ServiceRequestStatus.Accepted])('offers the stand-down while %s', (status) => {
        renderThread(req({ status }));
        const card = screen.getByRole('region', { name: 'If this is no longer needed' });
        expect(card).toHaveTextContent('Stand it down and the crew turns around. This will cancel and close your request.');
        expect(standDownButton()).toBeInTheDocument();
    });

    it('is the canvas block: the eyebrow, the sentence, then one plain button with no glyph', () => {
        renderThread(req());
        const card = region('If this is no longer needed');
        expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent('IF THIS IS NO LONGER NEEDED');
        const button = standDownButton() as HTMLElement;
        expect(precedes(within(card).getByText(/Stand it down and the crew turns around/), button)).toBe(true);
        expect(button.querySelector('i')).toBeNull();
        expect(button).toHaveTextContent(/^I no longer need this$/);
    });

    it.each([
        ServiceRequestStatus.InProgress, ServiceRequestStatus.Success, ServiceRequestStatus.Failed,
        ServiceRequestStatus.Cancelled, ServiceRequestStatus.Refused, ServiceRequestStatus.Aborted,
    ])('takes it away once %s — the crew is on site or the thread is closed', (status) => {
        renderThread(req({ status }));
        expect(standDownButton()).toBeNull();
        expect(screen.queryByRole('region', { name: 'If this is no longer needed' })).toBeNull();
    });

    it('confirms, then cancels the request by id — no reason, the server writes the fixed words', async () => {
        renderThread(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        fireEvent.click(standDownButton() as HTMLElement);
        await vi.waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ variant: 'danger', confirmText: 'I no longer need this' });
        await vi.waitFor(() => expect(h.cancelRequest).toHaveBeenCalledWith('SR-9F4D2E'));
        expect(h.cancelRequest.mock.calls[0]).toHaveLength(1);
    });

    it('does nothing when the confirm is declined', async () => {
        h.confirm.mockResolvedValue(false);
        renderThread(req());
        fireEvent.click(standDownButton() as HTMLElement);
        await vi.waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        await vi.advanceTimersByTimeAsync(10);
        expect(h.cancelRequest).not.toHaveBeenCalled();
    });

    it('toasts a refusal — the crew accepted just as the client pressed it', async () => {
        h.cancelRequest.mockRejectedValue(new Error('Already accepted — ask a dispatcher.'));
        renderThread(req());
        fireEvent.click(standDownButton() as HTMLElement);
        await vi.waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][0]).toBe('The request was not stood down');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'Already accepted — ask a dispatcher.' });
    });

    it('is rendered out without request:cancel', () => {
        h.permissions = CLIENT_PERMS.filter((p) => p !== 'request:cancel');
        renderThread(req());
        expect(standDownButton()).toBeNull();
    });

    it('prints "Stood down — {reason}" once stood down: the fixed words for their own, the org\'s words for theirs', () => {
        const { unmount } = renderThread(req({ status: ServiceRequestStatus.Cancelled, stoodDownReason: 'No longer needed', closedAt: at(-MIN) }));
        expect(screen.getByTestId('stood-down')).toHaveTextContent('Stood down · No longer needed');
        unmount();
        renderThread(req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'Outside our range tonight.', closedAt: at(-MIN) }));
        expect(screen.getByTestId('stood-down')).toHaveTextContent('Stood down · Outside our range tonight.');
        expect(screen.queryByTestId('stood-down')).not.toHaveTextContent('undefined');
    });
});

describe('the rating ask — two exits, asked once', () => {
    const done = (over: Partial<HydratedServiceRequest> = {}) => enRoute({ status: ServiceRequestStatus.Success, closedAt: at(-MIN), ...over });

    it('offers Leave a rating and Dismiss on a completed, unrated, undismissed request', async () => {
        renderThread(done());
        const card = screen.getByRole('region', { name: 'Rate this job' });
        expect(card).toHaveTextContent(STANDING_SENTENCE);
        expect(card).toHaveTextContent('Asked once. Dismiss it and it will not come back for this job.');
        fireEvent.click(within(card).getByRole('button', { name: 'Leave a rating' }));
        expect(openRateRequestModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-9F4D2E' }));
        fireEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
        await vi.waitFor(() => expect(h.dismissRatingAsk).toHaveBeenCalledWith('SR-9F4D2E'));
    });

    it('reads "You rated this" with the stars once rated, and asks nothing', () => {
        renderThread(done({ rated: true, clientRating: 4 }));
        expect(screen.queryByRole('region', { name: 'Rate this job' })).toBeNull();
        const line = screen.getByTestId('you-rated');
        expect(line).toHaveTextContent('You rated this');
        // The five glyphs are one picture with one name — a role, so the name is read (an
        // aria-label on a bare span is dropped by most screen readers).
        const stars = within(line).getByRole('img', { name: '4 of 5' });
        expect(stars.querySelectorAll('i')).toHaveLength(5);
        expect(within(line).getByLabelText('4 of 5')).toBe(stars);
    });

    it('shows nothing once dismissed — not the ask, not a nag', () => {
        renderThread(done({ ratingDismissedAt: at(-MIN) }));
        expect(screen.queryByRole('region', { name: 'Rate this job' })).toBeNull();
        expect(screen.queryByTestId('you-rated')).toBeNull();
        expect(screen.queryByText(/rating/i)).toBeNull();
    });

    it('never asks on a Failed close, nor without request:rate', () => {
        const { unmount } = renderThread(done({ status: ServiceRequestStatus.Failed }));
        expect(screen.queryByRole('region', { name: 'Rate this job' })).toBeNull();
        unmount();
        h.permissions = CLIENT_PERMS.filter((p) => p !== 'request:rate');
        renderThread(done());
        expect(screen.queryByRole('region', { name: 'Rate this job' })).toBeNull();
    });

    it('toasts when the dismiss is refused', async () => {
        h.dismissRatingAsk.mockRejectedValue(new Error('Not yours.'));
        renderThread(done());
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        await vi.waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][0]).toBe('The rating ask was not dismissed');
    });
});

describe('WHAT YOU ASKED FOR', () => {
    it('prints the description verbatim, whitespace kept, with the sent line', () => {
        renderThread(enRoute());
        expect(screen.getByTestId('verbatim').textContent).toBe('Suit oxygen is critical,  maybe fifteen minutes.\n  Beacon is lit.');
        expect(screen.getByTestId('sent-line')).toHaveTextContent('Sent 2026-09-20 11:19 · Medical evac · Daymar');
    });

    it('is headed WHAT YOU ASKED FOR, the words first and the sent line under them', () => {
        renderThread(enRoute());
        const card = region('What you asked for');
        const title = within(card).getByRole('heading', { level: 2 });
        expect(title).toHaveTextContent('WHAT YOU ASKED FOR');
        expect(precedes(title, screen.getByTestId('verbatim'))).toBe(true);
        expect(precedes(screen.getByTestId('verbatim'), screen.getByTestId('sent-line'))).toBe(true);
    });
});

describe('never on a client surface', () => {
    it.each([
        ['filed', () => req()],
        ['queued', () => req({ queuedReason: 'no_units' })],
        ['en route with a crew', () => enRoute()],
        ['stood down', () => req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'Outside our range tonight.', closedAt: at(-MIN) })],
        ['completed, unrated', () => enRoute({ status: ServiceRequestStatus.Success, closedAt: at(-MIN) })],
        ['completed, rated', () => enRoute({ status: ServiceRequestStatus.Success, closedAt: at(-MIN), rated: true, clientRating: 5 })],
    ])('carries no plan, seat, upgrade, billing, rank, roster, module, office, duty-state, ETA or ship word — %s', (_label, make) => {
        renderThread(make());
        const text = surfaceCopy();
        expect(text).not.toMatch(FORBIDDEN);
        // The app never names the crew's ship or promises a time — only the crew may, in their own words.
        expect(text).not.toMatch(/cutlass|\bship\b|about \d|\d+ ?min\b/i);
        // "standing" is the org's word: it appears in the one sentence that says so, and nowhere else.
        expect(text.replace(STANDING_SENTENCE, '')).not.toMatch(/standing/i);
    });

    it('the crew are names and a count: no handle, no rank, no duty state beside them', () => {
        renderThread(enRoute());
        expect(document.body.textContent).not.toMatch(/@\w+/);
        expect(screen.queryByText(/lead/i)).toBeNull();
    });
});

describe('the record bar sits on the body gutter', () => {
    it('the crumbs bar has the same side padding as the PageBody under it', () => {
        renderThread(enRoute());
        const sidesOf = (el: Element): string[] => el.className.split(/\s+/).filter((c) => /^(?:md:)?px-/.test(c));
        const bar = document.querySelector('[data-page-bar]') as HTMLElement;
        const body = document.querySelector('[data-page-body]') as HTMLElement;
        expect(sidesOf(body)).toEqual(['px-4', 'md:px-8']);
        expect(sidesOf(bar)).toEqual(sidesOf(body));
    });
});

describe("direction A: the org's strip, their own words back, Help and the foot", () => {
    it("draws no org strip over the request: the top bar says whose page it is, and the page bar comes first", () => {
        renderThread(enRoute());
        // The page reads no face of its own: the shell's foot does.
        expect(faceRead).not.toHaveBeenCalledWith('org_face');
        expect(screen.queryByTestId('org-band')).toBeNull();
        expect(screen.queryByTestId('org-plate')).toBeNull();
        expect(screen.queryByTestId('org-banner')).toBeNull();
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });

    it("'You rated this' carries the client's own words with their rating (call 3), as a quote", () => {
        renderThread(enRoute({ status: ServiceRequestStatus.Success, closedAt: at(-MIN), rated: true, clientRating: 5, clientFeedback: 'Calm, quick, professional.' }));
        const line = screen.getByTestId('you-rated');
        expect(within(line).getByTestId('your-feedback')).toHaveTextContent('Calm, quick, professional.');
        expect(within(line).getByTestId('your-feedback').tagName).toBe('BLOCKQUOTE');
    });

    it('the rail ends with Help: why another request cannot be raised, opening in place', () => {
        renderThread(enRoute());
        const help = region('Help');
        expect(within(help).getAllByTestId('client-help-answer')).toHaveLength(1);
        expect(help).toHaveTextContent("Why I can't raise another request");
        expect(precedes(region('What you asked for'), help)).toBe(true);
    });

    it('draws no foot of its own: the client shell draws the bar under every page', () => {
        renderThread(enRoute());
        expect(screen.queryByTestId('client-footer')).toBeNull();
    });
});
