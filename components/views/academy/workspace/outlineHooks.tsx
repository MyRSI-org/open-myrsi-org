import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton } from '../../../shared/ui';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import { refusalWords } from '../../../shared/ui/surface/refusalWords';
import { academyErrWords } from '../academyRefusal';
import { outlinePatch, type OutlineFields, type OutlineKind } from './buildModel';

/**
 * The outline rows' writes (`outlineRows`); each through its existing action, a refusal in the server's own words for the
 * row, never a toast.
 */

const FALLBACK = "That didn't go through. Try again.";

/** The screen's writes, a refusal carrying the server's own words (never its support reference). */
export function useOutlineSend(): (action: string, payload: Record<string, unknown>) => Promise<unknown> {
    const { rpcAction } = useData();
    return useCallback(async (action: string, payload: Record<string, unknown>) => {
        try {
            return await rpcAction(action, payload);
        } catch (err) {
            throw new Error(academyErrWords(err) ?? '', { cause: err });
        }
    }, [rpcAction]);
}

/** One field of one row, its own key alone; a blank name is refused here and never sent. */
export function useFieldSend() {
    const send = useOutlineSend();
    return useCallback(<K extends OutlineKind, F extends keyof OutlineFields[K] & string>(kind: K, id: number, field: F, value: OutlineFields[K][F]): Promise<unknown> => {
        const p = outlinePatch(kind, id, field, value);
        return typeof p === 'string' ? Promise.reject(new Error(p)) : send(p.action, p.payload);
    }, [send]);
}

// ── Delete: asked in the row ────────────────────────────────────────────────────────────────────────────────────────

export interface RowDelete { gone: boolean; node: React.ReactNode }

/**
 * "Delete this lesson", asked in the row: Yes sends the delete, Keep it (or Esc) puts the line back with the focus on it.
 * A refusal is said in the ask. Once it went the row is hidden until the next read takes it away.
 */
export function useRowDelete({ what, consequence, record, remove, reload }: {
    what: string; consequence?: string; record: unknown; remove: () => Promise<unknown>; reload: () => void;
}): RowDelete {
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [goneOver, setGoneOver] = useState<{ over: unknown } | null>(null);
    const recordRef = useRef(record);
    useLayoutEffect(() => { recordRef.current = record; });
    const lineRef = useRef<HTMLButtonElement>(null);
    // Keep it gives the focus back to the line it was asked from.
    const refocusRef = useRef(false);
    useEffect(() => { if (!asking && refocusRef.current) { refocusRef.current = false; lineRef.current?.focus(); } }, [asking]);
    const yes = () => {
        setBusy(true);
        setRefusal(null);
        remove().then(
            () => { setGoneOver({ over: recordRef.current }); setAsking(false); setBusy(false); reload(); },
            (err: unknown) => { setRefusal(refusalWords(err, FALLBACK)); setBusy(false); },
        );
    };
    const node = asking
        ? (
            <InlineAsk consequence={consequence} busy={busy} refusal={refusal} onConfirm={yes}
                onKeep={() => { refocusRef.current = true; setAsking(false); setRefusal(null); }} />
        )
        : (
            <ActionButton ref={lineRef} variant="ghost" size="sm" className="self-start text-mute hover:text-risk max-md:min-h-11" onClick={() => setAsking(true)}>
                <i className="fa-solid fa-trash-can mr-1.5 text-[10px]" aria-hidden="true" />{`Delete this ${what}`}
            </ActionButton>
        );
    return { gone: goneOver !== null && goneOver.over === record, node };
}
