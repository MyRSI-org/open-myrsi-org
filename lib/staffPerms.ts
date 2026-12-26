import { permissionSatisfied } from './permissionImplications.js';

/**
 * "Holds at least one staff capability" — i.e. is org PERSONNEL rather than one of
 * the org's external customers. Mostly read perms, plus the optional-module staff
 * capabilities at the end of the list.
 *
 * This is the discriminator that separates an org's STAFF (Member / Dispatcher /
 * Admin / any custom role with a view perm) from its CLIENTS — the external
 * customers who only ever raise service requests. It is deliberately a permission
 * set and NOT a role/tier test:
 *
 *   - `inferUserRoleTier` (lib/db/mappers.ts) resolves a role by NAME before any
 *     permission is consulted, so a permission-less custom role called "Recruit"
 *     would escape a Client-tier denial, while a legitimate read-only custom role
 *     falls THROUGH to UserRole.Client (its unconditional fallback) and would lose
 *     the whole org-config bundle. Both directions are wrong.
 *
 * A permission set answers the question that actually matters — "can this caller
 * render any of this?" — and a Client fails it by construction: CLIENT_DEFAULT_PERMS
 * (lib/clientRolePermissions.ts) is provably disjoint from this list, and the Client
 * system role is permission-locked against grants (api/actions/admin.ts) with a
 * repair-time strip in lib/db/system.ts.
 *
 * SUPERSET INVARIANT: this must contain every entry of STAFF_JOIN_PERMS
 * (contexts/DataCoreContext.tsx) — the split the realtime layer already trusts to
 * decide staff-channel membership. tests/realtimeChannelParity.test.ts asserts
 * STAFF_JOIN_PERMS ⊆ STAFF_VIEW_PERMS so the two cannot drift.
 *
 * Kept deliberately GENEROUS. Over-narrowing here is the dangerous direction: it
 * silently empties clearance/marker/unit dropdowns for real staff on custom roles
 * (an "Ops Lead" with operations:manage but no user:view:roster, a wiki editor with
 * no intel:view). Under-narrowing costs a Client some reference taxonomy; the data
 * that actually matters is gated by its own perm elsewhere.
 */
export const STAFF_VIEW_PERMS: readonly string[] = [
    // --- STAFF_JOIN_PERMS (realtime staff channel) — keep in sync, superset only ---
    'operations:view', 'intel:view', 'intel:view:clearance', 'warrant:view',
    'hr:view', 'fleet:view', 'wiki:view', 'gov:view', 'alliance:view',
    'finance:view', 'qm:view', 'warehouse:view', 'academy:instruct',
    // --- Staff capabilities that are not realtime-channel-joining but still mark
    // the caller as internal personnel rather than a customer ---
    'user:view:roster',   // Member default; the roster/org-chart reader
    'user:toggle_duty',   // Member default; only personnel go on duty
    'radio:manage',       // Dispatcher default
    'comms:manage',       // Manages comms (radio:manage is its alias); the system Admin holds it (016)
    'admin:access',       // Admin console
    // Request HANDLING (not request:create, which is the Client's own entitlement).
    // These are here for two independent reasons:
    //  1. Nav-visible surfaces that render the taxonomy. Sidebar gates the Dispatch
    //     Console on request:dispatch alone, and DispatchCenterView reads the duty
    //     roster + radioChannels; TriageRequestModal needs `members` to pick a lead.
    //     A custom dispatcher role holding only these would reach a console with no
    //     units, no channels and no selectable responder.
    //  2. They are exactly the permissions inferUserRoleTier (lib/db/mappers.ts)
    //     uses to reach Dispatcher/Member tier. Anything that infers "not a Client"
    //     there but fails this list would be staff by one definition and a customer
    //     by the other — which is how the EAM/system-broadcast receive gate came to
    //     deny real personnel.
    'request:dispatch', 'request:triage', 'request:accept',
    'request:manage_responders', 'request:set_lead',
    // Sidebar admits the Intel section on intel:view OR intel:create, and the
    // create modals render the clearance + caveat dropdowns from securityClearances
    // and limitingMarkers. Without this, an intel author on a create-only custom
    // role gets empty dropdowns and files every report unclassified.
    'intel:create',
] as const;
// DO NOT add optional-module staff capabilities (blueprint:craft, …) to this list
// as a matter of course. Anything on this list makes its holder "staff", which
// includes minting a LiveKit token for the org's staff radio channels (lib/radio.ts).
// The system Client role IS permission-locked on the tenant write path
// (updateRolePermissions, lib/db/system.ts) so a new grant is refused — but that
// lock landed after the fact and does not cover the seeder, repairDatabase, the
// portal audit, direct SQL, or an org whose Client role drifted before it existed.
// Personnel-vs-customer for the module DENIAL gates is therefore answered by the
// system Client ROLE ID instead (isClientCaller, lib/db/common.ts), which is
// rename-proof and unaffected by any stray grant.
//
// 'academy:instruct' IS on the list, and is the deliberate exception. The entry it
// replaced was 'academy:view', which carries the identical mis-grant risk and is the
// likelier mistake of the two ("let clients see the courses"). Two things force it:
//
//   1. STAFF_JOIN_PERMS ⊆ STAFF_VIEW_PERMS is a hard invariant
//      (tests/readPermParity.test.ts), and the academy staff channel now joins on
//      academy:instruct — because that is the permission the academy staff BUNDLE
//      requires (SUBSET_REQUIRED_PERMISSION in api/query.ts). Join perm follows read
//      perm, or a member receives events for a refetch the server refuses.
//   2. academy:view became the MEMBER BASELINE under the academy ladder
//      (lib/permissionImplications.ts) and is granted to every non-Client role. A
//      permission every member holds cannot discriminate staff from customers — it
//      would make this whole list trivially true for everyone.
//
// So the swap narrows the discriminator rather than widening it — academy:view is
// the likelier mis-grant of the two, and it is the one being removed. The flat Client
// denials (CLIENT_DENIED_NAMESPACES, SUBSET_DENIED_TO_CLIENTS) are keyed on the role
// id and deliberately run ABOVE every permission gate regardless.

/**
 * True when the caller holds ANY staff read capability, i.e. is org personnel
 * rather than a client. `permissions` is the server-resolved array off the user
 * row — never a client-supplied value.
 */
export function hasAnyStaffViewPerm(permissions: string[] | undefined | null): boolean {
    if (!permissions || permissions.length === 0) return false;
    // Ladder-aware, so this agrees with every other gate: callerHasSubsetPermission
    // (api/query.ts) evaluates the STAFF_VIEW_PERMS bundle slice through
    // permissionSatisfied, and if this function answered a stricter question the same
    // caller would keep the org taxonomy on one code path and lose it on the other,
    // inside one request. The only behavioural delta is academy:manage counting as
    // staff via the academy:instruct entry — which is what every other gate in this
    // change already concludes. (intel:view and intel:view:clearance are both listed
    // literally above, so the intel synonym changes nothing here.)
    return STAFF_VIEW_PERMS.some((p) => permissionSatisfied(permissions, p));
}
