// The org's audit log: the ONE writer and the ONE read.
//
// WRITES. `fileAuditLine` appends one line; it never throws and never blocks the act it records (a failed insert is logged, the act stands). Four callers: the dispatcher after a
// console write succeeded, or refused after it had written (`attempted`) (`recordConsoleChange`, keyed on the action name through CONSOLE_AUDITED_ACTIONS, so every door that runs
// dispatchAsMember records alike), the purge, the account owner's three acts, and the accept's placement (lib/db/hrRecruitment.ts applyPlacement: the member edit and the
// clearance lines the console's own saves file, for each part the accept wrote through the console's writers). The table is append-only in SQL (058's trigger): no app path
// updates or deletes a line.
//
// DATA-MINIMISED: the actor's numeric member id, a closed key, a target kind and a scalar id, and a detail only the server
// composes. Nothing of a payload but a validated scalar id; never a handler's result but a scalar id (api:create_key's answer
// carries the key itself, so it names no target).
//
// READ. `readAuditLog` (subset `audit_log`, admin:audit:view, Client-refused by the role id): newest first, AUDIT_PAGE a page
// by keyset, its two filters and the lines a reader is not handed (AUDIT_LINES_BEHIND) in SQL, so the page carries a
// ListMeta. Never on the realtime channel.
import { supabase } from './common.js';
import { listMetaOf } from '../listMeta.js';
import { decodeKeyset, encodeKeyset } from '../intelReads.js';
import { quoteFilterValue } from '../pgrest.js';
import { permissionSatisfied } from '../permissionImplications.js';
import {
    AUDIT_DETAIL_MAX, AUDIT_PAGE, auditAreaOf, isAuditActionKey, isAuditArea, isAuditTargetKind,
    type AuditActionKey, type AuditLine, type AuditLogFilter, type AuditTargetKind,
} from '../auditLog/vocabulary.js';
import type { ListMeta } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.auditLog' });

const TABLE = 'org_audit_log';
const LINE_SELECT = 'id, created_at, actor_kind, actor_user_id, action, target_kind, target_id, detail';

/** A target id the log keeps: a positive integer or a short token (a uuid), never free text. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isMemberId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function scalarId(v: unknown): string | null {
    if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
    if (typeof v === 'string') return ID_RE.test(v) ? v : null;
    return null;
}

export type AuditSigner = { kind: 'member'; userId: number } | { kind: 'account_owner' } | { kind: 'platform' };

/**
 * Who signs a portal act on an org: the account owner when the caller owns it (organizations.owner_id), else the platform
 * (verifyOrgAccess lets the platform admin through too, who is not the account owner and is never recorded as them).
 */
export function portalSigner(org: unknown, portalUserId: unknown): AuditSigner {
    const owner = field(org, 'owner_id');
    return owner !== undefined && owner !== null && String(owner) === String(portalUserId) ? { kind: 'account_owner' } : { kind: 'platform' };
}

export interface AuditLineInput {
    organizationId: string;
    actor: AuditSigner;
    action: AuditActionKey;
    target?: { kind: AuditTargetKind; id: unknown } | null;
    detail?: string | null;
}

/**
 * Appends one line. Never throws: a line that cannot be written (no org, an unknown key, a signer with no id, a failed insert)
 * is logged with the org id and the key alone, and the act it records stands. Answers whether the line was written.
 */
