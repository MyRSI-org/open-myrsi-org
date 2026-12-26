import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, DutyMode, RecordSubject, User, DutyElementWire } from '../types';
import { formatUserTime } from '../lib/time';

// =============================================================================
// The record and the admin roster read the SHIFT, not the flag
// =============================================================================
// Two surfaces the build left on the dual-written `isDuty` flag, both mounted inside the dashboard
// providers: the member record's header and the admin Member Roster. What is pinned here, each
// executed as a render against mocked hooks.
//   - a LIVE shift renders the registry's word — Available, or Tasked when they are on a job —
//     with the time it ends ("see when their shift ends, everywhere duty is shown");
//   - the clock ran out ⇒ Lapsed with the time it did, whether the server said so (state
//     'lapsed') or only the client's clock has.
//   - no shift ⇒ NO pill at all. Off is the absence of a lease (Lease.tsx); there is no
//     "Off Duty" / "On Duty" / "Active" / "Offline" word anywhere.
//   - the org's duty mode off ⇒ nothing about duty renders, live rows or not (an org
//     with duty off never claims anyone is answering).
//   - the flag is not read: `isDuty` true without a shift renders nothing, `isDuty` false with
//     a live shift renders Available;
//   - the console roster's on-duty filter and avatar mark work off the same live-by-the-clock read.

const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as const;
const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const PAST_END = new Date(Date.now() - 5 * 60 * 1000).toISOString();

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'id' | 'userId' | 'state'>): DutyShiftWire => ({
    capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});

const member = (id: number, name: string, over: Partial<User> = {}): User => ({
    id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: '2026-01-01T00:00:00Z',
    ...over,
} as User);

const h = vi.hoisted(() => ({
    dutyMode: 'availability' as DutyMode,
    shifts: [] as DutyShiftWire[],
    members: [] as User[],
    // The board's elements and the viewer's own shift; the viewer's watch as MembersContext lands it
    // (DutyLineProvider's one source), and the re-render a landing board causes.
    elements: [] as DutyElementWire[],
    elementsWithheld: false,
    myShift: null as DutyShiftWire | null,
    myWatch: null as unknown,
    rerender: null as (() => void) | null,
}));

vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members,
        allUsers: h.members,
        units: [],
        ranks: [],
        roles: [],
        // The roster tells members from clients by the system Client ROLE ID only.
        clientRoleId: 1,
        rosterState: 'loaded',
        usersMeta: null,
        dutyUnknown: false,
        shiftsWithheld: false,
        refreshRoster: async () => undefined,
        dutyMode: h.dutyMode,
        onDutyCount: h.shifts.filter(s => s.state !== 'lapsed').length,
        shifts: h.shifts,
        myShift: h.myShift,
        shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
        elements: h.elements,
        elementsWithheld: h.elementsWithheld,
        myWatch: h.myWatch,
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 99, name: 'Admin', role: 'Admin', permissions: [] },
        hasPermission: () => true,
    }),
    // The viewer's prefs pinned to UTC / 24h so "ends HH:MM" is deterministic.
    useFormatDate: () => ({ prefs: PREFS }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ isFetching: {}, orgMeta: null }),
}));

const RecordHeader = (await import('../components/views/personnel/record/RecordHeader')).default;

/** The record header for a member, exactly as the file mounts it (the subject is what personnel_record sends). */
const subjectOf = (u: User): RecordSubject => ({
    id: u.id, name: u.name, avatarUrl: u.avatarUrl, callsign: null, rank: null, unit: null, position: null, tenureSince: u.createdAt,
    rsiHandle: u.rsiHandle, positions: [], memberSince: u.createdAt, probationEnd: null, isSelf: false,
});
const HEADER_NOW = Date.now();
const MemberIdCard = ({ user }: { user: User }) => <RecordHeader subject={subjectOf(user)} now={HEADER_NOW} variant="page" />;
const MembersRoster = (await import('../components/views/admin/console/people/MembersRoster')).default;
const { useRosterState } = await import('../components/views/admin/console/people/rosterState');

const chipsIn = (el: ParentNode) => Array.from(el.querySelectorAll('[data-status]')).map(c => c.getAttribute('data-status'));
const at = (iso: string) => formatUserTime(iso, PREFS);
const NEVER = /\bon duty\b|\boff duty\b|\bactive\b|\boffline\b/i;

