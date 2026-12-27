// =============================================================================
// The request card's caution partner line
// =============================================================================
// The partner a request is linked to, on its detail, for the viewer the caution check is for (requestCaution.ts
// cautionGate: intel:view, Intelligence on, never the requester, never a Client by the system Client ROLE ID) with the
// Alliances switch on. Two sources, ours only:
//   - stamped: the request was stamped at filing as a partner's.
//   - records: the client's person subject (the caution check's own lookup, findClientSubjects) has ACCEPTED records the
//     viewer clears whose affiliation names a partner's short code (Intelligence's own legs, ./intelSight.ts).
// Each partner must be a live (Active) relationship of ours, any standing; each is its name, code, standing word and our
// member line, as the strip draws it. A partner whose Intelligence subject is above the viewer's clearance is dropped.
// Never fails the detail: a read that fails is `not_checked`; none is no field at all.

import { moduleSwitchOf } from '../../common.js';
import { cautionGate, findClientSubjects, isRequester, type CautionViewer, type RequestClientRef } from '../../requestCaution.js';
import { intelReaderOf } from '../../../intelReader.js';
import { standingWordOf, type CautionPartner, type CautionPartnerLine } from '../../../allianceReads.js';
import { countedFacesOf, livePairsOf, memberLinesOf, otherOf, requireOrgId } from './common.js';
import { clearedAffiliationsOf, readPartnerSight } from './intelSight.js';
import { namedAs } from './partners.js';
import { log as baseLog } from '../../../log.js';

const log = baseLog.child({ module: 'db.alliances.reads.cautionPartner' });

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export interface CautionRequestRef extends RequestClientRef {
    /** The partner stamped at filing, or null. */
    readonly partnerOrgId: string | null;
}

/** The partner line for one request and one viewer: absent when they get none, `not_checked` when a read failed. */
export async function readCautionPartner(organizationId: string, request: CautionRequestRef, viewer: CautionViewer): Promise<CautionPartner | undefined> {
    const org = requireOrgId(organizationId, 'readCautionPartner');
    if (!viewer || isRequester(viewer, request)) return undefined;
    const gate = await cautionGate(org, viewer);
    if (gate === 'off') return undefined;
    if (gate === 'unknown') return { state: 'not_checked' };
    try {
        const alliances = await moduleSwitchOf(org, 'alliances');
        if (alliances === null) return { state: 'not_checked' };
        if (!alliances) return undefined;

        const active = (await livePairsOf(org)).filter((p) => p.status === 'Active');
        if (active.length === 0) return undefined;
        const standingOf = new Map(active.map((p) => [otherOf(p, org), p.type]));
        const faces = await countedFacesOf(org, [...standingOf.keys()]);
        const reader = intelReaderOf(viewer);

        const picked: Array<{ orgId: string; source: CautionPartnerLine['source'] }> = [];
        if (request.partnerOrgId && faces.has(request.partnerOrgId)) picked.push({ orgId: request.partnerOrgId, source: 'stamped' });

        const handle = request.handle.trim();
        if (handle !== '') {
            const subject = (await findClientSubjects(org, [handle])).get(handle);
            if (subject === 'unknown') return { state: 'not_checked' };
            if (subject) {
                const named = await clearedAffiliationsOf(org, reader, subject.id);
                for (const [orgId, f] of faces) {
                    if (picked.some((p) => p.orgId === orgId)) continue;
                    if (f.code !== '' && named.some((a) => same(a, f.code))) picked.push({ orgId, source: 'records' });
                }
            }
        }
        if (picked.length === 0) return undefined;

        const sight = await readPartnerSight(org, reader, picked.map(({ orgId }) => {
            const f = faces.get(orgId);
            return f ? namedAs(orgId, f) : { orgId, name: '', code: '' };
        }));
        const shown = picked.filter((p) => !sight.withheld.has(p.orgId));
        if (shown.length === 0) return undefined;
        const lines = await memberLinesOf(org, shown.map((p) => p.orgId));
        return {
            state: 'checked',
            partners: shown.map(({ orgId, source }) => {
                const f = faces.get(orgId);
                const standing = standingOf.get(orgId);
                return { name: f?.name ?? '', code: f?.code ?? '', standing: standing ? standingWordOf(standing) : 'neutral', line: lines.get(orgId) ?? null, source };
            }),
        };
    } catch (err) {
        log.warn('caution partner line: a read failed; not checked', { organizationId: org, err });
        return { state: 'not_checked' };
    }
}
