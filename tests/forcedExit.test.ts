// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StructureRankRow, StructureSubset } from '../types';

// A tab with a Structure save out asks before it is closed. The app's own forced exits (a ban, a suspension, a session that
// ended) do not ask: Cancel would leave a dead tab on the dashboard. The real apiService and the real queue.

const here = window.location;
/** What the page's leaving met: whether it was asked about. */
let left: boolean[];
let api: typeof import('../services/apiService').default;
let queue: typeof import('../components/views/admin/console/structure/structureSaves');

const leave = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); left.push(e.defaultPrevented); };
const respond = (status: number, body: unknown) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const rank: StructureRankRow = { id: 1, name: 'A', abbreviation: null, iconUrl: null, sortOrder: 10, holders: 0, advises: 0 };

beforeEach(async () => {
    left = [];
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    Object.defineProperty(window, 'location', { configurable: true, value: { ...here, reload: leave, replace: leave } });
    vi.resetModules();
    api = (await import('../services/apiService')).default;
    queue = await import('../components/views/admin/console/structure/structureSaves');
    queue.structureSaves.land({ units: { state: 'ok', data: [] }, ranks: { state: 'ok', data: [rank] }, positions: { state: 'ok', data: [] }, unassigned: { state: 'ok', data: 0 }, hrListings: 'withheld' } as StructureSubset, 1);
});
afterEach(() => {
    queue.structureSaves.reset();
    Object.defineProperty(window, 'location', { configurable: true, value: here });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
const save = () => queue.structureSaves.add(queue.editRank(rank, { name: 'B' }, (action, payload) => api.rpc(action, payload)));

describe('leaving with a Structure save out', () => {
    it.each(['ORG_BANNED', 'ORG_SUSPENDED'])('%s answers the save: the reload is not asked about', async (code) => {
        respond(403, { message: 'No.', code });
        await save();
        expect(left).toEqual([false]);
    });

    it('the session ends: no question', () => {
        vi.stubGlobal('fetch', () => new Promise(() => undefined));
        void save();
        api.endSession();
        expect(left).toEqual([false]);
    });

    it('anything else asks', () => {
        vi.stubGlobal('fetch', () => new Promise(() => undefined));
        void save();
        leave();
        expect(left).toEqual([true]);
    });
});
