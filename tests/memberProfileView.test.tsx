import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { DutyShiftWire, MemberProfileView, User } from '../types';
import { encodeWeek, projectProfile, type MemberProfileRow } from '../lib/memberProfile';
import type { FormatPrefs } from '../lib/time';

// =============================================================================
// A member's profile as the org sees it. What bites.
//   - a block with nothing in it is not drawn (no heading, no zero, no gap);
//   - a hidden field and an empty one render the SAME bytes (the server projects both to the
//     same view; the viewer draws only the view keys, so it cannot tell them apart either);
//   - the offset appears only when the view carries it — never computed from anything else;
//   - the duty line is the shift's own words, and nothing when there is no shift or duty is off;
//   - the person is rebuilt literally: a score, a note or a clearance on the source never renders.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign(() => '', { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    allUsers: [] as unknown[],
    dutyMode: 'availability' as 'off' | 'availability',
    shift: null as unknown,
}));

vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Viewer', timezone: 'UTC' } }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: h.allUsers, dutyMode: h.dutyMode, shiftFor: () => h.shift, myShift: null }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } | null }) => <span data-testid="chip">{person?.name ?? ''}</span>,
    MemberAvatar: () => <span data-testid="avatar" />,
}));

const MemberProfile = (await import('../components/views/personnel/profile/MemberProfile')).default;
const ProfileTab = (await import('../components/views/personnel/profile/ProfileTab')).default;
const { personFromRecord, personFromUser } = await import('../components/views/personnel/profile/profileModel');

const NOW = new Date('2026-09-14T21:00:00Z');
const PREFS: FormatPrefs = { timezone: 'UTC', dateFormat: 'iso_24h' };
const EMPTY_ROW: MemberProfileRow = {
    callsign: null, intro: null, intro_shown: false, week_days: null, week_note: null, week_shown: false, tz_shown: false,
};
const othersView = (row: Partial<MemberProfileRow>, timezone: string | null = 'Europe/London'): MemberProfileView | null =>
    projectProfile({ ...EMPTY_ROW, ...row }, { self: false, timezone, now: NOW });

const mireille = (extra: Partial<User> = {}): User => ({
    id: 42, discordId: 'd-42', name: 'Mireille Okonkwo', avatarUrl: '', rsiHandle: 'Okonkwo_M', role: 'Member' as User['role'], roleId: 3,
    reputation: 1240, isDuty: false, permissions: ['admin:access'], createdAt: '2021-07-14T00:00:00Z',
    adminNotes: 'staff only words', personnelNotes: 'more staff words',
    clearanceLevel: { id: 5, name: 'SECRET', level: 4 } as User['clearanceLevel'],
    rank: { id: 1, name: 'Chief Petty Officer', iconUrl: '', sortOrder: 1 },
    unit: { id: 4, name: '2nd Recovery Wing' },
    position: { id: 9, name: 'Quartermaster' },
    ...extra,
});

const shiftOf = (extra: Partial<DutyShiftWire> = {}): DutyShiftWire => ({
    id: 's1', userId: 42, capability: 'Salvage',
    startedAt: '2026-09-14T20:00:00Z', endsAt: '2026-09-14T23:00:00Z', toppedUpAt: null, endedAt: null, endedReason: null,
    clearedBy: null, state: 'available', ...extra,
});

const headings = () => screen.queryAllByRole('heading').map((el) => el.textContent);
// React's useId counter moves between two renders; the bytes compared are everything else.
const bytes = (html: string) => html.replace(/_r_[0-9a-z]+_/g, '<id>');

beforeEach(() => {
    h.allUsers = [];
    h.dutyMode = 'availability';
    h.shift = null;
});

