// A People Ops list whose scan ran out before it could tell whether more rows follow says "Could not tell if there are more",
// never "One page" or a confident empty; and taking a case needs full access, so a Restricted case read as its row offers
// Open on Action required, never Claim. The server half is tests/peopleOpsCouldNotTell.test.ts.
import React, { useCallback } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import Pager from '../components/shared/ui/surface/Pager';
import { useCursorPages } from '../components/shared/ui/surface/useCursorPages';
import NeedsYouPage from '../components/views/peopleOps/needsYou/NeedsYouPage';
import { landCaseworkPage, landInterviews, landNeedsYou, landRecruitment } from '../components/views/peopleOps/peopleOpsClient';
import { COULD_NOT_TELL_MORE } from '../components/views/peopleOps/peopleOpsWords';

afterEach(cleanup);

const NOW = Date.parse('2026-10-18T12:00:00Z');
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caseRow = (n: number, level: 'full' | 'row') => ({
    id: uuid(n), withheld: false, level, canWrite: level === 'full', kind: 'conduct', tier: level === 'row' ? 'restricted' : 'routine',
    subject: { userId: 40 + n, name: `Case subject ${n}`, handle: null }, ladderStage: 'reported', stageId: null, ownerId: null, outcome: null,
    createdAt: new Date(NOW - n * 86_400_000).toISOString(), stageDueAt: null, overdue: false,
});
const band = (rows: unknown[], o: Record<string, unknown> = {}) => ({ rows, meta: null, more: false, ...o });
const pagerLine = () => (document.querySelector('[data-pager] p') as HTMLElement).textContent ?? '';

describe('the Pager: could not tell is never one page', () => {
    it('page 1, nothing further, unsure: the words and no moves; without unsure it is one page', () => {
        render(<Pager page={1} pages={null} hasNext={false} unsure noun="cases" onPage={vi.fn()} />);
        expect(pagerLine()).toContain(COULD_NOT_TELL_MORE);
        expect(pagerLine()).not.toContain('One page');
        expect(document.querySelector('[data-move]')).toBeNull();
        cleanup();
        render(<Pager page={1} pages={null} hasNext={false} noun="cases" onPage={vi.fn()} />);
        expect(pagerLine()).toContain('One page');
        expect(pagerLine()).not.toContain(COULD_NOT_TELL_MORE);
    });

    it('a later page keeps Previous; a page with an Older says nothing of it', () => {
        render(<Pager page={2} pages={null} hasNext={false} unsure noun="cases" onPage={vi.fn()} />);
        expect(pagerLine()).toContain(COULD_NOT_TELL_MORE);
        expect(screen.getByRole('button', { name: /Previous/ })).toBeInTheDocument();
        cleanup();
        render(<Pager page={1} pages={null} hasNext unsure noun="cases" onPage={vi.fn()} />);
        expect(pagerLine()).not.toContain(COULD_NOT_TELL_MORE);
    });

    it('useCursorPages carries the server\'s unsure from the last page read', async () => {
        function List({ unsure }: { unsure: boolean }) {
            const load = useCallback(async () => ({ rows: ['a'], next: null, unsure }), [unsure]);
            const pages = useCursorPages<string, string>(load, unsure);
            return <Pager page={pages.page} pages={null} hasNext={pages.hasOlder} unsure={pages.unsure} busy={pages.status === 'loading'} noun="cases" onPage={vi.fn()} />;
        }
        render(<List unsure />);
        await waitFor(() => expect(document.querySelector('[data-pager-unsure]')).not.toBeNull());
        cleanup();
        render(<List unsure={false} />);
        await screen.findByText('One page');
        expect(document.querySelector('[data-pager-unsure]')).toBeNull();
    });
});

describe('the People Ops readers land the server\'s unsure', () => {
    it('casework, recruitment, interviews and a Action required band', () => {
        expect(landCaseworkPage({ peopleCasework: [], peopleCaseworkNext: null, peopleCaseworkUnsure: true }).unsure).toBe(true);
        expect(landCaseworkPage({ peopleCasework: [], peopleCaseworkNext: null }).unsure).toBe(false);
        expect(landRecruitment({ peopleRecruitment: [], peopleStages: [], peopleRecruitmentUnsure: true }).unsure).toBe(true);
        expect(landInterviews({ peopleInterviews: [], peopleInterviewsUnsure: true }).unsure).toBe(true);
        const n = landNeedsYou({ peopleNeedsYou: { owed: band([]), interviews: band([]), owned: band([], { unsure: true }), unclaimed: band([]), month: null } });
        expect(n.owned?.unsure).toBe(true);
        expect(n.unclaimed?.unsure).toBe(false);
    });
});

describe('Action required', () => {
    const props = (read: ReturnType<typeof landNeedsYou>) => ({
        status: 'ready' as const, read, now: NOW, canClaim: true, officers: 3, onOpenLink: vi.fn(), onOpenCase: vi.fn(), onOpenInterviews: vi.fn(),
        onClaim: vi.fn(async () => undefined), onRetry: vi.fn(),
    });

    it('a band that could not tell never says it is empty, and says so under the rows it has', () => {
        render(<NeedsYouPage {...props(landNeedsYou({ peopleNeedsYou: {
            owed: band([]), interviews: band([]), owned: band([], { unsure: true }), unclaimed: band([caseRow(6, 'full')], { unsure: true }), month: null,
        } }))} />);
        const yours = document.querySelector('[data-needs-you-band="yours"]') as HTMLElement;
        expect(yours.textContent).toContain(COULD_NOT_TELL_MORE);
        expect(yours.textContent).not.toContain('No action required');
        expect((document.querySelector('[data-needs-you-band="unclaimed"]') as HTMLElement).textContent).toContain(COULD_NOT_TELL_MORE);
        expect(screen.getByText(/^Yours · 0\+$/)).toBeInTheDocument();
    });

    it('a Restricted case read as its row offers Open, never Claim; one read in full offers Claim', () => {
        render(<NeedsYouPage {...props(landNeedsYou({ peopleNeedsYou: {
            owed: band([]), interviews: band([]), owned: band([]), unclaimed: band([caseRow(6, 'row'), caseRow(7, 'full')]), month: null,
        } }))} />);
        const row = document.querySelector(`[data-needs-you-row="case:${uuid(6)}"]`) as HTMLElement;
        const full = document.querySelector(`[data-needs-you-row="case:${uuid(7)}"]`) as HTMLElement;
        expect(within(row).queryByRole('button', { name: /^Claim/ })).toBeNull();
        expect(within(row).getByRole('button', { name: /^Open/ })).toBeInTheDocument();
        expect(within(full).getByRole('button', { name: /^Claim/ })).toBeInTheDocument();
    });
});

