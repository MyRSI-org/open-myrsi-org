import React, { useCallback, useMemo, useRef, useState } from 'react';
import MonoLabel from './MonoLabel';
import Segmented from './Segmented';
import FilterBar, { type BarFacet } from './FilterBar';
import FacetMenu from './FacetMenu';
import ActiveChips from './ActiveChips';
import Pager from './Pager';
import { usePagedRows, usePageSize } from './usePagedRows';
import { useCursorPages, type CursorPage } from './useCursorPages';
import type { CountedFilterTone } from './CountedFilter';

/**
 * DEV-ONLY (`/__kit`, KitPreview): the filter bar and the pager, every part and state, on EXAMPLE DATA. Nothing here
 * reads state, calls an RPC or represents a real organization.
 */

function Block({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="mb-10" data-kit-block={title}>
            <MonoLabel as="h3" size="sm" tone="faint" className="mb-3.5">{title}</MonoLabel>
            {children}
        </section>
    );
}

// ---------------------------------------------------------------- a 120-member example org
const UNITS = ['Command Staff', 'Medical Wing', 'Salvage Flight', 'Escort Wing', 'Logistics Corps', 'Recon Flight', 'Mining Group', 'Training Cadre', 'Rescue 1', 'Rescue 2', 'Rescue 3', 'Hauler Group', 'Gunnery Wing', 'Reserve'];
const RANKS = ['Commander', 'Captain', 'Lieutenant', 'Flight Officer', 'Specialist', 'Crewman', 'Recruit'];
const CAPS = ['Medevac', 'Salvage', 'Escort', 'Cargo', 'Mining', 'Recon', 'Command'];
const FIRST = ['Mira', 'Ander', 'Teodor', 'Rhea', 'Kaito', 'Jun', 'Priya', 'Odile', 'Bram', 'Sana', 'Felix', 'Noor', 'Tomas', 'Ilse', 'Dmitri', 'Calla', 'Wen', 'Hollis', 'Yara', 'Ewan'];
const LAST = ['Sovik', 'Kraus', 'Vance', 'Voss', 'Arven', 'Halloran'];
type Duty = 'available' | 'tasked' | 'lapsed' | 'off';
const DUTIES: Duty[] = ['available', 'available', 'tasked', 'off', 'available', 'lapsed', 'off', 'tasked'];
interface Member { id: number; name: string; unit: string; rank: string; cap: string; duty: Duty }
const MEMBERS: readonly Member[] = Array.from({ length: 120 }, (_, i) => ({
    id: i + 1,
    name: `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`,
    unit: UNITS[(i * 3) % UNITS.length],
    rank: RANKS[Math.min(RANKS.length - 1, Math.floor(((i * 13) % 100) / 15))],
    cap: CAPS[(i * 5) % CAPS.length],
    duty: DUTIES[i % DUTIES.length],
}));
const DUTY_WORD: Record<Duty | 'all', string> = { all: 'All', available: 'Available', tasked: 'Tasked', lapsed: 'Lapsed', off: 'Off duty' };
const DUTY_TONE = (k: string): CountedFilterTone => (k === 'available' ? 'ok' : k === 'tasked' ? 'info' : k === 'lapsed' ? 'warn' : 'accent');

interface Filters { q: string; unit: string | null; rank: string | null; cap: string | null; duty: string }
const NONE: Filters = { q: '', unit: null, rank: null, cap: null, duty: 'all' };

const matches = (m: Member, f: Filters, skip?: keyof Filters) =>
    (skip === 'q' || !f.q.trim() || `${m.name} ${m.rank}`.toLowerCase().includes(f.q.trim().toLowerCase()))
    && (skip === 'unit' || f.unit === null || m.unit === f.unit)
    && (skip === 'rank' || f.rank === null || m.rank === f.rank)
    && (skip === 'cap' || f.cap === null || m.cap === f.cap)
    && (skip === 'duty' || f.duty === 'all' || m.duty === f.duty);

/** Each choice's count is what the list would hold with that choice and every OTHER filter as it is. */
const countBy = (f: Filters, skip: keyof Filters, of: (m: Member) => string) => {
    const pool = MEMBERS.filter((m) => matches(m, f, skip));
    const out = new Map<string, number>();
    for (const m of pool) out.set(of(m), (out.get(of(m)) ?? 0) + 1);
    return { pool: pool.length, out };
};

