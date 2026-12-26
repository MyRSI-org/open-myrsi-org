// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mergeOperationDetail, DETAIL_MERGED_KEYS } from '../components/views/operations/mergeOperationDetail';
import type { HydratedOperation } from '../types';

// WHAT THIS GUARDS, and why it is not a source scan.
//
// OperationDetailView merges the per-op DETAIL bundle onto the LIST row through a
// hand-maintained allowlist of keys. Forgetting one is invisible: every mergeable key on
// HydratedOperation is optional, and `...listOp` already supplies it, so the object stays
// structurally valid and TypeScript says nothing. At runtime the panel reads
// `operation.shipSlots || []`, gets the `[]` that toHydratedOperation plants on every LIST
// row (a missing embed degrades to an empty ARRAY, not undefined), and renders "nothing
// here" forever.
//
// That is not hypothetical. `shipSlots` was omitted when ORBAT ship seats shipped and the
// whole panel was dead for six weeks: the write succeeded, the refetch succeeded, the
// browser held the data, and the merge threw it away on every render. It surfaced as a bug
// report saying adding a ship "does nothing".
//
// A grep-the-source test would NOT have caught it and must not be written here: scanning
// mergeOperationDetail.ts for the string 'shipSlots' passes just as happily on
// `shipSlots: undefined` or on a key listed and then overwritten. This asserts the VALUE
// arrives, which is the property that actually matters.

/** Distinct sentinel per key, so a merge that carries the wrong one is caught too. */
const detailValue = (key: string) => [`detail:${key}`];
const listValue = (key: string) => [`list:${key}`];

const makeOperands = () => {
    const listOp = { id: 'op-1', name: 'Test Op' } as unknown as Record<string, unknown>;
    const fullDetails = { id: 'op-1', name: 'Test Op' } as unknown as Record<string, unknown>;
    for (const key of DETAIL_MERGED_KEYS) {
        listOp[key] = listValue(key);
        fullDetails[key] = detailValue(key);
    }
    return {
        listOp: listOp as unknown as HydratedOperation,
        fullDetails: fullDetails as unknown as HydratedOperation,
    };
};

