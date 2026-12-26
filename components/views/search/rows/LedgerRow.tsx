import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/**
 * A ledger line: its reference in the mono face before its title (a line found by its reference shows it), its type and
 * payee, its state in its colour. A line titled by its reference (no note) draws the reference once.
 */
export default function LedgerRow(props: SearchRowProps) {
    const { hit } = props;
    const ref = hit.mono ? <span className="font-mono font-medium">{hit.mono}</span> : null;
    const title = ref === null ? hit.title : hit.mono === hit.title ? ref : <>{ref}{` ${hit.title}`}</>;
    return <SearchRow {...props} body={{ icon: 'fa-vault', iconTone: 'text-ok', title, tag: hit.status ? { word: hit.status, status: true } : null }} />;
}
