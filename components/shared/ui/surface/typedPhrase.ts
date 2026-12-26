import { useCallback, useRef, useState } from 'react';

/**
 * The typed-phrase confirm's rule and state: ONE implementation for every destructive act confirmed by typing a phrase, so
 * the account page's delete, the wall's delete and every console or portal ceremony arm and act the same way. The field is
 * `TypedPhraseField`; this file holds what it is measured by.
 *
 * A phrase arms the act only while what was typed matches it, by the site's own rule (each kept as it was):
 *   - `exact`: character for character ("SUSPEND", the portal's "DELETE MY ACCOUNT").
 *   - `trim`: the space around it ignored ("DELETE" on the account page, an office count).
 *   - `caseless`: the space around it, runs of space inside it and the case ignored (a handle or a name read off the screen).
 * An empty phrase never arms anything. `act` runs the act once: only while armed, and never a second time while the first
 * is still running (a double click, Enter and a click together). A failure is the caller's to say; the field stays as typed.
 */
export type PhraseMatch = 'exact' | 'trim' | 'caseless';

export function phraseMatches(typed: string, phrase: string, match: PhraseMatch = 'trim'): boolean {
    if (phrase.trim() === '') return false;
    if (match === 'exact') return typed === phrase;
    if (match === 'trim') return typed.trim() === phrase;
    const loose = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
    return loose(typed) === loose(phrase);
}

export interface TypedPhrase {
    readonly phrase: string;
    readonly value: string;
    readonly setValue: (value: string) => void;
    /** What was typed matches the phrase: the act may run. */
    readonly armed: boolean;
    /** The act is running: the field and the act wait. */
    readonly running: boolean;
    /** Back to nothing typed (a dialog closing). */
    readonly reset: () => void;
    /** Runs `fn` once while armed and not already running; otherwise nothing. A refusal from `fn` propagates. */
    readonly act: <T>(fn: () => Promise<T> | T) => Promise<T | undefined>;
}

export function useTypedPhrase(phrase: string, opts: { match?: PhraseMatch } = {}): TypedPhrase {
    const match = opts.match ?? 'trim';
    const [value, setValue] = useState('');
    const [running, setRunning] = useState(false);
    // The guard a second click meets before React has drawn the first one's running state.
    const busy = useRef(false);
    const armed = phraseMatches(value, phrase, match);
    const reset = useCallback(() => setValue(''), []);
    const act = useCallback(async <T,>(fn: () => Promise<T> | T): Promise<T | undefined> => {
        if (!armed || busy.current) return undefined;
        busy.current = true;
        setRunning(true);
        try {
            return await fn();
        } finally {
            busy.current = false;
            setRunning(false);
        }
    }, [armed]);
    return { phrase, value, setValue, armed, running, reset, act };
}
