// The console's People setup writers, hr:admin (re-checked here against the RESOLVED set). People › Recruiting:
// sponsorship, the decline cool-down and the openings model (the stages and presets are hr:set_pipeline,
// lib/db/hrRecruitment.ts, on their own pipeline_version). People › Onboarding and cases: the probation length, the
// checklist, the default tier per kind, the SLA and the chain-of-command recusal scope ('chain' or 'direct', stored in the
// org's `settings` row RECUSAL_SETTINGS_KEY on the same version, as the checklist's items are; a write of it signals
// `hr_update` `{ kind: 'case' }`, since it changes who reads which case). Interview protocols: lib/db/hr.ts's kept
// template writers.
//
// One compare-and-set for both pages: hr_settings.version, which people_ops_setup reads; a moved version is 409
// STALE_SETTINGS with nothing written. Every field is validated against 028's CHECKs before any write (400 in words), the
// row is built from an allowlist (never a spread of the client's object), and every accepted write emits ONE audit
// record naming the org, the actor and the fields changed (never their values' history; the recusal scope alone is named with
// the value chosen, since which way it moved is what the record is for).

import { supabase, broadcastToOrg } from './common.js';
import type { RECUSAL_SETTINGS_KEY } from './recusal.js';
import { RECUSAL_SCOPES, type RecusalScope } from '../recusalWords.js';
import { RenderableDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { isCaseId, type CaseActor } from './caseAccess.js';
import { readChecklist, CHECKLIST_MAX, type ChecklistItemRow } from './peopleOpsReads/onboarding.js';
import { permissionSatisfied } from '../permissionImplications.js';
import {
    CASE_KINDS, CASE_SLA_DAYS, DECLINE_COOLDOWN_DAYS, OPENINGS_MODELS, OVERRIDE_RECUSAL_PERMISSION, PROBATION_DAYS, SPONSORSHIP_MODES,
    defaultTierChoices,
    type CaseKind,
} from '../peopleOps.js';

export type { CaseActor } from './caseAccess.js';

/** The console's People setup. */
export const SETUP_PERMISSION = 'hr:admin' as const;
export const CHECKLIST_LABEL_MAX = 80;

export const SETUP_WORDS = Object.freeze({
    noPermission: "You don't have permission to do that.",
    stale: 'These settings changed while you were editing them. Reload to see them.',
    version: "That request isn't valid.",
    nothing: 'Change something first.',
    sponsorshipMode: 'Choose how sponsorship works.',
    openingsModel: 'Choose how openings work.',
    cooldown: `The cool-down is a whole number of days from ${DECLINE_COOLDOWN_DAYS.min} to ${DECLINE_COOLDOWN_DAYS.max}.`,
    probation: `Probation is a whole number of days from ${PROBATION_DAYS.min} to ${PROBATION_DAYS.max}.`,
    sla: `The response time is a whole number of days from ${CASE_SLA_DAYS.min} to ${CASE_SLA_DAYS.max}.`,
    tier: "That tier isn't one this kind of case can start at.",
    recusalScope: 'Choose whole chain or direct lead only.',
    recusalNarrow: 'Only someone who may lift a recusal can choose direct lead only.',
    checklistSize: `A checklist has at most ${CHECKLIST_MAX} items.`,
    checklistLabel: `Give each item a name of up to ${CHECKLIST_LABEL_MAX} characters.`,
    checklistItem: "An item in the list isn't on this organisation's checklist.",
} as const);

type Fields = Record<string, unknown>;
const deny = (words: string, httpStatus: number, clientCode: string, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.hr_setup.denied' : 'hr.setup.refused',
        outcome: httpStatus === 403 ? 'denied' : 'refused',
        clientCode, httpStatus, fields,
    });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const rowsOf = <T>(data: unknown): T[] => (Array.isArray(data) ? data as T[] : []);
const intIn = (v: unknown, b: { min: number; max: number }): v is number => typeof v === 'number' && Number.isInteger(v) && v >= b.min && v <= b.max;

function authorizeSetup(fn: string, organizationId: string, actor: CaseActor): Fields {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
    const fields: Fields = { fn, organizationId, userId: actor.userId };
    if (!permissionSatisfied(actor.permissions, SETUP_PERMISSION)) throw deny(SETUP_WORDS.noPermission, 403, 'SETUP_PERMISSION', fields);
    return fields;
}

function baseVersionOf(raw: unknown, fields: Fields): number {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) throw deny(SETUP_WORDS.version, 400, 'SETUP_INVALID', fields);
    return raw;
}

/**
 * Claim the next version: compare-and-set on the version the editor read. An org with no row yet reads version 0
 * (people_ops_setup's defaults), so base 0 inserts the row; a lost race on that insert is stale too. `patch` rides the
 * same write, so the claim and the change are one statement.
 */
