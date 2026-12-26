import React from 'react';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** The four operation states are registered words already (lib/statusVocabulary.ts). */
const OP_WORDS: ReadonlySet<string> = new Set(['Planning', 'Scheduled', 'Active', 'Concluded']);

/** The row's second line as SearchRow draws it: its own words, then the matching words. */
const lineOf = (sub: string, snippet: string | undefined): string => [sub, snippet ?? ''].filter((s) => s !== '').join(' · ');

/**
 * An operation the org hosts: its type, state and place, the state in its own colour. One with a clearance or a caveat
 * (`marks`) keeps its name, place and brief out of a report's picture.
 */
export default function OperationRow(props: SearchRowProps) {
    const { hit } = props;
    const status = hit.status;
    const word = status && OP_WORDS.has(status) ? status : null;
    const marked = hit.marks !== undefined && hit.marks.length > 0;
    const line = lineOf(hit.sub, hit.snippet);
    return (
        <SearchRow
            {...props}
            body={{
                icon: 'fa-sitemap',
                iconTone: 'text-warn',
                tag: word ? { word, status: true } : null,
                ...(marked ? { title: <span {...CLASSIFIED_MARK}>{hit.title}</span>, line: line === '' ? '' : <span {...CLASSIFIED_MARK}>{line}</span> } : {}),
            }}
        />
    );
}
