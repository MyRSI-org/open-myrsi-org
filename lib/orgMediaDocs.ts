// Server-side Tiptap ↔ private-media transforms (store-key / sign-on-read).
//
// The DB stores the private object KEY; clients only ever see short-lived signed URLs.
//   * SAVE: normalise a doc so only KEYS for the caller's OWN org are persisted — our
//     private signed-URLs and bare keys collapse to the key, foreign-org private refs
//     are DROPPED (cross-tenant guard), external images pass through untouched.
//   * READ (behind the content's permission + clearance gate): replace own-org keys
//     with freshly-signed URLs so a permitted client can render them.
// See lib/storage.ts classifyOrgMediaRef for the ref classification.

import { collectImageSrcs, mapImageSrcs, sanitizeTiptapJson, tryParseTiptapJson, type TableBound, type TiptapValidatorMode } from './tiptapValidate.js';
import { crossOrgImageUrl } from './crossOrgImage.js';
import { classifyOrgMediaRef, docKeyUploader, signOrgMediaUrls, DOC_MEDIA_FOLDERS, type OrgMediaFeature, type OrgMediaRef } from './storage.js';

/**
 * The folders a document's own images live in. An own-org key of any other folder (a member's support picture above all) is
 * never kept in a document and never signed for its readers: a page body cannot become a way to read another feature's private
 * object. Each document kind keeps and signs only its OWN folder (a wiki page, a draft and the Wiki home `wiki`, the
 * constitution `government`, a bill and a motion `legislation`), so a picture of one kind is never signed for another's readers.
 */
export { DOC_MEDIA_FOLDERS };
export const WIKI_MEDIA: readonly OrgMediaFeature[] = Object.freeze(['wiki']);
export const GOVERNMENT_MEDIA: readonly OrgMediaFeature[] = Object.freeze(['government']);
export const LEGISLATION_MEDIA: readonly OrgMediaFeature[] = Object.freeze(['legislation']);

/**
 * A document image's ref for this org: classifyOrgMediaRef, with an own-org key outside `folders` (the document kind's own; all
 * three when not named) or nested below one treated as another org's: dropped on save, dropped on read, never signed.
 */
export function classifyDocMediaRef(organizationId: string, ref: unknown, folders: readonly OrgMediaFeature[] = DOC_MEDIA_FOLDERS): OrgMediaRef {
    const r = classifyOrgMediaRef(organizationId, ref);
    if (r.kind !== 'own-private') return r;
    // A picture 15.x saved has no folder of its own; it is this organisation's, whatever document shows it.
    if (!r.key.startsWith('org/')) return r;
    const rest = r.key.slice(`org/${organizationId}/`.length);
    const slash = rest.indexOf('/');
    const folder = slash === -1 ? '' : rest.slice(0, slash);
    const name = slash === -1 ? '' : rest.slice(slash + 1);
    if (!name || name.includes('/') || !(folders as readonly string[]).includes(folder)) return { kind: 'foreign-private' };
    return r;
}

/** Cap on distinct images per doc. */
export const MAX_DOC_IMAGES = 50;

/** Throw if a doc references more than the per-doc image cap (enforced on save). */
export function assertDocImageCap(doc: unknown, max = MAX_DOC_IMAGES): void {
    if (collectImageSrcs(doc).size > max) {
        throw new Error(`Too many images in this document (max ${max}).`);
    }
}

/**
 * SAVE normalise: own-org private ref → bare key; foreign-org private ref → dropped;
 * external image → kept. Returns a new doc (input untouched). Return typed loosely to
 * flow into the Json content column without a cast.
 */
export function normalizeDocMediaForStorage(organizationId: string, doc: unknown, folders: readonly OrgMediaFeature[] = DOC_MEDIA_FOLDERS): any {
    return mapImageSrcs(doc, (src) => {
        const r = classifyDocMediaRef(organizationId, src, folders);
        if (r.kind === 'own-private') return r.key;
        if (r.kind === 'foreign-private') return null;
        return src;
    });
}

/** What an own-org key travels as through the sanitiser: a root-relative path, which its URL check passes unchanged. */
const OWN_KEY_STAND_IN = '/__own-org-media__/';

/**
 * A doc that may carry bare storage keys (an export file holds the body as stored) through a sanitiser profile. The
 * sanitiser's URL check reads addresses, so it would drop every bare key and with it every image of a re-imported page.
 * Each own-org key goes through as a stand-in and comes back as the key; everything else takes the sanitiser's own
 * verdict, another org's key included (dropped). A stand-in a file wrote for itself is classified again on the way
 * back, so it can never land another org's key. Normalise the result as usual.
 */
export function sanitizeDocKeepingOwnMedia(organizationId: string, doc: unknown, mode: TiptapValidatorMode, tables: TableBound = 'refuse', folders: readonly OrgMediaFeature[] = DOC_MEDIA_FOLDERS): any {
    const marked = mapImageSrcs(doc, (src) => {
        const r = classifyDocMediaRef(organizationId, src, folders);
        return r.kind === 'own-private' ? OWN_KEY_STAND_IN + r.key : src;
    });
    return mapImageSrcs(sanitizeTiptapJson(marked, mode, tables), (src) => {
        if (!src.startsWith(OWN_KEY_STAND_IN)) return src;
        const r = classifyDocMediaRef(organizationId, src.slice(OWN_KEY_STAND_IN.length), folders);
        return r.kind === 'own-private' ? r.key : null;
    });
}

