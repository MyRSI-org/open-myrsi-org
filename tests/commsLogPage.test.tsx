import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import type { CommsLogLineView } from '../lib/commsLogShapes';

// =============================================================================
//   - the lines in 1k's grammar, people as MemberChips (never a name in the text), the day's heading, the move tinted;
//   - every filter goes to the server (When as `since`, a net, a member) and Older walks the server's cursor;
//   - a read that fails, or an answer that cannot be read whole, says so: never an empty day.
//   - the no-audio paragraph with its three reasons, and who can read it with the viewer's own reach marked;
//   - a member (reader `own`) gets no Member filter; a Client has no page (canOpenView) and no way there;
//   - 390 px: the page scrolls as one column and nothing in it is drawn wider than the phone.
// =============================================================================

const h = vi.hoisted(() => ({
    getCommsLog: vi.fn<(q: Record<string, string>) => Promise<unknown>>(),
    nav: vi.fn<(view: string) => void>(),
    perms: new Set<string>(),
}));

vi.mock('../services/apiService', () => ({ default: { getCommsLog: h.getCommsLog } }));
const FMT = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso.slice(0, 10), time: (iso: string) => iso.slice(11, 19), prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => FMT }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ memberById: new Map([[5, { id: 5, name: 'Adeyemi' }], [7, { id: 7, name: 'Okonkwo' }], [9, { id: 9, name: 'Chen' }]]) }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.nav }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/motion', async (importOriginal) => ({ ...(await importOriginal<object>()), withViewTransition: (fn: () => void) => fn() }));
vi.mock('../components/shared/ui', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../components/shared/ui')>();
    return { ...actual, MemberChip: ({ userId }: { userId: number }) => <span data-testid="member-chip">{`member ${userId}`}</span> };
});

const CommsLogPage = (await import('../components/views/operations/dispatch/CommsLogPage')).default;
const { canOpenView } = await import('../lib/viewGates');
const { labelForView } = await import('../lib/navManifest');

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (n: number, over: Partial<CommsLogLineView>): CommsLogLineView => ({
    id: ID(n), at: '2026-11-17T21:05:02.000Z', kind: 'joined', netKey: 'radio-rescue-1', netName: 'Rescue 1', fromNetName: null, carrier: 'livekit', listen: 'talk',
    actorId: null, subjectId: null, reached: null, words: null, requestId: null, operationId: null, ...over,
});
const page = (lines: CommsLogLineView[], reader: 'all' | 'lead' | 'own' = 'all', next: { at: string; id: string } | null = null) => ({
    commsLog: { reader, lines, meta: { cap: 100, returned: lines.length, saturated: next !== null, oldestIncludedAt: null }, next },
});

const NIGHT = [
    line(1, { at: '2026-11-17T21:04:12.000Z', kind: 'net_opened', actorId: 7 }),
    line(2, { at: '2026-11-17T21:05:02.000Z', kind: 'moved', actorId: 7, subjectId: 5 }),
    line(3, { at: '2026-11-17T21:05:44.000Z', kind: 'joined', subjectId: 9, netKey: 'discord-voice-400000000000000001', netName: 'Hangar Bay', carrier: 'discord_voice' }),
    line(4, { at: '2026-11-17T21:07:18.000Z', kind: 'client_on', requestId: ID(99) }),
    line(5, { at: '2026-11-17T21:12:55.000Z', kind: 'all_stations', actorId: 7, words: 'Hold at Yela, hostiles at the wreck', reached: 4 }),
    line(6, { at: '2026-11-16T21:41:09.000Z', kind: 'lapsed', subjectId: 9 }),
];

beforeEach(() => {
    h.getCommsLog.mockReset();
    h.getCommsLog.mockImplementation(async () => page(NIGHT));
    h.nav.mockReset();
    h.perms = new Set(['request:dispatch']);
});
afterEach(() => cleanup());

const sentences = () => screen.getAllByTestId('comms-log-sentence').map((p) => p.textContent);

