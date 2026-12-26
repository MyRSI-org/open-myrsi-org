import React, { useState, useMemo, useCallback } from 'react';
import { WikiPage, WikiHomeConfig, WikiHomeBlock, WikiHomeView } from '../../../types';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useWikiHome, type WikiReadStatus } from '../../../contexts/WikiContext';
import WikiEditor from './WikiEditor';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { Select } from '../../shared/ui/surface/Field';
import MemberChip from '../../shared/ui/surface/MemberChip';
import { isClassifiedPage, peopleWords } from './reader/wikiReaderModel';
import { CLASSIFIED_MARK } from '../../../lib/capture/marks';
import { WIKI_TEMPLATE_ICONS, WIKI_TEMPLATE_WORDS, templateCounts, type WikiTemplateCount } from './wikiTreeModel';
import PageBody from '../../shared/ui/surface/PageBody';

/**
 * The Wiki home, rebuilt around what needs a person. The org's welcome words at the top, unchanged, with Start here (when
 * one is set) under them; then What people use (the most helped pages) beside Needs a person (pages flagged out of date, the
 * top of Wanted, reference pages unchecked); By what you came for (each template's pages, counted from the reader's tree,
 * which says when it was cut) beside the people who wrote it; Featured, kept. Every block is read over the pages this reader
 * may read (`wiki_home`, the gate in SQL), each fails alone in words, and an empty one says why in one line.
 */

const EMPTY_CONTENT: Record<string, never> = {};

/** A page with a level or a caveat: its title and blurb are drawn out of a report's picture. */
const marked = (classified: boolean | undefined) => (classified ? CLASSIFIED_MARK : {});

interface WikiHomePageProps {
    config: WikiHomeConfig;
    /** The reader's tree (only pages they may read): By what you came for counts from it, and the featured picker lists it. */
    visiblePages: WikiPage[];
    /** The tree's read was cut (its meta saturated): the counts are a floor and say so. */
    pagesCut?: boolean;
    /** The tree's state: By what you came for counts from it, so a failed read is "unavailable", never "no template". */
    pagesStatus?: WikiReadStatus;
    /** Read the tree again (By what you came for's Try again). */
    onRetryPages?: () => void;
    /** Read the home config again (Edit home's Try again when its featured and Start here pages were not checked). */
    onRetryConfig?: () => void;
    canEdit: boolean;
    /**
     * Edit home is the Wiki's module bar's button, beside Jump, so the home's column stands alone; the bar opens the
     * editor here and the editor closes itself (Cancel, a save).
     */
    editing: boolean;
    onEditing: (editing: boolean) => void;
    onOpenPage: (id: string) => void;
    onOpenWanted: () => void;
    onSaveConfig: (config: WikiHomeConfig) => Promise<void>;
}

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** A home card's head: the accent; Needs a person keeps the warn tone it names. */
export function HomeCardHead({ icon, label, tone = 'accent', aside }: { icon: string; label: string; tone?: 'accent' | 'warn'; aside?: React.ReactNode }) {
    const colour = tone === 'warn' ? 'text-warn' : 'text-accent';
    return (
        <div className="flex items-center gap-2.5 border-b border-line-2 bg-panel-2 px-3.5 py-3">
            <i className={`fa-solid ${icon} text-[11px] ${colour}`} aria-hidden="true" />
            <h2 className={`m-0 flex-1 font-mono text-[9.5px] font-medium uppercase tracking-[0.14em] ${colour}`}>{label}</h2>
            {aside}
        </div>
    );
}

function Card({ children, tone = 'default', label }: { children: React.ReactNode; tone?: 'default' | 'warn'; label: string }) {
    return (
        <section aria-label={label} className={`min-w-0 overflow-hidden rounded-[11px] border bg-panel ${tone === 'warn' ? 'border-warn/30' : 'border-line'}`}>
            {children}
        </section>
    );
}

type BlockState<T> = { kind: 'loading' } | { kind: 'unavailable' } | { kind: 'ok'; data: T };

function blockOf<K extends keyof WikiHomeView>(status: string, data: WikiHomeView | null, key: K): BlockState<WikiHomeView[K] extends WikiHomeBlock<infer T> ? T : never> {
    const b = data?.[key] as WikiHomeBlock<unknown> | undefined;
    if (b && b.state === 'ok') return { kind: 'ok', data: b.data as never };
    if (b && b.state === 'unavailable') return { kind: 'unavailable' };
    return status === 'loading' ? { kind: 'loading' } : { kind: 'unavailable' };
}

