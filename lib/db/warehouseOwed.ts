// =============================================================================
// The Warehouse queue's owed row and an allied org's asks closed
// =============================================================================
// ONE writer of the owed `warehouse` row (action, work; subject warehouse:<request id>): every path that files a
// withdrawal calls it, a member's (warehouse:request_withdrawal), a craft's materials (blueprint:request_materials, a
// withdrawal carrying its craft) and an allied org's kit ask (alliance:request_kit, lib/db/alliances/kit.ts). Any
// warehouse:manage holder of the org whose queue it is can decide it, so the whole group resolves when one acts. Generic
// words: no quantity, reason or name fans to every manager. A member's own ask is never owed to them.
//
// Every path that resolves it: approve, deny, fulfil and a member's own cancel (api/actions/warehouse.ts), a craft released
// with the ask still open (lib/db/blueprints.ts closeCraftAsks), an era that
// denies the open requests (api/actions/logistics.ts), and, for an org's ask, the asking org withdrawing it
// (kit.ts cancelKitRequest), the kit term dropped or ended (lib/db/alliances/terms.ts) and the asking org gone
// (lib/db/alliances/gone.ts): the last three through closeOrgAsks below. A deleted granting org takes its queue with it.
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { resolveNotifications } from './notifications.js';
import { sendPushToPermission } from '../push.js';
import { requireUuid } from '../pgrest.js';
import { log as baseLog } from '../log.js';
import type { ResolvedBy } from '../notificationSpine.js';

const log = baseLog.child({ module: 'db.warehouseOwed' });

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/**
 * The owed row to `organizationId`'s warehouse:manage holders for one withdrawal in its queue, less the member who asked
 * (`requesterUserId`; null for an allied org's ask, whose asker is not one of ours). Never rejects (a failure is logged): a
 * member's ask fires it and forgets; the kit ask awaits it, so its rows exist before it reads its own row and term again.
 */
export function oweWithdrawal(organizationId: string, requestId: string, requesterUserId: number | null): Promise<void> {
    return sendPushToPermission('warehouse:manage', {
        title: 'Withdrawal request',
        body: 'A stock withdrawal has been requested.',
        tag: `wh-request-${requestId}`,
        data: { view: 'warehouse', tab: 'withdrawals', requestId },
        notice: {
            kind: 'action', category: 'work', source: 'warehouse', sourceId: String(requestId), link: 'warehouse',
            ...(isId(requesterUserId) ? { excludeUserIds: [requesterUserId] } : {}),
            // The title and the link in the org's Work channel, drawn from warehouse:manage.
            room: { group: 'warehouse:manage' },
        },
    }, organizationId).catch((err) => log.warn('withdrawal request push failed', { err }));
}

/** Every inbox in `organizationId` owed this withdrawal clears at once. Best-effort: logged, never thrown. */
export async function resolveWithdrawalOwed(organizationId: string, requestId: string, resolvedBy: ResolvedBy): Promise<number> {
    try {
        return await resolveNotifications({ organizationId, source: 'warehouse', sourceId: String(requestId), resolvedBy, scope: 'group' });
    } catch (err) {
        log.warn('a withdrawal resolve failed', { organizationId, requestId, err });
        return 0;
    }
}

/** Open asks read and closed a page at a time (a write's RETURNING is cut at PostgREST's 1,000 rows too). */
const ASK_PAGE = 200;
const ASK_MAX_PAGES = 100;

/**
 * Which of `requestIds` (withdrawals in `grantorOrgId`'s own queue) were an allied org's kit asks, and whose: read by id
 * in the grantor's tenant a page of ids at a time, a member's withdrawal left out. For a decision that names no member
 * (the era's denials, api/actions/logistics.ts), so the asking org can be told. Throws on a failed read.
 */
export async function orgAsksAmong(grantorOrgId: string, requestIds: readonly string[]): Promise<Array<{ requestId: string; requesterOrgId: string }>> {
    if (!grantorOrgId) throw new Error('orgAsksAmong: organizationId is required');
    const org = requireUuid(grantorOrgId, 'organizationId');
    const asks: Array<{ requestId: string; requesterOrgId: string }> = [];
    for (let i = 0; i < requestIds.length; i += ASK_PAGE) {
        const { data, error } = await supabase.from('warehouse_requests').select('id, requester_org_id')
            .eq('organization_id', org).in('id', requestIds.slice(i, i + ASK_PAGE)).not('requester_org_id', 'is', null)
            .order('id', { ascending: true }).limit(ASK_PAGE);
        handleSupabaseError({ error, message: 'Failed to read the denied asks' });
        for (const r of (data ?? []) as Array<{ id: string; requester_org_id: string | null }>) {
            if (r.requester_org_id) asks.push({ requestId: String(r.id), requesterOrgId: r.requester_org_id });
        }
    }
    return asks;
}

/**
 * An allied org's asks still open (pending or approved) in `grantorOrgId`'s queue are withdrawn (`cancelled`): those
 * under one kit term (`termId`: the term dropped or ended) or every one from one org (`requesterOrgId`: that org gone).
 * Each one's owed rows resolve in the grantor's tenant, named `resolvedBy`; the grantor's queue hears an id-only signal.
 * A member's ask is never touched. Best-effort (logged, never thrown). Returns how many it closed.
 */
export async function closeOrgAsks(grantorOrgId: string, by: { termId: string } | { requesterOrgId: string }, resolvedBy: ResolvedBy): Promise<number> {
    if (!grantorOrgId) throw new Error('closeOrgAsks: organizationId is required');
    let closed = 0;
    try {
        const org = requireUuid(grantorOrgId, 'organizationId');
        for (let page = 0; ; page++) {
            if (page >= ASK_MAX_PAGES) throw new Error('closeOrgAsks: the open asks did not end');
            let q = supabase.from('warehouse_requests').select('id')
                .eq('organization_id', org).not('requester_org_id', 'is', null).in('status', ['pending', 'approved']);
            q = 'termId' in by ? q.eq('alliance_term_id', by.termId) : q.eq('requester_org_id', by.requesterOrgId);
            const { data, error } = await q.order('id', { ascending: true }).limit(ASK_PAGE);
            handleSupabaseError({ error, message: 'Failed to read the open asks' });
            const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
            if (ids.length === 0) break;
            const { data: moved, error: moveErr } = await supabase.from('warehouse_requests')
                .update({ status: 'cancelled', updated_at: new Date().toISOString() })
                .eq('organization_id', org).in('id', ids).not('requester_org_id', 'is', null).in('status', ['pending', 'approved'])
                .select('id');
            handleSupabaseError({ error: moveErr, message: 'Failed to withdraw the open asks' });
            const gone = ((moved ?? []) as Array<{ id: string }>).map((r) => r.id);
            for (const id of gone) {
                await resolveWithdrawalOwed(org, id, resolvedBy);
                broadcastToOrg(org, 'warehouse:request_update', { requestId: id });
            }
            closed += gone.length;
            // Nothing this page moved (each raced to another exit): the next read would find the same rows; stop.
            if (gone.length === 0) break;
        }
    } catch (err) {
        log.error('an allied org\'s open asks were not withdrawn', { organizationId: grantorOrgId, err });
    }
    return closed;
}
