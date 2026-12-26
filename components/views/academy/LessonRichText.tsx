import React, { useCallback, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import parse from 'html-react-parser';
import WikiEditor from '../wiki/WikiEditor';
import { WikiReaderLinkExtension, WikiReaderReadingExtension } from '../wiki/reader/wikiReaderNodes';
import { WikiReaderEnvContext, type WikiReaderEnv } from '../wiki/reader/wikiReaderEnv';
import { useData } from '../../../contexts/DataContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { moduleOn } from '../../../lib/modules';
import apiService from '../../../services/apiService';
import { useWikiLinkTree } from '../wiki/editor/useWikiLinkTree';
import { tryParseTiptapJson, isEmptyTiptapDoc, tiptapJsonToSafeHtmlForRead } from '../../../lib/tiptapValidate';
import { cardPageIds, holdsLinkNode, landReadingCheck, readingCheckWords, type ReadingCheckState } from './lessonReadingModel';

// Lesson content is stored as a Tiptap-JSON string, validated server-side by sanitizeTiptapJson in the `lesson` profile
// (the blurb's nodes, the Wiki's inline link and the reading card). These wrappers bridge the stored string and the one
// editor's object API so instructors get a proper editor and never touch raw HTML.

const LEVELS: ReadonlyArray<2 | 3> = [2, 3];

/** One line under the editor for each page made required reading here (1q): the warning, never a block. */
function ReadingCheckLine({ title, state, onRetry }: { title: string; state: ReadingCheckState; onRetry: () => void }) {
    const said = readingCheckWords(state);
    if (!said) return null;
    const icon = said.tone === 'warn' ? 'fa-triangle-exclamation text-warn' : said.tone === 'unavailable' ? 'fa-circle-question text-dim' : 'fa-circle-info text-dim';
    return (
        <p role="status" data-reading-check={state.kind === 'ok' ? said.tone : state.kind} className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-mute">
            <i className={`fa-solid ${icon} text-[11px]`} aria-hidden="true" />
            <span className="font-semibold text-ink-2">{title}</span>
            <span aria-hidden="true">·</span>
            <span className={said.tone === 'warn' ? 'text-warn' : undefined}>{said.words}</span>
            {state.kind === 'unavailable' && (
                <button type="button" className="font-semibold text-accent hover:text-accent-hover" onClick={onRetry}>Try again</button>
            )}
        </p>
    );
}

type Checks = Record<string, { title: string; seq: number; state: ReadingCheckState }>;

/**
 * Editable lesson content. `value` is the stored JSON string; `onChange` receives the serialized JSON string to persist.
 * Inside a course's Build (`courseId`), an author who may read the Wiki, with the Wiki on, gets its link doors: `[[` and
 * Link to (pages from their own tree, every other kind from its own rule) and Add required reading (pages alone), which
 * puts a reading card at the top of the body and asks how many enrolled students cannot read that page.
 */
export const LessonContentEditor: React.FC<{ value: string; onChange: (next: string) => void; courseId?: string }> = ({ value, onChange, courseId }) => {
    const initialContent = useMemo(
        () => tryParseTiptapJson(value) ?? undefined,
        // eslint-disable-next-line react-hooks/exhaustive-deps -- seed once; re-seeding on each keystroke would reset the caret mid-edit.
        [],
    );
    const { orgMeta } = useData();
    const { hasPermission } = useAuth();
    // Fixed when the editor opens, as the editor's own doors are.
    const [links] = useState(() => !!courseId && moduleOn(orgMeta?.features, 'wiki') && hasPermission('wiki:view'));
    const tree = useWikiLinkTree(links);
    const [present, setPresent] = useState<Set<string>>(() => cardPageIds(initialContent));
    const [checks, setChecks] = useState<Checks>({});
    const seqRef = useRef(0);

    const check = useCallback((page: { id: string; title: string }) => {
        if (!courseId) return;
        seqRef.current += 1;
        const mine = seqRef.current;
        const land = (state: ReadingCheckState) => setChecks((c) => (c[page.id]?.seq === mine ? { ...c, [page.id]: { ...c[page.id], state } } : c));
        setChecks((c) => ({ ...c, [page.id]: { title: page.title, seq: mine, state: { kind: 'loading' } } }));
        setPresent((p) => new Set(p).add(page.id));
        apiService.getWikiReadingCheck(courseId, page.id)
            .then((body) => land(body === null ? { kind: 'gone' } : { kind: 'ok', check: landReadingCheck(body) }))
            .catch(() => land({ kind: 'unavailable' }));
    }, [courseId]);

    const lines = Object.entries(checks).filter(([id]) => present.has(id));
    return (
        <div className="flex flex-col gap-2">
            <div className="minimal-rich-editor">
                <WikiEditor
                    profile="lesson"
                    content={initialContent}
                    editable
                    placeholder={links ? 'Write the lesson, or type [[ to link a wiki page' : 'Write the lesson content (headings, lists, bold, and links are supported)'}
                    headingLevels={LEVELS}
                    linkPages={links ? tree.pages : undefined}
                    linkPagesStatus={tree.status}
                    onRetryLinkPages={tree.retry}
                    onReadingAdded={links ? check : undefined}
                    onChange={(json) => {
                        setPresent(cardPageIds(json));
                        onChange(JSON.stringify(json));
                    }}
                />
            </div>
            {lines.length > 0 && (
                <div className="flex flex-col gap-1" data-testid="lesson-reading-checks">
                    {lines.map(([id, c]) => <ReadingCheckLine key={id} title={c.title} state={c.state} onRetry={() => check({ id, title: c.title })} />)}
                </div>
            )}
        </div>
    );
};

const READER_NODES = { link: WikiReaderLinkExtension, reading: WikiReaderReadingExtension };

/**
 * The player's lesson body: the body as the server projected it for this reader, through the one editor read-only with
 * the reader's two link drawings: a page link in the accent, other kinds as chips, a target the reader may not read the
 * uniform "not available to you"; a reading card as the Required reading card, its page read live. Nothing is drawn for
 * an empty body.
 */
export const LessonBodyReader: React.FC<{ value: string | null | undefined }> = ({ value }) => {
    const doc = useMemo(() => {
        const d = value ? tryParseTiptapJson(value) : null;
        return d && (!isEmptyTiptapDoc(d) || holdsLinkNode(d)) ? d : null;
    }, [value]);
    const { openWiki } = useNavActions();
    const env = useMemo<WikiReaderEnv>(() => ({
        pageHref: (id) => `?view=wiki&page=${encodeURIComponent(id)}`,
        ...(openWiki ? { openPage: (id: string) => openWiki('home', { page: id }) } : {}),
    }), [openWiki]);
    if (!doc) return null;
    return (
        <WikiReaderEnvContext value={env}>
            <div className="lesson-body" data-testid="lesson-body">
                <WikiEditor profile="lesson" content={doc} editable={false} headingLevels={LEVELS} readerNodes={READER_NODES} />
            </div>
        </WikiReaderEnvContext>
    );
};

/** Read-only render of stored lesson content (v15's screens). Returns null for empty/missing
 *  content. The JSON is converted to safe HTML by the shared validator and
 *  re-sanitised with DOMPurify before rendering (defense in depth). */
export const LessonContentView: React.FC<{ value: string | null | undefined; className?: string }> = ({ value, className }) => {
    const html = useMemo(() => {
        const doc = value ? tryParseTiptapJson(value) : null;
        if (!doc || isEmptyTiptapDoc(doc)) return '';
        // ForRead, not the throwing variant. They are read paths by the same
        // definition, and they throw on exactly the documents the server wrapper now
        // tolerates; ones stored before the walk budget existed. Here the throw is
        // inside a useMemo during render, so one oversize legacy lesson takes down
        // the whole view rather than costing the reader that one piece of content.
        return tiptapJsonToSafeHtmlForRead(doc, 'minimal');
    }, [value]);
    if (!html) return null;
    return <div className={`wiki-editor-content text-sm leading-[1.75] ${className ?? 'text-ink-2'}`}>{parse(DOMPurify.sanitize(html))}</div>;
};
