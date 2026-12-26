import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { OwnMemberProfile, User } from '../types';
import { projectProfile, type MemberProfileRow } from '../lib/memberProfile';
import { profilePatchPayload, profileRefusal } from '../hooks/useProfileActions';

// =============================================================================
// The member's profile editor. Driven through the Profile tab the me surface mounts. What
// bites.
//   - each text card saves ONLY its own keys, and only the ones that changed (a PATCH: an unsent
//     key is never written, so one card can never overwrite another's field);
//   - a switch takes effect when flipped and sends only its own key;
//   - a refusal shows the server's sentence, under the field and in the toast, without the
//     transport's "(ref: …)";
//   - over-length and a bad callsign are refused in words before any request, and the typed
//     value is never cut short;
//   - "See it as others do" draws only what a peer receives: never a hidden field's stored words,
//     never the offset while its switch is off.
// The RPC is the dispatcher boundary (`rpcAction`), so what is asserted is the payload the server
// would receive.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign(() => '', { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    rpcAction: vi.fn<(action: string, payload: unknown) => Promise<unknown>>(),
    addToast: vi.fn(),
    setActiveView: vi.fn(),
    currentUser: null as unknown,
}));

vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: [], dutyMode: 'availability', shiftFor: () => null, myShift: null }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } | null }) => <span data-testid="chip">{person?.name ?? ''}</span>,
    MemberAvatar: () => <span data-testid="avatar" />,
}));

const ProfileTab = (await import('../components/views/personnel/profile/ProfileTab')).default;

const NOW = new Date('2026-09-14T12:00:00Z');
const EMPTY_ROW: MemberProfileRow = {
    callsign: null, intro: null, intro_shown: false, week_days: null, week_note: null, week_shown: false, tz_shown: false,
};
const ownOf = (row: Partial<MemberProfileRow> = {}, timezone: string | null = 'Europe/London'): OwnMemberProfile =>
    projectProfile({ ...EMPTY_ROW, ...row }, { self: true, timezone, now: NOW });

const me = (extra: Partial<User> = {}): User => ({
    id: 7, discordId: 'd', name: 'Mira Vaunt', avatarUrl: '', rsiHandle: 'MiraVaunt', role: 'Member' as User['role'], roleId: 3,
    reputation: 0, isDuty: false, permissions: [], createdAt: '2025-03-01T00:00:00Z', timezone: 'Europe/London',
    rank: { id: 1, name: 'Chief Petty Officer', iconUrl: '', sortOrder: 1 },
    unit: { id: 4, name: '2nd Recovery Wing' },
    position: { id: 9, name: 'Quartermaster' },
    // Every position held (the profile draws the list).
    positions: [{ id: 9, name: 'Quartermaster' }],
    ...extra,
});

const lastPayload = (): unknown => h.rpcAction.mock.calls[h.rpcAction.mock.calls.length - 1]?.[1];
const card = (name: 'callsign' | 'intro' | 'week' | 'tz' | 'craft') => within(screen.getByTestId(`profile-card-${name}`));

function renderTab(own: OwnMemberProfile | null, extra: { onSaved?: () => void; onOpenSettings?: () => void } = {}) {
    const onSaved = extra.onSaved ?? vi.fn();
    const utils = render(<ProfileTab userId={7} isSelf profile={own} onSaved={onSaved} onOpenSettings={extra.onOpenSettings} />);
    return { ...utils, onSaved };
}

beforeEach(() => {
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue({});
    h.addToast.mockReset();
    h.setActiveView.mockReset();
    h.currentUser = me();
});

