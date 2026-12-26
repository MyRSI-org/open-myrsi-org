import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, act, configure } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord } from '../types';

// =============================================================================
// The member file renders what the server sent, and says what it could not
// =============================================================================
// The record is one component for the member, a lead and HR; every section shows only what
// `personnel_record` carried for THIS viewer. Pinned as renders of the real component.
//   - an optional section the viewer may not read is ABSENT, never an empty card that hints
//     at it.
//   - a section the server could not read says "Couldn't read this section." with Try
//     again, never an empty list, and Try again reads the record again.
//   - a count of nothing is a dash and "None yet", never a 0 on a person; a count that could
//     not be read says so; the Operations cell exists only when the module is on.
//   - the history counts what it cannot show: a capped part says how much it shows, a part
//     the viewer may not read is counted as withheld — never silently dropped.
//   - the history's honesty line names the day the org's change history began.
//   - the whole record: loading is a skeleton, the one 404 is "This member isn't on the roster.",
//     a failure says so with Try again, and a body that is not the member asked for never renders.

const ID = 11;

const h = vi.hoisted(() => ({ allUsers: [{ id: 11, name: 'Ann Able' }], watchers: new Map<number, () => void>() }));
// The realtime half is DataCoreContext's (tests/memberRecordRealtime.test.tsx drives the channel);
// here the record's one signal is captured so a test can deliver "a user_update named this member".
vi.mock('../contexts/DataCoreContext', () => ({
    useMemberUpdates: (id: number | null, onUpdate: () => void) => { if (id !== null) h.watchers.set(id, onUpdate); },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: h.allUsers, dutyMode: 'off', shiftFor: () => null }) }));
