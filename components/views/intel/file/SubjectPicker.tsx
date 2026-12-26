import React, { useEffect, useId, useRef, useState } from 'react';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import { holdIntelRead } from '../../../../lib/capture/heldClassified';
import type { IntelIndexRow } from '../../../../lib/intelReads';
import { INTEL_HANDLE_MAX } from '../../../../lib/intelVocab';
import { ActionButton, Field, TextInput } from '../../../shared/ui';
import ChoiceCard from '../../../shared/ui/surface/ChoiceCard';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import { NEW_FILE_RULE, existingFileLine } from '../flowsModel';
import { readIntel } from '../intelClient';
import { exactHandleMatch, findSubjectRowByHandle, handleWords } from '../shell/useHandleOpen';
import type { SubjectPick } from './subjectPick';

const SEARCH_MIN = 2;
const SUGGESTIONS = 5;
/** The exact handle's walk starts only once the words have settled this much longer than the search's own wait. */
const WALK_SETTLE_MS = 250;

/** The suggestions with the exact handle's row first (once), five in all. */
const exactFirst = (rows: readonly IntelIndexRow[], exact: IntelIndexRow): IntelIndexRow[] =>
    [exact, ...rows.filter((r) => r.id !== exact.id)].slice(0, SUGGESTIONS);

/**
 * A walked row that lands late, while a suggestion has focus or the pointer: the rows up to that one keep their places and the
 * exact row goes right after it, so nothing moves under the focus or the pointer and the row in hand never unmounts.
 */
const lateExact = (shown: readonly IntelIndexRow[], exact: IntelIndexRow, heldId: string | null): IntelIndexRow[] => {
    if (shown.some((r) => r.id === exact.id)) return [...shown];
    const at = heldId === null ? -1 : shown.findIndex((r) => r.id === heldId);
    if (at < 0) return exactFirst(shown, exact);
    return [...shown.slice(0, at + 1), exact, ...shown.slice(at + 1)].slice(0, Math.max(SUGGESTIONS, at + 2));
};

/**
 * Who a filing, a bulletin, an advisory or a task is about. A member who reads the Index finds subjects on file by handle
 * (the Index's search, under THEIR clearance: a subject they cannot read never appears); picking one shows what is already
 * on its file, counted over the records they can read. Anyone may type a handle instead (`typed`), which the server finds or
 * makes on its own key: the screen never says whether a file they cannot read exists. Where a handle may be typed, the
 * picker says the rule for a new file under it (`NEW_FILE_RULE`): it shows while typing, whatever is on file, and goes
 * once a file on record is picked.
 */
