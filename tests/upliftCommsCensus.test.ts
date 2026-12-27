// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    commsCensusStep, deriveCommsCensus, probeCommsTables, commsCensusOutcome, commsNetsNotice, commsNetsBody, commsNetsTitle,
    COMMS_AUDIENCE, COMMS_LINK, COMMS_LINK_LABEL, COMMS_NETS_BODY_TAIL, COMMS_NETS_CARRY, CHANNEL_READ_CAP,
} from '../lib/db/uplift/steps/comms';
import type { CommsCensus } from '../lib/db/uplift/steps/comms';
import { guardDb } from '../lib/db/uplift/context';
import { READ_PAGE_SIZE } from '../lib/db/uplift/reads';
import { UPLIFT_STEPS, upliftRegistryProblems } from '../lib/db/uplift/registry';
import { commodityMatchesStep } from '../lib/db/uplift/steps/commodities';
import { runUplift, formatUpliftReport, runnerDbFor } from '../lib/db/uplift/runner';
import { UpliftGuardError, UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg } from '../lib/db/uplift/types';
import {
    releaseNoticeDraftProblems, releaseNoticeTagReach, RELEASE_NOTICE_TITLE_MAX, RELEASE_NOTICE_BODY_MAX,
} from '../lib/releaseNotices';
import { makeRowStore, orgRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Call, DbError, Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The comms net census (lib/db/uplift/steps/comms.ts).
// =============================================================================
// Overlay, not copy: nothing is written at uplift, so the step is a census — plan() only. Counts
// and ids; never a slug or a name.
//
// The fake is the uplift row store with the SCHEMA enforced in its `fail` hook; an unknown table is
// PGRST205 and an unknown column (selected, filtered, ordered or written) is 42703, the way
// PostgREST answers. `maxRows` models PostgREST's row cap.

const ORG = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const org: UpliftOrg = { id: ORG, slug: 'comms-org', name: 'Comms Org', suspended: false };

const SCHEMA: Record<string, readonly string[]> = {
    organizations: ['id', 'slug', 'name', 'suspended_at'],
    settings: ['organization_id', 'key', 'value'],
    users: ['id', 'organization_id', 'role_id', 'deleted_at', 'voice_channel_name', 'last_active_at', 'release_seen_version'],
    release_notices: [
        'id', 'organization_id', 'version', 'module', 'key', 'priority', 'audience_permission', 'title', 'body',
        'link', 'link_label', 'action_source', 'action_id', 'created_at',
    ],
    notifications: ['id', 'organization_id', 'user_id', 'type', 'kind', 'category', 'source', 'source_id', 'voice', 'resolved_at'],
    radio_channels: ['id', 'organization_id', 'name', 'type', 'color', 'sort_order'],
    units: ['id', 'organization_id', 'name', 'leader_id', 'is_restricted', 'has_radio_channel', 'linked_channel_id'],
    operations: ['id', 'organization_id', 'name', 'status', 'comms_plan', 'clearance_level', 'limiting_markers'],
    roles: ['id', 'organization_id', 'name', 'is_system'],
    permissions: ['id', 'name', 'description', 'category'],
    role_permissions: ['role_id', 'permission_id'],
    comms_nets: [
        'id', 'organization_id', 'scope', 'carrier', 'channel_slug', 'unit_id', 'operation_id', 'request_id', 'name',
        'legacy_name', 'purpose', 'frequency', 'callsign', 'address', 'port', 'url', 'discord_channel_id', 'sort_order',
        'created_by', 'created_at', 'updated_at',
    ],
    comms_net_access: ['id', 'organization_id', 'net_id', 'mode', 'preset', 'unit_id', 'permission', 'role_id', 'created_by', 'created_at'],
};

/** PostgREST's answers to a missing table / a missing column, for the calls the store records. */
function schemaFail(schema: Record<string, readonly string[]>) {
    return (c: Call): DbError | null => {
        const cols = schema[c.table];
        if (!cols) return { code: 'PGRST205', message: `Could not find the table 'public.${c.table}' in the schema cache` };
        const named = [
            ...(c.columns ? c.columns.split(',').map((s) => s.trim()).filter(Boolean) : []),
            ...c.preds.map((p) => p.col),
            ...c.orders,
            ...(c.verb === 'select' ? [] : (c.rows ?? []).flatMap((r) => Object.keys(r))),
        ];
        const unknown = named.find((n) => !cols.includes(n));
        return unknown ? { code: '42703', message: `column ${c.table}.${unknown} does not exist` } : null;
    };
}

const schemaStore = (tables: Record<string, Row[]>, schema: Record<string, readonly string[]> = SCHEMA): RowStore => {
    const store = makeRowStore(tables);
    store.fail = schemaFail(schema);
    return store;
};

const PERM_ADMIN = 900;
const PERM_RADIO = 901;
const PERM_FLEET = 902;
const PERM_USER_UPDATE = 903;
const PERM_DISPATCH = 904;
const PERM_COMMS = 905;

const channel = (id: string, organizationId: string, color: string | null = '#38bdf8', name = `Name of ${id}`): Row =>
    ({ id, organization_id: organizationId, name, type: 'voice', color, sort_order: 0 });
const unit = (id: number, organizationId: string, radio: boolean, link: string | null = null): Row =>
    ({ id, organization_id: organizationId, name: `Wolfpack ${id}`, leader_id: null, is_restricted: false, has_radio_channel: radio, linked_channel_id: link });
const op = (id: string, organizationId: string, status: string, plan: unknown): Row =>
    ({ id, organization_id: organizationId, name: `Operation Nightfall ${id}`, status, comms_plan: plan, clearance_level: null, limiting_markers: [] });

/**
 * ORG: 7 channels — 3 an overlay can never carry, 1 starting net-, 2 whose colour renders as none (the
 * class default, and NULL). 8 units: radio on for 1 2 4 5 7 8; 2 links to tac-1 (live); 4, 6, 7 and 8 link
 * to nothing here ('DISPATCH' differs by case; 'other-only' is OTHER's). Operations: A Active (op_radio ×2,
 * discord_voice, teamspeak), B Planning (a v1 line, an unknown word, two non-lines), C Scheduled (empty), D
 * Concluded (never counted), E Active (a plan that is not a list), F Scheduled (mumble). Roles: Dispatcher
 * and Admin hold both permissions; 15 and 17 hold admin:access alone; 16 radio:manage alone. OTHER mirrors
 * enough of it that any cross-org read would change a count.
 */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'comms-org'), orgRow(OTHER, 'other-org')],
    settings: [],
    users: [],
    release_notices: [],
    notifications: [],
    radio_channels: [
        channel('dispatch', ORG, '#38bdf8', 'Dispatch'),
        channel('tac-1', ORG, 'text-slate-400', 'Tactical One'),
        channel('unit-5', ORG),
        channel('req-SR-ABC', ORG),
        channel('bad"quote', ORG),
        channel('net-legacy', ORG),
        channel('Alpha Secret', ORG, null, 'Secret Squirrel Net'),
        channel('dispatch', OTHER),
        channel('unit-9', OTHER, 'text-slate-400'),
        channel('other-only', OTHER),
    ],
    units: [
        unit(1, ORG, true),
        unit(2, ORG, true, 'tac-1'),
        unit(3, ORG, false),
        unit(4, ORG, true, 'gone-channel'),
        unit(5, ORG, true, ''),
        unit(6, ORG, false, 'deleted-channel'),
        unit(7, ORG, true, 'DISPATCH'),
        unit(8, ORG, true, 'other-only'),
        unit(20, OTHER, true),
        unit(21, OTHER, true, 'nowhere'),
    ],
    operations: [
        op('a0000000-0000-4000-8000-000000000001', ORG, 'Active', [
            { id: 'l1', provider: 'op_radio', purpose: 'Command' },
            { id: 'l2', provider: 'op_radio', purpose: 'Second radio line' },
            { id: 'l3', provider: 'discord_voice', discordChannelId: '123456789012345678' },
            { id: 'l4', provider: 'teamspeak', address: 'ts.example.org', port: 9987 },
        ]),
        op('a0000000-0000-4000-8000-000000000002', ORG, 'Planning', [
            { channel: 'Guard', frequency: '122.8', callsign: 'DUSTOFF' },
            { provider: 'zoom', label: 'A word nobody registered' },
            'garbage',
            null,
        ]),
        op('a0000000-0000-4000-8000-000000000003', ORG, 'Scheduled', []),
        op('a0000000-0000-4000-8000-000000000004', ORG, 'Concluded', [{ provider: 'op_radio' }, { provider: 'mumble' }]),
        op('a0000000-0000-4000-8000-000000000005', ORG, 'Active', { provider: 'op_radio' }),
        op('a0000000-0000-4000-8000-000000000006', ORG, 'Scheduled', [{ provider: 'mumble', address: 'mumble.example.org' }]),
        op('b0000000-0000-4000-8000-000000000001', OTHER, 'Active', [{ provider: 'op_radio' }, { provider: 'op_radio' }]),
    ],
    permissions: [
        { id: PERM_ADMIN, name: 'admin:access', description: 'Admin', category: 'Admin' },
        { id: PERM_RADIO, name: 'radio:manage', description: 'Radio', category: 'Comms' },
        { id: PERM_FLEET, name: 'fleet:view', description: 'Fleet', category: 'Fleet' },
    ],
    roles: [
        ...systemRoleRows(ORG, 11),
        { id: 15, organization_id: ORG, name: 'Shadow Council', is_system: false },
        { id: 16, organization_id: ORG, name: 'Comms Crew', is_system: false },
        { id: 17, organization_id: ORG, name: 'Quartermasters', is_system: false },
        ...systemRoleRows(OTHER, 21),
        { id: 25, organization_id: OTHER, name: 'Other Admins', is_system: false },
    ],
    role_permissions: [
        { role_id: 13, permission_id: PERM_ADMIN }, { role_id: 13, permission_id: PERM_RADIO },
        { role_id: 14, permission_id: PERM_ADMIN }, { role_id: 14, permission_id: PERM_RADIO }, { role_id: 14, permission_id: PERM_FLEET },
        { role_id: 15, permission_id: PERM_ADMIN },
        { role_id: 16, permission_id: PERM_RADIO },
        { role_id: 17, permission_id: PERM_ADMIN }, { role_id: 17, permission_id: PERM_FLEET },
        { role_id: 23, permission_id: PERM_ADMIN }, { role_id: 23, permission_id: PERM_RADIO },
        { role_id: 25, permission_id: PERM_ADMIN },
    ],
    comms_nets: [],
    comms_net_access: [],
});

