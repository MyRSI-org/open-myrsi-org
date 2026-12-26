import React, { useMemo } from 'react';
import { useMembers } from '../../../../contexts/MembersContext';
import { wireShiftState } from '../../../../lib/duty';
import { toChipData } from '../../../../lib/memberChip';
import type { DutyShiftWire, User } from '../../../../types';
import { MemberChip } from '../../../shared/ui';
import { WidgetEmpty } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { capRows } from './rowHelpers';

/**
 * ON DUTY NOW (design 1a): the shift board joined to the roster for a name — never the roster's
 * `isDuty` flag (Foundation 03). A row is one LIVE shift, read at `now`: the member chip (26px
 * avatar or initials, the name), the role word on the right (the shift's declared capability,
 * else the member's rank, else nothing) and a 6px dot — ok when they can go now, warn when
 * tasked, with the word beside it for a reader who cannot see the hue. The COUNT is the
 * frame's; the body only lists.
 *
 * The person is the member chip: it links to their record when the viewer can open records and
 * the member is on the roster the viewer holds; otherwise it is their name. Mode off says so;
 * shifts stripped for this viewer with a count above zero say the names are not theirs to see; a
 * board that could not be read says that, never "nobody".
 */

interface Unit {
    shift: DutyShiftWire;
    user: User;
    state: 'available' | 'tasked';
}

const DOT: Record<Unit['state'], string> = { available: 'bg-ok', tasked: 'bg-warn' };
const WORD: Record<Unit['state'], string> = { available: 'Available', tasked: 'Tasked' };

function DutyRow({ unit, now }: { unit: Unit; now: number }) {
    const { shift, user, state } = unit;
    const role = shift.capability?.trim() || user.rank?.name?.trim() || null;
    return (
        <div role="listitem" data-testid="widget-row" className="flex w-full items-center gap-[11px] px-[17px] py-[9px]">
            {/* The row's own dot says the state; the chip draws no second one. */}
            <MemberChip person={toChipData(user)} userId={user.id} density="row" meta={null} shift={null} now={now} className="flex-1" />
            {role && <span className="shrink-0 font-mono text-[10px] uppercase leading-none text-mute">{role}</span>}
            <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${DOT[state]}`} />
            <span className="sr-only">{WORD[state]}</span>
        </div>
    );
}

export default function OnDutyNowWidget({ now }: HomeWidgetBodyProps) {
    const { dutyMode, onDutyCount, shifts, allUsers, dutyUnknown } = useMembers();

    const units = useMemo<Unit[]>(() => {
        const byId = new Map(allUsers.map((u) => [u.id, u] as const));
        const out: Unit[] = [];
        for (const shift of shifts) {
            const state = wireShiftState(shift, now);
            if (state === 'lapsed') continue;
            const user = byId.get(shift.userId);
            if (!user) continue; // No name to draw: the dispatch board drops these too.
            out.push({ shift, user, state });
        }
        // Who can go NOW first, then by name.
        out.sort((a, b) => (a.state === b.state ? a.user.name.localeCompare(b.user.name) : a.state === 'available' ? -1 : 1));
        return out;
    }, [shifts, allUsers, now]);

    if (dutyMode === 'off') return <WidgetEmpty>This org does not run shifts.</WidgetEmpty>;
    if (dutyUnknown === true) return <WidgetEmpty>Couldn&apos;t read duty.</WidgetEmpty>;

    if (units.length === 0) {
        if (onDutyCount > 0) return <WidgetEmpty>{onDutyCount} on duty. Names are not yours to see.</WidgetEmpty>;
        return <WidgetEmpty>Nobody is on duty.</WidgetEmpty>;
    }

    const { shown } = capRows(units);

    return (
        <div role="list" className="flex flex-col py-1.5">
            {shown.map((unit) => <DutyRow key={unit.shift.id} unit={unit} now={now} />)}
        </div>
    );
}