// No Save anywhere on the profile. A line sends on a pause of 800 ms, Enter or leaving it; a switch or a day as it is
// picked; each sends only its own key, once per pause, with no toast.
const leave = async (el: HTMLElement) => { await act(async () => { fireEvent.blur(el); }); };
const typeInto = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('each field saves only its own key (a PATCH), with no Save', () => {
    it('no Save button is drawn on any card', () => {
        renderTab(ownOf({ callsign: 'Magpie', intro: 'Hello there.' }));
        expect(within(screen.getByTestId('profile-editor')).queryAllByRole('button', { name: /^save/i })).toEqual([]);
    });

    it('the callsign sends { callsign } and nothing else when the field is left, with no success toast', async () => {
        const { onSaved } = renderTab(ownOf({ intro: 'Salvage and recovery.', intro_shown: true, week_days: 5 }));
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, '  Magpie  ');
        expect(h.rpcAction).not.toHaveBeenCalled();
        await leave(input);
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(h.rpcAction.mock.calls[0][0]).toBe('personnel:update_profile');
        expect(lastPayload()).toStrictEqual({ callsign: 'Magpie' });
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(h.addToast).not.toHaveBeenCalled();
        expect(card('callsign').getByRole('status')).toHaveTextContent('Saved just now');
    });

    it('Enter on a line sends it at once', async () => {
        renderTab(ownOf());
        const input = card('intro').getByLabelText('About you');
        typeInto(input, 'I fly salvage.');
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        expect(lastPayload()).toStrictEqual({ intro: 'I fly salvage.' });
    });

    it('the week note sends { weekNote } alone; a day sends { weekDays } alone as it is picked', async () => {
        renderTab(ownOf({ week_note: 'Evenings' }));
        await act(async () => { fireEvent.click(card('week').getByRole('button', { name: 'Monday: not marked' })); });
        expect(lastPayload()).toStrictEqual({ weekDays: 1 });
        const note = card('week').getByLabelText('Note');
        typeInto(note, 'Evenings, most weekends');
        await leave(note);
        expect(lastPayload()).toStrictEqual({ weekNote: 'Evenings, most weekends' });
        expect(h.rpcAction).toHaveBeenCalledTimes(2);
    });

    it('an emptied field is cleared with null, and "Remove" clears the callsign', async () => {
        renderTab(ownOf({ callsign: 'Magpie', intro: 'Hello there.' }));
        const intro = card('intro').getByLabelText('About you');
        typeInto(intro, '   ');
        await leave(intro);
        expect(lastPayload()).toStrictEqual({ intro: null });
        await act(async () => { fireEvent.click(card('callsign').getByRole('button', { name: 'Remove' })); });
        expect(lastPayload()).toStrictEqual({ callsign: null });
    });

    it('nothing changed: leaving the field sends nothing', async () => {
        renderTab(ownOf({ callsign: 'Magpie' }));
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, 'Magpie ');
        await leave(input);
        expect(h.rpcAction).not.toHaveBeenCalled();
    });

    it('the payload is rebuilt from the allowlist: no other member, no unknown key, no mistyped value', () => {
        const hostile = { callsign: 'Magpie', userId: 99, targetUserId: 99, organizationId: 'x', introShown: 'yes', weekDays: 1.5, tzShown: true } as unknown as Parameters<typeof profilePatchPayload>[0];
        expect(profilePatchPayload(hostile)).toStrictEqual({ callsign: 'Magpie', tzShown: true });
    });
});

describe('a line saves on a pause', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('typing then a pause of 800 ms sends exactly that column, once', async () => {
        renderTab(ownOf({ intro: 'Hello there.' }));
        const craft = within(screen.getByTestId('profile-card-craft')).getByLabelText('Craft');
        typeInto(craft, 'S');
        typeInto(craft, 'Salvage');
        await act(async () => { vi.advanceTimersByTime(799); });
        expect(h.rpcAction).not.toHaveBeenCalled();
        typeInto(craft, 'Salvage pilot');
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(lastPayload()).toStrictEqual({ craft: 'Salvage pilot' });
        await act(async () => { vi.advanceTimersByTime(5000); });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
    });

    it('closing the editor sends what waits (the unmount flush)', async () => {
        const { unmount } = renderTab(ownOf());
        typeInto(card('callsign').getByLabelText('Callsign'), 'Magpie');
        expect(h.rpcAction).not.toHaveBeenCalled();
        await act(async () => { unmount(); });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(lastPayload()).toStrictEqual({ callsign: 'Magpie' });
    });
});

