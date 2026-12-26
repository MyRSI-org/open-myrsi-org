import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within, waitFor } from '@testing-library/react';
import type { NotificationSettings } from '../lib/notificationPrefs';

// =============================================================================
// Pinned: the bell reads Always for every kind and is never a switch; push is the kit's switch and saves on change, going
// back with the reason in words when the save fails; the Discord column is hidden while the read says nothing of Discord and
// while it says false, and only false says the org has not connected it; the emergency row is only for members who receive
// emergency messages and is never a switch (never for a Client, by the Client ROLE ID); quiet hours read in the stored zone,
// or say the browser's will be saved; a read that failed says Unavailable and never draws the defaults as choices; a part
// the read left out is could-not-tell; a Client sees the card. The read and the save are stand-ins; the kit is real.
// =============================================================================

const CLIENT_ROLE_ID = 9;

const h = vi.hoisted(() => ({
    currentUser: null as null | { id: number; role: string; roleId: number; permissions: string[]; timezone?: string | null },
    read: vi.fn<(subset: string) => Promise<unknown>>(),
    rpcAction: vi.fn<(action: string, payload: unknown) => Promise<unknown>>(),
}));

vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: { clientRoleId: CLIENT_ROLE_ID } }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (subset: string) => h.read(subset) } }));
vi.mock('../lib/time', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), detectBrowserTimezone: () => 'Europe/Paris' }));

const WhatReachesMeCard = (await import('../components/views/personnel/settings/WhatReachesMeCard')).default;

const member = () => ({ id: 7, role: 'Member', roleId: 3, permissions: ['user:view:roster'] });
const client = () => ({ id: 8, role: 'Client', roleId: CLIENT_ROLE_ID, permissions: [] });

/** The read as the server answers it: nothing stored, so every kind at 29f's default. */
const settings = (over: Partial<NotificationSettings> = {}): NotificationSettings => ({
    kinds: [
        { category: 'work', push: true, pushIsDefault: true, discord: false, discordIsDefault: true },
        { category: 'about_me', push: true, pushIsDefault: true, discord: false, discordIsDefault: true },
        { category: 'ops_duty', push: true, pushIsDefault: true, discord: false, discordIsDefault: true },
        { category: 'org_business', push: false, pushIsDefault: true, discord: false, discordIsDefault: true },
        { category: 'trade', push: false, pushIsDefault: true, discord: false, discordIsDefault: true },
    ],
    quietHours: null,
    timezone: 'Europe/London',
    receivesEmergency: false,
    ...over,
});

/** A refusal the way apiService.rpc throws it: message + the JSON body. */
const refused = (message: string) => Object.assign(new Error(`${message} (ref: req-1)`), { body: { message } });

async function show(read: unknown | (() => Promise<unknown>)) {
    h.read.mockImplementation(typeof read === 'function' ? (read as () => Promise<unknown>) : async () => read);
    render(<WhatReachesMeCard />);
    const card = screen.getByRole('region', { name: 'What reaches me' });
    await waitFor(() => expect(card.querySelector('[aria-busy="true"]')).toBeNull());
    return card;
}

const kindRow = (card: HTMLElement, name: string) => within(card).getByRole('group', { name });
const switchNamed = (card: HTMLElement, name: string) => within(card).getByRole('switch', { name });

beforeEach(() => {
    h.currentUser = member();
    h.read.mockReset();
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue({ success: true });
});
afterEach(() => cleanup());

describe('the read', () => {
    it('is the notification_settings subset, read once when the card is on screen; the header is the accent', async () => {
        const card = await show(settings());
        expect(h.read).toHaveBeenCalledTimes(1);
        expect(h.read).toHaveBeenCalledWith('notification_settings');
        expect(within(card).getByRole('heading', { level: 2, name: 'What reaches me' }).className).toMatch(/\btext-accent\b/);
    });

    it('a Client sees the card too (a member\'s own record), and is never shown the emergency row', async () => {
        h.currentUser = client();
        const card = await show(settings({ receivesEmergency: true }));
        expect(switchNamed(card, 'Push for Work waiting on me')).toBeInTheDocument();
        expect(within(card).queryByRole('group', { name: 'Emergency messages' })).toBeNull();
    });
});

