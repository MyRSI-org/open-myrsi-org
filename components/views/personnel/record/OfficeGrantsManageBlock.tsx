import React, { useEffect } from 'react';
import { ActionButton } from '../../../shared/ui';
import type { MemberOfficeGrantsRead } from '../../../../lib/officeGrantContracts';
import { useMemberUpdates, useOfficeGrantUpdates } from '../../../../contexts/DataCoreContext';
import { useGovRead } from '../../government/shell/useGovRead';
import ManageBlock from './ManageBlock';
import { TRY_AGAIN } from './RecordSection';
import { dayMonthYear } from './recordFormat';
import { givenByWords, landMemberOfficeGrants, lineEnds } from './officeGrantSource';

/**
 * From offices: on another member's Manage tab, for a viewer holding admin:config:roles (the permission sets' owner),
 * what reaches THIS member only through an office now: each permission in its words, the office that gives it and until
 * when. It answers "why can this member suddenly approve withdrawals" where their role is managed. One read
 * (`member_office_grants`, admin:config:roles, Client-denied, ONE 404 for anyone who is not a live member here), never
 * the roster or the member's detail. Drawn only when something reaches them, or the read failed (never "none" for "could
 * not tell"); when it is the tab's only block it says so in one line instead, so the tab is never empty. It reads again
 * on a Government relay, a `user_update` naming the member, one that names nobody (a policy save or a Government switch
 * move, `{ self: true }`, and a bulk role change: DataCoreContext's office-grant ears) and when the browser tab comes
 * back into view.
 */
export default function OfficeGrantsManageBlock({ memberId, memberName, timeZone, enterIndex, alone = false }: {
    memberId: number;
    memberName: string;
    timeZone?: string | null;
    enterIndex?: number;
    /** The Manage tab's only block: a member nothing reaches is said in one line rather than leaving the tab empty. */
    alone?: boolean;
}) {
    const read = useGovRead<MemberOfficeGrantsRead>(`member_office_grants&id=${memberId}`, landMemberOfficeGrants, (d) => d.kind === 'structure' || d.kind === 'election');
    const { reload } = read;
    useMemberUpdates(memberId, () => { void reload(); });
    useOfficeGrantUpdates(() => { void reload(); });
    useEffect(() => {
        if (typeof document === 'undefined') return undefined;
        const onShow = () => { if (document.visibilityState === 'visible') void reload(); };
        document.addEventListener('visibilitychange', onShow);
        return () => document.removeEventListener('visibilitychange', onShow);
    }, [reload]);

    const state = read.state;
    const day = (iso: string | null) => (iso ? dayMonthYear(iso, timeZone) : null);
    const d = state.status === 'ok' ? state.data : null;
    const nothing = d !== null && (!d.governmentOn || !d.grantsEnabled || d.grants.length === 0);
    // Not the only block: drawn only once it has something to say (a grant, or a read that failed).
    if (!alone && (state.status === 'loading' || nothing)) return null;

    return (
        <ManageBlock title="From offices" testId="office-grants" enterIndex={enterIndex} busy={state.status === 'loading'}>
            {state.status === 'loading' && <div aria-hidden="true" className="h-9 rounded-lg bg-well animate-pulse" />}
            {(state.status === 'error' || state.status === 'gone') && (
                <p className="flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status" data-testid="manage-office-grants-unavailable">
                    <span>{"Couldn't check what their offices give them."}</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void reload(); }}>{TRY_AGAIN}</ActionButton>
                </p>
            )}
            {d && !d.governmentOn && <p className="text-[12.5px] text-mute" data-testid="manage-office-grants-off">Government is off, so no office gives anyone anything.</p>}
            {d && d.governmentOn && !d.grantsEnabled && <p className="text-[12.5px] text-mute" data-testid="manage-office-grants-off">Offices don’t grant permissions here, so everything they can do comes from their role.</p>}
            {d && d.governmentOn && d.grantsEnabled && d.grants.length === 0 && <p className="text-[12.5px] text-mute" data-testid="manage-office-grants-none">{`Nothing reaches ${memberName} through an office: everything they can do comes from their role.`}</p>}
            {d && !nothing && (
                <ul className="flex flex-col gap-2.5" data-testid="manage-office-grants">
                    {d.grants.map((g) => {
                        const ends = lineEnds(g);
                        return (
                            <li key={g.permission} className="flex items-start gap-2.5 min-w-0" data-office-grant={g.permission}>
                                <i className="fa-solid fa-key mt-[3px] w-3.5 shrink-0 text-center text-[11px] text-accent" aria-hidden="true" />
                                <span className="min-w-0">
                                    <span className="block text-[13px] font-semibold text-ink">{g.label ?? g.permission}</span>
                                    <span className="mt-0.5 block text-[12px] leading-[1.45] text-mute" data-testid="manage-office-grant-source">
                                        {givenByWords(g.offices.map((o) => o.name), ends ? day(ends) : null, 'while they hold it')}
                                    </span>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
        </ManageBlock>
    );
}
