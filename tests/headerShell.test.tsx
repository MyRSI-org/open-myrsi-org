import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import { watchDialogCode } from './helpers/watchDialogCode';
import React from 'react';

// =============================================================================
// The shell's header
// =============================================================================
// Left: below lg the menu pill and the org's mark and name; then the duty toggle, the EAM button, the radio chip, the
// bell and the avatar menu. The rules pinned here:
//   - the header names no view and holds no heading: the page's own header is the screen's one h1.
//   - the radio chip exists only when a voice server exists — ABSENT when not configured,
//     never a greyed-out "Unavailable" teaser;
//   - the EAM button renders only for a member who may issue one (hide, don't disable);
//   - the duty control is the member's own shift (Foundation 03): the on control when they
//     hold no row, the kit Lease's offers while one runs, Start again once the clock ended
//     it; the Quiet label reads the idle counter in MINUTES; duty mode off renders nothing.
//     The full state table is tests/dutyHeader.test.tsx — this file pins the shell's
//     contract.
//   - the header's one search is the phone's field across the bar, opened from the avatar menu (on a desk search is ⌘K),
//     and there is no check on the derived tier. The Search page's behaviour is tests/searchPhone.test.tsx.
//   - below md the bar holds the org, duty, the bell and the avatar; the rest is in the avatar menu.

const NOW = Date.parse('2026-09-20T20:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const liveShift = (over: Record<string, unknown> = {}) => ({
    id: 'shift-1', userId: 5, capability: null,
    startedAt: at(-60 * MIN), endsAt: at(120 * MIN), toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    state: 'available', ...over,
});

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member', isDuty: false, rank: { name: 'Ensign' } } as Record<string, unknown>,
    allUsers: [] as Record<string, unknown>[],
    radioConfig: { channelName: '', configured: false } as Record<string, unknown>,
    starCommsConfig: {} as Record<string, unknown>,
    radio: { isConnected: false, isTransmitting: false, activeSpeakers: [] as string[], nets: [] as Array<{ room: string; name: string }>, talkRoom: null as string | null },
    brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 } as Record<string, unknown>,
    publicPage: {} as { heroImageUrl?: string; motto?: string },
    dutyMode: 'availability',
    onDutyCount: 0,
    myShift: null as Record<string, unknown> | null,
    isTogglingDuty: false,
    isRadioOpen: false,
    idleTime: 0,
    startDuty: vi.fn(),
    topUpDuty: vi.fn(),
    endDuty: vi.fn(),
    clearDuty: vi.fn(),
    setIsRadioOpen: vi.fn(),
    openMe: vi.fn(),
    viewingMemberId: null as number | null,
    viewingMember: null as Record<string, unknown> | null,
    openIssueEamModal: vi.fn(),
    logout: vi.fn(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: h.currentUser,
        logout: h.logout,
        hasPermission: (p: string) => h.permissions.includes(p),
        startDuty: h.startDuty,
        topUpDuty: h.topUpDuty,
        endDuty: h.endDuty,
        clearDuty: h.clearDuty,
    }),
}));
// The idle minute is the activity provider's own.
vi.mock('../contexts/ActivityContext', () => ({ useIdleMinutes: () => h.idleTime }));
// The tier fact (lib/clientTier.ts): with no orgMeta the shell falls back to the derived tier
// the fixtures set; the Sidebar test drives the clientRoleId path.
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: null }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.brandingConfig, publicPageConfig: h.publicPage, radioConfig: h.radioConfig, starCommsConfig: h.starCommsConfig, serviceTypes: [] }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers,
        dutyMode: h.dutyMode,
        onDutyCount: h.onDutyCount,
        shifts: h.myShift ? [h.myShift] : [],
        myShift: h.myShift,
        shiftFor: (id: number) => (h.myShift && h.myShift.userId === id ? h.myShift : null),
        specializationTags: [],
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ volume: 50, setVolume: () => {}, addToast: h.addToast, playSound: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        isRadioOpen: h.isRadioOpen, setIsRadioOpen: h.setIsRadioOpen, isTogglingDuty: h.isTogglingDuty,
        openMe: h.openMe, viewingMemberId: h.viewingMemberId, viewingMember: h.viewingMember, openPeopleOps,
    }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: h.openIssueEamModal }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => h.radio }));
// The bell is its own component with its own tests; here it only has to be present.
vi.mock('../components/layout/HeaderNotificationsBell', () => ({ default: () => <div data-testid="bell" /> }));

const Header = (await import('../components/layout/Header')).default;
const { SearchProvider, useSearch } = await import('../contexts/SearchContext');
const { PHONE_BAR_QUERY } = await import('../components/layout/shellIds');

