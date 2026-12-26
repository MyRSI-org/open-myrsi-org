import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, cleanup } from '@testing-library/react';

// =============================================================================
// Records, read from `academy_records` alone.
//   - Each band fails on its OWN to Unavailable in words: never a 0, a figure or a confident empty for a band that could
//     not be read, and the other two still draw.
//   - No per-member rate anywhere: no member line carries a percentage or a rate, in the page or in a CSV; the one rate
//     is the org's show rate, from the reader's two exact counts, and none at all when nobody was marked.
//   - Band 1 pages who lacks a certificate on the reader's cursor; band 2 tiles and Review, "Still holds it" for an awarder
//     only; every CSV goes through lib/academyCsv.ts and comes out defused.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answers: {} as Record<string, unknown>,
    fail: new Set<string>(),
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    addToast: vi.fn(),
    download: vi.fn((_name: string, _content: string) => undefined),
    perms: new Set<string>(['academy:view', 'academy:manage']),
    members: [{ id: 21, name: 'Mira Sovik', roleId: 2 }, { id: 99, name: 'A Client', roleId: 1 }] as Array<{ id: number; name: string; roleId: number }>,
    rosterState: 'loaded' as 'pending' | 'loaded' | 'missing',
    refreshRoster: vi.fn(async () => {}),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail.has(subset)) throw Object.assign(new Error('down'), { status: 500 });
            if (!(subset in h.answers)) throw new Error(`no answer for ${subset}`);
            return structuredClone(h.answers[subset]);
        },
    },
}));
vi.mock('../lib/csv', async (orig) => ({ ...(await orig<typeof import('../lib/csv')>()), downloadCsv: h.download }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 55, permissions: [...h.perms] }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, units: [], members: h.members, orgMeta: { clientRoleId: 1 } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ rosterState: h.rosterState, refreshRoster: h.refreshRoster }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import RecordsPage from '../components/views/academy/records/RecordsPage';

const ok = <T,>(data: T) => ({ state: 'ok', data });
const OFF = { state: 'unavailable' };
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const NOW = Date.now();
const inDays = (d: number) => new Date(NOW + d * 86_400_000).toISOString();

const holders = ok({ of: 412, rows: [{ certificate: { id: 7, name: 'Field Medic' }, holders: 41 }, { certificate: { id: 8, name: '=HYPERLINK("http://x")' }, holders: 3 }] });
const currency = ok([
    { certificate: { id: 7, name: 'Field Medic' }, refreshMonths: 12, holders: 41, dueSoon: 11, lapsed: 0, earliestDue: inDays(18) },
    { certificate: { id: 4, name: 'SAR Pilot I' }, refreshMonths: 6, holders: 9, dueSoon: 0, lapsed: 2, earliestDue: inDays(-3) },
]);
const working = ok({ completedLast90: 38, completedPrior90: 29, finishedNotSignedOff: 14, finishedOldestAt: inDays(-31), showMarked: 400, showPresentOrLate: 312, quietCourses: 3 });
const base = (over: Record<string, unknown> = {}) => ({ academyRecords: { holders, currency, working, ...over } });
const lacking = (rows: unknown[], next: string | null = null) => ({
    academyRecords: { holders, currency, working, lacking: ok({ certificationId: 7, rows, meta: { cap: 50, returned: rows.length, saturated: false, oldestIncludedAt: null }, next }) },
});
const LACKING = [
    { member: person(21, 'Mira Sovik'), unitId: null, meets: { met: 2, of: 3 }, asksPosition: false },
    { member: person(22, 'Joss Brandt'), unitId: null, asksPosition: true },
];
const due = (state: string, rows: unknown[]) => ({ academyRecords: { holders, currency, working, due: ok({ certificationId: 4, state, rows, next: null }) } });

const mount = async () => {
    const r = render(<RecordsPage />);
    await act(async () => undefined);
    return r;
};
const band = (id: string) => screen.getByTestId(id);

beforeEach(() => {
    h.answers = { academy_records: base() };
    h.fail = new Set();
    h.reads = [];
    h.rpc.mockClear();
    h.download.mockClear();
    h.perms = new Set(['academy:view', 'academy:manage']);
});

