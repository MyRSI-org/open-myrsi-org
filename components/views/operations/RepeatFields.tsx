import React from 'react';
import { Field, Select, TextInput } from '../../shared/ui';
import { REPEAT_OPTIONS, type RepeatEvery } from './create/createModel';

/**
 * How an operation repeats (the wizard's When step, and the header's Make this repeat): every week, 2 weeks or 4 weeks, N times.
 * `never` offers the wizard's Never; the times field is absent until there is a rhythm to count.
 */
export default function RepeatFields({ every, times, onEvery, onTimes, never = true, hint }: {
    every: RepeatEvery;
    times: string;
    onEvery: (next: RepeatEvery) => void;
    onTimes: (next: string) => void;
    never?: boolean;
    hint?: string;
}) {
    return (
        <>
            <Field label="Repeats" hint={hint}>
                <Select value={String(every)} onChange={(e) => onEvery(Number(e.target.value) as RepeatEvery)}>
                    {REPEAT_OPTIONS.filter((o) => never || o.value !== 0).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
            </Field>
            {every !== 0 && (
                <Field label="Times">
                    <TextInput value={times} onChange={(e) => onTimes(e.target.value)} inputMode="numeric" maxLength={2} autoComplete="off" className="font-mono" />
                </Field>
            )}
        </>
    );
}
