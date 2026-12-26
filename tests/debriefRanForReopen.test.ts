import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The debrief's "ran for" leaves out the time a reopened operation stood closed (as 025's payouts do)
// =============================================================================
// operations.closed_spans (025) holds each span between a close and its reopen. The seat time and the By-time split
// already take them out (tests/opReopenTimes); the debrief's run time and each never-seated row's minutes take them out
// too: in debriefFacts itself, on the detail read's debrief block (getOperationDebrief) and in the close's own facts (the
// pre-write and the AI draft, debriefParagraphFor). No database change. The world: tests/fixtures/opGuestWorld.ts.

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, liveAlliance, HOST, OP, VIEWER } = await import('./fixtures/opGuestWorld');
const { getFullOperationDetails } = await import('../lib/db/ops');
const { debriefParagraphFor } = await import('../lib/db/opDebrief');
const { debriefFacts, whatHappenedWithoutSeats } = await import('../lib/operations/debriefFacts');
const { closedSpansOf } = await import('../lib/operations/seatTime');
import type { HydratedOperation, User } from '../types';

const H = 60 * 60 * 1000;
const T0 = Date.parse('2026-10-20T18:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
// Live 18:00; closed 20:00, reopened 21:00; closed 22:00, reopened 00:00; closed for good 01:00. Open 4 h of 7.
const SPANS = [{ from: iso(T0 + 2 * H), to: iso(T0 + 3 * H) }, { from: iso(T0 + 4 * H), to: iso(T0 + 6 * H) }];

const closeAfterReopens = (closedSpans: unknown[]) => {
    Object.assign(world.rows.operations[0], {
        status: 'Concluded', active_start_time: iso(T0), active_end_time: iso(T0 + 7 * H), closed_spans: closedSpans,
    });
};

beforeEach(() => {
    resetOpGuestWorld();
    liveAlliance();
});

describe('debriefFacts', () => {
    const facts = (closed: ReturnType<typeof closedSpansOf>) => debriefFacts({
        goLiveAt: iso(T0), closedAt: iso(T0 + 7 * H), closed, rosterUserIds: [1, 2], seatTime: new Map(), phases: { done: 1, total: 2 },
    });

    it('counts go-live to close less every closed span, two reopen cycles included', () => {
        const f = facts(closedSpansOf(SPANS));
        expect(f.ranMinutes).toBe(240);
        expect(f.paragraph.startsWith('The operation ran for 4h.')).toBe(true);
        expect(whatHappenedWithoutSeats(f)).toBe('The operation ran for 4h. 1 of 2 phases were completed.');
    });

    it('an operation that never reopened runs go-live to close', () => {
        expect(facts([]).ranMinutes).toBe(420);
    });

    it('a span partly outside the run takes out only the part inside it', () => {
        expect(facts(closedSpansOf([{ from: iso(T0 + 6 * H), to: iso(T0 + 9 * H) }])).ranMinutes).toBe(360);
    });
});

describe("the detail read's debrief", () => {
    it("says the run time less the closed spans, and each never-seated row's minutes too", async () => {
        closeAfterReopens(SPANS);
        const op = await getFullOperationDetails(OP, HOST, VIEWER.hostStaff as unknown as User) as HydratedOperation;
        expect(op.debrief?.facts?.ranMinutes).toBe(240);
        expect(op.debrief?.facts?.paragraph.startsWith('The operation ran for 4h.')).toBe(true);
        expect(op.debrief?.neverSeated.length).toBeGreaterThan(0);
        for (const row of op.debrief?.neverSeated ?? []) expect(row.rosterMinutes).toBe(240);
    });

    it('with no closed span it is the whole run', async () => {
        closeAfterReopens([]);
        const op = await getFullOperationDetails(OP, HOST, VIEWER.hostStaff as unknown as User) as HydratedOperation;
        expect(op.debrief?.facts?.ranMinutes).toBe(420);
    });
});

describe("the close's own facts (the pre-write, the AI draft)", () => {
    it('write the run time less the closed spans', async () => {
        closeAfterReopens(SPANS);
        const paragraph = await debriefParagraphFor(HOST, OP);
        expect(paragraph?.startsWith('The operation ran for 4h.')).toBe(true);
        closeAfterReopens([]);
        expect((await debriefParagraphFor(HOST, OP))?.startsWith('The operation ran for 7h.')).toBe(true);
    });
});