describe('while a save is out', () => {
    it('words typed during the save are kept, and go next', async () => {
        let settle: (v: unknown) => void = () => {};
        h.rpcAction.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
        renderTab(ownOf());
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, 'Magpie');
        await leave(input);
        typeInto(input, 'Magpie Two');
        await leave(input);
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        await act(async () => { settle({}); });
        expect(input).toHaveValue('Magpie Two');
        expect(h.rpcAction).toHaveBeenCalledTimes(2);
        expect(lastPayload()).toStrictEqual({ callsign: 'Magpie Two' });
    });

    it('two switches flipped together each send their own key', async () => {
        let settle: (v: unknown) => void = () => {};
        h.rpcAction.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
        renderTab(ownOf());
        fireEvent.click(card('intro').getByRole('switch', { name: 'Show on my profile' }));
        await act(async () => { fireEvent.click(card('week').getByRole('switch', { name: 'Show on my profile' })); });
        await act(async () => { settle({}); });
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ introShown: true }, { weekShown: true }]);
    });
});

describe('a switch takes effect when flipped', () => {
    it('flipping the about switch sends { introShown: true } alone, with no Save and no toast, and refetches the record', async () => {
        const { onSaved } = renderTab(ownOf({ intro: 'Hello there.' }));
        const sw = card('intro').getByRole('switch', { name: 'Show on my profile' });
        expect(sw).toHaveAttribute('aria-checked', 'false');
        await act(async () => { fireEvent.click(sw); });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(lastPayload()).toStrictEqual({ introShown: true });
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(h.addToast).not.toHaveBeenCalled();
        // The saved state shows at once, before the refetch lands.
        expect(card('intro').getByRole('switch', { name: 'Show on my profile' })).toHaveAttribute('aria-checked', 'true');
    });

    it('the week and timezone switches send only their own key', async () => {
        renderTab(ownOf({ week_days: 1, week_shown: true }));
        await act(async () => { fireEvent.click(card('week').getByRole('switch', { name: 'Show on my profile' })); });
        expect(lastPayload()).toStrictEqual({ weekShown: false });
        await act(async () => { fireEvent.click(card('tz').getByRole('switch', { name: 'Show on my profile' })); });
        expect(lastPayload()).toStrictEqual({ tzShown: true });
    });

    it('a refused flip puts the switch back and says why beside it, with Try again', async () => {
        h.rpcAction.mockRejectedValueOnce(Object.assign(new Error('Your org is locked. (ref: r-1)'), { requestId: 'r-1', status: 500 }));
        renderTab(ownOf({ intro: 'Hello there.' }));
        await act(async () => { fireEvent.click(card('intro').getByRole('switch', { name: 'Show on my profile' })); });
        expect(card('intro').getByRole('switch', { name: 'Show on my profile' })).toHaveAttribute('aria-checked', 'false');
        expect(card('intro').getByRole('alert')).toHaveTextContent('Not saved. Your org is locked.');
        expect(card('intro').getByRole('alert')).not.toHaveTextContent('ref:');
        expect(h.addToast).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(card('intro').getByRole('button', { name: 'Try again' })); });
        expect(h.rpcAction).toHaveBeenCalledTimes(2);
        expect(lastPayload()).toStrictEqual({ introShown: true });
        expect(card('intro').getByRole('switch', { name: 'Show on my profile' })).toHaveAttribute('aria-checked', 'true');
    });
});

