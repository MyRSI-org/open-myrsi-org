import React, { useEffect, useId, useRef, useState } from 'react';
import { Chip, MonoLabel, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import type { PlatformLocation, PlatformLocationKind } from '../../../../types';

const MIN_QUERY = 2;
const DEBOUNCE_MS = 250;
const LIMIT = 8;

const KIND_ICON: Record<PlatformLocationKind, string> = {
    star_system: 'fa-sun', orbit: 'fa-circle-notch', planet: 'fa-earth-americas', moon: 'fa-moon',
    space_station: 'fa-satellite', city: 'fa-city', outpost: 'fa-warehouse', poi: 'fa-location-dot',
};
/** Places where the armistice question matters (somewhere you land and stand), not a planet or a system. */
const GROUNDED: ReadonlySet<PlatformLocationKind> = new Set(['space_station', 'city', 'outpost', 'poi']);

type Search = { status: 'idle' } | { status: 'searching' } | { status: 'ok'; rows: PlatformLocation[] } | { status: 'failed' };

/**
 * Search the platform location catalogue (`system:search_locations`: reference data, internal and hidden rows never
 * returned) and pick one. The results rise in; picking one hands the result and the row it was picked from (the page
 * morphs that row into the next step with a View Transition).
 */
export default function CatalogueSearch({ label, onPick, autoFocus = false, onTypedName, onQuery }: {
    label: string;
    onPick: (loc: PlatformLocation, from: HTMLElement) => void;
    autoFocus?: boolean;
    /** Offer naming the place without a pin ("Not in the catalogue?"), handing over what was typed. */
    onTypedName?: (typed: string) => void;
    /** What is in the box as it is typed, for a form that keeps it until a place is picked. */
    onQuery?: (typed: string) => void;
}) {
    const { rpcAction } = useData();
    const [query, setQuery] = useState('');
    const [search, setSearch] = useState<Search>({ status: 'idle' });
    const seqRef = useRef(0);
    const id = useId();
    const trimmed = query.trim();

    useEffect(() => {
        const mine = ++seqRef.current;
        if (trimmed.length < MIN_QUERY) {
            const t = setTimeout(() => { if (mine === seqRef.current) setSearch({ status: 'idle' }); }, 0);
            return () => clearTimeout(t);
        }
        const t = setTimeout(() => {
            setSearch({ status: 'searching' });
            Promise.resolve(rpcAction('system:search_locations', { query: trimmed, limit: LIMIT })).then(
                (rows: unknown) => { if (mine === seqRef.current) setSearch({ status: 'ok', rows: Array.isArray(rows) ? rows as PlatformLocation[] : [] }); },
                () => { if (mine === seqRef.current) setSearch({ status: 'failed' }); },
            );
        }, DEBOUNCE_MS);
        return () => clearTimeout(t);
    }, [trimmed, rpcAction]);

    return (
        <div className="flex flex-col gap-2.5">
            <label htmlFor={id} className="sr-only">{label}</label>
            <div className="relative">
                <i aria-hidden="true" className="fa-solid fa-magnifying-glass absolute left-4 top-1/2 -translate-y-1/2 text-[13px] text-accent" />
                <input
                    id={id}
                    type="search"
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); onQuery?.(e.target.value); }}
                    autoFocus={autoFocus}
                    autoComplete="off"
                    placeholder="Search the catalogue: Area18, Grim HEX…"
                    className="w-full h-12 rounded-[11px] border border-accent-line bg-well pl-11 pr-4 @min-[36rem]:pr-44 text-[14px] text-ink placeholder:text-mute focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                />
                <MonoLabel size="xs" tone="accent" className="hidden @min-[36rem]:block absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none">Game catalogue</MonoLabel>
            </div>
            <div aria-live="polite">
                {search.status === 'failed' && <p className="text-[12px] text-warn px-1">Couldn&apos;t search the catalogue.</p>}
                {search.status === 'ok' && search.rows.length === 0 && <p className="text-[12.5px] text-mute px-1">Nothing in the catalogue matches.</p>}
            </div>
            {search.status === 'searching' && <SkeletonRows rows={3} bar="h-12 rounded-[8px]" label="Searching the catalogue" delay={SKELETON_DELAY_MS} />}
            {search.status === 'ok' && search.rows.length > 0 && (
                <ul className="rounded-[11px] border border-line bg-panel divide-y divide-line-2 overflow-hidden">
                    {search.rows.map((loc, i) => (
                        <li key={loc.id} className="lg-rise" style={{ transitionDelay: `${i * 30}ms` }}>
                            <button
                                type="button"
                                onClick={(e) => onPick(loc, e.currentTarget)}
                                className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-well transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
                            >
                                <i aria-hidden="true" className={cx('fa-solid', KIND_ICON[loc.kind] ?? 'fa-location-dot', 'w-4 text-center text-[13px] text-dim')} />
                                <span className="min-w-0 flex-1">
                                    <span className="block text-[13.5px] font-semibold text-ink truncate">{loc.name}</span>
                                    {loc.path && <span className="block font-mono text-[10.5px] tracking-[0.02em] text-dim truncate">{loc.path}</span>}
                                </span>
                                {loc.isArmistice === false && GROUNDED.has(loc.kind) && <Chip tone="risk" size="sm" boxed>No armistice</Chip>}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {onTypedName && trimmed.length >= MIN_QUERY && (search.status === 'ok' || search.status === 'failed') && (
                <button type="button" onClick={() => onTypedName(trimmed)} className="self-start px-1 text-[12.5px] text-ink-2 hover:text-ink underline decoration-line-strong underline-offset-4">
                    Not in the catalogue? Name it yourself
                </button>
            )}
        </div>
    );
}
