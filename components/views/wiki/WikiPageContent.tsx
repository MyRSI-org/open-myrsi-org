import React, { useState } from 'react';
import { WikiPage, WikiPageDetail } from '../../../types';
import { useWikiPageDetail } from '../../../hooks/useWikiPageDetail';
import WikiPageEditor, { type WikiCall, type WikiSaveAnswer } from './WikiPageEditor';
import WikiDeleteDialog from './editor/WikiDeleteDialog';
import WikiReaderPage, { type WikiReaderHandlers } from './reader/WikiReaderPage';
import { isClassifiedPage } from './reader/wikiReaderModel';

export type { WikiSaveAnswer } from './WikiPageEditor';

interface WikiPageContentProps {
    /** The tree's row: the body is read here, from `wiki_page` (useWikiPageDetail). */
    page: WikiPage;
    allPages: WikiPage[];
    canEdit: boolean;
    canDelete: boolean;
    onSave: (id: string, data: Record<string, unknown>) => Promise<WikiSaveAnswer>;
    onDelete: (id: string) => Promise<void>;
    /** The reader's taps, Mark as checked, Linked from's later pages and the way home (WikiView's WikiContext). */
    reader?: WikiReaderHandlers;
    /** The heading the address names (`&section=<heading id>`): the reader scrolls to it once the body is drawn. */
    section?: string | null;
    /** The dispatcher's call, for the editor's drafts and presence. */
    call?: WikiCall;
}

/**
 * A wiki page: the reader's page and, for a writer, its editor and the delete dialog. The editor opens on the page's own
 * read as it is at that moment (the body, the version, the classification it was read at), never on the tree row, which
 * moves under an open editor.
 */
const WikiPageContent: React.FC<WikiPageContentProps> = ({
    page, allPages, canEdit, canDelete, onSave, onDelete, reader, section = null, call,
}) => {
    // The body as THIS reader may read it, read again whenever the tree row's updatedAt moves.
    const detail = useWikiPageDetail(page.id, page.updatedAt);
    // The read the editor opened on, while it is open.
    const [editing, setEditing] = useState<WikiPageDetail | null>(null);
    const [deleting, setDeleting] = useState(false);

    // Another page closes this one's editor and dialog (the previous-value sync React sanctions, during render).
    const [prevPageId, setPrevPageId] = useState(page.id);
    if (page.id !== prevPageId) {
        setPrevPageId(page.id);
        setEditing(null);
        setDeleting(false);
    }

    if (editing) {
        return (
            <WikiPageEditor
                key={`${editing.id}#${editing.updatedAt}`}
                page={page}
                opened={editing}
                allPages={allPages}
                onSave={onSave}
                onSaved={() => { detail.reload(); setEditing(null); }}
                onCancel={() => setEditing(null)}
                call={call}
            />
        );
    }

    return (
        <>
            <WikiReaderPage
                page={page}
                allPages={allPages}
                detail={detail}
                canEdit={canEdit}
                canDelete={canDelete}
                onEdit={() => { if (detail.status === 'ready' && detail.page) setEditing(detail.page); }}
                onDelete={() => setDeleting(true)}
                isDeleting={false}
                deleteError={null}
                handlers={reader}
                section={section}
            />
            {canDelete && (
                <WikiDeleteDialog
                    open={deleting}
                    pageId={page.id}
                    title={page.title}
                    classified={isClassifiedPage(page)}
                    onClose={() => setDeleting(false)}
                    onDelete={async () => { await onDelete(page.id); setDeleting(false); }}
                />
            )}
        </>
    );
};

export default WikiPageContent;
