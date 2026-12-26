import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent, cleanup, act } from '@testing-library/react';
import type { ReleaseBriefing as Briefing, ReleaseNotice, PersistentNotification } from '../types';

// =============================================================================
// Day one on the member's home (components/views/home/ReleaseBriefing.tsx), the REAL container on
// the REAL kit and the REAL link opener, against mocked contexts.
//   - shown only while the viewer has an unseen briefing with rows in it; never to a Client (the
//     system Client ROLE ID), and never when that id cannot be placed;
//   - Got it, × and Read the full changelog each hide the card at once and acknowledge EXACTLY once
//     (the changelog one then opens the changelog); NOTHING else acknowledges — not the mount, not a
//     row's link, not "See all", not Escape (the emergency message's key);
//   - five rows, the rows past the fifth gathered into one, the headline counting the viewer's own rows.
//   - a row's link only where the viewer's view gate admits it (no click-then-refuse), opened through
//     the bell's opener; "Also in your notices" only beside the viewer's own open action.
// =============================================================================

const CLIENT_ROLE = 1;
const MEMBER_ROLE = 2;

const h = vi.hoisted(() => ({
    briefing: null as Briefing | null,
    roleId: 2 as number | null,
    clientRoleId: 1 as number | null,
    perms: new Set<string>(),
    notifications: [] as Array<Partial<PersistentNotification>>,
    ackRelease: vi.fn<() => Promise<void>>(),
    setActiveView: vi.fn(),
    openMe: vi.fn(),
    viewMemberProfile: vi.fn(),
    viewRequestDetails: vi.fn(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ releaseBriefing: h.briefing, ackRelease: h.ackRelease, refreshReleaseBriefing: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, roleId: h.roleId }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: h.clientRoleId, features: {} } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        setActiveView: h.setActiveView, openMe: h.openMe, viewMemberProfile: h.viewMemberProfile, viewRequestDetails: h.viewRequestDetails,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ notifications: h.notifications }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

/** A fresh module each test: "hidden for this load" is module state, and each test is its own load. */
let ReleaseBriefing: (props: { onDismissed?: () => void }) => React.ReactNode;
/** The held landing of the same load: whether the changelog's list opens with every row drawn (lib/help/landing.ts). */
let takeWhatChangedWhole: () => boolean;

const notice = (id: string, over: Partial<ReleaseNotice> = {}): ReleaseNotice => ({
    id, module: 'duty', title: `Title ${id}`, body: `Body ${id}`, link: null, linkLabel: null, owed: false, subject: null,
    writtenAt: '2026-10-01T00:00:00Z', ...over,
});
const DUTY = notice('duty', { module: 'duty', title: 'You can see when your duty runs out, and top it up' });
const NOTICES = notice('notices', { module: 'notices', title: 'Notices go away when somebody deals with them' });
const RECORDS = notice('records', { module: 'personnel', title: "You have a profile now, and it's empty on purpose", link: '?view=me&tab=profile', linkLabel: 'Edit my profile' });
const DISPATCH = notice('dispatch', { module: 'dispatch', title: 'Dispatch assignments can be undone for three seconds', link: 'dispatch', linkLabel: 'Have a look →' });
const MODULES = notice('modules', { module: 'modules', title: 'Six more modules can be switched off', link: 'admin', linkLabel: 'Have a look →' });

const briefing = (notices: ReleaseNotice[], over: Partial<Briefing> = {}): Briefing => ({ version: '16.0', seen: false, notices, ...over });
const card = () => screen.queryByRole('status', { name: 'What changed for you · v16.0' });
const rows = () => within(card() as HTMLElement).getAllByRole('listitem');
const rowOf = (title: string) => rows().find((li) => li.textContent?.includes(title)) as HTMLElement;
const mount = (onDismissed = vi.fn()) => ({ onDismissed, ...render(<ReleaseBriefing onDismissed={onDismissed} />) });

beforeEach(async () => {
    vi.resetModules();
    ({ default: ReleaseBriefing } = await import('../components/views/home/ReleaseBriefing'));
    ({ takeWhatChangedWhole } = await import('../lib/help/landing'));
    h.briefing = briefing([DUTY, NOTICES, RECORDS]);
    h.roleId = MEMBER_ROLE;
    h.clientRoleId = CLIENT_ROLE;
    h.perms = new Set(['user:toggle_duty']);
    h.notifications = [];
    h.ackRelease.mockReset();
    h.ackRelease.mockResolvedValue(undefined);
    for (const fn of [h.setActiveView, h.openMe, h.viewMemberProfile, h.viewRequestDetails, h.addToast]) fn.mockClear();
});
afterEach(cleanup);

describe('when it shows', () => {
    it('an unseen briefing with rows: the card, its headline counting the viewer\'s own rows, the rows in order — and mounting acknowledges nothing', () => {
        mount();
        expect(card()).toBeInTheDocument();
        expect(within(card() as HTMLElement).getByRole('heading', { level: 2 })).toHaveTextContent("Three things changed that you'll notice.");
        expect(rows().map((li) => li.querySelector('p')?.textContent)).toEqual([DUTY.title, NOTICES.title, RECORDS.title]);
        expect(within(rows()[2]).getByText('Record')).toBeInTheDocument();
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it.each([
        ['seen', () => briefing([DUTY], { seen: true })],
        ['empty', () => briefing([])],
        ['not loaded', () => null],
    ])('%s: nothing, and nothing acknowledged', (_label, make) => {
        h.briefing = make();
        const { container } = mount();
        expect(container).toBeEmptyDOMElement();
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('never for a Client: the viewer on the system Client ROLE ID gets nothing, whatever the slice holds', () => {
        h.roleId = CLIENT_ROLE;
        const { container } = mount();
        expect(container).toBeEmptyDOMElement();
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('never when the Client role cannot be placed (fail closed): nothing shown, nothing acknowledged', () => {
        h.clientRoleId = null;
        const { container } = mount();
        expect(container).toBeEmptyDOMElement();
        expect(h.ackRelease).not.toHaveBeenCalled();
    });
});

describe('the three ways out — each hides at once and acknowledges exactly once', () => {
    it('Got it', async () => {
        const { onDismissed } = mount();
        fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
        expect(card()).toBeNull();
        expect(h.ackRelease).toHaveBeenCalledTimes(1);
        expect(onDismissed).toHaveBeenCalledTimes(1);
        expect(h.setActiveView).not.toHaveBeenCalled();
    });

    it('the × (Dismiss)', () => {
        const { onDismissed } = mount();
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        expect(card()).toBeNull();
        expect(h.ackRelease).toHaveBeenCalledTimes(1);
        expect(onDismissed).toHaveBeenCalledTimes(1);
    });

    it('Read the full changelog — and then the changelog opens', () => {
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Read the full changelog' }));
        expect(card()).toBeNull();
        expect(h.ackRelease).toHaveBeenCalledTimes(1);
        expect(h.setActiveView).toHaveBeenCalledWith('changelog');
        // The reader came for the releases: the list there opens at its first five.
        expect(takeWhatChangedWhole()).toBe(false);
    });

    it('a second way out in the same instant acknowledges nothing more', () => {
        mount();
        const gotIt = screen.getByRole('button', { name: 'Got it' });
        const x = screen.getByRole('button', { name: 'Dismiss' });
        act(() => {
            gotIt.click();
            x.click();
        });
        expect(h.ackRelease).toHaveBeenCalledTimes(1);
    });

    it('An acknowledgement that does not save', async () => {
        h.ackRelease.mockRejectedValueOnce(new Error('offline'));
        mount();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
            await Promise.resolve();
        });
        expect(h.addToast).toHaveBeenCalledWith("Couldn't save that. You'll see this again next time.", null, '', { variant: 'warning' });
        expect(card()).toBeNull();
        // The home goes and comes back in the same load (a trip to another view): still hidden.
        cleanup();
        const { container } = mount();
        expect(container).toBeEmptyDOMElement();
        expect(h.ackRelease).toHaveBeenCalledTimes(1);
    });
});

describe('what never acknowledges', () => {
    it('Escape — the emergency message\'s key — does nothing to the card', () => {
        mount();
        fireEvent.keyDown(document, { key: 'Escape' });
        fireEvent.keyDown(card() as HTMLElement, { key: 'Escape' });
        expect(card()).toBeInTheDocument();
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('a row\'s link opens its view through the bell\'s opener, and the card stays', () => {
        h.perms = new Set(['request:dispatch']);
        h.briefing = briefing([DISPATCH]);
        mount();
        fireEvent.click(within(rowOf(DISPATCH.title)).getByRole('button', { name: 'Have a look →' }));
        expect(h.setActiveView).toHaveBeenCalledWith('dispatch');
        expect(h.ackRelease).not.toHaveBeenCalled();
        expect(card()).toBeInTheDocument();
        expect(takeWhatChangedWhole()).toBe(false);
    });

    it('the profile link lands on the member\'s own surface, Profile tab — no acknowledgement', () => {
        mount();
        fireEvent.click(within(rowOf(RECORDS.title)).getByRole('button', { name: 'Edit my profile' }));
        expect(h.openMe).toHaveBeenCalledWith('profile');
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('past five: four rows and one that names the rest, whose See all opens the changelog\'s list without acknowledging', () => {
        h.briefing = briefing(Array.from({ length: 7 }, (_, i) => notice(`n${i}`)));
        mount();
        expect(rows()).toHaveLength(5);
        expect(within(card() as HTMLElement).getByRole('heading', { level: 2 })).toHaveTextContent("Here's what changed for you.");
        expect(rows().map((li) => li.querySelector('p')?.textContent)).toEqual(['Title n0', 'Title n1', 'Title n2', 'Title n3', 'More that changed for you']);
        expect(rows()[4]).toHaveTextContent('Title n4. Title n5. Title n6.');
        // Nothing past the card is left to count.
        expect(screen.queryByText(/^And .* more\.$/)).toBeNull();
        expect(takeWhatChangedWhole()).toBe(false);
        fireEvent.click(within(rows()[4]).getByRole('button', { name: 'See all →' }));
        expect(h.setActiveView).toHaveBeenCalledWith('changelog');
        expect(h.ackRelease).not.toHaveBeenCalled();
        // The rows it named are drawn there: the list opens with every row (once).
        expect(takeWhatChangedWhole()).toBe(true);
        expect(takeWhatChangedWhole()).toBe(false);
    });

    it('owed past five: "And N more." and its See all opens the changelog\'s list with every row drawn, without acknowledging', () => {
        h.briefing = briefing(Array.from({ length: 7 }, (_, i) => notice(`o${i}`, { owed: true })));
        mount();
        expect(rows()).toHaveLength(5);
        fireEvent.click(within(card() as HTMLElement).getByRole('button', { name: 'See all' }));
        expect(h.setActiveView).toHaveBeenCalledWith('changelog');
        expect(h.ackRelease).not.toHaveBeenCalled();
        expect(takeWhatChangedWhole()).toBe(true);
    });
});

describe('a row\'s link only where the viewer can open it (no click-then-refuse)', () => {
    // The console opens for any of its pages' permissions, so the notice's own audience (admin:config:features,
    // the Modules page's gate) can now follow it; a viewer the console does not open for still gets the words
    // without the link.
    it('the modules notice links to the Admin console: drawn for a holder of the notice\'s permission, left out for a viewer the console does not open for', () => {
        h.briefing = briefing([MODULES]);
        h.perms = new Set(['admin:config:features']);
        mount();
        expect(within(rowOf(MODULES.title)).getByRole('button', { name: 'Have a look →' })).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['request:dispatch']);
        mount();
        expect(within(rowOf(MODULES.title)).queryByRole('button')).toBeNull();
        expect(rowOf(MODULES.title)).toHaveTextContent('Six more modules can be switched off');
    });

    it('a dispatch link without request:dispatch is left out; an EAM address is never offered', () => {
        h.briefing = briefing([DISPATCH, notice('eam', { module: 'eam', link: '?eam=0f6f2b3e-1d2c-4b5a-9e8f-7a6b5c4d3e2f', linkLabel: 'Open it' })]);
        mount();
        expect(within(rowOf(DISPATCH.title)).queryByRole('button')).toBeNull();
        expect(within(rowOf('Title eam')).queryByRole('button')).toBeNull();
    });

    it('a link with no words of its own reads "Have a look →"', () => {
        h.perms = new Set(['request:dispatch']);
        h.briefing = briefing([{ ...DISPATCH, linkLabel: null }]);
        mount();
        expect(within(rowOf(DISPATCH.title)).getByRole('button', { name: 'Have a look →' })).toBeInTheDocument();
    });
});

describe('"Also in your notices" only beside the viewer\'s own open action', () => {
    const OWED = notice('owed', { module: 'fleet', title: "6 hull placements couldn't be moved", owed: true, subject: { source: 'fleet', sourceId: 'placements:1' } });

    it('the open action is there: the line, the warn tint', () => {
        h.briefing = briefing([OWED]);
        h.notifications = [{ kind: 'action', resolvedAt: null, source: 'fleet', sourceId: 'placements:1' }];
        mount();
        expect(within(rowOf(OWED.title)).getByText('Also in your notices until somebody deals with it.')).toBeInTheDocument();
    });

    it('resolved, or not the viewer\'s: no line', () => {
        h.briefing = briefing([OWED]);
        h.notifications = [{ kind: 'action', resolvedAt: '2026-10-02T00:00:00Z', source: 'fleet', sourceId: 'placements:1' }];
        mount();
        expect(within(rowOf(OWED.title)).queryByText(/Also in your notices/)).toBeNull();
    });
});
