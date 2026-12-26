import React, { useEffect } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useNow } from '../../../../hooks/useNow';
import { moduleOn } from '../../../../lib/modules';
import { isClassifiedOperation } from '../../../../lib/operations/classified';
import { isOperationPayoutMode } from '../../../../lib/operations/payoutModes';
import { abilitiesOf, lockStateOf } from '../../operations/debrief/debriefModel';
import { announceDetailChanged } from '../../operations/debrief/debriefClient';
import SettlePage from './SettlePage';

/**
 * `?view=operation-settle&operation=<id>`; the open operation's Settle page. It holds the debrief's own rule for Settle
 * (`abilitiesOf(...).settle`: a `finance:manage` holder with Finances on, the host org's operation, concluded, with money,
 * ready and not settled), so the page is drawn exactly where the debrief draws its Settle; anything else (none open, a PIN
 * stub, settled meanwhile by another treasurer, the right gone) goes to the operation's debrief, which says what holds, as
 * a correction (the entry is replaced, so Back passes the Settle address it was not shown). Settled, the page goes there
 * too, as a navigation: the debrief's settled line is the answer (no toast).
 */
export default function SettleRoute() {
    const { selectedOperation: op, setActiveView, viewOperationDetails, replaceOperationDetails, openOperations } = useNavigation();
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta, refreshOperations } = useData();
    const now = useNow(60_000).getTime();
    const stub = (op as { withheld?: unknown } | null)?.withheld === 'code';
    const may = !!op && !stub && abilitiesOf(op, {
        id: currentUser?.id ?? null,
        organizationId: currentUser?.organizationId ?? null,
        financeManage: hasPermission('finance:manage'),
        financesOn: moduleOn(orgMeta?.features, 'finances'),
    }, lockStateOf(op, now), false).settle;

    useEffect(() => {
        if (!op) setActiveView('operations');
        else if (!may) replaceOperationDetails(op, 'debrief');
    }, [op, may, setActiveView, replaceOperationDetails]);

    if (!op || !may) return null;
    return (
        <SettlePage
            key={op.id}
            operationId={op.id}
            operationName={op.name}
            classified={isClassifiedOperation(op)}
            splitMode={isOperationPayoutMode(op.payoutMode) ? op.payoutMode : 'equal'}
            onOperations={() => openOperations(null)}
            onOperation={() => viewOperationDetails(op, 'debrief')}
            onSettled={() => {
                announceDetailChanged(op.id);
                void refreshOperations();
                viewOperationDetails(op, 'debrief');
            }}
        />
    );
}
