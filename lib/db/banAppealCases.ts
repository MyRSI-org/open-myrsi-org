// =============================================================================
// Ban appeals as cases.
// =============================================================================
// The appeal is a CORE record: these writers work whatever the People Ops switch says, and with it off they are the whole
// of an appeal's writes (the hr: case writers are refused by the dispatcher's module gate).
//   ban:submit_appeal    (any session, ban-exempt) ONE act: the ban_appeal case (the org's tier for the kind, at most
//                        Restricted; admitted by claim; the placer recused through the case's ban), then the appeal row
//                        linked to it (the unique index on the ban is the race guard: a lost race removes the case), then
//                        the owed notice to admin:user:ban, the placer left out. ban:decide_appeal admin:user:ban through
//                        caseAccess (recusal on top; a Client by ROLE ID reads no case): upheld lifts the ban in the same
//                        act, declined needs the reason the wall shows. ban:add_appeal_note admin:user:ban through
//                        caseAccess: one internal note on the case. hr:refer_ban_appeal an HR reviewer (hr:recruiter) who
//                        holds the case in full (claimed, or on the access list) reviews it and refers it to the ban desk:
//                        the stage moves to in_review and the desk is told again. Refusals are in words (RenderableDenial);
//                        every client id is checked in the org; audits carry ids only.

import { supabase } from './common.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { notify, resolveNotifications } from './notifications.js';
import {
    CASE_LINE, ENTRY_MESSAGE_MAX, authorizeCase, caseChanged, memberName, resolveCaseOwedWork, writeLine,
    type CaseActor, type CaseResolvedBy,
} from './hrCases.js';
import { isCaseId } from './caseAccess.js';
import { readCaseRecusalContext } from './recusal.js';
import { OWED_NOBODY_METADATA, OWED_OVERRIDE_METADATA, OWED_ROUTE_WORDS, holdersLess, routeOwedWork } from './owedRouting.js';
import type { CaseRecusalContext } from '../recusal.js';
import { appealStatementOf, createBanAppeal, getBanNotice, liftBan, DECLINE_REASON_MAX } from './bans.js';
import { answerMatchingSanctions } from './sanctions.js';
import {
    BAN_APPEAL_PERMISSION, CASE_SLA_DAYS, DEFAULT_CASE_TIERS, OUTCOME_REASON_MAX, PEOPLE_OPS_CASEWORK_PERMISSION, isCaseTier,
    type CaseTier,
} from '../peopleOps.js';
import { log as baseLog } from '../log.js';
import type { BanAppeal } from '../../types.js';

const log = baseLog.child({ module: 'db.banAppealCases' });

/** The appeal's owed row: v15's source, keyed by the appeal id (Needs you and people_ops_daily read it). */
export const BAN_APPEAL_SOURCE = 'ban' as const;
/** The two decisions (028's outcome words appeal_upheld / appeal_declined; the appeal row keeps v15's status). */
export const BAN_APPEAL_DECISIONS = ['upheld', 'declined'] as const;
export type BanAppealDecision = typeof BAN_APPEAL_DECISIONS[number];
const OUTCOME_OF = { upheld: 'appeal_upheld', declined: 'appeal_declined' } as const;
const STATUS_OF = { upheld: 'accepted', declined: 'rejected' } as const;
/** The lift's reason when the decider gave none. */
export const UPHELD_LIFT_REASON = 'Appeal upheld';

export const BAN_APPEAL_WORDS = Object.freeze({
    notBanned: 'You are not currently banned from this organization.',
    already: 'You have already appealed this ban.',
    notFound: "That appeal wasn't found.",
    notAppeal: "That isn't a ban appeal.",
    decided: 'This appeal is decided.',
    changed: 'The appeal changed while you were on it. Reload to see it.',
    badInput: "That request isn't valid.",
    reasonRequired: 'Give the reason they will read (up to 280 characters).',
    reasonTooLong: 'Keep the reason to 280 characters.',
    note: 'Write the note (up to 4,000 characters).',
    referred: 'This appeal is already with the ban desk.',
} as const);

