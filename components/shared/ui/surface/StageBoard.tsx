import React, { useEffect, useId, useRef, useState } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import Chip, { type ChipTone } from './Chip';
import AgeStain from './AgeStain';
import Popover from './Popover';
import { MENU_ITEM } from './ModuleHeader';
import { withViewTransition } from '../../../../lib/motion';
import { stageAgeWords } from './peopleOpsMeasure';

/**
 * The STAGE BOARD: a funnel drawn as the org's own stages, one column each, and the cards in them. Moving a card IS the
 * action (no status dropdown buried in a detail view): drag it to another column, or use its keyboard twin, a "Move to"
 * menu of every other stage (the same reach as the drag: back a stage, or past one). The twin sits in the tab order and
 * shows on hover or focus (always, where nothing hovers), so the card stays as 1f draws it. Either is ONE call of `onMove`
 * (one write), never a batch. Without `onMove` the board is read-only: no drag, no twin (hidden, never greyed).
 *
 * Outcomes are not columns (Rejected, Withdrawn, On hold): they are counted in the footer. Each column says how many it
 * holds and, when the caller has one, what is wrong there ("1 over 7d"); a card says how long it has waited (`ageDays`, the
 * ageing stain and its days in words). A card's content is the caller's (the source, the match, the screening line, the
 * interview line, the recommendation); the board owns the frame, the order and the move.
 *
 * With `onOpen` a card opens its record: a press anywhere on it that is not on one of its own controls (a link, a button,
 * a field, a menu), so the name stays the keyboard's way in and every verb on the card keeps its own act. A drag never opens.
 *
 * A card move is the app's view transition (lib/motion.ts); under reduced motion it is a plain swap. Focus follows a moved
 * card to its new column, so a keyboard user keeps their place. Columns wrap rather than scroll sideways.
 */

export type StageTone = 'neutral' | 'info' | 'ok' | 'warn' | 'accent' | 'alert';

export interface StageDef {
    readonly key: string;
    /** The org's own word for the stage ("Screening"). */
    readonly label: string;
    readonly tone?: StageTone;
    /** What is wrong in the column, in words ("1 over 7d"); drawn in the risk hue. */
    readonly alert?: string;
}

export interface StageCardDef {
    readonly id: string;
    /** The column it sits in (a StageDef key). */
    readonly stage: string;
    /** The name in plain words: the twin's label and the card's accessible name. */
    readonly name: string;
    /** The square tile beside the name (1f): an image or a glyph, drawn in the board's 28px frame. Absent: no tile. */
    readonly avatar?: React.ReactNode;
    /** The name line as drawn (a MemberChip, or the name). Default: the name. */
    readonly title?: React.ReactNode;
    /** The line under the name (a handle). */
    readonly sub?: React.ReactNode;
    /** Top right of the card (a match "4/4"). */
    readonly flag?: React.ReactNode;
    /** The card's lines (a source, a screening line, an interview, a recommendation). */
    readonly body?: React.ReactNode;
    /** Whole days it has waited in its stage. */
    readonly ageDays?: number;
    /** False: this card is not the viewer's to move (no drag, no twin; hidden, never greyed). Default: the board's `onMove`. */
    readonly movable?: boolean;
}

export interface StageOutcome {
    readonly key: string;
    readonly label: string;
    readonly count: number;
    readonly tone?: ChipTone;
    /** Opens the cards with this outcome (Recruitment's ON HOLD opens the List on held). Absent: the chip only counts. */
    readonly onSelect?: () => void;
}

export interface StageBoardProps {
    /** Names the board for assistive tech ("Recruitment board"). */
    label: string;
    stages: readonly StageDef[];
    cards: readonly StageCardDef[];
    /** One move, one write. Absent: read-only. */
    onMove?: (cardId: string, toStage: string) => void;
    /** Opens a card's record on a press anywhere on the card but its own controls. Absent: the card opens nothing itself. */
    onOpen?: (cardId: string) => void;
    outcomes?: readonly StageOutcome[];
    /** One sentence beside the outcomes. */
    outcomesNote?: string;
    className?: string;
}

