import { useEffect, useState } from 'react';
import { PHONE_QUERY } from './boardModel';

/** Below 40rem (PHONE_QUERY), followed as the window changes: the board's sheet, and Live's compact bars. */
export function usePhone(): boolean {
    const read = () => {
        try {
            return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;
        } catch {
            return false;
        }
    };
    const [phone, setPhone] = useState(read);
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
        let mq: MediaQueryList;
        try { mq = window.matchMedia(PHONE_QUERY); } catch { return undefined; }
        const on = () => setPhone(mq.matches);
        mq.addEventListener?.('change', on);
        return () => mq.removeEventListener?.('change', on);
    }, []);
    return phone;
}