describe('mergeOperationDetail', () => {
    it("carries the Maybe and Can't answers, and a failed read of them, from the detail", () => {
        const row = { id: 'op-1' } as unknown as HydratedOperation;
        const intents = { counts: { in: 1, maybe: 2, cant: 0 }, people: [] };
        const read = mergeOperationDetail(row, { id: 'op-1', intents } as unknown as HydratedOperation);
        expect(read.intents).toEqual(intents);
        expect(read.intentsUnavailable).toBeUndefined();
        expect(mergeOperationDetail(row, { id: 'op-1', intentsUnavailable: true } as unknown as HydratedOperation).intentsUnavailable).toBe(true);
    });

    it('the key list is non-trivial', () => {
        // If DETAIL_MERGED_KEYS is ever emptied or the import breaks, every assertion below
        // would vacuously pass. Fail loudly instead.
        expect(DETAIL_MERGED_KEYS.length).toBeGreaterThan(10);
        expect(new Set(DETAIL_MERGED_KEYS).size, 'duplicate key in DETAIL_MERGED_KEYS').toBe(DETAIL_MERGED_KEYS.length);
    });

    it('carries EVERY detail-bundle key through to the merged operation', () => {
        const { listOp, fullDetails } = makeOperands();
        const merged = mergeOperationDetail(listOp, fullDetails) as unknown as Record<string, unknown>;

        // commsPlan is the one deliberate exception: it lives on the operations table
        // itself, so a non-empty listOp value is at least as fresh and deliberately wins.
        const prefersListWhenPresent = new Set(['commsPlan']);

        const dropped = DETAIL_MERGED_KEYS.filter(key => {
            const expected = prefersListWhenPresent.has(key) ? listValue(key) : detailValue(key);
            return JSON.stringify(merged[key]) !== JSON.stringify(expected);
        });

        expect(
            dropped,
            'these keys are fetched by getFullOperationDetails but do not survive the merge, ' +
            'so the UI reading them will be permanently empty with no error anywhere:\n  ' +
            dropped.join('\n  '),
        ).toEqual([]);
    });

    it('carries shipSlots specifically — the regression this file exists for', () => {
        const listOp = { id: 'op-1', shipSlots: [] } as unknown as HydratedOperation;
        const fullDetails = {
            id: 'op-1',
            shipSlots: [{ id: 1, label: 'Perseus', parentSlotId: null, sortOrder: 0, capacity: 6 }],
        } as unknown as HydratedOperation;

        const merged = mergeOperationDetail(listOp, fullDetails);
        expect(merged.shipSlots).toHaveLength(1);
        expect(merged.shipSlots?.[0].label).toBe('Perseus');
    });

    it('falls back to the list row when there is no detail bundle yet', () => {
        const listOp = { id: 'op-1', name: 'Test Op' } as unknown as HydratedOperation;
        // The row alone never carries the log, so the page says the log is unavailable rather than empty.
        expect(mergeOperationDetail(listOp, null)).toEqual({ ...listOp, logUnavailable: true });
    });

    it('the log is the detail\'s alone: a detail that carries it clears the flag, one without it says so', () => {
        const listOp = { id: 'op-1', logUnavailable: true } as unknown as HydratedOperation;
        const read = mergeOperationDetail(listOp, { id: 'op-1', log: [] } as unknown as HydratedOperation);
        expect(read.log).toEqual([]);
        expect(read.logUnavailable).toBeUndefined();
        const unread = mergeOperationDetail({ id: 'op-1' } as unknown as HydratedOperation, { id: 'op-1' } as unknown as HydratedOperation);
        expect(unread.log).toEqual([]);
        expect(unread.logUnavailable).toBe(true);
    });

    it('keeps the fresher list commsPlan, but takes the detail one when the list is empty', () => {
        const base = { id: 'op-1' };
        const withListPlan = mergeOperationDetail(
            { ...base, commsPlan: ['list-channel'] } as unknown as HydratedOperation,
            { ...base, commsPlan: ['detail-channel'] } as unknown as HydratedOperation,
        );
        expect(withListPlan.commsPlan).toEqual(['list-channel']);

        const withEmptyListPlan = mergeOperationDetail(
            { ...base, commsPlan: [] } as unknown as HydratedOperation,
            { ...base, commsPlan: ['detail-channel'] } as unknown as HydratedOperation,
        );
        expect(withEmptyListPlan.commsPlan).toEqual(['detail-channel']);
    });

    // The ROE, the commander's notes, the debrief's summary and its lessons left the list row (OP_COLS); the detail is their
    // one source, and each text's links travel with it (the list's own links for these are never taken).
    it('the four texts the row no longer carries are each the detail\'s, with their links', () => {
        const moved = ['roe', 'commanderNotes', 'aarSummary', 'aarLessonsLearned'] as const;
        for (const key of moved) expect(DETAIL_MERGED_KEYS, key).toContain(key);
        const listOp = {
            id: 'op-1', description: 'list mission', situation: 'list situation',
            textLinks: { description: [{ text: 'list mission' }], situation: [{ text: 'list situation' }], roe: [{ text: 'stale' }], aarSummary: [{ text: 'stale' }] },
        } as unknown as HydratedOperation;
        const fullDetails = {
            id: 'op-1', roe: 'detail roe', commanderNotes: 'detail notes', aarSummary: 'detail summary', aarLessonsLearned: 'detail lessons',
            textLinks: { description: [{ text: 'detail mission' }], situation: [{ text: 'detail situation' }], roe: [{ text: 'detail roe' }], aarSummary: [{ text: 'detail summary' }] },
        } as unknown as HydratedOperation;
        const merged = mergeOperationDetail(listOp, fullDetails);
        expect(moved.map((k) => merged[k])).toEqual(['detail roe', 'detail notes', 'detail summary', 'detail lessons']);
        expect(merged.textLinks).toEqual({
            description: [{ text: 'list mission' }], situation: [{ text: 'list situation' }], roe: [{ text: 'detail roe' }], aarSummary: [{ text: 'detail summary' }],
        });
        // A detail without their links: none, never the row's.
        const bare = mergeOperationDetail(listOp, { id: 'op-1', roe: 'detail roe', aarSummary: 'detail summary' } as unknown as HydratedOperation);
        expect(bare.textLinks?.roe).toBeUndefined();
        expect(bare.textLinks?.aarSummary).toBeUndefined();
    });

    it('a cleared summary, ROE or note stays cleared: no fallback to the list row\'s old words', () => {
        // The mapper reads an empty column as undefined, so the detail's "nothing" must win.
        const listOp = { id: 'op-1', aarSummary: 'old summary', roe: 'old ROE', commanderNotes: 'old notes', aarLessonsLearned: 'old lessons' } as unknown as HydratedOperation;
        const fullDetails = { id: 'op-1' } as unknown as HydratedOperation;
        const merged = mergeOperationDetail(listOp, fullDetails);
        expect(merged.aarSummary).toBeUndefined();
        expect(merged.roe).toBeUndefined();
        expect(merged.commanderNotes).toBeUndefined();
        expect(merged.aarLessonsLearned).toBeUndefined();
    });

    it('seats the detail could not read are said so; a read that worked clears the flag', () => {
        const unread = mergeOperationDetail(
            { id: 'op-1', shipSlots: [] } as unknown as HydratedOperation,
            { id: 'op-1', shipSlots: [], seatsUnavailable: true } as unknown as HydratedOperation,
        );
        expect(unread.seatsUnavailable).toBe(true);
        const read = mergeOperationDetail(
            { id: 'op-1', seatsUnavailable: true } as unknown as HydratedOperation,
            { id: 'op-1', shipSlots: [] } as unknown as HydratedOperation,
        );
        expect(read.seatsUnavailable).toBeUndefined();
    });

    it('Debrief entries and deputies the detail could not read are said so; a read that worked clears the flags', () => {
        const unread = mergeOperationDetail(
            { id: 'op-1', aarEntries: [], runDeputies: [] } as unknown as HydratedOperation,
            { id: 'op-1', aarEntries: [], aarEntriesUnavailable: true, runDeputies: [], runDeputiesUnavailable: true } as unknown as HydratedOperation,
        );
        expect(unread.aarEntriesUnavailable).toBe(true);
        expect(unread.runDeputiesUnavailable).toBe(true);
        const read = mergeOperationDetail(
            { id: 'op-1', aarEntriesUnavailable: true, runDeputiesUnavailable: true } as unknown as HydratedOperation,
            { id: 'op-1', aarEntries: [], runDeputies: [] } as unknown as HydratedOperation,
        );
        expect(read.aarEntriesUnavailable).toBeUndefined();
        expect(read.runDeputiesUnavailable).toBeUndefined();
    });

    it('the state is the detail\'s: an optimistic list status moves nothing, a cleared end or lock stays cleared', () => {
        // OperationsContext moves the LIST row's status before the server answers; a refused move must not move
        // the shell's phase. A reopen clears the end and the lock: the detail's "nothing" wins.
        const listOp = { id: 'op-1', status: 'Active', liveStatus: 'Engaged', activeEndTime: '2026-09-15T18:00:00Z', debriefLocksAt: '2026-09-29T18:00:00Z', settledAt: '2026-09-20T18:00:00Z' } as unknown as HydratedOperation;
        const fullDetails = { id: 'op-1', status: 'Scheduled', liveStatus: 'Holding' } as unknown as HydratedOperation;
        const merged = mergeOperationDetail(listOp, fullDetails);
        expect(merged.status).toBe('Scheduled');
        expect(merged.liveStatus).toBe('Holding');
        expect(merged.activeEndTime).toBeUndefined();
        expect(merged.debriefLocksAt).toBeUndefined();
        expect(merged.settledAt).toBeUndefined();
    });

    it('the viewer\'s answer is the detail\'s, from the read their roster flag came from; its absence there is "could not tell"', () => {
        const at = (over: Record<string, unknown>) => ({ id: 'op-1', ...over }) as unknown as HydratedOperation;
        const off = { staff: false, deputy: false, onRoster: false };
        expect(mergeOperationDetail(at({ viewer: { ...off, onRoster: true }, myIntent: 'in' }), at({ viewer: off, myIntent: 'maybe' })).myIntent).toBe('maybe');
        expect(mergeOperationDetail(at({ viewer: off, myIntent: 'cant' }), at({ viewer: off })).myIntent).toBeUndefined();
        expect(mergeOperationDetail(at({ viewer: off, myIntent: 'cant' }), at({})).myIntent).toBe('cant');
    });

    it('the viewer\'s flags are the detail\'s (it reads the deputy grant); the list row\'s only without them', () => {
        const listViewer = { staff: false, deputy: false, onRoster: true };
        const detailViewer = { staff: false, deputy: true, onRoster: true };
        expect(mergeOperationDetail({ id: 'op-1', viewer: listViewer } as unknown as HydratedOperation, { id: 'op-1', viewer: detailViewer } as unknown as HydratedOperation).viewer).toEqual(detailViewer);
        expect(mergeOperationDetail({ id: 'op-1', viewer: listViewer } as unknown as HydratedOperation, { id: 'op-1' } as unknown as HydratedOperation).viewer).toEqual(listViewer);
    });

    it('the split basis is the detail\'s: a kept or failed read arrives, and its absence stays absent', () => {
        // Only getFullOperationDetails reads splitBasis; the list row never carries it. Dropped here, a settled op's kept
        // allowance never reached the debrief and every closed By role weight row read Unavailable.
        const stored = { state: 'stored', basis: { v: 1, mode: 'equal', percent: 10, per_hull: 10_000, weights: [], hulls: [{ user_id: 1, count: 1 }] } } as const;
        expect(mergeOperationDetail({ id: 'op-1' } as unknown as HydratedOperation, { id: 'op-1', splitBasis: stored } as unknown as HydratedOperation).splitBasis).toEqual(stored);
        expect(mergeOperationDetail({ id: 'op-1' } as unknown as HydratedOperation, { id: 'op-1', splitBasis: { state: 'unread' } } as unknown as HydratedOperation).splitBasis).toEqual({ state: 'unread' });
        expect(mergeOperationDetail({ id: 'op-1', splitBasis: stored } as unknown as HydratedOperation, { id: 'op-1' } as unknown as HydratedOperation).splitBasis).toBeUndefined();
    });

    it('the split model comes from the same read as its basis, whichever re-read lands first', () => {
        // A split change re-reads the LIST (OperationsContext) and the DETAIL (LedgerPayout) separately. The list row's new
        // model over the detail's old basis drew confident rows of a split nobody will pay.
        const evenBasis = { state: 'live', basis: { v: 1, mode: 'equal', percent: 0, per_hull: 0, weights: [], hulls: [] } } as const;
        const roleBasis = { state: 'live', basis: { v: 1, mode: 'role', percent: 0, per_hull: 0, weights: [{ user_id: 1, tenths: 15, role: 'Pilot' }], hulls: [] } } as const;
        // The list re-read first: the new model on the list row, the detail still the old read.
        const listFirst = mergeOperationDetail(
            { id: 'op-1', payoutMode: 'role' } as unknown as HydratedOperation,
            { id: 'op-1', payoutMode: 'equal', splitBasis: evenBasis } as unknown as HydratedOperation,
        );
        expect([listFirst.payoutMode, listFirst.splitBasis]).toEqual(['equal', evenBasis]);
        // The detail re-read first: the new model and its basis together, the list row still the old model.
        const detailFirst = mergeOperationDetail(
            { id: 'op-1', payoutMode: 'equal' } as unknown as HydratedOperation,
            { id: 'op-1', payoutMode: 'role', splitBasis: roleBasis } as unknown as HydratedOperation,
        );
        expect([detailFirst.payoutMode, detailFirst.splitBasis]).toEqual(['role', roleBasis]);
    });

    it('does not drop list-only fields that the detail bundle never carries', () => {
        // The merge is `{...listOp, <allowlist>}`, so anything outside the allowlist must
        // survive untouched. A future refactor to `{...listOp, ...fullDetails}` would stale
        // these, which is the mirror-image mistake.
        const listOp = { id: 'op-1', name: 'Test Op', status: 'Planning', uecSpent: 42 } as unknown as HydratedOperation;
        const fullDetails = { id: 'op-1' } as unknown as HydratedOperation;
        const merged = mergeOperationDetail(listOp, fullDetails) as unknown as Record<string, unknown>;
        expect(merged.name).toBe('Test Op');
        expect(merged.status).toBe('Planning');
        expect(merged.uecSpent).toBe(42);
    });
});
