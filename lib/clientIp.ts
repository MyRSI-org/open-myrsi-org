import type { Request } from 'express';
import { BlockList, isIP } from 'node:net';
import { abuseKeyOf } from './abuseBlackhole.js';
import { log as baseLog } from './log.js';
import { trustProxyHops } from './installation.js';

const log = baseLog.child({ module: 'lib.clientIp' });

// The address every per-address limit and the abuse block go by. Three choices, all the owner's, none of them a client's:
//   nothing set          the address of the connection itself, which nobody can fake
//   TRUST_PROXY_HOPS=n   n proxies of the owner's stand in front: Express reads X-Forwarded-For from the right, past those n
//   TRUST_CF_PROXY=1     the server is reachable through Cloudflare only: CF-Connecting-IP, which Cloudflare itself writes
// X-Forwarded-For is never read by hand here: its first entry is whatever the client typed.

export const isTrustedEdgeRequest = (_req: Request): boolean => process.env.TRUST_CF_PROXY === '1';

type IpSource = 'cf-connecting-ip' | 'x-forwarded-for' | 'socket' | 'untrusted-direct';

const validIp = (v: unknown): string | null => (typeof v === 'string' && isIP(v.trim()) ? v.trim() : null);

/** An address no visitor from the internet can have: this machine's own (15.x let that one be too), Docker's, a host's inner one, or the owner's own network. */
const isOwnNetwork = (ip: string): boolean => ip === '::1' || /^(?:::ffff:)?(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(ip);

// Cloudflare's own addresses, from its public list at cloudflare.com/ips as last changed on 28 September 2023. Each of them brings very many
// visitors. One missing here only means that the abuse block can shut it out as it can any other address.
const CLOUDFLARE = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
    '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];
const cloudflare = new BlockList();
for (const range of CLOUDFLARE) { const [net, bits] = range.split('/'); cloudflare.addSubnet(net!, Number(bits), isIP(net!) === 6 ? 'ipv6' : 'ipv4'); }
const isCloudflare = (ip: string): boolean => isIP(ip) !== 0 && cloudflare.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/** Something forwarded this request and the owner has not said what: the address it came from may be everybody's. */
const cameThroughUnknownProxy = (req: Request): boolean =>
    trustProxyHops() === 0 && process.env.TRUST_CF_PROXY !== '1' && req.headers['x-forwarded-for'] !== undefined;

/**
 * Whether one visitor's bad requests must not shut this address out: it stands for every visitor, being a proxy's or a gateway's on the
 * owner's own network, or Cloudflare's while nobody told us that it stands in front. The connection itself has to come from there too, so
 * nothing a stranger writes in a header lets them off. The limits on how much one address may ask still hold.
 */
export function isSharedAddress(req: Request): boolean {
    const ip = getClientIp(req);
    const from = req.socket?.remoteAddress ?? '';
    if (isOwnNetwork(ip)) return isOwnNetwork(from);
    return process.env.TRUST_CF_PROXY !== '1' && isCloudflare(ip) && (from === ip || isOwnNetwork(from));
}

/**
 * Who a setup limit counts: the address, and behind a proxy of the owner's own that nobody told us about, also the address that
 * proxy wrote last, so that a stranger does not use up the owner's tries. Never evidence of who somebody is.
 */
export function visitorKey(req: Request): string {
    const ip = getClientIp(req);
    const key = abuseKeyOf(ip);
    if (!cameThroughUnknownProxy(req) || !isOwnNetwork(ip)) return key;
    const last = validIp(String(req.headers['x-forwarded-for']).split(',').pop());
    return last === null ? key : `${key}|${abuseKeyOf(last)}`;
}

const CLOUDFLARE_WORDS = 'Cloudflare in front as well: let the server accept only Cloudflare, then set TRUST_CF_PROXY=1.';
let warned = false;
/** A proxy nobody told us about makes every visitor one address, and one visitor's limit everyone's. Said once. */
function noteUnknownProxy(req: Request): void {
    if (warned || req.headers?.['x-forwarded-for'] === undefined) return;
    if (trustProxyHops() > 0) {
        if (!isCloudflare(req.ip ?? '')) return;
        warned = true;
        log.warn(`visitors come through Cloudflare, and TRUST_CF_PROXY is not set: many of them share one address and its limits. ${CLOUDFLARE_WORDS}`);
        return;
    }
    warned = true;
    log.warn('a reverse proxy may stand in front of this server, and TRUST_PROXY_HOPS is not set: if one does, every visitor shares its address and its limits, and the bad requests of one visitor can shut them all out. Set TRUST_PROXY_HOPS=1 for one proxy (Coolify, Caddy, nginx). Leave it unset when this server is reached directly. ' + CLOUDFLARE_WORDS);
}

function resolve(req: Request): { ip: string; source: IpSource } {
    if (process.env.TRUST_CF_PROXY === '1') {
        const cf = validIp(req.headers['cf-connecting-ip']);
        if (cf) return { ip: cf, source: 'cf-connecting-ip' };
    } else noteUnknownProxy(req);
    return { ip: validIp(req.ip) ?? 'unknown', source: trustProxyHops() > 0 ? 'x-forwarded-for' : 'socket' };
}

export const getClientIp = (req: Request): string => resolve(req).ip;
/** Where that address came from, for the security log. */
export const getClientIpSource = (req: Request): IpSource => resolve(req).source;
