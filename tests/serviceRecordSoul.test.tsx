import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import { recordFor, recordFetch, type PageServer } from './fixtures/memberRecordPayload';
import type { PersonnelRecord, RecordCursor, RecordOperationRow } from '../types';

// =============================================================================
// v16 — the service record's soul: what the new pieces draw is what the server sent, honestly
// =============================================================================
// The focal header, the ribbon rack, the badges, the highlight strip and the service timeline are
// new drawings of the SAME read (`personnel_record`, `personnel_history_page`). Pinned as renders of
// the real record:
//   - the ribbon rack lists every commendation the viewer was sent, newest first, and nothing else
//     (no certification, no withdrawn award), and is absent when there are none;
//   - the highlight strip says a figure could not be read, never a 0, and marks the failed cell;
//   - the timeline is one flat list of history entries and pages with the kit Pager (Older reads on);
//   - Each sits on its tab (the rack on Overview's Awards glance, said once; the citations and badges on Awards,
//     the timeline on Service, the strip on Overview).
//   - the header draws the rank's insignia when the rank has one, and the member's own line only
//     when the server sent it.

const ID = 11;

vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span data-chip="">{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;

const show = async (rec: PersonnelRecord, pages?: PageServer, tab?: string) => {
    vi.stubGlobal('fetch', vi.fn(recordFetch({ [ID]: rec }, [], pages)));
    render(<MemberRecord userId={ID} tab={tab} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
};
const section = (id: string) => document.querySelector(`[data-record-section="${id}"]`) as HTMLElement;
const cell = (key: string) => document.querySelector(`[data-band-cell="${key}"]`) as HTMLElement;
const VALE = { id: 40, name: 'Cdr Vale' };

beforeEach(() => undefined);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the ribbon rack', () => {
    it('one ribbon per commendation sent, newest first, the same award twice twice; no certification, no withdrawn award', async () => {
        await show(recordFor(ID, 'Ann Able', {
            commendations: [
                { id: 2, name: 'Lifeline', citation: 'Held the line.', awardedAt: '2026-05-02T00:00:00Z', awardedBy: VALE },
                { id: 3, name: 'Recovery under fire', icon: 'fa-solid fa-medal', citation: '', awardedAt: '2026-08-04T00:00:00Z', awardedBy: VALE },
                { id: 2, name: 'Lifeline', citation: 'Again.', awardedAt: '2025-11-20T00:00:00Z', awardedBy: null },
            ],
            certifications: [{ id: 9, name: 'Combat medic', awardedAt: '2026-09-01T00:00:00Z', awardedBy: VALE }],
            counts: { requests: { state: 'ok', data: 0 }, certifications: 1, commendations: 3 },
            events: { state: 'ok', data: [{ id: 'e1', kind: 'commendation', fromLabel: 'Long service', toLabel: null, by: VALE, at: '2026-09-02T00:00:00Z' }] },
        }));
        const rack = within(section('record-awards-glance')).getByRole('list', { name: 'Ribbon rack' });
        const names = within(rack).getAllByRole('listitem').map((li) => li.textContent);
        expect(names).toEqual(['Recovery under fire', 'Lifeline', 'Lifeline']);
        expect(names).not.toContain('Combat medic');
        expect(names).not.toContain('Long service');
        // The Awards tab's citations are the same three, in the same order, each with its own ribbon (no second rack).
        await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /^Awards/ })); });
        expect(within(section('record-commendations')).queryByRole('list', { name: 'Ribbon rack' })).toBeNull();
        const citations = within(section('record-commendations')).getByRole('list', { name: 'Citations' });
        expect(within(citations).getAllByRole('listitem').map((li) => li.querySelector('p')?.textContent)).toEqual(['Recovery under fire', 'Lifeline', 'Lifeline']);
    });

    it('no commendations: no rack, one line', async () => {
        await show(recordFor(ID, 'Ann Able', { commendations: [], counts: { requests: { state: 'ok', data: 0 }, certifications: 1, commendations: 0 } }), undefined, 'awards');
        expect(within(section('record-commendations')).queryByRole('list', { name: 'Ribbon rack' })).toBeNull();
        expect(within(section('record-commendations')).getByText('None yet.')).toBeInTheDocument();
    });
});

