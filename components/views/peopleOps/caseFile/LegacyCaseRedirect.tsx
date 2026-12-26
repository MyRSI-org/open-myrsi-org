import { useEffect } from 'react';
import { useNavigation } from '../../../../contexts/NavigationContext';

/**
 * Where v15's case views went (`security-vetting`, `internal-transfer-detail`, and the application file, `case-file-detail`):
 * the case opens in its file at `?view=people-ops&case=<uuid>`, replaced in place (never a new entry). The case comes from
 * the state the v15 opener set, or the id v15 kept in storage; with none, People Ops' landing. The file reads itself.
 */
export default function LegacyCaseRedirect({ caseId, storedKey }: { caseId?: string | null; storedKey?: string }) {
    const { replacePeopleOps } = useNavigation();
    useEffect(() => {
        let id = caseId ?? null;
        if (!id && storedKey) {
            try { id = localStorage.getItem(storedKey); } catch { id = null; }
        }
        replacePeopleOps(null, id ? { caseId: id } : {});
    }, [caseId, storedKey, replacePeopleOps]);
    return null;
}