const planWith = async (tables: Record<string, Row[]>, store: RowStore = schemaStore(tables)) => {
    const out = await commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
    return { out, store };
};

const census = async (tables: Record<string, Row[]>) =>
    deriveCommsCensus(guardDb(schemaStore(tables).client, 'read', 't'), ORG);

// The seed's 7 channels include 3 no net can carry: the Nets list flags them, so they are not among the
// nets "with the same names and order", and "Nothing needs changing" goes.
const EXPECTED_BODY = "When v16 arrived, 4 of your 7 channels became nets with the same names and order, and your 6 unit channels became nets, listed under their units' names in Comms › Nets. "
    + "The other 3 can't be used as nets; they're flagged in Comms › Nets. "
    + "Each net can now carry its purpose, its in-game frequency and callsign, and a note of who's expected to listen and speak.";

describe('the census — what the org has, counted exactly', () => {
    it('counts every item of the operator\'s report from the seed, and only this org\'s', async () => {
        expect(await census(seed())).toEqual({
            channels: 7,
            unsafeSlugs: 3,
            reservedSlugs: 1,
            classColours: 2,
            unitNets: 6,
            linkedUnits: 1,
            danglingUnitIds: [4, 6, 7, 8],
            plannedOps: 3,
            planLines: 7,
            linesByProvider: [['discord_voice', 1], ['op_radio', 2], ['teamspeak', 1], ['mumble', 1]],
            v1Lines: 1,
            unknownProviderLines: 1,
            doubleRadioOps: 1,
            skippedEntries: 2,
            malformedPlans: 1,
            bypassRoleIds: [15, 17],
            moveRoleIds: [],
            // radio:manage, no request:dispatch in this catalogue: the Dispatcher (13), the Admin (14) and Comms Crew (16).
            commsWithoutDispatchRoleIds: [13, 14, 16],
        } satisfies CommsCensus);
    });

    it('the report: carried = channels + unit channels, the dangling links as unit ids, one line per finding', async () => {
        const { out } = await planWith(seed());
        expect(out.carried).toBe(13);
        expect(out.unmatched).toEqual({ count: 4, ids: ['4', '6', '7', '8'] });
        expect(out.defaulted).toEqual([
            { what: '7 channels read as standing nets, unchanged', rule: 'D-359' },
            { what: "6 unit channels read as unit nets under the unit's own name, the old SQD- name kept as a note", rule: 'D-361' },
            { what: '1 unit links to a channel', rule: 'D-359' },
            { what: '4 units link to a channel that no longer exists', rule: 'D-359' },
            { what: '3 channels have an id 011 refuses on a net (it starts unit- or req-, or holds a quote, a backslash or a control character)', rule: 'D-359' },
            { what: '1 channel has an id starting net-, kept as it is', rule: 'D-359' },
            { what: '2 channels have the old class colour, which renders as none; nets carry no colour', rule: 'D-32' },
            { what: '3 operations not concluded have a comms plan, read as nets on the operation: 7 lines (discord_voice 1, op_radio 2, teamspeak 1, mumble 1)', rule: 'D-362' },
            { what: '1 plan line names no carrier (written before carriers), read as other', rule: 'D-362' },
            { what: '1 plan line names a carrier word the app does not know, read as other', rule: 'D-362' },
            { what: '1 operation lists op_radio more than once, read as its one LiveKit net', rule: 'D-362' },
            { what: '2 plan entries are not a line and are skipped', rule: 'D-362' },
            { what: '1 operation has a comms plan that is not a list, skipped', rule: 'D-362' },
            { what: '2 roles hold admin:access without radio:manage and lose the radio manager bypass (role ids 15, 17)', rule: 'D-32' },
            { what: '3 roles hold radio:manage or comms:manage without request:dispatch, so their members run the comms board (who is on which net, moves, All stations, Star Comms) on OPERATE › Comms, no longer Radio Control (role ids 13, 14, 16)', rule: 'D-371' },
        ]);
    });

    it('an org with nothing: no line, no notice, nothing carried — and the same from the outcome builder alone', async () => {
        const empty = Object.fromEntries(Object.keys(SCHEMA).map((t) => [t, [] as Row[]]));
        empty.organizations = [orgRow(ORG, 'comms-org')];
        const nothing = { notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };
        expect((await planWith(empty)).out).toEqual(nothing);
        expect(commsCensusOutcome(await census(empty))).toEqual(nothing);
    });

    it('a unit\'s radio is on unless it is explicitly off; an empty link is no link; a link matches the channel id exactly', async () => {
        const t = seed();
        t.units = [unit(1, ORG, true, 'Dispatch'), unit(2, ORG, true, 'dispatch'), unit(3, ORG, true, '')];
        (t.units[2] as Row).has_radio_channel = null;
        const c = await census(t);
        expect([c.unitNets, c.linkedUnits, c.danglingUnitIds]).toEqual([3, 1, [1]]);
    });

    it('a link to a channel only ANOTHER org has dangles here', async () => {
        const t = seed();
        t.units = [unit(1, ORG, true, 'other-only')];
        expect((await census(t)).danglingUnitIds).toEqual([1]);
        t.radio_channels.push(channel('other-only', ORG));
        expect((await census(t)).danglingUnitIds).toEqual([]);
    });

    it('a Concluded operation\'s plan is never counted, and a status outside the open list is left out, not guessed in', async () => {
        const t = seed();
        t.operations = [
            op('a0000000-0000-4000-8000-000000000011', ORG, 'Concluded', [{ provider: 'op_radio' }, { provider: 'op_radio' }]),
            op('a0000000-0000-4000-8000-000000000012', ORG, 'Archived', [{ provider: 'mumble' }]),
        ];
        const c = await census(t);
        expect([c.plannedOps, c.planLines, c.doubleRadioOps, c.linesByProvider]).toEqual([0, 0, 0, []]);
    });

    it('roles: only roles holding admin:access WITHOUT radio:manage; none at all when nobody holds admin:access', async () => {
        const t = seed();
        t.role_permissions = t.role_permissions.filter((g) => g.permission_id !== PERM_ADMIN);
        expect((await census(t)).bypassRoleIds).toEqual([]);
        t.role_permissions.push({ role_id: 12, permission_id: PERM_ADMIN });
        expect((await census(t)).bypassRoleIds).toEqual([12]);
        t.role_permissions.push({ role_id: 12, permission_id: PERM_RADIO });
        expect((await census(t)).bypassRoleIds).toEqual([]);
    });

    it('roles: the ones holding admin:user:update AND request:dispatch WITHOUT radio:manage — only they could move a member from Dispatch; ids, this org only', async () => {
        const t = seed();
        t.permissions.push(
            { id: PERM_USER_UPDATE, name: 'admin:user:update', description: 'Update users', category: 'Admin' },
            { id: PERM_DISPATCH, name: 'request:dispatch', description: 'Dispatch', category: 'Requests' },
        );
        t.roles.push(
            { id: 18, organization_id: ORG, name: 'Personnel Clerks', is_system: false },
            { id: 19, organization_id: ORG, name: 'Records Office', is_system: false },
            { id: 20, organization_id: ORG, name: 'Dispatch Desk', is_system: false },
        );
        t.role_permissions.push(
            // Admin: both, and radio:manage too — keeps the move.
            { role_id: 14, permission_id: PERM_USER_UPDATE }, { role_id: 14, permission_id: PERM_DISPATCH },
            // radio:manage too — keeps the move.
            { role_id: 16, permission_id: PERM_USER_UPDATE }, { role_id: 16, permission_id: PERM_DISPATCH },
            // admin:access and fleet, both, no radio — loses it.
            { role_id: 17, permission_id: PERM_USER_UPDATE }, { role_id: 17, permission_id: PERM_DISPATCH },
            // both, nothing else — loses it.
            { role_id: 18, permission_id: PERM_USER_UPDATE }, { role_id: 18, permission_id: PERM_DISPATCH },
            // admin:user:update alone: no Dispatch, so it never moved anyone there — not counted.
            { role_id: 19, permission_id: PERM_USER_UPDATE },
            // request:dispatch alone: Dispatch, but its move needed admin:user:update — not counted.
            { role_id: 20, permission_id: PERM_DISPATCH },
            // OTHER's — never counted here.
            { role_id: 25, permission_id: PERM_USER_UPDATE }, { role_id: 25, permission_id: PERM_DISPATCH },
        );
        const c = await census(t);
        expect(c.moveRoleIds).toEqual([17, 18]);
        expect(c.bypassRoleIds).toEqual([15, 17]);
        const { out } = await planWith(t);
        expect(out.defaulted.find((d) => /admin:user:update/.test(d.what))).toEqual({
            what: '2 roles hold admin:user:update and request:dispatch without radio:manage, so their members can no longer move a member onto a net from Dispatch (role ids 17, 18)',
            rule: 'D-32',
        });
        expect(JSON.stringify(out)).not.toMatch(/Personnel Clerks|Records Office|Dispatch Desk/);
        // The notice is handed channels and unit channels only: no role, no permission.
        expect(`${out.notices[0].title} ${out.notices[0].body}`).not.toMatch(/role|admin:|radio:manage|request:/);
    });

    it('roles: admin:user:update and request:dispatch in the catalogue with no admin:access row still reads the roles (the move count needs them)', async () => {
        const t = seed();
        t.permissions = t.permissions.filter((p) => p.id !== PERM_ADMIN);
        t.permissions.push(
            { id: PERM_USER_UPDATE, name: 'admin:user:update', description: 'Update users', category: 'Admin' },
            { id: PERM_DISPATCH, name: 'request:dispatch', description: 'Dispatch', category: 'Requests' },
        );
        t.role_permissions.push({ role_id: 15, permission_id: PERM_USER_UPDATE }, { role_id: 15, permission_id: PERM_DISPATCH });
        const c = await census(t);
        expect([c.bypassRoleIds, c.moveRoleIds]).toEqual([[], [15]]);
        expect(commsCensusOutcome(c).defaulted.map((d) => d.what)).toContain('1 role holds admin:user:update and request:dispatch without radio:manage, so its members can no longer move a member onto a net from Dispatch (role id 15)');
    });

    it('roles: with no request:dispatch in the catalogue nobody moved anyone from Dispatch — no move line, whatever holds admin:user:update', async () => {
        const t = seed();
        t.permissions.push({ id: PERM_USER_UPDATE, name: 'admin:user:update', description: 'Update users', category: 'Admin' });
        t.role_permissions.push({ role_id: 15, permission_id: PERM_USER_UPDATE }, { role_id: 17, permission_id: PERM_USER_UPDATE });
        const c = await census(t);
        expect(c.moveRoleIds).toEqual([]);
        expect(commsCensusOutcome(c).defaulted.some((d) => /Dispatch/.test(d.what))).toBe(false);
    });

    it('roles: no admin:access, admin:user:update, radio:manage or comms:manage row in the catalogue ⇒ the org\'s roles and grants are never read', async () => {
        const t = seed();
        t.permissions = t.permissions.filter((p) => p.id !== PERM_ADMIN && p.id !== PERM_RADIO);
        const { out, store } = await planWith(t);
        expect(out.defaulted.some((d) => /admin:access/.test(d.what))).toBe(false);
        expect(store.calls.some((c) => c.table === 'roles' || c.table === 'role_permissions')).toBe(false);
    });

    it('roles: comms:manage or radio:manage WITHOUT request:dispatch — the board left Radio Control; ids, this org only, through the ladder', async () => {
        const t = seed();
        t.permissions.push(
            { id: PERM_DISPATCH, name: 'request:dispatch', description: 'Dispatch', category: 'Requests' },
            { id: PERM_COMMS, name: 'comms:manage', description: 'Comms', category: 'Comms' },
        );
        t.roles.push(
            { id: 18, organization_id: ORG, name: 'Net Wardens', is_system: false },
            { id: 19, organization_id: ORG, name: 'Signals Desk', is_system: false },
        );
        t.role_permissions.push(
            // The Dispatcher and the Admin hold request:dispatch too — they keep the board on Dispatch.
            { role_id: 13, permission_id: PERM_DISPATCH }, { role_id: 14, permission_id: PERM_DISPATCH },
            // comms:manage alone (no radio:manage row): counted, through the gate itself.
            { role_id: 18, permission_id: PERM_COMMS },
            // comms:manage with request:dispatch: not counted.
            { role_id: 19, permission_id: PERM_COMMS }, { role_id: 19, permission_id: PERM_DISPATCH },
            // OTHER's radio:manage without dispatch — never counted here.
            { role_id: 25, permission_id: PERM_RADIO },
        );
        const c = await census(t);
        // Comms Crew (16) holds radio:manage alone: comms:manage's alias, read through the ladder.
        expect(c.commsWithoutDispatchRoleIds).toEqual([16, 18]);
        const { out } = await planWith(t);
        expect(out.defaulted.find((d) => /without request:dispatch/.test(d.what))).toEqual({
            what: '2 roles hold radio:manage or comms:manage without request:dispatch, so their members run the comms board (who is on which net, moves, All stations, Star Comms) on OPERATE › Comms, no longer Radio Control (role ids 16, 18)',
            rule: 'D-371',
        });
        expect(JSON.stringify(out)).not.toMatch(/Net Wardens|Signals Desk|Comms Crew/);
        expect(`${out.notices[0].title} ${out.notices[0].body}`).not.toMatch(/role|request:|comms:manage/);

        // Nobody holds it without Dispatch: no line at all.
        t.role_permissions.push({ role_id: 16, permission_id: PERM_DISPATCH }, { role_id: 18, permission_id: PERM_DISPATCH });
        const none = await census(t);
        expect(none.commsWithoutDispatchRoleIds).toEqual([]);
        expect(commsCensusOutcome(none).defaulted.some((d) => /without request:dispatch/.test(d.what))).toBe(false);
    });

    it('roles: comms:manage in the catalogue with no admin:access or admin:user:update row still reads the roles', async () => {
        const t = seed();
        t.permissions = [{ id: PERM_COMMS, name: 'comms:manage', description: 'Comms', category: 'Comms' }];
        t.role_permissions = [{ role_id: 17, permission_id: PERM_COMMS }];
        const c = await census(t);
        expect([c.bypassRoleIds, c.moveRoleIds, c.commsWithoutDispatchRoleIds]).toEqual([[], [], [17]]);
        expect(commsCensusOutcome(c).defaulted.map((d) => d.what)).toContain('1 role holds radio:manage or comms:manage without request:dispatch, so its members run the comms board (who is on which net, moves, All stations, Star Comms) on OPERATE › Comms, no longer Radio Control (role id 17)');
    });

    it('roles: more than one chunk of roles (the .in() list is chunked) is still read whole, and the line names the first ten ids', async () => {
        const t = seed();
        for (let i = 0; i < 150; i++) {
            t.roles.push({ id: 1000 + i, organization_id: ORG, name: `Custom ${i}`, is_system: false });
            t.role_permissions.push({ role_id: 1000 + i, permission_id: PERM_ADMIN });
        }
        const store = schemaStore(t);
        const { out } = await planWith(t, store);
        const line = out.defaulted.find((d) => /admin:access/.test(d.what));
        expect(line?.what).toBe('152 roles hold admin:access without radio:manage and lose the radio manager bypass (role ids 15, 17, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, …)');
        // Every grants read names at most one chunk of THIS org's role ids.
        const orgRoleIds = new Set(t.roles.filter((r) => r.organization_id === ORG).map((r) => String(r.id)));
        const grantReads = store.calls.filter((c) => c.table === 'role_permissions');
        expect(grantReads.length).toBeGreaterThan(2);
        for (const c of grantReads) {
            const ids = (c.preds.find((p) => p.col === 'role_id')?.val ?? []) as unknown[];
            expect(ids.length).toBeGreaterThan(0);
            expect(ids.length).toBeLessThanOrEqual(100);
            expect(ids.every((id) => orgRoleIds.has(String(id)))).toBe(true);
        }
    });
});

