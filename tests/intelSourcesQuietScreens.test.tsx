import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import type { IntelAdvisoryRow, IntelBulletinRow, IntelSourceRow } from '../lib/intelReads';
import { formatUserDate } from '../lib/time';

// =============================================================================
// x6 (the owner's 1 Dec reading of the Sources and Bulletins boards), the screens: Sources puts each measured source on one
// scale at its figure with its overlap and names the rest in words; a drift stands with its reason, its date and Restore;
// Bulletins runs the live ones on a time scale, soonest dark first, with their time left, quiet under Reduce motion; the
// acts only where the rules allow them; advisories are a tab of their own (intel:view) with their review clocks.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['intel:view', 'intel:create']),
    reads: {} as Record<string, unknown>,
    act: vi.fn(),
}));

const LADDER = [{ level: 0, name: 'Unrestricted' }, { level: 1, name: 'Internal' }, { level: 2, name: 'Restricted' }];

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        const key = Object.keys(h.reads).find((k) => q.startsWith(k));
        if (!key) throw new Error(`no read for ${q}`);
        return h.reads[key];
    },
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: { id: 5, level: 2, held: [], bypass: false, board: false }, ladder: LADDER, markers: [], can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/useNavActions', () => ({ useNavActions: () => ({ openConsole: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => false }) }));
vi.mock('../lib/navManifest', () => ({ canOpenConsolePage: () => false }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span>{subject.handle}</span> }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person: { name: string } }) => <span>{person.name}</span> }));

import SourcesPage from '../components/views/intel/sources/SourcesPage';
import BulletinsPage from '../components/views/intel/bulletins/BulletinsPage';
import ClassificationBand from '../components/views/intel/bulletins/ClassificationBand';

const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };

const MEASURED = '2026-11-16T03:40:00Z';
const source = (over: Partial<IntelSourceRow>): IntelSourceRow => ({
    id: 's', tier: 'accepted', partnerOrganizationId: null, partnerName: null, feed: null, setBy: null, setAt: '2026-10-03T10:00:00Z',
    driftReason: null, driftedAt: null, agreementRate: null, agreementOverlap: null, agreementAt: null, ...over,
});

const at = (now: number, min: number): string => new Date(now + min * 60_000).toISOString();
const bulletin = (now: number, over: Partial<IntelBulletinRow>): IntelBulletinRow => ({
    id: 'b', title: 'A bulletin', body: 'Body words.', severity: 'hostile', threatLevel: 'Critical', location: null, level: 2, markers: [],
    durationMinutes: 120, expiresAt: at(now, 45), filedAt: null, live: true, renewals: 0, renewalsUnsighted: 0, lastRenewedAt: null,
    subject: null, author: null, own: true, sharedWithAllies: false, fromAlly: null, createdAt: at(now, -75), ...over,
});
const liveRead = (rows: IntelBulletinRow[]) => {
    h.reads['intel_bulletins&state=live'] = { intelBulletins: rows, intelBulletinsNext: null };
    h.reads['intel_bulletins&state=filed'] = { intelBulletins: [], intelBulletinsNext: null };
};

beforeEach(() => {
    h.perms = new Set(['intel:view', 'intel:create']);
    h.reads = {};
    h.act.mockReset();
    h.act.mockResolvedValue({});
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.documentElement.removeAttribute('data-motion');
});