export default function SubjectPicker({ value, onChange, readsIndex, label = 'RSI handle or org name', typed = true, showFileLine = true, testId = 'intel-subject' }: {
    value: SubjectPick;
    onChange: (v: SubjectPick) => void;
    readsIndex: boolean;
    label?: string;
    /** False: only a subject on file may be picked (a task names a subject the poster can read). */
    typed?: boolean;
    showFileLine?: boolean;
    testId?: string;
}) {
    const baseId = useId();
    // The handle as typed (the exact row is judged on it, "@" and all) and the words searched for (one leading "@" dropped).
    const typedHandle = useDebouncedValue(value.handle.trim(), 250);
    const query = handleWords(typedHandle);
    // The search's answer, held with the handle it answered: a later or emptied search shows nothing until its own lands.
    // `more`: the answer held more matches than the suggestions show (its page ran past five, or a further page follows), so
    // the list says it does not hold every match, never read as every subject that matches. The search ranks by word, then
    // last contact, so the five shown are its first, not the newest.
    const [found, setFound] = useState<{ q: string; rows: IntelIndexRow[] | 'failed'; more?: boolean } | null>(null);
    const searching = readsIndex && !value.picked && query.length >= SEARCH_MIN;
    // The suggestion under the pointer, and the list (for the one with focus): a late row never moves either.
    const listRef = useRef<HTMLUListElement>(null);
    const pointedRef = useRef<string | null>(null);
    const heldRowId = (): string | null => {
        const active = typeof document === 'undefined' ? null : document.activeElement;
        const focused = active && listRef.current?.contains(active) ? (active as HTMLElement).closest('[data-subject-row]')?.getAttribute('data-subject-row') ?? null : null;
        return focused ?? pointedRef.current;
    };
    useEffect(() => {
        if (!searching) return;
        let live = true;
        // The walk for words that have changed, or a picker that has closed, stops after the page in flight.
        const walk = new AbortController();
        let settle: ReturnType<typeof setTimeout> | null = null;
        readIntel<{ intelIndex?: IntelIndexRow[]; intelIndexNext?: unknown }>(`intel_index&q=${encodeURIComponent(query)}&limit=25`).then(
            (d) => {
                if (!live) return;
                if (!Array.isArray(d.intelIndex)) { setFound({ q: typedHandle, rows: 'failed' }); return; }
                const rows = d.intelIndex;
                // The search is every handle CONTAINING the words, ranked by word, then last contact: the exact handle (exactHandleMatch: as
                // typed, else "@" aside) goes first when it is among them, and when more pages hold matches and the handle
                // as typed is not among them it is looked up on its own (the MDT's walk). A failed lookup leaves the
                // suggestions as they are.
                const hit = exactHandleMatch(rows, typedHandle);
                const more = rows.length > SUGGESTIONS || typeof d.intelIndexNext === 'string';
                setFound({ q: typedHandle, rows: hit ? exactFirst(rows, hit.row) : rows.slice(0, SUGGESTIONS), more });
                if (hit?.asTyped || typeof d.intelIndexNext !== 'string') return;
                settle = setTimeout(() => {
                    findSubjectRowByHandle(typedHandle, walk.signal).then(
                        (row) => {
                            if (!live || !row) return;
                            // The walk reads past readIntel: its row joins the report picture's classified net as the search's do.
                            holdIntelRead(`intel_index&exact=${encodeURIComponent(typedHandle)}`, { intelIndex: [row] });
                            const held = heldRowId();
                            setFound((prev) => {
                                const shown = prev?.q === typedHandle && Array.isArray(prev.rows) ? prev.rows : null;
                                return { q: typedHandle, rows: shown ? lateExact(shown, row, held) : exactFirst(rows, row), more };
                            });
                        },
                        () => undefined,
                    );
                }, WALK_SETTLE_MS);
            },
            () => { if (live) setFound({ q: typedHandle, rows: 'failed' }); },
        );
        return () => {
            live = false;
            if (settle !== null) clearTimeout(settle);
            walk.abort();
        };
    }, [searching, query, typedHandle]);
    const matches = searching && found?.q === typedHandle ? found.rows : null;
    const moreMatch = Array.isArray(matches) && matches.length > 0 && found?.more === true;

    if (value.picked) {
        const line = showFileLine ? existingFileLine(value.picked) : null;
        return (
            <div className="flex flex-col gap-1.5" data-testid={`${testId}-picked`}>
                <div className="flex items-center gap-2">
                    <SubjectChip subject={{ id: value.picked.id, handle: value.picked.handle, kind: value.picked.kind, standing: value.picked.word }} density="row" link="none" peek={false} className="flex-1" />
                    <ActionButton variant="link" size="sm" onClick={() => onChange({ ...value, picked: null })}>Change</ActionButton>
                </div>
                {line && <p className="text-[12px] text-mute" data-testid={`${testId}-existing`}>{line}</p>}
            </div>
        );
    }
    return (
        <div className="flex flex-col gap-2">
            <Field label={label} hint={readsIndex ? 'Type a few letters to find them on file.' : undefined}>
                <TextInput value={value.handle} onChange={(e) => onChange({ ...value, handle: e.target.value })} maxLength={INTEL_HANDLE_MAX} autoComplete="off" data-testid={`${testId}-handle`} />
            </Field>
            {Array.isArray(matches) && matches.length > 0 && (
                <ul ref={listRef} className="sf-stagger flex flex-col gap-1" aria-label="On file" data-testid={`${testId}-matches`} onPointerLeave={() => { pointedRef.current = null; }}>
                    {matches.map((m) => (
                        <li key={m.id}>
                            <button type="button" data-subject-row={m.id} onPointerEnter={() => { pointedRef.current = m.id; }} className="flex w-full items-center gap-3 rounded-lg border border-line bg-well px-3 py-2 text-left hover:border-line-strong" onClick={() => onChange({ picked: m, handle: m.handle, kind: m.kind })}>
                                <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-ink">{m.handle}</span>
                                <StandingMark standing={m.word} size="sm" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {moreMatch && <p className="text-[12px] text-mute" data-testid={`${testId}-more`}>Not every match is shown. Type more to narrow them.</p>}
            {Array.isArray(matches) && matches.length === 0 && !typed && <p className="text-[12px] text-mute" role="status">Nobody on file you can read goes by that.</p>}
            {matches === 'failed' && <p className="text-[12px] text-mute" role="status">{typed ? "Couldn't search the file. You can still use the name as typed." : "Couldn't search the file."}</p>}
            {typed && (
                <ChoiceCard
                    name={`${baseId}-kind`}
                    legend="Is it a person or an org?"
                    legendStyle="label"
                    variant="chip"
                    options={[{ value: 'person', title: 'Person', icon: 'fa-user' }, { value: 'org', title: 'Org', icon: 'fa-building' }]}
                    value={value.kind}
                    onChange={(v) => onChange({ ...value, kind: v as 'person' | 'org' })}
                />
            )}
            {/* A handle typed here can open a new file: the rule for what a file holds and what it is for (Terms 4.7). */}
            {typed && <p className="text-[12px] text-mute" data-testid={`${testId}-rule`}>{NEW_FILE_RULE}</p>}
        </div>
    );
}
