// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// honest-q17 leftovers on the tactical board:
//   - an edit with nothing to write (the undo of a first label, whose `label: undefined` JSON drops) is never answered as
//     "That mark is no longer on the board" over a mark that is there; and the undo itself writes null, so it clears the label.
//   - a selection deleted a mark at a time never ends on "no longer on the board" when the rest of the selection was deleted.
// =============================================================================

const h = vi.hoisted(() => ({ updates: [] as unknown[] }));

vi.mock('../lib/supabaseServer.js', () => {
    const chain = (): Record<string, unknown> => {
        const c: Record<string, unknown> = {};
        for (const k of ['eq', 'select', 'in', 'is', 'order', 'limit']) c[k] = () => c;
        c.update = (u: unknown) => { h.updates.push(u); return c; };
        // PostgREST answers an empty PATCH (or a missed row) with no rows.
        c.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
        return c;
    };
    return {
        supabase: { from: () => chain(), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));

const { updateBoardElement, BOARD_MARK_GONE_WORDS } = await import('../lib/db/ops');
const { undoSnapshotOf, selectionDeleteSays } = await import('../components/views/operations/board/boardModel');

const OP = '33333333-3333-4333-8333-333333333333';
beforeEach(() => { h.updates = []; });

describe('an edit with nothing to write', () => {
    it('answers nothing changed, never that the mark is gone, and sends no write', async () => {
        await expect(updateBoardElement(7, { label: undefined }, OP)).resolves.toBeUndefined();
        expect(h.updates).toEqual([]);
    });

    it('a write that matches no row is still answered as gone', async () => {
        await expect(updateBoardElement(7, { label: 'Alpha' }, OP)).rejects.toThrow(BOARD_MARK_GONE_WORDS);
    });
});

describe('the undo of a first value', () => {
    it('clears it: an empty label, colour or size replays as null, never a key JSON drops', () => {
        const snap = undoSnapshotOf({ posX: 4, label: undefined, color: undefined, width: undefined, height: 10 }, ['label', 'color', 'width', 'height', 'posX']);
        expect(snap).toEqual({ label: null, color: null, width: null, height: 10, posX: 4 });
        expect(JSON.parse(JSON.stringify(snap))).toHaveProperty('label', null);
    });
});

describe('a selection deleted a mark at a time', () => {
    const gone = { ok: false as const, code: 'OP_MARK_GONE', message: BOARD_MARK_GONE_WORDS };
    it('ends on no words when the rest landed and the last mark was already gone', () => {
        expect(selectionDeleteSays([{ ok: true }, { ok: true }, gone])).toBeNull();
    });
    it('says any other refusal, even before a later mark landed', () => {
        expect(selectionDeleteSays([{ ok: false, code: 'OP_CLOSED', message: 'The operation has closed.' }, { ok: true }])).toBe('The operation has closed.');
    });
    it('nothing deleted: the last write\'s own words stand', () => {
        expect(selectionDeleteSays([gone])).toBeUndefined();
    });
});
