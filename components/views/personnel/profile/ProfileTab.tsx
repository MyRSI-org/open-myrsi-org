import React, { useCallback, useMemo, useState } from 'react';
import type { MemberProfileView, OwnMemberProfile } from '../../../../types';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNow } from '../../../../hooks/useNow';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { LEASE_TICK_MS } from '../../../shared/ui/surface/Lease';
import MemberProfile from './MemberProfile';
import ProfileEditor from './ProfileEditor';
import {
    isOwnProfile,
    personFromRecord,
    personFromUser,
    viewOf,
    type ProfilePerson,
    type ProfileRecordSlice,
} from './profileModel';

/**
 * The Profile tab.
 *
 * `profile` is the record payload's `profile` key: an OwnMemberProfile for the member themselves
 * (the editor reads its `own` block from it), a MemberProfileView or null for anyone else (null =
 * nothing shown). Another member's profile is the viewer; the member's own is the editor, with
 * "See it as others do" drawing the viewer from exactly the keys a peer receives. After a save it
 * calls `onSaved` so the record refetches; until that lands the editor shows the saved state. With
 * `readSeq` (the record source's read numbers, `onSaved` returning the read it asked for) the saved
 * state holds until a read started after the save lands: a read started before it and landing
 * after it never puts the old words back.
 *
 * The issued half (name, rank, unit, positions, handle, specialisations, certifications,
 * commendations) comes from `record` when the mount has the payload — the server's projection for
 * this viewer — and otherwise from the signed-in member (self) or the roster row (another member).
 */
export interface ProfileTabProps {
    userId: number;
    isSelf: boolean;
    profile: MemberProfileView | OwnMemberProfile | null;
    /** The record reads again; returns that read's number when the source counts its reads (`readSeq`). */
    onSaved: () => unknown;
    /** The number of the read `profile` came from (usePersonnelRecord's `seq`). */
    readSeq?: number;
    /** The record the profile rode in on. Optional: without it the tab reads the session / the roster. */
    record?: ProfileRecordSlice | null;
    /** Opens the Settings tab (the RSI handle and the app timezone live there). */
    onOpenSettings?: () => void;
}

const ProfileTab: React.FC<ProfileTabProps> = ({ userId, isSelf, profile, onSaved, readSeq, record, onOpenSettings }) => {
    const { currentUser } = useAuth();
    const { allUsers, dutyMode, shiftFor, myShift } = useMembers();
    const { setActiveView } = useNavActions();
    const fmt = useFormatDate();
    const now = useNow(LEASE_TICK_MS);
    const [preview, setPreview] = useState(false);
    // The profile a save returned, held until a read started after the save lands (`until`, the read it asked for), or,
    // with no read numbers, while the record still carries the profile it replaced.
    const [saved, setSaved] = useState<{ base: OwnMemberProfile; value: OwnMemberProfile; until: number | null } | null>(null);

    const person = useMemo<ProfilePerson | null>(() => {
        if (record?.subject && record.subject.id === userId) return personFromRecord(record);
        const user = isSelf && currentUser?.id === userId ? currentUser : allUsers.find((u) => u.id === userId);
        return user ? personFromUser(user) : null;
    }, [record, userId, isSelf, currentUser, allUsers]);

    // Off is the absence of a shift; an org with duty off shows no line at all.
    const shift = dutyMode === 'off' ? null : (shiftFor(userId) ?? (isSelf ? myShift : null));
    const openSettings = useCallback(() => {
        if (onOpenSettings) onOpenSettings();
        else setActiveView('profile');
    }, [onOpenSettings, setActiveView]);

    const propOwn = isSelf && isOwnProfile(profile) ? profile : null;
    const holding = !!saved && (saved.until !== null && readSeq !== undefined ? readSeq < saved.until : saved.base === propOwn);
    const own = propOwn && saved && holding ? saved.value : propOwn;
    const handleSaved = useCallback((next: OwnMemberProfile) => {
        const asked = onSaved();
        if (propOwn) setSaved({ base: propOwn, value: next, until: typeof asked === 'number' ? asked : null });
    }, [propOwn, onSaved]);

    if (!isSelf) {
        // Only the view keys, whatever the mount handed in: never a switch or a stored word.
        return <MemberProfile person={person} profile={viewOf(profile)} shift={shift} now={now.getTime()} prefs={fmt.prefs} />;
    }

    if (!own) {
        return (
            <div role="alert" className="flex items-center gap-3 flex-wrap rounded-[13px] border border-line bg-panel px-4 py-4" data-testid="profile-unavailable">
                <span className="text-[13px] text-ink-2">Couldn&apos;t read this section.</span>
                <ActionButton variant="ghost" size="sm" onClick={() => { onSaved(); }}>Try again</ActionButton>
            </div>
        );
    }

    return (
        <div className="sf-stagger flex flex-col gap-[14px] min-w-0" data-testid="profile-tab">
            <div className="flex items-center justify-end">
                <ActionButton
                    variant="ghost"
                    size="sm"
                    icon={<i className="fa-regular fa-eye" />}
                    aria-pressed={preview}
                    onClick={() => setPreview((p) => !p)}
                    className="aria-pressed:border-accent-line aria-pressed:text-accent"
                >
                    See it as others do
                </ActionButton>
            </div>
            {preview
                ? <MemberProfile person={person} profile={viewOf(own)} shift={shift} now={now.getTime()} prefs={fmt.prefs} />
                : (
                    <ProfileEditor
                        own={own}
                        person={person}
                        timezone={currentUser?.timezone ?? null}
                        now={now}
                        onSaved={handleSaved}
                        onOpenSettings={openSettings}
                    />
                )}
        </div>
    );
};

export default ProfileTab;