/** The owed notices: generic, a route key and the appeal id only. */
export const BAN_APPEAL_NOTICES = Object.freeze({
    filed: { title: 'A ban appeal was filed', body: 'Open it to review.' },
    referred: { title: 'A ban appeal was referred to you', body: 'Open it to decide.' },
} as const);
const NOTICE_LINK = 'admin';
const DESK = { permission: BAN_APPEAL_PERMISSION } as const;

type Fields = Record<string, unknown>;
const refuse = (words: string, clientCode: string, httpStatus: 400 | 404 | 409, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 404 ? 'ban.appeal.not_found' : 'ban.appeal.refused',
        outcome: httpStatus === 404 ? 'denied' : 'refused', clientCode, httpStatus, fields,
    });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const DAY_MS = 86_400_000;

function assertActor(fn: string, organizationId: string, actor: CaseActor): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
}

/** The org's tier for the kind (never Sealed: a self-filed kind) and its SLA; no hr_settings row reads the defaults. */
async function readAppealSettings(organizationId: string): Promise<{ tier: CaseTier; slaDays: number }> {
    const { data, error } = await supabase.from('hr_settings')
        .select('default_tier_ban_appeal, case_sla_days')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`banAppealCases: ${error.code ?? 'settings read failed'}`);
    const r = data as { default_tier_ban_appeal: string; case_sla_days: number } | null;
    const tier = r && isCaseTier(r.default_tier_ban_appeal) && r.default_tier_ban_appeal !== 'sealed'
        ? r.default_tier_ban_appeal : DEFAULT_CASE_TIERS.ban_appeal;
    const sla = r && Number.isInteger(r.case_sla_days) && r.case_sla_days >= CASE_SLA_DAYS.min && r.case_sla_days <= CASE_SLA_DAYS.max
        ? r.case_sla_days : CASE_SLA_DAYS.fallback;
    return { tier, slaDays: sla };
}

/** Who placed the ban (org-scoped), or null. Strict. */
async function placerOf(organizationId: string, banId: number): Promise<number | null> {
    const { data, error } = await supabase.from('organization_bans')
        .select('banned_by')
        .eq('organization_id', organizationId)
        .eq('id', banId)
        .maybeSingle();
    if (error) throw new Error(`banAppealCases: ${error.code ?? 'ban read failed'}`);
    const by = (data as { banned_by: number | null } | null)?.banned_by;
    return isId(by) ? by : null;
}

/** A member's case-header names (org-scoped); blanks when the row cannot be read. */
async function namesOf(organizationId: string, userId: number): Promise<{ name: string; handle: string }> {
    const { data, error } = await supabase.from('users')
        .select('name, display_name, rsi_handle')
        .eq('organization_id', organizationId)
        .eq('id', userId)
        .maybeSingle();
    if (error) throw new Error(`banAppealCases: ${error.code ?? 'member read failed'}`);
    const r = data as { name: string | null; display_name: string | null; rsi_handle: string | null } | null;
    return { name: trimmed(r?.display_name) || trimmed(r?.name) || 'Unknown', handle: trimmed(r?.rsi_handle) };
}

const insertCase = async (organizationId: string, row: Record<string, unknown>): Promise<string> => {
    const { data, error } = await supabase.from('hr_applications').insert({ organization_id: organizationId, ...row }).select('id').single();
    if (error || !data) throw new Error(`banAppealCases: ${error?.code ?? 'case write failed'}`);
    return String((data as { id: string }).id);
};

/** Remove an appeal case this module just wrote (its lines go with it). Never throws; logged. */
async function removeCase(organizationId: string, caseId: string): Promise<void> {
    const { error } = await supabase.from('hr_applications').delete()
        .eq('organization_id', organizationId).eq('id', caseId).eq('kind', 'ban_appeal');
    if (error) log.error('a part-written ban appeal case was not removed', { organizationId, caseId, code: error.code });
}

/**
 * The owed notice to the ban desk: the placer (and whoever else is named) left out, owed to the desk holders free of the
 * appeal's case, who can decide it (decideBanAppeal reads it at full); none free, to those the Override would lift, told so;
 * none of those either, the whole desk as before, told that nobody can yet. The signal names the whole desk.
 */
