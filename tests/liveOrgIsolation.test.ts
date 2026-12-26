// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import { FakeSink, ORG_A, ORG_B, spec } from './helpers/liveSink';
import { LiveHub, liveHub, parseOrgTopic } from '../lib/live/hub';

// =============================================================================
// Org isolation on the live relay: org A's signal is never written to org B's stream; a topic 042's policy would not
// admit (a malformed org id) reaches nobody; and the transport, publishOrgSignal (lib/db/realtimePublish.ts), hands
// every admitted signal to the process's hub AS WELL AS the old Supabase post, the refused ones to neither.
//
// Mutation-proved: the hub's org index replaced by every stream (org B receives org A's signal); parseOrgTopic's pattern
// check removed (the malformed topics reach streams); the hand-off in publishOrgSignal removed (the transport case goes red).
// =============================================================================

const hub = new LiveHub();
afterEach(() => { hub.resetForTests(); liveHub.resetForTests(); });

describe('org A\'s signal never reaches org B', () => {
    it('base and staff signals stay in their org, the same member id in both orgs included', () => {
        const a = new FakeSink();
        const b = new FakeSink();
        const bStaff = new FakeSink();
        hub.open(spec({ orgId: ORG_A, memberId: 1, staff: true }), a);
        hub.open(spec({ orgId: ORG_B, memberId: 1, staff: true }), b);
        hub.open(spec({ orgId: ORG_B, memberId: 2, staff: true, address: '198.51.100.2' }), bStaff);

        hub.publish(`db-changes-${ORG_A}`, 'request_update', { id: 'a-1' });
        hub.publish(`db-staff-${ORG_A}`, 'intel_update', {});
        hub.publish(`db-changes-${ORG_A}`, 'notification_update', { targetUserIds: [1, 2] });

        expect(a.events()).toEqual(['request_update', 'intel_update', 'notification_update']);
        expect(b.signals()).toEqual([]);
        expect(bStaff.signals()).toEqual([]);
    });

    it('a malformed topic reaches nobody', () => {
        const a = new FakeSink();
        hub.open(spec({ orgId: ORG_A, staff: true }), a);
        for (const topic of [
            `db-changes-${ORG_A.toUpperCase()}`,
            `db-changes-${ORG_A}x`,
            `xdb-changes-${ORG_A}`,
            `db-other-${ORG_A}`,
            'db-changes-org-a',
            'db-changes-',
            `db-changes-${ORG_A}\n`,
        ]) {
            hub.publish(topic, 'request_update', { id: 1 });
            expect(parseOrgTopic(topic)).toBeNull();
        }
        expect(a.signals()).toEqual([]);
        expect(parseOrgTopic(`db-staff-${ORG_A}`)).toEqual({ orgId: ORG_A, channel: 'staff' });
        expect(parseOrgTopic(`db-changes-${ORG_A}`)).toEqual({ orgId: ORG_A, channel: 'base' });
    });

    it('a fan-out that meets a broken socket carries on to the rest and never throws', () => {
        const broken = new FakeSink();
        broken.write = () => { throw new Error('EPIPE'); };
        const fine = new FakeSink();
        hub.open(spec({ memberId: 1 }), fine);
        // The broken sink fails on its first write (`ready`), and is forgotten there.
        hub.open(spec({ memberId: 2 }), broken);
        expect(() => hub.publish(`db-changes-${ORG_A}`, 'request_update', { id: 1 })).not.toThrow();
        expect(fine.events()).toEqual(['request_update']);
        expect(hub.size).toBe(1);
    });
});

describe('publishOrgSignal hands each admitted signal to the hub, and to nothing else', () => {
    it("a well-formed topic reaches the process hub's streams and nothing is posted; a malformed one reaches neither", async () => {
        const { publishOrgSignal } = await vi.importActual<typeof import('../lib/db/realtimePublish')>('../lib/db/realtimePublish');
        const posted: string[] = [];
        const priorUrl = process.env.SUPABASE_URL;
        process.env.SUPABASE_URL = 'https://example.invalid';
        vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
            posted.push(JSON.parse(String(init?.body)).messages[0].topic);
            void url;
            return new Response(null, { status: 202 });
        });
        try {
            const a = new FakeSink();
            const b = new FakeSink();
            liveHub.open(spec({ orgId: ORG_A }), a);
            liveHub.open(spec({ orgId: ORG_B, memberId: 2 }), b);
            await publishOrgSignal(`db-changes-${ORG_A}`, 'duty_update', { id: 'r-9' });
            await publishOrgSignal('db-changes-org-a', 'duty_update', { id: 'r-10' });
            expect(a.signals()).toEqual([{ event: 'duty_update', payload: { id: 'r-9' } }]);
            expect(b.signals()).toEqual([]);
            expect(posted).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
            if (priorUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = priorUrl;
        }
    });
});
