// People Ops case authority: the case writers. Each reads the case org-scoped, asserts every client-supplied id in the org
// first, runs caseAccess (lib/db/caseAccess.ts, which runs recusal) ONCE, and refuses in words (RenderableDenial: 404 for a
// case the viewer cannot see, ONE answer for missing, another org's or none; 403 for a level or a permission; 409 for a
// state). A writer returns ids only, never case content. Every write emits one `hr_update` `{ kind: 'case' }` with no id: a
// Routine case is withheld from its recused readers too, and the staff channel cannot tell them apart. Every notice goes
// through notify(), bell only, with a personal audience signalling nobody and a permission audience signalling its whole
// audience; a recipient the case is withheld from is told without its id.
//
// The court states (Justice contract item 4) are server-internal. The finding is recordFinding: hr_record_finding, then
// lib/db/sanctions.ts applySanctions for what follows it. What this file does NOT write: recruitment, onboarding, vetting and
// departures, transfers (lib/db/transfers.ts, which builds on authorizeCase, writeLine and caseChanged here), and the stage
// moves of the other ladders.

import { supabase, broadcastToOrg, getSystemRoles, isGovernmentEnabled } from './common.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { notify, resolveNotifications } from './notifications.js';
import { usersHoldingPermission, userHoldsPermission } from './permissionHolders.js';
import { assertIdsInOrg } from './assertIds.js';
import { IN_LIST_CHUNK } from './exactReads.js';
import { isAway } from './absences.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { caseAccess, type CaseAccess, type CaseAccessWhy } from '../caseAccess.js';
import { isParty } from '../recusal.js';
import {
    BREAK_GLASS_PERMISSION, CASE_SLA_DAYS, COURT_FROM_STAGES, COURT_LADDER_STAGE, COURT_OUTCOME,
    DEFAULT_CASE_TIERS, ENTRY_LOCK_MINUTES, FINDING_OUTCOMES, LINK_ID_MAX, LINK_SOURCE_PATTERN, NAMED_IDS_MAX, isCaseLinkSource, type CaseLinkSource, OUTCOME_REASON_MAX, OUTCOME_SHOWN_MAX,
    OVERRIDE_REASON_MAX, OVERRIDE_RECUSAL_PERMISSION, PEOPLE_OPS_CASEWORK_PERMISSION, STAGE_MOVE_RUNGS, glassReasonOk, isCaseTier, isTierRaise,
    stageMovesOf, type CaseTier, type FindingOutcome, type LadderKind,
} from '../peopleOps.js';
import {
    COURT_FINDINGS, COURT_RETURN_REASONS,
    type CloseByJudgment, type CourtFinding, type ReturnFromCourt, type SendToCourt,
} from '../peopleOpsContract.js';
import {
    caseAccessRowOf, isCaseId, readCaseAccess, readCaseAuthRow, readMemberStanding,
    type CaseAccessRead, type CaseActor, type CaseAuthRow,
} from './caseAccess.js';
import { caseRecusalOf } from './recusal.js';
import type { CaseRecusalContext } from '../recusal.js';
import type { CaseNamedBy } from '../caseHandle.js';
import { ApplicationStatus } from '../../types.js';
import { applySanctions, tellSuspended } from './sanctions.js';
import { financesSwitchOn } from './ledgerSpine.js';
import {
    CONDUCT_SANCTION_TYPES, FINDING_ITEMS_MAX, HR_SANCTION_KINDS, ONE_PER_FINDING_KINDS, SUSPENDABLE_PRIVILEGES, suspensionEndFor,
    type SanctionItem, type SanctionKind,
} from '../sanctions.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.hrCases' });

export type { CaseActor } from './caseAccess.js';

/** hr:manager: reassigning a case (the ladder: hr:admin satisfies it). */
export const CASE_REASSIGN_PERMISSION = 'hr:manager' as const;
/** One entry's words. */
export const ENTRY_MESSAGE_MAX = 4000;
/** The writer kinds the composer offers; response, stage, decision, system and break_glass are written by their acts. */
export const COMPOSER_ENTRY_KINDS = ['note', 'statement', 'link'] as const;
export type ComposerEntryKind = typeof COMPOSER_ENTRY_KINDS[number];

/** The log's action words this file writes (the response state reads three of them). */
export const CASE_LINE = Object.freeze({
    claim: 'claim', reassign: 'reassign', opened: 'opened', accessAdded: 'access_added', accessRemoved: 'access_removed', breakGlass: 'break_glass',
    override: 'recusal_override', referred: 'referred_command', responseAsked: 'response_asked', response: 'response',
    chase: 'chase', dueExtended: 'due_extended', proceeded: 'proceed_without', closed: 'closed', courtSent: 'court_sent',
    courtReturned: 'court_returned', judgment: 'judgment', entry: 'entry', released: 'released', stage: 'stage_moved',
} as const);

/** The words a refusal says. Exported for the screens and the tests; no word names a member or carries case content. */
export const CASE_WORDS = Object.freeze({
    notFound: "That case wasn't found.",
    entryNotFound: "That entry wasn't found.",
    noPermission: "You don't have permission to do that.",
    party: 'You are a party to this case, so you cannot act on it.',
    recused: 'You are recused from this case.',
    sealed: 'This case is sealed.',
    restricted: 'This case is restricted to the people on it.',
    readOnly: 'You can read this case but not act on it.',
    glassReadOnly: 'Break glass opens a case to read, not to act on.',
    decided: 'This case is decided.',
    withCourt: 'The court has this case.',
    changed: 'The case changed while you were on it. Reload to see it.',
    claimed: 'Someone already owns this case.',
    sameOwner: 'They already own this case.',
    notCaseworker: "They can't own a case: they don't do casework.",
    targetRecused: 'They are recused from this case.',
    targetRefused: "They can't be given this case.",
    targetParty: "A party to the case can't be added to it.",
    targetNotMember: "They aren't a member of the org.",
    onList: "They're already on this case.",
    notOnList: "They aren't on this case's list.",
    glassStays: 'They opened this case by break glass. That stays on the case.',
    lastWriter: 'Nobody could work on this case after that. Give it an owner or add someone who can write first.',
    selfCase: "You can't open a case about yourself.",
    openerRecused: 'You are recused from this case, so someone else opens it.',
    subjectLeft: 'They have left the org.',
    complainantIsSubject: "The complainant can't be the subject.",
    onlyConduct: 'Open a conduct case here; every other kind opens from its own page.',
    appealNotClosable: 'A ban appeal is upheld or declined on the Bans page.',
    tierBelowDefault: "A case opens at its kind's default tier or higher.",
    notARaise: "A case's tier only goes up.",
    entryLocked: "This entry is locked: entries are fixed 15 minutes after they're written. Add a new entry instead.",
    notAuthor: 'Only its author edits an entry.',
    notEditable: "This line can't be edited.",
    glassOwnCase: "You can't break glass on a case about you.",
    glassAlready: 'You can already read this case.',
    notRecused: "You aren't recused from this case.",
    partyOverride: "A party to the case can't override their recusal.",
    alreadyOverrode: 'You already overrode your recusal on this case.',
    noCommand: 'Nobody can take this referral: no one who holds the command permission is free of this case.',
    referred: 'This case is already referred to command.',
    withCommand: 'Command has this case: it is referred to command, not to the court.',
    linkGone: "That record isn't here.",
    noSubject: 'This case has no member to ask.',
    alreadyAsked: 'Their response is already asked.',
    nothingAsked: 'Nothing on this case is waiting on a response.',
    subjectAway: 'They are away, so no reminder was sent.',
    notConduct: 'Only a conduct case goes to the court.',
    notWithCourt: "The court doesn't have this case.",
    reasonRequired: 'Give a reason.',
    glassReason: 'Give a reason of at least 20 characters.',
    message: 'Write the entry (up to 4,000 characters).',
    internalChoice: 'Choose whether the entry is internal.',
    badInput: "That request isn't valid.",
    days: 'Choose between 1 and 90 days.',
    stageOwnActs: 'This kind of case moves on by its own acts.',
    stageWithCommand: 'Command has this case, so its stage stays as it is.',
    stageStep: 'A case moves one stage at a time, and a conduct case only between Reported and Statement taken.',
    noteTooLong: 'Keep the note to 500 characters.',
} as const);

/** A closed application's word on its application file (v15 had no closed word: the file reads it decided, never open). */
export const CLOSED_APPLICATION_FILE_STATUS = ApplicationStatus.Rejected;

type Fields = Record<string, unknown>;
const refuse404 = (words: string, fields: Fields) =>
    new RenderableDenial(words, { auditEvent: 'hr.case.not_found', outcome: 'denied', clientCode: 'CASE_NOT_FOUND', httpStatus: 404, fields });
/** The one 404 for a case gone or not this org's (legacyCaseReach's own), for a writer outside this file that finds it gone. */
export const caseNotFoundDenial = (fields: Fields) => refuse404(CASE_WORDS.notFound, fields);
const refuse403 = (words: string, clientCode: string, fields: Fields) =>
    new RenderableDenial(words, { auditEvent: 'authz.hr_case.denied', outcome: 'denied', clientCode, httpStatus: 403, fields });
const refuse409 = (words: string, clientCode: string, fields: Fields) =>
    new RenderableDenial(words, { auditEvent: 'hr.case.refused', outcome: 'refused', clientCode, httpStatus: 409, fields });
const refuse400 = (words: string, fields: Fields) =>
    new RenderableDenial(words, { auditEvent: 'hr.case.invalid', outcome: 'refused', clientCode: 'CASE_INVALID', httpStatus: 400, fields });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const DAY_MS = 86_400_000;

const WHY_WORDS: Partial<Record<CaseAccessWhy, string>> = {
    party: CASE_WORDS.party,
    recused: CASE_WORDS.recused,
    sealed: CASE_WORDS.sealed,
    restricted: CASE_WORDS.restricted,
    break_glass: CASE_WORDS.glassReadOnly,
};

const LEVEL_RANK = { none: 0, withheld: 1, row: 2, full: 3 } as const;

export interface Need {
    /** Any one of these, through the ladder. */
    anyOf: readonly string[];
    level: 'row' | 'full';
    write: boolean;
}

function assertActor(fn: string, organizationId: string, actor: CaseActor): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
}

/**
 * The access an act is judged on. Break glass opens a case to read, never to act on: its glass row and the read-only list
 * row it wrote count for reading alone. A glass breaker's read-only list row is always that row (a member already on the
 * list reads the case in full, so cannot break glass on it; once broken, they cannot be added again).
 */
function actingAccess(read: CaseAccessRead): CaseAccess {
    if (!read.viewer.brokeGlass) return read.access;
    const access = read.viewer.access?.canWrite ? read.viewer.access : null;
    return caseAccess({ ...read.viewer, brokeGlass: false, access }, caseAccessRowOf(read.caseRow));
}

/**
 * The one gate every case writer passes: the permission, the case in the org, and caseAccess at the level the act needs,
 * break glass not counted (actingAccess). A case the viewer cannot see at all is ONE 404, whatever the reason, and so is
 * one they read withheld unless they named it by its handle (`by`, lib/caseHandle.ts): an id held from elsewhere never
 * learns a 403 a missing case would not give. A level short of the act is a 403 in words.
 */
export async function authorizeCase(fn: string, organizationId: string, caseId: string, actor: CaseActor, need: Need, by: CaseNamedBy = 'id'): Promise<CaseAccessRead> {
    assertActor(fn, organizationId, actor);
    const fields = { fn, organizationId, userId: actor.userId };
    if (!need.anyOf.some((p) => permissionSatisfied(actor.permissions, p))) throw refuse403(CASE_WORDS.noPermission, 'CASE_PERMISSION', fields);
    if (!isCaseId(caseId)) throw refuse404(CASE_WORDS.notFound, fields);
    const read = await readCaseAccess(organizationId, caseId, actor);
    if (!read || read.access.level === 'none') throw refuse404(CASE_WORDS.notFound, { ...fields, caseId });
    if (read.access.level === 'withheld' && by !== 'handle') throw refuse404(CASE_WORDS.notFound, { ...fields, caseId });
    const acting = actingAccess(read);
    if (LEVEL_RANK[acting.level] < LEVEL_RANK[need.level]) {
        const glassOnly = LEVEL_RANK[read.access.level] >= LEVEL_RANK[need.level];
        throw refuse403(glassOnly ? CASE_WORDS.glassReadOnly : WHY_WORDS[acting.why] ?? CASE_WORDS.noPermission, 'CASE_ACCESS', { ...fields, caseId });
    }
    if (need.write && !acting.canWrite) {
        throw refuse403(WHY_WORDS[acting.why] ?? CASE_WORDS.readOnly, 'CASE_READ_ONLY', { ...fields, caseId });
    }
    return read;
}

