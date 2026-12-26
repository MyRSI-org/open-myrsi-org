// notify() writes one row per named recipient (less the excluded), resolveNotifications() stamps the OPEN action rows it
// matches (source, subject, types, scope), and every call's signal is kept. Rows, not call logs, are what the tests read.

export interface InboxRow {
    userId: number;
    kind: string;
    category: string;
    type: string;
    source: string | undefined;
    sourceId: string | undefined;
    title: string;
    body: string | undefined;
    link: string | null | undefined;
    push: boolean;
    resolvedBy: string | null;
}

interface NotifyLike {
    to: { users?: number[] };
    kind: string; category: string; type: string; source?: string; sourceId?: string; title: string; body?: string;
    link?: string | null; push?: unknown; excludeUserIds?: number[]; signal?: string;
}
interface ResolveLike {
    source: string; sourceId?: string; scope: 'group' | 'self'; userId?: number; types?: readonly string[];
    resolvedBy: { by: 'user'; userId: number } | { by: 'system'; reason: string }; signal?: string;
}

export function makeInbox() {
    const rows: InboxRow[] = [];
    const signals: string[] = [];
    return {
        rows,
        signals,
        notify: async (i: NotifyLike) => {
            signals.push(i.signal ?? 'recipients');
            const ids = (i.to.users ?? []).filter((id) => !(i.excludeUserIds ?? []).includes(id));
            for (const userId of ids) {
                rows.push({
                    userId, kind: i.kind, category: i.category, type: i.type, source: i.source, sourceId: i.sourceId, title: i.title,
                    body: i.body, link: i.link, push: i.push !== false, resolvedBy: null,
                });
            }
            return { recipientIds: ids, notificationIds: [] };
        },
        resolve: async (i: ResolveLike) => {
            signals.push(i.signal ?? 'resolved');
            const by = i.resolvedBy.by === 'user' ? `user:${i.resolvedBy.userId}` : `system:${i.resolvedBy.reason}`;
            let n = 0;
            for (const r of rows) {
                if (r.kind !== 'action' || r.resolvedBy !== null || r.source !== i.source) continue;
                if (i.sourceId !== undefined && r.sourceId !== i.sourceId) continue;
                if (i.types !== undefined && !i.types.includes(r.type)) continue;
                if (i.scope === 'self' && r.userId !== i.userId) continue;
                r.resolvedBy = by;
                n++;
            }
            return n;
        },
        /** The open action rows, optionally of one type and one member. */
        open: (type?: string, userId?: number) => rows.filter((r) => r.kind === 'action' && r.resolvedBy === null
            && (type === undefined || r.type === type) && (userId === undefined || r.userId === userId)),
        of: (type: string) => rows.filter((r) => r.type === type),
    };
}
export type Inbox = ReturnType<typeof makeInbox>;
