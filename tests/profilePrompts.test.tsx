import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { OwnMemberProfile, User } from '../types';
import { encodeWeek, projectProfile, type MemberProfileRow } from '../lib/memberProfile';
import SelfProfilePrompts from '../components/views/personnel/profile/SelfProfilePrompts';

// =============================================================================
// The new member's three prompts. "Add a callsign" · "Add a line about you" · "Mark your usual
// days": one tap takes the member to that field, a prompt goes once its field is SAVED (a draft
// answers nothing), the row goes with the last one, and only the member themselves ever sees
// them.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign(() => '', { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    rpcAction: vi.fn<(action: string, payload: unknown) => Promise<unknown>>(),
    currentUser: null as unknown,
}));

vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: [h.currentUser], dutyMode: 'off', shiftFor: () => null, myShift: null }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: () => null, MemberAvatar: () => null }));

const ProfileTab = (await import('../components/views/personnel/profile/ProfileTab')).default;

const NOW = new Date('2026-09-14T12:00:00Z');
const EMPTY_ROW: MemberProfileRow = {
    callsign: null, intro: null, intro_shown: false, week_days: null, week_note: null, week_shown: false, tz_shown: false,
};
const ownOf = (row: Partial<MemberProfileRow> = {}): OwnMemberProfile =>
    projectProfile({ ...EMPTY_ROW, ...row }, { self: true, timezone: 'UTC', now: NOW });

const PROMPTS = ['Add a callsign', 'Add a line about you', 'Mark your usual days'];
const promptNames = () => {
    const row = screen.queryByTestId('profile-prompts');
    return row ? within(row).getAllByRole('button').map((b) => b.textContent) : [];
};

beforeEach(() => {
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue({});
    h.currentUser = { id: 7, name: 'Teodor Vance', rsiHandle: 'TVance', avatarUrl: '', createdAt: '2026-09-12T00:00:00Z' } as User;
});

describe('which prompts show', () => {
    it('a brand-new member sees all three, in order', () => {
        render(<SelfProfilePrompts own={ownOf()} onPick={vi.fn()} />);
        expect(promptNames()).toStrictEqual(PROMPTS);
    });

    it('each goes once its field is stored — whether or not it is shown', () => {
        render(<SelfProfilePrompts own={ownOf({ callsign: 'Magpie' })} onPick={vi.fn()} />);
        expect(promptNames()).toStrictEqual(['Add a line about you', 'Mark your usual days']);
    });

    it('a hidden intro still answers its prompt; a week note alone answers the days', () => {
        render(<SelfProfilePrompts own={ownOf({ intro: 'Salvage.', intro_shown: false, week_note: 'Evenings' })} onPick={vi.fn()} />);
        expect(promptNames()).toStrictEqual(['Add a callsign']);
    });

    it('marked days answer the week prompt', () => {
        render(<SelfProfilePrompts own={ownOf({ week_days: encodeWeek([0, 0, 0, 0, 1, 1, 0]) })} onPick={vi.fn()} />);
        expect(promptNames()).toStrictEqual(['Add a callsign', 'Add a line about you']);
    });

    it('with all three answered the row is gone', () => {
        render(<SelfProfilePrompts own={ownOf({ callsign: 'Magpie', intro: 'Salvage.', week_days: 1 })} onPick={vi.fn()} />);
        expect(screen.queryByTestId('profile-prompts')).toBeNull();
    });

    it('a tap names the field it answers', () => {
        const onPick = vi.fn();
        render(<SelfProfilePrompts own={ownOf()} onPick={onPick} />);
        PROMPTS.forEach((p) => fireEvent.click(screen.getByRole('button', { name: p })));
        expect(onPick.mock.calls.map((c) => c[0])).toStrictEqual(['callsign', 'intro', 'week']);
    });
});

describe('on the Profile tab', () => {
    it('one tap puts the member in the field: the callsign, the intro, Monday', () => {
        render(<ProfileTab userId={7} isSelf profile={ownOf()} onSaved={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Add a callsign' }));
        expect(document.activeElement).toBe(screen.getByLabelText('Callsign'));
        fireEvent.click(screen.getByRole('button', { name: 'Add a line about you' }));
        expect(document.activeElement).toBe(screen.getByLabelText('About you'));
        fireEvent.click(screen.getByRole('button', { name: 'Mark your usual days' }));
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Monday: not marked' }));
    });

    it('a draft answers nothing; the save (leaving the field) does', async () => {
        render(<ProfileTab userId={7} isSelf profile={ownOf()} onSaved={vi.fn()} />);
        fireEvent.change(screen.getByLabelText('Callsign'), { target: { value: 'Magpie' } });
        expect(promptNames()).toContain('Add a callsign');
        await act(async () => {
            fireEvent.blur(screen.getByLabelText('Callsign'));
        });
        expect(promptNames()).toStrictEqual(['Add a line about you', 'Mark your usual days']);
    });

    it('never on somebody else\'s profile', () => {
        render(<ProfileTab userId={7} isSelf={false} profile={null} onSaved={vi.fn()} />);
        expect(screen.queryByTestId('profile-prompts')).toBeNull();
        PROMPTS.forEach((p) => expect(screen.queryByText(p)).toBeNull());
    });

    it('never in the "See it as others do" preview', () => {
        render(<ProfileTab userId={7} isSelf profile={ownOf()} onSaved={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'See it as others do' }));
        expect(screen.queryByTestId('profile-prompts')).toBeNull();
    });
});
