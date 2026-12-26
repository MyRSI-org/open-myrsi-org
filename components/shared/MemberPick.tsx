import React, { useMemo, useState } from 'react';
import { toChipData } from '../../lib/memberChip';
import { Field, MemberChip, TextInput } from './ui';
import { cx } from './ui/surface/cx';
import MemberPickEmpty from './MemberPickEmpty';
import { nameOrHandleMatches } from './memberSearch';

/**
 * A single-pick member field: a name-or-handle search over what the page holds, the first 20 matches as MemberChip rows
 * under a radio, ids only, each checked again by the server. A picked member stays in sight, first, whatever the search.
 * Optional: a "nobody" choice first (checked while nothing is picked), and the roster's unread state (`MemberPickEmpty`:
 * never a confident nobody over a roster not read). When the window may be cut the field says so.
 */

export const SHOWN = 20;
export const LIST = 'flex max-h-[min(40vh,320px)] flex-col overflow-y-auto rounded-lg border border-line';

/** One picked row of a list: a radio, the row's face, the accent when chosen. */
export function PickRow({ name, checked, onPick, children, testId, value }: { name: string; checked: boolean; onPick: () => void; children: React.ReactNode; testId?: string; value?: string }) {
    return (
        <li className="border-b border-line-2 last:border-b-0">
            <label className={cx('flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-panel-2', checked && 'bg-accent-soft')} data-testid={testId}>
                <input type="radio" name={name} value={value} checked={checked} onChange={onPick} className="accent-accent" />
                {children}
            </label>
        </li>
    );
}

export type ChipMember = Parameters<typeof toChipData>[0] & { id: number; name: string; rsiHandle?: string | null };

export interface MemberPickProps {
    members: readonly ChipMember[];
    mayBeCut: boolean;
    exclude: readonly number[];
    value: number | null;
    onPick: (id: number) => void;
    label?: string;
    name?: string;
    testId?: string;
    /** A "nobody" choice drawn first, checked while nothing is picked: its words, and what choosing it does. */
    nobody?: { label: string; onPick: () => void };
    /** The roster behind `members` has not landed (`rosterUnread`): an empty list says so, with Try again. */
    unread?: boolean;
    /** The label reads "· required" (the search box itself is never required: the pick is). */
    required?: boolean;
    hint?: string;
}

export function MemberPick({
    members, mayBeCut, exclude, value, onPick, label = 'The other party', name = 'refer-member', testId = 'refer-member-pick', nobody, unread = false, required = false, hint,
}: MemberPickProps) {
    const [q, setQ] = useState('');
    const needle = q.trim().toLowerCase();
    const pool = useMemo(() => members.filter((u) => !exclude.includes(u.id)), [members, exclude]);
    const matched = useMemo(() => (needle === '' ? pool : pool.filter((u) => nameOrHandleMatches(u, needle))), [pool, needle]);
    const head = matched.slice(0, SHOWN);
    const picked = value !== null ? pool.find((u) => u.id === value) : undefined;
    const shown = picked && !head.includes(picked) ? [picked, ...head.slice(0, SHOWN - 1)] : head;
    // How many of the search's matches are drawn (the pinned pick counts only when the search matches it too).
    const matchedShown = picked && !matched.includes(picked) ? shown.length - 1 : shown.length;
    const empty = matched.length === 0
        ? (unread && needle === ''
            ? <MemberPickEmpty testId={`${testId}-unread`} />
            : <p className="text-[13px] text-mute">{needle ? (mayBeCut ? 'Nobody listed here matches that.' : 'Nobody matches that.') : (mayBeCut ? 'Nobody else is listed here.' : 'There is nobody else to name.')}</p>)
        : null;
    return (
        <div className="flex flex-col gap-2.5" data-testid={testId}>
            <Field label={label} required={required} hint={hint}>
                {/* The list filters as you type, so Enter has no job here: it never submits the form around the pick. An Esc
                       that clears a search is the field's, never the dialog's. */}
                <TextInput type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); if (e.key === 'Escape' && q !== '') { e.preventDefault(); setQ(''); } }} placeholder="Name or handle" maxLength={80} autoComplete="off" required={false} />
            </Field>
            {(nobody || shown.length > 0) && (
                <ul className={LIST} role="radiogroup" aria-label={label} aria-required={required || undefined}>
                    {nobody && (
                        <PickRow name={name} value="" checked={value === null} onPick={nobody.onPick} testId={`${testId}-nobody`}>
                            <span className="text-[13px] font-medium text-ink">{nobody.label}</span>
                        </PickRow>
                    )}
                    {shown.map((u) => (
                        <PickRow key={u.id} name={name} value={String(u.id)} checked={value === u.id} onPick={() => onPick(u.id)}>
                            <MemberChip userId={u.id} person={toChipData(u)} density="row" link="none" peek={false} className="min-w-0 flex-1" />
                        </PickRow>
                    ))}
                </ul>
            )}
            {empty}
            {matched.length > matchedShown && <p className="text-[12px] text-mute">{`Showing ${matchedShown} of ${matched.length}. Type more of a name to narrow it.`}</p>}
            {mayBeCut && <p className="text-[12px] text-mute">This list may not include every member.</p>}
        </div>
    );
}
