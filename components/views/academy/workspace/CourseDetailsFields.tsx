import React, { useId, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { ImageField } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { cx } from '../../../shared/ui/surface/cx';
import { academyErrWords } from '../academyRefusal';
import { COURSE_DESCRIPTION_MAX, COURSE_TITLE_MAX } from '../courses/coursesModel';
import { detailsPatch } from './buildModel';
import type { WorkspaceRecord } from './workspaceModel';

/**
 * The course's details in the header (Academy 1h draws the title in the header); its cover, name and line on what it is.
 * Read by every viewer of the workspace; on Build, while it is editable, its staff edit them in place
 * (`academy:update_course`, one field's own key per write): the name and the line save as typed (the kit's AutoField), the
 * cover as it is picked or uploaded, an address typed in on Enter or leaving the box. A blank name, or an address the
 * server would store as no cover, is refused on the field's line and never sent; a refusal is the server's words on the
 * line, never a toast.
 */
export default function CourseDetailsFields({ record, editable, reload }: { record: WorkspaceRecord; editable: boolean; reload: () => void }) {
    const { rpcAction } = useData();
    const [coverOpen, setCoverOpen] = useState(false);
    const coverId = useId();
    const send = (field: 'title' | 'description' | 'imageUrl', value: string | null): Promise<void> => {
        const patch = detailsPatch(record.id, field, value);
        if (typeof patch === 'string') return Promise.reject(new Error(patch));
        return rpcAction('academy:update_course', patch).then(
            () => { reload(); },
            (err: unknown) => { throw new Error(academyErrWords(err) ?? '', { cause: err }); },
        );
    };
    if (!editable) {
        return (
            <div className="flex min-w-0 items-start gap-3">
                {record.imageUrl && <img src={record.imageUrl} alt="" className="mt-1 h-12 w-20 shrink-0 rounded-[7px] border border-line object-cover" data-testid="details-cover" />}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    {/* The title in full: the crumb above truncates, so a long title is read here. */}
                    <p className="text-[21px] font-bold leading-tight text-ink wrap-break-word md:text-[24px]" data-testid="workspace-title">{record.title}</p>
                    {record.description && <p className="text-[13px] leading-relaxed text-ink-2 wrap-break-word" data-testid="details-description">{record.description}</p>}
                </div>
            </div>
        );
    }
    return (
        <div className="flex min-w-0 flex-col gap-2.5" data-testid="details-fields">
            <div className="flex min-w-0 items-start gap-3">
                <button type="button" aria-expanded={coverOpen} aria-controls={coverId} aria-label="Cover image" data-testid="cover-pick"
                    onClick={() => setCoverOpen((o) => !o)}
                    className={cx('mt-[22px] grid h-12 w-20 shrink-0 place-items-center overflow-hidden rounded-[7px] border text-faint hover:text-ink',
                        'focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line', record.imageUrl ? 'border-line' : 'border-dashed border-line')}>
                    {record.imageUrl
                        ? <img src={record.imageUrl} alt="" className="size-full object-cover" data-testid="details-cover" />
                        : <i className="fa-solid fa-image text-[14px]" aria-hidden="true" />}
                </button>
                <AutoField label="Name" record={record.id} value={record.title} required maxLength={COURSE_TITLE_MAX}
                    send={(v) => send('title', v)} className="min-w-0 flex-1 [&_input]:text-[17px] [&_input]:font-semibold" />
            </div>
            {coverOpen && (
                <div id={coverId} className="animate-rise" data-testid="cover-panel"
                    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setCoverOpen(false); } }}>
                    <CoverField record={record} send={(v) => send('imageUrl', v)} />
                </div>
            )}
            <AutoField kind="area" label="Description" record={record.id} value={record.description ?? ''} rows={2} maxLength={COURSE_DESCRIPTION_MAX}
                send={(v) => send('description', v)} />
        </div>
    );
}

/**
 * The cover: an upload or Clear saves at once; an address typed or pasted saves on Enter or leaving the box, never on a pause,
 * so a half-typed address is never sent (one the server would refuse is said on the line, the cover kept).
 */
function CoverField({ record, send }: { record: WorkspaceRecord; send: (v: string | null) => Promise<void> }) {
    const read = record.imageUrl ?? null;
    const [value, setValue] = useState<string | null>(read);
    const [seen, setSeen] = useState<string | null>(read);
    const save = useFieldSave<string | null>((v) => send(v), { record: record.id });
    if (read !== seen) {
        // A new read shows unless a pick here is not yet saved.
        setSeen(read);
        if (!save.held) setValue(read);
    }
    return (
        // Leaving the picker, or Enter in its box, sends the address that waits, as leaving a field does.
        <div className="flex flex-col gap-1.5" onBlur={save.flush}
            onKeyDown={(e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); save.flush(); } }}>
            <ImageField label="Cover image" hint="Shown on the catalogue card and the course page." feature="academy" preview="landscape"
                value={value} onChange={(v) => { setValue(v); save.commit(v); }} onTextChange={(v) => { setValue(v); save.hold(v); }} />
            <SaveLine state={save.state} onRetry={save.retry} />
        </div>
    );
}