const openSpecs = vi.fn();
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: openSpecs }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span data-chip="">{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;

let calls: string[] = [];
const serve = (rec: PersonnelRecord | null, status?: number) => {
    if (status) {
        vi.stubGlobal('fetch', vi.fn(async (u: string) => { calls.push(u); return new Response('{}', { status }); }));
        return;
    }
    vi.stubGlobal('fetch', vi.fn(recordFetch(rec ? { [ID]: rec } : {}, calls)));
};
// Under load the record's lazy history can take seconds: wait for the state, on a budget that means a hang.
configure({ asyncUtilTimeout: timeBudget(15_000) });
vi.setConfig({ testTimeout: timeBudget(30_000) });
const show = async (rec: PersonnelRecord, tab?: string) => {
    serve(rec);
    render(<MemberRecord userId={ID} tab={tab} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
};
const section = (id: string) => document.querySelector(`[data-record-section="${id}"]`) as HTMLElement | null;
/** w6: a fold of the Private card (conduct, clearance history, own notes). */
const fold = (id: string) => document.querySelector(`[data-private-fold="${id}"]`) as HTMLElement | null;
const cell = (key: string) => document.querySelector(`[data-band-cell="${key}"]`) as HTMLElement | null;

beforeEach(() => { calls = []; openSpecs.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('sections the viewer may not read are absent', () => {
    it('no conduct key ⇒ no Conduct fold (and with nothing else private, no Private card); a conduct key ⇒ the fold, one line when empty', async () => {
        await show(recordFor(ID, 'Ann Able'));
        expect(fold('record-conduct')).toBeNull();
        expect(section('record-private')).toBeNull();
        cleanup();
        await show(recordFor(ID, 'Ann Able', { conduct: [] }));
        expect(within(fold('record-conduct') as HTMLElement).getByText('Nothing on record')).toBeInTheDocument();
        expect(within(fold('record-conduct') as HTMLElement).getByText('Nothing on record.')).toBeInTheDocument();
    });

    it('no clearance key ⇒ no clearance line and no Clearance history fold; with it, the level and markers (header) and the change list (Private)', async () => {
        await show(recordFor(ID, 'Ann Able'));
        expect(document.querySelector('[data-record-clearance]')).toBeNull();
        expect(fold('record-clearance')).toBeNull();
        cleanup();
        await show(recordFor(ID, 'Ann Able', {
            clearance: {
                level: 2, name: 'Confidential', markers: [{ id: 1, code: 'NOFORN', name: 'No foreign' }],
                history: [{ id: 9, userId: ID, adminId: 40, adminName: 'Cdr Vale', changesDescription: 'Granted L2', createdAt: '2025-03-12T00:00:00Z' }],
            },
        }));
        const line = document.querySelector('[data-record-clearance]') as HTMLElement;
        expect(within(line).getByText('L2')).toBeInTheDocument();
        expect(within(line).getByText('NOFORN')).toBeInTheDocument();
        expect(within(fold('record-clearance') as HTMLElement).getByText('1 change')).toBeInTheDocument();
        expect(within(fold('record-clearance') as HTMLElement).getByText(/Granted L2/)).toBeVisible();
    });

    it('Edit specialisations only on your own record', async () => {
        await show(recordFor(ID, 'Ann Able'));
        expect(within(section('record-specialisations') as HTMLElement).queryByRole('button', { name: 'Edit' })).toBeNull();
        cleanup();
        await show(recordFor(ID, 'Ann Able', { isSelf: true }));
        fireEvent.click(within(section('record-specialisations') as HTMLElement).getByRole('button', { name: 'Edit' }));
        expect(openSpecs).toHaveBeenCalledWith(true);
    });
});

describe('a section that could not be read says so', () => {
    it('events unavailable ⇒ Latest service and the history say it, and Try again reads the record again', async () => {
        await show(recordFor(ID, 'Ann Able', { events: { state: 'unavailable' } }));
        const card = section('record-latest') as HTMLElement;
        expect(within(card).getByText("Some of this history couldn't load.")).toBeInTheDocument();
        const before = calls.length;
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(calls.length).toBe(before + 1));
        cleanup();
        await show(recordFor(ID, 'Ann Able', { events: { state: 'unavailable' } }), 'service');
        const hist = section('record-history') as HTMLElement;
        expect(within(hist).getByText("Some of this history couldn't load.")).toBeInTheDocument();
        // The Changes chip has no count to give (never a 0), and the Service tab names none.
        expect(within(hist).getByRole('button', { name: /^Changes$/ })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Service' })).toBeInTheDocument();
    });

    it('positions unavailable ⇒ Postings says it, never "None yet."', async () => {
        await show(recordFor(ID, 'Ann Able', { positions: { state: 'unavailable' } }), 'service');
        const card = section('record-postings') as HTMLElement;
        expect(within(card).getByText("Couldn't read this section.")).toBeInTheDocument();
        expect(within(card).queryByText('None yet.')).toBeNull();
    });
});

describe('the band: acts, counted, never a zero on a person', () => {
    it('a count of nothing says None yet where the figure would be; a count that failed says so; Operations only with the module on', async () => {
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 0 }, certifications: 0, commendations: 0 }, certifications: [], commendations: [] }));
        expect(cell('requests')).not.toHaveTextContent('·');
        expect(cell('requests')).toHaveTextContent('None yet');
        expect(cell('requests')).not.toHaveTextContent(/\b0\b/);
        expect(cell('operations')).toBeNull();
        cleanup();
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'unavailable' }, operations: { state: 'ok', data: 147 }, certifications: 1, commendations: 1 } }));
        expect(cell('requests')).toHaveTextContent("Couldn't read");
        expect(cell('operations')).toHaveTextContent('147');
    });
});

