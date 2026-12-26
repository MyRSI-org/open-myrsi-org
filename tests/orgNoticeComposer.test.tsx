import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import { AnnouncementType, type Announcement } from '../types';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));

// =============================================================================
// The org's notice composer (components/modals/NoticeModal.tsx), rebuilt on the kit Modal. Pinned:
//   - the same two actions and payloads: add sends { title, body, type, audience, expiryDate }, an edit sends the
//     notice with those fields over it; a word this form does not offer (an old 'Dispatcher') rides along;
//   - at least one audience, a headline and a message are required, said in words beside the field;
//   - Comes down: Never sends a null expiry, In 24 hours the save time plus a day, On a date the picked instant;
//   - the server's caps on the controls (200 / 8,000) and the 2,000 soft count;
//   - every control has a name (the axe-style label check), the preview signs with the poster or the org;
//   - head counts and the reach line only from a roster read in full; nobody is pinged, ever.
// =============================================================================

const NOW = Date.parse('2026-10-05T12:00:00Z');

const h = vi.hoisted(() => ({
    add: vi.fn(async (_d: unknown) => undefined),
    update: vi.fn(async (_d: unknown) => undefined),
    users: [] as Array<{ id: number; role: string }>,
    // The poster: an Admin (admin:access) who manages notices, unless a case says otherwise.
    me: { id: 7, name: 'Kael Drexler', role: 'Admin', permissions: ['admin:access', 'admin:config:notices'] } as { id: number; name: string; role: string; permissions: string[]; officePermissions?: string[] },
    confirm: vi.fn(async (_o?: unknown) => true),
    meta: { cap: 5000, returned: 0, saturated: false, oldestIncludedAt: null } as null | { cap: number; returned: number; saturated: boolean; oldestIncludedAt: null },
}));

vi.mock('../contexts/AnnouncementsContext', () => ({ useAnnouncements: () => ({ addAnnouncement: h.add, updateAnnouncement: h.update }) }));
const fmt = Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.me }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue", iconUrl: '' } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: h.users, usersMeta: h.meta }) }));

const NoticeModal = (await import('../components/modals/NoticeModal')).default;
const { reachSentence } = await import('../lib/orgNotices');

const roster = () => [
    ...Array.from({ length: 110 }, (_, i) => ({ id: i + 1, role: 'Member' })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: 200 + i, role: 'Dispatcher' })),
    ...Array.from({ length: 41 }, (_, i) => ({ id: 300 + i, role: 'Client' })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: 400 + i, role: 'Admin' })),
];

