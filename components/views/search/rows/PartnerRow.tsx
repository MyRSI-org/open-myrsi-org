import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A partner (Relations' board): its name, then its code in the mono face (both are matched), its standing or its open request; the Alliances glyph. */
export default function PartnerRow(props: SearchRowProps) {
    const { hit } = props;
    const title = hit.mono ? <>{hit.title}<span className="ml-2 font-mono text-[11px] font-medium text-dim">{hit.mono}</span></> : hit.title;
    return <SearchRow {...props} body={{ icon: 'fa-handshake', iconTone: 'text-info', title, tag: { word: hit.status === 'Pending' ? 'Request' : 'Partner' } }} />;
}