describe('the server refusal, in its own words', () => {
    it('"That callsign is taken." sits under the field with Try again, without the ref; the typed value is kept', async () => {
        h.rpcAction.mockRejectedValueOnce(Object.assign(new Error('That callsign is taken. (ref: abc-123)'), { requestId: 'abc-123', status: 500 }));
        const { onSaved } = renderTab(ownOf());
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, 'Magpie');
        await leave(input);
        expect(card('callsign').getByRole('alert')).toHaveTextContent('Not saved. That callsign is taken.');
        expect(card('callsign').getByRole('alert')).not.toHaveTextContent('ref:');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(onSaved).not.toHaveBeenCalled();
        expect(input).toHaveValue('Magpie');
        await act(async () => { fireEvent.click(card('callsign').getByRole('button', { name: 'Try again' })); });
        expect(h.rpcAction).toHaveBeenCalledTimes(2);
        expect(lastPayload()).toStrictEqual({ callsign: 'Magpie' });
        expect(card('callsign').queryByRole('alert')).toBeNull();
    });

    it('a renderable refusal (a code and its sentence) is shown exactly as written', () => {
        const err = Object.assign(new Error('That word is reserved. (ref: q)'), { code: 'CALLSIGN_RESERVED', requestId: 'q', body: { message: 'That word is reserved.' } });
        expect(profileRefusal(err)).toStrictEqual({ message: 'That word is reserved.' });
        expect(profileRefusal(undefined)).toStrictEqual({ message: 'Try again.' });
    });
});

describe('refused in words before any request; never cut short', () => {
    it('a 25-character callsign keeps all 25 characters, says the rule and is never sent', async () => {
        renderTab(ownOf());
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, 'A'.repeat(25));
        expect(input).toHaveValue('A'.repeat(25));
        expect(card('callsign').getByRole('alert')).toHaveTextContent('2 to 24 letters or numbers.');
        await leave(input);
        expect(h.rpcAction).not.toHaveBeenCalled();
    });

    it('a reserved word is refused as reserved', () => {
        renderTab(ownOf());
        typeInto(card('callsign').getByLabelText('Callsign'), 'Dis-patch');
        expect(card('callsign').getByRole('alert')).toHaveTextContent('That word is reserved.');
    });

    it('161 characters of intro and 41 of note are refused with their counts, and kept', async () => {
        renderTab(ownOf());
        const intro = card('intro').getByLabelText('About you');
        typeInto(intro, 'x'.repeat(161));
        expect(intro).toHaveValue('x'.repeat(161));
        expect(card('intro').getByRole('alert')).toHaveTextContent('161 of 160 characters.');
        const note = card('week').getByLabelText('Note');
        typeInto(note, 'y'.repeat(41));
        expect(card('week').getByRole('alert')).toHaveTextContent('41 of 40 characters.');
        await leave(intro);
        await leave(note);
        expect(h.rpcAction).not.toHaveBeenCalled();
        // 160 exactly is fine.
        typeInto(intro, 'x'.repeat(160));
        expect(card('intro').queryByRole('alert')).toBeNull();
        await leave(intro);
        expect(lastPayload()).toStrictEqual({ intro: 'x'.repeat(160) });
    });
});

describe('"See it as others do" draws only what a peer receives', () => {
    it('a hidden intro and a hidden offset stay out of the preview; shown ones appear', async () => {
        const { rerender, onSaved } = renderTab(ownOf({ callsign: 'Magpie', intro: 'secret words', intro_shown: false, tz_shown: false }));
        fireEvent.click(screen.getByRole('button', { name: 'See it as others do' }));
        expect(screen.getByRole('button', { name: 'See it as others do' })).toHaveAttribute('aria-pressed', 'true');
        const preview = screen.getByTestId('member-profile');
        expect(preview).not.toHaveTextContent('secret words');
        expect(preview).not.toHaveTextContent(/UTC/);
        expect(within(preview).getByTestId('profile-callsign')).toHaveTextContent('Magpie');
        expect(screen.queryByTestId('profile-editor')).toBeNull();

        rerender(<ProfileTab userId={7} isSelf profile={ownOf({ callsign: 'Magpie', intro: 'secret words', intro_shown: true, tz_shown: true })} onSaved={onSaved} />);
        const shown = screen.getByTestId('member-profile');
        expect(shown).toHaveTextContent('secret words');
        expect(shown).toHaveTextContent(/UTC\+1|UTC/);
    });
});

