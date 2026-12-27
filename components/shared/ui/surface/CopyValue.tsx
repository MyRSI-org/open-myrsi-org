import React, { useCallback, useEffect, useRef, useState } from 'react';
import { cx } from './cx';

/**
 * A value the reader will type somewhere else (an alt's handle, a transfer reference); the label, the value in
 * mono, and COPY, which says "Copied" for a moment once the clipboard took it. When the browser refuses the
 * clipboard the button says so and the value stays selectable, so it can always be copied by hand.
 *
 * `long` is a value of many characters (an invite code): on lines of its own under the label and COPY, the band's full width.
 *
 * `accent` is the drawing's held band (1c: the reference is the one line the member must not get wrong).
 */
export interface CopyValueProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    label: string;
    value: string;
    tone?: 'plain' | 'accent';
    long?: boolean;
    className?: string;
}

type CopyState = 'idle' | 'copied' | 'failed';
const RESET_MS = 1800;

async function writeClipboard(text: string): Promise<boolean> {
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // fall through to the selection path
    }
    try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
        area.remove();
        return ok;
    } catch {
        return false;
    }
}

export default function CopyValue({ label, value, tone = 'plain', long = false, className = '', ...rest }: CopyValueProps) {
    const [state, setState] = useState<CopyState>('idle');
    const timerRef = useRef<number | null>(null);
    useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
    const copy = useCallback(async () => {
        const ok = await writeClipboard(value);
        setState(ok ? 'copied' : 'failed');
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setState('idle'), RESET_MS);
    }, [value]);
    const accent = tone === 'accent';
    return (
        <div
            data-copy-value=""
            className={cx('flex min-h-[52px] items-center px-4 py-2.5', long ? 'flex-wrap gap-x-4 gap-y-2' : 'gap-4 max-sm:flex-wrap max-sm:gap-y-1', accent ? 'bg-accent-soft' : 'bg-well', className)}
            {...rest}
        >
            <span className={cx('font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint', long ? 'min-w-0 flex-1' : 'w-[84px] flex-none max-sm:w-full')}>{label}</span>
            <span className={cx('min-w-0 select-all break-all font-mono font-bold', long ? 'order-last basis-full text-[12.5px] leading-[1.5]' : 'flex-1 text-[15px] tracking-[0.04em]', accent ? 'text-accent' : 'text-ink')}>{value}</span>
            <button
                type="button"
                onClick={() => { void copy(); }}
                aria-label={state === 'copied' ? `${label} copied` : `Copy ${label.toLowerCase()}`}
                className={cx(
                    'flex-none inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] transition-[color,background-color,border-color,transform] duration-150 active:scale-95',
                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line max-md:min-h-11',
                    state === 'copied'
                        ? 'border-ok/45 bg-ok/10 text-ok'
                        : state === 'failed'
                            ? 'border-risk/45 bg-risk/8 text-risk'
                            : accent
                                ? 'border-accent bg-accent text-on-accent hover:brightness-110'
                                : 'border-accent-line text-accent hover:bg-accent-soft',
                )}
            >
                {state === 'copied' && <i className="fa-solid fa-check text-[9px]" aria-hidden="true" />}
                {state === 'copied' ? 'Copied' : state === 'failed' ? 'Not copied' : 'Copy'}
            </button>
            <span className="sr-only" aria-live="polite">{state === 'copied' ? `${label} copied` : state === 'failed' ? `Couldn't copy. Select the ${label.toLowerCase()} manually.` : ''}</span>
        </div>
    );
}
