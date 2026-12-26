import type { StaffNoteField, StaffNoteLinks, User } from '../../types.js';
import { CLIENT_REPUTATION_PERMS, holdsAnyOf, mayReadProbation } from '../personnelVisibility.js';

export interface RequesterContext {
    id: number;
    role: string;
    permissions: string[];
    /**
     * What only an office gives the requester (the acting-user read sets it). Added to the requester's OWN row alone,
     * so their roster row and their user_detail agree with the record their session gates on. Never on anyone else's
     * row.
     */
    officePermissions?: string[];
    /** When the earliest seat giving one of them ends by its term (types.ts User.officeGrantsUntil). Same carrier. */
    officeGrantsUntil?: string | null;
}

/**
 * What the strip needs to know about the ORG, not the requester.
 *
 *   clientRoleId — the org's system Client ROLE ID (getSystemRoles().client.id). A subject on that
 *                  role is a Client, and a Client's reputation is the org's view of
 *                  a customer, which client-facing staff read. `null` = not known,
 *                  and then NO non-self row carries reputation (fail closed). An
 *                  omitted ctx is the same as `null`.
 */
export interface StripContext {
    clientRoleId: number | null;
}

const hasPerm = (perms: readonly string[] | null | undefined, name: string) => !!perms && perms.includes(name);

/** The member record's two staff notes, each read under its own rule (mayReadStaffNote). */
export const STAFF_NOTE_FIELDS: readonly StaffNoteField[] = Object.freeze(['adminNotes', 'personnelNotes'] as const);

/**
 * Who reads a member's staff note: admin notes to admin:user:update, personnel notes to the member and
 * user:manage:personnel_notes (literal includes, like every re-add here). The strip below, the projection of a note's
 * links (lib/db/staffNoteLinks.ts) and Linked from's Staff notes all ask this one rule.
 */
export function mayReadStaffNote(field: StaffNoteField, isSelf: boolean, perms: readonly string[] | null | undefined): boolean {
    return field === 'adminNotes' ? hasPerm(perms, 'admin:user:update') : isSelf || hasPerm(perms, 'user:manage:personnel_notes');
}

// ALLOWLIST of User fields safe to expose to OTHER org members (the bulk roster
// and the user-detail of a non-self member). Built as an allowlist rather than a
// denylist so a future-added sensitive column (email, tokens, …) cannot leak by
// default — anything not listed here is dropped for non-self/non-privileged
// callers. Sensitive/gated and self-only fields are layered on afterwards.
// Deliberately EXCLUDED entirely (never needed in a client roster):
//   auth_user_id     — Supabase auth UUID (account identity)
//   organization_id  — internal snake_case dup of organizationId
//
// Gone. timezone / dateFormat — the member's own app settings. The zone is an IANA name (a
// city).
//                   auto-detected from the browser, and no screen reads another member's. Kept for self and, on a CLIENT subject,
//                   for the staff who act on a customer's standing; a member subject's reputation leaves the wire. callsign — IN:
//                   shown with the name wherever it is set, and it has no hide switch. Fold 3 took two more OUT: probationStart /
//                   probationEnd — self, HR's rungs and admin:user:update only (PROBATION_VISIBLE_PERMS). Withheld, the key is
//                   absent, which is what a member not on probation carries anyway (toUser maps an empty date to undefined), so the
//                   strip is not an oracle. Every position held (the open holdings), as public as position. The last day of the
//                   spell running today, for anyone who sees the row; never the start, never a reason (lib/db/absences.ts reads it;
//                   the member alone reads more). 16.0.7 took jobTitle OUT; no screen shows it or sets it, so a value left from v15
//                   is on nobody's wire, the member's own included.
const ROSTER_SAFE_FIELDS: (keyof User)[] = [
    'id', 'name', 'displayName', 'discordName', 'avatarUrl', 'rsiHandle',
    'role', 'roleId', 'rank', 'unit', 'position', 'positions',
    'isDuty', 'isAffiliate', 'isVip', 'createdAt',
    'specializations', 'certifications', 'commendations',
    'callsign', 'awayUntil',
    // The departure's date only (who recorded it and why never leave the server).
    'departedAt',
    'organizationId', 'tenureStartDate',
];

