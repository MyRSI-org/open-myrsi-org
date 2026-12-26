import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { ActionButton } from '../../../shared/ui';
import type { GovMemberSeat, GovOffice } from '../../../../lib/governmentReads';
import { fetchGovRead, type GovRead } from '../../government/shell/useGovRead';
import { useMemberSeats } from './memberSeats';
import RecordSection, { TRY_AGAIN } from './RecordSection';
import { dayMonthYear } from './recordFormat';
import { joinAnd, lineEnds, selfSourceLines, type SeatGrants } from './officeGrantSource';

/**
 * From your offices: on the member's OWN record, what reaches them only through an office, each permission in its words, the
 * office it comes through and until when. The set is the member's own session (`officePermissions`, `officeGrantsUntil`,
 * resolved on the server for them alone); the office behind each one is read from their own seats (`gov_member_seats`) and
 * each seat's office record (`gov_office`: what it gives now and the catalogue's words). Nothing new is read about anybody
 * else, and nothing is drawn when no office gives them anything. A seat or office that could not be read keeps the
 * permission's line, says it could not tell which office, and offers Try again. Each office links its record, as Posts held
 * does, only where the viewer may open Government (`openOffice`). The seats are the Overview's one read (`seatsRead`, shared
 * with Posts held: memberSeats.ts); standing alone, the section reads them itself.
 */

function landOffice(raw: unknown): GovOffice | null {
    const r = raw as Partial<GovOffice> | null;
    return r && typeof r === 'object' && r.office && typeof r.office.id === 'number' && r.carries && typeof r.carries === 'object' ? r as GovOffice : null;
}

type OfficesRead = { key: string; status: 'loading' | 'ok' | 'error'; seats: SeatGrants[] };
const NO_SEATS: SeatGrants[] = [];
const NO_PERMS: string[] = [];

export default function OfficeGrantsSection({ memberId, timeZone, enterIndex, openOffice, seatsRead: shared }: {
    memberId: number;
    timeZone?: string | null;
    enterIndex?: number;
    /** Open an office's record (the record mount's `historyOpeners.office`); absent where the viewer may not open Government. */
    openOffice?: (officeId: number) => void;
    /** The member's seats as the Overview reads them once for both its parts; absent, the section reads them itself. */
    seatsRead?: GovRead<GovMemberSeat[]>;
}) {
    const { currentUser } = useAuth();
    const own = currentUser?.id === memberId;
    const officePermissions = currentUser?.officePermissions;
    const perms = useMemo(() => (own && Array.isArray(officePermissions) ? officePermissions : NO_PERMS), [own, officePermissions]);
    const until = own ? currentUser?.officeGrantsUntil ?? null : null;
    const any = perms.length > 0;

    const ownRead = useMemberSeats(memberId, shared === undefined && any);
    const seatsRead = shared ?? ownRead;
    const seats = seatsRead.state.status === 'ok' ? seatsRead.state.data : null;
    const key = seats ? seats.map((s) => `${s.office.id}:${s.termEndsAt ?? ''}`).join(',') : '';
    const [offices, setOffices] = useState<OfficesRead>({ key: '', status: 'loading', seats: [] });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!seats) return undefined;
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            const reads = await Promise.all(seats.map((s) => fetchGovRead(`gov_office&id=${s.office.id}`, landOffice)));
            if (cancelled) return;
            const out: SeatGrants[] = seats.map((s, i) => {
                const r = reads[i];
                const grants = r.status === 'ok' ? r.data.carries.grants : null;
                const labels = r.status === 'ok' && r.data.carries.grantLabels?.state === 'ok' ? r.data.carries.grantLabels.data : {};
                return {
                    officeId: s.office.id,
                    officeName: s.office.name,
                    termEndsAt: s.termEndsAt,
                    inForce: grants && grants.state === 'ok' ? grants.data.inForce : null,
                    labels,
                };
            });
            setOffices({ key, status: out.every((s) => s.inForce !== null) ? 'ok' : 'error', seats: out });
        })();
        return () => { cancelled = true; };
    }, [seats, key, attempt]);

    const placed = offices.key === key && seats !== null ? offices.seats : NO_SEATS;
    const lines = useMemo(() => selfSourceLines(perms, until, placed), [perms, until, placed]);
    if (!any) return null;
    const reading = seatsRead.state.status === 'loading' || (seats !== null && offices.key !== key);
    const failed = seatsRead.state.status === 'error' || seatsRead.state.status === 'gone' || (offices.key === key && offices.status === 'error');
    const day = (iso: string | null) => (iso ? dayMonthYear(iso, timeZone) : null);

    return (
        <RecordSection id="record-office-grants" title="From your offices" owner="people" count={lines.length} icon="fa-solid fa-key" tone="accent" enterIndex={enterIndex}>
            <ul className="flex flex-col gap-3" aria-busy={reading || undefined} data-testid="office-grant-lines">
                {lines.map((l) => {
                    const ends = l.unplaced ? l.fallbackUntil : lineEnds(l);
                    const when = ends ? `until ${day(ends)}` : 'while you hold it';
                    return (
                        <li key={l.permission} className="flex items-start gap-2.5 min-w-0" data-office-grant={l.permission}>
                            <i className="fa-solid fa-key mt-[3px] w-3.5 shrink-0 text-center text-[11px] text-accent" aria-hidden="true" />
                            <span className="min-w-0">
                                <span className="block text-[13px] font-semibold text-ink">{l.label ?? l.permission}</span>
                                <span className="mt-0.5 block text-[12px] leading-[1.45] text-mute" data-testid="office-grant-source">
                                    {'Given by '}
                                    {l.unplaced ? 'an office you hold' : openOffice ? l.offices.map((o, i) => (
                                        <React.Fragment key={o.id}>
                                            {i === 0 ? '' : i === l.offices.length - 1 ? ' and ' : ', '}
                                            <a
                                                href={`?view=government&page=overview&office=${o.id}`}
                                                onClick={(e) => { e.preventDefault(); openOffice(o.id); }}
                                                className="font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-accent hover:decoration-accent"
                                                data-testid="office-grant-office-link"
                                            >
                                                {o.name}
                                            </a>
                                        </React.Fragment>
                                    )) : joinAnd(l.offices.map((o) => o.name))}
                                    {` ${when}`}
                                </span>
                            </span>
                        </li>
                    );
                })}
            </ul>
            {failed && (
                <p className="mt-2.5 flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status" data-testid="office-grant-unplaced">
                    <span>{"Couldn't check which office gives each one."}</span>
                    <ActionButton variant="link" size="sm" onClick={() => { void seatsRead.reload(); setAttempt((n) => n + 1); }}>{TRY_AGAIN}</ActionButton>
                </p>
            )}
        </RecordSection>
    );
}