const setActiveView = vi.fn();
// The avatar menu's Job gazette opens People Ops' Openings at its address.
const openPeopleOps = vi.fn();
// Below md: matchMedia answers the phone bar's query (PHONE_BAR_QUERY); jsdom has none, which is the desk bar.
const asPhone = () => {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true, writable: true,
        value: (q: string) => ({ matches: q === PHONE_BAR_QUERY, media: q, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }),
    });
};
const renderHeader = (activeView = 'dashboard') =>
    render(<Header activeView={activeView} setActiveView={setActiveView} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />);

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    h.permissions = [];
    h.allUsers = [];
    h.radioConfig = { channelName: '', configured: false };
    h.starCommsConfig = {};
    h.radio = { isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [], talkRoom: null };
    h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 };
    h.publicPage = {};
    h.dutyMode = 'availability';
    h.onDutyCount = 0;
    h.myShift = null;
    h.isTogglingDuty = false;
    h.isRadioOpen = false;
    h.idleTime = 0;
    h.viewingMemberId = null;
    h.viewingMember = null;
    h.currentUser = { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member', isDuty: false, rank: { name: 'Ensign' } };
    vi.clearAllMocks();
    h.startDuty.mockResolvedValue(undefined);
    h.topUpDuty.mockResolvedValue(undefined);
    h.endDuty.mockResolvedValue(undefined);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    Reflect.deleteProperty(window, 'matchMedia');
});

