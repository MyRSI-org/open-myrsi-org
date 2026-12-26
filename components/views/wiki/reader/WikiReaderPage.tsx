import React, { use, useEffect, useMemo, useRef, useState } from 'react';
import type { WikiBacklinksView, WikiMarksView, WikiPage, WikiPathView, WikiStaleReason } from '../../../../types';
import type { WikiMarkKind } from '../../../../lib/wiki/vocab';
import type { WikiPageDetailState } from '../../../../hooks/useWikiPageDetail';
import { useMembers } from '../../../../contexts/MembersContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNow } from '../../../../hooks/useNow';
import PageBar, { type PageCrumb } from '../../../shared/ui/surface/PageBar';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import WikiEditor from '../WikiEditor';
import { PlainFrame, TemplateFrame } from './wikiFrames';
import WikiPathPanel from './WikiPathPanel';
import { Attribution, EditorReasons, LinkedFrom, WikiTaps } from './WikiFoot';
import { WikiReaderEnvContext } from './wikiReaderEnv';
import { WikiReaderLinkExtension, WikiReaderTableExtension } from './wikiReaderNodes';
import { WikiReaderHeadingIds, useScrollToHeading, withHeadingIds } from './wikiHeadings';
import { classificationWords, clearanceName, isClassifiedPage, isLongBody, pageTrail } from './wikiReaderModel';
import { holdDrawnRelation, liveTargetsOf } from '../../../../lib/support/drawnRelation';
import { WIKI_DRAWN_TIE } from '../../../../lib/support/screenReach';
import { WIKI_READ_COLUMN, WIKI_WIDE_CENTRE } from '../wikiColumn';

/**
 * A Wiki page as its reader reads it. The kit PageBar's crumbs over the reader's own tree (the page's title is the
 * frame's h1, so the bar draws it as plain text), the reading-progress line under it, the template's frame above the
 * one body, then the foot: what editors are told, Linked from, the attribution, and the two taps fixed to the bottom.
 * The body is the page's own read (`wiki_page`, projected for this reader on the server); every state of that read
 * says what it is in words.
 */

export interface WikiReaderHandlers {
    mark: (pageId: string, kind: WikiMarkKind, extra?: { reason?: WikiStaleReason; note?: string }) => Promise<WikiMarksView>;
    unmark: (pageId: string, kind: WikiMarkKind) => Promise<WikiMarksView>;
    /** Only for wiki:edit_page (the server's gate is the same): Mark as checked. */
    markChecked?: (pageId: string) => Promise<unknown>;
    /** Linked from's later pages (`wiki_backlinks`): null is the one 404. */
    loadBacklinks?: (pageId: string, after: string) => Promise<WikiBacklinksView | null>;
    /** The member's own tick on an onboarding path's step, or on the path itself (`wiki:set_path_step`). */
    setPathStep?: (pathPageId: string, stepPageId: string, done: boolean) => Promise<WikiPathView>;
    openHome?: () => void;
    /** The view's own acts on the bar (the tree's sheet on a phone). */
    barExtra?: React.ReactNode;
}

export interface WikiReaderPageProps {
    /** The tree's row: the page as the reader's tree holds it. */
    page: WikiPage;
    allPages: WikiPage[];
    detail: WikiPageDetailState;
    canEdit: boolean;
    canDelete: boolean;
    onEdit: () => void;
    onDelete: () => void;
    isDeleting: boolean;
    deleteError: string | null;
    handlers?: WikiReaderHandlers;
    /** The heading the address names (`&section=<heading id>`): scrolled into view once the body is drawn. */
    section?: string | null;
}

interface MarksHeld { base: unknown; v: WikiMarksView }

