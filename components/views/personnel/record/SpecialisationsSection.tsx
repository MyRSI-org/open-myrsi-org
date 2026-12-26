import React from 'react';
import AwardIcon from '../../../common/AwardIcon';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import type { SpecializationTag } from '../../../../types';
import RecordSection, { EmptyLine } from './RecordSection';

/**
 * Specialisations: the member's own words about what they do (pass [#1d] "self-managed"); only they edit them.
 * Drawn as the pass's badges: the mark and the name in the house mono.
 */
interface SpecialisationsSectionProps {
    rows: SpecializationTag[];
    loading: boolean;
    /** Present only on the member's own record. */
    onEdit?: () => void;
    enterIndex?: number;
}

export default function SpecialisationsSection({ rows, loading, onEdit, enterIndex }: SpecialisationsSectionProps) {
    return (
        <RecordSection
            id="record-specialisations"
            title="Specialisations"
            owner="personnel"
            count={rows.length}
            state={loading ? 'loading' : 'ok'}
            icon="fa-solid fa-tags"
            tone="info"
            enterIndex={enterIndex}
            actions={onEdit ? <ActionButton variant="link" size="sm" onClick={onEdit}>Edit</ActionButton> : undefined}
        >
            {rows.length === 0 ? (
                <EmptyLine>None yet.</EmptyLine>
            ) : (
                <ul className="flex flex-wrap gap-2" aria-label="Specialisation badges">
                    {rows.map((s) => (
                        <li
                            key={s.id}
                            className="inline-flex items-center gap-2 rounded-[7px] border border-line-strong bg-well/60 px-2.5 py-1.5 max-w-full transition-[translate,border-color] duration-(--dur-fast) ease-standard hover:-translate-y-0.5 hover:border-info/50"
                            title={s.description || undefined}
                        >
                            <AwardIcon imageUrl={s.imageUrl} icon={s.icon} fallbackIcon="fa-solid fa-tag" className="size-3.5 text-info text-[11px]" alt="" />
                            <MonoLabel size="sm" tone="ink" weight="bold" className="truncate">{s.name}</MonoLabel>
                        </li>
                    ))}
                </ul>
            )}
        </RecordSection>
    );
}
