import React, { ReactNode, useState } from 'react';
import { ActionButton, Chip, MemberChip, Modal, MonoLabel } from '../../../../../shared/ui';
import { cx } from '../../../../../shared/ui/surface/cx';
import { SKELETON_DELAY_MS } from '../../../../../shared/ui/surface/useShownAfter';
import ConsoleSkeleton from '../../shell/ConsoleSkeleton';
import { changedWords, saveWords } from './officeGrantsModel';

/**
 * The page's shared parts; what changed and for whom beside the list from 1024, a sticky bar under it that opens the same
 * rail), and a quiet line for a state the page must say.
 */

export type GrantTag = { words: string; tone: 'ok' | 'mute' | 'warn' | 'risk' };

const TAG_TONE: Record<GrantTag['tone'], string> = { ok: 'text-ok', mute: 'text-mute', warn: 'text-warn', risk: 'text-risk' };

/** One permission: its words over its code, what it does now, and a way to take it off (only when offered). */
export function GrantRow({ words, name, tag, change, onRemove, removeLabel, restore = false }: {
    words: string;
    name: string;
    tag?: GrantTag | null;
    change?: 'added' | 'removed' | null;
    onRemove?: () => void;
    removeLabel?: string;
    /** The row is being taken off: its button puts it back (an undo, never a second ×). */
    restore?: boolean;
}) {
    const state = change === 'added'
        ? <Chip size="sm" tone="ok" className="transition-[opacity,translate] duration-200 starting:opacity-0 starting:translate-y-1">Just added</Chip>
        : change === 'removed'
            ? <Chip size="sm" tone="risk" className="transition-[opacity,translate] duration-200 starting:opacity-0 starting:translate-y-1">Just removed</Chip>
            : tag
                ? <span className={cx('text-[11.5px] font-semibold sm:text-right', TAG_TONE[tag.tone])} data-grant-tag={tag.tone}>{tag.words}</span>
                : null;
    return (
        <li
            className={cx(
                'sf-enter flex min-h-11 items-center gap-3 px-4 py-2.5',
                change === 'added' && 'bg-ok/6',
                change === 'removed' && 'bg-risk/6',
            )}
            data-grant-row={name}
            data-change={change ?? undefined}
        >
            <i className={cx('fa-solid fa-key w-4 shrink-0 self-start pt-[5px] text-center text-[12px] sm:self-center sm:pt-0', change === 'removed' ? 'text-faint' : 'text-accent')} aria-hidden="true" />
            {/* Under the words on a phone, at the right from sm: what it does now never squeezes the words. */}
            <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span className="min-w-0 flex-1">
                    <span className={cx('block text-[13.5px] font-semibold', change === 'removed' ? 'text-mute line-through decoration-risk/60' : 'text-ink')}>{words}</span>
                    {words !== name && <code className="block truncate font-mono text-[11.5px] text-accent/80">{name}</code>}
                </span>
                {state && <span className="shrink-0 sm:max-w-[45%]">{state}</span>}
            </span>
            {onRemove && (
                <button
                    type="button"
                    onClick={onRemove}
                    aria-label={removeLabel ?? `Take ${words} off`}
                    className={cx('-mr-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-faint outline-hidden transition-[color,background-color] duration-150 hover:bg-ghost focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:size-11', restore ? 'hover:text-ink' : 'hover:text-risk')}
                    data-testid={restore ? 'grant-restore' : 'grant-remove'}
                >
                    <i className={cx('fa-solid text-[12px]', restore ? 'fa-rotate-left' : 'fa-xmark')} aria-hidden="true" />
                </button>
            )}
        </li>
    );
}

/** One of the seat's own powers, read-only here (they are edited with the office itself). */
export function PowerRow({ icon, words, power }: { icon: string; words: string; power: string }) {
    return (
        <li className="flex min-h-11 items-center gap-3 px-4 py-2.5" data-power-row={power}>
            <i className={cx('fa-solid w-4 shrink-0 text-center text-[12px] text-accent', icon)} aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span className="min-w-0 flex-1 text-[13.5px] font-semibold text-ink">{words}</span>
                <span className="shrink-0 text-[11.5px] font-semibold text-mute sm:text-right">While in office</span>
            </span>
        </li>
    );
}

/** One member the change moves: what they would gain and what they would lose, each in words (with the office, when given). */
export interface PersonChange {
    userId: number;
    name: string;
    gains: Array<{ words: string; via?: string }>;
    loses: Array<{ words: string; via?: string }>;
}