const onClose = vi.fn();
const open = (notice?: Announcement) => render(<NoticeModal isOpen onClose={onClose} notice={notice} />);
const dialog = () => screen.getByTestId('notice-composer');
const type = (name: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name: new RegExp(`^${name}`) }), { target: { value } });
const post = () => fireEvent.click(screen.getByRole('button', { name: /Post notice|Save changes/ }));

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    h.add.mockReset().mockResolvedValue(undefined);
    h.update.mockReset().mockResolvedValue(undefined);
    h.users = roster();
    h.me = { id: 7, name: 'Kael Drexler', role: 'Admin', permissions: ['admin:access', 'admin:config:notices'] };
    h.meta = { cap: 5000, returned: h.users.length, saturated: false, oldestIncludedAt: null };
    onClose.mockReset();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the form', () => {
    it('every control has a name: the fields, the two switches, the four audiences, the preview switch', () => {
        open();
        expect(screen.getByRole('textbox', { name: /^Headline/ })).toHaveAttribute('maxLength', '200');
        expect(screen.getByRole('textbox', { name: /^Message/ })).toHaveAttribute('maxLength', '8000');
        expect(screen.getByRole('radiogroup', { name: 'How it reads' })).toBeInTheDocument();
        expect(screen.getByRole('radiogroup', { name: 'Comes down' })).toBeInTheDocument();
        expect(screen.getByRole('radiogroup', { name: 'Preview as' })).toBeInTheDocument();
        const who = screen.getByRole('group', { name: 'Who sees it' });
        expect(within(who).getAllByRole('checkbox').map((c) => c.closest('label')?.querySelector('.font-semibold')?.textContent))
            .toEqual(['Members', 'Clients', 'Admins', 'Sign-in screen']);
        // Every input in the dialog is named (the axe "label" rule).
        for (const el of dialog().querySelectorAll('input, textarea, select, button')) {
            const named = (el.getAttribute('aria-label') ?? '') || (el as HTMLElement).textContent?.trim() || ((el as HTMLInputElement).labels?.length ?? 0) > 0 || el.getAttribute('aria-labelledby');
            expect(Boolean(named), el.outerHTML.slice(0, 80)).toBe(true);
        }
        // The kind reads in the card's words, never the stored enum.
        const kinds = within(screen.getByRole('radiogroup', { name: 'How it reads' })).getAllByRole('radio').map((r) => r.textContent);
        expect(kinds).toEqual(['Notice', 'Warning', 'Urgent']);
    });

    it('the message counts against 2,000 and says when it runs long; the cap stays the server\'s 8,000', () => {
        open();
        type('Message', 'x'.repeat(262));
        // The count sits beside the field's label; the long note under the field only once it runs long.
        expect(screen.getByTestId('notice-count')).toHaveTextContent('262 / 2,000');
        expect(screen.getByTestId('notice-count').closest('div')).toHaveTextContent(/^Message/);
        expect(screen.queryByTestId('notice-long')).toBeNull();
        type('Message', 'x'.repeat(2100));
        expect(screen.getByTestId('notice-count')).toHaveTextContent('2,100 / 2,000');
        expect(screen.getByTestId('notice-count')).toHaveClass('text-warn');
        expect(screen.getByTestId('notice-long')).toHaveTextContent(/^Long for a home card/);
    });

    it('head counts come from the roster, by the homes\' own rule (Members includes Dispatchers and Admins)', () => {
        open();
        const who = screen.getByRole('group', { name: 'Who sees it' });
        // 110 members, 8 dispatchers and the 4 admins (an Admin's home shows the Members' notices too). The Members card
        // names everyone the 122 are (never a comma list that hides the Dispatchers).
        expect(within(who).getByRole('checkbox', { name: /^Members/ })).toHaveAccessibleName(/Members, Dispatchers and Admins, on their home, 122 people/);
        expect(who).toHaveTextContent('On their dashboard, 41 people');
        expect(within(who).getByRole('checkbox', { name: /^Admins/ })).toHaveAccessibleName(/On their home, 4 people/);
        expect(who).toHaveTextContent('Anyone with your link, no name shown');
        fireEvent.click(within(who).getByRole('checkbox', { name: /^Members/ }));
        // With Members ticked, the Admins card says ticking it adds nobody.
        expect(within(who).getByRole('checkbox', { name: /^Admins/ })).toHaveAccessibleName(/Already reached through Members/);
        fireEvent.click(within(who).getByRole('checkbox', { name: /Clients/ }));
        // The poster is an Admin: a Members' notice is on their own home now, so the line no longer says it is not.
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Shows to 163 people the next time they open the app. Nobody is pinged.');
        expect(screen.getByTestId('notice-reach')).not.toHaveTextContent('Not on your own home');
        fireEvent.click(within(who).getByRole('checkbox', { name: /Sign-in screen/ }));
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Shows to 163 people the next time they open the app, and on your sign-in screen. Nobody is pinged.');
        // Admins on top of Members reach nobody new.
        fireEvent.click(within(who).getByRole('checkbox', { name: /^Admins/ }));
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Shows to 163 people the next time they open the app, and on your sign-in screen. Nobody is pinged.');
    });

    it('"Not on your own home" only when the poster really will not see it: an Admin posting to Clients, a non-Admin posting to Admins', () => {
        open();
        let who = screen.getByRole('group', { name: 'Who sees it' });
        fireEvent.click(within(who).getByRole('checkbox', { name: /Clients/ }));
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Shows to 41 people the next time they open the app. Not on your own home. Nobody is pinged.');
        cleanup();
        // A member who manages notices but holds no admin:access: an Admins' notice is not on their home, a Members' one is.
        h.me = { id: 8, name: 'Ana Ruiz', role: 'Member', permissions: ['request:accept', 'admin:config:notices'] };
        open();
        who = screen.getByRole('group', { name: 'Who sees it' });
        fireEvent.click(within(who).getByRole('checkbox', { name: /^Admins/ }));
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Shows to 4 people the next time they open the app. Not on your own home. Nobody is pinged.');
        fireEvent.click(within(who).getByRole('checkbox', { name: /^Members/ }));
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Shows to 122 people the next time they open the app. Nobody is pinged.');
    });

    it('a roster read short of the whole org gives the words alone, never a number', () => {
        h.meta = { cap: 5000, returned: 5000, saturated: true, oldestIncludedAt: null };
        open();
        const who = screen.getByRole('group', { name: 'Who sees it' });
        expect(who.textContent).not.toMatch(/\d+ people/);
        fireEvent.click(within(who).getByRole('checkbox', { name: /^Members/ }));
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Shows to the people you picked the next time they open the app. Nobody is pinged.');
    });

    it('the reach sentence for each case, and never a ping', () => {
        expect(reachSentence({ people: 3, signIn: false }, false)).toBe('Pick who sees it. Nobody is pinged.');
        expect(reachSentence({ people: 1, signIn: false }, true)).toBe('Shows to 1 person the next time they open the app. Nobody is pinged.');
        expect(reachSentence({ people: 0, signIn: true }, true)).toBe('Shows on your sign-in screen. Nobody is pinged.');
        expect(reachSentence({ people: 0, signIn: false }, true)).toBe('Nobody holds that role yet. Nobody is pinged.');
        expect(reachSentence({ people: 0, signIn: true, notYours: true }, true)).toBe('Shows on your sign-in screen. Not on your own home. Nobody is pinged.');
    });
});

