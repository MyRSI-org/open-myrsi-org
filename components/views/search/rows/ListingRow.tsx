import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A listing on the org's own shelf: its title, what it offers or wants, the kind in the quiet ink. */
export default function ListingRow(props: SearchRowProps) {
    return <SearchRow {...props} body={{ icon: 'fa-store', iconTone: 'text-ok', tag: { word: 'Listing' } }} />;
}