describe('absent blocks are not drawn', () => {
    it('a member who filled in nothing and holds nothing: the header, and nothing else', () => {
        render(<MemberProfile person={personFromUser(mireille())} profile={null} shift={null} now={NOW.getTime()} prefs={PREFS} />);
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Mireille Okonkwo');
        expect(headings()).toStrictEqual(['Mireille Okonkwo']);
        expect(screen.getByTestId('member-profile')).not.toHaveTextContent(/\b0\b/);
        expect(screen.queryByTestId('profile-duty')).toBeNull();
        expect(screen.queryByTestId('profile-callsign')).toBeNull();
    });

    it('the rank wears its insignia, an org\'s own upload and a default one alike', () => {
        for (const iconUrl of ['https://cdn.example.org/lt.webp', '/media/rank-2.png']) {
            render(<MemberProfile person={personFromUser(mireille({ rank: { id: 3, name: 'Lieutenant', iconUrl, sortOrder: 1 } }))} profile={null} shift={null} now={NOW.getTime()} prefs={PREFS} />);
            expect(screen.getByTestId('member-profile').querySelector('[data-rank-insignia] img')).toHaveAttribute('src', iconUrl);
            cleanup();
        }
    });

    it('each block draws only when it has something', () => {
        const person = personFromUser(mireille({
            specializations: [{ id: 1, name: 'Salvage' }],
            certifications: [{ id: 2, name: 'Reclaimer operator', awardedAt: '2025-03-10T00:00:00Z' }],
            commendations: [
                { id: 3, name: 'Recovery Star', reason: 'Pulled the Hull C out of the belt under fire.', awardedAt: '2026-06-01T00:00:00Z', awardedBy: mireille({ id: 8, name: 'Tess Aldren' }) },
                { id: 4, name: 'Lifeline', reason: 'Medevac.', awardedAt: '2025-03-02T00:00:00Z' },
                { id: 5, name: 'Old one', awardedAt: '2025-05-02T00:00:00Z' },
            ],
        }));
        const profile = othersView({ callsign: 'Magpie', intro: 'Salvage and recovery.', intro_shown: true, week_days: encodeWeek([0, 1, 1, 0, 1, 2, 0]), week_note: 'Evenings', week_shown: true, tz_shown: true }, 'UTC');
        render(<MemberProfile person={person} profile={profile} shift={null} now={NOW.getTime()} prefs={PREFS} />);
        expect(headings()).toStrictEqual(['Mireille Okonkwo', 'About', 'Specialisations', 'Certificates', 'Usual week', 'Commendations']);
        expect(screen.getByText('Salvage and recovery.')).toHaveClass('font-serif');
        expect(screen.getByTestId('profile-callsign')).toHaveTextContent('Magpie');
        expect(screen.getByRole('list', { name: 'Usual week' })).toHaveTextContent('Saturday: sometimes');
        expect(screen.getByText('Evenings · UTC')).toBeInTheDocument();
        const commendations = screen.getByRole('region', { name: 'Commendations' });
        expect(commendations).toHaveTextContent('3 commendations · since Mar 2025');
        // The latest citation, in the serif, with who wrote it.
        expect(within(commendations).getByText('Pulled the Hull C out of the belt under fire.')).toHaveClass('font-serif');
        expect(within(commendations).getByTestId('chip')).toHaveTextContent('Tess Aldren');
    });
});

describe('hidden and empty are the same bytes', () => {
    it('a profile hidden in full and one never filled in render identically', () => {
        h.allUsers = [mireille()];
        const hidden = othersView({ intro: 'private words', intro_shown: false, week_days: encodeWeek([1, 1, 1, 1, 1, 0, 0]), week_note: 'Nights', week_shown: false, tz_shown: false });
        const empty = othersView({ intro_shown: true, week_shown: true, tz_shown: true }, null);
        expect(hidden).toBeNull();
        expect(empty).toBeNull();
        const a = render(<ProfileTab userId={42} isSelf={false} profile={hidden} onSaved={vi.fn()} />);
        const htmlA = bytes(a.container.innerHTML);
        a.unmount();
        const b = render(<ProfileTab userId={42} isSelf={false} profile={empty} onSaved={vi.fn()} />);
        expect(bytes(b.container.innerHTML)).toBe(htmlA);
        expect(htmlA).not.toContain('private words');
        expect(htmlA).not.toContain('Nights');
    });

    it('what is hidden cannot change the page: two members who hid different words look the same', () => {
        h.allUsers = [mireille()];
        const shownWeek = { week_days: encodeWeek([1, 0, 0, 0, 0, 0, 0]), week_shown: true };
        const one = render(<ProfileTab userId={42} isSelf={false} profile={othersView({ ...shownWeek, intro: 'first secret', intro_shown: false })} onSaved={vi.fn()} />);
        const htmlOne = bytes(one.container.innerHTML);
        one.unmount();
        const two = render(<ProfileTab userId={42} isSelf={false} profile={othersView({ ...shownWeek, intro: 'second secret', intro_shown: false })} onSaved={vi.fn()} />);
        expect(bytes(two.container.innerHTML)).toBe(htmlOne);
    });

    it('handed the member\'s own profile by mistake, another viewer still sees only the view keys', () => {
        h.allUsers = [mireille()];
        const own = projectProfile({ ...EMPTY_ROW, intro: 'hidden intro', intro_shown: false, week_note: 'hidden note', week_shown: false }, { self: true, timezone: 'UTC', now: NOW });
        const { container } = render(<ProfileTab userId={42} isSelf={false} profile={own} onSaved={vi.fn()} />);
        expect(container.innerHTML).not.toContain('hidden intro');
        expect(container.innerHTML).not.toContain('hidden note');
        expect(container.innerHTML).not.toMatch(/UTC/);
    });
});

