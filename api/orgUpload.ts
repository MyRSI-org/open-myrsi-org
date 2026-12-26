// Tenant image-upload endpoint (POST /api/org/upload?for=<feature>).
//
// Served OUTSIDE the RPC dispatcher because it takes raw image bytes, not a JSON
// action. It re-implements the same security spine: resolve tenant context (fail
// closed) → strict same-origin → authenticate the tenant session → feature allowlist
// → optional-module feature gate → Client-tier namespace denial → write-parity
// permission gate (with the org-owner bypass) → per-user throttle → magic-byte +
// sharp re-encode via uploadOrgMedia → ids-only success log. Public features return a
// public URL; private (wiki/gov) features return the object KEY.
//
// The two namespace-level gates are enforced with the DISPATCHER'S OWN registries
// (OPTIONAL_FEATURE_NAMESPACES / CLIENT_DENIED_NAMESPACES imported from services.ts),
// not copies, so this third copy of the spine cannot drift from the other two — see
// FEATURE_NAMESPACE in orgUploadPerms.ts and tests/orgUploadGates.test.ts.

import { Request, Response } from 'express';
import { resolveContext } from '../lib/context.js';
import { authenticateTenantRequest, checkSameOrigin } from './tenantAuth.js';
import { FEATURE_UPLOAD_PERMS, FEATURE_NAMESPACE } from './orgUploadPerms.js';
import { OPTIONAL_FEATURE_NAMESPACES, CLIENT_DENIED_NAMESPACES } from './services.js';
import { isModuleOn, isGovernmentEnabled, isClientCallerFailClosed, getOrgEnforcement } from '../lib/db.js';
import { isOrgMediaFeature, uploadOrgMedia, DOC_MEDIA_FOLDERS, FRAME_UPLOAD_REFUSALS, ORG_MEDIA_MAX_PIXELS, PLATFORM_MEDIA_PIXELS_WORDS, REENCODED_TOO_LARGE_WORDS } from '../lib/storage.js';
import { FRAME_WORDS } from '../lib/support/frames.js';
import { createRateLimiter } from '../lib/authRateLimit.js';
import { readUploadBody } from '../lib/uploadBody.js';
import { getClientIp } from '../lib/clientIp.js';
import { securityAudit } from '../lib/audit.js';
import { log as baseLog } from '../lib/log.js';
import { permissionSatisfied } from '../lib/permissionImplications.js';
import { holdsSeatPower, SEAT_POWER_WORDS, type SeatPower } from '../lib/db/government/seatAuthority.js';
import { MAX_FRAME_UPLOAD_BYTES, MAX_ORG_STORAGE_BYTES, MAX_ORG_UPLOAD_BYTES, type OrgMediaFeature } from '../lib/storage.js';
import { sizeWords } from '../lib/uploadLimits.js';

/** The Alliances profile upload, retired: Identity's logo and banner use `branding` and `public-page`. */
const RETIRED_ALLIANCE_UPLOAD = 'alliance';
export const RETIRED_ALLIANCE_UPLOAD_WORDS = 'Profile images are set in Admin console › Branding now. Reload the page.';

const log = baseLog.child({ module: 'api.orgUpload' });

/** Upload targets whose write is decided by a live government seat, not a permission. */
export const UPLOAD_SEAT_POWER: Readonly<Partial<Record<OrgMediaFeature, SeatPower>>> = Object.freeze({
    legislation: 'propose',
});


// Per-USER upload throttle, on top of the per-IP express limiter on the route. The IP
// limiter caps each source address; this caps the identity, so a member behind
// rotating IPs can't flood Storage. Pruned from server.ts's 60s cleanup interval.
const UPLOAD_PER_USER_MAX = 30;
const orgUploadUserLimiter = createRateLimiter({ windowMs: 60_000, max: UPLOAD_PER_USER_MAX, maxBuckets: 50_000 });
export function pruneOrgUploadBuckets(now: number = Date.now()): number {
    return orgUploadUserLimiter.prune(now);
}