function usePersonnelBar(initial: Filters, opts: { capsUnread?: boolean } = {}) {
    const [f, setF] = useState<Filters>(initial);
    const set = useCallback(<K extends keyof Filters>(k: K, v: Filters[K]) => setF((s) => ({ ...s, [k]: v })), []);
    const rows = useMemo(() => MEMBERS.filter((m) => matches(m, f)).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id), [f]);
    const units = countBy(f, 'unit', (m) => m.unit);
    const ranks = countBy(f, 'rank', (m) => m.rank);
    const caps = countBy(f, 'cap', (m) => m.cap);
    const duty = countBy(f, 'duty', (m) => m.duty);
    const facets: BarFacet[] = [
        { key: 'unit', name: 'Unit', icon: 'fa-sitemap', value: f.unit, anyCount: units.pool, options: UNITS.map((u) => ({ value: u, label: u, count: units.out.get(u) ?? 0 })), onChange: (v) => set('unit', v as string | null) },
        { key: 'rank', name: 'Rank', value: f.rank, anyCount: ranks.pool, options: RANKS.map((r) => ({ value: r, label: r, count: ranks.out.get(r) ?? 0 })), onChange: (v) => set('rank', v as string | null) },
        // The example's capability counts are "not read" when asked: the menu and the sheet then draw no number.
        { key: 'cap', name: 'Capability', value: f.cap, anyCount: opts.capsUnread ? null : caps.pool, options: CAPS.map((c) => ({ value: c, label: c, count: opts.capsUnread ? null : (caps.out.get(c) ?? 0) })), onChange: (v) => set('cap', v as string | null) },
    ];
    const quick = {
        label: 'Filter by duty',
        value: f.duty,
        defaultValue: 'all',
        onChange: (k: string) => set('duty', k),
        tone: DUTY_TONE,
        options: (['all', 'available', 'tasked', 'lapsed', 'off'] as const).map((k) => ({ key: k, label: DUTY_WORD[k], count: k === 'all' ? duty.pool : (duty.out.get(k) ?? 0) })),
    };
    return { f, set, setF, rows, facets, quick, key: JSON.stringify(f) };
}

