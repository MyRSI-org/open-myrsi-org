// The partners' own card in the Operations rail: who it asks for, what it says, and that a failed read is not an empty one.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
    perms: new Set<string>(), on: true, asked: [] as Array<string | null>,
    read: { status: 'ready', data: null, reload: () => undefined } as { status: string; data: unknown; reload: () => void },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { alliances: { enabled: h.on } } } }) }));
vi.mock('../components/views/alliances/shared/useLinkRead', () => ({ useLinkRead: (subset: string | null) => { h.asked.push(subset); return subset === null ? { status: 'loading', data: null, reload: () => undefined } : h.read; } }));
vi.mock('../components/views/alliances/operations/PartnerOperationView', () => ({ default: () => null, InviteAnswer: () => <button type="button">Accept</button> }));

const PartnerOperationsRail = (await import('../components/views/alliances/operations/PartnerOperationsRail')).default;
const PartnerOperationsPage = (await import('../components/views/alliances/operations/PartnerOperationsPage')).default;
const op = (id: string, name: string, more = {}) => ({ id, partnerId: 'p', partnerName: 'Atlas', partnerTheirName: null, accepted: true, invitedAt: '2949-01-01T00:00:00.000Z', updatedAt: null, plan: { name, status: 'Scheduled', scheduledStart: null }, ...more });

beforeEach(() => { h.perms = new Set(['operations:view']); h.on = true; h.asked = []; h.read = { status: 'ready', data: [op('1', 'Long Haul'), op('2', 'Night Watch', { accepted: false })], reload: () => undefined }; });
afterEach(cleanup);

describe('partners in the Operations rail', () => {
    it('a member reads what we are on, and no invitation', () => {
        render(<PartnerOperationsRail />);
        expect(screen.getByTestId('with-partners')).toHaveTextContent('Long Haul');
        expect(screen.queryByTestId('partner-invite')).toBeNull();
    });
    it.each(['operations:manage', 'alliance:manage'])('whoever holds %s is asked for the answer', (perm) => {
        h.perms.add(perm);
        render(<PartnerOperationsRail />);
        expect(screen.getByTestId('partner-invite')).toHaveTextContent('Night Watch');
        expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument();
    });
    it.each([['without operations:view', () => { h.perms = new Set(); }], ['with Alliances switched off', () => { h.on = false; }]])('nothing is asked for %s', (_what, change) => {
        change();
        render(<PartnerOperationsRail />);
        expect(h.asked.every((s) => s === null)).toBe(true);
        expect(screen.queryByRole('region')).toBeNull();
        expect(screen.queryByTestId('with-partners')).toBeNull();
        expect(screen.queryByTestId('partner-invite')).toBeNull();
    });
    it('a private operation has no time and no status, as nobody here knows them', () => {
        h.read = { status: 'ready', data: [op('1', 'Long Haul'), op('3', '', { plan: null })], reload: () => undefined };
        render(<PartnerOperationsPage onOpen={() => undefined} />);
        const [known, sealed] = screen.getAllByTestId('partner-operation-row').map((r) => r.closest('li')!.textContent);
        expect(known).toBe('Long HaulAtlas · No start timeScheduled');
        expect(sealed).toBe('Private operationAtlas');
    });
    it('a failed read says so; none is quiet', () => {
        h.read = { status: 'unavailable', data: null, reload: () => undefined };
        const { container, unmount } = render(<PartnerOperationsRail />);
        expect(container.textContent).toContain("Couldn't load partner operations");
        unmount();
        h.read = { status: 'ready', data: [], reload: () => undefined };
        expect(render(<PartnerOperationsRail />).container.textContent).not.toMatch(/partner/i);
    });
});