/** How many pictures of one member are taken in at the same time: each is held in memory and drawn again. */
const UPLOADS_AT_ONCE = 3;
const uploadsGoing = new Map<number, number>();
function endUpload(userId: number): void {
    const left = (uploadsGoing.get(userId) ?? 1) - 1;
    if (left > 0) uploadsGoing.set(userId, left);
    else uploadsGoing.delete(userId);
}

export default async function orgUploadHandler(req: Request, res: Response): Promise<void> {
    const actorIp = getClientIp(req);

    // Must be an ACTIVE tenant. A non-tenant host, unknown slug, missing org, or a
    // suspended org has no upload surface — fail closed (and reveal nothing pre-auth).
    const ctx = await resolveContext(req);
    if (ctx.type !== 'TENANT' || !ctx.organizationId || ctx.suspended) {
        res.status(404).json({ message: 'Not found' });
        return;
    }

    // Strict same-origin CSRF check (tenant subdomain → itself only; never manage./apex).
    const originErr = checkSameOrigin(req);
    if (originErr) {
        securityAudit({ event: 'upload.origin.denied', outcome: 'denied', actorIp, action: 'org:upload', organizationId: ctx.organizationId });
        res.status(403).json({ message: 'Forbidden: cross-site request blocked' });
        return;
    }

    // Authenticate against the tenant context (same invariants + audit events as the
    // RPC dispatcher: token → user → session-revocation → tenant isolation).
    const auth = await authenticateTenantRequest(req, ctx, { auditAction: 'org:upload' });
    if (!auth.ok) {
        res.status(auth.status).json(auth.body);
        return;
    }
    const user = auth.user;

    // POST-GRACE READ-ONLY LOCK — an upload is a write, so it is refused
    // exactly as the dispatcher refuses a write while the org is locked (same
    // verdict source, same codes; no exemption exists for media). The suspended
    // case never reaches here: ctx.suspended 404s pre-auth above. A failed
    // enforcement read refuses as a retryable fault, never as a lock.
    let enforcement;
    try {
        enforcement = await getOrgEnforcement(ctx.organizationId);
    } catch {
        res.status(503).json({ success: false, code: 'ENFORCEMENT_CHECK_UNAVAILABLE', message: 'Unable to verify organization status. Please try again.' });
        return;
    }
    if (enforcement.locked) {
        securityAudit({ event: 'authz.org_locked.denied', outcome: 'denied', actorUserId: user.id, actorIp, action: 'org:upload', organizationId: ctx.organizationId });
        res.status(403).json({
            success: false,
            code: 'ORG_LOCKED',
            graceEndedAt: enforcement.lockedSince,
            message: 'This organization is over its plan member limit and is read-only until an administrator reduces the member count or upgrades the plan.',
        });
        return;
    }

    // Feature allowlist. An unknown/absent `?for=` is a 404 (no such upload surface). The retired Alliances profile upload
    // answers 410 in words first, before a byte of the body is read.
    const feature = typeof req.query.for === 'string' ? req.query.for : '';
    if (feature === RETIRED_ALLIANCE_UPLOAD) {
        res.status(410).json({ success: false, code: 'UPLOAD_RETIRED', message: RETIRED_ALLIANCE_UPLOAD_WORDS });
        return;
    }
    if (!isOrgMediaFeature(feature)) {
        res.status(404).json({ message: 'Unknown upload target' });
        return;
    }

    // The namespace this upload target belongs to — the key both gates below share
    // with the dispatcher (see FEATURE_NAMESPACE).
    const namespace = FEATURE_NAMESPACE[feature];

    // OPTIONAL-MODULE FEATURE GATE — the same registry, helpers and message the
    // dispatcher gates WRITES with, and api/query.ts gates READS with. A module the
    // org has toggled OFF has no upload surface either: without this an Admin (who
    // holds every permission) or the owner could push files into a disabled module's
    // bucket, burning the org's storage quota on media the dispatcher would then
    // refuse to attach to anything. Deliberately NO org-owner bypass — the
    // dispatcher's feature gate has none either; the owner re-enables the module
    // first (admin:update_features / the gov: exempt action) and then uploads.
    const featureGate = OPTIONAL_FEATURE_NAMESPACES[namespace];
    if (featureGate) {
        // isModuleOn, not hasFeature: wiki and alliance uploads belong to DEFAULT-ON
        // modules, which hasFeature would read as OFF for every org whose `features` is
        // still `{}`.
        const enabled = featureGate.source === 'government'
            ? await isGovernmentEnabled(ctx.organizationId)
            : await isModuleOn(ctx.organizationId, featureGate.feature);
        if (!enabled) {
            log.warn('upload target feature-disabled', { organizationId: ctx.organizationId, userId: user.id, feature, module: featureGate.feature });
            res.status(403).json({ message: `${featureGate.label} is not enabled for this organization.` });
            return;
        }
    }

    // CLIENT-TIER NAMESPACE DENIAL — the third half of the boundary pinned by
    // tests/academyClientGate.test.ts (dispatcher CLIENT_DENIED_NAMESPACES + query
    // SUBSET_DENIED_TO_CLIENTS). Keyed on the system Client ROLE (isClientCaller),
    // not a permission and not the name-derived tier: the Academy namespace is partly
    // `user:manage:self`-mapped, and until the Client role was locked an org could
    // hand academy:instruct to it from the Roles UI — which on THIS endpoint bought a
    // client a public-read URL in the org's media bucket. Runs after the feature gate and
    // before the permission gate, exactly as in the dispatcher, and emits the SAME
    // event name so the abuse detector sees one signal across all three surfaces.
    // Fails closed, as the dispatcher does: an org whose Client role cannot be placed refuses everyone here.
    if (CLIENT_DENIED_NAMESPACES.includes(namespace) && await isClientCallerFailClosed(ctx.organizationId, user)) {
        securityAudit({ event: 'authz.client_namespace.denied', outcome: 'denied', actorUserId: user.id, actorIp, action: `org:upload:${feature}`, organizationId: ctx.organizationId });
        res.status(403).json({ message: 'This area is not available to clients.' });
        return;
    }

    // Write-parity permission gate (any-of when a feature spans create/edit perms), as the dispatcher's: no org-owner bypass.
    const required = FEATURE_UPLOAD_PERMS[feature];
    const requiredPerms = Array.isArray(required) ? required : [required];
    const userPerms = Array.isArray(user.permissions) ? user.permissions : [];
    // permissionSatisfied, not a bare includes(): FEATURE_UPLOAD_PERMS.academy asks for academy:instruct, and under the
    // academy ladder a Learning Manager holding only academy:manage satisfies it — the same answer the dispatcher and
    // the read gate give. 'user:manage:self' is the dispatcher's pseudo-perm for "any authenticated session": it is
    // satisfied by the session itself, exactly as the dispatcher reads it, never by a role's grants.
    const sessionOnly = requiredPerms.includes('user:manage:self');
    const permitted = sessionOnly || requiredPerms.some(p => permissionSatisfied(userPerms, p));
    if (!permitted) {
        securityAudit({ event: 'authz.upload.denied', outcome: 'denied', actorUserId: user.id, actorIp, action: `org:upload:${feature}`, organizationId: ctx.organizationId });
        res.status(403).json({ message: 'Forbidden: you do not have permission to upload here.' });
        return;
    }

    // A bill's images are uploaded by someone who can write a bill — a live seat that can propose, decided by the same
    // seat read the bill writers use. The write-parity permission above (gov:view) is the floor; this is the decision.
    // A read that fails refuses.
    const seatPower = UPLOAD_SEAT_POWER[feature];
    if (seatPower) {
        let holds = false;
        try {
            holds = await holdsSeatPower(ctx.organizationId, user.id, seatPower);
        } catch (err) {
            log.warn('upload seat check failed', { organizationId: ctx.organizationId, userId: user.id, feature, err });
        }
        if (!holds) {
            securityAudit({ event: 'authz.upload.denied', outcome: 'denied', actorUserId: user.id, actorIp, action: `org:upload:${feature}`, organizationId: ctx.organizationId });
            res.status(403).json({ message: SEAT_POWER_WORDS[seatPower] });
            return;
        }
    }

    // Per-user throttle (the route already applies a per-IP limiter).
    const limit = orgUploadUserLimiter.check(`u:${user.id}`);
    if (!limit.ok) {
        res.setHeader('Retry-After', String(limit.retryAfter));
        res.status(429).json({ message: 'Too many uploads. Please slow down and try again shortly.' });
        return;
    }

    const going = uploadsGoing.get(user.id) ?? 0;
    if (going >= UPLOADS_AT_ONCE) {
        res.setHeader('Retry-After', '5');
        res.status(429).json({ message: `You are already uploading ${UPLOADS_AT_ONCE} images. Wait until one is done, then try again.` });
        return;
    }
    uploadsGoing.set(user.id, going + 1);
    try {
        await takeImage(req, res, { organizationId: ctx.organizationId }, user, feature);
    } finally {
        endUpload(user.id);
    }
}

