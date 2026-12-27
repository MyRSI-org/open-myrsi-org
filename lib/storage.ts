// Server-side media storage for platform-admin authored content (News/Roadmap).
//
// SECURITY MODEL: uploads are server-proxied via the service-role client — the
// browser NEVER writes to Storage directly. The `platform-media` bucket is
// public-READ only and has NO anon/authenticated write policy, so the bundled
// anon key cannot upload. Every byte that lands in the bucket has passed
// `detectImageType()` here, so a renamed non-image, an SVG (script-bearing), or a
// polyglot is rejected before it is stored and before its content-type is pinned.

import { ORG_PUBLIC_BUCKET } from './orgPublicBucket.js';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { supabase } from './supabaseServer.js';
import { log as baseLog } from './log.js';
import { createWorkQueue, WorkQueueFull } from './workQueue.js';
import type { OrgMediaVisibility, OrgMediaFeature } from './orgMediaTypes.js';
import { STORAGE_BYTES, UPLOAD_BYTES } from './uploadLimits.js';
import { isStoredMediaKey, ownsMediaKey } from './installation.js';
export type { OrgMediaVisibility, OrgMediaFeature } from './orgMediaTypes.js';

const log = baseLog.child({ module: 'lib.storage' });
export interface DetectedImage { ext: string; contentType: string }

/**
 * Magic-byte sniff. Trusts the BYTES, never the client's Content-Type / filename.
 * Returns the canonical extension + content-type for a recognised raster image,
 * or null for anything else (incl. SVG — which is text and matches no signature).
 * Pure + side-effect-free so it is unit-testable in isolation.
 */
export function detectImageType(buf: Buffer): DetectedImage | null {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return { ext: 'png', contentType: 'image/png' };
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return { ext: 'jpg', contentType: 'image/jpeg' };
    }
    // GIF: "GIF8" (covers 87a / 89a)
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
        return { ext: 'gif', contentType: 'image/gif' };
    }
    // WEBP: "RIFF" .... "WEBP"
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
        return { ext: 'webp', contentType: 'image/webp' };
    }
    // AVIF: ISO-BMFF "ftyp" box (bytes 4..8) with an avif/avis brand.
    if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
        const brand = buf.toString('ascii', 8, 12);
        if (brand === 'avif' || brand === 'avis') return { ext: 'avif', contentType: 'image/avif' };
    }
    return null;
}
/**
 * The refusal for a picture over its upload's pixel bound: uploadMedia's PLATFORM_MEDIA_MAX_PIXELS and uploadOrgMedia's
 * ORG_MEDIA_MAX_PIXELS alike.
 */
export const PLATFORM_MEDIA_PIXELS_WORDS = 'Image dimensions too large';
/**
 * The refusal for a picture under its upload's byte cap whose re-encode is over it; each route answers it 413 in words with
 * its own cap.
 */
export const REENCODED_TOO_LARGE_WORDS = 'Image too large once converted';

// ── Storage-ref parsing (shared by the platform + org bucket classifiers) ────
// That is a fragile predicate for a security-relevant classifier: a query parameter,
// a fragment, or any attacker-chosen path segment could carry the marker and get its
// tail treated as one of our keys. The marker must instead be ANCHORED to the start
// of the reference's PATH.
//
// Anchored to the path, NOT to our storage HOST — on purpose:
//   * A false ACCEPT is bounded elsewhere. For the org buckets the tenant boundary is
//     the downstream `org/{organizationId}/` prefix check (kept, in every caller), so a
//     smuggled marker can only ever name an object the caller's OWN org already owns.
//   * A false REJECT is the destructive direction. orgMediaKeyFromUrl's only production
//     consumer is the GC's referenced-key set (lib/orgMediaGc.ts), where failing to parse
//     a live ref makes the object look orphaned and DELETES it 48h later. Persisted public
//     URLs were minted from whatever storage origin was configured when they were
//     uploaded, so pinning to the current SUPABASE_URL would silently orphan every stored
//     branding/OG/QM/academy asset the first time the project URL changes or a CDN is put
//     in front of Storage. That trade is not worth a boundary we do not rely on.

