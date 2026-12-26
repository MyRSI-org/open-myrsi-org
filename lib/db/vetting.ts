// =============================================================================
// Vetting decided on the case, and every clearance grant files one.
// =============================================================================
//   hr:request_clearance  A member asks for a clearance level: ONE write, a self-filed vetting case (Restricted by
//                         default, the org's vetting tier), the level asked kept in vetting_data, their reason the first
//                         entry. A caseworker opens a vetting case about a member from Casework (origin staff, at
//                         Requested, the org's vetting tier), the level under consideration in vetting_data, their reason
//                         the first entry (internal). One open vetting case per member. hr:decide_vetting hr:recruiter,
//                         through caseAccess: granted or refused (a refusal needs its reason). A grant WRITES the
//                         clearance (and stamps clearance_reviewed_at) only when the decider holds
//                         admin:user:manage_clearance, the grant clamp applied first; otherwise the case is decided and
//                         the clearance is owed to that permission's holders (lib/db/clearanceNotices.ts). The record's
//                         direct grant (admin:update_user_clearance, admin:bulk_update_user_clearances; lib/db/users.ts)
//                         files a vetting case decided in the same act through fileGrantedVettingCase: origin staff,
//                         outcome granted, the granter as decider, their reason (or the record's words) as the decision
//                         line. A level that answers an open owed People Ops grant (the case granted that level,
//                         vetting_data.grantedClearanceId) writes a line on that case instead, once the level is written
//                         (a case's lines are permanent, 028), and the owed row is resolved by the clearance change as
//                         any grant's is: one decision, one record. Refusals are in words (RenderableDenial); every
//                         client id is asserted in the org first (SecurityDenial); ids only in audits. Every write emits
//                         the case's hr_update (`{ kind: 'case' }`, never an id).

import { supabase } from './common.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { authorizeCase, caseChanged, memberName, resolveCaseOwedWork, writeLine, type CaseActor } from './hrCases.js';
import { readCaseAccess, readMemberStanding } from './caseAccess.js';
import { assertIdsInOrg } from './assertIds.js';
import { caseRecusalOf } from './recusal.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { effectiveClearanceLevels } from './clearanceLapse.js';
import { CLEARANCE_WRITE_PERMISSION, clearanceGrantOwed, clearanceGrantsOwed, oweClearanceGrant, resolveClearanceReview } from './clearanceNotices.js';
import { CLEARANCE_REVIEWED_LEVEL } from '../clearanceLapse.js';
import { notify } from './notifications.js';
import { CASE_SLA_DAYS, DEFAULT_CASE_TIERS, OUTCOME_REASON_MAX, isCaseTier, type CaseTier } from '../peopleOps.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.vetting' });

/** Who decides a vetting case. */
export const VETTING_DECIDE_PERMISSION = 'hr:recruiter' as const;
/** The two decisions this slice writes (028's outcome words). */
export const VETTING_DECISIONS = ['granted', 'refused'] as const;
export type VettingDecision = typeof VETTING_DECISIONS[number];
/** v15's referral word for a vetting case: the mounted v15 case file reads a vetting case by it. */
export const VETTING_REFERRAL_SOURCE = 'SECURITY_VETTING' as const;
/** The rung a decided vetting case stands on (the record's grant files it there too). */
export const VETTING_DECIDED_STAGE = 'sign_off' as const;
/** The record's decision line when the granter gave no reason. */
export const RECORD_GRANT_LINE = 'Granted on the member’s record.';

export const VETTING_WORDS = Object.freeze({
    badInput: "That request isn't valid.",
    reasonRequired: 'Give a reason (up to 500 characters).',
    reasonTooLong: 'Keep the reason to 500 characters.',
    alreadyOpen: 'A clearance request is already open for you.',
    // A vetting case staff hold about the member: they are told they cannot ask now, never that a request of theirs is open
    // or that a case about them is.
    notNow: "You can't ask for a clearance at the moment.",
    held: 'You already hold that clearance.',
    lower: 'That is below your clearance. Ask for a higher level.',
    notMember: 'Only a member of the org can be vetted.',
    left: 'They have left the org.',
    notVetting: "That isn't a vetting case.",
    decided: 'This case is decided.',
    changed: 'The case changed while you were on it. Reload to see it.',
    noLevel: 'Choose the level to grant.',
    levelNotInOrg: 'That clearance level is not in this organisation.',
    ownClearance: 'Someone else grants or renews your own clearance.',
    noPermission: "You don't have permission to do that.",
    memberNotInOrg: 'That member is not in this organisation.',
    selfCase: "You can't open a case about yourself.",
    theirHeld: 'They already hold that clearance.',
    theirLower: 'That is below their clearance. Choose a higher level.',
    theirOpen: 'A vetting case is already open for them.',
    // A recused opener is refused before any case about the member is read, in words no case decides; an open case the
    // opener reads withheld answers nothing: a case opens beside it.
    openerRecused: 'You are recused from cases about them.',
} as const);

type Fields = Record<string, unknown>;
const refuse = (words: string, clientCode: string, httpStatus: 400 | 403 | 409, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.hr_vetting.denied' : 'hr.vetting.refused',
        outcome: httpStatus === 403 ? 'denied' : 'refused', clientCode, httpStatus, fields,
    });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const DAY_MS = 86_400_000;

function assertActor(fn: string, organizationId: string, actor: CaseActor): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
}

/** A reason of at most 500 characters, trimmed; '' when none was given. Refused in words when too long. */
export function vettingReasonOf(raw: unknown, fields: Fields): string {
    const why = trimmed(raw);
    if (why.length > OUTCOME_REASON_MAX) throw refuse(VETTING_WORDS.reasonTooLong, 'VETTING_REASON', 400, fields);
    return why;
}

export interface ClearanceRung { id: number; level: number; name: string }

