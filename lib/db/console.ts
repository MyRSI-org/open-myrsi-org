// The admin console's own reads and its one write; the permission-shaped home, a page's footnote, the Data &
// maintenance figures, and the owner's set-up list.
//
// THE HOME is shaped by what the viewer can open, nothing else: a figure, a needs-a-human row or an area card exists
// only for a page the viewer can open (lib/adminConsole/pages.ts — the same gates the dispatcher holds). An area the
// viewer cannot open is ABSENT, never present and empty. Every block is read on its own and is `unavailable` when its
// read failed (never a zero for a failure). Counts are head counts or exact reads; nothing is counted in the browser
// from a capped list.
//
// THE SET-UP LIST holds one stored answer, "looked at this, keep it": the settings stay the truth and every row's NOW
// is counted from them. Keeping a row needs the list's permission (admin:config:features, the action's gate) AND the
// row's own (who may change what it is about).

import { supabase, getSystemRoles, getOrgFeatures, isGovernmentEnabled, isModuleOn } from './common.js';
import { chunksOf, countExactly, readExactly, readExactlyAfter, IN_LIST_CHUNK } from './exactReads.js';
import { usersHoldingPermission, rolesHoldingPermission, HolderLookupUnavailable, HOLDER_CAP_MAX } from './permissionHolders.js';
import { officeHoldersOf, grantingPolicyMemo } from './officeGrants.js';
import { getRolesOverview } from './rolesEditor.js';
import { getOrgEnforcement } from './organizations.js';
import { getAllSettings } from './system.js';
import { getActiveTenantNotices } from './tenantNotices.js';
import { readLiveMembers, clientRoleIdOf } from './structureMeets.js';
import { readOpenHoldings } from './positionHoldings.js';
import { OPEN_APPLICATION_STATUSES } from './consoleAnalytics.js';
import { countWikiPagesForReader } from './wiki.js';
import { stripTags } from '../textSanitize.js';
import type { WikiViewerCtx } from './wikiGate.js';
import { SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { RELEASE_KEY } from '../version.js';
import { MODULES, NEW_FEATURE_KEYS, childModules, moduleOn as featureModuleOn } from '../modules.js';
import { MODULE_ALERT_ROUTES, resolveDestination } from '../alertRoutes.js';
import { dutyModeOf, dutyTimeoutMinutesOf } from '../duty.js';
import {
    CONSOLE_PAGES, canOpenPage, consoleAreasFor, consolePagesFor, footnotePermission, consolePage,
    type ConsoleAreaId, type ConsolePageId, type ModuleOn,
} from '../adminConsole/pages.js';
import {
    isSetupDecisionKey, setupDecision, setupDecisionsFor,
    type SetupDecisionKey, type SetupFactsByKey,
} from '../adminConsole/setupDecisions.js';
import type {
    AdminDataSubset, ConsoleAreaFacts, ConsoleBlock, ConsoleHome, ConsoleModules, ConsolePageMeta, NeedsHumanItem, NeedsHumanKind,
    SetupRowState, SetupSummary,
} from '../../types.js';

const log = baseLog.child({ module: 'db.console' });

/** The viewer as the query handler resolves it. */
export interface ConsoleViewer { id: number; roleId?: number | null; permissions?: string[] | null }

const DAY_MS = 24 * 60 * 60 * 1000;

const ok = <T>(data: T): ConsoleBlock<T> => ({ state: 'ok', data });
const UNAVAILABLE = { state: 'unavailable' } as const;

/**
 * A read started ahead of the part that awaits it, its failure left to that part: the promise itself is returned (awaiting it
 * still throws), and a rejection nobody came back for (its part gave up on an earlier read) is not an unhandled one.
 */
function quiet<T>(p: Promise<T>): Promise<T> {
    p.catch(() => undefined);
    return p;
}

/** Run a block's read; a failure is `unavailable` (and logged), never a made-up value. */
async function block<T>(what: string, organizationId: string, read: () => Promise<T>): Promise<ConsoleBlock<T>> {
    try {
        return ok(await read());
    } catch (err) {
        log.warn('console: a block could not be read', { organizationId, what, err });
        return UNAVAILABLE;
    }
}

/** The module answers the page registry needs, read once (Government from its own switch). */
export async function consoleModuleOn(organizationId: string): Promise<ModuleOn> {
    if (!organizationId) throw new Error('consoleModuleOn: organizationId is required');
    const keys = [...new Set(CONSOLE_PAGES.map((p) => p.module).filter((k): k is string => typeof k === 'string'))];
    const on = new Map<string, boolean>();
    await Promise.all(keys.map(async (k) => {
        on.set(k, k === 'government' ? await isGovernmentEnabled(organizationId) : await isModuleOn(organizationId, k));
    }));
    return (k: string) => on.get(k) === true;
}

/** May this viewer open this console page in this org? (The query handler's gate for every console subset.) */
export async function viewerCanOpenPage(organizationId: string, viewer: { permissions?: readonly string[] | null }, page: ConsolePageId): Promise<boolean> {
    return canOpenPage(viewer?.permissions, page, await consoleModuleOn(organizationId));
}

// ── Shared counts ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Live members on the system Client role, a departed member left out (departed sits on the Client role but is not a
 * client). A Client role that cannot be placed THROWS: its block is `unavailable`, never "0 clients" for a roles read
 * that failed.
 */
async function countClients(organizationId: string): Promise<number> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    return countExactly('the clients', () => supabase.from('users').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('role_id', clientRoleId).is('deleted_at', null).is('departed_at', null));
}

/** A count of holders, or a throw when the walk saturated (a guard must not read a capped count as exact). */
async function holderCount(organizationId: string, permission: 'admin:broadcast:eam' | 'user:toggle_duty' | 'radio:manage' | 'admin:data:purge'): Promise<number> {
    let res;
    switch (permission) {
        case 'admin:broadcast:eam': res = await usersHoldingPermission(organizationId, 'admin:broadcast:eam', { countOnly: true }); break;
        case 'user:toggle_duty': res = await usersHoldingPermission(organizationId, 'user:toggle_duty', { countOnly: true }); break;
        case 'radio:manage': res = await usersHoldingPermission(organizationId, 'radio:manage', { countOnly: true }); break;
        case 'admin:data:purge': res = await usersHoldingPermission(organizationId, 'admin:data:purge', { countOnly: true }); break;
    }
    if (res.saturated) throw new Error(`holderCount: the ${permission} walk saturated`);
    return res.count;
}