describe('each band is its own read: Unavailable on its own, never a 0', () => {
    it('all three read: the holders, the currency tiles and the four figures', async () => {
        await mount();
        expect(h.reads).toEqual(['academy_records']);
        expect(screen.getByTestId('records-readonly')).toHaveTextContent('Read-only. Nothing here changes a record.');
        expect(within(band('records-missing')).getAllByTestId('records-holders-row')[0]).toHaveTextContent('41 of 412 hold it');
        const tiles = within(band('records-stale')).getAllByTestId('records-currency-tile').map((t) => t.textContent);
        expect(tiles).toEqual(['In 18d', 'Lapsed']);
        const figures = within(band('records-working')).getByTestId('records-figures');
        expect(figures).toHaveTextContent('38');
        expect(figures).toHaveTextContent('+9 on the 90 days before');
        expect(figures).toHaveTextContent('14');
        expect(figures).toHaveTextContent('oldest 31 days');
        expect(screen.getByTestId('records-show-rate')).toHaveTextContent('78%');
        expect(figures).toHaveTextContent('312 of 400 marked present or late');
    });

    for (const [key, testid, others] of [
        ['holders', 'records-missing', ['records-stale', 'records-working']],
        ['currency', 'records-stale', ['records-missing', 'records-working']],
        ['working', 'records-working', ['records-missing', 'records-stale']],
    ] as const) {
        it(`${key} unavailable: that band says so in words, draws no figure or row, and the others still draw`, async () => {
            h.answers = { academy_records: base({ [key]: OFF }) };
            await mount();
            const b = band(testid);
            expect(within(b).getByRole('status')).toHaveTextContent("Couldn't read");
            expect(b.querySelector('[data-academy-unavailable]')).not.toBeNull();
            expect(b).not.toHaveTextContent(/\b0\b/);
            expect(within(b).queryByTestId('records-csv')).toBeNull();
            expect(b.querySelectorAll('[data-figure-count], [data-testid="records-holders-row"], [data-testid="records-currency-row"]')).toHaveLength(0);
            for (const o of others) expect(band(o).querySelector('[data-academy-unavailable]'), o).toBeNull();
        });
    }

    // Sweep: Try again on a band reads the whole page again; when that read fails the old band stays, and the page says
    // the read failed, never leaving the press with no word. The next good read takes the line away.
    it('a Try again that fails keeps the band and says the read failed; a later good read clears it', async () => {
        h.answers = { academy_records: base({ working: OFF }) };
        await mount();
        expect(screen.queryByTestId('records-again-failed')).toBeNull();
        h.fail.add('academy_records');
        await act(async () => { within(band('records-working')).getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(screen.getByTestId('records-again-failed')).toHaveTextContent("Couldn't read the records again."));
        expect(band('records-working').querySelector('[data-academy-unavailable]')).not.toBeNull();
        h.fail.clear();
        h.answers = { academy_records: base() };
        await act(async () => { within(band('records-working')).getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(screen.queryByTestId('records-again-failed')).toBeNull());
    });

    it('a band not in its shape is that band Unavailable, never part of it drawn', async () => {
        h.answers = { academy_records: base({ working: ok({ completedLast90: 3 }) }) };
        await mount();
        expect(band('records-working').querySelector('[data-academy-unavailable]')).not.toBeNull();
        expect(band('records-missing').querySelector('[data-academy-unavailable]')).toBeNull();
    });

    it('the whole read failing is Unavailable in words, no band drawn; Try again reads again', async () => {
        h.fail.add('academy_records');
        await mount();
        expect(screen.getByTestId('records-unavailable')).toHaveTextContent("Couldn't read the records.");
        expect(screen.queryByTestId('records-missing')).toBeNull();
        h.fail.clear();
        await act(async () => { within(screen.getByTestId('records-unavailable')).getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(screen.getByTestId('records-missing')).toBeInTheDocument());
    });

    it('none only on a read that succeeded', async () => {
        h.answers = { academy_records: base({ holders: ok({ of: 10, rows: [] }), currency: ok([]) }) };
        await mount();
        expect(screen.getByTestId('records-missing-none')).toHaveTextContent('No certificates yet.');
        expect(screen.getByTestId('records-stale-none')).toHaveTextContent('No certificate has a refresh interval.');
    });
});

describe('no per-member rate anywhere', () => {
    it('no member line carries a rate, on the page or in a CSV; the show rate is the org\'s alone', async () => {
        h.answers['academy_records&cert=7'] = lacking(LACKING);
        h.answers['academy_records&cert=4&due=lapsed'] = due('lapsed', [{ member: person(31, 'Rin Hale'), awardedAt: inDays(-400), reviewedAt: null, dueAt: inDays(-3), lapsed: true }]);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        const memberRows = screen.getAllByTestId('records-lacking-row');
        expect(memberRows).toHaveLength(2);
        for (const r of memberRows) expect(r).not.toHaveTextContent(/%|\brate\b/i);
        await act(async () => { screen.getByRole('button', { name: 'Review SAR Pilot I' }).click(); });
        const dueRows = screen.getAllByTestId('records-due-row');
        for (const r of dueRows) expect(r).not.toHaveTextContent(/%|\brate\b/i);
        // Every CSV the page offers: no rate column, no percentage cell.
        for (const b of screen.getAllByTestId('records-csv')) await act(async () => { b.click(); });
        expect(h.download.mock.calls.length).toBeGreaterThanOrEqual(5);
        for (const [, content] of h.download.mock.calls) expect(content).not.toMatch(/%|\brate\b/i);
        // The one percentage on the page is the org's show rate.
        const percents = Array.from(document.querySelectorAll('body *')).filter((el) => el.children.length === 0 && /%/.test(el.textContent ?? ''));
        expect(percents.map((el) => el.getAttribute('data-testid'))).toEqual(['records-show-rate']);
    });

    it('nobody marked: no rate at all, never 0%', async () => {
        h.answers = { academy_records: base({ working: ok({ completedLast90: 0, completedPrior90: 0, finishedNotSignedOff: 0, finishedOldestAt: null, showMarked: 0, showPresentOrLate: 0, quietCourses: 0 }) }) };
        await mount();
        expect(screen.queryByTestId('records-show-rate')).toBeNull();
        expect(screen.getByTestId('records-show-none')).toHaveTextContent('Nobody marked');
        expect(band('records-working')).not.toHaveTextContent('0%');
    });
});

describe('band 1: who is missing what', () => {
    it('picking a certificate reads its page of who lacks it: meets, the position that asks for it, the training record', async () => {
        h.answers['academy_records&cert=7'] = lacking(LACKING, 'CURSOR1');
        h.answers['academy_records&cert=7&lacking_after=CURSOR1'] = lacking([{ member: person(23, 'Ola Tern'), unitId: null, asksPosition: false }]);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        expect(h.reads).toContain('academy_records&cert=7');
        const [mira, joss] = screen.getAllByTestId('records-lacking-row');
        expect(mira).toHaveTextContent('Mira Sovik');
        expect(mira).toHaveTextContent('meets 2 of 3 for the course that awards it');
        expect(joss).toHaveTextContent('holds a position that asks for it');
        expect(within(mira).getByTestId('records-training-record')).toHaveAttribute('href', '?view=academy&member=21');
        await act(async () => { within(mira).getByTestId('records-training-record').click(); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'member', id: '21' } });
        // The reader's cursor, never a page counted in the browser.
        await act(async () => { screen.getByRole('button', { name: /next/i }).click(); });
        await waitFor(() => expect(screen.getAllByTestId('records-lacking-row').map((r) => r.textContent)).toEqual([expect.stringContaining('Ola Tern')]));
        expect(h.reads).toContain('academy_records&cert=7&lacking_after=CURSOR1');
    });

    it('who lacks it could not be read: Unavailable, never "every member holds it"', async () => {
        h.answers['academy_records&cert=7'] = base({ lacking: OFF });
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        await waitFor(() => expect(screen.getByTestId('records-lacking-unavailable')).toBeInTheDocument());
        expect(screen.queryByTestId('records-lacking-none')).toBeNull();
    });

    it('an empty page on a read that succeeded says every member holds it', async () => {
        h.answers['academy_records&cert=7'] = lacking([]);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        await waitFor(() => expect(screen.getByTestId('records-lacking-none')).toHaveTextContent('Every member holds it.'));
    });
});

describe('band 1: who holds it (v15 Reporting › Certification Holders)', () => {
    const holding = (rows: unknown[], next: string | null = null) => ({
        academyRecords: { holders, currency, working, holding: ok({ certificationId: 7, rows, meta: { cap: 50, returned: rows.length, saturated: false, oldestIncludedAt: null }, next }) },
    });
    const HOLDING = [
        { member: person(31, 'Rin Hale'), unitId: null, awardedAt: '2026-03-11T09:00:00Z', awardedBy: person(40, 'K. Varen') },
        { member: person(32, 'Deke Ruhl'), unitId: null, awardedAt: '2026-06-02T09:00:00Z', awardedBy: null },
    ];

    it('every certificate with holders names them: award date, awarder, training record, the CSV, paged on the reader\'s cursor', async () => {
        h.answers['academy_records&cert=7&side=holds'] = holding(HOLDING, 'HCURSOR');
        h.answers['academy_records&cert=7&side=holds&holders_after=HCURSOR'] = holding([{ member: person(33, 'Ola Tern'), unitId: null, awardedAt: null, awardedBy: null }]);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who holds Field Medic' }).click(); });
        expect(h.reads).toContain('academy_records&cert=7&side=holds');
        const [rin, deke] = screen.getAllByTestId('records-holding-row');
        expect(rin).toHaveTextContent('Rin Hale');
        expect(rin).toHaveTextContent('awarded d(2026-03-11) · by K. Varen');
        expect(deke).toHaveTextContent('awarded d(2026-06-02)');
        expect(deke).not.toHaveTextContent('by ');
        expect(within(rin).getByTestId('records-training-record')).toHaveAttribute('href', '?view=academy&member=31');
        expect(screen.getByTestId('records-holding')).toHaveTextContent('41 of 412 hold it');
        await act(async () => { within(screen.getByTestId('records-holding')).getByTestId('records-csv').click(); });
        const [name, content] = h.download.mock.calls[0];
        expect(name).toBe('academy-holding-field-medic.csv');
        expect(content).toContain('Rin Hale');
        expect(content).toContain('K. Varen');
        await act(async () => { screen.getByRole('button', { name: /next/i }).click(); });
        await waitFor(() => expect(screen.getAllByTestId('records-holding-row').map((r) => r.textContent)).toEqual([expect.stringContaining('Ola Tern')]));
        expect(h.reads).toContain('academy_records&cert=7&side=holds&holders_after=HCURSOR');
    });

    it('the side switch moves between who lacks it and who holds it on the picked certificate', async () => {
        h.answers['academy_records&cert=7'] = lacking(LACKING);
        h.answers['academy_records&cert=7&side=holds'] = holding(HOLDING);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        expect(screen.getAllByTestId('records-lacking-row')).toHaveLength(2);
        await act(async () => { screen.getByRole('radio', { name: 'Who holds it' }).click(); });
        await waitFor(() => expect(screen.getAllByTestId('records-holding-row')).toHaveLength(2));
        expect(screen.queryByTestId('records-lacking')).toBeNull();
    });

    it('could not be read: Unavailable, never "nobody holds it"; a certificate nobody holds offers no list', async () => {
        h.answers = { academy_records: base({ holders: ok({ of: 412, rows: [{ certificate: { id: 7, name: 'Field Medic' }, holders: 41 }, { certificate: { id: 9, name: 'Unclaimed' }, holders: 0 }] }) }) };
        h.answers['academy_records&cert=7&side=holds'] = base({ holding: OFF });
        await mount();
        expect(screen.queryByRole('button', { name: 'Who holds Unclaimed' })).toBeNull();
        await act(async () => { screen.getByRole('button', { name: 'Who holds Field Medic' }).click(); });
        await waitFor(() => expect(screen.getByTestId('records-holding-unavailable')).toBeInTheDocument());
        expect(screen.queryByTestId('records-holding-none')).toBeNull();
    });
});

describe('the bands\' verbs ride on the read\'s remedies (1l: Add to intake, Open refresher)', () => {
    const COURSE = '00000000-0000-4000-8000-0000000000a7';
    const RUN = '00000000-0000-4000-8000-0000000005a7';
    const remedy = (cert: number, seatsLeft: number | null = 3) => ({
        certificationId: cert, courseId: COURSE, courseTitle: 'Medic I',
        nextIntake: { sessionId: RUN, title: 'Intake 4', startsAt: '2099-02-01T10:00:00Z', endsAt: null, location: null, seatsLeft },
    });

    it('who lacks it: the next intake named, Add to intake puts the member on it and says so', async () => {
        h.answers = { academy_records: base({ remedies: ok({ 7: remedy(7) }) }) };
        h.answers['academy_records&cert=7'] = lacking(LACKING);
        h.rpc.mockResolvedValueOnce(1);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        expect(screen.getByTestId('records-intake')).toHaveTextContent('Medic I');
        expect(screen.getByTestId('records-intake')).toHaveTextContent('next intake Intake 4 · d(2099-02-01)');
        const [mira] = screen.getAllByTestId('records-lacking-row');
        await act(async () => { within(mira).getByRole('button', { name: 'Add Mira Sovik to Intake 4' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:assign_students', { sessionId: RUN, studentIds: [21] });
        expect(h.addToast).toHaveBeenCalledWith('Added to Intake 4.', null, '', { variant: 'success' });
        await waitFor(() => expect(within(screen.getAllByTestId('records-lacking-row')[0]).getByTestId('records-added')).toHaveTextContent('On Intake 4'));
    });

    it('no verb without a remedy read, or on a full intake (hidden, never greyed)', async () => {
        h.answers = { academy_records: base({ remedies: OFF }) };
        h.answers['academy_records&cert=7'] = lacking(LACKING);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        expect(screen.getAllByTestId('records-lacking-row')).toHaveLength(2);
        expect(screen.queryByTestId('records-add-to-intake')).toBeNull();
        expect(screen.queryByTestId('records-open-refresher')).toBeNull();
    });

    it('a full intake is named full and offers no Add to intake', async () => {
        h.answers = { academy_records: base({ remedies: ok({ 7: remedy(7, 0) }) }) };
        h.answers['academy_records&cert=7'] = lacking(LACKING);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Who lacks Field Medic' }).click(); });
        expect(screen.getByTestId('records-intake')).toHaveTextContent('full');
        expect(screen.queryByTestId('records-add-to-intake')).toBeNull();
    });

    it('whose certificate is going stale: Open refresher opens the course that awards it', async () => {
        h.answers = { academy_records: base({ remedies: ok({ 7: remedy(7) }) }) };
        await mount();
        const rows = within(band('records-stale')).getAllByTestId('records-currency-row');
        const open = within(rows[0]).getByTestId('records-open-refresher');
        expect(open).toHaveAttribute('href', `?view=academy&course=${COURSE}`);
        expect(within(rows[1]).queryByTestId('records-open-refresher')).toBeNull();
        await act(async () => { open.click(); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: COURSE } });
    });
});

describe('band 2: whose certificate is going stale', () => {
    const lapsedAnswer = () => due('lapsed', [{ member: person(31, 'Rin Hale'), awardedAt: '2025-01-02T00:00:00Z', reviewedAt: null, dueAt: '2026-01-02T00:00:00Z', lapsed: true }]);

    it('Review opens the holders by due date; "Still holds it" for an awarder sends the review and reads again', async () => {
        h.perms = new Set(['academy:view', 'academy:manage', 'admin:award:certification']);
        h.answers['academy_records&cert=4&due=lapsed'] = lapsedAnswer();
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Review SAR Pilot I' }).click(); });
        const row = screen.getByTestId('records-due-row');
        expect(row).toHaveTextContent('Rin Hale');
        expect(row).toHaveTextContent('Lapsed d(2026-01-02)');
        const before = h.reads.length;
        await act(async () => { within(row).getByTestId('records-still-holds').click(); });
        expect(h.rpc).toHaveBeenCalledWith('admin:review_certification', { targetUserId: 31, certificationId: 4 });
        await waitFor(() => expect(h.reads.length).toBeGreaterThan(before));
        expect(h.reads.slice(before)).toEqual(expect.arrayContaining(['academy_records&cert=4&due=lapsed', 'academy_records']));
    });

    it('an awarder is not offered it on their own row, an admin who sets the roles is', async () => {
        h.perms = new Set(['academy:view', 'academy:manage', 'admin:award:certification']);
        h.answers['academy_records&cert=4&due=lapsed'] = due('lapsed', [
            { member: person(55, 'Me Myself'), awardedAt: '2025-01-02T00:00:00Z', reviewedAt: null, dueAt: '2026-01-02T00:00:00Z', lapsed: true },
            { member: person(31, 'Rin Hale'), awardedAt: '2025-01-02T00:00:00Z', reviewedAt: null, dueAt: '2026-01-02T00:00:00Z', lapsed: true },
        ]);
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Review SAR Pilot I' }).click(); });
        const [mine, theirs] = screen.getAllByTestId('records-due-row');
        expect(within(mine).queryByTestId('records-still-holds')).toBeNull();
        expect(within(theirs).getByTestId('records-still-holds')).toBeInTheDocument();
        cleanup();
        h.perms.add('admin:config:roles');
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Review SAR Pilot I' }).click(); });
        expect(screen.getAllByTestId('records-still-holds')).toHaveLength(2);
    });

    it('a Learning Manager who is not an awarder reads the holders and is offered nothing (hidden, never greyed)', async () => {
        h.answers['academy_records&cert=4&due=lapsed'] = lapsedAnswer();
        await mount();
        await act(async () => { screen.getByRole('button', { name: 'Review SAR Pilot I' }).click(); });
        expect(screen.getByTestId('records-due-row')).toBeInTheDocument();
        expect(screen.queryByTestId('records-still-holds')).toBeNull();
    });
});

describe('the CSVs go through the shared writer, defused', () => {
    it('a certificate named like a formula downloads as text', async () => {
        await mount();
        await act(async () => { within(band('records-missing')).getByTestId('records-csv').click(); });
        const [name, content] = h.download.mock.calls[0];
        expect(name).toBe('academy-holders.csv');
        expect(content).toContain(`"'=HYPERLINK(""http://x"")"`);
        expect(content).not.toMatch(/(^|,)"=HYPERLINK/m);
    });
});

describe('a training record for any member', () => {
    it('Find a member offers live members off the Client role by its ROLE ID, each opening their training record', async () => {
        await mount();
        await act(async () => { screen.getByTestId('records-find-member').click(); });
        const found = screen.getAllByTestId('records-member-candidate');
        expect(found.map((f) => within(f).getByTestId('member-chip').textContent)).toEqual(['Mira Sovik']);
        expect(within(found[0]).getByTestId('records-training-record')).toHaveAttribute('href', '?view=academy&member=21');
    });
});

describe('Find a member never says "Nobody matches." over a roster that was not read', () => {
    it('the roster not read: "Couldn\'t read the members." with Try again; read and empty of matches: "Nobody matches."', async () => {
        const members = h.members;
        try {
            h.members = [];
            h.rosterState = 'missing';
            h.refreshRoster.mockClear();
            await mount();
            await act(async () => { screen.getByTestId('records-find-member').click(); });
            const picker = screen.getByTestId('records-member-picker');
            expect(within(picker).getByTestId('records-member-none')).toHaveTextContent("Couldn't read the members.");
            expect(within(picker).queryByText('Nobody matches.')).toBeNull();
            await act(async () => { within(picker).getByRole('button', { name: 'Try again' }).click(); });
            expect(h.refreshRoster).toHaveBeenCalledTimes(1);
            cleanup();
            h.rosterState = 'loaded';
            await mount();
            await act(async () => { screen.getByTestId('records-find-member').click(); });
            expect(within(screen.getByTestId('records-member-picker')).getByTestId('records-member-none')).toHaveTextContent('Nobody matches.');
        } finally {
            h.members = members;
            h.rosterState = 'loaded';
        }
    });
});