/** The clearance level is this org's (SecurityDenial otherwise); its rung. */
export async function assertClearanceInOrg(organizationId: string, levelId: number, fn: string): Promise<ClearanceRung> {
    const { data, error } = await supabase.from('security_clearances')
        .select('id, level, name')
        .eq('organization_id', organizationId)
        .eq('id', levelId)
        .maybeSingle();
    if (error) throw new Error(`${fn}: ${error.code ?? 'clearance read failed'}`);
    if (!data) {
        throw new SecurityDenial(VETTING_WORDS.levelNotInOrg, { auditEvent: 'authz.cross_org.denied', fields: { fn, organizationId, levelId } });
    }
    const r = data as { id: number; level: number; name: string | null };
    return { id: r.id, level: Math.max(0, Math.floor(Number(r.level) || 0)), name: trimmed(r.name) || `Level ${r.level}` };
}

const levelLabel = (r: ClearanceRung): string => `L${r.level} · ${r.name}`;

/** The org's vetting tier and SLA; an org with no hr_settings row reads the column defaults. */
async function readVettingSettings(organizationId: string): Promise<{ tier: CaseTier; slaDays: number }> {
    const { data, error } = await supabase.from('hr_settings')
        .select('default_tier_vetting, case_sla_days')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`vetting: ${error.code ?? 'settings read failed'}`);
    const r = data as { default_tier_vetting: string; case_sla_days: number } | null;
    const tier = r && isCaseTier(r.default_tier_vetting) && r.default_tier_vetting !== 'sealed' ? r.default_tier_vetting : DEFAULT_CASE_TIERS.vetting;
    const sla = r && Number.isInteger(r.case_sla_days) && r.case_sla_days >= CASE_SLA_DAYS.min && r.case_sla_days <= CASE_SLA_DAYS.max
        ? r.case_sla_days : CASE_SLA_DAYS.fallback;
    return { tier, slaDays: sla };
}

interface MemberRow {
    name: string | null;
    display_name: string | null;
    rsi_handle: string | null;
    clearance_level_id: number | null;
    clearance_reviewed_at: string | null;
}

/** The member's own row (org-scoped): their names and their stored clearance. Strict. */
async function readMember(organizationId: string, memberId: number, fn: string): Promise<MemberRow> {
    const { data, error } = await supabase.from('users')
        .select('name, display_name, rsi_handle, clearance_level_id, clearance_reviewed_at')
        .eq('organization_id', organizationId)
        .eq('id', memberId)
        .maybeSingle();
    if (error || !data) throw new Error(`${fn}: ${error?.code ?? 'member read failed'}`);
    return data as MemberRow;
}

/** The stored level's number (0 for none or a level that cannot be placed). */
async function storedLevelOf(organizationId: string, levelId: number | null): Promise<number> {
    if (!isId(levelId)) return 0;
    const { data, error } = await supabase.from('security_clearances')
        .select('level')
        .eq('organization_id', organizationId)
        .eq('id', levelId)
        .maybeSingle();
    if (error) throw new Error(`vetting: ${error.code ?? 'clearance read failed'}`);
    return Math.max(0, Math.floor(Number((data as { level?: unknown } | null)?.level) || 0));
}

/** The vetting case row for the case writers: its own columns plus the level asked. */
const insertCase = async (organizationId: string, row: Record<string, unknown>): Promise<string> => {
    const { data, error } = await supabase.from('hr_applications').insert({ organization_id: organizationId, ...row }).select('id').single();
    if (error || !data) throw new Error(`vetting: ${error?.code ?? 'case write failed'}`);
    return String((data as { id: string }).id);
};

/** Remove a case this module just wrote (its lines go with it, ON DELETE CASCADE). Never throws; logged. */
export async function withdrawFiledCase(organizationId: string, caseId: string): Promise<void> {
    const { error } = await supabase.from('hr_applications').delete().eq('organization_id', organizationId).eq('id', caseId).eq('kind', 'vetting');
    if (error) log.error('a part-written vetting case was not removed', { organizationId, caseId, code: error.code });
}

const nameOf = (m: MemberRow): string => trimmed(m.display_name) || trimmed(m.name) || 'Unknown';

/** The level the member holds as it reads (the lapse applied). */
async function heldLevelOf(organizationId: string, m: MemberRow): Promise<number> {
    const [holds] = await effectiveClearanceLevels(organizationId, [{
        level: await storedLevelOf(organizationId, m.clearance_level_id), reviewedAt: m.clearance_reviewed_at,
    }]);
    return holds;
}

/**
 * Who filed the vetting cases about the member that are still open (undecided, or referred to command); null when none.
 * Strict. Their own ask open wins: a staff case can open beside one the opener reads withheld.
 */
async function vettingOpenFor(organizationId: string, memberId: number, fn: string): Promise<'self' | 'staff' | null> {
    const { data, error } = await supabase.from('hr_applications')
        .select('origin')
        .eq('organization_id', organizationId)
        .eq('kind', 'vetting')
        .eq('subject_user_id', memberId)
        .or('outcome.is.null,outcome.eq.referred_command')
        .limit(5);
    if (error) throw new Error(`${fn}: ${error.code ?? 'case read failed'}`);
    const rows = (data ?? []) as Array<{ origin: string | null }>;
    if (rows.length === 0) return null;
    // Only the member's own ask is theirs; anything else open about them is staff's.
    return rows.some((r) => r.origin === 'self') ? 'self' : 'staff';
}

/** The open vetting cases about a member, by id (one the opener may read blocks a second; a small bound all the same). */
async function openVettingCaseIds(organizationId: string, memberId: number, fn: string): Promise<string[]> {
    const { data, error } = await supabase.from('hr_applications')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('kind', 'vetting')
        .eq('subject_user_id', memberId)
        .or('outcome.is.null,outcome.eq.referred_command')
        .order('created_at', { ascending: true })
        .limit(5);
    if (error) throw new Error(`${fn}: ${error.code ?? 'case read failed'}`);
    return ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
}

