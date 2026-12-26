import React from 'react';
import { ActionRequiredContext, OwedVotesHandContext, useActionRequiredFeed } from '../hooks/useActionRequired';
import { PeopleNeedsContext } from '../hooks/usePeopleNeeds';

/**
 * What needs the member, and what happened: ONE feed for the bell, the member home and its rail (hooks/useActionRequired.ts),
 * so its two reads go once however many of them are on screen (and each opening of Home asks `people_needs_you` again). Mounted once in DashboardApp, inside every provider the feed
 * uses. A signed-out viewer's feed is empty and reads nothing; a Client's reads neither of the two (their bell is the spine's
 * rows and their own requests). The home strip hands its owed votes up through it (OwedVotesHandContext), for the bell's
 * "Cast your vote" fallback.
 */
export function ActionRequiredProvider({ children }: { children: React.ReactNode }) {
    const { feed, peopleNeeds, handOwedVotes } = useActionRequiredFeed();
    return (
        <OwedVotesHandContext value={handOwedVotes}>
            <PeopleNeedsContext value={peopleNeeds}>
                <ActionRequiredContext value={feed}>{children}</ActionRequiredContext>
            </PeopleNeedsContext>
        </OwedVotesHandContext>
    );
}
