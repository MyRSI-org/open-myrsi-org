import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';
import { requestStatusWords } from '../searchWords';

/** A service request: its service, where and who, its state in its own colour. */
export default function RequestRow(props: SearchRowProps) {
    const word = requestStatusWords(props.hit.status);
    return <SearchRow {...props} body={{ icon: 'fa-list-ul', iconTone: 'text-info', tag: word ? { word, status: true } : null }} />;
}