/** The diff in named people: a member per row, what they gain and lose under them. */
export function PeopleDiff({ people, testId }: { people: readonly PersonChange[]; testId?: string }) {
    return (
        <ul className="flex flex-col divide-y divide-line-2" data-testid={testId}>
            {people.map((p) => (
                <li key={p.userId} className="sf-enter flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0" data-person={p.userId}>
                    <MemberChip person={{ id: p.userId, name: p.name }} density="row" />
                    <ul className="flex flex-col gap-1 pl-9">
                        {p.gains.map((g) => (
                            <li key={`+${g.words}`} className="text-[12.5px] leading-[1.45]" data-gain="">
                                <span className="font-semibold text-ok">Gains</span>{' '}
                                <span className="text-ink">{g.words}</span>
                                {g.via && <span className="text-mute">{`, through ${g.via}`}</span>}
                            </li>
                        ))}
                        {p.loses.map((g) => (
                            <li key={`-${g.words}`} className="text-[12.5px] leading-[1.45]" data-loss="">
                                <span className="font-semibold text-risk">Loses</span>{' '}
                                <span className="text-ink">{g.words}</span>
                                {g.via && <span className="text-mute">{`, from ${g.via}`}</span>}
                            </li>
                        ))}
                    </ul>
                </li>
            ))}
        </ul>
    );
}

/** A state the block must say (Government off, nothing released, a cut list): one quiet line with its glyph. */
export function StateLine({ icon, tone = 'mute', children, testId }: { icon: string; tone?: 'mute' | 'warn' | 'risk'; children: ReactNode; testId?: string }) {
    return (
        <p className={cx('flex items-start gap-2.5 text-[12.5px] leading-[1.55]', tone === 'risk' ? 'text-risk' : 'text-ink-2')} role={tone === 'mute' ? undefined : 'status'} data-testid={testId}>
            <i className={cx('fa-solid mt-[3px] w-3.5 shrink-0 text-center text-[11px]', icon, tone === 'warn' ? 'text-warn' : tone === 'risk' ? 'text-risk' : 'text-mute')} aria-hidden="true" />
            <span className="min-w-0">{children}</span>
        </p>
    );
}

/** "Couldn't check" with Try again, for a block whose read failed. */
export function CouldNotCheck({ words, onRetry, busy }: { words: string; onRetry: () => void; busy?: boolean }) {
    return (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1" data-testid="could-not-check">
            <span className="inline-flex items-center gap-2 text-[12.5px] text-mute">
                <i className="fa-solid fa-circle-exclamation text-[11px] text-warn" aria-hidden="true" />
                {words}
            </span>
            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onRetry} loading={busy}>Try again</ActionButton>
        </div>
    );
}

/**
 * The change rail (People › Permission sets' rail, in this page's terms): what changed, who it changes, the states the
 * reader must know, the server's refusal, and Save / Discard. Beside the list from 1024; inside the sheet under it.
 */
