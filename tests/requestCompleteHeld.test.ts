// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A completion whose reputation hold is busy has already moved the request (its outcome landed). The db layer now throws that
// refusal as a move that stood (the `requestMoved` mark), and request:complete resolves the owed work and withdraws the asks
// as request:accept does, then rethrows the words.
// =============================================================================

const h = vi.hoisted(() => ({
    resolves: [] as Array<Record<string, unknown>>,
    completeThrows: null as unknown,
}));

vi.mock('../lib/db/notifications.js', () => ({
    resolveNotifications: async (args: Record<string, unknown>) => { h.resolves.push(args); return 1; },
}));
vi.mock('../lib/db.js', () => ({
    completeRequest: async () => {
        if (h.completeThrows) throw h.completeThrows;
        return undefined;
    },
}));

const { requestActions } = await import('../api/actions/requests');
const { completionHeldAfterMove, RequestMoveStood, REPUTATION_NOT_CHANGED_WORDS } = await import('../lib/db/requests');
const { REPUTATION_BUSY_WORDS } = await import('../lib/db/reputationMoves');
const { SecurityDenial } = await import('../lib/errors');

const ORG = '11111111-1111-4111-8111-111111111111';
const complete = () => requestActions['request:complete']({
    requestId: 'REQ-9', report: { outcome: 'Completed', clientReputationChange: 2 }, userId: 5, organizationId: ORG,
    user: { permissions: ['request:dispatch'] },
} as never);

beforeEach(() => {
    h.resolves = [];
    h.completeThrows = null;
});

describe('a completion held after its move', () => {
    it('the busy reputation hold is thrown as a move that stood, with the words the member reads', () => {
        const held = completionHeldAfterMove(new Error(REPUTATION_BUSY_WORDS));
        expect(held).toBeInstanceOf(RequestMoveStood);
        expect((held as { requestMoved?: unknown }).requestMoved).toBe(true);
        expect((held as Error).message.startsWith('The report is saved. ')).toBe(true);
        expect((held as Error).message).not.toContain('Try again.');
    });

    // Every failure after the move carries the mark. A plain error is said as "saved, reputation not changed", the original
    // kept as the cause and never shown; a denial keeps its class, words and audit, with the mark set on it.
    it('anything else after the move is a move that stood: a plain error in words, a denial as itself with the mark', () => {
        const other = new Error('Failed to adjust reputation');
        const held = completionHeldAfterMove(other);
        expect(held).toBeInstanceOf(RequestMoveStood);
        expect([held.message, (held as { requestMoved?: unknown }).requestMoved, held.cause]).toEqual([REPUTATION_NOT_CHANGED_WORDS, true, other]);
        const denial = new SecurityDenial('That client is not in this organisation.', { auditEvent: 'authz.cross_org.denied', fields: {} });
        const marked = completionHeldAfterMove(denial);
        expect(marked).toBe(denial);
        expect([marked.message, (marked as { requestMoved?: unknown }).requestMoved, (marked as InstanceType<typeof SecurityDenial>).auditEvent])
            .toEqual(['That client is not in this organisation.', true, 'authz.cross_org.denied']);
    });

    it.each([
        ['a failed reputation write', () => completionHeldAfterMove(new Error('Failed to adjust reputation')), REPUTATION_NOT_CHANGED_WORDS],
        ['a denial', () => completionHeldAfterMove(new SecurityDenial('That client is not in this organisation.', { auditEvent: 'authz.cross_org.denied', fields: {} })), 'That client is not in this organisation.'],
    ])('request:complete after %s resolves the owed work and withdraws the asks, then rethrows the words', async (_n, thrown, words) => {
        const err = thrown();
        h.completeThrows = err;
        await expect(complete()).rejects.toBe(err);
        expect(err.message).toBe(words);
        expect(h.resolves).toHaveLength(2);
        expect(h.resolves[1]).toMatchObject({ sourceId: 'REQ-9', types: ['crew_ask'], resolvedBy: { by: 'system', reason: 'request_closed' } });
    });

    it('request:complete resolves the owed work and withdraws the open asks, then rethrows the words', async () => {
        h.completeThrows = completionHeldAfterMove(new Error(REPUTATION_BUSY_WORDS));
        await expect(complete()).rejects.toThrow(/^The report is saved\. /);
        expect(h.resolves).toEqual([
            expect.objectContaining({ organizationId: ORG, source: 'request', sourceId: 'REQ-9', scope: 'group', excludeTypes: ['crew_ask'], resolvedBy: { by: 'user', userId: 5 } }),
            expect.objectContaining({ organizationId: ORG, source: 'request', sourceId: 'REQ-9', scope: 'group', types: ['crew_ask'], resolvedBy: { by: 'system', reason: 'request_closed' } }),
        ]);
    });

    it('a refusal or a failure before the move resolves nothing', async () => {
        h.completeThrows = new SecurityDenial('Only a responder on this request can complete it.', { auditEvent: 'authz.ownership.denied', fields: {} });
        await expect(complete()).rejects.toThrow('Only a responder on this request can complete it.');
        h.completeThrows = new Error('That is not a completion outcome.');
        await expect(complete()).rejects.toThrow('That is not a completion outcome.');
        expect(h.resolves).toEqual([]);
    });

    it('a landed completion resolves as before', async () => {
        await complete();
        expect(h.resolves).toHaveLength(2);
    });
});
