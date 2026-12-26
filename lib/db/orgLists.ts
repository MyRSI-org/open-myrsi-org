// The org's reference lists, read for every viewer of the boot and of `main`. Reads sent together queue at the database, so
// a list each costs a turn each: `readOrgLists` asks for them in ONE statement, the org's own row with an embed per list.
// ORG_LISTS names each list's columns, orders and cap once, for that read and for the list read alone (`orgList`), so the
// two cannot drift; no list here has a filter beyond its org but one. One unknown column or table fails the whole statement,
// so whoever wants a list takes it from the combined read or, when that gave none, reads it alone, and judges either answer
// by that list's own rule.
//
// Only what is read for EVERY viewer in the same answer belongs here: never a list behind a permission or a module (the
// vacancies are one list every People Ops reader reads, whole or narrow by readsWholeVacancies).

import type { Tables } from './rows.js';
import { supabase } from './common.js';
import { CERTIFICATION_REF_SELECT, type toCommendation, type toCertificationRef, type toHRInterviewTemplate, type toPersonnelPosition, type toRank, type toServiceTypeConfig, type toSpecializationTag, type toUnit } from './mappers.js';
import { log as baseLog } from '../log.js';
import { ROSTER_GRANTS_ALIAS, ROSTER_ROLE_GRANTS_SELECT, ROSTER_ROLES_CAP } from './roleGrantsSelect.js';

const log = baseLog.child({ module: 'db.orgLists' });

/**
 * Admin-curated org configuration: ranks, units, roles, locations, specialization tags, certifications, commendations,
 * radio channels.
 *
 * These are hand-maintained structures, not member-generated feeds — the largest real orgs run dozens of ranks/roles, low
 * hundreds of units, and the retired locations seed planted ~100 locations per org. 1,000 apiece is an order of magnitude
 * above any of them while still bounding a runaway import/seed loop. Truncating any of them breaks *resolution* (a user whose
 * rank/unit is past the cap renders with none), hence the saturation warn (lib/db.ts).
 *
 * 1,000 is also PostgREST's response ceiling, which holds for an embedded list exactly as for a flat read, so the `>=` check
 * fires truthfully. These lists carry no wire meta — no screen judges completeness from them, and saturation is an anomaly to
 * log, not a state to render.
 */
const ORG_CONFIG_CAP = 1_000;

/**
 * Discord role sync (synced_discord_roles + rank_mappings). Discord's own hard ceiling is 250 roles per guild, and
 * rank_mappings holds at most one row per role (keyed by discord_role_id), plus any rows orphaned by roles deleted on the
 * Discord side. 1,000 is 4x that.
 */
const DISCORD_SYNC_CAP = 1_000;

/** Service types, clearances, caveats, HR interview templates and positions: tens at most. */
const REF_CAP = 500;

/** Job postings ("the gazette"): closed and filled ones are kept for the record. Newest first, so the cap trims the oldest. */
const JOB_CAP = 500;

/** Position select (list + realtime by-id detail, lib/db/hr.ts): shared for read-parity. */
export const POSITION_COLS = 'id, organization_id, name, description, icon, department, created_at, updated_at';
/** Interview template select, without its questions (list + by-id detail, lib/db/hr.ts). */
export const TEMPLATE_COLS = 'id, organization_id, name, description, updated_at';
/** Vacancy select (list + by-id detail, lib/db/hr.ts). The vacancy's own facts (028) ride it, so the two never drift. */
export const JOB_SELECT = 'id, title, department, description, requirements, status, created_at, updated_at, position_id, mode, seats, closes_at, commitment, reader_label, position:personnel_positions(id, name, description, icon, department)';
/**
 * The vacancy as a viewer without hr:manager reads it (list + by-id detail, lib/db/hr.ts, read-parity): an Open one's id,
 * title and status and when it last changed, nothing else (no brief, no bar, no position). People Ops' screens draw no more
 * of the bundle's vacancies (the open list and its read key); Openings reads its own (people_openings).
 */
