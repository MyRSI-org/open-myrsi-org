import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// The member read a session makes, on a fake PostgREST: the row read by its number is the member only when its RAW created_at
// names the instant the token was signed with. A row the token was not signed for answers nobody and says the number is held;
// a row with no created_at answers nobody (the mapper's stand-in time is never compared); a binding that is not a time reads
// nothing.
//
// A token signed before tokens carried the time (v15's) hands its issue time instead (`bornBy`, lib/auth.ts tokenMemberBinding):
// the member is the row made no later than that, so a number a restore handed on (a row made after the token) is nobody's.
//
// Mutation-proved: the comparison dropped from getUserById (the restored number opens Y); compared against the mapped createdAt
// (the missing created_at case goes red only with the stand-in removed, so the raw row is pinned here); a v15 binding read by
// number alone, in getUserById or in liveMemberRoleId (the newer row opens).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const Y_BORN = '2026-11-28T09:00:00.222222+00:00';

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});

const { getUserById, liveMemberRoleId } = await import('../lib/db/users');

beforeEach(() => {
    h.fake.reset();
    h.fake.tables = {
        roles: [{ id: 2, organization_id: ORG, name: 'Member', is_system: true }],
        users: [{
            id: 5, organization_id: ORG, created_at: Y_BORN, name: 'Y', discord_id: '300000000000000003', role_id: 2, tokens_valid_from: null,
            deleted_at: null, departed_at: null, role: { id: 2, name: 'Member', role_permissions: [{ permission: { name: 'request:accept' } }] },
        }],
        settings: [],
    };
});

const usersReads = () => h.fake.calls.filter((c) => c.table === 'users').length;

describe('getUserById with the session\'s binding', () => {
    it('the row the token was signed for is the member, the instant compared whatever its spelling', async () => {
        expect((await getUserById(5, undefined, false, { memberCreatedAt: Y_BORN }))?.id).toBe(5);
        expect((await getUserById(5, undefined, false, { memberCreatedAt: '2026-11-28T11:00:00.222222+02:00' }))?.id).toBe(5);
    });

    it('a token signed for another row with this number (X, before the restore) finds nobody, and says the number is held', async () => {
        const binding: { memberCreatedAt: unknown; heldByAnother?: boolean } = { memberCreatedAt: '2026-11-20T10:00:00.111111+00:00' };
        expect(await getUserById(5, undefined, false, binding)).toBeNull();
        expect(binding.heldByAnother).toBe(true);
        // One microsecond apart is another row.
        expect(await getUserById(5, undefined, false, { memberCreatedAt: '2026-11-28T09:00:00.222223+00:00' })).toBeNull();
    });

    it('nobody holds the number: null, and nothing said of a holder', async () => {
        const binding: { memberCreatedAt: unknown; heldByAnother?: boolean } = { memberCreatedAt: Y_BORN };
        expect(await getUserById(6, undefined, false, binding)).toBeNull();
        expect(binding.heldByAnother).toBeUndefined();
    });

    it('a row whose created_at is missing is nobody\'s (the mapper\'s stand-in time is never compared)', async () => {
        delete (h.fake.tables.users[0] as Record<string, unknown>).created_at;
        expect(await getUserById(5, undefined, false, { memberCreatedAt: new Date().toISOString() })).toBeNull();
    });

    it('a binding that is not a time reads nothing and finds nobody', async () => {
        for (const memberCreatedAt of [undefined, null, '', 'not a time', 42]) {
            expect(await getUserById(5, undefined, false, { memberCreatedAt })).toBeNull();
        }
        expect(usersReads()).toBe(0);
    });

    it('every other caller reads by number as before', async () => {
        expect((await getUserById(5))?.id).toBe(5);
    });
});

