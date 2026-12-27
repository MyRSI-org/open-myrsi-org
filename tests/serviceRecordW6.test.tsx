import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import { ConductRecordType, type PersonnelRecord } from '../types';
import { MOTION_ATTR } from '../lib/motion';

// =============================================================================
// w6, the service record (owner, 30 Nov 2026: "Happy with the new service record design."), behaviour
// =============================================================================
// Renders of the real record, one rule per block:
//   - the header: identity, rank, unit (its page where the viewer may open it), the clearance with its markers as one
//     phrase, tenure, over the unit's own banner;
//   - the service line: every mark at its date's share of the span from the join date to today, in date order; a part
//     the server could not read draws nothing; the rank lane from where rank history begins;
//   - its motion: the line draws once in 480 ms and the marks land in date order; Reduce motion draws it complete;
//   - the Private card: conduct, clearance history and the member's own notes, each fold only as the server sent it
//     (yourself, a staff reader of another member, another member).

const ID = 11;
const h = vi.hoisted(() => ({ units: [] as Array<{ id: number; name: string; bannerUrl?: string | null; logoUrl?: string | null }> }));

vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null, units: h.units }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span data-chip="">{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const ServiceLine = (await import('../components/views/personnel/record/ServiceLine')).default;
const { LINE_DRAW_MS } = await import('../components/views/personnel/record/ServiceLine');
const { HISTORY_HEADING_ID } = await import('../components/views/personnel/record/HistoryStream');
const { axisYears, serviceLineOf, AXIS_GLYPH_PX } = await import('../components/views/personnel/record/serviceLineModel');

const show = async (rec: PersonnelRecord, openUnit?: (id: number) => void) => {
    vi.stubGlobal('fetch', vi.fn(recordFetch({ [ID]: rec })));
    render(<MemberRecord userId={ID} historyOpeners={openUnit ? { unit: openUnit } : undefined} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
};
const header = () => document.querySelector('[data-record-header]') as HTMLElement;
const fold = (id: string) => document.querySelector(`[data-private-fold="${id}"]`) as HTMLElement | null;

beforeEach(() => { h.units = []; });
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute(MOTION_ATTR);
});

describe('the record header', () => {
    it('identity, rank, unit, the clearance with its marker as one phrase, and tenure, over the unit\'s own banner', async () => {
        h.units = [{ id: 3, name: '2nd Flight', bannerUrl: 'https://cdn.test/banner.png' }];
        await show(recordFor(ID, 'Ann Able', {
            clearance: { level: 2, name: 'Restricted', markers: [{ id: 1, code: 'MED', name: 'Medical records' }] },
        }));
        const head = header();
        expect(within(head).getByRole('heading', { level: 2 })).toHaveTextContent('Ann Able');
        expect(head.querySelector('[data-record-rank]')).toHaveTextContent('Lieutenant');
        expect(within(head).getByText('2nd Flight')).toBeInTheDocument();
        expect(within(head).getByRole('group', { name: 'Clearance L2, Restricted, with the MED marker' })).toBeInTheDocument();
        expect(within(head).getByText('MED')).toHaveAttribute('title', 'Medical records');
        expect((head.querySelector('[data-service-tenure]') as HTMLElement).textContent).toMatch(/^\d+y/);
        expect(head.querySelector('[data-record-banner] img')).toHaveAttribute('src', 'https://cdn.test/banner.png');
    });

    it('no banner on the unit: no banner image; no clearance sent: no clearance line', async () => {
        h.units = [{ id: 3, name: '2nd Flight', bannerUrl: null }];
        await show(recordFor(ID, 'Ann Able'));
        expect(header().querySelector('[data-record-banner]')).toBeNull();
        expect(header().querySelector('[data-record-clearance]')).toBeNull();
    });

    it('the unit opens its page only where the viewer may open it (the opener the mount gives)', async () => {
        const openUnit = vi.fn();
        await show(recordFor(ID, 'Ann Able'), openUnit);
        fireEvent.click(within(header()).getByRole('link', { name: '2nd Flight' }));
        expect(openUnit).toHaveBeenCalledWith(3);
        cleanup();
        vi.unstubAllGlobals();
        await show(recordFor(ID, 'Ann Able'));
        expect(within(header()).queryByRole('link', { name: '2nd Flight' })).toBeNull();
        expect(within(header()).getByText('2nd Flight')).toBeInTheDocument();
    });
});

