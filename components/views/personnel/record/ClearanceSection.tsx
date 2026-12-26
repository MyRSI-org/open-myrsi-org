import React from 'react';
import { MonoLabel } from '../../../shared/ui';
import { formatUserDate, type FormatPrefs } from '../../../../lib/time';
import type { PersonnelRecord } from '../../../../types';
import RecordSection, { UNAVAILABLE_LINE } from './RecordSection';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';

/**
 * Security clearance: rendered only when the server let it through the strip. Markers and the
 * change list ride only for the member and a clearance officer; the server decides both. A member
 * with no current level still has their markers and their clearance history (a revoked level is on
 * it): the server then sends the card with `level: null`, and it says "No clearance" above them.
 * HR owns it. A history the server could not read (`historyUnavailable`) says so in its slot,
 * never an absent list.
 */
interface ClearanceSectionProps {
    clearance: NonNullable<PersonnelRecord['clearance']>;
    prefs: FormatPrefs;
    loading: boolean;
    /** Read the record again (the history slot's Try again). */
    onRetry?: () => void;
    enterIndex?: number;
}

export const NO_CLEARANCE = 'No clearance';

/** w6: the change list alone (the Private card's fold; the level and markers are the header's). */
export function ClearanceHistoryList({ history, prefs }: { history: NonNullable<NonNullable<PersonnelRecord['clearance']>['history']>; prefs: FormatPrefs }) {
    return (
        <ol className="flex flex-col gap-1.5" aria-label="Clearance changes">
            {history.map((h) => (
                <li key={h.id} className="grid grid-cols-[auto_1fr] gap-x-3 text-[12.5px] text-ink-2 min-w-0">
                    <span className="font-mono text-[11px] text-faint tabular-nums">{formatUserDate(h.createdAt, prefs)}</span>
                    <span className="min-w-0 wrap-break-word">
                        {h.changesDescription}
                        {h.adminName && <span className="text-mute">{` · by ${h.adminName}`}</span>}
                    </span>
                </li>
            ))}
        </ol>
    );
}

export default function ClearanceSection({ clearance, prefs, loading, onRetry, enterIndex }: ClearanceSectionProps) {
    const history = clearance.history ?? null;
    const level = typeof clearance.level === 'number' ? clearance.level : null;
    return (
        <RecordSection id="record-clearance" title="Security clearance" owner="hr" state={loading ? 'loading' : 'ok'} icon="fa-solid fa-user-shield" tone="ok" enterIndex={enterIndex}>
            <div className="flex flex-wrap items-center gap-3" data-clearance-level={level ?? 'none'}>
                {level !== null ? (
                    <>
                        <span className="flex h-11 min-w-11 items-center justify-center rounded-[10px] border border-ok/40 bg-ok/12 px-2 font-mono text-[15px] font-bold text-ok tabular-nums">{`L${level}`}</span>
                        {clearance.name && <span className="font-mono text-[18px] font-bold uppercase tracking-[0.06em] text-ok">{clearance.name}</span>}
                    </>
                ) : (
                    <span className="text-[14px] text-mute">{NO_CLEARANCE}</span>
                )}
            </div>
            {clearance.markers && clearance.markers.length > 0 && (
                <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Limiting markers">
                    {clearance.markers.map((m) => (
                        <li key={m.id} title={m.name}>
                            <MonoLabel size="sm" tone="warn" className="rounded-[5px] border border-warn/30 bg-warn/10 px-1.5 py-0.5">{m.code}</MonoLabel>
                        </li>
                    ))}
                </ul>
            )}
            {clearance.historyUnavailable === true ? (
                <ReadFailed words={UNAVAILABLE_LINE} onRetry={onRetry} className="mt-3 pt-3 border-t border-line-2" data-clearance-history="unavailable" />
            ) : history && (
                <div className="mt-3 pt-3 border-t border-line-2">
                    <MonoLabel size="xs" tone="dim" as="p" className="mb-1.5">{`${history.length} ${history.length === 1 ? 'change' : 'changes'} on record`}</MonoLabel>
                    {history.length > 0 && (
                        <ul className="flex flex-col gap-1.5">
                            {history.map((h) => (
                                <li key={h.id} className="grid grid-cols-[auto_1fr] gap-x-3 text-[12.5px] text-ink-2 min-w-0">
                                    <span className="font-mono text-[11px] text-faint tabular-nums">{formatUserDate(h.createdAt, prefs)}</span>
                                    <span className="min-w-0 wrap-break-word">
                                        {h.changesDescription}
                                        {h.adminName && <span className="text-mute">{` · by ${h.adminName}`}</span>}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </RecordSection>
    );
}
