import { RenderableDenial } from '../../errors.js';
import { ALLIANCE_WORDS } from '../../alliances.js';
import type { OrgAllianceRow } from '../../alliances/types.js';

export type AllianceRefusal = keyof typeof ALLIANCE_WORDS;

/** Ids only in `fields`. */
export function allianceRefusal(organizationId: string, code: AllianceRefusal, fields: Record<string, string | number>): RenderableDenial {
    const spec = ALLIANCE_WORDS[code];
    return new RenderableDenial(spec.words, {
        auditEvent: 'alliance.write.refused',
        outcome: 'refused',
        clientCode: code,
        httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

/** The request as its writers read it. */
export type RequestRow = Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id' | 'type' | 'status' | 'initiated_by' | 'sent_by_user_id' | 'nudged_at' | 'expires_at'>;

/** The other party of a pair row. */
export const otherPartyOf = (row: Pick<OrgAllianceRow, 'org_a_id' | 'org_b_id'>, orgId: string): string =>
    (row.org_a_id === orgId ? row.org_b_id : row.org_a_id);
/** The org a request waits on: the party that did not send it. */
export const targetOf = (row: Pick<OrgAllianceRow, 'org_a_id' | 'org_b_id' | 'initiated_by'>): string => otherPartyOf(row, row.initiated_by);
