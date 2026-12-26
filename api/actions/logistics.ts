// The `logistics:` namespace: starting and undoing an era.
//
// Both sit on `admin:data:era` (api/services.ts fullPermissionMap): PROTECTED, Client-denied (the system Client ROLE
// ID), and gated on the Logistics parent switch (OPTIONAL_FEATURE_NAMESPACES). The work is ONE claim-first SQL call
// each (lib/db/eras.ts); only the call that moved something tells anybody, audits, or resolves anything.
//
// Notices: FYI, bell only (no push). Holders of wiped kit are told generically; the era's FYI goes to everyone who
// manages the stores or holds the era permission. The withdrawals the era denied had owed-work rows on the managers'
// badges — the era resolves them (system:era), since nobody else ever will.

import * as db from '../../lib/db.js';
import { notify, resolveNotifications } from '../../lib/db/notifications.js';
import { startEra, undoEra } from '../../lib/db/eras.js';
import { declinePatchOffer, takePatchOfferForEra, undoPatchTake } from '../../lib/db/patchDay.js';
import { orgAsksAmong } from '../../lib/db/warehouseOwed.js';
import { tellKitDecided } from '../../lib/db/alliances/notices.js';
import { securityAudit } from '../../lib/audit.js';
import { log as baseLog } from '../../lib/log.js';
import type { NotificationCategory } from '../../lib/notificationSpine.js';

const log = baseLog.child({ module: 'actions.logistics' });

interface EraActor { organizationId: string; userId: number }
interface StartEraPayload extends EraActor { name?: unknown; phrase?: unknown; expected?: unknown }
interface UndoEraPayload extends EraActor { eraId?: unknown; phrase?: unknown }

/**
 * A bell-only FYI to named members of THIS org (never a push). Never throws: a notice that failed is logged, and the
 * write it follows stands.
 */
export async function tellMembers(
    organizationId: string,
    userIds: readonly number[],
    notice: { type: string; title: string; body: string; link: string; source?: string; sourceId?: string; category?: NotificationCategory },
): Promise<void> {
    const users = [...new Set(userIds)].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (users.length === 0) return;
    await notify({
        organizationId,
        to: { users },
        kind: 'fyi',
        category: notice.category ?? 'about_me',
        source: notice.source,
        sourceId: notice.sourceId,
        type: notice.type,
        title: notice.title,
        body: notice.body,
        link: notice.link,
        push: false,
    }).catch((err) => log.warn('a logistics notice could not be written', { organizationId, type: notice.type, err }));
}

/**
 * The org's FYI about an era, ONCE to each member who holds the era permission or manages either store: the three holder
 * lists are united, so a member who holds two of them gets one row. Never fails the era.
 */
async function tellStoreKeepers(organizationId: string, actorId: number, title: string, body: string): Promise<void> {
    try {
        const lists = await Promise.all([
            db.usersHoldingPermission(organizationId, 'admin:data:era'),
            db.usersHoldingPermission(organizationId, 'qm:manage'),
            db.usersHoldingPermission(organizationId, 'warehouse:manage'),
        ]);
        const users = [...new Set(lists.flatMap((l) => ('ids' in l ? l.ids : [])))].filter((id) => id !== actorId);
        if (users.length === 0) return;
        await notify({
            organizationId,
            to: { users },
            kind: 'fyi',
            category: 'org_business',
            type: 'logistics_era',
            title,
            body,
            link: 'logistics',
            push: false,
        });
    } catch (err) {
        log.warn('an era notice could not be written', { organizationId, err });
    }
}

