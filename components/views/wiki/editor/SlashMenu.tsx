import React, { useEffect, useId, useMemo, useState } from 'react';
import { matchSlashItems, type SlashItem } from './editorProfile';
import { useMenuKeys } from './menuKeys';

/**
 * The slash menu (Wiki Redesign 1p, 2): every insert this host's profile keeps, found by typing. Typed `/` is one door
 * (the editor passes its keys here); Insert under the body is the other, with its own search field.
 */
interface Props {
    /** This host's inserts (editorProfile `slashItemsFor`). */
    items: readonly SlashItem[];
    /** The words typed after `/`; absent for the Insert button, which brings its own field. */
    query?: string;
    onChoose: (item: SlashItem) => void;
    onClose: () => void;
    /** The typed door's key handler, set while open. */
    keyRef?: React.MutableRefObject<((e: KeyboardEvent) => boolean) | null>;
}

const SlashMenu: React.FC<Props> = ({ items, query, onChoose, onClose, keyRef }) => {
    const door = query === undefined;
    const [typed, setTyped] = useState('');
    const words = door ? typed : query;
    const shown = useMemo(() => matchSlashItems(items, words), [items, words]);
    const { active, setActive, onKey } = useMenuKeys(shown.length, (i) => onChoose(shown[i]), onClose, words);
    const id = useId();

    useEffect(() => {
        if (!keyRef) return undefined;
        keyRef.current = (e) => onKey(e);
        return () => { keyRef.current = null; };
    }, [keyRef, onKey]);

    return (
        <div className="flex flex-col">
            {door && (
                <div className="border-b border-line px-3 py-2.5">
                    <input
                        autoFocus
                        value={typed}
                        onChange={(e) => setTyped(e.target.value)}
                        onKeyDown={(e) => { if (onKey(e)) e.preventDefault(); }}
                        role="combobox"
                        aria-expanded="true"
                        aria-controls={id}
                        aria-activedescendant={shown[active] ? `${id}-${shown[active].key}` : undefined}
                        aria-label="Insert"
                        placeholder="Insert"
                        className="w-full bg-transparent text-[13px] text-ink outline-hidden placeholder:text-mute"
                    />
                </div>
            )}
            <div id={id} role="listbox" aria-label="Insert" className="max-h-[320px] overflow-y-auto py-1">
                {shown.map((item, i) => (
                    <div
                        key={item.key}
                        id={`${id}-${item.key}`}
                        role="option"
                        aria-selected={i === active}
                        data-slash={item.key}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => onChoose(item)}
                        className={`flex cursor-pointer items-center gap-2.5 border-l-2 px-3 py-2 text-[13px] ${i === active ? 'border-accent bg-accent/8 text-ink' : 'border-transparent text-ink-2'}`}
                    >
                        <i className={`fa-solid ${item.icon} w-4 text-center text-[11px] ${i === active ? 'text-accent' : 'text-mute'}`} aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    </div>
                ))}
                {shown.length === 0 && <p className="px-3 py-2.5 text-[12.5px] text-mute">Nothing to insert by that name.</p>}
            </div>
        </div>
    );
};

export default SlashMenu;