/**
 * One open vetting case a member is a read before the write, held by no index (that is a migration). Two filings that pass
 * the read at once both write; each then reads the member's open cases again, and the earlier of any two that block each
 * other (created_at, then id: both read the same rows, so both agree) stands. The later one is taken back by its own filer
 * and refused in the read's own words. `blocks` says which other open case counts (a staff opening: one the opener may
 * read). Answers the standing case's origin, or null when this filing stands. A failed read takes this filing back and
 * throws (nothing is left half-checked).
 */
async function earlierOpenCase(organizationId: string, memberId: number, caseId: string, fn: string, blocks: (id: string) => Promise<boolean> = async () => true): Promise<{ origin: string | null } | null> {
    const { data, error } = await supabase.from('hr_applications')
        .select('id, created_at, origin')
        .eq('organization_id', organizationId)
        .eq('kind', 'vetting')
        .eq('subject_user_id', memberId)
        .or('outcome.is.null,outcome.eq.referred_command')
        .order('created_at', { ascending: true })
        .limit(10);
    if (error) {
        await withdrawFiledCase(organizationId, caseId);
        throw new Error(`${fn}: ${error.code ?? 'case read failed'}`);
    }
    const rows = (data ?? []) as Array<{ id: string; created_at: string | null; origin: string | null }>;
    const mine = rows.find((r) => r.id === caseId);
    const key = (r: { id: string; created_at: string | null }) => `${r.created_at ?? ''}|${r.id}`;
    for (const other of rows) {
        if (other.id === caseId) continue;
        if (mine && key(other) > key(mine)) continue;
        if (await blocks(other.id)) return { origin: other.origin };
    }
    return null;
}

// ── hr:request_clearance ─────────────────────────────────────────────────────────

/** hr:request_clearance: the member's own vetting case (origin self), ONE server write. */
export async function requestClearance(organizationId: string, actor: CaseActor, input: { levelId: unknown; reason: unknown }): Promise<{ caseId: string }> {
    assertActor('requestClearance', organizationId, actor);
    const memberId = actor.userId;
    const fields: Fields = { fn: 'requestClearance', organizationId, userId: memberId };
    if (!isId(input?.levelId)) throw refuse(VETTING_WORDS.badInput, 'VETTING_INVALID', 400, fields);
    const why = vettingReasonOf(input.reason, fields);
    if (why.length < 1) throw refuse(VETTING_WORDS.reasonRequired, 'VETTING_REASON', 400, fields);
    const asked = await assertClearanceInOrg(organizationId, input.levelId, 'requestClearance');

    const standing = await readMemberStanding(organizationId, memberId);
    if (standing.departed || standing.isClient) throw refuse(VETTING_WORDS.notMember, 'VETTING_NOT_MEMBER', 409, fields);
    const m = await readMember(organizationId, memberId, 'requestClearance');
    // The level they hold as it reads (the lapse applied).
    const holds = await heldLevelOf(organizationId, m);
    if (asked.level < holds) throw refuse(VETTING_WORDS.lower, 'VETTING_LOWER', 409, fields);
    if (asked.level === holds && asked.level < CLEARANCE_REVIEWED_LEVEL) throw refuse(VETTING_WORDS.held, 'VETTING_HELD', 409, fields);

    // Their own ask open: said so. A case staff hold about them: they cannot ask now, in words that name no case (the code too).
    const open = await vettingOpenFor(organizationId, memberId, 'requestClearance');
    if (open === 'self') throw refuse(VETTING_WORDS.alreadyOpen, 'VETTING_OPEN', 409, fields);
    if (open === 'staff') throw refuse(VETTING_WORDS.notNow, 'VETTING_NOT_NOW', 409, fields);

    const settings = await readVettingSettings(organizationId);
    const now = Date.now();
    const caseId = await insertCase(organizationId, {
        applicant_name: nameOf(m),
        applicant_discord_id: '',
        rsi_handle: trimmed(m.rsi_handle),
        status: null,
        referral_source: VETTING_REFERRAL_SOURCE,
        // v15's words, so the mounted v15 case file reads the ask (it parses no structure from them).
        notes: `REQUESTED LEVEL: Level ${asked.level} (${asked.name})\n\nJUSTIFICATION: ${why}`,
        linked_user_id: memberId,
        subject_user_id: memberId,
        kind: 'vetting',
        ladder_stage: 'requested',
        outcome: null,
        origin: 'self',
        origin_id: String(memberId),
        sensitivity: settings.tier,
        assigned_recruiter_id: null,
        stage_entered_at: new Date(now).toISOString(),
        stage_due_at: new Date(now + settings.slaDays * DAY_MS).toISOString(),
        vetting_data: { requestedClearanceId: asked.id },
    });
    // A second ask filed at the same moment (or a staff case opened meanwhile) that came first: this one goes back.
    const earlier = await earlierOpenCase(organizationId, memberId, caseId, 'requestClearance');
    if (earlier) {
        await withdrawFiledCase(organizationId, caseId);
        throw earlier.origin === 'self'
            ? refuse(VETTING_WORDS.alreadyOpen, 'VETTING_OPEN', 409, fields)
            : refuse(VETTING_WORDS.notNow, 'VETTING_NOT_NOW', 409, fields);
    }
    try {
        await writeLine(organizationId, caseId, {
            by: memberId, action: 'opened', kind: 'statement', internal: false, statementBy: memberId,
            message: `Asked for ${levelLabel(asked)}. ${why}`,
        });
    } catch (e) {
        await withdrawFiledCase(organizationId, caseId);
        throw e;
    }
    caseChanged(organizationId, caseId, settings.tier);
    return { caseId };
}

// ── hr:open_vetting ──────────────────────────

export interface OpenVettingInput { subjectUserId: unknown; levelId: unknown; reason: unknown }