describe('the notice — radio:manage, channels and unit channels ONLY', () => {
    it('is drafted from the census: counts, past tense, the Comms link', async () => {
        const { out } = await planWith(seed());
        expect(out.notices).toEqual([{
            module: 'comms', key: 'nets', priority: 40, audiencePermission: 'radio:manage',
            title: 'Your radio channels became nets',
            body: EXPECTED_BODY,
            link: 'radio-control', linkLabel: 'Have a look →',
        }]);
    });

    it('no operation or request count reaches it: more planned ops change the report, never the notice', async () => {
        const before = await planWith(seed());
        const t = seed();
        for (let i = 0; i < 12; i++) {
            t.operations.push(op(`c0000000-0000-4000-8000-0000000000${String(10 + i)}`, ORG, 'Active', [{ provider: 'op_radio' }, { provider: 'discord_voice' }]));
        }
        const after = await planWith(t);
        expect(after.out.notices).toEqual(before.out.notices);
        expect(after.out.defaulted).not.toEqual(before.out.defaulted);
        // The only numbers in it are the release and the counts it is given: 7 channels, 3 of them unusable
        // (so 4 nets), 6 unit channels.
        const [n] = after.out.notices;
        expect(`${n.title} ${n.body}`.match(/\d+/g)).toEqual(['16', '4', '7', '6', '3']);
        expect(`${n.title} ${n.body}`).not.toMatch(/operation|request|plan|mission/i);
    });

    it('no channel ⇒ no notice, even with unit channels and planned operations', async () => {
        const t = seed();
        t.radio_channels = t.radio_channels.filter((c) => c.organization_id !== ORG);
        const { out } = await planWith(t);
        expect(out.notices).toEqual([]);
        expect(out.carried).toBe(6);
        expect(commsNetsNotice({ channels: 0, unusable: 0, unitNets: 4 })).toBeNull();
    });

    it('the singular words, and no unit clause without a unit channel', () => {
        expect(commsNetsNotice({ channels: 1, unusable: 0, unitNets: 1 })).toMatchObject({
            title: 'Your radio channel became a net',
            body: `When v16 arrived, your channel became a net with the same name, and your unit channel became a net, listed under its unit's name in Comms › Nets. ${COMMS_NETS_BODY_TAIL}`,
        });
        expect(commsNetsBody(2, 0, 0)).toBe(`When v16 arrived, your 2 channels became nets with the same names and order. ${COMMS_NETS_BODY_TAIL}`);
        expect(commsNetsTitle(2)).toBe('Your radio channels became nets');
        expect(COMMS_NETS_BODY_TAIL).toBe(`Nothing needs changing. ${COMMS_NETS_CARRY}`);
    });

    it('every channel works as a net ⇒ they are all counted and "Nothing needs changing" stays', async () => {
        const t = seed();
        t.radio_channels = t.radio_channels.filter((c) => c.organization_id !== ORG || !['unit-5', 'req-SR-ABC', 'bad"quote'].includes(String(c.id)));
        const { out } = await planWith(t);
        expect(out.notices[0].body).toBe(`When v16 arrived, your 4 channels became nets with the same names and order, and your 6 unit channels became nets, listed under their units' names in Comms › Nets. ${COMMS_NETS_BODY_TAIL}`);
    });

    it('a channel no net can carry is not counted among the nets, and the notice no longer says nothing needs changing', () => {
        const one = commsNetsNotice({ channels: 5, unusable: 1, unitNets: 0 });
        expect(one?.body).toBe(`When v16 arrived, 4 of your 5 channels became nets with the same names and order. The other one can't be used as a net; it's flagged in Comms › Nets. ${COMMS_NETS_CARRY}`);
        expect(commsNetsNotice({ channels: 2, unusable: 1, unitNets: 3 })?.body).toBe(
            `When v16 arrived, 1 of your 2 channels became a net with the same name, and your 3 unit channels became nets, listed under their units' names in Comms › Nets. The other one can't be used as a net; it's flagged in Comms › Nets. ${COMMS_NETS_CARRY}`,
        );
        for (const unusable of [1, 2, 4]) {
            expect(commsNetsNotice({ channels: 5, unusable, unitNets: 2 })?.body, String(unusable)).not.toContain('Nothing needs changing');
        }
        expect(commsNetsNotice({ channels: 5, unusable: 0, unitNets: 2 })?.body).toContain('Nothing needs changing');
    });

    it('every channel unusable ⇒ no notice: nothing the org had became a working net (the report still counts them)', async () => {
        expect(commsNetsNotice({ channels: 2, unusable: 2, unitNets: 3 })).toBeNull();
        // A count out of range is clamped, never a negative or "0 of your" line.
        expect(commsNetsNotice({ channels: 2, unusable: 9, unitNets: 3 })).toBeNull();
        expect(commsNetsNotice({ channels: 3, unusable: -4, unitNets: 0 })?.body).toBe(`When v16 arrived, your 3 channels became nets with the same names and order. ${COMMS_NETS_BODY_TAIL}`);
        const t = seed();
        t.radio_channels = t.radio_channels.filter((c) => c.organization_id !== ORG || ['unit-5', 'req-SR-ABC', 'bad"quote'].includes(String(c.id)));
        const { out } = await planWith(t);
        expect(out.notices).toEqual([]);
        expect(out.defaulted.map((d) => d.what)).toContain('3 channels have an id 011 refuses on a net (it starts unit- or req-, or holds a quote, a backslash or a control character)');
    });

    it.each([[1, 0, 0], [1, 1, 0], [2, 5, 1], [999, 999, 998], [5000, 5000, 4999], [5000, 5000, 0], [5000, 5000, 1]])('%i channels, %i unit channels, %i unusable: a valid draft, within the caps, plain, no names', (channels, unitNets, unusable) => {
        const d = commsNetsNotice({ channels, unusable, unitNets });
        expect(d).not.toBeNull();
        if (!d) return;
        expect(releaseNoticeDraftProblems(d)).toEqual([]);
        expect(d.title.length).toBeLessThanOrEqual(RELEASE_NOTICE_TITLE_MAX);
        expect(d.body.length).toBeLessThanOrEqual(RELEASE_NOTICE_BODY_MAX);
        expect(d.audiencePermission).toBe(COMMS_AUDIENCE);
        expect([d.link, d.linkLabel]).toEqual([COMMS_LINK, COMMS_LINK_LABEL]);
        expect(d.action ?? null).toBeNull();
        expect(`${d.title} ${d.body} ${d.linkLabel ?? ''}`)
            .not.toMatch(/\blease\b|\bspine\b|resolver|\bmodule\b|platform|—|honest|genuinely|simply|\bjust\b|\bwe\b|\bour\b/i);
    });
});