// A hundred days of service: a mark's share of the line is its day.
const JOIN = Date.parse('2026-01-01T00:00:00Z');
const day = (n: number) => new Date(JOIN + n * 86_400_000).toISOString();
const NOW = JOIN + 100 * 86_400_000;
const lineRecord = (over: Partial<PersonnelRecord> = {}): PersonnelRecord => {
    const base = recordFor(ID, 'Ann Able', { isSelf: true });
    return {
        ...base,
        subject: { ...base.subject, memberSince: day(0) },
        commendations: [{ id: 2, name: 'Lifeline', citation: '', awardedAt: day(75), awardedBy: null }],
        certifications: [{ id: 1, name: 'Combat medic', awardedAt: day(25), awardedBy: null }],
        positions: { state: 'ok', data: [{ kind: 'hr', id: 7, organizationId: 'o', userId: ID, positionId: 4, positionName: 'Rescue Pilot', startedAt: day(50), endedAt: null }] },
        historySince: null,
        ...over,
    };
};
const marks = () => Array.from(document.querySelectorAll<HTMLElement>('[data-service-mark]'));

describe('the service line', () => {
    it('each mark sits at its date on the span from the join date to today, in date order', () => {
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        expect(marks().map((m) => [m.dataset.serviceMark, m.style.left])).toEqual([
            ['certification', '25%'],
            ['posting', '50%'],
            ['commendation', '75%'],
        ]);
        expect(marks().map((m) => m.textContent)).toEqual([
            'Certified: Combat medic, 26 Jan 2026',
            'Posted to Rescue Pilot, 20 Feb 2026',
            'Commended: Lifeline, 17 Mar 2026',
        ]);
        expect(screen.getByRole('group', { name: 'Service line, 1 Jan 2026 to today' })).toBeInTheDocument();
    });

    it('a part the server could not read draws nothing on the line (never a guess)', () => {
        render(<ServiceLine record={lineRecord({ positions: { state: 'unavailable' } })} now={NOW} timeZone="UTC" />);
        expect(marks().map((m) => m.dataset.serviceMark)).toEqual(['certification', 'commendation']);
    });

    it('the rank lane runs from where rank history begins; a change is a mark at its date and the rank held today is the accent', () => {
        render(<ServiceLine
            record={lineRecord({
                historySince: day(10),
                events: { state: 'ok', data: [{ id: 'r1', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null, at: day(60) }] },
            })}
            now={NOW}
            timeZone="UTC"
        />);
        expect(screen.getByText('Rank on record from 11 Jan 2026')).toBeInTheDocument();
        // Never cut, date included: the board's words where the file holds them beside the name, shorter below it; the
        // rank's name (whole in the header) is what gives way on a narrow phone.
        const wide = document.querySelector('[data-rank-from="wide"]') as HTMLElement;
        const narrow = document.querySelector('[data-rank-from="narrow"]') as HTMLElement;
        expect(wide).toHaveTextContent(/^Rank on record from 11 Jan 2026$/);
        expect(narrow).toHaveTextContent(/^Rank from 11 Jan 2026$/);
        expect(Array.from(wide.classList)).toEqual(expect.arrayContaining(['hidden', '@sm/file:inline', 'shrink-0', 'whitespace-nowrap']));
        expect(Array.from(narrow.classList)).toEqual(expect.arrayContaining(['@sm/file:hidden', 'shrink-0', 'whitespace-nowrap']));
        for (const words of [wide, narrow]) {
            expect(Array.from(words.classList).filter((c) => c === 'truncate' || c.startsWith('max-w-') || c.startsWith('overflow-'))).toEqual([]);
        }
        const name = document.querySelector('[data-rank-current]') as HTMLElement;
        expect(name).toHaveTextContent('Lieutenant');
        expect(name).toHaveAttribute('title', 'Lieutenant');
        expect(Array.from(name.classList)).toEqual(expect.arrayContaining(['min-w-0', 'truncate']));
        const rank = marks().find((m) => m.dataset.serviceMark === 'rank') as HTMLElement;
        expect(rank.style.left).toBe('60%');
        const past = document.querySelector('[data-rank-segment="past"]') as HTMLElement;
        const current = document.querySelector('[data-rank-segment="current"]') as HTMLElement;
        expect([past.style.left, past.style.width]).toEqual(['10%', '50%']);
        expect([current.style.left, current.style.width]).toEqual(['60%', '40%']);
    });

    it('a cut events window knows rank only from its oldest line: the lane never claims a rank across days it does not hold', () => {
        // The server sent the newest 200 lines only; the window reaches back to day 30, though history began on day 10.
        const cut = { cap: 200, returned: 200, saturated: true, oldestIncludedAt: day(30) };
        render(<ServiceLine
            record={lineRecord({
                historySince: day(10),
                events: { state: 'ok', data: [{ id: 'r2', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null, at: day(60) }] },
                eventsMeta: cut,
            })}
            now={NOW}
            timeZone="UTC"
        />);
        expect(screen.getByText('Rank on record from 31 Jan 2026')).toBeInTheDocument();
        expect(screen.queryByText('Rank on record from 11 Jan 2026')).toBeNull();
        const past = document.querySelector('[data-rank-segment="past"]') as HTMLElement;
        const current = document.querySelector('[data-rank-segment="current"]') as HTMLElement;
        expect([past.style.left, past.style.width]).toEqual(['30%', '30%']);
        expect([current.style.left, current.style.width]).toEqual(['60%', '40%']);
        // No change inside the window: the rank held today, from the window's oldest line, never from day 10.
        const quiet = serviceLineOf(lineRecord({ historySince: day(10), events: { state: 'ok', data: [] }, eventsMeta: cut }), NOW, 'UTC');
        expect(quiet?.rank?.fromWords).toBe('Rank on record from 31 Jan 2026');
        expect(quiet?.rank?.segments.map((s) => [s.name, s.from, s.to])).toEqual([['Lieutenant', 30, 100]]);
        // A window that is not cut still starts where history began.
        const whole = serviceLineOf(lineRecord({ historySince: day(10), events: { state: 'ok', data: [] }, eventsMeta: { ...cut, returned: 3, saturated: false } }), NOW, 'UTC');
        expect(whole?.rank?.fromWords).toBe('Rank on record from 11 Jan 2026');
        expect([quiet?.rank?.fromShortWords, whole?.rank?.fromShortWords]).toEqual(['Rank from 31 Jan 2026', 'Rank from 11 Jan 2026']);
    });

    it('no readable join date: tenure says Not recorded and there is no line', () => {
        const rec = lineRecord();
        render(<ServiceLine record={{ ...rec, subject: { ...rec.subject, memberSince: '' } }} now={NOW} timeZone="UTC" />);
        expect(document.querySelector('[data-service-tenure]')).toHaveTextContent('Not recorded');
        expect(marks()).toHaveLength(0);
    });

    it('on a narrow file the whole line is one control that opens Service, saying what it holds', () => {
        const onOpen = vi.fn();
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" onOpen={onOpen} />);
        const open = screen.getByRole('button', { name: 'Service line, 1 Jan 2026 to today: 1 commendation, 1 certification, 1 posting. Open Service.' });
        expect(open.className).toContain('@3xl/file:hidden');
        fireEvent.click(open);
        expect(onOpen).toHaveBeenCalledTimes(1);
    });
});