export function ChangeRail({ idBase, prefix, changed, changes, emptyHint, preview, affected, children, refusal, canSave, saving, onSave, onDiscard, footnote }: {
    idBase: string;
    /** The block's test-id prefix (`policy`, `office`). */
    prefix: string;
    changed: number;
    /** One ChangeLine per change, in words. */
    changes: ReactNode;
    emptyHint: string;
    /** The preview's state for this draft: being worked out, refused (its words), or landed. */
    preview: { status: 'idle' | 'loading' | 'error' | 'ok'; words?: string };
    /** How many people the save changes, once the preview has said (null: not known). */
    affected: number | null;
    /** The named people and the state lines, in the block's own words. */
    children?: ReactNode;
    refusal: string | null;
    canSave: boolean;
    saving: boolean;
    onSave: () => void;
    onDiscard: () => void;
    footnote: string;
}) {
    return (
        <div className="flex flex-col divide-y divide-line-2 rounded-[13px] border border-line bg-panel" data-testid={`${prefix}-rail`}>
            <section className="px-4 py-4" aria-labelledby={`${idBase}-diff`}>
                {/* Faint while nothing has changed: the head is the state's own word, the accent once there is a change. */}
                <MonoLabel as="h3" id={`${idBase}-diff`} size="xs" weight="bold" tone={changed > 0 ? 'accent' : 'faint'}>{changedWords(changed)}</MonoLabel>
                {changed === 0
                    ? <p className="mt-2 text-[12.5px] leading-[1.5] text-mute">{emptyHint}</p>
                    : <ul className="mt-2.5 flex flex-col gap-1.5">{changes}</ul>}
            </section>
            {changed > 0 && (
                <section className="px-4 py-4" aria-labelledby={`${idBase}-who`} aria-live="polite" data-testid={`${prefix}-preview`}>
                    <MonoLabel as="h3" id={`${idBase}-who`} size="xs" weight="bold" tone="accent">Who it changes</MonoLabel>
                    {affected !== null && (
                        <p className="mt-1.5 flex items-baseline gap-2" data-testid={`${prefix}-preview-count`}>
                            {/* The space keeps "2 members" one phrase to a screen reader; the flex gap draws it. */}
                            <span className="text-[22px] font-semibold tabular-nums text-ink">{affected}</span>{' '}
                            <span className="text-[13px] text-ink-2">{affected === 1 ? 'member affected on save' : 'members affected on save'}</span>
                        </p>
                    )}
                    <div className="mt-2.5 flex flex-col gap-2.5">
                        {preview.status === 'loading' && <ConsoleSkeleton rows={2} label="Working out who this changes" delay={SKELETON_DELAY_MS} />}
                        {preview.status === 'error' && <StateLine icon="fa-circle-xmark" tone="risk" testId={`${prefix}-preview-refused`}>{preview.words}</StateLine>}
                        {children}
                    </div>
                </section>
            )}
            <section className="flex flex-col gap-2.5 px-4 py-4">
                {refusal !== null && <p role="alert" className="text-[12.5px] leading-[1.5] text-risk" data-testid={`${prefix}-refusal`}>{refusal}</p>}
                <div className="flex items-center gap-2">
                    <ActionButton className="min-h-11 flex-1 justify-center" disabled={!canSave} loading={saving} onClick={onSave} data-testid={`${prefix}-save`}>{saveWords(affected)}</ActionButton>
                    <ActionButton variant="ghost" className="min-h-11" disabled={changed === 0 || saving} onClick={onDiscard}>Discard</ActionButton>
                </div>
                <p className="text-[12px] leading-[1.5] text-mute">{footnote}</p>
            </section>
        </div>
    );
}

/** One change in the rail: "+ Approve payments" (added), "− Run the armoury" (taken off), or the switch moving. */
export function ChangeLine({ kind, children }: { kind: 'added' | 'removed' | 'switch'; children: ReactNode }) {
    return (
        <li className="flex gap-2.5 text-[13px]" data-change-line={kind}>
            <span aria-hidden="true" className={cx('w-3 shrink-0 font-mono', kind === 'added' ? 'text-ok' : kind === 'removed' ? 'text-risk' : 'text-accent')}>
                {kind === 'added' ? '+' : kind === 'removed' ? '−' : '•'}
            </span>
            <span className="min-w-0 font-semibold text-ink">
                {kind !== 'switch' && <span className="sr-only">{kind === 'added' ? 'Added: ' : 'Taken off: '}</span>}
                {children}
            </span>
        </li>
    );
}

/**
 * The roles editor's save layout: the rail beside the list from 1024; under it, a sticky bar that opens the same rail as
 * a sheet. `rail` is drawn once in the aside, and again only inside the open sheet.
 */
export function RailLayout({ children, rail, changed, affected, sheetTitle, prefix }: {
    children: ReactNode;
    rail: ReactNode;
    changed: number;
    affected: number | null;
    sheetTitle: string;
    prefix: string;
}) {
    const [sheet, setSheet] = useState(false);
    // A save or a discard leaves nothing to review: the sheet closes with it.
    if (sheet && changed === 0) setSheet(false);
    return (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-w-0 flex-col gap-6">{children}</div>
            <aside aria-label="What this save changes" className="self-start max-lg:hidden lg:sticky lg:top-4">{rail}</aside>
            {changed > 0 && (
                <div className="sticky bottom-0 z-10 -mx-4 flex items-center gap-3 border-t border-accent-line bg-chrome/95 px-4 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))] md:-mx-6 lg:hidden" data-testid={`${prefix}-bar`}>
                    <span className="text-[13px] font-semibold text-ink">{changedWords(changed)}</span>
                    <ActionButton size="sm" className="ml-auto min-h-11" onClick={() => setSheet(true)}>{affected === null ? 'Review' : saveWords(affected)}</ActionButton>
                </div>
            )}
            {sheet && (
                <Modal open onClose={() => setSheet(false)} title={sheetTitle} size="standard">
                    {rail}
                </Modal>
            )}
        </div>
    );
}