// Who reads ANOTHER member's clearance level. Self always reads their own. Now only the surfaces
// that act on someone else's clearance: admin:user:manage_clearance — setting it (the record's
// staff rail, the roster's Set clearance) hr:recruiter / hr:manager / hr:admin — the HR case
// file's vetting request:dispatch / request:triage — the dispatch MDT rap sheet operations:manage
// — seating people on clearance-gated operations A literal includes, like every re-add in this
// file: ladder-blind, so it can only over-block.
const CLEARANCE_VISIBLE_PERMS: readonly string[] = [
    'admin:user:manage_clearance',
    'hr:recruiter', 'hr:manager', 'hr:admin',
    'request:dispatch', 'request:triage',
    'operations:manage',
];
/**
 * The strip's own rules for the gated fields, each asked by the strip below and by the roster's select (lib/db/users.ts
 * rosterPlanFor), which names a gated column only when this rule keeps it on ANOTHER member's row for its viewer. One rule
 * each, so the select can never read a column the strip would send, or miss one it keeps.
 */
/** A member's Discord id: self, or admin:user:update (else blanked). */
export function mayReadDiscordId(isSelf: boolean, perms: readonly string[] | null | undefined): boolean {
    return isSelf || hasPerm(perms, 'admin:user:update');
}

/** A member's clearance level: self, or one of CLEARANCE_VISIBLE_PERMS. */
export function mayReadClearanceLevel(isSelf: boolean, perms: readonly string[] | null | undefined): boolean {
    return isSelf || CLEARANCE_VISIBLE_PERMS.some(p => hasPerm(perms, p));
}

/** A member's reputation: self, or a subject on the org's Client role read by one of CLIENT_REPUTATION_PERMS. */
export function mayReadReputation(isSelf: boolean, perms: readonly string[] | null | undefined, subjectIsClient: boolean): boolean {
    return isSelf || (subjectIsClient && holdsAnyOf(perms, CLIENT_REPUTATION_PERMS));
}

/** The member's own settings and their own pending handle change (voiceChannelName, timezone, dateFormat, the RSI pair): self only. */
export function mayReadOwnOnly(isSelf: boolean): boolean {
    return isSelf;
}

// voiceChannelName (the net a member's dock is on) is NOT in the list above either. Every roster
// reader could see which net every member was on; including `radio-req-SR-…`, i.e. whose request's
// net. It goes back to the member themself alone until 16.1 removes it. It is now only the lease's
// write-through for a rollback; the comms board reads who is on a net from LiveKit and the leases,
// by the hear rule, and Dispatch's move paints from the order's answer. NOT in the list above,
// deliberately — both were, and both are now re-added below under a permission. Insider threat is
// in scope: "staff" is not one trust level.
//
//   permissions    — every member's full permission array is an ESCALATION TARGET
//                    MAP. It names who holds admin:access, who can manage clearances,
//                    who can move money. Any member could read it off the roster.
//   clearanceLevel — joined to the clearance ladder it is a compartmentalisation map
//                    (who is cleared to what). The ladder itself is already gated on
//                    STAFF_VIEW_PERMS; leaving the per-member half ungated made that
//                    gate half a boundary.

