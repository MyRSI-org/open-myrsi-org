import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The org's office grant policy: its read, its preview and its one writer (lib/db/officeGrantPolicy.ts)
// =============================================================================
// `office_grant_policy` (subset) answers { grantsEnabled, released, baseVersion }; `admin:preview_office_grant_policy`
// names, for a PROPOSED switch and list, who would gain or lose which permission through which office (named people);
// `admin:update_office_grant_policy` is the one write: the released list checked against the catalogue and 006 / 019 /
// 022's CHECKs (known names only, never on NEVER_OFFICE_GRANTABLE, never retired, at most 64, each once), refused in
// words and never trimmed; a compare-and-set on baseVersion (409 STALE_PREVIEW); one audit line carrying the org, the
// actor and permission names only. The gate (admin:config:roles, the Client belt) is pinned through the real
// dispatcher.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    events: [] as Array<{ event: string; payload: Record<string, unknown> }>,
    audits: [] as Array<Record<string, unknown>>,
    sys: {} as Record<string, { id: number; name: string } | undefined>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async (_org: unknown, event: string, payload: Record<string, unknown> = {}) => { h.events.push({ event, payload }); },
        getSystemRoles: async () => h.sys,
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: { warn: () => undefined } }));

const { getOfficeGrantPolicy, previewOfficeGrantPolicy, updateOfficeGrantPolicy } = await import('../lib/db/officeGrantPolicy');
const { RenderableDenial } = await import('../lib/errors');
const { OFFICE_POLICY_RELEASED_MAX } = await import('../lib/officeGrants');

const ORG = 'org-1';
const OTHER = 'org-2';
const STAMP = '2026-10-01T00:00:00.123+00:00';
const ROLE = { client: 1, member: 2, officer: 3, admin: 4 } as const;
/** The editor on the org's system Admin role (by id): the delegation rule lets them release anything grantable. */
const ACTOR = { id: 7, roleId: ROLE.admin };
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const CATALOGUE: Array<[string, string]> = [
    ['intel:view', 'View Intelligence'], ['fleet:manage', 'Manage Fleet'], ['hr:recruiter', 'Recruit'],
    ['gov:admin', 'Configure Government'], ['admin:config:roles', 'Manage Roles'], ['gov:elected_official', 'Elected Official'],
    ['operations:view', 'View Operations'],
];

function seed(over: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: CATALOGUE.map(([name, description], i) => ({ id: i + 1, name, description })),
        roles: [{ id: ROLE.client, organization_id: ORG }, { id: ROLE.member, organization_id: ORG }, { id: ROLE.officer, organization_id: ORG }, { id: ROLE.admin, organization_id: ORG }],
        role_permissions: [
            { role_id: ROLE.member, permission_id: 7 },                        // operations:view
            { role_id: ROLE.officer, permission_id: 1 },                       // intel:view
        ],
        users: [
            { id: 41, organization_id: ORG, name: 'river', display_name: 'River', role_id: ROLE.member, deleted_at: null },
            { id: 42, organization_id: ORG, name: 'sage', display_name: null, role_id: ROLE.officer, deleted_at: null },
            { id: 43, organization_id: ORG, name: 'client', display_name: 'A Client', role_id: ROLE.client, deleted_at: null },
            { id: 44, organization_id: ORG, name: 'gone', display_name: 'Gone', role_id: ROLE.member, deleted_at: iso(Date.now() - HOUR) },
        ],
        government_positions: [
            { id: 10, organization_id: ORG, name: 'Spymaster', archived_at: null, permissions_granted: ['intel:view'] },
            { id: 11, organization_id: ORG, name: 'Admiral', archived_at: null, permissions_granted: ['fleet:manage', 'intel:view'] },
            { id: 12, organization_id: ORG, name: 'Herald', archived_at: null, permissions_granted: [] },
        ],
        government_position_holders: [
            { id: 100, organization_id: ORG, position_id: 10, user_id: 41, ended_at: null, term_ends_at: null },
            { id: 101, organization_id: ORG, position_id: 11, user_id: 41, ended_at: null, term_ends_at: null },
            { id: 102, organization_id: ORG, position_id: 10, user_id: 42, ended_at: null, term_ends_at: null },
            { id: 103, organization_id: ORG, position_id: 10, user_id: 43, ended_at: null, term_ends_at: null },
            { id: 104, organization_id: ORG, position_id: 10, user_id: 44, ended_at: null, term_ends_at: null },
        ],
        office_grant_policy: [],
        ...over,
    });
    return h.db;
}

