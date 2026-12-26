import React, { useMemo, useRef, useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { useModalActions } from '../../../../../contexts/useModalActions';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { refusalText } from '../../../../../lib/voiceDock';
import { safeExternalHref } from '../../../../../lib/linkUrl';
import { toolAudienceWords } from '../../../../../lib/toolAudience';
import { canOpenView } from '../../../../../lib/viewGates';
import type { ExternalTool } from '../../../../../types';
import {
    ActionButton, CarrierUnavailable, FilterBar, Pager, RowTable, usePagedRows, usePageSize, type BarFacet, type Column,
} from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';

/**
 * Connections › Links members use (was External Tools, then Broadcast › Resource links): the outside tools members use, by
 * category, each going to everyone or to the holders of one permission, said beside it in the server's words and picked in
 * its own dialog. The list wears the kit FilterBar (search, then Category and Audience as round menus, each choice counted
 * with the other filters applied) and pages on the kit Pager (25 a page by default). It is ONE table with a group row
 * heading each category (as the roster's units); a category that runs on past a page heads the next one "continued". The
 * order inside a category moves with Move up / Move down (two writes per move, as before; a refused move or delete is said
 * in the server's words). Opens on admin:config:tools, the permission every write here sits on. When the server could not
 * tell who may read the links the page says so: never "No links yet.", and no write while it cannot show the result, so
 * nobody adds a link twice.
 */
const GENERAL = 'General';
const UNREAD_WORDS = "The links could not be read: this org's Client role couldn't be identified, or the read failed. They have not been changed.";

/** A row of the page: a category's head (`continued` when the page starts inside it) or a link. */
type Item = { kind: 'category'; name: string; continued: boolean } | { kind: 'link'; tool: ExternalTool };

const ICON_BUTTON = 'inline-flex size-8 max-md:size-11 items-center justify-center rounded-lg text-mute transition-[color,background-color] duration-150 hover:bg-ghost hover:text-ink disabled:opacity-40 disabled:pointer-events-none outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const categoryOf = (t: ExternalTool): string => t.category?.trim() || GENERAL;
/** "Everyone" or the permission's words: the one audience a link has. */
const audienceOf = (t: ExternalTool): string => t.audienceWords ?? toolAudienceWords(t.audience);
/** Categories A to Z, General last (the order the list has always been read in). */
const byCategory = (a: string, b: string): number => (a === GENERAL ? 1 : b === GENERAL ? -1 : a.localeCompare(b));

export default function LinksPage({ page }: ConsolePageRenderProps) {
    const { externalTools = [], externalToolsUnread, refreshExternalTools, deleteExternalTool, reorderExternalTool } = useConfig();
    const { confirm } = useNotification();
    const { openExternalToolModal } = useModalActions();
    const { setActiveView } = useNavActions();
    const ctx = useViewGateContext();
    // A config page links to the module it configures — External Tools, the members' launcher — only for a viewer
    // who can open it (the module on, the view's own gate).
    const openTools = canOpenView('external-tools', ctx) ? () => setActiveView('external-tools') : undefined;
    const [search, setSearch] = useState('');
    const [category, setCategory] = useState<string | null>(null);
    const [audience, setAudience] = useState<string | null>(null);
    const [moving, setMoving] = useState<number | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [pageSize, setPageSize] = usePageSize('console.links');
    const headRef = useRef<HTMLHeadingElement>(null);

    // The list arrives sorted category → order → title; the categories are put in reading order here, and each one's
    // links by order then title again: a link filed under "General" and one under no category are one group.
    const term = search.trim().toLowerCase();
    const matchesSearch = (t: ExternalTool) => !term || [t.title, t.description, t.url, t.category].some((v) => (v ?? '').toLowerCase().includes(term));
    const matchesCategory = (t: ExternalTool) => category === null || categoryOf(t) === category;
    const matchesAudience = (t: ExternalTool) => audience === null || audienceOf(t) === audience;

    const ordered = useMemo(() => {
        const cats = [...new Set(externalTools.map(categoryOf))].sort(byCategory);
        return cats.flatMap((c) => externalTools.filter((t) => categoryOf(t) === c)
            .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.title.localeCompare(b.title)));
    }, [externalTools]);
    const shown = ordered.filter((t) => matchesSearch(t) && matchesCategory(t) && matchesAudience(t));

    // Each facet's choices counted with every OTHER filter applied, so a count is what choosing it leaves.
    const forCategory = ordered.filter((t) => matchesSearch(t) && matchesAudience(t));
    const forAudience = ordered.filter((t) => matchesSearch(t) && matchesCategory(t));
    const categories = [...new Set(ordered.map(categoryOf))];
    const audiences = [...new Set(ordered.map(audienceOf))].sort((a, b) => a.localeCompare(b));
    const facets: BarFacet[] = [
        {
            key: 'category', name: 'Category', icon: 'fa-folder', value: category, anyCount: forCategory.length,
            options: categories.map((c) => ({ value: c, label: c, count: forCategory.filter((t) => categoryOf(t) === c).length })),
            onChange: (v) => setCategory(v === null ? null : String(v)),
        },
        ...(audiences.length > 0 ? [{
            key: 'audience', name: 'Audience', icon: 'fa-users', value: audience, anyCount: forAudience.length, anyLabel: 'Anyone',
            options: audiences.map((a) => ({ value: a, label: a, count: forAudience.filter((t) => audienceOf(t) === a).length })),
            onChange: (v: string | number | null) => setAudience(v === null ? null : String(v)),
        } satisfies BarFacet] : []),
    ];
    const clearAll = () => { setSearch(''); setCategory(null); setAudience(null); };
    const narrowed = term !== '' || category !== null || audience !== null;
    const paged = usePagedRows(shown, pageSize, `${term}|${category ?? ''}|${audience ?? ''}`);

    const remove = async (tool: ExternalTool) => {
        if (!(await confirm({ title: 'Delete this link?', message: `“${tool.title}” comes off everyone’s tools.`, confirmText: 'Delete', variant: 'danger' }))) return;
        setRefusal(null);
        try {
            await deleteExternalTool(tool.id);
        } catch (e) {
            // The row stays (it only leaves on the refresh after a delete): said, never a silent no-op.
            setRefusal(`“${tool.title}” was not deleted. ${refusalText(e, 'Try again in a moment.')}`);
        }
    };

    // The moves are within the WHOLE category as it is listed (never only the filtered or paged rows, and "General" and
    // no category as the one group they are drawn as), so a move and its ends are always the true ones.
    const siblingsOf = (t: ExternalTool) => ordered.filter((x) => categoryOf(x) === categoryOf(t));

    // Swaps the order with the neighbour above or below in the same category (two writes; one when both share an order).
    const move = async (tool: ExternalTool, direction: 'up' | 'down') => {
        if (moving !== null) return;
        const siblings = siblingsOf(tool);
        const at = siblings.findIndex((t) => t.id === tool.id);
        const other = direction === 'up' ? siblings[at - 1] : siblings[at + 1];
        if (!other) return;
        setMoving(tool.id);
        setRefusal(null);
        try {
            const a = tool.sortOrder ?? 0;
            const b = other.sortOrder ?? 0;
            if (a === b) await reorderExternalTool(tool.id, direction === 'up' ? a - 1 : a + 1);
            else await Promise.all([reorderExternalTool(tool.id, b), reorderExternalTool(other.id, a)]);
        } catch (e) {
            setRefusal(refusalText(e, 'That link was not moved. Try again.'));
        } finally {
            setMoving(null);
        }
    };

    const columns: Column<Item>[] = [
        {
            key: 'order',
            header: 'Order',
            width: '72px',
            hideBelow: 'md',
            render: (i) => {
                if (i.kind !== 'link') return null;
                const t = i.tool;
                const sib = siblingsOf(t);
                const at = sib.findIndex((x) => x.id === t.id);
                return (
                    <div className="flex gap-0.5">
                        <button type="button" className={ICON_BUTTON} onClick={() => { void move(t, 'up'); }} disabled={at <= 0 || moving !== null} aria-label={`Move ${t.title} up`}>
                            <i className="fa-solid fa-chevron-up text-[10px]" aria-hidden="true" />
                        </button>
                        <button type="button" className={ICON_BUTTON} onClick={() => { void move(t, 'down'); }} disabled={at === sib.length - 1 || moving !== null} aria-label={`Move ${t.title} down`}>
                            <i className="fa-solid fa-chevron-down text-[10px]" aria-hidden="true" />
                        </button>
                    </div>
                );
            },
        },
        {
            key: 'link',
            header: 'Link',
            width: 'minmax(0,1fr)',
            phone: true,
            render: (i) => (i.kind !== 'link' ? null : (
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-9 flex-none items-center justify-center rounded-lg border border-line bg-well text-ink-2">
                        <i className={`${i.tool.icon || 'fa-solid fa-link'} text-[14px]`} aria-hidden="true" />
                    </span>
                    <span className="min-w-0">
                        <span className="block truncate text-[13.5px] font-semibold text-ink">{i.tool.title}</span>
                        {i.tool.description && <span className="block truncate text-[12px] text-mute">{i.tool.description}</span>}
                    </span>
                </div>
            )),
        },
        {
            key: 'url',
            header: 'Address',
            width: '240px',
            hideBelow: 'lg',
            render: (i) => {
                if (i.kind !== 'link') return null;
                const t = i.tool;
                const href = safeExternalHref(t.url);
                return href
                    ? <a href={href} target="_blank" rel="noopener noreferrer" className="block truncate font-mono text-[11.5px] text-ink-2 hover:text-accent hover:underline">{t.url}</a>
                    : <span className="block truncate font-mono text-[11.5px] text-dim">{t.url}</span>;
            },
        },
        {
            key: 'audience',
            header: 'Audience',
            width: '180px',
            hideBelow: 'lg',
            render: (i) => (i.kind !== 'link' ? null : (
                <span className="block truncate text-[12.5px] text-ink-2" title={audienceOf(i.tool)} data-link-audience={i.tool.id}>{audienceOf(i.tool)}</span>
            )),
        },
        {
            key: 'actions',
            header: '',
            width: '88px',
            align: 'end',
            phone: true,
            render: (i) => (i.kind !== 'link' ? null : (
                <div className="flex justify-end gap-1">
                    <button type="button" className={ICON_BUTTON} onClick={() => openExternalToolModal(i.tool)} aria-label={`Edit ${i.tool.title}`}>
                        <i className="fa-solid fa-pen text-[12px]" aria-hidden="true" />
                    </button>
                    <button type="button" className={`${ICON_BUTTON} hover:text-risk`} onClick={() => { void remove(i.tool); }} aria-label={`Delete ${i.tool.title}`}>
                        <i className="fa-solid fa-trash-can text-[12px]" aria-hidden="true" />
                    </button>
                </div>
            )),
        },
    ];

    // This page's rows: a category's head before its first link on the page, "continued" when the page starts inside it.
    const items: Item[] = [];
    paged.rows.forEach((t, i) => {
        const c = categoryOf(t);
        if (i > 0 && categoryOf(paged.rows[i - 1]) === c) {
            items.push({ kind: 'link', tool: t });
            return;
        }
        const before = i === 0 && paged.from > 1 ? shown[paged.from - 2] : undefined;
        items.push({ kind: 'category', name: c, continued: before !== undefined && categoryOf(before) === c });
        items.push({ kind: 'link', tool: t });
    });
    const inCategory = (c: string) => shown.filter((t) => categoryOf(t) === c).length;
    const categoryHead = (i: Item) => (i.kind !== 'category' ? null : (
        <div className="flex min-h-9 items-center gap-2.5 px-[18px] py-[7px]" data-category-head={i.name} data-continued={i.continued || undefined}>
            <i className="fa-solid fa-folder text-[10px] text-accent" aria-hidden="true" />
            <h3 className="min-w-0 truncate text-[12.5px] font-semibold text-ink">{i.name}</h3>
            <span className="font-mono text-[11px] tabular-nums text-faint">
                {`${grouped(inCategory(i.name))}${i.continued ? ' · continued' : ''}`}
            </span>
        </div>
    ));

    return (
        <ConsolePage
            page={page}
            explainer="The outside tools your members use, by category, each going to everyone or to the holders of one permission."
            module={{ label: 'External Tools', onOpen: openTools }}
            actions={externalToolsUnread ? undefined : (
                <ActionButton variant="primary" size="sm" onClick={() => openExternalToolModal()} className="max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[11px]" aria-hidden="true" />}>
                    New link
                </ActionButton>
            )}
        >
            <div className="flex flex-col gap-5">
                {externalToolsUnread && (
                    <div className="flex flex-col items-start gap-1" data-testid="links-unread">
                        <CarrierUnavailable sentence={externalTools.length > 0 ? `${UNREAD_WORDS} This list may be out of date.` : UNREAD_WORDS} />
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void refreshExternalTools(); }}>Try again</ActionButton>
                    </div>
                )}
                {externalTools.length > 0 && (
                    <FilterBar
                        label="Filter links"
                        search={{ value: search, onChange: setSearch, placeholder: 'Title, address or category', label: 'Search links' }}
                        facets={facets}
                        // The order is the table's own: its group rows name each category.
                        count={{ shown: shown.length, total: externalTools.length, noun: 'links', nounOne: 'link', narrowedOnly: true }}
                        onClearAll={clearAll}
                    />
                )}
                {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
                <h2 ref={headRef} tabIndex={-1} className="sr-only">
                    {paged.total > 0 ? `Links ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : 'Links'}
                </h2>
                {shown.length === 0 ? (!externalToolsUnread || narrowed) && (
                    <div className="rounded-[12px] border border-line bg-panel px-6 py-10 text-center">
                        <p className="text-[13px] text-dim">{narrowed ? 'No link matches these filters.' : 'No links yet.'}</p>
                        {narrowed && <ActionButton variant="link" size="sm" className="mt-2 max-md:min-h-11" onClick={clearAll}>Clear filters</ActionButton>}
                    </div>
                ) : (
                    <>
                        {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                        <div key={paged.page} className="animate-rise" data-links-page={paged.page}>
                            <RowTable<Item>
                                caption="Links members use"
                                columns={externalToolsUnread ? columns.filter((c) => c.key !== 'order' && c.key !== 'actions') : columns}
                                rows={items}
                                rowKey={(i) => (i.kind === 'category' ? `c-${i.name}` : `l-${i.tool.id}`)}
                                groupRow={categoryHead}
                                renderExpanded={(i) => (i.kind === 'link' ? <LinkDetail tool={i.tool} /> : null)}
                            />
                        </div>
                        <Pager
                            page={paged.page}
                            pages={paged.pages}
                            total={paged.total}
                            noun="links"
                            nounOne="link"
                            onPage={paged.setPage}
                            size={pageSize}
                            onSize={setPageSize}
                            focusRef={headRef}
                            label="Link pages"
                        />
                    </>
                )}
            </div>
        </ConsolePage>
    );
}

/**
 * An opened link: its whole description, its whole address and its audience — the row truncates all three, so the
 * chevron opens something at every width, not only where the table defers columns (the phone). The address and the
 * audience are drawn here only where their columns show (lg and up): below that the table's own deferred list
 * already carries them, and saying them twice is noise.
 */
function LinkDetail({ tool }: { tool: ExternalTool }) {
    const href = safeExternalHref(tool.url);
    return (
        <div className="flex max-w-[720px] flex-col gap-2" data-testid="link-detail">
            {tool.description && <p className="text-[13px] leading-[1.55] text-ink-2 text-pretty">{tool.description}</p>}
            <div className="max-lg:hidden">
                {href
                    ? <a href={href} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-[12px] text-ink-2 hover:text-accent hover:underline">{tool.url}</a>
                    : <span className="break-all font-mono text-[12px] text-dim">{tool.url}</span>}
            </div>
            <div className="text-[12.5px] text-ink-2 max-lg:hidden">{audienceOf(tool)}</div>
        </div>
    );
}
