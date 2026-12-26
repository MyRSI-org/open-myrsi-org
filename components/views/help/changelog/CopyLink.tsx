import React, { useEffect, useRef, useState } from 'react';
import { ActionButton } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';

type CopyState = 'idle' | 'copied' | 'failed';

/** The clipboard, or the selection path where the browser refuses it; false when neither took the text. */
async function copyText(text: string): Promise<boolean> {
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

/**
 * Copy link on a version's heading: the changelog's own address with the version's anchor (`?view=changelog#v16.0.0`), which
 * opens the page on that version. Says "Link copied" for a moment, or "Couldn't copy" when the browser refused.
 */
export default function CopyLink({ anchor, what, className }: { anchor: string; what: string; className?: string }) {
    const [state, setState] = useState<CopyState>('idle');
    const timerRef = useRef<number | null>(null);
    useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
    const copy = async () => {
        const url = new URL(window.location.href);
        url.search = '?view=changelog';
        url.hash = anchor;
        const ok = await copyText(url.toString());
        setState(ok ? 'copied' : 'failed');
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setState('idle'), 1800);
    };
    return (
        <>
            <ActionButton variant="link" size="sm" className={cx('min-h-11', className)} onClick={() => { void copy(); }} aria-label={`Copy the link to ${what}`} data-copy-anchor={anchor}>
                <i className={`fa-solid ${state === 'copied' ? 'fa-check' : 'fa-link'} mr-1.5 text-[10px]`} aria-hidden="true" />
                {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Couldn’t copy' : 'Copy link'}
            </ActionButton>
            <span className="sr-only" aria-live="polite">{state === 'copied' ? `Link to ${what} copied` : state === 'failed' ? `Couldn’t copy the link to ${what}` : ''}</span>
        </>
    );
}
