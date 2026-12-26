// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { isAllowedPushEndpoint, isPushServiceHost } from '../lib/pushEndpoint';

// =============================================================================
// A push endpoint's host past 253 characters is refused. Past 255 the legacy url.parse web-push 3 dialled with emptied the host
// (and Node dialled localhost) while WHATWG URL still read a name under a push service. web-push 4 dials new
// URL(endpoint).hostname, the whole long name; the cap stays: no DNS name is spelt longer.
// =============================================================================

const label = (c: string) => c.repeat(60);
const longHost = `${label('a')}.${label('b')}.${label('c')}.${label('d')}.web.push.apple.com`;

describe('A push host longer than a DNS name', () => {
    it('four 60-letter labels under web.push.apple.com: refused, though the host web-push dials is under a push service', () => {
        expect(longHost.length).toBeGreaterThan(255);
        const endpoint = `https://${longHost}/push/abc`;
        expect(new URL(endpoint).hostname).toBe(longHost);
        expect(isPushServiceHost(new URL(endpoint).hostname)).toBe(true);
        expect(isAllowedPushEndpoint(endpoint)).toBe(false);
    });

    it('a host of exactly 253 characters under a push service is still a name; one of 254 is not', () => {
        const fill = (n: number): string => {
            const parent = '.web.push.apple.com';
            let prefix = '';
            let left = n - parent.length;
            while (left > 0) {
                if (prefix) { prefix += '.'; left -= 1; }
                const size = Math.min(60, left);
                prefix += 'x'.repeat(size);
                left -= size;
            }
            return prefix + parent;
        };
        const at253 = fill(253);
        const at254 = fill(254);
        expect([at253.length, at254.length]).toEqual([253, 254]);
        expect(isAllowedPushEndpoint(`https://${at253}/push/abc`)).toBe(true);
        expect(isAllowedPushEndpoint(`https://${at254}/push/abc`)).toBe(false);
    });

    it('a real push host: allowed as today', () => {
        expect(isAllowedPushEndpoint('https://web.push.apple.com/QGhJk8z')).toBe(true);
        expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    });
});
