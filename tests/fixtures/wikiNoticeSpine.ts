// tests/notify*.test.ts). notify() writes a row per recipient of a `{ users }` audience; resolveNotifications() stamps the
// OPEN ACTION rows of one subject (its types, every inbox or one recipient's) and answers how many. Every call is recorded,
// in order.
import type { World, Row } from './wikiWorld';

export interface SpineCall { fn: 'notify' | 'resolve'; args: Record<string, unknown> }

export function wikiNoticeSpine(world: () => World) {
    const calls: SpineCall[] = [];
    let nextId = 1;
    const notify = async (input: Record<string, unknown>) => {
        calls.push({ fn: 'notify', args: input });
        const to = input.to as { users?: number[] };
        const ids = [...new Set(to.users ?? [])];
        const rows = (world().tables.notifications ??= []);
        for (const userId of ids) {
            rows.push({
                id: nextId++, organization_id: input.organizationId, user_id: userId, kind: input.kind, category: input.category,
                source: input.source ?? null, source_id: input.sourceId ?? null, type: input.type, title: input.title, body: input.body ?? null,
                link: input.link ?? null, resolved_at: null, resolved_by: null,
            });
        }
        return { recipientIds: ids, notificationIds: [] };
    };
    const resolveNotifications = async (input: Record<string, unknown>) => {
        calls.push({ fn: 'resolve', args: input });
        const by = input.resolvedBy as { by: string; userId?: number; reason?: string };
        const types = input.types as string[] | undefined;
        let n = 0;
        for (const r of (world().tables.notifications ?? []) as Row[]) {
            if (r.organization_id !== input.organizationId || r.source !== input.source || r.kind !== 'action' || r.resolved_at !== null) continue;
            if (input.sourceId !== undefined && r.source_id !== input.sourceId) continue;
            if (input.scope === 'self' && r.user_id !== input.userId) continue;
            if (types && !types.includes(String(r.type))) continue;
            r.resolved_at = '2026-10-20T12:00:00.000Z';
            r.resolved_by = by.by === 'user' ? `user:${by.userId}` : `system:${by.reason}`;
            n += 1;
        }
        return n;
    };
    /** The open action rows of a page, by recipient. */
    const openFor = (pageId: string): number[] => ((world().tables.notifications ?? []) as Row[])
        .filter((r) => r.source_id === pageId && r.kind === 'action' && r.resolved_at === null).map((r) => Number(r.user_id)).sort((a, b) => a - b);
    return { calls, notify, resolveNotifications, openFor, drain: () => calls.splice(0, calls.length) };
}
