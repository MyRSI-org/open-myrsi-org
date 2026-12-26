import React, { useEffect } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNavigation, type RecordTab } from '../../../../../contexts/NavigationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import MemberRecord from '../../../personnel/record/MemberRecord';
import ManagePanel from '../../../personnel/record/ManagePanel';
import { managePermitted } from '../../../personnel/record/manageGates';
import ConsolePage from '../shell/ConsolePage';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import MembersRoster from './MembersRoster';
import { useRosterOrder, useRosterState, type RosterState } from './rosterState';
import { idOfItem } from './personItem';

/**
 * People › Members (1d) and, on `item=<id>`, the member record (1e) — `?view=admin&page=people.members&item=42`.
 *
 * The record is THE record: `MemberRecord` with the staff tools as its Manage tab (`ManagePanel`), mounted under the console's breadcrumb, never redrawn here. Its tab
 * rides the address. The breadcrumb bar carries 1e's "28 of 412 in Rescue 3 ˄ ˅" — the place in the roster as it is filtered, and a step to the member before or after.
 * Somebody on the system Client ROLE ID opened at this address goes to their client record instead (they are not a member, whatever their set is called).
 */
export default function MembersPage({ page, item }: ConsolePageRenderProps) {
    const state = useRosterState();
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const id = idOfItem(item);
    if (id !== null) return <MemberRecordPage id={id} state={state} />;
    return (
        <ConsolePage
            page={page}
            footnoteVerb="see"
            explainer="Everyone with a service record."
        >
            <MembersRoster
                state={state}
                onOpen={(u) => setItem(String(u.id))}
                onOpenCapacity={canOpenConsolePage('platform.capacity', ctx) ? () => open('platform.capacity') : undefined}
            />
        </ConsolePage>
    );
}

const STEP = 'inline-flex size-7 max-md:size-11 items-center justify-center rounded-md text-dim hover:text-ink hover:bg-ghost disabled:opacity-40 disabled:pointer-events-none outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

function MemberRecordPage({ id, state }: { id: number; state: RosterState }) {
    const { hasPermission } = useAuth();
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const { allUsers, clientRoleId } = useMembers();
    const { recordTab, setRecordTab, replaceRecordTab } = useNavigation();
    const { ids, unitOf } = useRosterOrder(state);
    const person = allUsers.find((u) => u.id === id) ?? null;
    // A departed member sits on the Client role but is not a client: their record stays here.
    const isClient = person !== null && !person.departedAt && typeof clientRoleId === 'number' && person.roleId === clientRoleId;
    const canClients = canOpenConsolePage('people.clients', ctx);

    // A client at a member address is shown where clients are (or back to the list for a viewer without Clients).
    useEffect(() => {
        if (!isClient) return;
        if (canClients) open('people.clients', String(id));
        else setItem(null);
    }, [isClient, canClients, open, setItem, id]);

    const at = ids.indexOf(id);
    const unit = unitOf(id);
    const meta = at < 0 ? null : (
        <span className="flex items-center gap-1.5" data-testid="record-position">
            <span className="tabular-nums">
                {`${grouped(at + 1)} of ${grouped(ids.length)}`}
                {/* On a phone the bar keeps the count and the steps; the unit is on the record itself. */}
                {unit && <span className="max-sm:hidden">{` in ${unit}`}</span>}
            </span>
            <button type="button" className={STEP} aria-label="Previous member" disabled={at === 0} onClick={() => setItem(String(ids[at - 1]))}>
                <i className="fa-solid fa-chevron-up text-[10px]" aria-hidden="true" />
            </button>
            <button type="button" className={STEP} aria-label="Next member" disabled={at === ids.length - 1} onClick={() => setItem(String(ids[at + 1]))}>
                <i className="fa-solid fa-chevron-down text-[10px]" aria-hidden="true" />
            </button>
        </span>
    );

    if (isClient) return null;
    return (
        <ConsolePage page="people.members" chrome="legacy" footnoteVerb="see" crumbs={['People', 'Members', person?.name ?? 'Member']} meta={meta} onBack={() => setItem(null)}>
            <MemberRecord
                key={id}
                userId={id}
                manage={managePermitted(hasPermission) ? (
                    <ManagePanel onDemoted={(uid) => (canClients ? open('people.clients', String(uid)) : setItem(null))} />
                ) : undefined}
                tab={recordTab}
                onTab={(k, how) => (how?.replace ? replaceRecordTab(k as RecordTab) : setRecordTab(k as RecordTab))}
                tabsLabel="Member record"
            />
        </ConsolePage>
    );
}