describe('never a slug or a name', () => {
    it('the outcome carries none of the org\'s channel ids, unit, operation or role names', async () => {
        const { out } = await planWith(seed());
        // The permission name request:dispatch is the catalogue's word, not the org's (the seed's channel slug is `dispatch`).
        const text = JSON.stringify(out).replaceAll('request:dispatch', 'request:<perm>');
        for (const word of ['dispatch', 'tac-1', 'Tactical One', 'Alpha Secret', 'Secret Squirrel', 'net-legacy', 'bad"quote', 'req-SR-ABC',
            'gone-channel', 'other-only', 'DISPATCH', 'Wolfpack', 'Nightfall', 'Guard', 'DUSTOFF', 'Shadow Council', 'Quartermasters', 'Comms Crew']) {
            expect(text.toLowerCase(), word).not.toContain(word.toLowerCase());
        }
    });

    it('no read names a channel\'s, unit\'s, operation\'s or role\'s name column', async () => {
        const { store } = await planWith(seed());
        for (const c of store.calls.filter((x) => ['radio_channels', 'units', 'operations', 'roles'].includes(x.table))) {
            expect(String(c.columns).split(',').map((s) => s.trim()), JSON.stringify(c)).not.toContain('name');
        }
    });
});

describe('what it reads, and that it writes nothing', () => {
    it('org-scoped on every org table, bounded pages, no member row, no write', async () => {
        const { store } = await planWith(seed());
        expect(store.writes()).toEqual([]);
        expect(store.calls.some((c) => c.table === 'users')).toBe(false);
        for (const c of store.calls.filter((x) => ['radio_channels', 'units', 'operations', 'roles', 'comms_nets', 'comms_net_access'].includes(x.table))) {
            expect(c.preds, `${c.table} ${JSON.stringify(c.preds)}`).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        }
        for (const c of store.calls.filter((x) => !x.head)) {
            const size = c.range ? c.range[1] - c.range[0] + 1 : c.limit;
            expect(size, `${c.table} read has no bound`).not.toBeNull();
            expect(size ?? Infinity).toBeLessThanOrEqual(READ_PAGE_SIZE);
        }
        // Not-concluded operations only, by the allowlist.
        for (const c of store.calls.filter((x) => x.table === 'operations')) {
            expect(c.preds).toContainEqual({ op: 'in', col: 'status', val: ['Planning', 'Scheduled', 'Active'] });
        }
    });

    it('its plan() cannot write even if it tried: the read handle refuses every write verb', async () => {
        const db = guardDb(schemaStore(seed()).client, 'read', 'step comms.net_census');
        expect(() => db.from('comms_nets').insert({ organization_id: ORG, scope: 'request', carrier: 'livekit' })).toThrow(UpliftGuardError);
        expect(() => db.from('radio_channels').update({ color: '#94a3b8' })).toThrow(UpliftGuardError);
    });

    it('every helper refuses a missing org before reading anything', async () => {
        const store = schemaStore(seed());
        const db = guardDb(store.client, 'read', 't');
        await expect(deriveCommsCensus(db, '')).rejects.toThrow(/organizationId is required/);
        await expect(probeCommsTables(db, '')).rejects.toThrow(/organizationId is required/);
        await expect(commsCensusStep.plan({ org: { ...org, id: '' }, db })).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });
});