/**
 * Reduce a User record to what a given requester may see.
 *
 * Always an allowlist rebuild — there is deliberately NO blanket role bypass
 * (see the note in the body). Start from ROSTER_SAFE_FIELDS, then add back the
 * sensitive/gated fields the requester is entitled to:
 *     discordId → self OR admin:user:update (else blanked) adminNotes →
 *     admin:user:update personnelNotes → self OR user:manage:personnel_notes
 *     conductRecord → self OR user:manage:conduct_record limitingMarkers → self OR
 *     admin:user:manage_clearance voiceChannelName → self only timezone /
 *     dateFormat → self only reputation → self OR (a subject on the org's Client
 *     role (ctx.clientRoleId)
 *                        AND one of CLIENT_REPUTATION_PERMS)
 *     clearanceLevel   → self OR one of CLEARANCE_VISIBLE_PERMS
 *     probationStart / probationEnd → self OR one of PROBATION_VISIBLE_PERMS (mayReadProbation)
 *     rsiHandlePending / rsiVerificationCode → self only
 *
 * With the subject as their own requester this is also the ONE answer to "what
 * may a member read about themselves" — see projectSelf below, which every
 * self-returning response uses. A null requester (unauthenticated / unresolved)
 * gets only the allowlist with discordId blanked.
 */
export function stripSensitiveUserFields(user: User, requester: RequesterContext | null, ctx?: StripContext): User {
    if (!user) return user;
    // NO ROLE-NAME BYPASS. Role names are free text (addRole applies no
    // reserved-name check), and "Commander" / "Director" are ordinary names for a
    // Star Citizen org — so a member holding ZERO permissions received every
    // member's adminNotes, personnelNotes, conductRecord, limitingMarkers and
    // rsiVerificationCode.

    const isSelf = !!requester && requester.id === user.id;
    const perms = requester?.permissions;

    const out = {} as User;
    const src = user as unknown as Record<string, unknown>;
    const dst = out as unknown as Record<string, unknown>;
    for (const f of ROSTER_SAFE_FIELDS) {
        dst[f] = src[f];
    }

    // discordId is a required string — always set it (real value or blanked).
    out.discordId = mayReadDiscordId(isSelf, perms) ? user.discordId : '';
    // A note's links ride beside the note alone: a reader the strip gives no note gets none of its links.
    let noteLinks: StaffNoteLinks | undefined;
    for (const f of STAFF_NOTE_FIELDS) {
        if (!mayReadStaffNote(f, isSelf, perms)) continue;
        out[f] = user[f];
        const segs = user.staffNoteLinks?.[f];
        if (segs) (noteLinks ??= {})[f] = segs;
    }
    if (noteLinks) {
        out.staffNoteLinks = noteLinks;
        if (user.staffNoteLinksUnavailable) out.staffNoteLinksUnavailable = true;
    }
    if (isSelf || hasPerm(perms, 'user:manage:conduct_record')) out.conductRecord = user.conductRecord;
    if (isSelf || hasPerm(perms, 'admin:user:manage_clearance')) out.limitingMarkers = user.limitingMarkers;
    if (mayReadOwnOnly(isSelf)) out.voiceChannelName = user.voiceChannelName;
    // Self ALWAYS keeps their own permission array. SessionContext reconciles identity from this
    // record (it compares permissions to detect a promotion), and after the zero-roster change
    // the self-detail fetch is the ONLY path that does it for a caller with no roster —
    // withholding it here would freeze their access level. A row read for the roster or
    // user_detail carries the ROLE's grants (toUser is role-only); the requester's own office
    // grants, resolved once for this request, are added to THEIR row alone, so the client never
    // sees two answers for itself. Nobody else's row ever carries an office grant or
    // `officePermissions`.
    if (isSelf) {
        const office = Array.isArray(requester?.officePermissions)
            ? requester.officePermissions
            : Array.isArray(user.officePermissions) ? user.officePermissions : null;
        out.permissions = office
            ? [...new Set([...(user.permissions ?? []), ...office])]
            : user.permissions;
        if (office) {
            out.officePermissions = [...office];
            const until = requester?.officeGrantsUntil !== undefined ? requester.officeGrantsUntil : user.officeGrantsUntil;
            out.officeGrantsUntil = typeof until === 'string' ? until : null;
        }
    }
    // The member's home arrangement is theirs alone — a preference about their own page,
    // never a roster fact. Self keeps it; nobody else, whatever they hold.
    if (isSelf) out.homeLayout = user.homeLayout;
    // The member's own app settings. The session reads its own zone and format from here
    // (SessionContext re-hydrates self through user_detail); no screen reads another's.
    if (mayReadOwnOnly(isSelf)) {
        out.timezone = user.timezone;
        out.dateFormat = user.dateFormat;
    }
    // Reputation is the org's view of a CLIENT. Self keeps their own (the request form's floor, the
    // Clients home card). On a Client subject, keyed on the system Client ROLE ID (never the
    // derived tier), it goes back only to the staff who act on a customer's standing. A plain
    // member's browser gets no Client's score. An unknown Client role id gives nobody else any
    // reputation.
    const clientRoleId = ctx?.clientRoleId ?? null;
    if (mayReadReputation(isSelf, perms, clientRoleId !== null && user.roleId === clientRoleId)) {
        out.reputation = user.reputation;
    }
    // clearanceLevel goes back for the surfaces that act on another member's level, and no wider
    // (CLEARANCE_VISIBLE_PERMS above). A custom role holding ONLY user:view:roster still gets
    // nothing: it can see who exists without seeing who is cleared to what.
    if (mayReadClearanceLevel(isSelf, perms)) {
        out.clearanceLevel = user.clearanceLevel;
    }
    // Fold 3: probation dates go to the member, HR's rungs and whoever edits members
    // (PROBATION_VISIBLE_PERMS). hr:view is a Member default and reads neither date. The record's
    // history filters its probation line on the same rule (mayReadProbation), so the two agree.
    if (mayReadProbation(isSelf, perms)) {
        out.probationStart = user.probationStart;
        out.probationEnd = user.probationEnd;
    }
    if (mayReadOwnOnly(isSelf)) {
        out.rsiVerificationCode = user.rsiVerificationCode;
        out.rsiHandlePending = user.rsiHandlePending;
    }

    return out;
}