/** The settings the console reads, raw (secrets stay encrypted: only their presence is ever looked at). */
type RawSettings = Awaited<ReturnType<typeof getAllSettings>> & {
    discordConfig: { botToken?: unknown; guildId?: unknown };
    radioConfig: { url?: unknown; apiKey?: unknown; apiSecret?: unknown };
    aiConfig: { apiKey?: unknown };
};
const present = (v: unknown): boolean => (typeof v === 'string' ? v.trim().length > 0 : v !== null && v !== undefined && v !== false);
const hasText = (html: unknown): boolean => typeof html === 'string' && stripTags(html).replace(/&nbsp;/g, ' ').trim().length > 0;

const readSettings = async (organizationId: string): Promise<RawSettings> => (await getAllSettings(organizationId, { decryptSecrets: false })) as RawSettings;

const discordSetUp = (s: RawSettings): boolean => present(s.discordConfig?.botToken) && present(s.discordConfig?.guildId);
const radioSetUp = (s: RawSettings): boolean => present(s.radioConfig?.url) && present(s.radioConfig?.apiKey) && present(s.radioConfig?.apiSecret);
const aiOwnKey = (s: RawSettings): boolean => present(s.geminiKey) || present(s.aiConfig?.apiKey);

/** When the org was last exported from the server settings. */
async function readLastExport(organizationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('organizations').select('last_exported_at').eq('id', organizationId).maybeSingle();
    if (error) throw new Error('console: the last export could not be read');
    return (data as { last_exported_at?: string | null } | null)?.last_exported_at ?? null;
}

// ── The set-up list ───────────────────────────────────────────────────────────────────────────────────

/** The reads the set-up list shares with the home it sits on, each started at most once (`getSetupSummary`'s `shared`). */
export interface SetupSharedReads { settings: () => Promise<RawSettings>; clients: () => Promise<number> }

/** Each v16.0 row's facts, from the org's own settings and holders. Every one may fail on its own. */
async function setupFacts(organizationId: string, key: SetupDecisionKey, shared: SetupSharedReads): Promise<Record<string, unknown>> {
    const { settings } = shared;
    switch (key) {
        case 'roles.emergency_senders': {
            // The holders, the roles that hold it and the system roles do not wait on each other (one round trip); the row is
            // could-not-tell when any of them could not be read, as before.
            const [senders, roles, sysRoles] = await Promise.all([
                holderCount(organizationId, 'admin:broadcast:eam'),
                rolesHoldingPermission(organizationId, 'admin:broadcast:eam'),
                getSystemRoles(organizationId),
            ]);
            if (roles.saturated) throw new Error('setupFacts: the emergency senders walk saturated');
            const adminRoleId = sysRoles?.admin?.id ?? null;
            const outside = roles.roleIds.filter((id) => id !== adminRoleId);
            const outsideAdmin = outside.length === 0 ? 0 : await countExactly('the senders outside the Admin set', () => supabase.from('users')
                .select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('role_id', outside).is('deleted_at', null));
            const facts: SetupFactsByKey['roles.emergency_senders'] = { senders, outsideAdmin };
            return { ...facts };
        }
        case 'discord.alert_routes': {
            const s = await settings();
            // The setup wizard's routes (the module group): the notice channels are the console's, never a set-up item.
            const keyed = MODULE_ALERT_ROUTES.filter((r) => r.configKey !== null);
            const routed = keyed.filter((r) => resolveDestination(r, s.discordConfig ?? {}).channelId !== null).length;
            const facts: SetupFactsByKey['discord.alert_routes'] = { connected: discordSetUp(s), routed, routes: keyed.length };
            return { ...facts };
        }
        case 'duty.shifts': {
            const [s, dutyPeople] = await Promise.all([settings(), holderCount(organizationId, 'user:toggle_duty')]);
            const facts: SetupFactsByKey['duty.shifts'] = {
                mode: dutyModeOf(s.brandingConfig),
                quietAfterMinutes: dutyTimeoutMinutesOf(s.brandingConfig),
                dutyPeople,
            };
            return { ...facts };
        }
        case 'modules.arrived_on': {
            const [features, live, clients] = await Promise.all([
                getOrgFeatures(organizationId).then((f) => f ?? {}),
                countExactly('the members', () => supabase.from('users').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).is('deleted_at', null)),
                shared.clients(),
            ]);
            const on = NEW_FEATURE_KEYS.filter((k) => featureModuleOn(features as Record<string, { enabled?: boolean }>, k)).length;
            const facts: SetupFactsByKey['modules.arrived_on'] = { on, of: NEW_FEATURE_KEYS.length, members: Math.max(0, live - clients) };
            return { ...facts };
        }
        case 'comms.net_managers': {
            const facts: SetupFactsByKey['comms.net_managers'] = { managers: await holderCount(organizationId, 'radio:manage') };
            return { ...facts };
        }
        case 'console.purge_holders': {
            const facts: SetupFactsByKey['console.purge_holders'] = { holders: await holderCount(organizationId, 'admin:data:purge') };
            return { ...facts };
        }
        case 'people.position_advertising': {
            const facts: SetupFactsByKey['people.position_advertising'] = await positionAdvertising(organizationId);
            return { ...facts };
        }
    }
}