describe('it probes that — first, and in words', () => {
    const without = (table: string) => {
        const schema = { ...SCHEMA };
        delete schema[table];
        return schema;
    };

    // A missing TABLE is not told apart by its code here: PostgREST's PGRST205 is also what EVERY table
    // answers when the schema-cache reload fails on a healthy database, and the one code list lives in
    // lib/db/missingRelation.ts, which a step may not import. So every failed probe names 011 as the likely
    // cause WITHOUT claiming it; only a missing column (a partial 011) is said as a certainty.
    const HEDGED = /; if the upgrade has not run yet, run v16-upgrade\.sql first; nothing was counted/;

    it.each([['comms_nets', "the org's comms nets"], ['comms_net_access', "the org's comms net rules"]])('%s missing ⇒ it names the read and 011 as the likely cause, and nothing is counted', async (table, what) => {
        const store = schemaStore(seed(), without(table));
        const p = commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(`could not read ${what}`);
        await expect(p).rejects.toThrow(HEDGED);
        await expect(p).rejects.not.toThrow(/tables are missing/);
        expect(store.calls.some((c) => c.table === 'radio_channels')).toBe(false);
    });

    it('a 42P01 or a timeout reads the same hedged way; a missing column is said as a missing 011', async () => {
        const store = schemaStore(seed());
        store.fail = (c) => (c.table === 'comms_nets' ? { code: '42P01', message: 'relation "public.comms_nets" does not exist' } : null);
        await expect(commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 't') })).rejects.toThrow(HEDGED);
        store.fail = (c) => (c.table === 'comms_nets' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        await expect(commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 't') })).rejects.toThrow(HEDGED);
        store.fail = (c) => (c.table === 'comms_nets' ? { code: '42703', message: 'column comms_nets.scope does not exist' } : null);
        await expect(commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 't') }))
            .rejects.toThrow('the comms net tables are missing a column — run v16-upgrade.sql first; nothing was counted');
    });

    it('the probe is a GET (a failed HEAD carries no code) of one row of this org', async () => {
        const { store } = await planWith(seed());
        const probes = store.calls.filter((c) => c.table === 'comms_nets' || c.table === 'comms_net_access');
        expect(probes.map((c) => [c.table, c.head, c.limit])).toEqual([['comms_nets', false, 1], ['comms_net_access', false, 1]]);
        expect(store.calls.indexOf(probes[1])).toBeLessThan(store.calls.findIndex((c) => c.table === 'radio_channels'));
    });

    it('through the runner: the step fails alone, generically, and writes no notice', async () => {
        const store = schemaStore(seed(), without('comms_nets'));
        const report = await runUplift({ mode: 'apply', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [commsCensusStep], orgFilter: 'comms-org' });
        const s = report.orgs[0].steps[0];
        expect(s.status).toBe('failed');
        expect(s.error).toBe("could not read the org's comms nets; if the upgrade has not run yet, run v16-upgrade.sql first; nothing was counted (PGRST205)");
        expect(store.tables.release_notices).toEqual([]);
    });
});

