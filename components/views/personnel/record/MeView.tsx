import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavigation, type MeTab } from '../../../../contexts/NavigationContext';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { usePersonnelRecord, type PersonnelRecordState } from '../../../../hooks/usePersonnelRecord';
import { meTabOpening } from '../../../../lib/addressable';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import { canOpenView } from '../../../../lib/viewGates';
import { PageBar } from '../../../shared/ui';
import AwardsTrainingRecord from '../../academy/transcript/AwardsTrainingRecord';
import MeLearning from '../../academy/transcript/MeLearning';
import { RecordDisputeSlot } from '../../government/justice/CourtSlots';
import ProfileTab from '../profile/ProfileTab';
import SettingsTab from '../SettingsTab';
import MemberRecord, { type RecordExtraTab } from './MemberRecord';
import { SkeletonLine } from './RecordSection';
import RequestsTab from './RequestsTab';
import { requestsTabShown } from './requestsModel';
import SelfActions from './SelfActions';
import { useHistoryOpeners } from './useHistoryOpeners';
import { useViewGate } from './useViewGate';

/**
 * It is the member's record with ONE tab bar, Overview · Service · Awards · Profile, then Learning (only behind the
 * Academy's own gate) and Settings after a hairline. The record is read once here: the header shows it on every tab, and
 * Profile edits its profile block. Learning and Settings need nothing from it and open even when it cannot be read.
 *
 * The record shows the person's service only. Their money is Finances' (My money) and their kit the Quartermaster's (the
 * Q-Record page): no money or kit card here, and no link that looks like one. Switching tabs is the app's View
 * Transition (lib/motion.ts) and each tab enters as the record does (its cards rise in turn: the record's sections by
 * enterIndex, the other tabs through .sf-stagger), folding under the device's and the member's reduce. What the member
 * can do about their record is in its header (SelfActions), never a rail beside it.
 */

/** The record's one tab bar here (its accessible name), and where Open your training record hands focus. */
const ME_TABS_LABEL = 'My record';

/** Your own training record (`academy_transcript`), in place of the v15 My learning tab (`academy_my`). */
function LearningTab() {
    return <div className="sf-stagger-2"><MeLearning /></div>;
}

/** Your profile, edited where it is shown; while the record loads, three quiet lines (a failure is the header's). */
function ProfilePanel({ selfId, source, onOpenSettings }: { selfId: number; source: PersonnelRecordState; onOpenSettings: () => void }) {
    if (source.status === 'ready' && source.record) {
        return (
            <ProfileTab
                userId={selfId}
                isSelf
                profile={source.record.profile}
                onSaved={source.retry}
                readSeq={source.seq}
                record={source.record}
                onOpenSettings={onOpenSettings}
            />
        );
    }
    return <div aria-busy="true" className="flex flex-col gap-2.5 max-w-xl"><SkeletonLine className="w-1/3" /><SkeletonLine className="w-2/3" /><SkeletonLine className="w-1/2" /></div>;
}

export default function MeView() {
    const { currentUser } = useAuth();
    const { orgMeta } = useData();
    // A request asked for from the header or People Ops opens Requests with its sheet (a test harness may not hold it).
    const { meTab, setMeTab, meRequest = null, clearMeRequest, setActiveView } = useNavigation();
    const gate = useViewGate();
    const learning = canOpenView('academy', gate);
    const tab: MeTab = meTabOpening(meTab, learning);
    const selfId = currentUser?.id ?? 0;
    const source = usePersonnelRecord(selfId, selfId > 0);
    // Your own history opens the operations and requests it lists (the HR self tabs did).
    const historyOpeners = useHistoryOpeners();
    // The court's Dispute under your own conduct entries (only where a court case can open for you).
    const [now] = useState(() => Date.now());
    const openCourtCase = historyOpeners.courtCase;
    const courtGate = useViewGateContext();
    // A landed certificate's Open your training record (Awards) replaces the panel that held the pressed button, so keyboard
    // focus is handed to the Learning tab once it is drawn, never left to fall to the page.
    const rootRef = useRef<HTMLDivElement>(null);
    const focusLearningRef = useRef(false);
    const openLearning = useCallback(() => {
        focusLearningRef.current = true;
        setMeTab('learning');
    }, [setMeTab]);
    useEffect(() => {
        if (!focusLearningRef.current) return;
        if (tab !== 'learning') { focusLearningRef.current = false; return; }
        const learningTab = rootRef.current?.querySelector<HTMLElement>(`[role="tablist"][aria-label="${ME_TABS_LABEL}"] [role="tab"][aria-selected="true"]`);
        if (!learningTab) return;
        focusLearningRef.current = false;
        learningTab.focus({ preventScroll: true });
    });

    if (!currentUser) return null;

    const requests = requestsTabShown(orgMeta?.features as Parameters<typeof moduleOn>[0], isClientTier(currentUser, orgMeta));
    const tabs: RecordExtraTab[] = [
        // Its own read: it opens even while the record cannot be read.
        ...(requests ? [{ key: 'requests', label: 'Requests', content: <RequestsTab ask={meRequest} onAsked={clearMeRequest} />, standalone: true }] : []),
        { key: 'profile', label: 'Profile', content: <ProfilePanel selfId={selfId} source={source} onOpenSettings={() => setMeTab('settings')} /> },
        ...(learning ? [{ key: 'learning', label: 'Learning', content: <LearningTab />, divider: true, standalone: true }] : []),
        { key: 'settings', label: 'Settings', content: <SettingsTab />, divider: !learning, standalone: true },
    ];

    return (
        <div ref={rootRef} className="h-full overflow-y-auto overflow-x-hidden" data-me-view={tab}>
            {/* Your record is a record page, its one h1 the bar's (the name below is the record's own heading). */}
            <PageBar icon="fa-users" crumbs={[{ label: 'Personnel', onClick: canOpenView('roster', gate) ? () => setActiveView('roster') : undefined }, { label: 'My record' }]} />
            <MemberRecord
                userId={selfId}
                actions={<SelfActions canRequest={requests} />}
                source={source}
                historyOpeners={historyOpeners}
                headerNote="Members see this page too."
                tab={tab}
                onTab={(k) => setMeTab(k as MeTab)}
                tabs={tabs}
                tabsLabel={ME_TABS_LABEL}
                conductActions={openCourtCase ? (entry) => <RecordDisputeSlot entry={entry} nowMs={now} gate={courtGate} onOpened={openCourtCase} /> : undefined}
                awardsExtra={<AwardsTrainingRecord memberId={selfId} onOpenRecord={learning ? openLearning : undefined} />}
            />
        </div>
    );
}
