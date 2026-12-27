// NOBODY CAN GET A SESSION ON A ROW CARRYING A DISCORD ID THEY TYPED. The real sign-in actions, the real session tokens and the real
// recruitment writers over one row store; Discord's answer is the only stand-in on the identity path, because Discord is what proves it.
//
// The walk (each one exercised below, the last block a tripwire on anything new):
//   - users.discord_id has ONE writer: createUser, at creation, reached only from auth:finalize_setup, whose id must match a
//     server-signed token that only auth:discord_callback mints, from Discord's own /users/@me answer.
//   - No update path names the column: admin:update_user's allowlist, the Discord sync, reactivation (name and avatar only).
//   - hr:add_applicant's discordId lands on hr_applications.applicant_discord_id and nowhere else; a hire promotes an EXISTING
//     row found by RSI handle and writes its role. Nothing reads applicant_discord_id into users. There is no user import,
//     merge or restore action; org transfer moves organizations.owner_id, a portal identity.
//   - signToken has three call sites, all in api/actions/auth.ts, each for a row found or created from Discord's id.
//
// Mutation-proved: finalize_setup's token check removed (typed id, forged token); the callback taking the id from its payload
// (the payload case); createUser's row taking a second id field; updateUser given discord_id in its allowlist; addApplicant
// inserting a user row; a new signToken or createUser call site (the tripwire).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
// The org is live here (finalize and the callback ask its status: a suspended org takes no member).
vi.mock('../lib/db/organizations', async (o) => ({ ...(await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()), getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }) }));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));
vi.mock('../lib/rsi', async (o) => ({ ...(await o<Record<string, unknown>>()), verifyRsiHandle: async () => true }));

const discordAnswer = vi.hoisted(() => ({ id: '' }));
vi.mock('../lib/discord', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    exchangeCodeForToken: async () => ({ access_token: 'at' }),
    getDiscordUser: async () => ({ id: discordAnswer.id, username: 'someone', global_name: 'Someone' }),
    buildGlobalAvatarUrl: () => 'https://cdn.example/avatar.png',
}));

const { W, ORG, U, A, ROLE, VAC, STAGE, resetRecruitment, application } = await import('./fixtures/recruitmentWorld');
const { refusal, OTHER_ORG } = await import('./fixtures/peopleOpsCaseWorld');
const { authActions } = await import('../api/actions/auth');
const { verifyToken, issueRsiVerification } = await import('../lib/auth');

const H = await import('../lib/db/hrRecruitment');
const users = await import('../lib/db/users');

const OWNER = '111111111111111111';
const OFFICER = '222222222222222222';
const REDIRECT = 'https://acme.myrsi.org';
const recruiter = { userId: U.owner, permissions: ['hr:recruiter'] };

const madeCase = () => W.db.tables.hr_applications.at(-1)!;
const userRows = () => JSON.parse(JSON.stringify(W.db.tables.users)) as Array<Record<string, unknown>>;
/** Every Discord id on every member row, in id order: "nothing moved" for the one column this file is about. */
const discordIds = () => userRows().map((u) => `${u.id}:${u.discord_id}`).sort();

const callback = (over: Record<string, unknown> = {}) =>
    authActions['auth:discord_callback']({ code: 'oauth-code', redirectUri: REDIRECT, organizationId: ORG, ...over } as never) as Promise<Record<string, any>>;
const finalize = (over: Record<string, unknown>) =>
    authActions['auth:finalize_setup']({ rsiHandle: 'NewPilot', name: 'New', avatarUrl: 'https://cdn.example/a.png', organizationId: ORG, ...over } as never) as Promise<Record<string, any>>;

const BORN = '2026-01-01T00:00:00+00:00';
const addRow = (id: number, over: Record<string, unknown>) => {
    W.db.tables.users.push({
        id, organization_id: ORG, name: `Member ${id}`, display_name: null, role_id: ROLE.member, unit_id: null, departed_at: null,
        departed_by_id: null, departed_reason: null, deleted_at: null, rsi_handle: `handle${id}`, discord_id: `d${id}`, created_at: BORN, ...over,
    });
};