const CASEWORK: readonly string[] = [PEOPLE_OPS_CASEWORK_PERMISSION];

/** Undecided: no outcome, or referred to command (whose holders still decide it). */
const isOpen = (row: CaseAuthRow) => row.outcome === null || row.outcome === 'referred_command';

function assertMoving(row: CaseAuthRow, fields: Fields): void {
    if (!isOpen(row)) throw refuse409(CASE_WORDS.decided, 'CASE_DECIDED', fields);
    if (row.ladder_stage === COURT_LADDER_STAGE) throw refuse409(CASE_WORDS.withCourt, 'CASE_WITH_COURT', fields);
}

/** A member's name for a log line ("a member" when they have none). Strict. */
export async function memberName(organizationId: string, userId: number): Promise<string> {
    const { data, error } = await supabase.from('users')
        .select('name, display_name')
        .eq('organization_id', organizationId)
        .eq('id', userId)
        .maybeSingle();
    if (error) throw new Error(`hrCases: ${error.code ?? 'name read failed'}`);
    const r = data as { name: string | null; display_name: string | null } | null;
    return trimmed(r?.display_name) || trimmed(r?.name) || 'a member';
}

export interface Line {
    by: number | null;
    action: string;
    message: string;
    kind: 'note' | 'statement' | 'response' | 'link' | 'stage' | 'decision' | 'system' | 'break_glass';
    internal: boolean;
    statementBy?: number | null;
    named?: number[] | null;
    link?: { source: string; id: string } | null;
}

/** One log line on the case. Throws on a failed write. */
export async function writeLine(organizationId: string, caseId: string, line: Line): Promise<string> {
    const { data, error } = await supabase.from('hr_application_logs')
        .insert({
            organization_id: organizationId,
            application_id: caseId,
            user_id: line.by,
            action_type: line.action,
            message: line.message,
            entry_kind: line.kind,
            internal: line.internal,
            statement_by_user_id: line.statementBy ?? null,
            named_user_ids: line.named && line.named.length > 0 ? line.named : null,
            link_source: line.link?.source ?? null,
            link_id: line.link?.id ?? null,
        })
        .select('id')
        .single();
    if (error || !data) throw new Error(`hrCases: ${error?.code ?? 'log write failed'}`);
    return String((data as { id: string | number }).id);
}

/**
 * The realtime signal: `{ kind: 'case' }`, never an id. A Routine case is withheld from a recused reader as a Sealed one is
 * from everyone off its list, and every staff-channel member hears the same payload, so no tier's change names its case.
 * The open pages re-read what they show (the case file, the register) through the gated reads. The id and tier stay in
 * the signature: every writer passes them, and none of them leaves.
 */
export function caseChanged(organizationId: string, _caseId: string, _tier: string): void {
    void broadcastToOrg(organizationId, 'hr_update', { kind: 'case' });
}

const caseLink = (caseId: string) => `?view=people-ops&case=${caseId}`;
/** Where a notice to someone the case is withheld from points: People Ops, never the case. */
const WITHHELD_NOTICE_LINK = '?view=people-ops';

/**
 * The recipients split by whether the case would be withheld from them (any recusal reason: recusal caps a reader at
 * withheld). A withheld recipient is told without the case's id (no source id, no case link), so a notice never hands a
 * case uuid to someone who reads the case only as "A case exists". Strict (a failed read throws).
 */
async function splitByRecusal(organizationId: string, ctx: CaseRecusalContext, ids: readonly number[]): Promise<{ free: number[]; recused: number[] }> {
    const reasons = ids.length > 0 ? await caseRecusalOf(organizationId, ctx, [...ids]) : new Map();
    const free: number[] = [];
    const recused: number[] = [];
    for (const id of ids) ((reasons.get(id) ?? []).length > 0 ? recused : free).push(id);
    return { free, recused };
}

/** The notices' sources: the two owed kinds this slice writes, and the fyi subject. */
export const CASE_NOTICE_SOURCE = 'hr_case' as const;
export const CASE_REFERRAL_SOURCE = 'hr_case_referral' as const;
export const CASE_RESPONSE_SOURCE = 'hr_case_response' as const;
/** A required sponsorship's ask on an application (raised by recruitment; resolved by its every end). */
export const SPONSOR_ASK_SOURCE = 'hr_sponsor' as const;

/** The case's own settings: its default tier and its SLA; an org with no hr_settings row reads the column defaults. */
async function readCaseSettings(organizationId: string): Promise<{ conductTier: CaseTier; slaDays: number }> {
    const { data, error } = await supabase.from('hr_settings')
        .select('default_tier_conduct, case_sla_days')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`hrCases: ${error.code ?? 'settings read failed'}`);
    const r = data as { default_tier_conduct: string; case_sla_days: number } | null;
    const tier = r && isCaseTier(r.default_tier_conduct) ? r.default_tier_conduct : DEFAULT_CASE_TIERS.conduct;
    const sla = r && Number.isInteger(r.case_sla_days) && r.case_sla_days >= CASE_SLA_DAYS.min && r.case_sla_days <= CASE_SLA_DAYS.max
        ? r.case_sla_days : CASE_SLA_DAYS.fallback;
    return { conductTier: tier, slaDays: sla };
}

/** Where the subject's response stands, from the case's own log: the latest ask, response or proceed line. */
export type ResponseState = 'none' | 'asked' | 'answered' | 'proceeded';
export async function readResponseState(organizationId: string, caseId: string): Promise<ResponseState> {
    const { data, error } = await supabase.from('hr_application_logs')
        .select('action_type')
        .eq('organization_id', organizationId)
        .eq('application_id', caseId)
        .in('action_type', [CASE_LINE.responseAsked, CASE_LINE.response, CASE_LINE.proceeded])
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1);
    if (error) throw new Error(`hrCases: ${error.code ?? 'log read failed'}`);
    const last = ((data ?? []) as Array<{ action_type: string }>)[0]?.action_type;
    return last === CASE_LINE.responseAsked ? 'asked' : last === CASE_LINE.response ? 'answered'
        : last === CASE_LINE.proceeded ? 'proceeded' : 'none';
}

/**
 * Each owed kind's resolve signal names what its opening named, never the rows it closed: the ask signals nobody (its one
 * recipient is the subject), the referral its whole permission audience (its recipients are the holders free of the case).
 * The default 'resolved' would name both sets on the base channel every socket joins, Clients included.
 */
const RESOLVE_SIGNAL = Object.freeze({
    [CASE_RESPONSE_SOURCE]: { signal: 'none' },
    [CASE_REFERRAL_SOURCE]: { signal: 'audience', signalAudience: { permission: BREAK_GLASS_PERMISSION } },
} as const);

export type CaseResolvedBy = { by: 'user'; userId: number } | { by: 'system'; reason: string };
const resolveOwed = (organizationId: string, source: typeof CASE_RESPONSE_SOURCE | typeof CASE_REFERRAL_SOURCE, caseId: string, by: CaseResolvedBy) =>
    resolveNotifications({ organizationId, source, sourceId: caseId, resolvedBy: by, scope: 'group', ...RESOLVE_SIGNAL[source] });

/** Close every owed row this slice writes on a case (a decision, a close, a judgment): the referral and the ask. */
export async function resolveCaseOwedWork(organizationId: string, caseId: string, by: CaseResolvedBy): Promise<void> {
    for (const source of [CASE_REFERRAL_SOURCE, CASE_RESPONSE_SOURCE] as const) await resolveOwed(organizationId, source, caseId, by);
}

/** Ids a client sent, each a member of the org (SecurityDenial otherwise); the validated, de-duplicated list. */
async function membersInOrg(organizationId: string, ids: unknown[], fn: string, field: string): Promise<number[]> {
    return assertIdsInOrg('users', ids, organizationId, { fn, message: 'That member is not in this organisation.', field });
}

const stampNow = () => new Date().toISOString();

/** The table each composer link source names (lib/peopleOps.ts CASE_LINK_SOURCES). */
const LINK_TABLES: Readonly<Record<CaseLinkSource, 'operations' | 'intel_reports' | 'intel_subjects' | 'hr_applications'>> = Object.freeze({
    operation: 'operations', intel_report: 'intel_reports', intel_subject: 'intel_subjects', hr_case: 'hr_applications',
});

/**
 * A link's record, read in the org before the line is written. A miss, or another org's, is ONE 404 in words (a SecurityDenial:
 * one audit, never the id); a failed read refuses. A case is linked only by a writer who reads it (caseAccess, withheld not
 * counted): any other is the same 404, so the link is no oracle for a case id held from elsewhere.
 */
async function assertLinkInOrg(organizationId: string, source: CaseLinkSource, id: string, actor: CaseActor, fields: Fields): Promise<void> {
    const gone = () => new RenderableDenial(CASE_WORDS.linkGone, {
        auditEvent: 'authz.cross_org.denied', outcome: 'denied', clientCode: 'CASE_LINK_GONE', httpStatus: 404, fields: { ...fields, linkSource: source },
    });
    if (source === 'hr_case') {
        const seen = await readCaseAccess(organizationId, id, actor);
        if (!seen || seen.access.level === 'none' || seen.access.level === 'withheld') throw gone();
        return;
    }
    const { data, error } = await supabase.from(LINK_TABLES[source]).select('id').eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) throw new Error(`addCaseEntry: ${error.code ?? 'link read failed'}`);
    if (!data) throw gone();
}

// ── Claim and reassign ───────────────────────────────────────────────────────────

/**
 * Taking a case for oneself needs caseAccess `full` on it: claim, and Reassign to oneself. Giving it to someone else
 * does not (reassignCase's row). Break glass is not counted (actingAccess). Short of full is a 403 in the words of what
 * the taker already reads (a Restricted row: "restricted to the people on it"), so the refusal says nothing the row does
 * not show.
 */
function assertTakesFull(read: CaseAccessRead, fields: Fields): void {
    const acting = actingAccess(read);
    if (acting.level === 'full') return;
    throw refuse403(read.access.level === 'full' ? CASE_WORDS.glassReadOnly : WHY_WORDS[acting.why] ?? CASE_WORDS.noPermission, 'CASE_ACCESS', fields);
}

