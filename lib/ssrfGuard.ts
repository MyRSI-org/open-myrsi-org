// Fetch-time SSRF guard for OUTBOUND URLs our server requests directly with a
// credential (the Star Comms per-org shard base URL is the first consumer).
//
// This is deliberately STRONGER than lib/linkUrl.ts and lib/pushEndpoint.ts:
// those are string-only validators for URLs we render as <a href> or hand to a
// push library. A string check is NOT sufficient when WE fetch the URL — a
// perfectly public hostname (shard.attacker.example) can resolve to a private /
// loopback / cloud-metadata address (classic DNS-rebinding SSRF). So this guard:
//   1. validates the URL string (https, public FQDN, no IP literal/userinfo);
//   2. resolves the host and rejects if ANY resolved address is private/reserved;
//   3. PINS the socket to the vetted address via a custom dns lookup (closing the
//      check→connect TOCTOU window) and refuses to follow redirects.
//
// Org-supplied shard URLs must therefore be PUBLICLY reachable HTTPS FQDNs. A
// self-hosted shard on a private LAN is intentionally unusable with the hosted
// integration (our cloud server cannot — and must not — reach private space).

import { lookup as dnsLookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

const MAX_URL_LEN = 2048;

// RFC1918 + loopback + link-local + CGNAT + multicast + reserved/broadcast,
// mirroring lib/linkUrl.ts's IPv4 blocklist (kept independent so a change here
// can't silently weaken the link-rendering guard or vice-versa), and the rest of
// IANA's special-purpose registry that is nobody's public host: benchmarking, the
// documentation nets, the 6to4 relay.
const IPV4_BLOCKLIST: RegExp[] = [
    /^0\./,                              // 0.0.0.0/8 "this host"
    /^10\./,                            // 10.0.0.0/8 (RFC1918)
    /^127\./,                           // 127.0.0.0/8 loopback
    /^169\.254\./,                     // 169.254.0.0/16 link-local (incl. 169.254.169.254 metadata)
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./,  // 172.16.0.0/12 (RFC1918)
    /^192\.168\./,                     // 192.168.0.0/16 (RFC1918)
    /^192\.0\.0\./,                    // 192.0.0.0/24 IETF protocol assignments
    /^192\.0\.2\./,                    // 192.0.2.0/24 documentation
    /^192\.88\.99\./,                  // 192.88.99.0/24 6to4 relay anycast (deprecated)
    /^198\.1[89]\./,                   // 198.18.0.0/15 benchmarking
    /^198\.51\.100\./,                 // 198.51.100.0/24 documentation
    /^203\.0\.113\./,                  // 203.0.113.0/24 documentation
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // 100.64.0.0/10 CGNAT
    /^22[4-9]\./,                       // 224.0.0.0/4 multicast
    /^23\d\./,                          // 224.0.0.0/4 multicast (cont.)
    /^24\d\./, /^25[0-5]\./,            // 240.0.0.0/4 reserved + 255.255.255.255 broadcast
];

function isBlockedIpv4(ip: string): boolean {
    return IPV4_BLOCKLIST.some(re => re.test(ip));
}

/** Expand any IPv6 literal (compressed, with embedded dotted-v4, zoned, bracketed)
 * into its 8 16-bit groups, or null if unparseable. Lets the classifier work on
 * canonical numbers instead of fragile string prefixes (which miss hex/compressed
 * IPv4-mapped forms like ::ffff:0a00:0001). */
function ipv6Groups(ip: string): number[] | null {
    let s = ip.trim().toLowerCase();
    const zone = s.indexOf('%'); if (zone !== -1) s = s.slice(0, zone);
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    // Fold a trailing embedded dotted-IPv4 (::ffff:a.b.c.d) into two hex groups.
    const v4m = s.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4m) {
        const o = [Number(v4m[2]), Number(v4m[3]), Number(v4m[4]), Number(v4m[5])];
        if (o.some(n => n > 255)) return null;
        s = `${v4m[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
    }
    const halves = s.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':') : [];
    let groups: string[];
    if (halves.length === 2) {
        const tail = halves[1] ? halves[1].split(':') : [];
        const missing = 8 - head.length - tail.length;
        if (missing < 0) return null;
        groups = [...head, ...Array(missing).fill('0'), ...tail];
    } else {
        groups = head;
    }
    if (groups.length !== 8) return null;
    const nums = groups.map(g => (g === '' ? NaN : parseInt(g, 16)));
    if (nums.some(n => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
    return nums;
}

function groupsToV4(hi: number, lo: number): string {
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isBlockedIpv6(ip: string): boolean {
    const g = ipv6Groups(ip);
    if (!g) return true; // isIP said v6 but we can't parse it → fail closed
    if (g.every(x => x === 0)) return true;                                   // :: unspecified
    if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return true;         // ::1 loopback
    // IPv4-mapped ::ffff:0:0/96 → classify the embedded v4
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
        return isBlockedIpv4(groupsToV4(g[6], g[7]));
    }
    // IPv4-compatible ::a.b.c.d (deprecated) → classify the embedded v4
    if (g.slice(0, 6).every(x => x === 0) && (g[6] !== 0 || g[7] > 1)) {
        return isBlockedIpv4(groupsToV4(g[6], g[7]));
    }
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
        return isBlockedIpv4(groupsToV4(g[6], g[7]));                         // NAT64 64:ff9b::/96
    }
    // Everything that is not global unicast (2000::/3) is refused, whatever it is for: ULA, link-local, site-local, multicast,
    // the local NAT64 prefix (64:ff9b:1::/48), IPv4-translated (::ffff:0:a.b.c.d), the discard net, and what is not yet given out.
    if ((g[0] & 0xe000) !== 0x2000) return true;
    if (g[0] === 0x2002) return isBlockedIpv4(groupsToV4(g[1], g[2]));        // 6to4 2002::/16
    if (g[0] === 0x2001 && g[1] < 0x200) return true;                         // 2001::/23 IETF protocols (Teredo 2001::/32, ORCHID, benchmarking)
    if (g[0] === 0x2001 && g[1] === 0xdb8) return true;                       // 2001:db8::/32 documentation
    if (g[0] === 0x3fff && g[1] < 0x1000) return true;                        // 3fff::/20 documentation
    return false;
}

/**
 * True if `ip` (a v4 or v6 literal) is in a private / loopback / link-local /
 * reserved range that an outbound request must never reach. Pure + synchronous
 * so it is unit-testable without a network. Unknown / unparseable input is
 * treated as blocked (fail-closed).
 */
export function isBlockedIp(ip: string): boolean {
    if (typeof ip !== 'string' || !ip) return true;
    const fam = isIP(ip);
    if (fam === 4) return isBlockedIpv4(ip);
    if (fam === 6) return isBlockedIpv6(ip);
    return true; // not a valid IP literal → fail closed
}

/**
 * Validate an org-supplied outbound shard URL string. Returns the normalized URL
 * on success, or throws on rejection. Enforced at config-save AND re-checked on
 * every outbound call (DNS can change between the two — see safeShardFetch).
 *
 * Requires: https, a dotted public FQDN (no IP literals — public or private),
 * no embedded credentials, no inside name (INSIDE_SUFFIXES).
 */
export function assertPublicShardUrl(raw: unknown, opts: { allowAnyHttpsPort?: boolean } = {}): string {
    if (typeof raw !== 'string') throw new Error('Shard URL must be a string.');
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_URL_LEN) throw new Error('Shard URL is empty or too long.');

    let u: URL;
    try { u = new URL(trimmed); } catch { throw new Error('Shard URL is not a valid URL.'); }

    if (u.protocol !== 'https:') throw new Error('Shard URL must use https.');
    if (u.username || u.password) throw new Error('Shard URL must not contain credentials.');

    // Strip brackets (IPv6) and a single trailing FQDN dot ("localhost." would
    // otherwise slip the suffix checks below) before validating.
    const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (!host) throw new Error('Shard URL has no host.');
    if (isIP(host)) throw new Error('Shard URL must be a hostname, not an IP address.');
    if (!host.includes('.')) throw new Error('Shard URL host must be a public domain name.');
    if (INSIDE_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) {
        throw new Error('Shard URL host is not a public address.');
    }
    // Default https port only. The IP is pinned-public at fetch time, so a custom
    // port is not an internal-SSRF vector — but it would let the privileged key be
    // aimed at an arbitrary public service/port (cross-protocol / port-scan). Star
    // Comms shards are public https (443); reject other ports — UNLESS the caller
    // opts in (partner intel feeds may legitimately run on a non-443 https port, and
    // DNS pinning — not the port — is the load-bearing internal-SSRF guard).
    if (!opts.allowAnyHttpsPort && u.port && u.port !== '443') throw new Error('Shard URL must use the default https port (443).');
    return u.toString();
}

/**
 * Validate an org-supplied LiveKit URL at SAVE time.
 *
 * The stored value is dialed server-side (lib/livekitRooms.ts) AND handed to the
 * browser for its own WebSocket, so it has to survive both. Its twin
 * updateStarCommsConfig has run assertPublicShardUrl on baseUrl since it shipped,
 * with the reason written above it.
 *
 * LiveKit hosts are configured as wss:// (the LiveKit Cloud project URL) or https://.
 * The thing to validate is the https TWIN — the origin the Twirp API is actually
 * dialed on — so this maps the scheme and defers every host rule to
 * assertPublicShardUrl: length, no userinfo, no IP literal, dotted public FQDN, no
 * .local/.internal/.intranet/localhost.
 *
 * ws:// and http:// are refused outright: the request carries an Authorization
 * bearer JWT signed with the org's LiveKit secret, and no supported deployment needs
 * to send that in clear.
 *
 * allowAnyHttpsPort is ON deliberately, unlike Star Comms. A self-hosted LiveKit
 * legitimately answers on 7880/8443, the host/address check is what carries the
 * boundary, and the bearer is the org's OWN key — so a public non-443 port buys an
 * attacker nothing they could not do directly.
 *
 * Returns the caller's ORIGINAL string, scheme intact. Deliberately not
 * URL.toString(): that appends a trailing slash and would rewrite the scheme, and
 * this exact string is what livekit-client receives in the browser, where it expects
 * wss://.
 */
export function assertPublicLiveKitUrl(raw: unknown): string {
    if (typeof raw !== 'string') throw new Error('Radio URL must be a string.');
    const trimmed = raw.trim();
    let u: URL;
    try { u = new URL(trimmed); } catch { throw new Error('Radio URL is not a valid URL.'); }
    if (u.protocol !== 'wss:' && u.protocol !== 'https:') {
        throw new Error('Radio URL must use wss:// or https://.');
    }
    assertPublicShardUrl(trimmed.replace(/^wss:/i, 'https:'), { allowAnyHttpsPort: true });
    return trimmed;
}

/**
 * The READ half of the appUrl guard.
 *
 * updateSystemConfig validates `systemConfig.appUrl` with assertPublicShardUrl on
 * the way IN, which protects everything written after that fix shipped - and
 * nothing written before it. Every value already in `settings` predates the
 * validator: the original code stripped trailing slashes and persisted whatever
 * else it was handed. Those rows are still live on both consumers:
 *
 *   - lib/db/alliances.ts builds the partner's poll URL from it, so a stored
 *     `http://169.254.169.254` aims the partner's own server at its metadata
 *     endpoint (safeShardFetch stops the fetch, but only at the far end, and only
 *     if the partner is running this build).
 *   - lib/db.ts getOrgTenantUrl returns it as the org's canonical link base, so a
 *     stored `javascript:` / `http://` value is an in-org phishing primitive
 *     wearing the org's own name.
 *
 * A one-off backfill migration would clean the rows we know about today and do
 * nothing for a row restored from a pre-fix backup, or written by an older build
 * still running somewhere. Validating on the way OUT is the fail-closed half and
 * costs one URL parse: a value that does not pass is treated as absent, and the
 * caller falls back to the slug URL it already had a fallback for.
 *
 * Returns the ORIGINAL string, not URL.toString(), because callers concatenate a
 * path onto it and toString() re-adds the trailing slash the write path strips.
 */
export function publicAppUrlOr(raw: unknown, fallback: string): string {
    if (typeof raw !== 'string' || raw.length > APP_URL_MAX) return fallback;
    const trimmed = trimEndSlashes(raw.trim());
    if (!trimmed) return fallback;
    try {
        assertPublicShardUrl(trimmed, { allowAnyHttpsPort: true });
    } catch {
        return fallback;
    }
    return trimmed;
}

/** The longest address an org's App URL may be. */
export const APP_URL_MAX = 2_048;

/** The text without the slashes it ends in, in time proportional to the text. */
export function trimEndSlashes(text: string): string {
    let end = text.length;
    while (end > 0 && text.charCodeAt(end - 1) === 47) end -= 1;
    return text.slice(0, end);
}

/** Names that are nobody's public host: the special-use ones (RFC 6762, 6761, 8375) and the ones routers and offices hand out. */
const INSIDE_SUFFIXES: readonly string[] = ['localhost', 'local', 'internal', 'intranet', 'home.arpa', 'lan', 'home', 'corp', 'private', 'localdomain'];

interface ResolvedAddr { address: string; family: number }

/**
 * Pure core of the SSRF lookup: given resolved addresses, reject the WHOLE host
 * if ANY address is blocked (an attacker returning [public, private] must not get
 * a connection to either), then produce the callback arguments in the shape the
 * caller requested. Node's net layer calls a custom lookup with `{ all: true }`
 * and expects `cb(err, [{address,family}])`; the single form is `cb(err, address,
 * family)`. Returning the WRONG shape throws ERR_INVALID_IP_ADDRESS — which
 * silently disabled this guard before the fix. Throws on no-resolution / blocked.
 * Exported (pure) for unit testing without a network. */
export function vetAndShapeAddresses(addresses: ResolvedAddr[], wantsAll: boolean):
    [null, ResolvedAddr[]] | [null, string, number] {
    if (!addresses.length) throw new Error('SSRF: host did not resolve.');
    if (addresses.some(a => isBlockedIp(a.address))) {
        throw new Error('SSRF: host resolves to a private/reserved address.');
    }
    if (wantsAll) return [null, addresses.map(a => ({ address: a.address, family: a.family }))];
    return [null, addresses[0].address, addresses[0].family];
}

/** Custom dns.lookup for https.request that pins the connection to vetted public
 * addresses (anti-DNS-rebinding). Thin wrapper over vetAndShapeAddresses. */
export function pinnedSafeLookup(
    hostname: string,
    options: { all?: boolean } | number | undefined,
    callback: (err: NodeJS.ErrnoException | null, address?: string | ResolvedAddr[], family?: number) => void,
): void {
    const wantsAll = typeof options === 'object' && options !== null && options.all === true;
    dnsLookup(hostname, { all: true }, (err, addresses) => {
        if (err) { callback(err); return; }
        try {
            const args = vetAndShapeAddresses(addresses as ResolvedAddr[], wantsAll);
            (callback as (...a: unknown[]) => void)(...args);
        } catch (e) {
            callback(e as NodeJS.ErrnoException);
        }
    });
}

export interface ShardResponse { status: number; body: string }

/**
 * Make an SSRF-safe HTTPS request to an org-supplied shard URL. Re-validates the
 * URL string, resolves+pins a public address, refuses redirects, and bounds time
 * and response size: `timeoutMs` is how long the line may be quiet, and the whole
 * request may take `deadlineMs` (twice that unless said), so an upstream that sends
 * a byte at a time is ended like one that sends none. It always settles: a response
 * cut mid-body is an error. Used by the Star Comms client (Phase 1+). Never follows a
 * 3xx Location (an open-redirect on the shard host can't be used to reach
 * internal space).
 *
 * A name lookup cannot be cancelled: past the deadline the caller has its answer while the lookup still runs, in one of the few
 * places this process has for them. `onLookup` is handed a promise that settles once it is over (it never rejects), for a caller
 * that must not start another before then.
 */
export function safeShardFetch(
    rawUrl: string,
    opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; deadlineMs?: number; maxBytes?: number; allowAnyHttpsPort?: boolean; onLookup?: (over: Promise<void>) => void } = {},
): Promise<ShardResponse> {
    const url = assertPublicShardUrl(rawUrl, { allowAnyHttpsPort: opts.allowAnyHttpsPort });
    const { method = 'GET', headers = {}, body, timeoutMs = 10_000, deadlineMs = timeoutMs * 2, maxBytes = 1_000_000, onLookup } = opts;
    const lookup: typeof pinnedSafeLookup = !onLookup ? pinnedSafeLookup : (hostname, options, callback) => {
        let done: () => void = () => undefined;
        onLookup(new Promise<void>((r) => { done = r; }));
        pinnedSafeLookup(hostname, options, (...a) => { done(); callback(...a); });
    };
    let deadline: ReturnType<typeof setTimeout> | undefined;
    return new Promise<ShardResponse>((resolve, reject) => {
        const req = httpsRequest(url, { method, headers, lookup: lookup as unknown as LookupFunction, timeout: timeoutMs }, res => {
            const status = res.statusCode || 0;
            if (status >= 300 && status < 400) { res.destroy(); reject(new Error('Shard returned a redirect. Refusing to follow.')); return; }
            const chunks: Buffer[] = [];
            let total = 0;
            res.on('data', (c: Buffer) => {
                total += c.length;
                if (total > maxBytes) { res.destroy(); reject(new Error('Shard response exceeded size limit.')); return; }
                chunks.push(c);
            });
            res.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }));
            // The far end gone mid-body: Node ends the response with no 'end', and with no 'error' either unless one is
            // listened for. 'close' always comes; after an 'end' it settles nothing.
            res.on('error', reject);
            res.on('close', () => reject(new Error('Shard response was cut short.')));
        });
        deadline = setTimeout(() => { req.destroy(new Error('Shard request timed out.')); reject(new Error('Shard request timed out.')); }, deadlineMs);
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(new Error('Shard request timed out.')); });
        if (body) req.write(body);
        req.end();
    }).finally(() => clearTimeout(deadline));
}
