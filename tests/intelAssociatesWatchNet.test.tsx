import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// Each test fails if its rule is undone.
//   - The file's Associates and the watchlist's older pages read through the module's one read door (`readIntel`), so
//     every handle they land joins the report picture's classified net, page 1 and every later page.
//   - Neither draws its Pager beside a failed read (a list that could not be read has no pages).
// The server's read rule for both (level, caveats, a blocked source) is held in tests/intelAssociates (no oracle).
// =============================================================================

const h = vi.hoisted(() => ({ get: (_q: string): unknown => { throw new Error('no read'); }, asked: [] as string[] }));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => { h.asked.push(q); return h.get(q); },
        rpc: async () => ({}),
    },
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => ({}) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../components/views/intel/IntelSubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="intel-subject-chip">{subject.handle}</span> }));

import SubjectAssociates from '../components/views/intel/SubjectAssociates';
import WatchList from '../components/views/intel/WatchList';
import { forgetHeldClassified, heldClassified } from '../lib/capture/heldClassified';
import type { IntelWatchBoard } from '../lib/intelReads';

const ORG_ID = '5ab1ec70-0000-4000-8000-000000000201';
const associate = (n: number, handle: string) => ({ subject: { id: `5ab1ec70-0000-4000-8000-00000000030${n}`, kind: 'person', handle }, word: null, records: 3 - n });
const associates = (over: { page2Fail?: boolean } = {}) => (q: string): unknown => {
    if (!q.startsWith('intel_subject_associates')) throw new Error(`no read for ${q}`);
    if (q.includes('after=')) {
        if (over.page2Fail) throw new Error('read failed');
        return { intelAssociates: [associate(2, 'Quiet_Second')], intelAssociatesNext: null, intelAssociatesTotal: 2, intelAssociatesWithheld: 0 };
    }
    return { intelAssociates: [associate(1, 'Marrow_First')], intelAssociatesNext: 'a1', intelAssociatesTotal: 2, intelAssociatesWithheld: 0 };
};
const pin = (n: number, handle: string) => ({ id: `5ab1ec70-0000-4000-8000-00000000040${n}`, kind: 'person' as const, handle, word: null });
const FIRST: IntelWatchBoard = { watching: [pin(1, 'Pinned_First')], pinsCut: true, next: 'w1', needsYou: null };
const watch = (over: { page2Fail?: boolean } = {}) => (q: string): unknown => {
    if (!q.startsWith('intel_watch_board&before=')) throw new Error(`no read for ${q}`);
    if (over.page2Fail) throw new Error('read failed');
    return { intelWatchBoard: { watching: [pin(2, 'Pinned_Older')], pinsCut: false, next: null, needsYou: null } };
};
const older = async (label: string) => {
    await act(async () => { fireEvent.click(within(screen.getByRole('navigation', { name: label })).getByRole('button', { name: /Older|Next/ })); });
};

beforeEach(() => { forgetHeldClassified(); h.asked = []; });
afterEach(cleanup);

describe('Associates and the older watchlist pages join the classified net', () => {
    it("the file's Associates: page 1's handles, then page 2's", async () => {
        h.get = associates();
        render(<SubjectAssociates id={ORG_ID} kind="org" />);
        await act(async () => undefined);
        expect(screen.getByText('Marrow_First')).toBeInTheDocument();
        expect(heldClassified()).toContain('Marrow_First');
        await older('Associate pages');
        expect(screen.getByText('Quiet_Second')).toBeInTheDocument();
        expect(heldClassified()).toEqual(expect.arrayContaining(['Marrow_First', 'Quiet_Second']));
    });

    it("the watchlist's older pins", async () => {
        h.get = watch();
        render(<WatchList first={FIRST} onOpen={vi.fn()} />);
        await act(async () => undefined);
        await older('Watchlist pages');
        expect(h.asked).toEqual(['intel_watch_board&before=w1']);
        expect(screen.getByText('Pinned_Older')).toBeInTheDocument();
        expect(heldClassified()).toContain('Pinned_Older');
    });
});

describe('No Pager beside a failed read', () => {
    it("the file's Associates", async () => {
        h.get = associates({ page2Fail: true });
        render(<SubjectAssociates id={ORG_ID} kind="org" />);
        await act(async () => undefined);
        await older('Associate pages');
        expect(screen.getByTestId('associates-unavailable')).toBeInTheDocument();
        expect(screen.queryByRole('navigation', { name: 'Associate pages' })).toBeNull();
    });

    it('the watchlist', async () => {
        h.get = watch({ page2Fail: true });
        render(<WatchList first={FIRST} onOpen={vi.fn()} />);
        await act(async () => undefined);
        await older('Watchlist pages');
        expect(screen.getByTestId('watchlist-unavailable')).toBeInTheDocument();
        expect(screen.queryByRole('navigation', { name: 'Watchlist pages' })).toBeNull();
    });
});