/** The image itself, once it is known that this member may put it here. */
async function takeImage(req: Request, res: Response, ctx: { organizationId: string }, user: { id: number }, feature: OrgMediaFeature): Promise<void> {
    // Everything before this is decided before a byte of the picture is held (lib/uploadBody.ts).
    const tooLarge = () => { res.status(413).json({ message: feature === 'support' ? FRAME_WORDS.tooLarge : `That image is over ${sizeWords(MAX_ORG_UPLOAD_BYTES)}. Shrink it and try again.` }); };
    const sent = await readUploadBody(req, res, `${feature === 'support' ? MAX_FRAME_UPLOAD_BYTES : MAX_ORG_UPLOAD_BYTES}b`);
    if (sent.kind === 'too_large') return tooLarge();
    if (sent.kind !== 'bytes') {
        res.status(400).json({ message: 'Empty or invalid image body' });
        return;
    }
    const buf = sent.bytes;

    try {
        // A picture's or a document image's key names its uploader (lib/storage.ts), so a filing or a save claims only its own member's.
        const named = feature === 'support' || (DOC_MEDIA_FOLDERS as readonly string[]).includes(feature);
        const result = await uploadOrgMedia(ctx.organizationId, feature, buf, named ? { uploaderId: user.id } : {});
        // Ids-only success record.
        log.info('org media uploaded', { organizationId: ctx.organizationId, userId: user.id, feature, bytes: buf.length, key: result.key });
        res.setHeader('Cache-Control', 'no-store');
        // Public features → { url } to store; private (wiki/gov) → { key } (signed on read).
        res.status(200).json({ success: true, url: result.url, key: result.key, visibility: result.visibility });
    } catch (e) {
        const msg = e instanceof Error ? e.message : '';
        // A picture refused says why in the sheet's own words; the report still goes without it (FRAME_WORDS).
        if (feature === 'support' && msg === FRAME_UPLOAD_REFUSALS.full) {
            res.status(507).json({ message: FRAME_WORDS.capFull });
            return;
        }
        if (feature === 'support' && msg === FRAME_UPLOAD_REFUSALS.limit) {
            res.status(429).json({ message: FRAME_WORDS.uploadLimit });
            return;
        }
        if (msg === 'Image too large') return tooLarge();
        // A picture over the pixel bound, and one whose re-encode outgrows the cap, each in its own words.
        if (msg === PLATFORM_MEDIA_PIXELS_WORDS) {
            res.status(413).json({ message: `Image dimensions too large (max ${ORG_MEDIA_MAX_PIXELS / 1_000_000} megapixels).` });
            return;
        }
        if (msg === REENCODED_TOO_LARGE_WORDS) {
            res.status(413).json({ message: `That image is over ${sizeWords(MAX_ORG_UPLOAD_BYTES)} once converted. Try a smaller one.` });
            return;
        }
        if (msg === 'Unsupported or invalid image') {
            res.status(415).json({ message: 'Unsupported image type. Use PNG, JPEG, WEBP, GIF, or AVIF.' });
            return;
        }
        if (msg === 'Organization storage limit reached') {
            res.status(507).json({ message: `Uploaded images take up all the ${sizeWords(MAX_ORG_STORAGE_BYTES)} set aside for them. Remove some, or paste an address instead.` });
            return;
        }
        log.error('org media upload failed', { err: e, organizationId: ctx.organizationId });
        res.status(500).json({ message: 'Upload failed' });
    }
}
