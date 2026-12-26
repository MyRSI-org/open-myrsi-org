import React from 'react';
import { useMembers } from '../../../../../contexts/MembersContext';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, landStructure, useStructureRefreshKey } from '../../../../../hooks/useStructure';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { SkeletonBar } from '../shell/ConsoleSkeleton';
import { PAGE_DRESS } from '../shell/consoleNav';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { useConsoleRead } from '../shell/useConsoleRead';
import type { ConsolePageRenderProps } from '../registry/types';
import type { ConsoleBlock } from '../../../../../types';
import { grouped, plural } from './structureModel';

/**
 * Structure's Overview: an index, not a dashboard. One row for each of the area's pages the viewer opens, the same
 * pages as its tabs: Units, Ranks, Positions, the classification vocabulary, Credentials and Government, each one
 * sentence of what the page is for and the one figure that decides whether to open it. A FAULT carries the tint ("3
 * people unassigned"); a FACT sits quiet ("9 ranks").
 *
 * A page the viewer cannot open is not listed, Government with its module off included: hidden, never greyed; Modules
 * is where it is switched on. Permission sets are People's, and listed there.
 *
 * The figures are the server's (`structure`: live members, Clients aside — never counted from the roster here), the
 * catalogues' lengths from the boot bundle. A read that failed shows no figure and says so once, with Try again.
 */

type RowId = 'units' | 'ranks' | 'positions' | 'classification' | 'credentials' | 'government'
    | 'office_grants';

interface Figure {
    value: string;
    note?: string;
    /** A fault: the note carries the warn tint. */
    fault?: boolean;
}

interface IndexRow {
    id: RowId;
    page: ConsolePageId;
    title: string;
    sentence: string;
    icon: string;
    /** Where a click goes. */
    go: ConsolePageId;
    /** Undefined: still reading; null: no figure for this row; 'unavailable': the read failed. */
    figure: Figure | null | 'unavailable' | undefined;
}

// One grid row: glyph · words · figure · chevron. Below `sm` the figure drops under the words (a two-line card, 44px+ tall)
// instead of squeezing them into a narrow column.
const ROW_BUTTON = 'w-full min-h-[68px] grid grid-cols-[20px_minmax(0,1fr)_12px] sm:grid-cols-[20px_minmax(0,1fr)_190px_12px] items-center gap-x-4 gap-y-1.5 px-4 md:px-5 py-3 text-left transition-[background-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line';

/** The two reads that know the office-grant switch, landed only as what the figure needs. */
function landGrantsFigure(raw: unknown): { grantsEnabled: boolean; governmentOn: boolean; released: number } | null {
    const r = raw as { grantsEnabled?: unknown; governmentOn?: unknown; released?: unknown } | null;
    if (!r || typeof r !== 'object' || typeof r.grantsEnabled !== 'boolean' || typeof r.governmentOn !== 'boolean' || !Array.isArray(r.released)) return null;
    return { grantsEnabled: r.grantsEnabled, governmentOn: r.governmentOn, released: r.released.length };
}

/** "On · 5 may be given", "On · Government is off", "Off". */
function grantsFigure(d: { grantsEnabled: boolean; governmentOn: boolean; released: number }): Figure {
    if (!d.grantsEnabled) return { value: 'Off' };
    if (!d.governmentOn) return { value: 'On', note: 'Government is off' };
    return { value: 'On', note: `${grouped(d.released)} may be given` };
}