beforeEach(() => {
    h.dutyMode = 'availability';
    h.shifts = [];
    h.members = [];
    h.elements = [];
    h.elementsWithheld = false;
    h.myShift = null;
    h.myWatch = null;
    h.rerender = null;
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
});
afterEach(cleanup);

// -----------------------------------------------------------------------------
// RecordHeader — the member record's header (the id card's successor)
// -----------------------------------------------------------------------------

describe('the record header reads the shift', () => {
    const ann = member(1, 'Ann');

    it('a live shift ⇒ Available with the time it ends', () => {
        h.shifts = [shift({ id: 's1', userId: 1, state: 'available' })];
        render(<MemberIdCard user={ann} />);
        const pill = screen.getByTestId('member-shift');
        expect(chipsIn(pill)).toEqual(['Available']);
        expect(pill).toHaveTextContent(`ends ${at(LIVE_END)}`);
        expect(document.body.textContent).not.toMatch(NEVER);
    });

    it('tasked ⇒ Tasked, still with the end time', () => {
        h.shifts = [shift({ id: 's1', userId: 1, state: 'tasked' })];
        render(<MemberIdCard user={ann} />);
        const pill = screen.getByTestId('member-shift');
        expect(chipsIn(pill)).toEqual(['Tasked']);
        expect(pill).toHaveTextContent(`ends ${at(LIVE_END)}`);
    });

    it('the server said lapsed ⇒ Lapsed with the time the clock ended it', () => {
        h.shifts = [shift({ id: 's1', userId: 1, state: 'lapsed', endsAt: '2026-09-20T10:15:00Z', endedAt: '2026-09-20T10:15:00Z', endedReason: 'expired' })];
        render(<MemberIdCard user={ann} />);
        const pill = screen.getByTestId('member-shift');
        expect(chipsIn(pill)).toEqual(['Lapsed']);
        expect(pill).toHaveTextContent('ended 10:15');
        expect(pill).not.toHaveTextContent(/ends /);
    });

    it('only the client’s clock has passed endsAt ⇒ Lapsed, before any refetch', () => {
        h.shifts = [shift({ id: 's1', userId: 1, state: 'available', endsAt: PAST_END })];
        render(<MemberIdCard user={ann} />);
        const pill = screen.getByTestId('member-shift');
        expect(chipsIn(pill)).toEqual(['Lapsed']);
        expect(pill).toHaveTextContent(`ended ${at(PAST_END)}`);
    });

    it('no shift ⇒ no pill at all, and no "Off Duty" anywhere', () => {
        render(<MemberIdCard user={ann} />);
        expect(screen.queryByTestId('member-shift')).toBeNull();
        expect(chipsIn(document.body)).toEqual([]);
        expect(document.body.textContent).not.toMatch(NEVER);
        // The rest of the header is still there.
        expect(screen.getByRole('heading', { name: 'Ann' })).toBeInTheDocument();
        expect(screen.getByText(`@${ann.rsiHandle}`)).toBeInTheDocument();
    });

    it('duty mode off ⇒ nothing, even with a live row on the board', () => {
        h.dutyMode = 'off';
        h.shifts = [shift({ id: 's1', userId: 1, state: 'available' })];
        render(<MemberIdCard user={ann} />);
        expect(screen.queryByTestId('member-shift')).toBeNull();
        expect(chipsIn(document.body)).toEqual([]);
        expect(document.body.textContent).not.toMatch(NEVER);
    });

    it('the flag is not read: isDuty true without a shift ⇒ nothing; isDuty false with a shift ⇒ Available', () => {
        render(<MemberIdCard user={member(1, 'Ann', { isDuty: true })} />);
        expect(screen.queryByTestId('member-shift')).toBeNull();
        expect(document.body.textContent).not.toMatch(NEVER);
        cleanup();
        h.shifts = [shift({ id: 's1', userId: 1, state: 'available' })];
        render(<MemberIdCard user={member(1, 'Ann', { isDuty: false })} />);
        expect(chipsIn(screen.getByTestId('member-shift'))).toEqual(['Available']);
    });

    it('reads the shift of the member SHOWN, not the viewer’s', () => {
        h.shifts = [shift({ id: 's2', userId: 2, state: 'tasked' })];
        render(<MemberIdCard user={ann} />);
        expect(screen.queryByTestId('member-shift')).toBeNull();
        cleanup();
        render(<MemberIdCard user={member(2, 'Bob')} />);
        expect(chipsIn(screen.getByTestId('member-shift'))).toEqual(['Tasked']);
    });
});

