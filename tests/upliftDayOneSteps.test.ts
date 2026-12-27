// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

// The steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));

import {
    eamReceiveChangesStep, EAM_RECEIVE_AUDIENCE, EAM_RECEIVE_BODY, EAM_RECEIVE_TITLE,
} from '../lib/db/uplift/steps/eamNotes';
import { noticesResolveStep, NOTICES_RESOLVE_BODY, NOTICES_RESOLVE_TITLE } from '../lib/db/uplift/steps/notices';
import {
    modulesNewSwitchesStep, MODULES_BODY, MODULES_TITLE, MODULES_AUDIENCE, MODULES_SETTING_PLACE, NEW_SWITCH_NAMES, newSwitchStates,
} from '../lib/db/uplift/steps/modules';
import { dispatchAssignUndoStep, DISPATCH_AUDIENCE, DISPATCH_BODY, DISPATCH_LINK, DISPATCH_TITLE } from '../lib/db/uplift/steps/dispatch';
import { UPLIFT_STEPS, upliftRegistryProblems } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { formatUpliftReport, runUplift } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg, UpliftStep } from '../lib/db/uplift/types';
import { RELEASE_BRIEFING_ITEM_CAP, releaseBodyPlain, releaseBodyRuns, releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import type { ReleaseNoticeDraft } from '../lib/releaseNotices';
import { briefingFoldTitle, briefingRows } from '../lib/releaseBriefing';
import type { ReleaseNotice } from '../types';
import { permissionSatisfied } from '../lib/permissionImplications';
import { EAM_LIVE_MS, EAM_RECEIVE_PERMISSION, EAM_STOOD_DOWN_SHOW_MS } from '../lib/eam';
import { MODULES, NEW_FEATURE_KEYS } from '../lib/modules';
import { itemForView } from '../lib/navManifest';
import { ASSIGN_UNDO_MS } from '../components/views/operations/DispatchCenterView';
import { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } from '../lib/db/seeder';
import { makeRowStore, orgRow, brandingRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// The four day-one steps (lib/db/uplift/steps/{eamNotes,notices,modules,dispatch}.ts), the priority
// bands across the WHOLE registry, and the noun guard.
//   - each is 16.0, FYI (no owed work, no apply), on its registered `always` tag, and its drafts pass
//     the row contract; the three that read nothing read nothing;
//   - the modules notice is written ONLY where all six NEW_FEATURE_KEYS read on (it says "All six
//     stayed on"); any one off ⇒ no notice and a reported line; a read error fails the step; one column
//     of one row is all it reads;
//   - the words are the code's own facts: the EAM's clocks, the board's three-second undo;
//   - the order a seeded Member / Dispatcher / Admin reads them in (owner work first, then member news,
//     then the desks, the leaderboard last);
//   - no member-visible title needs a system noun.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000e1';
const org: UpliftOrg = { id: ORG, slug: 'day-one', name: 'Day One Org', suspended: false };

const planOf = async (step: UpliftStep, seed: Record<string, Row[]> = {}) => {
    const store = makeRowStore(seed);
    const out = await step.plan({ org, db: guardDb(store.client, 'read', `step ${step.id}`) });
    return { out, store };
};

describe('the four steps are registered, 16.0, FYI, on their `always` tags', () => {
    const DAY_ONE = [eamReceiveChangesStep, noticesResolveStep, modulesNewSwitchesStep, dispatchAssignUndoStep];

    it.each(DAY_ONE.map((s) => [s.id, s] as const))('%s', (_id, step) => {
        expect(UPLIFT_STEPS).toContain(step);
        expect(step.release).toBe('16.0');
        expect(step.owedSources).toEqual([]);
        expect(step.apply).toBeUndefined();
        expect(releaseNoticeTagReach(step.module)).toEqual({ kind: 'always' });
    });

    it('appended after \'s Signal Operator notice, in this order (the registry is append-only)', () => {
        const ids = UPLIFT_STEPS.map((s) => s.id);
        const from = ids.indexOf('comms.signal_operator_removed');
        expect(from).toBeGreaterThanOrEqual(0);
        // Directly after it; later modules append after these four.
        expect(ids.slice(from + 1, from + 5)).toEqual(['eam.receive_changes', 'notices.resolve_for_everyone', 'modules.new_switches', 'dispatch.assign_undo']);
        expect(upliftRegistryProblems(UPLIFT_STEPS)).toEqual([]);
    });
});

describe('eam.receive_changes', () => {
    it('one notice to the people who receive emergency messages, reading nothing', async () => {
        const { out, store } = await planOf(eamReceiveChangesStep);
        expect(out.notices).toEqual([{
            module: 'eam', key: 'receive_changes', priority: 25, audiencePermission: 'user:receive:eam',
            title: 'Emergency messages show who sent them', body: EAM_RECEIVE_BODY,
        }]);
        expect(store.calls).toEqual([]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        // The audience is lib/eam.ts's own receive permission (restated so the step imports stay watched).
        expect(EAM_RECEIVE_AUDIENCE).toBe(EAM_RECEIVE_PERMISSION);
        expect(MEMBER_DEFAULT_PERMS).toContain(EAM_RECEIVE_AUDIENCE);
        expect(DISPATCHER_DEFAULT_PERMS).toContain(EAM_RECEIVE_AUDIENCE);
    });

    // "until you dismiss it": a stood-down band's button is Dismiss and takes it away whole (v16 b3bb8b1) —
    // tests/eamBand.test.tsx "a stood-down message is Dismissed whole" pins the band side of this sentence.
    it('says what the band does: three hours after the last update; once stood down, 15 minutes or until dismissed', () => {
        expect(EAM_LIVE_MS).toBe(3 * 60 * 60 * 1000);
        expect(EAM_STOOD_DOWN_SHOW_MS).toBe(15 * 60 * 1000);
        expect(EAM_RECEIVE_TITLE).toBe('Emergency messages show who sent them');
        expect(EAM_RECEIVE_BODY).toBe(
            'An emergency message now names its sender. '
            + 'Its tone plays once, and only if your org chose one. After you acknowledge, it stays at the top of your screen '
            + "for three hours after its last update. Once it's stood down, it stays for 15 minutes or until you dismiss it.",
        );
    });
});

describe('notices.resolve_for_everyone', () => {
    it('one notice to every member (audience NULL), reading nothing, no link (the bell has no view)', async () => {
        const { out, store } = await planOf(noticesResolveStep);
        expect(out.notices).toEqual([{
            module: 'notices', key: 'resolve_for_everyone', priority: 20, audiencePermission: null,
            title: NOTICES_RESOLVE_TITLE, body: NOTICES_RESOLVE_BODY,
        }]);
        expect(NOTICES_RESOLVE_TITLE).toBe('Notices go away when somebody deals with them');
        expect(NOTICES_RESOLVE_BODY).toBe('If a job went to several people and one of them does it, the notice closes for everyone and says who did it. '
            + "You can delete any notice that doesn't need you.");
        expect(store.calls).toEqual([]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
    });
});

describe('modules.new_switches — written only where all six read on', () => {
    const withFeatures = (features: unknown) => ({ organizations: [{ ...orgRow(ORG, 'day-one'), features }] });

    it('the six are the registry\'s, named in its order, and the title counts them', () => {
        expect(NEW_FEATURE_KEYS).toHaveLength(6);
        expect(NEW_SWITCH_NAMES).toEqual(MODULES.filter((m) => (NEW_FEATURE_KEYS as readonly string[]).includes(m.key)).map((m) => m.name));
        expect(MODULES_TITLE).toBe('Six more modules can be switched off');
        expect(MODULES_BODY).toBe(
            'When v16 arrived, Operations, People Ops, Wiki, Alliances, Fleet and Intelligence each got a switch. '
            + `**All six stayed on.** You can turn off any your org doesn't use in ${MODULES_SETTING_PLACE}.`,
        );
    });

    it.each([
        ['no features stored', null, 6],
        ['an empty features blob', {}, 6],
        ['other modules only', { finances: { enabled: true }, leaderboard: { enabled: false } }, 6],
        ['all six stored on', Object.fromEntries(NEW_FEATURE_KEYS.map((k) => [k, { enabled: true }])), 0],
        ['two stored on, four absent', { operations: { enabled: true }, wiki: { enabled: true } }, 4],
    ])('%s ⇒ the notice, to admin:config:features, linked to the Admin console', async (_label, features, unstored) => {
        const { out } = await planOf(modulesNewSwitchesStep, withFeatures(features));
        expect(out.notices).toEqual([{
            module: 'modules', key: 'new_switches', priority: 8, audiencePermission: MODULES_AUDIENCE,
            title: MODULES_TITLE, body: MODULES_BODY, link: 'admin', linkLabel: 'Have a look →',
        }]);
        expect(MODULES_AUDIENCE).toBe('admin:config:features');
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        expect(out.defaulted).toEqual(unstored > 0 ? [{ what: `${unstored} of the six switches read as on (no switch stored)`, rule: 'D-298' }] : []);
    });

    it.each(NEW_FEATURE_KEYS.map((k) => [k] as const))('%s switched off ⇒ no notice, and the report says why', async (key) => {
        const { out } = await planOf(modulesNewSwitchesStep, withFeatures({ [key]: { enabled: false } }));
        expect(out.notices).toEqual([]);
        expect(out.defaulted).toEqual([{ what: 'no modules notice: 1 of the six switches read off', rule: 'D-298' }]);
    });

    it('a fresh org claimed with Fleet and Intelligence off (auth:claim_org) gets no notice', async () => {
        const { out } = await planOf(modulesNewSwitchesStep, withFeatures({ fleet: { enabled: false }, intel: { enabled: false } }));
        expect(out.notices).toEqual([]);
        expect(out.defaulted[0].what).toBe('no modules notice: 2 of the six switches read off');
    });

    it('"on" is the app\'s own reading (moduleOn): only enabled:false is off', () => {
        const states = newSwitchStates({ operations: { enabled: false }, hr: {}, wiki: { enabled: true } });
        expect(states.map((s) => [s.key, s.on, s.stored])).toEqual([
            ['operations', false, true], ['hr', true, false], ['wiki', true, true],
            ['alliances', true, false], ['fleet', true, false], ['intel', true, false],
        ]);
    });

    it('reads ONE column of ONE row — the org\'s features — and nothing else', async () => {
        const { store } = await planOf(modulesNewSwitchesStep, withFeatures(null));
        expect(store.calls.map((c) => [c.table, c.verb, c.columns])).toEqual([['organizations', 'select', 'features']]);
        expect(store.calls[0].preds).toEqual([{ op: 'eq', col: 'id', val: ORG }]);
    });

    it('a read error fails the step (UpliftStepError), and so does a missing org row — never a guess', async () => {
        const store = makeRowStore(withFeatures(null));
        store.fail = (c) => (c.table === 'organizations' ? { code: '57P01', message: 'terminating connection' } : null);
        await expect(modulesNewSwitchesStep.plan({ org, db: guardDb(store.client, 'read', 't') })).rejects.toBeInstanceOf(UpliftStepError);
        const empty = makeRowStore({ organizations: [] });
        await expect(modulesNewSwitchesStep.plan({ org, db: guardDb(empty.client, 'read', 't') })).rejects.toThrow('the organisation row was not found');
    });
});

describe('dispatch.assign_undo', () => {
    it('one notice to the dispatchers, reading nothing, linked to the console their permission opens', async () => {
        const { out, store } = await planOf(dispatchAssignUndoStep);
        expect(out.notices).toEqual([{
            module: 'dispatch', key: 'assign_undo', priority: 50, audiencePermission: 'request:dispatch',
            title: DISPATCH_TITLE, body: DISPATCH_BODY, link: 'dispatch', linkLabel: 'Have a look →',
        }]);
        expect(store.calls).toEqual([]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        const ctx = (perms: string[]) => ({ hasPermission: (p: string) => perms.includes(p), isClient: false, features: {}, governmentsEnabled: false });
        expect(itemForView(DISPATCH_LINK)?.gate(ctx([DISPATCH_AUDIENCE]))).toBe(true);
    });

    it('"three seconds" is the board\'s own undo window', () => {
        expect(ASSIGN_UNDO_MS).toBe(3_000);
        expect(DISPATCH_TITLE).toBe('Dispatch assignments can be undone for three seconds');
        expect(DISPATCH_BODY).toBe('Click a unit, then an incident. Nothing is sent for three seconds, so Undo takes it back.');
    });
});

// ── The whole registry, as each seeded role reads it ─────────────────────────────────────────────

/** Apply the WHOLE registry to one fixture org and hand back the rows it wrote. */
async function writtenRows(branding: Record<string, unknown> | null, features: unknown = null): Promise<Row[]> {
    const store = makeRowStore({
        organizations: [{ ...orgRow(ORG, 'day-one'), features }],
        settings: branding ? [brandingRow(ORG, branding)] : [],
        release_notices: [],
        notifications: [],
        // The Dispatcher (role 3) can send the emergency message: the roles notice is drafted too.
        users: [{ id: 1, organization_id: ORG, role_id: 3, deleted_at: null }],
        roles: systemRoleRows(ORG, 1),
        permissions: [{ id: 900, name: 'admin:broadcast:eam' }, { id: 901, name: 'support:triage' }],
        role_permissions: [{ role_id: 3, permission_id: 900 }],
        radio_channels: [{ id: 'dispatch', organization_id: ORG, name: 'Dispatch', color: '#38bdf8' }],
    });
    const report = await runUplift({ mode: 'apply', client: store.client, notify: vi.fn(), now: () => new Date(0) });
    expect(report.orgs[0].steps.every((s) => s.status === 'ok'), JSON.stringify(report.orgs[0].steps.filter((s) => s.status !== 'ok'))).toBe(true);
    return store.tables.release_notices;
}

/** What a holder of `held` reads, in the reader's SQL order (priority, then tag, then key). */
const readBy = (rows: Row[], held: readonly string[]): string[] => rows
    .filter((r) => r.audience_permission === null || permissionSatisfied(held, String(r.audience_permission)))
    .sort((a, b) => Number(a.priority) - Number(b.priority) || String(a.module).localeCompare(String(b.module)) || String(a.key).localeCompare(String(b.key)))
    .map((r) => `${r.module}/${r.key}`);

describe('the priority bands — owner work, member news, the desks, the leaderboard last', () => {
    it('a Member reads records · duty · notices · what reaches me · the emergency message; seats, kit and the leaderboard are past the five', async () => {
        const rows = await writtenRows({ dutyMode: 'availability', dutyTimeoutMinutes: 30 });
        const read = readBy(rows, MEMBER_DEFAULT_PERMS);
        expect(read).toEqual([
            // What v16 did to member records keeps a place in every member's five, first.
            'personnel/records_and_profiles',
            'duty/shift_clock', 'notices/resolve_for_everyone', 'notices/what_reaches_me', 'eam/receive_changes', 'operations/seats_claimed',
            // Kit records became private (qm:view, a Member default; Quartermaster is not switched off here).
            'quartermaster/kit_private',
            'personnel/leaderboard_removed',
        ]);
        // The card draws four and gathers the rest into one row: the overflow is the least of them, by band. A member who chose nothing
        // stops getting Org business and Trade pushes that day.
        expect(read.slice(RELEASE_BRIEFING_ITEM_CAP)).toEqual(['operations/seats_claimed', 'quartermaster/kit_private', 'personnel/leaderboard_removed']);
    });

    it('a Dispatcher reads the member news, then the desks that changed shape', async () => {
        const rows = await writtenRows({ dutyMode: 'availability', dutyTimeoutMinutes: 30 });
        // Positions moved to the admin console (structure/positions_moved, 35, the first of the desks band) reaches the
        // Dispatcher through hr:manage:positions, a Dispatcher default; a Member holds no hr:manage:positions, so the
        // Member's list above is unchanged. Recruitment's own stages (hr:admin, 40) and "Former member" (admin:access, 45)
        // are desk news a Dispatcher holds by default; a Member holds neither. Maintenance's own page (fleet:manage, 43) is
        // too; the carried loans and the diagrams lines need a carried loan or a fleet group, and no seed has one.
        expect(readBy(rows, DISPATCHER_DEFAULT_PERMS)).toEqual([
            'personnel/records_and_profiles',
            'duty/shift_clock', 'notices/resolve_for_everyone', 'notices/what_reaches_me', 'eam/receive_changes', 'operations/seats_claimed',
            'quartermaster/kit_private', 'quartermaster/levels_new',
            'structure/positions_moved', 'comms/nets', 'hr/people_ops_recruitment', 'fleet/fleet_maintenance', 'comms/signal_operator_removed', 'roles/former_member',
            // Events EB: Operations gained an Events tab (operations:create, 54, a Dispatcher default; a Member holds none).
            'dispatch/assign_undo', 'operations/events_tab', 'personnel/leaderboard_removed',
        ]);
    });

    it('an Admin reads member records, then the owner work: roles · modules · the duty mode, then the member news', async () => {
        const rows = await writtenRows({ dutyMode: 'availability', dutyTimeoutMinutes: 30 });
        const every = [...new Set(rows.map((r) => String(r.audience_permission)).filter((p) => p !== 'null'))];
        expect(readBy(rows, every).slice(0, 5)).toEqual([
            'personnel/records_and_profiles', 'roles/emergency_senders', 'modules/new_switches', 'duty/mode_default', 'duty/shift_clock',
        ]);
    });
});

// ── Nothing falls off the briefing card, whatever the viewer holds ──────
// The card folds per viewer at read (lib/releaseBriefing.ts briefingRows); the table holds every notice on its own, each written
// straight after its own step's apply.

describe('The seeded roles and the card', () => {
    const CLIENT_GRANT = { id: 904, name: 'fleet:manage' };
    /** An org with every module on, Government switched on and an EAM sender: the most notices a release drafts here. */
    const fixture = (opts: { purge?: boolean; clientGrant?: boolean } = {}) => {
        const features = Object.fromEntries(MODULES.map((m) => [m.key, { enabled: true }]));
        return makeRowStore({
            organizations: [{ ...orgRow(ORG, 'day-one'), features }],
            settings: [brandingRow(ORG, { dutyMode: 'availability', dutyTimeoutMinutes: 30 })],
            release_notices: [],
            notifications: [],
            users: [{ id: 1, organization_id: ORG, role_id: 3, deleted_at: null }],
            roles: systemRoleRows(ORG, 1),
            // The Dispatcher can send the emergency message (and purge); the Member set reads the treasury: the roles editor's
            // audience (admin:config:roles) is drafted several notices. A Client grant beyond the Client set: roles.client_set strips it.
            permissions: [
                { id: 900, name: 'admin:broadcast:eam' }, { id: 901, name: 'support:triage' }, { id: 902, name: 'admin:data:purge' }, { id: 903, name: 'finance:view' },
                CLIENT_GRANT,
            ],
            role_permissions: [
                { role_id: 3, permission_id: 900 },
                ...(opts.purge === false ? [] : [{ role_id: 3, permission_id: 902 }]),
                { role_id: 2, permission_id: 903 },
                ...(opts.clientGrant ? [{ role_id: 1, permission_id: CLIENT_GRANT.id }] : []),
            ],
            radio_channels: [{ id: 'dispatch', organization_id: ORG, name: 'Dispatch', color: '#38bdf8' }],
        });
    };
    const apply = (store: ReturnType<typeof makeRowStore>) => runUplift({ mode: 'apply', client: store.client, notify: vi.fn(), now: () => new Date(0) });
    const everythingOn = async () => {
        const store = fixture();
        const report = await apply(store);
        expect(report.orgs[0].steps.every((s) => s.status === 'ok'), JSON.stringify(report.orgs[0].steps.filter((s) => s.status !== 'ok'))).toBe(true);
        return { report, rows: store.tables.release_notices };
    };
    /** A holder of `held`'s rows as the reader sends them (types.ts ReleaseNotice), in its order (every module and duty on here). */
    const noticesFor = (rows: Row[], held: readonly string[]): ReleaseNotice[] => {
        const byKey = new Map(rows.map((r) => [`${r.module}/${r.key}`, r]));
        return readBy(rows, held).map((k) => {
            const r = byKey.get(k) as Row;
            const owed = typeof r.action_source === 'string' && typeof r.action_id === 'string';
            return {
                id: k, module: String(r.module), title: String(r.title), body: String(r.body), link: null, linkLabel: null, owed,
                subject: owed ? { source: String(r.action_source), sourceId: String(r.action_id) } : null, writtenAt: '1970-01-01T00:00:00.000Z',
            };
        });
    };
    const keys = (store: ReturnType<typeof makeRowStore>) => store.tables.release_notices.map((r) => `${r.module}/${r.key}`).sort();

    it('every seeded role sees at most five rows, member records among them, and every other notice named or counted in the fifth', async () => {
        const { report, rows } = await everythingOn();
        expect(formatUpliftReport(report)).not.toContain('WARN');
        const every = [...new Set(rows.map((r) => String(r.audience_permission)).filter((p) => p !== 'null'))];
        const roles = [['Member', MEMBER_DEFAULT_PERMS], ['Dispatcher', DISPATCHER_DEFAULT_PERMS], ['Admin', every]] as const;
        for (const [role, held] of roles) {
            const notices = noticesFor(rows, held);
            const { shown, more } = briefingRows(notices, new Set());
            expect(shown.length, role).toBeLessThanOrEqual(RELEASE_BRIEFING_ITEM_CAP);
            expect(more, role).toBe(0);
            expect(shown.map((r) => r.notice.id), role).toContain('personnel/records_and_profiles');
            // Vacuity: each of the three reads more than the card draws (the review counted 8, 17 and 23).
            expect(notices.length, role).toBeGreaterThan(RELEASE_BRIEFING_ITEM_CAP);
            const fold = shown[RELEASE_BRIEFING_ITEM_CAP - 1].notice;
            const past = notices.slice(RELEASE_BRIEFING_ITEM_CAP - 1);
            expect(fold.title, role).toBe(briefingFoldTitle(past.length));
            expect(past.filter((n) => fold.body.includes(n.title)).map((n) => n.title), role).toEqual(past.slice(0, 2).map((n) => n.title));
        }
    });

    it('a step that failed never holds back the Client set\'s notice: the admins are told the grants went (review MEDIUM 1)', async () => {
        const store = fixture({ clientGrant: true });
        let failing = true;
        store.fail = (c) => (failing && c.table === 'radio_channels' ? { code: 'XX000', message: 'boom' } : null);
        const first = await apply(store);
        expect(first.orgs[0].steps.find((s) => s.stepId === 'comms.net_census')?.status).toBe('failed');
        // The strip applied in this run, so its re-plan would draft nothing: the notice is written now or never.
        expect(store.tables.role_permissions.filter((g) => g.role_id === 1)).toEqual([]);
        expect(first.orgs[0].steps.find((s) => s.stepId === 'roles.client_set')).toMatchObject({ status: 'ok', notices: { written: 1 } });
        expect(keys(store)).toContain('roles/client_set_trimmed');
        failing = false;
        await apply(store);
        expect(keys(store).filter((k) => k === 'roles/client_set_trimmed')).toHaveLength(1);
    });

    it('a re-run after the Client strip writes nothing beside the stored rows, so nobody reads a change twice (review MEDIUM 2)', async () => {
        const store = fixture({ purge: false, clientGrant: true });
        await apply(store);
        const after1 = keys(store);
        expect(after1).toContain('roles/client_set_trimmed');
        const second = await apply(store);
        expect(second.orgs[0].steps.reduce((n, s) => n + s.notices.written, 0)).toBe(0);
        expect(keys(store)).toEqual(after1);
        expect(new Set(after1).size).toBe(after1.length);
    });
});

/**
 * A DRY RUN of the registry over one fixture org: every 16.0 step's plan() through the read-only
 * guarded handle (the runner's plan phase), each draft collected, nothing written.
 */
async function plannedDrafts(branding: Record<string, unknown> | null, features: unknown = null): Promise<ReleaseNoticeDraft[]> {
    const store = makeRowStore({
        organizations: [{ ...orgRow(ORG, 'day-one'), features }],
        settings: branding ? [brandingRow(ORG, branding)] : [],
        release_notices: [],
        notifications: [],
        users: [{ id: 1, organization_id: ORG, role_id: 3, deleted_at: null }],
        roles: systemRoleRows(ORG, 1),
        permissions: [{ id: 900, name: 'admin:broadcast:eam' }],
        role_permissions: [{ role_id: 3, permission_id: 900 }],
        radio_channels: [{ id: 'dispatch', organization_id: ORG, name: 'Dispatch', color: '#38bdf8' }],
    });
    const drafts: ReleaseNoticeDraft[] = [];
    for (const step of UPLIFT_STEPS.filter((s) => s.release === '16.0')) {
        drafts.push(...(await step.plan({ org, db: guardDb(store.client, 'read', `step ${step.id}`) })).notices);
    }
    expect(store.writes()).toEqual([]);
    return drafts;
}

describe('the noun guard: no member-visible title needs a system noun', () => {
    const NOUNS = /\blease\b|\bspine\b|resolver|\bmodules?\b|platform|duty state|\bnets?\b/i;
    /** Every member reads it (audience NULL), or a plain member holds its permission (the ladder included). */
    const memberVisible = (d: ReleaseNoticeDraft) => d.audiencePermission === null || permissionSatisfied(MEMBER_DEFAULT_PERMS, d.audiencePermission);

    it.each([
        ['duty on', { dutyMode: 'availability', dutyTimeoutMinutes: 30 }, null],
        ['duty off', { dutyMode: 'off' }, null],
        ['no settings', null, null],
        ['a fresh org with Fleet and Intelligence off', { dutyMode: 'availability' }, { fleet: { enabled: false }, intel: { enabled: false } }],
    ])('%s', async (_label, branding, features) => {
        const drafts = await plannedDrafts(branding, features);
        const seen = drafts.filter(memberVisible);
        expect(seen.length, 'vacuity: members are shown something').toBeGreaterThanOrEqual(3);
        expect(drafts.length, 'vacuity: some titles are not for members').toBeGreaterThan(seen.length);
        for (const d of seen) expect(d.title, `${d.module}/${d.key}`).not.toMatch(NOUNS);
    });

    it('the guard bites: a title with a system noun is caught', () => {
        for (const t of ['Your radio channels became nets', 'Six more modules can be switched off', 'Your duty lease', 'Platform changed']) {
            expect(t).toMatch(NOUNS);
        }
    });
});

describe('the stronger ink: a body marks at most ONE phrase, and its markers pair', () => {
    it.each([
        ['duty on', { dutyMode: 'availability', dutyTimeoutMinutes: 30 }, ['If you were on duty when v16 arrived, you stayed on with three hours on the clock.']],
        ['duty off', { dutyMode: 'off' }, []],
    ])('%s: every 16.0 body draws as written or with one emphasised phrase, never a stray **', async (_label, branding, dutyStrong) => {
        const drafts = await plannedDrafts(branding);
        for (const d of drafts) {
            const runs = releaseBodyRuns(d.body);
            expect(runs.filter((r) => r.strong).length, `${d.module}/${d.key}`).toBeLessThanOrEqual(1);
            expect(releaseBodyPlain(d.body), `${d.module}/${d.key}: an unpaired marker would be drawn`).not.toContain('**');
        }
        const strong = (module: string, key: string) => releaseBodyRuns(drafts.find((d) => d.module === module && d.key === key)?.body ?? '')
            .filter((r) => r.strong).map((r) => r.text);
        expect(strong('personnel', 'records_and_profiles')).toEqual(['Nothing was filled in for you and nothing was guessed from your login times.']);
        expect(strong('duty', 'shift_clock')).toEqual(dutyStrong);
    });
});
