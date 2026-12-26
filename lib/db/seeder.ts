import { supabase } from './common.js';
import { cache } from '../cache.js';
import { dropDocumentSettings } from './publicCaches.js';
import { afterBrandingWrite, seedBrandingCopy, writeSettingsBlobAtRev } from './brandIdentity.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { CLIENT_DEFAULT_PERMS } from '../clientRolePermissions.js';
import { planSeedRoles, ROLE_READ_CAP, SEEDED_ROLE_NAME, type SeededSlot } from '../clientRolePlacement.js';
import { PIPELINE_PRESETS } from '../peopleOps.js';
import { log as baseLog } from '../log.js';
import { PlatformRefusal } from '../errors.js';
import type { Tables } from './rows.js';

const log = baseLog.child({ module: 'db.seeder' });

/**
 * Default permissions for the Member and Dispatcher system roles on a NEWLY
 * created org.
 *
 * Those migrations backfill an optional module's permissions onto EXISTING orgs'
 * roles when they're run once at deploy; this array is the only thing that
 * grants them to orgs created AFTERWARDS. They drifted apart before:
 * marketplace, qm, warehouse and finance were added to the migrations but never
 * here, so every org created after those deploys had Member and Dispatcher roles
 * with no access to four shipped modules — only Admin worked (it takes every
 * permission via `adminPerms`) and the org owner (who bypasses the check
 * entirely), which is exactly the pair of accounts a maintainer tests with.
 *
 * Adding an optional module ⇒ add its Member/Dispatcher perms to BOTH places.
 *
 * academy:* was the standing exception ("deliberately Admin-only"), and it stopped
 * being true when academy:view became the MEMBER BASELINE rung of the academy ladder
 * — the permission that gates My Academy self-service, the academy_my subset and the
 * nav entry. Leaving it out here would have reproduced the exact bug this comment
 * describes; they are the staff rungs, opt-in per org.
 */
// Members see the partners and what they show us. No default set names alliance:manage or alliance:sign: of the seeded roles,
// Admin alone holds them (the catalogue line below).
export const MEMBER_DEFAULT_PERMS: readonly string[] = [
    'user:receive:eam', 'fleet:view', 'fleet:manage_own', 'hr:view',
    'intel:view', 'intel:view:clearance', 'intel:create', 'operations:view',
    'request:create', 'request:create_adhoc', 'request:accept', 'request:start', 'request:complete',
    'request:cancel', 'request:rate', 'user:toggle_duty', 'user:view:roster', 'user:manage:self',
    'wiki:view', 'gov:view', 'gov:participate',
    // Optional modules — mirrors the rn = 2 grants in the migrations below.
    'marketplace:view', 'marketplace:list', 'marketplace:contract',
    'qm:view', 'qm:request',
    'warehouse:view', 'warehouse:request',
    'finance:view', 'finance:deposit', 'finance:withdraw_request',
    'blueprint:view', 'blueprint:register', 'blueprint:request',
    'blueprint:craft',
    'alliance:view',
    'academy:view',
] as const;

export const DISPATCHER_DEFAULT_PERMS: readonly string[] = [
    'alliance:view', 'radio:manage', 'admin:broadcast:eam', 'user:receive:eam', 'fleet:view',
    'fleet:manage_own', 'fleet:manage', 'hr:view', 'hr:recruiter', 'hr:manager', 'hr:admin',
    'hr:manage:positions', 'admin:manage:documents', 'intel:view', 'intel:view:clearance',
    'intel:create', 'intel:manage', 'intel:verify', 'warrant:create', 'warrant:manage',
    'operations:view', 'operations:create', 'operations:manage', 'unit:manage:own',
    'request:create', 'request:create_adhoc', 'request:triage', 'request:dispatch', 'request:accept',
    'request:start', 'request:complete', 'request:cancel', 'request:delete',
    'request:manage_responders', 'request:set_lead', 'request:update', 'request:rate',
    'request:view:feedback', 'admin:access', 'admin:config:notices', 'admin:view:roster',
    'admin:view:clients', 'user:manage:conduct_record', 'user:toggle_duty',
    'admin:award:certification', 'admin:award:commendation', 'user:view:roster', 'user:manage:self',
    'wiki:view', 'wiki:add_page', 'wiki:edit_page', 'wiki:delete_page',
    'gov:view', 'gov:participate', 'gov:electoral_officer', 'gov:manage',
    // Optional modules — mirrors the rn = 3 grants in the migrations below.
    'marketplace:view', 'marketplace:list', 'marketplace:contract',
    'qm:view', 'qm:request', 'qm:manage',
    'warehouse:view', 'warehouse:request', 'warehouse:manage',
    'finance:view', 'finance:deposit', 'finance:withdraw_request',
    'finance:approve', 'finance:manage',
    'blueprint:view', 'blueprint:register', 'blueprint:request',
    'blueprint:craft', 'blueprint:manage',
    'academy:view',
] as const;