/**
 * hr:open_vetting: a caseworker (hr:recruiter, re-checked on the RESOLVED set) opens a vetting case about a member from
 * Casework's Open a case. The member is asserted in the org (SecurityDenial), a member of it (never a Client by role id,
 * never departed) and not the opener; the level under consideration is the org's (assertClearanceInOrg) and is judged as a
 * member's own ask is; one open vetting case per member that the opener may read. ONE case: origin staff, at Requested, the
 * org's vetting tier, the level in vetting_data, nothing in `notes` (the subject's read shows it), the reason its first
 * entry (internal), the opener its owner. A recused opener is refused before any case about the member is read, so no answer
 * of this act tells them one exists; an open case the opener reads withheld blocks nothing: the new case opens beside it, so
 * the answer is the one for a member with no case. No notice: nothing is owed until it is decided.
 */
export async function openVetting(organizationId: string, actor: CaseActor, input: OpenVettingInput): Promise<{ caseId: string }> {
    assertActor('openVetting', organizationId, actor);
    const fields: Fields = { fn: 'openVetting', organizationId, userId: actor.userId };
    if (!permissionSatisfied(actor.permissions, VETTING_DECIDE_PERMISSION)) throw refuse(VETTING_WORDS.noPermission, 'VETTING_PERMISSION', 403, fields);
    if (!isId(input?.subjectUserId) || !isId(input.levelId)) throw refuse(VETTING_WORDS.badInput, 'VETTING_INVALID', 400, fields);
    const why = vettingReasonOf(input.reason, fields);
    if (why.length < 1) throw refuse(VETTING_WORDS.reasonRequired, 'VETTING_REASON', 400, fields);
    const [memberId] = await assertIdsInOrg('users', [input.subjectUserId], organizationId, {
        fn: 'openVetting', message: VETTING_WORDS.memberNotInOrg, field: 'subjectUserId',
    });
    if (memberId === actor.userId) throw refuse(VETTING_WORDS.selfCase, 'VETTING_SELF', 409, fields);
    const asked = await assertClearanceInOrg(organizationId, input.levelId, 'openVetting');

    const standing = await readMemberStanding(organizationId, memberId);
    if (standing.departed) throw refuse(VETTING_WORDS.left, 'VETTING_MEMBER_LEFT', 409, fields);
    if (standing.isClient) throw refuse(VETTING_WORDS.notMember, 'VETTING_NOT_MEMBER', 409, fields);
    // Recusal first, before anything reads a case about them: the refusal is the same whether one is open or not.
    const recusal = await caseRecusalOf(organizationId, { subjectId: memberId, statementAuthorIds: [], namedIds: [] }, [actor.userId]);
    if ((recusal.get(actor.userId) ?? []).length > 0) throw refuse(VETTING_WORDS.openerRecused, 'VETTING_RECUSED', 403, fields);
    const m = await readMember(organizationId, memberId, 'openVetting');
    const holds = await heldLevelOf(organizationId, m);
    if (asked.level < holds) throw refuse(VETTING_WORDS.theirLower, 'VETTING_LOWER', 409, fields);
    if (asked.level === holds && asked.level < CLEARANCE_REVIEWED_LEVEL) throw refuse(VETTING_WORDS.theirHeld, 'VETTING_HELD', 409, fields);
    const openIds = await openVettingCaseIds(organizationId, memberId, 'openVetting');
    if (openIds.length > 0) {
        // Named only to an opener who may read it. One withheld from them (Sealed withholds its subject) blocks
        // nothing: the case opens beside it, as for a member with no case, so no answer tells them it exists.
        const seen = await Promise.all(openIds.map((id) => readCaseAccess(organizationId, id, actor)));
        const readable = seen.some((s) => s !== null && (s.access.level === 'full' || s.access.level === 'row'));
        if (readable) throw refuse(VETTING_WORDS.theirOpen, 'VETTING_OPEN', 409, fields);
    }

    const settings = await readVettingSettings(organizationId);
    const owner = actor.userId;
    const now = Date.now();
    const caseId = await insertCase(organizationId, {
        applicant_name: nameOf(m),
        applicant_discord_id: '',
        rsi_handle: trimmed(m.rsi_handle),
        status: null,
        referral_source: VETTING_REFERRAL_SOURCE,
        linked_user_id: memberId,
        subject_user_id: memberId,
        kind: 'vetting',
        ladder_stage: 'requested',
        outcome: null,
        origin: 'staff',
        origin_id: String(actor.userId),
        sensitivity: settings.tier,
        assigned_recruiter_id: owner,
        claimed_at: new Date(now).toISOString(),
        stage_entered_at: new Date(now).toISOString(),
        stage_due_at: new Date(now + settings.slaDays * DAY_MS).toISOString(),
        vetting_data: { requestedClearanceId: asked.id },
    });
    // Another opening the opener may read that came first (filed at the same moment): this one goes back.
    const readableToOpener = async (id: string) => {
        const seen = await readCaseAccess(organizationId, id, actor);
        return seen !== null && (seen.access.level === 'full' || seen.access.level === 'row');
    };
    if (await earlierOpenCase(organizationId, memberId, caseId, 'openVetting', readableToOpener)) {
        await withdrawFiledCase(organizationId, caseId);
        throw refuse(VETTING_WORDS.theirOpen, 'VETTING_OPEN', 409, fields);
    }
    try {
        await writeLine(organizationId, caseId, {
            by: actor.userId, action: 'opened', kind: 'note', internal: true,
            message: `Opened to consider ${levelLabel(asked)} by ${await memberName(organizationId, actor.userId)}. Reason: ${why}`,
        });
    } catch (e) {
        await withdrawFiledCase(organizationId, caseId);
        throw e;
    }
    caseChanged(organizationId, caseId, settings.tier);
    return { caseId };
}

// ── The requester told ───────────────────────────────────────

/** The notice a member gets when a clearance request they filed is decided: generic words, their Requests tab. */
export const CLEARANCE_DECIDED_NOTICE = Object.freeze({
    type: 'clearance_request_decided',
    title: 'Your clearance request has been decided',
    link: '?view=me&tab=requests',
} as const);