describe('the org half and the way to Settings', () => {
    it('SET BY THE ORG names the rank, unit and position with their owners; Change opens Settings', () => {
        const onOpenSettings = vi.fn();
        renderTab(ownOf(), { onOpenSettings });
        expect(screen.getByText('Chief Petty Officer')).toBeInTheDocument();
        expect(screen.getByText('2nd Recovery Wing')).toBeInTheDocument();
        expect(screen.getByText('Quartermaster')).toBeInTheDocument();
        expect(screen.getByText('@MiraVaunt')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Change RSI handle' }));
        expect(onOpenSettings).toHaveBeenCalledTimes(1);
    });

    it('without a mount handler, Change goes to the Settings page', () => {
        renderTab(ownOf());
        fireEvent.click(screen.getByRole('button', { name: 'Change RSI handle' }));
        expect(h.setActiveView).toHaveBeenCalledWith('profile');
    });

    it('a member with no app timezone is told where to set it, in one line whose "Settings" is the way there', () => {
        h.currentUser = me({ timezone: null });
        const onOpenSettings = vi.fn();
        renderTab(ownOf({}, null), { onOpenSettings });
        // One sentence, not a sentence and then a second control that says it again.
        expect(card('tz').getByTestId('profile-tz-missing')).toHaveTextContent(/^Set your app timezone in Settings\.$/);
        expect(card('tz').queryByRole('button', { name: /open settings/i })).toBeNull();
        fireEvent.click(card('tz').getByRole('button', { name: 'Settings' }));
        expect(onOpenSettings).toHaveBeenCalledTimes(1);
        expect(card('tz').queryByTestId('profile-offset')).toBeNull();
    });

    it('a member with one sees their offset (the zone itself never shows)', () => {
        renderTab(ownOf());
        expect(card('tz').getByTestId('profile-offset')).toHaveTextContent(/^UTC(\+1)?$/);
        expect(screen.queryByText(/Europe\/London/)).toBeNull();
    });
});

describe('the self profile that did not load', () => {
    it('says so and retries through the record refetch — never an empty editor', () => {
        const { onSaved } = renderTab(null);
        expect(screen.getByTestId('profile-unavailable')).toHaveTextContent("Couldn't read this section.");
        expect(screen.queryByTestId('profile-editor')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(onSaved).toHaveBeenCalledTimes(1);
    });
});

// Languages and craft: two more offered fields, each with its own Show switch, each card saving only its own key, and
// on the profile others see only while shown (hidden and empty are the same bytes).
describe('Languages and craft', () => {
    const langs = () => within(screen.getByTestId('profile-card-languages'));
    const craft = () => within(screen.getByTestId('profile-card-craft'));

    it('the languages field sends the list as typed, trimmed and blanks dropped, and nothing else', async () => {
        renderTab(ownOf({ intro: 'Hello there.', craft: 'Salvage', craft_shown: true }));
        const field = langs().getByLabelText('Languages');
        typeInto(field, ' English, , German ');
        await leave(field);
        expect(lastPayload()).toStrictEqual({ languages: ['English', 'German'] });
    });

    it('a language twice (case aside) is refused in words before any request; an emptied list is cleared with null', async () => {
        renderTab(ownOf({ languages: ['English'] }));
        const field = langs().getByLabelText('Languages');
        typeInto(field, 'English, english');
        expect(langs().getByText('List each language once.')).toBeInTheDocument();
        await leave(field);
        expect(h.rpcAction).not.toHaveBeenCalled();
        typeInto(field, '  ');
        await leave(field);
        expect(lastPayload()).toStrictEqual({ languages: null });
    });

    it('each Show switch sends only its own key; the craft field only { craft }', async () => {
        renderTab(ownOf({ languages: ['English'], craft: 'Salvage' }));
        await act(async () => { fireEvent.click(langs().getByRole('switch', { name: 'Show on my profile' })); });
        expect(lastPayload()).toStrictEqual({ languagesShown: true });
        await act(async () => { fireEvent.click(craft().getByRole('switch', { name: 'Show on my profile' })); });
        expect(lastPayload()).toStrictEqual({ craftShown: true });
        const field = craft().getByLabelText('Craft');
        typeInto(field, '  Salvage pilot  ');
        await leave(field);
        expect(lastPayload()).toStrictEqual({ craft: 'Salvage pilot' });
    });

    it('others see them only while shown', () => {
        const v = renderTab(ownOf({ languages: ['English', 'German'], craft: 'Salvage pilot' }));
        fireEvent.click(screen.getByRole('button', { name: 'See it as others do' }));
        expect(screen.queryByTestId('profile-languages')).toBeNull();
        expect(screen.queryByTestId('profile-craft')).toBeNull();
        v.unmount();
        renderTab(ownOf({ languages: ['English', 'German'], languages_shown: true, craft: 'Salvage pilot', craft_shown: true }));
        fireEvent.click(screen.getByRole('button', { name: 'See it as others do' }));
        expect(within(screen.getByTestId('profile-languages')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['English', 'German']);
        expect(screen.getByTestId('profile-craft')).toHaveTextContent('Salvage pilot');
    });

    it('the payload carries the new keys only with their own types', () => {
        const hostile = { languages: ['English', 3], languagesShown: 'yes', craft: 'Medic', craftShown: false } as unknown as Parameters<typeof profilePatchPayload>[0];
        expect(profilePatchPayload(hostile)).toStrictEqual({ craft: 'Medic', craftShown: false });
        expect(profilePatchPayload({ languages: ['English'], languagesShown: true })).toStrictEqual({ languages: ['English'], languagesShown: true });
    });
});

// Review fixes. Outside act(), React draws the profile's answer (the tab's saved state) and the field's settled save in ONE
// render, as the browser does; act() splits them into two and hid the first of these.
describe('a save landing while the box holds words refused here (browser scheduling, no act)', () => {
    const tick = () => new Promise((r) => setTimeout(r, 30));
    const pending = () => {
        const out: { settle: (v: unknown) => void; refuse: (e: unknown) => void } = { settle: () => {}, refuse: () => {} };
        h.rpcAction.mockImplementationOnce(() => new Promise((resolve, reject) => { out.settle = resolve; out.refuse = reject; }));
        return out;
    };
    beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false; });
    afterEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });

    it('a callsign retyped to one letter while the save is out is kept when the save lands', async () => {
        const write = pending();
        renderTab(ownOf());
        await tick();
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, 'Magpie');
        await tick();
        fireEvent.blur(input);
        await tick();
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        typeInto(input, 'K');
        await tick();
        expect(card('callsign').getByRole('alert')).toHaveTextContent('2 to 24');
        write.settle({});
        await tick();
        expect(input).toHaveValue('K');
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
    });

    it('an over-length paste into About you while the save is out is kept when the save lands', async () => {
        const write = pending();
        renderTab(ownOf());
        await tick();
        const intro = card('intro').getByLabelText('About you');
        typeInto(intro, 'Hello');
        await tick();
        fireEvent.blur(intro);
        await tick();
        const pasted = 'Hello. ' + 'x'.repeat(170);
        typeInto(intro, pasted);
        await tick();
        write.settle({});
        await tick();
        expect(intro).toHaveValue(pasted);
        expect(card('intro').getByRole('alert')).toHaveTextContent('177 of 160 characters.');
    });

    it('words typed and saved still give way to a new read that says them differently', async () => {
        const write = pending();
        const { rerender } = renderTab(ownOf());
        await tick();
        const intro = card('intro').getByLabelText('About you');
        typeInto(intro, 'Hello');
        await tick();
        fireEvent.blur(intro);
        await tick();
        write.settle({});
        await tick();
        rerender(<ProfileTab userId={7} isSelf profile={ownOf({ intro: 'Hello, pilots.' })} onSaved={vi.fn()} />);
        await tick();
        expect(intro).toHaveValue('Hello, pilots.');
    });

    it('while the box holds words refused here, Try again is not offered (it would send the older words)', async () => {
        const write = pending();
        renderTab(ownOf());
        await tick();
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, 'Magpie');
        await tick();
        fireEvent.blur(input);
        await tick();
        write.refuse(Object.assign(new Error('That callsign is taken. (ref: r-2)'), { requestId: 'r-2', status: 500 }));
        await tick();
        expect(card('callsign').getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        typeInto(input, 'K');
        await tick();
        expect(card('callsign').queryByRole('button', { name: 'Try again' })).toBeNull();
        typeInto(input, 'Magpie');
        await tick();
        expect(card('callsign').getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });
});

