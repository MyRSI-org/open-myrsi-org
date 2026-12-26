import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A bill or an act: its title, whether it is a bill or an act, the words of its summary, its stage in its colour. */
export default function LawRow(props: SearchRowProps) {
    const { hit } = props;
    return <SearchRow {...props} body={{ icon: 'fa-landmark', iconTone: 'text-warn', tag: hit.status ? { word: hit.status, status: true } : null }} />;
}