export async function fileAuditLine(input: AuditLineInput): Promise<boolean> {
    try {
        const { organizationId, actor, action } = input;
        if (!organizationId || typeof organizationId !== 'string') {
            log.error('audit log: a line with no organization was not filed', { action });
            return false;
        }
        if (!isAuditActionKey(action)) {
            log.error('audit log: a line with an unknown key was not filed', { organizationId });
            return false;
        }
        if (actor.kind === 'member' && !isMemberId(actor.userId)) {
            log.error('audit log: a line with no signer was not filed', { organizationId, action });
            return false;
        }
        const targetId = input.target && isAuditTargetKind(input.target.kind) ? scalarId(input.target.id) : null;
        const detail = typeof input.detail === 'string' && input.detail.trim() !== '' ? input.detail.trim().slice(0, AUDIT_DETAIL_MAX) : null;
        const { error } = await supabase.from(TABLE).insert({
            organization_id: organizationId,
            actor_kind: actor.kind,
            actor_user_id: actor.kind === 'member' ? actor.userId : null,
            action,
            target_kind: targetId !== null ? input.target!.kind : null,
            target_id: targetId,
            detail,
        });
        if (error) {
            log.error('audit log: a line was not filed', { organizationId, action, code: (error as { code?: string }).code });
            return false;
        }
        return true;
    } catch (err) {
        log.error('audit log: a line was not filed', { organizationId: input?.organizationId, action: input?.action, err });
        return false;
    }
}

// ── The console's writers ────────────────────────────────────────────────────────────────────────────────

type Bag = Record<string, unknown>;
type TargetOf = (payload: Bag, result: unknown) => { kind: AuditTargetKind; id: unknown } | null;

/**
 * A settings blob saved whole (the client sends the stored blob with its change on top), whose fields belong to more than one
 * console page: the stored blob is read before the handler and after it, and one line is filed per group whose fields changed
 * (the entry's own key for any other field). What changed is read from the server's two copies, never from the payload.
 */
interface SavedBlob {
    read: (organizationId: string) => Promise<Bag | null>;
    groups: ReadonlyArray<{ key: AuditActionKey; fields: readonly string[] }>;
}

interface ConsoleAudit {
    key: AuditActionKey;
    /**
     * The line for an answer that refused (`success: false`) AFTER the act had written, marked `attempted: true` (Repair's
     * re-seed stopped after its grants landed): a partly applied change is never silent. An entry without one files nothing.
     */
    failedKey?: AuditActionKey;
    target?: TargetOf;
    detail?: (payload: Bag, result: unknown) => string | null;
    blob?: SavedBlob;
}

const field = (o: unknown, k: string): unknown => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Bag)[k] : undefined);
/** The target named by a payload field. */
const p = (kind: AuditTargetKind, k: string): TargetOf => (payload) => ({ kind, id: payload[k] });
/** The target named by a field of a payload object (`roleData.id`). */
const pp = (kind: AuditTargetKind, obj: string, k: string): TargetOf => (payload) => ({ kind, id: field(payload[obj], k) });
/** The target the handler's answer names (a created row's id). */
const r = (kind: AuditTargetKind, k = 'id'): TargetOf => (_payload, result) => ({ kind, id: field(result, k) });
/**
 * How many members a bulk act changed: the handler's own `updated`, never the ids the payload named (a member the cap, a guard
 * or a duplicate skipped was not changed). An answer that does not say carries no count.
 */
const many = () => (_payload: Bag, result: unknown): string | null => {
    const n = field(result, 'changed') ?? field(result, 'updated');
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) return null;
    return n === 1 ? '1 member' : `${n} members`;
};

/** The stored branding blob; {} when the org has none yet, null when it could not be read. */
async function readBrandingBlob(organizationId: string): Promise<Bag | null> {
    const { data, error } = await supabase.from('settings').select('value')
        .eq('organization_id', organizationId).eq('key', 'brandingConfig').maybeSingle();
    if (error) return null;
    const value = (data as { value?: unknown } | null)?.value;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Bag : {};
}

/**
 * brandingConfig carries Modules › Duty shifts (the mode and the quiet time) and Public face › Legal beside the name, logo and
 * sounds: each is its own line in its own area.
 */
const BRANDING_BLOB: SavedBlob = {
    read: readBrandingBlob,
    groups: [
        { key: 'modules.duty.changed', fields: ['dutyMode', 'dutyTimeoutMinutes'] },
        { key: 'public_face.legal.changed', fields: ['termsOfService'] },
    ],
};

