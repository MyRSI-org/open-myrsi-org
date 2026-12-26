import React, { ReactNode, useId, useState } from 'react';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import type { FormatPrefs } from '../../../../lib/time';
import type { PersonnelRecord } from '../../../../types';
import { ClearanceHistoryList } from './ClearanceSection';
import { CONDUCT_AUDIENCE_OTHER, CONDUCT_AUDIENCE_SELF, ConductBody, type ConductEntry } from './ConductSection';
import type { HistoryOpeners } from './HistoryStream';
import RecordSection, { UNAVAILABLE_LINE } from './RecordSection';
import StaffNoteText from './StaffNoteText';
import { withdrawnLinesOf } from './recordFormat';

/**
 * What only the member and People Ops read, folded into one card. Each fold is drawn only where the server sent its
 * part to this viewer, exactly today's gates, decided on the server: the conduct record, the clearance history (the
 * member and a clearance officer) and the member's own personnel notes (their OWN record only). Nothing sent, no
 * fold; no fold, no card. A fold with entries opens on its own; the notes stay folded with their first line as the
 * summary.
 */
export const PRIVATE_TITLE = 'Private';
export const CLEARANCE_AUDIENCE_SELF = 'You and clearance officers only';
export const CLEARANCE_AUDIENCE_OTHER = 'The member and clearance officers only';
export const CONDUCT_FOLD = 'Conduct record';
export const CLEARANCE_FOLD = 'Clearance history';
export const NOTES_FOLD = 'Personnel notes';

function Fold({ id, title, summary, open: initial, children }: { id: string; title: string; summary: ReactNode; open: boolean; children: ReactNode }) {
    const [open, setOpen] = useState(initial);
    const bodyId = useId();
    return (
        <div className="border-t border-line-2 first:border-t-0" id={id} data-private-fold={id}>
            <button
                type="button"
                aria-expanded={open}
                aria-controls={bodyId}
                onClick={() => setOpen((o) => !o)}
                className="flex w-full min-h-11 items-center gap-3 py-2.5 text-left outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line rounded-sm"
            >
                <span className="shrink-0 text-[13px] font-semibold text-ink">{title}</span>
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-mute">{summary}</span>
                <i aria-hidden="true" className={`fa-solid fa-chevron-down text-[10px] text-dim transition-transform duration-(--dur-fast) ${open ? 'rotate-180' : ''}`} />
            </button>
            <div id={bodyId} hidden={!open} className="pb-3">{children}</div>
        </div>
    );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The notes' folded line: their first line as written, never one holding a `[[` link (a link's title the member may not
 * read is withheld by the server's segments, which only the open fold draws).
 */
function notesSummary(notes: string): string {
    const first = notes.trim().split(/\r?\n/)[0] ?? '';
    return first.includes('[[') ? '' : first;
}

export interface PrivateCardProps {
    record: PersonnelRecord;
    prefs: FormatPrefs;
    onRetry: () => void;
    enterIndex?: number;
    openers?: HistoryOpeners;
    conductActions?: (entry: ConductEntry) => ReactNode;
}

export default function PrivateCard({ record, prefs, onRetry, enterIndex, openers, conductActions }: PrivateCardProps) {
    const isSelf = record.subject.isSelf;
    const conduct = record.conduct;
    const clearance = record.clearance;
    const history = clearance?.history ?? null;
    const historyFailed = clearance?.historyUnavailable === true;
    const notes = isSelf && typeof record.personnelNotes === 'string' && record.personnelNotes.trim() !== '' ? record.personnelNotes : null;
    if (!conduct && !history && !historyFailed && !notes) return null;
    const withdrawn = withdrawnLinesOf(record.events);
    // The card's words name what it holds: conduct's audience only where the conduct fold is drawn; a card of clearance history
    // alone names the clearance officers' (the notes alone keep the conduct words, as the notes' own audience is not decided).
    const audience = conduct || !(history || historyFailed) || notes
        ? (isSelf ? CONDUCT_AUDIENCE_SELF : CONDUCT_AUDIENCE_OTHER)
        : (isSelf ? CLEARANCE_AUDIENCE_SELF : CLEARANCE_AUDIENCE_OTHER);
    return (
        <RecordSection
            id="record-private"
            title={PRIVATE_TITLE}
            owner="hr"
            audience={audience}
            enterIndex={enterIndex}
        >
            {conduct && (
                <Fold
                    id="record-conduct"
                    title={CONDUCT_FOLD}
                    open={conduct.length > 0 || withdrawn.length > 0}
                    summary={conduct.length === 0 && withdrawn.length > 0 ? plural(withdrawn.length, 'withdrawn line', 'withdrawn lines') : conduct.length === 0 ? (
                        <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="fa-solid fa-circle-check text-ok text-[11px]" />Nothing on record</span>
                    ) : plural(conduct.length, 'entry', 'entries')}
                >
                    <ConductBody
                        rows={conduct}
                        prefs={prefs}
                        withdrawn={withdrawn}
                        entryActions={conductActions}
                        openers={openers}
                        linksUnavailable={record.conductLinksUnavailable === true}
                    />
                </Fold>
            )}
            {(history || historyFailed) && (
                <Fold
                    id="record-clearance"
                    title={CLEARANCE_FOLD}
                    open={historyFailed || (history?.length ?? 0) > 0}
                    summary={historyFailed ? "Couldn't read" : plural(history?.length ?? 0, 'change', 'changes')}
                >
                    {historyFailed ? (
                        <ReadFailed words={UNAVAILABLE_LINE} onRetry={onRetry} data-clearance-history="unavailable" />
                    ) : history && history.length > 0 ? (
                        <ClearanceHistoryList history={history} prefs={prefs} />
                    ) : (
                        <p className="text-[13px] text-mute">No changes on record.</p>
                    )}
                </Fold>
            )}
            {notes && (
                <Fold id="record-personnel-notes" title={NOTES_FOLD} open={false} summary={notesSummary(notes)}>
                    <p className="text-[13px] text-ink-2 whitespace-pre-wrap wrap-break-word">
                        <StaffNoteText text={notes} segments={record.staffNoteLinks?.personnelNotes} unavailable={record.staffNoteLinksUnavailable === true} />
                    </p>
                </Fold>
            )}
        </RecordSection>
    );
}