describe('the lines, in 1k\'s grammar', () => {
    it('each kind its own sentence, people as chips, a call\'s words quoted with its reach, the client unnamed', async () => {
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        expect(sentences()).toEqual([
            'Rescue 1 opened by member 7',
            'member 5 moved to Rescue 1, ordered by member 7',
            'member 9 joined Hangar Bay · Discord',
            'The request\'s client joined Rescue 1',
            'Hold at Yela, hostiles at the wreck · member 7 to Rescue 1 · 4 reached',
            'member 9 stopped reporting on Rescue 1, shown off voice',
        ]);
        const lines = screen.getAllByTestId('comms-log-line');
        expect(lines.map((l) => l.querySelector('span')?.textContent)).toEqual(['Net opened', 'Moved', 'Joined', 'Client on', 'All stations', 'Lapsed']);
        // A move is tinted (somebody was put somewhere by somebody else); a join is not.
        expect(lines[1].className).toContain('bg-accent-soft');
        expect(lines[2].className).not.toContain('bg-accent-soft');
        // The client line names nobody: no chip at all.
        expect(within(lines[3]).queryByTestId('member-chip')).toBeNull();
        // The call's words are a quotation, never bare text.
        expect(lines[4].querySelector('q')?.textContent).toBe('Hold at Yela, hostiles at the wreck');
    });

    it('a day\'s heading where the day changes', async () => {
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        expect(screen.getAllByTestId('comms-log-day').map((d) => d.textContent)).toEqual(['2026-11-17', '2026-11-16']);
    });

    it('an order\'s answer, a cut, a hail and a lapsed order each say who and by whom', async () => {
        h.getCommsLog.mockImplementation(async () => page([
            line(1, { kind: 'declined', actorId: 7, subjectId: 5 }),
            line(2, { kind: 'cut_off', subjectId: 5 }),
            line(3, { kind: 'hailed', actorId: 7, subjectId: 5 }),
            line(4, { kind: 'lapsed', actorId: 7, subjectId: 5 }),
            line(5, { kind: 'joined', subjectId: 5, listen: 'monitor' }),
            line(6, { kind: 'withdrawn', actorId: 7, subjectId: 5 }),
        ]));
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        expect(sentences()).toEqual([
            'member 5 declined the move to Rescue 1, ordered by member 7',
            'member 5 was cut off from Rescue 1',
            'member 7 wanted member 5 on Rescue 1',
            'member 5 never answered the move to Rescue 1, ordered by member 7',
            'member 5 joined Rescue 1 to listen',
            'The order moving member 5 to Rescue 1 gave way to a newer one',
        ]);
    });
});

describe('the filters are the server\'s, and the pager walks its cursor', () => {
    it('When asks the server from that moment back; Clear all asks for everything again', async () => {
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        expect(h.getCommsLog).toHaveBeenLastCalledWith({});
        const before = Date.now();
        fireEvent.click(screen.getAllByRole('button', { name: /Last 7 days/ })[0]);
        await waitFor(() => expect(h.getCommsLog.mock.calls.length).toBe(2));
        const q = h.getCommsLog.mock.calls[1][0] as Record<string, string>;
        const since = Date.parse(q.since);
        expect(since).toBeGreaterThanOrEqual(before - 7 * 86_400_000 - 5);
        expect(since).toBeLessThanOrEqual(Date.now() - 7 * 86_400_000 + 5);
        expect(Object.keys(q)).toEqual(['since']);
    });

    it('a net and a member picked go to the server as its own filters, the picked net kept as a choice', async () => {
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        fireEvent.click(screen.getAllByRole('button', { name: /Net/ })[0]);
        fireEvent.click(screen.getByRole('menuitemradio', { name: 'Hangar Bay' }));
        await waitFor(() => expect(h.getCommsLog).toHaveBeenLastCalledWith({ net: 'discord-voice-400000000000000001' }));
        fireEvent.click(screen.getAllByRole('button', { name: /Member/ })[0]);
        fireEvent.click(screen.getByRole('menuitemradio', { name: 'Okonkwo' }));
        await waitFor(() => expect(h.getCommsLog).toHaveBeenLastCalledWith({ net: 'discord-voice-400000000000000001', member: '7' }));
        // A pick never narrows the choices to itself: the nets earlier pages named are still offered, under a filter whose page names none.
        h.getCommsLog.mockImplementation(async () => page([]));
        fireEvent.click(screen.getAllByRole('button', { name: /Net/ })[0]);
        fireEvent.click(screen.getByRole('menuitemradio', { name: 'Rescue 1' }));
        await waitFor(() => expect(h.getCommsLog).toHaveBeenLastCalledWith({ net: 'radio-rescue-1', member: '7' }));
        await screen.findByTestId('comms-log-empty');
        fireEvent.click(screen.getAllByRole('button', { name: /Net/ })[0]);
        expect(screen.getByRole('menuitemradio', { name: 'Hangar Bay' })).toBeInTheDocument();
    });

    it('Older reads the page after the server\'s cursor; Newer shows the held page without a read', async () => {
        const next = { at: '2026-11-16T21:41:09.000Z', id: ID(6) };
        h.getCommsLog.mockImplementation(async (q: Record<string, string>) => (q.beforeId ? page([line(7, { kind: 'left', subjectId: 9, at: '2026-11-15T10:00:00.000Z' })]) : page(NIGHT, 'all', next)));
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await waitFor(() => expect(sentences()).toEqual(['member 9 left Rescue 1']));
        expect(h.getCommsLog).toHaveBeenLastCalledWith({ beforeAt: next.at, beforeId: next.id });
        fireEvent.click(screen.getByRole('button', { name: /Newer/ }));
        await waitFor(() => expect(sentences()).toHaveLength(6));
        expect(h.getCommsLog).toHaveBeenCalledTimes(2);
    });
});

