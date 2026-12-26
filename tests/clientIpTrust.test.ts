import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import type { Request } from 'express';
import { getClientIp, getClientIpSource, isTrustedEdgeRequest } from '../lib/clientIp';

/**
 * CF-Connecting-IP and X-Forwarded-For are whatever the sender typed, unless the owner says
 * which proxy writes them. TRUST_CF_PROXY=1 is the only thing that makes the first one count,
 * and the second is never read by hand: Express reads it, past the proxies the owner counted.
 */

function mkReq(opts: { headers?: Record<string, string>; remoteAddress?: string; ip?: string }): Request {
    return {
        headers: opts.headers ?? {},
        socket: { remoteAddress: opts.remoteAddress } as Request['socket'],
        ip: opts.ip,
    } as unknown as Request;
}

beforeEach(() => { vi.stubEnv('TRUST_CF_PROXY', ''); vi.stubEnv('TRUST_PROXY_HOPS', ''); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('a header is an address only when the owner says a proxy writes it', () => {
    const FORGED = { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' };

    it('nothing set: the connection\'s own address, whatever the headers claim', () => {
        const req = mkReq({ headers: FORGED, ip: '192.0.2.9' });
        expect(isTrustedEdgeRequest(req)).toBe(false);
        expect(getClientIp(req)).toBe('192.0.2.9');
        expect(getClientIpSource(req)).toBe('socket');
        expect(getClientIp(mkReq({ headers: FORGED }))).toBe('unknown');
    });

    it('TRUST_CF_PROXY=1, and that value alone, makes CF-Connecting-IP count', () => {
        vi.stubEnv('TRUST_CF_PROXY', '1');
        const req = mkReq({ headers: FORGED, ip: '192.0.2.9' });
        expect(getClientIp(req)).toBe('1.2.3.4');
        expect(getClientIpSource(req)).toBe('cf-connecting-ip');
        expect(getClientIp(mkReq({ headers: { 'x-forwarded-for': '5.6.7.8' }, ip: '192.0.2.9' }))).toBe('192.0.2.9');
        for (const other of ['0', 'false', 'yes']) {
            vi.stubEnv('TRUST_CF_PROXY', other);
            expect(getClientIp(req), other).toBe('192.0.2.9');
        }
    });
});

// ---------------------------------------------------------------------------
// The resolved value must actually BE an IP
// ---------------------------------------------------------------------------
// The trust question above is only half of it. Whatever comes back from here is
// not merely logged — it is the BUCKET KEY for the per-IP rate limiter and the
// abuse blackhole, and the `ip` column on security_events. Accepting an arbitrary
// header string there is its own defect, independent of whether the header is
// trusted, because:
//
//   * the limiter holds at most maxBuckets keys and evicts to stay under that, so
//     a caller spraying distinct junk values churns the map and pushes real
//     attackers' buckets out — defeating the limiter for everyone;
//   * the blackhole then blocks a key that can never recur again; and
//   * the audit trail records a value identifying nobody.
describe('the resolved value is validated as an IP', () => {
    beforeEach(() => { vi.stubEnv('TRUST_CF_PROXY', '1'); });

    it('rejects a non-IP header and falls through to the next source', () => {
        const req = mkReq({
            headers: { 'cf-connecting-ip': 'not-an-ip' },
            ip: '192.0.2.9',
        });
        expect(getClientIp(req)).toBe('192.0.2.9');
        expect(getClientIpSource(req)).toBe('socket');
    });

    it('rejects an absurdly long value without walking it', () => {
        const req = mkReq({ headers: { 'cf-connecting-ip': '1'.repeat(100_000) }, ip: '192.0.2.9' });
        expect(getClientIp(req)).toBe('192.0.2.9');
    });

    it('returns "unknown" rather than junk when NOTHING is a valid IP', () => {
        // 'unknown' is the documented missing-signal value the limiter fails open
        // on; a junk string would instead become a real, unique bucket.
        const req = mkReq({ headers: { 'cf-connecting-ip': 'nope', 'x-forwarded-for': 'also-nope' } });
        expect(getClientIp(req)).toBe('unknown');
    });

    it('accepts IPv6, and the IPv4-mapped form Node hands back on a dual-stack socket', () => {
        // ::ffff:203.0.113.7 is a valid address written the long way. isIP does not
        // accept the prefixed spelling, so rejecting it would discard the peer
        // address on every dual-stack listener — every request would key on
        // 'unknown' and the limiter would fail open platform-wide.
        expect(getClientIp(mkReq({ headers: { 'cf-connecting-ip': '2001:db8::1' } }))).toBe('2001:db8::1');
        vi.stubEnv('TRUST_CF_PROXY', '');
        expect(getClientIp(mkReq({ ip: '::ffff:203.0.113.7' }))).toBe('::ffff:203.0.113.7');
    });

    it('the source always describes the value that was actually returned', () => {
        // getClientIp and getClientIpSource used to be two copies of the same
        // precedence ladder, so a validation step added to one would have left the
        // audit record naming a header the value did not come from.
        const req = mkReq({
            headers: { 'cf-connecting-ip': 'junk', 'x-forwarded-for': '203.0.113.7' },
            ip: '198.51.100.5',
        });
        expect(getClientIpSource(req)).toBe('socket');
        vi.stubEnv('TRUST_PROXY_HOPS', '1');
        expect(getClientIpSource(req)).toBe('x-forwarded-for');
        expect(getClientIp(req)).toBe('198.51.100.5');
    });

    it('trims surrounding whitespace before validating', () => {
        expect(getClientIp(mkReq({ headers: { 'cf-connecting-ip': '  203.0.113.7  ' } }))).toBe('203.0.113.7');
    });
});
