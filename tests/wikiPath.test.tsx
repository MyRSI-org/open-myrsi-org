import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// The onboarding path on screen. An onboarding page leads with its path: the Dial (steps ticked of the steps the reader
// may read), the steps in the body's order with their minutes, Done on each (the member's OWN tick, `wiki:set_path_step`,
// drawing the server's answer), the next step lit with Read it, and Mark the path complete, which needs no step ticked. A
// step the reader may not read is no step for them: the panel never names, counts or places it; the body shows its
// withheld link where it sits.
// =============================================================================

vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ date: (s: string) => s }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span data-member-chip={userId}>member {userId}</span> }));

import WikiReaderPage, { type WikiReaderHandlers } from '../components/views/wiki/reader/WikiReaderPage';
import { WikiReaderEnvContext } from '../components/views/wiki/reader/wikiReaderEnv';
import { nextStepOf, pathDial, pathHeadline, pathTotalWords } from '../components/views/wiki/reader/wikiPathModel';
import { landPath } from '../contexts/WikiContext';
import type { WikiPage, WikiPageDetail, WikiPathView } from '../types';

const PATH = '6a000000-0000-4000-8000-000000000001';
const S1 = '6a000000-0000-4000-8000-0000000000a1';
const S2 = '6a000000-0000-4000-8000-0000000000a2';
const S3 = '6a000000-0000-4000-8000-0000000000a3';
const link = (attrs: Record<string, unknown>) => ({ type: 'wikilink', attrs });
// The body as the projection sends it: three live steps and, between them, a page this reader may not read.
const BODY = {
    type: 'doc',
    content: [{
        type: 'paragraph',
        content: [
            link({ kind: 'page', id: S1, nid: 'nidStep0001', title: 'Who we are', meta: 'plain' }),
            { type: 'text', text: ', then ' },
            link({ kind: 'page', nid: 'nidHidden001' }),
            { type: 'text', text: ', then ' },
            link({ kind: 'page', id: S2, nid: 'nidStep0002', title: 'Search and rescue', meta: 'doctrine' }),
            { type: 'text', text: ' and ' },
            link({ kind: 'page', id: S3, nid: 'nidStep0003', title: 'Where to ask for help', meta: 'plain' }),
        ],
    }],
};
const steps = (done: [boolean, boolean, boolean]): WikiPathView['steps'] => [
    { id: S1, title: 'Who we are', template: 'plain', minutes: 2, done: done[0] },
    { id: S2, title: 'Search and rescue', template: 'doctrine', minutes: 4, done: done[1] },
    { id: S3, title: 'Where to ask for help', template: 'plain', minutes: 1, done: done[2] },
];
const page: WikiPage = { id: PATH, parentPageId: null, title: 'Your first week', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'onboarding' };
const treeStep: WikiPage = { id: S2, parentPageId: null, title: 'Search and rescue', classificationLevel: 0, sortOrder: 1, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'doctrine', summary: 'The three things you must not get wrong.' };
const detailOf = (path: WikiPathView) => ({
    ...page, content: BODY, createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 3, contributorIds: [3], contributorCount: 1,
    helpedCount: 0, staleCount: 0, myMarks: { helped: false, stale: false }, facts: [], wordCount: 120, linkedFrom: { items: [], withheld: 0, next: null }, path,
}) as unknown as WikiPageDetail;

const openPage = vi.fn();
function mount(path: WikiPathView, setPathStep?: WikiReaderHandlers['setPathStep']) {
    const handlers: WikiReaderHandlers = { mark: vi.fn(), unmark: vi.fn(), ...(setPathStep ? { setPathStep } : {}) };
    return render(
        <WikiReaderEnvContext value={{ openPage }}>
            <WikiReaderPage page={page} allPages={[page, treeStep]} detail={{ status: 'ready', page: detailOf(path), reload: vi.fn() }} canEdit={false} canDelete={false}
                onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} handlers={handlers} />
        </WikiReaderEnvContext>,
    );
}
const panel = () => screen.getByRole('region', { name: 'Your path' });
const dial = () => within(panel()).getByRole('img');
const rows = () => [...panel().querySelectorAll('[data-wiki-path-step]')];

beforeEach(() => { openPage.mockReset(); });

describe('the dial counts the steps the reader may read, and their own ticks', () => {
    it('one of three ticked: "1 of 3 steps done", the centre 1/3; a path marked complete is full', () => {
        expect(pathDial({ steps: steps([true, false, false]), complete: false })).toEqual({ value: 1, max: 3, label: '1 of 3 steps done', centre: '1/3' });
        expect(pathDial({ steps: steps([false, false, false]), complete: true })).toEqual({ value: 1, max: 1, label: 'Path complete', centre: null });
        mount({ steps: steps([true, false, false]), complete: false });
        expect(dial()).toHaveAttribute('aria-label', '1 of 3 steps done');
        expect(dial()).toHaveTextContent('1/3');
    });

    it('the headline says where they are and what the next step costs; the foot adds every step\'s minutes', () => {
        expect(pathHeadline({ steps: steps([false, false, false]), complete: false })).toBe('Start with the first step. It takes 2 minutes.');
        expect(pathHeadline({ steps: steps([true, false, false]), complete: false })).toBe('1 of 3 done. Next up takes 4 minutes.');
        expect(pathHeadline({ steps: steps([true, true, true]), complete: false })).toBe('Every step done. Mark the path complete when you are ready.');
        expect(pathHeadline({ steps: [...steps([true, false, false]), { id: 'x', title: 'X', template: 'plain', minutes: 1, done: true }], complete: false })).toBe('Halfway. Next up takes 4 minutes.');
        expect(pathHeadline({ steps: [], complete: false })).toBe('There are no steps on this path for you yet.');
        expect(pathTotalWords({ steps: steps([false, false, false]), complete: false })).toBe('7 minutes, total.');
    });

    it('the head\'s reading time is the path\'s (every step it sends), not the page\'s own few words', () => {
        mount({ steps: steps([true, false, false]), complete: false });
        expect(screen.getByText('7 min read')).toBeInTheDocument();
    });
});