async function tellDesk(
    organizationId: string, appealId: number, exclude: number[], words: { title: string; body: string },
    appealCase: { id: string; ctx: CaseRecusalContext },
): Promise<void> {
    const route = await routeOwedWork(organizationId, {
        ctx: appealCase.ctx, caseId: appealCase.id, candidates: await holdersLess(organizationId, BAN_APPEAL_PERMISSION, exclude),
    });
    const base = {
        organizationId,
        kind: 'action' as const,
        category: 'work' as const,
        source: BAN_APPEAL_SOURCE,
        sourceId: String(appealId),
        type: 'admin',
        title: words.title,
        link: NOTICE_LINK,
        metadata: { appealId },
        push: false as const,
        signal: 'audience' as const,
        signalAudience: DESK,
    };
    if (route.to === 'nobody') {
        // Marked: the appeal's case reads withheld to each of them, so the bell opens it on Needs you (where People Ops is
        // theirs to open), whose row says why; else the desk, as before.
        await notify({ ...base, to: DESK, excludeUserIds: exclude, body: OWED_ROUTE_WORDS.nobody, metadata: { ...base.metadata, ...OWED_NOBODY_METADATA } });
        return;
    }
    // The override tier's row carries the mark that opens it from the bell on Needs you, where the Override is offered: the
    // desk ('admin') offers none, and the appeal's case reads withheld to them until they override.
    await notify(route.to === 'override'
        ? { ...base, to: { users: route.ids }, body: OWED_ROUTE_WORDS.override, metadata: { ...base.metadata, ...OWED_OVERRIDE_METADATA } }
        : { ...base, to: { users: route.ids }, body: words.body });
}

/** Close the appeal's owed rows for every holder at once; the signal names the desk, as the opening did. */
export async function resolveAppealOwed(organizationId: string, appealId: number, by: CaseResolvedBy): Promise<void> {
    await resolveNotifications({
        organizationId, source: BAN_APPEAL_SOURCE, sourceId: String(appealId), resolvedBy: by, scope: 'group',
        signal: 'audience', signalAudience: DESK,
    });
}

// ── ban:submit_appeal ────────────────────────────────────────────────────────────

/**
 * The banned member's one appeal: their OWN active ban (never a client-supplied ban id), its case opened and the appeal
 * linked to it in one act, then the desk told (best-effort: the appeal stands without the notice).
 */
export async function submitBanAppeal(
    organizationId: string,
    appellant: { userId: number; discordId?: string | null },
    statement: unknown,
): Promise<BanAppeal> {
    if (!organizationId) throw new Error('submitBanAppeal: organizationId is required');
    if (!isId(appellant?.userId)) throw new Error('submitBanAppeal: the appellant is required');
    const notice = await getBanNotice(organizationId, appellant.userId, appellant.discordId);
    if (!notice) throw new Error(BAN_APPEAL_WORDS.notBanned);
    if (!notice.canAppeal) throw new Error(BAN_APPEAL_WORDS.already);
    const text = appealStatementOf(statement);

    const [settings, names] = await Promise.all([readAppealSettings(organizationId), namesOf(organizationId, appellant.userId)]);
    const now = Date.now();
    const caseId = await insertCase(organizationId, {
        applicant_name: names.name,
        applicant_discord_id: '',
        rsi_handle: names.handle,
        status: null,
        // The statement is the case's text.
        notes: text,
        linked_user_id: appellant.userId,
        subject_user_id: appellant.userId,
        kind: 'ban_appeal',
        origin: 'self',
        origin_id: String(appellant.userId),
        sensitivity: settings.tier,
        ban_id: notice.banId,
        ladder_stage: 'submitted',
        outcome: null,
        assigned_recruiter_id: null,
        stage_entered_at: new Date(now).toISOString(),
        stage_due_at: new Date(now + settings.slaDays * DAY_MS).toISOString(),
    });
    let appeal: BanAppeal;
    try {
        appeal = await createBanAppeal(organizationId, notice.banId, text, caseId);
    } catch (e) {
        await removeCase(organizationId, caseId);
        throw e;
    }
    caseChanged(organizationId, caseId, settings.tier);
    try {
        const placer = await placerOf(organizationId, notice.banId);
        const ctx = await readCaseRecusalContext(organizationId, {
            id: caseId, kind: 'ban_appeal', subject_user_id: appellant.userId, linked_user_id: appellant.userId, complainant_user_id: null, ban_id: notice.banId,
        });
        await tellDesk(organizationId, appeal.id, placer ? [placer, appellant.userId] : [appellant.userId], BAN_APPEAL_NOTICES.filed, { id: caseId, ctx });
    } catch (err) {
        log.error('ban appeal notification failed', { organizationId, appealId: appeal.id, kind: err instanceof Error ? err.name : typeof err });
    }
    return appeal;
}

