// 064's operation_set_payout_shares, guard for guard, for the fakes that serve lib/db/ops.ts setOperationPayoutSplits
// (tests/fixtures/opsPostgrestFake.ts, tests/fixtures/opGuestWorld.ts). The SQL is proved on PGlite; this is what the server
// sees of it: one transaction, all of it or none.
//   - a split that is not one share each, 0 to 100, making 100: 22023;
//   - an operation not in p_org: P0001 operation_not_found;
//   - settled (read after the roster lock): P0001 operation_settled;
//   - anyone named not on the roster: P0001 not_on_roster;
//   - else every share it does not name cleared, each named share written; answers how many it wrote.

type Row = Record<string, unknown>;
type PgError = { code: string; message: string };

const refuse = (code: string, message: string): { data: null; error: PgError } => ({ data: null, error: { code, message } });

/** The rows it writes, for a fake that records writes: [the participant row, its new share]. */
export type ShareWrite = [Row, number | null];

export function payoutSharesModel(args: Row, tables: Record<string, Row[] | undefined>, onWrite?: (writes: ShareWrite[]) => void): { data: unknown; error: PgError | null } {
    const shares = args.p_shares;
    if (args.p_org == null || args.p_operation == null || shares == null) return refuse('22004', 'operation_set_payout_shares: an argument is missing');
    const list = Array.isArray(shares) ? (shares as Row[]) : null;
    const bad = !list || list.length === 0
        || list.some((s) => !s || typeof s !== 'object' || typeof s.user_id !== 'number' || typeof s.share !== 'number'
            || !Number.isInteger(s.user_id) || (s.share as number) < 0 || (s.share as number) > 100)
        || new Set(list.map((s) => s.user_id)).size !== list.length
        || Math.round(list.reduce((t, s) => t + Math.round((s.share as number) * 1000), 0)) !== 100_000;
    if (bad) return refuse('22023', 'operation_set_payout_shares: one share each, 0 to 100, making 100');
    const op = (tables.operations ?? []).find((o) => o.id === args.p_operation && o.organization_id === args.p_org);
    if (!op) return refuse('P0001', 'operation_not_found');
    if (op.settled_at != null) return refuse('P0001', 'operation_settled');
    const roster = (tables.operation_participants ?? []).filter((p) => p.operation_id === args.p_operation);
    const named = new Map(list.map((s) => [s.user_id as number, s.share as number]));
    if ([...named.keys()].some((id) => !roster.some((p) => p.user_id === id))) return refuse('P0001', 'not_on_roster');
    const writes: ShareWrite[] = [];
    for (const p of roster) {
        if (named.has(p.user_id as number)) writes.push([p, named.get(p.user_id as number) as number]);
        else if (p.payout_share_percent != null) writes.push([p, null]);
    }
    for (const [p, share] of writes) p.payout_share_percent = share;
    onWrite?.(writes);
    return { data: writes.filter(([, s]) => s !== null).length, error: null };
}