/** `scheme://authority` of an absolute http(s) URL — everything before the path. */
const HTTP_ORIGIN_PREFIX_RE = /^https?:\/\/[^/?#]*/i;
/** Any absolute URL (used to reject a scheme-bearing string from the bare-key branch). */
const ABSOLUTE_URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Return the object key following `marker`, ONLY when the marker begins the reference's
 * path — i.e. `ref` is either `<scheme>://<authority><marker><key>` or a same-origin
 * `<marker><key>`. Returns null when the marker is absent or merely embedded somewhere
 * else in the string. Query/fragment are trimmed; traversal is left to the caller so
 * each keeps its own policy (drop vs. classify-as-foreign).
 */
function keyAfterStorageMarker(ref: string, marker: string): string | null {
    const origin = HTTP_ORIGIN_PREFIX_RE.exec(ref);
    const pathStart = origin ? origin[0].length : 0;
    if (!ref.startsWith(marker, pathStart)) return null;
    return ref.slice(pathStart + marker.length).split('?')[0].split('#')[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// ORG-SCOPED tenant uploads (native image uploads).
//
// Like platform media (uploadMedia above, the same pass), tenant uploads are ALWAYS re-encoded through sharp:
// dimensions are capped, EXIF/metadata is stripped, and the image is transcoded to
// WebP. That full re-encode is the primary polyglot/metadata defense — a renamed
// non-image, an SVG (script-bearing), or an image+payload polyglot cannot survive it.
//
// Two buckets, chosen per feature (see ORG_MEDIA_FEATURES):
//   * org-public-media (public-read) — branding/logos/avatars/etc. that the PWA
//     manifest, service-worker push, SSR/social crawlers, Discord embeds and the
//     cross-org directory must be able to fetch without a session. Returns a PUBLIC URL.
//   * org-media (PRIVATE) — clearance/marker-gated wiki + government content. Returns
//     the object KEY; callers persist the key and mint short-lived signed URLs behind
//     the page's permission gate (signOrgMediaUrl). NEVER public.
//
// Object keys are `org/{organizationId}/{feature}/{uuid}.webp`. The organizationId
// segment is the linchpin for tenant isolation (the signOrgMediaUrl / signOrgMediaUrls
// BOLA guards) and the per-org GC sweep. NO policy at all on org-media, so storage RLS
// fails closed for the anon/publishable key).
//
// ON THE org UUID IN A PUBLIC KEY (reviewed, deliberate — no change): a public asset
// URL exposes the tenant's internal organizations.id to anyone who can see the image.
// That is NOT a disclosure, because the same UUID is already returned to fully
// UNAUTHENTICATED visitors by the tenant boot response — api/query.ts's initial-state
// non-tenant/no-session branch ships `organizationId: ctx.organizationId` alongside the
// public branding so the login screen can render. The id is an opaque handle, not a
// capability: every server path re-derives the org from the host + session and ignores
// a client-supplied organizationId (the dispatcher force-overwrites payload.organizationId),
// and Postgres RLS keys off private.get_org_id(), not off anything the browser sends.
// Knowing the UUID also does not make an object key guessable — see the note on
// ORG_MEDIA_FEATURES below. Renaming the prefix would break every stored URL for zero
// security gain, so this stays as-is.

export { ORG_PUBLIC_BUCKET };
export const ORG_PRIVATE_BUCKET = 'org-media';
/** The most of one picture, as sent and once converted. The buckets themselves refuse a converted one over 10 MB. */
export const MAX_ORG_UPLOAD_BYTES = UPLOAD_BYTES;
/** A report's picture is drawn by the app itself and never needs more. */
export const MAX_FRAME_UPLOAD_BYTES = 750 * 1024;
/** The most of all pictures together, in both buckets, those of 15.x included. */
export const MAX_ORG_STORAGE_BYTES = STORAGE_BYTES;
/** The refusal an upload past MAX_ORG_STORAGE_BYTES gets, before the write and at its settle (api/orgUpload.ts maps it). */
export const ORG_STORAGE_FULL_WORDS = 'Organization storage limit reached';
/**
 * TTL for a signed URL minted on the READ path (signOrgMediaUrls ← signDocMediaForClient
 * ← the wiki / government subsets). This is the window during which a link keeps working
 * AFTER the viewer's clearance or limiting markers are revoked — the server re-checks
 * permission on every fetch, but a URL already in a browser is a bearer token until it
 * expires. 1h was far too generous for that.
 *
 * Sized at 15 minutes against how the UI actually consumes these:
 *   * Both consuming views re-mint on entry — WikiView and GovernmentView each call
 *     refreshWiki() / refreshGovernment() from a mount effect, and DataCoreContext's
 *     wiki_update / government_update handlers force a refetch — so the clock restarts
 *     every time the user navigates into (or edits within) the section. The exposure
 *     window is therefore "one uninterrupted stay in the section", not "one session".
 *   * Shorter (1-5 min) would start breaking images for a reader who stays on one
 *     long page and then navigates.
 *   * An image already fetched keeps rendering — objects are stored with
 *     cacheControl 31536000, so expiry only affects a FIRST load of a stale URL.
 */
export const ORG_MEDIA_SIGNED_URL_TTL_SECONDS = 15 * 60;
/**
 * TTL for the preview URL handed straight back to the AUTHOR of a just-uploaded private
 * object. Deliberately longer than the read TTL: WikiEditor inserts this URL into the
 * live Tiptap doc and there is NO re-sign path for an unsaved draft, so the whole
 * authoring session depends on this one URL. It is also the weakest link in the set —
 * the recipient uploaded those exact bytes seconds earlier, so there is no confidentiality
 * to preserve from them for this specific object. Still half of the old blanket 1h.
 */
export const ORG_MEDIA_UPLOAD_PREVIEW_TTL_SECONDS = 30 * 60;
/** Longest-edge cap applied by sharp; bounds stored bytes + downstream render cost. */
const ORG_MEDIA_MAX_DIMENSION = 2048;
/** Decoded-pixel cap. A small-COMPRESSED but huge-DIMENSION image (a "decode bomb")
 *  would otherwise materialise a multi-GB raster; the byte caps only bound compressed
 *  size. ~24MP covers legitimate photos while rejecting the 16k×16k class of bomb. */
export const ORG_MEDIA_MAX_PIXELS = 24_000_000;

/** A re-encode's bounds: the decoded pixels (all frames together), the longest edge kept, and the words a picture over the pixels gets. */
interface ImageBounds { maxPixels: number; maxDimension: number; pixelWords: string }
/** The tenant uploads' bounds; a picture over the pixels is told so in words, as the operator's are. */
const ORG_IMAGE_BOUNDS: ImageBounds = { maxPixels: ORG_MEDIA_MAX_PIXELS, maxDimension: ORG_MEDIA_MAX_DIMENSION, pixelWords: PLATFORM_MEDIA_PIXELS_WORDS };
/** The header's pixel count is over the bounds: answered in the bounds' own words. */
class OverPixelBounds extends Error {}

/**
 * Re-encodes at once, and how many more may wait for one. A re-encode takes one of libuv's four threads, the ones every
 * request's DNS lookup, gzip and static file read wait on: four large images together held them all, and every other answer
 * with them. Two leave the rest of the app its room; a burst past the wait is refused rather than held in memory. Waiting
 * uploads take turns between organisations: a freed slot goes to the waiting organisation with the fewest running, so another
 * organisation's one upload starts at the next free slot, not behind a whole burst. One organisation holds at most
 * IMAGE_TRANSFORM_WAITING_PER_ORG of the waiting places, so its burst cannot take every place; with every place held (by
 * several organisations together) an upload is still refused.
 */
export const IMAGE_TRANSFORM_SLOTS = 2;
export const IMAGE_TRANSFORM_WAITING_MAX = 32;
export const IMAGE_TRANSFORM_WAITING_PER_ORG = 8;
const imageTransforms = createWorkQueue(IMAGE_TRANSFORM_SLOTS, IMAGE_TRANSFORM_WAITING_MAX, IMAGE_TRANSFORM_WAITING_PER_ORG);
/** sharp's own bound on the pipeline, and the same bound on its header read, which .timeout() does not cover. */
const IMAGE_TRANSFORM_SECONDS = 20;

const HEADER_TIMED_OUT = 'The image header read timed out';

/**
 * The header read within its bound: once `ms` pass without an answer the CALLER is answered (`answerNow`, an invalid image), but
 * this waits on until sharp's read settles, so the job, and its queue slot, end only then: sharp's thread is still busy and never
 * more than the queue's two read at once. A read that never settles keeps its slot (the queue's cap then refuses as full). A late
 * answer ends the job there, the caller already answered. The timer is cleared when the read settles.
 */
async function headerWithinBound<T>(read: Promise<T>, ms: number, answerNow: (e: Error) => void): Promise<T> {
    let late = false;
    const timer = setTimeout(() => { late = true; answerNow(new Error(HEADER_TIMED_OUT)); }, ms);
    try {
        const header = await read;
        if (late) throw new Error(HEADER_TIMED_OUT);
        return header;
    } finally {
        clearTimeout(timer);
    }
}

interface OrgMediaFeatureDef { bucket: string; visibility: OrgMediaVisibility }

/**
 * The single source of truth for which bucket (and thus visibility) each upload
 * feature uses. The upload endpoint's feature allowlist + FEATURE_UPLOAD_PERMS
 * (api/services.ts) key off these same feature names — keep them in sync.
 *
 * `academy` and `quartermaster` uploads are PRIVATE: a course cover and a catalog picture are read behind the catalogue's
 * and `qm:view`'s gates, never by an unauthenticated surface. Their columns are scalar, so they go through
 * lib/orgMediaScalar.ts (the row stores the key, a gated read signs it; the kit ImageField's signed upload address collapses
 * to the key on save, as a wiki cover's does). Objects uploaded before the move stay in org-public-media and their stored
 * public addresses keep working (passed through as addresses; orgMediaKeyFromUrl still maps them for the GC) until the owner
 * copies them across and rewrites the columns to keys, after which the same reads sign them.
 */
export const ORG_MEDIA_FEATURES: Record<OrgMediaFeature, OrgMediaFeatureDef> = {
    branding: { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    'site-metadata': { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    'public-page': { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    'hero-card': { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    rank: { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    unit: { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    specialization: { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    certification: { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    commendation: { bucket: ORG_PUBLIC_BUCKET, visibility: 'public' },
    // `alliance` retired: `?for=alliance` answers 410 in words (api/orgUpload.ts); its stored objects stay in the public
    // bucket under their folder, counted while referenced and reclaimed by the GC like any other.
    quartermaster: { bucket: ORG_PRIVATE_BUCKET, visibility: 'private' },
    wiki: { bucket: ORG_PRIVATE_BUCKET, visibility: 'private' },
    government: { bucket: ORG_PRIVATE_BUCKET, visibility: 'private' },
    legislation: { bucket: ORG_PRIVATE_BUCKET, visibility: 'private' },
    academy: { bucket: ORG_PRIVATE_BUCKET, visibility: 'private' },
    // A bug report's redacted picture. Private, signed for 15 minutes to its reporter and to a triage holder who can open its
    // screen (lib/db/support/frames.ts); its own cap (FRAME_ORG_CAP_BYTES), never counted in MAX_ORG_STORAGE_BYTES.
    support: { bucket: ORG_PRIVATE_BUCKET, visibility: 'private' },
};

/** The support folder under an org's prefix: the pictures, counted against their own cap and nothing else. */
export const FRAME_FOLDER = 'support';
/** A picture after its re-encode. */
export const FRAME_MAX_BYTES = 400 * 1024;
/** Every picture an org holds, together: counted from the support/ prefix alone. */
export const FRAME_ORG_CAP_BYTES = 20 * 1024 * 1024;
/** Pictures a member may upload in an hour, counted from the objects their keys name. */
export const FRAME_UPLOADS_PER_HOUR = 5;

const FRAME_NAME_RE = /^([1-9][0-9]{0,15})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;

/**
 * A picture's key names its uploader: `org/{orgId}/support/{userId}-{uuid}.webp`. Only the server writes an object (the browser
 * holds no storage write), so the name is the server's own record of who sent it: a filing claims a key only of its own org
 * and its own member, read off the key and found in storage.
 */
export function parseFrameKey(organizationId: string, key: unknown): { uploaderId: number; name: string } | null {
    if (!organizationId || typeof key !== 'string') return null;
    const prefix = `org/${organizationId}/${FRAME_FOLDER}/`;
    if (!key.startsWith(prefix)) return null;
    const name = key.slice(prefix.length);
    const m = FRAME_NAME_RE.exec(name);
    if (!m) return null;
    const uploaderId = Number(m[1]);
    return Number.isSafeInteger(uploaderId) ? { uploaderId, name } : null;
}

/**
 * The folders a document's own images live in: what the wiki, Government and legislation editors upload (`uploadFeature`).
 * lib/orgMediaDocs.ts keeps and signs only these, each document kind only its own folder.
 */
export const DOC_MEDIA_FOLDERS: readonly OrgMediaFeature[] = Object.freeze(['wiki', 'government', 'legislation']);

const DOC_KEY_NAME_RE = /^([1-9][0-9]{0,15})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;

/**
 * The member a document image's key names: since v16.0.1 a doc upload is `org/{orgId}/{folder}/{userId}-{uuid}.webp`, named by the
 * server from the session (the browser writes no object). Null for a key of another org, another folder, or one uploaded before (a
 * bare uuid names nobody).
 */
export function docKeyUploader(organizationId: string, key: unknown): number | null {
    if (!organizationId || typeof key !== 'string') return null;
    for (const folder of DOC_MEDIA_FOLDERS) {
        const prefix = `org/${organizationId}/${folder}/`;
        if (!key.startsWith(prefix)) continue;
        const m = DOC_KEY_NAME_RE.exec(key.slice(prefix.length));
        const id = m ? Number(m[1]) : NaN;
        return Number.isSafeInteger(id) ? id : null;
    }
    return null;
}

/** Narrowing guard for a client-supplied `?for=` feature string. */
export function isOrgMediaFeature(x: unknown): x is OrgMediaFeature {
    return typeof x === 'string' && Object.prototype.hasOwnProperty.call(ORG_MEDIA_FEATURES, x);
}

export interface OrgUploadResult {
    /** Public URL for a public-bucket upload; null for a private-bucket upload. */
    url: string | null;
    /** Storage object key (`org/{orgId}/{feature}/{uuid}.webp`) — persisted for private uploads + GC. */
    key: string;
    visibility: OrgMediaVisibility;
}

/**
 * Re-encode an arbitrary (already magic-byte-validated) raster buffer to a clean
 * WebP: auto-orient static images from EXIF, cap the longest edge, and DROP all
 * metadata (sharp emits no EXIF/ICC/XMP unless withMetadata() is called). This is the
 * polyglot/metadata scrubber — the output shares no bytes with the attacker's input.
 */
async function transformOrgImage(buf: Buffer, answerNow: (e: Error) => void, bounds: ImageBounds): Promise<Buffer> {
    // The header is read without sharp's own pixel limit (a header read decodes no pixels), so a picture over the bounds is
    // answered by the check below in the bounds' own words, not sharp's limit error. The header read is bounded by the same time
    // for the caller (an invalid image then); its slot is held until sharp's read settles.
    const meta = await headerWithinBound(sharp(buf, { animated: true, failOn: 'error', limitInputPixels: false }).metadata(), IMAGE_TRANSFORM_SECONDS * 1000, answerNow);
    // Reject an oversized raster from the HEADER (before the expensive full decode). For an
    // ANIMATED image loaded with { animated: true }, sharp stacks frames vertically, so
    // meta.height is ALREADY pageHeight*pages — i.e. width*height is the TOTAL decoded pixel
    // count across every frame (and limitInputPixels bounds that same strip at decode time).
    // So this single check already caps many-frame decode-amplification; do NOT multiply by
    // pages — that over-counts by a factor of pages and wrongly rejects legit animations.
    if (meta.width && meta.height && meta.width * meta.height > bounds.maxPixels) {
        throw new OverPixelBounds('Image dimensions too large');
    }
    // limitInputPixels still rejects a decode bomb at decode time (the backstop); .timeout() bounds runaway
    // processing so a single upload can't pin the shared service-role process.
    const image = sharp(buf, { animated: true, failOn: 'error', limitInputPixels: bounds.maxPixels }).timeout({ seconds: IMAGE_TRANSFORM_SECONDS });
    // rotate() (EXIF auto-orient) is unsupported/no-op on multi-frame (animated) images.
    const oriented = (meta.pages && meta.pages > 1) ? image : image.rotate();
    return oriented
        .resize(bounds.maxDimension, bounds.maxDimension, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
}

/**
 * The re-encode in its turn, each failure in the upload's own words: no room in the queue is the opaque failure (the image
 * may be fine), a buffer sharp refuses an invalid image, a header over the pixels the bounds' own words. The organisation is the
 * queue's key (its own share of the waiting places).
 */
export async function reencodeInTurn(organizationId: string, buf: Buffer, bounds: ImageBounds = ORG_IMAGE_BOUNDS): Promise<Buffer> {
    try {
        // The caller's answer settles once: at the header read's bound (the job then holds its slot on), or when the job ends.
        return await new Promise<Buffer>((answer, refuse) => {
            imageTransforms(() => transformOrgImage(buf, refuse, bounds), organizationId).then(answer, refuse);
        });
    } catch (e) {
        if (e instanceof WorkQueueFull) {
            log.warn('org media transform queue full', { organizationId, waiting: IMAGE_TRANSFORM_WAITING_MAX, waitingPerOrg: IMAGE_TRANSFORM_WAITING_PER_ORG });
            throw new Error('Upload failed', { cause: e });
        }
        // A buffer that passes the magic-byte sniff but sharp refuses to decode is
        // treated as an invalid image. The cause stays on the Error for server logs; the
        // dispatcher forwards only `.message`, so no decoder detail leaks to clients. Our
        // label and the code (an Error's name), never sharp's words.
        const raw = e !== null && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
        log.warn('org media transform failed', { organizationId, code: typeof raw === 'string' ? raw : null, ...(e instanceof Error ? { name: e.name } : {}) });
        throw new Error(e instanceof OverPixelBounds ? bounds.pixelWords : 'Unsupported or invalid image', { cause: e });
    }
}

/**
 * Validate + re-encode + upload a tenant image under `org/{orgId}/{feature}/{uuid}.webp`.
 * Fail-closed on a missing org. Returns a public URL (public bucket) or the object KEY
 * (private bucket). Throws stable, opaque messages on size/type/upload failure.
 */
export async function uploadOrgMedia(organizationId: string, feature: OrgMediaFeature, buf: Buffer, opts: OrgUploadOptions = {}): Promise<OrgUploadResult> {
    if (!organizationId) throw new Error('uploadOrgMedia: organizationId is required');
    const def = ORG_MEDIA_FEATURES[feature];
    if (!def) throw new Error('Unsupported or invalid image');
    if (feature === 'support') return uploadFrameObject(organizationId, buf, opts);
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw new Error('Unsupported or invalid image');
    if (buf.length > MAX_ORG_UPLOAD_BYTES) throw new Error('Image too large');
    if (!detectImageType(buf)) throw new Error('Unsupported or invalid image');

    const out = await reencodeInTurn(organizationId, buf);
    if (out.length > MAX_ORG_UPLOAD_BYTES) throw new Error(REENCODED_TOO_LARGE_WORDS);

    // Per-org HARD storage cap: reject if THIS object would push the org over the limit.
    // Ground-truth sum across both buckets (checked after transform so we count the actual
    // stored bytes). Protects the shared storage bill from a runaway/abusive uploader.
    const used = await getOrgStorageBytes(organizationId);
    if (used + out.length > MAX_ORG_STORAGE_BYTES) throw new Error(ORG_STORAGE_FULL_WORDS);

    // A document image names its uploader, so a save keeps a key new to the document only when it is the saver's own.
    const uploader = (DOC_MEDIA_FOLDERS as readonly string[]).includes(feature) && Number.isSafeInteger(opts.uploaderId) && (opts.uploaderId as number) > 0
        ? `${opts.uploaderId}-` : '';
    const key = `org/${organizationId}/${feature}/${uploader}${randomUUID()}.webp`;
    const { error } = await supabase.storage.from(def.bucket).upload(key, out, {
        contentType: 'image/webp',
        cacheControl: '31536000',
        upsert: false,
    });
    if (error) {
        log.error('org media upload failed', { err: error });
        throw new Error('Upload failed');
    }
    // Settled once the object is in: uploads sent at the same moment cannot see each other before they land, so the sum is read
    // again and an object that leaves the org over its cap is taken back and refused. The last of several to settle sees every
    // one still standing, so what stays is never over the cap. A settle read that fails refuses too.
    let refusal: string | null = null;
    try {
        if (await getOrgStorageBytes(organizationId) > MAX_ORG_STORAGE_BYTES) refusal = ORG_STORAGE_FULL_WORDS;
    } catch (e) {
        log.warn('org media settle read failed', { organizationId, code: (e as { statusCode?: unknown } | null)?.statusCode ?? null });
        refusal = 'Upload failed';
    }
    if (refusal !== null) {
        const undo = await supabase.storage.from(def.bucket).remove([key]);
        if (undo.error) log.warn('an upload over the cap could not be taken back; the media GC collects it', { organizationId, code: (undo.error as { statusCode?: string }).statusCode });
        throw new Error(refusal);
    }
    if (def.visibility === 'public') {
        const { data } = supabase.storage.from(def.bucket).getPublicUrl(key);
        return { url: data.publicUrl, key, visibility: 'public' };
    }
    // Private: the KEY is canonical and what the caller persists. Return a short-lived
    // signed URL too, so the editor can display the just-uploaded image immediately
    // (it is normalised back to the key on save).
    const signedUrl = await signOrgMediaUrl(organizationId, key, ORG_MEDIA_UPLOAD_PREVIEW_TTL_SECONDS);
    return { url: signedUrl, key, visibility: 'private' };
}

export interface OrgUploadOptions {
    /** The member sending a picture (`support`) or a document image: it names the key, so a filing or a save claims only its own. */
    uploaderId?: number;
    nowMs?: number;
}

/** The refusals a picture's upload words (api/orgUpload.ts maps each to its status and FRAME_WORDS). */
export const FRAME_UPLOAD_REFUSALS = { full: 'Picture storage full', limit: 'Too many pictures' } as const;

/**
 * A picture's upload. Re-encoded like every org image (EXIF and every other metadata gone), at most FRAME_MAX_BYTES after
 * it, under `org/{orgId}/support/{uploaderId}-{uuid}.webp`. Five an hour per member and the org's FRAME_ORG_CAP_BYTES, both
 * read from storage itself (several server processes share no memory): before the write, and again once the object is in,
 * because uploads sent at the same moment cannot see each other before they land. An object that is not among the member's
 * first five of the hour, or that leaves the org over its cap, is taken back and refused.
 */
async function uploadFrameObject(organizationId: string, buf: Buffer, opts: OrgUploadOptions): Promise<OrgUploadResult> {
    const uploaderId = opts.uploaderId;
    if (typeof uploaderId !== 'number' || !Number.isSafeInteger(uploaderId) || uploaderId <= 0) throw new Error('uploadOrgMedia: a picture needs its uploader');
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw new Error('Unsupported or invalid image');
    if (buf.length > MAX_FRAME_UPLOAD_BYTES) throw new Error('Image too large');
    if (!detectImageType(buf)) throw new Error('Unsupported or invalid image');
    const out = await reencodeInTurn(organizationId, buf);
    if (out.length > FRAME_MAX_BYTES) throw new Error('Image too large');

    const nowMs = opts.nowMs ?? Date.now();
    if ((await recentFrameUploads(organizationId, uploaderId, nowMs)).length >= FRAME_UPLOADS_PER_HOUR) throw new Error(FRAME_UPLOAD_REFUSALS.limit);
    if (await getOrgFrameBytes(organizationId) + out.length > FRAME_ORG_CAP_BYTES) throw new Error(FRAME_UPLOAD_REFUSALS.full);

    const key = `org/${organizationId}/${FRAME_FOLDER}/${uploaderId}-${randomUUID()}.webp`;
    const { error } = await supabase.storage.from(ORG_PRIVATE_BUCKET).upload(key, out, {
        contentType: 'image/webp',
        cacheControl: '31536000',
        upsert: false,
    });
    if (error) {
        log.error('org media upload failed', { err: error });
        throw new Error('Upload failed');
    }
    let refusal: string | null = null;
    try {
        const recent = await recentFrameUploads(organizationId, uploaderId, nowMs);
        const at = recent.findIndex((o) => o.key === key);
        if (at === -1 || at >= FRAME_UPLOADS_PER_HOUR) refusal = FRAME_UPLOAD_REFUSALS.limit;
        else if (await getOrgFrameBytes(organizationId) > FRAME_ORG_CAP_BYTES) refusal = FRAME_UPLOAD_REFUSALS.full;
    } catch (e) {
        log.warn('picture settle read failed', { err: e, organizationId });
        refusal = 'Upload failed';
    }
    if (refusal !== null) {
        const undo = await supabase.storage.from(ORG_PRIVATE_BUCKET).remove([key]);
        if (undo.error) log.warn('a refused picture could not be taken back; the media GC collects it', { organizationId, code: (undo.error as { statusCode?: string }).statusCode });
        throw new Error(refusal);
    }
    // No preview URL: the sheet holds the picture it drew. The key is what the filing names.
    return { url: null, key, visibility: 'private' };
}

/** The member's pictures of the last hour (an object of unknown age counts), oldest first by (created_at, name). */
async function recentFrameUploads(organizationId: string, uploaderId: number, nowMs: number): Promise<OrgMediaObject[]> {
    const mine = `${uploaderId}-`;
    const since = nowMs - 3_600_000;
    const all = await listFolder(ORG_PRIVATE_BUCKET, `org/${organizationId}/${FRAME_FOLDER}`, mine);
    return all
        .filter((o) => o.key.slice(o.key.lastIndexOf('/') + 1).startsWith(mine))
        .filter((o) => { const at = o.createdAt ? Date.parse(o.createdAt) : NaN; return !Number.isFinite(at) || at >= since; })
        .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.key.localeCompare(b.key));
}

/** Every picture byte an org holds: the support/ prefix alone. Throws on a storage error. */
export async function getOrgFrameBytes(organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('getOrgFrameBytes: organizationId is required');
    let total = 0;
    for (const o of await listFolder(ORG_PRIVATE_BUCKET, `org/${organizationId}/${FRAME_FOLDER}`)) total += o.size;
    return total;
}

/** One picture as stored (its size), or null when there is none at that key. Throws on a storage error. */
export async function statOrgFrame(organizationId: string, key: string): Promise<{ size: number } | null> {
    const parsed = parseFrameKey(organizationId, key);
    if (!parsed) return null;
    const hit = (await listFolder(ORG_PRIVATE_BUCKET, `org/${organizationId}/${FRAME_FOLDER}`, parsed.name)).find((o) => o.key === key);
    return hit ? { size: hit.size } : null;
}

/** Path prefix Supabase serves org-public-media bytes from. */
const ORG_PUBLIC_OBJECT_MARKER = `/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/`;
/** Path prefix Supabase mints org-media (private) signed URLs under. */
const ORG_SIGNED_OBJECT_MARKER = `/storage/v1/object/sign/${ORG_PRIVATE_BUCKET}/`;

/**
 * Resolve a stored ref (a public-bucket URL OR a raw private-bucket key) to its
 * {bucket, key}. Returns null for anything that is not one of OUR org buckets (so an
 * external image URL is never mistaken for ours) or that smells like traversal.
 * Consumed by the GC's referenced-key set — see the anchoring note above for why a
 * miss here is the expensive direction.
 */
export function orgMediaKeyFromUrl(ref: string | null | undefined): { bucket: string; key: string } | null {
    if (typeof ref !== 'string' || !ref) return null;
    // Public bucket: a `/storage/v1/object/public/org-public-media/…` URL.
    const key = keyAfterStorageMarker(ref, ORG_PUBLIC_OBJECT_MARKER);
    if (key !== null) {
        if (!key || key.includes('..')) return null;
        return { bucket: ORG_PUBLIC_BUCKET, key };
    }
    // Private bucket: a raw object key (no scheme/host), stored verbatim in the row.
    if (!ABSOLUTE_URL_RE.test(ref) && isStoredMediaKey(ref) && !ref.includes('..')) {
        return { bucket: ORG_PRIVATE_BUCKET, key: ref };
    }
    return null;
}

/**
 * Mint a short-lived signed URL for a PRIVATE-bucket object, to hand to a client that
 * has already passed the page's permission gate. Fail-closed: only signs keys inside
 * the caller's own `org/{organizationId}/` prefix (no cross-tenant signing). Returns
 * null on any guard miss or storage error.
 */
export async function signOrgMediaUrl(organizationId: string, key: string, ttlSeconds = ORG_MEDIA_SIGNED_URL_TTL_SECONDS): Promise<string | null> {
    if (!organizationId || typeof key !== 'string' || !key) return null;
    if (!ownsMediaKey(organizationId, key)) return null;
    const { data, error } = await supabase.storage.from(ORG_PRIVATE_BUCKET).createSignedUrl(key, ttlSeconds);
    if (error || !data) {
        log.warn('org media sign failed', { err: error });
        return null;
    }
    return data.signedUrl;
}

export type OrgMediaRef =
    | { kind: 'own-private'; key: string }
    | { kind: 'foreign-private' }
    | { kind: 'external' };

/**
 * Classify an image `src` from a Tiptap doc relative to a specific org. Used by the
 * private-media save-normalise (own-private → store the KEY; foreign-private → DROP;
 * external → keep) and read-sign transforms.
 *   - own-private     : a bare private key `org/{orgId}/…` OR a signed URL for org-media
 *                       inside THIS org's prefix. The returned key is what we persist.
 *   - foreign-private : a private-bucket ref (bare key or signed URL) for ANOTHER org —
 *                       must never be stored or signed (cross-tenant guard).
 *   - external        : anything else (external https image, public-bucket URL, shipped
 *                       asset path) — passes through unchanged.
 */
export function classifyOrgMediaRef(organizationId: string, ref: unknown): OrgMediaRef {
    if (!organizationId || typeof ref !== 'string' || !ref) return { kind: 'external' };
    // Signed-URL form, marker ANCHORED to the start of the path (see the note above) —
    // a string that merely CONTAINS the marker is now `external` and passes through as
    // the ordinary image URL it is, instead of being rewritten to a bare key on save.
    let key = keyAfterStorageMarker(ref, ORG_SIGNED_OBJECT_MARKER);
    if (key === null && !ABSOLUTE_URL_RE.test(ref) && isStoredMediaKey(ref)) {
        key = ref;
    }
    if (key === null) return { kind: 'external' };
    if (!ownsMediaKey(organizationId, key)) return { kind: 'foreign-private' };
    return { kind: 'own-private', key };
}

/**
 * Batch-mint signed URLs for a set of own-org private keys (one round-trip via
 * createSignedUrls). Returns a key→signedUrl map; keys outside the org prefix or that
 * fail to sign are simply absent. Used by the read path to hydrate a permitted client.
 */
export async function signOrgMediaUrls(organizationId: string, keys: string[], ttlSeconds = ORG_MEDIA_SIGNED_URL_TTL_SECONDS): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!organizationId) return out;
    const safe = [...new Set(keys)].filter(k => typeof k === 'string' && ownsMediaKey(organizationId, k));
    if (safe.length === 0) return out;
    const { data, error } = await supabase.storage.from(ORG_PRIVATE_BUCKET).createSignedUrls(safe, ttlSeconds);
    if (error || !data) {
        log.warn('org media batch sign failed', { err: error });
        return out;
    }
    for (const item of data) {
        if (item.path && item.signedUrl) out.set(item.path, item.signedUrl);
    }
    return out;
}

export interface OrgMediaObject { key: string; createdAt: string | null; size: number }

/**
 * List EVERY object under `org/{orgId}/` in a bucket, paginated. Two-level traversal
 * matching the `org/{orgId}/{feature}/{uuid}.webp` layout (feature folders → files).
 * Returns each object's full key + creation timestamp. THROWS on any storage error so
 * the GC caller can fail-safe (never delete on an incomplete/failed listing).
 */
export async function listOrgMediaObjects(bucket: string, organizationId: string, opts: { skipFolders?: readonly string[] } = {}): Promise<OrgMediaObject[]> {
    if (!organizationId) return [];
    return listFoldersIn(bucket, `org/${organizationId}`, opts);
}

/** The files of every folder in `base`. THROWS on any storage error. */
async function listFoldersIn(bucket: string, base: string, opts: { skipFolders?: readonly string[] } = {}): Promise<OrgMediaObject[]> {
    const out: OrgMediaObject[] = [];
    const { data: folders, error } = await supabase.storage.from(bucket).list(base, { limit: 1000 });
    if (error) throw error;
    for (const folder of folders || []) {
        if (folder.id) continue; // feature entries are folders (id null); a stray file here is skipped
        if (opts.skipFolders?.includes(folder.name)) continue;
        out.push(...await listFolder(bucket, `${base}/${folder.name}`));
    }
    return out;
}

/** Every file directly in one folder (a name `search` narrows it), paged to its end. THROWS on any storage error. */
async function listFolder(bucket: string, prefix: string, search?: string): Promise<OrgMediaObject[]> {
    const out: OrgMediaObject[] = [];
    let offset = 0;
    for (;;) {
        const { data: files, error } = await supabase.storage.from(bucket).list(prefix, { limit: 1000, offset, ...(search ? { search } : {}) });
        if (error) throw error;
        const batch = files || [];
        for (const f of batch) {
            if (!f.id) continue; // skip any nested folder
            const createdAt = (f as { created_at?: string | null }).created_at ?? null;
            const size = (f as { metadata?: { size?: number } | null }).metadata?.size ?? 0;
            out.push({ key: `${prefix}/${f.name}`, createdAt, size });
        }
        offset += batch.length;
        if (batch.length < 1000) return out;
    }
}

/**
 * Total bytes an org currently occupies across BOTH media buckets — the ground-truth sum
 * of stored object sizes under `org/{orgId}/`. Fail-CLOSED on a missing org. Reuses the
 * same paginated listing as the GC, so it reflects exactly what is stored (no drifting
 * counter to maintain). O(objects) per call — fine at admin-upload frequency. The pictures
 * (support/) are left out: they have their own cap (FRAME_ORG_CAP_BYTES, getOrgFrameBytes).
 */
export async function getOrgStorageBytes(organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('getOrgStorageBytes: organizationId is required');
    let total = 0;
    for (const bucket of [ORG_PUBLIC_BUCKET, ORG_PRIVATE_BUCKET]) {
        for (const o of await listOrgMediaObjects(bucket, organizationId, { skipFolders: [FRAME_FOLDER] })) total += o.size;
        // Pictures 15.x saved have a folder of their own, and take the same room.
        if (ownsMediaKey(organizationId, 'media/')) for (const o of await listFoldersIn(bucket, 'media')) total += o.size;
    }
    return total;
}

/**
 * Best-effort purge of ALL media under `org/{orgId}/` in BOTH buckets. Storage objects
 * are NOT covered by the organizations FK cascade, so this MUST run on org deletion or
 * the org's uploads orphan forever. Never throws.
 */
export async function purgeOrgMediaPrefix(organizationId: string): Promise<void> {
    if (!organizationId) return;
    for (const bucket of [ORG_PUBLIC_BUCKET, ORG_PRIVATE_BUCKET]) {
        try {
            const keys = (await listOrgMediaObjects(bucket, organizationId)).map(o => o.key);
            for (let i = 0; i < keys.length; i += 1000) {
                const { error } = await supabase.storage.from(bucket).remove(keys.slice(i, i + 1000));
                if (error) log.warn('org media purge batch failed', { err: error, organizationId, bucket });
            }
        } catch (e) {
            log.warn('org media purge failed', { err: e, organizationId, bucket });
        }
    }
}