/** Claim an unowned case, at caseAccess `full` (assertTakesFull's rule): a Restricted case's row is not enough. */
export async function claimCase(organizationId: string, caseId: string, actor: CaseActor, by: CaseNamedBy = 'id'): Promise<{ caseId: string }> {
    const read = await authorizeCase('claimCase', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'row', write: false }, by);
    assertTakesFull(read, { fn: 'claimCase', organizationId, userId: actor.userId, caseId: read.caseRow.id });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    assertMoving(row, fields);
    if (row.assigned_recruiter_id !== null) throw refuse409(CASE_WORDS.claimed, 'CASE_CLAIMED', fields);
    const { data, error } = await supabase.from('hr_applications')
        .update({ assigned_recruiter_id: actor.userId, claimed_at: stampNow(), updated_at: stampNow() })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .is('assigned_recruiter_id', null)
        .select('id');
    if (error) throw new Error(`claimCase: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.claimed, 'CASE_CLAIMED', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.claim, kind: 'system', internal: true,
        message: `Claimed by ${await memberName(organizationId, actor.userId)}.`,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/**
 * Who may own a case, whichever door gives it (reassignCase, the filings' owner rule): a member of the org (not a Client,
 * not departed), who does casework (hr:recruiter, or
 * admin:user:ban on a ban appeal), and is free of the case (caseRecusalOf names nothing; never its subject or applicant).
 * A miss is a 409 in words and nothing is written.
 */
async function assertOwnerTarget(organizationId: string, row: CaseAuthRow, ctx: CaseRecusalContext, to: number, fields: Fields): Promise<void> {
    const why = await ownerRefusalOf(organizationId, row, ctx, to);
    if (why !== null) throw ownerRefused(why, fields);
}

type OwnerRefusal = 'not_member' | 'not_caseworker' | 'recused';
const ownerRefused = (why: OwnerRefusal, fields: Fields) =>
    why === 'not_member' ? refuse409(CASE_WORDS.targetNotMember, 'CASE_TARGET_NOT_MEMBER', fields)
        : why === 'not_caseworker' ? refuse409(CASE_WORDS.notCaseworker, 'CASE_NOT_CASEWORKER', fields)
            : refuse409(CASE_WORDS.targetRecused, 'CASE_TARGET_RECUSED', fields);

/** The owner rule's answer for one member: why they may not own the case, or null. Strict: a failed read throws. */
async function ownerRefusalOf(
    organizationId: string, row: Pick<CaseAuthRow, 'kind' | 'subject_user_id' | 'linked_user_id'>, ctx: CaseRecusalContext, to: number,
): Promise<OwnerRefusal | null> {
    const standing = await readMemberStanding(organizationId, to);
    if (standing.isClient || standing.departed) return 'not_member';
    const holds = await userHoldsPermission(organizationId, to, 'hr:recruiter')
        || (row.kind === 'ban_appeal' && await userHoldsPermission(organizationId, to, 'admin:user:ban'));
    if (!holds) return 'not_caseworker';
    const reasons = (await caseRecusalOf(organizationId, ctx, [to])).get(to) ?? [];
    if (reasons.length > 0 || to === row.subject_user_id || to === row.linked_user_id) return 'recused';
    return null;
}

/**
 * The owner the v15 filing (hr:create_application, lib/db/hr.ts createHRApplication) writes on the case it opens, by the
 * same rule, on the new case's own context (its subject or applicant; nothing is on its log yet). The filer is written only
 * when the rule lets them own it, else the case opens unowned, as hr:open_case does. A member the filer names is a 409 in
 * words when the rule refuses them. The candidate is in the org already (the writer asserts it). Strict.
 */
export async function ownerOfFiledCase(
    organizationId: string, facts: { kind: string; subjectUserId: number | null; linkedUserId: number | null },
    candidate: number, named: boolean, actorUserId?: number,
): Promise<number | null> {
    if (!organizationId) throw new Error('ownerOfFiledCase: organizationId is required');
    const subject = isId(facts.subjectUserId) ? facts.subjectUserId : isId(facts.linkedUserId) ? facts.linkedUserId : null;
    const why = await ownerRefusalOf(organizationId, { kind: facts.kind, subject_user_id: facts.subjectUserId, linked_user_id: facts.linkedUserId },
        { subjectId: subject, statementAuthorIds: [], namedIds: [] }, candidate);
    if (why === null) return candidate;
    if (named) throw ownerRefused(why, { fn: 'createHRApplication', organizationId, userId: actorUserId });
    return null;
}

/**
 * Give a case to another caseworker (hr:manager), at the case's row. The new owner must be a member, do casework and be free
 * of the case; given to oneself it is a take, at caseAccess full (assertTakesFull).
 */
export async function reassignCase(organizationId: string, caseId: string, actor: CaseActor, toUserId: unknown): Promise<{ caseId: string }> {
    const read = await authorizeCase('reassignCase', organizationId, caseId, actor, { anyOf: [CASE_REASSIGN_PERMISSION], level: 'row', write: false });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (!isId(toUserId)) throw refuse400(CASE_WORDS.badInput, fields);
    const [to] = await membersInOrg(organizationId, [toUserId], 'reassignCase', 'toUserId');
    assertMoving(row, fields);
    if (row.assigned_recruiter_id === to) throw refuse409(CASE_WORDS.sameOwner, 'CASE_SAME_OWNER', fields);
    if (to === actor.userId) assertTakesFull(read, fields);
    const why = await ownerRefusalOf(organizationId, row, read.recusalCtx, to);
    if (why !== null) {
        // A manager who reads the case at row level only is never told why; 'recused' would say the member is its subject, or
        // named or writing in a case whose content they may not read. One answer for every miss of the owner rule.
        if (read.access.level !== 'full') throw refuse409(CASE_WORDS.targetRefused, 'CASE_TARGET_REFUSED', fields);
        throw ownerRefused(why, fields);
    }
    let q = supabase.from('hr_applications')
        .update({ assigned_recruiter_id: to, claimed_at: stampNow(), updated_at: stampNow() })
        .eq('organization_id', organizationId)
        .eq('id', row.id);
    q = row.assigned_recruiter_id === null ? q.is('assigned_recruiter_id', null) : q.eq('assigned_recruiter_id', row.assigned_recruiter_id);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`reassignCase: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    const [toName, byName] = await Promise.all([memberName(organizationId, to), memberName(organizationId, actor.userId)]);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.reassign, kind: 'system', internal: true, message: `Given to ${toName} by ${byName}.`,
    });
    if (to !== actor.userId) {
        await notify({
            organizationId, to: { users: [to] }, kind: 'fyi', category: 'work', type: 'hr_case_given',
            source: CASE_NOTICE_SOURCE, sourceId: row.id, title: 'A case was given to you', body: `By ${byName}`,
            link: caseLink(row.id), push: false, signal: 'none',
        });
    }
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/** The internal line on a case released because its owner left. */
export const CASE_RELEASED_MESSAGE = 'Released: its owner left the organisation.';

/**
 * How many of a departing owner's open cases one release step reads and writes: the house's ids to a URL, since the page
 * update names its ids in the PATCH URL (uuids: 500 of them overrun the gateway's URL limit and the update is refused 414).
 */
const RELEASE_PAGE = IN_LIST_CHUNK;

/**
 * A caseworker who leaves: their open cases go back to nobody, so each sits in the unclaimed band of every caseworker's Needs
 * you who can read it, instead of in nobody's. In pages: the owner's open case ids by id, then an update of that page still
 * guarded on the owner (a case claimed or given meanwhile stays where it went); per case the update returns, one internal
 * system line and the id-only signal. Answers how many. Nothing but a failed page read stops it: a line is best-effort (its
 * code logged, the release goes on), and a page whose update failed, or whose answer was lost after it committed, is stepped
 * past so the later pages are still released; at the end it throws naming how many open cases were in those pages (released or
 * not, untold). The callers (the departure, the deletion) log it and go on.
 */
export async function releaseCasesOf(organizationId: string, ownerId: number): Promise<number> {
    if (!organizationId) throw new Error('releaseCasesOf: organizationId is required');
    if (!isId(ownerId)) throw new Error('releaseCasesOf: an owner id is required');
    let total = 0;
    let untold = 0;
    let after: string | null = null;
    for (;;) {
        let read = supabase.from('hr_applications').select('id')
            .eq('organization_id', organizationId)
            .eq('assigned_recruiter_id', ownerId)
            .or('outcome.is.null,outcome.eq.referred_command');
        if (after !== null) read = read.gt('id', after);
        const { data: page, error: readError } = await read.order('id', { ascending: true }).limit(RELEASE_PAGE);
        if (readError) throw new Error(`releaseCasesOf: ${readError.code ?? 'read failed'}`);
        const ids = ((page ?? []) as Array<{ id: string }>).map((r) => r.id);
        if (ids.length === 0) break;
        const { data, error } = await supabase.from('hr_applications')
            .update({ assigned_recruiter_id: null, claimed_at: null, updated_at: stampNow() })
            .eq('organization_id', organizationId)
            .eq('assigned_recruiter_id', ownerId)
            .or('outcome.is.null,outcome.eq.referred_command')
            .in('id', ids)
            .select('id, sensitivity');
        if (error) {
            // Stepped past, so the later pages are still released. Its cases may or may not have been (an answer lost after the
            // update committed): counted as untold and named in the throw at the end.
            log.error('releaseCasesOf: a page of open cases was not released', { organizationId, code: error.code ?? null, cases: ids.length });
            untold += ids.length;
        } else {
            const released = (data ?? []) as Array<{ id: string; sensitivity: string }>;
            for (const r of released) {
                try {
                    await writeLine(organizationId, r.id, { by: null, action: CASE_LINE.released, kind: 'system', internal: true, message: CASE_RELEASED_MESSAGE });
                } catch (err) {
                    // writeLine's own words carry the code alone.
                    log.error('releaseCasesOf: a released case got no line', { organizationId, caseId: r.id, code: err instanceof Error ? err.message.replace(/^hrCases: /, '') : 'error' });
                }
                caseChanged(organizationId, r.id, r.sensitivity);
            }
            total += released.length;
        }
        if (ids.length < RELEASE_PAGE) break;
        after = ids[ids.length - 1];
    }
    if (untold > 0) throw new Error(`releaseCasesOf: ${untold} open cases were in pages whose release failed (${total} released)`);
    return total;
}

// ── Open a case ──────────────────────────────────────────────────────────────────

export interface OpenCaseInput {
    kind: unknown;
    subjectUserId: unknown;
    complainantUserId?: unknown;
    complainantWithheld?: unknown;
    tier?: unknown;
    statement: unknown;
}

/**
 * Open a conduct case (hr:recruiter): a member subject, an optional complainant, the org's default tier or higher, and
 * the allegation as the case's first statement (shown to the subject once asked). The opener owns it; a recused opener
 * is refused (403 in words) and nothing is written.
 */
export async function openCase(organizationId: string, actor: CaseActor, input: OpenCaseInput): Promise<{ caseId: string }> {
    assertActor('openCase', organizationId, actor);
    const fields = { fn: 'openCase', organizationId, userId: actor.userId };
    if (!permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION)) throw refuse403(CASE_WORDS.noPermission, 'CASE_PERMISSION', fields);
    if (input?.kind !== 'conduct') throw refuse400(CASE_WORDS.onlyConduct, fields);
    if (!isId(input.subjectUserId)) throw refuse400(CASE_WORDS.badInput, fields);
    const complainantGiven = input.complainantUserId !== undefined && input.complainantUserId !== null;
    if (complainantGiven && !isId(input.complainantUserId)) throw refuse400(CASE_WORDS.badInput, fields);
    if (input.complainantWithheld !== undefined && typeof input.complainantWithheld !== 'boolean') throw refuse400(CASE_WORDS.badInput, fields);
    const statement = trimmed(input.statement);
    if (statement.length < 1 || statement.length > ENTRY_MESSAGE_MAX) throw refuse400(CASE_WORDS.message, fields);
    if (input.tier !== undefined && input.tier !== null && !isCaseTier(input.tier)) throw refuse400(CASE_WORDS.badInput, fields);

    const [subject, complainant] = await membersInOrg(organizationId,
        complainantGiven ? [input.subjectUserId, input.complainantUserId] : [input.subjectUserId], 'openCase', 'memberId');
    const complainantId = complainantGiven ? (complainant ?? subject) : null;
    if (complainantGiven && complainantId === subject) throw refuse400(CASE_WORDS.complainantIsSubject, fields);
    if (subject === actor.userId) throw refuse409(CASE_WORDS.selfCase, 'CASE_SELF', fields);

    const [standing, settings] = await Promise.all([readMemberStanding(organizationId, subject), readCaseSettings(organizationId)]);
    if (standing.departed) throw refuse409(CASE_WORDS.subjectLeft, 'CASE_SUBJECT_LEFT', fields);
    if (standing.isClient) throw refuse409(CASE_WORDS.targetNotMember, 'CASE_TARGET_NOT_MEMBER', fields);
    const tier: CaseTier = isCaseTier(input.tier) ? input.tier : settings.conductTier;
    if (tier !== settings.conductTier && !isTierRaise(settings.conductTier, tier)) throw refuse400(CASE_WORDS.tierBelowDefault, fields);

    const { data: subjectRow, error: subjectErr } = await supabase.from('users')
        .select('name, display_name, rsi_handle')
        .eq('organization_id', organizationId)
        .eq('id', subject)
        .maybeSingle();
    if (subjectErr || !subjectRow) throw new Error(`openCase: ${subjectErr?.code ?? 'subject read failed'}`);
    const s = subjectRow as { name: string | null; display_name: string | null; rsi_handle: string | null };

    // A recused opener (the chain of command, or being its complainant) is refused, as the vetting opener is: nothing is
    // written, so no case they would read withheld is filed in their name. A free opener owns it.
    const reasons = (await caseRecusalOf(organizationId, {
        subjectId: subject, ...(complainantId !== null ? { complainantId } : {}),
        statementAuthorIds: complainantId !== null ? [complainantId] : [], namedIds: [],
    }, [actor.userId])).get(actor.userId) ?? [];
    if (reasons.length > 0) throw refuse403(CASE_WORDS.openerRecused, 'CASE_RECUSED', fields);
    const owner = actor.userId;

    const now = Date.now();
    const { data: made, error } = await supabase.from('hr_applications')
        .insert({
            organization_id: organizationId,
            applicant_name: trimmed(s.display_name) || trimmed(s.name) || 'Unknown',
            applicant_discord_id: '',
            rsi_handle: trimmed(s.rsi_handle),
            status: null,
            kind: 'conduct',
            ladder_stage: 'reported',
            origin: 'staff',
            subject_user_id: subject,
            complainant_user_id: complainantId,
            complainant_withheld: complainantId !== null && input.complainantWithheld === true,
            sensitivity: tier,
            assigned_recruiter_id: owner,
            claimed_at: new Date(now).toISOString(),
            stage_entered_at: new Date(now).toISOString(),
            stage_due_at: new Date(now + settings.slaDays * DAY_MS).toISOString(),
        })
        .select('id')
        .single();
    if (error || !made) throw new Error(`openCase: ${error?.code ?? 'write failed'}`);
    const caseId = String((made as { id: string }).id);
    try {
        await writeLine(organizationId, caseId, {
            by: actor.userId, action: CASE_LINE.opened, kind: 'statement', internal: false, message: statement,
            statementBy: complainantId,
        });
    } catch (e) {
        // The case and its allegation land together: a case with no allegation is removed again (no line is on it).
        await supabase.from('hr_applications').delete().eq('organization_id', organizationId).eq('id', caseId);
        throw e;
    }
    caseChanged(organizationId, caseId, tier);
    return { caseId };
}