export default function StructureIndexPage({ page }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { open } = useConsoleAddress();
    const { securityClearances = [], limitingMarkers = [], certifications = [], commendations = [], specializationTags = [] } = useMembers();
    const canOpen = (p: ConsolePageId) => canOpenConsolePage(p, ctx);

    // Only the rows that need the org chart read it (minimal hydration): a Credentials-only viewer reads nothing.
    const wantsStructure = (['structure.units', 'structure.ranks', 'structure.positions', 'structure.classification'] as const).some(canOpen);
    // Re-read when realtime refreshes the chart's slices or the roster (people unassigned and holders are about members).
    const refreshKey = useStructureRefreshKey();
    const { read, retry } = useConsoleRead(wantsStructure ? 'structure' : null, landStructure, refreshKey);
    const subset = wantsStructure && read.status === 'ok' ? read.data : null;
    const failed = wantsStructure && read.status === 'error';
    // What offices carry's figure, from the one read this viewer has of it (the policy for its owner, else the
    // offices' read for a government administrator while Government is on).
    const grantsQuery = !canOpen('structure.office_grants') ? null
        : ctx.hasPermission('admin:config:roles') ? 'office_grant_policy'
            : ctx.governmentsEnabled ? 'gov_office_grants' : null;
    const grantsRead = useConsoleRead(grantsQuery, landGrantsFigure);

    /** A block's figure: still reading, the read failed, or worked out from the block's data. */
    const fromBlock = <T,>(make: (d: T) => Figure, block: ConsoleBlock<T> | undefined): IndexRow['figure'] => {
        if (failed) return 'unavailable';
        if (!subset) return undefined;
        const data = blockData<T>(block);
        return data === null ? 'unavailable' : make(data);
    };

    const rows: IndexRow[] = [];
    if (canOpen('structure.units')) {
        // Two blocks make this figure: the units and the people with none. Either one failing says so.
        let figure: IndexRow['figure'];
        const list = subset ? blockData(subset.units) : null;
        const unassigned = subset ? blockData(subset.unassigned) : null;
        if (failed) figure = 'unavailable';
        else if (!subset) figure = undefined;
        else if (list === null || unassigned === null) figure = 'unavailable';
        else {
            const value = plural(list.length, 'unit', 'units');
            const empty = list.filter((u) => u.members === 0).length;
            if (unassigned > 0) figure = { value, note: `${plural(unassigned, 'person', 'people')} unassigned`, fault: true };
            else if (empty > 0) figure = { value, note: `${grouped(empty)} with nobody in ${empty === 1 ? 'it' : 'them'}`, fault: true };
            else figure = { value };
        }
        rows.push({
            id: 'units', page: 'structure.units', title: 'Units', icon: PAGE_DRESS['structure.units'].icon,
            sentence: 'Where people sit.',
            go: 'structure.units',
            figure,
        });
    }
    if (canOpen('structure.ranks')) {
        rows.push({
            id: 'ranks', page: 'structure.ranks', title: 'Ranks', icon: PAGE_DRESS['structure.ranks'].icon,
            sentence: 'How senior someone is, as one ordered ladder.',
            go: 'structure.ranks',
            figure: fromBlock<Array<{ holders: number }>>((list) => ({
                value: plural(list.length, 'rank', 'ranks'),
                note: plural(list.reduce((sum, r) => sum + r.holders, 0), 'holder', 'holders'),
            }), subset?.ranks),
        });
    }
    if (canOpen('structure.positions')) {
        rows.push({
            id: 'positions', page: 'structure.positions', title: 'Positions', icon: PAGE_DRESS['structure.positions'].icon,
            sentence: 'The job someone does. Binds a unit, a minimum rank and any certifications the job asks for.',
            go: 'structure.positions',
            figure: fromBlock<Array<{ filledOnRecord: boolean | null }>>((list) => {
                const value = plural(list.length, 'position', 'positions');
                // A history that could not be read is never counted as "never filled".
                if (list.some((p) => p.filledOnRecord === null)) return { value, note: 'Never-filled not checked' };
                const never = list.filter((p) => p.filledOnRecord === false).length;
                return never > 0 ? { value, note: `${grouped(never)} never filled`, fault: true } : { value };
            }, subset?.positions),
        });
    }
    if (canOpen('structure.classification')) {
        const levels = subset?.classification ? blockData(subset.classification) : null;
        const count = levels ? levels.length : securityClearances.length;
        rows.push({
            id: 'classification', page: 'structure.classification', title: 'Classification & vetting', icon: PAGE_DRESS['structure.classification'].icon,
            sentence: 'Your names for the six clearance levels, and the markers that limit who a report can reach.',
            go: 'structure.classification',
            figure: count > 0 ? { value: plural(count, 'level', 'levels'), note: plural(limitingMarkers.length, 'marker', 'markers') } : null,
        });
    }
    if (canOpen('structure.credentials')) {
        const items = certifications.length + commendations.filter((c) => c.catalogued !== false).length + specializationTags.length;
        rows.push({
            id: 'credentials', page: 'structure.credentials', title: 'Credentials', icon: PAGE_DRESS['structure.credentials'].icon,
            sentence: 'Certifications, commendations and specialisations.',
            go: 'structure.credentials',
            figure: { value: plural(items, 'item', 'items') },
        });
    }
    if (canOpen('structure.government')) {
        rows.push({
            id: 'government', page: 'structure.government', title: 'Government', icon: PAGE_DRESS['structure.government'].icon,
            sentence: 'Branches, elected positions, legislation.',
            go: 'structure.government',
            figure: null,
        });
    }

    // What offices carry (its own page: the owner's policy, each office's named permissions).
    if (canOpen('structure.office_grants')) {
        rows.push({
            id: 'office_grants', page: 'structure.office_grants', title: 'What offices carry', icon: PAGE_DRESS['structure.office_grants'].icon,
            sentence: PAGE_DRESS['structure.office_grants'].sentence,
            go: 'structure.office_grants',
            figure: grantsQuery === null ? null
                : grantsRead.read.status === 'loading' ? undefined
                    : grantsRead.read.status === 'error' ? 'unavailable'
                        : grantsFigure(grantsRead.read.data),
        });
    }

    const anyUnavailable = rows.some((r) => r.figure === 'unavailable');

    return (
        <ConsolePage
            page={page}
            explainer="Where people sit, how senior they are and the jobs they do."
            footnote={false}
        >
            {anyUnavailable && <ConsoleUnavailable onRetry={retry} className="-mt-3 mb-2" />}
            {/* One framed list at the page's inset, as the console's other lists are (Members, Clients). */}
            <ul className="overflow-hidden rounded-[13px] border border-line bg-panel divide-y divide-line-2" data-testid="structure-index">
                {rows.map((row) => (
                    <li key={row.id} data-index-row={row.id} className="transition-[opacity,translate] duration-300 starting:opacity-0 starting:translate-y-1">
                        <RowBody row={row} onOpen={() => open(row.go)} />
                    </li>
                ))}
            </ul>
        </ConsolePage>
    );
}

