import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A standing order: its title, the office that carries it, its number in the mono face, its state in its colour. */
export default function OrderRow(props: SearchRowProps) {
    const { hit } = props;
    const title = hit.mono ? <><span className="font-mono font-medium">{hit.mono}</span>{` ${hit.title}`}</> : hit.title;
    return <SearchRow {...props} body={{ icon: 'fa-gavel', iconTone: 'text-warn', title, tag: hit.status ? { word: hit.status, status: true } : null }} />;
}