/**
 * The four system-role rows exactly as seedNewOrganization inserts them, in SLOT ORDER.
 *
 * Exported because the row SHAPE is a contract, not a detail: getSystemRoles
 * (lib/db/common.ts) places the Client by this row's marker (is_system, named 'Client') and
 * the other three by name first, else positionally — `is_system = true ORDER BY id` (never onto
 * the Client: lib/clientRolePlacement.ts placeSystemRoleSlots) — so any path that creates a system role outside the seeder
 * (platform:recreate_client_role, lib/db/platform.ts) must write the identical row and
 * must only ever do so when it will land in the right slot. One builder, two callers,
 * no drift. Index 0 is the Client row.
 */
export function systemRoleSeedRows(organizationId: string): Array<Pick<Tables<'roles'>, 'name' | 'description' | 'organization_id' | 'is_system'>> {
    return [
        { name: 'Client', description: 'System role. Standard access for creating requests.', organization_id: organizationId, is_system: true },
        { name: 'Member', description: 'System role. Operational access for responding to requests.', organization_id: organizationId, is_system: true },
        { name: 'Dispatcher', description: 'System role. Management access for triaging and assigning requests.', organization_id: organizationId, is_system: true },
        { name: 'Admin', description: 'System role. Full system access.', organization_id: organizationId, is_system: true },
    ];
}

/** A step's failure: our label and the database's code, never its words. */
const logSeedError = (organizationId: string, label: string, error: { code?: string } | null) => {
    if (error) log.error(`${label} seed failed`, { organizationId, code: error.code ?? null });
};

/**
 * Runs inside org:create while the customer watches the wizard's spinner, so it is
 * shaped for latency. Each step reports its own `{ error }` and is logged rather than
 * thrown, so one failed table never aborts the rest; only "no roles at all", an
 * unreadable roles list and "no permissions table" throw, because nothing downstream
 * works without them. Safe to re-run — every write is an upsert with ignoreDuplicates or
 * an exists-check.
 *
 * A new org gets the four seeded rows; a re-seed (Repair, the portal's repair, a repeated
 * checkout) never writes a role that exists, never flags one, and never inserts a seeded
 * name while a role carrying another name may be that one renamed, so it can never move
 * the Client. `withheld` in the answer names the seeded rows it left out for that reason.
 * `grantsFailed`: the one write of every role's defaults was refused (logged and gone on,
 * as each step is), so a re-seed's caller can tell a role re-created holding nothing from
 * one that took its set.
 */