describe('posting', () => {
    const fill = () => {
        type('Headline', '  Stanton storm season  ');
        type('Message', 'Pair every medevac south of Orison.');
    };

    it('at least one audience is required, said beside the cards; nothing is sent', async () => {
        open();
        fill();
        post();
        const who = screen.getByRole('group', { name: 'Who sees it' });
        expect(await within(who).findByRole('alert')).toHaveTextContent('Pick at least one place it shows.');
        expect(who).toHaveAttribute('aria-invalid', 'true');
        expect(h.add).not.toHaveBeenCalled();
    });

    it('a headline and a message are required: the platform holds the submit at the empty field, nothing is sent', async () => {
        open();
        fireEvent.click(screen.getByRole('checkbox', { name: /^Members/ }));
        const headline = screen.getByRole('textbox', { name: /^Headline/ }) as HTMLInputElement;
        const message = screen.getByRole('textbox', { name: /^Message/ }) as HTMLTextAreaElement;
        expect(headline).toBeRequired();
        expect(message).toBeRequired();
        expect(headline.validity.valueMissing).toBe(true);
        post();
        // Whitespace alone passes the platform's check, and is caught in words.
        type('Headline', '   ');
        type('Message', '   ');
        post();
        expect(await screen.findByText('Write a headline.')).toBeInTheDocument();
        expect(screen.getByText('Write the message.')).toBeInTheDocument();
        expect(h.add).not.toHaveBeenCalled();
    });

    it('Never sends a null expiry, with the same payload as before (trimmed words, the stored kind and audience)', async () => {
        open();
        fill();
        fireEvent.click(screen.getByRole('radio', { name: 'Urgent' }));
        fireEvent.click(screen.getByRole('checkbox', { name: /^Members/ }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Sign-in screen/ }));
        post();
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        expect(h.add).toHaveBeenCalledWith({
            title: 'Stanton storm season',
            body: 'Pair every medevac south of Orison.',
            type: AnnouncementType.Danger,
            audience: ['Member', 'Login Screen'],
            expiryDate: null,
        });
        await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('In 24 hours sends the save time plus a day, as an ISO instant', async () => {
        open();
        fill();
        fireEvent.click(screen.getByRole('checkbox', { name: /Clients/ }));
        fireEvent.click(screen.getByRole('radio', { name: 'In 24 hours' }));
        post();
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        const sent = h.add.mock.calls[0][0] as { expiryDate: string };
        const ms = Date.parse(sent.expiryDate);
        expect(sent.expiryDate).toBe(new Date(ms).toISOString());
        expect(Math.abs(ms - (Date.now() + 24 * 3_600_000))).toBeLessThan(5_000);
    });

    it('On a date needs the date, then sends that instant', async () => {
        open();
        fill();
        fireEvent.click(screen.getByRole('checkbox', { name: /^Members/ }));
        fireEvent.click(screen.getByRole('radio', { name: 'On a date' }));
        post();
        expect(await screen.findByText('Pick when it comes down.')).toBeInTheDocument();
        expect(h.add).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Comes down on'), { target: { value: '2026-10-10T18:00' } });
        // The picker is in the reader's own zone (UTC here), and says which.
        expect(screen.getByTestId('notice-zone')).toHaveTextContent('UTC');
        post();
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        expect((h.add.mock.calls[0][0] as { expiryDate: string }).expiryDate).toBe('2026-10-10T18:00:00.000Z');
    });

    it('a profile zone unlike the device\'s: the time picked is the time the preview and the homes print', async () => {
        const before = fmt.prefs;
        fmt.prefs = { timezone: 'America/New_York', dateFormat: 'iso_24h' };
        try {
            open({
                id: 'n8', title: 'Pads', body: 'Closed', author: 'Kael Drexler', type: AnnouncementType.Information,
                audience: ['Member'], publishDate: '2026-10-01T09:00:00Z', expiryDate: '2026-10-10T22:00:00.000Z',
            });
            // 22:00 UTC is 18:00 in New York: the input and the preview read the same clock.
            expect(screen.getByLabelText('Comes down on')).toHaveValue('2026-10-10T18:00');
            expect(screen.getByTestId('notice-preview').querySelector('[data-notice-until]')).toHaveTextContent('Up until Sat 18:00');
            fireEvent.change(screen.getByLabelText('Comes down on'), { target: { value: '2026-10-11T09:30' } });
            post();
            await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
            expect((h.update.mock.calls[0][0] as { expiryDate: string }).expiryDate).toBe('2026-10-11T13:30:00.000Z');
        } finally {
            fmt.prefs = before;
        }
    });

    it('an edit opens on the notice, keeps a word the form does not offer, and sends the notice with the fields over it', async () => {
        const existing: Announcement = {
            id: 'n7', title: 'Old', body: 'Old body', author: 'Mira Sovik', type: AnnouncementType.Warning,
            audience: ['Dispatcher', 'Client'], publishDate: '2026-10-01T09:00:00Z', expiryDate: '2026-10-10T18:00:00.000Z',
        };
        open(existing);
        expect(screen.getByRole('heading', { name: /Edit notice/ })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Warning' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('radio', { name: 'On a date' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('checkbox', { name: /Clients/ })).toBeChecked();
        // The word the form does not offer is shown, not carried unseen.
        expect(screen.getByTestId('notice-old-audience')).toHaveTextContent('Also shows to Dispatchers');
        type('Headline', 'New');
        post();
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update).toHaveBeenCalledWith({
            ...existing,
            title: 'New',
            body: 'Old body',
            type: AnnouncementType.Warning,
            audience: ['Dispatcher', 'Client'],
            expiryDate: '2026-10-10T18:00:00.000Z',
        });
        expect(h.add).not.toHaveBeenCalled();
    });

    it('Post again (Broadcasts\' Past notices) prefills a NEW notice from one that came down: it is added, never an edit of the old one, and stays up until taken down', async () => {
        const gone: Announcement = {
            id: 'n9', title: 'Recruitment drive', body: 'Bring a friend.', author: 'Jim Halloran', type: AnnouncementType.Warning,
            audience: ['Member', 'Login Screen'], publishDate: '2026-09-20T09:00:00Z', expiryDate: '2026-09-29T18:00:00.000Z',
        };
        render(<NoticeModal isOpen onClose={onClose} notice={gone} again />);
        expect(screen.getByRole('heading', { name: /New notice/ })).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: /^Headline/ })).toHaveValue('Recruitment drive');
        expect(screen.getByRole('textbox', { name: /^Message/ })).toHaveValue('Bring a friend.');
        expect(screen.getByRole('radio', { name: 'Warning' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('checkbox', { name: /^Members/ })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: /Sign-in screen/ })).toBeChecked();
        // The time it came down has passed: the new one opens on Never.
        expect(screen.getByRole('radio', { name: 'Never' })).toHaveAttribute('aria-checked', 'true');
        post();
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        expect(h.add).toHaveBeenCalledWith({ title: 'Recruitment drive', body: 'Bring a friend.', type: AnnouncementType.Warning, audience: ['Member', 'Login Screen'], expiryDate: null });
        expect(h.update).not.toHaveBeenCalled();
    });

    it('a refused save is said in the server\'s words and the dialog stays open', async () => {
        h.add.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions. (ref: 9c)'));
        open();
        fill();
        fireEvent.click(screen.getByRole('checkbox', { name: /^Members/ }));
        post();
        expect(await screen.findByText('The notice was not posted. Forbidden: Insufficient permissions.')).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
    });
});