describe('the badges', () => {
    it('every certification the server sent is a badge, and nothing else is', async () => {
        await show(recordFor(ID, 'Ann Able', {
            certifications: [
                { id: 1, name: 'Combat medic', awardedAt: '2025-06-01T00:00:00Z', awardedBy: VALE },
                { id: 2, name: 'Heavy lift', awardedAt: '2026-01-14T00:00:00Z', awardedBy: null },
            ],
            counts: { requests: { state: 'ok', data: 0 }, certifications: 2, commendations: 1 },
        }), undefined, 'awards');
        const badges = within(section('record-certifications')).getByRole('list', { name: 'Certification badges' });
        expect(within(badges).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            expect.stringContaining('Heavy lift'),
            expect.stringContaining('Combat medic'),
        ]);
    });
});

describe('the highlight strip', () => {
    it('a figure that could not be read says so, never a 0, and marks that cell', async () => {
        await show(recordFor(ID, 'Ann Able', {
            counts: { requests: { state: 'unavailable' }, operations: { state: 'unavailable' }, certifications: 0, commendations: 0 },
            certifications: [], commendations: [],
        }));
        for (const key of ['operations', 'requests']) {
            expect(cell(key)).toHaveTextContent("Couldn't read");
            expect(cell(key)).not.toHaveTextContent(/\b0\b/);
            expect(cell(key).querySelector('.fa-triangle-exclamation')).not.toBeNull();
        }
        // A count of nothing says None yet, not the failure mark.
        cleanup();
        vi.unstubAllGlobals();
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 0 }, operations: { state: 'ok', data: 0 }, certifications: 0, commendations: 0 } }));
        expect(cell('requests')).toHaveTextContent('None yet');
        expect(cell('requests').querySelector('.fa-triangle-exclamation')).toBeNull();
    });

    it('w6: the strip is Operations then Requests, the server\'s counts; tenure is the service line\'s, never a strip cell', async () => {
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 61 }, operations: { state: 'ok', data: 84 }, certifications: 1, commendations: 1 } }));
        const keys = Array.from(document.querySelectorAll('[data-band-cell]')).map((c) => c.getAttribute('data-band-cell'));
        expect(keys).toEqual(['operations', 'requests']);
        expect(cell('operations')).toHaveTextContent('84');
        expect(cell('requests')).toHaveTextContent('61');
    });
});

