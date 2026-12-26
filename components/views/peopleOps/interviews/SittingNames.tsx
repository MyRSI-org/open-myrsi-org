import React from 'react';
import { MemberPeek } from '../../../shared/ui';
import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import { sittingIds } from './interviewsModel';

/**
 * Everyone sitting, in sittingWords' order and words ("you + Brandt"), each other member's name hung in the chip's link and
 * card (MemberPeek, on the chip's gate: a member on the roster for a viewer who may open records, else the name alone).
 */
export function SittingNames({ row, viewerId, nameOf, now }: {
    row: PeopleInterviewRow;
    viewerId: number;
    nameOf: (userId: number) => string;
    now?: number;
}) {
    const ids = sittingIds(row, viewerId);
    if (ids.length === 0) return null;
    return (
        <>
            {ids.map((id, i) => (
                <React.Fragment key={id}>
                    {i > 0 && ' + '}
                    {id === viewerId ? 'you' : <MemberPeek userId={id} now={now}>{nameOf(id)}</MemberPeek>}
                </React.Fragment>
            ))}
        </>
    );
}
