import React, { useCallback, useRef, useState } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { formatAddress } from '../../../lib/addressable';
import type { WikiDraft, WikiPage, WikiPageDetail } from '../../../types';
import ActionButton from '../../shared/ui/surface/ActionButton';
import WikiEditor from './WikiEditor';
import WikiPageSettings from './WikiPageSettings';
import WikiConflictDialog, { type WikiConflict } from './editor/WikiConflictDialog';
import WikiDraftLine from './editor/WikiDraftLine';
import WikiPresenceRow from './editor/WikiPresenceRow';
import WikiUrlConversion from './editor/WikiUrlConversion';
import { isClassifiedPage } from './reader/wikiReaderModel';
import { convertUrlLinks, docPlainText, draftSaveBasis, settingsOfPage, settingsPatch, type WikiSaveBasis, type WikiSettingsValue } from './editor/wikiAuthoringModel';
import { WIKI_READ_COLUMN, WIKI_WIDE_CENTRE } from './wikiColumn';

/** What a save answers (lib/db/wiki.ts updateWikiPage): written, or a conflict (who, when; reclassified or not). */
export type WikiSaveAnswer = { id?: string; updatedAt?: string; conflict?: WikiConflict } | null | undefined;

/** The dispatcher's call (DataContext `rpcAction`): drafts and presence. */
export type WikiCall = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

/**
 * A page's editor. It opens on ONE read of the page (`opened`, the page's own `wiki_page`), and everything a save measures
 * comes from it: the version it started from, the classification its body was read at (`seenLevel`, `seenMarkerIds`) and
 * the settings as they stood (only what the writer changed is sent). A newer save answers the conflict dialog; the draft
 * line, the presence row and the conversion offer sit above the words. An OPENED draft's words were read at the draft's own
 * version and classification, so from then on the save names those (`draftSaveBasis`): a page saved after the draft answers
 * the conflict, a moved classification the reclassified one, and a draft whose classification this tab cannot vouch for is
 * never sent as an overwrite.
 */
export interface WikiPageEditorProps {
    page: WikiPage;
    opened: WikiPageDetail;
    allPages: WikiPage[];
    onSave: (id: string, data: Record<string, unknown>) => Promise<WikiSaveAnswer>;
    /** A save landed: the host reads the page again and closes the editor. */
    onSaved: () => void;
    onCancel: () => void;
    /** Drafts and presence; a host without the dispatcher draws neither. */
    call?: WikiCall;
}