/**
 * READ hydrate (ONLY call behind the content's permission + clearance gate): own-org
 * private keys → freshly-signed URLs; a foreign-org ref that somehow slipped in is
 * dropped defensively. Batch-signs in one round-trip. Returns a new doc.
 */
export async function signDocMediaForClient(organizationId: string, doc: unknown, folders: readonly OrgMediaFeature[] = DOC_MEDIA_FOLDERS): Promise<any> {
    if (!doc || typeof doc !== 'object') return doc;
    const keys: string[] = [];
    let foreign = false;
    for (const src of collectImageSrcs(doc)) {
        const r = classifyDocMediaRef(organizationId, src, folders);
        if (r.kind === 'own-private') keys.push(r.key);
        else if (r.kind === 'foreign-private') foreign = true;
    }
    // No own key to sign: a foreign ref (a support key stored before stage 3) is still dropped, with no signing call.
    if (keys.length === 0) {
        return foreign ? mapImageSrcs(doc, (src) => (classifyDocMediaRef(organizationId, src, folders).kind === 'foreign-private' ? null : src)) : doc;
    }
    const signed = await signOrgMediaUrls(organizationId, keys);
    return mapImageSrcs(doc, (src) => {
        const r = classifyDocMediaRef(organizationId, src, folders);
        if (r.kind === 'own-private') return signed.get(r.key) ?? src;
        if (r.kind === 'foreign-private') return null;
        return src;
    });
}

/** A document with every embed node (`youtube`, `iframe`) removed, at any depth. Pure: returns a new tree. */
function withoutEmbeds(node: unknown): any {
    if (!node || typeof node !== 'object') return node;
    const n = node as { type?: unknown; content?: unknown };
    if (n.type === 'youtube' || n.type === 'iframe') return null;
    if (!Array.isArray(n.content)) return n;
    return { ...n, content: n.content.map(withoutEmbeds).filter((c) => c !== null) };
}

/**
 * READ hydrate for ANOTHER org's readers, behind the same gate as signDocMediaForClient. A page crossing orgs draws nothing
 * from a host its writers chose: every embed frame is dropped (an allowed player is still a frame the grantor picked, drawn
 * in the reader's org), and every image that is not ours is dropped too. What is left is the grantor's own private images,
 * signed in the grantor's org, and its own public-bucket objects (crossOrgImageUrl). Returns a new doc.
 */
export async function signDocMediaForPartner(grantorOrgId: string, doc: unknown, folders: readonly OrgMediaFeature[] = DOC_MEDIA_FOLDERS): Promise<any> {
    if (!doc || typeof doc !== 'object') return doc;
    const kept = mapImageSrcs(withoutEmbeds(doc), (src) => {
        const r = classifyDocMediaRef(grantorOrgId, src, folders);
        if (r.kind === 'own-private') return src;
        if (r.kind === 'foreign-private') return null;
        return crossOrgImageUrl(grantorOrgId, src);
    });
    return signDocMediaForClient(grantorOrgId, kept, folders);
}

/** The own-org keys a stored document (or a stored scalar ref, or a JSON-encoded body) holds. */
function storedKeysOf(organizationId: string, stored: readonly unknown[]): Set<string> {
    const kept = new Set<string>();
    for (const one of stored) {
        if (one === null || one === undefined) continue;
        const doc = typeof one === 'string' ? tryParseTiptapJson(one) : one;
        const srcs = doc && typeof doc === 'object' ? collectImageSrcs(doc) : new Set(typeof one === 'string' ? [one] : []);
        for (const src of srcs) {
            const r = classifyOrgMediaRef(organizationId, src);
            if (r.kind === 'own-private') kept.add(r.key);
        }
    }
    return kept;
}

/**
 * A document keeps an image of ours only when the image belongs to it. A key new to the document (in none of `stored`, its own
 * stored versions) is kept only when its name is the saver's (docKeyUploader: their own upload); one copied from another
 * document, or uploaded before uploads were named, is dropped, so a picture of a page a writer could read is never signed for the
 * wider readers of another page. Run on a NORMALISED doc (keys, not addresses). Returns a new doc.
 */
export function bindDocMediaToSaver(organizationId: string, doc: unknown, saverId: number | null | undefined, ...stored: unknown[]): any {
    if (!organizationId) throw new Error('bindDocMediaToSaver: organizationId is required');
    const kept = storedKeysOf(organizationId, stored);
    return mapImageSrcs(doc, (src) => {
        const r = classifyOrgMediaRef(organizationId, src);
        if (r.kind !== 'own-private' || kept.has(r.key)) return src;
        const uploader = docKeyUploader(organizationId, r.key);
        return uploader !== null && typeof saverId === 'number' && uploader === saverId ? src : null;
    });
}

/** bindDocMediaToSaver for a scalar ref (a wiki page's cover, stored as a key): the ref, or null when it is not the document's. */
export function bindScalarMediaToSaver(organizationId: string, ref: string | null, saverId: number | null | undefined, stored: unknown): string | null {
    if (ref === null) return null;
    const r = classifyOrgMediaRef(organizationId, ref);
    if (r.kind !== 'own-private' || storedKeysOf(organizationId, [stored]).has(r.key)) return ref;
    const uploader = docKeyUploader(organizationId, r.key);
    return uploader !== null && typeof saverId === 'number' && uploader === saverId ? ref : null;
}
