// The week's parity suites share this: the viewers, a window, fixture adapters for the shell's rules, and a recording fake
// of the Supabase client.

import type { WeekKind, WeekRow, WeekScope } from '../../lib/week/kinds';
import type { WeekAdapter, WeekKindRead, WeekPart, WeekReadArgs, WeekWindow } from '../../lib/db/week/registry';
import { WEEK_KINDS } from '../../lib/week/kinds';

// A uuid, as an org's id is (the Marketplace's side filters refuse any other shape).
export const ORG = '0e0e0e0e-0000-4000-8000-00000000000e';
export const CLIENT_ROLE_ID = 1;
/** Monday 23 November 2026 00:00 UTC to the next Monday; NOW is the Wednesday noon inside it. */
export const WINDOW: WeekWindow = {
    zone: 'UTC', from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z',
    startsMs: Date.parse('2026-11-23T00:00:00.000Z'), endsMs: Date.parse('2026-11-30T00:00:00.000Z'),
};
export const NOW = Date.parse('2026-11-25T12:00:00.000Z');

const viewer = (id: number, roleId: number, permissions: string[]) => ({
    id, roleId, organizationId: ORG, auth_user_id: `auth-${id}`, role: 'Member', permissions, tokensValidFrom: null, timezone: null,
});

/** The plan's seven viewers (weekMatrix), and a Client by role id whatever it holds. */
export const VIEWERS = {
    member: viewer(10, 2, ['user:manage:self', 'operations:view', 'user:view:roster']),
    dispatcher: viewer(11, 3, ['user:manage:self', 'operations:view', 'operations:manage', 'request:dispatch', 'user:view:roster', 'admin:access']),
    admin: viewer(12, 4, ['user:manage:self', 'operations:view', 'operations:manage', 'user:view:roster', 'admin:access', 'hr:recruiter', 'gov:view', 'fleet:manage']),
    recruiter: viewer(13, 5, ['user:manage:self', 'operations:view', 'user:view:roster', 'hr:recruiter', 'hr:view']),
    noRoster: viewer(14, 2, ['user:manage:self', 'operations:view']),
    sponsorPlain: viewer(15, 2, ['user:manage:self', 'operations:view', 'user:view:roster']),
    sponsorProbation: viewer(16, 6, ['user:manage:self', 'operations:view', 'user:view:roster', 'admin:user:update']),
    client: viewer(5, CLIENT_ROLE_ID, ['user:manage:self', 'operations:view', 'operations:manage', 'user:view:roster', 'admin:access']),
};
export type ViewerKey = keyof typeof VIEWERS;
export const SCOPES: readonly WeekScope[] = ['mine', 'unit', 'org'];

/** A row of a kind inside the window (a point row unless `endsAt`). */
export function rowOf(kind: WeekKind, id: string, at: string, extra: Partial<WeekRow> = {}): WeekRow {
    return { kind, id, title: `Row ${id}`, sub: '', at, endsAt: null, link: `?view=week-fixture&id=${id}`, mine: false, ...extra };
}

export interface FixtureOpts {
    parts?: readonly WeekPart[];
    scopes?: readonly WeekScope[];
    rows?: (args: WeekReadArgs) => WeekRow[];
    more?: boolean;
    partial?: boolean;
    fail?: unknown;
    /** A read that settles only when the test says (weekPace). */
    hold?: Promise<void>;
}

/** A fixture adapter for the shell's rules: one part on a permission mirror unless told otherwise. */
export function fixtureAdapter(kind: WeekKind, opts: FixtureOpts = {}): WeekAdapter & { calls: WeekReadArgs[] } {
    const scopes = opts.scopes ?? ['mine', 'unit', 'org'];
    const calls: WeekReadArgs[] = [];
    return {
        kind,
        parts: opts.parts ?? [{ key: kind, mirrors: { permission: 'operations:view' }, scopes }],
        scopes,
        statements: 1,
        calls,
        async read(args: WeekReadArgs): Promise<WeekKindRead> {
            calls.push(args);
            if (opts.hold) await opts.hold;
            if (opts.fail !== undefined) throw opts.fail;
            return { rows: opts.rows ? opts.rows(args) : [], more: opts.more === true, partial: opts.partial === true };
        },
    };
}

/** A registry of the given fixture adapters, null for every other kind. */
export function registryOf(adapters: Partial<Record<WeekKind, WeekAdapter>>): Record<WeekKind, WeekAdapter | null> {
    return Object.fromEntries(WEEK_KINDS.map((k) => [k, adapters[k] ?? null])) as Record<WeekKind, WeekAdapter | null>;
}

export type FakeResult = { data: unknown; error: unknown };
export interface FakeQuery { table: string; calls: Array<[string, unknown[]]> }

/** A recording fake of the Supabase client: every chain resolves through `answer(table, calls)` when awaited. */
export function recordingClient(answer: (q: FakeQuery) => FakeResult) {
    const queries: FakeQuery[] = [];
    const from = (table: string) => {
        const q: FakeQuery = { table, calls: [] };
        queries.push(q);
        const builder: Record<string | symbol, unknown> = new Proxy({}, {
            get(_t, prop) {
                if (prop === 'then') return (res: (v: FakeResult) => unknown, rej: (e: unknown) => unknown) => Promise.resolve().then(() => answer(q)).then(res, rej);
                return (...args: unknown[]) => { q.calls.push([String(prop), args]); return builder; };
            },
        });
        return builder;
    };
    return { client: { from, rpc: () => { throw new Error('no rpc in the week'); } }, queries };
}

/** The value a recorded query was filtered by (`eq`, `in`, `is`, `or`), or undefined. */
export const filterOf = (q: FakeQuery, op: string, column?: string): unknown =>
    q.calls.find(([m, a]) => m === op && (column === undefined || a[0] === column))?.[1][column === undefined ? 0 : 1];