export default function WikiPageEditor({ page, opened, allPages, onSave, onSaved, onCancel, call }: WikiPageEditorProps) {
    const fmt = useFormatDate();
    // The read the editor opened on: the stamp, the classification its body was read at, the settings as they stood.
    const [start] = useState(() => ({
        stamp: opened.updatedAt,
        seen: { level: opened.classificationLevel, markerIds: (opened.limitingMarkers ?? []).map((m) => m.id) },
        settings: settingsOfPage(opened, opened),
    }));
    // What the save names: the read's version and classification, or an opened draft's own.
    const [basis, setBasis] = useState<WikiSaveBasis>(() => ({ stamp: start.stamp, seen: start.seen, vouched: true }));
    const [title, setTitle] = useState(opened.title);
    const [settings, setSettings] = useState<WikiSettingsValue>(start.settings);
    const [showSettings, setShowSettings] = useState(false);
    // The body handed to the editor: the read's, or a draft's or a conversion's when the writer asks for one.
    const [base, setBase] = useState<unknown>(opened.content);
    // The words as they are now (the editor's own updates), for the conversion offer, a draft and Copy.
    const [doc, setDoc] = useState<unknown>(opened.content);
    const latestRef = useRef<unknown>(opened.content);
    const [draftOpened, setDraftOpened] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [conflict, setConflict] = useState<WikiConflict | null>(null);
    const [busy, setBusy] = useState<'draft' | 'overwrite' | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';

    const onChange = useCallback((json: unknown) => {
        latestRef.current = json;
        setDoc(json);
    }, []);

    const dataFor = (content: unknown, overwrite: boolean): Record<string, unknown> => ({
        title: title.trim() || opened.title,
        content,
        ...settingsPatch(start.settings, settings),
        seenLevel: basis.seen.level,
        seenMarkerIds: basis.seen.markerIds,
        expectedUpdatedAt: basis.stamp,
        ...(overwrite && basis.vouched ? { overwrite: true } : {}),
    });

    const landed = async () => {
        // A draft the writer opened and then saved is done with; one they never opened stays theirs.
        if (draftOpened && call) await call('wiki:discard_draft', { pageId: page.id }).catch(() => undefined);
        onSaved();
    };

    const save = async (content: unknown, overwrite: boolean): Promise<void> => {
        latestRef.current = content;
        setSaveError(null);
        let answer: WikiSaveAnswer;
        try {
            answer = await onSave(page.id, dataFor(content, overwrite));
        } catch (e) {
            const words = `Couldn't save: ${e instanceof Error && e.message ? e.message : 'something went wrong'}`;
            if (overwrite) setNote(words);
            else setSaveError(words);
            return;
        }
        if (answer?.conflict) {
            setNote(null);
            setConflict(answer.conflict);
            return;
        }
        setConflict(null);
        await landed();
    };

    const overwriteAnyway = async () => {
        setBusy('overwrite');
        try {
            await save(latestRef.current, true);
        } finally {
            setBusy(null);
        }
    };

    const keepDraft = async () => {
        if (!call) return;
        setBusy('draft');
        try {
            // The draft names the version its words were read at and, while this editor can vouch for it, the classification.
            await call('wiki:save_draft', {
                pageId: page.id, title: title.trim() || opened.title, template: settings.template, content: latestRef.current, baseUpdatedAt: basis.stamp,
                ...(basis.vouched ? { seenLevel: basis.seen.level, seenMarkerIds: basis.seen.markerIds } : {}),
            });
            setNote('Kept as a draft. It is offered when you next open this page\'s editor.');
        } catch (e) {
            setNote(`Couldn't keep the draft: ${e instanceof Error && e.message ? e.message : 'something went wrong'}`);
        } finally {
            setBusy(null);
        }
    };

    const copyOut = async () => {
        try {
            await navigator.clipboard.writeText(`${title.trim()}\n\n${docPlainText(latestRef.current)}`);
            setNote('Copied your version.');
        } catch {
            setNote("Couldn't copy. Select the words in the editor and copy them.");
        }
    };

    const openDraft = (draft: WikiDraft) => {
        setBase(draft.content);
        latestRef.current = draft.content;
        setDoc(draft.content);
        if (draft.title) setTitle(draft.title);
        setSettings((s) => ({ ...s, template: draft.template }));
        setBasis(draftSaveBasis(draft, { stamp: start.stamp, seen: start.seen }));
        setDraftOpened(true);
    };

    const convert = () => {
        const next = convertUrlLinks(latestRef.current, origin);
        setBase(next);
        latestRef.current = next;
        setDoc(next);
    };

    return (
        <div
            className="px-4 py-4 md:px-8 md:py-6 lg:py-8"
            data-wiki-page-editor=""
            data-capture-view={isClassifiedPage(opened) || settings.classificationLevel > 0 || settings.markerIds.length > 0 ? 'classified' : undefined}
        >
            <div className={`flex ${WIKI_READ_COLUMN} flex-col gap-4 ${WIKI_WIDE_CENTRE}`} data-wiki-column="">
                <div className="flex items-start justify-between gap-3 border-b border-line-2 pb-4">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label="Back to the page" icon={<i className="fa-solid fa-arrow-left" aria-hidden="true" />} onClick={onCancel} />
                        <div className="min-w-0 flex-1">
                            <p className="m-0 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent">Editing</p>
                            <input
                                data-display-control=""
                                type="text"
                                aria-label="Page title"
                                value={title}
                                maxLength={200}
                                onChange={(e) => setTitle(e.target.value)}
                                placeholder="Page title"
                                className="mt-1 w-full border-b border-transparent bg-transparent pb-0.5 text-[20px] font-bold text-ink outline-hidden placeholder:text-mute focus:border-accent-line md:text-[24px]"
                            />
                            <p className="m-0 mt-1 text-[11.5px] text-dim">The title, the words and the settings save together.</p>
                        </div>
                    </div>
                    <ActionButton
                        variant="ghost"
                        size="sm"
                        className="shrink-0 max-md:min-h-11"
                        aria-expanded={showSettings}
                        icon={<i className="fa-solid fa-gear" aria-hidden="true" />}
                        onClick={() => setShowSettings((s) => !s)}
                    >
                        {showSettings ? 'Hide settings' : 'Settings'}
                    </ActionButton>
                </div>

                {call && <WikiPresenceRow pageId={page.id} call={call} />}
                {call && (
                    <WikiDraftLine
                        pageId={page.id}
                        pageUpdatedAt={start.stamp}
                        date={(iso) => fmt.date(iso)}
                        onOpen={openDraft}
                        onDiscard={async () => { await call('wiki:discard_draft', { pageId: page.id }); }}
                    />
                )}

                {showSettings && (
                    <WikiPageSettings value={settings} onChange={(patch) => setSettings((s) => ({ ...s, ...patch }))} page={page} allPages={allPages} />
                )}

                <WikiUrlConversion doc={doc} origin={origin} onConvert={convert} />

                {saveError && <p role="alert" className="m-0 text-[13px] text-risk">{saveError}</p>}

                <WikiEditor
                    uploadFeature="wiki"
                    profile="wikiPage"
                    linkPages={allPages}
                    content={base}
                    editable
                    onChange={onChange}
                    onSave={(json) => save(json, false)}
                    onCancel={onCancel}
                />
            </div>
            <WikiConflictDialog
                conflict={conflict}
                pageHref={formatAddress('/', { view: 'wiki', entity: { kind: 'page', id: page.id } })}
                when={(iso) => fmt(iso)}
                onClose={() => { setConflict(null); setNote(null); }}
                onKeepDraft={call ? () => { void keepDraft(); } : undefined}
                onCopy={() => { void copyOut(); }}
                onOverwrite={basis.vouched ? () => { void overwriteAnyway(); } : undefined}
                busy={busy}
                note={note}
            />
        </div>
    );
}
