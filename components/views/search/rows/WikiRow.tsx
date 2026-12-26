import React from 'react';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** wiki_search marks each match between these two private-use characters (lib/db/search/kinds/wiki.ts). */
const OPEN = '\uE000';
const CLOSE = '\uE001';

/** A snippet with its matches marked: the text between a pair of marks is a <mark>; a stray mark is dropped. */
function markedSnippet(snippet: string): React.ReactNode[] {
    const out: React.ReactNode[] = [];
    let rest = snippet;
    let n = 0;
    for (;;) {
        const open = rest.indexOf(OPEN);
        if (open < 0) break;
        const close = rest.indexOf(CLOSE, open + 1);
        if (close < 0) break;
        if (open > 0) out.push(rest.slice(0, open).split(CLOSE).join(''));
        out.push(<mark key={n++} className="rounded-[2px] bg-accent-soft px-px text-ink">{rest.slice(open + 1, close)}</mark>);
        rest = rest.slice(close + 1);
    }
    const tail = rest.split(OPEN).join('').split(CLOSE).join('');
    if (tail !== '') out.push(tail);
    return out;
}

/** A wiki page, or the section of it that matched (034's wiki_search): its heading, its matching words, its marking. */
export default function WikiRow(props: SearchRowProps) {
    const { hit } = props;
    const parts: React.ReactNode[] = [];
    if (hit.sub !== '') parts.push(<span key="h">{`§ ${hit.sub}`}</span>);
    if (hit.snippet) parts.push(<span key="s">{parts.length > 0 ? ' · ' : ''}{markedSnippet(hit.snippet)}</span>);
    const marked = hit.marks !== undefined && hit.marks.length > 0;
    const marking = marked ? ` · ${(hit.marks as string[]).join(' ')}` : '';
    // A page with a level or a caveat: its title and its words stay out of the report's picture.
    const capture = marked ? CLASSIFIED_MARK : {};
    return (
        <SearchRow
            {...props}
            body={{
                icon: 'fa-book',
                iconTone: 'text-accent',
                title: marked ? <span {...capture}>{hit.title}</span> : undefined,
                line: parts.length > 0 ? <span {...capture}>{parts}</span> : '',
                tag: { word: `${hit.sub !== '' ? 'Page §' : 'Page'}${marking}` },
            }}
        />
    );
}
