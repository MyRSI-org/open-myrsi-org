import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

const STATE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    proposed: 'Offered', accepted: 'Live', in_progress: 'Live', delivered: 'Live', completed: 'Completed', cancelled: 'Cancelled',
});

/** A Marketplace contract the member is a party to: its title, its reference, its state in the quiet ink. */
export default function ContractRow(props: SearchRowProps) {
    const word = props.hit.status ? STATE_WORDS[props.hit.status] ?? null : null;
    return <SearchRow {...props} body={{ icon: 'fa-file-signature', iconTone: 'text-ok', tag: word ? { word } : null }} />;
}