describe('one profile write at a time', () => {
    it('About you and its switch pressed at once: the switch goes only after the words have landed', async () => {
        let settle: (v: unknown) => void = () => {};
        h.rpcAction.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
        renderTab(ownOf());
        const intro = card('intro').getByLabelText('About you');
        typeInto(intro, 'I fly salvage.');
        await leave(intro);
        await act(async () => { fireEvent.click(card('intro').getByRole('switch', { name: 'Show on my profile' })); });
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ intro: 'I fly salvage.' }]);
        expect(card('intro').getByRole('switch', { name: 'Show on my profile' })).toHaveAttribute('aria-checked', 'true');
        await act(async () => { settle({}); });
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ intro: 'I fly salvage.' }, { introShown: true }]);
        expect(card('intro').getByRole('switch', { name: 'Show on my profile' })).toHaveAttribute('aria-checked', 'true');
    });

    it('a refused write never holds up the next field\'s', async () => {
        let refuse: (e: unknown) => void = () => {};
        h.rpcAction.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
        renderTab(ownOf());
        const input = card('callsign').getByLabelText('Callsign');
        typeInto(input, 'Magpie');
        await leave(input);
        await act(async () => { fireEvent.click(card('week').getByRole('switch', { name: 'Show on my profile' })); });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        await act(async () => { refuse(Object.assign(new Error('That callsign is taken. (ref: r-3)'), { requestId: 'r-3', status: 500 })); });
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ callsign: 'Magpie' }, { weekShown: true }]);
        expect(card('callsign').getByRole('alert')).toHaveTextContent('Not saved. That callsign is taken.');
        expect(card('week').getByRole('switch', { name: 'Show on my profile' })).toHaveAttribute('aria-checked', 'true');
    });
});

