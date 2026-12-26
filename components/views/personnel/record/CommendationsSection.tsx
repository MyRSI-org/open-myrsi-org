import React from 'react';
import { MemberChip, MonoLabel, Ribbon } from '../../../shared/ui';
import type { FormatPrefs } from '../../../../lib/time';
import type { PersonnelRecord } from '../../../../types';
import RecordSection, { EmptyLine } from './RecordSection';
import { dayMonthYear } from './recordFormat';

/**
 * Commendations: written by a named member, for a named thing, permanent with their name on it. Each
 * citation beside its own ribbon (pass [#1q]: earned things, shown as objects), newest first, in the
 * member's own serif words; the rack of them all is Overview's Awards glance, said once. It draws
 * exactly the awards the server sent for this viewer: nothing added, nothing hidden.
 */
interface CommendationsSectionProps {
    rows: PersonnelRecord['commendations'];
    prefs: FormatPrefs;
    loading: boolean;
    enterIndex?: number;
}

const keyOf = (c: PersonnelRecord['commendations'][number]) => `${c.id}-${c.awardedAt}`;

export default function CommendationsSection({ rows, prefs, loading, enterIndex }: CommendationsSectionProps) {
    const sorted = [...rows].sort((a, b) => (a.awardedAt < b.awardedAt ? 1 : a.awardedAt > b.awardedAt ? -1 : 0));
    return (
        <RecordSection
            id="record-commendations"
            title="Commendations"
            owner="personnel"
            count={rows.length}
            state={loading ? 'loading' : 'ok'}
            icon="fa-solid fa-medal"
            tone="gold"
            enterIndex={enterIndex}
        >
            {sorted.length === 0 ? (
                <EmptyLine>None yet.</EmptyLine>
            ) : (
                <ul className="grid grid-cols-1 @2xl/record:grid-cols-2 gap-x-8 gap-y-4" aria-label="Citations">
                    {sorted.map((c) => (
                        <li key={keyOf(c)} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 min-w-0">
                            <Ribbon name={c.name} imageUrl={c.imageUrl} icon={c.icon} size="sm" className="mt-1" />
                            <div className="min-w-0">
                                <p className="text-[13.5px] font-semibold text-ink">{c.name}</p>
                                {c.citation && <p className="mt-1 font-serif text-[15px] leading-snug text-ink-2 wrap-break-word">{`“${c.citation}”`}</p>}
                                <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-mute">
                                    {/* Signed by a member who has since deleted their account: said in words, the date kept. */}
                                    {c.byFormer ? (
                                        <span data-signed-former="">{`Awarded by a former member, ${dayMonthYear(c.awardedAt, prefs.timezone)}`}</span>
                                    ) : (
                                        <>
                                            {c.awardedBy && <><MonoLabel size="xs" tone="faint">Awarded by</MonoLabel><MemberChip person={c.awardedBy} density="inline" /><span aria-hidden="true">·</span></>}
                                            <span className="font-mono tabular-nums">{dayMonthYear(c.awardedAt, prefs.timezone)}</span>
                                        </>
                                    )}
                                </p>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </RecordSection>
    );
}
