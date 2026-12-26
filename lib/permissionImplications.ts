/**
 * Permission implications — "holding X also satisfies a requirement for Y".
 *
 * Most permissions in this app are flat and independent: a gate asks for one
 * string and the caller either holds it or does not. Two families are not flat,
 * and both used to be expressed as a hand-written `||` at each gate:
 *
 *   - `intel:view:clearance` is a strictly stronger intel read than `intel:view`,
 *     so a holder must pass an `intel:view` gate. This was duplicated as an
 *     inline compare in api/services.ts and api/query.ts.
 *   - The Academy is a LADDER, not three independent capabilities:
 *       academy:view      the member baseline — browse the catalogue, enrol,
 *                         work through your own courses ("My Academy")
 *       academy:instruct  everything above, plus authoring courses and running
 *                         sessions and rosters (the staff surfaces)
 *       academy:manage    everything above, plus approving courses and certifying
 *                         results — the Learning Manager
 *     A Learning Manager who was not ALSO granted the two rungs below would have
 *     been refused the staff bundle and the whole member surface, because every
 *     gate is a single-string `includes()`.
 *
 * Expressing this once, here, is what stops the copies drifting: an implication
 * that exists at the dispatcher but not at the read gate is a caller who can
 * write something they cannot then read back.
 *
 * DIRECTION: keys are the REQUIRED permission; values are the other permissions
 * that also satisfy it. Read an entry as "a gate asking for KEY is also satisfied
 * by any of VALUES". Implications are applied one level deep and are pre-expanded
 * here — `academy:view` lists `academy:manage` explicitly rather than relying on a
 * transitive walk through `academy:instruct`, so the lookup stays a flat, cheap,
 * obviously-terminating check with no cycle risk.
 *
 * This is a CONVENIENCE for gates, never a grant: nothing here writes to
 * `role_permissions`, and the roster/Roles UI still shows exactly what an org
 * actually granted. Widening an entry widens every gate at once — treat an edit
 * here as a security change. tests/permissionImplications.test.ts pins the shape
 * and asserts every gate consults this table rather than re-implementing it.
 */