async function claimVersion(fn: string, organizationId: string, actor: CaseActor, base: number, patch: Record<string, unknown>, fields: Fields): Promise<number> {
    const stale = () => deny(SETUP_WORDS.stale, 409, 'STALE_SETTINGS', fields);
    const { data: cur, error } = await supabase.from('hr_settings').select('version').eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(`${fn}: ${error.code ?? 'settings read failed'}`);
    const stamp = new Date().toISOString();
    const next = base + 1;
    if (!cur) {
        if (base !== 0) throw stale();
        const { error: ie } = await supabase.from('hr_settings')
            .insert({ organization_id: organizationId, ...patch, version: next, updated_by: actor.userId, updated_at: stamp });
        if (ie) {
            if (ie.code === '23505') throw stale();
            throw new Error(`${fn}: ${ie.code ?? 'write failed'}`);
        }
        return next;
    }
    if ((cur as { version: number }).version !== base) throw stale();
    const { data, error: ue } = await supabase.from('hr_settings')
        .update({ ...patch, version: next, updated_by: actor.userId, updated_at: stamp })
        .eq('organization_id', organizationId).eq('version', base).select('version');
    if (ue) throw new Error(`${fn}: ${ue.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw stale();
    return next;
}

// ── hr:update_settings ──────────────────────────────────────────────────────────

export interface UpdateSettingsInput {
    baseVersion?: unknown;
    sponsorshipMode?: unknown;
    declineCooldownDays?: unknown;
    openingsModel?: unknown;
    probationDays?: unknown;
    caseSlaDays?: unknown;
    /** The default tier per case kind; only the kinds sent change. */
    defaultTiers?: unknown;
    /** The chain-of-command recusal scope: 'chain' (the default) or 'direct'. */
    recusalScope?: unknown;
}

/**
 * hr:update_settings (hr:admin): the fields sent, each checked as 028 checks it, on the editors' compare-and-set. Choosing
 * `direct` lets leads the whole chain keeps out read those cases, so it also asks for the permission that lifts a recusal
 * (`hr:case:override_recusal`, which is audited case by case); going back to the whole chain, the stricter rule, does not.
 */
export async function updatePeopleOpsSettings(organizationId: string, actor: CaseActor, input: UpdateSettingsInput): Promise<{ version: number }> {
    const fields = authorizeSetup('updatePeopleOpsSettings', organizationId, actor);
    const base = baseVersionOf(input.baseVersion, fields);
    const patch: Record<string, unknown> = {};
    const bad = (words: string) => deny(words, 400, 'SETUP_INVALID', fields);
    if (input.sponsorshipMode !== undefined) {
        if (!(SPONSORSHIP_MODES as readonly unknown[]).includes(input.sponsorshipMode)) throw bad(SETUP_WORDS.sponsorshipMode);
        patch.sponsorship_mode = input.sponsorshipMode;
    }
    if (input.openingsModel !== undefined) {
        if (!(OPENINGS_MODELS as readonly unknown[]).includes(input.openingsModel)) throw bad(SETUP_WORDS.openingsModel);
        patch.openings_model = input.openingsModel;
    }
    if (input.declineCooldownDays !== undefined) {
        if (!intIn(input.declineCooldownDays, DECLINE_COOLDOWN_DAYS)) throw bad(SETUP_WORDS.cooldown);
        patch.decline_cooldown_days = input.declineCooldownDays;
    }
    if (input.probationDays !== undefined) {
        if (!intIn(input.probationDays, PROBATION_DAYS)) throw bad(SETUP_WORDS.probation);
        patch.probation_days = input.probationDays;
    }
    if (input.caseSlaDays !== undefined) {
        if (!intIn(input.caseSlaDays, CASE_SLA_DAYS)) throw bad(SETUP_WORDS.sla);
        patch.case_sla_days = input.caseSlaDays;
    }
    if (input.defaultTiers !== undefined) {
        const tiers = input.defaultTiers;
        if (!tiers || typeof tiers !== 'object' || Array.isArray(tiers)) throw bad(SETUP_WORDS.tier);
        for (const [kind, tier] of Object.entries(tiers as Record<string, unknown>)) {
            if (!(CASE_KINDS as readonly string[]).includes(kind)) throw bad(SETUP_WORDS.tier);
            if (!(defaultTierChoices(kind as CaseKind) as readonly unknown[]).includes(tier)) throw bad(SETUP_WORDS.tier);
            patch[`default_tier_${kind}`] = tier;
        }
    }
    let scope: RecusalScope | null = null;
    if (input.recusalScope !== undefined) {
        if (!(RECUSAL_SCOPES as readonly unknown[]).includes(input.recusalScope)) throw bad(SETUP_WORDS.recusalScope);
        scope = input.recusalScope as RecusalScope;
        // Whatever the org's scope is now: judged on what is asked for, so no read of the current one can be raced.
        if (scope === 'direct' && !permissionSatisfied(actor.permissions, OVERRIDE_RECUSAL_PERMISSION)) {
            throw deny(SETUP_WORDS.recusalNarrow, 403, 'RECUSAL_SCOPE_PERMISSION', fields);
        }
    }
    if (Object.keys(patch).length === 0 && scope === null) throw bad(SETUP_WORDS.nothing);
    const version = await claimVersion('updatePeopleOpsSettings', organizationId, actor, base, patch, fields);
    if (scope !== null) {
        // On the version just claimed, as the checklist's items are written after theirs.
        const { error } = await supabase.from('settings')
            .upsert({ organization_id: organizationId, key: 'peopleOpsRecusal' satisfies typeof RECUSAL_SETTINGS_KEY, value: { scope } }, { onConflict: 'organization_id,key' });
        if (error) throw new Error(`updatePeopleOpsSettings: ${error.code ?? 'write failed'}`);
    }
    const changed = [...Object.keys(patch), ...(scope !== null ? ['recusal_scope'] : [])].sort();
    securityAudit({ event: 'hr.settings.updated', outcome: 'allowed', organizationId, actorUserId: actor.userId, changed, version, ...(scope !== null ? { recusalScope: scope } : {}) });
    // Who reads which case moved: every open case list re-reads (id-less, as every case signal is).
    if (scope !== null) void broadcastToOrg(organizationId, 'hr_update', { kind: 'case' });
    return { version };
}

// ── hr:set_checklist ────────────────────────────────────────────────────────────

export interface SetChecklistInput { baseVersion?: unknown; items?: unknown }

/**
 * hr:set_checklist (hr:admin): the org's whole live checklist, in order. A sent id must be one of the live items (kept,
 * renamed, moved); an item without an id is new; a live item left out is ARCHIVED, never deleted, so the ticks members
 * already have keep their line. All of it is checked before the version is claimed; the version is the settings' one.
 */
export async function setOnboardingChecklist(organizationId: string, actor: CaseActor, input: SetChecklistInput): Promise<{ version: number; checklist: ChecklistItemRow[] }> {
    const fields = authorizeSetup('setOnboardingChecklist', organizationId, actor);
    const base = baseVersionOf(input.baseVersion, fields);
    const raw = input.items;
    if (!Array.isArray(raw) || raw.length > CHECKLIST_MAX) throw deny(SETUP_WORDS.checklistSize, 400, 'SETUP_INVALID', fields);
    const live = await readChecklist(organizationId);
    const liveIds = new Set(live.map((i) => i.id));
    const seen = new Set<string>();
    const items = raw.map((r, i) => {
        const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
        const label = typeof o.label === 'string' ? o.label.trim() : '';
        if (label.length === 0 || label.length > CHECKLIST_LABEL_MAX) throw deny(SETUP_WORDS.checklistLabel, 400, 'SETUP_INVALID', fields);
        let id: string | null = null;
        if (o.id !== undefined && o.id !== null) {
            if (!isCaseId(o.id) || !liveIds.has(o.id) || seen.has(o.id)) throw deny(SETUP_WORDS.checklistItem, 400, 'SETUP_INVALID', fields);
            id = o.id;
            seen.add(id);
        }
        return { id, label, position: i + 1 };
    });
    const version = await claimVersion('setOnboardingChecklist', organizationId, actor, base, {}, fields);

    const gone = live.filter((i) => !seen.has(i.id)).map((i) => i.id);
    const stamp = new Date().toISOString();
    if (gone.length > 0) {
        const { error } = await supabase.from('hr_onboarding_checklist_items').update({ archived_at: stamp })
            .eq('organization_id', organizationId).in('id', gone).is('archived_at', null);
        if (error) throw new Error(`setOnboardingChecklist: ${error.code ?? 'archive failed'}`);
    }
    const before = new Map(live.map((i) => [i.id, i]));
    for (const it of items) {
        if (it.id === null) continue;
        const was = before.get(it.id);
        if (was && was.label === it.label && was.position === it.position) continue;
        const { error } = await supabase.from('hr_onboarding_checklist_items').update({ label: it.label, position: it.position })
            .eq('organization_id', organizationId).eq('id', it.id).is('archived_at', null);
        if (error) throw new Error(`setOnboardingChecklist: ${error.code ?? 'write failed'}`);
    }
    const added = items.filter((it) => it.id === null);
    if (added.length > 0) {
        const { error } = await supabase.from('hr_onboarding_checklist_items')
            .insert(added.map((it) => ({ organization_id: organizationId, label: it.label, position: it.position })));
        if (error) throw new Error(`setOnboardingChecklist: ${error.code ?? 'write failed'}`);
    }
    securityAudit({
        event: 'hr.checklist.updated', outcome: 'allowed', organizationId, actorUserId: actor.userId,
        kept: items.length - added.length, added: added.length, archived: gone.length, version,
    });
    return { version, checklist: await readChecklist(organizationId) };
}