// -----------------------------------------------------------------------------
// MembersRoster — the console's roster (HR's Manage Members mounts the same one)
// -----------------------------------------------------------------------------

/** Four members, four states: Ann available, Bob tasked, Cid lapsed (the clock ended it at 10:15Z), Dee off. */
const seed = () => {
    h.members = [member(1, 'Ann'), member(2, 'Bob'), member(3, 'Cid'), member(4, 'Dee')];
    h.shifts = [
        shift({ id: 's1', userId: 1, state: 'available' }),
        shift({ id: 's2', userId: 2, state: 'tasked' }),
        shift({ id: 's3', userId: 3, state: 'lapsed', endsAt: '2026-09-20T10:15:00Z', endedAt: '2026-09-20T10:15:00Z', endedReason: 'expired' }),
    ];
};

function Roster() {
    const state = useRosterState();
    return <MembersRoster state={state} onOpen={vi.fn()} />;
}

/** A member's row in the roster table (the four are unassigned, so they sit under Unassigned — opened, as it is the only group). */
const rowOf = (name: string): HTMLElement => {
    const r = screen.getAllByRole('row').find((el) => !el.hasAttribute('data-group-row') && within(el).queryByText(name) !== null);
    if (!r) throw new Error(`no row ${name}`);
    return r;
};
const pipIn = (el: HTMLElement) => el.querySelector('[data-pip]')?.getAttribute('data-pip') ?? null;

describe('MembersRoster draws each member as the chip (2026-11-21)', () => {
    beforeEach(seed);

    it("a row is the row chip with the picture's name mark, the handle its second line, the pip its face's, and no link inside the row", () => {
        render(<Roster />);
        const ann = rowOf('Ann');
        const chip = ann.querySelector('[data-member-chip="row"]')!;
        expect(chip).toHaveAttribute('data-capture', 'name');
        expect(chip).toHaveAttribute('data-capture-member', '1');
        expect(chip.querySelector('[data-chip-name]')).toHaveTextContent('Ann');
        expect(chip).toHaveTextContent('ann');
        expect(chip.querySelector('[data-pip]')).toHaveAttribute('data-pip', 'Available');
        expect(chip.querySelector('a')).toBeNull();
    });
});

describe('MembersRoster reads the shift', () => {
    beforeEach(seed);

    it('renders Available / Tasked / Lapsed with their times, nothing for off, and never Active / Offline on a row', () => {
        render(<Roster />);
        const ann = rowOf('Ann');
        expect(chipsIn(ann)).toEqual(['Available']);
        expect(within(ann).getByTestId('member-shift')).toHaveTextContent(`ends ${at(LIVE_END)}`);
        expect(chipsIn(rowOf('Bob'))).toEqual(['Tasked']);
        const cid = rowOf('Cid');
        expect(chipsIn(cid)).toEqual(['Lapsed']);
        expect(within(cid).getByTestId('member-shift')).toHaveTextContent('ended 10:15');
        const dee = rowOf('Dee');
        expect(chipsIn(dee)).toEqual([]);
        expect(within(dee).queryByTestId('member-shift')).toBeNull();
        for (const name of ['Ann', 'Bob', 'Cid', 'Dee']) expect(rowOf(name).textContent).not.toMatch(NEVER);
    });

    it('the avatar carries the shift the board holds — live, tasked or hatched lapsed — and nothing for off', () => {
        render(<Roster />);
        expect(pipIn(rowOf('Ann'))).toBe('Available');
        expect(pipIn(rowOf('Bob'))).toBe('Tasked');
        expect(pipIn(rowOf('Cid'))).toBe('Lapsed');
        expect(pipIn(rowOf('Dee'))).toBeNull();
    });

    it('a shift past endsAt by the client’s clock is Lapsed, whatever the server said', () => {
        h.shifts = [shift({ id: 's1', userId: 1, state: 'available', endsAt: PAST_END })];
        render(<Roster />);
        expect(chipsIn(rowOf('Ann'))).toEqual(['Lapsed']);
        expect(pipIn(rowOf('Ann'))).toBe('Lapsed');
    });

    it('"on duty now" is the CLOCK’s read: live rows only — a live row whose endsAt has passed is not on duty', () => {
        h.shifts = [
            shift({ id: 's1', userId: 1, state: 'available', endsAt: PAST_END }),
            shift({ id: 's2', userId: 2, state: 'available' }),
            shift({ id: 's3', userId: 3, state: 'tasked' }),
        ];
        render(<Roster />);
        fireEvent.click(screen.getByRole('button', { name: /on duty now/i }));
        // The filter bar's quick row (On duty now, a pressed pill).
        expect(screen.getByRole('button', { name: /on duty now/i })).toHaveAttribute('aria-pressed', 'true');
        expect(() => rowOf('Ann')).toThrow();
        expect(rowOf('Bob')).toBeInTheDocument();
        expect(rowOf('Cid')).toBeInTheDocument();
        expect(() => rowOf('Dee')).toThrow();
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent('2 of 4');
    });

    it('duty mode off ⇒ no Duty column, no chip, no mark, no time, no on-duty filter', () => {
        h.dutyMode = 'off';
        render(<Roster />);
        for (const name of ['Ann', 'Bob', 'Cid', 'Dee']) {
            const r = rowOf(name);
            expect(chipsIn(r)).toEqual([]);
            expect(pipIn(r)).toBeNull();
            expect(within(r).queryByTestId('member-shift')).toBeNull();
        }
        expect(screen.queryByRole('columnheader', { name: 'Duty' })).toBeNull();
        expect(screen.queryByRole('button', { name: /on duty now/i })).toBeNull();
        expect(document.body.textContent).not.toMatch(NEVER);
    });

    it('the flag is not read: isDuty true without a shift renders nothing', () => {
        h.members = [member(4, 'Dee', { isDuty: true })];
        h.shifts = [];
        render(<Roster />);
        expect(chipsIn(rowOf('Dee'))).toEqual([]);
        expect(pipIn(rowOf('Dee'))).toBeNull();
        expect(rowOf('Dee').textContent).not.toMatch(NEVER);
    });
});