/** The services whose keys the Admin role changes, by name. */
const KEYS_OF: Readonly<Record<string, string>> = { discord: 'Discord', livekit: 'LiveKit', starcomms: 'Star Comms', gemini: 'Gemini', uex: 'UEX' };
const keysOf = (payload: Bag): string | null => { const s = field(payload, 'service'); return typeof s === 'string' && Object.hasOwn(KEYS_OF, s) ? KEYS_OF[s] : null; };

/**
 * The console's saved changes, by dispatcher action (a CLOSED list: an action absent here writes no line). Each key is a
 * registered action (tests/auditLogRegistry.test.ts). Previews, reads, syncs and the set-up list's "keep it" answers are not
 * changes and are absent; the purge files its own line with its count (lib/db/purge.ts).
 */
export const CONSOLE_AUDITED_ACTIONS: Readonly<Record<string, ConsoleAudit>> = Object.freeze({
    // People
    // Never a name, an address or a code. A send changes nothing here and is no line.
    'admin:connect_myrsi': { key: 'connections.myrsi.connected' },
    'admin:switch_myrsi': { key: 'connections.myrsi.changed' },
    'admin:disconnect_myrsi': { key: 'connections.myrsi.disconnected' },
    // Which service's keys, never a value.
    'admin:save_connection_keys': { key: 'connections.keys.changed', detail: keysOf },
    'admin:clear_connection_keys': { key: 'connections.keys.removed', detail: keysOf },
    'admin:close_site': { key: 'platform.site.closed' },
    'admin:open_site': { key: 'platform.site.opened' },
    'admin:sign_everyone_out': { key: 'platform.everyone.signed_out' },
    'admin:repair_balance': { key: 'platform.balance.repaired' },
    'admin:save_list_entry': { key: 'platform.list_entry.changed' },
    'admin:delete_list_entry': { key: 'platform.list_entry.deleted' },
    'admin:merge_list_entries': { key: 'platform.list_entry.merged' },
    'admin:repair_ships': { key: 'platform.list_entry.repaired' },
    'admin:restore_market_categories': { key: 'platform.list_entry.restored' },
    'admin:update_user': { key: 'people.member.updated', target: p('member', 'targetUserId') },
    'admin:toggle_vip': { key: 'people.member.updated', target: p('member', 'targetUserId') },
    'admin:toggle_affiliate': { key: 'people.member.updated', target: p('member', 'targetUserId') },
    'admin:bulk_set_vip': { key: 'people.members.updated', detail: many() },
    'admin:bulk_set_affiliate': { key: 'people.members.updated', detail: many() },
    'admin:bulk_assign_unit': { key: 'people.members.updated', detail: many() },
    'admin:bulk_assign_rank': { key: 'people.members.updated', detail: many() },
    'admin:bulk_assign_position': { key: 'people.members.updated', detail: many() },
    'admin:promote_user': { key: 'people.member.promoted', target: p('member', 'targetUserId') },
    'admin:bulk_promote_users': { key: 'people.members.promoted', detail: many() },
    'admin:bulk_set_role': { key: 'people.members.permission_set_changed', target: p('permission_set', 'roleId'), detail: many() },
    'admin:bulk_demote_to_client': { key: 'people.members.made_clients', detail: many() },
    'admin:update_user_clearance': { key: 'people.member.clearance_changed', target: p('member', 'targetUserId') },
    // The owed grant's Set: a line only when a level was written (`changed: 1`).
    'admin:write_owed_clearance': { key: 'people.member.clearance_changed', target: p('member', 'targetUserId') },
    'admin:bulk_update_user_clearances': { key: 'people.members.clearance_changed', detail: many() },
    'admin:revoke_user_sessions': { key: 'people.member.signed_out', target: p('member', 'targetUserId') },
    'admin:award_certification': { key: 'people.member.credential_awarded', target: p('member', 'targetUserId') },
    'admin:award_commendation': { key: 'people.member.credential_awarded', target: p('member', 'targetUserId') },
    'admin:bulk_grant_certification': { key: 'people.members.credential_awarded', detail: many() },
    'admin:bulk_grant_commendation': { key: 'people.members.credential_awarded', detail: many() },
    'admin:revoke_certification': { key: 'people.member.credential_revoked', target: p('member', 'targetUserId') },
    'admin:revoke_commendation': { key: 'people.member.credential_revoked' },
    'admin:lift_request_lock': { key: 'people.client.lock_lifted', target: p('member', 'targetUserId') },
    'ban:place': {
        key: 'people.member.banned',
        target: p('member', 'targetUserId'),
        // The canvas's "7 days": the ban's own end, as the server stored it, or permanent. Never the reason.
        detail: (_payload, result) => {
            const until = field(result, 'expiresAt');
            if (typeof until === 'string' && /^\d{4}-\d{2}-\d{2}/.test(until)) return `until ${until.slice(0, 10)}`;
            return until === null || until === undefined ? 'permanent' : null;
        },
    },
    'ban:lift': { key: 'people.ban.lifted', target: r('member', 'userId') },
    // ban:decide_appeal files NO line: its case keeps its own trail, and the recused ban placer (an Admin, so a reader of the
    // log) is withheld the appeal's outcome and its decider; even a line naming nothing would tell them both.
    'admin:add_role': { key: 'people.permission_set.added', target: r('permission_set') },
    'admin:update_role': { key: 'people.permission_set.changed', target: pp('permission_set', 'roleData', 'id') },
    'admin:delete_role': { key: 'people.permission_set.deleted', target: p('permission_set', 'roleId') },
    'admin:update_role_permissions': { key: 'people.permission_set.permissions_changed', target: p('permission_set', 'roleId') },
    'hr:update_settings': { key: 'people.people_ops.settings_changed' },
    'hr:set_checklist': { key: 'people.people_ops.checklist_changed' },
    'hr:set_pipeline': { key: 'people.people_ops.pipeline_changed' },
    'hr:create_template': { key: 'people.protocol.added', target: r('protocol') },
    'hr:update_template': { key: 'people.protocol.changed', target: p('protocol', 'id') },
    'hr:delete_template': { key: 'people.protocol.deleted', target: p('protocol', 'id') },
    // Structure
    'admin:add_unit': { key: 'structure.unit.added', target: r('unit') },
    'admin:update_unit': { key: 'structure.unit.changed', target: p('unit', 'id') },
    'admin:delete_unit': { key: 'structure.unit.deleted', target: p('unit', 'unitId') },
    'admin:reorder_units': { key: 'structure.units.reordered' },
    'admin:add_rank': { key: 'structure.rank.added', target: r('rank') },
    'admin:update_rank': { key: 'structure.rank.changed', target: p('rank', 'id') },
    'admin:delete_rank': { key: 'structure.rank.deleted', target: p('rank', 'rankId') },
    'admin:reorder_ranks': { key: 'structure.ranks.reordered' },
    'admin:create_position': { key: 'structure.position.added', target: r('position') },
    'admin:update_position': { key: 'structure.position.changed', target: p('position', 'positionId') },
    'admin:delete_position': { key: 'structure.position.deleted', target: p('position', 'positionId') },
    'admin:add_certification': { key: 'structure.credential.added', target: r('certification') },
    'admin:update_certification': { key: 'structure.credential.changed', target: pp('certification', 'certData', 'id') },
    'admin:delete_certification': { key: 'structure.credential.deleted', target: p('certification', 'certId') },
    'admin:add_commendation': { key: 'structure.credential.added', target: r('commendation') },
    'admin:update_commendation': { key: 'structure.credential.changed', target: pp('commendation', 'commendData', 'id') },
    'admin:delete_commendation': { key: 'structure.credential.deleted', target: p('commendation', 'commendId') },
    'admin:add_specialization': { key: 'structure.credential.added', target: r('specialisation') },
    'admin:update_specialization': { key: 'structure.credential.changed', target: pp('specialisation', 'tagData', 'id') },
    'admin:delete_specialization': { key: 'structure.credential.deleted', target: p('specialisation', 'tagId') },
    'admin:bulk_import_certifications': { key: 'structure.credentials.imported' },
    'admin:bulk_import_commendations': { key: 'structure.credentials.imported' },
    'admin:bulk_import_specializations': { key: 'structure.credentials.imported' },
    'admin:update_clearance': { key: 'structure.clearance.changed', target: p('clearance', 'id') },
    'admin:add_marker': { key: 'structure.marker.added', target: r('marker') },
    'admin:update_marker': { key: 'structure.marker.changed', target: p('marker', 'id') },
    'admin:delete_marker': { key: 'structure.marker.deleted', target: p('marker', 'id') },
    'admin:update_office_grant_policy': { key: 'structure.office_grants.changed' },
    // Home › Health check › Repair: re-grants the Admin set every permission (the portal's repair is portal.structure.repaired).
    // A Repair that stopped after its re-seed wrote (`attempted`) files the failed line instead.
    'admin:db:repair': { key: 'people.permission_sets.repaired', failedKey: 'people.permission_sets.repair_failed' },
    // Modules
    'admin:update_features': { key: 'modules.switches.changed' },
    'admin:update_operations_config': { key: 'modules.operations.changed' },
    'gov:update_feature_config': { key: 'modules.government.changed' },
    'gov:set_justice_mode': { key: 'modules.justice_mode.changed' },
    'admin:complete_setup': { key: 'modules.setup.completed' },
    // Connections
    'admin:update_discord_config': { key: 'connections.discord.changed' },
    'admin:update_rank_mapping': { key: 'connections.discord.changed' },
    'admin:update_hero_config': { key: 'connections.discord_invite.changed' },
    'comms:bot_turn_on': { key: 'connections.bot.turned_on' },
    'comms:bot_turn_off': { key: 'connections.bot.turned_off' },
    'comms:bot_settings': { key: 'connections.bot.changed' },
    'admin:update_ai_config': { key: 'connections.ai.changed' },
    'admin:update_intel_sharing_config': { key: 'connections.intel_sharing.changed' },
    'admin:update_radio_config': { key: 'connections.radio.changed' },
    // Feeds and keys: a partner feed names no target (058's target kinds carry no feed; its label and URL are typed text).
    'intel:add_feed': { key: 'connections.feed.added' },
    'intel:update_feed': { key: 'connections.feed.changed' },
    'intel:delete_feed': { key: 'connections.feed.deleted' },
    'admin:add_tool': { key: 'connections.link.added', target: r('link') },
    'admin:update_tool': { key: 'connections.link.changed', target: pp('link', 'toolData', 'id') },
    'admin:delete_tool': { key: 'connections.link.deleted', target: p('link', 'toolId') },
    'admin:reorder_tool': { key: 'connections.links.reordered' },
    // The created key's answer carries the key itself: no target is read from it.
    'api:create_key': { key: 'connections.api_key.created' },
    'api:delete_key': { key: 'connections.api_key.revoked', target: p('api_key', 'keyId') },
    // Public face
    'admin:update_branding_config': { key: 'public_face.branding.changed', blob: BRANDING_BLOB },
    // Branding › Identity and the move's notice (no target; the org's own face).
    'admin:update_branding_identity': { key: 'public_face.identity.changed' },
    'admin:undo_branding_move': { key: 'public_face.identity.restored' },
    'admin:dismiss_branding_move': { key: 'public_face.move.closed' },
    'admin:update_theme_config': { key: 'public_face.colour.changed' },
    'admin:update_public_page_config': { key: 'public_face.public_page.changed' },
    'admin:update_system_config': { key: 'public_face.system.changed' },
    'admin:update_opengraph_config': { key: 'public_face.link_preview.changed' },
    // Platform
    'admin:add_service_type': { key: 'platform.service_type.added', target: r('service_type') },
    'admin:update_service_type': { key: 'platform.service_type.changed', target: p('service_type', 'id') },
    'admin:delete_service_type': { key: 'platform.service_type.deleted', target: p('service_type', 'id') },
});

