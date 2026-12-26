import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

// =============================================================================
// The bell's and Search's operation links open on ONE read
// =============================================================================
// The resolver (hooks/useOpenNotificationLink.ts) used to read the by-id row (`operation_detail`), navigate, load the screen's
// code, and only then let the record read itself again (`operation:get_details`). Now an operation link opens as the service
// history's press does (readOperationForAddress + preloadView):
//   - the screen's code starts at the press, beside the read;
//   - the read is the record's own, handed over as its first answer, so the record reads nothing more; no by-id row;
//   - it opens on the tab the link names; a refusal lands on Operations with the one toast, a failure says the server did not
//     answer; the Operations gate still refuses before anything is read;
//   - only the latest operation link opens, and only while the opener is on screen;
//   - the settled opener's answer lands after the open, so a pressed row can show it is under way.

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view']),
    nav: {} as Record<string, ReturnType<typeof vi.fn>>,
    toast: vi.fn(),
    rpc: vi.fn(async (_action: string, _payload: unknown): Promise<unknown> => ({ data: null })),
    getOperation: vi.fn(async (_id: string): Promise<unknown> => null),
    getServiceRequest: vi.fn(async () => null),
}));

vi.mock('../contexts/NavigationContext', () => {
    const names = ['setActiveView', 'viewRequestDetails', 'viewMemberProfile', 'openMe', 'viewOperationDetails', 'setIsRadioOpen', 'openConsole', 'openFinances', 'openGovernment', 'openIntel', 'openPeopleOps', 'openAcademy', 'openMarketplace', 'openAlliances', 'openRoster', 'openWiki', 'openFleet', 'openOperations', 'viewEvent', 'openWeek'];
    for (const n of names) h.nav[n] = vi.fn();
    return { useNavigation: () => h.nav };
});
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getOperation: h.getOperation, getServiceRequest: h.getServiceRequest } }));

const { useOpenNotificationLink, useOpenLinkSettled, LINK_REFUSED_MESSAGE, LINK_FAILED_MESSAGE } = await import('../hooks/useOpenNotificationLink');
const { peekHandedRead, takeHandedRead } = await import('../components/views/operations/addressRead');
const { registerViewCode } = await import('../lib/screenPreload');

const OP = '00000000-0000-4000-8000-00000000003c';
const OTHER = '00000000-0000-4000-8000-00000000003d';
const DETAIL = { id: OP, name: 'Halo Sweep', status: 'Planning' };
const LINK = `?view=operation-detail&operation=${OP}&tab=live`;
const code = { operation: vi.fn(async () => undefined) };
const settle = async () => { await act(async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); }); };

beforeEach(() => {
    for (const f of Object.values(h.nav)) f.mockReset();
    h.toast.mockReset();
    h.rpc.mockReset();
    h.getOperation.mockReset();
    h.getServiceRequest.mockClear();
    code.operation.mockClear();
    h.perms = new Set(['operations:view']);
    registerViewCode({ 'operation-detail': { preload: code.operation, isLoaded: () => false } }, {});
});
afterEach(() => {
    takeHandedRead(OP);
    takeHandedRead(OTHER);
    cleanup();
});

describe('an operation link (the bell, Search, Jump to)', () => {
    it('starts the screen\'s code at the press and opens on ONE read, the record\'s own, handed over, on the tab named', async () => {
        h.rpc.mockResolvedValue({ data: DETAIL });
        const open = renderHook(() => useOpenNotificationLink()).result.current;
        act(() => { open(LINK); });
        expect(code.operation).toHaveBeenCalledTimes(1);
        expect(h.nav.viewOperationDetails).not.toHaveBeenCalled();
        await settle();
        expect(h.rpc.mock.calls).toEqual([['operation:get_details', { operationId: OP }]]);
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(h.nav.viewOperationDetails).toHaveBeenCalledWith(DETAIL, 'live');
        expect(peekHandedRead(OP)).toEqual({ detail: DETAIL, refused: null });
        expect(h.nav.setActiveView).not.toHaveBeenCalled();
        expect(h.toast).not.toHaveBeenCalled();
        expect(h.getServiceRequest).not.toHaveBeenCalled();
    });

    it('one the viewer may not read lands on Operations with the one toast; one nobody answered says the server did not', async () => {
        h.rpc.mockResolvedValue({ data: null });
        const open = renderHook(() => useOpenNotificationLink()).result.current;
        act(() => { open(LINK); });
        await settle();
        expect(h.nav.viewOperationDetails).not.toHaveBeenCalled();
        expect(h.nav.setActiveView).toHaveBeenCalledWith('operations');
        expect(h.toast).toHaveBeenCalledWith(LINK_REFUSED_MESSAGE, null, '', { variant: 'warning' });
        expect(peekHandedRead(OP)).toBeNull();

        h.toast.mockReset();
        h.rpc.mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
        h.getOperation.mockRejectedValue(new Error('down'));
        act(() => { open(LINK); });
        await settle();
        await settle();
        expect(h.nav.viewOperationDetails).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalledWith(LINK_FAILED_MESSAGE, null, '', { variant: 'warning' });
    });

    it('the Operations gate refuses before anything is read or loaded', async () => {
        h.perms = new Set();
        const open = renderHook(() => useOpenNotificationLink()).result.current;
        act(() => { open(LINK); });
        await settle();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(code.operation).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalledWith(LINK_REFUSED_MESSAGE, null, '', { variant: 'warning' });
    });

    it('a later operation link is the one that opens; an opener gone from the screen opens nothing and keeps nothing', async () => {
        const lands: Array<(v: unknown) => void> = [];
        h.rpc.mockImplementation(() => new Promise((r) => { lands.push(r); }));
        const open = renderHook(() => useOpenNotificationLink()).result.current;
        act(() => { open(LINK); });
        act(() => { open(`?view=operation-detail&operation=${OTHER}`); });
        await act(async () => { lands[1]({ data: { ...DETAIL, id: OTHER } }); });
        await act(async () => { lands[0]({ data: DETAIL }); });
        await settle();
        expect(h.nav.viewOperationDetails.mock.calls).toEqual([[{ ...DETAIL, id: OTHER }, null]]);
        expect(peekHandedRead(OP)).toBeNull();
        expect(h.toast).not.toHaveBeenCalled();

        h.nav.viewOperationDetails.mockReset();
        const gone = renderHook(() => useOpenNotificationLink());
        act(() => { gone.result.current(LINK); });
        gone.unmount();
        await act(async () => { lands[2]({ data: DETAIL }); });
        await settle();
        expect(h.nav.viewOperationDetails).not.toHaveBeenCalled();
        expect(h.nav.setActiveView).not.toHaveBeenCalled();
        expect(peekHandedRead(OP)).toBeNull();
    });

    it('the settled opener answers once the operation has opened', async () => {
        let land: (v: unknown) => void = () => undefined;
        h.rpc.mockReturnValue(new Promise((r) => { land = r; }));
        const open = renderHook(() => useOpenLinkSettled()).result.current;
        let done = false;
        act(() => { void open(LINK).then(() => { done = true; }); });
        await settle();
        expect(done).toBe(false);
        await act(async () => { land({ data: DETAIL }); });
        await settle();
        expect(h.nav.viewOperationDetails).toHaveBeenCalledWith(DETAIL, 'live');
        expect(done).toBe(true);
    });
});