const RULE: Record<StageTone, string> = {
    neutral: 'bg-line-strong',
    info: 'bg-info',
    ok: 'bg-ok',
    warn: 'bg-warn',
    accent: 'bg-accent',
    alert: 'bg-alert',
};

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const DRAG_TYPE = 'text/x-stage-card';
/** A press on one of these, inside a card, is that control's own: the card does not open. */
const CARD_CONTROLS = 'a, button, input, select, textarea, label, [role="menu"], [role="menuitem"], [role="dialog"]';
/** A card's own menu, open (its trigger, the kit Popover's: Move to, or a caller's More). */
const OPEN_MENU = '[aria-haspopup="menu"][aria-expanded="true"]';
// The twin is quiet until the card is hovered or holds focus, where a pointer can hover; on touch it is always shown.
const TWIN_REVEAL = '[@media(hover:hover)]:opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 aria-expanded:opacity-100 transition-opacity duration-150';

/** The keyboard twin of the drag: a menu of every stage but the card's own, each one move. */
function MoveMenu({ card, stages, onPick }: { card: StageCardDef; stages: readonly StageDef[]; onPick: (to: string) => void }) {
    const [open, setOpen] = useState(false);
    const at = stages.findIndex((s) => s.key === card.stage);
    const targets = stages.map((s, i) => ({ stage: s, back: at >= 0 && i < at })).filter((t) => t.stage.key !== card.stage);
    if (targets.length === 0) return null;
    return (
        <Popover
            role="menu"
            label={`Move ${card.name} to`}
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button
                    type="button"
                    {...p}
                    data-stage-move=""
                    aria-label={`Move to another stage: ${card.name}`}
                    className={cx('inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11.5px] font-semibold text-accent hover:bg-accent-soft hover:text-accent-hover max-md:min-h-11', TWIN_REVEAL, FOCUS)}
                >
                    Move to
                    <i className="fa-solid fa-chevron-down text-[9px]" aria-hidden="true" />
                </button>
            )}
        >
            {targets.map(({ stage, back }) => (
                <button key={stage.key} type="button" role="menuitem" data-stage-target={stage.key} className={MENU_ITEM}
                    onClick={() => { setOpen(false); onPick(stage.key); }}>
                    <i aria-hidden="true" className={cx('fa-solid w-3.5 text-[11px] text-dim', back ? 'fa-arrow-left' : 'fa-arrow-right')} />
                    {stage.label}
                </button>
            ))}
        </Popover>
    );
}