/**
 * How many rows a handler's answer says it saved: its `updated` (a bulk member act: the members it changed) plus its
 * `inserted` (a credential import: the new rows, while its `updated` counts only the existing rows it changed). null when the
 * answer says neither. An answer that also says `changed` (the bulk clearance save: members written to, some of them only in
 * part, so not `updated`) is that count: a write that landed is never a save of nothing.
 */
const savedCount = (result: unknown): number | null => {
    const changed = field(result, 'changed');
    if (typeof changed === 'number') return changed;
    const counts = [field(result, 'updated'), field(result, 'inserted')].filter((n): n is number => typeof n === 'number');
    return counts.length > 0 ? counts.reduce((a, b) => a + b, 0) : null;
};

/**
 * A handler that answered a refusal in its result (`{ ok: false }`, `{ success: false }`) saved nothing (unless it also says
 * `attempted: true`: it refused after it had written, and recordConsoleChange files the entry's failedKey); so did one whose
 * answer counts no row saved (`{ updated: 0 }`: a bulk act the member cap or a guard refused for every member; an import with
 * `{ inserted: 0, updated: 0 }`: every row unchanged or refused).
 */
const savedNothing = (result: unknown): boolean =>
    field(result, 'ok') === false || field(result, 'success') === false || savedCount(result) === 0;