describe('29f\'s table', () => {
    it('every kind with its sub-line; the bell reads Always and is never a switch', async () => {
        const card = await show(settings());
        for (const [title, line] of [
            ['Work waiting on me', 'Approvals, sign-offs, requests, votes I hold'],
            ['About me', 'Commendations, postings, my deposits, my payouts, my certificates'],
            ['Operations and duty', "Ops I've joined, readiness calls, my shift"],
            ['Org business', 'Government, alliances, announcements'],
            ['Trade', 'Offers, contracts, ratings on my listings'],
        ]) {
            const row = kindRow(card, title);
            expect(within(row).getByText(line)).toBeInTheDocument();
            expect(within(row).getByText('Always')).toBeInTheDocument();
            expect(within(row).getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual([`Push for ${title}`]);
        }
        expect(within(card).queryByRole('switch', { name: /bell/i })).toBeNull();
    });

    it('push reads as the read says: the drawn defaults when nothing is stored (Org business and Trade off)', async () => {
        const card = await show(settings());
        expect(switchNamed(card, 'Push for Work waiting on me')).toHaveAttribute('aria-checked', 'true');
        expect(switchNamed(card, 'Push for Org business')).toHaveAttribute('aria-checked', 'false');
        expect(switchNamed(card, 'Push for Trade')).toHaveAttribute('aria-checked', 'false');
    });

    it('the emergency row only for a member who receives emergency messages: Always twice, never a switch', async () => {
        let card = await show(settings({ receivesEmergency: true }));
        const row = kindRow(card, 'Emergency messages');
        expect(within(row).getByText('Emergency messages from your org')).toBeInTheDocument();
        expect(within(row).getAllByText('Always')).toHaveLength(2);
        expect(within(row).queryByRole('switch')).toBeNull();
        cleanup();
        card = await show(settings({ receivesEmergency: false }));
        expect(within(card).queryByRole('group', { name: 'Emergency messages' })).toBeNull();
    });
});

describe('the Discord column follows the read', () => {
    it('absent: hidden, and no line about connecting', async () => {
        const card = await show(settings());
        expect(within(card).queryByRole('switch', { name: /^Discord for/ })).toBeNull();
        expect(within(card).queryByText('Your org has not connected Discord.')).toBeNull();
        expect(within(card).queryByText('Some notices never go to Discord.')).toBeNull();
    });

    it('false: hidden, and only then the line that the org has not connected Discord', async () => {
        const card = await show(settings({ discordAvailable: false }));
        expect(within(card).queryByRole('switch', { name: /^Discord for/ })).toBeNull();
        expect(within(card).getByText('Your org has not connected Discord.')).toBeInTheDocument();
    });

    it('true: a Discord switch per kind, the line that some notices never go there, and the emergency row names the org\'s channel', async () => {
        const card = await show(settings({ discordAvailable: true, receivesEmergency: true }));
        expect(within(card).getAllByRole('switch', { name: /^Discord for/ })).toHaveLength(5);
        expect(within(card).getByText('Some notices never go to Discord.')).toBeInTheDocument();
        expect(within(kindRow(card, 'Emergency messages')).getByText("Your org's emergency channel")).toBeInTheDocument();
        expect(within(card).queryByText('Your org has not connected Discord.')).toBeNull();
        await act(async () => { fireEvent.click(switchNamed(card, 'Discord for Work waiting on me')); });
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:set_preferences', { preferences: { discord_work: true } });
    });

    it('a Discord refusal on the read says so under what the org controls; none, nothing', async () => {
        let card = await show(settings({ discordFailedAt: '2026-10-30T08:00:00Z' }));
        expect(within(card).getByText('Discord cannot reach you. It refused the last message we sent.')).toBeInTheDocument();
        cleanup();
        card = await show(settings({ discordFailedAt: null }));
        expect(within(card).queryByText(/Discord cannot reach you/)).toBeNull();
    });
});

describe('a switch saves on change', () => {
    it('moves at once and sends that one column', async () => {
        const card = await show(settings());
        await act(async () => { fireEvent.click(switchNamed(card, 'Push for Trade')); });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:set_preferences', { preferences: { push_trade: true } });
        expect(switchNamed(card, 'Push for Trade')).toHaveAttribute('aria-checked', 'true');
        expect(within(card).queryByRole('alert')).toBeNull();
    });

    it('a save that fails goes back and says why, in words', async () => {
        h.rpcAction.mockRejectedValue(refused('Your notification settings could not be saved. Try again.'));
        const card = await show(settings());
        await act(async () => { fireEvent.click(switchNamed(card, 'Push for Work waiting on me')); });
        expect(switchNamed(card, 'Push for Work waiting on me')).toHaveAttribute('aria-checked', 'true');
        expect(within(kindRow(card, 'Work waiting on me')).getByRole('alert'))
            .toHaveTextContent('Work waiting on me: Push was not changed. Your notification settings could not be saved. Try again.');
        // The next save of that switch clears the words.
        h.rpcAction.mockResolvedValue({ success: true });
        await act(async () => { fireEvent.click(switchNamed(card, 'Push for Work waiting on me')); });
        expect(switchNamed(card, 'Push for Work waiting on me')).toHaveAttribute('aria-checked', 'false');
        expect(within(card).queryByRole('alert')).toBeNull();
    });
});

describe('quiet hours', () => {
    it('in the stored zone, with both lines beside it', async () => {
        const card = await show(settings({ quietHours: { start: 22 * 60, end: 7 * 60 } }));
        expect(switchNamed(card, 'Quiet hours')).toHaveAttribute('aria-checked', 'true');
        expect(within(card).getByLabelText('From')).toHaveValue(String(22 * 60));
        expect(within(card).getByRole('option', { name: '22:00' })).toBeInTheDocument();
        expect(within(card).getByLabelText('To')).toHaveValue(String(7 * 60));
        expect(within(card).getByText('in London (GMT/BST)')).toBeInTheDocument();
        expect(within(card).getByText('Emergency messages ignore quiet hours.')).toBeInTheDocument();
        expect(within(card).getByText('Discord is not held.')).toBeInTheDocument();
    });

    it('with no stored zone: UTC (the hold\'s own fallback) until a change saves the browser\'s, named as Your details names it; a change sends the window and the browser\'s zone', async () => {
        h.rpcAction.mockResolvedValue({ success: true, quietHours: { start: 1320, end: 480 }, timezone: 'Europe/Paris', timezoneSaved: true });
        const card = await show(settings({ quietHours: { start: 1320, end: 420 }, timezone: null }));
        expect(within(card).getByText("in UTC until a change here saves your browser's time zone, Paris (CET/CEST)")).toBeInTheDocument();
        await act(async () => { fireEvent.change(within(card).getByLabelText('To'), { target: { value: '480' } }); });
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:set_quiet_hours', { window: { start: 1320, end: 480 }, browserTimeZone: 'Europe/Paris' });
        expect(within(card).getByText('in Paris (CET/CEST)')).toBeInTheDocument();
    });

    it('follows the session member\'s zone when Your details saves another on the same tab (the zone the hold reads), without a second read', async () => {
        h.currentUser = { ...member(), timezone: 'Europe/London' };
        h.read.mockResolvedValue(settings({ quietHours: { start: 1320, end: 420 } }));
        const { rerender } = render(<WhatReachesMeCard />);
        const card = screen.getByRole('region', { name: 'What reaches me' });
        await waitFor(() => expect(within(card).getByText('in London (GMT/BST)')).toBeInTheDocument());
        h.currentUser = { ...h.currentUser };
        rerender(<WhatReachesMeCard />);
        expect(within(card).getByText('in London (GMT/BST)')).toBeInTheDocument();
        // user:update_preferences re-reads the member: the session now carries the new zone.
        h.currentUser = { ...h.currentUser, timezone: 'America/New_York' };
        rerender(<WhatReachesMeCard />);
        expect(within(card).getByText('in New York (ET)')).toBeInTheDocument();
        expect(within(card).queryByText('in London (GMT/BST)')).toBeNull();
        // The zone cleared there: none stored, said as the read says it.
        h.currentUser = { ...h.currentUser, timezone: null };
        rerender(<WhatReachesMeCard />);
        expect(within(card).getByText("in UTC until a change here saves your browser's time zone, Paris (CET/CEST)")).toBeInTheDocument();
        expect(h.read).toHaveBeenCalledTimes(1);
    });

    it('off: turning it on sets 22:00 to 07:00; From and To move in quarter hours and never offer the other end', async () => {
        const card = await show(settings());
        expect(switchNamed(card, 'Quiet hours')).toHaveAttribute('aria-checked', 'false');
        expect(within(card).queryByLabelText('From')).toBeNull();
        await act(async () => { fireEvent.click(switchNamed(card, 'Quiet hours')); });
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:set_quiet_hours', { window: { start: 1320, end: 420 }, browserTimeZone: 'Europe/Paris' });
        const from = within(card).getByLabelText('From') as HTMLSelectElement;
        const minutes = [...from.options].map((o) => Number(o.value));
        expect(minutes).toHaveLength(95);
        expect(minutes.every((m) => m % 15 === 0)).toBe(true);
        expect(minutes).not.toContain(420);
    });

    it('a quiet-hours save that fails goes back and says why', async () => {
        h.rpcAction.mockRejectedValue(refused('Your quiet hours could not be saved. Try again.'));
        const card = await show(settings({ quietHours: { start: 1320, end: 420 } }));
        await act(async () => { fireEvent.click(switchNamed(card, 'Quiet hours')); });
        expect(switchNamed(card, 'Quiet hours')).toHaveAttribute('aria-checked', 'true');
        expect(within(card).getByRole('alert')).toHaveTextContent('Quiet hours were not changed. Your quiet hours could not be saved. Try again.');
    });
});

describe('honest: a read that failed is Unavailable, never the defaults', () => {
    it('the read failed: Unavailable in words, no switch, no Always, and Try again reads again', async () => {
        const card = await show(async () => { throw new Error('Failed to fetch state subset: notification_settings'); });
        expect(within(card).getByText('Unavailable')).toBeInTheDocument();
        expect(within(card).getByText('Your notification settings could not be read.')).toBeInTheDocument();
        expect(within(card).queryAllByRole('switch')).toEqual([]);
        expect(within(card).queryByText('Always')).toBeNull();
        h.read.mockImplementation(async () => settings());
        await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(switchNamed(card, 'Push for Trade')).toBeInTheDocument());
        expect(h.read).toHaveBeenCalledTimes(2);
    });

    it('an answer in a shape the card does not know is Unavailable too', async () => {
        const card = await show('not settings');
        expect(within(card).getByText('Your notification settings could not be read.')).toBeInTheDocument();
        expect(within(card).queryAllByRole('switch')).toEqual([]);
    });

    it('a part the read left out is could-not-tell, never its default: no push switches, no quiet-hours switch', async () => {
        const read = settings();
        delete read.kinds;
        delete read.quietHours;
        const card = await show(read);
        expect(within(card).getByText('What you chose for each kind could not be read.')).toBeInTheDocument();
        expect(within(card).getByText('Your quiet hours could not be read.')).toBeInTheDocument();
        expect(within(card).queryAllByRole('switch')).toEqual([]);
        expect(within(card).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('the kinds unread: the emergency row keeps its column heads above its Always cells, headed Category as 29f', async () => {
        const read = settings({ receivesEmergency: true });
        delete read.kinds;
        const card = await show(read);
        expect(within(card).getByText('What you chose for each kind could not be read.')).toBeInTheDocument();
        const heads = within(card).getByTestId('what-reaches-me-heads');
        expect([...heads.children].map((c) => c.textContent)).toEqual(['Category', 'Bell', 'Push']);
        expect(heads.compareDocumentPosition(kindRow(card, 'Emergency messages')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        cleanup();
        // Read whole: the same heads over every row.
        const whole = await show(settings({ receivesEmergency: true }));
        expect([...within(whole).getByTestId('what-reaches-me-heads').children].map((c) => c.textContent)).toEqual(['Category', 'Bell', 'Push']);
    });

    it('a stored zone that could not be read is said so, never UTC and never the browser\'s', async () => {
        const read = settings({ quietHours: { start: 1320, end: 420 } });
        delete read.timezone;
        const card = await show(read);
        expect(within(card).getByText('in your saved time zone, which could not be read')).toBeInTheDocument();
    });
});