export const PERMISSION_SATISFIED_BY: Readonly<Record<string, readonly string[]>> = {
    // Intel: the legacy intel:view:clearance and intel:verify both read Intelligence. Neither reads above its clearance: the
    // clearance bypass is intel:manage's alone, an exact grant (lib/intelAccess.ts), so nothing here reaches it. Manage
    // includes Verify: a role holding intel:manage sees and works the review queue without intel:verify ticked.
    // Pre-expanded, so intel:manage reads Intelligence too (it satisfies intel:verify, which reads it).
    'intel:view': ['intel:view:clearance', 'intel:verify', 'intel:manage'],
    'intel:verify': ['intel:manage'],
    // Academy ladder (pre-expanded, highest rungs last).
    'academy:view': ['academy:instruct', 'academy:manage'],
    'academy:instruct': ['academy:manage'],
    // HR ladder. hr:manager and hr:admin sit ABOVE hr:recruiter: running
    // recruitment cases is the baseline staff capability, and managing or
    // administering HR subsumes it.
    //
    // The data layer already assumed this in three places — canReadHRCaseFiles, the
    // interviewer/officer eligibility scopes, and the case-file staff query all test
    // `['hr:recruiter','hr:manager','hr:admin'].some(...)` — while the DISPATCHER
    // asked for the single string 'hr:recruiter'. A manager- or admin-only role
    // therefore passed the client's HR_CASE_FILE_PERMS gate, fired the RPC, ate a 403
    // into a swallowed catch, and got an empty pane plus a FALSE
    // authz.permission_denied audit record — a genuine denial and a UI bug indexed
    // under the same event.
    //
    // This is a WIDENING, and deliberately so: it widens all ten hr:recruiter gates
    // at once, which is the answer to "is HR a ladder" applied consistently rather
    // than ten times by hand. hr:view stays outside it — that is a seeded Member
    // default for self-service career management, not a staff rung.
    'hr:recruiter': ['hr:manager', 'hr:admin'],
    // The rung above it. The seeded descriptions read as a clean ladder — 'View HR
    // Dashboard' < 'Manage Recruitment Cases' < 'Manage HR Department' < 'Full HR
    // Administration' (lib/db/system.ts) — and three client gates already assumed
    // hr:admin subsumes hr:manager while the server did not, which is the same
    // show-and-refuse drift the recruiter rung was added to remove.
    //
    // hr:manage:positions ('Manage Job Roles') is deliberately NOT here. It is a
    // separately grantable capability over job-role DEFINITIONS rather than a rung of
    // the case-file ladder, so an org that withheld it meant to withhold it; the client
    // gate was narrowed to match instead.
    'hr:manager': ['hr:admin'],
    // Places. The org's places left the stores switch and got their own two permissions, but
    // no role was re-granted anything: the stores permissions that ALREADY reached places
    // keep reaching them. Viewing places was qm:view / warehouse:view (the location lists);
    // managing them was qm:manage / warehouse:manage (the create, rename and delete actions).
    // Pre-expanded: the view entry lists the manage rung's satisfiers too.
    //
    // One small widening, recorded: a custom role holding qm:manage or warehouse:manage WITHOUT
    // the matching *:view could not read the location list before and can read places now.
    // qm:admin / warehouse:admin stay out — adding them would widen who may archive a place. A
    // switched-off module's permission still satisfies these.
    'org:places:view': ['org:places:manage', 'qm:view', 'qm:manage', 'warehouse:view', 'warehouse:manage'],
    'org:places:manage': ['qm:manage', 'warehouse:manage'],
    // Comms. `comms:manage` is the gate of the Dispatch comms board's org-wide scope and of every comms
    // writer, with `radio:manage` as its alias: a role that manages radio manages comms, so no org
    // re-audits its roles and nobody's access changes. One direction only: comms:manage does not satisfy
    // a radio:manage gate, and no server gate asks for radio:manage now.
    'comms:manage': ['radio:manage'],
    // Fleet: every fleet officer reads the register. Fleet staff's pages sit on fleet:manage, the register on fleet:view
    // — a role granted fleet:manage without fleet:view reaches both (one small widening, recorded: before, such a role
    // could manage groups it could not read). One direction only; fleet:manage_own (the member's hangar) is neither's
    // rung.
    'fleet:view': ['fleet:manage'],
    // Alliances: reading the console needs alliance:view, which anyone who can manage or sign also has. One direction only,
    // and one rung: sign does NOT satisfy a manage gate (a signer whose role lacks manage is refused the manage acts), and
    // neither reaches back down to give view's holders anything.
    'alliance:view': ['alliance:manage', 'alliance:sign'],
    // Government: a permission to run part of Government reads Government. Every Government screen and read asks gov:view, so
    // a custom role granted gov:admin, gov:manage or gov:electoral_officer without it had a console page that could not read
    // and two permissions that did nothing. gov:view is a seeded Member default, so nothing sensitive widens. One direction,
    // one rung: gov:view climbs to none of them, none of them to another, gov:participate and the retired
    // gov:elected_official / gov:issue_orders reach nothing here; all three are never office-grantable.
    'gov:view': ['gov:admin', 'gov:manage', 'gov:electoral_officer'],
};

/**
 * True when `held` satisfies `required`, directly or by implication.
 * `held` is always the server-resolved permission array off the user row (or the
 * session copy of it on the client) — never a client-supplied value.
 */
export function permissionSatisfied(held: readonly string[] | undefined | null, required: string): boolean {
    if (!required) return false;
    if (!held || held.length === 0) return false;
    if (held.includes(required)) return true;
    const alternatives = PERMISSION_SATISFIED_BY[required];
    return !!alternatives && alternatives.some(alt => held.includes(alt));
}