export default function StageBoard({ label, stages, cards, onMove, onOpen, outcomes, outcomesNote, className = '' }: StageBoardProps) {
    const id = useId();
    const [over, setOver] = useState<string | null>(null);
    const [dragging, setDragging] = useState<string | null>(null);
    // The card whose press began while its own menu was open: that press closes the menu and opens nothing.
    const dismissingRef = useRef<string | null>(null);
    // A moved card's focus follows it to its new column once the caller has moved it.
    const pendingRef = useRef<{ id: string; from: string } | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const p = pendingRef.current;
        if (!p) return;
        const card = cards.find((c) => c.id === p.id);
        if (!card) { pendingRef.current = null; return; }
        if (card.stage === p.from) return;
        pendingRef.current = null;
        const moved = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-stage-card]') ?? []).find((el) => el.dataset.stageCard === p.id);
        moved?.focus();
    }, [cards]);

    const move = (card: StageCardDef, to: string) => {
        if (!onMove || card.movable === false || card.stage === to || !stages.some((s) => s.key === to)) return;
        pendingRef.current = { id: card.id, from: card.stage };
        withViewTransition(() => onMove(card.id, to));
    };

    return (
        <div ref={rootRef} role="region" aria-label={label} data-stage-board="" className={cx('flex min-w-0 flex-col rounded-[12px] border border-line bg-panel', className)}>
            <div className="grid min-w-0 gap-3 p-3 sm:p-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13.5rem),1fr))]">
                {stages.map((stage) => {
                    const inStage = cards.filter((c) => c.stage === stage.key);
                    const headId = `${id}-${stage.key}`;
                    const droppable = !!onMove && dragging !== null;
                    return (
                        <section
                            key={stage.key}
                            aria-labelledby={headId}
                            data-stage={stage.key}
                            data-drop-over={over === stage.key ? '' : undefined}
                            className={cx('flex min-w-0 flex-col gap-2.5 rounded-[10px] p-1 transition-[background-color] duration-150', over === stage.key && 'bg-accent-soft')}
                            onDragOver={droppable ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== stage.key) setOver(stage.key); } : undefined}
                            onDragLeave={droppable ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); } : undefined}
                            onDrop={droppable ? (e) => {
                                e.preventDefault();
                                const cardId = e.dataTransfer.getData(DRAG_TYPE) || dragging;
                                const card = cards.find((c) => c.id === cardId);
                                setOver(null);
                                setDragging(null);
                                if (card) move(card, stage.key);
                            } : undefined}
                        >
                            <header className="flex min-w-0 flex-col gap-1.5 px-1">
                                <div className="flex min-w-0 items-baseline justify-between gap-2">
                                    <h3 id={headId} className="flex min-w-0 items-baseline gap-2">
                                        <MonoLabel size="sm" tone="ink" weight="bold" className="truncate">{stage.label}</MonoLabel>
                                        <MonoLabel size="sm" tone="dim" className="tabular-nums" data-stage-count="">{inStage.length}</MonoLabel>
                                    </h3>
                                    {stage.alert && <MonoLabel size="xs" tone="risk" className="shrink-0" data-stage-alert="">{stage.alert}</MonoLabel>}
                                </div>
                                <span aria-hidden="true" className={cx('block h-[2px] rounded-full', RULE[stage.tone ?? 'neutral'])} />
                            </header>
                            {inStage.length === 0 ? (
                                <p className="rounded-[8px] border border-dashed border-line px-3 py-3 text-center text-[12px] text-faint">None here</p>
                            ) : (
                                <ul className="flex min-w-0 flex-col gap-2.5">
                                    {inStage.map((card) => {
                                        const movable = !!onMove && card.movable !== false;
                                        const twin = movable && stages.length > 1;
                                        return (
                                            <li key={card.id} className="min-w-0">
                                                <article
                                                    tabIndex={-1}
                                                    aria-label={card.name}
                                                    data-stage-card={card.id}
                                                    draggable={movable ? true : undefined}
                                                    onDragStart={movable ? (e) => { e.dataTransfer.setData(DRAG_TYPE, card.id); e.dataTransfer.effectAllowed = 'move'; setDragging(card.id); } : undefined}
                                                    onDragEnd={movable ? () => { setDragging(null); setOver(null); } : undefined}
                                                    onPointerDownCapture={onOpen ? (e) => {
                                                        // A press begun while this card's own menu is open only dismisses that menu: noted here,
                                                        // before the menu closes (its dismissal is on this same press), and spent by the click.
                                                        const inCard = e.target instanceof Node && e.currentTarget.contains(e.target);
                                                        dismissingRef.current = inCard && e.currentTarget.querySelector(OPEN_MENU) !== null ? card.id : null;
                                                    } : undefined}
                                                    onClick={onOpen ? (e) => {
                                                        const dismissing = dismissingRef.current === card.id;
                                                        dismissingRef.current = null;
                                                        if (dismissing) return;
                                                        // A portalled menu's press bubbles through React to the card: only a press inside the card
                                                        // itself, and not on one of its controls, opens it.
                                                        const hit = e.target instanceof Element ? e.target : null;
                                                        if (!hit || !e.currentTarget.contains(hit)) return;
                                                        const control = hit.closest(CARD_CONTROLS);
                                                        if (control && e.currentTarget.contains(control)) return;
                                                        onOpen(card.id);
                                                    } : undefined}
                                                    data-stage-card-opens={onOpen ? '' : undefined}
                                                    className={cx(
                                                        'group/card flex min-w-0 flex-col gap-2 rounded-[10px] border border-line bg-well px-3 py-2.5',
                                                        onOpen && 'cursor-pointer transition-[border-color] duration-150 hover:border-line-strong',
                                                        movable && !onOpen && 'cursor-grab',
                                                        movable && 'active:cursor-grabbing',
                                                        dragging === card.id && 'opacity-60',
                                                        FOCUS,
                                                    )}
                                                    style={{ viewTransitionName: `stage-card-${card.id.replace(/[^a-zA-Z0-9_-]/g, '_')}` } as React.CSSProperties}
                                                >
                                                    <div className="flex min-w-0 items-start gap-2.5">
                                                        {card.avatar !== undefined && (
                                                            <span aria-hidden="true" data-stage-avatar="" className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] border border-line-strong bg-well text-[11px] text-dim">
                                                                {card.avatar}
                                                            </span>
                                                        )}
                                                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                                            <span className="min-w-0 truncate text-[13px] font-semibold leading-tight text-ink">{card.title ?? card.name}</span>
                                                            {card.sub !== undefined && <span className="min-w-0 truncate font-mono text-[10.5px] text-mute">{card.sub}</span>}
                                                        </div>
                                                        {card.flag !== undefined && <span className="shrink-0">{card.flag}</span>}
                                                    </div>
                                                    {card.body !== undefined && <div className="min-w-0 text-[12px] leading-snug text-ink-2">{card.body}</div>}
                                                    {(card.ageDays !== undefined || twin) && (
                                                        <div className="flex min-w-0 items-center justify-between gap-2">
                                                            {card.ageDays !== undefined ? (
                                                                <span className="flex min-w-0 flex-1 items-center gap-2" data-stage-age={card.ageDays}>
                                                                    <AgeStain days={card.ageDays} className="h-1 min-w-6 flex-1 rounded-full" />
                                                                    <MonoLabel size="xs" tone="dim" className="shrink-0 tabular-nums">{stageAgeWords(card.ageDays)}</MonoLabel>
                                                                </span>
                                                            ) : <span />}
                                                            {twin && <MoveMenu card={card} stages={stages} onPick={(to) => move(card, to)} />}
                                                        </div>
                                                    )}
                                                </article>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </section>
                    );
                })}
            </div>
            {outcomes && outcomes.length > 0 && (
                <footer className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-2 px-4 py-3" data-stage-outcomes="">
                    <MonoLabel size="xs" tone="faint">Outcomes, not columns</MonoLabel>
                    {outcomes.map((o) => {
                        const chip = <Chip tone={o.tone ?? 'neutral'} size="sm" className="tabular-nums">{`${o.label} ${o.count.toLocaleString('en-GB')}`}</Chip>;
                        // Hovered, the chip steps back by the hush held at .8 on dark; on light, where .8 takes its word
                        // under 4.5:1, it stays whole.
                        return o.onSelect ? (
                            <button key={o.key} type="button" className={cx('inline-flex items-center rounded-full max-md:min-h-11 hover:opacity-[max(0.8,var(--sf-hush))]', FOCUS)} onClick={o.onSelect} data-stage-outcome={o.key}>{chip}</button>
                        ) : <React.Fragment key={o.key}>{chip}</React.Fragment>;
                    })}
                    {outcomesNote && <span className="min-w-0 basis-full text-[12px] text-mute md:basis-auto md:ml-auto">{outcomesNote}</span>}
                </footer>
            )}
        </div>
    );
}