export async function seedNewOrganization(organizationId: string) {
    log.info('seeding new organization', { organizationId });

    // 1. Seed Service Types
    const serviceTypes = [
        { name: 'Security', icon: 'fa-solid fa-shield-halved', color: '#38bdf8', description: 'Armed escort and protection services.', is_active: true, organization_id: organizationId },
        { name: 'Rescue', icon: 'fa-solid fa-truck-medical', color: '#f87171', description: 'Medical extraction and personnel recovery.', is_active: true, organization_id: organizationId },
        { name: 'Logistics', icon: 'fa-solid fa-box-open', color: '#fb923c', description: 'Cargo transport and salvage operations.', is_active: true, organization_id: organizationId }
    ];
    // 2. Seed Security Clearances
    const clearances = [
        { level: 0, name: 'Unclassified', description: 'Public access level.', organization_id: organizationId },
        { level: 1, name: 'Official', description: 'Internal organization access.', organization_id: organizationId },
        { level: 2, name: 'Official Sensitive', description: 'Operational details and sensitive data.', organization_id: organizationId },
        { level: 3, name: 'Protected', description: 'Command-level strategic information.', organization_id: organizationId },
        { level: 4, name: 'Secret', description: 'High-level executive intelligence.', organization_id: organizationId },
        { level: 5, name: 'Top Secret', description: 'Eyes-only special access programs.', organization_id: organizationId }
    ];
    // 3. Roles & Permissions — the slot-ordered rows come from the shared builder (Client first) so
    //    platform:recreate_client_role writes the same shape; which of them are written is the roles step's.

    // 4. Default Rank & Unit, 6–8. Specializations / Certifications / Commendations
    const ranksData = [
        { name: 'Recruit', sort_order: 0, icon_url: '/media/rank-1.png', organization_id: organizationId },
        { name: 'Member', sort_order: 1, icon_url: '/media/rank-2.png', organization_id: organizationId },
        { name: 'Officer', sort_order: 2, icon_url: '/media/rank-3.png', organization_id: organizationId },
        { name: 'Command', sort_order: 3, icon_url: '/media/rank-4.png', organization_id: organizationId }
    ];
    const specializationsData = [
        { name: 'Combat', description: 'Combat and tactical operations expertise.', icon: 'fa-solid fa-crosshairs', organization_id: organizationId },
        { name: 'Medical', description: 'Medical and rescue operations expertise.', icon: 'fa-solid fa-user-doctor', organization_id: organizationId },
        { name: 'Engineering', description: 'Engineering and technical expertise.', icon: 'fa-solid fa-wrench', organization_id: organizationId },
        { name: 'Logistics', description: 'Cargo and logistics operations expertise.', icon: 'fa-solid fa-truck', organization_id: organizationId },
        { name: 'Piloting', description: 'Advanced flight and navigation expertise.', icon: 'fa-solid fa-jet-fighter', organization_id: organizationId }
    ];
    const certificationsData = [
        { name: 'Flight Certified', description: 'Certified for flight operations.', icon: 'fa-solid fa-plane', organization_id: organizationId },
        { name: 'Combat Qualified', description: 'Qualified for combat operations.', icon: 'fa-solid fa-shield', organization_id: organizationId },
        { name: 'Medical Technician', description: 'Certified medical responder.', icon: 'fa-solid fa-briefcase-medical', organization_id: organizationId }
    ];
    const commendationsData = [
        { name: 'Star of Valor', description: 'Awarded for exceptional bravery in the line of duty.', icon: 'fa-solid fa-star', organization_id: organizationId },
        { name: 'Distinguished Service', description: 'Awarded for outstanding service and dedication.', icon: 'fa-solid fa-medal', organization_id: organizationId },
        { name: 'Lifesaver Award', description: 'Awarded for saving lives in critical situations.', icon: 'fa-solid fa-heart-pulse', organization_id: organizationId }
    ];

    // ── Wave 1: everything that needs only the org id, at once. No `public.locations` rows are
    // seeded: an operation's location is a platform-catalogue path, and an org's places are its own
    // quartermaster_locations.
    const [
        serviceTypesRes, clearancesRes, rolesRead, permissionsRes, orgRes, existingUnitRes,
        ranksRes, specRes, certRes, commRes, existingChannelRes, hrSettingsRes, existingStageRes,
    ] = await Promise.all([
        supabase.from('service_types').upsert(serviceTypes, { onConflict: 'organization_id,name', ignoreDuplicates: true }),
        supabase.from('security_clearances').upsert(clearances, { onConflict: 'organization_id,level', ignoreDuplicates: true }),
        // The org's roles as they stand (none in a new org): the roles step below decides from them alone what to insert.
        supabase.from('roles').select('id, name, is_system').eq('organization_id', organizationId)
            .order('id', { ascending: true }).limit(ROLE_READ_CAP + 1),
        supabase.from('permissions').select('id, name'),
        supabase.from('organizations').select('name').eq('id', organizationId).single(),
        supabase.from('units').select('id').eq('name', 'Headquarters').eq('organization_id', organizationId).maybeSingle(),
        supabase.from('ranks').upsert(ranksData, { onConflict: 'organization_id,name', ignoreDuplicates: true }),
        supabase.from('specialization_tags').upsert(specializationsData, { onConflict: 'organization_id,name', ignoreDuplicates: true }),
        supabase.from('certifications').upsert(certificationsData, { onConflict: 'organization_id,name', ignoreDuplicates: true }),
        supabase.from('commendations').upsert(commendationsData, { onConflict: 'organization_id,name', ignoreDuplicates: true }),
        supabase.from('radio_channels').select('id').eq('organization_id', organizationId).eq('id', 'dispatch').maybeSingle(),
        // People Ops' settings row (the column defaults) and whether the org has a pipeline yet. 028 seeds both for the
        // orgs that existed when it was pasted; an org created afterwards gets them here.
        supabase.from('hr_settings').upsert({ organization_id: organizationId }, { onConflict: 'organization_id', ignoreDuplicates: true }),
        supabase.from('hr_pipeline_stages').select('id').eq('organization_id', organizationId).limit(1),
    ]);
    logSeedError(organizationId, 'service types', serviceTypesRes.error);
    logSeedError(organizationId, 'people ops settings', hrSettingsRes.error);
    logSeedError(organizationId, 'clearances', clearancesRes.error);
    logSeedError(organizationId, 'ranks', ranksRes.error);
    logSeedError(organizationId, 'specializations', specRes.error);
    logSeedError(organizationId, 'certifications', certRes.error);
    logSeedError(organizationId, 'commendations', commRes.error);

    // The roles step: an unreadable list writes no role at all (a blind insert by name could add a second Client beside a
    // renamed one). Otherwise insert what the plan allows (ON CONFLICT DO NOTHING: an existing row is never touched, and only
    // the rows inserted come back), and map each seeded name to the role that takes its defaults: the rows inserted, and
    // the existing placed slots that carry their own name. A failed insert is logged and the existing slots still get theirs.
    if (rolesRead.error) {
        log.error('roles read failed; no role seeded', { organizationId, code: rolesRead.error.code ?? null });
        throw new Error('Roles could not be read; no role was seeded.');
    }
    const existingRoles: Array<Pick<Tables<'roles'>, 'id' | 'name' | 'is_system'>> = rolesRead.data ?? [];
    const rolesPlan = planSeedRoles(existingRoles.slice(0, ROLE_READ_CAP), existingRoles.length <= ROLE_READ_CAP);
    const roleMap: Record<string, number> = {};
    // The roles write refused: a seeded role the plan needed is not there, and the answer says so (rolesFailed).
    let rolesFailed = false;
    for (const [slot, id] of Object.entries(rolesPlan.grant) as Array<[SeededSlot, number]>) roleMap[SEEDED_ROLE_NAME[slot]] = id;
    if (rolesPlan.insert.length > 0) {
        const wanted = new Set<string>(rolesPlan.insert.map((s) => SEEDED_ROLE_NAME[s]));
        const rows = systemRoleSeedRows(organizationId)
            .filter((r) => wanted.has(r.name))
            .map((r) => ({ ...r, is_system: rolesPlan.insertSystem }));
        const { data: inserted, error: insertError } = await supabase.from('roles')
            .upsert(rows, { onConflict: 'organization_id,name', ignoreDuplicates: true })
            .select('id, name');
        logSeedError(organizationId, 'roles', insertError);
        rolesFailed = !!insertError;
        for (const r of (insertError ? [] : inserted ?? []) as Array<Pick<Tables<'roles'>, 'id' | 'name'>>) {
            if (wanted.has(r.name)) roleMap[r.name] = r.id;
        }
    }
    if (rolesPlan.withheld.length > 0) {
        log.warn('seed left seeded roles out: another role may be one of them renamed', { organizationId, withheld: rolesPlan.withheld });
    }
    if (existingRoles.length === 0 && Object.keys(roleMap).length === 0) {
        throw new Error('Roles missing after seed attempt.');
    }

    const permissions = permissionsRes.data;
    if (!permissions) throw new Error('Failed to fetch global permissions');
    const permMap = permissions.reduce(
        (acc: Record<string, number>, curr: Pick<Tables<'permissions'>, 'id' | 'name'>) => ({ ...acc, [curr.name]: curr.id }),
        {} as Record<string, number>
    );

    const rolePerms: Tables<'role_permissions'>[] = [];

    // Define Permission Sets
    const clientPerms = [...CLIENT_DEFAULT_PERMS];
    const memberPerms = [...MEMBER_DEFAULT_PERMS];
    const dispatcherPerms = [...DISPATCHER_DEFAULT_PERMS];
    // Admin gets every catalogue row except a retired one (lib/retiredPermissions.ts): it gates nothing, and a role that
    // already holds one keeps it only for a rollback. 028's three (hr:case:break_glass, hr:case:override_recusal,
    // personnel:record_departure) go to the roles holding admin:config:roles / admin:user:update_role: of the seeded roles,
    // Admin alone, through this line; no default set below names them.
    const adminPerms = permissions.map(p => p.name).filter((n) => !isRetiredPermission(n));

    // A default name the catalogue does not hold (a module's migration missing) is granted to nobody, and said: its count and
    // names, never an id.
    const unresolved = new Set<string>();
    const assign = (roleName: string, permNames: string[]) => {
        const rId = roleMap[roleName];
        if (!rId) return;
        permNames.forEach(pName => {
            const pId = permMap[pName];
            if (pId) rolePerms.push({ role_id: rId, permission_id: pId });
            else unresolved.add(pName);
        });
    };

    assign('Client', clientPerms);
    assign('Member', memberPerms);
    assign('Dispatcher', dispatcherPerms);
    assign('Admin', adminPerms);
    if (unresolved.size > 0) {
        log.warn('seed: default permissions the catalogue does not hold were granted to nobody', { organizationId, count: unresolved.size, names: [...unresolved].sort() });
    }

    // 5. Settings — branding carries the org's name
    const orgName = orgRes.data?.name || 'Operations';
    const defaultLogo = '/media/cross-swords.png';

    const defaultSettings = [
        { organization_id: organizationId, key: 'brandingConfig', value: {
            name: orgName,
            iconUrl: defaultLogo,
            dutyTimeoutMinutes: 30,
            // No `eamSoundUrl` and no `eamTone`: the emergency tone is never hot-linked from a third
            // party, and there is none until the org chooses the built-in tone or its own file in Admin
            // Console › Public face › Identity (lib/eamTone.ts).
        } },
        { organization_id: organizationId, key: 'discordConfig', value: { enabled: false } },
        { organization_id: organizationId, key: 'systemConfig', value: { appUrl: '', welcomeMessage: 'Welcome to the dashboard.' } }
    ];
    // The Standard pipeline (Applied · Read · Chat · Decided), the one 028 gives an org with no applications, and only to an
    // org with no stage yet: a re-seed never touches a pipeline the org has set. An exists-check, not an upsert: the
    // position key is DEFERRABLE, which ON CONFLICT cannot arbitrate. A failed check seeds nothing (logged).
    logSeedError(organizationId, 'people ops pipeline check', existingStageRes.error);
    const seedPipeline = !existingStageRes.error && ((existingStageRes.data ?? []) as unknown[]).length === 0;
    const pipelineRows = PIPELINE_PRESETS.standard.map((s, i) => ({
        organization_id: organizationId, name: s.name, stage_type: s.stageType, position: i + 1,
    }));

    const [rolePermsRes, unitRes, settingsRes, channelRes, pipelineRes] = await Promise.all([
        rolePerms.length > 0
            ? supabase.from('role_permissions').upsert(rolePerms, { ignoreDuplicates: true })
            : Promise.resolve({ error: null }),
        existingUnitRes.data
            ? Promise.resolve({ error: null })
            : supabase.from('units').insert({
                name: 'Headquarters',
                description: 'The Headquarters provides organisational command and control.',
                motto: 'Semper Vigilans',
                organization_id: organizationId
            }),
        supabase.from('settings').upsert(defaultSettings, { onConflict: 'organization_id,key', ignoreDuplicates: true }),
        existingChannelRes.data
            ? Promise.resolve({ error: null })
            : supabase.from('radio_channels').insert({
                id: 'dispatch',
                name: 'Dispatch',
                color: '#38bdf8',
                type: 'voice',
                sort_order: 0,
                organization_id: organizationId
            }),
        seedPipeline
            ? supabase.from('hr_pipeline_stages').insert(pipelineRows)
            : Promise.resolve({ error: null }),
    ]);
    logSeedError(organizationId, 'role permissions', rolePermsRes.error);
    logSeedError(organizationId, 'people ops pipeline', pipelineRes.error);
    logSeedError(organizationId, 'headquarters unit', unitRes.error);
    logSeedError(organizationId, 'settings', settingsRes.error);
    logSeedError(organizationId, 'default radio channel', channelRes.error);

    // An org with no profile row gets the dismissed `moved` record and its Branding copy (unlisted), each insert-if-absent, so
    // its first Branding save and Our face's switches never wait on the move. An org with a row gets neither (the move records
    // it). Never throws: a failure is logged and the first save does it.
    await seedBrandingCopy(organizationId);

    // Bust any cached system-role lookup that may have been written by a parallel
    // request that ran while seeding was mid-flight. Without this, getSystemRoles
    // can serve a stale "no roles found" entry for the full 5-minute TTL even
    // after seeding finishes successfully.
    cache.invalidate(`system_roles:${organizationId}`);
    dropDocumentSettings(organizationId);

    log.info('organization seeding complete', { organizationId, roles: Object.keys(roleMap) });
    return { success: true, organizationId, roles: roleMap, withheld: rolesPlan.withheld.map((s) => SEEDED_ROLE_NAME[s]), rolesFailed, grantsFailed: !!rolePermsRes.error };
}

