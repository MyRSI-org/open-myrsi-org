import React, { useEffect, useState } from 'react';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import type { IntelIndexRow } from '../../../../lib/intelReads';
import { INTEL_AFFILIATION_MAX } from '../../../../lib/intelVocab';
import { Field, TextInput } from '../../../shared/ui';
import { readIntel } from '../intelClient';

/** The field's name wherever a record's org is set. */
export const AFFILIATION_LABEL = 'Affiliation (the org they belong to)';

const SEARCH_MIN = 2;
const SUGGESTIONS = 5;

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The org a record puts its person in: a name, typed or picked from the orgs on file (the Index's own search under the
 * reader's clearance, so an org they cannot read never appears). The server matches the name to that org's file, so picking
 * one spells it as the file does; any other name is kept on the record as typed, and this never says whether a file the
 * reader cannot open exists.
 */
export default function AffiliationField({ value, onChange, readsIndex, inputRef, testId = 'intel-affiliation' }: {
    value: string;
    onChange: (v: string) => void;
    readsIndex: boolean;
    inputRef?: React.Ref<HTMLInputElement>;
    testId?: string;
}) {
    const query = useDebouncedValue(value.trim(), 250);
    // The answer, held with the words it answered: a later or emptied search shows nothing until its own lands.
    const [found, setFound] = useState<{ q: string; rows: IntelIndexRow[] | 'failed'; more: boolean } | null>(null);
    // A form opened on a name, or a name just picked, is not searched again: only what is typed is.
    const [settled, setSettled] = useState(value.trim());
    const searching = readsIndex && query.length >= SEARCH_MIN && !same(query, settled);
    useEffect(() => {
        if (!searching) return;
        let live = true;
        readIntel<{ intelIndex?: IntelIndexRow[]; intelIndexNext?: unknown }>(`intel_index&q=${encodeURIComponent(query)}&kind=org&limit=25`).then(
            (d) => {
                if (!live) return;
                if (!Array.isArray(d.intelIndex)) { setFound({ q: query, rows: 'failed', more: false }); return; }
                // The name as typed goes first when it is among them.
                const exact = d.intelIndex.find((r) => same(r.handle, query));
                const rows = exact ? [exact, ...d.intelIndex.filter((r) => r.id !== exact.id)] : d.intelIndex;
                setFound({ q: query, rows: rows.slice(0, SUGGESTIONS), more: rows.length > SUGGESTIONS || typeof d.intelIndexNext === 'string' });
            },
            () => { if (live) setFound({ q: query, rows: 'failed', more: false }); },
        );
        return () => { live = false; };
    }, [searching, query]);
    const answer = searching && value.trim() === query && found?.q === query ? found : null;
    return (
        <div className="flex flex-col gap-2">
            <Field label={AFFILIATION_LABEL} hint={readsIndex ? "Optional. The org's name or Spectrum ID, as its file has it. Type a few letters to find it on file." : "Optional. The org's name or Spectrum ID."}>
                <TextInput ref={inputRef} value={value} onChange={(e) => onChange(e.target.value)} maxLength={INTEL_AFFILIATION_MAX} autoComplete="off" data-testid={`${testId}-input`} />
            </Field>
            {answer && Array.isArray(answer.rows) && answer.rows.length > 0 && (
                <ul className="sf-stagger flex flex-col gap-1" aria-label="Orgs on file" data-testid={`${testId}-matches`}>
                    {answer.rows.map((m) => (
                        <li key={m.id}>
                            <button type="button" className="flex w-full items-center gap-3 rounded-lg border border-line bg-well px-3 py-2 text-left hover:border-line-strong" onClick={() => { setSettled(m.handle); onChange(m.handle); }}>
                                <i className="fa-solid fa-building text-[11px] text-mute" aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-ink">{m.handle}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {answer?.more && Array.isArray(answer.rows) && <p className="text-[12px] text-mute">Not every match is shown. Type more to narrow them.</p>}
            {answer && Array.isArray(answer.rows) && answer.rows.length === 0 && (
                <p className="text-[12px] text-mute" role="status" data-testid={`${testId}-none`}>No org on file you can read goes by that. The name is still kept on the record.</p>
            )}
            {answer?.rows === 'failed' && <p className="text-[12px] text-mute" role="status">{"Couldn't search the file. You can still use the name as typed."}</p>}
        </div>
    );
}