/** A block's state in words: loading bars, or the failure with Try again (where there is a read to try). */
function NotReady({ state, words, retry }: { state: 'loading' | 'unavailable'; words: string; retry?: () => void }) {
    if (state === 'loading') {
        return (
            <div className="space-y-2 p-3.5 animate-pulse" aria-busy="true">
                <div className="h-4 w-3/4 rounded-sm bg-panel-2" />
                <div className="h-4 w-1/2 rounded-sm bg-panel-2" />
            </div>
        );
    }
    return (
        <div className="flex flex-wrap items-center gap-3 px-3.5 py-3 text-[12.5px] text-mute" data-wiki-home-unavailable="">
            <span>{words}</span>
            {retry && <ActionButton variant="ghost" size="sm" onClick={retry}>Try again</ActionButton>}
        </div>
    );
}

const EditHead = ({ icon, children }: { icon: string; children: React.ReactNode }) => (
    <h2 className="m-0 flex items-center gap-2 text-[14px] font-semibold text-accent"><i className={`fa-solid ${icon} text-[12px]`} aria-hidden="true" />{children}</h2>
);

const Line = ({ children }: { children: React.ReactNode }) => <p className="m-0 px-3.5 py-3 text-[12px] leading-relaxed text-mute">{children}</p>;

const ROW = `flex w-full min-h-[52px] items-center gap-3 border-b border-line-2 px-3.5 py-2 text-left last:border-b-0 hover:bg-panel-2 ${FOCUS}`;

/**
 * A save of the home: the config as it stands with the one change (the retired display option is left as it was). The
 * read's own `pagesUnchecked` is never sent back.
 */
const homeConfigOf = (config: WikiHomeConfig, patch: Partial<WikiHomeConfig>): WikiHomeConfig => {
    const out: WikiHomeConfig = { ...config, ...patch };
    delete out.pagesUnchecked;
    return out;
};

/** Keep in sync with MAX_FEATURED_WIKI_PAGES (lib/db/system.ts) — the real boundary. */
const MAX_FEATURED_PAGES = 24;
/** A template's door lists this many of its pages before "and N more". */
const DOOR_LIST = 12;

