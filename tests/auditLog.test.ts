import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org's audit log.
//   - THE WRITER: one line, data-minimised (a member id, a closed key, a scalar target, a server detail); it never throws
//     and never blocks the act (a failed insert answers false).
//   - THE CONSOLE'S WRITES: a listed action that succeeded files its key and target; an unlisted action, a handler that
//     answered a refusal, free text where an id belongs, and a created API key's answer file nothing of themselves.
//   - THE PORTAL SIGNER: the account owner only when the caller owns the org; the platform admin is never them.
//   - THE READ: newest first, its two filters in SQL, the meta on the same rows, the cursor, a line this build cannot read
//     left out, a failed read thrown (never an empty log).
// =============================================================================

type Call = { table: string; verb: string; args: unknown[]; chain: Array<[string, unknown[]]> };
const h = vi.hoisted(() => ({
    calls: [] as Call[],
    insertError: null as unknown,
    selectError: null as unknown,
    rows: [] as Array<Record<string, unknown>>,
    fromThrows: false,
    // The stored branding blob, read before and after a save: each read takes the next answer.
    blobs: [] as Array<{ data: unknown; error: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const query = (table: string) => {
        const call: Call = { table, verb: '', args: [], chain: [] };
        h.calls.push(call);
        const q: Record<string, unknown> = {};
        for (const m of ['eq', 'like', 'or', 'order', 'limit', 'in']) {
            q[m] = (...a: unknown[]) => { call.chain.push([m, a]); return q; };
        }
        // `not('action', 'in', '("a","b")')`: the rows read leave those keys out, as PostgREST would.
        let notIn: string[] = [];
        q.not = (...a: unknown[]) => {
            call.chain.push(['not', a]);
            if (a[0] === 'action' && a[1] === 'in') notIn = [...String(a[2]).matchAll(/"([^"]*)"/g)].map((m) => m[1]);
            return q;
        };
        q.insert = (row: unknown) => { call.verb = 'insert'; call.args = [row]; return Promise.resolve({ error: h.insertError }); };
        q.update = (row: unknown) => { call.verb = 'update'; call.args = [row]; return q; };
        q.select = (cols: unknown) => { call.verb = 'select'; call.args = [cols]; return q; };
        q.maybeSingle = () => Promise.resolve(h.blobs.shift() ?? { data: null, error: { code: 'X', message: 'no answer queued' } });
        q.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
            Promise.resolve({ data: h.selectError ? null : h.rows.filter((r) => !notIn.includes(String(r.action))), error: h.selectError }).then(ok, bad);
        return q;
    };
    return {
        supabase: { from: (t: string) => { if (h.fromThrows) throw new Error('down'); return query(t); } },
        handleSupabaseError: () => undefined,
    };
});

const { fileAuditLine, recordConsoleChange, consoleAuditBefore, readAuditLog, auditFilterOf, portalSigner, CONSOLE_AUDITED_ACTIONS, AUDIT_LINES_BEHIND, auditKeysWithheldFrom } = await import('../lib/db/auditLog');
const { NEVER_OFFICE_GRANTABLE } = await import('../lib/officeGrants');
const { AUDIT_PAGE, isAuditActionKey, auditAreaOf } = await import('../lib/auditLog/vocabulary');
const { encodeKeyset } = await import('../lib/intelReads');

const ORG = '11111111-1111-4111-8111-111111111111';
/** A reader who holds every permission a line can sit behind (the Admin set). */
const ADMIN = { permissions: ['admin:audit:view', 'admin:user:ban', 'admin:user:manage_clearance'] };
const inserts = () => h.calls.filter((c) => c.verb === 'insert').map((c) => c.args[0] as Record<string, unknown>);
/** What a reader off every desk (admin:audit:view alone) is not handed, as the read's `not in` spells it. */
const OFF_EVERY_DESK = '("people.member.banned","people.ban.lifted","people.member.clearance_changed","people.members.clearance_changed")';

beforeEach(() => {
    h.calls = [];
    h.insertError = null;
    h.selectError = null;
    h.rows = [];
    h.fromThrows = false;
    h.blobs = [];
});

describe('the writer', () => {
    it('files one data-minimised line into the org', async () => {
        expect(await fileAuditLine({ organizationId: ORG, actor: { kind: 'member', userId: 5 }, action: 'structure.unit.added', target: { kind: 'unit', id: 12 } })).toBe(true);
        expect(h.calls.map((c) => c.table)).toEqual(['org_audit_log']);
        expect(inserts()).toEqual([{
            organization_id: ORG, actor_kind: 'member', actor_user_id: 5, action: 'structure.unit.added', target_kind: 'unit', target_id: '12', detail: null,
        }]);
    });

    it('signs the account owner with no member id, and caps a detail at 200', async () => {
        await fileAuditLine({ organizationId: ORG, actor: { kind: 'account_owner' }, action: 'portal.ban.lifted', detail: 'x'.repeat(300) });
        expect(inserts()[0]).toMatchObject({ actor_kind: 'account_owner', actor_user_id: null, detail: 'x'.repeat(200) });
    });

    it('never throws and never blocks the act: a failed insert, a client that throws, no org, an unknown key all answer false', async () => {
        h.insertError = { code: '57014', message: 'timeout' };
        expect(await fileAuditLine({ organizationId: ORG, actor: { kind: 'member', userId: 5 }, action: 'structure.unit.added' })).toBe(false);
        h.insertError = null;
        h.fromThrows = true;
        expect(await fileAuditLine({ organizationId: ORG, actor: { kind: 'member', userId: 5 }, action: 'structure.unit.added' })).toBe(false);
        h.fromThrows = false;
        h.calls = [];
        expect(await fileAuditLine({ organizationId: '', actor: { kind: 'member', userId: 5 }, action: 'structure.unit.added' })).toBe(false);
        expect(await fileAuditLine({ organizationId: ORG, actor: { kind: 'member', userId: 5 }, action: 'made.up' as never })).toBe(false);
        expect(await fileAuditLine({ organizationId: ORG, actor: { kind: 'member', userId: 0 }, action: 'structure.unit.added' })).toBe(false);
        expect(inserts()).toEqual([]);
    });
});

describe("the console's writes", () => {
    it('a listed action files its key and its target id, signed by the member', async () => {
        await recordConsoleChange(ORG, 5, 'admin:delete_unit', { unitId: 12, organizationId: ORG }, { success: true, ok: true });
        expect(inserts()).toEqual([{
            organization_id: ORG, actor_kind: 'member', actor_user_id: 5, action: 'structure.unit.deleted', target_kind: 'unit', target_id: '12', detail: null,
        }]);
    });

    it('a created row is named by the id in the answer; a permission set by its own field', async () => {
        await recordConsoleChange(ORG, 5, 'admin:add_rank', { name: 'Captain' }, { id: 44, name: 'Captain' });
        await recordConsoleChange(ORG, 5, 'admin:update_role_permissions', { roleId: 3, permissionNames: ['a:b'] }, {});
        expect(inserts().map((r) => [r.action, r.target_kind, r.target_id])).toEqual([
            ['structure.rank.added', 'rank', '44'],
            ['people.permission_set.permissions_changed', 'permission_set', '3'],
        ]);
        // No name, no permission list: the line carries the id alone.
        expect(JSON.stringify(inserts())).not.toMatch(/Captain|a:b/);
    });

    it('an action outside the list files nothing', async () => {
        await recordConsoleChange(ORG, 5, 'request:accept', { requestId: 1 }, {});
        await recordConsoleChange(ORG, 5, 'admin:preview_role_permissions', { roleId: 1 }, {});
        expect(inserts()).toEqual([]);
    });

    it('a handler that answered a refusal saved nothing and files nothing (the bot turned on and refused)', async () => {
        await recordConsoleChange(ORG, 5, 'comms:bot_turn_on', {}, { ok: false, reason: 'no_token' });
        await recordConsoleChange(ORG, 5, 'admin:update_features', {}, { success: false });
        expect(inserts()).toEqual([]);
    });

    it('free text where an id belongs leaves no target', async () => {
        await recordConsoleChange(ORG, 5, 'admin:delete_unit', { unitId: '12; drop table units' }, {});
        expect(inserts()[0]).toMatchObject({ target_kind: null, target_id: null });
    });

    it("a created API key's answer is never read: no target, and the key appears nowhere in the line", async () => {
        await recordConsoleChange(ORG, 5, 'api:create_key', { label: 'Bot' }, { id: 9, key: 'sk_live_SECRET', label: 'Bot' });
        expect(inserts()).toHaveLength(1);
        expect(inserts()[0]).toMatchObject({ action: 'connections.api_key.created', target_kind: null, target_id: null, detail: null });
        expect(JSON.stringify(inserts())).not.toMatch(/SECRET|Bot/);
    });

    it("a ban says how long (the canvas's '7 days') and never its reason", async () => {
        await recordConsoleChange(ORG, 5, 'ban:place', { targetUserId: 8, reason: 'griefing the hangar' }, { id: 'b1', userId: 8, expiresAt: '2026-12-01T00:00:00.000Z' });
        await recordConsoleChange(ORG, 5, 'ban:place', { targetUserId: 9, reason: 'second' }, { id: 'b2', userId: 9, expiresAt: null });
        expect(inserts().map((r) => [r.action, r.target_id, r.detail])).toEqual([
            ['people.member.banned', '8', 'until 2026-12-01'],
            ['people.member.banned', '9', 'permanent'],
        ]);
        expect(JSON.stringify(inserts())).not.toMatch(/griefing|second/);
    });

    it('a bulk act says how many it changed, never who', async () => {
        await recordConsoleChange(ORG, 5, 'admin:bulk_promote_users', { targetUserIds: [3, 4, 6] }, { updated: 3, total: 3, skipped: 0, capExceeded: 0 });
        expect(inserts()[0]).toMatchObject({ action: 'people.members.promoted', target_kind: null, detail: '3 members' });
    });

    it('a bulk act counts what the handler changed, not the ids it was sent; one that changed nobody files nothing', async () => {
        // The member cap refused all three (bulkPromoteUsersToMember): nobody was promoted.
        await recordConsoleChange(ORG, 5, 'admin:bulk_promote_users', { targetUserIds: [3, 4, 6] }, { updated: 0, total: 3, skipped: 0, capExceeded: 3 });
        await recordConsoleChange(ORG, 5, 'admin:bulk_demote_to_client', { targetUserIds: [3, 4, 6] }, { updated: 0, total: 3, skipped: 3 });
        expect(inserts()).toEqual([]);
        await recordConsoleChange(ORG, 5, 'admin:bulk_update_user_clearances', { targetUserIds: [3, 4, 6] }, { updated: 1, total: 3 });
        await recordConsoleChange(ORG, 5, 'admin:bulk_set_vip', { targetUserIds: [3, 4, 6] }, { updated: 2, total: 3, skipped: 1 });
        // An answer that does not say how many carries no count.
        await recordConsoleChange(ORG, 5, 'admin:bulk_assign_unit', { targetUserIds: [3, 4, 6] }, undefined);
        expect(inserts().map((r) => [r.action, r.detail])).toEqual([
            ['people.members.clearance_changed', '1 member'],
            ['people.members.updated', '2 members'],
            ['people.members.updated', null],
        ]);
    });

    it('a bulk clearance save whose members were written only in part still files its line, counting the members written', async () => {
        // A level that landed beside a failed marker write is not counted in `updated`; `changed` says the members written to.
        await recordConsoleChange(ORG, 5, 'admin:bulk_update_user_clearances', { targetUserIds: [3, 4] }, { updated: 0, total: 2, changed: 2 });
        await recordConsoleChange(ORG, 5, 'admin:bulk_update_user_clearances', { targetUserIds: [3, 4, 6] }, { updated: 1, total: 3, changed: 2 });
        expect(inserts().map((r) => [r.action, r.detail])).toEqual([
            ['people.members.clearance_changed', '2 members'],
            ['people.members.clearance_changed', '2 members'],
        ]);
    });

    it("the record's clearance save that wrote and then failed files the member's line (the dispatcher's catch passes {})", async () => {
        await recordConsoleChange(ORG, 5, 'admin:update_user_clearance', { targetUserId: 9 }, {});
        expect(inserts()).toEqual([expect.objectContaining({ action: 'people.member.clearance_changed', target_kind: 'member', target_id: '9' })]);
    });

    it('a credential import that only added rows files its line; one that saved no row files nothing', async () => {
        // The real import: three new certifications answer { inserted: 3, updated: 0 } (its updated counts existing rows changed).
        const { bulkUpsertAchievements } = await import('../lib/db/system');
        const items = [{ name: 'Pilot I' }, { name: 'Pilot II' }, { name: 'Medic I' }];
        const result = await bulkUpsertAchievements('certifications', items, ORG, 0, 50);
        expect(result).toMatchObject({ processed: 3, inserted: 3, updated: 0, errors: [] });
        h.calls = [];
        await recordConsoleChange(ORG, 5, 'admin:bulk_import_certifications', { items, offset: 0, limit: 50 }, result);
        await recordConsoleChange(ORG, 5, 'admin:bulk_import_commendations', {}, { processed: 2, total: 2, nextOffset: null, inserted: 1, updated: 0, errors: [] });
        await recordConsoleChange(ORG, 5, 'admin:bulk_import_specializations', {}, { processed: 2, total: 2, nextOffset: null, inserted: 0, updated: 2, errors: [] });
        expect(inserts().map((r) => [r.action, r.target_kind, r.detail])).toEqual([
            ['structure.credentials.imported', null, null],
            ['structure.credentials.imported', null, null],
            ['structure.credentials.imported', null, null],
        ]);
        h.calls = [];
        // Every row unchanged or refused: nothing was saved.
        await recordConsoleChange(ORG, 5, 'admin:bulk_import_certifications', {}, { processed: 3, total: 3, nextOffset: null, inserted: 0, updated: 0, errors: [{ index: 0, reason: 'x' }] });
        expect(inserts()).toEqual([]);
    });

    it('a decided appeal files no line, upheld or declined: the recused ban placer reads the log and is withheld its outcome and decider', async () => {
        await recordConsoleChange(ORG, 5, 'ban:decide_appeal', { appealId: 42, decision: 'upheld' }, { ok: true });
        await recordConsoleChange(ORG, 8, 'ban:decide_appeal', { appealId: 3, decision: 'declined', reason: 'r' }, { ok: true });
        expect(inserts()).toEqual([]);
        expect(Object.hasOwn(CONSOLE_AUDITED_ACTIONS, 'ban:decide_appeal')).toBe(false);
        expect(isAuditActionKey('people.appeal.decided')).toBe(false);
    });

    it('the partner feeds, the Health check repair and the radio settings each file their line (no target)', async () => {
        await recordConsoleChange(ORG, 5, 'intel:add_feed', { label: 'Partner', url: 'https://x.example', apiKey: 'k_SECRET' }, undefined);
        await recordConsoleChange(ORG, 5, 'intel:update_feed', { feedId: 4, updates: { label: 'P2' } }, undefined);
        await recordConsoleChange(ORG, 5, 'intel:delete_feed', { feedId: 4 }, undefined);
        await recordConsoleChange(ORG, 5, 'admin:db:repair', {}, { results: [] });
        await recordConsoleChange(ORG, 5, 'admin:update_radio_config', { provider: 'livekit' }, undefined);
        expect(inserts().map((r) => [r.action, auditAreaOf(r.action as never), r.target_kind, r.detail])).toEqual([
            ['connections.feed.added', 'connections', null, null],
            ['connections.feed.changed', 'connections', null, null],
            ['connections.feed.deleted', 'connections', null, null],
            ['people.permission_sets.repaired', 'people', null, null],
            ['connections.radio.changed', 'connections', null, null],
        ]);
        expect(JSON.stringify(inserts())).not.toMatch(/SECRET|Partner|example/);
    });

    it('no org or no member signer files nothing (never a line for every tenant)', async () => {
        await recordConsoleChange(undefined, 5, 'admin:delete_unit', { unitId: 1 }, {});
        await recordConsoleChange(ORG, undefined, 'admin:delete_unit', { unitId: 1 }, {});
        expect(inserts()).toEqual([]);
    });

    it('every listed key is in the vocabulary', () => {
        for (const spec of Object.values(CONSOLE_AUDITED_ACTIONS)) {
            expect(isAuditActionKey(spec.key)).toBe(true);
            if (spec.failedKey !== undefined) expect(isAuditActionKey(spec.failedKey)).toBe(true);
        }
    });
});

// brandingConfig is saved whole (the client sends the stored blob with its change on top), and it carries Modules › Duty shifts
// and Branding › Legal beside the name, logo and sounds: the line follows what the server's two copies say changed.
describe('a branding save files the page it changed, read from the stored blob before and after', () => {
    const blob = (value: unknown) => ({ data: value === undefined ? null : { value }, error: null });
    const save = async (before: unknown, after: unknown, payload: Record<string, unknown> = { organizationId: ORG, userId: 5, ...(after as object) }) => {
        h.blobs = [blob(before), blob(after)];
        const snap = await consoleAuditBefore(ORG, 'admin:update_branding_config');
        await recordConsoleChange(ORG, 5, 'admin:update_branding_config', payload, undefined, snap);
        return inserts().map((r) => [r.action, auditAreaOf(r.action as never)]);
    };
    const LOOK = { name: 'Halo', iconUrl: '', bootSoundUrl: '', themeColor: '#112233' };

    it('a duty mode flip is a Modules line, never the name, logo or sounds (the payload carries the whole blob)', async () => {
        expect(await save({ ...LOOK, dutyMode: 'availability' }, { ...LOOK, dutyMode: 'elements' }, { ...LOOK, dutyMode: 'elements' }))
            .toEqual([['modules.duty.changed', 'modules']]);
    });

    it('the quiet time is a Modules line too', async () => {
        expect(await save({ ...LOOK, dutyTimeoutMinutes: 30 }, { ...LOOK, dutyTimeoutMinutes: 45 })).toEqual([['modules.duty.changed', 'modules']]);
    });

    it('the terms are a Branding legal line', async () => {
        expect(await save({ ...LOOK, termsOfService: '<p>a</p>' }, { ...LOOK, termsOfService: '<p>b</p>' })).toEqual([['public_face.legal.changed', 'public_face']]);
    });

    it('the name, a logo or a sound is the branding line; absent, null and empty read the same', async () => {
        expect(await save({ name: 'Halo', iconUrl: undefined, eamSoundUrl: null }, { name: 'Halo Two', iconUrl: '', eamSoundUrl: '' }))
            .toEqual([['public_face.branding.changed', 'public_face']]);
    });

    it('one save that changed two pages files a line for each; one that changed nothing files none', async () => {
        expect(await save({ ...LOOK, dutyMode: 'off' }, { ...LOOK, name: 'Other', dutyMode: 'watches' }))
            .toEqual([['public_face.branding.changed', 'public_face'], ['modules.duty.changed', 'modules']]);
        h.calls = [];
        expect(await save({ ...LOOK, dutyMode: 'off', iconUrl: undefined }, { ...LOOK, dutyMode: 'off', iconUrl: '' })).toEqual([]);
    });

    it('a field the save re-normalised, but the page sent back as stored, is no change of the page (the terms re-sanitised on a duty flip)', async () => {
        const STORED = '<p><a href="https://x.example/t?a=1&amp;b=2">Rules</a></p>';
        const AGAIN = '<p><a href="https://x.example/t?a=1&amp;amp;b=2">Rules</a></p>';
        expect(await save({ ...LOOK, dutyMode: 'off', termsOfService: STORED }, { ...LOOK, dutyMode: 'elements', termsOfService: AGAIN },
            { ...LOOK, dutyMode: 'elements', termsOfService: STORED })).toEqual([['modules.duty.changed', 'modules']]);
        h.calls = [];
        // A legacy colour the boundary re-wrote, sent back as stored: nothing the page changed.
        expect(await save({ ...LOOK, themeColor: 'ABC' }, { ...LOOK, themeColor: '#aabbcc' }, { ...LOOK, themeColor: 'ABC' })).toEqual([]);
        h.calls = [];
        // A page that sent a change the boundary threw away changed nothing stored.
        expect(await save({ ...LOOK, dutyMode: 'off' }, { ...LOOK, dutyMode: 'off' }, { ...LOOK, dutyMode: 'junk' })).toEqual([]);
    });

    it('an org with no stored blob yet reads as empty', async () => {
        expect(await save(undefined, { dutyMode: 'elements' })).toEqual([['modules.duty.changed', 'modules']]);
    });

    it("reads the org's one row, the value alone", async () => {
        await save(LOOK, { ...LOOK, name: 'X' });
        const reads = h.calls.filter((c) => c.table === 'settings');
        expect(reads).toHaveLength(2);
        for (const c of reads) {
            expect(c.args[0]).toBe('value');
            expect(c.chain).toEqual([['eq', ['organization_id', ORG]], ['eq', ['key', 'brandingConfig']]]);
        }
    });

    it('a read before or after that failed files no line (never one in the wrong words), and never throws', async () => {
        h.blobs = [{ data: null, error: { code: '57014', message: 'timeout' } }];
        const snap = await consoleAuditBefore(ORG, 'admin:update_branding_config');
        expect(snap).toBeNull();
        await recordConsoleChange(ORG, 5, 'admin:update_branding_config', {}, undefined, snap);
        h.blobs = [blob(LOOK), { data: null, error: { code: '57014', message: 'timeout' } }];
        await recordConsoleChange(ORG, 5, 'admin:update_branding_config', {}, undefined, await consoleAuditBefore(ORG, 'admin:update_branding_config'));
        // A caller that took no read before cannot tell either.
        h.blobs = [blob({ ...LOOK, name: 'Y' })];
        await recordConsoleChange(ORG, 5, 'admin:update_branding_config', {}, undefined);
        h.fromThrows = true;
        expect(await consoleAuditBefore(ORG, 'admin:update_branding_config')).toBeNull();
        expect(inserts()).toEqual([]);
    });

    it('every other action takes no read before its handler', async () => {
        expect(await consoleAuditBefore(ORG, 'admin:delete_unit')).toBeUndefined();
        expect(await consoleAuditBefore(ORG, 'request:accept')).toBeUndefined();
        expect(await consoleAuditBefore(undefined, 'admin:update_branding_config')).toBeUndefined();
        expect(h.calls).toEqual([]);
    });
});

describe('the portal signer', () => {
    it('is the account owner only when the caller owns the org', () => {
        expect(portalSigner({ owner_id: 'u-1' }, 'u-1')).toEqual({ kind: 'account_owner' });
        expect(portalSigner({ owner_id: 'u-1' }, 'admin-9')).toEqual({ kind: 'platform' });
        expect(portalSigner({ owner_id: null }, 'u-1')).toEqual({ kind: 'platform' });
    });
});

const row = (i: number, over: Record<string, unknown> = {}) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    created_at: `2026-11-22T10:${String(59 - (i % 60)).padStart(2, '0')}:00.000Z`,
    actor_kind: 'member', actor_user_id: 5, action: 'structure.unit.added', target_kind: 'unit', target_id: String(i), detail: null,
    ...over,
});