/** A stored value as the comparison reads it: absent, null and '' are the same nothing. */
const stored = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : JSON.stringify(v));

/**
 * The keys a blob save files: the entry's own key for any ungrouped field that changed, then one per group that changed. A
 * field changed when the page sent something other than the stored value AND the stored value moved: the write boundary
 * re-normalises fields the page sent back untouched (termsOfService is re-sanitised on every save, so terms stored before the
 * boundary move once), which is no change of the page's.
 */
export function blobChangeKeys(before: Bag, after: Bag, sent: Bag, blob: SavedBlob, rest: AuditActionKey): AuditActionKey[] {
    const changed = (k: string): boolean => stored(before[k]) !== stored(after[k]) && stored(before[k]) !== stored(sent[k]);
    const grouped = new Set(blob.groups.flatMap((g) => g.fields));
    const keys: AuditActionKey[] = [];
    if ([...new Set([...Object.keys(before), ...Object.keys(after)])].some((k) => !grouped.has(k) && changed(k))) keys.push(rest);
    for (const g of blob.groups) if (g.fields.some(changed)) keys.push(g.key);
    return keys;
}

/** What a blob read answered, or null (a read that threw is a read that failed). */
async function readBlob(blob: SavedBlob, organizationId: string): Promise<Bag | null> {
    try {
        return await blob.read(organizationId);
    } catch {
        return null;
    }
}