beforeEach(() => {
    h.events = [];
    h.audits = [];
    h.sys = { client: { id: ROLE.client, name: 'Client' }, member: { id: ROLE.member, name: 'Member' }, admin: { id: ROLE.admin, name: 'Admin' } };
    seed();
});

const refusal = async (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal'); }, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
const policyRow = () => h.db.tables.office_grant_policy.find((r) => r.organization_id === ORG);
/** n distinct, well-formed permission names nobody has (x:yaa, x:yba, ...). */
const uniqueNames = (n: number) => Array.from({ length: n }, (_, i) => `x:y${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);

describe('the read (subset office_grant_policy)', () => {
    it('no row is OFF with nothing released, at version none', async () => {
        expect(await getOfficeGrantPolicy(ORG)).toEqual({ grantsEnabled: false, released: [], baseVersion: 'ogp1:none', governmentOn: true });
    });

    it("answers this org's row and its version, never another org's", async () => {
        seed({ office_grant_policy: [
            { organization_id: OTHER, grants_enabled: true, released: ['fleet:manage'], updated_at: '2026-09-01T00:00:00+00:00' },
            { organization_id: ORG, grants_enabled: true, released: ['intel:view'], updated_at: STAMP },
        ] });
        expect(await getOfficeGrantPolicy(ORG)).toEqual({ grantsEnabled: true, released: ['intel:view'], baseVersion: `ogp1:${STAMP}`, governmentOn: true });
    });

    it('a read that fails throws (an admin read never says "off" for "could not tell")', async () => {
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        await expect(getOfficeGrantPolicy(ORG)).rejects.toThrow('Could not read the office policy.');
    });
});

describe('the write', () => {
    it('writes the switch and the list, signed by the actor, and hands back the next version', async () => {
        const out = await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], baseVersion: 'ogp1:none', actor: ACTOR });
        expect(policyRow()).toMatchObject({ grants_enabled: true, released: ['intel:view', 'fleet:manage'], updated_by_id: 7 });
        expect(out).toEqual({ grantsEnabled: true, released: ['intel:view', 'fleet:manage'], baseVersion: `ogp1:${policyRow()?.updated_at}`, governmentOn: true });
        // The next write must send that version.
        const again = await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: [], baseVersion: out.baseVersion, actor: ACTOR });
        expect(policyRow()).toMatchObject({ grants_enabled: false, released: [] });
        expect(again.baseVersion).not.toBe(out.baseVersion);
    });

    it('one audit line: the org, the actor and permission names, nothing else', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: ['fleet:manage'], updated_at: STAMP }] });
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion: `ogp1:${STAMP}`, actor: ACTOR });
        expect(h.audits).toEqual([{
            event: 'authz.office_grant_policy.changed', outcome: 'allowed', organizationId: ORG, actorUserId: 7,
            grantsEnabled: true, wasEnabled: false, released: ['intel:view'], added: ['intel:view'], removed: ['fleet:manage'],
        }]);
    });

    it('a stale version is 409 STALE_PREVIEW and writes nothing (the editor reloads)', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: [], updated_at: STAMP }] });
        for (const baseVersion of ['ogp1:none', 'ogp1:2026-09-30T00:00:00.000+00:00', 'nonsense', undefined, 42]) {
            const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion, actor: ACTOR }));
            expect(e).toBeInstanceOf(RenderableDenial);
            expect({ code: e.clientCode, status: e.httpStatus }).toEqual({ code: 'STALE_PREVIEW', status: 409 });
        }
        expect(policyRow()).toMatchObject({ grants_enabled: false, updated_at: STAMP });
        expect(h.db.writes('office_grant_policy')).toEqual([]);
        expect(h.audits.filter((a) => a.event === 'authz.office_grant_policy.changed')).toEqual([]);
    });

    it('a write that lost the race in between is 409 too (the compare-and-set itself, not only the read before it)', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: [], updated_at: STAMP }] });
        let raced = false;
        const realFail = h.db.fail;
        h.db.fail = (c) => {
            if (!raced && c.table === 'office_grant_policy' && c.verb === 'update') {
                raced = true;
                Object.assign(h.db.tables.office_grant_policy[0], { updated_at: '2026-10-05T00:00:00.000+00:00' });
            }
            return realFail(c);
        };
        const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion: `ogp1:${STAMP}`, actor: ACTOR }));
        expect(e.clientCode).toBe('STALE_PREVIEW');
        expect(policyRow()).toMatchObject({ grants_enabled: false });
    });

    it('a first write racing another first write is 409 (the primary key), not a second row', async () => {
        h.db.fail = (c) => {
            if (c.table === 'office_grant_policy' && c.verb === 'insert' && h.db.tables.office_grant_policy.length === 0) {
                h.db.tables.office_grant_policy.push({ organization_id: ORG, grants_enabled: false, released: [], updated_at: STAMP });
            }
            return null;
        };
        const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: [], baseVersion: 'ogp1:none', actor: ACTOR }));
        expect(e.clientCode).toBe('STALE_PREVIEW');
        expect(h.db.tables.office_grant_policy).toHaveLength(1);
    });

    it('the version always moves forward, even when the clock has not', async () => {
        const future = iso(Date.now() + 60_000);
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: [], updated_at: future }] });
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: [], baseVersion: `ogp1:${future}`, actor: ACTOR });
        expect(Date.parse(String(policyRow()?.updated_at))).toBeGreaterThan(Date.parse(future));
    });

    describe('the released list is refused in words, never trimmed, and nothing is written', () => {
        const cases: Array<[string, unknown, RegExp]> = [
            ['a never-grantable name, by its label', ['intel:view', 'gov:admin'], /^An office can never grant Configure Government\.$/],
            ['two never-grantable names', ['admin:config:roles', 'gov:admin'], /^An office can never grant .+ or .+\.$/],
            ['a retired name', ['gov:elected_official'], /^gov:elected_official is no longer used\.$/],
            ['an unknown name', ['intel:view', 'made:up'], /^Unknown permission: made:up\.$/],
            ['a malformed name', ['intel:view,gov:admin'], /^Those are not valid permissions\.$/],
            ['a repeated name', ['intel:view', 'intel:view'], /^Those are not valid permissions\.$/],
            ['not a list', 'intel:view', /^Those are not valid permissions\.$/],
            [`more than ${OFFICE_POLICY_RELEASED_MAX}`, uniqueNames(OFFICE_POLICY_RELEASED_MAX + 1), /^Release at most 64 permissions\.$/],
        ];
        for (const [what, released, words] of cases) {
            it(what, async () => {
                const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released, baseVersion: 'ogp1:none', actor: ACTOR }));
                expect(e).toBeInstanceOf(RenderableDenial);
                expect({ code: e.clientCode, status: e.httpStatus }).toEqual({ code: 'POLICY_REFUSED', status: 400 });
                expect(e.message).toMatch(words);
                expect(h.db.writes('office_grant_policy')).toEqual([]);
                // The preview refuses exactly the same way.
                const p = await refusal(previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released, actor: ACTOR }));
                expect(p.message).toBe(e.message);
            });
        }

        it('a switch that is not a boolean', async () => {
            const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: 'yes', released: [], baseVersion: 'ogp1:none', actor: ACTOR }));
            expect(e.clientCode).toBe('POLICY_REFUSED');
            expect(h.db.writes('office_grant_policy')).toEqual([]);
        });

        it(`exactly ${OFFICE_POLICY_RELEASED_MAX} is accepted by the shape rule (the catalogue then decides)`, async () => {
            const e = await refusal(updateOfficeGrantPolicy({
                organizationId: ORG, grantsEnabled: true, released: uniqueNames(OFFICE_POLICY_RELEASED_MAX),
                baseVersion: 'ogp1:none', actor: ACTOR,
            }));
            expect(e.message).toMatch(/^Unknown permissions: /);
        });
    });

    it('a write with no actor is refused', async () => {
        const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: [], baseVersion: 'ogp1:none' }));
        expect(e.httpStatus).toBe(403);
        expect(h.db.writes('office_grant_policy')).toEqual([]);
    });
});

describe('the preview: who would gain or lose which permission through which office', () => {
    it('names each live, non-Client member with what offices would add beyond their role, office by office', async () => {
        const p = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], actor: ACTOR });
        expect(p).toEqual({
            grantsEnabled: true,
            released: ['intel:view', 'fleet:manage'],
            baseVersion: 'ogp1:none',
            governmentOn: true,
            saturated: false,
            members: [{
                userId: 41, name: 'River',
                gains: [
                    { permission: 'intel:view', offices: [{ id: 10, name: 'Spymaster' }, { id: 11, name: 'Admiral' }], isNew: true },
                    { permission: 'fleet:manage', offices: [{ id: 11, name: 'Admiral' }], isNew: true },
                ],
                loses: [],
            }],
        });
        // 42 already holds intel:view by role (nothing to gain); 43 is a Client; 44 has left. Nobody else is named.
        expect(h.db.writes()).toEqual([]);
    });

    it('against the current policy: what is kept is not new, and what the proposal takes away is named', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['intel:view', 'fleet:manage'], updated_at: STAMP }] });
        const p = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], actor: ACTOR });
        expect(p.baseVersion).toBe(`ogp1:${STAMP}`);
        expect(p.members).toEqual([{
            userId: 41, name: 'River',
            gains: [{ permission: 'intel:view', offices: [{ id: 10, name: 'Spymaster' }, { id: 11, name: 'Admiral' }], isNew: false }],
            loses: [{ permission: 'fleet:manage', offices: [{ id: 11, name: 'Admiral' }] }],
        }]);
        const off = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: ['intel:view'], actor: ACTOR });
        expect(off.members).toEqual([{
            userId: 41, name: 'River', gains: [],
            loses: [
                { permission: 'intel:view', offices: [{ id: 10, name: 'Spymaster' }, { id: 11, name: 'Admiral' }] },
                { permission: 'fleet:manage', offices: [{ id: 11, name: 'Admiral' }] },
            ],
        }]);
    });

    it('a Client role that cannot be placed names nobody and says the answer is not whole', async () => {
        h.sys = { admin: { id: ROLE.admin, name: 'Admin' } };
        const p = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], actor: ACTOR });
        expect(p.members).toEqual([]);
        expect(p.saturated).toBe(true);
    });

    it('a failed read throws (never a confident empty)', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' ? { code: '57014', message: 'timeout' } : null);
        await expect(previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], actor: ACTOR })).rejects.toThrow();
    });
});


describe("the delegation rule: a name turned on for offices must be one the editor's ROLE holds", () => {
    // A custom "roles officer" role: admin:config:roles opens the policy (the dispatcher's gate) and it holds intel:view.
    const OFFICER = { id: 42, roleId: ROLE.officer };

    it('releasing a permission the role does not hold is a 403 in words, and nothing is written (preview and save alike)', async () => {
        const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['fleet:manage'], baseVersion: 'ogp1:none', actor: OFFICER }));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect({ code: e.clientCode, status: e.httpStatus }).toEqual({ code: 'POLICY_REFUSED', status: 403 });
        expect(e.message).toBe("You can't let offices give a permission your role doesn't have: Manage Fleet.");
        expect(h.db.writes('office_grant_policy')).toEqual([]);
        expect(h.events).toEqual([]);
        const p = await refusal(previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['fleet:manage'], actor: OFFICER }));
        expect(p.message).toBe(e.message);
    });

    it('a name the role holds exactly is released; the system Admin role (by id) releases anything grantable', async () => {
        const out = await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion: 'ogp1:none', actor: OFFICER });
        expect(policyRow()).toMatchObject({ released: ['intel:view'], updated_by_id: 42 });
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], baseVersion: out.baseVersion, actor: ACTOR });
        expect(policyRow()).toMatchObject({ released: ['intel:view', 'fleet:manage'], updated_by_id: 7 });
    });

    it('a save that keeps a name the editor lacks, or takes names away, passes', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['fleet:manage'], updated_at: STAMP }] });
        const kept = await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['fleet:manage', 'intel:view'], baseVersion: `ogp1:${STAMP}`, actor: OFFICER });
        const removed = await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion: kept.baseVersion, actor: OFFICER });
        await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: ['intel:view'], baseVersion: removed.baseVersion, actor: OFFICER });
        expect(policyRow()).toMatchObject({ grants_enabled: false, released: ['intel:view'] });
    });

    it('turning the switch on over a stored list counts every name it turns on, the ones the editor lacks refused', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: ['fleet:manage'], updated_at: STAMP }] });
        const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['fleet:manage'], baseVersion: `ogp1:${STAMP}`, actor: OFFICER }));
        expect({ code: e.clientCode, status: e.httpStatus }).toEqual({ code: 'POLICY_REFUSED', status: 403 });
        expect(policyRow()).toMatchObject({ grants_enabled: false, updated_at: STAMP });
    });

    it('an editor with no role, or a role read that fails, is refused (fail closed)', async () => {
        const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion: 'ogp1:none', actor: { id: 42 } }));
        expect(e.httpStatus).toBe(403);
        h.db.fail = (c) => (c.table === 'role_permissions' ? { code: '57014', message: 'timeout' } : null);
        await expect(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion: 'ogp1:none', actor: OFFICER })).rejects.toThrow();
        expect(h.db.writes('office_grant_policy')).toEqual([]);
    });

    it("another org's role holds nothing here", async () => {
        h.db.tables.roles.push({ id: 9, organization_id: OTHER });
        h.db.tables.role_permissions.push({ role_id: 9, permission_id: 2 });
        const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['fleet:manage'], baseVersion: 'ogp1:none', actor: { id: 42, roleId: 9 } }));
        expect(e.httpStatus).toBe(403);
    });
});

describe('Government off: offices grant nothing', () => {
    it('the read and the preview say Government is off, and the preview names nobody, now or under the proposal', async () => {
        h.db.governmentOn = false;
        expect((await getOfficeGrantPolicy(ORG)).governmentOn).toBe(false);
        const p = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], actor: ACTOR });
        expect(p).toMatchObject({ governmentOn: false, members: [], saturated: false });
        // Grants on now: with Government off nobody holds them now, so turning them off takes nothing away either.
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['intel:view', 'fleet:manage'], updated_at: STAMP }] });
        h.db.governmentOn = false;
        const off = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: false, released: [], actor: ACTOR });
        expect(off).toMatchObject({ governmentOn: false, members: [], saturated: false });
    });

    it('a Government switch that cannot be read fails the admin read and the preview (never "off" for "could not tell")', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        await expect(getOfficeGrantPolicy(ORG)).rejects.toThrow('Could not read whether Government is on.');
        await expect(previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], actor: ACTOR })).rejects.toThrow();
    });

    it("a save while Government is off writes the policy and tells nobody (no seat's grants move)", async () => {
        h.db.governmentOn = false;
        const out = await updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion: 'ogp1:none', actor: ACTOR });
        expect(out.governmentOn).toBe(false);
        expect(policyRow()).toMatchObject({ grants_enabled: true });
        expect(h.events.filter((e) => e.event === 'user_update')).toEqual([]);
    });
});

describe('the preview names only live seats of live offices', () => {
    it('an ended seat, a seat past its term and an abolished office give nobody anything in the preview', async () => {
        seed({
            government_positions: [
                { id: 10, organization_id: ORG, name: 'Spymaster', archived_at: null, permissions_granted: ['intel:view'] },
                { id: 13, organization_id: ORG, name: 'Old Admiralty', archived_at: iso(Date.now() - HOUR), permissions_granted: ['fleet:manage'] },
            ],
            government_position_holders: [
                { id: 100, organization_id: ORG, position_id: 10, user_id: 41, ended_at: iso(Date.now() - HOUR), term_ends_at: null },
                { id: 101, organization_id: ORG, position_id: 10, user_id: 41, ended_at: null, term_ends_at: iso(Date.now() - HOUR) },
                { id: 102, organization_id: ORG, position_id: 13, user_id: 41, ended_at: null, term_ends_at: null },
            ],
        });
        const p = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], actor: ACTOR });
        expect(p.members).toEqual([]);
        expect(p.saturated).toBe(false);
        // The same member on a live seat IS named: the filters decided, not an empty org.
        h.db.tables.government_position_holders.push({ id: 103, organization_id: ORG, position_id: 10, user_id: 41, ended_at: null, term_ends_at: iso(Date.now() + HOUR) });
        const live = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view', 'fleet:manage'], actor: ACTOR });
        expect(live.members.map((m) => m.userId)).toEqual([41]);
    });
});

describe('the preview says it was cut only when it was', () => {
    const manySeats = (n: number) => {
        const users: Row[] = [];
        const seats: Row[] = [];
        for (let i = 0; i < n; i++) {
            users.push({ id: 1000 + i, organization_id: ORG, name: `m${i}`, display_name: null, role_id: ROLE.member, deleted_at: null });
            seats.push({ id: 5000 + i, organization_id: ORG, position_id: 10, user_id: 1000 + i, ended_at: null, term_ends_at: null });
        }
        seed({ users, government_position_holders: seats, government_positions: [{ id: 10, organization_id: ORG, name: 'Spymaster', archived_at: null, permissions_granted: ['intel:view'] }] });
    };

    it('exactly the cap is whole; one past it is cut', async () => {
        const { PREVIEW_SEAT_CAP } = await import('../lib/db/officeGrantPolicy');
        manySeats(PREVIEW_SEAT_CAP);
        const whole = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], actor: ACTOR });
        expect(whole.saturated).toBe(false);
        expect(whole.members).toHaveLength(PREVIEW_SEAT_CAP);
        manySeats(PREVIEW_SEAT_CAP + 1);
        const cut = await previewOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], actor: ACTOR });
        expect(cut.saturated).toBe(true);
        expect(cut.members).toHaveLength(PREVIEW_SEAT_CAP);
    });
});

describe('a malformed version never reaches the database', () => {
    it('with no row yet, a version this server never wrote is 409 STALE_PREVIEW and nothing is sent', async () => {
        for (const baseVersion of ['nonsense', undefined, 42, 'ogp1:', 'ogp1:yesterday']) {
            const e = await refusal(updateOfficeGrantPolicy({ organizationId: ORG, grantsEnabled: true, released: ['intel:view'], baseVersion, actor: ACTOR }));
            expect(e.clientCode).toBe('STALE_PREVIEW');
        }
        expect(h.db.writes('office_grant_policy')).toEqual([]);
    });
});
