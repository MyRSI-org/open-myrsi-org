import { useEffect, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import apiService from '../../../services/apiService';
import { moduleOn } from '../../../lib/modules';
import { landAlliancePartners, PARTNERS_READ_PERMS, type AlliancePartner } from '../../../lib/alliancePartners';
import { holdPartnerField } from '../../../lib/support/drawnRelation';

export type JointOpsPartnersRead =
    | { status: 'off' }
    | { status: 'loading' }
    | { status: 'ready'; partners: AlliancePartner[] }
    | { status: 'error' };

/** Said where the allies would be when the read failed. */
export const ALLIES_UNCHECKED = "Allies couldn't be checked, so none can be invited right now.";

/**
 * The partners an operation may invite (`alliance_partners?for=joint_ops`: an Active Alliance with joint operations in
 * force both ways, the invite's own rule), read while `open` with Alliances on and the reader holding operations:create
 * or :manage. Create operation and Administer pick from it, never the context's v15 alliances. A failed read is `error`.
 */
export function useJointOpsPartners(open: boolean): JointOpsPartnersRead {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const enabled = open && moduleOn(orgMeta?.features, 'alliances') && PARTNERS_READ_PERMS.joint_ops.some((p) => hasPermission(p));
    const [read, setRead] = useState<JointOpsPartnersRead>({ status: 'loading' });
    useEffect(() => {
        if (!enabled) return undefined;
        let live = true;
        Promise.resolve().then(() => apiService.getStateSubset('alliance_partners&for=joint_ops'))
            .then((raw: unknown) => {
                const answer = landAlliancePartners(raw, 'joint_ops');
                if (live) setRead(answer ? { status: 'ready', partners: answer.partners } : { status: 'error' });
            })
            .catch(() => { if (live) setRead({ status: 'error' }); });
        return () => { live = false; };
    }, [enabled]);
    // The partners named are the reader's own sight's, so a picture taken with them on hand says so (holdPartnerField).
    const namesPartners = enabled && read.status === 'ready' && read.partners.length > 0;
    useEffect(() => (namesPartners ? holdPartnerField() : undefined), [namesPartners]);
    return enabled ? read : { status: 'off' };
}