// ── Entries ──────────────────────────────────────────────────────────────────────

export interface CaseEntryInput {
    kind: unknown;
    message: unknown;
    internal: unknown;
    statementByUserId?: unknown;
    namedUserIds?: unknown;
    link?: unknown;
}

async function namedOf(organizationId: string, raw: unknown, fields: Fields): Promise<number[] | null> {
    if (raw === undefined || raw === null) return null;
    if (!Array.isArray(raw) || raw.length > NAMED_IDS_MAX) throw refuse400(CASE_WORDS.badInput, fields);
    const ids = await membersInOrg(organizationId, raw, 'caseEntry', 'namedUserId');
    return ids.length > 0 ? ids : null;
}

/** Add an entry (a note, a statement or a link), marked internal or not as it is written. */
export async function addCaseEntry(organizationId: string, caseId: string, actor: CaseActor, input: CaseEntryInput): Promise<{ entryId: string }> {
    const read = await authorizeCase('addCaseEntry', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    const kind = input?.kind;
    if (!(COMPOSER_ENTRY_KINDS as readonly unknown[]).includes(kind)) throw refuse400(CASE_WORDS.badInput, fields);
    const message = trimmed(input.message);
    if (message.length < 1 || message.length > ENTRY_MESSAGE_MAX) throw refuse400(CASE_WORDS.message, fields);
    if (typeof input.internal !== 'boolean') throw refuse400(CASE_WORDS.internalChoice, fields);
    let statementBy: number | null = null;
    if (input.statementByUserId !== undefined && input.statementByUserId !== null) {
        if (kind !== 'statement' || !isId(input.statementByUserId)) throw refuse400(CASE_WORDS.badInput, fields);
        [statementBy] = await membersInOrg(organizationId, [input.statementByUserId], 'addCaseEntry', 'statementByUserId');
    }
    let link: { source: string; id: string } | null = null;
    if (kind === 'link') {
        const l = input.link as { source?: unknown; id?: unknown } | null | undefined;
        // A source on the allowlist and a uuid that is a record of this org.
        if (!l || typeof l.source !== 'string' || !LINK_SOURCE_PATTERN.test(l.source) || !isCaseLinkSource(l.source)
            || typeof l.id !== 'string' || l.id.length < 1 || l.id.length > LINK_ID_MAX || !isCaseId(l.id)) throw refuse400(CASE_WORDS.badInput, fields);
        const id = l.id.toLowerCase();
        await assertLinkInOrg(organizationId, l.source, id, actor, fields);
        link = { source: l.source, id };
    } else if (input.link !== undefined && input.link !== null) {
        throw refuse400(CASE_WORDS.badInput, fields);
    }
    const named = await namedOf(organizationId, input.namedUserIds, fields);
    const entryId = await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.entry, kind: kind as ComposerEntryKind, internal: input.internal, message,
        statementBy, named, link,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { entryId };
}

export interface CaseEntryEdit {
    message?: unknown;
    internal?: unknown;
    namedUserIds?: unknown;
}

/** Correct your own entry inside its 15 minutes; after that it is fixed and a correction is a new entry. */
export async function editCaseEntry(
    organizationId: string, caseId: string, entryId: unknown, actor: CaseActor, edit: CaseEntryEdit,
): Promise<{ entryId: string }> {
    const read = await authorizeCase('editCaseEntry', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (typeof entryId !== 'string' || entryId.length < 1 || entryId.length > 64) throw refuse404(CASE_WORDS.entryNotFound, fields);
    const { data: found, error: readErr } = await supabase.from('hr_application_logs')
        .select('id, user_id, entry_kind, created_at')
        .eq('organization_id', organizationId)
        .eq('application_id', row.id)
        .eq('id', entryId)
        .maybeSingle();
    if (readErr) throw new Error(`editCaseEntry: ${readErr.code ?? 'read failed'}`);
    const entry = found as { id: string; user_id: number | null; entry_kind: string; created_at: string } | null;
    if (!entry) throw refuse404(CASE_WORDS.entryNotFound, fields);
    if (entry.user_id !== actor.userId) throw refuse403(CASE_WORDS.notAuthor, 'CASE_NOT_AUTHOR', fields);
    if (!(COMPOSER_ENTRY_KINDS as readonly string[]).includes(entry.entry_kind)) throw refuse409(CASE_WORDS.notEditable, 'CASE_LINE_FIXED', fields);
    const cutoff = new Date(Date.now() - ENTRY_LOCK_MINUTES * 60_000).toISOString();
    if (!(Date.parse(entry.created_at) > Date.parse(cutoff))) throw refuse409(CASE_WORDS.entryLocked, 'CASE_ENTRY_LOCKED', fields);

    const patch: Record<string, unknown> = { edited_at: stampNow() };
    if (edit?.message !== undefined) {
        const message = trimmed(edit.message);
        if (message.length < 1 || message.length > ENTRY_MESSAGE_MAX) throw refuse400(CASE_WORDS.message, fields);
        patch.message = message;
    }
    if (edit?.internal !== undefined) {
        if (typeof edit.internal !== 'boolean') throw refuse400(CASE_WORDS.internalChoice, fields);
        patch.internal = edit.internal;
    }
    if (edit?.namedUserIds !== undefined) patch.named_user_ids = await namedOf(organizationId, edit.namedUserIds, fields);
    if (Object.keys(patch).length === 1) throw refuse400(CASE_WORDS.badInput, fields);

    const { data, error } = await supabase.from('hr_application_logs')
        .update(patch)
        .eq('organization_id', organizationId)
        .eq('application_id', row.id)
        .eq('id', entry.id)
        .eq('user_id', actor.userId)
        .gt('created_at', cutoff)
        .select('id');
    // The lock trigger (P0001 entry_locked) answers a race past the 15 minutes the same way.
    if (error && error.code === 'P0001' && /entry_locked|entry_permanent/.test(error.message ?? '')) {
        throw refuse409(CASE_WORDS.entryLocked, 'CASE_ENTRY_LOCKED', fields);
    }
    if (error) throw new Error(`editCaseEntry: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.entryLocked, 'CASE_ENTRY_LOCKED', fields);
    caseChanged(organizationId, row.id, row.sensitivity);
    return { entryId: entry.id };
}

// ── Sensitivity and the access list ──────────────────────────────────────────────

export interface RaiseInput {
    tier: unknown;
    reason: unknown;
    /** To Sealed: the members kept on the list (the owner and the raiser always are). */
    keepUserIds?: unknown;
}

/** Raise the tier, never lower it, through hr_raise_sensitivity: to Sealed it prunes everyone not kept. */
export async function raiseCaseSensitivity(organizationId: string, caseId: string, actor: CaseActor, input: RaiseInput): Promise<{ caseId: string; tier: CaseTier }> {
    const read = await authorizeCase('raiseCaseSensitivity', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: false });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (!isCaseTier(input?.tier)) throw refuse400(CASE_WORDS.badInput, fields);
    const tier = input.tier;
    const reason = trimmed(input.reason);
    if (reason.length < 1 || reason.length > OUTCOME_REASON_MAX) throw refuse400(CASE_WORDS.reasonRequired, fields);
    if (!isCaseTier(row.sensitivity) || !isTierRaise(row.sensitivity, tier)) throw refuse409(CASE_WORDS.notARaise, 'CASE_NOT_A_RAISE', fields);
    let keep: number[] = [];
    if (input.keepUserIds !== undefined && input.keepUserIds !== null) {
        if (!Array.isArray(input.keepUserIds)) throw refuse400(CASE_WORDS.badInput, fields);
        keep = await membersInOrg(organizationId, input.keepUserIds, 'raiseCaseSensitivity', 'keepUserId');
    }
    const named = Array.from(new Set([...keep, actor.userId]));
    const { error } = await supabase.rpc('hr_raise_sensitivity', {
        p_org: organizationId, p_case: row.id, p_tier: tier, p_named: named, p_actor: actor.userId, p_reason: reason,
    });
    if (error) {
        const word = String(error.message ?? '');
        if (word.includes('not_a_raise')) throw refuse409(CASE_WORDS.notARaise, 'CASE_NOT_A_RAISE', fields);
        if (word.includes('case_not_found')) throw refuse404(CASE_WORDS.notFound, fields);
        if (word.includes('not_in_org')) {
            throw new SecurityDenial('That member is not in this organisation.', {
                auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.userId, caseId: row.id },
            });
        }
        throw new Error(`raiseCaseSensitivity: ${error.code ?? 'write failed'}`);
    }
    caseChanged(organizationId, row.id, tier);
    return { caseId: row.id, tier };
}

export interface AddAccessInput {
    userId: unknown;
    canWrite: unknown;
    reason?: unknown;
}

/** Put a member on the case's access list (who may write, by the adder's choice). They are told, and by whom. */
export async function addToCaseAccess(organizationId: string, caseId: string, actor: CaseActor, input: AddAccessInput): Promise<{ caseId: string }> {
    const read = await authorizeCase('addToCaseAccess', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (!isId(input?.userId) || typeof input.canWrite !== 'boolean') throw refuse400(CASE_WORDS.badInput, fields);
    const reasonText = input.reason === undefined || input.reason === null ? '' : trimmed(input.reason);
    if (reasonText.length > OUTCOME_REASON_MAX) throw refuse400(CASE_WORDS.badInput, fields);
    const [target] = await membersInOrg(organizationId, [input.userId], 'addToCaseAccess', 'targetUserId');
    const standing = await readMemberStanding(organizationId, target);
    if (standing.isClient || standing.departed) throw refuse409(CASE_WORDS.targetNotMember, 'CASE_TARGET_NOT_MEMBER', fields);
    const reasons = (await caseRecusalOf(organizationId, read.recusalCtx, [target])).get(target) ?? [];
    if (isParty(reasons) || target === row.linked_user_id) throw refuse409(CASE_WORDS.targetParty, 'CASE_TARGET_PARTY', fields);
    const { data: open, error: openErr } = await supabase.from('hr_case_access')
        .select('id')
        .eq('organization_id', organizationId).eq('case_id', row.id).eq('user_id', target).is('removed_at', null)
        .limit(1);
    if (openErr) throw new Error(`addToCaseAccess: ${openErr.code ?? 'read failed'}`);
    if (((open ?? []) as unknown[]).length > 0) throw refuse409(CASE_WORDS.onList, 'CASE_ON_LIST', fields);
    const { error } = await supabase.from('hr_case_access').insert({
        organization_id: organizationId, case_id: row.id, user_id: target, can_write: input.canWrite,
        added_by: actor.userId, added_reason: reasonText || null,
    });
    if (error && error.code === '23505') throw refuse409(CASE_WORDS.onList, 'CASE_ON_LIST', fields);
    if (error) throw new Error(`addToCaseAccess: ${error.code ?? 'write failed'}`);
    const [targetName, byName] = await Promise.all([memberName(organizationId, target), memberName(organizationId, actor.userId)]);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.accessAdded, kind: 'system', internal: true,
        message: `${targetName} added to the case by ${byName}.`,
    });
    if (target !== actor.userId) {
        // A recused target (not a party: refused above) reads the case withheld: told, but without its id.
        const withheld = reasons.length > 0;
        await notify({
            organizationId, to: { users: [target] }, kind: 'fyi', category: 'work', type: 'hr_case_added',
            source: CASE_NOTICE_SOURCE, ...(withheld ? {} : { sourceId: row.id }), title: 'You were added to a case', body: `By ${byName}`,
            link: withheld ? WITHHELD_NOTICE_LINK : caseLink(row.id), push: false, signal: 'none',
        });
    }
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/** The list's writers read at once (the access list is capped at 200: peopleOpsReads/case.ts CASE_ACCESS_LIST_MAX). */
const ACCESS_LIST_WRITERS_MAX = 201;

/**
 * Whether any of these list writers can still act on the case: a live member of the org (not departed, not deleted), not on
 * the Client role by its id (an unplaceable Client role counts nobody: fail closed), not its subject or applicant, and with
 * no recusal from it (caseRecusalOf on the case's own context). Strict: a failed read throws.
 */
async function anyWriterCanAct(organizationId: string, row: CaseAuthRow, ctx: CaseRecusalContext, ids: readonly number[]): Promise<boolean> {
    if (ids.length === 0) return false;
    const [roles, members] = await Promise.all([
        getSystemRoles(organizationId),
        supabase.from('users').select('id, role_id')
            .eq('organization_id', organizationId).in('id', [...ids]).is('deleted_at', null).is('departed_at', null)
            .limit(ids.length),
    ]);
    if (members.error) throw new Error(`removeFromCaseAccess: ${members.error.code ?? 'read failed'}`);
    const clientRoleId = roles?.client?.id;
    if (typeof clientRoleId !== 'number') return false;
    const live = ((members.data ?? []) as Array<{ id: number; role_id: number | null }>)
        .filter((m) => m.role_id !== clientRoleId && m.id !== row.subject_user_id && m.id !== row.linked_user_id)
        .map((m) => m.id);
    if (live.length === 0) return false;
    const recused = await caseRecusalOf(organizationId, ctx, live);
    return live.some((id) => (recused.get(id) ?? []).length === 0);
}

export interface RemoveAccessInput {
    userId: unknown;
    reason?: unknown;
}

/**
 * Take a member off the case's access list, gated as adding is (casework, full access and write), the case and the member
 * read in the org (another org's, or none; the ONE 404), the row closed with who and why (removed_at, never a delete), an
 * internal line, ONE securityAudit record, the id-less signal. A member who broke glass on the case stays; someone not on
 * the list is 409 in words. They are not told (their notice of being added stays). A case past Routine with no owner is
 * worked by the writers on its list: break glass reads it without write, and a caseworker reads a Sealed one withheld, so
 * cannot give it. Its last writer who can act (anyWriterCanAct) is not taken off, 409 in words. The rule is a little wider
 * than it must be (a case referred to command is also written by break-glass holders, and a Restricted one can still be
 * given at row level), never narrower.
 */
export async function removeFromCaseAccess(organizationId: string, caseId: string, actor: CaseActor, input: RemoveAccessInput): Promise<{ caseId: string }> {
    const read = await authorizeCase('removeFromCaseAccess', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (!isId(input?.userId)) throw refuse400(CASE_WORDS.badInput, fields);
    const reasonText = input.reason === undefined || input.reason === null ? '' : trimmed(input.reason);
    if (reasonText.length > OUTCOME_REASON_MAX) throw refuse400(CASE_WORDS.badInput, fields);
    const [target] = await membersInOrg(organizationId, [input.userId], 'removeFromCaseAccess', 'targetUserId');
    const { data: glass, error: glassErr } = await supabase.from('hr_case_glass')
        .select('id')
        .eq('organization_id', organizationId).eq('case_id', row.id).eq('actor_id', target)
        .limit(1);
    if (glassErr) throw new Error(`removeFromCaseAccess: ${glassErr.code ?? 'read failed'}`);
    if (((glass ?? []) as unknown[]).length > 0) throw refuse409(CASE_WORDS.glassStays, 'CASE_GLASS_STAYS', fields);
    if (row.sensitivity !== 'routine' && row.assigned_recruiter_id === null) {
        const { data: writers, error: writersErr } = await supabase.from('hr_case_access')
            .select('user_id')
            .eq('organization_id', organizationId).eq('case_id', row.id).eq('can_write', true).is('removed_at', null)
            .order('user_id', { ascending: true })
            .limit(ACCESS_LIST_WRITERS_MAX);
        if (writersErr) throw new Error(`removeFromCaseAccess: ${writersErr.code ?? 'read failed'}`);
        const ids = ((writers ?? []) as Array<{ user_id: number }>).map((w) => w.user_id).filter(isId);
        if (ids.includes(target) && !(await anyWriterCanAct(organizationId, row, read.recusalCtx, ids.filter((id) => id !== target)))) {
            throw refuse409(CASE_WORDS.lastWriter, 'CASE_LAST_WRITER', fields);
        }
    }
    const { data: closed, error } = await supabase.from('hr_case_access')
        .update({ removed_at: stampNow(), removed_by: actor.userId, removed_reason: reasonText || null })
        .eq('organization_id', organizationId).eq('case_id', row.id).eq('user_id', target).is('removed_at', null)
        .select('id');
    if (error) throw new Error(`removeFromCaseAccess: ${error.code ?? 'write failed'}`);
    if (((closed ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.notOnList, 'CASE_NOT_ON_LIST', fields);
    securityAudit({ event: 'hr.case.access_removed', outcome: 'removed', organizationId, actorUserId: actor.userId, caseId: row.id, targetUserId: target });
    const [targetName, byName] = await Promise.all([memberName(organizationId, target), memberName(organizationId, actor.userId)]);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.accessRemoved, kind: 'system', internal: true,
        message: `${targetName} removed from the case by ${byName}.`,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

// ── Break glass and the override ─────────────────────────────────────────────────

/**
 * Break glass: a holder opens a case to read with a typed reason of 20 or more characters. Never a case about you. It
 * adds you to the list read only, for good, writes its line forever, ONE securityAudit record, and tells the case's list
 * and owner. The subject is never told. A case the holder reads withheld opens only by its handle (`by`); by its raw id
 * it is the ONE 404.
 */
export async function breakGlass(organizationId: string, caseId: string, actor: CaseActor, reason: unknown, by: CaseNamedBy = 'id'): Promise<{ caseId: string }> {
    assertActor('breakGlass', organizationId, actor);
    const fields = { fn: 'breakGlass', organizationId, userId: actor.userId };
    if (!permissionSatisfied(actor.permissions, BREAK_GLASS_PERMISSION)) throw refuse403(CASE_WORDS.noPermission, 'CASE_PERMISSION', fields);
    if (!glassReasonOk(reason)) throw refuse400(CASE_WORDS.glassReason, fields);
    const why = String(reason);
    if (!isCaseId(caseId)) throw refuse404(CASE_WORDS.notFound, fields);
    const read = await readCaseAccess(organizationId, caseId, actor);
    if (!read || read.viewer.isClient || read.viewer.departed) throw refuse404(CASE_WORDS.notFound, fields);
    if (read.access.level === 'withheld' && by !== 'handle') throw refuse404(CASE_WORDS.notFound, fields);
    const row = read.caseRow;
    const f = { ...fields, caseId: row.id };
    if (actor.userId === row.subject_user_id || actor.userId === row.linked_user_id) throw refuse403(CASE_WORDS.glassOwnCase, 'CASE_GLASS_OWN', f);
    if (read.access.level === 'full') throw refuse409(CASE_WORDS.glassAlready, 'CASE_GLASS_ALREADY', f);
    const opened = caseAccess({ ...read.viewer, brokeGlass: true }, caseAccessRowOf(row));
    if (opened.level !== 'full') throw refuse403(WHY_WORDS[opened.why] ?? CASE_WORDS.noPermission, 'CASE_ACCESS', f);

    const { error: glassErr } = await supabase.from('hr_case_glass').insert({
        organization_id: organizationId, case_id: row.id, actor_id: actor.userId, reason: why,
    });
    if (glassErr) throw new Error(`breakGlass: ${glassErr.code ?? 'write failed'}`);
    // The audit follows the grant at once: the glass row opens the case, so whatever fails after it, the record exists.
    securityAudit({ event: 'hr.case.break_glass', outcome: 'overridden', organizationId, actorUserId: actor.userId, caseId: row.id });
    if (!read.viewer.access) {
        const { error } = await supabase.from('hr_case_access').insert({
            organization_id: organizationId, case_id: row.id, user_id: actor.userId, can_write: false,
            added_by: actor.userId, added_reason: 'Break glass',
        });
        if (error && error.code !== '23505') throw new Error(`breakGlass: ${error.code ?? 'access write failed'}`);
    }
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.breakGlass, kind: 'break_glass', internal: true,
        message: `Break glass by ${await memberName(organizationId, actor.userId)}. Reason: ${why.trim()}`,
    });

    // The list told (and the owner), never the subject, the applicant or the complainant, never the actor.
    const { data: list, error: listErr } = await supabase.from('hr_case_access')
        .select('user_id')
        .eq('organization_id', organizationId).eq('case_id', row.id).is('removed_at', null)
        .limit(1000);
    if (listErr) throw new Error(`breakGlass: ${listErr.code ?? 'list read failed'}`);
    const parties = new Set([row.subject_user_id, row.linked_user_id, row.complainant_user_id, actor.userId]);
    const told = Array.from(new Set([
        ...((list ?? []) as Array<{ user_id: number }>).map((r) => r.user_id),
        ...(isId(row.assigned_recruiter_id) ? [row.assigned_recruiter_id] : []),
    ])).filter((id) => isId(id) && !parties.has(id));
    // A recused member of the list reads the case withheld: told, but without its id.
    const { free, recused } = await splitByRecusal(organizationId, read.recusalCtx, told);
    if (free.length > 0) {
        await notify({
            organizationId, to: { users: free }, kind: 'fyi', category: 'work', type: 'hr_case_break_glass',
            source: CASE_NOTICE_SOURCE, sourceId: row.id, title: 'Break glass on a case you are on',
            body: 'Open the case to see who and why.', link: caseLink(row.id), push: false, signal: 'none',
        });
    }
    if (recused.length > 0) {
        await notify({
            organizationId, to: { users: recused }, kind: 'fyi', category: 'work', type: 'hr_case_break_glass',
            source: CASE_NOTICE_SOURCE, title: 'Break glass on a case you are on',
            body: 'You are recused from it.', link: WITHHELD_NOTICE_LINK, push: false, signal: 'none',
        });
    }
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/**
 * The recusal override: a holder who is recused, never as a party, acts anyway with a reason. ONE securityAudit record
 * and its line on the case. A recused reader reads the case withheld, so it is named by its handle (`by`; by its raw id
 * it is the ONE 404). The answer names the case only when caseAccess, after the override, lets the holder read it at
 * row level or more: lifting a recusal on a Sealed case they are not on leaves it withheld, and then the answer carries
 * no id.
 */
export async function overrideRecusal(organizationId: string, caseId: string, actor: CaseActor, reason: unknown, by: CaseNamedBy = 'id'): Promise<{ caseId: string | null }> {
    assertActor('overrideRecusal', organizationId, actor);
    const fields = { fn: 'overrideRecusal', organizationId, userId: actor.userId };
    if (!permissionSatisfied(actor.permissions, OVERRIDE_RECUSAL_PERMISSION)) throw refuse403(CASE_WORDS.noPermission, 'CASE_PERMISSION', fields);
    const why = trimmed(reason);
    if (why.length < 1 || String(reason).length > OVERRIDE_REASON_MAX) throw refuse400(CASE_WORDS.reasonRequired, fields);
    if (!isCaseId(caseId)) throw refuse404(CASE_WORDS.notFound, fields);
    const read = await readCaseAccess(organizationId, caseId, actor);
    if (!read || read.access.level === 'none') throw refuse404(CASE_WORDS.notFound, fields);
    if (read.access.level === 'withheld' && by !== 'handle') throw refuse404(CASE_WORDS.notFound, fields);
    const row = read.caseRow;
    const f = { ...fields, caseId: row.id };
    const party = isParty(read.viewer.recusal) || actor.userId === row.complainant_user_id;
    if (party) throw refuse403(CASE_WORDS.partyOverride, 'CASE_PARTY_OVERRIDE', f);
    if (read.viewer.recusal.length === 0) throw refuse409(CASE_WORDS.notRecused, 'CASE_NOT_RECUSED', f);
    if (read.viewer.overrode) throw refuse409(CASE_WORDS.alreadyOverrode, 'CASE_ALREADY_OVERRODE', f);
    const { error } = await supabase.from('hr_case_overrides').insert({
        organization_id: organizationId, case_id: row.id, user_id: actor.userId, reason: String(reason),
    });
    if (error) throw new Error(`overrideRecusal: ${error.code ?? 'write failed'}`);
    // The audit follows the grant at once: the override row lifts the recusal, so whatever fails after it, the record exists.
    securityAudit({ event: 'hr.case.recusal_overridden', outcome: 'overridden', organizationId, actorUserId: actor.userId, caseId: row.id });
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.override, kind: 'system', internal: true,
        message: `Recusal overridden by ${await memberName(organizationId, actor.userId)}. Reason: ${why}`,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    // caseAccess with the override counted: the id only for a holder it now lets read the case's row or more.
    const after = caseAccess({ ...read.viewer, overrode: true }, caseAccessRowOf(row));
    return { caseId: LEVEL_RANK[after.level] >= LEVEL_RANK.row ? row.id : null };
}

// ── Refer, ask, chase, extend, proceed, close ────────────────────────────────────

/**
 * Refer to command: the outcome `referred_command`, owed to the break-glass holders free of the case. Resolved by a
 * decision by any of them, or the case closing.
 */
export async function referToCommand(organizationId: string, caseId: string, actor: CaseActor, reason?: unknown): Promise<{ caseId: string }> {
    const read = await authorizeCase('referToCommand', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (row.outcome === 'referred_command') throw refuse409(CASE_WORDS.referred, 'CASE_REFERRED', fields);
    // A ban appeal goes to the ban desk (hr:refer_ban_appeal) and is decided on the Bans page, as closeCase says: referred to
    // command it would owe the break-glass holders a decision their only act (hr:close_case) refuses.
    if (row.kind === 'ban_appeal') throw refuse400(CASE_WORDS.appealNotClosable, fields);
    assertMoving(row, fields);
    const why = reason === undefined || reason === null ? '' : trimmed(reason);
    if (why.length > OUTCOME_REASON_MAX) throw refuse400(CASE_WORDS.badInput, fields);
    const holders = await usersHoldingPermission(organizationId, 'hr:case:break_glass');
    const recusal = holders.ids.length > 0 ? await caseRecusalOf(organizationId, read.recusalCtx, holders.ids) : new Map();
    const free = holders.ids.filter((id) => (recusal.get(id) ?? []).length === 0
        && id !== row.subject_user_id && id !== row.linked_user_id && id !== row.complainant_user_id);
    if (free.length === 0) throw refuse409(CASE_WORDS.noCommand, 'CASE_NO_COMMAND', fields);
    const { data, error } = await supabase.from('hr_applications')
        .update({ outcome: 'referred_command', outcome_reason: why || null, decided_by: actor.userId, decided_at: stampNow(), updated_at: stampNow() })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`referToCommand: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.referred, kind: 'decision', internal: true,
        message: `Referred to command by ${await memberName(organizationId, actor.userId)}.${why ? ` Reason: ${why}` : ''}`,
    });
    await notify({
        organizationId, to: { users: free }, kind: 'action', category: 'work', type: 'hr_case_referral',
        source: CASE_REFERRAL_SOURCE, sourceId: row.id, title: 'A case was referred to command', body: 'It needs a decision.',
        link: caseLink(row.id), push: false, signal: 'audience', signalAudience: { permission: 'hr:case:break_glass' },
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/** Ask the subject to respond: their owed response, due in the given days (the org's SLA by default). */
export async function askCaseResponse(organizationId: string, caseId: string, actor: CaseActor, dueDays?: unknown): Promise<{ caseId: string; dueAt: string }> {
    const read = await authorizeCase('askCaseResponse', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    assertMoving(row, fields);
    if (dueDays !== undefined && dueDays !== null
        && (!Number.isInteger(dueDays) || (dueDays as number) < CASE_SLA_DAYS.min || (dueDays as number) > CASE_SLA_DAYS.max)) {
        throw refuse400(CASE_WORDS.days, fields);
    }
    const subject = row.subject_user_id;
    if (!isId(subject)) throw refuse409(CASE_WORDS.noSubject, 'CASE_NO_SUBJECT', fields);
    const [standing, state, settings] = await Promise.all([
        readMemberStanding(organizationId, subject), readResponseState(organizationId, row.id), readCaseSettings(organizationId),
    ]);
    if (standing.departed) throw refuse409(CASE_WORDS.subjectLeft, 'CASE_SUBJECT_LEFT', fields);
    if (state === 'asked') throw refuse409(CASE_WORDS.alreadyAsked, 'CASE_ALREADY_ASKED', fields);
    const days = typeof dueDays === 'number' ? dueDays : settings.slaDays;
    const dueAt = new Date(Date.now() + days * DAY_MS).toISOString();
    const { error } = await supabase.from('hr_applications')
        .update({ stage_due_at: dueAt, updated_at: stampNow() })
        .eq('organization_id', organizationId)
        .eq('id', row.id);
    if (error) throw new Error(`askCaseResponse: ${error.code ?? 'write failed'}`);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.responseAsked, kind: 'system', internal: false,
        message: `Response asked by ${await memberName(organizationId, actor.userId)}, due ${dueAt.slice(0, 10)}.`,
    });
    await askNotice(organizationId, subject, row.id);
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id, dueAt };
}

/** The subject's owed "Respond" row: written by the ask, and again when the court hands back a case it took while asked. */
const askNotice = (organizationId: string, subject: number, caseId: string) => notify({
    organizationId, to: { users: [subject] }, kind: 'action', category: 'about_me', type: 'hr_case_response',
    source: CASE_RESPONSE_SOURCE, sourceId: caseId, title: 'Your response is asked', body: 'A case is waiting on your response.',
    link: caseLink(caseId), push: false, signal: 'none',
});

/** The subject's one response, once asked (the resolve pair of the ask). Anyone else is answered as if no case existed. */
export async function respondToCase(organizationId: string, caseId: string, actor: CaseActor, message: unknown): Promise<{ entryId: string }> {
    assertActor('respondToCase', organizationId, actor);
    const fields = { fn: 'respondToCase', organizationId, userId: actor.userId };
    const row = isCaseId(caseId) ? await readCaseAuthRow(organizationId, caseId) : null;
    if (!row || row.subject_user_id !== actor.userId) throw refuse404(CASE_WORDS.notFound, fields);
    const f = { ...fields, caseId: row.id };
    const standing = await readMemberStanding(organizationId, actor.userId);
    if (standing.departed) throw refuse404(CASE_WORDS.notFound, fields);
    const text = trimmed(message);
    if (text.length < 1 || text.length > ENTRY_MESSAGE_MAX) throw refuse400(CASE_WORDS.message, f);
    // A decided case, or one the court has, takes no response: said in words, nothing written.
    assertMoving(row, f);
    if (await readResponseState(organizationId, row.id) !== 'asked') throw refuse409(CASE_WORDS.nothingAsked, 'CASE_NOTHING_ASKED', f);
    const entryId = await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.response, kind: 'response', internal: false, message: text,
    });
    await resolveOwed(organizationId, CASE_RESPONSE_SOURCE, row.id, { by: 'user', userId: actor.userId });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { entryId };
}

