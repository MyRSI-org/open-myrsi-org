import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// People Ops' own reads through apiService.rpc take the handler's answer out of the dispatcher's reply. The dispatcher answers
// every act `{ success: true, data }` (api/services.ts) and apiService.rpc hands back that whole body, so a reader that took the
// body for the answer saw no list: Give case could never list officers, the officer count was always unknown, and a fine
// finding had no account to name. Each read here is driven with that real reply; the bare answer is never what the server sends.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => undefined) }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: vi.fn() } }));

const { readCaseOfficers, readOfficerCount, readFineAccounts } = await import('../components/views/peopleOps/peopleOpsClient');
const { answerDataOf } = await import('../services/rpcAnswer');

const reply = (data: unknown) => ({ success: true, data });
const OFFICERS = [{ id: 7, name: 'Kova Sen' }, { id: 9, name: 'Brandt' }];

beforeEach(() => { h.rpc.mockReset(); });

describe('the reply envelope is read for its answer', () => {
    it('answerDataOf takes the data of the reply, and nothing from a reply that is no object', () => {
        expect(answerDataOf(reply({ reached: 1 }))).toEqual({ reached: 1 });
        expect(answerDataOf(reply(OFFICERS))).toBe(OFFICERS);
        for (const none of [undefined, null, 'ok', 3, [reply(1)]]) expect(answerDataOf(none)).toBeUndefined();
    });

    it('Give case lists the officers the reply carries (hr:get_eligible_officers, scope officer)', async () => {
        h.rpc.mockImplementation(async () => reply([...OFFICERS, { id: 0, name: 'Nobody' }, { id: 3 }]));
        await expect(readCaseOfficers()).resolves.toEqual(OFFICERS);
        expect(h.rpc).toHaveBeenCalledWith('hr:get_eligible_officers', { scope: 'officer' });
    });

    it('Give case says it could not read when the reply carries no list', async () => {
        h.rpc.mockImplementation(async () => reply({ rows: OFFICERS }));
        await expect(readCaseOfficers()).rejects.toThrow('hr:get_eligible_officers unreadable');
    });

    it('the officer count is the reply\'s list; unknown (null) when it carries none or the read fails', async () => {
        h.rpc.mockImplementation(async () => reply(OFFICERS));
        await expect(readOfficerCount()).resolves.toBe(2);
        h.rpc.mockImplementation(async () => reply(null));
        await expect(readOfficerCount()).resolves.toBeNull();
        h.rpc.mockImplementation(async () => { throw new Error('Failed to fetch'); });
        await expect(readOfficerCount()).resolves.toBeNull();
    });

    it('a fine names the active accounts the reply carries (finance:list_accounts), never an archived or inactive one', async () => {
        h.rpc.mockImplementation(async () => reply([
            { id: 1, name: 'Treasury', isActive: true, archivedAt: null },
            { id: 2, name: 'Old fund', isActive: true, archivedAt: '2026-10-01T00:00:00Z' },
            { id: 3, name: 'Paused', isActive: false },
            { id: 4, name: 'Fines' },
        ]));
        await expect(readFineAccounts()).resolves.toEqual([{ id: 1, name: 'Treasury' }, { id: 4, name: 'Fines' }]);
        expect(h.rpc).toHaveBeenCalledWith('finance:list_accounts', {});
    });
});