describe('the header names no view: the page\'s own header is its one h1', () => {
    it.each(['requests', 'request-detail', 'profile', 'account', 'tos', 'changelog', 'whats-coming', 'search', 'warehouse', 'member-record', 'me'])(
        'on %s the bar holds no heading and no view name; below lg it carries the org\'s mark and name',
        (view) => {
            h.viewingMemberId = 9;
            h.viewingMember = { id: 9, name: 'Tess Aldren' };
            renderHeader(view);
            const bar = screen.getByTestId('shell-header');
            expect(within(bar).queryByRole('heading')).toBeNull();
            expect(bar).not.toHaveTextContent(/Service Requests|Service requests|Terms of Service|Tess Aldren|My record/);
            const org = screen.getByTestId('header-org');
            expect(org).toHaveClass('lg:hidden');
            expect(org).toHaveTextContent(/^Lyra Org$/);
            expect(org.querySelector('img[src="/icon.svg"]')).not.toBeNull();
            expect(org).toHaveAttribute('data-capture-chrome');
        },
    );

    // Signature touch 02: the org in the chrome. Below lg the bar carries the org's banner when one is set and its motto.
    it('below lg the bar carries the org\'s banner behind its mark and name, and its motto under the name', () => {
        h.publicPage = { heroImageUrl: 'https://cdn.example/banner.jpg', motto: 'First in, last out.' };
        renderHeader();
        const org = screen.getByTestId('header-org');
        expect(org).toHaveAttribute('data-org-plate', 'banner');
        expect(screen.getByTestId('header-banner')).toHaveAttribute('src', 'https://cdn.example/banner.jpg');
        expect(screen.getByTestId('header-banner').parentElement).toHaveClass('lg:hidden');
        expect(screen.getByTestId('header-org-name')).toHaveTextContent(/^Lyra Org$/);
        expect(screen.getByTestId('header-org-motto')).toHaveTextContent(/^First in, last out\.$/);
        expect(org).toHaveAttribute('data-capture-chrome');
    });

    it('with no banner the bar is plain chrome as before, and no motto is one line', () => {
        renderHeader();
        expect(screen.getByTestId('header-org')).toHaveAttribute('data-org-plate', 'plain');
        expect(screen.queryByTestId('header-banner')).toBeNull();
        expect(screen.queryByTestId('header-org-motto')).toBeNull();
    });

    it('a Client\'s bar names no place either (their page\'s header does)', () => {
        h.currentUser = { ...h.currentUser, role: 'Client' };
        h.permissions = ['request:create'];
        renderHeader('requests');
        expect(within(screen.getByTestId('shell-header')).queryByRole('heading')).toBeNull();
        expect(screen.getByTestId('shell-header')).not.toHaveTextContent('My requests');
        expect(screen.getByTestId('header-org')).toHaveTextContent('Lyra Org');
    });

    const renderSearchBar = () => { asPhone(); return render(<SearchProvider><Header activeView="dashboard" setActiveView={setActiveView} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} /></SearchProvider>); };
    const avatar = () => screen.getByTestId('avatar-menu-trigger');
    const searchRow = () => within(screen.getByTestId('avatar-menu-bar-doors')).getByRole('button', { name: 'Search' });
    const openField = () => { fireEvent.click(avatar()); fireEvent.click(searchRow()); };
    const headerField = () => within(screen.getByTestId('shell-header')).getByRole('searchbox', { name: 'Search the org' }) as HTMLInputElement;

    it('under md the bar draws no search pill and nothing under itself: the avatar menu holds Search', () => {
        renderSearchBar();
        expect(screen.queryByRole('searchbox')).toBeNull();
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByTestId('header-search')).toBeNull();
        expect(within(screen.getByTestId('shell-header')).queryByRole('button', { name: /search/i })).toBeNull();
        fireEvent.click(avatar());
        expect(searchRow()).toHaveClass('min-h-11');
    });

    it('the Search row opens the field across the bar, focused inside the tap itself (iOS raises the keyboard only then), and goes nowhere yet', () => {
        renderSearchBar();
        fireEvent.click(avatar());
        const row = searchRow();
        // Where focus is while the tap's own event is still being dispatched: a focus after it (an effect, a page change, a
        // code load) is too late for a phone's keyboard.
        let focusedInTap: Element | null = null;
        const duringTap = () => { focusedInTap = document.activeElement; };
        document.addEventListener('click', duringTap);
        try { fireEvent.click(row); } finally { document.removeEventListener('click', duringTap); }
        const field = headerField();
        expect(focusedInTap).toBe(field);
        expect(document.activeElement).toBe(field);
        const form = screen.getByRole('search', { name: 'Search' });
        expect(form).toBe(screen.getByTestId('header-search-field'));
        expect(screen.getByTestId('shell-header').contains(form)).toBe(true);
        expect(form).toHaveClass('absolute', 'inset-0', 'md:hidden');
        expect(avatar()).toHaveAttribute('aria-expanded', 'false');
        expect(setActiveView).not.toHaveBeenCalled();
    });

    it('Enter hands the term to the Search page in memory and opens it; an empty Enter opens it empty', () => {
        asPhone();
        let term = 'unset';
        function Probe() { term = useSearch().globalSearchQuery; return null; }
        render(<SearchProvider><Header activeView="dashboard" setActiveView={setActiveView} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} /><Probe /></SearchProvider>);
        openField();
        fireEvent.change(headerField(), { target: { value: '  kestrel ' } });
        fireEvent.submit(headerField());
        expect(term).toBe('kestrel');
        expect(setActiveView).toHaveBeenCalledWith('search');
        expect(window.location.search).toBe('');
        expect(screen.queryByTestId('header-search-field')).toBeNull();
        openField();
        expect(headerField().value).toBe('');
        fireEvent.submit(headerField());
        expect(term).toBe('');
        expect(setActiveView).toHaveBeenCalledTimes(2);
    });

    it('Esc or Close folds the field, focus back on the avatar, and drops the term; leaving it keeps the term', () => {
        renderSearchBar();
        openField();
        fireEvent.change(headerField(), { target: { value: 'kestrel' } });
        fireEvent.keyDown(headerField(), { key: 'Escape' });
        expect(screen.queryByTestId('header-search-field')).toBeNull();
        expect(document.activeElement).toBe(avatar());
        openField();
        expect(headerField().value).toBe('');
        fireEvent.change(headerField(), { target: { value: 'kestrel' } });
        fireEvent.click(within(screen.getByTestId('header-search-field')).getByRole('button', { name: 'Close search' }));
        expect(screen.queryByTestId('header-search-field')).toBeNull();
        expect(document.activeElement).toBe(avatar());
        openField();
        fireEvent.change(headerField(), { target: { value: 'kestrel' } });
        fireEvent.blur(headerField(), { relatedTarget: screen.getByTestId('bell') });
        expect(screen.queryByTestId('header-search-field')).toBeNull();
        openField();
        expect(headerField().value).toBe('kestrel');
        expect(setActiveView).not.toHaveBeenCalled();
    });

    it('Search is not offered on the Search page (its own field is the one surface) nor to a Client', () => {
        asPhone();
        const { unmount } = render(<SearchProvider><Header activeView="search" setActiveView={setActiveView} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} /></SearchProvider>);
        fireEvent.click(avatar());
        expect(within(screen.getByTestId('avatar-menu-bar-doors')).queryByRole('button', { name: 'Search' })).toBeNull();
        unmount();
        h.currentUser = { ...h.currentUser, role: 'Client' };
        h.permissions = ['request:create'];
        render(<SearchProvider><Header activeView="dashboard" setActiveView={setActiveView} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} /></SearchProvider>);
        fireEvent.click(avatar());
        expect(within(screen.getByTestId('avatar-menu-bar-doors')).queryByRole('button', { name: 'Search' })).toBeNull();
        expect(screen.queryByTestId('header-search-field')).toBeNull();
    });
});