describe('a v15 token\'s binding: a row made no later than the token was issued', () => {
    it('the row made before the issue is the member; a row made after it (a number a restore handed on) is nobody, and held', async () => {
        expect((await getUserById(5, undefined, false, { bornBy: '2026-11-28T10:00:00.000Z' }))?.id).toBe(5);
        // The same instant is the member; a microsecond before the row was made is not.
        expect((await getUserById(5, undefined, false, { bornBy: '2026-11-28T09:00:00.222222+00:00' }))?.id).toBe(5);
        const binding: { bornBy: unknown; heldByAnother?: boolean } = { bornBy: '2026-11-28T09:00:00.222221+00:00' };
        expect(await getUserById(5, undefined, false, binding)).toBeNull();
        expect(binding.heldByAnother).toBe(true);
    });

    it('a v15 binding that is not a time, and an empty one, read nothing', async () => {
        for (const bornBy of [undefined, null, '', 'not a time']) {
            expect(await getUserById(5, undefined, false, { bornBy })).toBeNull();
            expect(await liveMemberRoleId(5, { bornBy })).toBeNull();
        }
        expect(usersReads()).toBe(0);
    });

    it('the maintenance pass\'s read asks for the row by number and made no later than the issue', async () => {
        expect(await liveMemberRoleId(5, { bornBy: '2026-11-28T10:00:00.000Z' })).toBe(2);
        const read = h.fake.calls.filter((c) => c.table === 'users').at(-1);
        expect(read?.filters).toContainEqual(['lte', 'created_at', '2026-11-28T10:00:00.000Z']);
        expect(await liveMemberRoleId(5, { bornBy: '2026-11-28T08:00:00.000Z' })).toBeNull();
    });
});

// The tripwire: the binding is users.created_at, so a writer of that column could void every session of a member or make a
// token match a row it was not signed for. No writer names it: every users insert, update and upsert in the server is read
// here, an object written out must not carry created_at, and one built elsewhere (a variable, a spread, a computed key) is
// counted per file, each read by hand once: a NEW one fails until it is. A migration that sets it fails too.
describe('nothing writes users.created_at', () => {
    it('every users writer, the ones built elsewhere counted', { timeout: timeBudget(30_000) }, () => {
        const files: string[] = ['server.ts'];
        const walk = (dir: string) => {
            for (const f of readdirSync(dir)) {
                const at = `${dir}/${f}`;
                if (statSync(at).isDirectory()) walk(at); else if (f.endsWith('.ts') && !f.endsWith('.d.ts')) files.push(at);
            }
        };
        walk('api');
        walk('lib');
        const named: string[] = [];
        const opaque: Record<string, number> = {};
        for (const file of files) {
            const src = readFileSync(file, 'utf8');
            if (!src.includes("'users'")) continue;
            const visit = (n: ts.Node) => {
                if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['insert', 'update', 'upsert'].includes(n.expression.name.text)) {
                    let r: ts.Node | null = n.expression.expression;
                    let users = false;
                    while (r) {
                        if (ts.isCallExpression(r) && ts.isPropertyAccessExpression(r.expression) && r.expression.name.text === 'from'
                            && r.arguments[0] && ts.isStringLiteral(r.arguments[0]) && r.arguments[0].text === 'users') { users = true; break; }
                        r = ts.isCallExpression(r) ? r.expression : ts.isPropertyAccessExpression(r) ? r.expression : null;
                    }
                    if (users) {
                        const arg = n.arguments[0];
                        const objects = arg && ts.isArrayLiteralExpression(arg) ? [...arg.elements] : arg ? [arg] : [];
                        for (const o of objects) {
                            if (!ts.isObjectLiteralExpression(o)) { opaque[file] = (opaque[file] ?? 0) + 1; continue; }
                            for (const p of o.properties) {
                                const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
                                if (name === null) opaque[file] = (opaque[file] ?? 0) + 1;
                                else if (name === 'created_at') named.push(file);
                            }
                        }
                    }
                }
                ts.forEachChild(n, visit);
            };
            visit(ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true));
        }
        expect(named).toEqual([]);
        expect(opaque).toEqual({
            'lib/db/hirePromote.ts': 1,
            'lib/db/structure.ts': 1,
            'lib/db/uplift/steps/peopleOps.ts': 1,
            'lib/db/users.ts': 11,
        });
    });
});
