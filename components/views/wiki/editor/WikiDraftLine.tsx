import React, { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import type { WikiDraft } from '../../../../types';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { useNow } from '../../../../hooks/useNow';
import { editedAgoWords } from '../reader/wikiReaderModel';
import { landPageDraft } from './wikiAuthoringModel';

/**
 * The draft line. Opening a page's editor reads the member's OWN draft of it (`wiki_drafts&page=`, which shows a member only their drafts of pages they may still read):
 * "You have a draft from 2 days ago: Open it, Discard". Open it puts the draft's words in the editor (the save then names the DRAFT's version and the classification its
 * words were read at, WikiPageEditor); Discard removes it. Nothing is drawn when there is none; a read that failed says so, never "no draft".
 */
export interface WikiDraftLineProps {
    pageId: string;
    /** The version the editor opened on: a draft kept from an older one says the page was saved since. */
    pageUpdatedAt: string;
    date: (iso: string) => string;
    onOpen: (draft: WikiDraft) => void;
    onDiscard: () => Promise<void>;
    read?: (pageId: string, signal: AbortSignal) => Promise<unknown>;
}

type Loaded = { key: string; state: { kind: 'draft'; draft: WikiDraft } | { kind: 'none' } | { kind: 'failed' } };

export default function WikiDraftLine({ pageId, pageUpdatedAt, date, onOpen, onDiscard, read }: WikiDraftLineProps) {
    const now = useNow(60_000).getTime();
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [nonce, setNonce] = useState(0);
    const [done, setDone] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const key = `${pageId}#${nonce}`;

    useEffect(() => {
        const ctrl = new AbortController();
        Promise.resolve().then(() => (read ?? ((id, s) => apiService.getWikiDrafts({ page: id }, s)))(pageId, ctrl.signal)).then(
            (body) => {
                if (ctrl.signal.aborted) return;
                const draft = landPageDraft(body, pageId);
                setLoaded({ key, state: draft ? { kind: 'draft', draft } : { kind: 'none' } });
            },
            () => { if (!ctrl.signal.aborted) setLoaded({ key, state: { kind: 'failed' } }); },
        );
        return () => ctrl.abort();
    }, [key, pageId, read]);

    const state = loaded && loaded.key === key ? loaded.state : null;
    if (done || !state || state.kind === 'none') return null;
    if (state.kind === 'failed') {
        return (
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-mute" data-wiki-draft-line="failed">
                <span>Couldn&apos;t check for a draft of yours.</span>
                <ActionButton variant="ghost" size="sm" onClick={() => setNonce((n) => n + 1)}>Try again</ActionButton>
            </div>
        );
    }
    const { draft } = state;
    const ago = editedAgoWords(draft.savedAt, now, date) ?? 'earlier';
    const older = draft.baseUpdatedAt !== null && Date.parse(draft.baseUpdatedAt) !== Date.parse(pageUpdatedAt);
    const discard = async () => {
        setBusy(true);
        setError(null);
        try {
            await onDiscard();
            setDone(true);
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : "Couldn't discard the draft.");
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line-2 bg-well px-3 py-2 text-[12.5px] text-ink-2" data-wiki-draft-line="draft">
            <i className="fa-regular fa-file-lines text-accent" aria-hidden="true" />
            <span>You have a draft from {ago}{older ? ', and the page was saved after it' : ''}.</span>
            <span className="flex items-center gap-2">
                <ActionButton variant="ghost" size="sm" onClick={() => { onOpen(draft); setDone(true); }}>Open it</ActionButton>
                <ActionButton variant="ghost" size="sm" loading={busy} onClick={() => { void discard(); }}>Discard</ActionButton>
            </span>
            {error && <span role="alert" className="basis-full text-risk">{error}</span>}
        </div>
    );
}
