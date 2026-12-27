import { useCallback, useEffect, useRef } from 'react';

/** Whether the component is still on screen, asked when a save answers. */
export function useMounted(): () => boolean {
    const mountedRef = useRef(false);
    useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
    return useCallback(() => mountedRef.current, []);
}

/** Whether this address is still the one on screen when a save answers: never moves an admin who has gone elsewhere. */
export function useStillHere(item: string | null): (then: string | null) => boolean {
    const hereRef = useRef<string | null | undefined>(undefined);
    useEffect(() => {
        hereRef.current = item;
        return () => { hereRef.current = undefined; };
    }, [item]);
    return (then) => hereRef.current !== undefined && hereRef.current === then;
}
