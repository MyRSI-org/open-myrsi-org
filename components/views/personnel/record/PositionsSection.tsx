import React from 'react';
import { MonoLabel } from '../../../shared/ui';
import type { FormatPrefs } from '../../../../lib/time';
import type { PositionHistoryEntry, RecordRead } from '../../../../types';
import RecordSection, { EmptyLine } from './RecordSection';
import { dayMonthYear } from './recordFormat';

/**
 * Postings: every seat held, HR and Government, with its dates, vacated ones included. The
 * Service tab's lead, drawn as tiles (one, two or three across by the file's own width), the
 * held ones marked OK, the vacated hollow.
 */
interface PositionsSectionProps {
    read: RecordRead<PositionHistoryEntry[]>;
    prefs: FormatPrefs;
    loading: boolean;
    onRetry: () => void;
    enterIndex?: number;
}

const startOf = (p: PositionHistoryEntry) => new Date(p.startedAt).getTime() || 0;

export default function PositionsSection({ read, prefs, loading, onRetry, enterIndex }: PositionsSectionProps) {
    const rows = read.state === 'ok'
        ? [...read.data].sort((a, b) => Number(!!a.endedAt) - Number(!!b.endedAt) || startOf(b) - startOf(a))
        : [];
    const tz = prefs.timezone;
    return (
        <RecordSection
            id="record-postings"
            title="Postings"
            owner="people"
            count={read.state === 'ok' ? rows.length : undefined}
            state={loading ? 'loading' : read.state === 'ok' ? 'ok' : 'unavailable'}
            onRetry={onRetry}
            icon="fa-solid fa-briefcase"
            tone="info"
            enterIndex={enterIndex}
        >
            {rows.length === 0 ? (
                <EmptyLine>None yet.</EmptyLine>
            ) : (
                <ul className="grid grid-cols-1 @xl/record:grid-cols-2 @4xl/record:grid-cols-3 gap-2" data-postings-tiles="">
                    {rows.map((p) => (
                        <li key={`${p.kind}-${p.id}`} className={`flex items-start gap-2.5 rounded-[10px] border px-3.5 py-3 min-w-0 ${p.endedAt ? 'border-line-2 bg-well/30' : 'border-line bg-well/60'}`}>
                            {/* Held now: the OK mark; vacated: a hollow one. The dates say which in words. */}
                            <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${p.endedAt ? 'border border-line-strong' : 'bg-ok ring-3 ring-ok/20'}`} />
                            <span className="min-w-0">
                                <span className={`block truncate text-[13px] ${p.endedAt ? 'text-ink-2' : 'text-ink font-medium'}`}>{p.positionName}</span>
                                {p.kind === 'government' && <MonoLabel size="xs" tone="faint" className="block">Government</MonoLabel>}
                                <span className="block font-mono text-[11px] text-mute tabular-nums">
                                    {p.endedAt
                                        ? `${dayMonthYear(p.startedAt, tz)} to ${dayMonthYear(p.endedAt, tz)}`
                                        : `since ${dayMonthYear(p.startedAt, tz)}`}
                                </span>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </RecordSection>
    );
}
