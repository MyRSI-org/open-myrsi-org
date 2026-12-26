// What an org's radio channels ARE as nets, counted.
//
// The legacy stores keep what they already say and are READ THROUGH. A standing LiveKit net is its
// `radio_channels` row, a unit net is its unit, an operation's nets are its comms plan, and a
// request net gets a row the first time a token is minted for it after the deploy. So there is
// nothing for an uplift to carry and no `apply()`: this step only counts, in both modes, and
// nothing here can write.
//
//            The places.ts pattern), then reads the org's channels, units,
//            not-yet-concluded operations and roles EXACTLY (./reads.ts; a cap refuses,
//            the server's row limit is paged past, rows changing mid-read fail it).
//
// THE NOTICE: one, to `radio:manage`, and only when at least one of the org's channels became a net
// that works. Its body counts channels and unit channels ONLY: never an operation, never a request. An
// operation is gated by clearance and markers, and a count across every op in the org, handed to
// everyone who manages comms, is a withheld-count oracle. `commsNetsNotice` takes only the channel,
// unusable-channel and unit-channel counts, so it cannot say more. A channel no net can carry (its id
// fails `isSafeSlug` — the Nets list flags it and offers only Delete) is not counted among the nets
// "with the same names and order", and while any is there the notice does not say "Nothing needs
// changing". Past tense; no names.
//
// THE OPERATOR'S REPORT (counts and ids, never a slug or a name — a slug is words an admin typed):
//   - channels read as standing nets; units with the radio on (the editor's unit nets);
//   - units linked to a channel, and links to a channel that no longer exists (the unit ids go
//     in `unmatched`).
//   - channel ids a net cannot carry (011's slug CHECK: `isSafeSlug`), and ids starting `net-`
//     (reserved for new slugs, kept as they are);
//   - channels whose colour renders as none.
//   - not-concluded operations with a comms plan, their lines by provider, lines with no provider
//     (v1), provider words the app does not know, and ops listing `op_radio` more than once (read
//     as the op's ONE LiveKit room, `netsFromCommsPlan`);
//   - Roles that hold `admin:access` without `radio:manage`. Every seeded role holding
//     `admin:access` also holds `radio:manage`, so this counts roles an org built or edited.
//     Role ids only.
//   - roles that hold `admin:user:update` AND `request:dispatch` without `radio:manage`: Dispatch
//     (the `request:dispatch` view) moved a member onto a net through admin:update_user
//     (`admin:user:update`), and the move is now comms:move on `radio:manage`. Only a role holding
//     both could move anyone from Dispatch, so only those are counted: their members could before and
//     cannot now. Role ids only.
//   - roles that hold `comms:manage` (`radio:manage` its alias, through the ladder) without
//     `request:dispatch`: v15's Radio Control showed them every net and who was on it, and Star Comms; v16
//     moved that board into Dispatch, and they now run it on OPERATE › Comms. Listed so the operator can
//     tell those orgs where it went. It changes no gate. Role ids only.
//
// It reads no member row at all (so no presence and no last-seen column — ../context.ts refuses
// both, and `users.voice_channel_name` with them), and owes nobody anything (`owedSources: []`).