// The owner, 5 Dec 2026: "Timeline items need proper UI tooltips, not the browser's title tooltip."
describe('the service line\'s marks name themselves in the kit tooltip', () => {
    const tip = () => document.querySelector<HTMLElement>('[data-tooltip]');

    it('no mark carries the browser\'s title; keyboard focus shows the mark\'s own words beside it, and leaving puts them away', () => {
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        for (const m of marks()) expect(m).not.toHaveAttribute('title');
        const [cert] = marks();
        act(() => { cert.focus(); });
        expect(tip()).toHaveTextContent('Certified: Combat medic, 26 Jan 2026');
        // The mark already says its words to assistive tech: the tooltip is their sighted copy, never read twice.
        expect(tip()).toHaveAttribute('aria-hidden', 'true');
        expect(cert.textContent).toContain('Certified: Combat medic, 26 Jan 2026');
        act(() => { cert.blur(); });
        expect(tip()).toBeNull();
    });

    it('a mark that holds a tip only moves: each diamond turns on a span inside it, so without the top layer the tip never turns', () => {
        render(<ServiceLine
            record={lineRecord({
                historySince: day(10),
                events: { state: 'ok', data: [{ id: 'r1', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null, at: day(60) }] },
            })}
            now={NOW}
            timeZone="UTC"
        />);
        const kinds = marks().map((m) => m.dataset.serviceMark);
        expect(kinds).toEqual(expect.arrayContaining(['rank', 'posting', 'commendation', 'certification']));
        for (const m of marks()) {
            act(() => { m.focus(); });
            // The tip is inside the mark, and nothing from the mark up to the line turns or scales (Tailwind's rotate and
            // scale classes are the CSS rotate and scale properties, which carry a fixed box with them).
            expect(tip()?.closest('[data-service-mark]')).toBe(m);
            for (let el: HTMLElement | null = m; el && !el.hasAttribute('data-service-line'); el = el.parentElement) {
                expect(`${m.dataset.serviceMark}: ${el.className}`).not.toMatch(/\s-?(rotate|scale)-/);
            }
            act(() => { m.blur(); });
        }
        // The diamonds are still drawn, turned, beside the words.
        const diamonds = marks().filter((m) => m.dataset.serviceMark === 'rank' || m.dataset.serviceMark === 'posting');
        for (const m of diamonds) {
            const diamond = m.querySelector('[data-mark-diamond]') as HTMLElement;
            expect(diamond).toHaveAttribute('aria-hidden', 'true');
            expect(diamond.className).toMatch(/(^|\s)rotate-45(\s|$)/);
        }
    });

    it('the pointer resting on a mark shows its words', async () => {
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        const commendation = marks().find((m) => m.dataset.serviceMark === 'commendation') as HTMLElement;
        fireEvent.mouseEnter(commendation);
        await waitFor(() => expect(tip()).toHaveTextContent('Commended: Lifeline, 17 Mar 2026'));
        expect(tip()?.closest('[data-service-mark]')).toBe(commendation);
    });

    it('the marks are one Tab stop, and the arrow keys walk the line in date order, Home and End to its ends', () => {
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        expect(marks().map((m) => m.tabIndex)).toEqual([0, -1, -1]);
        const [cert, posting, commendation] = marks();
        act(() => { cert.focus(); });
        fireEvent.keyDown(cert, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(posting);
        expect(tip()).toHaveTextContent('Posted to Rescue Pilot, 20 Feb 2026');
        // The Tab stop follows the mark last focused.
        expect(marks().map((m) => m.tabIndex)).toEqual([-1, 0, -1]);
        fireEvent.keyDown(posting, { key: 'End' });
        expect(document.activeElement).toBe(commendation);
        fireEvent.keyDown(commendation, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(commendation);
        fireEvent.keyDown(commendation, { key: 'Home' });
        expect(document.activeElement).toBe(cert);
        fireEvent.keyDown(cert, { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(cert);
        expect(tip()).toHaveTextContent('Certified: Combat medic, 26 Jan 2026');
    });
});

describe('the service line\'s axis', () => {
    // The phone board's own sample: 12 Jul 2024 to 30 Nov 2026, on a 390px phone a line of 336px (390, less the header's
    // 16px sides and the line's 11px ones).
    const board = (): PersonnelRecord => {
        const rec = lineRecord();
        return { ...rec, subject: { ...rec.subject, memberSince: '2024-07-12T00:00:00Z' } };
    };
    const BOARD_NOW = Date.parse('2026-11-30T12:00:00Z');
    const PHONE_LINE = 390 - 32 - 22;

    it('on a phone the start reads Joined and every year label clears it, as the phone board draws; the month and year only on a wide file', () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: PHONE_LINE } as DOMRect);
        render(<ServiceLine record={board()} now={BOARD_NOW} timeZone="UTC" />);
        const narrowStart = document.querySelector('[data-axis-start="narrow"]') as HTMLElement;
        const wideStart = document.querySelector('[data-axis-start="wide"]') as HTMLElement;
        expect(narrowStart).toHaveTextContent('Joined');
        expect(narrowStart.classList).toContain('@3xl/file:hidden');
        expect(wideStart).toHaveTextContent('Jul 2024');
        expect(Array.from(wideStart.classList)).toEqual(expect.arrayContaining(['hidden', '@3xl/file:block']));
        const year = (y: number) => document.querySelector(`[data-axis-year="${y}"]`) as HTMLElement;
        // 2025 sits at 19.9%: clear of Joined, but it would run into Jul 2024, so it is drawn only on the phone's axis.
        expect(Array.from(year(2025).classList)).toEqual(expect.arrayContaining(['block', '@3xl/file:hidden']));
        expect(year(2026).classList).toContain('block');
        expect(year(2026).classList).not.toContain('hidden');
        expect(year(2026).classList).not.toContain('@3xl/file:hidden');
    });

    it('a year label is drawn only where it clears the start, the year before it and Today, at any width', () => {
        const rec = lineRecord();
        const long = serviceLineOf({ ...rec, subject: { ...rec.subject, memberSince: '2015-03-02T00:00:00Z' } }, BOARD_NOW, 'UTC');
        for (const width of [266, PHONE_LINE, 480, 900]) {
            for (const start of ['Joined', 'Mar 2015']) {
                const drawn = axisYears(long!.years, width, start);
                expect(drawn.length).toBeGreaterThan(0);
                let right = start.length * AXIS_GLYPH_PX;
                for (const y of drawn) {
                    const half = (String(y.year).length * AXIS_GLYPH_PX) / 2;
                    const centre = (y.pct / 100) * width;
                    expect(centre - half).toBeGreaterThan(right);
                    right = centre + half;
                }
                expect(right).toBeLessThan(width - 'Today'.length * AXIS_GLYPH_PX);
            }
        }
        // Not laid out yet: the years well inside the ends.
        expect(axisYears(long!.years, 0, 'Joined').every((y) => y.pct > 8 && y.pct < 92)).toBe(true);
    });
});

describe('the service line\'s motion', () => {
    const animate = () => {
        const spy = vi.fn(() => ({}) as Animation);
        Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: spy });
        return spy;
    };
    afterEach(() => { delete (HTMLElement.prototype as Partial<HTMLElement>).animate; });

    it('draws once, left to right in 480 ms, and the marks land in date order as the line reaches them', () => {
        const spy = animate();
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        const calls = spy.mock.calls as unknown as Array<[Keyframe[], KeyframeAnimationOptions]>;
        const line = calls.find(([frames]) => String(frames[0].transform).startsWith('scaleX'));
        expect(line?.[1].duration).toBe(LINE_DRAW_MS);
        expect(LINE_DRAW_MS).toBe(480);
        const landed = calls.filter(([frames]) => frames[0].opacity === 0).map(([, o]) => o.delay);
        expect(landed).toEqual([120, 240, 360]);
    });

    it('draws only once: the record re-renders the line with a later now (its lease tick) and nothing replays', () => {
        const spy = animate();
        const { rerender } = render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        // The rule and its three marks.
        expect(spy).toHaveBeenCalledTimes(4);
        rerender(<ServiceLine record={lineRecord()} now={NOW + 30_000} timeZone="UTC" />);
        rerender(<ServiceLine record={lineRecord()} now={NOW + 60_000} timeZone="UTC" />);
        expect(spy).toHaveBeenCalledTimes(4);
    });

    it('Reduce motion (the member\'s own switch) draws it complete: nothing animates', () => {
        const spy = animate();
        document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        expect(spy).not.toHaveBeenCalled();
        expect(marks()).toHaveLength(3);
    });

    it('Reduce motion (the device\'s, with the app\'s own switch off) draws it complete: nothing animates', () => {
        const spy = animate();
        const media = vi.fn((query: string) => ({
            matches: query === '(prefers-reduced-motion: reduce)',
            media: query,
            onchange: null,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            addListener: () => undefined,
            removeListener: () => undefined,
            dispatchEvent: () => false,
        }));
        vi.stubGlobal('matchMedia', media);
        expect(document.documentElement.getAttribute(MOTION_ATTR)).toBeNull();
        render(<ServiceLine record={lineRecord()} now={NOW} timeZone="UTC" />);
        expect(media).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
        expect(spy).not.toHaveBeenCalled();
        expect(marks()).toHaveLength(3);
    });
});

