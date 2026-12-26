import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServiceRequestStatus as S } from '../types';

// =============================================================================
// The window's `clientHasHistory`
// =============================================================================
// The queue derived NEW from the loaded window, so on a busy board a returning client whose closes fell off the window
// read NEW. The window now carries, for a request-board reader, whether a registered client has a close of ANOTHER
// request, exactly, or null when it could not be told (lib/db/requestCaution.ts readClientHasHistory), over the fake that
// EVALUATES each query (tests/fixtures/intelReadsFake.ts): a window that was not cut decides alone; past it one org-scoped
// read of the clients' closes, ordered by client, decides every client it read whole and leaves the rest null.

const h = vi.hoisted(() => ({
    fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown },
    roles: { client: { id: 1 } } as unknown,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
        getSystemRoles: async () => h.roles,
    };
});

import { readClientHasHistory } from '../lib/db/requestCaution';
import { makeIntelReadsFake, ORG, OTHER_ORG, type Row } from './fixtures/intelReadsFake';

const BOARD = { id: 5, roleId: 3, permissions: ['request:dispatch'] };
const sr = (id: string, clientId: number | null, status: S, organization_id = ORG): Row => ({ id, organization_id, client_id: clientId, status });

function install(rows: Row[]) {
    const f = makeIntelReadsFake({ service_requests: rows });
    h.fake = f.client;
    return f;
}

beforeEach(() => {
    h.roles = { client: { id: 1 } };
    install([]);
});

describe('a window that was not cut decides alone', () => {
    it('another close of the same client in the window is history; this row\'s own close is not', async () => {
        const window = [
            { id: 'SR-A00001', clientId: 42, status: S.Submitted },
            { id: 'SR-A00002', clientId: 42, status: S.Success },
            { id: 'SR-A00003', clientId: 43, status: S.Success },
            { id: 'SR-A00004', clientId: 44, status: S.Accepted },
        ];
        const f = install([]);
        const out = await readClientHasHistory(ORG, window, BOARD, true);
        expect(Object.fromEntries(out)).toEqual({ 'SR-A00001': true, 'SR-A00002': false, 'SR-A00003': false, 'SR-A00004': false });
        expect(f.state.requests).toEqual([]);
    });
});

describe('a cut window reads the clients\' other closes, exactly or null', () => {
    const window = [
        { id: 'SR-W00001', clientId: 50, status: S.Submitted },
        { id: 'SR-W00002', clientId: 51, status: S.Submitted },
        { id: 'SR-W00003', clientId: 52, status: S.Success },
    ];

    it('a close that fell off the window is history; none anywhere is exactly false; another org\'s never counts', async () => {
        const f = install([
            sr('SR-OLD001', 50, S.Refused),
            sr('SR-OLD002', 51, S.Submitted),
            sr('SR-OLD003', 51, S.Success, OTHER_ORG),
            sr('SR-W00003', 52, S.Success),
        ]);
        const out = await readClientHasHistory(ORG, window, BOARD, false);
        expect(Object.fromEntries(out)).toEqual({ 'SR-W00001': true, 'SR-W00002': false, 'SR-W00003': false });
        // One org-scoped read of the undecided clients' closes.
        expect(f.state.requests).toHaveLength(1);
        expect(f.state.requests[0].calls).toContainEqual(['eq', 'organization_id', ORG]);
    });

    it('a read cut at its page holds every client before the last one it reached; the rest are null, never false', async () => {
        const many = Array.from({ length: 1000 }, (_, i) => sr(`SR-X${String(i).padStart(5, '0')}`, 50, S.Success));
        install([...many, sr('SR-LATE01', 52, S.Success)]);
        const out = await readClientHasHistory(ORG, [
            { id: 'SR-W00001', clientId: 49, status: S.Submitted },
            { id: 'SR-W00002', clientId: 50, status: S.Submitted },
            { id: 'SR-W00003', clientId: 52, status: S.Submitted },
        ], BOARD, false);
        expect(Object.fromEntries(out)).toEqual({ 'SR-W00001': false, 'SR-W00002': true, 'SR-W00003': null });
    });

    it('a failed read is null for every row the window could not decide, and keeps what the window decided', async () => {
        const f = install([]);
        f.state.faults.service_requests = { code: '57014', message: 'timeout' };
        const out = await readClientHasHistory(ORG, [...window, { id: 'SR-W00004', clientId: 52, status: S.Submitted }], BOARD, false);
        expect(Object.fromEntries(out)).toEqual({ 'SR-W00001': null, 'SR-W00002': null, 'SR-W00003': null, 'SR-W00004': true });
    });
});

describe('who gets it', () => {
    const window = [{ id: 'SR-A00001', clientId: 42, status: S.Submitted }, { id: 'SR-A00002', clientId: 5, status: S.Submitted }, { id: 'SR-A00003', clientId: null, status: S.Success }];

    it('a board reader, for a registered client, never on their own request and never for a walk-in', async () => {
        expect([...(await readClientHasHistory(ORG, window, BOARD, true)).keys()]).toEqual(['SR-A00001']);
    });

    it.each([
        ['a viewer off the request board', { id: 6, roleId: 2, permissions: ['request:create', 'intel:view'] }],
        ['a viewer on the Client role, whatever they hold', { id: 8, roleId: 1, permissions: ['request:dispatch'] }],
    ])('%s gets nothing', async (_l, v) => {
        expect((await readClientHasHistory(ORG, window, v, false)).size).toBe(0);
    });

    it('a Client role that cannot be placed fails closed', async () => {
        h.roles = null;
        expect((await readClientHasHistory(ORG, window, BOARD, true)).size).toBe(0);
    });
});