export const logisticsActions = {
    'logistics:start_era': async ({ organizationId, userId, name, phrase, expected }: StartEraPayload) => {
        const result = await startEra(organizationId, userId, { name, phrase, expected });
        securityAudit({
            event: 'logistics.era.started',
            outcome: 'allowed',
            organizationId,
            userId,
            eraId: result.eraId,
            number: result.number,
            kitLines: result.kitLines,
            stockLines: result.stockLines,
            issuancesWiped: result.issuancesWiped,
            withdrawalsDenied: result.withdrawalsDenied.length,
            listingsPaused: result.listingsPaused,
        });
        // The withdrawals the era denied: their owed-work rows close (nobody else will close them), and the
        // requesters are told why — the era named, generically.
        for (const requestId of result.withdrawalsDenied) {
            await resolveNotifications({
                organizationId, source: 'warehouse', sourceId: requestId,
                resolvedBy: { by: 'system', reason: 'era' }, scope: 'group',
            }).catch((err) => log.warn('era: a denied withdrawal row was not resolved', { organizationId, requestId, err }));
        }
        // An allied org's kit ask the era denied names no member of ours: the ASKING org's alliance:manage holders
        // are told in their own tenant, as on every other decision. A notice never fails the era.
        if (result.withdrawalsDenied.length > 0) {
            const asks = await orgAsksAmong(organizationId, result.withdrawalsDenied).catch((err) => {
                log.warn('era: the denied kit asks could not be read', { organizationId, err });
                return [];
            });
            for (const ask of asks) {
                await tellKitDecided(ask.requesterOrgId, { requestId: ask.requestId, outcome: 'denied' })
                    .catch((err) => log.warn('era: a kit decision notice failed', { organizationId, requestId: ask.requestId, err }));
            }
        }
        await tellMembers(organizationId, result.requesters.filter((id) => id !== userId), {
            type: 'warehouse_request', title: 'Withdrawal denied', body: 'A new era began and your withdrawal was closed. Open it to read why.', link: 'warehouse',
        });
        await tellMembers(organizationId, result.holders.filter((id) => id !== userId), {
            type: 'qm_issuance', title: 'Kit closed by the wipe', body: 'Kit you held was closed by the wipe.', link: 'quartermaster-record',
        });
        await tellMembers(organizationId, result.unitAskers.filter((id) => id !== userId), {
            type: 'qm_unit_ask_closed', title: 'A unit kit ask was closed', body: 'A new era began and a unit kit ask of yours was closed.', link: 'quartermaster-record',
        });
        await tellMembers(organizationId, result.supplyOfferers.filter((id) => id !== userId), {
            type: 'logistics_supply_offer_told', title: 'A supply offer was closed', body: 'A new era began and an offer of yours was closed. Open it to read why.', link: 'logistics',
        });
        await tellStoreKeepers(organizationId, userId, `Era ${result.number} began`, 'The stores were reset for the new era. Open Logistics to see what changed.');
        // Patch day: Start the era by EITHER door takes the org's open offer. Never fails the era.
        await takePatchOfferForEra(organizationId, userId, result.eraId)
            .catch((err) => log.warn('era: the open patch offer was not taken', { organizationId, eraId: result.eraId, err }));
        return result;
    },

    // Patch day: Not this patch. Remembered (declined); the owed row resolves by the member (lib/db/patchDay.ts).
    'logistics:patch_decline': async ({ organizationId, userId, eventId }: EraActor & { eventId?: unknown }) =>
        declinePatchOffer(organizationId, userId, { eventId }),

    'logistics:undo_era': async ({ organizationId, userId, eraId, phrase }: UndoEraPayload) => {
        const result = await undoEra(organizationId, userId, { eraId, phrase });
        securityAudit({
            event: 'logistics.era.undone',
            outcome: 'allowed',
            organizationId,
            userId,
            eraId: result.eraId,
            number: result.number,
            kitLines: result.kitLines,
            stockLines: result.stockLines,
            issuancesReopened: result.issuancesReopened,
        });
        await tellMembers(organizationId, result.holders.filter((id) => id !== userId), {
            type: 'qm_issuance', title: 'Kit is back on your record', body: 'The wipe was undone and kit you held is out to you again.', link: 'quartermaster-record',
        });
        await tellStoreKeepers(organizationId, userId, `Era ${result.number} was undone`, 'The stores are as they were before it began. Open Logistics to see them.');
        // A taken patch day turns declined with no era and tells nobody.
        await undoPatchTake(organizationId, result.eraId)
            .catch((err) => log.warn('era undo: the patch day was not turned back', { organizationId, eraId: result.eraId, err }));
        return result;
    },
};

