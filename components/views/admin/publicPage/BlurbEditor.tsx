import React, { useEffect, useMemo, useRef, useState } from 'react';
import MinimalRichEditor from '../../../shared/editor/MinimalRichEditor';
import { tryParseTiptapJson } from '../../../../lib/tiptapValidate';

/**
 * ABOUT — the public blurb editor. Bridges between the storage shape (a string: either Tiptap
 * JSON serialised, or legacy plain text) and the MinimalRichEditor's content-as-object API.
 * A legacy plain-text blurb is rendered into paragraph nodes so the admin can edit it, and the
 * upgrade to JSON happens transparently on the first save.
 *
 * The editor answers the value it is handed with its own drawing of it (the library emits a change when the page sets its
 * content), which is never an edit: what it emits before the admin first types, pastes, drops or presses inside it is that
 * drawing, held as the baseline and not reported. Once touched, a document equal to the baseline reports the stored value
 * itself, so an edit undone is no change.
 */
const TOUCH_EVENTS = ['keydown', 'beforeinput', 'paste', 'drop', 'cut', 'pointerdown'] as const;

const BlurbEditor: React.FC<{ value: string; onChange: (next: string) => void }> = ({ value, onChange }) => {
    const initialContent = useMemo(() => {
        const parsed = tryParseTiptapJson(value);
        if (parsed) return parsed;
        // Legacy plain text → one paragraph node per line. Empty string → undefined so the
        // editor shows its placeholder.
        if (!value) return undefined;
        const lines = String(value).split(/\r?\n/);
        return {
            type: 'doc',
            content: lines.map(line => ({
                type: 'paragraph',
                content: line ? [{ type: 'text', text: line }] : undefined,
            })),
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: editor manages its own state once mounted; re-seeding from `value` on every change would reset the user's caret position mid-edit.
    }, []);
    // The value this editor was mounted with (a new value from outside is a new mount: the caller keys it).
    const [stored] = useState(value);
    const frameRef = useRef<HTMLDivElement>(null);
    const touchedRef = useRef(false);
    const baselineRef = useRef<string | null>(null);
    useEffect(() => {
        const el = frameRef.current;
        if (!el) return undefined;
        // The capture phase on the frame: seen before the editor's own handlers act on the same event.
        const touch = () => { touchedRef.current = true; };
        for (const t of TOUCH_EVENTS) el.addEventListener(t, touch, true);
        return () => { for (const t of TOUCH_EVENTS) el.removeEventListener(t, touch, true); };
    }, []);
    const report = (json: unknown) => {
        const next = JSON.stringify(json);
        if (!touchedRef.current) {
            baselineRef.current = next;
            return;
        }
        onChange(next === baselineRef.current ? stored : next);
    };
    return (
        <div ref={frameRef}>
            <MinimalRichEditor
                content={initialContent}
                editable
                placeholder="What you do, for whom, and where. This is the About card on the page."
                onChange={report}
            />
        </div>
    );
};

export default BlurbEditor;