import { COMMS_PLAN_PROVIDERS, isCommsPlanProvider, isReservedSlug, isSafeSlug } from '../../../commsNets.js';
import { grantsSatisfying, rolesHolding } from '../../../permissionHolders.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { chunksOf, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UNMATCHED_IDS_CAP, UpliftStepError } from '../types.js';

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`: comms has no switch; the audience gates it). */
export const COMMS_MODULE = 'comms';
/** One net object over the four channel models, the legacy models read through. */
export const COMMS_CENSUS_RULE = 'D-359';
/** The migration whose tables this step probes for. */
export const COMMS_MIGRATION = 'v16-upgrade.sql';

export const COMMS_NOTICE_KEY = 'nets';
/** After the duty (10 / 20) and roles (5) notices. */
export const COMMS_NOTICE_PRIORITY = 40;
/** Who manages nets: every `comms:*` writer and the Comms destination are on it (lib/navManifest.ts). */
export const COMMS_AUDIENCE = 'radio:manage';
/** A view key (the spine's link rule): OPERATE › Comms, where the Nets section lives. */
export const COMMS_LINK = 'radio-control';
export const COMMS_LINK_LABEL = 'Have a look →';

/** Above these the step fails (../reads.ts); below them the rows are paged past the server's limit. */
export const CHANNEL_READ_CAP = 5000;
export const UNIT_READ_CAP = 5000;
export const OPEN_OPERATION_READ_CAP = 5000;
const ORG_ROLE_CAP = 500;
const PERMISSION_ROW_CAP = 50;
const ROLE_GRANT_CAP = 5000;

/**
 * The operation statuses that are not Concluded (types.ts OperationStatus), as an ALLOWLIST: a
 * status added later is left out of the count rather than guessed into it.
 */
export const OPEN_OPERATION_STATUSES = ['Planning', 'Scheduled', 'Active'] as const;

const ADMIN_ACCESS = 'admin:access';
const RADIO_MANAGE = 'radio:manage';
/** The comms board's manager (radio:manage its alias): api/services.ts COMMS_MANAGER_BOARD_ACTIONS' door. */
const COMMS_MANAGE = 'comms:manage';
const USER_UPDATE = 'admin:user:update';
/** The Dispatch view's gate (lib/navManifest.ts): where the old move lived. */
const REQUEST_DISPATCH = 'request:dispatch';

/** A `radio_channels.color` the renderers cannot draw: none, blank, or a Tailwind class (the column's default is `text-slate-400`). */
const CLASS_COLOUR_RE = /^(?:text|bg|border)-/i;

/** How many role ids one report line names; the count is always whole. */
const ROLE_IDS_IN_LINE = 10;

type ChannelRow = { id: string; color: string | null };
type UnitRow = { id: number; has_radio_channel: boolean | null; linked_channel_id: string | null };
type OperationRow = { id: string; comms_plan: unknown };
type GrantRow = { role_id: number; permission_id: number };

export interface CommsCensus {
    /** Standing channels (`radio_channels` rows): each is a standing LiveKit net. */
    channels: number;
    /** Channel ids 011's slug CHECK refuses (`isSafeSlug`): a net can never be stored for them. */
    unsafeSlugs: number;
    /** Safe channel ids that start a prefix no new slug takes (`net-`). */
    reservedSlugs: number;
    /** Channels whose colour renders as none. */
    classColours: number;
    /** Units with the radio on: each is a unit net (its room is `radio-unit-<id>`). */
    unitNets: number;
    /** Units whose `linked_channel_id` names a channel of this org. */
    linkedUnits: number;
    /** Units whose `linked_channel_id` names no channel of this org, by id ascending. */
    danglingUnitIds: number[];
    /** Not-concluded operations whose comms plan has at least one line. */
    plannedOps: number;
    /** Their plan lines (object entries). */
    planLines: number;
    /** Lines per known provider word, in COMMS_PLAN_PROVIDERS order, words with none left out. */
    linesByProvider: Array<[string, number]>;
    /** Lines with no provider (written before providers — v1), read as `other`. */
    v1Lines: number;
    /** Lines whose provider is a word the app does not know, read as `other`. */
    unknownProviderLines: number;
    /** Operations listing `op_radio` more than once (all read as the op's one LiveKit net). */
    doubleRadioOps: number;
    /** Plan entries that are not objects (skipped: no line). */
    skippedEntries: number;
    /** Not-concluded operations whose comms plan is not a list (skipped whole). */
    malformedPlans: number;
    /** Roles that hold `admin:access` but not `radio:manage`, by id ascending. */
    bypassRoleIds: number[];
    /**
     * Roles that hold `admin:user:update` AND `request:dispatch` but not `radio:manage` (only a role
     * holding both could move a member onto a net from Dispatch before), by id ascending.
     */
    moveRoleIds: number[];
    /**
     * Roles that hold `comms:manage` (`radio:manage` its alias) without `request:dispatch`: the comms board
     * left Radio Control for Dispatch, and they run it on OPERATE › Comms. By id ascending.
     */
    commsWithoutDispatchRoleIds: number[];
}

/**
 * A missing COLUMN (a partial 011), the places step's shape. The missing-TABLE codes are not quoted
 * here: their one list is lib/db/missingRelation.ts, which a step may not import.
 */
const DB_CODE_MISSING_COLUMN = new Set(['42703', 'PGRST204']);

/**
 * A probe read that failed. A missing column is said as a missing 011; any other failure names 011 as the
 * likely cause without claiming it (a missing table is the usual one, but a plain outage reads the same
 * here). The step counts nothing either way.
 */
function explainMissingComms(what: string, cause: unknown): UpliftStepError {
    const code = typeof cause === 'object' && cause !== null ? (cause as { code?: unknown }).code : undefined;
    if (typeof code === 'string' && DB_CODE_MISSING_COLUMN.has(code)) {
        return new UpliftStepError(`the comms net tables are missing a column — run ${COMMS_MIGRATION} first; nothing was counted`, { cause });
    }
    return new UpliftStepError(`could not read ${what}; if the upgrade has not run yet, run ${COMMS_MIGRATION} first; nothing was counted`, { cause });
}

/**
 * Did 011 run? One row of each of its tables, in this org, asked with a GET (a failed HEAD comes
 * back with no body, so its missing table cannot be told from any other failure). Org-scoped:
 * throws without an org.
 */
export async function probeCommsTables(db: UpliftDb, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('probeCommsTables: organizationId is required');
    const nets = await db.from('comms_nets').select('id').eq('organization_id', organizationId)
        .order('id', { ascending: true }).limit(1);
    if (nets.error) throw explainMissingComms("the org's comms nets", nets.error);
    const access = await db.from('comms_net_access').select('id').eq('organization_id', organizationId)
        .order('id', { ascending: true }).limit(1);
    if (access.error) throw explainMissingComms("the org's comms net rules", access.error);
}

/**
 * The roles that lose something to `radio:manage`, through the ladder (lib/permissionHolders.ts):
 * `admin:access` without it, and `admin:user:update` with `request:dispatch` without it (the move
 * from Dispatch — a role missing either one never had that move to lose); and `comms:manage` without
 * `request:dispatch`.
 */
async function rolesWithoutRadio(db: UpliftDb, organizationId: string): Promise<{ bypass: number[]; move: number[]; commsWithoutDispatch: number[] }> {
    const none = { bypass: [], move: [], commsWithoutDispatch: [] };
    const names = [...new Set([
        ...grantsSatisfying(ADMIN_ACCESS), ...grantsSatisfying(USER_UPDATE), ...grantsSatisfying(REQUEST_DISPATCH), ...grantsSatisfying(RADIO_MANAGE),
        ...grantsSatisfying(COMMS_MANAGE),
    ])].sort();
    const perms = await readExactly<{ id: number; name: string }>('the radio and admin permissions', PERMISSION_ROW_CAP,
        () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', names),
        (from, to) => db.from('permissions').select('id, name').in('name', names)
            .order('id', { ascending: true }).range(from, to));
    const askedFor = new Set([...grantsSatisfying(ADMIN_ACCESS), ...grantsSatisfying(USER_UPDATE), ...grantsSatisfying(COMMS_MANAGE)]);
    if (!perms.some((p) => askedFor.has(p.name))) return none;

    const roles = await readExactly<{ id: number }>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    if (roles.length === 0) return none;

    const nameOf = new Map(perms.map((p) => [p.id, p.name]));
    const permissionIds = perms.map((p) => p.id);
    const grantsOf = new Map<number, string[]>(roles.map((r) => [r.id, []]));
    for (const ids of chunksOf(roles.map((r) => r.id))) {
        const grants = await readExactly<GrantRow>("the roles' radio and admin grants", ROLE_GRANT_CAP,
            () => db.from('role_permissions').select('role_id', { count: 'exact', head: true })
                .in('role_id', ids).in('permission_id', permissionIds),
            (from, to) => db.from('role_permissions').select('role_id, permission_id')
                .in('role_id', ids).in('permission_id', permissionIds)
                .order('role_id', { ascending: true }).order('permission_id', { ascending: true }).range(from, to));
        for (const g of grants) {
            const name = nameOf.get(g.permission_id);
            const held = grantsOf.get(g.role_id);
            if (name !== undefined && held !== undefined) held.push(name);
        }
    }
    const radio = new Set(rolesHolding(grantsOf, RADIO_MANAGE));
    const dispatch = new Set(rolesHolding(grantsOf, REQUEST_DISPATCH));
    return {
        bypass: rolesHolding(grantsOf, ADMIN_ACCESS).filter((id) => !radio.has(id)),
        move: rolesHolding(grantsOf, USER_UPDATE).filter((id) => dispatch.has(id) && !radio.has(id)),
        commsWithoutDispatch: rolesHolding(grantsOf, COMMS_MANAGE).filter((id) => !dispatch.has(id)),
    };
}

/**
 * The census of this org (the module comment). Org-scoped: throws without an org. Reads only —
 * the probe first, then every list exactly; any failure throws UpliftStepError.
 */
export async function deriveCommsCensus(db: UpliftDb, organizationId: string): Promise<CommsCensus> {
    if (!organizationId) throw new Error('deriveCommsCensus: organizationId is required');
    await probeCommsTables(db, organizationId);

    const channels = await readExactly<ChannelRow>("the org's radio channels", CHANNEL_READ_CAP,
        () => db.from('radio_channels').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('radio_channels').select('id, color').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    const units = await readExactly<UnitRow>("the org's units", UNIT_READ_CAP,
        () => db.from('units').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('units').select('id, has_radio_channel, linked_channel_id').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    const statuses = [...OPEN_OPERATION_STATUSES];
    const operations = await readExactly<OperationRow>("the org's operations not yet concluded", OPEN_OPERATION_READ_CAP,
        () => db.from('operations').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('status', statuses),
        (from, to) => db.from('operations').select('id, comms_plan')
            .eq('organization_id', organizationId).in('status', statuses)
            .order('id', { ascending: true }).range(from, to));

    // Channels. A link resolves exactly as the dock resolves it (RadioWidget: `ch.id === linkedChannelId`).
    const channelIds = new Set(channels.map((c) => c.id));
    const unsafeSlugs = channels.filter((c) => !isSafeSlug(c.id)).length;
    const reservedSlugs = channels.filter((c) => isSafeSlug(c.id) && isReservedSlug(c.id)).length;
    const classColours = channels.filter((c) => typeof c.color !== 'string' || c.color.trim() === '' || CLASS_COLOUR_RE.test(c.color.trim())).length;

    // Units. The radio is on unless it is explicitly off (the mapper's `?? true`); an empty link is none.
    let unitNets = 0;
    let linkedUnits = 0;
    const danglingUnitIds: number[] = [];
    for (const u of [...units].sort((a, b) => a.id - b.id)) {
        if (u.has_radio_channel !== false) unitNets++;
        const link = u.linked_channel_id;
        if (typeof link !== 'string' || link === '') continue;
        if (channelIds.has(link)) linkedUnits++;
        else danglingUnitIds.push(u.id);
    }

    // Operations: each plan read the way netsFromCommsPlan reads it (lib/commsNets.ts).
    const byProvider = new Map<string, number>();
    let plannedOps = 0;
    let planLines = 0;
    let v1Lines = 0;
    let unknownProviderLines = 0;
    let doubleRadioOps = 0;
    let skippedEntries = 0;
    let malformedPlans = 0;
    for (const op of operations) {
        const plan = op.comms_plan;
        if (plan === null || plan === undefined) continue;
        if (!Array.isArray(plan)) {
            malformedPlans++;
            continue;
        }
        let lines = 0;
        let radio = 0;
        for (const entry of plan as unknown[]) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                skippedEntries++;
                continue;
            }
            lines++;
            const provider = (entry as { provider?: unknown }).provider;
            if (provider === undefined || provider === null || provider === '') {
                v1Lines++;
            } else if (isCommsPlanProvider(provider)) {
                byProvider.set(provider, (byProvider.get(provider) ?? 0) + 1);
                if (provider === 'op_radio') radio++;
            } else {
                unknownProviderLines++;
            }
        }
        if (lines > 0) plannedOps++;
        planLines += lines;
        if (radio > 1) doubleRadioOps++;
    }
    const linesByProvider = COMMS_PLAN_PROVIDERS
        .filter((p) => (byProvider.get(p) ?? 0) > 0)
        .map((p): [string, number] => [p, byProvider.get(p) ?? 0]);

    const lose = await rolesWithoutRadio(db, organizationId);
    return {
        channels: channels.length,
        unsafeSlugs,
        reservedSlugs,
        classColours,
        unitNets,
        linkedUnits,
        danglingUnitIds,
        plannedOps,
        planLines,
        linesByProvider,
        v1Lines,
        unknownProviderLines,
        doubleRadioOps,
        skippedEntries,
        malformedPlans,
        bypassRoleIds: lose.bypass,
        moveRoleIds: lose.move,
        commsWithoutDispatchRoleIds: lose.commsWithoutDispatch,
    };
}

// ── The notice (radio:manage; channels and unit channels ONLY) ────────────────────────────────────

export const commsNetsTitle = (channels: number): string =>
    (channels === 1 ? 'Your radio channel became a net' : 'Your radio channels became nets');

/** The channels that became working nets: all of them, or `usable` of the `channels` there were. */
const channelsBecame = (usable: number, channels: number): string => {
    if (usable === channels) {
        return usable === 1 ? 'your channel became a net with the same name' : `your ${usable} channels became nets with the same names and order`;
    }
    return usable === 1
        ? `1 of your ${channels} channels became a net with the same name`
        : `${usable} of your ${channels} channels became nets with the same names and order`;
};
/** The rest: listed in Comms › Nets flagged "Can't be used", where Delete is the only thing offered. */
const unusableFlagged = (n: number): string =>
    (n === 1
        ? "The other one can't be used as a net; it's flagged in Comms › Nets."
        : `The other ${n} can't be used as nets; they're flagged in Comms › Nets.`);
// What the Nets list shows, and nothing the dock or the console does not (they still say SQD-…).
const unitChannelsBecame = (n: number): string =>
    (n === 1
        ? "your unit channel became a net, listed under its unit's name in Comms › Nets"
        : `your ${n} unit channels became nets, listed under their units' names in Comms › Nets`);

