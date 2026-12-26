import React, { useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton, Field, TextInput } from '../../../shared/ui';
import MemberPickEmpty from '../../../shared/MemberPickEmpty';
import type { AcademyPerson } from '../../../../lib/academyReads';
import { PersonChip } from '../learning/learningParts';
import { teacherCandidates } from './buildModel';
import type { MemberTicks } from './useMemberTicks';

/**
 * The Academy's member pickers: the members off the Client role by its ROLE ID (none without it: fail closed,
 * teacherCandidates), not already on what is being filled, found by name or handle, 20 a search. The tick list keeps its
 * ticks across searches (the ticked always drawn first, so a tick made under another search stays in sight) and sends them in
 * one go; the add list sends one member a press, for an act that takes one, and its search takes the focus as the row it was
 * pressed on leaves. `searchRef` is the search field, for a send outside the list that takes its button away.
 */
const PICK_CAP = 20;

function useCandidates(exclude: ReadonlySet<number>, q: string, canTeach: ReadonlySet<number> | null) {
    const { members = [], orgMeta } = useData();
    const clientRoleId = typeof orgMeta?.clientRoleId === 'number' ? orgMeta.clientRoleId : null;
    return { clientRoleId, found: teacherCandidates(members, clientRoleId, exclude, q, PICK_CAP, canTeach) };
}

const personOfMember = (u: { id: number; name: string; avatarUrl?: string | null }): AcademyPerson => ({ id: u.id, name: u.name, avatarUrl: u.avatarUrl ?? null });

type SearchRef = React.RefObject<HTMLInputElement | null>;

function SearchField({ label, q, setQ, prefix, searchRef }: { label: string; q: string; setQ: (q: string) => void; prefix: string; searchRef?: SearchRef }) {
    return (
        <Field label={label}>
            <TextInput ref={searchRef} value={q} type="search" data-testid={`${prefix}-search`} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQ(e.target.value)} />
        </Field>
    );
}

function Unavailable({ prefix }: { prefix: string }) {
    return <p role="status" className="text-[12.5px] text-mute" data-testid={`${prefix}-list-unavailable`}>The member list is unavailable.</p>;
}

function More({ more }: { more: number }) {
    return more > 0 ? <p className="text-[12px] text-faint">{`${more.toLocaleString('en-GB')} more. Search to narrow it.`}</p> : null;
}

/** Tick many: the ticked first (checked), then the search's matches; at the cap an unticked row takes no tick. */
export function MemberTickList({ label, exclude, ticks, max, prefix, searchRef, canTeach = null }: {
    label: string; exclude: ReadonlySet<number>; ticks: MemberTicks; max: number; prefix: string; searchRef?: SearchRef;
    /** A teacher picker offers only these (academy:instruct holders); null offers every member. */
    canTeach?: ReadonlySet<number> | null;
}) {
    const [q, setQ] = useState('');
    const { clientRoleId, found } = useCandidates(new Set([...exclude, ...ticks.ticked.keys()]), q, canTeach);
    const ticked = [...ticks.ticked.values()].filter((p) => !exclude.has(p.id)).sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
    const full = ticks.ticked.size >= max;
    const row = (p: AcademyPerson, on: boolean) => (
        <li key={p.id} className="flex items-center gap-3 px-3 py-1.5" data-testid={`${prefix}-candidate`} data-ticked={on ? 'true' : 'false'}>
            <input type="checkbox" checked={on} disabled={!on && full} onChange={() => ticks.toggle(p)} aria-label={`Pick ${p.name}`}
                className="h-4 w-4 flex-none accent-accent max-md:h-5 max-md:w-5" />
            <PersonChip person={p} className="min-w-0 flex-1" />
        </li>
    );
    return (
        <div className="flex flex-col gap-3">
            <SearchField label={label} q={q} setQ={setQ} prefix={prefix} searchRef={searchRef} />
            {clientRoleId === null
                ? <Unavailable prefix={prefix} />
                : (
                    <>
                        {(ticked.length > 0 || found.rows.length > 0) && (
                            <ul className="flex flex-col divide-y divide-line-2 rounded-[9px] border border-line" aria-label="Members">
                                {ticked.map((p) => row(p, true))}
                                {found.rows.map((u) => row(personOfMember(u), false))}
                            </ul>
                        )}
                        {found.rows.length === 0 && <MemberPickEmpty testId={`${prefix}-none`} />}
                    </>
                )}
            <More more={found.more} />
            {full && <p role="status" className="text-[12px] text-mute" data-testid={`${prefix}-full`}>{`${max.toLocaleString('en-GB')} at most in one go.`}</p>}
        </div>
    );
}

/** One a press: each match with its own Add. */
export function MemberAddList({ label, exclude, onAdd, busy, prefix, searchRef: given, canTeach = null }: {
    label: string; exclude: ReadonlySet<number>; onAdd: (p: AcademyPerson) => void; busy?: (id: number) => boolean; prefix: string; searchRef?: SearchRef;
    /** As MemberTickList's. */
    canTeach?: ReadonlySet<number> | null;
}) {
    const [q, setQ] = useState('');
    const ownRef = useRef<HTMLInputElement>(null);
    const searchRef = given ?? ownRef;
    const { clientRoleId, found } = useCandidates(exclude, q, canTeach);
    return (
        <div className="flex flex-col gap-3">
            <SearchField label={label} q={q} setQ={setQ} prefix={prefix} searchRef={searchRef} />
            {clientRoleId === null
                ? <Unavailable prefix={prefix} />
                : found.rows.length === 0
                    ? <MemberPickEmpty testId={`${prefix}-none`} />
                    : (
                        <ul className="flex flex-col divide-y divide-line-2 rounded-[9px] border border-line" aria-label="Members">
                            {found.rows.map((u) => (
                                <li key={u.id} className="flex items-center gap-3 px-3 py-1.5" data-testid={`${prefix}-candidate`}>
                                    <PersonChip person={personOfMember(u)} className="min-w-0 flex-1" />
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Add ${u.name}`} loading={busy?.(u.id) ?? false}
                                        onClick={() => { onAdd(personOfMember(u)); searchRef.current?.focus(); }}>
                                        Add
                                    </ActionButton>
                                </li>
                            ))}
                        </ul>
                    )}
            <More more={found.more} />
        </div>
    );
}
