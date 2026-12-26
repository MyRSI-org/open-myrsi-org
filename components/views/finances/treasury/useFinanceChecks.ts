import { useEffect, useMemo, useState } from 'react';
import { FINANCE_CHECKS_RELAY_EVENT } from '../../../../contexts/DataCoreContext';
import type { FinanceChecks } from '../../../../lib/treasuryStatements';
import { landChecks } from '../shell/land';
import { useFinanceRead, type FinanceRead } from '../useFinanceRead';

export interface FinanceChecksRead extends FinanceRead<FinanceChecks> {
    /** Changes whenever the checks are read again: the open statement's own read keys on it. */
    revision: unknown;
}

/**
 * The Treasury's statement and drift facts (`finance_checks`). Read again when the bundle moves (a ledger or account
 * patch moves an alt's figure and what waits on its desk) and on the checks signal (`finances:checks_update`, a
 * statement filed or closed, a fault seen, cleared or repaired), which moves nothing in the bundle. The relay carries no
 * detail and reaches only a finance:view holder while Finances is on (DataCoreContext).
 */
export function useFinanceChecks(refreshKey: unknown): FinanceChecksRead {
    const [signal, setSignal] = useState(0);
    useEffect(() => {
        const again = () => setSignal((n) => n + 1);
        window.addEventListener(FINANCE_CHECKS_RELAY_EVENT, again);
        return () => window.removeEventListener(FINANCE_CHECKS_RELAY_EVENT, again);
    }, []);
    const revision = useMemo(() => ({ refreshKey, signal }), [refreshKey, signal]);
    const { read, retry } = useFinanceRead<FinanceChecks>('finance_checks', landChecks, revision);
    return useMemo(() => ({ read, retry, revision }), [read, retry, revision]);
}