describe('a read that fails is said, never an empty day', () => {
    it('a refused or failed read: Unavailable with Try again, and no "Nothing on the nets"', async () => {
        h.getCommsLog.mockImplementation(async () => { throw new Error('500'); });
        render(<CommsLogPage />);
        expect(await screen.findByText('Couldn\'t read the comms log.')).toBeInTheDocument();
        expect(screen.queryByTestId('comms-log-empty')).toBeNull();
        expect(screen.queryByTestId('comms-log-lines')).toBeNull();
        h.getCommsLog.mockImplementation(async () => page(NIGHT));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await screen.findAllByTestId('comms-log-line');
    });

    it('an answer with one line it cannot read is not drawn as a shorter page', async () => {
        h.getCommsLog.mockImplementation(async () => page([NIGHT[0], { ...NIGHT[1], kind: 'shouted' } as unknown as CommsLogLineView]));
        render(<CommsLogPage />);
        expect(await screen.findByText('Couldn\'t read the comms log.')).toBeInTheDocument();
        expect(screen.queryAllByTestId('comms-log-line')).toEqual([]);
    });

    it('an answer with a name where an id belongs is refused whole', async () => {
        h.getCommsLog.mockImplementation(async () => page([{ ...NIGHT[1], subjectId: 'Adeyemi' } as unknown as CommsLogLineView]));
        render(<CommsLogPage />);
        expect(await screen.findByText('Couldn\'t read the comms log.')).toBeInTheDocument();
    });
});

