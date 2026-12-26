import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

/**
 * The keyboard of a menu the editor opens (1d: "↑↓ move · ⏎ insert · esc cancel"): Arrow Up and Down move (wrapping),
 * Home and End jump, Enter or Tab chooses, Escape closes. The same handler serves the typed door (the editor passes it
 * every key while its trigger is open) and the button's door (the menu's own search field). The first row is lit again
 * whenever `resetOn` (the words) moves.
 */
export function useMenuKeys(count: number, choose: (index: number) => void, close: () => void, resetOn: unknown) {
    const [lit, setLit] = useState<{ at: number; on: unknown }>({ at: 0, on: resetOn });
    const active = lit.on === resetOn && count > 0 ? Math.min(lit.at, count - 1) : 0;
    const setActive = useCallback((at: number) => setLit({ at, on: resetOn }), [resetOn]);
    const live = useRef({ count, active, choose, close, setActive });
    useLayoutEffect(() => { live.current = { count, active, choose, close, setActive }; });

    const onKey = useCallback((event: KeyboardEvent | ReactKeyboardEvent): boolean => {
        const { count: n, active: at, setActive: set } = live.current;
        switch (event.key) {
            case 'ArrowDown': if (n === 0) return false; set((at + 1) % n); return true;
            case 'ArrowUp': if (n === 0) return false; set((at - 1 + n) % n); return true;
            case 'Home': if (n === 0) return false; set(0); return true;
            case 'End': if (n === 0) return false; set(n - 1); return true;
            case 'Enter':
            case 'Tab':
                if (n === 0) return false;
                live.current.choose(at);
                return true;
            case 'Escape': live.current.close(); return true;
            default: return false;
        }
    }, []);

    return { active, setActive, onKey };
}
