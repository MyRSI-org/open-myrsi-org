import React, { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { TextArea, TextInput } from '../../../shared/ui';
import type { TextAreaProps, TextInputProps } from '../../../shared/ui/surface/Field';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { moduleOn } from '../../../../lib/modules';
import apiService from '../../../../services/apiService';
import EditorPopup from './EditorPopup';
import WikiLinkPicker from './WikiLinkPicker';
import { PICKER_TARGET_KINDS, type PickerRow } from './wikiLinkPickerModel';
import { insertTextLink, textLinkTrigger } from './textLinkTrigger';
import { useWikiLinkTree } from './useWikiLinkTree';

/**
 * The Wiki's link picker in a plain text box (an operation's order and its debrief). The keys move and pick in it (↑↓,
 * Enter or Tab, Escape closes it and leaves the words), pages from the author's own tree so a page they may not read is
 * never offered, the other kinds from their own rule, and Create "…" writes a red link as the Wiki does. A pick writes
 * the token (lib/wiki/textTokens.ts) in place of the trigger. The doors open only where the author may read the Wiki
 * and it is on; elsewhere, and with `links` off (the commander's notes), it is the plain box.
 */
type Element = HTMLTextAreaElement | HTMLInputElement;

interface LinkProps {
    value: string;
    onValueChange: (next: string) => void;
    /** This text carries links (false: the plain box). */
    links?: boolean;
}

function useTextLinkDoor<E extends Element>({ value, onValueChange, links = true }: LinkProps, outer: React.Ref<E> | undefined) {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const on = links && moduleOn(orgMeta?.features, 'wiki') && hasPermission('wiki:view');
    const fieldRef = useRef<E | null>(null);
    const keysRef = useRef<((e: KeyboardEvent) => boolean) | null>(null);
    const pendingRef = useRef<number | null>(null);
    const [caret, setCaret] = useState<number | null>(null);
    const [dismissed, setDismissed] = useState<number | null>(null);
    const trigger = on && caret !== null ? textLinkTrigger(value, caret) : null;
    const shown = trigger && trigger.start !== dismissed ? trigger : null;
    // The tree is read on the first `[[`, never before (a box nobody links from reads nothing).
    const tree = useWikiLinkTree(on && trigger !== null);

    // The host's own ref (a dialog's first focus) reaches the same element.
    useImperativeHandle(outer, () => fieldRef.current as E, []);

    const track = useCallback((node: E) => {
        const at = node.selectionStart ?? node.value.length;
        setCaret(at);
        // A trigger closed with Escape stays closed until its `[[` goes.
        if (!textLinkTrigger(node.value, at)) setDismissed(null);
    }, []);

    // The caret after a pick, once the host holds the new text.
    useLayoutEffect(() => {
        const at = pendingRef.current;
        const node = fieldRef.current;
        if (at === null || !node || node.value !== value) return;
        pendingRef.current = null;
        node.focus();
        node.setSelectionRange(at, at);
        setCaret(at);
    }, [value]);

    const readTargets = useCallback((q: string, signal: AbortSignal) => apiService.getWikiLinkTargets(q, PICKER_TARGET_KINDS, signal), []);
    // Escape (the keys stay in the box) or a press outside: this trigger closes, its words stay as typed.
    const close = useCallback(() => {
        if (shown) setDismissed(shown.start);
    }, [shown]);
    const pick = (row: PickerRow) => {
        if (!shown) return;
        const next = insertTextLink(value, shown, row);
        pendingRef.current = next.caret;
        onValueChange(next.text);
    };

    const fieldProps = {
        ref: fieldRef,
        onChange: (e: React.ChangeEvent<E>) => { track(e.target); onValueChange(e.target.value); },
        onSelect: (e: React.SyntheticEvent<E>) => track(e.currentTarget),
        onKeyDown: (e: React.KeyboardEvent<E>) => {
            if (shown && keysRef.current?.(e.nativeEvent)) { e.preventDefault(); e.stopPropagation(); }
        },
    };
    const popup = shown ? (
        <EditorPopup
            anchor={() => fieldRef.current?.getBoundingClientRect() ?? null}
            onClose={close}
            label="Link to"
            keepOpenWithin={() => fieldRef.current}
            container={() => fieldRef.current?.closest('dialog') ?? null}
        >
            <WikiLinkPicker
                pages={tree.pages}
                pagesStatus={tree.status}
                onRetryPages={tree.retry}
                readTargets={readTargets}
                query={shown.query}
                keyRef={keysRef}
                onClose={close}
                onPick={pick}
            />
        </EditorPopup>
    ) : null;
    return { on, fieldProps, popup };
}

/** Said in an empty box whose doors are open. */
const LINK_HINT = 'Type [[ to link a wiki page, a member, an operation…';

type AreaProps = Omit<TextAreaProps, 'value' | 'onChange' | 'onSelect' | 'onKeyDown'> & LinkProps;
type InputProps = Omit<TextInputProps, 'value' | 'onChange' | 'onSelect' | 'onKeyDown'> & LinkProps;

export function WikiLinkTextArea({ value, onValueChange, links, ref, placeholder, ...rest }: AreaProps) {
    const door = useTextLinkDoor<HTMLTextAreaElement>({ value, onValueChange, links }, ref);
    return (
        <>
            <TextArea {...rest} {...door.fieldProps} value={value} placeholder={placeholder ?? (door.on ? LINK_HINT : undefined)} />
            {door.popup}
        </>
    );
}

export function WikiLinkTextInput({ value, onValueChange, links, ref, placeholder, ...rest }: InputProps) {
    const door = useTextLinkDoor<HTMLInputElement>({ value, onValueChange, links }, ref);
    return (
        <>
            <TextInput {...rest} {...door.fieldProps} value={value} placeholder={placeholder ?? (door.on ? LINK_HINT : undefined)} />
            {door.popup}
        </>
    );
}
