// Notify writes one row per named recipient (a permission audience is ONE row for STAFF, the audience it stands for), less
// `excludeUserIds`; resolveNotifications closes the subject's open ACTION rows, narrowed by `types` and, with scope
// 'self', to the one recipient, and answers how many it closed.
import type { FakeFleetDb, Row } from './fleetDb';

/** The row a `{ permission }` audience writes: fleet staff, as one recipient. */
export const STAFF = -1;

export interface SpineInput {
    organizationId: string; to: { users?: number[]; permission?: string }; kind: string; category: string; type: string; title: string;
    body?: string; link?: string | null; source?: string; sourceId?: string; excludeUserIds?: number[]; push?: unknown;
}
export interface ResolveInputLike {
    organizationId: string; source: string; sourceId?: string; resolvedBy: { by: string; userId?: number; reason?: string };
    scope: 'group' | 'self'; userId?: number; types?: readonly string[];
}

export function spineOn(db: () => FakeFleetDb, sent: () => SpineInput[]) {
    let seq = 0;
    return {
        notify: async (input: SpineInput) => {
            sent().push(input);
            const excluded = new Set(input.excludeUserIds ?? []);
            const ids = (input.to.users ?? [STAFF]).filter((id) => !excluded.has(id));
            for (const userId of ids) {
                db().tables.notifications.push({
                    id: 90_000 + (++seq), organization_id: input.organizationId, user_id: userId, type: input.type, title: input.title,
                    body: input.body ?? null, link: input.link ?? null, metadata: null, kind: input.kind, category: input.category,
                    source: input.source ?? null, source_id: input.sourceId ?? null, voice: null, resolved_at: null, resolved_by: null,
                    created_at: new Date().toISOString(), read: false,
                });
            }
            return { recipientIds: ids, notificationIds: [] };
        },
        resolveNotifications: async (input: ResolveInputLike) => {
            let n = 0;
            for (const r of db().tables.notifications) {
                if (r.organization_id !== input.organizationId || r.source !== input.source || r.kind !== 'action' || r.resolved_at !== null) continue;
                if (input.sourceId !== undefined && r.source_id !== input.sourceId) continue;
                if (input.types && !input.types.includes(String(r.type))) continue;
                if (input.scope === 'self' && r.user_id !== input.userId) continue;
                r.resolved_at = new Date().toISOString();
                r.resolved_by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
                n++;
            }
            return n;
        },
    };
}

/** The open owed rows of a subject. */
export const openOwed = (db: FakeFleetDb, sourceId: string): Row[] =>
    db.tables.notifications.filter((r) => r.kind === 'action' && r.source_id === sourceId && r.resolved_at === null);
