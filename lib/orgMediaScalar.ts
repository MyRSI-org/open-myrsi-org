// Store-key / sign-on-read for SCALAR image columns: an Academy course cover (academy_courses.image_url) and a Quartermaster
// catalog picture (quartermaster_catalog.thumbnail_url). Their uploads go to the private bucket (ORG_MEDIA_FEATURES in
// lib/storage.ts), so the row stores the object KEY and a reader behind the content's own gate gets a short-lived signed
// address, as a wiki page's cover does (lib/db/wiki.ts signWikiPageMedia).
//
//   * SAVE: an own-org upload of the column's OWN folder (its signed upload address or its bare key) is stored as the key;
//     any other private ref (another org's, or another folder of ours: a wiki page's picture, a support picture) is never
//     stored; anything else goes through sanitizeImageUrl as before (an https image, or the public-bucket address of an
//     upload made before the move: both keep working until the owner moves those objects, and after).
//   * READ (ONLY behind the content's gate): own keys of the folder become signed addresses, in one round-trip; any other
//     private ref reads as no picture; an address passes through unchanged.

import { sanitizeImageUrl } from './imageUrl.js';
import { classifyOrgMediaRef, signOrgMediaUrls, type OrgMediaFeature } from './storage.js';

/**
 * How long a list's signed picture address lives. A catalogue or an armoury list stays on screen longer than a page read, so
 * its pictures get an hour rather than the page's fifteen minutes; still a bearer link that ends, where the public bucket's
 * address never did.
 */
export const SCALAR_MEDIA_SIGNED_URL_TTL_SECONDS = 60 * 60;

/** The own-org key of this folder (`org/{org}/{folder}/{name}`, no deeper path) a ref names, or null for any other ref. */
function ownFolderKey(organizationId: string, folder: OrgMediaFeature, ref: unknown): { key: string } | { other: 'private' } | null {
    const r = classifyOrgMediaRef(organizationId, ref);
    if (r.kind === 'external') return null;
    if (r.kind === 'foreign-private') return { other: 'private' };
    if (!r.key.startsWith('org/')) return { key: r.key };
    const name = r.key.slice(`org/${organizationId}/${folder}/`.length);
    if (!r.key.startsWith(`org/${organizationId}/${folder}/`) || !name || name.includes('/')) return { other: 'private' };
    return { key: r.key };
}

/**
 * The value a scalar image column stores: null for nothing; this folder's own upload as its key; another private ref never
 * (null, as the column's sanitiser already answers anything it will not keep); anything else through sanitizeImageUrl.
 */
export function scalarMediaForStorage(organizationId: string, folder: OrgMediaFeature, raw: unknown): string | null {
    if (!organizationId) throw new Error('scalarMediaForStorage: organizationId is required');
    if (raw === null || raw === undefined || raw === '') return null;
    const own = ownFolderKey(organizationId, folder, raw);
    if (own === null) return sanitizeImageUrl(raw);
    return 'key' in own ? own.key : null;
}

/**
 * Sign the folder's own keys among `items`' pictures for a reader who has passed the content's gate. `pick` reads an item's
 * stored value, `put` returns the item with the value to send. A key that could not be signed, and any other private ref,
 * is sent as no picture (null), never as a bare key. Items with no own key come back as they were, with no signing call.
 */
export async function signScalarMedia<T>(
    organizationId: string, folder: OrgMediaFeature, items: readonly T[],
    pick: (item: T) => string | null | undefined, put: (item: T, value: string | null) => T,
): Promise<T[]> {
    if (!organizationId) throw new Error('signScalarMedia: organizationId is required');
    const keys: string[] = [];
    let touched = false;
    for (const item of items) {
        const own = ownFolderKey(organizationId, folder, pick(item));
        if (own === null) continue;
        touched = true;
        if ('key' in own) keys.push(own.key);
    }
    if (!touched) return [...items];
    const signed = keys.length > 0 ? await signOrgMediaUrls(organizationId, keys, SCALAR_MEDIA_SIGNED_URL_TTL_SECONDS) : new Map<string, string>();
    return items.map((item) => {
        const own = ownFolderKey(organizationId, folder, pick(item));
        if (own === null) return item;
        return put(item, 'key' in own ? signed.get(own.key) ?? null : null);
    });
}

/** signScalarMedia for one item. */
export async function signScalarMediaOne<T>(
    organizationId: string, folder: OrgMediaFeature, item: T,
    pick: (item: T) => string | null | undefined, put: (item: T, value: string | null) => T,
): Promise<T> {
    return (await signScalarMedia(organizationId, folder, [item], pick, put))[0];
}
