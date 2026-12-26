// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The diagram notice
// =============================================================================
// fleet_diagram_unachievable goes through notify() alone: fyi, ops_duty, bell only, to the named members, with a deep
// link to the diagram and generic words (no operation, diagram, ship or member named). An empty audience writes
// nothing, and a notice that fails never fails the clock that sent it.
// =============================================================================

const h = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, fail: false }));

vi.mock('../lib/db/notifications.js', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.calls.push(input);
        if (h.fail) throw new Error('the spine is down');
        return { recipientIds: [], notificationIds: [] };
    },
    resolveNotifications: async () => 0,
}));

const N = await import('../lib/db/fleetNotices');
const ORG = '11111111-1111-4111-8111-111111111111';
const DIAGRAM = 'd0000000-0000-4000-8000-000000000001';

beforeEach(() => { h.calls = []; h.fail = false; });

describe('fleet_diagram_unachievable', () => {
    it('one notify: fyi, ops_duty, bell only, to the named members (once each), the diagram as its source and link', async () => {
        await N.notifyDiagramUnachievable(ORG, { diagramId: DIAGRAM, userIds: [9, 10, 9] });
        expect(h.calls).toHaveLength(1);
        expect(h.calls[0]).toMatchObject({
            organizationId: ORG, to: { users: [9, 10] }, kind: 'fyi', category: 'ops_duty', push: false,
            source: N.FLEET_DIAGRAM_SOURCE, sourceId: DIAGRAM, type: N.DIAGRAM_UNACHIEVABLE_TYPE,
            link: `?view=fleet&page=diagrams&diagram=${DIAGRAM}`,
        });
    });

    it('generic words: no operation, diagram, ship or member named; no em dash', async () => {
        await N.notifyDiagramUnachievable(ORG, { diagramId: DIAGRAM, userIds: [9] });
        const { title, body } = h.calls[0] as { title: string; body: string };
        expect(title).toBe("A diagram for an upcoming operation can't be flown as drawn");
        expect(body).toBe('Open it to see which ships stop it.');
        expect(`${title} ${body}`).not.toMatch(/—/);
    });

    it('nobody to tell writes nothing; a failing spine never fails the caller', async () => {
        await N.notifyDiagramUnachievable(ORG, { diagramId: DIAGRAM, userIds: [] });
        expect(h.calls).toHaveLength(0);
        h.fail = true;
        await expect(N.notifyDiagramUnachievable(ORG, { diagramId: DIAGRAM, userIds: [9] })).resolves.toBeUndefined();
    });
});
