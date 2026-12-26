import React from 'react';
import type { WikiTextSegment } from '../../../../types';
import { WikiText } from '../../wiki/reader/WikiText';
import { WikiReaderEnvContext } from '../../wiki/reader/wikiReaderEnv';
import { useWikiTextEnv } from '../../wiki/reader/wikiTextEnv';

/**
 * A staff note (admin notes, personnel notes) as the server projected it for this reader (lib/db/staffNoteLinks.ts):
 * with no segments its words alone, as before; with them each link the Wiki's chip (a target the reader may not read the
 * one withheld node, never the stored token) and "Links unavailable" when the server could not read them. Inline, so it
 * takes the paragraph's place and type.
 */
export default function StaffNoteText({ text, segments, unavailable = false }: {
    text: string;
    /** The note's own entry of `staffNoteLinks`. */
    segments?: readonly WikiTextSegment[] | null;
    /** `staffNoteLinksUnavailable`. */
    unavailable?: boolean;
}) {
    if (!segments) return <>{text}</>;
    return <LinkedNote text={text} segments={segments} unavailable={unavailable} />;
}

// The chips' doors (a page of the Wiki, a unit, a hull) only where a note holds a link: a note of words reads nothing more.
function LinkedNote({ text, segments, unavailable }: { text: string; segments: readonly WikiTextSegment[]; unavailable: boolean }) {
    const env = useWikiTextEnv();
    return (
        <WikiReaderEnvContext value={env}>
            <WikiText text={text} segments={segments} unavailable={unavailable} />
        </WikiReaderEnvContext>
    );
}
