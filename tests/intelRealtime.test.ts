import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// Intelligence's realtime on the SERVER side (lib/intelRealtime.ts shapeIntelBroadcast, applied by lib/db/common.ts
// broadcastToOrg to every emit, whatever its writer passed): an intel event leaves with its allowed fields alone (an opaque
// subject or bulletin id, a bulletin's kind), on the STAFF channel; the retired `warrant_update` leaves as `intel_update {}`.
// No recipient list, no handle, no author, no title ever rides, because the staff channel is joined by members who may not
// read Intelligence and anyone holding the published key and the org id can listen.

const sent = vi.hoisted(() => [] as Array<{ channel: string; event: string; payload: unknown }>);

vi.mock('../lib/supabaseServer', () => ({
    supabase: {
        channel: (name: string) => ({ httpSend: async (event: string, payload: unknown) => { sent.push({ channel: name, event, payload }); } }),
        removeChannel: () => undefined,
        from: () => { throw new Error('no table read here'); },
    },
    handleSupabaseError: () => undefined,
}));

import { broadcastToOrg, isStaffEvent } from '../lib/db/common';
import {
    shapeIntelBroadcast, intelUpdateDetail, bulletinUpdateDetail, raiseOwnBulletin, isOwnBulletin, noteOwnBulletin,
} from '../lib/intelRealtime';

const ORG = 'org-1';
const SUBJECT = '5ab1ec70-0000-4000-8000-000000000e01';
const BULLETIN = 'b0000000-0000-4000-8000-000000000e02';

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { sent.push(asSent(s)); });

beforeEach(() => { sent.length = 0; });

describe('shapeIntelBroadcast: the payload an intel event may carry', () => {
    // Security stage 3: a subject is listed only to a reader who can see something about it, and every staff stream hears
    // this, so it names no subject at all.
    it('intel_update: nothing, not even the subject id', () => {
        expect(shapeIntelBroadcast('intel_update', { subjectId: SUBJECT, handle: 'Kestrel', word: 'hostile', targetUserIds: [4, 5] }))
            .toEqual({ event: 'intel_update', payload: {} });
        expect(shapeIntelBroadcast('intel_update', { subjectId: 'Kestrel' })).toEqual({ event: 'intel_update', payload: {} });
    });

    it('bulletin_update: the bulletin id and one of three words; the author and the text never', () => {
        expect(shapeIntelBroadcast('bulletin_update', { type: 'new_bulletin', authorId: 9, bulletinId: BULLETIN, title: 'Pirates', body: 'x' }))
            .toEqual({ event: 'bulletin_update', payload: { bulletinId: BULLETIN, kind: 'raised' } });
        expect(bulletinUpdateDetail({ kind: 'renewed' })).toEqual({ kind: 'renewed' });
        expect(bulletinUpdateDetail({ kind: 'exploded', bulletinId: 42 })).toEqual({});
    });

    it('warrant_update is retired: it leaves as an id-less intel_update', () => {
        expect(shapeIntelBroadcast('warrant_update', { warrantId: 'w1', deleted: true })).toEqual({ event: 'intel_update', payload: {} });
    });

    it('every other event passes through untouched', () => {
        const payload = { operationId: 'o1' };
        expect(shapeIntelBroadcast('operation_update', payload)).toEqual({ event: 'operation_update', payload });
    });

    it('the client relay and the server use the same rebuild', () => {
        expect(intelUpdateDetail({ subjectId: SUBJECT.toUpperCase(), extra: 1 })).toEqual({ subjectId: SUBJECT });
        expect(intelUpdateDetail(null)).toEqual({});
    });
});

describe('broadcastToOrg routes the SHAPED event', () => {
    it('intel_update rides the staff channel naming no subject', async () => {
        await broadcastToOrg(ORG, 'intel_update', { subjectId: SUBJECT, handle: 'Kestrel', targetUserIds: [1] });
        expect(sent).toEqual([{ channel: `db-staff-${ORG}`, event: 'intel_update', payload: {} }]);
    });

    it('a retired warrant_update emit can never reach the base channel every Client joins', async () => {
        expect(isStaffEvent('warrant_update')).toBe(false);
        await broadcastToOrg(ORG, 'warrant_update', { warrantId: 'w1' });
        expect(sent).toEqual([{ channel: `db-staff-${ORG}`, event: 'intel_update', payload: {} }]);
    });

    it('bulletin_update rides the staff channel without its author', async () => {
        await broadcastToOrg(ORG, 'bulletin_update', { type: 'new_bulletin', authorId: 3, bulletinId: BULLETIN });
        expect(sent).toEqual([{ channel: `db-staff-${ORG}`, event: 'bulletin_update', payload: { bulletinId: BULLETIN, kind: 'raised' } }]);
    });
});

describe('the raising tab skips its own "new bulletin" toast (the event names no author)', () => {
    it('a raise in flight counts as its own; once answered, its id does', async () => {
        let release: (v: { id: string }) => void = () => undefined;
        const pending = raiseOwnBulletin(() => new Promise<{ id: string }>((r) => { release = r; }));
        // Its relay can land before its answer.
        expect(isOwnBulletin('b0000000-0000-4000-8000-0000000000ff')).toBe(true);
        release({ id: BULLETIN });
        await pending;
        expect(isOwnBulletin(BULLETIN)).toBe(true);
        expect(isOwnBulletin('b0000000-0000-4000-8000-0000000000ff')).toBe(false);
    });

    it('a failed raise stops counting as one in flight', async () => {
        await expect(raiseOwnBulletin(async () => { throw new Error('refused'); })).rejects.toThrow('refused');
        expect(isOwnBulletin('b0000000-0000-4000-8000-0000000000fe')).toBe(false);
        noteOwnBulletin('not-a-uuid');
        expect(isOwnBulletin('not-a-uuid')).toBe(false);
    });
});
