import { describe, it, expect } from 'vitest';
import { projectStatus, projectRoster } from '../lib/starcomms';

// The Star Comms /roster + /status payloads carry Discord user ids (PII). The
// server-side projections MUST surface ONLY display data — never an id — to the
// client. These pin that the projections are allowlist-rebuilds, not
// pass-throughs, so a new id-bearing field in the shard response can't leak.
describe('starcomms.projectRoster — PII / id stripping', () => {
    it('keeps display name + nets + transmit, and DROPS every id field (no resolver)', () => {
        const out = projectRoster({
            operators: [{
                displayName: 'Ghost-1', userId: '123456789012345678', discordId: '123456789012345678',
                nets: ['net_alpha', 'net_bravo'], transport: 'udp', transmitting: true, email: 'pii@x.com',
            }],
        });
        expect(out).toEqual([{ name: 'Ghost-1', nets: ['net_alpha', 'net_bravo'], slots: [], transmitting: true, service: false }]);
        const serialized = JSON.stringify(out);
        expect(serialized).not.toContain('123456789012345678'); // no Discord id
        expect(serialized).not.toContain('pii@x.com');
        expect(serialized).not.toContain('udp');
    });

    it('emits the RESOLVED MyRSI userId (never the Discord id) when a resolver is given', () => {
        const resolver = (discordId: string) => (discordId === '123456789012345678' ? 42 : undefined);
        const out = projectRoster({
            operators: [
                { displayName: 'Ghost-1', userId: '123456789012345678', nets: ['net_a'], transmitting: false },
                { displayName: 'NonMember', userId: '999999999999999999', nets: ['net_a'], transmitting: false },
            ],
        }, resolver);
        // Member resolves to MyRSI id 42; non-member has no userId.
        expect(out[0]).toEqual({ name: 'Ghost-1', nets: ['net_a'], slots: [], transmitting: false, service: false, userId: 42 });
        expect(out[1]).toEqual({ name: 'NonMember', nets: ['net_a'], slots: [], transmitting: false, service: false });
        // The Discord ids must NEVER appear in the output, even with a resolver.
        const serialized = JSON.stringify(out);
        expect(serialized).not.toContain('123456789012345678');
        expect(serialized).not.toContain('999999999999999999');
    });

    it('tolerates array | {operators} | {roster} shapes and missing fields', () => {
        expect(projectRoster([{ name: 'A' }])).toEqual([{ name: 'A', nets: [], slots: [], transmitting: false, service: false }]);
        expect(projectRoster({ roster: [{ callsign: 'B', ptt: true }] })).toEqual([{ name: 'B', nets: [], slots: [], transmitting: true, service: false }]);
        expect(projectRoster(null)).toEqual([]);
        expect(projectRoster({})).toEqual([]);
        // an operator with no name still never leaks an id and gets a safe default
        expect(projectRoster([{ userId: 'secret' }])).toEqual([{ name: 'Operator', nets: [], slots: [], transmitting: false, service: false }]);
    });

    it('nets by slot number and by uid are kept apart: the string "3" is a uid, never slot 3', () => {
        const [o] = projectRoster({ operators: [{ displayName: 'A', nets: [1, 'net_b', '3', 2.5, null, {}] }] });
        expect(o.slots).toEqual([1]);
        expect(o.nets).toEqual(['net_b', '3']);
    });

    it('a service connection is said to be one and never matched to a member', () => {
        const [bot] = projectRoster({ operators: [{ displayName: 'Relay', userId: '1', nets: [1], service: true }] }, () => 42);
        expect(bot.service).toBe(true);
        expect(bot.userId).toBeUndefined();
    });
});

describe('starcomms.projectStatus', () => {
    it('maps nets (uid/name/occupancy) + operation state, tolerating field variants', () => {
        const out = projectStatus({
            operation: { open: true },
            nets: [{ id: 1, netUid: 'net_alpha', name: 'Alpha', occupancy: 3 }, { uid: 'net_b', label: 'Bravo', count: 0 }],
        });
        expect(out.operationOpen).toBe(true);
        expect(out.nets).toEqual([
            { uid: 'net_alpha', slot: 1, name: 'Alpha', occupancy: 3 },
            { uid: 'net_b', slot: null, name: 'Bravo', occupancy: 0 },
        ]);
    });

    it('defaults safely on an empty/garbage body', () => {
        expect(projectStatus(null)).toEqual({ operationOpen: false, nets: [] });
        expect(projectStatus({ operationOpen: true })).toEqual({ operationOpen: true, nets: [] });
    });

    // A net whose count the shard did not state is `null` ("did not say"), never 0 — a 0 would draw
    // as "Frequency clear" with someone on the net.
    it('a missing or unreadable occupancy maps to null, never 0', () => {
        const out = projectStatus({
            nets: [
                { uid: 'silent', name: 'Silent' },
                { uid: 'nulled', name: 'Nulled', occupancy: null },
                { uid: 'garbage', name: 'Garbage', occupancy: 'lots' },
                { uid: 'negative', name: 'Negative', occupancy: -1 },
                { uid: 'zero', name: 'Zero', occupancy: 0 },
            ],
        });
        expect(out.nets.map(n => [n.uid, n.occupancy])).toEqual([
            ['silent', null], ['nulled', null], ['garbage', null], ['negative', null], ['zero', 0],
        ]);
    });
});