// =============================================================================
// The phone bar. The bar keeps the org's mark, duty, the bell and the avatar; the bottom bar's More is its way to the
// drawer. Search, Issue EAM, the radio and Help are each still one menu away, with the same gates and the same acts. From
// md nothing moved.
// =============================================================================
describe('the phone bar: the org, duty, the bell and the avatar; the rest in the avatar menu', () => {
    const everything = () => {
        h.permissions = ['admin:broadcast:eam', 'user:toggle_duty'];
        h.radioConfig = { channelName: 'ops', configured: true };
        h.radio = { isConnected: true, isTransmitting: false, activeSpeakers: [], nets: [{ room: 'radio-command', name: 'Command' }], talkRoom: 'radio-command' };
    };
    // The bar's own controls: every button and the bell, outside the open menu's panel; `phone` leaves out what a wrapper's
    // bare `hidden` takes off below md (the menu pill, drawn from md to lg only).
    const barControls = (phone: boolean) => {
        const bar = screen.getByTestId('shell-header');
        const panel = screen.queryByTestId('avatar-menu-head')?.closest('[id]') ?? null;
        return [...bar.querySelectorAll<HTMLElement>('button, [data-testid="bell"]')]
            .filter((el) => !(panel && panel !== bar && panel.contains(el)))
            .filter((el) => !phone || el.closest('.hidden') === null)
            .map((el) => el.getAttribute('data-testid') ?? el.getAttribute('aria-label'));
    };
    const doors = () => within(screen.getByTestId('avatar-menu-bar-doors'));

    it('below md the bar holds duty, the bell and the avatar, nothing else', () => {
        everything();
        asPhone();
        renderHeader();
        expect(screen.getByTestId('header-org')).toHaveTextContent('Lyra Org');
        expect(barControls(true)).toEqual(['duty-toggle', 'bell', 'avatar-menu-trigger']);
        for (const gone of ['eam-button', 'radio-chip', 'header-help', 'header-search']) expect(screen.queryByTestId(gone)).toBeNull();
    });

    it('from md the bar is as it was: the menu pill to lg, duty, Issue EAM, the radio, Help, the bell and the avatar; the menu holds no bar doors', () => {
        everything();
        renderHeader();
        expect(barControls(false)).toEqual(['Open menu', 'duty-toggle', 'eam-button', 'radio-chip', 'header-help', 'bell', 'avatar-menu-trigger']);
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByTestId('avatar-menu-bar-doors')).toBeNull();
    });

    it('each control the phone bar left out is in the avatar menu, first under its head, and does what it did', () => {
        everything();
        asPhone();
        renderHeader();
        const open = () => fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        open();
        expect(doors().getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Search', 'Issue EAM', 'RadioCommand', 'Help']);
        for (const row of doors().getAllByRole('button')) expect(row).toHaveClass('min-h-11');
        fireEvent.click(doors().getByRole('button', { name: 'Issue EAM' }));
        expect(h.openIssueEamModal).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('avatar-menu-bar-doors')).toBeNull();
        open();
        fireEvent.click(doors().getByRole('button', { name: /^Radio/ }));
        expect(h.setIsRadioOpen).toHaveBeenCalledWith(true);
        open();
        fireEvent.click(doors().getByRole('button', { name: 'Help' }));
        expect(setActiveView).toHaveBeenCalledWith('help');
    });

    it("the EAM row starts the composer's code when it is about to be pressed", () => {
        everything();
        asPhone();
        const started = watchDialogCode();
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        fireEvent.pointerDown(doors().getByRole('button', { name: 'Issue EAM' }));
        expect(started).toEqual(['eam']);
    });

    it('the menu keeps the bar\'s gates: no EAM without the permission or for a Client, no radio without a voice server', () => {
        asPhone();
        h.permissions = ['user:toggle_duty'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(doors().getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Search', 'Help']);
        cleanup();
        h.currentUser = { ...h.currentUser, role: 'Client' };
        h.permissions = ['admin:broadcast:eam'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(doors().getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Help']);
    });

    it('the open menu scrolls inside the phone\'s height rather than running under the screen\'s foot', () => {
        asPhone();
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        const panel = screen.getByTestId('avatar-menu-head').closest('.w-64');
        expect(panel).toHaveClass('max-md:max-h-[calc(100dvh-5rem)]', 'max-md:overflow-y-auto');
    });
});

describe('a Client\'s header', () => {
    const asClient = () => {
        // A demoted member's row keeps its rank; a Client's role is the tier, whatever the row carries.
        h.currentUser = { ...h.currentUser, role: 'Client', rank: { name: 'Ensign', iconUrl: '/media/ensign.png' } };
        h.permissions = ['request:create', 'request:cancel', 'request:rate', 'marketplace:view'];
    };

    it('the avatar menu reads "Client" with no rank icon — a rank is an org internal, never on a client surface', () => {
        asClient();
        renderHeader('dashboard');
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        const head = screen.getByTestId('avatar-menu-head');
        expect(head).toHaveTextContent('Pilot Five');
        expect(head).toHaveTextContent('Client');
        expect(head.querySelector('[data-rank-insignia], img')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Ensign/);
        // …and a member with the same row reads their rank, as before.
        cleanup();
        h.currentUser = { ...h.currentUser, role: 'Member' };
        renderHeader('dashboard');
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.getByTestId('avatar-menu-head')).toHaveTextContent('Ensign');
        expect(screen.getByTestId('avatar-menu-head').querySelector('[data-rank-insignia] img')).toHaveAttribute('src', '/media/ensign.png');
    });

    it('holds no duty control for a Client, only the org\'s one on-duty reading, and no plan word anywhere', () => {
        asClient();
        h.onDutyCount = 2;
        renderHeader('dashboard');
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(screen.getByTestId('duty-crews-chip')).toHaveTextContent('2 crews on duty');
        expect(document.body.textContent).not.toMatch(/plan|seat|billing|upgrade|roster/i);
    });
});

describe('the radio chip appears only when a voice server exists', () => {
    it('is ABSENT (not disabled) when the radio is not configured', () => {
        h.radioConfig = { channelName: '', configured: false };
        renderHeader();
        expect(screen.queryByTestId('radio-chip')).toBeNull();
        expect(screen.queryByRole('button', { name: /radio/i })).toBeNull();
        expect(screen.queryByText(/unavailable/i)).toBeNull();
        expect(document.querySelector('[aria-disabled="true"]')).toBeNull();
    });

    it('is present when configured and toggles the dock', () => {
        h.radioConfig = { channelName: 'ops', configured: true };
        renderHeader();
        const chip = screen.getByRole('button', { name: 'Radio' });
        expect(chip).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(chip);
        expect(h.setIsRadioOpen).toHaveBeenCalledWith(true);
    });

    it('Star Comms alone is a voice server too: the chip is there', () => {
        h.radioConfig = { channelName: '', configured: false };
        h.starCommsConfig = { configured: true };
        renderHeader();
        expect(screen.getByTestId('radio-chip')).toBeInTheDocument();
    });

    it('names the hot net while connected, so the net a key press reaches is always stated', () => {
        h.radioConfig = { channelName: 'ops', configured: true };
        h.radio = {
            isConnected: true, isTransmitting: false, activeSpeakers: [],
            nets: [{ room: 'radio-logistics', name: 'Logistics' }, { room: 'radio-command', name: 'Command' }],
            talkRoom: 'radio-command',
        };
        renderHeader();
        expect(screen.getByRole('button', { name: 'Radio · Command · connected' })).toBeInTheDocument();
        expect(screen.getByTestId('radio-chip-label')).toHaveTextContent('Command');
        h.radio = { ...h.radio, isTransmitting: true };
        cleanup();
        renderHeader();
        expect(screen.getByRole('button', { name: 'Radio · Command · transmitting' })).toBeInTheDocument();
    });
});

describe('the EAM button follows the permission', () => {
    it('is absent without admin:broadcast:eam', () => {
        renderHeader();
        expect(screen.queryByTestId('eam-button')).toBeNull();
        expect(screen.queryByText(/eam/i)).toBeNull();
    });

    it('is present with it and opens the issue modal', () => {
        h.permissions = ['admin:broadcast:eam'];
        renderHeader();
        fireEvent.click(screen.getByRole('button', { name: /issue eam/i }));
        expect(h.openIssueEamModal).toHaveBeenCalledTimes(1);
    });

    it("starts the composer's code when it is about to be pressed", () => {
        h.permissions = ['admin:broadcast:eam'];
        const started = watchDialogCode();
        renderHeader();
        fireEvent.pointerDown(screen.getByTestId('eam-button'));
        expect(started).toEqual(['eam']);
        expect(h.openIssueEamModal).not.toHaveBeenCalled();
    });

    it('keeps its name when the word folds away on a narrow bar', () => {
        h.permissions = ['admin:broadcast:eam'];
        renderHeader();
        expect(screen.getByTestId('eam-button')).toHaveAccessibleName('Issue EAM');
    });

    it('is never shown to a Client, whatever their role drifted into', () => {
        h.currentUser = { ...h.currentUser, role: 'Client' };
        h.permissions = ['admin:broadcast:eam'];
        renderHeader();
        expect(screen.queryByTestId('eam-button')).toBeNull();
        expect(screen.queryByRole('button', { name: /issue eam/i })).toBeNull();
    });
});

describe('the volume line (the EAM tone plays at full volume whatever the slider says)', () => {
    const openMenu = () => fireEvent.click(screen.getByTestId('avatar-menu-trigger'));

    it('tells a member who receives emergency messages that they ignore it', () => {
        // The receive rule reads the member's resolved permission list (lib/eam.ts canReceiveEam).
        h.permissions = ['user:receive:eam'];
        h.currentUser = { ...h.currentUser, permissions: ['user:receive:eam'] };
        renderHeader();
        openMenu();
        expect(screen.getByTestId('header-volume-eam')).toHaveTextContent('Emergency messages ignore this.');
        expect(screen.getByRole('slider')).toHaveAccessibleDescription('Emergency messages ignore this.');
    });

    it('says nothing to someone who receives none — a Client above all', () => {
        h.permissions = [];
        renderHeader();
        openMenu();
        expect(screen.queryByTestId('header-volume-eam')).toBeNull();
        cleanup();
        h.currentUser = { ...h.currentUser, role: 'Client', permissions: ['user:receive:eam'] };
        h.permissions = ['user:receive:eam'];
        renderHeader();
        openMenu();
        expect(screen.queryByTestId('header-volume-eam')).toBeNull();
        expect(screen.getByRole('slider')).not.toHaveAttribute('aria-describedby');
    });
});

describe('the duty control', () => {
    it('is absent without user:toggle_duty — and there is no switch anywhere any more', () => {
        renderHeader();
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(screen.queryByRole('switch')).toBeNull();
    });

    it('renders nothing at all when the org runs no shifts, whatever the member holds', () => {
        h.permissions = ['user:toggle_duty'];
        h.dutyMode = 'off';
        renderHeader();
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        expect(document.body.textContent).not.toMatch(/on duty|shift|crews/i);
    });

    it('with no row of their own offers the on control, and going on is startDuty — never a toggle by id', async () => {
        h.permissions = ['user:toggle_duty'];
        renderHeader();
        const trigger = screen.getByTestId('duty-toggle');
        expect(trigger.tagName).toBe('BUTTON');
        expect(trigger).toHaveAttribute('type', 'button');
        expect(trigger).toHaveTextContent('Go on duty');
        fireEvent.click(trigger);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(h.startDuty).toHaveBeenCalledTimes(1);
        expect(h.startDuty.mock.calls[0][0]).toEqual({ capability: null });
    });

    it("with a running row reads the member's own shift, not the roster flag (liveUser is gone)", async () => {
        h.permissions = ['user:toggle_duty'];
        h.allUsers = [{ id: 5, name: 'Pilot Five', isDuty: false }];
        h.myShift = liveShift();
        renderHeader();
        const trigger = screen.getByTestId('duty-toggle');
        expect(trigger).toHaveTextContent('On duty');
        expect(trigger).toHaveTextContent('2h left');
        expect(trigger).not.toHaveTextContent('Go on duty');
        fireEvent.click(trigger);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Top up' })); });
        expect(h.topUpDuty).toHaveBeenCalledTimes(1);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go off' })); });
        expect(h.endDuty).toHaveBeenCalledTimes(1);
    });

    it('once the clock ended it offers Start again with the old capability and no extend or clear', async () => {
        h.permissions = ['user:toggle_duty'];
        h.myShift = liveShift({ capability: 'Medical', endsAt: at(-10 * MIN), endedAt: at(-10 * MIN), endedReason: 'expired', state: 'lapsed' });
        renderHeader();
        fireEvent.click(screen.getByTestId('duty-toggle'));
        expect(screen.queryByRole('button', { name: 'Top up' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Go off' })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start again' })); });
        expect(h.startDuty).toHaveBeenCalledWith({ capability: 'Medical' });
    });

    it('holds the offers still while a duty call is in flight (a fixable state, never hidden)', () => {
        h.permissions = ['user:toggle_duty'];
        h.isTogglingDuty = true;
        renderHeader();
        fireEvent.click(screen.getByTestId('duty-toggle'));
        const on = screen.getByRole('button', { name: 'On for 3 hours' });
        expect(on).toBeDisabled();
        fireEvent.submit(on.closest('form') as HTMLFormElement);
        expect(h.startDuty).not.toHaveBeenCalled();
        cleanup();

        h.myShift = liveShift();
        renderHeader();
        fireEvent.click(screen.getByTestId('duty-toggle'));
        fireEvent.click(screen.getByRole('button', { name: 'Top up' }));
        fireEvent.click(screen.getByRole('button', { name: 'Go off' }));
        expect(h.topUpDuty).not.toHaveBeenCalled();
        expect(h.endDuty).not.toHaveBeenCalled();
    });

    it('reads the idle counter in MINUTES: quiet at or past the org threshold on a live shift', () => {
        h.permissions = ['user:toggle_duty'];
        h.myShift = liveShift();
        h.idleTime = 40; // 40 minutes idle of a 30-minute threshold
        renderHeader();
        expect(screen.getByRole('status')).toHaveTextContent('Quiet · 40m');
        expect(document.body.textContent).not.toMatch(/idle/i);
        cleanup();

        h.idleTime = 20; // under the threshold — the old seconds-as-minutes bug read this as 10m left
        renderHeader();
        expect(screen.queryByRole('status')).toBeNull();
    });
});