/**
 * Before a console write runs: the stored blob of an action whose entry saves one (SavedBlob), for recordConsoleChange to
 * compare after it. undefined for every other action (no read); null when the read failed. Never throws.
 */
export async function consoleAuditBefore(organizationId: string | null | undefined, action: string): Promise<Bag | null | undefined> {
    if (!organizationId || !Object.hasOwn(CONSOLE_AUDITED_ACTIONS, action)) return undefined;
    const blob = CONSOLE_AUDITED_ACTIONS[action].blob;
    return blob ? readBlob(blob, organizationId) : undefined;
}

/**
 * After a console write SUCCEEDED (the dispatcher calls this only then): one line, signed by the dispatcher's member (a blob
 * save: one per group it changed, from `before`, consoleAuditBefore's read, and a read now). An answer that refused after the
 * act had written (`attempted: true`) files its entry's `failedKey` alone, no target and no detail; any other refusal files
 * nothing. An action outside CONSOLE_AUDITED_ACTIONS writes nothing. Never throws.
 */
export async function recordConsoleChange(organizationId: string | null | undefined, actorUserId: unknown, action: string, payload: unknown, result: unknown, before?: Bag | null): Promise<void> {
    try {
        if (!Object.hasOwn(CONSOLE_AUDITED_ACTIONS, action)) return;
        const spec = CONSOLE_AUDITED_ACTIONS[action];
        const failedKey = savedNothing(result) ? (field(result, 'attempted') === true ? spec.failedKey : undefined) : null;
        if (failedKey === undefined) return;
        if (!organizationId) {
            log.error('audit log: a console change with no organization was not filed', { action });
            return;
        }
        if (!isMemberId(actorUserId)) {
            log.error('audit log: a console change with no signer was not filed', { organizationId, action });
            return;
        }
        if (failedKey !== null) {
            await fileAuditLine({ organizationId, actor: { kind: 'member', userId: actorUserId }, action: failedKey });
            return;
        }
        const bag: Bag = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Bag : {};
        if (spec.blob) {
            const after = before ? await readBlob(spec.blob, organizationId) : null;
            // Which page's settings changed cannot be told: no line rather than one in the wrong words, logged as a failed line is.
            if (!before || !after) {
                log.error('audit log: what a settings save changed could not be read; no line was filed', { organizationId, action });
                return;
            }
            for (const key of blobChangeKeys(before, after, bag, spec.blob, spec.key)) {
                await fileAuditLine({ organizationId, actor: { kind: 'member', userId: actorUserId }, action: key });
            }
            return;
        }
        await fileAuditLine({
            organizationId,
            actor: { kind: 'member', userId: actorUserId },
            action: spec.key,
            target: spec.target ? spec.target(bag, result) : null,
            detail: spec.detail ? spec.detail(bag, result) : null,
        });
    } catch (err) {
        log.error('audit log: a console change was not filed', { organizationId, action, err });
    }
}