/**
 * The owner's Repair structure, when the re-seed or the org's name could not be written or read: words, never a success. Both
 * throws come after the seed has written, so the refusal is `attempted`: the portal files its FAILED row and
 * org:repair_structure its `portal.structure.repair_failed` line.
 */
export const STRUCTURE_REPAIR_REFUSED_WORDS = 'The structure could not be put back. Try Repair structure again.';
const structureRepairRefused = () => new PlatformRefusal(STRUCTURE_REPAIR_REFUSED_WORDS, { httpStatus: 503, clientCode: 'STRUCTURE_REPAIR_FAILED', attempted: true });

export async function resetOrgDefaults(organizationId: string) {
    // Re-run full seed for structural data (roles, permissions, etc.) - safe with ignoreDuplicates. A role or a role's defaults
    // refused is the repair failing, said in words before the branding is touched (recorded as a failed repair, never as none).
    // The same attempted refusal, so the portal files its FAILED row and the org its repair_failed line, as the console's
    // Repair does.
    let seeded: Awaited<ReturnType<typeof seedNewOrganization>>;
    try {
        seeded = await seedNewOrganization(organizationId);
    } catch (e) {
        log.error('structure repair: the re-seed stopped', { organizationId, code: (e as { code?: unknown } | null)?.code ?? null });
        throw structureRepairRefused();
    }
    if (seeded.rolesFailed || seeded.grantsFailed) {
        log.error('structure repair: the re-seed was refused', { organizationId, rolesFailed: seeded.rolesFailed, grantsFailed: seeded.grantsFailed });
        throw structureRepairRefused();
    }

    // Reset the sounds and the duty timeout to their defaults; keep the name and the logo, the terms of service (a repair never
    // deletes legal text) and the duty mode. Written by the revision compare-and-set (lib/db/brandIdentity.ts), so a rename
    // landing between the read and the write is never written over. The account name stands in only where no name is stored at
    // all.
    const { data: orgData, error: orgError } = await supabase.from('organizations').select('name').eq('id', organizationId).maybeSingle();
    if (orgError) {
        log.error('structure repair: the org could not be read', { organizationId, code: orgError.code ?? null });
        throw structureRepairRefused();
    }
    const orgName = orgData?.name || 'Operations';
    const defaultLogo = '/media/cross-swords.png';
    const KEPT_BRANDING_KEYS = ['name', 'iconUrl', 'dutyMode', 'termsOfService',
        // The links an org gave its sounds: there is no default to put in their place
        'bootSoundUrl', 'newRequestSoundUrl', 'assignmentSoundUrl', 'radioMicCueUrl', 'radioSquelchUrl'] as const;

    try {
        await writeSettingsBlobAtRev(organizationId, 'brandingConfig', (stored) => {
            const kept: Record<string, unknown> = {};
            for (const k of KEPT_BRANDING_KEYS) if (Object.hasOwn(stored, k)) kept[k] = stored[k];
            if (typeof kept.name !== 'string' || kept.name.trim() === '') kept.name = orgName;
            if (typeof kept.iconUrl !== 'string' || kept.iconUrl.trim() === '') kept.iconUrl = defaultLogo;
            return {
                dutyTimeoutMinutes: 30,
                // No `eamSoundUrl` and no `eamTone`: a reset to defaults clears the EAM tone, and there is none
                // until the org chooses one again (lib/eamTone.ts).
                ...kept,
            };
        });
    } catch (e) {
        // A blob that could not be read or written (or lost every compare-and-set) is the repair failing: said in words.
        log.error('branding defaults reset failed', { organizationId, code: (e as { code?: unknown } | null)?.code ?? null });
        dropDocumentSettings(organizationId);
        throw structureRepairRefused();
    }
    await afterBrandingWrite(organizationId, { partners: false });

    return { success: true };
}