describe('the avatar menu', () => {
    // One "My account" for a Client: the menu row and the sidebar row land on the same place,
    // the client's My account — Settings there leads on to the profile page.
    it('a Client\'s "My account" row opens the client\'s My account, not the profile page', () => {
        h.currentUser = { ...h.currentUser, role: 'Client' };
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        fireEvent.click(screen.getByRole('button', { name: /my account/i }));
        expect(setActiveView).toHaveBeenCalledWith('account');
        expect(setActiveView).not.toHaveBeenCalledWith('profile');
    });

    it('opens, reaches the member\'s own record and settings, and signs out everywhere', () => {
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        // A member's menu has no "My account": that is the client app's word.
        expect(screen.queryByRole('button', { name: /my account/i })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /^my record$/i }));
        expect(h.openMe).toHaveBeenLastCalledWith('record');

        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        fireEvent.click(screen.getByRole('button', { name: /^settings$/i }));
        expect(h.openMe).toHaveBeenLastCalledWith('settings');

        // True words: user:logout stamps the watermark, so it is every device.
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        fireEvent.click(screen.getByRole('button', { name: /^sign out everywhere$/i }));
        expect(h.logout).toHaveBeenCalledTimes(1);
    });

    // The console opens for a holder of any of its pages' permissions — the sidebar's own gate, never a role.
    it('offers the Admin console only to a viewer the console opens for', () => {
        h.permissions = ['operations:view', 'request:dispatch'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByRole('button', { name: /^admin console$/i })).toBeNull();
        cleanup();
        // Notices alone are OPERATE › Broadcasts', so they open no console page.
        h.permissions = ['admin:config:notices'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByRole('button', { name: /^admin console$/i })).toBeNull();
        cleanup();
        h.permissions = ['admin:config:tools'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        fireEvent.click(screen.getByRole('button', { name: /^admin console$/i }));
        expect(setActiveView).toHaveBeenCalledWith('admin');
    });

    it('shows reputation only to a Client', () => {
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByText('12')).toBeNull();
        cleanup();
        h.currentUser = { ...h.currentUser, role: 'Client' };
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.getByText('12')).toBeInTheDocument();
    });

    it('offers Job gazette only to a viewer the manifest lets into People Ops (the row and the gate answer alike)', () => {
        h.permissions = ['user:toggle_duty'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByRole('button', { name: /job gazette/i })).toBeNull();
        cleanup();

        h.permissions = ['user:toggle_duty', 'hr:view'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        fireEvent.click(screen.getByRole('button', { name: /job gazette/i }));
        expect(openPeopleOps).toHaveBeenCalledWith('openings');
        expect(setActiveView).not.toHaveBeenCalledWith('hr');
    });

    it('offers My record to every member, never gated on the derived tier or a permission (the own record is always openable)', () => {
        // `me` is not a place and has no gate — the server lets every member read their own record.
        // The old row ("My service record") sat behind user:toggle_duty because its view was the
        // roster's detail view; the member's own surface is not.
        h.permissions = [];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByRole('button', { name: /^my record$/i })).not.toBeNull();
        expect(screen.queryByRole('button', { name: /admin console/i })).toBeNull();
        cleanup();

        h.permissions = ['admin:access'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByRole('button', { name: /admin console/i })).not.toBeNull();
        cleanup();

        // A Client never gets the member rows (the Client ROLE ID's app), whatever it holds.
        h.currentUser = { ...h.currentUser, role: 'Client' };
        h.permissions = ['user:toggle_duty'];
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByRole('button', { name: /^my record$/i })).toBeNull();
        expect(screen.queryByRole('button', { name: /^settings$/i })).toBeNull();
    });
});