/**
 * A member is told once that a clearance request they filed themselves (origin self) is decided: granted or refused
 * (decideVetting), or closed on the case (closeCase). One bell notice through notify(), an information row (fyi, about me)
 * in generic words: no level, no reason, no decider; the link opens Me › Requests, where their own request reads. A request
 * staff filed, or a member who has left, is told nothing. Never throws: logged (the decision stands).
 */
export async function tellRequesterDecided(organizationId: string, caseId: string): Promise<void> {
    try {
        const { data, error } = await supabase.from('hr_applications')
            .select('origin, subject_user_id')
            .eq('organization_id', organizationId)
            .eq('id', caseId)
            .eq('kind', 'vetting')
            .maybeSingle();
        if (error) throw new Error(error.code ?? 'case read failed');
        const r = data as { origin: string | null; subject_user_id: number | null } | null;
        if (!r || r.origin !== 'self' || !isId(r.subject_user_id)) return;
        if ((await readMemberStanding(organizationId, r.subject_user_id)).departed) return;
        await notify({
            organizationId, to: { users: [r.subject_user_id] }, kind: 'fyi', category: 'about_me',
            type: CLEARANCE_DECIDED_NOTICE.type, title: CLEARANCE_DECIDED_NOTICE.title, link: CLEARANCE_DECIDED_NOTICE.link,
        });
    } catch (e) {
        log.warn('the member was not told their clearance request was decided', { organizationId, caseId, kind: e instanceof Error ? e.name : typeof e });
    }
}

// ── hr:decide_vetting ────────────────────────────────────────────────────────────

/**
 * A vetting case's record (vetting_data, the vetting form's own fields among it) and the updated_at it was read at: the level
 * it asked for is `requestedClearanceId`. A grant writes the record back whole with the level granted beside it, only over
 * the record as read, so no save of the form is lost.
 */
async function vettingRecordOf(organizationId: string, caseId: string): Promise<{ held: Record<string, unknown>; readAt: string | null; asked: number | null }> {
    const { data, error } = await supabase.from('hr_applications')
        .select('vetting_data, updated_at')
        .eq('organization_id', organizationId)
        .eq('id', caseId)
        .maybeSingle();
    if (error) throw new Error(`decideVetting: ${error.code ?? 'case read failed'}`);
    const row = data as { vetting_data?: unknown; updated_at?: string | null } | null;
    const v = row?.vetting_data;
    const held = v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
    const id = held.requestedClearanceId;
    return { held, readAt: row?.updated_at ?? null, asked: isId(id) ? id : null };
}

export interface DecideVettingInput { caseId: unknown; decision: unknown; levelId?: unknown; reason?: unknown }
export interface DecideVettingResult {
    caseId: string;
    decision: VettingDecision;
    /** A grant: written (the decider writes clearances), owed (told to those who do), or untold (the owed notice failed: logged). */
    clearance: 'written' | 'owed' | 'untold' | null;
}

/**
 * hr:decide_vetting. The case through authorizeCase (hr:recruiter, full, write); a vetting case still open; its member a
 * live member. Granted names the level (the one asked when none is sent), asserted in the org; refused needs a reason.
 * A grant by a holder of admin:user:manage_clearance passes the grant clamp BEFORE the decision is written, then writes
 * the clearance and its stamp (lib/db/users.ts writeVettedClearance); any other grant is owed to those holders.
 */