export const OPEN_VACANCY_SELECT = 'id, title, status, updated_at';
/** The one status a viewer without hr:manager reads a vacancy in. */
export const OPEN_VACANCY_STATUS = 'Open';

/** Each list's row, by its table. */
interface OrgListRows {
    ranks: NonNullable<Parameters<typeof toRank>[0]>;
    units: NonNullable<Parameters<typeof toUnit>[0]>;
    roles: Pick<Tables<'roles'>, 'id' | 'organization_id' | 'name' | 'description' | 'is_system'>;
    locations: Pick<Tables<'locations'>, 'id' | 'organization_id' | 'name' | 'type' | 'parent_id'>;
    specialization_tags: Parameters<typeof toSpecializationTag>[0];
    certifications: Parameters<typeof toCertificationRef>[0];
    commendations: Parameters<typeof toCommendation>[0];
    radio_channels: Pick<Tables<'radio_channels'>, 'id' | 'organization_id' | 'name' | 'type' | 'color' | 'sort_order'>;
    service_types: Parameters<typeof toServiceTypeConfig>[0];
    security_clearances: Tables<'security_clearances'>;
    security_limiting_markers: Tables<'security_limiting_markers'>;
    synced_discord_roles: Pick<Tables<'synced_discord_roles'>, 'id' | 'organization_id' | 'name' | 'color'>;
    rank_mappings: Pick<Tables<'rank_mappings'>, 'discord_role_id' | 'rank_id' | 'role_id'>;
    personnel_positions: NonNullable<Parameters<typeof toPersonnelPosition>[0]>;
    hr_interview_templates: Omit<Parameters<typeof toHRInterviewTemplate>[0], 'questions'>;
    hr_job_postings: { id: string };
    hr_open_postings: Pick<Tables<'hr_job_postings'>, 'id' | 'title' | 'status' | 'updated_at'>;
}

/** A list: its table. */
export type OrgListKey = keyof OrgListRows;

/** One list: its columns, its orders in sequence (the last one unique, so the window a cap keeps is always the same) and its cap. */
export interface OrgListSpec {
    /** The table, when the list is an alias of one (the combined read embeds `key:table(...)`). */
    readonly table?: 'hr_job_postings';
    /** One filter beyond the org (the combined read puts it on the embed, the read alone on the table). */
    readonly where?: { readonly col: string; readonly value: string };
    readonly cols: string;
    readonly order: ReadonlyArray<string | { readonly col: string; readonly ascending: false }>;
    readonly cap: number;
}

