// Foundation 07a — the runner's two writes: `release_notices` rows and the owed-work exists-check.
//
// FROZEN AT FIRST WRITE. A notice is written with `upsert(…, { onConflict: <the 005 unique key>,
// ignoreDuplicates: true })` — Postgres `INSERT … ON CONFLICT (organization_id, version, module,
// key) DO NOTHING RETURNING` — so a re-run writes nothing: the rows that come back are the ones
// written now, and the rest were already there. Those are read back and compared with what the
// runner would write today; a difference is REPORTED as drift and never written over (the counts
// in a stored body are the counts as they were on release day).
//
// Owed work goes through the spine's `notify()` (the ONE path; runner.ts), which is NOT idempotent
// — it inserts a row per recipient per call. So each subject is looked up first on
// (organization_id, source, source_id) among the runner's OWN rows (kind action, type
// release_notice, voice build), a RESOLVED row counting as present: asked once stays asked once,
// and a crash between the notice and the notify is repaired by the next run. Before any of it, a
// subject whose audience the org's Client role holds refuses the step.
//
// Every helper here is org-scoped and throws on a missing organization id.

import type { Database } from '../../database.types.js';
import {
    RELEASE_NOTICE_PRIORITY_DEFAULT, RELEASE_NOTICES_READ_LIMIT,
} from '../../releaseNotices.js';
import type { ReleaseNoticeDraft } from '../../releaseNotices.js';
import type { UpliftDb } from './types.js';
import { seededClientRole } from '../../clientRolePlacement.js';
import { UPLIFT_OWED_TYPE, UpliftStepError } from './types.js';

type ReleaseNoticeInsert = Database['public']['Tables']['release_notices']['Insert'];

/** The 005 unique index — the upsert's ON CONFLICT arbiter. */
export const RELEASE_NOTICE_CONFLICT = 'organization_id,version,module,key';

/** What the runner reads back to report drift: every column a draft sets. */
const STORED_NOTICE_COLS = 'module, key, priority, audience_permission, title, body, link, link_label, action_source, action_id';

export interface StoredNotice {
    module: string;
    key: string;
    priority: number;
    audience_permission: string | null;
    title: string;
    body: string;
    link: string | null;
    link_label: string | null;
    action_source: string | null;
    action_id: string | null;
}

/** One notice's identity within an org's release line. */
export const noticeKey = (module: string, key: string): string => `${module}/${key}`;

/** Draft → row. The runner adds the org and the release line; nothing else is invented. */
export function toReleaseNoticeRow(organizationId: string, version: string, d: ReleaseNoticeDraft): ReleaseNoticeInsert {
    if (!organizationId) throw new Error('toReleaseNoticeRow: organizationId is required');
    return {
        organization_id: organizationId,
        version,
        module: d.module,
        key: d.key,
        priority: d.priority ?? RELEASE_NOTICE_PRIORITY_DEFAULT,
        audience_permission: d.audiencePermission,
        title: d.title,
        body: d.body,
        link: d.link ?? null,
        link_label: d.linkLabel ?? null,
        action_source: d.action?.source ?? null,
        action_id: d.action?.sourceId ?? null,
    };
}

/** The columns of a stored row that differ from what the runner would write today. */
export function driftFields(organizationId: string, version: string, draft: ReleaseNoticeDraft, stored: StoredNotice): string[] {
    const now = toReleaseNoticeRow(organizationId, version, draft);
    const out: string[] = [];
    if (stored.title !== now.title) out.push('title');
    if (stored.body !== now.body) out.push('body');
    if (stored.priority !== now.priority) out.push('priority');
    if (stored.audience_permission !== (now.audience_permission ?? null)) out.push('audience');
    if (stored.link !== (now.link ?? null)) out.push('link');
    if (stored.link_label !== (now.link_label ?? null)) out.push('link label');
    if (stored.action_source !== (now.action_source ?? null) || stored.action_id !== (now.action_id ?? null)) out.push('owed work');
    return out;
}

/**
 * The stored rows (this org, this release line) matching the drafts' module/key pairs. A server row cap (PostgREST
 * max-rows) can shorten the read below the drafts asked for, so the drafts still unfound are asked again until a read
 * finds none of them (a step with more notices than the cap was otherwise reported "neither written nor found").
 */
export async function readStoredNotices(
    db: UpliftDb,
    organizationId: string,
    version: string,
    drafts: readonly ReleaseNoticeDraft[],
): Promise<Map<string, StoredNotice>> {
    if (!organizationId) throw new Error('readStoredNotices: organizationId is required');
    const out = new Map<string, StoredNotice>();
    if (drafts.length === 0) return out;
    const wanted = new Set(drafts.map((d) => noticeKey(d.module, d.key)));
    for (let pass = 0; pass < wanted.size; pass++) {
        const left = drafts.filter((d) => !out.has(noticeKey(d.module, d.key)));
        if (left.length === 0) break;
        const { data, error } = await db.from('release_notices')
            .select(STORED_NOTICE_COLS)
            .eq('organization_id', organizationId)
            .eq('version', version)
            .in('module', [...new Set(left.map((d) => d.module))])
            .in('key', [...new Set(left.map((d) => d.key))])
            .order('module', { ascending: true })
            .order('key', { ascending: true })
            .limit(RELEASE_NOTICES_READ_LIMIT);
        if (error) throw new UpliftStepError('could not read the release notices already stored', { cause: error });
        let found = 0;
        for (const row of (data ?? []) as StoredNotice[]) {
            const k = noticeKey(row.module, row.key);
            if (wanted.has(k) && !out.has(k)) { out.set(k, row); found++; }
        }
        if (found === 0) break;
    }
    return out;
}

