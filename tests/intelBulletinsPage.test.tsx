import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// 16.0.7: a bulletin gone dark can be opened to read what it said, and Delete asks before it removes one for good.
// =============================================================================

const h = vi.hoisted(() => ({ live: [] as unknown[], filed: [] as unknown[], act: vi.fn(), confirm: vi.fn() }));

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => ({ intelBulletins: q.includes('live') ? h.live : h.filed, intelBulletinsNext: null }),
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: { id: 5, level: 3, held: [], bypass: true, board: false }, ladder: [{ level: 0, name: 'Unrestricted' }, { level: 2, name: 'Restricted' }], markers: [], can: () => true }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span>{subject.handle}</span> }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person: { name: string } }) => <span>{person.name}</span> }));
vi.mock('../components/views/intel/advisories/AdvisoriesPage', () => ({ default: () => null }));

import BulletinsPage from '../components/views/intel/bulletins/BulletinsPage';
import type { IntelBulletinRow } from '../lib/intelReads';

const bulletin = (over: Partial<IntelBulletinRow>): IntelBulletinRow => ({
    id: 'b1', title: 'Pirates at Yela', body: 'Two Cutlasses by the belt.', severity: 'hostile', subject: null, location: 'Yela', level: 2, markers: [],
    author: { id: 9, name: 'Maeve', avatarUrl: null }, fromAlly: null, sharedWithAllies: false, live: true, own: false, durationMinutes: 720,
    renewals: 0, renewalsUnsighted: 0, createdAt: '2026-12-01T10:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', filedAt: null, ...over,
} as unknown as IntelBulletinRow);

beforeEach(() => { h.live = []; h.filed = []; h.act.mockReset().mockResolvedValue({}); h.confirm.mockReset(); });
afterEach(cleanup);
const mount = async () => { render(<BulletinsPage />); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe('the bulletins page', () => {
    it('a bulletin gone dark opens to its marking, words, place and author, and folds again', async () => {
        h.filed = [bulletin({ live: false, filedAt: '2026-12-02T10:00:00.000Z' })];
        await mount();
        const title = screen.getByRole('button', { name: 'Pirates at Yela' });
        expect(title).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('Two Cutlasses by the belt.')).toBeNull();
        fireEvent.click(title);
        const body = screen.getByTestId('intel-bulletin-ended-body');
        for (const words of ['RESTRICTED', 'Two Cutlasses by the belt.', 'Yela', 'Maeve']) expect(within(body).getByText(words)).toBeInTheDocument();
        fireEvent.click(title);
        expect(screen.queryByTestId('intel-bulletin-ended-body')).toBeNull();
    });

    it('Delete asks first and sends nothing when it is not confirmed', async () => {
        h.live = [bulletin({})];
        await mount();
        h.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
        expect(h.act).not.toHaveBeenCalled();
        h.confirm.mockResolvedValueOnce(true);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
        expect(h.act).toHaveBeenCalledWith('intel:delete_bulletin', { bulletinId: 'b1' });
    });
});
