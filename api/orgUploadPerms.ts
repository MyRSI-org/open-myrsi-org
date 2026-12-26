// Write-parity permission map for tenant image uploads.
//
// Each upload feature is gated by the SAME permission that gates that feature's
// existing write RPC in api/services.ts `fullPermissionMap`. Rationale: a member who
// cannot create/update a resource has no legitimate reason to upload media for it, and
// letting them would be an unmetered storage-abuse vector. The org-owner bypass still
// applies (owners skip the perm gate, exactly as in the dispatcher).
//
// tests/orgUploadPermParity.test.ts locks each value to `fullPermissionMap[<the write
// action>]`, so if a feature's write perm is ever changed, the test fails until this
// map is updated in lockstep (mirrors the permissionMapCoverage discipline).

import type { OrgMediaFeature } from '../lib/storage.js';

// A feature maps to ONE perm, or (any-of) an array — the uploader needs at least one.
// `wiki` is any-of because creating a page (wiki:add_page) and editing one/home
// (wiki:edit_page) are DIFFERENT perms, and the upload happens on file-pick before the
// server can tell which; a contributor with only add_page must still be able to upload.
export const FEATURE_UPLOAD_PERMS: Record<OrgMediaFeature, string | string[]> = {
    branding: 'admin:config:branding',
    'site-metadata': 'admin:config:metadata',
    'public-page': 'admin:config:branding',
    'hero-card': 'admin:config:branding',
    rank: 'admin:config:ranks',
    unit: 'admin:config:units',
    specialization: 'admin:config:specializations',
    certification: 'admin:config:certifications',
    commendation: 'admin:config:commendations',
    quartermaster: 'qm:admin',
    wiki: ['wiki:edit_page', 'wiki:add_page'],
    government: 'gov:admin',
    // The bill writers sit on gov:view and decide by the live seat; orgUpload.ts holds a legislation upload to a live
    // seat that can propose (UPLOAD_SEAT_POWER), so the gate stays as narrow as the write it feeds.
    legislation: 'gov:view',
    academy: 'academy:instruct',
    // A report's picture. Any member, the Client too, for their own report: the filing's own pseudo-perm; lib/storage.ts
    // holds it to five an hour per member and the org's picture cap.
    support: 'user:manage:self',
};

/**
 * Upload feature → the RPC action NAMESPACE that owns it (the prefix
 * api/services.ts keys its namespace-level boundaries on).
 *
 * POST /api/org/upload is the third copy of the security spine (alongside the
 * /api/services dispatcher and api/query.ts), and TWO of the dispatcher's gates are
 * namespace-scoped rather than action-scoped:
 *   - OPTIONAL_FEATURE_NAMESPACES — the optional-module toggle. A module the org has
 *     switched OFF must have no upload surface either, or a member can push files into
 *     a module the org cannot see, for a write the dispatcher would then refuse.
 *   - CLIENT_DENIED_NAMESPACES — the flat Client-tier refusal (Academy). The upload
 *     endpoint had no `role` reference at all, so an org that handed academy:instruct
 *     to its Client role let a client upload and get back a PUBLIC-read URL.
 *
 * api/orgUpload.ts IMPORTS both registries from api/services.ts rather than copying
 * them, so the three surfaces cannot disagree about which module owns a namespace, and
 * a denial produces the identical client message + audit event on all three. The only
 * new fact is this map: which namespace each upload target belongs to.
 *
 * INVARIANT: every value is the namespace prefix of that feature's FEATURE_WRITE_ACTION
 * below — the upload rides the same namespace as the write it exists to feed.
 * tests/orgUploadGates.test.ts pins that, so a new upload feature cannot land in a
 * gated namespace without inheriting the gate.
 */
export const FEATURE_NAMESPACE: Record<OrgMediaFeature, string> = {
    branding: 'admin:',
    'site-metadata': 'admin:',
    'public-page': 'admin:',
    'hero-card': 'admin:',
    rank: 'admin:',
    unit: 'admin:',
    specialization: 'admin:',
    certification: 'admin:',
    commendation: 'admin:',
    quartermaster: 'qm:',
    wiki: 'wiki:',
    government: 'gov:',
    legislation: 'gov:',
    academy: 'academy:',
    support: 'support:',
};

/**
 * The representative write RPC action whose permission each feature must match. Used
 * by the parity tests to detect drift between FEATURE_UPLOAD_PERMS and
 * fullPermissionMap, and (via its prefix) between FEATURE_NAMESPACE and the namespace
 * the write actually lives in. Kept beside the maps so all three move together.
 */
export const FEATURE_WRITE_ACTION: Record<OrgMediaFeature, string | string[]> = {
    branding: 'admin:update_branding_config',
    'site-metadata': 'admin:update_opengraph_config',
    'public-page': 'admin:update_public_page_config',
    'hero-card': 'admin:update_hero_config',
    rank: 'admin:update_rank',
    unit: 'admin:update_unit',
    specialization: 'admin:update_specialization',
    certification: 'admin:update_certification',
    commendation: 'admin:update_commendation',
    quartermaster: 'qm:update_catalog_item',
    wiki: ['wiki:update_page', 'wiki:create_page'],
    government: 'gov:update_constitution',
    legislation: 'gov:update_legislation',
    academy: 'academy:update_course',
    support: 'support:file_report',
};
