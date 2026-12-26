import React, { useRef, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { formatUserTime, type FormatPrefs } from '../../../lib/time';
import type { DutyElementWire, DutySeat } from '../../../types';
import { ActionButton, Field, MonoLabel, ReadFailed, Segmented, Select, SkeletonRows } from '../ui';
import { useCrewActs } from './crewActs';
import { useCrewShips } from './crewShips';

/*
 * The ship a crew (or a member alone on duty) flies, and the member's own seat: one implementation for Personnel's Your
 * crew and the crew branch (the header's shift panel, Dispatch's Crews tab). Both act on the viewer's own live shift.
 */

/**
 * What the element flies as the board projected it, with Set ship or Change ship. Absent on the wire (Fleet off, or no
 * fleet:view): nothing is drawn. The control is drawn only where the server would take it: a member's own ships
 * (`fleet:manage_own`) or fleet staff's org ships (`fleet:manage`), and never over a ship another member lent, except for
 * fleet staff. Pressing it reads the ships; setting one books it until the element stands down, and says so first,
 * with what frees it sooner. A
 * refusal is said on the field in the server's words.
 */
export function CrewShip({ element, prefs, canSet }: {
    element: DutyElementWire;
    prefs?: FormatPrefs;
    /** user:toggle_duty, and the viewer's own live shift is in this element. */
    canSet: boolean;
}) {
    const { hasPermission } = useAuth();
    const { busy, setShip } = useCrewActs();
    const staff = hasPermission('fleet:manage');
    const set = element.hull ?? null;
    const { ships, load } = useCrewShips(staff, set?.hull?.id ?? null);
    const [open, setOpen] = useState(false);
    const [pick, setPick] = useState('');
    const [refusal, setRefusal] = useState<string | null>(null);
    const openerRef = useRef<HTMLElement>(null);

    const solo = element.kind === 'solo';
    const mayChange = canSet && (staff || (hasPermission('fleet:manage_own') && (set === null || set.hull?.mine === true)));
    if (element.hull === undefined || (solo && set === null && !mayChange)) return null;

    const hull = set?.hull ?? null;
    const name = set ? hull?.name ?? hull?.ship?.name ?? 'A ship' : null;
    const owner = hull ? (hull.orgOwned ? 'The org’s' : hull.mine ? 'Yours' : hull.owner ? `${hull.owner.name}’s` : null) : null;
    const due = element.standsDownAt ? `, now due at ${formatUserTime(element.standsDownAt, prefs)}` : '';

    const toggle = () => {
        setPick('');
        setRefusal(null);
        setOpen(!open);
        if (!open) void load();
    };
    const send = async (userShipId: number | null) => {
        if (busy) return;
        setRefusal(null);
        const words = await setShip(userShipId);
        if (words !== null) { setRefusal(words); return; }
        setOpen(false);
        openerRef.current?.focus();
    };
    const submit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (pick) void send(Number(pick));
        else setRefusal('Pick a ship.');
    };
    const options = (org: boolean) => (ships.status === 'ok' ? ships.rows.filter((r) => r.org === org) : [])
        .map((r) => <option key={r.id} value={r.id}>{r.label}</option>);
    const [own, orgs] = [options(false), options(true)];

    return (
        <div className="flex flex-col gap-2" data-testid="crew-ship">
            <div className="flex min-h-10 items-center gap-2.5 rounded-[8px] border border-line px-3 py-1.5" data-testid="your-crew-hull">
                <i aria-hidden="true" className="fa-solid fa-shuttle-space text-[12px] text-faint" />
                <div className="min-w-0 flex-1" data-capture="classified">
                    {set ? (
                        <>
                            <p className="truncate text-[12.5px] font-semibold text-ink">{name}</p>
                            <MonoLabel as="p" size="xs" tone="dim" weight="normal" className="tracking-[0.06em]">
                                {[owner, `Booked until ${formatUserTime(set.until, prefs)}`].filter(Boolean).join(' · ')}
                            </MonoLabel>
                        </>
                    ) : <span className="text-[12.5px] text-mute">No ship set</span>}
                </div>
                {mayChange && (
                    <ActionButton ref={openerRef} variant="ghost" size="sm" className="shrink-0 max-md:min-h-11" aria-expanded={open} onClick={toggle}>
                        {set ? 'Change ship' : 'Set ship'}
                    </ActionButton>
                )}
            </div>
            {mayChange && open && (
                <form onSubmit={submit} aria-label="Set the ship" className="flex flex-col gap-2.5 rounded-[8px] border border-line bg-panel-2 p-3" data-testid="crew-ship-form">
                    <p className="text-[12px] leading-[1.5] text-ink-2" data-testid="crew-ship-books">
                        {`Setting a ship books it until ${solo ? 'you go off duty' : 'the crew stands down'}${due}. Nobody else can book it until then. ${solo
                            ? 'It is freed sooner if you form or join a crew.'
                            : 'Your own ship is freed sooner if you leave the crew or go off duty.'}`}
                    </p>
                    {ships.status === 'loading' && <SkeletonRows rows={1} bar="h-11" label="Loading the ships" />}
                    {ships.status === 'unavailable' && <ReadFailed words="The ships couldn’t be read." onRetry={load} />}
                    {ships.status === 'ok' && ships.rows.length === 0 && <p className="text-[12.5px] text-mute">{set ? 'There is no other ship to set.' : 'There is no ship to set.'}</p>}
                    {ships.status === 'ok' && ships.rows.length > 0 && (
                        <Field label="Ship" error={refusal ?? undefined} hint={ships.first !== null ? `The list shows the first ${ships.first} ships.` : undefined} data-capture="classified">
                            <Select value={pick} onChange={(e) => { setPick(e.target.value); setRefusal(null); }}>
                                <option value="">Pick a ship</option>
                                {orgs.length > 0 ? (
                                    <>
                                        {own.length > 0 && <optgroup label="Yours">{own}</optgroup>}
                                        <optgroup label="The org’s">{orgs}</optgroup>
                                    </>
                                ) : own}
                            </Select>
                        </Field>
                    )}
                    {refusal !== null && !(ships.status === 'ok' && ships.rows.length > 0) && <p role="alert" className="text-[12px] text-risk">{refusal}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                        {set && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void send(null); }}>Take it off</ActionButton>}
                        {ships.status === 'ok' && ships.rows.length > 0 && (
                            <ActionButton type="submit" variant="primary" size="sm" className="max-md:min-h-11" loading={busy} disabled={busy}>Book and set</ActionButton>
                        )}
                    </div>
                </form>
            )}
        </div>
    );
}

/** The viewer's own seat in their crew: one member flies (the server's rule), so a taken pilot seat is refused in words. */
export function CrewSeat({ crew, myShiftId }: { crew: DutyElementWire; myShiftId: string }) {
    const { busy, setSeat } = useCrewActs();
    const [asked, setAsked] = useState<DutySeat | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const seat = crew.members.find((m) => m.shiftId === myShiftId)?.seat;
    if (!seat) return null;
    const choose = async (next: string) => {
        if (busy || asked !== null || next === seat) return;
        setRefusal(null);
        setAsked(next as DutySeat);
        setRefusal(await setSeat(next as DutySeat));
        setAsked(null);
    };
    return (
        <div className="flex flex-col gap-1.5" data-testid="crew-seat">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span aria-hidden="true" className="text-[12.5px] text-ink-2">Your seat</span>
                <Segmented
                    label="Your seat"
                    size="sm"
                    value={asked ?? seat}
                    onChange={(v) => { void choose(v); }}
                    options={[{ value: 'pilot', label: 'Pilot' }, { value: 'crew', label: 'Crew' }]}
                />
            </div>
            {refusal !== null && <p role="alert" className="text-[12px] text-risk">{refusal}</p>}
        </div>
    );
}
