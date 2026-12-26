import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';

// =============================================================================
// Every search row opens its record through the one link path (hooks/useOpenNotificationLink.ts). A wiki hit's address
// (`?view=wiki&page=<uuid>&section=<heading>`) opens that page at that heading behind the Wiki's gate. Each kind's link
// opens its record.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['wiki:view', 'intel:view', 'operations:view', 'user:view:roster']),
    nav: {} as Record<string, ReturnType<typeof vi.fn>>,
    toast: vi.fn(),
    getServiceRequest: vi.fn(async () => null),
    getOperation: vi.fn(async () => null),
}));

vi.mock('../contexts/NavigationContext', () => {
    const names = ['setActiveView', 'viewRequestDetails', 'viewMemberProfile', 'openMe', 'viewOperationDetails', 'setIsRadioOpen', 'openConsole', 'openFinances', 'openGovernment', 'openIntel', 'openPeopleOps', 'openAcademy', 'openMarketplace', 'openAlliances', 'openRoster', 'openWiki', 'openFleet'];
    for (const n of names) h.nav[n] = vi.fn();
    return { useNavigation: () => h.nav };
});
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: h.getServiceRequest, getOperation: h.getOperation } }));

const { useOpenNotificationLink } = await import('../hooks/useOpenNotificationLink');

const PAGE = '5a000000-0000-4000-8000-0000000000aa';
const open = () => renderHook(() => useOpenNotificationLink()).result.current;

beforeEach(() => {
    for (const f of Object.values(h.nav)) f.mockReset();
    h.toast.mockReset();
    h.getServiceRequest.mockClear();
    h.perms = new Set(['wiki:view', 'intel:view', 'operations:view', 'user:view:roster']);
});

describe('a wiki hit opens its page', () => {
    it('the page at its heading, behind the Wiki\'s gate; never the request fetch', () => {
        open()(`?view=wiki&page=${PAGE}&section=h2`);
        expect(h.nav.openWiki).toHaveBeenCalledWith('home', { page: PAGE, heading: 'h2' });
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(h.nav.setActiveView).not.toHaveBeenCalled();
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a page with no heading opens at its top', () => {
        open()(`?view=wiki&page=${PAGE}`);
        expect(h.nav.openWiki).toHaveBeenCalledWith('home', { page: PAGE, heading: null });
    });

    it('a viewer the Wiki is shut to is told so and nothing opens', () => {
        h.perms = new Set(['intel:view']);
        open()(`?view=wiki&page=${PAGE}`);
        expect(h.nav.openWiki).not.toHaveBeenCalled();
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalledTimes(1);
    });
});

describe('the other searched kinds open their records', () => {
    it('a member, a subject and a report\'s subject open where their addresses say', () => {
        const go = open();
        go('?view=member-record&member=12');
        expect(h.nav.viewMemberProfile).toHaveBeenCalledWith(12, 'record');
        go('?view=intel&subject=3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d&tab=record');
        expect(h.nav.openIntel).toHaveBeenCalledWith('index', { subject: '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', tab: 'record' });
    });
});

// A hull opens its record on Fleet and a model's member-owned hulls open Hulls filtered to the model; neither falls through
// to the request fetch, and Fleet shut to the viewer opens nothing.
describe('a ship opens on Fleet', () => {
    it('an org hull its record; a model Hulls with its filter; never the request fetch', () => {
        h.perms = new Set(['fleet:view']);
        const go = open();
        go('?view=fleet&hull=1001');
        expect(h.nav.openFleet).toHaveBeenCalledWith(null, 1001);
        go('?view=fleet&page=hulls&q=Reclaimer');
        expect(h.nav.openFleet).toHaveBeenLastCalledWith('hulls', null, { q: 'Reclaimer' });
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(h.nav.setActiveView).not.toHaveBeenCalled();
    });

    it('Fleet shut to the viewer: told so, nothing opens', () => {
        h.perms = new Set(['wiki:view']);
        open()('?view=fleet&hull=1001');
        expect(h.nav.openFleet).not.toHaveBeenCalled();
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalledTimes(1);
    });
});