// ── The read ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Lines a reader is not handed unless they hold the permission every read of that record sits on, left out in SQL so the page's
 * meta stays honest. A ban's lines go to the ban desk alone: every ban read (ban:list, ban_appeals, ban_appeal,
 * member_platform_ban, owed_removals) sits on admin:user:ban, which no office confers (NEVER_OFFICE_GRANTABLE), while
 * admin:audit:view may sit on an office or on a set of its own. A clearance change's lines go to those who set clearances: the
 * act changes a member's level or caveats (one line cannot say which), and another member's caveats leave the roster only for
 * admin:user:manage_clearance (lib/db/userFilters.ts), which no office confers either. The account owner's lift from the portal
 * stays before every reader of the log (a break-glass event is readable by anybody who can read the audit trail).
 */
export const AUDIT_LINES_BEHIND: ReadonlyArray<{ permission: string; keys: readonly AuditActionKey[] }> = Object.freeze([
    { permission: 'admin:user:ban', keys: Object.freeze(['people.member.banned', 'people.ban.lifted'] as const) },
    {
        permission: 'admin:user:manage_clearance',
        keys: Object.freeze(['people.member.clearance_changed', 'people.members.clearance_changed'] as const),
    },
]);

/** The keys left out for a reader holding these (resolved) permissions. */
export function auditKeysWithheldFrom(permissions: readonly string[] | null | undefined): AuditActionKey[] {
    return AUDIT_LINES_BEHIND.filter((b) => !permissionSatisfied(permissions, b.permission)).flatMap((b) => [...b.keys]);
}

/** Who reads the log: their resolved permissions decide which lines they are handed (AUDIT_LINES_BEHIND). */
export interface AuditReader {
    permissions: readonly string[] | null | undefined;
}

type LineRow = {
    id: string; created_at: string; actor_kind: string; actor_user_id: number | null; action: string;
    target_kind: string | null; target_id: string | null; detail: string | null;
};

