import type { DutyShiftWire } from '../../types';

/** A press of the member's own duty control. */
export type DutyVerb = 'start' | 'top_up' | 'end';

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * The shift a start's or a top-up's answer carries: the row the server wrote, so its end is the server's (never a three hours
 * counted here). `was` is the row on screen: the same shift keeps the state the board gave it (an answer does not say
 * Tasked). Null when the answer is not a live shift's row: nothing is drawn from it.
 */
export function shiftOfAnswer(answer: unknown, was: DutyShiftWire | null): DutyShiftWire | null {
    if (!answer || typeof answer !== 'object') return null;
    const r = answer as Record<string, unknown>;
    const id = str(r.id);
    const startedAt = str(r.started_at);
    const endsAt = str(r.ends_at);
    if (id === null || startedAt === null || endsAt === null || typeof r.user_id !== 'number' || str(r.ended_at) !== null || Number.isNaN(Date.parse(endsAt))) return null;
    const same = was !== null && was.id === id && was.state !== 'lapsed' ? was : null;
    return {
        id, userId: r.user_id, capability: str(r.capability), startedAt, endsAt, toppedUpAt: str(r.topped_up_at),
        endedAt: null, endedReason: null, clearedBy: null, state: same?.state ?? 'available',
        ...(same?.presence ? { presence: same.presence } : {}),
    };
}