// -----------------------------------------------------------------------------
// Duty's four words on the record and on the chip
// -----------------------------------------------------------------------------
// The line is rendered from what the board already carries for this viewer, through DutyLineProvider (the real one):
//   - Available (a live shift), Crewed with the callsign (the board's elements), Rostered "until" the watch's end (the
//     viewer's OWN running watch, the board's myWatch: another member's watch is on no projection this viewer holds),
//     Tasked (the shift's state, with the crew's callsign when crewed);
//   - a watch that has not started reads Available; a board without myWatch clears the last one;
//   - nothing for a Client (the board withholds the shifts and the elements); a withheld board draws no callsign.

const { DutyLineProvider } = await import('../contexts/DutyLineProvider');
const MemberChip = (await import('../components/shared/ui/surface/MemberChip')).default;
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');

describe('The duty line in Duty\'s words, on the record and the chip', () => {
    const ME = member(5, 'Pilot Five');
    const BOB = member(8, 'Bob Baker');
    const ENDS_AT = at(LIVE_END);
    const WATCH_END = new Date(Date.now() + 90 * 60 * 1000).toISOString();
    const watch = (startsInMs: number) => ({ id: 'w1', capability: 'Escort', startsAt: new Date(Date.now() + startsInMs).toISOString(), endsAt: WATCH_END, before: null, after: null });
    const CREW: DutyElementWire = {
        id: 'e-crew', kind: 'crew', callsign: 'Rescue 1', capability: 'Medical',
        members: [{ shiftId: 's-me', seat: 'pilot', isLead: true }, { shiftId: 's-bob', seat: 'crew', isLead: false }],
        state: 'free', standsDownAt: LIVE_END, net: null,
    };

    beforeEach(() => {
        h.dutyMode = 'elements';
        h.shifts = [
            shift({ id: 's-me', userId: 5, state: 'available', capability: 'Escort' }),
            shift({ id: 's-bob', userId: 8, state: 'available', capability: 'Escort' }),
        ];
        h.myShift = h.shifts[0];
    });

    /** MembersProvider's roster (the parent the provider extends): the directory and the board's shifts. */
    const renderLine = (user: User, visible = true) => {
        const roster = {
            ...EMPTY_MEMBER_CHIP_ROSTER,
            byId: new Map([[5, ME], [8, BOB]]),
            shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
            shiftsVisible: visible,
            prefs: PREFS,
        };
        const tree = () => (
            <MemberChipRosterContext value={roster}>
                <DutyLineProvider>
                    <div data-testid="record"><RecordHeader subject={subjectOf(user)} now={Date.now()} variant="embedded" /></div>
                    <div data-testid="chip"><MemberChip userId={user.id} density="card" link="none" /></div>
                </DutyLineProvider>
            </MemberChipRosterContext>
        );
        const out = render(tree());
        h.rerender = () => out.rerender(tree());
        return out;
    };
    const lineIn = (testId: string) => {
        const el = screen.getByTestId(testId).querySelector('[data-duty-line]');
        // The chip's StatusChip draws a dot glyph before its word; the words are what is pinned.
        return el ? { word: el.getAttribute('data-duty-line'), text: el.textContent?.replace('●', '') } : null;
    };
    /** A board lands: MembersContext takes its `myWatch` (absent clears it), the provider's one source, and re-renders. */
    const landBoard = (board: Record<string, unknown>) => {
        h.myWatch = board.myWatch && typeof board.myWatch === 'object' ? board.myWatch : null;
        act(() => { h.rerender?.(); });
    };

    it('available: a live shift, in no crew, with no watch running', () => {
        renderLine(BOB);
        expect(lineIn('record')).toEqual({ word: 'Available', text: `AvailableEscort · ends ${ENDS_AT}` });
        expect(lineIn('chip')).toEqual({ word: 'Available', text: `AvailableEscort · ends ${ENDS_AT}` });
    });

    it('crewed: the callsign of the crew their shift sits in, from the board\'s elements', () => {
        h.elements = [CREW];
        renderLine(BOB);
        expect(lineIn('record')).toEqual({ word: 'Crewed', text: `CrewedRescue 1 · Escort · ends ${ENDS_AT}` });
        expect(lineIn('chip')).toEqual({ word: 'Crewed', text: `CrewedRescue 1 · Escort · ends ${ENDS_AT}` });
    });

    it('rostered: the viewer\'s own running watch, until its end; never said of another member', () => {
        renderLine(ME);
        landBoard({ shifts: h.shifts, myWatch: watch(-10 * 60 * 1000) });
        expect(lineIn('record')).toEqual({ word: 'Rostered', text: `RosteredEscort · until ${at(WATCH_END)}` });
        expect(lineIn('chip')).toEqual({ word: 'Rostered', text: `RosteredEscort · until ${at(WATCH_END)}` });
        cleanup();
        renderLine(BOB);
        landBoard({ shifts: h.shifts, myWatch: watch(-10 * 60 * 1000) });
        expect(lineIn('record')?.word).toBe('Available');
        expect(lineIn('chip')?.word).toBe('Available');
    });

    it('a watch that has not started reads Available; a board without myWatch clears the last one', () => {
        renderLine(ME);
        landBoard({ shifts: h.shifts, myWatch: watch(10 * 60 * 1000) });
        expect(lineIn('record')?.word).toBe('Available');
        landBoard({ shifts: h.shifts, myWatch: watch(-10 * 60 * 1000) });
        expect(lineIn('record')?.word).toBe('Rostered');
        landBoard({ shifts: h.shifts });
        expect(lineIn('record')?.word).toBe('Available');
    });

    it('tasked: the shift\'s state wins, with the crew\'s callsign when crewed', () => {
        h.shifts = [h.shifts[0], shift({ id: 's-bob', userId: 8, state: 'tasked', capability: 'Escort' })];
        h.elements = [CREW];
        renderLine(BOB);
        expect(lineIn('record')).toEqual({ word: 'Tasked', text: `TaskedRescue 1 · Escort · ends ${ENDS_AT}` });
        expect(lineIn('chip')).toEqual({ word: 'Tasked', text: 'TaskedRescue 1 · Escort' });
    });

    it('nothing for a Client: the board withholds the shifts and the elements, so no line on the record or the chip', () => {
        h.shifts = [];
        h.elementsWithheld = true;
        h.myShift = null;
        renderLine(BOB, false);
        expect(lineIn('record')).toBeNull();
        expect(lineIn('chip')).toBeNull();
    });

    it('a withheld board draws no callsign, even with elements still in hand', () => {
        h.elements = [CREW];
        h.elementsWithheld = true;
        renderLine(BOB);
        expect(lineIn('record')?.word).toBe('Available');
        expect(lineIn('chip')?.word).toBe('Available');
    });
});
