import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from '../../../../types';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { isClientTier } from '../../../../lib/clientTier';
import { TabStrip, type TabItem } from '../../../shared/ui';
import MemberRecord from '../../personnel/record/MemberRecord';
import ManagePanel from '../../personnel/record/ManagePanel';
import { managePermitted } from '../../personnel/record/manageGates';
import MembersRoster from '../../admin/console/people/MembersRoster';
import ClientsRegister from '../../admin/console/people/ClientsRegister';
import ClientRecord from '../../admin/console/people/ClientRecord';
import { useClientsState } from '../../admin/console/people/clientFacts';
import { useRosterState, type RosterScope } from '../../admin/console/people/rosterState';
import ConsoleSkeleton from '../../admin/console/shell/ConsoleSkeleton';
import { ReadFailed } from '../ReadFailed';
import { readOnboardingPage } from '../peopleOpsClient';
import { MANAGE_FILTER_WORDS, manageCounts, manageKeep, readOnboardingIds, type ManageFilter } from './managePeopleModel';

/**
 * People Ops › Manage › People: members and clients are people, not cases, so they leave Casework for this page. It mounts THE
 * roster and THE client register the console draws (one component each, every control on its own permission, hidden never
 * greyed) under the people tabs (`managePeopleModel.ts`: Members, Clients, Onboarding, No unit; the split by the system Client
 * ROLE ID), the kit TabStrip with each tab's count (tabs, not filter pills). A tab is the page's address (`&tab=`) and a history
 * step (reached by an arrow key, Home or End, the entry swapped). A person opens as THE member record with the staff tools as
 * its Manage tab, or THE client record, as Casework's Members and Clients did (the v15 HRMembersTab and HRClientRegisterTab,
 * retired here).
 *
 * Reads: the roster the app holds, and for the Onboarding count `people_onboarding` (hr:recruiter, People Ops on), read
 * whole or not at all.
 */
export interface ManagePeoplePageProps {
    filter: ManageFilter;
    /** The filters this viewer may open, in order (PEOPLE_OPS_NAV's Manage pages after their gates). */
    filters: readonly ManageFilter[];
    /** A tab pressed: a history step. */
    onFilter: (filter: ManageFilter) => void;
    /** A tab reached by an arrow key, Home or End: the entry swapped in place (absent: `onFilter`). */
    onKeyFilter?: (filter: ManageFilter) => void;
    /** The onboarding read, page by page (People Ops' client by default; a test hands its own). */
    loadOnboarding?: (limit: number, after: string | null) => Promise<{ tracks: ReadonlyArray<{ userId: number }>; next: string | null }>;
}

type OnboardingState = { status: 'loading' | 'ready' | 'error'; ids: ReadonlySet<number> | null };

export default function ManagePeoplePage({ filter, filters, onFilter, onKeyFilter, loadOnboarding = readOnboardingPage }: ManagePeoplePageProps) {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { allUsers, clientRoleId, rosterState } = useMembers();
    const roster = useRosterState();
    const clients = useClientsState();
    const [openId, setOpenId] = useState<number | null>(null);

    const wantsOnboarding = filters.includes('onboarding');
    const [onboarding, setOnboarding] = useState<OnboardingState>({ status: 'loading', ids: null });
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        if (!wantsOnboarding) return undefined;
        let live = true;
        void readOnboardingIds(loadOnboarding).then((ids) => {
            if (live) setOnboarding(ids ? { status: 'ready', ids } : { status: 'error', ids: null });
        });
        return () => { live = false; };
    }, [wantsOnboarding, loadOnboarding, nonce]);
    const retryOnboarding = () => { setOnboarding({ status: 'loading', ids: null }); setNonce((n) => n + 1); };

    // A tab changed (pressed, or Back to another address) closes the person open under the last one.
    const [seen, setSeen] = useState(filter);
    if (seen !== filter) {
        setSeen(filter);
        setOpenId(null);
    }

    const counts = useMemo(() => manageCounts(allUsers, clientRoleId, rosterState, onboarding.ids), [allUsers, clientRoleId, rosterState, onboarding.ids]);
    // Each tab's count where it can be told; a count that cannot (null) draws no number.
    const tabs: TabItem[] = useMemo(() => filters.map((k) => ({
        key: k, label: MANAGE_FILTER_WORDS[k], badge: counts[k] ?? undefined, testId: `manage-tab-${k}`,
    })), [filters, counts]);
    const keep = useMemo(() => manageKeep(filter, onboarding.ids), [filter, onboarding.ids]);
    const scope: RosterScope = useMemo(() => ({ keep, full: filter === 'members' }), [keep, filter]);
    const open = useCallback((u: User) => setOpenId(u.id), []);

    const person = openId === null ? null : allUsers.find((u) => u.id === openId) ?? null;
    if (person) {
        // A Client opens in the client record; the split is the Client ROLE ID (lib/clientTier.ts), never the derived tier.
        if (isClientTier(person, orgMeta)) {
            return (
                <div data-testid="manage-people-record" data-record="client">
                    <ClientRecord
                        client={person}
                        onBack={() => setOpenId(null)}
                        onPromoted={() => setOpenId(null)}
                        // The address holds the tab, not the open client: a request's way back names the tab it lands on.
                        requestOrigin={{ label: MANAGE_FILTER_WORDS[filter] }}
                    />
                </div>
            );
        }
        return (
            <div className="-mx-4 -my-4 md:-mx-8 md:-my-5" data-testid="manage-people-record" data-record="member">
                <MemberRecord
                    key={person.id}
                    userId={person.id}
                    manage={managePermitted(hasPermission) ? <ManagePanel onDemoted={() => setOpenId(null)} /> : undefined}
                    onBack={() => setOpenId(null)}
                    backLabel={MANAGE_FILTER_WORDS[filter]}
                />
            </div>
        );
    }

    // The tabs stay over every tab's body, so the reader can move on from a read that failed; the Onboarding list is not
    // drawn on a set that was not read.
    const body = filter === 'clients'
        ? <ClientsRegister state={clients} onOpen={open} />
        : filter === 'onboarding' && onboarding.status !== 'ready'
            ? (onboarding.status === 'loading'
                ? <ConsoleSkeleton rows={4} />
                : <ReadFailed what="who is onboarding" onRetry={retryOnboarding} />)
            : <MembersRoster state={roster} onOpen={open} scope={scope} />;
    return (
        <div className="flex flex-col gap-4" data-testid="manage-people" data-filter={filter}>
            {filters.length > 1 && (
                <TabStrip
                    items={tabs}
                    value={filter}
                    onChange={(k) => onFilter(k as ManageFilter)}
                    onKeySelect={onKeyFilter ? (k) => onKeyFilter(k as ManageFilter) : undefined}
                    idPrefix="manage-people"
                    aria-label="People"
                    className="mb-1"
                />
            )}
            <div id="manage-people-panel" role="tabpanel" aria-labelledby={`manage-people-tab-${filter}`} className="flex flex-col gap-4">
                {body}
            </div>
        </div>
    );
}
