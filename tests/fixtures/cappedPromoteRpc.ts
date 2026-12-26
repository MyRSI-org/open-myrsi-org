// The same checks in the same order, member_count refreshed from the live count on EVERY answer after the count (054), and ONE
// call at a time per org (the advisory xact lock), each counting after the one before it finished.
//
//   db.rpc = cappedPromoteRpc(() => db.tables, { calls })

type Row = Record<string, unknown>;
type Answer = Promise<{ data: unknown; error: { code: string; message: string } | null }>;

export interface CappedPromoteOptions {
    /** Every call's arguments, in arrival order. */
    calls?: Row[];
    /** Answer this error instead (a failed rpc). */
    fail?: () => { code: string; message: string } | null;
    /** Other functions the fake answers. */
    otherwise?: (fn: string, args: Row) => Answer;
}

export function cappedPromoteRpc(tables: () => Record<string, Row[]>, opts: CappedPromoteOptions = {}) {
    const locks = new Map<string, Promise<void>>();
    return async (fn: string, args: Row): Answer => {
        if (fn !== 'org_promote_client_capped') {
            return opts.otherwise ? opts.otherwise(fn, args) : { data: null, error: { code: '42883', message: `function ${fn} does not exist` } };
        }
        opts.calls?.push({ ...args });
        const failure = opts.fail?.() ?? null;
        if (failure) return { data: null, error: failure };
        const org = String(args.p_org);
        const before = locks.get(org) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>((r) => { release = r; });
        locks.set(org, before.then(() => mine));
        await before;
        try {
            // Yield inside the lock, so a racing caller is really waiting on it.
            await new Promise((r) => setTimeout(r, 1));
            const t = tables();
            const limit = args.p_limit === undefined || args.p_limit === null ? null : Number(args.p_limit);
            const roleInOrg = (id: unknown) => (t.roles ?? []).some((r) => r.id === id && r.organization_id === org);
            if (args.p_member_role === args.p_client_role || !roleInOrg(args.p_client_role) || !roleInOrg(args.p_member_role)) {
                return { data: null, error: { code: '22023', message: 'org_promote_client_capped: both roles are this organisation\'s' } };
            }
            const counted = () => (t.users ?? []).filter((u) => u.organization_id === org && !u.deleted_at && u.role_id !== args.p_client_role).length;
            const target = (t.users ?? []).find((u) => u.id === args.p_user && u.organization_id === org);
            let count = counted();
            const answer = (status: string) => {
                const o = (t.organizations ?? []).find((r) => r.id === org);
                if (o) { o.member_count = count; o.member_count_last_updated = args.p_now ?? new Date().toISOString(); }
                return { data: { status, memberCount: count }, error: null };
            };
            if (!target) return answer('not_found');
            if (target.role_id === args.p_member_role) return answer('already_member');
            if (target.role_id !== args.p_client_role) return answer('not_client');
            if (limit !== null && count >= limit) return answer('at_capacity');
            target.role_id = args.p_member_role;
            count = counted();
            return answer('promoted');
        } finally {
            release();
        }
    };
}