/** The org's positions, and those advertised nowhere (`advertise = 'none'`): exact head counts. */
async function positionAdvertising(organizationId: string): Promise<SetupFactsByKey['people.position_advertising']> {
    const [positions, unadvertised] = await Promise.all([
        countExactly('the positions', () => supabase.from('personnel_positions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)),
        countExactly('the positions not advertised', () => supabase.from('personnel_positions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('advertise', 'none')),
    ]);
    return { unadvertised, positions };
}

export const ADVERTISING_DECISION_KEY = 'people.position_advertising' as const satisfies SetupDecisionKey;

/**
 * Openings' one-time prompt: for a member who may set advertising (the set-up row's own permission, hr:manage:positions),
 * while the org has a position advertised nowhere and nobody has kept the row for this release line. Its dismissal is the
 * set-up list's stored answer (org_setup_answers), so it is durable, the org's, and gone once kept here or on the console's
 * set-up list. Null: no prompt (not theirs, nothing unadvertised, kept, or a read that failed: the prompt asks, it never
 * claims, so a failed read shows nothing rather than a guess).
 */
export async function readAdvertisingPrompt(organizationId: string, actor: { permissions?: readonly string[] | null }): Promise<{ unadvertised: number } | null> {
    if (!organizationId) throw new Error('readAdvertisingPrompt: organizationId is required');
    const d = setupDecision(ADVERTISING_DECISION_KEY);
    if (!permissionSatisfied(actor?.permissions, d.permission)) return null;
    // The row belongs to its release line (setupDecisionsFor): on a later line it is not on the list, so nothing asks and
    // nothing offers a Keep that answerSetupDecision would refuse.
    if (d.release !== RELEASE_KEY) return null;
    try {
        const { data, error } = await supabase.from('org_setup_answers').select('decision_key')
            .eq('organization_id', organizationId).eq('release', RELEASE_KEY).eq('decision_key', ADVERTISING_DECISION_KEY).maybeSingle();
        if (error) throw error;
        if (data) return null;
        const f = await positionAdvertising(organizationId);
        return f.unadvertised > 0 ? { unadvertised: f.unadvertised } : null;
    } catch (e) {
        log.warn('readAdvertisingPrompt: not read; no prompt', { organizationId, code: (e as { code?: string } | null)?.code ?? null });
        return null;
    }
}

/** admin:keep_advertising — Openings' "Keep as it is": the set-up row kept, on the row's own permission (answerSetupDecision checks it). */
export function keepPositionAdvertising(organizationId: string, actor: { id: number; permissions?: readonly string[] | null }) {
    return answerSetupDecision(organizationId, actor, ADVERTISING_DECISION_KEY);
}

/** The org's kept answers for this release line: key → when. */
async function readAnswers(organizationId: string): Promise<Map<string, string>> {
    // By a keyset on the row's key (unique in the org's release): the count rides the first page, one statement.
    const rows = await readExactlyAfter<{ decision_key: string; answered_at: string }>('the set-up answers', 500, (r) => r.decision_key,
        (after, take) => {
            const q = supabase.from('org_setup_answers').select('decision_key, answered_at', after === null ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId).eq('release', RELEASE_KEY)
                .order('decision_key', { ascending: true }).limit(take);
            return after === null ? q : q.gt('decision_key', after.decision_key);
        },
        () => supabase.from('org_setup_answers').select('decision_key', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('release', RELEASE_KEY));
    return new Map(rows.map((r) => [r.decision_key, r.answered_at]));
}

/** The set-up list for this release: every row's facts (each on its own) and whether the org kept it. */
export async function getSetupSummary(organizationId: string, shared?: SetupSharedReads): Promise<SetupSummary> {
    if (!organizationId) throw new Error('getSetupSummary: organizationId is required');
    // The kept answers and every row's facts are read side by side; a list whose answers could not be read still throws
    // (the facts are each a block of their own, which never throws), as when the answers were read first.
    const answersRead = readAnswers(organizationId);
    answersRead.catch(() => undefined);
    let settingsRead: Promise<RawSettings> | null = null;
    let clientsRead: Promise<number> | null = null;
    const reads: SetupSharedReads = shared ?? {
        settings: () => (settingsRead ??= readSettings(organizationId)),
        clients: () => (clientsRead ??= countClients(organizationId)),
    };
    const decisions = setupDecisionsFor(RELEASE_KEY);
    const facts = await Promise.all(decisions.map((d) => block(`set-up facts ${d.key}`, organizationId, () => setupFacts(organizationId, d.key, reads))));
    const answers = await answersRead;
    const rows: SetupRowState[] = decisions.map((d, i) => ({
        key: d.key,
        answered: answers.has(d.key),
        answeredAt: answers.get(d.key) ?? null,
        facts: facts[i],
    }));
    return { release: RELEASE_KEY, rows, answered: rows.filter((r) => r.answered).length, total: rows.length };
}

/**
 * admin:answer_setup — "looked at this, keep it" for one row of THIS release's list. The action sits on
 * admin:config:features; the row's own permission is checked here (SecurityDenial), so a holder of the list cannot
 * keep a decision about something they may not change. The first answer stands (a second is a no-op).
 */
export async function answerSetupDecision(organizationId: string, actor: { id: number; permissions?: readonly string[] | null }, rawKey: unknown): Promise<{ key: SetupDecisionKey; answered: true; answeredAt: string | null }> {
    if (!organizationId) throw new Error('answerSetupDecision: organizationId is required');
    if (!isSetupDecisionKey(rawKey)) throw new Error('That is not on the set-up list.');
    const d = setupDecision(rawKey);
    if (d.release !== RELEASE_KEY) throw new Error('That decision belongs to another release.');
    if (!permissionSatisfied(actor?.permissions, d.permission)) {
        throw new SecurityDenial('Keeping this needs the permission it is about.', {
            auditEvent: 'authz.setup_answer.denied',
            fields: { organizationId, userId: actor?.id ?? null },
        });
    }
    const { error } = await supabase.from('org_setup_answers').upsert(
        { organization_id: organizationId, release: RELEASE_KEY, decision_key: d.key, answered_by: actor.id },
        { onConflict: 'organization_id,release,decision_key', ignoreDuplicates: true },
    );
    if (error) {
        log.error('answerSetupDecision: the answer was not kept', { organizationId, code: error.code });
        throw new Error('That could not be kept. Try again.');
    }
    const { data } = await supabase.from('org_setup_answers').select('answered_at')
        .eq('organization_id', organizationId).eq('release', RELEASE_KEY).eq('decision_key', d.key).maybeSingle();
    return { key: d.key, answered: true, answeredAt: (data as { answered_at?: string } | null)?.answered_at ?? null };
}

// ── A page's footnote ──────────────────────────────────────────────────────────────────

/**
 * `console_page_meta?page=` — the permission a page's footnote names for this viewer, its words, and how many OTHER
 * people hold it ('many' past the holder cap). Null when the viewer cannot open the page, or it has no footnote (Home,
 * an index page).
 */
export async function getConsolePageMeta(organizationId: string, viewer: ConsoleViewer, page: ConsolePageId): Promise<ConsolePageMeta | null> {
    if (!organizationId) throw new Error('getConsolePageMeta: organizationId is required');
    if (!canOpenPage(viewer?.permissions, page, await consoleModuleOn(organizationId))) return null;
    const permission = footnotePermission(viewer?.permissions, page);
    if (permission === null || consolePage(page).anyOf.length === 0) return null;
    const { data, error } = await supabase.from('permissions').select('description').eq('name', permission).maybeSingle();
    if (error) log.warn('console: a permission label could not be read', { organizationId, code: error.code });
    const label = (data as { description?: string | null } | null)?.description ?? null;
    const others = await block<number | 'many'>('page footnote holders', organizationId, async () => {
        // The permission is one of the page registry's own (tests/adminConsolePages.test.ts holds each to the catalogue).
        const held = await usersHoldingPermission(organizationId, permission, { countOnly: true });
        return held.saturated ? 'many' : Math.max(0, held.count - 1);
    });
    return { page, permission, label, others };
}

// ── The home ────────────────────────────────────────────────────────────────────

/** The roles overview, read once per home (it loads the grant matrix). */
type Overview = Awaited<ReturnType<typeof getRolesOverview>>;

/** A permission's module, by its namespace: a permission nobody holds in a module that is off is not a fault. */
const PERMISSION_MODULE: Readonly<Record<string, string>> = Object.freeze({
    operations: 'operations', hr: 'hr', wiki: 'wiki', alliance: 'alliances', fleet: 'fleet', intel: 'intel', warrant: 'intel',
    academy: 'academy', finance: 'finances', marketplace: 'marketplace', gov: 'government', warehouse: 'warehouse',
    qm: 'quartermaster', blueprint: 'blueprints',
});

/**
 * `console_home` — the pages the viewer can open, the needs-a-human rows and the area cards for those pages only, the
 * capacity subline for its readers, and the set-up list for the people who keep it. The caller has already checked
 * that the viewer may enter the console at all.
 */
export async function getConsoleHome(organizationId: string, viewer: ConsoleViewer, nowMs: number = Date.now()): Promise<ConsoleHome> {
    if (!organizationId) throw new Error('getConsoleHome: organizationId is required');
    const perms = viewer?.permissions;
    const moduleOn = await consoleModuleOn(organizationId);
    const pages = consolePagesFor(perms, moduleOn);
    const open = (p: ConsolePageId) => pages.includes(p);
    const holds = (p: string) => permissionSatisfied(perms, p);

    // Reads several blocks share, each started at most once. Every part below starts at once and its reads go out side by
    // side (one round trip where they do not depend on each other); each part still catches its own failure as it did when
    // they ran one after another, and the answer is assembled in the same order, so only the timing differs. A shared read is
    // `quiet`: the part that awaits it handles its failure, and one started for a part that gave up first is not unhandled.
    let settingsP: Promise<RawSettings> | null = null;
    const settings = () => (settingsP ??= quiet(readSettings(organizationId)));
    let overviewP: Promise<Overview> | null = null;
    const overview = () => (overviewP ??= quiet(getRolesOverview(organizationId)));
    let membersP: ReturnType<typeof readLiveMembers> | null = null;
    const members = () => (membersP ??= quiet(readLiveMembers(organizationId)));
    let appealsP: Promise<{ count: number; oldestAt: string | null }> | null = null;
    const appeals = () => (appealsP ??= quiet(readOpenAppeals(organizationId, viewer?.id)));
    // The Clients counted once for the capacity figures, the terms row and the set-up list.
    let clientsP: Promise<number> | null = null;
    const clients = () => (clientsP ??= quiet(countClients(organizationId)));
    let setupP: Promise<ConsoleBlock<SetupSummary>> | null = null;
    const setup = () => (setupP ??= block('set-up list', organizationId, () => getSetupSummary(organizationId, { settings, clients })));
    // The capacity figures, the over-capacity row and the People card read the same enforcement row: one read between them
    // (getOrgEnforcement caches only once it has answered, so three asked together would each read it).
    let enforcementP: ReturnType<typeof getOrgEnforcement> | null = null;
    const enforcement = () => (enforcementP ??= quiet(getOrgEnforcement(organizationId)));

    const capacityReader = open('platform.capacity') || open('people.members');
    const countsP = capacityReader ? block('capacity', organizationId, async () => {
        const [e, c] = await Promise.all([enforcement(), clients()]);
        return { members: e.memberCount, limit: e.memberLimit, clients: c };
    }) : undefined;

    // ── needs a human ──
    // Each check settles on its own (an item, nothing, or could-not-tell); `unavailable` keeps the checks' own order.
    type Checked = { kind: NeedsHumanKind; item: NeedsHumanItem | null; failed: boolean };
    const want = async (kind: NeedsHumanKind, read: () => Promise<NeedsHumanItem | null>): Promise<Checked> => {
        try {
            return { kind, item: await read(), failed: false };
        } catch (err) {
            log.warn('console: a needs-a-human check failed', { organizationId, kind, err });
            return { kind, item: null, failed: true };
        }
    };
    const checks: Array<Promise<Checked>> = [];
    if (capacityReader) {
        checks.push(want('over_capacity', async () => {
            const e = await enforcement();
            return e.memberLimit !== null && e.memberCount > e.memberLimit
                ? { kind: 'over_capacity', members: e.memberCount, limit: e.memberLimit, writesStopAt: e.graceUntil }
                : null;
        }));
    }
    if (open('people.bans')) {
        checks.push(want('ban_appeals', async () => {
            const a = await appeals();
            return a.count > 0 ? { kind: 'ban_appeals', count: a.count, oldestAt: a.oldestAt } : null;
        }));
    }
    if (open('people.sets')) {
        checks.push(want('zero_holder_permissions', async () => {
            const o = await overview();
            const features = (await getOrgFeatures(organizationId)) ?? {};
            const govOn = moduleOn('government');
            const live = o.unheld.filter((name) => {
                const mod = PERMISSION_MODULE[name.split(':')[0]];
                if (!mod) return true;
                return mod === 'government' ? govOn : featureModuleOn(features as Record<string, { enabled?: boolean }>, mod);
            });
            return live.length > 0 ? { kind: 'zero_holder_permissions', count: live.length } : null;
        }));
    }
    if (open('public.legal')) {
        checks.push(want('terms_unpublished', async () => {
            const s = await settings();
            if (hasText(s.brandingConfig?.termsOfService)) return null;
            return { kind: 'terms_unpublished', clients: await clients() };
        }));
    }
    // The last export is no needs-a-human row ("not an action we need to keep reminding org owners about"); the export
    // stays in the portal and its date on Data & maintenance. Modules also opens for gov:admin, who is drawn
    // Government's switch alone; the set-up list, its row and the count of modules on stay the module switches'
    // holders' (admin:config:features).
    const keepsSetup = open('modules') && holds('admin:config:features');
    if (keepsSetup) {
        checks.push(want('setup', async () => {
            const s = await setup();
            if (s.state !== 'ok') throw new Error('the set-up list could not be read');
            return s.data.answered < s.data.total ? { kind: 'setup', answered: s.data.answered, total: s.data.total } : null;
        }));
    }

    // ── the area cards ──
    const areaIds = consoleAreasFor(perms, moduleOn);
    const areaBlocks = areaIds.map((area) => areaBlock(area));

    async function areaBlock(area: ConsoleAreaId): Promise<ConsoleBlock<ConsoleAreaFacts[ConsoleAreaId]>> {
        switch (area) {
            case 'people': return block('people card', organizationId, async () => {
                const out: ConsoleAreaFacts['people'] = {};
                const appealsRead = open('people.bans') ? appeals() : null;
                const membersRead = open('people.members') ? members() : null;
                const enforcementRead = open('people.members') ? enforcement() : null;
                if (appealsRead) out.appealsWaiting = (await appealsRead).count;
                if (membersRead && enforcementRead) {
                    const rows = await membersRead;
                    out.membersNoUnit = rows.filter((m) => m.unit_id === null).length;
                    const e = await enforcementRead;
                    out.members = e.memberCount;
                    out.limit = e.memberLimit;
                }
                return out;
            });
            case 'structure': return block('structure card', organizationId, async () => {
                const out: ConsoleAreaFacts['structure'] = {};
                const unitsOpen = open('structure.units');
                const positionsOpen = open('structure.positions');
                // Every read the card needs starts together; the card still fails as a whole on the first it cannot read.
                const membersRead = unitsOpen || positionsOpen ? members() : null;
                const unitsRead = unitsOpen ? quiet(readExactlyAfter<{ id: number }>("the org's units", 1_000, (r) => r.id,
                    (after, take) => {
                        const q = supabase.from('units').select('id', after === null ? { count: 'exact' } : undefined)
                            .eq('organization_id', organizationId).order('id', { ascending: true }).limit(take);
                        return after === null ? q : q.gt('id', after.id);
                    },
                    () => supabase.from('units').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId))) : null;
                const holdingsRead = positionsOpen ? quiet(readOpenHoldings(organizationId)) : null;
                const positionsRead = positionsOpen ? quiet(readExactlyAfter<{ id: number }>("the org's positions", 1_000, (r) => r.id,
                    (after, take) => {
                        const q = supabase.from('personnel_positions').select('id', after === null ? { count: 'exact' } : undefined)
                            .eq('organization_id', organizationId).order('id', { ascending: true }).limit(take);
                        return after === null ? q : q.gt('id', after.id);
                    },
                    () => supabase.from('personnel_positions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId))) : null;
                const overviewRead = open('people.sets') ? overview() : null;
                if (membersRead) {
                    const rows = await membersRead;
                    if (unitsRead) {
                        const posted = new Set(rows.map((m) => m.unit_id).filter((id): id is number => typeof id === 'number'));
                        const units = await unitsRead;
                        out.emptyUnits = units.filter((u) => !posted.has(u.id)).length;
                    }
                    if (holdingsRead && positionsRead) {
                        // A position is held while a live member (Clients aside) has an OPEN holding of it.
                        const holdings = await holdingsRead;
                        const held = new Set<number>();
                        for (const m of rows) for (const id of holdings.get(m.id) ?? []) held.add(id);
                        const positions = await positionsRead;
                        out.vacantPositions = positions.filter((p) => !held.has(p.id)).length;
                    }
                }
                if (overviewRead) {
                    const o = await overviewRead;
                    out.setsWithOneHolder = o.roles.filter((r) => r.lock !== 'client' && r.holderCount === 1).length;
                }
                return out;
            });
            case 'modules': return block('modules card', organizationId, async () => {
                if (!keepsSetup) return {};
                const features = (await getOrgFeatures(organizationId)) ?? {};
                const govOn = moduleOn('government');
                const on = MODULES.filter((m) => (m.source === 'government' ? govOn : featureModuleOn(features as Record<string, { enabled?: boolean }>, m.key))).length;
                return { on, of: MODULES.length };
            });
            case 'connections': return block('connections card', organizationId, async () => {
                const settingsRead = settings();
                // Feeds and keys also opens on admin:config:api (the keys half); the feeds' figure is intel:manage's. A retired
                // feed (blank key, lib/db/intelSources.ts deleteFeed) is not counted, as the Feeds list leaves it out.
                const feedsRead = open('connections.intel') && holds('intel:manage')
                    ? quiet(countExactly('the intel feeds', () => supabase.from('trusted_intel_feeds')
                        .select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).neq('api_key', '')))
                    : null;
                // An open incident is drawn on the card, so the quiet line never stands over one. The slot's own read, for the
                // members' audience; a read that fails says so (null) and leaves the card's other lines standing.
                const incidentsRead: Promise<number | null> | null = open('connections.status')
                    ? getActiveTenantNotices(organizationId, 'members')
                        .then((live) => live.filter((n) => n.kind === 'incident' || n.kind === 'degraded').length)
                        .catch(() => null)
                    : null;
                const s = await settingsRead;
                const out: ConsoleAreaFacts['connections'] = {};
                // The Discord page also opens for the client invite's holders (admin:config:branding); the figure is the
                // bot's, so it goes only to whoever may change the Discord connection.
                if (open('connections.discord') && holds('admin:config:discord')) out.discord = discordSetUp(s) ? 'set_up' : 'not_set_up';
                if (open('connections.radio')) out.radio = radioSetUp(s) ? 'set_up' : 'not_set_up';
                if (open('connections.ai')) out.ai = aiOwnKey(s) ? 'own_key' : 'not_set_up';
                if (feedsRead) out.intelFeeds = await feedsRead;
                if (incidentsRead) out.openIncidents = await incidentsRead;
                return out;
            });
            // Like every other card, a figure only for the page it belongs to: a viewer who holds only the colour is not shown
            // the Public page's or the terms' state, and Member capacity alone is not the export date. The colour is a band on
            // Identity, drawn for admin:config:theme alone, so its figure follows that permission.
            case 'public': return block('public face card', organizationId, async () => {
                const s = await settings();
                const out: ConsoleAreaFacts['public'] = {};
                if (open('public.page')) out.pageLive = s.publicPageConfig?.enabled === true;
                if (open('public.name') && holds('admin:config:theme')) out.customTheme = s.themeConfig?.enabled === true;
                if (open('public.legal')) out.termsPublished = hasText(s.brandingConfig?.termsOfService);
                return out;
            });
            // The Platform card carries no figure: the export date was its only one, and it is no nag.
            case 'platform': return block('platform card', organizationId, async () => ({} as ConsoleAreaFacts['platform']));
        }
    }

    // Every part settles on its own (block and want never throw), so these waits only collect what is already running.
    const counts = await countsP;
    const items: NeedsHumanItem[] = [];
    const unavailable: NeedsHumanKind[] = [];
    for (const c of await Promise.all(checks)) {
        if (c.failed) unavailable.push(c.kind);
        else if (c.item) items.push(c.item);
    }
    const ORDER: readonly NeedsHumanKind[] = ['over_capacity', 'ban_appeals', 'zero_holder_permissions', 'terms_unpublished', 'setup'];
    items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    const areas: ConsoleHome['areas'] = {};
    const settled = await Promise.all(areaBlocks);
    areaIds.forEach((area, i) => { areas[area] = settled[i] as never; });

    const home: ConsoleHome = { pages, needsHuman: { items, unavailable }, areas };
    if (counts) home.counts = counts;
    // A release line with no decisions of its own (16.1) has no set-up list: nothing is sent, so Home draws none.
    const list = keepsSetup ? await setup() : null;
    if (list && (list.state !== 'ok' || list.data.total > 0)) home.setup = list;
    return home;
}

/** An appeal's case, embedded only when it is closed (the anti-join's half; `closed_case=is.null` keeps the rest). */
const CLOSED_APPEAL_CASE_EMBED = 'closed_case:hr_applications!organization_ban_appeals_case_fkey(outcome)';

/**
 * Ban appeals waiting on a decision: how many, and since when the oldest has waited. The member who placed a ban is recused
 * from its appeal (lib/db/banAppealCases.ts), so an appeal on a ban the viewer placed is neither counted nor dated here: the
 * ban joined in the same statement (inner), kept only when someone else (or nobody on record) placed it. An appeal whose case
 * is closed (its ban expired or was lifted outside the appeal, lib/db/sweeps/peopleOps.ts) keeps status 'pending' but nobody
 * can decide it, so it is neither counted nor dated: an anti-join on the case key keeps an appeal with no case yet (People
 * Ops off) or an open one.
 *
 * Only an appeal the viewer may decide is counted. The ban desk (admin:user:ban) reads an appeal's case in full at any
 * tier but Sealed (lib/caseAccess.ts); a Sealed case it decides only as its owner (claimed) or from a writable row on its
 * access list, so a Sealed case is counted for those viewers alone. Each read is exact (a failed read throws: the card
 * says it could not tell, never 0).
 */
export async function readOpenAppeals(organizationId: string, viewerId: number | undefined): Promise<{ count: number; oldestAt: string | null }> {
    if (typeof viewerId !== 'number' || !Number.isSafeInteger(viewerId) || viewerId <= 0) throw new Error('console: the viewer is required');
    const notPlacedByViewer = `banned_by.is.null,banned_by.neq.${viewerId}`;
    const rows = await readExactly<{ created_at: string; case_id: string | null }>('the ban appeals', 1_000,
        () => supabase.from('organization_ban_appeals')
            .select(`id, ban:organization_bans!inner(banned_by), ${CLOSED_APPEAL_CASE_EMBED}`, { count: 'exact', head: true }).eq('organization_id', organizationId).eq('status', 'pending')
            .or(notPlacedByViewer, { referencedTable: 'ban' })
            .not('closed_case.outcome', 'is', null).is('closed_case', null),
        (from, to) => supabase.from('organization_ban_appeals')
            .select(`created_at, case_id, ban:organization_bans!inner(banned_by), ${CLOSED_APPEAL_CASE_EMBED}`)
            .eq('organization_id', organizationId).eq('status', 'pending')
            .or(notPlacedByViewer, { referencedTable: 'ban' })
            .not('closed_case.outcome', 'is', null).is('closed_case', null)
            .order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to));
    const withheld = await sealedAppealCasesWithheldFrom(organizationId, viewerId, rows.map((r) => r.case_id).filter((id): id is string => typeof id === 'string'));
    const decidable = rows.filter((r) => r.case_id === null || !withheld.has(r.case_id));
    return { count: decidable.length, oldestAt: decidable[0]?.created_at ?? null };
}

/** Of these appeal cases, the Sealed ones the viewer may not decide: not theirs by claim, and no writable access-list row. */
async function sealedAppealCasesWithheldFrom(organizationId: string, viewerId: number, caseIds: readonly string[]): Promise<Set<string>> {
    const sealed: string[] = [];
    for (const ids of chunksOf(caseIds)) {
        const { data, error } = await supabase.from('hr_applications').select('id, assigned_recruiter_id')
            .eq('organization_id', organizationId).in('id', ids).eq('sensitivity', 'sealed')
            .order('id', { ascending: true }).limit(IN_LIST_CHUNK);
        if (error) throw new Error('console: the appeal cases could not be read');
        for (const c of (data ?? []) as Array<{ id: string; assigned_recruiter_id: number | null }>) if (c.assigned_recruiter_id !== viewerId) sealed.push(c.id);
    }
    const withheld = new Set(sealed);
    for (const ids of chunksOf(sealed)) {
        const { data, error } = await supabase.from('hr_case_access').select('case_id')
            .eq('organization_id', organizationId).eq('user_id', viewerId).in('case_id', ids).eq('can_write', true).is('removed_at', null)
            .order('case_id', { ascending: true }).limit(IN_LIST_CHUNK);
        if (error) throw new Error('console: the appeal cases could not be read');
        for (const r of (data ?? []) as Array<{ case_id: string }>) withheld.delete(r.case_id);
    }
    return withheld;
}

// ── Modules (1m) ──────────────────────────────────────────────────────────────────────────────────────

/** A head count over a module's table, named at run time (the typed client wants a literal table name). */
interface ModuleCountQuery extends PromiseLike<{ count: number | null; error: { code?: string } | null }> {
    eq: (col: string, val: unknown) => ModuleCountQuery;
    in: (col: string, vals: readonly unknown[]) => ModuleCountQuery;
    gte: (col: string, val: string) => ModuleCountQuery;
    is: (col: string, val: null) => ModuleCountQuery;
}
const moduleCount = (table: string, organizationId: string): ModuleCountQuery =>
    (supabase as unknown as { from: (t: string) => { select: (s: string, o: { count: 'exact'; head: true }) => ModuleCountQuery } })
        .from(table).select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);

interface ModuleFigure { one: string; many: string; count: (organizationId: string, nowMs: number) => ModuleCountQuery }

/**
 * Per module (lib/modules.ts MODULES): the permission that shows it — whose holders are the people a switch reaches,
 * 1m's "the consequence, in people" — and what it is doing RIGHT NOW, counted from its own records (1m "Right now:"),
 * read only while it is on. No figure for Intelligence, Alliances (a pact is a row of two orgs), Government (a seat's
 * life is a read-time rule) or the connectors; External links has no permission (everyone sees them).
 */
// `countsClients`: the module's view permission is one the Client set holds by default (lib/clientRolePermissions.ts: they
// trade and request crafting), so its holders count the Clients too while its Client sub-switch lets them in (`client_visible`
// not false, the dispatcher's own rule); every other module counts members only.
export const MODULE_FIGURES: Readonly<Record<string, { viewPermission: string | null; countsClients?: true; now?: readonly ModuleFigure[] }>> = Object.freeze({
    operations: {
        viewPermission: 'operations:view',
        now: [
            { one: 'operation live now', many: 'operations live now', count: (o) => moduleCount('operations', o).eq('status', 'Active') },
            { one: 'operation published, not yet live', many: 'operations published, not yet live', count: (o) => moduleCount('operations', o).eq('status', 'Scheduled') },
        ],
    },
    hr: {
        viewPermission: 'hr:view',
        now: [
            { one: 'open application', many: 'open applications', count: (o) => moduleCount('hr_applications', o).in('status', [...OPEN_APPLICATION_STATUSES]) },
            { one: 'open listing', many: 'open listings', count: (o) => moduleCount('hr_job_postings', o).eq('status', 'Open') },
        ],
    },
    // Its figure is the pages the VIEWER may read (countWikiPagesForReader, in getConsoleModules): never a total that counts a
    // page above them.
    wiki: { viewPermission: 'wiki:view' },
    alliances: { viewPermission: 'alliance:view' },
    fleet: { viewPermission: 'fleet:view', now: [{ one: 'ship on record', many: 'ships on record', count: (o) => moduleCount('user_ships', o) }] },
    academy: {
        viewPermission: 'academy:view',
        now: [{ one: 'published course', many: 'published courses', count: (o) => moduleCount('academy_courses', o).eq('status', 'published') }],
    },
    finances: {
        viewPermission: 'finance:view',
        now: [{
            one: 'ledger entry in the last 30 days', many: 'ledger entries in the last 30 days',
            count: (o, nowMs) => moduleCount('treasury_ledger_entries', o).gte('created_at', new Date(nowMs - 30 * DAY_MS).toISOString()),
        }],
    },
    marketplace: {
        viewPermission: 'marketplace:view',
        countsClients: true,
        now: [{ one: 'active listing', many: 'active listings', count: (o) => moduleCount('marketplace_listings', o).eq('status', 'active') }],
    },
    government: { viewPermission: 'gov:view' },
    intel: { viewPermission: 'intel:view' },
    // Logistics is the parent switch over the three stores; its figure is the shared place list.
    logistics: {
        viewPermission: 'org:places:view',
        now: [{ one: 'place', many: 'places', count: (o) => moduleCount('quartermaster_locations', o).is('archived_at', null) }],
    },
    warehouse: {
        viewPermission: 'warehouse:view',
        now: [
            { one: 'stock line', many: 'stock lines', count: (o) => moduleCount('warehouse_stock', o) },
            { one: 'open request', many: 'open requests', count: (o) => moduleCount('warehouse_requests', o).in('status', ['pending', 'approved']) },
        ],
    },
    quartermaster: {
        viewPermission: 'qm:view',
        now: [
            { one: 'kit line', many: 'kit lines', count: (o) => moduleCount('quartermaster_inventory', o).eq('is_archived', false) },
            { one: 'item on issue', many: 'items on issue', count: (o) => moduleCount('quartermaster_issuances', o).eq('status', 'active') },
        ],
    },
    blueprints: {
        viewPermission: 'blueprint:view',
        countsClients: true,
        now: [
            { one: 'registered blueprint', many: 'registered blueprints', count: (o) => moduleCount('blueprints', o) },
            { one: 'open crafting request', many: 'open crafting requests', count: (o) => moduleCount('blueprint_requests', o).in('status', ['open', 'claimed', 'ready', 'delivered']) },
        ],
    },
    starcomms: { viewPermission: null },
    externalTools: { viewPermission: null, now: [{ one: 'tool', many: 'tools', count: (o) => moduleCount('external_tools', o) }] },
});

/**
 * The people a parent's switch reaches: its own permission's holders AND the holders of each feature under it whose own
 * switch is on, since the flip takes those features (or brings them back) too. One person counted once: the union of the
 * roles that hold any of them, then one head count of the live members on those roles, as usersHoldingPermission counts a
 * single permission, its office half included. A walk that saturated is 'many'; an office half that could not be read throws
 * (the figure is Unavailable, never 'many'). A member of the family whose module counts the Clients (`countsClients`, while
 * its Client sub-switch lets them in) is walked with the Client role kept, as its own row counts it: the parent's flip takes
 * that feature from the Clients too.
 */
async function familyHolders(organizationId: string, family: readonly FamilyPermission[]): Promise<number | 'many'> {
    const permissions = family.map((f) => f.permission);
    const walks = await Promise.all(family.map((f) => rolesHoldingPermission(organizationId, f.permission, f.clientsIn ? { excludeClients: false } : {})));
    if (walks.some((w) => w.saturated)) return 'many';
    const roleIds = [...new Set(walks.flatMap((w) => w.roleIds))];
    const grantingPolicy = grantingPolicyMemo();
    const offices = await Promise.all(permissions.map((p) => officeHoldersOf(organizationId, p, 'ladder', HOLDER_CAP_MAX, grantingPolicy)));
    if (offices.some((o) => o.state === 'unread')) throw new HolderLookupUnavailable('office_grants');
    if (offices.some((o) => o.state === 'ok' && o.saturated)) return 'many';
    const roleSet = new Set(roleIds);
    const officeOnly = new Set(offices.flatMap((o) => (o.state === 'ok' ? o.members.filter((m) => !roleSet.has(m.roleId)).map((m) => m.id) : [])));
    if (roleIds.length === 0) return officeOnly.size;
    const onRoles = await countExactly('the holders of a module family', () => supabase.from('users')
        .select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('role_id', roleIds).is('deleted_at', null));
    return onRoles + officeOnly.size;
}

/** A module's view permission, and whether its holders count the Clients (`countsClients`, its Client sub-switch not off). */
interface FamilyPermission { permission: string; clientsIn: boolean }

/** Does this module's figure count the Clients who hold its view permission: `countsClients`, while `client_visible` is not false (the dispatcher's own rule). */
function countsClientsNow(key: string, features: Record<string, { enabled?: boolean }>): boolean {
    return MODULE_FIGURES[key]?.countsClients === true && (features[key] as { client_visible?: boolean } | undefined)?.client_visible !== false;
}

/** The view permissions a parent's flip reaches: its own, and each feature's whose own switch is on. */
function familyPermissions(key: string, own: string, features: Record<string, { enabled?: boolean }>): FamilyPermission[] {
    const asIfOn = { ...features, [key]: { enabled: true } };
    const kids = childModules(key)
        .filter((c) => featureModuleOn(asIfOn, c.key))
        .flatMap((c) => {
            const permission = MODULE_FIGURES[c.key]?.viewPermission;
            return typeof permission === 'string' ? [{ permission, clientsIn: countsClientsNow(c.key, features) }] : [];
        });
    return [{ permission: own, clientsIn: countsClientsNow(key, features) }, ...kids];
}

/** The duty control's permission: Duty shifts' switch reaches its holders (the set-up list's duty row counts the same). */
const DUTY_CONTROL_PERMISSION = 'user:toggle_duty';

/**
 * While it is on; its figures right now; and who Duty shifts' switch reaches, counted the same way. Each block is read on
 * its own and is `unavailable` when its read failed. The caller has checked the viewer may open the Modules page. `only`
 * reads that one module's row and nothing else (the duty block unread): gov:admin without admin:config:features. A holders
 * figure that turns on the switches (a parent's features, a Client sub-switch) is `unavailable` when the switches could not
 * be read (never counted as if every switch were unset).
 */
export async function getConsoleModules(organizationId: string, nowMs: number = Date.now(), viewer: WikiViewerCtx | null = null, opts: { only?: string } = {}): Promise<ConsoleModules> {
    if (!organizationId) throw new Error('getConsoleModules: organizationId is required');
    const only = opts.only;
    const read = await getOrgFeatures(organizationId);
    const switchesUnread = read === null;
    const features = (read ?? {}) as Record<string, { enabled?: boolean }>;
    const govOn = await isGovernmentEnabled(organizationId);
    const dutyHolders = only !== undefined ? Promise.resolve(UNAVAILABLE) : block<number | 'many'>(`holders of ${DUTY_CONTROL_PERMISSION}`, organizationId, async () => {
        const held = await usersHoldingPermission(organizationId, DUTY_CONTROL_PERMISSION, { countOnly: true });
        return held.saturated ? 'many' : held.count;
    });
    const modules = await Promise.all(MODULES.filter((m) => only === undefined || m.key === only).map(async (m) => {
        const spec = MODULE_FIGURES[m.key] ?? { viewPermission: null };
        const on = m.source === 'government' ? govOn : featureModuleOn(features, m.key);
        const row: ConsoleModules['modules'][number] = {
            key: m.key,
            on,
            viewPermission: spec.viewPermission,
            holders: spec.viewPermission === null ? null : await block<number | 'many'>(`holders of ${spec.viewPermission}`, organizationId, async () => {
                if (switchesUnread && (childModules(m.key).length > 0 || spec.countsClients === true)) throw new Error('console: the module switches could not be read');
                // A parent (Logistics) reaches its features' people too: counted as one set.
                if (childModules(m.key).length > 0) return familyHolders(organizationId, familyPermissions(m.key, spec.viewPermission as string, features));
                const clientsIn = countsClientsNow(m.key, features);
                const held = await usersHoldingPermission(organizationId, spec.viewPermission as string, clientsIn ? { countOnly: true, excludeClients: false } : { countOnly: true });
                return held.saturated ? 'many' : held.count;
            }),
        };
        if (on && spec.now) {
            const figures = spec.now;
            row.now = await block(`${m.key} right now`, organizationId, async () => Promise.all(figures.map(async (f) => {
                const count = await countExactly(f.many, () => f.count(organizationId, nowMs));
                return { count, words: count === 1 ? f.one : f.many };
            })));
        }
        if (on && m.key === 'wiki') {
            row.now = await block('wiki right now', organizationId, async () => {
                const count = await countWikiPagesForReader(organizationId, viewer);
                return [{ count, words: count === 1 ? 'page' : 'pages' }];
            });
        }
        return row;
    }));
    return { modules, duty: { permission: DUTY_CONTROL_PERMISSION, holders: await dutyHolders } };
}

// ── Data & maintenance (1n) ───────────────────────────────────────────────────────────────────────────

/**
 * `admin_data` — the last export date, the wiki's page count for the people who use its tools while the Wiki is on,
 * counted over the pages THEY may read (the gate in SQL: no count of a page they may not read), and the stores reset's
 * live count and phrase for admin:data:purge holders. The caller has checked the viewer may open Data & maintenance.
 */
export async function getAdminData(organizationId: string, viewer: WikiViewerCtx): Promise<AdminDataSubset> {
    if (!organizationId) throw new Error('getAdminData: organizationId is required');
    const perms = viewer?.permissions;
    const out: AdminDataSubset = { lastExportedAt: await block('last export', organizationId, () => readLastExport(organizationId)) };
    if (permissionSatisfied(perms, 'wiki:edit_page') && await isModuleOn(organizationId, 'wiki')) {
        out.wiki = await block('wiki pages', organizationId, async () => ({ pages: await countWikiPagesForReader(organizationId, viewer) }));
    }
    return out;
}