// ── The appeal's case ────────────────────────────────────────────────────────────

interface AppealRow { id: number; ban_id: number; case_id: string | null; status: string }

/** The appeal (org-scoped) and its case id; ONE 404 for missing, another org's, or one with no case yet. */
async function readAppeal(fn: string, organizationId: string, appealId: unknown, fields: Fields): Promise<AppealRow & { case_id: string }> {
    if (!isId(appealId)) throw refuse(BAN_APPEAL_WORDS.badInput, 'APPEAL_INVALID', 400, fields);
    const { data, error } = await supabase.from('organization_ban_appeals')
        .select('id, ban_id, case_id, status')
        .eq('organization_id', organizationId)
        .eq('id', appealId)
        .maybeSingle();
    if (error) throw new Error(`${fn}: ${error.code ?? 'appeal read failed'}`);
    const a = data as AppealRow | null;
    if (!a || !isCaseId(a.case_id)) throw refuse(BAN_APPEAL_WORDS.notFound, 'APPEAL_NOT_FOUND', 404, fields);
    return a as AppealRow & { case_id: string };
}

/** The appeal whose case this is (org-scoped), or null. */
async function appealOfCase(organizationId: string, caseId: string): Promise<number | null> {
    const { data, error } = await supabase.from('organization_ban_appeals')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .order('id', { ascending: true })
        .limit(1);
    if (error) throw new Error(`banAppealCases: ${error.code ?? 'appeal read failed'}`);
    const id = ((data ?? []) as Array<{ id: number }>)[0]?.id;
    return isId(id) ? id : null;
}

const isOpen = (outcome: string | null) => outcome === null || outcome === 'referred_command';

/** A decline's reason (the wall shows it, at most 280) or an uphold's optional one. */
function decisionReasonOf(raw: unknown, decision: BanAppealDecision, fields: Fields): string {
    const why = trimmed(raw);
    if (Array.from(why).length > DECLINE_REASON_MAX) throw refuse(BAN_APPEAL_WORDS.reasonTooLong, 'APPEAL_REASON', 400, fields);
    if (decision === 'declined' && why.length < 1) throw refuse(BAN_APPEAL_WORDS.reasonRequired, 'APPEAL_REASON', 400, fields);
    return why;
}

export interface DecideBanAppealInput { appealId: unknown; decision: unknown; reason?: unknown }
export interface DecideBanAppealResult {
    appealId: number;
    caseId: string;
    decision: BanAppealDecision;
    /** Upheld: whether this act lifted the ban (false when it had already ended). Declined: false. */
    lifted: boolean;
}

/**
 * The appeal's case through authorizeCase (admin:user:ban at full, to write), its 404 said in the appeal's own words: an
 * appeal id is a small integer anyone can count through, so one the actor reads none of, or reads withheld, answers
 * exactly as a missing one does (never the case's words, never a 403).
 */
async function authorizeAppealCase(fn: string, organizationId: string, caseId: string, actor: CaseActor, fields: Fields) {
    try {
        return await authorizeCase(fn, organizationId, caseId, actor, { anyOf: [BAN_APPEAL_PERMISSION], level: 'full', write: true });
    } catch (err) {
        if ((err as { httpStatus?: number }).httpStatus === 404) throw refuse(BAN_APPEAL_WORDS.notFound, 'APPEAL_NOT_FOUND', 404, fields);
        throw err;
    }
}

