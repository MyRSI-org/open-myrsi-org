import React, { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import { WIKI_DELETE_HAS_CHILDREN_WORDS } from '../../../../lib/wiki/vocab';
import type { WikiDeletePreviewView } from '../../../../types';
import Modal from '../../../shared/ui/surface/Modal';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { landDeletePreview, withheldLinkWords } from './wikiAuthoringModel';
import { staffNoteBacklinkWhere } from '../reader/wikiReaderModel';

/**
 * Deleting a page (Wiki Redesign 1l "Deletion gets the same treatment"). The dialog reads `wiki_delete_preview` (behind
 * the page's own gate) and says what the delete touches: the pages linking here the viewer may read, named, "and N
 * more", and the ones they may not as a count in place; then the staff notes linking here, each member through
 * MemberChip, as Linked from reads them for this viewer. A page with pages under it is not deleted: the dialog says the
 * server's words and draws no Delete; a refusal the server gives at the delete itself (a page put under it since) is
 * shown in its words. A preview that could not be read says so; the delete stays possible, since the server's own
 * checks still hold.
 */
export interface WikiDeleteDialogProps {
    open: boolean;
    pageId: string;
    title: string;
    /** A level or a caveat on the page: its links read as removed, never red (no title survives a classified page). */
    classified: boolean;
    onClose: () => void;
    onDelete: () => Promise<void>;
    read?: (pageId: string, signal: AbortSignal) => Promise<unknown>;
}

type Loaded = { key: string; preview: WikiDeletePreviewView | null | 'bad' };

export default function WikiDeleteDialog({ open, pageId, title, classified, onClose, onDelete, read }: WikiDeleteDialogProps) {
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [nonce, setNonce] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const key = open ? `${pageId}#${nonce}` : '';

    useEffect(() => {
        if (!key) return undefined;
        const ctrl = new AbortController();
        Promise.resolve().then(() => (read ?? ((id, s) => apiService.getWikiDeletePreview(id, s)))(pageId, ctrl.signal)).then(
            (body) => { if (!ctrl.signal.aborted) setLoaded({ key, preview: landDeletePreview(body) }); },
            () => { if (!ctrl.signal.aborted) setLoaded({ key, preview: 'bad' }); },
        );
        return () => ctrl.abort();
    }, [key, pageId, read]);

    if (!open) return null;
    const preview = loaded && loaded.key === key ? loaded.preview : undefined;
    const hasChildren = !!preview && preview !== 'bad' && preview.hasChildren;

    const run = async () => {
        setBusy(true);
        setError(null);
        try {
            await onDelete();
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : "Couldn't delete this page.");
        } finally {
            setBusy(false);
        }
    };

    let facts: React.ReactNode;
    if (preview === undefined) facts = <SkeletonRows rows={2} ragged label="Checking what links here" delay={SKELETON_DELAY_MS} />;
    else if (preview === 'bad') {
        facts = (
            <div className="flex flex-wrap items-center gap-2 text-mute">
                <span>Couldn&apos;t check what links here.</span>
                <ActionButton variant="ghost" size="sm" onClick={() => setNonce((n) => n + 1)}>Try again</ActionButton>
            </div>
        );
    } else if (preview === null) facts = <p className="m-0 text-mute">That page is not available.</p>;
    else {
        const notes = preview.staffNotes;
        const linked = preview.linkedFrom.length + preview.linkedFromMore + preview.withheld + (notes.state === 'ok' ? notes.items.length + notes.more : 0);
        facts = (
            <div className="flex flex-col gap-2">
                {preview.linkedFrom.length > 0 && (
                    <div>
                        <p className="m-0 mb-1 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent">Linked from</p>
                        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5" data-wiki-delete-linked="">
                            {preview.linkedFrom.map((p) => <li key={p.id}>{p.title}</li>)}
                        </ul>
                        {preview.linkedFromMore > 0 && <p className="m-0 mt-1 text-mute">and {preview.linkedFromMore.toLocaleString('en-GB')}{preview.cut ? '+' : ''} more</p>}
                    </div>
                )}
                {preview.withheld > 0 && <p className="m-0 text-mute" data-wiki-delete-withheld="">{withheldLinkWords(preview.withheld)}{preview.cut ? ', at least' : ''}.</p>}
                {notes.state === 'unavailable' && <p className="m-0 text-mute" data-wiki-delete-staff-notes="unavailable">Couldn&apos;t check the staff notes linking here.</p>}
                {notes.state === 'ok' && (notes.items.length > 0 || notes.cut) && (
                    <div data-wiki-delete-staff-notes="ok">
                        <p className="m-0 mb-1 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent">Staff notes</p>
                        <ul className="m-0 flex list-none flex-col gap-1 p-0">
                            {notes.items.map((m) => (
                                <li key={m.memberId}>
                                    <MemberChip person={{ id: m.memberId, name: m.name }} density="inline" />{' '}
                                    <span className="text-dim">{staffNoteBacklinkWhere(m)}</span>
                                </li>
                            ))}
                        </ul>
                        {notes.more > 0 && <p className="m-0 mt-1 text-mute">and {notes.more.toLocaleString('en-GB')} more</p>}
                        {notes.cut && <p className="m-0 mt-1 text-mute">Couldn&apos;t read every staff note linking here.</p>}
                    </div>
                )}
                {linked === 0 && !preview.cut && <p className="m-0 text-mute">No page links here.</p>}
                {linked > 0 && (
                    <p className="m-0">{classified
                        ? 'Links to it will read as removed.'
                        : 'Links to it turn red and the page joins Wanted, so its title and the demand for it stay.'}</p>
                )}
                {preview.hasChildren && <p role="alert" className="m-0 text-risk" data-wiki-delete-children="">{WIKI_DELETE_HAS_CHILDREN_WORDS}</p>}
            </div>
        );
    }

    return (
        <Modal
            open
            onClose={onClose}
            size="confirm"
            tone="danger"
            eyebrow="Cannot be undone"
            title={`Delete "${title}"?`}
            consequence="The page's words are gone for good: the wiki keeps no earlier versions."
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onClose}>Cancel</ActionButton>
                    {!hasChildren && preview !== null && (
                        <ActionButton variant="danger" size="md" className="max-md:min-h-11" loading={busy} onClick={() => { void run(); }}>Delete page</ActionButton>
                    )}
                </>
            )}
        >
            <div className="flex flex-col gap-3 text-[13px] text-ink-2" data-wiki-delete="">
                {facts}
                {error && <p role="alert" className="m-0 text-risk">{error}</p>}
            </div>
        </Modal>
    );
}
