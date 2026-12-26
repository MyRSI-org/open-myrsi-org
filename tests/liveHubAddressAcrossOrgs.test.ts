// @vitest-environment node
// One address with members in many orgs can no longer hold every live stream of the process. The address cap within each org
// stays, and one address across orgs stops at LIVE_ADDRESS_ACROSS_ORGS, refused `address` as the per-org cap is; another address
// is still admitted, and members of different orgs behind one address under the bound all are.
import { describe, it, expect, afterEach } from 'vitest';
import { LiveHub, LIVE_ADDRESS_ACROSS_ORGS } from '../lib/live/hub';
import { LIVE_CAPS } from '../lib/liveWire';
import { FakeSink, spec } from './helpers/liveSink';

const SHARED = '203.0.113.7';
const orgOf = (o: number): string => `${String(o % 9).repeat(8)}-0000-4000-8000-${String(o).padStart(12, '0')}`;
const hubs: LiveHub[] = [];
const fresh = (): LiveHub => { const hub = new LiveHub(); hubs.push(hub); return hub; };

afterEach(() => { for (const hub of hubs.splice(0)) hub.resetForTests(); });

/** Fill `orgs` orgs to the per-org address cap from one address; the answers in order. */
function fillFrom(hub: LiveHub, orgs: number, address = SHARED): Array<ReturnType<LiveHub['open']>> {
    const out: Array<ReturnType<LiveHub['open']>> = [];
    for (let o = 0; o < orgs; o++) {
        for (let i = 0; i < LIVE_CAPS.perAddress; i++) {
            const memberId = o * 100 + Math.floor(i / LIVE_CAPS.perMember) + 1;
            out.push(hub.open(spec({ orgId: orgOf(o), memberId, sessionIssuedAtMs: 1000 + i, address }), new FakeSink()));
        }
    }
    return out;
}

describe('One address across orgs', () => {
    it('stops at the bound across orgs, refused `address`, and another address is still admitted', () => {
        expect(LIVE_ADDRESS_ACROSS_ORGS).toBeGreaterThan(LIVE_CAPS.perAddress);
        const hub = fresh();
        const orgs = Math.ceil(LIVE_CAPS.perProcess / LIVE_CAPS.perAddress);
        const answers = fillFrom(hub, orgs);
        expect(answers.filter((a) => a.ok)).toHaveLength(LIVE_ADDRESS_ACROSS_ORGS);
        expect(answers.find((a) => !a.ok)).toEqual({ ok: false, status: 503, reason: 'address' });
        expect(hub.size).toBe(LIVE_ADDRESS_ACROSS_ORGS);
        const other = hub.open(spec({ orgId: orgOf(1), memberId: 777777, address: '198.51.100.99' }), new FakeSink());
        expect(other.ok).toBe(true);
    });

    it('a stream from the full address that closes makes room for one more', () => {
        const hub = fresh();
        const answers = fillFrom(hub, Math.ceil(LIVE_ADDRESS_ACROSS_ORGS / LIVE_CAPS.perAddress) + 1);
        const first = answers.find((a) => a.ok);
        if (!first || !first.ok) throw new Error('expected an admitted stream');
        expect(hub.open(spec({ orgId: orgOf(90), memberId: 888888, address: SHARED }), new FakeSink())).toMatchObject({ ok: false, reason: 'address' });
        (first.stream.sink as FakeSink).clientClose();
        expect(hub.open(spec({ orgId: orgOf(90), memberId: 888888, address: SHARED }), new FakeSink()).ok).toBe(true);
    });

    it('members of different orgs behind one address under the bound: all admitted, as today', () => {
        const hub = fresh();
        const orgs = Math.floor(LIVE_ADDRESS_ACROSS_ORGS / LIVE_CAPS.perAddress);
        const answers = fillFrom(hub, orgs);
        expect(answers.every((a) => a.ok)).toBe(true);
        expect(answers).toHaveLength(orgs * LIVE_CAPS.perAddress);
    });
});