/**
 * ban:decide_appeal. The case through authorizeCase on admin:user:ban at full, to write (recusal caps the placer at
 * withheld; a Client by ROLE ID reads none). The case is claimed on the outcome it was read in, then the appeal row, then,
 * upheld, the ban is lifted IN THE SAME ACT: a lift that fails for any reason but "no longer active" puts the case and the
 * appeal back as they were and refuses, so an upheld appeal never leaves its ban standing.
 */
export async function decideBanAppeal(organizationId: string, actor: CaseActor, input: DecideBanAppealInput): Promise<DecideBanAppealResult> {
    assertActor('decideBanAppeal', organizationId, actor);
    const fields: Fields = { fn: 'decideBanAppeal', organizationId, userId: actor.userId };
    const appeal = await readAppeal('decideBanAppeal', organizationId, input?.appealId, fields);
    const read = await authorizeAppealCase('decideBanAppeal', organizationId, appeal.case_id, actor, fields);
    const row = read.caseRow;
    Object.assign(fields, { appealId: appeal.id, caseId: row.id });
    if (row.kind !== 'ban_appeal') throw refuse(BAN_APPEAL_WORDS.notAppeal, 'APPEAL_NOT_APPEAL', 409, fields);
    if (!isOpen(row.outcome)) throw refuse(BAN_APPEAL_WORDS.decided, 'APPEAL_DECIDED', 409, fields);
    const decision = (BAN_APPEAL_DECISIONS as readonly unknown[]).includes(input.decision) ? input.decision as BanAppealDecision : null;
    if (decision === null) throw refuse(BAN_APPEAL_WORDS.badInput, 'APPEAL_INVALID', 400, fields);
    const why = decisionReasonOf(input.reason, decision, fields);

    // What the claim overwrites (a case referred to command carries its referral's words), so a failed lift can put it back.
    const { data: before, error: beforeErr } = await supabase.from('hr_applications')
        .select('outcome_reason, outcome_shown, decided_by, decided_at')
        .eq('organization_id', organizationId).eq('id', row.id).maybeSingle();
    if (beforeErr || !before) throw new Error(`decideBanAppeal: ${beforeErr?.code ?? 'case read failed'}`);

    const nowIso = new Date().toISOString();
    let claim = supabase.from('hr_applications')
        .update({
            outcome: OUTCOME_OF[decision], outcome_reason: why.slice(0, OUTCOME_REASON_MAX) || null,
            outcome_shown: decision === 'declined' ? why : null,
            decided_by: actor.userId, decided_at: nowIso, updated_at: nowIso,
        })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('kind', 'ban_appeal');
    claim = row.outcome === null ? claim.is('outcome', null) : claim.eq('outcome', row.outcome);
    const { data: won, error } = await claim.select('id');
    if (error) throw new Error(`decideBanAppeal: ${error.code ?? 'write failed'}`);
    if (((won ?? []) as unknown[]).length === 0) throw refuse(BAN_APPEAL_WORDS.changed, 'APPEAL_CHANGED', 409, fields);

    // The appeal row keeps v15's status (the wall's state and the core list's facet).
    const { data: marked, error: markErr } = await supabase.from('organization_ban_appeals')
        .update({ status: STATUS_OF[decision], reviewed_by: actor.userId, reviewed_at: nowIso, review_note: why || null })
        .eq('organization_id', organizationId)
        .eq('id', appeal.id)
        .eq('status', 'pending')
        .select('id');
    if (markErr || ((marked ?? []) as unknown[]).length === 0) {
        log.warn('a decided appeal\'s row was not marked', { organizationId, appealId: appeal.id, code: markErr?.code ?? 'not pending' });
    }

    let lifted = false;
    let liftedUserId: number | null = null;
    if (decision === 'upheld') {
        try {
            const ban = await liftBan(organizationId, appeal.ban_id, actor.userId, why || UPHELD_LIFT_REASON);
            lifted = true;
            liftedUserId = ban.userId;
            securityAudit({ event: 'authz.org_ban.lifted', outcome: 'allowed', organizationId, actorUserId: actor.userId, targetUserId: ban.userId, banId: ban.id });
        } catch (e) {
            if (!(e instanceof SecurityDenial)) {
                // Put the decision back: an upheld appeal must not stand over a ban that was not lifted.
                const prev = before as { outcome_reason: string | null; outcome_shown: string | null; decided_by: number | null; decided_at: string | null };
                await supabase.from('hr_applications')
                    .update({ outcome: row.outcome, ...prev, updated_at: new Date().toISOString() })
                    .eq('organization_id', organizationId).eq('id', row.id).eq('outcome', OUTCOME_OF[decision]).eq('decided_at', nowIso);
                if (!markErr && ((marked ?? []) as unknown[]).length > 0) {
                    await supabase.from('organization_ban_appeals')
                        .update({ status: 'pending', reviewed_by: null, reviewed_at: null, review_note: null })
                        .eq('organization_id', organizationId).eq('id', appeal.id).eq('reviewed_at', nowIso);
                }
                throw e;
            }
            // The ban had already ended (lifted, superseded): the appeal is decided on the record; nothing to lift.
        }
    }
    // A ban a replacing court appeal owes a review of (a ban_review row) is answered by this lift, as by ban:lift's. Never
    // throws (answerMatchingSanctions logs and answers 0).
    if (liftedUserId !== null) await answerMatchingSanctions(organizationId, actor.userId, { kind: 'ban_review', targetUserId: liftedUserId });

    try {
        const name = await memberName(organizationId, actor.userId);
        await writeLine(organizationId, row.id, {
            by: actor.userId, action: 'appeal_decided', kind: 'decision', internal: true,
            message: decision === 'upheld'
                ? `Upheld by ${name}. ${lifted ? 'The ban is lifted.' : 'The ban had already ended.'}${why ? ` Reason: ${why}` : ''}`
                : `Declined by ${name}. Reason: ${why}`,
        });
    } catch (e) {
        log.error('a decided appeal\'s line was not written', { organizationId, caseId: row.id, kind: e instanceof Error ? e.name : typeof e });
    }
    const by = { by: 'user' as const, userId: actor.userId };
    try {
        await resolveAppealOwed(organizationId, appeal.id, by);
        await resolveCaseOwedWork(organizationId, row.id, by);
    } catch (e) {
        log.warn('a decided appeal\'s owed work was not resolved', { organizationId, appealId: appeal.id, kind: e instanceof Error ? e.name : typeof e });
    }
    securityAudit({
        event: 'authz.org_ban.appeal_decided', outcome: 'allowed', organizationId, actorUserId: actor.userId,
        appealId: appeal.id, banId: appeal.ban_id, verdict: decision,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { appealId: appeal.id, caseId: row.id, decision, lifted };
}

// ── ban:add_appeal_note ──────────────────────────────────────────────────────────

/** One internal note on the appeal's case (admin:user:ban, through caseAccess). */
export async function addBanAppealNote(organizationId: string, actor: CaseActor, input: { appealId: unknown; message: unknown }): Promise<{ entryId: string }> {
    assertActor('addBanAppealNote', organizationId, actor);
    const fields: Fields = { fn: 'addBanAppealNote', organizationId, userId: actor.userId };
    const appeal = await readAppeal('addBanAppealNote', organizationId, input?.appealId, fields);
    const read = await authorizeAppealCase('addBanAppealNote', organizationId, appeal.case_id, actor, fields);
    const row = read.caseRow;
    if (row.kind !== 'ban_appeal') throw refuse(BAN_APPEAL_WORDS.notAppeal, 'APPEAL_NOT_APPEAL', 409, { ...fields, caseId: row.id });
    const message = trimmed(input.message);
    if (message.length < 1 || message.length > ENTRY_MESSAGE_MAX) throw refuse(BAN_APPEAL_WORDS.note, 'APPEAL_NOTE', 400, fields);
    const entryId = await writeLine(organizationId, row.id, { by: actor.userId, action: CASE_LINE.entry, kind: 'note', internal: true, message });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { entryId };
}

// ── hr:refer_ban_appeal ──────────────────────────────────────────────────────────

/**
 * An HR reviewer's referral (without admin:user:ban they review and refer). hr:recruiter holding the case in full to
 * write (a Restricted appeal: by claiming it). Once per appeal: submitted moves to in_review, the review is an
 * internal note, the filed owed row is answered and the desk is told again ("referred to you"), the placer left out.
 */
export async function referBanAppeal(organizationId: string, actor: CaseActor, input: { caseId: unknown; note: unknown }): Promise<{ caseId: string }> {
    assertActor('referBanAppeal', organizationId, actor);
    const caseId = typeof input?.caseId === 'string' ? input.caseId : '';
    const read = await authorizeCase('referBanAppeal', organizationId, caseId, actor, { anyOf: [PEOPLE_OPS_CASEWORK_PERMISSION], level: 'full', write: true });
    const row = read.caseRow;
    const fields: Fields = { fn: 'referBanAppeal', organizationId, userId: actor.userId, caseId: row.id };
    if (row.kind !== 'ban_appeal') throw refuse(BAN_APPEAL_WORDS.notAppeal, 'APPEAL_NOT_APPEAL', 409, fields);
    if (row.outcome !== null) throw refuse(BAN_APPEAL_WORDS.decided, 'APPEAL_DECIDED', 409, fields);
    if (row.ladder_stage !== 'submitted') throw refuse(BAN_APPEAL_WORDS.referred, 'APPEAL_REFERRED', 409, fields);
    const note = trimmed(input.note);
    if (note.length < 1 || note.length > ENTRY_MESSAGE_MAX) throw refuse(BAN_APPEAL_WORDS.note, 'APPEAL_NOTE', 400, fields);
    const appealId = await appealOfCase(organizationId, row.id);
    if (appealId === null) throw refuse(BAN_APPEAL_WORDS.notFound, 'APPEAL_NOT_FOUND', 404, fields);

    const nowIso = new Date().toISOString();
    const { data: won, error } = await supabase.from('hr_applications')
        .update({ ladder_stage: 'in_review', stage_entered_at: nowIso, updated_at: nowIso })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('kind', 'ban_appeal')
        .eq('ladder_stage', 'submitted')
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`referBanAppeal: ${error.code ?? 'write failed'}`);
    if (((won ?? []) as unknown[]).length === 0) throw refuse(BAN_APPEAL_WORDS.changed, 'APPEAL_CHANGED', 409, fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: 'appeal_referred', kind: 'note', internal: true,
        message: `Reviewed by ${await memberName(organizationId, actor.userId)} and referred to the ban desk. ${note}`,
    });
    try {
        await resolveAppealOwed(organizationId, appealId, { by: 'user', userId: actor.userId });
        const placer = isId(row.ban_id) ? await placerOf(organizationId, row.ban_id) : null;
        await tellDesk(organizationId, appealId, [actor.userId, ...(placer ? [placer] : []), ...(isId(row.subject_user_id) ? [row.subject_user_id] : [])], BAN_APPEAL_NOTICES.referred, { id: row.id, ctx: read.recusalCtx });
    } catch (e) {
        log.error('a referred appeal\'s desk was not told', { organizationId, appealId, kind: e instanceof Error ? e.name : typeof e });
    }
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

// ── The ban lifted ───────────────────────────────────────────────────────────────

/** ban:lift: the lifted ban's appeal (org-scoped, one per ban) owes nothing now. Strict; the caller logs a failure. */
export async function resolveAppealOwedOfBan(organizationId: string, banId: number, by: CaseResolvedBy): Promise<void> {
    if (!organizationId) throw new Error('resolveAppealOwedOfBan: organizationId is required');
    if (!isId(banId)) return;
    const { data, error } = await supabase.from('organization_ban_appeals')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('ban_id', banId)
        .order('id', { ascending: true })
        .limit(1);
    if (error) throw new Error(`resolveAppealOwedOfBan: ${error.code ?? 'appeal read failed'}`);
    const id = ((data ?? []) as Array<{ id: number }>)[0]?.id;
    if (isId(id)) await resolveAppealOwed(organizationId, id, by);
}

// ── An appeal v15 filed with no case (people_ops_daily) ──────────────────────────

export const V15_APPEAL_SELECT = 'id, organization_id, ban_id, statement, status, review_note, reviewed_by, reviewed_at, created_at';
export interface V15AppealRow {
    id: number; organization_id: string; ban_id: number; statement: string; status: string;
    review_note: string | null; reviewed_by: number | null; reviewed_at: string | null; created_at: string;
}

/**
 * Restricted; pending → submitted, accepted → appeal_upheld, rejected → appeal_declined with the note as the shown reason;
 * the subject and the decider only when they are this org's members. Once: the link is a claim on case_id IS NULL, and a
 * lost claim removes the case it wrote. 'filed', 'raced', or 'skipped' (the ban is not this org's). Throws on a failed read
 * or write.
 */
export async function fileV15AppealCase(a: V15AppealRow): Promise<'filed' | 'raced' | 'skipped'> {
    const organizationId = a.organization_id;
    if (!organizationId || !isId(a.id) || !isId(a.ban_id)) return 'skipped';
    const { data: ban, error: banErr } = await supabase.from('organization_bans')
        .select('id, user_id')
        .eq('organization_id', organizationId)
        .eq('id', a.ban_id)
        .maybeSingle();
    if (banErr) throw new Error(`fileV15AppealCase: ${banErr.code ?? 'ban read failed'}`);
    if (!ban) return 'skipped';
    const memberIds = [(ban as { user_id: number | null }).user_id, a.reviewed_by].filter(isId);
    const { data: members, error: memErr } = memberIds.length === 0 ? { data: [], error: null }
        : await supabase.from('users').select('id, name, rsi_handle').eq('organization_id', organizationId).in('id', memberIds).limit(memberIds.length);
    if (memErr) throw new Error(`fileV15AppealCase: ${memErr.code ?? 'member read failed'}`);
    const byId = new Map(((members ?? []) as Array<{ id: number; name: string | null; rsi_handle: string | null }>).map((m) => [m.id, m]));
    const subjectId = (ban as { user_id: number | null }).user_id;
    const subject = isId(subjectId) ? byId.get(subjectId) : undefined;
    const decider = isId(a.reviewed_by) && byId.has(a.reviewed_by) ? a.reviewed_by : null;
    const note = trimmed(a.review_note);
    const decided = a.status !== 'pending';
    const caseId = await insertCase(organizationId, {
        applicant_name: trimmed(subject?.name) || 'Unknown',
        applicant_discord_id: '',
        rsi_handle: trimmed(subject?.rsi_handle),
        status: null,
        notes: a.statement,
        linked_user_id: subject ? subjectId : null,
        subject_user_id: subject ? subjectId : null,
        kind: 'ban_appeal',
        origin: 'self',
        sensitivity: 'restricted',
        ban_id: a.ban_id,
        ladder_stage: 'submitted',
        outcome: a.status === 'accepted' ? 'appeal_upheld' : a.status === 'rejected' ? 'appeal_declined' : null,
        outcome_reason: decided ? (note.slice(0, OUTCOME_REASON_MAX) || null) : null,
        outcome_shown: a.status === 'rejected' ? (Array.from(note).slice(0, DECLINE_REASON_MAX).join('') || 'No reason recorded')
            : a.status === 'accepted' ? (Array.from(note).slice(0, DECLINE_REASON_MAX).join('') || null) : null,
        decided_by: decided ? decider : null,
        decided_at: decided ? (a.reviewed_at ?? a.created_at) : null,
        stage_entered_at: a.reviewed_at ?? a.created_at,
        created_at: a.created_at,
    });
    const { data: linked, error: linkErr } = await supabase.from('organization_ban_appeals')
        .update({ case_id: caseId })
        .eq('organization_id', organizationId)
        .eq('id', a.id)
        .is('case_id', null)
        .select('id');
    if (linkErr || ((linked ?? []) as unknown[]).length === 0) {
        await removeCase(organizationId, caseId);
        if (linkErr) throw new Error(`fileV15AppealCase: ${linkErr.code ?? 'link failed'}`);
        return 'raced';
    }
    return 'filed';
}