describe('the offset only when the view carries it', () => {
    it('no utcOffset in the view: the week line is the note alone', () => {
        render(<MemberProfile person={null} profile={{ week: { days: [1, 0, 0, 0, 0, 0, 0], note: 'Evenings' } }} shift={null} now={NOW.getTime()} prefs={PREFS} />);
        expect(screen.getByText('Evenings')).toBeInTheDocument();
        expect(screen.getByTestId('member-profile')).not.toHaveTextContent(/UTC/);
    });

    it('the offset alone is a Timezone block', () => {
        render(<MemberProfile person={null} profile={{ utcOffset: 'UTC+5:45' }} shift={null} now={NOW.getTime()} prefs={PREFS} />);
        expect(screen.getByRole('heading', { name: 'Timezone' })).toBeInTheDocument();
        expect(screen.getByText('UTC+5:45')).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'Usual week' })).toBeNull();
    });

    it('a member with the switch on and no app timezone shows no offset (the server sent none)', () => {
        expect(othersView({ tz_shown: true }, null)).toBeNull();
        expect(othersView({ tz_shown: true, callsign: 'Magpie' }, null)).toStrictEqual({ callsign: 'Magpie' });
    });
});

describe('the duty line, in the shift\'s own words', () => {
    const renderDuty = (shift: DutyShiftWire | null) =>
        render(<MemberProfile person={personFromUser(mireille())} profile={null} shift={shift} now={NOW.getTime()} prefs={PREFS} />);

    it('available: capability · ends HH:MM, and nothing else (no channel, no location)', () => {
        // An older shift object that still carries the retired words must not show them.
        renderDuty({ ...shiftOf(), channel: 'SALVAGE-1', location: 'Yela belt' } as DutyShiftWire);
        const duty = screen.getByTestId('profile-duty');
        expect(within(duty).getByText('Available')).toBeInTheDocument();
        expect(duty).toHaveTextContent(/^AvailableSalvage · ends 23:00$/);
    });

    it('tasked carries no end time; lapsed says when it ended', () => {
        const { unmount } = renderDuty(shiftOf({ state: 'tasked' }));
        expect(screen.getByTestId('profile-duty')).toHaveTextContent(/^TaskedSalvage$/);
        unmount();
        renderDuty(shiftOf({ state: 'lapsed', endedAt: '2026-09-14T20:40:00Z' }));
        expect(screen.getByTestId('profile-duty')).toHaveTextContent(/^Lapsedended 20:40$/);
    });

    it('a live shift whose clock ran out reads Lapsed at the viewer\'s clock', () => {
        renderDuty(shiftOf({ endsAt: '2026-09-14T20:30:00Z' }));
        expect(within(screen.getByTestId('profile-duty')).getByText('Lapsed')).toBeInTheDocument();
    });

    it('no shift, or duty off for the org: no line at all', () => {
        h.allUsers = [mireille()];
        h.shift = shiftOf();
        h.dutyMode = 'off';
        render(<ProfileTab userId={42} isSelf={false} profile={null} onSaved={vi.fn()} />);
        expect(screen.queryByTestId('profile-duty')).toBeNull();
    });
});

describe('the person is rebuilt literally', () => {
    it('from a roster row: no score, note, clearance, permission or Discord id survives — nor on the awarder', () => {
        const json = JSON.stringify(personFromUser(mireille({
            commendations: [{ id: 3, name: 'Recovery Star', reason: 'Well done.', awardedAt: '2026-06-01T00:00:00Z', awardedBy: mireille({ id: 8, name: 'Tess Aldren' }) }],
        })));
        expect(json).toContain('Tess Aldren');
        for (const leak of ['1240', 'staff only words', 'more staff words', 'SECRET', 'admin:access', 'd-42', 'reputation', 'discordId']) {
            expect(json).not.toContain(leak);
        }
    });

    it('from the record: the chip keys and the drawn sections, nothing else', () => {
        const person = personFromRecord({
            subject: {
                id: 42, name: 'Mireille Okonkwo', avatarUrl: null, callsign: 'Magpie', rank: null, unit: null, position: null, tenureSince: null,
                rsiHandle: 'Okonkwo_M', positions: [{ id: 9, name: 'Quartermaster' }, { id: 10, name: 'Medic' }],
                memberSince: '2021-07-14T00:00:00Z', probationEnd: '2021-10-14T00:00:00Z', isSelf: false,
            },
            specialisations: [],
            certifications: [],
            commendations: [],
        });
        expect(Object.keys(person.chip).sort()).toStrictEqual(['avatarUrl', 'callsign', 'id', 'name', 'position', 'rank', 'tenureSince', 'unit']);
        expect(person.positions).toStrictEqual(['Quartermaster', 'Medic']);
        expect(JSON.stringify(person)).not.toContain('probation');
    });
});