const WikiHomePage: React.FC<WikiHomePageProps> = ({ config, visiblePages, pagesCut = false, pagesStatus = 'ready', onRetryPages, onRetryConfig, canEdit, editing, onEditing, onOpenPage, onOpenWanted, onSaveConfig }) => {
    const fmt = useFormatDate();
    const home = useWikiHome();
    const retryHome = home.retry;
    const isEditing = editing;
    const setIsEditing = onEditing;
    const [isSaving, setIsSaving] = useState(false);
    // Edit home's welcome as it opened on it: the home is read again on any wiki change, and a later read never replaces
    // words being written.
    const [editWelcome, setEditWelcome] = useState<{ doc: unknown } | null>(null);
    const [editFeaturedIds, setEditFeaturedIds] = useState<string[]>([]);
    const [addPageId, setAddPageId] = useState('');
    // The Start here choice as the editor opened on it ('' for none, or a page this editor may not read).
    const [editStartHere, setEditStartHere] = useState('');
    const [door, setDoor] = useState<WikiTemplateCount['template'] | null>(null);
    const onboardingPages = useMemo(() => visiblePages.filter((p) => p.template === 'onboarding'), [visiblePages]);

    const editFeaturedPages = useMemo(() => editFeaturedIds
        .map((id) => visiblePages.find((p) => p.id === id))
        .filter((p): p is WikiPage => !!p), [editFeaturedIds, visiblePages]);
    const availableToFeature = useMemo(() => {
        const featured = new Set(editFeaturedIds);
        return visiblePages.filter((p) => !featured.has(p.id));
    }, [visiblePages, editFeaturedIds]);
    const counts = useMemo(() => templateCounts(visiblePages), [visiblePages]);

    // Mirrors MAX_FEATURED_WIKI_PAGES in lib/db/system.ts. The server clamps a genuine
    // edit down to this many and only logs it, so without a cap here the extra entries
    // vanish with no explanation. The server stays the boundary; this is the message.
    const atFeaturedCap = editFeaturedIds.length >= MAX_FEATURED_PAGES;

    // The featured list and Start here are taken from the config once its pages were checked for this reader (below), so
    // a config read again after Try again fills them, never an empty list taken while they were unchecked.
    const [editPagesTaken, setEditPagesTaken] = useState(false);
    // The editor opens from the bar: whatever it took when it was last open is let go once it is shut, so the next opening
    // takes the list, Start here and the welcome afresh.
    if (!isEditing && (editPagesTaken || editWelcome !== null)) {
        setEditPagesTaken(false);
        setEditWelcome(null);
    }
    if (isEditing && !editPagesTaken && config.pagesUnchecked !== true) {
        setEditFeaturedIds(config.featuredPageIds || []);
        setEditStartHere(config.startHerePageId ?? '');
        setEditPagesTaken(true);
    }
    const handleCancel = useCallback(() => {
        setIsEditing(false);
        setEditWelcome(null);
        setAddPageId('');
    }, [setIsEditing]);
    const handleSaveWelcome = useCallback(async (contentJson: unknown) => {
        setIsSaving(true);
        try {
            await onSaveConfig(homeConfigOf(config, { welcomeContent: contentJson }));
            setIsEditing(false);
            setEditWelcome(null);
            // The welcome rides the home read (signed there): read it again so it shows what was saved.
            retryHome();
        } finally {
            setIsSaving(false);
        }
    }, [config, onSaveConfig, retryHome, setIsEditing]);
    const handleSaveFeatured = useCallback(async () => {
        setIsSaving(true);
        try {
            // Start here is sent only when the editor moved it (null clears it); left alone, the stored one stays.
            const startPatch = editStartHere !== (config.startHerePageId ?? '') ? { startHerePageId: editStartHere || null } : {};
            await onSaveConfig(homeConfigOf(config, { featuredPageIds: editFeaturedIds, ...startPatch }));
            // The home's Start here and Featured are the home read's: read it again so they show what was saved.
            retryHome();
        } finally {
            setIsSaving(false);
        }
    }, [config, editFeaturedIds, editStartHere, onSaveConfig, retryHome]);
    const handleRemoveFeatured = useCallback((id: string) => setEditFeaturedIds((prev) => prev.filter((fid) => fid !== id)), []);
    const handleAddFeatured = useCallback(() => {
        if (editFeaturedIds.length >= MAX_FEATURED_PAGES) return;
        if (addPageId && !editFeaturedIds.includes(addPageId)) {
            setEditFeaturedIds((prev) => [...prev, addPageId]);
            setAddPageId('');
        }
    }, [addPageId, editFeaturedIds]);

    // The welcome words ride the home read (`wiki_home`, signed there); the featured list and Start here pick from the tree.
    const welcome = blockOf(home.status, home.data, 'welcome');
    if (isEditing && editWelcome === null && welcome.kind === 'ok') setEditWelcome({ doc: welcome.data });
    // Main could not check this reader's featured and Start here pages (both keys left out), so neither is drawn as
    // none or offered for a save; the stored list would be saved over.
    const configUnchecked = config.pagesUnchecked === true;
    const pagesUnknown = pagesStatus !== 'ready' || configUnchecked;
    const pagesState = pagesStatus === 'loading' ? 'loading' : 'unavailable';
    const retryEditPages = () => {
        if (pagesStatus !== 'ready') onRetryPages?.();
        if (configUnchecked) onRetryConfig?.();
    };

    // EDIT MODE. Nothing is drawn as empty that could not be read: a failed read says so with Try again, and what it would
    // have filled is not offered for a save.
    if (isEditing) {
        return (
            // The editor at the home's own reading width, its heading under the module bar's h1 (one h1 a page).
            <PageBody width="read" gutter={false} className="space-y-6" data-wiki-home-editor="">
                <div className="flex items-center justify-between border-b border-line-2 pb-4">
                    <div className="flex items-center gap-3">
                        <button onClick={handleCancel} className={`rounded-md px-1 text-mute transition-colors hover:text-ink ${FOCUS}`} aria-label="Back">
                            <i className="fa-solid fa-arrow-left" />
                        </button>
                        <h2 className="m-0 flex items-center gap-3 text-[20px] font-semibold text-ink">
                            <i className="fa-solid fa-house-chimney text-[16px] text-accent" aria-hidden="true" />
                            Edit the home page
                        </h2>
                    </div>
                </div>

                <div className="space-y-3">
                    <EditHead icon="fa-message">Welcome</EditHead>
                    {editWelcome !== null ? (
                        <WikiEditor
                            uploadFeature="wiki"
                            profile="wiki"
                            content={editWelcome.doc || EMPTY_CONTENT}
                            editable={true}
                            onSave={handleSaveWelcome}
                            onCancel={handleCancel}
                        />
                    ) : (
                        <div data-wiki-home-edit-welcome={welcome.kind}>
                            <NotReady state={welcome.kind === 'unavailable' ? 'unavailable' : 'loading'} words="Couldn't read the welcome words." retry={retryHome} />
                        </div>
                    )}
                </div>

                <div className="space-y-3 border-t border-line-2 pt-4" data-wiki-home-start-here="">
                    <EditHead icon="fa-route">Start here</EditHead>
                    {pagesUnknown ? (
                        <NotReady state={pagesState} words="Couldn't read the pages." retry={retryEditPages} />
                    ) : onboardingPages.length > 0 || editStartHere ? (
                        <>
                            <Select
                                value={editStartHere}
                                {...marked(onboardingPages.some((p) => p.id === editStartHere && isClassifiedPage(p)))}
                                onChange={(e) => setEditStartHere(e.target.value)}
                                aria-label="The Start here page"
                            >
                                <option value="">No Start here page</option>
                                {editStartHere && !onboardingPages.some((p) => p.id === editStartHere) && (
                                    <option value={editStartHere}>The page set now</option>
                                )}
                                {onboardingPages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                            </Select>
                            <p className="m-0 text-xs text-mute">An onboarding page. New members also see it on their home for their first 14 days.</p>
                        </>
                    ) : (
                        <p className="m-0 text-xs text-mute">Write a page on the onboarding template to set one.</p>
                    )}
                </div>

                <div className="space-y-3 border-t border-line-2 pt-4">
                    <EditHead icon="fa-star">Featured</EditHead>

                    {pagesUnknown ? (
                        <div data-wiki-home-edit-featured={configUnchecked ? 'unchecked' : pagesStatus}>
                            <NotReady state={pagesState} words="Couldn't read the pages." retry={retryEditPages} />
                        </div>
                    ) : editFeaturedPages.length > 0 ? (
                        <div className="space-y-2">
                            {editFeaturedPages.map(page => (
                                <div key={page.id} className="flex items-center justify-between rounded-lg border border-line bg-panel px-4 py-2.5">
                                    <span className="text-[13px] font-medium text-ink" {...marked(isClassifiedPage(page))}>{page.title}</span>
                                    <button
                                        onClick={() => handleRemoveFeatured(page.id)}
                                        className="text-xs text-dim transition-colors hover:text-risk"
                                        title="Remove from featured"
                                        aria-label={`Remove ${page.title} from featured`}
                                    >
                                        <i className="fa-solid fa-xmark" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <p className="m-0 text-xs text-mute">No featured articles selected.</p>
                    )}

                    {!pagesUnknown && atFeaturedCap && (
                        <p className="m-0 text-xs text-warn">
                            <i className="fa-solid fa-circle-info mr-1.5" />
                            Maximum of {MAX_FEATURED_PAGES} featured articles reached. Remove one to add another.
                        </p>
                    )}

                    {!pagesUnknown && availableToFeature.length > 0 && !atFeaturedCap && (
                        <div className="flex items-center gap-2">
                            <Select
                                value={addPageId}
                                {...marked(availableToFeature.some((p) => p.id === addPageId && isClassifiedPage(p)))}
                                onChange={e => setAddPageId(e.target.value)}
                                aria-label="A page to feature"
                                className="flex-1"
                            >
                                <option value="">Choose a page to feature</option>
                                {availableToFeature.map(p => (
                                    <option key={p.id} value={p.id}>{p.title}</option>
                                ))}
                            </Select>
                            <ActionButton variant="ghost" size="sm" disabled={!addPageId} icon={<i className="fa-solid fa-plus" />} onClick={handleAddFeatured}>Add</ActionButton>
                        </div>
                    )}

                    <div className="flex justify-end gap-3 pt-2">
                        <ActionButton variant="ghost" size="sm" onClick={handleCancel}>Cancel</ActionButton>
                        {!pagesUnknown && <ActionButton size="sm" loading={isSaving} icon={<i className="fa-solid fa-floppy-disk" />} onClick={handleSaveFeatured}>Save Start here and Featured</ActionButton>}
                    </div>
                </div>
            </PageBody>
        );
    }

    // VIEW MODE
    const data = home.data;
    const startHere = blockOf(home.status, data, 'startHere');
    const featured = blockOf(home.status, data, 'featured');
    const used = blockOf(home.status, data, 'used');
    const needs = blockOf(home.status, data, 'needs');
    const writers = blockOf(home.status, data, 'writers');
    const welcomeDoc = welcome.kind === 'ok' ? welcome.data : null;
    const hasWelcome = !!welcomeDoc && (typeof welcomeDoc !== 'object' || Object.keys(welcomeDoc).length > 0);
    const startPage = startHere.kind === 'ok' ? startHere.data : null;

    const needsRows = needs.kind === 'ok' ? needs.data.flagged.length + needs.data.wanted.length + needs.data.unchecked.length : 0;
    const needsMore = needs.kind === 'ok' && (needs.data.flaggedMore || needs.data.wantedMore || needs.data.uncheckedMore);
    const doorCount = counts.find((c) => c.template === door) ?? null;
    const doorPages = door ? visiblePages.filter((p) => (p.template ?? 'plain') === door).sort((a, b) => a.title.localeCompare(b.title)) : [];
    const anyTemplate = counts.some((c) => c.pages > 0);

    return (
        // The blocks sit side by side when the COLUMN is wide enough (a container query: the tree rail open on a tablet
        // narrows it as much as the viewport does); a browser without container queries stacks them, the safe arrangement.
        <PageBody width="read" gutter={false} className="@container flex flex-col gap-3.5" data-wiki-home="">
            {/* The welcome block: the org's own words, unchanged (1i). */}
            {/* Jump and Edit home are the module bar's, so the words take the block's whole width; Start
                   here, the org's own way in, follows them.  */}
            <div className="rounded-[11px] border border-accent-line bg-linear-120 from-accent-soft to-transparent to-58% bg-panel px-4 py-4" data-wiki-home-welcome="">
                <div className="flex min-w-0 flex-col gap-2">
                    <p className="m-0 font-mono text-[9px] font-medium uppercase tracking-[0.16em] text-accent">Welcome</p>
                    {welcome.kind !== 'ok' ? (
                        <div className="-mx-3.5 -my-3" data-wiki-home-welcome-state={welcome.kind}>
                            <NotReady state={welcome.kind} words="Couldn't read the welcome words." retry={retryHome} />
                        </div>
                    ) : hasWelcome ? (
                        <div className="wk-welcome max-w-none text-ink-2">
                            <WikiEditor content={welcomeDoc} editable={false} />
                        </div>
                    ) : (
                        <p className="m-0 text-[13px] text-ink-2">{canEdit ? 'No welcome words yet. Edit home to write them.' : 'Welcome to the wiki.'}</p>
                    )}
                    {startPage && (
                        <div className="pt-1">
                            <ActionButton variant="primary" size="md" className="max-md:min-h-11" icon={<i className="fa-solid fa-route" aria-hidden="true" />} onClick={() => onOpenPage(startPage.id)}>
                                Start here
                            </ActionButton>
                        </div>
                    )}
                </div>
            </div>

            <div className="grid gap-3.5 @2xl:grid-cols-2">
                <Card label="What people use">
                    <HomeCardHead icon="fa-thumbs-up" label="What people use" />
                    {used.kind !== 'ok' ? (
                        <NotReady state={used.kind} words="What people use is unavailable." retry={home.retry} />
                    ) : used.data.length === 0 ? (
                        <Line>Empty until readers tap This helped on the pages they use.</Line>
                    ) : (
                        <ol className="m-0 list-none p-0" data-wiki-home-used="">
                            {used.data.map((p) => (
                                <li key={p.id}>
                                    <button type="button" className={ROW} onClick={() => onOpenPage(p.id)}>
                                        <span className="w-7 flex-none text-[12px] font-bold text-accent">{p.helpedCount}<span className="sr-only"> helped</span></span>
                                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2" {...marked(p.classified)}>{p.title}</span>
                                        <span className="flex-none font-mono text-[9px] uppercase tracking-[0.08em] text-dim">{WIKI_TEMPLATE_WORDS[p.template]}</span>
                                    </button>
                                </li>
                            ))}
                        </ol>
                    )}
                </Card>

                <Card label="Needs a person" tone="warn">
                    <HomeCardHead
                        icon="fa-triangle-exclamation"
                        label="Needs a person"
                        tone="warn"
                        aside={needs.kind === 'ok' && needsRows > 0 ? <span className="font-mono text-[9.5px] font-bold text-warn">{needsMore ? `${needsRows}+` : needsRows}</span> : undefined}
                    />
                    {needs.kind !== 'ok' ? (
                        <NotReady state={needs.kind} words="Needs a person is unavailable." retry={home.retry} />
                    ) : needsRows === 0 ? (
                        <Line>Nothing needs a person right now.</Line>
                    ) : (
                        <ul className="m-0 list-none p-0" data-wiki-home-needs="">
                            {needs.data.flagged.map((p) => (
                                <li key={`f:${p.id}`}>
                                    <button type="button" className={`${ROW} bg-warn/5`} onClick={() => onOpenPage(p.id)}>
                                        <i className="fa-solid fa-clock-rotate-left w-3.5 flex-none text-[10px] text-warn" aria-hidden="true" />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[12.5px] text-ink-2" {...marked(p.classified)}>{p.title}</span>
                                            <span className="mt-0.5 block text-[10.5px] text-mute">{peopleWords(p.staleCount)} flagged it out of date</span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                            {needs.data.wanted.map((w) => (
                                <li key={`w:${w.label}`}>
                                    <button type="button" className={ROW} onClick={onOpenWanted}>
                                        <i className="fa-solid fa-link-slash w-3.5 flex-none text-[10px] text-risk" aria-hidden="true" />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[12.5px] text-ink-2">{w.label}</span>
                                            <span className="mt-0.5 block text-[10.5px] text-mute">{w.pageCount === 1 ? '1 page links to it' : `${w.pageCount} pages link to it`} · not written yet</span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                            {needs.data.unchecked.map((p) => (
                                <li key={`u:${p.id}`}>
                                    <button type="button" className={ROW} onClick={() => onOpenPage(p.id)}>
                                        <i className="fa-solid fa-calendar-xmark w-3.5 flex-none text-[10px] text-mute" aria-hidden="true" />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[12.5px] text-ink-2" {...marked(p.classified)}>{p.title}</span>
                                            <span className="mt-0.5 block text-[10.5px] text-mute">{p.checkedAt ? `Last checked ${fmt.date(p.checkedAt)}` : 'Never checked'}</span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {needs.kind === 'ok' && needsMore && (
                        <div className="flex flex-wrap items-center gap-3 border-t border-line-2 px-3.5 py-2.5 text-[11.5px] text-mute">
                            <span>More pages than these need a person.</span>
                            {needs.data.wantedMore && <ActionButton variant="ghost" size="sm" onClick={onOpenWanted}>All of Wanted</ActionButton>}
                        </div>
                    )}
                </Card>
            </div>

            <div className="grid gap-3.5 @2xl:grid-cols-[1.3fr_1fr]">
                <Card label="By what you came for">
                    <HomeCardHead icon="fa-compass" label="By what you came for" />
                    {pagesStatus !== 'ready' ? (
                        <NotReady state={pagesStatus} words="By what you came for is unavailable." retry={onRetryPages} />
                    ) : !anyTemplate ? (
                        <Line>No page has a template yet.</Line>
                    ) : (
                        <div className="@container flex flex-col gap-2.5 p-3.5">
                            <div className="grid grid-cols-1 gap-2.5 @sm:grid-cols-2" data-wiki-home-doors="">
                                {counts.map((c) => {
                                    const words = `${c.pages}${pagesCut ? '+' : ''} ${c.pages === 1 && !pagesCut ? 'page' : 'pages'}${c.flagged > 0 ? ` · ${c.flagged} flagged` : ''}`;
                                    const inner = (
                                        <>
                                            <i className={`fa-solid ${WIKI_TEMPLATE_ICONS[c.template]} text-[13px] text-accent`} aria-hidden="true" />
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-[12.5px] font-semibold text-ink">{WIKI_TEMPLATE_WORDS[c.template]}</span>
                                                <span className="mt-0.5 block text-[10.5px] text-mute">{c.pages === 0 ? 'No pages yet' : words}</span>
                                            </span>
                                        </>
                                    );
                                    const box = 'flex items-center gap-2.5 rounded-[9px] border bg-panel-2 px-3 py-3 text-left';
                                    // A template with no pages opens nothing, so it is not a control.
                                    return c.pages === 0 ? (
                                        <div key={c.template} className={`${box} border-line`}>{inner}</div>
                                    ) : (
                                        <button
                                            key={c.template}
                                            type="button"
                                            aria-pressed={door === c.template}
                                            onClick={() => setDoor((d) => (d === c.template ? null : c.template))}
                                            className={`${box} ${door === c.template ? 'border-accent-line' : 'border-line hover:border-line-strong'} ${FOCUS}`}
                                        >
                                            {inner}
                                        </button>
                                    );
                                })}
                            </div>
                            {door && doorCount && (
                                <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label={`${WIKI_TEMPLATE_WORDS[door]} pages`} data-wiki-home-door-list="">
                                    {doorPages.slice(0, DOOR_LIST).map((p) => (
                                        <li key={p.id}>
                                            <button type="button" className={`text-[12.5px] text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink ${FOCUS}`} onClick={() => onOpenPage(p.id)} {...marked(isClassifiedPage(p))}>{p.title}</button>
                                        </li>
                                    ))}
                                    {doorPages.length > DOOR_LIST && (
                                        <li className="text-[11.5px] text-mute">and {doorPages.length - DOOR_LIST}{pagesCut ? '+' : ''} more in the tree</li>
                                    )}
                                </ul>
                            )}
                            {pagesCut && <p className="m-0 text-[11px] text-mute">Counted from the pages the list holds; the wiki has more.</p>}
                        </div>
                    )}
                </Card>

                <Card label="The people who wrote it">
                    <HomeCardHead icon="fa-pen-nib" label="The people who wrote it" />
                    {writers.kind !== 'ok' ? (
                        <NotReady state={writers.kind} words="The writers are unavailable." retry={home.retry} />
                    ) : writers.data.writers.length === 0 ? (
                        <Line>Writers appear here from their first save after 16.0.</Line>
                    ) : (
                        <ul className="m-0 flex list-none flex-col gap-2.5 p-3.5" data-wiki-home-writers="">
                            {writers.data.writers.map((w) => (
                                <li key={w.userId} className="flex items-center gap-2 text-[12px] text-ink-2">
                                    <MemberChip userId={w.userId} density="inline" />
                                    <span className="text-mute">· {w.pageCount === 1 ? '1 page' : `${w.pageCount} pages`}</span>
                                </li>
                            ))}
                            {writers.data.more && <li className="text-[11.5px] text-mute">and others</li>}
                        </ul>
                    )}
                </Card>
            </div>

            {featured.kind === 'ok' && featured.data.length > 0 && (
                <Card label="Featured">
                    <HomeCardHead icon="fa-star" label="Featured" />
                    <div className="grid grid-cols-1 gap-2.5 p-3.5 @xl:grid-cols-2 @4xl:grid-cols-3" data-wiki-home-featured="">
                        {featured.data.map((p) => (
                            <button key={p.id} type="button" onClick={() => onOpenPage(p.id)} className={`flex flex-col gap-1.5 rounded-[9px] border border-line bg-panel-2 px-3 py-3 text-left hover:border-line-strong ${FOCUS}`}>
                                <span className="truncate text-[12.5px] font-semibold text-ink" {...marked(p.classified)}>{p.title}</span>
                                {p.blurb && <span className="line-clamp-3 text-[11.5px] leading-relaxed text-mute" {...marked(p.classified)}>{p.blurb}</span>}
                            </button>
                        ))}
                    </div>
                </Card>
            )}
            {featured.kind === 'unavailable' && (config.featuredPageIds?.length ?? 0) > 0 && (
                <Card label="Featured">
                    <HomeCardHead icon="fa-star" label="Featured" />
                    <NotReady state="unavailable" words="Featured is unavailable." retry={home.retry} />
                </Card>
            )}
        </PageBody>
    );
};

export default WikiHomePage;