export async function decideVetting(organizationId: string, actor: CaseActor, input: DecideVettingInput): Promise<DecideVettingResult> {
    assertActor('decideVetting', organizationId, actor);
    const caseId = typeof input?.caseId === 'string' ? input.caseId : '';
    const read = await authorizeCase('decideVetting', organizationId, caseId, actor, { anyOf: [VETTING_DECIDE_PERMISSION], level: 'full', write: true });
    const row = read.caseRow;
    const fields: Fields = { fn: 'decideVetting', organizationId, userId: actor.userId, caseId: row.id };
    if (row.kind !== 'vetting') throw refuse(VETTING_WORDS.notVetting, 'VETTING_NOT_VETTING', 409, fields);
    if (row.outcome !== null && row.outcome !== 'referred_command') throw refuse(VETTING_WORDS.decided, 'VETTING_DECIDED', 409, fields);
    const decision = (VETTING_DECISIONS as readonly unknown[]).includes(input.decision) ? input.decision as VettingDecision : null;
    if (decision === null) throw refuse(VETTING_WORDS.badInput, 'VETTING_INVALID', 400, fields);
    const why = vettingReasonOf(input.reason, fields);
    if (decision === 'refused' && why.length < 1) throw refuse(VETTING_WORDS.reasonRequired, 'VETTING_REASON', 400, fields);
    const memberId = row.subject_user_id;
    if (!isId(memberId)) throw refuse(VETTING_WORDS.notMember, 'VETTING_NOT_MEMBER', 409, fields);

    // The level: a grant's (sent, else the one asked), asserted in the org before anything is written.
    const sent = input.levelId === undefined || input.levelId === null ? null : input.levelId;
    if (sent !== null && !isId(sent)) throw refuse(VETTING_WORDS.badInput, 'VETTING_INVALID', 400, fields);
    const record = await vettingRecordOf(organizationId, row.id);
    const levelId = sent ?? record.asked;
    if (decision === 'granted' && levelId === null) throw refuse(VETTING_WORDS.noLevel, 'VETTING_NO_LEVEL', 400, fields);
    const level = levelId === null ? null : await assertClearanceInOrg(organizationId, levelId, 'decideVetting');

    const standing = await readMemberStanding(organizationId, memberId);
    if (standing.departed) throw refuse(VETTING_WORDS.left, 'VETTING_MEMBER_LEFT', 409, fields);
    if (standing.isClient) throw refuse(VETTING_WORDS.notMember, 'VETTING_NOT_MEMBER', 409, fields);
    const held = (await readMember(organizationId, memberId, 'decideVetting')).clearance_level_id;

    const writes = decision === 'granted' && permissionSatisfied(actor.permissions, CLEARANCE_WRITE_PERMISSION);
    // Loaded on use: users.ts files a vetting case on the record's grant through this file.
    const users = writes ? await import('./users.js') : null;
    if (users && level) await users.assertCanGrantClearanceLevel(actor.userId, level.id, organizationId, 'decideVetting');

    // A grant keeps the level it granted beside the one asked (the record written back whole, only over the record as read: a
    // form save between the read and here refuses as a change), so the record's write of an owed grant finds this case.
    const keepsLevel = decision === 'granted' && level !== null;
    const readMs = record.readAt ? Date.parse(record.readAt) : NaN;
    const nowIso = new Date(Number.isFinite(readMs) ? Math.max(Date.now(), readMs + 1) : Date.now()).toISOString();
    const grantedLevel = keepsLevel && level ? { vetting_data: { ...record.held, grantedClearanceId: level.id } } : {};
    // A decision is the ladder's last rung, so a decided case's rail never sits on an earlier one. Written whatever stage
    // was read: a move back between the read and this write never leaves a decided case on Panel.
    const signedOff = { ladder_stage: VETTING_DECIDED_STAGE, stage_entered_at: nowIso };
    let claim = supabase.from('hr_applications')
        .update({ outcome: decision, outcome_reason: why || null, decided_by: actor.userId, decided_at: nowIso, updated_at: nowIso, ...grantedLevel, ...signedOff })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('kind', 'vetting');
    claim = row.outcome === null ? claim.is('outcome', null) : claim.eq('outcome', row.outcome);
    if (keepsLevel) claim = record.readAt === null ? claim.is('updated_at', null) : claim.eq('updated_at', record.readAt);
    const { data: won, error } = await claim.select('id');
    if (error) throw new Error(`decideVetting: ${error.code ?? 'write failed'}`);
    if (((won ?? []) as unknown[]).length === 0) throw refuse(VETTING_WORDS.changed, 'VETTING_CHANGED', 409, fields);

    const by = { by: 'user' as const, userId: actor.userId };
    const name = await memberName(organizationId, actor.userId);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: 'vetting_decided', kind: 'decision', internal: true,
        message: decision === 'granted' && level
            ? `Granted ${levelLabel(level)} by ${name}.${why ? ` Reason: ${why}` : ''}${writes ? '' : ' The clearance is owed to whoever writes clearances.'}`
            : `Refused by ${name}. Reason: ${why}`,
    });
    await resolveCaseOwedWork(organizationId, row.id, by);

    let clearance: DecideVettingResult['clearance'] = null;
    if (decision === 'granted' && level) {
        if (users) {
            try {
                await users.writeVettedClearance(organizationId, memberId, level.id, actor.userId);
                clearance = 'written';
            } catch (e) {
                // Decided, but not written: owed instead, so it is never silently lost.
                log.error('a granted vetting could not write the clearance: owed instead', { organizationId, caseId: row.id, kind: e instanceof Error ? e.name : typeof e });
                clearance = await oweOrUntold(organizationId, memberId, row.id, level.id);
            }
        } else {
            clearance = await oweOrUntold(organizationId, memberId, row.id, level.id);
        }
    }
    // A vetting decided for the member at the level they hold answers that level's owed review (a written grant already
    // answered it as a change of clearance).
    if (clearance !== 'written' && level && level.id === held) await resolveClearanceReview(organizationId, memberId, by);
    await tellRequesterDecided(organizationId, row.id);
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id, decision, clearance };
}

async function oweOrUntold(organizationId: string, memberId: number, caseId: string, levelId: number): Promise<'owed' | 'untold'> {
    try {
        await oweClearanceGrant(organizationId, memberId, levelId);
        return 'owed';
    } catch (e) {
        log.error('an owed clearance grant was not told', { organizationId, caseId, kind: e instanceof Error ? e.name : typeof e });
        return 'untold';
    }
}

// ── The record's direct grant (lib/db/users.ts) ──────────────────────────────────

/**
 * True only when no other live member (never a Client, never actively banned) holds the clearance writer's permission, by
 * the gate's answer. A capped list or a read that failed is "someone else may": the own grant stays refused.
 */
