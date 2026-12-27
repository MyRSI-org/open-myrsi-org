// What one org's image may be when another org's members (or a stranger, on /orgs) are shown it.
//
// An org's own screens draw whatever https image its admins chose (sanitizeImageUrl). A screen of ANOTHER org drew the same
// address, so a hostile org could set its logo, banner or a shared page's image to its own server and learn the address,
// browser and org of every member of every other org who opened the directory, a partner record or a shared page. Across
// orgs only our own storage objects are drawn: a public-bucket address of an object under the owning org's own folder, on
// this deployment's storage host (SUPABASE_URL). Anything else is null, so the screen draws its house fallback (OrgMark) or
// nothing. A shared page's own private images are signed for it by signDocMediaForPartner (lib/orgMediaDocs.ts).

import { sanitizeImageUrl } from './imageUrl.js';
import { ORG_PUBLIC_BUCKET } from './orgPublicBucket.js';
import { ownsMediaKey } from './installation.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** This deployment's storage origin (`https://<project>.supabase.co`), or null when SUPABASE_URL is no plain https address. */
function storageOriginOf(supabaseUrl: string | undefined): string | null {
    if (!supabaseUrl) return null;
    try {
        const u = new URL(supabaseUrl);
        return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null;
    } catch {
        return null;
    }
}

/**
 * The image address as another org may be shown it: `raw` only when it is a safe image address (sanitizeImageUrl) of an
 * object in our public org bucket under `org/<ownerOrgId>/`, on this deployment's storage host, with no query, fragment,
 * traversal or encoded separator. Anything else (another host, another org's folder, a private object) is null.
 */
export function crossOrgImageUrl(ownerOrgId: unknown, raw: unknown, supabaseUrl: string | undefined = process.env.SUPABASE_URL): string | null {
    if (typeof ownerOrgId !== 'string' || !UUID_RE.test(ownerOrgId)) return null;
    const safe = sanitizeImageUrl(raw);
    if (!safe) return null;
    const origin = storageOriginOf(supabaseUrl);
    if (!origin) return null;
    let u: URL;
    try { u = new URL(safe); } catch { return null; }
    if (u.origin !== origin || u.search || u.hash || u.port) return null;
    const prefix = `/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/org/${ownerOrgId.toLowerCase()}/`;
    const path = u.pathname;
    // Pictures 15.x published sit under media/, and can only be this organisation's.
    const before16 = ownsMediaKey(ownerOrgId.toLowerCase(), 'media/') && path.startsWith(`/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/media/`);
    if ((!before16 && !path.toLowerCase().startsWith(prefix)) || path.includes('..') || /%2f|%5c|%2e/i.test(path)) return null;
    return safe;
}