describe('a withheld step is never a step: the body shows it in its place, the path neither names nor counts it', () => {
    it('three rows for three readable steps; the body holds the uniform withheld chip between them', async () => {
        const { container } = mount({ steps: steps([false, false, false]), complete: false });
        expect(rows().map((r) => r.getAttribute('data-wiki-path-step'))).toEqual([S1, S2, S3]);
        expect(dial()).toHaveAttribute('aria-label', '0 of 3 steps done');
        const withheld = await waitFor(() => {
            const c = [...container.querySelectorAll('[data-wiki-chip="withheld"]')];
            expect(c).toHaveLength(1);
            return c[0];
        });
        expect(withheld.textContent).toBe('Wiki page · not available to you');
        expect(panel().contains(withheld)).toBe(false);
    });
});

describe('the next step is lit', () => {
    it('the first step not done, with its summary from the reader\'s tree and Read it with its minutes, opening the page', () => {
        mount({ steps: steps([true, false, false]), complete: false });
        expect(nextStepOf({ steps: steps([true, false, false]), complete: false })?.id).toBe(S2);
        const lit = rows().filter((r) => r.hasAttribute('data-next'));
        expect(lit.map((r) => r.getAttribute('data-wiki-path-step'))).toEqual([S2]);
        expect(lit[0]).toHaveTextContent('The three things you must not get wrong.');
        fireEvent.click(within(lit[0] as HTMLElement).getByRole('button', { name: 'Read it · 4 min' }));
        expect(openPage).toHaveBeenCalledWith(S2);
    });

    it('nothing is lit once the member marked the path complete', () => {
        mount({ steps: steps([true, false, false]), complete: true });
        expect(rows().filter((r) => r.hasAttribute('data-next'))).toHaveLength(0);
        expect(within(panel()).getByText('Path complete.')).toBeInTheDocument();
    });
});

describe('Done per step is the member\'s own tick, drawn from the server\'s answer', () => {
    it('Done sends the path, the step and done; the answer moves the dial; pressed again it takes the tick back', async () => {
        const set = vi.fn(async (_p: string, _s: string, done: boolean) => ({ steps: steps([true, done, false]), complete: false }));
        mount({ steps: steps([true, false, false]), complete: false }, set);
        const done2 = within(panel()).getByRole('button', { name: 'Done: Search and rescue' });
        expect(done2).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(done2);
        await waitFor(() => expect(dial()).toHaveAttribute('aria-label', '2 of 3 steps done'));
        expect(set).toHaveBeenCalledWith(PATH, S2, true);
        expect(within(panel()).getByRole('button', { name: 'Done: Search and rescue' })).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(within(panel()).getByRole('button', { name: 'Done: Search and rescue' }));
        await waitFor(() => expect(set).toHaveBeenLastCalledWith(PATH, S2, false));
        await waitFor(() => expect(dial()).toHaveAttribute('aria-label', '1 of 3 steps done'));
    });

    it('a refused tick says so and the steps stay as the server last answered', async () => {
        const set = vi.fn(async () => { throw new Error('That step is not on this path.'); });
        mount({ steps: steps([false, false, false]), complete: false }, set);
        fireEvent.click(within(panel()).getByRole('button', { name: 'Done: Who we are' }));
        expect((await within(panel()).findByRole('alert')).textContent).toBe("Couldn't save that: That step is not on this path.");
        expect(dial()).toHaveAttribute('aria-label', '0 of 3 steps done');
    });

    it('an answer not in the path\'s shape is refused, never drawn as a tick', () => {
        expect(() => landPath({ steps: [{ id: S1, title: 'A', template: 'plain', minutes: 2 }], complete: false })).toThrow();
        expect(() => landPath({ steps: [] })).toThrow();
        expect(landPath({ steps: steps([true, false, false]), complete: false }).steps[0].done).toBe(true);
    });

    it('with no tick to make (no handler) the steps read back without a control', () => {
        mount({ steps: steps([true, false, false]), complete: false });
        expect(within(panel()).queryByRole('button', { name: /^Done:/ })).toBeNull();
        expect(within(panel()).queryByRole('button', { name: 'Mark the path complete' })).toBeNull();
    });
});

describe('Mark the path complete needs no step read', () => {
    it('with nothing ticked it writes the path\'s own row; the answer is complete and offers Take it back', async () => {
        const set = vi.fn(async (_p: string, _s: string, done: boolean) => ({ steps: steps([false, false, false]), complete: done }));
        mount({ steps: steps([false, false, false]), complete: false }, set);
        fireEvent.click(within(panel()).getByRole('button', { name: 'Mark the path complete' }));
        await waitFor(() => expect(set).toHaveBeenCalledWith(PATH, PATH, true));
        expect(await within(panel()).findByText('Path complete.')).toBeInTheDocument();
        expect(dial()).toHaveAttribute('aria-label', 'Path complete');
        fireEvent.click(within(panel()).getByRole('button', { name: 'Take it back' }));
        await waitFor(() => expect(set).toHaveBeenLastCalledWith(PATH, PATH, false));
        expect(await within(panel()).findByRole('button', { name: 'Mark the path complete' })).toBeInTheDocument();
    });
});