/** Said only when every channel became a working net. */
const COMMS_NETS_NOTHING_TO_DO = 'Nothing needs changing.';
export const COMMS_NETS_CARRY = "Each net can now carry its purpose, its in-game frequency and callsign, and a note of who's expected to listen and speak.";
export const COMMS_NETS_BODY_TAIL = `${COMMS_NETS_NOTHING_TO_DO} ${COMMS_NETS_CARRY}`;

/**
 * The body, from the org's channels, the channels among them no net can carry (`unusable`) and its unit
 * channels. The caller keeps `0 <= unusable < channels` (commsNetsNotice does).
 */
export const commsNetsBody = (channels: number, unitNets: number, unusable: number): string => {
    const opening = `When v16 arrived, ${channelsBecame(channels - unusable, channels)}${unitNets > 0 ? `, and ${unitChannelsBecame(unitNets)}` : ''}.`;
    return unusable > 0
        ? `${opening} ${unusableFlagged(unusable)} ${COMMS_NETS_CARRY}`
        : `${opening} ${COMMS_NETS_BODY_TAIL}`;
};

/**
 * The notice, when one is due: at least one of the org's channels became a net that works (an org
 * whose every channel is unusable gets none — nothing it had became a working net, and its Nets list
 * flags the rest). It is handed ONLY the channel, unusable-channel and unit-channel counts, so no
 * operation or request count can reach it.
 */