describe('the service timeline', () => {
    const opId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const ranAt = (i: number) => new Date(Date.UTC(2026, 8, 1) - i * 3_600_000).toISOString();
    const op = (i: number): RecordOperationRow => ({ id: opId(i), name: `Op ${i}`, status: 'Concluded' as never, at: ranAt(i), role: null });
    const cursorAt = (i: number): RecordCursor => ({ before: ranAt(i), beforeId: opId(i) });

    it('one flat list of history entries on a rail, and Older reads the next page onto it', async () => {
        const pages: PageServer = (q) => {
            const from = Array.from({ length: 40 }, (_, i) => i).findIndex((i) => ranAt(i) === q.get('before')) + 1;
            const rows = Array.from({ length: 40 - from }, (_, k) => op(from + k));
            return { body: { state: 'ok', data: { rows, next: null } } };
        };
        await show(recordFor(ID, 'Ann Able', {
            isSelf: true,
            counts: { requests: { state: 'ok', data: 0 }, operations: { state: 'ok', data: 40 }, certifications: 0, commendations: 0 },
            certifications: [], commendations: [],
            operations: { state: 'ok', data: Array.from({ length: 25 }, (_, i) => op(i)) },
            operationsNext: cursorAt(24),
            requests: { state: 'ok', data: [] },
            requestsNext: null,
        }), pages, 'service');
        // The Pager now sits under the card, so it is found in the section's wrapper. The section is a loading card until the lazy stream lands, so wait on the live section before holding it.
        await waitFor(() => expect(within(section('record-history').parentElement as HTMLElement).getByRole('button', { name: 'Older' })).toBeInTheDocument());
        const hist = section('record-history');
        const list = within(hist).getByRole('list', { name: 'Service history entries' });
        expect(list).toHaveAttribute('data-timeline');
        expect(within(list).getAllByRole('listitem')).toHaveLength(25);
        expect(list.querySelectorAll('[data-timeline-node="accent"]')).toHaveLength(25);
        await act(async () => { fireEvent.click(within(hist.parentElement as HTMLElement).getByRole('button', { name: 'Older' })); });
        await waitFor(() => expect(within(hist).getByRole('list', { name: 'Service history entries' }).querySelectorAll('li')).toHaveLength(15));
        const page2 = within(hist).getByRole('list', { name: 'Service history entries' });
        expect(within(hist.parentElement as HTMLElement).queryByRole('button', { name: 'Older' })).toBeNull();
        expect(within(page2).getAllByRole('listitem')[0]).toHaveTextContent('Op 25');
        expect(within(page2).getAllByRole('listitem')[14]).toHaveTextContent('Op 39');
    });

    it('a commendation entry is marked out; a withdrawal reads as words in the risk tone', async () => {
        await show(recordFor(ID, 'Ann Able', {
            events: { state: 'ok', data: [{ id: 'e9', kind: 'commendation', fromLabel: 'Rescue Star', toLabel: null, by: VALE, at: '2026-09-20T00:00:00Z' }] },
        }), undefined, 'service');
        const list = within(section('record-history')).getByRole('list', { name: 'Service history entries' });
        const withdrawn = Array.from(list.querySelectorAll('li[data-history-kind="changes"]')).find((li) => li.textContent?.includes('Rescue Star withdrawn')) as HTMLElement;
        expect(withdrawn.querySelector('[data-timeline-node="risk"]')).not.toBeNull();
        const award = list.querySelector('li[data-history-kind="awards"]') as HTMLElement;
        expect(award).toHaveTextContent('Commended: Recovery under fire');
        expect(award.querySelector('[data-timeline-node="warn"]')).not.toBeNull();
    });

    // The owner, 5 Dec 2026: "Service history needs colour differentials so postings, requests, operations etc. stand apart."
    it('each kind of entry wears its own tone on its node and its edge, and still says what it is in words', async () => {
        const day = (d: number) => `2026-09-${String(d).padStart(2, '0')}T00:00:00Z`;
        await show(recordFor(ID, 'Ann Able', {
            isSelf: true,
            counts: { requests: { state: 'ok', data: 1 }, operations: { state: 'ok', data: 1 }, certifications: 1, commendations: 1 },
            operations: { state: 'ok', data: [op(1)] },
            operationsNext: null,
            requests: { state: 'ok', data: [{ id: 'SR-1001', serviceType: 'Medical', status: 'Completed' as never, at: day(2) }] },
            requestsNext: null,
            positions: { state: 'ok', data: [{ kind: 'hr', id: 7, organizationId: 'o', userId: ID, positionId: 4, positionName: 'Rescue Pilot', startedAt: day(3), endedAt: day(4) }] },
            events: { state: 'ok', data: [
                { id: 'r1', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: VALE, at: day(5) },
                { id: 'w1', kind: 'commendation', fromLabel: 'Rescue Star', toLabel: null, by: VALE, at: day(6) },
            ] },
        }), undefined, 'service');
        const list = within(section('record-history')).getByRole('list', { name: 'Service history entries' });
        const toneOf = (kind: string, words: string) => {
            const li = Array.from(list.querySelectorAll<HTMLElement>(`li[data-history-kind="${kind}"]`)).find((el) => el.textContent?.includes(words)) as HTMLElement;
            expect(li).toBeDefined();
            const node = li.querySelector('[data-timeline-node]')?.getAttribute('data-timeline-node');
            // The edge rule is the node's tone, quieter, and never a fill behind the whole row.
            expect(li.getAttribute('data-timeline-edge')).toBe(node);
            return node;
        };
        const tones = {
            operations: toneOf('operations', 'Op 1'),
            requests: toneOf('requests', 'Medical'),
            awards: toneOf('awards', 'Commended: Recovery under fire'),
            certificate: toneOf('awards', 'Certified: Combat medic'),
            posted: toneOf('postings', 'Posted to Rescue Pilot'),
            left: toneOf('postings', 'Left Rescue Pilot'),
            changes: toneOf('changes', 'Rank changed to Lieutenant'),
            withdrawn: toneOf('changes', 'Rescue Star withdrawn'),
        };
        expect(tones).toEqual({
            operations: 'accent', requests: 'info', awards: 'warn', certificate: 'warn', posted: 'ok', left: 'ok', changes: 'neutral', withdrawn: 'risk',
        });
        // Five kinds, five tones: postings, requests and operations never share one.
        expect(new Set([tones.operations, tones.requests, tones.awards, tones.posted, tones.changes]).size).toBe(5);
    });
});