describe('reads are exact — never a frozen undercount', () => {
    it('more channels than the cap ⇒ the step fails, nothing is drafted', async () => {
        const t = seed();
        t.radio_channels = Array.from({ length: CHANNEL_READ_CAP + 1 }, (_, i) => channel(`ch-${i}`, ORG));
        const p = commsCensusStep.plan({ org, db: guardDb(schemaStore(t).client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(`the org's radio channels: ${CHANNEL_READ_CAP + 1} rows, more than the ${CHANNEL_READ_CAP} this step reads`);
    });

    it('a server row limit below the rows is paged past: the same answer, read whole', async () => {
        const whole = await planWith(seed());
        const store = schemaStore(seed());
        store.maxRows = 2;
        const trimmed = await commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(trimmed).toEqual(whole.out);
        expect(store.calls.filter((c) => c.table === 'radio_channels' && !c.head).map((c) => c.range)).toEqual([[0, 6], [2, 6], [4, 6], [6, 6]]);
    });

    it('past 1,000 rows (the default server limit) and under the cap: read whole, never refused', async () => {
        const t = seed();
        for (let i = 0; i < 1_200; i++) t.radio_channels.push(channel(`bulk-${String(i).padStart(4, '0')}`, ORG));
        const store = schemaStore(t);
        store.maxRows = 1_000;
        const { out } = await planWith(t, store);
        expect(out.notices[0]?.body).toContain('1204 of your 1207 channels became nets');
        expect(out.carried).toBe(1_207 + 6);
    });

    it('rows that go away mid-read fail the step', async () => {
        const store = schemaStore(seed());
        store.maxRows = 2;
        let pages = 0;
        const schema = schemaFail(SCHEMA);
        store.fail = (c) => {
            if (c.table === 'units' && !c.head && ++pages === 2) store.tables.units = store.tables.units.filter((u) => u.id !== 1);
            return schema(c);
        };
        const p = commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(/rows of the org's units — the rows changed while they were read/);
    });

    it('a read error is the step\'s own failure, with the database error kept as its cause', async () => {
        const store = schemaStore(seed());
        store.fail = (c) => (c.table === 'role_permissions' ? { code: '42501', message: 'permission denied for table role_permissions' } : null);
        const p = commsCensusStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        await expect(p).rejects.toThrow("could not count the roles' radio and admin grants");
    });
});

describe('registration', () => {
    it('the step of 16.0: comms.net_census, right after,, plan only, owes nothing, under the comms tag', () => {
        // The run order is APPEND-ONLY (registry.ts). A later module appends after it, which must not break
        // this pin, while an insertion before it or a reorder does.
        const at = UPLIFT_STEPS.indexOf(commsCensusStep);
        expect(at, 'the census runs right after the commodity census').toBe(UPLIFT_STEPS.indexOf(commodityMatchesStep) + 1);
        expect(UPLIFT_STEPS.slice(0, at + 1).map((s) => s.id), 'the steps shipped before it keep their order').toEqual([
            // government.v16 runs before roles by the plan (tests/upliftGovernmentV16.test.ts).
            'duty.shift_clock', 'government.v16', 'roles.emergency_senders', 'government.vacate_departed', 'government.past_windows',
            'quartermaster.place_pins', 'warehouse.commodity_matches', 'comms.net_census',
        ]);
        expect(commsCensusStep).toMatchObject({ id: 'comms.net_census', release: '16.0', module: 'comms', rule: 'D-359' });
        expect(commsCensusStep.owedSources).toEqual([]);
        expect(commsCensusStep.apply).toBeUndefined();
        expect(releaseNoticeTagReach('comms')).toEqual({ kind: 'always' });
        expect(upliftRegistryProblems([commsCensusStep])).toEqual([]);
    });
});

describe('through the runner', () => {
    it('dry-run writes nothing; apply writes the one notice once; a re-run writes nothing and reports a changed count as drift', async () => {
        const store = schemaStore(seed());
        const notify = vi.fn();
        const dry = await runUplift({ mode: 'dry-run', client: store.client, notify, now: () => new Date(0), steps: [commsCensusStep], orgFilter: 'comms-org' });
        expect(dry.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 13, notices: { wouldWrite: 1 } });
        expect(store.writes()).toEqual([]);

        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [commsCensusStep], orgFilter: 'comms-org' });
        expect(store.tables.release_notices.map((r) => [r.organization_id, r.version, r.module, r.key, r.priority, r.audience_permission, r.link, r.title, r.body])).toEqual([
            [ORG, '16.0', 'comms', 'nets', 40, 'radio:manage', 'radio-control', 'Your radio channels became nets', EXPECTED_BODY],
        ]);
        // The runner wrote the notice; the step wrote nothing of its own.
        expect(store.writes().map((c) => c.table)).toEqual(['release_notices']);

        store.tables.radio_channels.push(channel('tac-2', ORG));
        const again = await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [commsCensusStep], orgFilter: 'comms-org' });
        expect(again.orgs[0].steps[0].notices).toMatchObject({ written: 0, alreadyPresent: 1, drift: [{ module: 'comms', key: 'nets', fields: ['body'] }] });
        expect(store.tables.release_notices).toHaveLength(1);
        expect(store.tables.release_notices[0].body).toBe(EXPECTED_BODY);
        expect(notify).not.toHaveBeenCalled();
    });

    it('the census reaches the operator\'s report, each org on its own counts', async () => {
        const store = schemaStore(seed());
        const report = await runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [commsCensusStep] });
        const text = formatUpliftReport(report);
        expect(text).toContain('comms.net_census: ok');
        expect(text).toContain('carried 13 · unmatched 4: 4, 6, 7, 8');
        expect(text).toContain('defaulted: 7 channels read as standing nets, unchanged (D-359);');
        // OTHER: 3 channels, 2 unit channels, its own dangling link (unit 21), its own bypass role (25).
        const other = report.orgs.find((o) => o.id === OTHER)?.steps[0];
        expect(other).toMatchObject({ status: 'ok', carried: 5, unmatched: { count: 1, ids: ['21'] } });
        expect(other?.defaulted.find((d) => /admin:access/.test(d.what))?.what).toMatch(/\(role id 25\)$/);
    });
});

