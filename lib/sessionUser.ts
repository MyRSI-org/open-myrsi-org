// The session's member, lean.
//
// Every request reads its member (lib/live/admit.ts sessionMember), and the live relay re-reads every streaming member each
// minute (getMembersForLiveRecheck) and the voice re-check each member it judges (getLiveMemberStrict). None of those reads
// feeds a screen: they feed the gates (tenant isolation, the office grants, the bans, the enforcement, the permission map, the
// subset gates, clearance and markers, the staff and request-board verdicts) and the handler's actor. So they read the member
// WITHOUT the record's own embeds: the specialisations, the certificates and their awarders, the commendations and their
// awarders, the conduct record and the home arrangement. What a gate reads is kept whole: the role and its grants, the rank,
// the unit, the open position holdings, the clearance, the limiting markers, the callsign and every users column. Re-judging
// leaves out also the users columns that feed only LIVE_RECHECK_OMITS (below), read by no gate.
//
// The member's OWN record (the boot's currentUser, the sign-in's answer, user_detail, the member record) is read in full, by
// an explicit call: nothing here ever stands in for it. Nothing is cached: every request still reads its member, its bans
// and its org's office policy itself.
//
// Import-free on purpose (a type import only): the tests' tripwire reads the list below without loading the db layer.
import type { User } from '../types.js';

/**
 * The User fields the lean member read never carries. Derived, not trusted: tests/sessionLeanRead.test.ts proves this is
 * exactly what the dropped embeds feed (each dropped select item changes these fields and no other), and that the gates
 * read none of them (a throwing getter over every gate the parity suites drive).
 */
export const SESSION_READ_OMITS = Object.freeze(['homeLayout', 'specializations', 'certifications', 'commendations', 'conductRecord'] as const);

export type SessionReadOmit = typeof SESSION_READ_OMITS[number];

/**
 * The member as the session reads them: every User field but SESSION_READ_OMITS, which are typed absent (reading one is
 * `undefined`, never a list that looks empty). Assignable to User, so every gate typed on User takes it unchanged.
 */
export type SessionUser = Omit<User, SessionReadOmit> & { readonly [K in SessionReadOmit]?: never };

/** The lean projection of a mapped member: the omitted fields taken off (absent, never `[]`). */
export function toSessionUser(user: User): SessionUser;
export function toSessionUser(user: User | null | undefined): SessionUser | undefined;
export function toSessionUser(user: User | null | undefined): SessionUser | undefined {
    if (!user) return undefined;
    const lean: Record<string, unknown> = { ...user };
    for (const k of SESSION_READ_OMITS) delete lean[k];
    return lean as SessionUser;
}

/**
 * The User fields the live relay's re-judging (getMembersForLiveRecheck) also leaves out: the staff notes, the RSI
 * verification's working values, the probation dates and the record's own facts (job title, standing, the VIP and affiliate
 * marks, the voice channel). No gate reads one (tests/liveRecheckLean.test.ts: the columns that feed them, derived; a scan of
 * every server file; a throwing getter over the gates the re-judging and parity suites drive), so the minute pass stops
 * pulling every streaming member's notes out of the database.
 */
export const LIVE_RECHECK_OMITS = Object.freeze([
    ...SESSION_READ_OMITS,
    'adminNotes', 'personnelNotes', 'rsiVerificationCode', 'rsiHandlePending', 'voiceChannelName',
    'probationStart', 'probationEnd', 'jobTitle', 'reputation', 'isVip', 'isAffiliate',
] as const);

export type LiveRecheckOmit = typeof LIVE_RECHECK_OMITS[number];

/** The member as re-judging reads them: a SessionUser less LIVE_RECHECK_OMITS, typed absent. */
export type LiveRecheckUser = Omit<User, LiveRecheckOmit> & { readonly [K in LiveRecheckOmit]?: never };

/** The re-judging projection of a mapped member: LIVE_RECHECK_OMITS taken off (absent, never a default). */
export function toLiveRecheckUser(user: User): LiveRecheckUser;
export function toLiveRecheckUser(user: User | null | undefined): LiveRecheckUser | undefined;
export function toLiveRecheckUser(user: User | null | undefined): LiveRecheckUser | undefined {
    if (!user) return undefined;
    const lean: Record<string, unknown> = { ...user };
    for (const k of LIVE_RECHECK_OMITS) delete lean[k];
    return lean as LiveRecheckUser;
}
