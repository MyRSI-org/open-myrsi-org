import { liveKitAddress } from './liveKitAddress.js';

/**
 * Build the CSP `connect-src` directive: where this site's scripts may fetch from or open a socket to.
 *
 * NO SUPABASE BUT STORAGE OBJECTS (the keyless browser). No browser code talks to Supabase: live updates are our own
 * streams and every read is ours. The one fetch that leaves for the project is the report's picture (Alt+B), which
 * fetches a storage image to inline it (lib/capture/drawFrame.ts), so the directive names
 * `https://<project>.supabase.co/storage/v1/object/` and nothing else of it: not the REST, Auth or Realtime paths, and no
 * socket. (An image's own `src` is img-src's, not this directive's.)
 *
 * NO WILDCARD, EVER. `https://*.supabase.co` matches every project on the platform, and anyone can register a free one,
 * so it would hand any XSS foothold an exfiltration host. A SUPABASE_URL that does not parse to one plain https host
 * means no Supabase source at all: a storage image in the picture draws as the hatch, and nothing else is lost.
 *
 * LiveKit is the opposite case and deliberately keeps its wildcard: `LIVEKIT_URL` is resolved PER ORG through
 * getOrgSecret (lib/radio.ts), so there is no single host to pin at boot. Narrowing it would break voice for any tenant
 * whose shard is not the platform default: a regression, not a hardening.
 */

/** Hosts that are the same for every deployment. */
const STATIC_SOURCES = ["'self'", 'https://cloudflareinsights.com'] as const;

/** Per-org LiveKit shards; see the note above on why this stays a wildcard. */
const LIVEKIT_SOURCES = ['https://*.livekit.cloud', 'wss://*.livekit.cloud'] as const;

/** One exact host (a port allowed): `new URL` accepts `*`, `;` and `,` in a host, and each would mean something else here. */
const PLAIN_HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;

/** The storage object path of the project SUPABASE_URL names, or nothing: never another path, never a wildcard. */
function storageSource(supabaseUrl: string | undefined): string[] {
    if (!supabaseUrl) return [];
    try {
        const { protocol, host } = new URL(supabaseUrl);
        return protocol === 'https:' && PLAIN_HOST_RE.test(host) ? [`https://${host}/storage/v1/object/`] : [];
    } catch {
        return [];
    }
}

/** The voice server the settings name, when it is not on LiveKit's own cloud: its one host, over https and wss. */
function ownLiveKit(raw: string | undefined): string[] {
    if (!raw) return [];
    try {
        const { protocol, host } = new URL(raw.trim());
        if (!PLAIN_HOST_RE.test(host) || host.endsWith('.livekit.cloud')) return [];
        if (protocol === 'wss:' || protocol === 'https:') return [`https://${host}`, `wss://${host}`];
        return [];
    } catch {
        return [];
    }
}

/** `connect-src` sources for this deployment. */
export function connectSrcSources(supabaseUrl: string | undefined = process.env.SUPABASE_URL): string[] {
    return [...STATIC_SOURCES, ...storageSource(supabaseUrl), ...LIVEKIT_SOURCES, ...ownLiveKit(liveKitAddress())];
}

/** The directive body, e.g. `'self' https://abc.supabase.co/storage/v1/object/ …` */
export function buildConnectSrc(supabaseUrl?: string): string {
    return connectSrcSources(supabaseUrl).join(' ');
}
