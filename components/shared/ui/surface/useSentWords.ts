import { useCallback, useMemo, useRef, useState } from 'react';
import { usePendingAct } from './usePendingAct';

/** Words the viewer sent that no read has shown yet: the line the list draws for them. */
export interface SentWords {
    key: string;
    words: string;
    at: string;
    /** The server took it: no read has shown it yet. */
    taken: boolean;
}

interface SentPaint extends Omit<SentWords, 'taken'> {
    /** How many of the viewer's own entries read these words at the press. */
    before: number;
}

export interface SentWordsOptions {
    /** The list's read: a new object is a new read. A read begun before the answer must not land after it (the read's own order). */
    slice: unknown;
    /** The viewer's own entries, as that read serves them. */
    own: readonly string[];
    send: (words: string) => Promise<unknown>;
    /** The list's own re-read, begun at once. */
    reconcile: () => unknown;
    /** A refusal's words when the server gave none. */
    fallback?: string;
}

export interface SentWordsState {
    /** What is drawn after the served entries (oldest first). */
    sent: readonly SentWords[];
    /** A send is out: the answer frees it, never the read after it. */
    busy: boolean;
    /** Null once the server took the words, else the refusal's words. One send at a time: a press while one is out is null. */
    say: (words: string) => Promise<string | null>;
}

const reading = (own: readonly string[], words: string): number => own.filter((w) => w === words).length;

/**
 * A member's own words in a list (a comment, a post, a message): drawn from the press, over the list's read, until the first
 * read that began after the answer lands (`usePendingAct`). A line is drawn once: never while the read already holds one more
 * of the viewer's own entries with its words than at the press (the send's own signal can be read before the send answers;
 * the rule of lib/notePress.ts, whose words the server also strips). Each send is its own key, so a second never takes the
 * first's line.
 */
export function useSentWords({ slice, own, send, reconcile, fallback }: SentWordsOptions): SentWordsState {
    const paint = usePendingAct<SentPaint>({ slice, send: (_action, p) => send(String(p.words)), fallback });
    const { act, pending } = paint;
    const [busy, setBusy] = useState(false);
    const [taken, setTaken] = useState<ReadonlySet<string>>(() => new Set());
    const outRef = useRef(false);
    const countRef = useRef(0);

    const sent = useMemo(() => {
        const drawn: SentWords[] = [];
        // The same words sent twice are two lines, each served in its turn.
        for (const p of pending.values()) if (reading(own, p.words) <= p.before) drawn.push({ key: p.key, words: p.words, at: p.at, taken: taken.has(p.key) });
        return drawn;
    }, [pending, own, taken]);

    const say = useCallback(async (words: string): Promise<string | null> => {
        if (outRef.current) return null;
        outRef.current = true;
        setBusy(true);
        const key = `sent:${++countRef.current}`;
        const before = reading(own, words) + sent.filter((s) => s.words === words).length;
        const res = await act({ key, paint: { key, words, at: new Date().toISOString(), before }, action: 'say', payload: { words }, reconcile });
        outRef.current = false;
        setBusy(false);
        if (res.ok) setTaken((t) => new Set(t).add(key));
        return res.ok ? null : res.words;
    }, [act, own, sent, reconcile]);

    return { sent, busy, say };
}