function MemberList({ rows, headingRef, title }: { rows: readonly Member[]; headingRef?: React.RefObject<HTMLHeadingElement | null>; title: string }) {
    return (
        <>
            <h4 ref={headingRef} className="px-4 md:px-5 pt-3 pb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-faint outline-hidden">{title}</h4>
            {rows.length === 0 ? (
                <p className="px-4 md:px-5 py-6 text-[13px] text-mute">No member matches these filters.</p>
            ) : (
                <ul className="divide-y divide-line-2 border-t border-line-2">
                    {rows.map((m) => (
                        <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 md:px-5 py-2.5 text-[13px]">
                            <span className="min-w-0 flex-1 font-semibold text-ink">{m.name}</span>
                            <span className="text-ink-2 max-md:basis-full max-md:order-last max-md:text-[12px] max-md:text-mute">{m.rank} · {m.unit}</span>
                            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-dim">{DUTY_WORD[m.duty]}</span>
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}

/** The whole pattern, live: the bar, a list paged by usePagedRows, the reader's page size. */
function LiveBar() {
    const bar = usePersonnelBar({ ...NONE, duty: 'available' });
    const [arrange, setArrange] = useState('unit');
    const [size, setSize] = usePageSize('kit-preview');
    const paged = usePagedRows(bar.rows, size, bar.key);
    const headingRef = useRef<HTMLHeadingElement>(null);
    return (
        <div className="flex flex-col gap-4">
            <FilterBar
                label="Filter personnel"
                search={{ value: bar.f.q, onChange: (q) => bar.set('q', q), placeholder: 'Name, handle or rank' }}
                facets={bar.facets}
                quick={{ ...bar.quick, defaultValue: 'available' }}
                count={{ shown: bar.rows.length, total: MEMBERS.length, noun: 'members', nounOne: 'member', order: 'by name' }}
                viewLabel="Arrange"
                view={<Segmented label="Arrange" size="sm" value={arrange} onChange={setArrange} options={[{ value: 'unit', label: 'By unit' }, { value: 'list', label: 'List' }]} />}
                onClearAll={() => bar.setF({ ...NONE, duty: 'available' })}
            />
            <div className="flex min-w-0 flex-col">
            <div className="overflow-hidden rounded-xl border border-line bg-panel">
                <MemberList rows={paged.rows} headingRef={headingRef} title={`Members ${paged.from} to ${paged.to}`} />
            </div>
            <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="members" nounOne="member" onPage={paged.setPage} size={size} onSize={setSize} focusRef={headingRef} />
            </div>
        </div>
    );
}

/** A state, held still: the bar as it stands with the given filters. */
function StillBar({ initial, capsUnread, noQuick }: { initial: Filters; capsUnread?: boolean; noQuick?: boolean }) {
    const bar = usePersonnelBar(initial, { capsUnread });
    return (
        <FilterBar
            label="Filter personnel"
            search={{ value: bar.f.q, onChange: (q) => bar.set('q', q), placeholder: 'Name, handle or rank' }}
            facets={bar.facets}
            quick={noQuick ? undefined : bar.quick}
            count={{ shown: bar.rows.length, total: MEMBERS.length, noun: 'members', nounOne: 'member', order: 'by name' }}
            onClearAll={() => bar.setF(NONE)}
        />
    );
}

// ---------------------------------------------------------------- a server-paged example (newest first)
interface Entry { id: number; memo: string }
const ENTRIES: readonly Entry[] = Array.from({ length: 61 }, (_, i) => ({ id: 61 - i, memo: `Entry ${61 - i}` }));
const PAGE = 25;
const loadEntries = (cursor: number | null): Promise<CursorPage<Entry, number>> => {
    const start = cursor ?? 0;
    const rows = ENTRIES.slice(start, start + PAGE);
    return new Promise((done) => setTimeout(() => done({ rows, next: start + PAGE < ENTRIES.length ? start + PAGE : null }), 250));
};

function CursorList() {
    const pages = useCursorPages(loadEntries, 'all');
    const headingRef = useRef<HTMLHeadingElement>(null);
    return (
        <div className="flex min-w-0 flex-col">
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
            <h4 ref={headingRef} className="px-4 md:px-5 pt-3 pb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-faint outline-hidden">Entries, newest first</h4>
            <ul className="divide-y divide-line-2 border-t border-line-2">
                {pages.rows.slice(0, 3).map((e) => <li key={e.id} className="px-4 md:px-5 py-2.5 text-[13px] text-ink-2">{e.memo}</li>)}
                {pages.rows.length > 3 && <li className="px-4 md:px-5 py-2.5 text-[12px] text-mute">{`and ${pages.rows.length - 3} more on this page`}</li>}
            </ul>
        </div>
        <Pager className="mt-3" page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} noun="entries" order="newest first" words="time" onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} focusRef={headingRef} label="Entries pages" />
        </div>
    );
}

function StillPager(props: Omit<React.ComponentProps<typeof Pager>, 'onPage'>) {
    return <Pager {...props} onPage={() => undefined} />;
}

export default function FilterKitPreview() {
    const [unit, setUnit] = useState<string | null>(null);
    const [rank, setRank] = useState<string | null>('Lieutenant');
    const [chips, setChips] = useState([{ key: 'rank', name: 'Rank', value: 'Lieutenant' }, { key: 'month', name: 'Month', value: 'September 2026' }]);
    return (
        <div className="px-6 py-10" data-kit-filters="">
            <MonoLabel size="md" tone="accent">Filters and pages</MonoLabel>
            <h2 className="mt-2 mb-8 text-[22px] font-bold text-ink">Personnel, an example org</h2>

            <Block title="Personnel, live with pages">
                <LiveBar />
            </Block>

            <Block title="Personnel filters, nothing set">
                <StillBar initial={NONE} />
            </Block>

            <Block title="Personnel filters, a rank and a duty set">
                <StillBar initial={{ ...NONE, rank: 'Lieutenant', duty: 'available' }} />
            </Block>

            <Block title="Personnel filters, counts not known, no duty row">
                <StillBar initial={{ ...NONE, unit: 'Medical Wing' }} capsUnread noQuick />
            </Block>

            <Block title="Filter menus: at rest, set, and a long list">
                <div className="flex flex-wrap items-center gap-2" data-kit-facets="">
                    <FacetMenu<string> name="Unit" icon="fa-sitemap" value={unit} onChange={setUnit} anyCount={120} options={UNITS.map((u, i) => ({ value: u, label: u, count: 4 + ((i * 5) % 17) }))} />
                    <FacetMenu<string> name="Rank" value={rank} onChange={setRank} options={RANKS.map((r) => ({ value: r, label: r, count: null }))} />
                    <FacetMenu name="Who" icon="fa-user" anyLabel="Anyone" value={null} onChange={() => undefined} options={[{ value: 'me', label: 'Me' }]} />
                </div>
            </Block>

            <Block title="Filters set, as a phone shows them">
                <ActiveChips chips={chips} onRemove={(k) => setChips((c) => c.filter((x) => x.key !== k))} onClearAll={() => setChips([])} />
                {chips.length === 0 && <p className="text-[12.5px] text-mute">No filters set.</p>}
            </Block>

            <Block title="Pages: first, middle, last, one page">
                <div className="flex flex-col gap-4">
                    <StillPager page={1} pages={3} total={61} noun="hulls" size={25} onSize={() => undefined} />
                    <StillPager page={2} pages={3} total={61} noun="hulls" order="worst first" />
                    <StillPager page={3} pages={3} total={61} noun="hulls" />
                    <StillPager page={1} pages={1} total={6} noun="members" />
                </div>
            </Block>

            <Block title="Pages: entries, newest first">
                <div className="flex flex-col gap-4">
                    <CursorList />
                    <StillPager page={2} pages={null} hasNext busy noun="entries" order="newest first" words="time" />
                </div>
            </Block>
        </div>
    );
}