/**
 * A member's OWN record, reduced to what they may read about themselves.
 *
 * Every response that hands a member their own record goes through this: the boot
 * payload's `currentUser` (api/query.ts initial-state — the bundle AND its degraded
 * catch branch), the auth:discord_callback login result (reactivation included) and
 * the account auth:finalize_setup creates. Those used to return the raw toUser()
 * object, which is built off USER_BASE_COLS and so carried two things the subject
 * must not read:
 *
 *   adminNotes      — what admins write ABOUT this member ("Internal notes visible
 *                     only to admins"). Kept only when the member holds
 *                     admin:user:update, the permission that reads them on anyone.
 *   tokensValidFrom — the per-user session-revocation watermark: server-side
 *                     enforcement state that no client code reads.
 *
 * It is stripSensitiveUserFields with the subject as their own requester — not a
 * parallel rule — so the self paths cannot disagree again: user_detail?id=self has
 * always answered this way. Everything the subject IS entitled to stays: personnel
 * notes ("visible to member & command"), conduct record, limiting markers, clearance,
 * permissions, discordId, the RSI verification pair, and their own timezone, date
 * format and reputation, which the self re-adds carry whatever the ctx says.
 *
 * Apply it at the RESPONSE boundary only. Server code before that point still needs
 * the raw record (the revocation check reads tokensValidFrom).
 */
export function projectSelf(user: User): User {
    if (!user) return user;
    return stripSensitiveUserFields(user, { id: user.id, role: user.role, permissions: user.permissions ?? [], officePermissions: user.officePermissions, officeGrantsUntil: user.officeGrantsUntil });
}

export function stripSensitiveUserFieldsBulk(users: User[], requester: RequesterContext | null, ctx?: StripContext): User[] {
    return users.map(u => stripSensitiveUserFields(u, requester, ctx));
}
