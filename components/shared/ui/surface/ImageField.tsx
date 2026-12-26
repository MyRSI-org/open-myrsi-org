import React, { ReactNode, useCallback, useRef, useState } from 'react';
import type { OrgMediaFeature } from '../../../../lib/orgMediaTypes';
import apiService from '../../../../services/apiService';
import { cx } from './cx';
import { IMAGE_RIM } from './imageRim';
import Field, { TextInput, useFieldControl } from './Field';
import Segmented from './Segmented';
import MonoLabel from './MonoLabel';
import ActionButton from './ActionButton';
import { IMAGE_ACCEPT, imageFileRefusal } from './imageFile';

export type ImageFieldPreview = 'square' | 'landscape';

export interface ImageFieldProps {
    /** The stored image URL (or object key), or nothing. */
    value: string | null | undefined;
    /** Fires with the new URL after an upload or a paste, and with `null` on REMOVE or an emptied paste. */
    onChange: (next: string | null) => void;
    /**
     * Each keystroke in Paste URL's box, as typed, when the host commits a typed address itself (on Enter or on leaving the
     * box, as a field that saves itself does); `onChange` then carries only an upload and REMOVE.
     */
    onTextChange?: (typed: string) => void;
    /** Which bucket + write permission the upload lands under (`/api/org/upload?for=`). */
    feature: OrgMediaFeature;
    /** The visible name. Required: a drop zone is never its own label. */
    label: string;
    hint?: ReactNode;
    /** `square` is the 88px icon tile (the org icon); `landscape` is the full-width 88px banner strip. */
    preview?: ImageFieldPreview;
    /** `contain` shows the whole image, as an insignia is drawn; the default fills the zone and crops. */
    fit?: 'cover' | 'contain';
    /** The word inside the empty zone, e.g. `Drop an image · 1600×420`. */
    dropLabel?: string;
    /** The CONTROL's id — the drop zone in Upload, the text input in Paste URL. */
    id?: string;
    className?: string;
    disabled?: boolean;
}

type Mode = 'upload' | 'url';

const MODES = [
    { value: 'upload', label: 'Upload' },
    { value: 'url', label: 'Paste URL' },
] as const;

const ACCEPT = IMAGE_ACCEPT;

const FORMATS = 'PNG, JPEG, WEBP, GIF or AVIF';
const REPLACE = 'Replace';
const REMOVE = 'Remove';
const UPLOADING = 'Uploading…';
const DEFAULT_DROP_LABEL = 'Drop an image';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const ZONE_BASE = 'relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-dashed border-line-strong bg-well transition-[border-color,background-color] duration-150';
const ZONE_INTERACTIVE = 'cursor-pointer hover:border-accent-line disabled:opacity-50 disabled:pointer-events-none';
const ZONE_DRAGGING = 'border-accent bg-accent-soft';

const ZONE_SHAPE: Record<ImageFieldPreview, string> = {
    square: 'size-[88px] flex-none',
    landscape: 'h-[88px] w-full',
};

interface ZoneProps {
    value: string | null | undefined;
    shape: ImageFieldPreview;
    fit: 'cover' | 'contain';
    dropLabel: string;
    dragging: boolean;
    busy: boolean;
    disabled: boolean;
    /** True in Upload mode: the zone is the Field's control and opens the picker. */
    interactive: boolean;
    onPick: () => void;
    onDragOver: (e: React.DragEvent<HTMLElement>) => void;
    onDragLeave: (e: React.DragEvent<HTMLElement>) => void;
    onDrop: (e: React.DragEvent<HTMLElement>) => void;
}

/**
 * The drop zone doubles as the preview. In Upload mode it is a `<button>` that adopts the
 * Field's control id (so the `<label for>` names it and a click on the label opens the picker);
 * in Paste URL mode it is a plain preview that still accepts a drop.
 */
function Zone({ value, shape, fit, dropLabel, dragging, busy, disabled, interactive, onPick, onDragOver, onDragLeave, onDrop }: ZoneProps) {
    const field = useFieldControl();
    // A stored image that fails to load (a dead link) is never drawn broken: the zone shows its empty picture in its
    // place. Held per value, so a new value is tried afresh.
    const [failed, setFailed] = useState<string | null>(null);
    const shown = value && value !== failed ? value : null;
    const body = busy ? (
        <>
            <i className="fa-solid fa-circle-notch animate-spin text-[19px] text-accent" aria-hidden="true" />
            <MonoLabel size="xs" tone="mute">{UPLOADING}</MonoLabel>
        </>
    ) : shown ? (
        <>
            <img src={shown} alt="" className={cx('absolute', fit === 'contain' ? cx('inset-x-1.5 top-1.5 w-[calc(100%-12px)] object-contain', IMAGE_RIM, interactive ? 'h-[calc(100%-32px)]' : 'h-[calc(100%-12px)]') : 'inset-0 size-full object-cover')} onError={() => setFailed(shown)} />
            {interactive && (
                <span className="absolute inset-x-0 bottom-0 bg-ground/80 py-1 text-center">
                    <MonoLabel size="xs" tone="ink">{REPLACE}</MonoLabel>
                </span>
            )}
        </>
    ) : (
        <>
            <i className="fa-regular fa-image text-[19px] text-dim" aria-hidden="true" />
            <MonoLabel size="xs" tone="mute" className="px-2 text-center leading-[1.3]">{dropLabel}</MonoLabel>
        </>
    );
    const cls = cx(ZONE_BASE, ZONE_SHAPE[shape], interactive && ZONE_INTERACTIVE, interactive && FOCUS, dragging && ZONE_DRAGGING);
    const dragProps = { onDragOver, onDragEnter: onDragOver, onDragLeave, onDrop };
    if (!interactive) {
        return (
            <div className={cls} data-dragging={dragging ? '' : undefined} data-testid="image-field-zone" {...dragProps}>
                {body}
            </div>
        );
    }
    return (
        <button
            type="button"
            id={field.id}
            aria-describedby={field.describedBy}
            aria-invalid={field.invalid || undefined}
            aria-busy={busy || undefined}
            disabled={disabled || busy}
            onClick={onPick}
            className={cls}
            data-dragging={dragging ? '' : undefined}
            data-testid="image-field-zone"
            {...dragProps}
        >
            {body}
        </button>
    );
}

