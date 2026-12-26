// The application file's Audit log and Notes (hr:get_application_logs -> getHRApplicationLogs).
//
// PostgREST answers an embed of `users(...)` with no `!hint` on such a table PGRST201 (more than one relationship), on
// every read. This suite answers each select as PostgREST would, judged from the generated schema (database.types.ts),
// and holds two rules.
//   - the writer embed names the user_id key, so the lines come back with their writer, not their statement author;
//   - a read that fails rejects (the file then says it could not read the log), never resolves an empty list.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const TYPES = readFileSync(new URL('../lib/database.types.ts', import.meta.url), 'utf8');

/** The relationships a generated table carries to `users`: each key's name and its columns. */
function keysToUsers(table: string): Array<{ name: string; columns: string[] }> {
    const at = TYPES.indexOf(`      ${table}: {`);
    const rel = TYPES.indexOf('Relationships: [', at);
    const end = TYPES.indexOf('        ]', rel);
    const out: Array<{ name: string; columns: string[] }> = [];
    for (const m of TYPES.slice(rel, end).matchAll(/foreignKeyName: "([^"]+)"\s+columns: \[([^\]]*)\][^}]*?referencedRelation: "users"/g)) {
        out.push({ name: m[1], columns: m[2].split(',').map((c) => c.trim().replace(/"/g, '')) });
    }
    return out;
}

const USERS: Record<number, Record<string, unknown>> = {
    5: { id: 5, name: 'Writer', avatar_url: null, role_id: 2, discord_id: '111', rsi_handle: 'WRITER' },
    9: { id: 9, name: 'Statement author', avatar_url: null, role_id: 2, discord_id: '222', rsi_handle: 'AUTHOR' },
};
const LINE = {
    id: 'log-1', application_id: 'a', user_id: 5, statement_by_user_id: 9, action_type: 'NOTE', message: 'Seen at interview',
    organization_id: 'org-1', created_at: '2026-11-27T00:00:00Z',
};

const state = { failNext: false, selects: [] as string[] };

/** PostgREST's answer to a select on hr_application_logs: PGRST201 for an ambiguous embed, PGRST200 for an unknown key. */
function answer(select: string): { data: unknown; error: unknown } {
    if (state.failNext) return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    const embed = /user:users(?:!([a-z_]+))?\(/.exec(select);
    const keys = keysToUsers('hr_application_logs');
    if (!embed) return { data: [{ ...LINE }], error: null };
    const hint = embed[1];
    if (!hint && keys.length > 1) return { data: null, error: { code: 'PGRST201', message: 'more than one relationship' } };
    const key = hint ? keys.find((k) => k.name === hint) : keys[0];
    if (!key) return { data: null, error: { code: 'PGRST200', message: 'no relationship' } };
    const id = (LINE as Record<string, unknown>)[key.columns[key.columns.length - 1]] as number;
    return { data: [{ ...LINE, user: USERS[id] ?? null }], error: null };
}

vi.mock('../lib/db/common', async (o) => {
    const actual = await o() as Record<string, unknown>;
    const builder = (table: string) => {
        let select = '';
        let head = false;
        const b: Record<string, unknown> = {
            select: (s: string, opts?: { head?: boolean }) => {
                select = s;
                head = !!opts?.head;
                if (table === 'hr_application_logs') state.selects.push(s);
                return b;
            },
            eq: () => b, order: () => b, limit: () => b,
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
                try {
                    return res(head ? { count: 1, error: null, data: null } : answer(select));
                } catch (e) {
                    return rej ? rej(e) : Promise.reject(e);
                }
            },
        };
        return b;
    };
    return { ...actual, supabase: { from: (t: string) => builder(t) } };
});

const { getHRApplicationLogs } = await import('../lib/db/hr');
const APP = '00000000-0000-4000-8000-000000000001';

beforeEach(() => {
    state.failNext = false;
    state.selects.length = 0;
});

describe("the application file's log read", () => {
    it('the table holds more than one key to users, so an unhinted embed is refused', () => {
        expect(keysToUsers('hr_application_logs').length).toBeGreaterThan(1);
        expect(answer('id, user:users(id, name)').error).toMatchObject({ code: 'PGRST201' });
    });

    it('reads the lines with their writer, through the user_id key', async () => {
        const rows = await getHRApplicationLogs(APP, 'org-1');
        expect(state.selects).toHaveLength(1);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: 'log-1', userId: 5, actionType: 'NOTE', message: 'Seen at interview' });
        expect(rows[0].user).toMatchObject({ id: 5, name: 'Writer' });
    });

    it('a read that fails rejects, never answers an empty log', async () => {
        state.failNext = true;
        await expect(getHRApplicationLogs(APP, 'org-1')).rejects.toThrow('getHRApplicationLogs: the log read failed');
    });

    it('the rejection carries no database words to the caller', async () => {
        state.failNext = true;
        const err = await getHRApplicationLogs(APP, 'org-1').then(() => null, (e: unknown) => e as Error);
        expect(err).toBeInstanceOf(Error);
        expect(String(err?.message)).not.toMatch(/statement timeout|57014|PGRST/);
    });
});