describe('closing', () => {
    it('Cancel asks the kit question first when something was written (never the browser box), and keeps the dialog on a no', async () => {
        const browser = vi.spyOn(window, 'confirm');
        h.confirm.mockReset();
        h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        open();
        type('Headline', 'Half a thought');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard your changes?', confirmText: 'Discard' }));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole('textbox', { name: /^Headline/ })).toHaveValue('Half a thought');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(browser).not.toHaveBeenCalled();
        browser.mockRestore();
    });

    it('Esc with something written asks the same question; Keep holds the text', async () => {
        h.confirm.mockReset();
        h.confirm.mockResolvedValueOnce(false);
        open();
        type('Headline', 'Half a thought');
        await act(async () => { fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true })); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole('textbox', { name: /^Headline/ })).toHaveValue('Half a thought');
    });

    it('Cancel on an untouched form closes without a question', async () => {
        h.confirm.mockReset();
        open();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('an audience word the form does not offer', () => {
    it('is named with a Remove, and removing it sends the notice without it', async () => {
        open({
            id: 'n9', title: 'Old', body: 'Old body', author: 'Mira Sovik', type: AnnouncementType.Information,
            audience: ['Dispatcher', 'Member'], publishDate: '2026-10-01T09:00:00Z',
        });
        fireEvent.click(screen.getByRole('button', { name: 'Stop showing it to Dispatchers' }));
        expect(screen.queryByTestId('notice-old-audience')).toBeNull();
        post();
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect((h.update.mock.calls[0][0] as { audience: string[] }).audience).toEqual(['Member']);
    });
});

describe('the preview', () => {
    it('opens on the org-signed view when only the sign-in screen or clients are picked, until the reader picks', () => {
        open();
        const preview = () => screen.getByTestId('notice-preview');
        expect(preview()).toHaveAttribute('data-preview', 'member');
        fireEvent.click(screen.getByRole('checkbox', { name: /Sign-in screen/ }));
        expect(preview()).toHaveAttribute('data-preview', 'signin');
        fireEvent.click(screen.getByRole('checkbox', { name: /^Members/ }));
        expect(preview()).toHaveAttribute('data-preview', 'member');
        fireEvent.click(screen.getByRole('radio', { name: 'Sign-in' }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Clients/ }));
        expect(preview()).toHaveAttribute('data-preview', 'signin');
    });

    it('says no design: no line about edges or sounds', () => {
        open();
        expect(dialog().textContent).not.toMatch(/amber edge|red one|makes a sound|Members see your name/);
    });

    it('is the real card: the poster on the member home, the org on the sign-in screen', () => {
        open();
        type('Headline', 'Stanton storm season');
        fireEvent.click(screen.getByRole('radio', { name: 'Warning' }));
        const preview = () => screen.getByTestId('notice-preview');
        expect(preview().querySelector('[data-org-notice]')).toHaveAttribute('data-kind', 'warning');
        expect(preview()).toHaveTextContent('Stanton storm season');
        expect(preview()).toHaveTextContent('Posted by Kael Drexler · today');
        fireEvent.click(screen.getByRole('radio', { name: 'Sign-in' }));
        // Under From {org}, the row says only when; never the poster.
        expect(preview().querySelector('[data-signed-line]')?.textContent).toBe('Posted today');
        expect(preview()).toHaveTextContent("From Jim's Rescue");
        expect(preview().textContent).not.toMatch(/Kael Drexler/);
    });

    it('shows when it comes down the way the card will', () => {
        open();
        fireEvent.click(screen.getByRole('radio', { name: 'In 24 hours' }));
        expect(screen.getByTestId('notice-preview').querySelector('[data-notice-until]')).toHaveTextContent('Up until Tue 12:00');
    });
});

describe('"Not on your own home" reads the poster\'s ROLE grants', () => {
    it('a poster whose Member-tier permission comes only from an office does not see a Members\' notice at home, and is told so', () => {
        h.me = { id: 8, name: 'Ana Ruiz', role: 'Member', permissions: ['admin:config:notices', 'request:accept'], officePermissions: ['request:accept'] };
        open();
        const who = screen.getByRole('group', { name: 'Who sees it' });
        if (!(within(who).getByRole('checkbox', { name: /^Members/ }) as HTMLInputElement).checked) fireEvent.click(within(who).getByRole('checkbox', { name: /^Members/ }));
        expect(screen.getByTestId('notice-reach')).toHaveTextContent('Not on your own home');
        cleanup();
        // The same permission on the role: it is on their home.
        h.me = { id: 8, name: 'Ana Ruiz', role: 'Member', permissions: ['admin:config:notices', 'request:accept'], officePermissions: [] };
        open();
        const again = screen.getByRole('group', { name: 'Who sees it' });
        if (!(within(again).getByRole('checkbox', { name: /^Members/ }) as HTMLInputElement).checked) fireEvent.click(within(again).getByRole('checkbox', { name: /^Members/ }));
        expect(screen.getByTestId('notice-reach')).not.toHaveTextContent('Not on your own home');
    });
});