describe('Sources: agreement on one scale', () => {
    beforeEach(() => {
        h.reads.intel_sources = {
            intelSources: [
                source({ id: '1', partnerOrganizationId: 'p1', partnerName: 'Polaris Syndicate', tier: 'trusted', agreementRate: 0.8387, agreementOverlap: 31, agreementAt: MEASURED }),
                source({ id: '2', partnerOrganizationId: 'p2', partnerName: 'Lighthouse feed', tier: 'review', agreementRate: 0.4996, agreementOverlap: 12, agreementAt: MEASURED, driftedAt: MEASURED, driftReason: 'Lowered from Accepted: agreed with what we confirmed on 5 of 12 shared subjects in 90 days.' }),
                source({ id: '3', partnerOrganizationId: 'p3', partnerName: 'Spectrum watchers', tier: 'review', agreementOverlap: 6, agreementAt: MEASURED }),
                source({ id: '4', partnerOrganizationId: 'p4', partnerName: 'Loud feed', tier: 'review', agreementRate: 0.95, agreementOverlap: 7, agreementAt: MEASURED }),
                source({ id: '5', partnerOrganizationId: 'p5', partnerName: 'Fresh feed', tier: 'review' }),
            ],
        };
        h.reads.intel_feeds = { intelFeeds: [] };
    });

    it('a measured source is drawn at its precise figure with its overlap; under the overlap or never measured, words and never a figure', async () => {
        render(<SourcesPage />);
        await settle();
        const marks = screen.getAllByTestId('intel-source-mark');
        expect(marks.map((m) => within(m).getByTestId('intel-source-figure').textContent)).toEqual(['84%', '49.9%']);
        expect(marks[0].textContent).toContain('Polaris Syndicate');
        expect(marks[0].textContent).toContain('31 shared');
        const off = screen.getByTestId('intel-sources-off-scale');
        expect(off.textContent).toContain('Spectrum watchers');
        expect(off.textContent).toContain('Not enough overlap (6 shared, 10 needed)');
        expect(off.textContent).toContain('Loud feed');
        expect(off.textContent).not.toContain('95%');
        expect(off.textContent).toContain('Not measured yet');
        expect(screen.getByTestId('intel-sources-count').textContent).toBe(`5 sources · measured ${formatUserDate(MEASURED)}`);
    });

    it('a drift stands with its reason and date; Restore sets the tier it came down from, Block blocks', async () => {
        render(<SourcesPage />);
        await settle();
        const drifts = screen.getAllByTestId('intel-source-drift');
        expect(drifts).toHaveLength(1);
        const band = drifts[0];
        expect(within(band).getByRole('heading').textContent).toBe('Lighthouse feed dropped to Review');
        expect(within(band).getByTestId('intel-source-drift-reason').textContent).toContain('on 5 of 12 shared subjects in 90 days');
        expect(within(band).getByTestId('intel-source-drift-when').textContent).toBe(`Lowered a tier · ${formatUserDate(MEASURED)}`);
        await act(async () => { fireEvent.click(within(band).getByRole('button', { name: 'Restore Accepted' })); });
        expect(h.act).toHaveBeenCalledWith('intel:set_source_tier', { tier: 'accepted', partnerOrganizationId: 'p2' });
        await settle();
        await act(async () => { fireEvent.click(within(screen.getByTestId('intel-source-drift')).getByRole('button', { name: 'Block it' })); });
        expect(h.act).toHaveBeenLastCalledWith('intel:set_source_tier', { tier: 'blocked', partnerOrganizationId: 'p2' });
    });

    it("once a band's act lands the band leaves on the re-read and focus goes to the page's heading, never the body", async () => {
        const sources = (h.reads.intel_sources as { intelSources: IntelSourceRow[] }).intelSources;
        const drifted = sources.find((r) => r.id === '2') as IntelSourceRow;
        const heading = () => screen.getByRole('heading', { name: 'Who we take intel from' });
        // Restore: the server clears the drift (a hand-set tier), so the re-read has no band.
        render(<SourcesPage />);
        await settle();
        const restore = within(screen.getByTestId('intel-source-drift')).getByRole('button', { name: 'Restore Accepted' });
        restore.focus();
        h.reads.intel_sources = { intelSources: sources.map((r) => (r === drifted ? { ...r, tier: 'accepted', driftedAt: null, driftReason: null } : r)) };
        await act(async () => { fireEvent.click(restore); });
        await settle();
        await settle();
        expect(screen.queryByTestId('intel-source-drift')).toBeNull();
        expect(document.activeElement).toBe(heading());
        cleanup();
        // Block: a blocked source stands no drift.
        h.reads.intel_sources = { intelSources: sources };
        render(<SourcesPage />);
        await settle();
        const block = within(screen.getByTestId('intel-source-drift')).getByRole('button', { name: 'Block it' });
        block.focus();
        h.reads.intel_sources = { intelSources: sources.map((r) => (r === drifted ? { ...r, tier: 'blocked' } : r)) };
        await act(async () => { fireEvent.click(block); });
        await settle();
        await settle();
        expect(screen.queryByTestId('intel-source-drift')).toBeNull();
        expect(document.activeElement).toBe(heading());
        cleanup();
        // Refused: the band stays and focus is not moved.
        h.reads.intel_sources = { intelSources: sources };
        h.act.mockRejectedValueOnce(new Error('refused'));
        render(<SourcesPage />);
        await settle();
        const again = within(screen.getByTestId('intel-source-drift')).getByRole('button', { name: 'Restore Accepted' });
        again.focus();
        await act(async () => { fireEvent.click(again); });
        await settle();
        expect(screen.getByTestId('intel-source-drift')).toBeTruthy();
        expect(document.activeElement).not.toBe(heading());
    });

    it('on a phone the agreement rides the name and Block the tier, each row whole in two cells', async () => {
        render(<SourcesPage />);
        await settle();
        const phone = screen.getAllByTestId('intel-source-phone').map((p) => p.textContent);
        expect(phone).toEqual(['84% over 31 shared', '49.9% over 12 shared', 'Not enough overlap (6 shared, 10 needed)', 'Not enough overlap (7 shared, 10 needed)', 'Not measured yet']);
        const acts = screen.getAllByTestId('intel-source-phone-act');
        expect(acts).toHaveLength(5);
        for (const a of acts) expect(within(a).getByRole('button', { name: 'Block' })).toBeTruthy();
    });
});