describe('the history counts what it cannot show', () => {
    it('request rows the viewer may not read are counted as withheld, never dropped', async () => {
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 4 }, certifications: 1, commendations: 1 }, requests: { state: 'ok', data: null } }), 'service');
        const hist = section('record-history') as HTMLElement;
        const note = within(hist).getByRole('note');
        expect(note).toHaveTextContent(/4\s+of\s+6\s+entries are withheld/);
    });

    it('a capped operations part says how much it shows (the latest 25 of 147)', async () => {
        const ops = Array.from({ length: 25 }, (_, i) => ({ id: `op-${i}`, name: `Op ${i}`, status: 'Concluded' as never, at: '2025-09-01T00:00:00Z', role: null }));
        await show(recordFor(ID, 'Ann Able', {
            counts: { requests: { state: 'ok', data: 0 }, operations: { state: 'ok', data: 147 }, certifications: 1, commendations: 1 },
            operations: { state: 'ok', data: ops },
        }), 'service');
        const hist = section('record-history') as HTMLElement;
        const lines = within(hist).getAllByRole('status').map((s) => s.textContent ?? '');
        expect(lines.some((l) => /25/.test(l) && /147/.test(l))).toBe(true);
        // The history says how far back it goes only when nothing is capped or withheld.
        expect(within(hist).queryByText(/^Since /)).toBeNull();
        // Fold 3: no `operationsNext` key is "not known complete" with nothing to page from, so the
        // line promises no control (tests/historyPaging.test.tsx pages).
        expect(lines.join(' ')).not.toMatch(/Older/);
    });

    it('with operationsNext there is no capped line: Older reaches the rest', async () => {
        const ops = Array.from({ length: 25 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Op ${i}`, status: 'Concluded' as never, at: `2025-09-${String(28 - i).padStart(2, '0')}T00:00:00+00:00`, role: null }));
        await show(recordFor(ID, 'Ann Able', {
            counts: { requests: { state: 'ok', data: 0 }, operations: { state: 'ok', data: 147 }, certifications: 1, commendations: 1 },
            operations: { state: 'ok', data: ops },
            operationsNext: { before: ops[24].at, beforeId: ops[24].id },
        }), 'service');
        // The section is a loading card until the lazy stream lands, so ask the live section each time, and read after Older.
        // The Pager is the kit bar under the history card: ask the card's block.
        await waitFor(() => expect(within((section('record-history') as HTMLElement).parentElement as HTMLElement).getByRole('button', { name: 'Older' })).toBeInTheDocument());
        const hist = section('record-history') as HTMLElement;
        const lines = within(hist).queryAllByRole('status').map((s) => s.textContent ?? '').join(' ');
        expect(lines).not.toMatch(/Showing/);
        expect(within(hist).queryByText(/^Since /)).toBeNull();
    });

    it('the filter narrows by kind and every row names its owner; the honesty line names the day history began', async () => {
        await show(recordFor(ID, 'Ann Able', {
            events: { state: 'ok', data: [{ id: 'e1', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: { id: 40, name: 'Cdr Vale' }, at: '2026-09-27T00:00:00Z' }] },
            eventsMeta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: '2026-09-27T00:00:00Z' },
        }), 'service');
        const hist = section('record-history') as HTMLElement;
        expect(within(hist).getByRole('button', { name: /^All\s+3$/ })).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(within(hist).getByRole('button', { name: /^Changes\s+1$/ }));
        const rows = within(hist).getAllByRole('listitem');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent('Rank changed to Lieutenant from Ensign by Cdr Vale');
        expect(within(hist).getByText('Rank, unit and position changes are on record from 26 Sept 2026.')).toBeInTheDocument();
    });

    it('066: a rank line shows the reason its maker gave, under the move; a line without one shows none', async () => {
        await show(recordFor(ID, 'Ann Able', {
            events: { state: 'ok', data: [
                { id: 'e1', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: { id: 40, name: 'Cdr Vale' }, at: '2026-09-27T00:00:00Z', reason: 'Led the Yela convoy home under fire.' },
                { id: 'e2', kind: 'rank', fromLabel: null, toLabel: 'Ensign', by: { id: 40, name: 'Cdr Vale' }, at: '2026-09-20T00:00:00Z' },
            ] },
            eventsMeta: { cap: 200, returned: 2, saturated: false, oldestIncludedAt: '2026-09-20T00:00:00Z' },
        }), 'service');
        const hist = section('record-history') as HTMLElement;
        fireEvent.click(within(hist).getByRole('button', { name: /^Changes\s+2$/ }));
        const rows = within(hist).getAllByRole('listitem');
        expect(rows).toHaveLength(2);
        expect(rows[0]).toHaveTextContent('Rank changed to Lieutenant from Ensign by Cdr Vale');
        expect(within(rows[0]).getByTestId('rank-reason')).toHaveTextContent('Led the Yela convoy home under fire.');
        expect(within(rows[1]).queryByTestId('rank-reason')).toBeNull();
    });
});

// Fold 3: a withdrawn commendation is a line in the history, the award's name and who withdrew
// it, under Changes, with its date.
describe('a withdrawn commendation', () => {
    it('reads "Rescue Star withdrawn by Cdr Vale" under Changes, dated', async () => {
        await show(recordFor(ID, 'Ann Able', {
            events: { state: 'ok', data: [{ id: 'e9', kind: 'commendation', fromLabel: 'Rescue Star', toLabel: null, by: { id: 40, name: 'Cdr Vale' }, at: '2026-09-20T00:00:00Z' }] },
            eventsMeta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: '2026-09-20T00:00:00Z' },
        }), 'service');
        const hist = section('record-history') as HTMLElement;
        fireEvent.click(within(hist).getByRole('button', { name: /^Changes\s+1$/ }));
        const rows = within(hist).getAllByRole('listitem');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveAttribute('data-history-kind', 'changes');
        expect(rows[0]).toHaveTextContent('Rescue Star withdrawn by Cdr Vale');
        expect(rows[0]).toHaveTextContent('2026-09-20');
    });
});

// Fold 3: the member reads their personnel notes on their OWN record; the server sends the key
// only there. A record that is not the viewer's never draws it, whatever it carries.
describe('personnel notes', () => {
    const notesCard = () => fold('record-personnel-notes');

    it('your own record with notes draws the fold, folded on its first line, and the words as written once opened', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true, personnelNotes: 'Good in a crisis.\nSteady under fire.' }));
        const card = notesCard() as HTMLElement;
        const toggle = within(card).getByRole('button', { name: /Personnel notes/ });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(toggle).toHaveTextContent('Good in a crisis.');
        expect(within(section('record-private') as HTMLElement).getByText('You and People Ops only')).toBeInTheDocument();
        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        const body = within(card).getByText(/Good in a crisis\.\s+Steady/);
        expect(body.textContent).toBe('Good in a crisis.\nSteady under fire.');
        expect(body).toHaveClass('whitespace-pre-wrap');
    });

    it('another member\'s record carrying the key draws nothing; no key or a blank note draws nothing', async () => {
        await show(recordFor(ID, 'Ann Able', { personnelNotes: 'Good in a crisis.' }));
        expect(notesCard()).toBeNull();
        expect(document.body.textContent).not.toContain('Good in a crisis.');
        cleanup();
        await show(recordFor(ID, 'Ann Able', { isSelf: true }));
        expect(notesCard()).toBeNull();
        cleanup();
        await show(recordFor(ID, 'Ann Able', { isSelf: true, personnelNotes: '   ' }));
        expect(notesCard()).toBeNull();
    });
});

describe('the way back', () => {
    it("is the kit PageBar's first crumb over the record (back word › the member), naming no heading; the header holds no back link", async () => {
        serve(recordFor(ID, 'Ann Able'));
        const onBack = vi.fn();
        render(<MemberRecord userId={ID} onBack={onBack} backLabel="Members" />);
        await screen.findByRole('heading', { level: 2, name: 'Ann Able' });
        const bar = document.querySelector('[data-page-bar]') as HTMLElement;
        expect(bar).not.toBeNull();
        expect(within(bar).getByText('Ann Able')).toBeInTheDocument();
        expect(within(bar).queryByRole('heading')).toBeNull();
        const header = document.querySelector('[data-record-header]') as HTMLElement;
        expect(within(header).queryByRole('button', { name: /Members|Back/ })).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Members' }));
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('stays on a record that could not be read', async () => {
        serve(null, 500);
        const onBack = vi.fn();
        render(<MemberRecord userId={ID} onBack={onBack} backLabel="Members" />);
        await screen.findByText("Couldn't read this record.");
        fireEvent.click(within(document.querySelector('[data-page-bar]') as HTMLElement).getByRole('button', { name: 'Members' }));
        expect(onBack).toHaveBeenCalledTimes(1);
    });
});

describe('the whole record', () => {
    it('loading is a skeleton; the one 404 is "This member isn\'t on the roster."', async () => {
        serve(null);
        render(<MemberRecord userId={ID} />);
        expect(screen.getByLabelText('Loading the record')).toHaveAttribute('aria-busy', 'true');
        expect(await screen.findByText("This member isn't on the roster.")).toBeInTheDocument();
    });

    it('a failed read says so and Try again reads it again', async () => {
        serve(null, 500);
        render(<MemberRecord userId={ID} />);
        expect(await screen.findByText("Couldn't read this record.")).toBeInTheDocument();
        serve(recordFor(ID, 'Ann Able'));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByRole('heading', { level: 2, name: 'Ann Able' })).toBeInTheDocument();
    });

    it('a body that is not the member asked for never renders (only the record asked for opens)', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(recordFor(12, 'Bob Baker')), { status: 200 })));
        render(<MemberRecord userId={ID} />);
        expect(await screen.findByText("This member isn't on the roster.")).toBeInTheDocument();
        expect(screen.queryByText('Bob Baker')).toBeNull();
    });

    it('re-reads ONLY on a user_update naming the subject, never on a roster refresh, and closes when the member left', async () => {
        h.watchers.clear();
        serve(recordFor(ID, 'Ann Able'));
        const { rerender } = render(<MemberRecord userId={ID} />);
        await screen.findByRole('heading', { level: 2, name: 'Ann Able' });
        const first = calls.length;
        // Same member, same roster: a re-render reads nothing.
        rerender(<MemberRecord userId={ID} />);
        expect(calls.length).toBe(first);
        // A `main` refetch replaces every roster row object: the record's dozen reads do NOT run
        // again for it.
        h.allUsers = [{ id: 11, name: 'Ann Able' }];
        rerender(<MemberRecord userId={ID} />);
        await new Promise((r) => setTimeout(r, 20));
        expect(calls.length).toBe(first);
        // A user_update naming this member: the record is read again, and the old one stays on
        // screen meanwhile (no skeleton flash).
        serve(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 9 }, certifications: 1, commendations: 1 } }));
        act(() => h.watchers.get(ID)?.());
        expect(screen.getByRole('heading', { level: 2, name: 'Ann Able' })).toBeInTheDocument();
        await waitFor(() => expect(cell('requests')).toHaveTextContent('9'));
        // The member left (a `deleted: true` user_update): the read 404s and the record closes.
        serve(null);
        act(() => h.watchers.get(ID)?.());
        expect(await screen.findByText("This member isn't on the roster.")).toBeInTheDocument();
    });
});

describe('the Overview rises from 0', () => {
    it('its first card has no delay and its cards step 0..3, as the Service and Awards tabs do', async () => {
        await show(recordFor(ID, 'Ann Able', { conduct: [] }));
        const delay = (id: string) => (section(id) as HTMLElement).style.animationDelay;
        // The main stack: Awards first, at once; Latest service one step after.
        expect(section('record-awards-glance')).toHaveClass('animate-rise');
        expect(delay('record-awards-glance')).toBe('0ms');
        expect(delay('record-latest')).toBe('55ms');
        // The side stack: Posts held, Specialisations, then the Private card last.
        expect(delay('record-posts')).toBe('55ms');
        expect(delay('record-specialisations')).toBe('110ms');
        expect(delay('record-private')).toBe('165ms');
        // Every card of the Overview sits inside the four steps (nothing waits 275 ms or more).
        const steps = [...document.querySelectorAll<HTMLElement>('[data-overview-grid] .animate-rise')].map((el) => el.style.animationDelay);
        expect(steps.length).toBeGreaterThan(0);
        expect(new Set(steps)).toEqual(new Set(['0ms', '55ms', '110ms', '165ms']));
    });
});
