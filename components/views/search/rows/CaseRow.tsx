import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/**
 * A case (People Ops): who it is about, their handle in the mono face (both are matched), its kind, whether it is open and the
 * opening it was filed against. Or one of the member's own requests: what they asked. The People Ops glyph.
 */
export default function CaseRow(props: SearchRowProps) {
    const { hit } = props;
    const own = hit.link.startsWith('?view=me');
    const title = hit.mono ? <>{hit.title}<span className="ml-2 font-mono text-[11px] font-medium text-dim">{hit.mono}</span></> : hit.title;
    return <SearchRow {...props} body={{ icon: 'fa-people-group', iconTone: 'text-info', title, tag: { word: own ? 'Your request' : 'Case' } }} />;
}