describe('the read', () => {
    it('reads the org newest first, a page of AUDIT_PAGE, and answers lines as the vocabulary names them', async () => {
        h.rows = [row(1), row(2, { actor_kind: 'account_owner', actor_user_id: null, action: 'portal.ban.lifted', target_kind: 'member', target_id: '9' }),
            row(3, { actor_kind: 'platform', actor_user_id: null, action: 'portal.structure.repaired', target_kind: null, target_id: null, detail: null })];
        const out = await readAuditLog(ORG, undefined, {}, ADMIN);
        const call = h.calls[0];
        expect(call.table).toBe('org_audit_log');
        expect(call.args[0]).toBe('id, created_at, actor_kind, actor_user_id, action, target_kind, target_id, detail');
        expect(call.chain).toEqual([
            ['eq', ['organization_id', ORG]],
            ['order', ['created_at', { ascending: false }]],
            ['order', ['id', { ascending: false }]],
            ['limit', [AUDIT_PAGE]],
        ]);
        expect(out.lines.map((l) => [l.actor, l.action, l.area, l.target])).toEqual([
            [{ kind: 'member', memberId: 5 }, 'structure.unit.added', 'structure', { kind: 'unit', id: '1' }],
            [{ kind: 'account_owner' }, 'portal.ban.lifted', 'portal', { kind: 'member', id: '9' }],
            [{ kind: 'platform' }, 'portal.structure.repaired', 'portal', null],
        ]);
        expect(out.meta).toEqual({ cap: AUDIT_PAGE, returned: 3, saturated: false, oldestIncludedAt: h.rows[2].created_at });
        expect(out.next).toBeNull();
    });

    it('runs both filters in SQL: an area by its key prefix, a member by id, the account owner by kind', async () => {
        await readAuditLog(ORG, undefined, { area: 'people', actor: 7 }, ADMIN);
        expect(h.calls[0].chain.slice(1, 4)).toEqual([
            ['like', ['action', 'people.%']],
            ['eq', ['actor_kind', 'member']],
            ['eq', ['actor_user_id', 7]],
        ]);
        h.calls = [];
        await readAuditLog(ORG, undefined, { actor: 'account_owner' }, ADMIN);
        expect(h.calls[0].chain[1]).toEqual(['eq', ['actor_kind', 'account_owner']]);
    });

    it('a full page carries the cursor, and the next page reads strictly after it', async () => {
        h.rows = Array.from({ length: AUDIT_PAGE }, (_, i) => row(i + 1));
        const out = await readAuditLog(ORG, undefined, {}, ADMIN);
        const last = h.rows[AUDIT_PAGE - 1];
        expect(out.meta.saturated).toBe(true);
        expect(out.next).toBe(encodeKeyset({ at: last.created_at as string, id: last.id as string }));
        h.calls = [];
        h.rows = [];
        await readAuditLog(ORG, out.next, {}, ADMIN);
        expect(h.calls[0].chain[1]).toEqual(['or', [`created_at.lt."${last.created_at}",and(created_at.eq."${last.created_at}",id.lt."${last.id}")`]]);
    });

    it('a line this build cannot read is left out, never drawn as another', async () => {
        h.rows = [row(1, { action: 'retired.thing.done' }), row(2, { actor_kind: 'member', actor_user_id: null }), row(3)];
        const out = await readAuditLog(ORG, undefined, {}, ADMIN);
        expect(out.lines.map((l) => l.target?.id)).toEqual(['3']);
    });

    it('a failed read throws (never an empty log); no org throws; a bad cursor throws', async () => {
        h.selectError = { code: '57014', message: 'timeout' };
        await expect(readAuditLog(ORG, undefined, {}, ADMIN)).rejects.toThrow('Could not read the audit log.');
        await expect(readAuditLog('', undefined, {}, ADMIN)).rejects.toThrow('organizationId is required');
        await expect(readAuditLog(ORG, 'not-a-cursor', {}, ADMIN)).rejects.toThrow('out of date');
    });

    // A ban's lines go to the ban desk alone: admin:audit:view may sit on an office or a set of its own, while every ban read
    // sits on admin:user:ban, which no office confers. Left out in SQL, so the meta counts what this reader was handed.
    it("a reader off the ban desk is handed no ban line, in SQL, and the meta counts the rows they were handed", async () => {
        const rows = [
            row(1),
            row(2, { action: 'people.member.banned', target_kind: 'member', target_id: '42', detail: 'until 2026-12-01' }),
            row(3, { action: 'people.ban.lifted', target_kind: 'member', target_id: '42' }),
            row(4, { actor_kind: 'account_owner', actor_user_id: null, action: 'portal.ban.lifted', target_kind: 'member', target_id: '9' }),
        ];
        h.rows = rows;
        const auditor = await readAuditLog(ORG, undefined, {}, { permissions: ['admin:audit:view'] });
        expect(h.calls[0].chain).toContainEqual(['not', ['action', 'in', OFF_EVERY_DESK]]);
        // The portal's lift stays before every reader of the log.
        expect(auditor.lines.map((l) => l.action)).toEqual(['structure.unit.added', 'portal.ban.lifted']);
        expect(auditor.meta.returned).toBe(2);
        h.calls = [];
        const desk = await readAuditLog(ORG, undefined, { area: 'people' }, ADMIN);
        expect(h.calls[0].chain.some(([m]) => m === 'not')).toBe(false);
        expect(desk.lines.map((l) => l.action)).toEqual(rows.map((r) => r.action));
        h.calls = [];
        // No permissions at all is a reader off every desk, never one on it.
        await readAuditLog(ORG, undefined, {}, { permissions: undefined });
        expect(h.calls[0].chain).toContainEqual(['not', ['action', 'in', OFF_EVERY_DESK]]);
    });

    // A clearance change's lines go to those who set clearances: the act changes a member's level or caveats, another
    // member's caveats leave the roster only for admin:user:manage_clearance, and no office confers it.
    it('a reader who cannot set clearances is handed no clearance line, in SQL; one who can is', async () => {
        h.rows = [
            row(1),
            row(2, { action: 'people.member.clearance_changed', target_kind: 'member', target_id: '42' }),
            row(3, { action: 'people.members.clearance_changed', target_kind: null, target_id: null, detail: '3 members' }),
            row(4, { action: 'people.member.banned', target_kind: 'member', target_id: '7', detail: 'permanent' }),
        ];
        const banDesk = await readAuditLog(ORG, undefined, {}, { permissions: ['admin:audit:view', 'admin:user:ban'] });
        expect(h.calls[0].chain).toContainEqual(['not', ['action', 'in', '("people.member.clearance_changed","people.members.clearance_changed")']]);
        expect(banDesk.lines.map((l) => l.action)).toEqual(['structure.unit.added', 'people.member.banned']);
        expect(banDesk.meta.returned).toBe(2);
        h.calls = [];
        const clearanceDesk = await readAuditLog(ORG, undefined, {}, { permissions: ['admin:audit:view', 'admin:user:manage_clearance'] });
        expect(h.calls[0].chain).toContainEqual(['not', ['action', 'in', '("people.member.banned","people.ban.lifted")']]);
        expect(clearanceDesk.lines.map((l) => [l.action, l.target])).toEqual([
            ['structure.unit.added', { kind: 'unit', id: '1' }],
            ['people.member.clearance_changed', { kind: 'member', id: '42' }],
            ['people.members.clearance_changed', null],
        ]);
    });

    it('every clearance act the console files sits behind admin:user:manage_clearance, which no office confers', () => {
        expect(NEVER_OFFICE_GRANTABLE).toContain('admin:user:manage_clearance');
        const behindClearance = AUDIT_LINES_BEHIND.find((b) => b.permission === 'admin:user:manage_clearance')!.keys;
        for (const action of ['admin:update_user_clearance', 'admin:bulk_update_user_clearances']) {
            expect(behindClearance, action).toContain(CONSOLE_AUDITED_ACTIONS[action].key);
        }
        expect(auditKeysWithheldFrom(['admin:audit:view', 'admin:user:manage_clearance'])).toEqual(['people.member.banned', 'people.ban.lifted']);
    });

    it('every ban act the console files sits behind admin:user:ban, which no office confers; the portal lift alone does not', () => {
        expect(NEVER_OFFICE_GRANTABLE).toContain('admin:user:ban');
        expect(NEVER_OFFICE_GRANTABLE).not.toContain('admin:audit:view');
        const behindBan = AUDIT_LINES_BEHIND.find((b) => b.permission === 'admin:user:ban')!.keys;
        for (const [action, spec] of Object.entries(CONSOLE_AUDITED_ACTIONS)) {
            if (action.startsWith('ban:')) expect(behindBan, action).toContain(spec.key);
        }
        expect(behindBan).not.toContain('portal.ban.lifted');
        expect(auditKeysWithheldFrom(ADMIN.permissions)).toEqual([]);
        expect(auditKeysWithheldFrom(['admin:user:ban'])).toEqual(['people.member.clearance_changed', 'people.members.clearance_changed']);
        expect(auditKeysWithheldFrom(['admin:audit:view'])).toEqual([
            'people.member.banned', 'people.ban.lifted', 'people.member.clearance_changed', 'people.members.clearance_changed',
        ]);
    });

    it('reads its filters from the query string, refusing anything else', () => {
        expect(auditFilterOf(undefined, undefined)).toEqual({});
        expect(auditFilterOf('structure', '12')).toEqual({ area: 'structure', actor: 12 });
        expect(auditFilterOf(undefined, 'owner')).toEqual({ actor: 'account_owner' });
        for (const [a, b] of [['finance', undefined], [undefined, '0'], [undefined, '1.5'], [undefined, 'x'], ['people.member', undefined]]) {
            expect(auditFilterOf(a, b)).toBe('bad');
        }
    });
});
