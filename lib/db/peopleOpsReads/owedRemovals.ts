// `owed_removals` (admin:user:ban, Client-denied, NOT behind the People Ops switch: the ban flow is core). The console
// Bans page's "Removal recommended" rows: every owed removal from the org, from EITHER source, newest first. Ids and the
// source's kind only: the case or judgment id stays on the server. Strict; a list that comes back at the tracker
// reader's cap says it may be cut. A judgment's row carries its reference (`judgmentRef`, "2026-04") where this viewer
// may read its case (the court's own rule, ./government/reads/justice/judgmentRefs.ts; a closed hearing is never named
// outside it).

import { log } from '../../log.js';
import { OWED_REMOVALS_CAP, readOwedOrgRemovals } from '../sanctions.js';
import { readableJudgmentRefs } from '../government/reads/justice/judgmentRefs.js';
import { requireOrg } from './common.js';
import type { SanctionSourceKind } from '../../sanctions.js';

export interface OwedRemoval { sanctionId: string; targetUserId: number; source: SanctionSourceKind; createdAt: string; judgmentRef?: string }
export interface OwedRemovals { rows: OwedRemoval[]; cut: boolean }

export async function readOwedRemovals(organizationId: string, viewer?: { id: number; permissions: readonly string[] }): Promise<OwedRemovals> {
    requireOrg('readOwedRemovals', organizationId);
    const rows = await readOwedOrgRemovals(organizationId);
    let refs = new Map<string, string>();
    const judgmentIds = rows.filter((r) => r.source === 'judgment' && r.sourceId !== '').map((r) => r.sourceId);
    if (viewer && judgmentIds.length > 0) {
        try {
            refs = await readableJudgmentRefs(organizationId, viewer, judgmentIds);
        } catch (err) {
            log.warn('owed removals: the judgments could not be named', { organizationId, err });
        }
    }
    return {
        rows: rows.map((r) => {
            const ref = r.source === 'judgment' ? refs.get(r.sourceId) : undefined;
            return { sanctionId: r.sanctionId, targetUserId: r.targetUserId, source: r.source, createdAt: r.createdAt, ...(ref ? { judgmentRef: ref } : {}) };
        }),
        cut: rows.length >= OWED_REMOVALS_CAP,
    };
}
