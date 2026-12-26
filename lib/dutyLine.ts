import type { DutyMyWatch, DutyShiftWire } from '../types.js';
import { wireShiftState } from './duty.js';

/**
 * The duty line's word, rendered from what the board already carries for this viewer, never computed from anything else.
 * Five meanings, five words: tasked (on a request), crewed (in a crew, with its callsign), rostered (on duty while their own
 * watch runs), available (on duty) and the clock's Lapsed. No shift, no line: a watch whose holder is not on duty is the
 * cover's Nobody yet, never "rostered" here.
 */
export type DutyLineWord = 'Available' | 'Crewed' | 'Rostered' | 'Tasked' | 'Lapsed';

export interface DutyLineFacts {
    word: DutyLineWord;
    /** The crew's callsign while crewed (or tasked as a crew); null for a solo. */
    callsign: string | null;
    /** The time the line reads: the shift's end, the watch's end while rostered, the time it ended when lapsed. */
    at: string;
}

export interface DutyLineInput {
    /** The callsign of the crew the shift sits in (the board's elements), or null. */
    callsign?: string | null;
    /** The viewer's own watch (the board's `myWatch`), passed only for the viewer's own shift. */
    watch?: Pick<DutyMyWatch, 'startsAt' | 'endsAt'> | null;
}

const running = (watch: Pick<DutyMyWatch, 'startsAt' | 'endsAt'>, now: number): boolean => {
    const start = Date.parse(watch.startsAt);
    const end = Date.parse(watch.endsAt);
    return Number.isFinite(start) && Number.isFinite(end) && start <= now && now < end;
};

/** Tasked, then crewed, then rostered, then available; Lapsed is the clock's and wins over all. */
export function dutyLineOf(shift: DutyShiftWire, now: number, input: DutyLineInput = {}): DutyLineFacts {
    const state = wireShiftState(shift, now);
    const callsign = typeof input.callsign === 'string' && input.callsign !== '' ? input.callsign : null;
    if (state === 'lapsed') return { word: 'Lapsed', callsign: null, at: shift.endedAt ?? shift.endsAt };
    if (state === 'tasked') return { word: 'Tasked', callsign, at: shift.endsAt };
    if (callsign !== null) return { word: 'Crewed', callsign, at: shift.endsAt };
    if (input.watch && running(input.watch, now)) return { word: 'Rostered', callsign: null, at: input.watch.endsAt };
    return { word: 'Available', callsign: null, at: shift.endsAt };
}