describe('the record\'s line on a phone', () => {
    it('pressing it opens Service and moves keyboard focus to the history\'s heading', async () => {
        await show(recordFor(ID, 'Ann Able'));
        const open = document.querySelector('[data-service-line] [data-service-open]') as HTMLElement;
        expect(open).not.toBeNull();
        fireEvent.click(open);
        await waitFor(() => expect(document.activeElement).toBe(document.getElementById(HISTORY_HEADING_ID)));
        expect(screen.getByRole('tab', { name: /^Service/ })).toHaveAttribute('aria-selected', 'true');
    });
});

describe('the Private card: each fold only as the server sent it', () => {
    const CONDUCT = [{ id: 1, type: ConductRecordType.Warning, reason: 'Late to muster.', createdAt: '2026-05-01T00:00:00Z', enteredBy: { id: 40, name: 'Cdr Vale' } }];
    const HISTORY = [{ id: 9, userId: ID, adminId: 40, adminName: 'Cdr Vale', changesDescription: 'Granted L2', createdAt: '2025-03-12T00:00:00Z' }];
    const folds = () => Array.from(document.querySelectorAll('[data-private-fold]')).map((f) => f.getAttribute('data-private-fold'));
    const card = () => document.querySelector('[data-record-section="record-private"]') as HTMLElement | null;

    it('yourself: conduct, clearance history and your notes, for you and People Ops', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true, conduct: CONDUCT, clearance: { level: 2, name: 'Restricted', history: HISTORY }, personnelNotes: 'Steady.' }));
        expect(folds()).toEqual(['record-conduct', 'record-clearance', 'record-personnel-notes']);
        expect(within(card() as HTMLElement).getByText('Visible to you and People Ops')).toBeInTheDocument();
        expect(within(fold('record-conduct') as HTMLElement).getByText(/Late to muster/)).toBeVisible();
    });

    it('a staff reader of another member: conduct and clearance history, never the member\'s own notes (even if sent)', async () => {
        await show(recordFor(ID, 'Ann Able', { conduct: CONDUCT, clearance: { level: 2, name: 'Restricted', history: HISTORY }, personnelNotes: 'Steady.' }));
        expect(folds()).toEqual(['record-conduct', 'record-clearance']);
        expect(within(card() as HTMLElement).getByText('Visible to the member and People Ops')).toBeInTheDocument();
        expect(document.body.textContent).not.toContain('Steady.');
    });

    it('a card of clearance history alone names the clearance officers, not the conduct audience', async () => {
        await show(recordFor(ID, 'Ann Able', { clearance: { level: 2, name: 'Restricted', history: HISTORY } }));
        expect(folds()).toEqual(['record-clearance']);
        expect(within(card() as HTMLElement).getByText('Visible to the member and clearance officers')).toBeInTheDocument();
        expect(within(card() as HTMLElement).queryByText('Visible to the member and People Ops')).toBeNull();
    });

    it('a conduct fold holding only withdrawn lines opens and its summary counts them', async () => {
        const withdrawn = { id: 'e-w', kind: 'conduct_withdrawn' as const, fromLabel: 'Warning', toLabel: null, by: { id: 9, name: 'Officer Nine' }, at: '2026-09-20T00:00:00Z' };
        await show(recordFor(ID, 'Ann Able', { isSelf: true, conduct: [], events: { state: 'ok', data: [withdrawn] } }));
        const f = fold('record-conduct') as HTMLElement;
        expect(f.textContent).toContain('1 withdrawn line');
        expect(within(f).getByTestId('conduct-withdrawn')).toBeVisible();
    });

    it('the latest citation by a former member says so', async () => {
        const rec = recordFor(ID, 'Ann Able', { isSelf: true });
        rec.commendations = [{ id: 2, name: 'Valour', citation: 'Held.', awardedAt: '2025-08-04T00:00:00Z', awardedBy: { id: 4, name: 'Former member 4821' }, byFormer: true } as never];
        await show(rec);
        const el = await waitFor(() => { const n = document.querySelector('[data-latest-former]'); if (!n) throw new Error('none'); return n; });
        expect(el.textContent).toBe('Awarded by a former member');
    });

    it('another member: nothing private sent, no Private card (the level and markers alone, in the header)', async () => {
        await show(recordFor(ID, 'Ann Able', { clearance: { level: 2, name: 'Restricted' } }));
        expect(card()).toBeNull();
        expect(folds()).toEqual([]);
        expect(header().querySelector('[data-record-clearance="2"]')).not.toBeNull();
    });
});