/**
 * The kit's image input: a Field whose control is a drop zone. Upload posts the file to
 * `/api/org/upload?for=<feature>` (tenant-authed, re-encoded, permission-gated server-side) and
 * hands back the public URL; Paste URL keeps a plain https string. Either way `onChange`
 * receives one string or `null`, so every host keeps its single text column and the server's
 * `sanitizeImageUrl` write-guard is unchanged.
 *
 * The type is checked here first so the refusal is said before the bytes leave; the server
 * checks it again, and the size, whose limit is a setting of its own.
 */
export default function ImageField({
    value,
    onChange,
    onTextChange,
    feature,
    label,
    hint,
    preview = 'landscape',
    fit = 'cover',
    dropLabel = DEFAULT_DROP_LABEL,
    id,
    className = '',
    disabled = false,
}: ImageFieldProps) {
    const fileRef = useRef<HTMLInputElement>(null);
    const [mode, setMode] = useState<Mode>('upload');
    const [busy, setBusy] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const upload = useCallback(async (file: File) => {
        const refusal = imageFileRefusal(file);
        if (refusal) {
            setError(refusal);
            return;
        }
        setError(null);
        setBusy(true);
        try {
            const res = await apiService.uploadOrgMedia(file, feature);
            onChange(res.url ?? res.key);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Upload failed');
        } finally {
            setBusy(false);
        }
    }, [feature, onChange]);

    const onFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        // Reset so the same file can be picked again after a refusal.
        e.target.value = '';
        if (file) void upload(file);
    }, [upload]);

    const onDragOver = useCallback((e: React.DragEvent<HTMLElement>) => {
        if (disabled || busy) return;
        e.preventDefault();
        setDragging(true);
    }, [disabled, busy]);

    const onDragLeave = useCallback(() => {
        setDragging(false);
    }, []);

    const onDrop = useCallback((e: React.DragEvent<HTMLElement>) => {
        e.preventDefault();
        setDragging(false);
        if (disabled || busy) return;
        const file = e.dataTransfer?.files?.[0];
        if (file) void upload(file);
    }, [disabled, busy, upload]);

    const remove = useCallback(() => {
        setError(null);
        onChange(null);
    }, [onChange]);

    const changeMode = useCallback((next: string) => {
        setError(null);
        setMode(next === 'url' ? 'url' : 'upload');
    }, []);

    const hasValue = Boolean(value);

    return (
        <Field label={label} hint={hint} error={error} id={id} className={className}>
            <div className={cx('flex gap-3', preview === 'square' ? 'flex-row items-start' : 'flex-col')}>
                <Zone
                    value={value}
                    shape={preview}
                    fit={fit}
                    dropLabel={dropLabel}
                    dragging={dragging}
                    busy={busy}
                    disabled={disabled}
                    interactive={mode === 'upload'}
                    onPick={() => fileRef.current?.click()}
                    onDragOver={onDragOver}
                    onDragLeave={onDragLeave}
                    onDrop={onDrop}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <Segmented size="sm" label={`${label} source`} options={MODES} value={mode} onChange={changeMode} />
                        {hasValue && !busy && (
                            <ActionButton variant="link" onClick={remove} disabled={disabled}>{REMOVE}</ActionButton>
                        )}
                    </div>
                    {mode === 'url' ? (
                        <TextInput
                            type="url"
                            inputMode="url"
                            autoComplete="off"
                            placeholder="https://…"
                            value={value ?? ''}
                            disabled={disabled}
                            onChange={(e) => (onTextChange ? onTextChange(e.target.value) : onChange(e.target.value || null))}
                        />
                    ) : (
                        <span className="text-[12px] text-faint">{FORMATS}</span>
                    )}
                </div>
            </div>
            {/*
              Hidden from everyone: the zone button is the keyboard and label path, so a second
              tab stop here would be a duplicate. `hidden` (not sr-only) keeps it out of the tree.
            */}
            <input
                ref={fileRef}
                type="file"
                accept={ACCEPT}
                className="hidden"
                tabIndex={-1}
                aria-hidden="true"
                onChange={onFile}
                data-testid="image-field-file"
            />
        </Field>
    );
}