beforeEach(() => {
    resetRecruitment();
    W.db.ignoreEmbeds = true;
    W.db.tables.platform_banned_discord_ids = [];
    W.db.tables.security_clearances = [];
    W.db.tables.service_requests = [];
    W.db.tables.organizations = [{ id: ORG, slug: 'acme', member_count: 0 }];
    W.db.tables.member_profiles = [];
    // Sign-up takes the handle's short lease: the world's database grants it.
    const rpc = W.db.rpc;
    W.db.rpc = async (fn, args) => (fn === 'try_acquire_cron_lock' ? { data: true, error: null } : rpc(fn, args));
    discordAnswer.id = OFFICER;
});
describe('signing in: the only way to a session, and Discord decides the id', () => {
    it('a stranger who types the owner\'s id at finalize with no token: refused, no row, no session', async () => {
        const before = userRows().length;
        await expect(finalize({ discordId: OWNER })).rejects.toThrow(/verification session/);
        expect(userRows()).toHaveLength(before);
    });

    it('the officer\'s real token (their own OAuth) cannot finalize the owner\'s id', async () => {
        const started = await callback();
        expect(started.isNewUser).toBe(true);
        const before = userRows().length;
        await expect(finalize({ discordId: OWNER, rsiCodeToken: started.user.rsiCodeToken })).rejects.toThrow(/verification session/);
        expect(userRows()).toHaveLength(before);
    });

    it('a discord id in the callback\'s payload is not read: the token binds Discord\'s answer', async () => {
        const started = await callback({ discordId: OWNER, id: OWNER, user: { id: OWNER } });
        expect(started.user.discordId).toBe(OFFICER);
        await expect(finalize({ discordId: OWNER, rsiCodeToken: started.user.rsiCodeToken })).rejects.toThrow(/verification session/);
    });

    it('the officer finalizing their own id gets a session on a row with their own id', async () => {
        const started = await callback();
        const made = await finalize({ discordId: OFFICER, rsiCodeToken: started.user.rsiCodeToken });
        const decoded = verifyToken(made.token);
        const row = userRows().find((u) => u.id === decoded?.userId);
        expect(row?.discord_id).toBe(OFFICER);
    });

    it('the owner\'s own OAuth makes their row: a new one, then a returning sign-in on the same row', async () => {
        discordAnswer.id = OWNER;
        const started = await callback();
        const made = await finalize({ discordId: OWNER, rsiCodeToken: started.user.rsiCodeToken });
        expect(userRows().find((u) => u.id === verifyToken(made.token)?.userId)?.discord_id).toBe(OWNER);
        const again = await callback();
        expect(verifyToken(again.token)?.userId).toBe(verifyToken(made.token)?.userId);
    });

    // One account a sign-in: a row this identity was given in THIS org since it signed in, live or deleted, ends the sign-in (a token
    // this process forgot, or a second one minted beside it). A row from before it, or another org's, is none of it. Mutants:
    // createUser's read removed; live rows only; any org; no time bound.
    it('an identity given a row in this org since it signed in is not made a second one', async () => {
        for (const over of [{}, { deleted_at: '2026-09-01T00:00:00.000Z', departed_at: '2026-09-01T00:00:00.000Z' }]) {
            const started = await callback();
            addRow(921, { discord_id: OFFICER, created_at: new Date().toISOString(), ...over });
            const before = userRows().length;
            await expect(finalize({ discordId: OFFICER, rsiCodeToken: started.user.rsiCodeToken })).rejects.toThrow(/already have an account/);
            expect(userRows()).toHaveLength(before);
            W.db.tables.users = W.db.tables.users.filter((u) => u.id !== 921);
        }
        const started = await callback();
        addRow(922, { discord_id: OFFICER, organization_id: OTHER_ORG, created_at: new Date().toISOString() });
        addRow(923, { discord_id: OFFICER, created_at: '2026-01-01T00:00:00.000Z', deleted_at: '2026-02-01T00:00:00.000Z' });
        expect((await finalize({ discordId: OFFICER, rsiCodeToken: started.user.rsiCodeToken })).token).toBeTruthy();
    });

    it('a token minted for the owner\'s id is not a session, and a session is never minted from one', async () => {
        const { token } = issueRsiVerification(OWNER, ORG);
        expect(verifyToken(token)).toBeNull();
    });
});

