import React, { useEffect, useRef } from 'react';
import { PILL, PILL_ICON, PILL_LABEL } from '../../layout/shellPill';
import { useReportSheet } from './reportSheetContext';
import { CHROME_WORDS_MARK } from '../../../lib/capture/marks';

/**
 * The header's help icon: a tap calls onHelp (Help here, from the Header), and a long-press opens the report sheet, the door a phone has where a keyboard has
 * Alt+B. The press is held for LONG_PRESS_MS without moving off the icon; the click that ends it is swallowed, so a long-press never also opens Help. Outside the
 * report host (no tenant tree) it is a plain Help button.
 */
export const LONG_PRESS_MS = 550;
const SLOP_PX = 10;

export default function HeaderHelpButton({ onHelp }: { onHelp: () => void }) {
    const sheet = useReportSheet();
    const timerRef = useRef<number | null>(null);
    const startRef = useRef<{ x: number; y: number } | null>(null);
    const firedRef = useRef(false);

    const cancel = () => {
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = null;
        startRef.current = null;
    };
    useEffect(() => cancel, []);

    const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
        firedRef.current = false;
        if (!sheet || (e.pointerType === 'mouse' && e.button !== 0)) return;
        cancel();
        startRef.current = { x: e.clientX, y: e.clientY };
        timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            firedRef.current = true;
            sheet.openReport('bug');
        }, LONG_PRESS_MS);
    };
    const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
        const at = startRef.current;
        if (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > SLOP_PX) cancel();
    };
    const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        // A keyboard press (detail 0) is never the end of a long-press.
        if (firedRef.current && e.detail !== 0) {
            firedRef.current = false;
            return;
        }
        onHelp();
    };

    return (
        <button
            type="button"
            className={PILL}
            aria-label="Help"
            data-testid="header-help"
            data-report-door=""
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={cancel}
            onPointerLeave={cancel}
            onPointerCancel={cancel}
            onContextMenu={(e) => { if (sheet) e.preventDefault(); }}
            onClick={onClick}
        >
            <i className={`fa-solid fa-circle-question ${PILL_ICON}`} aria-hidden="true" />
            <span className={PILL_LABEL} {...CHROME_WORDS_MARK}>Help</span>
        </button>
    );
}
