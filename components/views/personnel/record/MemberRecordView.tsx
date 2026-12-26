import React from 'react';
import { PageBar } from '../../../shared/ui';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNavigation, type RecordTab } from '../../../../contexts/NavigationContext';
import { usePersonnelRecord } from '../../../../hooks/usePersonnelRecord';
import ProfileTab from '../profile/ProfileTab';
import MemberRecord, { type RecordExtraTab } from './MemberRecord';
import { UNAVAILABLE_LINE } from './RecordSection';
import ManageMount from './ManageMount';
import { AwardsTrainingRecordPart, manageTabIntent, MeViewEntry } from './recordCode';
import { leadsAnyUnit, managePermitted } from './manageGates';
import { useMembers } from '../../../../contexts/MembersContext';
import { useHistoryOpeners } from './useHistoryOpeners';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';

/**
 * The `member-record` view. Another member → their record (with the Manage tab when the viewer holds
 * a staff permission) and, when they have offered anything, their profile as a tab; yourself, or
 * nobody named → your own surface on Overview. The member comes from NavigationContext's
 * `viewingMemberId`, which `setActiveView` always clears and only `viewMemberProfile` sets, so a bare
 * `member-record` can never show somebody else.
 *
 * The record's tab is the address's (`&tab=service`, NavigationContext `recordTab`), so it deep-links, survives a
 * reload and Back walks it. A Profile tab named for a member who offers none opens Overview, and the address is
 * corrected to it (a replace).
 *
 * A profile that could not be READ is not a profile that offers nothing: the server says so
 * (`profileUnavailable`), and the Profile tab stays, saying it could not load, with Try again.
 *
 * Your own surface, the Manage tab's tools and the Awards tab's training record are code of their own (recordCode.ts), so
 * another member's Overview fetches none of them; whether the Manage tab exists is decided without its tools
 * (ManageMount), so it is never drawn late and `&tab=manage` still opens.
 *
 * A personnel record shows the person's service only. An officer reaches the member's money in Finances
 * (`page=member`, finance:approve) and their kit on the Q-Record page (qm:manage), never a card here.
 */
function OtherMember({ userId }: { userId: number }) {
    const { hasPermission, currentUser } = useAuth();
    const { units } = useMembers();
    const { setActiveView, recordTab, setRecordTab, replaceRecordTab } = useNavigation();
    // A unit lead gets the panel too (it draws only their Propose a transfer, on a member of their unit).
    const handManage = managePermitted(hasPermission) || leadsAnyUnit(units ?? [], currentUser?.id);
    const source = usePersonnelRecord(userId);
    const historyOpeners = useHistoryOpeners();
    const ready = source.status === 'ready';
    // A profile the member has not offered anything on is absent, not an empty tab.
    const profile = ready ? source.record?.profile ?? null : null;
    const unavailable = ready && source.record?.profileUnavailable === true;
    const name = ready ? source.record?.subject.name ?? null : null;
    const tabs: RecordExtraTab[] = profile !== null || unavailable ? [{
        key: 'profile',
        label: 'Profile',
        content: profile !== null ? (
            <ProfileTab userId={userId} isSelf={false} profile={profile} onSaved={source.retry} />
        ) : (
            <ReadFailed words={UNAVAILABLE_LINE} onRetry={source.retry} data-testid="profile-unavailable" />
        ),
    }] : [];
    return (
        <div className="h-full overflow-y-auto overflow-x-hidden">
            {/* A record page leads with its way back, the crumbs-only bar, then the record and its tabs. */}
            <PageBar icon="fa-users" crumbs={[{ label: 'Personnel', onClick: () => setActiveView('roster') }, { label: name ?? 'Member record' }]} />
            <MemberRecord
                userId={userId}
                source={source}
                manage={handManage ? <ManageMount /> : undefined}
                manageIntent={manageTabIntent}
                historyOpeners={historyOpeners}
                tab={recordTab}
                onTab={(k, how) => (how?.replace ? replaceRecordTab(k as RecordTab) : setRecordTab(k as RecordTab))}
                tabs={tabs}
                tabsLabel="Member record"
                awardsExtra={<AwardsTrainingRecordPart memberId={userId} />}
            />
        </div>
    );
}

export default function MemberRecordView() {
    const { currentUser } = useAuth();
    const { viewingMemberId } = useNavigation();
    if (!currentUser) return null;
    if (viewingMemberId === null || viewingMemberId === currentUser.id) return <MeViewEntry />;
    return <OtherMember key={viewingMemberId} userId={viewingMemberId} />;
}
