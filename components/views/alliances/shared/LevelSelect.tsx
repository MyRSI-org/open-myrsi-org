import React from 'react';
import { Field, Select } from '../../../shared/ui';
import { useMembers } from '../../../../contexts/MembersContext';
import { LINK_CEILING_MAX } from '../../../../lib/link/types';

/** A clearance ceiling, in the names this org gave its levels. */
export default function LevelSelect({ label, hint, value, max = LINK_CEILING_MAX, busy, onChange }: {
    label: string; hint?: string; value: number; max?: number; busy: boolean; onChange: (level: number) => void;
}) {
    const { securityClearances } = useMembers();
    const levels = Array.from({ length: LINK_CEILING_MAX + 1 }, (_, level) => level).filter((level) => level <= max || level === value);
    const nameOf = (level: number): string => (securityClearances ?? []).find((c) => c.level === level)?.name?.trim() || '';
    return (
        <Field label={label} hint={hint}>
            <Select value={String(value)} disabled={busy} onChange={(e) => onChange(Number(e.target.value))}>
                {levels.map((level) => <option key={level} value={level}>{nameOf(level) ? `${level} · ${nameOf(level)}` : `Level ${level}`}</option>)}
            </Select>
        </Field>
    );
}