// The record read a landed save starts (MeView: onSaved = the record's retry) can land between two chained writes. The
// later write's answer is then held over the profile the tab shows NOW, never the one it showed when the field queued.
describe('a record read landing between two chained writes', () => {
    const reads = { count: 0, replace: null as null | ((p: OwnMemberProfile) => void) };
    function RereadHarness({ initial }: { initial: OwnMemberProfile }) {
        const [profile, setProfile] = React.useState<OwnMemberProfile>(initial);
        reads.replace = setProfile;
        return <ProfileTab userId={7} isSelf profile={profile} onSaved={() => { reads.count += 1; }} />;
    }
    const held = () => {
        const out: { settle: (v: unknown) => void } = { settle: () => {} };
        h.rpcAction.mockImplementationOnce(() => new Promise((resolve) => { out.settle = resolve; }));
        return out;
    };
    const reread = async (p: OwnMemberProfile) => { await act(async () => { reads.replace!(p); }); };
    beforeEach(() => { reads.count = 0; reads.replace = null; });

    it('About you then its switch: the switch stays on after its write lands behind the read', async () => {
        const w1 = held();
        const w2 = held();
        render(<RereadHarness initial={ownOf()} />);
        const intro = card('intro').getByLabelText('About you');
        typeInto(intro, 'I fly salvage.');
        await leave(intro);
        await act(async () => { fireEvent.click(card('intro').getByRole('switch', { name: 'Show on my profile' })); });
        await act(async () => { w1.settle(ownOf({ intro: 'I fly salvage.' })); });
        expect(reads.count).toBe(1);
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ intro: 'I fly salvage.' }, { introShown: true }]);
        await reread(ownOf({ intro: 'I fly salvage.' }));
        await act(async () => { w2.settle(ownOf({ intro: 'I fly salvage.', intro_shown: true })); });
        expect(reads.count).toBe(2);
        expect(card('intro').getByRole('switch', { name: 'Show on my profile' })).toHaveAttribute('aria-checked', 'true');
    });

    it('a day picked behind the callsign: the day stays marked after its write lands behind the read', async () => {
        const w1 = held();
        const w2 = held();
        render(<RereadHarness initial={ownOf()} />);
        const cs = card('callsign').getByLabelText('Callsign');
        typeInto(cs, 'Magpie');
        await leave(cs);
        await act(async () => { fireEvent.click(card('week').getByRole('button', { name: 'Monday: not marked' })); });
        await act(async () => { w1.settle(ownOf({ callsign: 'Magpie' })); });
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ callsign: 'Magpie' }, { weekDays: 1 }]);
        await reread(ownOf({ callsign: 'Magpie' }));
        await act(async () => { w2.settle(ownOf({ callsign: 'Magpie', week_days: 1 })); });
        expect(card('week').queryByRole('button', { name: 'Monday: not marked' })).toBeNull();
    });

    it('About you saved behind the callsign, then emptied at once: { intro: null } is sent and the box stays empty', async () => {
        const w1 = held();
        const w2 = held();
        render(<RereadHarness initial={ownOf()} />);
        const cs = card('callsign').getByLabelText('Callsign');
        typeInto(cs, 'Magpie');
        await leave(cs);
        const intro = card('intro').getByLabelText('About you');
        typeInto(intro, 'I fly salvage.');
        await leave(intro);
        await act(async () => { w1.settle(ownOf({ callsign: 'Magpie' })); });
        await reread(ownOf({ callsign: 'Magpie' }));
        await act(async () => { w2.settle(ownOf({ callsign: 'Magpie', intro: 'I fly salvage.' })); });
        expect(card('intro').getByRole('status')).toHaveTextContent('Saved just now');
        typeInto(intro, '');
        await leave(intro);
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ callsign: 'Magpie' }, { intro: 'I fly salvage.' }, { intro: null }]);
        await reread(ownOf({ callsign: 'Magpie' }));
        expect((intro as HTMLInputElement).value).toBe('');
    });
});

