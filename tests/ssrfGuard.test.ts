import { describe, it, expect } from 'vitest';
import { isBlockedIp, assertPublicShardUrl, vetAndShapeAddresses } from '../lib/ssrfGuard';

// The Star Comms shard base URL is an org-supplied URL our server FETCHES with a
// privileged bearer key, so it is an SSRF target. These guard the pure pieces
// (IP classification + string validation); the DNS-pinning + redirect refusal in
// safeShardFetch is exercised in Phase 1's client tests.
describe('ssrfGuard.isBlockedIp', () => {
    it('blocks IPv4 loopback / private / link-local / CGNAT / metadata', () => {
        for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '172.31.255.255',
                           '169.254.169.254', '100.64.0.1', '0.0.0.0', '255.255.255.255', '224.0.0.1']) {
            expect(isBlockedIp(ip), ip).toBe(true);
        }
    });

    it('allows ordinary public IPv4', () => {
        for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.215.14', '52.10.20.30']) {
            expect(isBlockedIp(ip), ip).toBe(false);
        }
    });

    it('blocks IPv6 loopback / ULA / link-local / site-local / multicast', () => {
        for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1']) {
            expect(isBlockedIp(ip), ip).toBe(true);
        }
    });

    it('blocks IPv4-mapped private addresses in BOTH dotted and hex/compressed forms', () => {
        for (const ip of ['::ffff:127.0.0.1', '::ffff:10.0.0.1',       // dotted
                          '::ffff:7f00:0001', '::ffff:0a00:0001',       // hex
                          '::ffff:a00:1']) {                            // compressed hex
            expect(isBlockedIp(ip), ip).toBe(true);
        }
    });

    it('blocks NAT64 / 6to4 transition embeddings of private space', () => {
        expect(isBlockedIp('64:ff9b::0a00:0001'), 'NAT64 10.0.0.1').toBe(true);
        expect(isBlockedIp('2002:0a00:0001::1'), '6to4 10.0.0.1').toBe(true);
        expect(isBlockedIp('2002:7f00:0001::1'), '6to4 127.0.0.1').toBe(true);
    });

    it('allows public IPv6 (incl. public IPv4-mapped/6to4) and fails closed on garbage', () => {
        expect(isBlockedIp('2606:4700:4700::1111')).toBe(false); // public v6
        expect(isBlockedIp('::ffff:1.1.1.1')).toBe(false);       // mapped public v4
        expect(isBlockedIp('2002:0808:0808::1')).toBe(false);    // 6to4 8.8.8.8 (public)
        expect(isBlockedIp('not-an-ip')).toBe(true);
        expect(isBlockedIp('')).toBe(true);
        // @ts-expect-error fail-closed on non-string
        expect(isBlockedIp(undefined)).toBe(true);
    });
});

describe('ssrfGuard.assertPublicShardUrl', () => {
    it('accepts a public https FQDN and normalizes it', () => {
        expect(assertPublicShardUrl('https://shard.example.org')).toBe('https://shard.example.org/');
        expect(assertPublicShardUrl('https://comms.my-org.net/api/v1')).toBe('https://comms.my-org.net/api/v1');
    });

    it('rejects non-https schemes', () => {
        expect(() => assertPublicShardUrl('http://shard.example.org')).toThrow();
        expect(() => assertPublicShardUrl('ftp://shard.example.org')).toThrow();
        expect(() => assertPublicShardUrl('file:///etc/passwd')).toThrow();
    });

    it('rejects IP literals (public or private) — require a hostname', () => {
        expect(() => assertPublicShardUrl('https://127.0.0.1')).toThrow();
        expect(() => assertPublicShardUrl('https://169.254.169.254')).toThrow();
        expect(() => assertPublicShardUrl('https://8.8.8.8')).toThrow();
        expect(() => assertPublicShardUrl('https://[::1]')).toThrow();
    });

    it('rejects localhost / internal / bare hosts', () => {
        expect(() => assertPublicShardUrl('https://localhost')).toThrow();
        expect(() => assertPublicShardUrl('https://localhost.')).toThrow();   // trailing-dot FQDN
        expect(() => assertPublicShardUrl('https://shard.local')).toThrow();
        expect(() => assertPublicShardUrl('https://shard.local.')).toThrow(); // trailing-dot FQDN
        expect(() => assertPublicShardUrl('https://shard.internal')).toThrow();
        expect(() => assertPublicShardUrl('https://intranet')).toThrow();
    });

    it('rejects embedded credentials and non-strings', () => {
        expect(() => assertPublicShardUrl('https://user:pass@shard.example.org')).toThrow();
        expect(() => assertPublicShardUrl(12345)).toThrow(); // non-string (param is unknown)
        expect(() => assertPublicShardUrl('')).toThrow();
        expect(() => assertPublicShardUrl('not a url')).toThrow();
    });

    it('rejects non-default ports — no aiming the key at arbitrary public ports', () => {
        expect(() => assertPublicShardUrl('https://shard.example.org:22')).toThrow();
        expect(() => assertPublicShardUrl('https://shard.example.org:25')).toThrow();
        expect(() => assertPublicShardUrl('https://shard.example.org:8443')).toThrow();
        expect(assertPublicShardUrl('https://shard.example.org:443')).toBe('https://shard.example.org/');
    });

    it('allowAnyHttpsPort permits a non-443 https port (partner intel feeds) but STILL blocks internal targets', () => {
        // Feeds may run on an alternate https port; DNS pinning (fetch time) — not the
        // port — is the load-bearing internal-SSRF guard, so the port relaxes here.
        expect(assertPublicShardUrl('https://feed.example.org:8443/api/intel/feed', { allowAnyHttpsPort: true }))
            .toBe('https://feed.example.org:8443/api/intel/feed');
        // The relaxation is ONLY the port — every other guard still applies.
        expect(() => assertPublicShardUrl('http://feed.example.org:8443', { allowAnyHttpsPort: true })).toThrow();   // http still rejected
        expect(() => assertPublicShardUrl('https://127.0.0.1:8443', { allowAnyHttpsPort: true })).toThrow();        // IP literal still rejected
        expect(() => assertPublicShardUrl('https://svc.internal:8443', { allowAnyHttpsPort: true })).toThrow();     // internal host still rejected
    });
});

describe('ssrfGuard.vetAndShapeAddresses (anti-DNS-rebinding pin core)', () => {
    it('returns the ARRAY callback shape when all is requested', () => {
        // Must be [null, [{address,family}]] — the single form throws ERR_INVALID_IP_ADDRESS
        // when Node calls a custom lookup with { all: true } (which it does).
        expect(vetAndShapeAddresses([{ address: '93.184.215.14', family: 4 }], true))
            .toEqual([null, [{ address: '93.184.215.14', family: 4 }]]);
    });

    it('returns the single callback shape when all is not requested', () => {
        expect(vetAndShapeAddresses([{ address: '93.184.215.14', family: 4 }], false))
            .toEqual([null, '93.184.215.14', 4]);
    });

    it('throws when the host resolves to a private address (rebinding)', () => {
        expect(() => vetAndShapeAddresses([{ address: '169.254.169.254', family: 4 }], true)).toThrow(/private/i);
    });

    it('rejects the WHOLE host if ANY resolved address is private (mixed answer)', () => {
        expect(() => vetAndShapeAddresses(
            [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.5', family: 4 }], true,
        )).toThrow(/private/i);
    });

    it('throws on a no-result resolution', () => {
        expect(() => vetAndShapeAddresses([], true)).toThrow(/did not resolve/i);
    });
});
