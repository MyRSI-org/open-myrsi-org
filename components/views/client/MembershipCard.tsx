import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { Panel, SkeletonRows } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { moduleOn } from '../../../lib/modules';
import { ApplicantCard } from '../peopleOps/applicant/ApplicantCard';
import { landMyApplication, type MyApplicationView } from '../peopleOps/applicant/applicantModel';
import { peopleOpsAct, readOpenings } from '../peopleOps/peopleOpsClient';
import { ReadFailed } from '../peopleOps/ReadFailed';
import { hasNoHandle } from '../onboarding/onboardingCopy';
import { CardHeading } from './ReputationCard';

/**
 * The client's membership: their application with this org if they made one, else Apply to join. The four things over
 * hr:my_application, Withdraw, and Apply to join through hr:apply (the org's external openings and, where the model allows,
 * the general path). One card in two places: My account, and the home's rail (a client who wants to join should not have to
 * find it under My account).
 *
 * The card belongs to Desk & Openings (`hr`, lib/modules.ts). With that module OFF the dispatcher refuses the whole `hr:`
 * namespace (api/services.ts OPTIONAL_FEATURE_NAMESPACES), so the card is rendered OUT and the `hr:my_application` read
 * is not made: it could only 403.
 */
export default function MembershipCard() {
    const { currentUser } = useAuth();
    const { rpcAction, orgMeta } = useData();
    const { brandingConfig } = useConfig();
    const { addToast, confirm } = useNotification();
    // One instant per mount for the card's dates (a cooldown that ends today), not a ticking clock.
    const [now] = useState(() => Date.now());

    // `moduleOn`, never `!!enabled`: hr is default-ON, so an org at `features = {}` (every org
    // that existed before the registry) keeps its desk; only an explicit `enabled: false` hides it.
    const deskOpen = moduleOn(orgMeta?.features, 'hr');

    // The client's own application, through the self-scoped read (hr:my_application): the `hr` subset is
    // hr:view-gated and never reaches a Client, so the status can only be shown from here. Read once per open, and
    // again after an application is sent. Until it is read, or when the read fails, the card says so: Apply to join
    // is offered only on a read that found none.
    const [applicationRead, setApplicationRead] = useState<{ status: 'loading' | 'ready' | 'error'; app: MyApplicationView | null }>({ status: 'loading', app: null });
    const myApplication = applicationRead.app;
    // Bumped by the apply modal once an application is written, so the card re-reads.
    const [readTick, setReadTick] = useState(0);
    const readMyApplication = useCallback(() => setReadTick((t) => t + 1), []);
    const retryApplication = useCallback(() => {
        setApplicationRead({ status: 'loading', app: null });
        setReadTick((t) => t + 1);
    }, []);
    const userId = currentUser?.id;
    useEffect(() => {
        if (userId == null || !deskOpen) return;
        let cancelled = false;
        rpcAction('hr:my_application', {})
            .then((row: unknown) => {
                if (cancelled) return;
                setApplicationRead({ status: 'ready', app: landMyApplication(row) });
            })
            .catch(() => { if (!cancelled) setApplicationRead({ status: 'error', app: null }); });
        return () => { cancelled = true; };
    }, [rpcAction, userId, readTick, deskOpen]);

    // Desk & Openings OFF → no card at all (hidden, never greyed): its only outcome would be a 403.
    if (!currentUser || !deskOpen) return null;
    const orgName = brandingConfig.name || 'this org';

    return (
        <Panel as="section" padding="sm" aria-label="Membership" data-testid="application-card">
            <CardHeading icon="fa-file-signature">{myApplication ? 'YOUR APPLICATION' : 'MEMBERSHIP'}</CardHeading>
            {applicationRead.status === 'loading' && (
                <SkeletonRows rows={3} ragged bar="h-3" label="Reading your application" delay={SKELETON_DELAY_MS} className="mt-2.5" data-testid="application-reading" />
            )}
            {applicationRead.status === 'error' && (
                <div className="mt-1.5">
                    <ReadFailed what="your application" onRetry={retryApplication} />
                </div>
            )}
            {applicationRead.status === 'ready' && <ApplicantCard
                application={myApplication}
                orgName={orgName}
                now={now}
                act={peopleOpsAct}
                loadOpenings={readOpenings}
                confirm={confirm}
                onToast={(words, tone) => addToast(words, null, '', { variant: tone })}
                noHandle={hasNoHandle(currentUser.rsiHandle)}
                onChanged={readMyApplication}
            />}
        </Panel>
    );
}