async function nobodyElseGrants(organizationId: string, deciderId: number): Promise<boolean> {
    try {
        const others = await usersHoldingPermission(organizationId, CLEARANCE_WRITE_PERMISSION, {
            excludeUserIds: [deciderId], excludeClients: true, excludeBanned: true,
        });
        return others.ids.length === 0 && !others.saturated;
    } catch (e) {
        log.warn('the other clearance writers were not read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return false;
    }
}

/**
 * The People Ops case whose owed grant a record write of `levelId` answers: an owed clearance grant still open for the
 * member, and their newest granted vetting case granted that level. Null when none matches. Strict: a failed read throws.
 */
async function owedGrantCaseOf(organizationId: string, memberId: number, levelId: number): Promise<{ id: string; sensitivity: CaseTier } | null> {
    if (!(await clearanceGrantOwed(organizationId, memberId))) return null;
    const row = await newestGrantedVettingOf(organizationId, memberId);
    // A case decided before 16.0 never carries grantedClearanceId (written from 16.0 on); its level is the one it was asked
    // for, where it says, else the owed grant's own. Without it the record filed a second granted case beside it.
    const level = row?.levelId ?? levelId;
    if (!row || level !== levelId) return null;
    return { id: row.id, sensitivity: row.sensitivity };
}

/**
 * A member's newest granted vetting case: its id, tier, and the level it granted, null where it names none. Only those ids
 * leave vetting_data here, never its reason, checks or notes. Strict: a failed read throws.
 */
async function newestGrantedVettingOf(organizationId: string, memberId: number): Promise<{ id: string; sensitivity: CaseTier; levelId: number | null } | null> {
    const { data, error } = await supabase.from('hr_applications').select('id, vetting_data, sensitivity')
        .eq('organization_id', organizationId)
        .eq('kind', 'vetting')
        .eq('subject_user_id', memberId)
        .eq('outcome', 'granted')
        .order('decided_at', { ascending: false })
        .limit(1);
    if (error) throw new Error(`vetting: ${error.code ?? 'case read failed'}`);
    const row = ((data ?? []) as Array<{ id: string; vetting_data: unknown; sensitivity: string | null }>)[0];
    if (!row) return null;
    const v = row.vetting_data;
    const vd = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
    const level = vd.grantedClearanceId ?? vd.requestedClearanceId ?? null;
    return {
        id: String(row.id),
        sensitivity: isCaseTier(row.sensitivity) ? row.sensitivity : DEFAULT_CASE_TIERS.vetting,
        levelId: isId(level) ? level : null,
    };
}

/**
 * The level an owed `clearance_grant` asks to be written for this member (the newest granted vetting's, newestGrantedVettingOf):
 * its id and name, or null when no grant is owed, no granted case names a level, or the level is no longer this org's.
 * What a clearance writer's Needs you row says and sets (writeOwedClearance); never the vetting's reason, checks or notes.
 * Strict: a failed read throws.
 */
export async function owedGrantLevelOf(organizationId: string, memberId: number): Promise<{ id: number; name: string } | null> {
    if (!organizationId) throw new Error('owedGrantLevelOf: organizationId is required');
    if (!isId(memberId) || !(await clearanceGrantOwed(organizationId, memberId))) return null;
    const row = await newestGrantedVettingOf(organizationId, memberId);
    if (!row || row.levelId === null) return null;
    const { data, error } = await supabase.from('security_clearances')
        .select('id, level, name')
        .eq('organization_id', organizationId)
        .eq('id', row.levelId)
        .maybeSingle();
    if (error) throw new Error(`vetting: ${error.code ?? 'clearance read failed'}`);
    const r = data as { id: number; level: number; name: string | null } | null;
    return r ? { id: r.id, name: levelLabel({ id: r.id, level: Math.max(0, Math.floor(Number(r.level) || 0)), name: trimmed(r.name) || `Level ${r.level}` }) } : null;
}

/** A keyset page (PostgREST cuts every response at 1,000 rows), and ids per `.in()` read. */
const PAGE = 1000;
const ID_CHUNK = 200;

/** An instant in microseconds, as Postgres orders it (Date.parse stops at the millisecond); NaN for none. */
const micros = (iso: string): number => Date.parse(iso) * 1000 + Number((/\.\d{3}(\d{1,3})/.exec(iso)?.[1] ?? '').padEnd(3, '0'));

/** `a` is newer than `b` in newestGrantedVettingOf's order (decided_at descending, which puts a case never decided first). */
function newer(a: string | null, b: string | null): boolean {
    if (a === null || b === null) return a === null && b !== null;
    return micros(a) > micros(b);
}

/**
 * owedGrantLevelOf for many members at once (people_needs_you's owed grants, lib/db/peopleOpsReads/clearanceGrant.ts), by the
 * same rule, in three reads however many members: the members a grant is still owed for (clearanceGrantsOwed) beside every
 * granted vetting of theirs (keyset-paged, never cut at 1,000; of vetting_data only the two level ids leave the database, by
 * JSON path, never its reason, checks or notes), the newest of each as newestGrantedVettingOf orders them; then the levels they
 * name. Each member asked has an entry: the level (its id and name) and its rung (null when the stored level is not a
 * number), or null. Strict: a failed read throws.
 */
export async function owedGrantLevelsOf(
    organizationId: string, memberIds: readonly number[],
): Promise<Map<number, { level: { id: number; name: string }; rung: number | null } | null>> {
    if (!organizationId) throw new Error('owedGrantLevelsOf: organizationId is required');
    const ids = [...new Set(memberIds.filter(isId))];
    const out = new Map<number, { level: { id: number; name: string }; rung: number | null } | null>();
    if (ids.length === 0) return out;
    type Granted = { id: string; subject_user_id: number; decided_at: string | null; granted: unknown; requested: unknown };
    const readGranted = async (chunk: number[]): Promise<Granted[]> => {
        const rows: Granted[] = [];
        let after = '';
        for (;;) {
            let q = supabase.from('hr_applications')
                .select('id, subject_user_id, decided_at, granted:vetting_data->grantedClearanceId, requested:vetting_data->requestedClearanceId')
                .eq('organization_id', organizationId)
                .eq('kind', 'vetting')
                .in('subject_user_id', chunk)
                .eq('outcome', 'granted');
            if (after) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
            if (error) throw new Error(`vetting: ${error.code ?? 'case read failed'}`);
            const page = (data ?? []) as Granted[];
            rows.push(...page);
            if (page.length < PAGE) return rows;
            const last = String(page[page.length - 1].id);
            if (last <= after) throw new Error('vetting: the granted cases read did not advance');
            after = last;
        }
    };
    const chunks: number[][] = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
    const [owed, granted] = await Promise.all([
        clearanceGrantsOwed(organizationId, ids),
        Promise.all(chunks.map(readGranted)).then((pages) => pages.flat()),
    ]);
    // The newest granted vetting of each member, and the level it granted.
    const newest = new Map<number, Granted>();
    for (const r of granted) {
        const held = newest.get(r.subject_user_id);
        if (!held || newer(r.decided_at, held.decided_at)) newest.set(r.subject_user_id, r);
    }
    const levelIdOf = new Map<number, number>();
    for (const id of ids) {
        const row = owed.has(id) ? newest.get(id) : undefined;
        const level = row ? row.granted ?? row.requested ?? null : null;
        if (isId(level)) levelIdOf.set(id, level);
    }
    const levelIds = [...new Set(levelIdOf.values())];
    const levels = new Map<number, { id: number; level: unknown; name: string | null }>();
    for (let i = 0; i < levelIds.length; i += ID_CHUNK) {
        const chunk = levelIds.slice(i, i + ID_CHUNK);
        const { data, error } = await supabase.from('security_clearances')
            .select('id, level, name')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error(`vetting: ${error.code ?? 'clearance read failed'}`);
        for (const r of (data ?? []) as Array<{ id: number; level: unknown; name: string | null }>) levels.set(r.id, r);
    }
    for (const id of ids) {
        const levelId = levelIdOf.get(id);
        const r = levelId !== undefined ? levels.get(levelId) : undefined;
        if (!r) { out.set(id, null); continue; }
        const n = Number(r.level);
        out.set(id, {
            level: { id: r.id, name: levelLabel({ id: r.id, level: Math.max(0, Math.floor(n || 0)), name: trimmed(r.name) || `Level ${r.level}` }) },
            rung: Number.isFinite(n) ? n : null,
        });
    }
    return out;
}

/**
 * What a record grant leaves: a case it filed (written before the clearance), or the owed case it answers, whose line
 * (`line`) waits for the clearance write: 028 keeps every line of a case for good (hr_case_log_locked refuses a delete), so
 * a line saying the level was written is written only once it was (settleRecordGrant).
 */
export interface RecordGrant { caseId: string; line?: { by: number; message: string; sensitivity: CaseTier } }

/** Undo a record grant whose clearance write failed: the case it filed. An owed case holds nothing of it yet. Never throws. */
export async function withdrawRecordGrant(organizationId: string, grant: RecordGrant): Promise<void> {
    if (grant.line) return;
    return withdrawFiledCase(organizationId, grant.caseId);
}

/** After the clearance is written: the owed case's line saying so. Never throws (the level stands); a failed line is logged. */
export async function settleRecordGrant(organizationId: string, grant: RecordGrant): Promise<void> {
    if (!grant.line) return;
    try {
        await writeLine(organizationId, grant.caseId, { by: grant.line.by, action: 'vetting_clearance_written', kind: 'system', internal: true, message: grant.line.message });
        caseChanged(organizationId, grant.caseId, grant.line.sensitivity);
    } catch (e) {
        log.error('the written clearance was not lined on its owed case', { organizationId, caseId: grant.caseId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/**
 * The vetting case a direct grant files, decided in the same act (origin staff, outcome granted, the granter as decider, their
 * reason or the record's words as the decision line). Written BEFORE the clearance; the caller removes it again
 * (withdrawRecordGrant) when the clearance write fails. A level answering an owed grant files nothing: its line on that case is
 * the caller's to write once the clearance is (settleRecordGrant). The level is the caller's, already asserted in the org. Refused
 * for the granter's own clearance (a grant or a renewal needs a second person, as caseAccess bars a subject from their own case;
 * the system Admin role included) unless nobody else in the org could grant it (a one-admin org must still be able to renew its
 * admin before the lapse; the case still files, the granter as decider). Strict: throws on a failed write, leaving nothing behind.
 */
export async function fileGrantedVettingCase(
    organizationId: string,
    input: { memberId: number; levelId: number; deciderId: number; reason: string },
): Promise<RecordGrant> {
    if (!organizationId) throw new Error('fileGrantedVettingCase: organizationId is required');
    if (!isId(input?.memberId) || !isId(input.levelId) || !isId(input.deciderId)) throw new Error('fileGrantedVettingCase: ids are required');
    if (input.memberId === input.deciderId && !(await nobodyElseGrants(organizationId, input.deciderId))) {
        throw refuse(VETTING_WORDS.ownClearance, 'VETTING_OWN_CLEARANCE', 403, { fn: 'fileGrantedVettingCase', organizationId, userId: input.deciderId });
    }
    const level = await assertClearanceInOrg(organizationId, input.levelId, 'fileGrantedVettingCase');
    // The level answers a People Ops grant still owed: a line on that case (once the level is written), never a second
    // "granted" case.
    const owed = await owedGrantCaseOf(organizationId, input.memberId, level.id);
    if (owed) {
        const said = trimmed(input.reason).slice(0, OUTCOME_REASON_MAX);
        const message = `${levelLabel(level)} written on the member’s record by ${await memberName(organizationId, input.deciderId)}.${said ? ` Reason: ${said}` : ''}`;
        return { caseId: owed.id, line: { by: input.deciderId, message, sensitivity: owed.sensitivity } };
    }
    const m = await readMember(organizationId, input.memberId, 'fileGrantedVettingCase');
    const settings = await readVettingSettings(organizationId);
    const nowIso = new Date().toISOString();
    const why = trimmed(input.reason).slice(0, OUTCOME_REASON_MAX);
    const caseId = await insertCase(organizationId, {
        applicant_name: nameOf(m),
        applicant_discord_id: '',
        rsi_handle: trimmed(m.rsi_handle),
        status: null,
        referral_source: VETTING_REFERRAL_SOURCE,
        linked_user_id: input.memberId,
        subject_user_id: input.memberId,
        kind: 'vetting',
        ladder_stage: VETTING_DECIDED_STAGE,
        outcome: 'granted',
        outcome_reason: why || RECORD_GRANT_LINE,
        decided_by: input.deciderId,
        decided_at: nowIso,
        origin: 'staff',
        origin_id: String(input.deciderId),
        sensitivity: settings.tier,
        assigned_recruiter_id: null,
        stage_entered_at: nowIso,
        vetting_data: { requestedClearanceId: level.id },
    });
    try {
        await writeLine(organizationId, caseId, {
            by: input.deciderId, action: 'vetting_decided', kind: 'decision', internal: true,
            message: `Granted ${levelLabel(level)} on the member’s record by ${await memberName(organizationId, input.deciderId)}.${why ? ` Reason: ${why}` : ''}`,
        });
    } catch (e) {
        await withdrawFiledCase(organizationId, caseId);
        throw e;
    }
    caseChanged(organizationId, caseId, settings.tier);
    return { caseId };
}
