// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// parseRoomRef (lib/commsNets.ts) is THE room parser. Two copies of the same grammar predate it: lib/radio.ts
// parseRoomName (not exported; tests/commsNetsPure.test.ts drives it through the real getRadioStatus) and
// lib/db/eam.ts parseEamRoom. Until then this holds the new parser to the EAM's, string for string, so the swap
// changes no answer.
// =============================================================================

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: () => { throw new Error('no reads here'); } },
    handleSupabaseError: () => undefined,
}));

const { parseEamRoom } = await import('../lib/db/eam');
const { parseRoomRef, roomForChannel, roomForOperation, roomForRequest, roomForUnit } = await import('../lib/commsNets');

const UUID = '0f0f0f0f-0000-4000-8000-000000000001';
const CORPUS: string[] = [
    roomForChannel('tac-1'), roomForChannel('Ops Center'), roomForChannel('x'.repeat(200)), `radio-${'x'.repeat(201)}`,
    roomForUnit(1), roomForUnit(2_147_483_647), 'radio-unit-2147483648', 'radio-unit-05', 'radio-unit-0', 'radio-unit-', 'radio-unit-x',
    'radio-unit-1e3', 'radio-unit- 5', roomForRequest('SR-K3F9QZ'), 'radio-req-', `radio-req-${'r'.repeat(201)}`, 'radio-req-a"b',
    roomForOperation(UUID), `op-radio-${UUID.toUpperCase()}`, 'op-radio-', 'op-radio-nope', `op-radio-${UUID}x`,
    'radio-', 'radio', 'radio-a\\b', 'radio-a\u0000b', 'radio-a\u001fb', 'radio-a\u007fb', 'radio-a\u0085b', 'radio-op-radio-x',
    'livekit-tac-1', '', ' radio-tac-1', 'RADIO-tac-1',
];

describe('parseRoomRef answers exactly what lib/db/eam.ts parseEamRoom answers', () => {
    it('on the corpus: every room kind, every edge of every rule (vacuity: both parsers accept some and refuse some)', () => {
        let accepted = 0;
        for (const room of CORPUS) {
            expect(parseRoomRef(room), JSON.stringify(room)).toEqual(parseEamRoom(room));
            if (parseRoomRef(room) !== null) accepted++;
        }
        expect(accepted).toBeGreaterThan(5);
        expect(accepted).toBeLessThan(CORPUS.length - 5);
    });

    it('on 3,000 generated names built from the grammar\'s own pieces', () => {
        let seed = 1604;
        const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
        const HEADS = ['radio-', 'op-radio-', 'radio-unit-', 'radio-req-', 'Radio-', 'op-', ''];
        const BODY = ['0', '1', '9', 'a', 'Z', '-', ' ', '"', '\\', '\u0001', '\u007f', '\u0085', 'é', '\u{1F680}', 'f', 'e'];
        for (let i = 0; i < 3_000; i++) {
            const body = i % 3 === 0 ? (i % 2 ? UUID : UUID.toUpperCase()) : Array.from({ length: rnd(12) }, () => BODY[rnd(BODY.length)]).join('');
            const room = HEADS[rnd(HEADS.length)] + body;
            expect(parseRoomRef(room), JSON.stringify(room)).toEqual(parseEamRoom(room));
        }
    });
});
