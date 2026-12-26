import React from 'react';
import { useMembers } from '../../contexts/MembersContext';
import { AcademySkeleton, AcademyUnavailable } from '../views/academy/learning/learningParts';

/**
 * What a member picker (Academy's, and one whose roster is `rosterUnread`) draws when it found nobody. "Nobody matches."
 * only once the roster was read; while it is being read, a skeleton; when the read came back without it, "Couldn't read the
 * members." with Try again (it reads the roster again). Never a confident nobody over a roster not read, nor over a roster
 * window that was cut (usersMeta.saturated, ROSTER_CAP): then only "nobody listed here".
 */
export default function MemberPickEmpty({ testId }: { testId?: string }) {
    const { rosterState, refreshRoster, usersMeta } = useMembers();
    if (rosterState === 'loaded') return <p className="text-[12.5px] text-mute" data-testid={testId}>{usersMeta?.saturated === true ? 'Nobody listed here matches.' : 'Nobody matches.'}</p>;
    if (rosterState === 'pending') return <AcademySkeleton rows={2} label="Reading the members" className="px-0 py-1" />;
    return <AcademyUnavailable what="the members" onRetry={() => { void refreshRoster(); }} className="px-0 py-1" data-testid={testId} />;
}
