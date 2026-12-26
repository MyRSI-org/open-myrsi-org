import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A ship (27k): an org hull by its name (HULL · ORG), or one model's hulls lent to the org as a count (HULL · LOANED). */
export default function HullRow(props: SearchRowProps) {
    const word = props.hit.status === 'org' ? 'Hull · Org' : props.hit.status === 'members' ? 'Hull · Loaned' : null;
    return <SearchRow {...props} body={{ icon: 'fa-jet-fighter-up', iconTone: 'text-info', tag: word ? { word } : null }} />;
}
