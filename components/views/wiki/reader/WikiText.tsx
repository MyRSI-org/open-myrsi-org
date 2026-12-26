import React from 'react';
import type { WikiTextLink, WikiTextSegment } from '../../../../types';
import { WikiLinkChip } from './WikiLinkChip';

/** Said after a text whose links could not be read: each of its chips is then the withheld node and means nothing more. */
export const WIKI_TEXT_LINKS_UNAVAILABLE = 'Links unavailable';

const attrsOf = (l: WikiTextLink): Record<string, unknown> => ({ ...l });

/** The segments with the text's own ends trimmed, as the screens trim a text they draw. */
function trimmed(segments: readonly WikiTextSegment[]): WikiTextSegment[] {
    const out = [...segments];
    const first = out[0];
    if (first && 'text' in first) out[0] = { text: first.text.trimStart() };
    const lastAt = out.length - 1;
    const last = out[lastAt];
    if (last && 'text' in last) out[lastAt] = { text: last.text.trimEnd() };
    return out.filter((s) => !('text' in s) || s.text !== '');
}

/**
 * A plain text that holds links (an operation's order and its debrief) as the server projected it for this reader
 * (lib/db/opTextLinks.ts): its words as written and each link the Wiki's own chip (WikiLinkChip: a page in the accent,
 * a member and a subject through their chips, a target the reader may not read the one withheld node). Never a parse of
 * the text: with no segments it is the words alone. Inline, so it takes the paragraph's place and type; a chip keeps
 * the Wiki's case and spacing inside a mono or capitalised line.
 */
export function WikiText({ text, segments, unavailable = false }: {
    text: string;
    segments?: readonly WikiTextSegment[] | null;
    /** The server could not read the links (`textLinksUnavailable`). */
    unavailable?: boolean;
}) {
    if (!segments) return <>{text}</>;
    const nodes: React.ReactNode[] = [];
    // Each part keyed by where it starts in the drawn text (a link counts one), so a key never repeats.
    let at = 0;
    for (const s of trimmed(segments)) {
        if ('link' in s) {
            nodes.push(<span key={`l${at}`} className="font-sans normal-case tracking-normal" data-wiki-text-link=""><WikiLinkChip attrs={attrsOf(s.link)} /></span>);
            at += 1;
        } else {
            nodes.push(<React.Fragment key={`t${at}`}>{s.text}</React.Fragment>);
            at += s.text.length;
        }
    }
    const linked = segments.some((s) => 'link' in s);
    return (
        <>
            {nodes}
            {unavailable && linked && (
                <span role="status" className="ml-2 inline-flex items-center gap-1 whitespace-nowrap align-baseline font-sans text-[11.5px] font-normal normal-case tracking-normal text-dim" data-wiki-text-unavailable="">
                    <i className="fa-solid fa-circle-exclamation text-[10px]" aria-hidden="true" />
                    {WIKI_TEXT_LINKS_UNAVAILABLE}
                </span>
            )}
        </>
    );
}