export function commsNetsNotice(counts: { channels: number; unusable: number; unitNets: number }): ReleaseNoticeDraft | null {
    const channels = Math.max(0, counts.channels);
    const unusable = Math.min(Math.max(0, counts.unusable), channels);
    if (channels - unusable <= 0) return null;
    return {
        module: COMMS_MODULE,
        key: COMMS_NOTICE_KEY,
        priority: COMMS_NOTICE_PRIORITY,
        audiencePermission: COMMS_AUDIENCE,
        title: commsNetsTitle(channels),
        body: commsNetsBody(channels, Math.max(0, counts.unitNets), unusable),
        link: COMMS_LINK,
        linkLabel: COMMS_LINK_LABEL,
    };
}

// ── The operator's report ─────────────────────────────────────────────────────────────────────────

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The census as the report's lines: counts, provider words and role ids, never a slug or a name. */
export function commsCensusOutcome(c: CommsCensus): StepOutcome {
    const defaulted: StepOutcome['defaulted'] = [];
    const line = (n: number, what: string, rule: string) => {
        if (n > 0) defaulted.push({ what, rule });
    };
    line(c.channels, `${count(c.channels, 'channel', 'channels')} read as standing nets, unchanged`, COMMS_CENSUS_RULE);
    line(c.unitNets, `${count(c.unitNets, 'unit channel', 'unit channels')} read as unit nets under the unit's own name, the old SQD- name kept as a note`, 'D-361');
    line(c.linkedUnits, `${count(c.linkedUnits, 'unit links', 'units link')} to a channel`, COMMS_CENSUS_RULE);
    line(c.danglingUnitIds.length, `${count(c.danglingUnitIds.length, 'unit links', 'units link')} to a channel that no longer exists`, COMMS_CENSUS_RULE);
    line(c.unsafeSlugs, `${count(c.unsafeSlugs, 'channel has', 'channels have')} an id 011 refuses on a net (it starts unit- or req-, or holds a quote, a backslash or a control character)`, COMMS_CENSUS_RULE);
    line(c.reservedSlugs, `${count(c.reservedSlugs, 'channel has', 'channels have')} an id starting net-, kept as it is`, COMMS_CENSUS_RULE);
    line(c.classColours, `${count(c.classColours, 'channel has', 'channels have')} the old class colour, which renders as none; nets carry no colour`, 'D-32');
    const providers = c.linesByProvider.map(([p, n]) => `${p} ${n}`).join(', ');
    line(c.plannedOps, `${count(c.plannedOps, 'operation', 'operations')} not concluded ${c.plannedOps === 1 ? 'has' : 'have'} a comms plan, read as nets on the operation: ${count(c.planLines, 'line', 'lines')}${providers ? ` (${providers})` : ''}`, 'D-362');
    line(c.v1Lines, `${count(c.v1Lines, 'plan line names', 'plan lines name')} no carrier (written before carriers), read as other`, 'D-362');
    line(c.unknownProviderLines, `${count(c.unknownProviderLines, 'plan line names', 'plan lines name')} a carrier word the app does not know, read as other`, 'D-362');
    line(c.doubleRadioOps, `${count(c.doubleRadioOps, 'operation lists', 'operations list')} op_radio more than once, read as its one LiveKit net`, 'D-362');
    line(c.skippedEntries, `${count(c.skippedEntries, 'plan entry is', 'plan entries are')} not a line and ${c.skippedEntries === 1 ? 'is' : 'are'} skipped`, 'D-362');
    line(c.malformedPlans, `${count(c.malformedPlans, 'operation has', 'operations have')} a comms plan that is not a list, skipped`, 'D-362');
    const idsOf = (ids: readonly number[]): string =>
        `role ${ids.length === 1 ? 'id' : 'ids'} ${ids.slice(0, ROLE_IDS_IN_LINE).join(', ')}${ids.length > ROLE_IDS_IN_LINE ? ', …' : ''}`;
    line(c.bypassRoleIds.length, `${count(c.bypassRoleIds.length, 'role holds', 'roles hold')} admin:access without radio:manage and ${c.bypassRoleIds.length === 1 ? 'loses' : 'lose'} the radio manager bypass (${idsOf(c.bypassRoleIds)})`, 'D-32');
    line(c.moveRoleIds.length, `${count(c.moveRoleIds.length, 'role holds', 'roles hold')} admin:user:update and request:dispatch without radio:manage, so ${c.moveRoleIds.length === 1 ? 'its' : 'their'} members can no longer move a member onto a net from Dispatch (${idsOf(c.moveRoleIds)})`, 'D-32');
    const commsOnly = c.commsWithoutDispatchRoleIds;
    line(commsOnly.length, `${count(commsOnly.length, 'role holds', 'roles hold')} radio:manage or comms:manage without request:dispatch, so ${commsOnly.length === 1 ? 'its' : 'their'} members run the comms board (who is on which net, moves, All stations, Star Comms) on OPERATE › Comms, no longer Radio Control (${idsOf(commsOnly)})`, 'D-371');

    const notice = commsNetsNotice({ channels: c.channels, unusable: c.unsafeSlugs, unitNets: c.unitNets });
    return {
        notices: notice ? [notice] : [],
        carried: c.channels + c.unitNets,
        defaulted,
        unmatched: { count: c.danglingUnitIds.length, ids: c.danglingUnitIds.slice(0, UNMATCHED_IDS_CAP).map(String) },
    };
}

async function planCommsCensus(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('comms.net_census plan: organizationId is required');
    return commsCensusOutcome(await deriveCommsCensus(ctx.db, ctx.org.id));
}

export const commsCensusStep: UpliftStep = Object.freeze({
    id: 'comms.net_census',
    // The v16.0 census, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: COMMS_MODULE,
    rule: COMMS_CENSUS_RULE,
    owedSources: Object.freeze([]),
    plan: planCommsCensus,
});
