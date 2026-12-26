import React from 'react';
import { ActionButton, Banner } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { unsavedWords } from './identityModel';

/**
 * The end of one form: how many changes are unsaved, Discard, and the page's one Save. Nothing else is saved by it. A
 * refusal is said above it, in the server's words, under the name of what did not save; the draft stays as it was.
 */
export function SaveRow({ count, saving, saved, blocked, label, onSave, onDiscard, failedTitle, failed }: {
    count: number;
    saving: boolean;
    /** The last save landed and nothing has changed since. */
    saved: boolean;
    /** A field says what is wrong with it: Save waits for it. */
    blocked: boolean;
    label: string;
    onSave: () => void;
    onDiscard: () => void;
    failedTitle: string;
    failed: string | null;
}) {
    return (
        <div className="flex flex-col gap-3">
            {failed !== null && (
                <Banner tone="risk" title={failedTitle} data-testid="section-save-failed">{failed}</Banner>
            )}
            <div className="flex flex-wrap items-center gap-3 border-t border-line-2 pt-4">
                <span role="status" className={cx('inline-flex items-center gap-2 text-[12.5px] font-medium', count > 0 ? 'text-warn' : 'text-mute')} data-testid="section-status">
                    {count > 0 && <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />}
                    {count > 0 ? unsavedWords(count) : saved ? 'Saved.' : 'Nothing unsaved.'}
                </span>
                <span className="flex-1" />
                {count > 0 && (
                    <ActionButton variant="ghost" size="sm" onClick={onDiscard} disabled={saving} className="max-md:min-h-11">Discard</ActionButton>
                )}
                <ActionButton variant="primary" size="sm" onClick={onSave} loading={saving} disabled={count === 0 || blocked || saving} className="max-md:min-h-11">
                    {label}
                </ActionButton>
            </div>
        </div>
    );
}

/**
 * A Public face page's body: the form, and its live preview beside it on a wide page (1k), under it on a narrow one.
 * The preview stays in view while the form scrolls.
 */
export function WithPreview({ preview, children }: { preview: React.ReactNode; children: React.ReactNode }) {
    return (
        <div className="@container">
            <div className="grid grid-cols-1 items-start gap-8 @min-[60rem]:grid-cols-[minmax(0,1fr)_340px]">
                <div className="min-w-0">{children}</div>
                <div className="min-w-0 @min-[60rem]:sticky @min-[60rem]:top-4">{preview}</div>
            </div>
        </div>
    );
}