/**
 * Write the drafts; a row already present is left exactly as it is. Returns the keys written
 * now, and the stored copy of every draft that was not (for the drift report).
 */
export async function writeReleaseNotices(
    db: UpliftDb,
    organizationId: string,
    version: string,
    drafts: readonly ReleaseNoticeDraft[],
): Promise<{ written: Set<string>; stored: Map<string, StoredNotice> }> {
    if (!organizationId) throw new Error('writeReleaseNotices: organizationId is required');
    if (drafts.length === 0) return { written: new Set(), stored: new Map() };
    const rows = drafts.map((d) => toReleaseNoticeRow(organizationId, version, d));
    const { data, error } = await db.from('release_notices')
        .upsert(rows, { onConflict: RELEASE_NOTICE_CONFLICT, ignoreDuplicates: true })
        .select('id, module, key');
    if (error) throw new UpliftStepError('could not write the release notices', { cause: error });
    const written = new Set(((data ?? []) as Array<{ module: string; key: string }>).map((r) => noticeKey(r.module, r.key)));
    const notWritten = drafts.filter((d) => !written.has(noticeKey(d.module, d.key)));
    const stored = await readStoredNotices(db, organizationId, version, notWritten);
    return { written, stored };
}

/**
 * How many of the UPLIFT's OWN owed-work rows already carry this subject in this org — open or
 * resolved, any recipient. Only rows the runner writes count (kind 'action', type
 * UPLIFT_OWED_TYPE, voice 'build'): a feature's own fyi — or its own action — about the same
 * subject is not the uplift having asked, and must not suppress the ask. Zero is the only answer on
 * which the runner calls `notify()`.
 */
export async function countOwedRows(db: UpliftDb, organizationId: string, source: string, sourceId: string): Promise<number> {
    if (!organizationId) throw new Error('countOwedRows: organizationId is required');
    const { count, error } = await db.from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('kind', 'action')
        .eq('type', UPLIFT_OWED_TYPE)
        .eq('voice', 'build')
        .eq('source', source)
        .eq('source_id', sourceId);
    if (error) throw new UpliftStepError('could not check for owed work already written', { cause: error });
    return count ?? 0;
}

/** The bounds the spine's audience lookup used for the same three reads when this was written. */
const ORG_ROLE_LIMIT = 500;
const PERMISSION_NAME_LIMIT = 50;

type RoleRow = { id: number; name: string | null; is_system: boolean | null };

/**
 * Does this org's system CLIENT role hold `permission`? The spine's `{ permission }` audience now
 * resolves holders through lib/db/permissionHolders.ts usersHoldingPermission, which excludes the
 * system Client role by id, so a Client is no longer handed the row either way. What a Client role
 * holding a staff audience still means is that the org's roles drifted (the tenant path locks the
 * Client role; repair, the seeder and direct SQL do not): the step is refused whole, and the
 * dry-run says why, rather than asking fewer people than the notice's audience names without
 * anyone seeing it. The reason it matters at all is unchanged — the reader never shows a Client a
 * release notice and the resolving action refuses them, so a Client's owed row would be a
 * permanent badge item they can neither clear nor delete.
 *
 * The Client role is placed exactly as lib/db/common.ts getSystemRoles places it (lib/clientRolePlacement.ts: the
 * seeder's flag, never id order or the org's first role), read through the RUNNER's handle (the runner never imports the
 * service client). A role that cannot be placed, or any read error, THROWS: owed work is written only on proof.
 */
export async function clientRoleHoldsPermission(db: UpliftDb, organizationId: string, permission: string): Promise<boolean> {
    if (!organizationId) throw new Error('clientRoleHoldsPermission: organizationId is required');
    const roles = await db.from('roles')
        .select('id, name, is_system')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(ORG_ROLE_LIMIT);
    if (roles.error) throw new UpliftStepError("could not read the org's roles to keep owed work away from Clients", { cause: roles.error });
    const rows = (roles.data ?? []) as RoleRow[];
    const client = seededClientRole(rows);
    if (!client) throw new UpliftStepError("the org's Client role could not be identified — owed work is not written without proof no Client is asked");

    const perms = await db.from('permissions')
        .select('id')
        .eq('name', permission)
        .order('id', { ascending: true })
        .limit(PERMISSION_NAME_LIMIT);
    if (perms.error) throw new UpliftStepError('could not read the permission catalogue to keep owed work away from Clients', { cause: perms.error });
    const permissionIds = ((perms.data ?? []) as Array<{ id: number }>).map((p) => p.id);
    if (permissionIds.length === 0) return false;

    const grants = await db.from('role_permissions')
        .select('role_id')
        .eq('role_id', client.id)
        .in('permission_id', permissionIds)
        .order('role_id', { ascending: true })
        .limit(1);
    if (grants.error) throw new UpliftStepError("could not read the Client role's grants to keep owed work away from Clients", { cause: grants.error });
    return (grants.data ?? []).length > 0;
}