describe('the focal header', () => {
    it('the rank with its insignia when it has one, a mark when it does not', async () => {
        const base = recordFor(ID, 'Ann Able');
        await show({ ...base, subject: { ...base.subject, rank: { name: 'Lieutenant', iconUrl: 'https://cdn.example.org/lt.png' } } });
        const rank = document.querySelector('[data-record-rank]') as HTMLElement;
        expect(rank).toHaveTextContent('Lieutenant');
        expect(rank.querySelector('img')).toHaveAttribute('src', 'https://cdn.example.org/lt.png');
        // 28 px, the card's size: a member's own record is where their rank is worn largest.
        expect(rank.querySelector('[data-rank-insignia]')).toHaveClass('h-7');
        cleanup();
        await show(base);
        const plain = document.querySelector('[data-record-rank]') as HTMLElement;
        expect(plain.querySelector('img')).toBeNull();
        expect(plain.querySelector('i')).not.toBeNull();
    });

    it('an insignia that will not load falls back to the mark, and the posts held draw the same one', async () => {
        const base = recordFor(ID, 'Ann Able');
        await show({ ...base, subject: { ...base.subject, rank: { name: 'Lieutenant', iconUrl: 'https://cdn.example.org/lt.png' } } });
        expect(document.querySelector('[data-posts-rank] [data-rank-insignia] img')).toHaveAttribute('src', 'https://cdn.example.org/lt.png');
        const rank = document.querySelector('[data-record-rank]') as HTMLElement;
        fireEvent.error(rank.querySelector('img') as HTMLImageElement);
        expect(rank.querySelector('img')).toBeNull();
        expect(rank.querySelector('i')).not.toBeNull();
    });

    it("the member's own line only when the server sent it", async () => {
        await show(recordFor(ID, 'Ann Able', { profile: { intro: 'I fly medical.' } }));
        expect(document.querySelector('[data-record-intro]')).toHaveTextContent('I fly medical.');
        cleanup();
        await show(recordFor(ID, 'Ann Able', { profile: { callsign: 'Ghost' } }));
        expect(document.querySelector('[data-record-intro]')).toBeNull();
    });
});

describe('the history filter (review)', () => {
    it('a kind whose read failed shows no count, never a 0, and All shows none with it', async () => {
        await show(recordFor(ID, 'Ann Able', {
            counts: { requests: { state: 'unavailable' }, operations: { state: 'unavailable' }, certifications: 0, commendations: 1 },
            operations: { state: 'unavailable' }, requests: { state: 'unavailable' },
            positions: { state: 'unavailable' }, events: { state: 'unavailable' }, eventsMeta: null,
            certifications: [], commendations: [{ id: 2, name: 'Lifeline', citation: '', awardedAt: '2026-05-02T00:00:00Z', awardedBy: VALE }],
        }), undefined, 'service');
        const group = screen.getByRole('group', { name: 'Filter the history' });
        for (const label of ['All', 'Operations', 'Requests', 'Postings', 'Changes']) {
            const chip = within(group).getByRole('button', { name: label });
            expect(chip).not.toHaveTextContent(/\d/);
        }
        // Awards were read: their count stands.
        expect(within(group).getByRole('button', { name: 'Awards 1' })).toBeInTheDocument();
    });

    it('every read ok: each chip carries its count; a kind with nothing in it is not offered (All always is)', async () => {
        await show(recordFor(ID, 'Ann Able', { certifications: [], commendations: [] }), undefined, 'service');
        const group = screen.getByRole('group', { name: 'Filter the history' });
        expect(within(group).getByRole('button', { name: /^All 0$/ })).toBeInTheDocument();
        expect(within(group).queryByRole('button', { name: /^Awards/ })).toBeNull();
        cleanup();
        await show(recordFor(ID, 'Ann Able'), undefined, 'service');
        expect(within(screen.getByRole('group', { name: 'Filter the history' })).getByRole('button', { name: /^Awards 2$/ })).toBeInTheDocument();
    });

    it('a citation reads the same in the history as on the card: in quotes', async () => {
        await show(recordFor(ID, 'Ann Able', { certifications: [], commendations: [{ id: 2, name: 'Lifeline', citation: 'Held the line.', awardedAt: '2026-05-02T00:00:00Z', awardedBy: VALE }] }));
        const quoted = '“Held the line.”';
        // Overview's latest citation, the Awards card and the history: one way of quoting.
        expect(within(section('record-awards-glance')).getByText(quoted)).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /^Awards/ })); });
        expect(within(section('record-commendations')).getByText(quoted)).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /^Service/ })); });
        expect(within(section('record-history')).getByText(quoted)).toBeInTheDocument();
    });
});