/** Chase the asked response. A member who is away is not nagged: refused, nothing sent. */
export async function chaseCaseResponse(organizationId: string, caseId: string, actor: CaseActor): Promise<{ caseId: string }> {
    const read = await authorizeCase('chaseCaseResponse', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    assertMoving(row, fields);
    const subject = row.subject_user_id;
    if (!isId(subject) || await readResponseState(organizationId, row.id) !== 'asked') throw refuse409(CASE_WORDS.nothingAsked, 'CASE_NOTHING_ASKED', fields);
    if (await isAway(organizationId, subject)) throw refuse409(CASE_WORDS.subjectAway, 'CASE_SUBJECT_AWAY', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.chase, kind: 'system', internal: true,
        message: `Chased by ${await memberName(organizationId, actor.userId)}.`,
    });
    await notify({
        organizationId, to: { users: [subject] }, kind: 'fyi', category: 'about_me', type: 'hr_case_chase',
        source: CASE_NOTICE_SOURCE, sourceId: row.id, title: 'A reminder: your response is asked',
        body: 'A case is waiting on your response.', link: caseLink(row.id), push: false, signal: 'none',
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/** Move the case's due date on: days from the later of now and the current due date. */
export async function extendCaseDue(organizationId: string, caseId: string, actor: CaseActor, days: unknown): Promise<{ caseId: string; dueAt: string }> {
    const read = await authorizeCase('extendCaseDue', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    assertMoving(row, fields);
    if (!Number.isInteger(days) || (days as number) < CASE_SLA_DAYS.min || (days as number) > CASE_SLA_DAYS.max) throw refuse400(CASE_WORDS.days, fields);
    const current = row.stage_due_at ? Date.parse(row.stage_due_at) : NaN;
    const base = Number.isFinite(current) ? Math.max(Date.now(), current) : Date.now();
    const dueAt = new Date(base + (days as number) * DAY_MS).toISOString();
    let q = supabase.from('hr_applications')
        .update({ stage_due_at: dueAt, updated_at: stampNow() })
        .eq('organization_id', organizationId)
        .eq('id', row.id);
    q = row.stage_due_at === null ? q.is('stage_due_at', null) : q.eq('stage_due_at', row.stage_due_at);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`extendCaseDue: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.dueExtended, kind: 'system', internal: false,
        message: `Due date moved to ${dueAt.slice(0, 10)} by ${await memberName(organizationId, actor.userId)}.`,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id, dueAt };
}

// ── Stage moves ─────────────

/** The rungs a stage line names (the ones hr:move_case_stage moves between). */
const RUNG_WORDS: Readonly<Record<string, string>> = Object.freeze({
    requested: 'Requested', references_out: 'References out', panel: 'Panel', sign_off: 'Sign-off',
    reported: 'Reported', statement_taken: 'Statement taken',
});

export interface StageMoveInput {
    /** The stage the caller saw: the move is refused as a change when the case has moved since. */
    from: unknown;
    to: unknown;
    /** Optional, internal, at most 500 characters. */
    note?: unknown;
}

/**
 * hr:move_case_stage: move a vetting case one rung either way along its ladder (Requested, References out, Panel, Sign-off),
 * or a conduct case between Reported and Statement taken (the finding stays recordFinding's, the court sendToCourt's).
 * hr:recruiter, then authorizeCase (full, write) and assertMoving; a case referred to command stays where it is. A
 * compare-and-set on the stage the caller saw with no outcome yet: it stamps stage_entered_at and a fresh stage_due_at from
 * the org's case SLA (a response the subject was asked for keeps the date they were told), writes an attributed stage
 * line (internal), and signals the case.
 */
export async function moveCaseStage(organizationId: string, caseId: string, actor: CaseActor, input: StageMoveInput): Promise<{ caseId: string; stage: string; dueAt: string | null }> {
    const read = await authorizeCase('moveCaseStage', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { fn: 'moveCaseStage', organizationId, userId: actor.userId, caseId: row.id };
    assertMoving(row, fields);
    if (!STAGE_MOVE_RUNGS[row.kind as LadderKind]) throw refuse409(CASE_WORDS.stageOwnActs, 'CASE_STAGE_KIND', fields);
    if (row.outcome !== null) throw refuse409(CASE_WORDS.stageWithCommand, 'CASE_STAGE_COMMAND', fields);
    const from = input?.from;
    const to = input?.to;
    if (typeof from !== 'string' || typeof to !== 'string') throw refuse400(CASE_WORDS.badInput, fields);
    if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') throw refuse400(CASE_WORDS.badInput, fields);
    const note = trimmed(input.note);
    if (note.length > OUTCOME_REASON_MAX) throw refuse400(CASE_WORDS.noteTooLong, fields);
    if (from !== row.ladder_stage) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    const moves = stageMovesOf(row.kind, from);
    if (to !== moves.next && to !== moves.previous) throw refuse400(CASE_WORDS.stageStep, fields);

    const [settings, response] = await Promise.all([readCaseSettings(organizationId), readResponseState(organizationId, row.id)]);
    const now = Date.now();
    const dueAt = response === 'asked' && row.stage_due_at !== null ? row.stage_due_at : new Date(now + settings.slaDays * DAY_MS).toISOString();
    const { data, error } = await supabase.from('hr_applications')
        .update({ ladder_stage: to, stage_entered_at: new Date(now).toISOString(), stage_due_at: dueAt, updated_at: new Date(now).toISOString() })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('kind', row.kind)
        .eq('ladder_stage', from)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`moveCaseStage: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.stage, kind: 'stage', internal: true,
        message: `${to === moves.next ? 'Moved on' : 'Moved back'} to ${RUNG_WORDS[to] ?? to} by ${await memberName(organizationId, actor.userId)}.${note ? ` Note: ${note}` : ''}`,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id, stage: to, dueAt };
}

/** Proceed without the subject's response: a choice somebody makes, never a timeout; it closes their owed row. */
export async function proceedWithoutResponse(organizationId: string, caseId: string, actor: CaseActor): Promise<{ caseId: string }> {
    const read = await authorizeCase('proceedWithoutResponse', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    assertMoving(row, fields);
    if (await readResponseState(organizationId, row.id) !== 'asked') throw refuse409(CASE_WORDS.nothingAsked, 'CASE_NOTHING_ASKED', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.proceeded, kind: 'decision', internal: false,
        message: `Proceeding without the response: decided by ${await memberName(organizationId, actor.userId)}.`,
    });
    await resolveOwed(organizationId, CASE_RESPONSE_SOURCE, row.id, { by: 'user', userId: actor.userId });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/**
 * Close a case with a reason ("Opened in error" among them): the caseworker on it, or a break-glass holder deciding a
 * case referred to command (only that: on any other case the holder needs casework). It closes the referral and the
 * asked response.
 */
export async function closeCase(organizationId: string, caseId: string, actor: CaseActor, reason: unknown): Promise<{ caseId: string }> {
    const read = await authorizeCase('closeCase', organizationId, caseId, actor, {
        anyOf: [PEOPLE_OPS_CASEWORK_PERMISSION, BREAK_GLASS_PERMISSION], level: 'full', write: true,
    });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (row.outcome !== 'referred_command' && !permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION)) {
        throw refuse403(CASE_WORDS.noPermission, 'CASE_PERMISSION', fields);
    }
    assertMoving(row, fields);
    // A ban appeal is decided only by ban:decide_appeal, which writes the appeal row, lifts the ban or shows the reason on
    // the wall, and answers the owed ban row; closed here it would leave the appeal pending with nothing to resolve it.
    if (row.kind === 'ban_appeal') throw refuse400(CASE_WORDS.appealNotClosable, fields);
    const why = trimmed(reason);
    if (why.length < 1 || why.length > OUTCOME_REASON_MAX) throw refuse400(CASE_WORDS.reasonRequired, fields);
    // A transfer: a sanction's ends only posted or declined. Loaded on use: transfers.ts builds on this file.
    const transfers = row.kind === 'transfer' ? await import('./transfers.js') : null;
    if (transfers) await transfers.assertTransferClosable(organizationId, row.id, fields);
    // An application's file (the v15 view the case page sends decisions to) reads `status`: a closed one reads its closed word in
    // the same update, so the file never offers a hire over it (lib/db/hrRecruitment.ts applicationFileStatus).
    let q = supabase.from('hr_applications')
        .update({
            outcome: 'closed', outcome_reason: why, decided_by: actor.userId, decided_at: stampNow(), updated_at: stampNow(),
            ...(row.kind === 'application' ? { status: CLOSED_APPLICATION_FILE_STATUS } : {}),
        })
        .eq('organization_id', organizationId)
        .eq('id', row.id);
    q = row.outcome === null ? q.is('outcome', null) : q.eq('outcome', row.outcome);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`closeCase: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: CASE_LINE.closed, kind: 'decision', internal: true,
        message: `Closed by ${await memberName(organizationId, actor.userId)}. Reason: ${why}`,
    });
    await resolveCaseOwedWork(organizationId, row.id, { by: 'user', userId: actor.userId });
    // A closed application answers a required sponsor's ask too (its one recipient: no signal).
    if (row.kind === 'application') {
        await resolveNotifications({
            organizationId, source: SPONSOR_ASK_SOURCE, sourceId: row.id, resolvedBy: { by: 'user', userId: actor.userId }, scope: 'group', signal: 'none',
        });
    }
    if (transfers) await transfers.afterTransferClosed(organizationId, row.id, { by: 'user', userId: actor.userId });
    // A member's own clearance request closed is decided for them: told once (lib/db/vetting.ts, loaded on use).
    if (row.kind === 'vetting') await (await import('./vetting.js')).tellRequesterDecided(organizationId, row.id);
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

// ── The finding───────────────────────────────

/** A finding with sanctions is hr:manager's; without, the caseworker's. */
export const FINDING_SANCTIONS_PERMISSION = 'hr:manager' as const;

export const FINDING_WORDS_H4A = Object.freeze({
    notFinding: 'Choose upheld, not upheld, or upheld with no sanction.',
    sanctionsNeedUpheld: 'Only an upheld finding carries sanctions.',
    sanctionsNeedManager: 'Only People Ops managers record a finding with sanctions.',
    badSanction: "One of the sanctions isn't valid.",
    tooMany: 'A finding carries at most 10 sanctions, and at most one of each kind but a suspension.',
    financesOff: 'Finances is switched off, so a fine cannot be set.',
    governmentOff: 'Government is switched off, so a removal from office cannot be set.',
    fineAccount: 'Choose an active account for the fine.',
    notTheirSeat: 'That seat is not theirs.',
    shown: 'The words shown to them are at most 280 characters.',
} as const);

/** What a client sends for one sanction: its kind and its parameters (the server decides the key and the mode). */
export interface FindingSanctionInput {
    kind: unknown;
    params?: unknown;
}

export interface FindingInput {
    outcome: unknown;
    reason: unknown;
    /** The words the subject is shown (≤ 280); optional. */
    shown?: unknown;
    /** The stage the decider saw: the finding is a compare-and-set on it. */
    baseStage: unknown;
    sanctions?: unknown;
}

/** A rank or unit a client named is this org's (SecurityDenial otherwise). */
async function assertRefInOrg(organizationId: string, table: 'ranks' | 'units', id: number, fields: Fields): Promise<void> {
    const { data, error } = await supabase.from(table).select('id').eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) throw new Error(`recordFinding: ${error.code ?? 'read failed'}`);
    if (!data) throw new SecurityDenial('That is not in this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { ...fields, table } });
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/**
 * The client's sanctions, rebuilt on the server from an allowlist per kind (never spread): each id asserted in the org,
 * the mode decided here (a rank demotion is done only when the decider holds admin:user:update, else owed; a removal from
 * the org is always owed), the fine and the seat refused in words while their module is off. Answers the items for
 * hr_record_finding and for applySanctions after it.
 */
async function findingItems(organizationId: string, actor: CaseActor, subjectId: number, raw: unknown, fields: Fields): Promise<SanctionItem[]> {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
    if (raw.length > FINDING_ITEMS_MAX) throw refuse400(FINDING_WORDS_H4A.tooMany, fields);
    const seen = new Map<string, number>();
    const items: SanctionItem[] = [];
    for (const entry of raw as unknown[]) {
        const e = asRecord(entry);
        const kind = e.kind;
        if (!(HR_SANCTION_KINDS as readonly unknown[]).includes(kind)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
        const k = kind as SanctionKind;
        const count = (seen.get(k) ?? 0) + 1;
        seen.set(k, count);
        if (count > 1 && (ONE_PER_FINDING_KINDS as readonly string[]).includes(k)) throw refuse400(FINDING_WORDS_H4A.tooMany, fields);
        const p = asRecord(e.params);
        let params: Record<string, string | number | boolean | null>;
        let mode: SanctionItem['mode'] = 'does';
        let holderId: number | undefined;
        switch (k) {
            case 'conduct':
                if (!(CONDUCT_SANCTION_TYPES as readonly unknown[]).includes(p.type)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
                params = { type: p.type as string };
                break;
            case 'fine': {
                if (!isId(p.amount) || !isId(p.accountId)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
                if (!(await financesSwitchOn(organizationId))) throw refuse409(FINDING_WORDS_H4A.financesOff, 'FINDING_FINANCES_OFF', fields);
                const { data: account, error } = await supabase.from('treasury_accounts')
                    .select('id, is_active').eq('organization_id', organizationId).eq('id', p.accountId).maybeSingle();
                if (error) throw new Error(`recordFinding: ${error.code ?? 'account read failed'}`);
                if (!account || (account as { is_active: boolean | null }).is_active === false) throw refuse400(FINDING_WORDS_H4A.fineAccount, fields);
                params = { amount: p.amount, account_id: p.accountId };
                break;
            }
            case 'suspension': {
                const endsAt = suspensionEndFor(p.days);
                if (!(SUSPENDABLE_PRIVILEGES as readonly unknown[]).includes(p.privilege)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
                if (endsAt === null) throw refuse400(CASE_WORDS.days, fields);
                if ([...items].some((i) => i.kind === 'suspension' && i.params.privilege === p.privilege)) throw refuse400(FINDING_WORDS_H4A.tooMany, fields);
                params = { privilege: p.privilege as string, ends_at: endsAt };
                break;
            }
            case 'seat_removal': {
                if (!isId(p.holderId)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
                if (!(await isGovernmentEnabled(organizationId))) throw refuse409(FINDING_WORDS_H4A.governmentOff, 'FINDING_GOVERNMENT_OFF', fields);
                holderId = p.holderId;
                params = { holder_id: p.holderId };
                break;
            }
            case 'rank_demotion': {
                if (!isId(p.toRankId)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
                await assertRefInOrg(organizationId, 'ranks', p.toRankId, fields);
                params = { to_rank_id: p.toRankId };
                mode = permissionSatisfied(actor.permissions, 'admin:user:update') ? 'does' : 'owes';
                break;
            }
            case 'unit_transfer': {
                if (!isId(p.toUnitId)) throw refuse400(FINDING_WORDS_H4A.badSanction, fields);
                await assertRefInOrg(organizationId, 'units', p.toUnitId, fields);
                params = { to_unit_id: p.toUnitId };
                break;
            }
            default: // org_removal: always owed to admin:user:ban.
                params = {};
                mode = 'owes';
        }
        items.push({ key: count === 1 ? k : `${k}-${count}`, kind: k, mode, targetUserId: subjectId, params, ...(holderId ? { holderId } : {}) });
    }
    return items;
}

/** hr_record_finding's refusals, in words. */
function findingRefusal(message: string | undefined, fields: Fields): Error | null {
    switch (message) {
        case 'stale_stage': return refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
        case 'sanctions_need_upheld': return refuse400(FINDING_WORDS_H4A.sanctionsNeedUpheld, fields);
        case 'not_a_finding': return refuse400(FINDING_WORDS_H4A.notFinding, fields);
        case 'reason_required': return refuse400(CASE_WORDS.reasonRequired, fields);
        case 'invalid_sanctions': case 'court_only': case 'org_removal_owed': return refuse400(FINDING_WORDS_H4A.badSanction, fields);
        case 'case_not_found': return refuse404(CASE_WORDS.notFound, fields);
        case 'not_a_conduct_case': return refuse409(CASE_WORDS.notConduct, 'CASE_NOT_CONDUCT', fields);
        case 'no_subject': return refuse409(CASE_WORDS.noSubject, 'CASE_NO_SUBJECT', fields);
        case 'not_in_org': return new SecurityDenial(FINDING_WORDS_H4A.notTheirSeat, { auditEvent: 'authz.cross_org.denied', fields });
        default: return null;
    }
}

/** The subject is told a finding was recorded about them: fyi, about them, bell only, nobody else signalled. */
export const FINDING_ABOUT_YOU_WORDS = Object.freeze({ title: 'A finding was recorded about you', body: 'Open it to read what was decided.' });

/**
 * Record a conduct case's finding (`hr:record_finding`): the caseworker on it (hr:recruiter, full access, acting), with
 * sanctions hr:manager. ONE call to hr_record_finding: a compare-and-set on the stage the decider saw, and in one
 * transaction the outcome, ONE conduct entry for every upheld outcome, each suspension and a tracker row per item. Then
 * applySanctions carries out what the app does (the fine, a title-only seat, a rank change on the decider's permission)
 * and tells each desk what it owes; a side effect that fails stays open on its row, never lost. The referral and the
 * asked response close; the subject is told (bell). Answers ids only.
 */
export async function recordFinding(organizationId: string, caseId: string, actor: CaseActor, input: FindingInput): Promise<{ caseId: string; sanctionIds: string[] }> {
    const read = await authorizeCase('recordFinding', organizationId, caseId, actor, { anyOf: CASEWORK, level: 'full', write: true });
    const row = read.caseRow;
    const fields = { organizationId, userId: actor.userId, caseId: row.id };
    if (row.kind !== 'conduct') throw refuse409(CASE_WORDS.notConduct, 'CASE_NOT_CONDUCT', fields);
    assertMoving(row, fields);
    if (!(FINDING_OUTCOMES as readonly unknown[]).includes(input?.outcome)) throw refuse400(FINDING_WORDS_H4A.notFinding, fields);
    const outcome = input.outcome as FindingOutcome;
    const why = trimmed(input.reason);
    if (why.length < 1 || why.length > OUTCOME_REASON_MAX) throw refuse400(CASE_WORDS.reasonRequired, fields);
    const shown = trimmed(input.shown);
    if (shown.length > OUTCOME_SHOWN_MAX) throw refuse400(FINDING_WORDS_H4A.shown, fields);
    const baseStage = trimmed(input.baseStage);
    if (!baseStage) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    if (!isId(row.subject_user_id)) throw refuse409(CASE_WORDS.noSubject, 'CASE_NO_SUBJECT', fields);
    const subjectId = row.subject_user_id;

    const asked = Array.isArray(input.sanctions) ? input.sanctions : [];
    if (asked.length > 0 && outcome !== 'upheld') throw refuse400(FINDING_WORDS_H4A.sanctionsNeedUpheld, fields);
    if (asked.length > 0 && !permissionSatisfied(actor.permissions, FINDING_SANCTIONS_PERMISSION)) {
        throw refuse403(FINDING_WORDS_H4A.sanctionsNeedManager, 'FINDING_SANCTIONS_PERMISSION', fields);
    }
    const items = await findingItems(organizationId, actor, subjectId, input.sanctions, fields);

    const { data, error } = await supabase.rpc('hr_record_finding', {
        p_org: organizationId,
        p_case: row.id,
        p_outcome: outcome,
        p_reason: why,
        p_shown: shown,
        p_decided_by: actor.userId,
        p_sanctions: items.map((i) => ({ key: i.key, kind: i.kind, mode: i.mode, params: i.params })),
        p_base_stage: baseStage,
    });
    if (error) {
        throw findingRefusal(error.message, { organizationId, userId: actor.userId, caseId: row.id })
            ?? new Error(`recordFinding: ${error.code ?? 'write failed'}`);
    }
    const result = asRecord(data);
    const suspensionIds = Array.isArray(result.suspensionIds) ? (result.suspensionIds as unknown[]).filter((s): s is string => typeof s === 'string') : [];

    // After the transaction, each best-effort (the finding stands; a row left open is owed work, not lost work).
    let sanctionIds: string[] = Array.isArray(result.sanctionIds) ? (result.sanctionIds as unknown[]).filter((s): s is string => typeof s === 'string') : [];
    if (items.length > 0) {
        try {
            const applied = await applySanctions(organizationId, { kind: 'hr', id: actor.userId }, { kind: 'hr_case', id: row.id }, items);
            sanctionIds = applied.map((r) => r.sanctionId);
        } catch (err) {
            log.warn('a finding was recorded but its sanctions were left open', { organizationId, caseId: row.id, err });
        }
    }
    for (const suspensionId of suspensionIds) await tellSuspended(organizationId, subjectId, suspensionId);
    if (outcome !== 'not_upheld') {
        try {
            await notify({
                organizationId, to: { users: [subjectId] }, kind: 'fyi', category: 'about_me', type: 'hr_finding',
                source: CASE_NOTICE_SOURCE, sourceId: row.id, title: FINDING_ABOUT_YOU_WORDS.title, body: FINDING_ABOUT_YOU_WORDS.body,
                link: caseLink(row.id), push: false, signal: 'none',
            });
        } catch (err) {
            log.warn('the subject of a finding was not told', { organizationId, caseId: row.id, err });
        }
    }
    await resolveCaseOwedWork(organizationId, row.id, { by: 'user', userId: actor.userId });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id, sanctionIds };
}

// ── The kept v15 names ───────────────────────────────────────────────────────────

/**
 * The v15 HR names kept while their screens are mounted act by id on 028's case table: two remain, the vetting record's read and save (`hr:get_application_data`,
 * `hr:update_application_data`; the case file's VettingChecks). The v15 application file's six retired with it. Each reads a case's file (its vetting and interview data) or writes to it, so
 * each passes only at caseAccess `full`, and with canWrite to write, on every row, a plain application (kind `application`, Routine) too: its applicant reads none of it (caseAccess rule 1,
 * 028's internal line) and a recused reader is capped at withheld, as on the case page. Anything less is ONE 404, the same as a row that is missing or in another org. No row's id rides
 * `hr_update` (the writers send `{ kind: 'case' }`, whatever the tier).
 */
export async function legacyCaseReach(organizationId: string, applicationId: unknown, actor: CaseActor, mode: 'read' | 'write'): Promise<void> {
    assertActor('legacyCaseReach', organizationId, actor);
    const fields = { fn: 'legacyCaseReach', organizationId, userId: actor.userId };
    const row = isCaseId(applicationId) ? await readCaseAuthRow(organizationId, applicationId) : null;
    if (!row) throw refuse404(CASE_WORDS.notFound, fields);
    const read = await readCaseAccess(organizationId, row.id, actor);
    const access = read?.access;
    if (!access || access.level !== 'full' || (mode === 'write' && !access.canWrite)) throw refuse404(CASE_WORDS.notFound, { ...fields, caseId: row.id });
}

// ── The court states (Justice contract item 4; server-internal) ──────────────────

const COURT_ID_RE = /^[A-Za-z0-9:_.-]{1,64}$/;
const FINDING_WORDS: Readonly<Record<CourtFinding, string>> = Object.freeze({
    not_proven: 'not proven', proven: 'proven', proven_no_sanction: 'proven, no sanction', lapsed: 'lapsed',
});

async function readConductForCourt(fn: string, org: string, hrCaseId: string): Promise<CaseAuthRow> {
    if (!org) throw new Error(`${fn}: organizationId is required`);
    const fields = { fn, organizationId: org };
    const row = isCaseId(hrCaseId) ? await readCaseAuthRow(org, hrCaseId) : null;
    if (!row) throw refuse404(CASE_WORDS.notFound, fields);
    if (row.kind !== 'conduct') throw refuse409(CASE_WORDS.notConduct, 'CASE_NOT_CONDUCT', { ...fields, caseId: row.id });
    return row;
}

/** A conduct case goes to the court: it waits at `with_court`, its stage kept in `court_from_stage`. One log line. */
export const sendToCourt: SendToCourt = async (org, hrCaseId, governmentCaseId, by) => {
    const row = await readConductForCourt('sendToCourt', org, hrCaseId);
    const fields = { organizationId: org, caseId: row.id };
    if (typeof governmentCaseId !== 'string' || !COURT_ID_RE.test(governmentCaseId)) throw new Error('sendToCourt: governmentCaseId is not an id');
    if (!isId(by)) throw new Error('sendToCourt: by is required');
    await membersInOrg(org, [by], 'sendToCourt', 'by');
    // A case referred to command is open (isOpen) but command's to decide, so the court does not take it: said as that,
    // never as decided (the Justice referral refuses it too, lib/db/government/justice/refer.ts).
    if (row.outcome === 'referred_command') throw refuse409(CASE_WORDS.withCommand, 'CASE_WITH_COMMAND', fields);
    if (row.outcome !== null) throw refuse409(CASE_WORDS.decided, 'CASE_DECIDED', fields);
    const from = row.ladder_stage;
    if (from === COURT_LADDER_STAGE) throw refuse409(CASE_WORDS.withCourt, 'CASE_WITH_COURT', fields);
    if (!(COURT_FROM_STAGES as readonly (string | null)[]).includes(from)) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    const { data, error } = await supabase.from('hr_applications')
        .update({ ladder_stage: COURT_LADDER_STAGE, court_from_stage: from, stage_entered_at: stampNow(), updated_at: stampNow() })
        .eq('organization_id', org)
        .eq('id', row.id)
        .eq('ladder_stage', from as string)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`sendToCourt: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    await writeLine(org, row.id, {
        by, action: CASE_LINE.courtSent, kind: 'stage', internal: true,
        message: `Sent to the court by ${await memberName(org, by)}.`, link: { source: 'government_case', id: governmentCaseId },
    });
    // The court has it now, and the subject's response is not taken while it does (respondToCase): their owed "Respond"
    // row closes with it, never left live with nothing to do. A case handed back still asked is asked again (returnFromCourt).
    if (await readResponseState(org, row.id) === 'asked') await resolveOwed(org, CASE_RESPONSE_SOURCE, row.id, { by: 'system', reason: 'withdrawn' });
    caseChanged(org, row.id, row.sensitivity);
};

/** The court hands the case back (its case withdrawn, or the member left): the stage it came from is restored. One line. */
export const returnFromCourt: ReturnFromCourt = async (org, hrCaseId, reason) => {
    if (!(COURT_RETURN_REASONS as readonly string[]).includes(reason)) throw new Error('returnFromCourt: unknown reason');
    const row = await readConductForCourt('returnFromCourt', org, hrCaseId);
    const fields = { organizationId: org, caseId: row.id };
    if (row.outcome !== null || row.ladder_stage !== COURT_LADDER_STAGE) throw refuse409(CASE_WORDS.notWithCourt, 'CASE_NOT_WITH_COURT', fields);
    const back = row.court_from_stage;
    if (!(COURT_FROM_STAGES as readonly (string | null)[]).includes(back)) throw new Error('returnFromCourt: the case holds no stage to return to');
    const { data, error } = await supabase.from('hr_applications')
        .update({ ladder_stage: back, court_from_stage: null, stage_entered_at: stampNow(), updated_at: stampNow() })
        .eq('organization_id', org)
        .eq('id', row.id)
        .eq('ladder_stage', COURT_LADDER_STAGE)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`returnFromCourt: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    await writeLine(org, row.id, {
        by: null, action: CASE_LINE.courtReturned, kind: 'stage', internal: true,
        message: reason === 'withdrawn' ? 'Back from the court: its case was withdrawn.' : 'Back from the court: the member left.',
    });
    // A response still asked when the court took the case is owed again (sendToCourt closed that row); a member who left owes nothing.
    const subject = row.subject_user_id;
    if (reason === 'withdrawn' && isId(subject) && await readResponseState(org, row.id) === 'asked'
        && !(await readMemberStanding(org, subject)).departed) await askNotice(org, subject, row.id);
    caseChanged(org, row.id, row.sensitivity);
};

/**
 * A judgment closes a case the court has with "Decided by judgment" (`referred_court`); on a case already closed (a
 * Dispute's) it writes the judgment's line and changes no outcome. One line either way.
 */
export const closeByJudgment: CloseByJudgment = async (org, hrCaseId, judgmentId, finding) => {
    if (!(COURT_FINDINGS as readonly string[]).includes(finding)) throw new Error('closeByJudgment: unknown finding');
    if (typeof judgmentId !== 'string' || !COURT_ID_RE.test(judgmentId)) throw new Error('closeByJudgment: judgmentId is not an id');
    const row = await readConductForCourt('closeByJudgment', org, hrCaseId);
    const fields = { organizationId: org, caseId: row.id };
    const line: Line = {
        by: null, action: CASE_LINE.judgment, kind: 'decision', internal: true,
        message: `Decided by judgment: ${FINDING_WORDS[finding]}.`, link: { source: 'judgment', id: judgmentId },
    };
    if (row.outcome !== null) {
        await writeLine(org, row.id, line);
        caseChanged(org, row.id, row.sensitivity);
        return;
    }
    if (row.ladder_stage !== COURT_LADDER_STAGE) throw refuse409(CASE_WORDS.notWithCourt, 'CASE_NOT_WITH_COURT', fields);
    const { data, error } = await supabase.from('hr_applications')
        .update({ outcome: COURT_OUTCOME, decided_at: stampNow(), updated_at: stampNow() })
        .eq('organization_id', org)
        .eq('id', row.id)
        .eq('ladder_stage', COURT_LADDER_STAGE)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`closeByJudgment: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse409(CASE_WORDS.changed, 'CASE_CHANGED', fields);
    await writeLine(org, row.id, line);
    await resolveCaseOwedWork(org, row.id, { by: 'system', reason: 'closed' });
    caseChanged(org, row.id, row.sensitivity);
};