describe('what we don\'t keep, and who can read it', () => {
    it('the no-audio paragraph and its three reasons, in order', async () => {
        render(<CommsLogPage />);
        const card = screen.getByTestId('comms-log-no-audio');
        expect(within(card).getByTestId('no-audio')).toHaveTextContent(/^We don't record voice\. .*What was said out loud stays between the people who said it\.$/);
        const reasons = within(card).getByTestId('no-audio-reasons').querySelectorAll('li');
        expect([...reasons].map((r) => r.querySelector('b')?.textContent)).toEqual(['Consent.', 'Liability.', 'Cost.']);
        await screen.findAllByTestId('comms-log-line');
    });

    it('who can read it: four lines, the viewer\'s own reach marked as theirs', async () => {
        h.getCommsLog.mockImplementation(async () => page(NIGHT, 'lead'));
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        const who = screen.getByTestId('who-reads');
        const items = [...who.querySelectorAll('li')];
        expect(items.map((i) => i.getAttribute('data-reader'))).toEqual(['own', 'lead', 'all', 'debrief']);
        expect(items.filter((i) => i.getAttribute('aria-current') === 'true').map((i) => i.getAttribute('data-reader'))).toEqual(['lead']);
        expect(within(items[1]).getByText('You')).toBeInTheDocument();
        expect(who).toHaveTextContent('Comms and dispatch: everything, for 90 days.');
    });
});

describe('a member reads their own lines', () => {
    it('an empty log of their own says it names nobody yet', async () => {
        h.perms = new Set();
        h.getCommsLog.mockImplementation(async () => page([], 'own'));
        render(<CommsLogPage />);
        expect(await screen.findByTestId('comms-log-empty')).toHaveTextContent('Nothing on the nets names you yet.');
    });

    it('no Member filter for a reader of their own lines, though their lines name others; a dispatcher has one', async () => {
        h.perms = new Set();
        h.getCommsLog.mockImplementation(async () => page(NIGHT, 'own'));
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        expect(screen.queryByRole('button', { name: /Member/ })).toBeNull();
        expect(screen.getAllByRole('button', { name: /Net/ }).length).toBeGreaterThan(0);
        // Their bar has no way into the Dispatch console they cannot open.
        expect(screen.queryByRole('button', { name: 'Dispatch console' })).toBeNull();
        cleanup();
        h.perms = new Set(['request:dispatch']);
        h.getCommsLog.mockImplementation(async () => page(NIGHT, 'all'));
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        expect(screen.getAllByRole('button', { name: /Member/ }).length).toBeGreaterThan(0);
    });

    it('a dispatcher\'s bar goes back to the Dispatch console', async () => {
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        fireEvent.click(screen.getAllByRole('button', { name: 'Dispatch console' })[0]);
        expect(h.nav).toHaveBeenCalledWith('dispatch');
    });

    it('a Client has no page: the key is refused to them and open to any member', () => {
        const base = { hasPermission: () => false, features: {}, governmentsEnabled: false };
        expect(canOpenView('comms-log', { ...base, isClient: true })).toBe(false);
        expect(canOpenView('comms-log', { ...base, isClient: false })).toBe(true);
        expect(labelForView('comms-log')).toBe('Comms log');
    });
});

describe('390 px scrolls, never clips', () => {
    it('one scrolling column with no sideways overflow, and nothing drawn wider than a phone', async () => {
        const { container } = render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        const scroll = screen.getByTestId('comms-log-scroll');
        expect(scroll.className).toMatch(/\boverflow-y-auto\b/);
        expect(scroll.className).toMatch(/\boverflow-x-hidden\b/);
        // The grid is one column until lg; the line is two columns (time, word) with the sentence under them until sm.
        expect((scroll.firstElementChild as HTMLElement).className).toMatch(/(^| )grid-cols-1( |$)/);
        const first = screen.getAllByTestId('comms-log-line')[0];
        expect(first.className).toMatch(/(^| )grid-cols-\[auto_minmax\(0,1fr\)\]( |$)/);
        expect(within(first).getByTestId('comms-log-sentence').className).toMatch(/(^| )col-span-2( |$)/);
        expect(within(first).getByTestId('comms-log-sentence').className).toMatch(/break-words/);
        for (const el of container.querySelectorAll<HTMLElement>('[class]')) {
            for (const m of el.className.toString().matchAll(/(?:^| )(?:min-w|w)-\[(\d+)px\]/g)) expect(Number(m[1]), el.className).toBeLessThanOrEqual(390);
        }
    });
});

describe('the record bar sits on the body gutter', () => {
    it('the crumbs bar has the same side padding as the PageBody under it', async () => {
        render(<CommsLogPage />);
        await screen.findAllByTestId('comms-log-line');
        const sidesOf = (el: Element): string[] => el.className.split(/\s+/).filter((c) => /^(?:md:)?px-/.test(c));
        const bar = document.querySelector('[data-page-bar]') as HTMLElement;
        const body = document.querySelector('[data-page-body]') as HTMLElement;
        expect(sidesOf(body)).toEqual(['px-4', 'md:px-8']);
        expect(sidesOf(bar)).toEqual(sidesOf(body));
    });
});