describe('The classification banner', () => {
    it('draws a long marking whole: the caveats wrap onto another line, never an ellipsis', () => {
        const marking = 'CONFIDENTIAL (LEADERSHIP/MEDICAL/OPERATIONS)';
        render(<ClassificationBand marking={marking} testId="band" />);
        const label = screen.getByTestId('band').querySelector('[data-marking]') as HTMLElement;
        expect(label.textContent).toBe(marking);
        const classes = label.className.split(/\s+/);
        for (const cut of ['truncate', 'text-ellipsis', 'overflow-hidden', 'whitespace-nowrap', 'line-clamp-1']) expect(classes).not.toContain(cut);
        expect(classes).toEqual(expect.arrayContaining(['min-w-0', 'break-words']));
        expect(label.getAttribute('title')).toBeNull();
    });
});

describe('Bulletins: in force as running time', () => {
    it('the scale puts the soonest to go dark first with its time left; the cards follow it; one with no window is named apart', async () => {
        const now = Date.now();
        liveRead([
            bulletin(now, { id: 'late', title: 'Grey Tide at Ruin Station', severity: 'watch', expiresAt: at(now, 120.5) }),
            bulletin(now, { id: 'open', title: 'Standing picket', severity: 'caution', durationMinutes: 0, expiresAt: at(now, 99_999) }),
            bulletin(now, { id: 'soon', title: 'Vanta Reach interdiction', expiresAt: at(now, 45.5) }),
        ]);
        render(<BulletinsPage />);
        await settle();
        const rows = screen.getAllByTestId('intel-bulletins-scale-row');
        expect(rows.map((r) => r.getAttribute('data-bulletin'))).toEqual(['soon', 'late']);
        expect(rows.map((r) => within(r).getByTestId('intel-bulletins-scale-left').textContent)).toEqual(['45m', '2h']);
        const widths = rows.map((r) => parseFloat((r.querySelector('[data-scale-fill]') as HTMLElement).style.width));
        expect(widths[0]).toBeLessThan(widths[1]);
        expect(screen.getByTestId('intel-bulletins-open').textContent).toContain('Standing picket');
        expect(screen.getByTestId('intel-bulletins-open').textContent).toContain('No window set');
        expect(screen.getByTestId('intel-bulletins-next').textContent).toContain('Vanta Reach interdiction');
        expect(screen.getAllByTestId('intel-bulletin').map((c) => c.getAttribute('data-bulletin'))).toEqual(['soon', 'late', 'open']);
        expect(screen.getAllByTestId('intel-bulletin-left').map((l) => l.textContent)).toEqual(['45m', '2h']);
        // Every card carries its classification banner.
        expect(screen.getAllByTestId('intel-bulletin-marking').map((m) => m.textContent)).toEqual(['RESTRICTED', 'RESTRICTED', 'RESTRICTED']);
    });

    it('under Reduce motion nothing eases or scans, and the minutes still run down', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        const now = Date.parse('2026-11-16T18:50:00Z');
        vi.setSystemTime(now);
        document.documentElement.setAttribute('data-motion', 'reduce');
        liveRead([bulletin(now, { id: 'soon', title: 'Vanta Reach interdiction', expiresAt: at(now, 45.5) })]);
        render(<BulletinsPage />);
        await settle();
        const fill = () => screen.getByTestId('intel-bulletins-scale-row').querySelector('[data-scale-fill]') as HTMLElement;
        expect(fill().className).not.toContain('transition');
        expect(document.querySelector('[data-rail-scan]')).toBeNull();
        expect(screen.getByTestId('intel-bulletins-scale-left').textContent).toBe('45m');
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(screen.getByTestId('intel-bulletins-scale-left').textContent).toBe('44m');
        expect(screen.getByTestId('intel-bulletin-left').textContent).toBe('44m');
    });

    it('with motion on, the bars ease and the running window scans', async () => {
        const now = Date.now();
        liveRead([bulletin(now, { id: 'soon', expiresAt: at(now, 45.5) })]);
        render(<BulletinsPage />);
        await settle();
        expect((screen.getByTestId('intel-bulletins-scale-row').querySelector('[data-scale-fill]') as HTMLElement).className).toContain('transition-[width]');
        expect(document.querySelector('[data-rail-scan]')).not.toBeNull();
    });

    it('a cut live read counts a floor and names no next to go dark: the older ones left out may go first', async () => {
        const now = Date.now();
        // The newest 100 by when raised, each going dark in five to six hours; the server says more are live.
        const rows = Array.from({ length: 100 }, (_, i) => bulletin(now, { id: `b${String(i).padStart(3, '0')}`, title: `Bulletin ${i}`, durationMinutes: 1440, expiresAt: at(now, 300 + i) }));
        h.reads['intel_bulletins&state=live'] = { intelBulletins: rows, intelBulletinsNext: 'more' };
        h.reads['intel_bulletins&state=filed'] = { intelBulletins: [], intelBulletinsNext: null };
        render(<BulletinsPage />);
        await settle();
        expect(screen.getByTestId('intel-bulletins-in-force-count').textContent).toBe('100+ bulletins live');
        expect(screen.queryByTestId('intel-bulletins-next')).toBeNull();
        expect(screen.getByTestId('intel-bulletins-scale').getAttribute('aria-label')).toBe('Of the 100 newest live bulletins, the soonest to go dark first');
        expect(screen.getByText('Live bulletins').parentElement?.textContent).toContain('100+ bulletins live');
        expect(screen.getByText('Showing the 100 newest live bulletins.')).toBeTruthy();
        cleanup();
        // The same rows read whole: the count is exact and the soonest is named.
        h.reads['intel_bulletins&state=live'] = { intelBulletins: rows, intelBulletinsNext: null };
        render(<BulletinsPage />);
        await settle();
        expect(screen.getByTestId('intel-bulletins-in-force-count').textContent).toBe('100 bulletins live');
        expect(screen.getByTestId('intel-bulletins-next').textContent).toContain('Bulletin 0');
        expect(screen.queryByText('Showing the 100 newest live bulletins.')).toBeNull();
    });

    it("acts only where the rules allow: an ally's copy is seen, never renewed or ended; Renew stops after two unsighted renewals; Delete is intel:manage's", async () => {
        const now = Date.now();
        liveRead([
            bulletin(now, { id: 'own', title: 'Own', expiresAt: at(now, 30), sharedWithAllies: true }),
            bulletin(now, { id: 'ally', title: 'Ally', expiresAt: at(now, 40), own: false, fromAlly: { orgName: null } }),
            bulletin(now, { id: 'tired', title: 'Tired', expiresAt: at(now, 50), renewalsUnsighted: 2, renewals: 2 }),
        ]);
        render(<BulletinsPage />);
        await settle();
        const acts = (id: string) => within(document.querySelector(`[data-testid="intel-bulletin"][data-bulletin="${id}"]`) as HTMLElement)
            .getByTestId('intel-bulletin-acts').querySelectorAll('button');
        const words = (id: string) => [...acts(id)].map((b) => b.textContent);
        expect(words('own')).toEqual(['Seen it', 'Renew', 'End now']);
        expect(words('ally')).toEqual(['Seen it']);
        expect(words('tired')).toEqual(['Seen it', 'End now']);
        // Who it is shared with only as the read says it: allies, never a name.
        expect(screen.getByTestId('intel-bulletin-shared').textContent).toBe('Shared with allies');
        cleanup();
        // An officer (intel:verify) renews past the unsighted limit; intel:manage deletes.
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify', 'intel:manage']);
        render(<BulletinsPage />);
        await settle();
        expect(words('own')).toEqual(['Seen it', 'Renew', 'End now', 'Delete']);
        expect(words('tired')).toEqual(['Seen it', 'Renew', 'End now', 'Delete']);
        await act(async () => { fireEvent.click([...acts('own')].find((b) => b.textContent === 'End now') as HTMLElement); });
        expect(h.act).toHaveBeenCalledWith('intel:end_bulletin', { bulletinId: 'own' });
    });
});