describe('an officer typing the owner\'s id into the org\'s own tools', () => {
    it('hr:add_applicant: the id lands on the case and nowhere else', async () => {
        const before = discordIds();
        await H.addApplicant(ORG, recruiter, { name: 'Vex', rsiHandle: 'NewPilot', source: 'walk_in', discordId: OWNER });
        expect(madeCase().applicant_discord_id).toBe(OWNER);
        expect(discordIds()).toEqual(before);
    });

    it('the applicant\'s own handle, already a member: their row\'s id wins over the typed one', async () => {
        const before = discordIds();
        await H.addApplicant(ORG, recruiter, { name: 'Vex', rsiHandle: `handle${A.client2}`, source: 'discord', discordId: OWNER });
        expect(madeCase().linked_user_id).toBe(A.client2);
        expect(madeCase().applicant_discord_id).toBe(`d${A.client2}`);
        expect(discordIds()).toEqual(before);
    });

    it('a hire promotes the linked row and never writes its id, and makes no row for a prospect', async () => {
        const CASE = '00000000-0000-4000-8000-000000001901';
        application(CASE, A.client, { applicant_discord_id: OWNER, stage_id: STAGE.decided, vacancy_id: VAC.open });
        const before = discordIds();
        await H.acceptApplication(ORG, recruiter, { caseId: CASE });
        expect(discordIds()).toEqual(before);

        const prospect = await H.addApplicant(ORG, recruiter, { name: 'Vex', rsiHandle: 'NoRowYet', source: 'walk_in', discordId: OWNER });
        const rowsBefore = userRows().length;
        await refusal(H.acceptApplication(ORG, recruiter, { caseId: prospect.caseId }));
        expect(userRows()).toHaveLength(rowsBefore);
        expect(discordIds()).toEqual(before);
    });

    it('admin:update_user\'s writer: a discord id in the patch is not an editable column', async () => {
        const before = discordIds();
        await users.updateUser(A.client2, { discordId: OWNER, discord_id: OWNER } as never, ORG, { id: U.owner, organizationId: ORG } as never);
        expect(discordIds()).toEqual(before);
    });
});

// A TRIPWIRE, not a behaviour test: the cases above prove the paths that exist today, and this names the day a new one
// appears. It walks the syntax tree, so a type annotation or a comment does not count and a new object literal does.
describe('no new path: every writer of the column and every signing site', () => {
    const ROOTS = ['lib', 'api', 'server.ts'];
    const sourceFiles = (path: string): string[] => {
        if (statSync(path).isFile()) return path.endsWith('.ts') ? [path] : [];
        return readdirSync(path).flatMap((name) => sourceFiles(join(path, name)));
    };
    const forEachNode = (file: string, text: string, visit: (n: ts.Node) => void) => {
        const walk = (n: ts.Node): void => { visit(n); ts.forEachChild(n, walk); };
        walk(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
    };
    const tally = (needle: string, match: (n: ts.Node) => boolean): Record<string, number> => {
        const found: Record<string, number> = {};
        for (const file of ROOTS.flatMap(sourceFiles)) {
            const text = readFileSync(file, 'utf8');
            if (!text.includes(needle)) continue;
            forEachNode(file, text, (n) => { if (match(n)) found[file.replace(/\\/g, '/')] = (found[file.replace(/\\/g, '/')] ?? 0) + 1; });
        }
        return found;
    };
    const callsOf = (name: string) => (n: ts.Node) =>
        ts.isCallExpression(n) && (ts.isIdentifier(n.expression) ? n.expression.text === name : ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === name);

    it('signToken: three sites, all in api/actions/auth.ts', { timeout: timeBudget(30_000) }, () => {
        expect(tally('signToken', callsOf('signToken'))).toEqual({ 'api/actions/auth.ts': 3 });
    });

    it('createUser: one caller, auth:finalize_setup', { timeout: timeBudget(30_000) }, () => {
        expect(tally('createUser', callsOf('createUser'))).toEqual({ 'api/actions/auth.ts': 1 });
    });

    it('the RSI code token: minted at one site, the OAuth callback', { timeout: timeBudget(30_000) }, () => {
        expect(tally('issueRsiVerification', callsOf('issueRsiVerification'))).toEqual({ 'api/actions/auth.ts': 1 });
    });

    it('`discord_id` is written in four object literals: createUser\'s row, two ban tables and the block of a self-hosted org, none of them users', { timeout: timeBudget(30_000) }, () => {
        const literal = (n: ts.Node) =>
            (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) && n.name.text === 'discord_id'
            && ts.isObjectLiteralExpression(n.parent);
        // lib/orgImport/run.ts: who was ticked for the import, handed to the database's own function, which compares it with the row of the file.
        expect(tally('discord_id', literal)).toEqual({ 'lib/db/users.ts': 1, 'lib/db/bans.ts': 1, 'lib/db/system.ts': 1, 'lib/orgImport/run.ts': 1 });
    });

    it('nothing assigns the column by property', { timeout: timeBudget(30_000) }, () => {
        const assigned = (n: ts.Node) => {
            if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
            const left = n.left;
            return (ts.isPropertyAccessExpression(left) && left.name.text === 'discord_id')
                || (ts.isElementAccessExpression(left) && ts.isStringLiteral(left.argumentExpression) && left.argumentExpression.text === 'discord_id');
        };
        expect(tally('discord_id', assigned)).toEqual({});
    });
});