function RowBody({ row, onOpen }: { row: IndexRow; onOpen: () => void }) {
    return (
        <button type="button" onClick={onOpen} className={cx(ROW_BUTTON, 'hover:bg-ghost')}>
            <i className={cx('fa-solid w-5 text-center text-[15px] text-accent max-sm:row-span-2 max-sm:self-start max-sm:mt-[3px]', row.icon)} aria-hidden="true" />
            <span className="min-w-0">
                <span className="block text-[14px] font-semibold text-ink">{row.title}</span>
                <span className="block mt-0.5 text-[12.5px] leading-[1.45] text-mute">{row.sentence}</span>
            </span>
            <span className="min-w-0 max-sm:col-start-2 max-sm:row-start-2 flex max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-2.5 sm:flex-col sm:items-start" data-row-figure="">
                <FigureView row={row} />
            </span>
            <i className="fa-solid fa-chevron-right text-[11px] text-dim max-sm:col-start-3 max-sm:row-start-1 max-sm:row-span-2" aria-hidden="true" />
        </button>
    );
}

function FigureView({ row }: { row: IndexRow }) {
    const f = row.figure;
    if (f === undefined) {
        return (
            <span className="flex flex-col gap-1.5 w-full" aria-hidden="true">
                <SkeletonBar className="h-3.5 w-20" />
                <SkeletonBar className="h-2.5 w-28" />
            </span>
        );
    }
    if (f === null) return null;
    // The page says once that the read failed (with Try again); the row draws no figure — never a zero.
    if (f === 'unavailable') return <span className="font-mono text-[15px] text-faint" aria-label="Not counted">·</span>;
    return (
        <>
            <span className="font-mono text-[15px] font-bold text-ink tabular-nums">{f.value}</span>
            {f.note && <span className={cx('sm:mt-0.5 text-[11.5px] leading-[1.35]', f.fault ? 'text-warn' : 'text-faint')}>{f.note}</span>}
        </>
    );
}