// v16 dashboard shell: the profile once, one pill per control, one filled button.
describe('the profile is said once', () => {
    it('the avatar trigger is the picture alone; the name and the rank appear once, in the menu head', () => {
        h.currentUser = { ...h.currentUser, rank: { name: 'Ensign', iconUrl: '/ensign.png' } };
        renderHeader('dashboard');
        const trigger = screen.getByTestId('avatar-menu-trigger');
        expect(trigger).toHaveAccessibleName('Your account');
        expect(trigger.textContent).toBe('');
        expect(trigger.querySelectorAll('img')).toHaveLength(1);
        expect(document.body.textContent).not.toMatch(/Pilot Five|Ensign/);

        fireEvent.click(trigger);
        const name = (document.body.textContent ?? '').match(/Pilot Five/g) ?? [];
        const rank = (document.body.textContent ?? '').match(/Ensign/g) ?? [];
        expect(name).toHaveLength(1);
        expect(rank).toHaveLength(1);
        expect(screen.queryByText(/signed in as/i)).toBeNull();
        expect(screen.getByTestId('avatar-menu-head')).toHaveTextContent('Pilot Five');
    });
});

describe('the header row: every control is a pill, present for its permission and absent without it', () => {
    const header = () => screen.getByTestId('shell-header');
    const allIn = () => {
        h.permissions = ['user:toggle_duty', 'admin:broadcast:eam'];
        h.radioConfig = { channelName: 'ops', configured: true };
    };

    it('is the kit TopBar at the shell height, holding duty, Issue EAM, the radio, the bell and the avatar', () => {
        allIn();
        renderHeader();
        expect(header().tagName).toBe('HEADER');
        expect(header().className).toContain('h-shell-bar');
        for (const id of ['duty-toggle', 'eam-button', 'radio-chip', 'bell', 'avatar-menu-trigger']) {
            expect(within(header()).getByTestId(id)).toBeInTheDocument();
        }
    });

    it('each control goes with its own gate: no duty grant, no duty pill; no EAM grant, no EAM; no voice server, no radio', () => {
        renderHeader();
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(screen.queryByTestId('eam-button')).toBeNull();
        expect(screen.queryByTestId('radio-chip')).toBeNull();
        // The bell and the avatar are every member's.
        expect(screen.getByTestId('bell')).toBeInTheDocument();
        expect(screen.getByTestId('avatar-menu-trigger')).toBeInTheDocument();
    });

    it('every button on the row is a pill (or the round avatar): one control style', () => {
        allIn();
        renderHeader();
        const buttons = within(header()).getAllByRole('button');
        expect(buttons.length).toBeGreaterThanOrEqual(5);
        for (const b of buttons) {
            const cls = b.className.split(/\s+/);
            expect(cls.includes('shell-pill') || cls.includes('shell-avatar'), b.outerHTML.slice(0, 80)).toBe(true);
            expect(b.className).not.toMatch(/border-l\b/);
        }
    });

    it('Issue EAM is the ONLY filled button, and it is the danger fill', () => {
        allIn();
        h.myShift = liveShift();
        h.radio = { isConnected: true, isTransmitting: true, activeSpeakers: [], nets: [], talkRoom: null };
        renderHeader();
        const filled = within(header()).getAllByRole('button').filter((b) => b.getAttribute('data-tone') === 'solid-risk');
        expect(filled).toEqual([screen.getByTestId('eam-button')]);
        // No other control borrows a solid fill utility either.
        for (const b of within(header()).getAllByRole('button')) {
            if (b === screen.getByTestId('eam-button')) continue;
            expect(b.className).not.toMatch(/(^|\s)bg-(risk|ok|warn|info|accent)(\s|$)/);
        }
    });

    // Review: on a phone bar every label folds (styles/surfaces.css), so a Lapsed or Expiring shift read as a red or
    // amber dot alone. The state word sits outside the parts that fold, and the duty pill folds only at phone width
    // (`shell-pill-keep`), so a laptop bar still says the shift and its time as the old header did.
    it('a lapsed or expiring shift keeps its state word outside every folding part; duty folds last', () => {
        const folds = (el: Element) => el.closest('.shell-pill-label, .shell-pill-sub') !== null;
        for (const [endsAt, word] of [[at(-MIN), 'Lapsed'], [at(5 * MIN), 'Expiring']] as const) {
            allIn();
            h.myShift = liveShift({ endsAt });
            renderHeader();
            const trigger = screen.getByTestId('duty-toggle');
            const state = trigger.querySelector(`[data-status="${word}"]`);
            expect(state, word).not.toBeNull();
            expect(state!.className).toContain('shell-pill-state');
            expect(folds(state!), word).toBe(false);
            expect(trigger.className.split(/\s+/)).toContain('shell-pill-keep');
            cleanup();
        }
        allIn();
        renderHeader();
        expect(screen.getByTestId('duty-toggle').className.split(/\s+/)).toContain('shell-pill-keep');
        for (const id of ['eam-button', 'radio-chip', 'bell']) {
            expect(screen.getByTestId(id).className.split(/\s+/), id).not.toContain('shell-pill-keep');
        }
    });

    it('the client crew count is a pill-shaped reading, not a button', () => {
        h.currentUser = { ...h.currentUser, role: 'Client' };
        h.onDutyCount = 1;
        renderHeader();
        const chip = screen.getByTestId('duty-crews-chip');
        expect(chip.tagName).toBe('SPAN');
        expect(chip.className).toContain('shell-pill');
        expect(chip).toHaveTextContent('1 crew on duty');
    });
});

describe('the volume line reads ROLE grants, never an office\'s', () => {
    it('a staff view permission only an office gives draws no emergency line; the same permission on the role does', () => {
        h.permissions = ['intel:view'];
        h.currentUser = { ...h.currentUser, permissions: ['intel:view'], officePermissions: ['intel:view'] };
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByTestId('header-volume-eam')).toBeNull();
        cleanup();
        h.currentUser = { ...h.currentUser, permissions: ['intel:view'], officePermissions: [] };
        renderHeader();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.getByTestId('header-volume-eam')).toHaveTextContent('Emergency messages ignore this.');
    });
});