describe('a read started before a save and landing after it (the record source numbers its reads)', () => {
    const src = { asked: 0, land: null as null | ((p: OwnMemberProfile, seq: number) => void) };
    function NumberedHarness({ initial }: { initial: OwnMemberProfile }) {
        const [read, setRead] = React.useState({ profile: initial, seq: 0 });
        src.land = (profile, seq) => setRead({ profile, seq });
        return <ProfileTab userId={7} isSelf profile={read.profile} readSeq={read.seq} onSaved={() => { src.asked += 1; return src.asked; }} />;
    }
    beforeEach(() => { src.asked = 0; src.land = null; });

    it('never puts the old words back: each save holds until the read it asked for lands, and a later read shows', async () => {
        render(<NumberedHarness initial={ownOf()} />);
        const intro = card('intro').getByLabelText('About you') as HTMLInputElement;
        h.rpcAction.mockResolvedValueOnce(ownOf({ intro: 'I fly salvage.' }));
        typeInto(intro, 'I fly salvage.');
        await leave(intro);
        h.rpcAction.mockResolvedValueOnce(ownOf());
        typeInto(intro, '');
        await leave(intro);
        expect(h.rpcAction.mock.calls.map((c) => c[1])).toStrictEqual([{ intro: 'I fly salvage.' }, { intro: null }]);
        expect(src.asked).toBe(2);
        // Read 1, asked after the first save and before the second, lands after the second.
        await act(async () => { src.land!(ownOf({ intro: 'I fly salvage.' }), 1); });
        expect(intro.value).toBe('');
        await act(async () => { src.land!(ownOf(), 2); });
        expect(intro.value).toBe('');
        await act(async () => { src.land!(ownOf({ intro: 'Written on another device.' }), 3); });
        expect(intro.value).toBe('Written on another device.');
    });
});