describe('presence — users.voice_channel_name joins it on the uplift\'s handle', () => {
    it('is refused at every level: a select, a filter, an order, a written key', () => {
        const store = schemaStore(seed());
        for (const db of [guardDb(store.client, 'read', 'r'), guardDb(store.client, 'step', 's'), runnerDbFor(store.client, 'apply'), runnerDbFor(store.client, 'dry-run')]) {
            expect(() => db.from('users').select('id, voice_channel_name')).toThrow(/presence/);
            expect(() => db.from('users').select('id').eq('voice_channel_name', 'radio-dispatch')).toThrow(/presence/);
            expect(() => db.from('users').select('id').order('voice_channel_name')).toThrow(/presence/);
            expect(() => db.from('users').select('voice_channel_name', { count: 'exact', head: true })).toThrow(/presence/);
        }
        expect(() => guardDb(store.client, 'step', 's').from('users').update({ voice_channel_name: null })).toThrow(/presence/);
        expect(() => runnerDbFor(store.client, 'apply').from('users').update({ voice_channel_name: null })).toThrow(/presence/);
        expect(store.calls).toEqual([]);
    });

    it('a whole run of the real registry never names it', async () => {
        const t = seed();
        t.users = [{ id: 1, organization_id: ORG, role_id: 13, deleted_at: null, voice_channel_name: 'radio-dispatch', last_active_at: null, release_seen_version: null }];
        const store = makeRowStore(t);
        await runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), now: () => new Date(0) });
        expect(store.calls.length).toBeGreaterThan(0);
        expect(store.calls.some((c) => /voice_channel_name/.test(`${c.columns} ${c.orders.join(' ')} ${c.preds.map((p) => p.col).join(' ')}`))).toBe(false);
    });
});
