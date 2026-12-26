// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { FakeSink, ORG_A, spec } from './helpers/liveSink';
import { LiveHub } from '../lib/live/hub';

// =============================================================================
// `notification_update` reaches only its addressees, each told only of itself, so nobody learns who else was told; the
// browser's filter (notificationTargetsUser) holds on what arrives. Every other base event reaches every stream of the
// org, unchanged.
//
// Mutation-proved: the addressee filter removed (member 2 receives it); the per-member payload replaced by the emitter's
// (member 1 sees member 3 named).
// =============================================================================

const hub = new LiveHub();
afterEach(() => hub.resetForTests());

function three() {
    const sinks = [new FakeSink(), new FakeSink(), new FakeSink()];
    sinks.forEach((s, i) => hub.open(spec({ memberId: i + 1, staff: i === 0 }), s));
    return sinks;
}

describe('notification_update goes only to its addressees', () => {
    it('members 1 and 3 named: each receives it naming only themselves; member 2 receives nothing', () => {
        const [one, two, threeSink] = three();
        hub.publish(`db-changes-${ORG_A}`, 'notification_update', { targetUserIds: [1, 3] });
        expect(one.signals()).toEqual([{ event: 'notification_update', payload: { targetUserIds: [1] } }]);
        expect(threeSink.signals()).toEqual([{ event: 'notification_update', payload: { targetUserIds: [3] } }]);
        expect(two.signals()).toEqual([]);
    });

    it('a member with several tabs gets it on each; a member of another org named by id gets nothing here', () => {
        const a = new FakeSink();
        const b = new FakeSink();
        const elsewhere = new FakeSink();
        hub.open(spec({ memberId: 7 }), a);
        hub.open(spec({ memberId: 7, sessionIssuedAtMs: 2_000 }), b);
        hub.open(spec({ memberId: 7, orgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }), elsewhere);
        hub.publish(`db-changes-${ORG_A}`, 'notification_update', { targetUserIds: [7] });
        expect(a.events()).toEqual(['notification_update']);
        expect(b.events()).toEqual(['notification_update']);
        expect(elsewhere.events()).toEqual([]);
    });

    it('no addressee (an empty list, a missing one, ids that are not numbers): nobody receives it', () => {
        const sinks = three();
        hub.publish(`db-changes-${ORG_A}`, 'notification_update', { targetUserIds: [] });
        hub.publish(`db-changes-${ORG_A}`, 'notification_update', {});
        hub.publish(`db-changes-${ORG_A}`, 'notification_update', { targetUserIds: ['1', null] });
        for (const s of sinks) expect(s.signals()).toEqual([]);
    });

    it('another base event reaches every stream of the org with the payload unchanged', () => {
        const sinks = three();
        hub.publish(`db-changes-${ORG_A}`, 'announcement_update', { id: 'a-1' });
        for (const s of sinks) expect(s.signals()).toEqual([{ event: 'announcement_update', payload: { id: 'a-1' } }]);
    });
});
