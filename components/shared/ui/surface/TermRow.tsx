import React, { ReactNode, useId } from 'react';
import { cx } from './cx';
import ActionButton from './ActionButton';
import type { TermKind, TermState } from '../../../../lib/alliances';
import { HUE_TEXT, TERM_DIRECTION, TERM_STATE, TERM_WORDS, type TermDirection } from './allianceKitMeasure';

/**
 * The TERM ROW (Alliances 1k, 1d): one term between two allies. A WIRED term changes what the app does for one partner, named with its effect in words; a WRITTEN term is two orgs' own words (set
 * in the serif, the one place agreed text is the record) and the app is not watching. Every term runs one way or both, drawn as its arrow and said in words (We give them this, They give us this,
 * Both ways). Every row is marked with its kind (Wired or Written) beside its state, and its state is a word in its hue (Proposed warn, In force ok, a closed one quiet). `scope` carries a kit or
 * pages term's scope (its summary or the picker). Given `onToggle` the row is a native checkbox (the propose list); given `onDrop` it offers Drop. Without them neither is drawn: hidden, never
 * greyed.
 */
export interface TermRowProps {
    kind: TermKind;
    /** The written term's words (1 to 140 characters, as agreed). Only for `written`. */
    body?: string;
    direction: TermDirection;
    /** Absent: an offer not yet proposed (the propose list). */
    state?: TermState;
    scope?: ReactNode;
    chosen?: boolean;
    onToggle?: (next: boolean) => void;
    onDrop?: () => void;
    /** The Drop is running. */
    dropping?: boolean;
    className?: string;
}

export default function TermRow({ kind, body, direction, state, scope, chosen = false, onToggle, onDrop, dropping = false, className = '' }: TermRowProps) {
    const id = useId();
    const words = TERM_WORDS[kind];
    const dir = TERM_DIRECTION[direction];
    const written = kind === 'written';
    const nameId = `${id}-name`;
    const effectId = `${id}-effect`;
    const st = state ? TERM_STATE[state] : null;
    return (
        <div
            data-term={kind}
            data-term-state={state ?? 'offer'}
            data-term-direction={direction}
            className={cx(
                'grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-b border-line-2 px-4 py-3 last:border-b-0 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center',
                chosen && onToggle && 'bg-ok/5',
                className,
            )}
        >
            {onToggle ? (
                <input
                    type="checkbox"
                    checked={chosen}
                    onChange={(e) => onToggle(e.target.checked)}
                    aria-labelledby={nameId}
                    aria-describedby={effectId}
                    className="mt-[3px] size-[18px] shrink-0 cursor-pointer accent-[var(--sf-ok)] sm:mt-0"
                />
            ) : (
                <span aria-hidden="true" title={dir.said} className="mt-[1px] w-[18px] shrink-0 text-center font-mono text-[13px] leading-none text-info sm:mt-0">{dir.arrow}</span>
            )}
            <div className="min-w-0">
                {written ? (
                    <p id={nameId} className="font-serif text-[14px] leading-[1.45] text-ink">{body ?? ''}</p>
                ) : (
                    <p id={nameId} className="text-[12.5px] font-semibold leading-[1.3] text-ink">{words.name}</p>
                )}
                <p id={effectId} className={cx('text-[11px] leading-[1.45] text-mute', !written && 'mt-1')}>
                    {written ? <span className="sr-only">{words.effect}</span> : words.effect}
                    <span className="sr-only">{`. ${dir.said}`}</span>
                </p>
                {onToggle && <p aria-hidden="true" className="mt-1 font-mono text-[10px] text-info">{`${dir.arrow} ${dir.said}`}</p>}
                {scope && <div className="mt-2 min-w-0">{scope}</div>}
            </div>
            <div className="col-start-2 flex items-center gap-3 sm:col-start-auto sm:justify-end">
                {/* 1d, 1k: every term is marked with its kind beside its state (Wired or Written), so a mixed list never tells
                    them apart by typeface alone. */}
                <span aria-hidden="true" data-term-mark={written ? 'written' : 'wired'} className="font-mono text-[8.5px] font-bold uppercase tracking-[0.12em] text-dim">
                    {written ? 'Written' : 'Wired'}
                </span>
                {st && <span data-term-word="" className={cx('font-mono text-[9.5px] font-bold uppercase tracking-[0.08em] whitespace-nowrap', HUE_TEXT[st.hue])}>{st.word}</span>}
                {onDrop && (
                    <ActionButton variant="ghost" size="sm" onClick={onDrop} loading={dropping} aria-label={`Drop ${written ? 'this written term' : words.name}`}>
                        Drop
                    </ActionButton>
                )}
            </div>
        </div>
    );
}
