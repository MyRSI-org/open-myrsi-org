import React from 'react';
import type { WikiTextSegment } from '../../../../types';
import RecordSection from './RecordSection';
import StaffNoteText from './StaffNoteText';

/**
 * The server puts them only on the member's OWN record (`personnelNotes`, absent when empty), earlier notes
 * included; admin notes never ride the record. Plain text as written: no markup, no author or date the
 * server did not send. A `[[` link in them is drawn from the server's segments (StaffNoteText).
 */

// A microlabel (uppercased by MonoLabel), so no full stop.
export const PERSONNEL_NOTES_AUDIENCE = 'Visible to you and staff';

export default function PersonnelNotesSection({ notes, links, linksUnavailable = false }: {
    notes: string;
    /** The record's `staffNoteLinks.personnelNotes`. */
    links?: readonly WikiTextSegment[] | null;
    linksUnavailable?: boolean;
}) {
    return (
        <RecordSection id="record-personnel-notes" title="Personnel notes" owner="personnel" audience={PERSONNEL_NOTES_AUDIENCE}>
            <p className="text-[13px] text-ink-2 whitespace-pre-wrap wrap-break-word"><StaffNoteText text={notes} segments={links} unavailable={linksUnavailable} /></p>
        </RecordSection>
    );
}