export const ORG_LISTS: Readonly<Record<OrgListKey, OrgListSpec>> = Object.freeze({
    ranks: { cols: 'id, organization_id, name, icon_url, sort_order', order: ['sort_order', 'name', 'id'], cap: ORG_CONFIG_CAP },
    units: {
        cols: 'id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id, is_restricted',
        order: ['sort_order', 'name', 'id'], cap: ORG_CONFIG_CAP,
    },
    roles: { cols: 'id, organization_id, name, description, is_system', order: ['name', 'id'], cap: ORG_CONFIG_CAP },
    locations: { cols: 'id, organization_id, name, type, parent_id', order: ['name', 'id'], cap: ORG_CONFIG_CAP },
    specialization_tags: { cols: 'id, organization_id, name, description, icon, image_url', order: ['name', 'id'], cap: ORG_CONFIG_CAP },
    // The refresh interval (months only) rides along, so Credentials' editor shows the one set now.
    certifications: { cols: CERTIFICATION_REF_SELECT, order: ['name', 'id'], cap: ORG_CONFIG_CAP },
    // `catalogued` and nothing else new. The value never rides a member's bundle: with the roster's award list anyone could
    // add up a colleague's reputation (tests/memberReputationPrivate.test.ts).
    commendations: { cols: 'id, organization_id, name, description, icon, image_url, catalogued', order: ['name', 'id'], cap: ORG_CONFIG_CAP },
    radio_channels: { cols: 'id, organization_id, name, type, color, sort_order', order: ['sort_order', 'name', 'id'], cap: ORG_CONFIG_CAP },
    service_types: { cols: 'id, organization_id, name, icon, color, description, is_active, created_at, discord_channel_id', order: ['name', 'id'], cap: REF_CAP },
    security_clearances: { cols: 'id, organization_id, level, name, description', order: ['level', 'id'], cap: REF_CAP },
    security_limiting_markers: { cols: 'id, organization_id, name, code, description, sync_restricted', order: ['name', 'id'], cap: REF_CAP },
    // Both are keyed by the Discord role id and drive the mapping grid, so a truncated read renders a mapped role as UNMAPPED.
    synced_discord_roles: { cols: 'id, organization_id, name, color', order: ['name', 'id'], cap: DISCORD_SYNC_CAP },
    rank_mappings: { cols: 'discord_role_id, rank_id, role_id', order: ['discord_role_id'], cap: DISCORD_SYNC_CAP },
    personnel_positions: { cols: POSITION_COLS, order: ['name', 'id'], cap: REF_CAP },
    hr_interview_templates: { cols: TEMPLATE_COLS, order: ['name', 'id'], cap: REF_CAP },
    hr_job_postings: { cols: JOB_SELECT, order: [{ col: 'created_at', ascending: false }, { col: 'id', ascending: false }], cap: JOB_CAP },
    hr_open_postings: {
        table: 'hr_job_postings', where: { col: 'status', value: OPEN_VACANCY_STATUS }, cols: OPEN_VACANCY_SELECT,
        order: [{ col: 'created_at', ascending: false }, { col: 'id', ascending: false }], cap: JOB_CAP,
    },
});

/** The vacancy list a viewer reads: the whole for an hr:manager holder, the Open ones' narrow rows for anyone else. */
export const vacancyListKey = (wholeVacancies: boolean): 'hr_job_postings' | 'hr_open_postings' =>
    wholeVacancies ? 'hr_job_postings' : 'hr_open_postings';

/** What `main` reads for every viewer (getMainState). */
export const MAIN_LISTS: readonly OrgListKey[] = Object.freeze([
    'ranks', 'units', 'roles', 'locations', 'specialization_tags', 'certifications', 'commendations', 'radio_channels',
    'service_types', 'security_clearances', 'security_limiting_markers',
] as const);

/** What the boot reads for every viewer (getState): `main`'s, the Discord lists and HR's org configuration. */
export const BOOT_LISTS: readonly OrgListKey[] = Object.freeze([
    ...MAIN_LISTS, 'synced_discord_roles', 'rank_mappings', 'personnel_positions', 'hr_interview_templates', 'hr_job_postings',
] as const);

/** The org row's own fields, carried by the combined read and read alone without it. */
export const ORG_ROW_COLS: string = 'pricing_tier, subscription_status, features';
export type OrgRowFields = Pick<Tables<'organizations'>, 'pricing_tier' | 'subscription_status' | 'features'>;

interface OrgListError { code?: string; message?: string; hint?: string; details?: string }

/**
 * The combined read's answer: the org's own row, the rows of each list it asked for, and (asked for) the roster's roles'
 * grants under their own alias, which no list and no answer carries (lib/db/users.ts readRosterWindow reads them).
 */
export interface OrgListsRead { org: OrgRowFields; rows: Partial<Record<OrgListKey, unknown>>; rosterRoleGrants?: unknown }

/** What the combined read carries beyond the lists: the roster's roles' grants, for an answer that reads a roster. */
export interface OrgListsExtras { rosterGrants?: boolean }

/**
 * These lists and the org's own row in one statement. Null (one warn, the org's id alone) when the read failed or found no
 * org: every list is then read alone. It never rejects, so it may be started before it is needed. With `rosterGrants` the
 * same statement carries the org's roles with their grants under ROSTER_GRANTS_ALIAS (never `roles`), so the roster reads
 * them with no statement of its own.
 */