describe('Bulletins and advisories: tabs, never stacked', () => {
    const DAY = 86_400_000;
    const advisory = (over: Partial<IntelAdvisoryRow>): IntelAdvisoryRow => ({
        id: 'a', subject: null, handle: 'VANTAREACH', severity: 'high', instruction: 'Travel in pairs.', reason: 'Three interdictions.', note: null,
        open: true, level: 1, markers: [], foreign: false, issuedBy: { id: 5, name: 'Sable', avatarUrl: null } as IntelAdvisoryRow['issuedBy'],
        sourceLabel: null, createdAt: new Date(Date.now() - 25 * DAY).toISOString(), reviewDueAt: null, closedAt: null, closedReason: null, closedBy: null, own: true, ...over,
    });

    beforeEach(() => {
        liveRead([bulletin(Date.now(), { id: 'soon', title: 'Vanta Reach interdiction' })]);
        h.reads.intel_advisories = {
            intelAdvisories: [
                advisory({ id: 'soon', reviewDueAt: new Date(Date.now() + 5 * DAY + 7_200_000).toISOString() }),
                advisory({ id: 'far', handle: 'ATEAGUE', severity: 'caution', reviewDueAt: new Date(Date.now() + 23 * DAY + 7_200_000).toISOString() }),
                advisory({ id: 'late', handle: 'CORVANE', reviewDueAt: new Date(Date.now() - 2 * DAY - 60_000).toISOString() }),
            ],
            intelAdvisoriesNext: null,
            intelAdvisoriesCount: 3,
        };
    });

    it('a reader of advisories gets two tabs; Advisories shows them with their review clocks and the bulletins leave', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'warrant:manage']);
        render(<BulletinsPage />);
        await settle();
        const tabs = screen.getByRole('tablist');
        expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Bulletins', 'Advisories']);
        expect(screen.getByTestId('intel-bulletins-in-force')).toBeTruthy();
        expect(screen.queryByTestId('intel-advisories')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-bulletins-tab-advisories')); });
        await settle();
        expect(screen.queryByTestId('intel-bulletins-in-force')).toBeNull();
        expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toContain('advisories');
        const cards = screen.getAllByTestId('intel-advisory');
        const clock = (id: string) => within(cards.find((c) => c.getAttribute('data-advisory') === id) as HTMLElement).getByTestId('intel-advisory-review-left').textContent;
        expect(clock('soon')).toBe('5 days left');
        expect(clock('far')).toBe('23 days left');
        expect(clock('late')).toBe('2 days past due');
        expect(screen.getAllByTestId('intel-advisory-marking').map((m) => m.textContent)).toEqual(['INTERNAL', 'INTERNAL', 'INTERNAL']);
        // The acts as today: Keep only within seven days of the review, never on one further out.
        const keep = (id: string) => within(cards.find((c) => c.getAttribute('data-advisory') === id) as HTMLElement).queryByRole('button', { name: 'Keep' });
        expect(keep('soon')).not.toBeNull();
        expect(keep('late')).not.toBeNull();
        expect(keep('far')).toBeNull();
    });

    it("In Intelligence the tab is the address's: drawn from `tab`, a click and an arrow key each told, never kept here", async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'warrant:manage']);
        const onTab = vi.fn();
        render(<BulletinsPage tab="advisories" onTab={onTab} />);
        await settle();
        expect(screen.getByTestId('intel-advisories')).toBeTruthy();
        expect(screen.queryByTestId('intel-bulletins-in-force')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-bulletins-tab-bulletins')); });
        expect(onTab).toHaveBeenLastCalledWith(null, 'click');
        // The address has not moved, so the page has not either.
        expect(screen.getByTestId('intel-advisories')).toBeTruthy();
        await act(async () => { fireEvent.keyDown(screen.getByTestId('intel-bulletins-tab-advisories'), { key: 'ArrowLeft' }); });
        expect(onTab).toHaveBeenLastCalledWith(null, 'key');
        expect(onTab).toHaveBeenCalledTimes(2);
    });

    it("a partner's advisory past its review draws no clock, no Past due and no Keep: nobody here keeps it", async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'warrant:manage']);
        h.reads.intel_advisories = {
            intelAdvisories: [
                advisory({ id: 'p', foreign: true, issuedBy: null, sourceLabel: 'Polaris feed', own: false, createdAt: new Date(Date.now() - 60 * DAY).toISOString(), reviewDueAt: new Date(Date.now() - 12 * DAY - 60_000).toISOString() }),
                advisory({ id: 'late', handle: 'CORVANE', reviewDueAt: new Date(Date.now() - 12 * DAY - 60_000).toISOString() }),
            ],
            intelAdvisoriesNext: null,
            intelAdvisoriesCount: 2,
        };
        render(<BulletinsPage />);
        await settle();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-bulletins-tab-advisories')); });
        await settle();
        const card = (id: string) => within(screen.getAllByTestId('intel-advisory').find((c) => c.getAttribute('data-advisory') === id) as HTMLElement);
        expect(card('p').queryByTestId('intel-advisory-review-left')).toBeNull();
        expect(card('p').queryByText(/past due/i)).toBeNull();
        expect(card('p').queryByRole('button', { name: 'Keep' })).toBeNull();
        expect(card('p').getByText(/From Polaris feed/)).toBeTruthy();
        // Our own, as late, still runs its clock.
        expect(card('late').getByTestId('intel-advisory-review-left').textContent).toBe('12 days past due');
    });

    it('the review clock runs on an open page: due two hours after it opened, three hours on it reads past due', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'warrant:manage']);
        const t0 = Date.now();
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(t0);
        h.reads.intel_advisories = {
            intelAdvisories: [advisory({ id: 'x', createdAt: new Date(t0 - 25 * DAY).toISOString(), reviewDueAt: new Date(t0 + 2 * 3_600_000).toISOString() })],
            intelAdvisoriesNext: null,
            intelAdvisoriesCount: 1,
        };
        render(<BulletinsPage />);
        await settle();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-bulletins-tab-advisories')); });
        await settle();
        const card = () => within(screen.getByTestId('intel-advisory'));
        expect(card().getByTestId('intel-advisory-review-left').textContent).toBe('Under a day left');
        expect(card().queryAllByText('Past due')).toHaveLength(0);
        // No re-render asked for: the minute clock alone turns it.
        await act(async () => { vi.advanceTimersByTime(3 * 3_600_000); });
        expect(card().getByTestId('intel-advisory-review-left').textContent).toBe('Past due');
        // The Past due chip as well as the clock's own words.
        expect(card().getAllByText('Past due')).toHaveLength(2);
        expect(card().queryByRole('button', { name: 'Keep' })).not.toBeNull();
    });

    it('a reader without intel:view gets no tabs and no advisories at all', async () => {
        h.perms = new Set(['intel:create']);
        render(<BulletinsPage />);
        await settle();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.queryByText('Advisories')).toBeNull();
        expect(screen.getByTestId('intel-bulletins-in-force')).toBeTruthy();
    });
});