/** A filter from the query string: an area word, and `actor` as a member id or `owner`. Malformed is 'bad' (400). */
export function auditFilterOf(rawArea: unknown, rawActor: unknown): AuditLogFilter | 'bad' {
    const out: AuditLogFilter = {};
    if (rawArea !== undefined && rawArea !== '') {
        if (!isAuditArea(rawArea)) return 'bad';
        out.area = rawArea;
    }
    if (rawActor !== undefined && rawActor !== '') {
        if (rawActor === 'owner') out.actor = 'account_owner';
        else if (typeof rawActor === 'string' && /^[1-9]\d{0,9}$/.test(rawActor) && isMemberId(Number(rawActor))) out.actor = Number(rawActor);
        else return 'bad';
    }
    return out;
}

/**
 * `audit_log` (admin:audit:view): the org's lines, newest first, AUDIT_PAGE a page by keyset, the filters and the reader's
 * withheld keys in SQL. Strict: a failed read throws (the subset's 500), never an empty log. A row whose key or actor this
 * build does not know is left out and logged (a key retired from the vocabulary is never drawn as something else).
 */
export async function readAuditLog(organizationId: string, after: unknown, filter: AuditLogFilter, reader: AuditReader): Promise<{ lines: AuditLine[]; meta: ListMeta; next: string | null }> {
    if (!organizationId) throw new Error('readAuditLog: organizationId is required');
    const cursor = decodeKeyset(after);
    if (cursor === 'bad') throw new Error('That page is out of date. Start again from the top.');
    let q = supabase.from(TABLE).select(LINE_SELECT).eq('organization_id', organizationId);
    if (filter.area) q = q.like('action', `${filter.area}.%`);
    if (filter.actor === 'account_owner') q = q.eq('actor_kind', 'account_owner');
    else if (typeof filter.actor === 'number') q = q.eq('actor_kind', 'member').eq('actor_user_id', filter.actor);
    const withheld = auditKeysWithheldFrom(reader?.permissions);
    if (withheld.length > 0) q = q.not('action', 'in', `(${withheld.map(quoteFilterValue).join(',')})`);
    if (cursor) {
        q = q.or(`created_at.lt.${quoteFilterValue(cursor.at)},and(created_at.eq.${quoteFilterValue(cursor.at)},id.lt.${quoteFilterValue(cursor.id)})`);
    }
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(AUDIT_PAGE);
    if (error) throw new Error('Could not read the audit log.');
    const rows = (data ?? []) as LineRow[];
    const lines: AuditLine[] = [];
    for (const row of rows) {
        const line = lineOf(row);
        if (line) lines.push(line);
        else log.warn('audit log: a line this build cannot read was left out', { organizationId, id: row.id });
    }
    const last = rows[rows.length - 1];
    return {
        lines,
        // Counted on the rows read (the same org-, filter- and reader-scoped query), so a line left out above still counts as read.
        meta: listMetaOf(rows, AUDIT_PAGE, (row) => row.created_at),
        next: rows.length >= AUDIT_PAGE && last ? encodeKeyset({ at: last.created_at, id: last.id }) : null,
    };
}

function lineOf(row: LineRow): AuditLine | null {
    if (!isAuditActionKey(row.action)) return null;
    let actor: AuditLine['actor'];
    if (row.actor_kind === 'account_owner') actor = { kind: 'account_owner' };
    else if (row.actor_kind === 'platform') actor = { kind: 'platform' };
    else if (row.actor_kind === 'member' && isMemberId(row.actor_user_id)) actor = { kind: 'member', memberId: row.actor_user_id };
    else return null;
    const target = row.target_kind && isAuditTargetKind(row.target_kind) && typeof row.target_id === 'string'
        ? { kind: row.target_kind, id: row.target_id } : null;
    return {
        id: row.id,
        at: row.created_at,
        actor,
        action: row.action,
        area: auditAreaOf(row.action),
        target,
        detail: typeof row.detail === 'string' ? row.detail : null,
    };
}