export async function readOrgLists(organizationId: string, keys: readonly OrgListKey[], extras: OrgListsExtras = {}): Promise<OrgListsRead | null> {
    if (!organizationId) return null;
    try {
        const grants = extras.rosterGrants ? [`${ROSTER_GRANTS_ALIAS}:roles(${ROSTER_ROLE_GRANTS_SELECT})`] : [];
        let query = supabase.from('organizations')
            .select([ORG_ROW_COLS, ...keys.map((key) => `${embedOf(key)}(${ORG_LISTS[key].cols})`), ...grants].join(', '))
            .eq('id', organizationId);
        for (const key of keys) {
            const where = ORG_LISTS[key].where;
            if (where) query = query.eq(`${key}.${where.col}`, where.value);
            for (const o of ORG_LISTS[key].order) query = query.order(...orderArgs(o, key));
            query = query.limit(ORG_LISTS[key].cap, { referencedTable: key });
        }
        if (extras.rosterGrants) {
            query = query.order('id', { ascending: true, referencedTable: ROSTER_GRANTS_ALIAS }).limit(ROSTER_ROLES_CAP, { referencedTable: ROSTER_GRANTS_ALIAS });
        }
        // No inner retries (supabase-js would wait 1 + 2 + 4 s on a 503): a failed combined read answers at once and its
        // fallback, each list read alone, is the retry.
        const { data, error } = await query.retry(false).maybeSingle();
        if (!error && data) {
            const row = data as unknown as OrgRowFields & Partial<Record<OrgListKey, unknown>> & { [ROSTER_GRANTS_ALIAS]?: unknown };
            const { pricing_tier, subscription_status, features } = row;
            const read: OrgListsRead = { org: { pricing_tier, subscription_status, features }, rows: Object.fromEntries(keys.map((key) => [key, row[key]])) };
            if (extras.rosterGrants) read.rosterRoleGrants = row[ROSTER_GRANTS_ALIAS];
            return read;
        }
    } catch {
        // Nothing more to say than the warn below: a list read alone logs its own failure.
    }
    log.warn('the org lists could not be read in one statement; each is read alone', { organizationId });
    return null;
}

/** A list's embed: its table, or its alias of one. */
const embedOf = (key: OrgListKey): string => {
    const table = ORG_LISTS[key].table;
    return table ? `${key}:${table}` : key;
};

function orderArgs(o: OrgListSpec['order'][number], referencedTable?: OrgListKey): [string, { ascending: boolean; referencedTable?: string }] {
    const [col, ascending] = typeof o === 'string' ? [o, true] : [o.col, o.ascending];
    return [col, referencedTable ? { ascending, referencedTable } : { ascending }];
}

/** One list by itself. */
async function readAlone(organizationId: string, key: OrgListKey): Promise<{ data: unknown; error: OrgListError | null }> {
    const { cols, order, cap, table, where } = ORG_LISTS[key];
    let query = supabase.from(table ?? key).select(cols).eq('organization_id', organizationId);
    if (where) query = query.eq(where.col, where.value);
    for (const o of order) query = query.order(...orderArgs(o));
    return query.limit(cap);
}

/**
 * One of the org's lists: from the combined read when it carries it, else read alone. The answer has the read's own shape,
 * so the list's failure rule is judged where it always was.
 */
export async function orgList<K extends OrgListKey>(
    organizationId: string, key: K, shared?: Promise<OrgListsRead | null>,
): Promise<{ data: OrgListRows[K][] | null; error: OrgListError | null }> {
    if (!organizationId) throw new Error('orgList: organizationId is required');
    const carried = (await shared)?.rows[key];
    if (Array.isArray(carried)) return { data: carried as OrgListRows[K][], error: null };
    return await readAlone(organizationId, key) as { data: OrgListRows[K][] | null; error: OrgListError | null };
}
