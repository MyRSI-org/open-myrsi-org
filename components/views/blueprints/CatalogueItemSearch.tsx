import React, { useEffect, useState } from 'react';
import Field, { TextInput } from '../../shared/ui/surface/Field';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { moduleOn } from '../../../lib/modules';

export interface CatalogueItemHit { id: number; name: string; category?: string | null }

/** The item catalogue is Quartermaster's: searched only while that module is on and the member reads it. */
// eslint-disable-next-line react-refresh/only-export-components -- the search's own gate, read by its two callers.
export function useItemCatalogueOpen(): boolean {
    const { orgMeta } = useData();
    const { hasPermission } = useAuth();
    return moduleOn(orgMeta?.features, 'quartermaster') && hasPermission('qm:view');
}

/** Find an item in the Quartermaster catalogue (qm:search_catalog) and pick it: Register a blueprint, and a blueprint's own editor. */
export default function CatalogueItemSearch({ onPick, hint, autoFocus }: { onPick: (item: CatalogueItemHit) => void; hint?: string; autoFocus?: boolean }) {
    const { rpcAction } = useData();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<CatalogueItemHit[] | 'failed' | null>(null);

    useEffect(() => {
        if (query.trim().length < 2) return;
        let live = true;
        const t = window.setTimeout(() => {
            rpcAction('qm:search_catalog', { query: query.trim(), limit: 8 }).then(
                (rows: unknown) => { if (live) setResults(Array.isArray(rows) ? rows as CatalogueItemHit[] : 'failed'); },
                () => { if (live) setResults('failed'); },
            );
        }, 300);
        return () => { live = false; window.clearTimeout(t); };
    }, [query, rpcAction]);

    return (
        <div className="flex flex-col gap-2">
            <Field label="Find it in the item catalogue" hint={hint}>
                <TextInput type="search" autoComplete="off" autoFocus={autoFocus} value={query} onChange={(e) => { setQuery(e.target.value); if (e.target.value.trim().length < 2) setResults(null); }} />
            </Field>
            {results === 'failed' && <p className="text-[12px] text-warn">Couldn&apos;t search the catalogue.</p>}
            {Array.isArray(results) && results.length === 0 && <p className="text-[12px] text-mute">No match.</p>}
            {Array.isArray(results) && results.length > 0 && (
                <ul className="rounded-lg border border-line divide-y divide-line-2 overflow-hidden">
                    {results.map((row) => (
                        <li key={row.id}>
                            <button type="button" onClick={() => { setQuery(''); setResults(null); onPick(row); }} className="flex w-full items-center justify-between gap-2 px-3 min-h-10 max-md:min-h-11 text-left text-[13px] text-ink-2 hover:bg-well hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line">
                                <span className="truncate">{row.name}</span>
                                {row.category && <MonoLabel size="md">{row.category}</MonoLabel>}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
