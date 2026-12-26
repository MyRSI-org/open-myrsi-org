import React from 'react';
import Modal from '../../../shared/ui/surface/Modal';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import MemberChip from '../../../shared/ui/surface/MemberChip';

/**
 * The concurrent-edit guard's moment. A save named the version it started from and the page has moved on: nothing was
 * written, and this says who and when, then offers the four ways on: Open theirs in a new tab, Keep mine as a draft, Copy
 * my version out, Overwrite anyway. When the page's CLASSIFICATION moved (`reclassified`), Overwrite anyway is not
 * offered: the server never writes over a moved classification, overwrite or not, so a button that could only fail is not
 * drawn. Nor is it for an opened draft whose classification the editor cannot vouch for (`onOverwrite` absent): its words
 * may have been read at another one. Open theirs is the primary, as 1l draws it.
 */
export interface WikiConflict { at: string | null; byId: number | null; reclassified: boolean }

export interface WikiConflictDialogProps {
    conflict: WikiConflict | null;
    /** The page's own address, for "Open theirs in a new tab". */
    pageHref: string;
    /** When the conflicting save landed, in the viewer's words. */
    when: (iso: string) => string;
    onClose: () => void;
    /** Absent where drafts cannot be kept (the action is not drawn). */
    onKeepDraft?: () => void;
    onCopy: () => void;
    /** Absent where the words may not replace theirs (an opened draft read at a classification nobody can vouch for). */
    onOverwrite?: () => void;
    /** Which action is running. */
    busy?: 'draft' | 'overwrite' | null;
    /** What the last action said ("Kept as a draft.", a failure in words). */
    note?: string | null;
}

export default function WikiConflictDialog({ conflict, pageHref, when, onClose, onKeepDraft, onCopy, onOverwrite, busy = null, note = null }: WikiConflictDialogProps) {
    if (!conflict) return null;
    const who = conflict.byId !== null ? <MemberChip userId={conflict.byId} density="inline" link="none" peek={false} /> : 'Someone';
    const title = conflict.reclassified
        ? "This page's classification changed while you were editing"
        : <>{who} saved this page while you were editing</>;
    const overwrite = !conflict.reclassified && onOverwrite !== undefined;
    const consequence = conflict.reclassified
        ? 'Your changes are still here and nothing has been lost yet. They cannot be saved over a page whose classification moved: keep them as a draft or copy them out, then make them again on the page as it is now.'
        : 'Your changes are still here and nothing has been lost yet. Their version is now the live one.';
    return (
        <Modal
            open
            onClose={onClose}
            size="standard"
            tone="warn"
            eyebrow="Not saved"
            title={title}
            consequence={consequence}
        >
            <div className="flex flex-col gap-3 text-[13px] text-ink-2" data-wiki-conflict={conflict.reclassified ? 'reclassified' : 'saved'}>
                {conflict.at && <p className="m-0 text-mute">Saved {when(conflict.at)}.</p>}
                {/* The four ways on, as 1l draws them: a list that wraps (a phone stacks them), the one that replaces theirs last. */}
                <div className="flex flex-wrap gap-2" data-wiki-conflict-actions="">
                    <ActionButton variant="primary" size="md" className="max-md:min-h-11 max-sm:w-full" href={pageHref} target="_blank" icon={<i className="fa-solid fa-arrow-up-right-from-square" aria-hidden="true" />}>
                        Open theirs in a new tab
                    </ActionButton>
                    {onKeepDraft && (
                        <ActionButton variant="ghost" size="md" className="max-md:min-h-11 max-sm:w-full" loading={busy === 'draft'} icon={<i className="fa-regular fa-file-lines" aria-hidden="true" />} onClick={onKeepDraft}>Keep mine as a draft</ActionButton>
                    )}
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11 max-sm:w-full" icon={<i className="fa-regular fa-copy" aria-hidden="true" />} onClick={onCopy}>Copy my version out</ActionButton>
                    {overwrite && (
                        <ActionButton variant="danger" size="md" className="max-md:min-h-11 max-sm:w-full" loading={busy === 'overwrite'} onClick={onOverwrite}>Overwrite anyway</ActionButton>
                    )}
                </div>
                {overwrite && (
                    <p className="m-0 text-[12px] text-mute">Overwrite anyway replaces their version with yours.</p>
                )}
                {!conflict.reclassified && !overwrite && (
                    <p className="m-0 text-[12px] text-mute" data-wiki-conflict-older-draft="">Your draft was kept from an earlier version of the page, so it cannot replace this one.</p>
                )}
                {note && <p role="status" className="m-0 text-ink">{note}</p>}
            </div>
        </Modal>
    );
}
