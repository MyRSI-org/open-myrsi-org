import { useMemo, useRef } from 'react';
import type React from 'react';

/**
 * A native radio group whose pick asks first. The browser checks the next radio on every arrow key and fires its change,
 * so a confirm opened from `onChange` came up on each step and a keyboard could never pass the first neighbour. Spread
 * `group` on the group's container and let a change through only when `deliberate()` says so: an arrow key moves the
 * focus (the controlled `checked` stays the saved choice), Space or a click picks.
 */
export function useDeliberatePick() {
    const arrowed = useRef(false);
    return useMemo(() => ({
        group: {
            onKeyDownCapture: (e: React.KeyboardEvent) => { arrowed.current = e.key.startsWith('Arrow'); },
            onPointerDownCapture: () => { arrowed.current = false; },
        },
        deliberate: () => {
            const ok = !arrowed.current;
            arrowed.current = false;
            return ok;
        },
    }), []);
}