export default function WikiReaderPage({ page, allPages, detail, canEdit, canDelete, onEdit, onDelete, isDeleting, deleteError, handlers, section = null }: WikiReaderPageProps) {
    const { securityClearances } = useMembers();
    const fmt = useFormatDate();
    const env = use(WikiReaderEnvContext);
    const now = useNow(60_000).getTime();
    const d = detail.status === 'ready' ? detail.page : null;
    // The targets this page drew live (its body's links, Linked from's Operations), held while it is on screen for a
    // picture's filing; the server only adds them to its own read, so they can make triage stricter, never wider.
    const drawnReads = useMemo(() => (d ? liveTargetsOf(d.content, d.linkedFromOperations?.state === 'ok'
        ? d.linkedFromOperations.items.map((o) => ({ kind: 'operation', id: o.operationId })) : []).join(' ') : null), [d]);
    const drawnId = d?.id ?? null;
    useEffect(() => (drawnId !== null && drawnReads !== null
        ? holdDrawnRelation('wiki', drawnId, { tie: WIKI_DRAWN_TIE, reads: drawnReads === '' ? [] : drawnReads.split(' ') })
        : undefined), [drawnId, drawnReads]);
    const template = page.template ?? 'plain';
    const classified = isClassifiedPage(page);
    // Each top-level heading drawn with the id the server's sections name it by; `&section=` scrolls to it.
    const content = useMemo(() => (d ? withHeadingIds(d.content) : null), [d]);
    const bodyRef = useRef<HTMLDivElement>(null);
    useScrollToHeading(bodyRef, !!d, section);

    // A tap's answer is the server's counts; it stands until the page is read again.
    const [held, setHeld] = useState<MarksHeld | null>(null);
    const marks: WikiMarksView | null = held && held.base === d ? held.v
        : d ? { helpedCount: d.helpedCount, staleCount: d.staleCount, myMarks: d.myMarks } : null;
    const [checking, setChecking] = useState(false);
    const [checkError, setCheckError] = useState<string | null>(null);

    const crumbs = useMemo<PageCrumb[]>(() => {
        const trail = pageTrail(page, allPages);
        const goPage = env.openPage;
        const out: PageCrumb[] = [{ label: 'Wiki', ...(handlers?.openHome ? { onClick: handlers.openHome } : {}) }];
        trail.forEach((t, i) => {
            const last = i === trail.length - 1;
            out.push({
                label: t.title,
                ...(t.classified ? { classified: true } : {}),
                ...(!last && goPage ? { onClick: () => goPage(t.id) } : {}),
                // A long trail keeps its last two crumbs on a phone.
                ...(!last && i < trail.length - 2 ? { hideNarrow: true } : {}),
            });
        });
        return out;
    }, [page, allPages, handlers, env.openPage]);

    const checkPage = canEdit ? handlers?.markChecked : undefined;
    const markChecked = checkPage ? async () => {
        setChecking(true);
        setCheckError(null);
        try {
            await checkPage(page.id);
            detail.reload();
        } catch (e) {
            setCheckError(`Couldn't mark it checked: ${e instanceof Error && e.message ? e.message : 'something went wrong'}`);
        } finally {
            setChecking(false);
        }
    } : undefined;

    const editReady = canEdit && detail.status === 'ready';
    const plainActions = (editReady || canDelete) ? (
        <div className="flex items-center gap-2 shrink-0">
            {editReady && (
                <ActionButton size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-pen" aria-hidden="true" />} onClick={onEdit}>Edit</ActionButton>
            )}
            {canDelete && (
                <ActionButton variant="danger" size="sm" className="max-md:min-h-11" loading={isDeleting} icon={<i className="fa-solid fa-trash" aria-hidden="true" />} onClick={onDelete}>Delete</ActionButton>
            )}
        </div>
    ) : null;
    const pageActions = template !== 'plain' && (editReady || canDelete);
    const barActions = pageActions || handlers?.barExtra ? (
        <>
            {handlers?.barExtra}
            {pageActions && canDelete && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={isDeleting} icon={<i className="fa-solid fa-trash" aria-hidden="true" />} onClick={onDelete}>Delete</ActionButton>}
            {pageActions && editReady && <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-pen" aria-hidden="true" />} onClick={onEdit}>Edit</ActionButton>}
        </>
    ) : undefined;

    const markerCodes = page.limitingMarkers?.map((m) => m.code || m.name).join(' / ') || '';
    const body = d ? (
        <div
            ref={bodyRef}
            className="wk-body max-w-none"
            data-long={isLongBody(d.wordCount) ? '' : undefined}
            {...(classified ? { 'data-capture': 'classified' } : {})}
        >
            <WikiEditor
                key={template}
                content={content}
                editable={false}
                profile="wikiPage"
                readerNodes={{ link: WikiReaderLinkExtension, headingIds: WikiReaderHeadingIds, ...(template === 'reference' ? { table: WikiReaderTableExtension } : {}) }}
            />
        </div>
    ) : detail.status === 'loading' ? (
        <div className="space-y-3 animate-pulse" aria-busy="true">
            <div className="h-4 bg-panel-2 rounded-sm w-full" />
            <div className="h-4 bg-panel-2 rounded-sm w-5/6" />
            <div className="h-4 bg-panel-2 rounded-sm w-2/3" />
        </div>
    ) : detail.status === 'notFound' ? (
        <p className="text-[13px] text-mute">That page is not available.</p>
    ) : (
        <div className="flex items-center gap-3 text-[13px] text-mute">
            <span>{"Couldn't load this page."}</span>
            <ActionButton variant="link" size="sm" onClick={detail.reload}>Try again</ActionButton>
        </div>
    );

    // An onboarding page's path leads its column; the lit step's second line is its summary from the reader's own tree
    // (a page they may read), never anything the path's read did not send.
    const pathPanel = template === 'onboarding' && d?.path ? (
        <WikiPathPanel
            key={page.id}
            pathId={page.id}
            path={d.path}
            summaryOf={(id) => allPages.find((p) => p.id === id)?.summary ?? null}
            openPage={env.openPage}
            setStep={handlers?.setPathStep}
        />
    ) : null;

    const loadBacklinks = handlers?.loadBacklinks;
    const foot = d && (
        <div className="flex flex-col gap-5" data-wiki-foot="">
            {canEdit && template !== 'lore' && d.staleReasons && d.staleCount > 0 && (
                <EditorReasons
                    staleCount={marks?.staleCount ?? d.staleCount}
                    rows={d.staleReasons}
                    classified={classified}
                    onMarkChecked={template === 'reference' ? undefined : markChecked}
                    busy={checking}
                    error={checkError}
                />
            )}
            <LinkedFrom
                view={d.linkedFrom}
                pages={allPages}
                openPage={env.openPage}
                loadAfter={loadBacklinks ? (after) => loadBacklinks(page.id, after) : undefined}
                lessons={d.linkedFromLessons}
                openCourse={env.openCourse}
                operations={d.linkedFromOperations}
                openOperation={env.openOperation}
                staffNotes={d.linkedFromStaffNotes}
            />
            <Attribution
                template={template}
                startedById={d.startedById}
                lastEditorId={d.lastEditorId}
                updatedAt={d.updatedAt ?? page.updatedAt}
                contributorCount={d.contributorCount}
                date={fmt.date}
                now={now}
            />
        </div>
    );

    return (
        <div className="flex min-h-full flex-col" data-wiki-page={page.id} data-wiki-template={template} data-capture-view={classified ? 'classified' : undefined}>
            <div className="sticky top-0 z-20 bg-chrome/95 backdrop-blur-sm">
                <PageBar icon="fa-book-open" crumbs={crumbs} heading={false} actions={barActions} className="bg-transparent" pageGutter={template === 'plain'} />
                <div className="wk-progress" aria-hidden="true" data-wiki-progress="" />
            </div>
            <div className="flex-1">
                {template === 'plain' ? (
                    <div className="px-4 py-4 md:px-8 md:py-6 lg:py-8">
                        <div className={`${WIKI_READ_COLUMN} ${WIKI_WIDE_CENTRE}`} data-wiki-column="">
                            <PlainFrame
                                page={page}
                                lastEditorId={d?.lastEditorId ?? null}
                                date={fmt.date}
                                classificationName={clearanceName(page.classificationLevel, securityClearances)}
                                markerCodes={markerCodes}
                                actions={plainActions}
                                deleteError={deleteError}
                                body={body}
                            />
                            {foot && <div className="mt-8">{foot}</div>}
                        </div>
                    </div>
                ) : (
                    // A templated page's head spans the space beside the tree at every width; its words, the body and the
                    // foot keep to the 1120 column, which centres beside the tree on a very wide screen.
                    <div className="pb-6">
                        <TemplateFrame
                            template={template}
                            page={page}
                            detail={d}
                            stamp={classificationWords(page.classificationLevel, page.limitingMarkers, securityClearances)}
                            body={body}
                            lead={pathPanel}
                            deleteError={deleteError}
                            checked={template === 'reference' && d ? {
                                at: d.checkedAt ?? null, byId: d.checkedById ?? null, date: fmt.date,
                                onMarkChecked: markChecked, busy: checking, error: checkError,
                            } : undefined}
                            column={`max-w-[1120px] ${WIKI_WIDE_CENTRE}`}
                            foot={foot}
                        />
                    </div>
                )}
            </div>
            {d && marks && handlers && (
                <WikiTaps
                    key={page.id}
                    marks={marks}
                    onMarks={(v) => setHeld({ base: d, v })}
                    actions={{ mark: (k, extra) => handlers.mark(page.id, k, extra), unmark: (k) => handlers.unmark(page.id, k) }}
                    staleTap={template !== 'lore'}
                />
            )}
        </div>
    );
}
