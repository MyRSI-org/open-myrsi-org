/**
 * The owed "Removal recommended" rows as the core `owed_removals` read answers them: the Bans page holds the read,
 * OwedRemovals draws it, and a removal's address (`item=removal-<sanctionId>`) resolves in the same rows. Null when the
 * answer is not that shape (never an empty list for a read that could not be taken).
 */
export interface OwedRemovalRow { sanctionId: string; targetUserId: number; source: string; createdAt: string; judgmentRef?: string }
export interface OwedRemovalList { rows: OwedRemovalRow[]; cut: boolean }

export function landOwed(raw: unknown): OwedRemovalList | null {
    const body = raw as { owedRemovals?: unknown; owedRemovalsCut?: unknown } | null;
    if (!body || !Array.isArray(body.owedRemovals)) return null;
    const rows: OwedRemovalRow[] = [];
    for (const r of body.owedRemovals as Array<Record<string, unknown>>) {
        if (!r || typeof r.sanctionId !== 'string' || typeof r.targetUserId !== 'number' || typeof r.source !== 'string' || typeof r.createdAt !== 'string') return null;
        if (r.judgmentRef !== undefined && typeof r.judgmentRef !== 'string') return null;
        rows.push({ sanctionId: r.sanctionId, targetUserId: r.targetUserId, source: r.source, createdAt: r.createdAt, ...(typeof r.judgmentRef === 'string' && r.judgmentRef !== '' ? { judgmentRef: r.judgmentRef } : {}) });
    }
    return { rows, cut: body.owedRemovalsCut === true };
}
