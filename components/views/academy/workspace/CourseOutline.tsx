import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionButton } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { AcademyCard } from '../learning/learningParts';
import { moduleWords } from '../course/coursePageModel';
import { coverage, coverageWords, dropOrder, linkKey, linksByLesson, moduleOpen, moveId, outlineWords, paintedLinks } from './buildModel';
import { useFieldSend, useOutlineSend, useRowDelete } from './outlineHooks';
import { CompetencyDetails, DraftRow, InlineName, LessonDetails } from './outlineRows';
import { useUnsavedWork } from './unsavedWork';
import { useWorkspaceAct, type WorkspaceAct } from './useWorkspaceAct';
import type { CourseStaff, WorkspaceRecord } from './workspaceModel';

/**
 * The outline beside what it proves: Curriculum and Outcomes were two tabs holding the two halves of one decision, so they
 * are one page. The outline: its line (modules, lessons, the time they add up to) with Add module, then modules in order,
 * each folding open on its lessons, their minutes and what each prepares for ("no competency" where a lesson teaches
 * nothing); What it proves: each competency, required or optional, and how many lessons cover it ("nothing teaches this
 * yet" where none does). A drag or an arrow (the buttons, or the arrow keys on the handle) posts the WHOLE intended order
 * in one call (`reorder_modules`, `reorder_lessons`, `reorder_outcomes`), so a failure part-way cannot leave two rows
 * claiming one place; the order shows at once and is read again after, and a move made while the last is still saving
 * waits and goes when it settles (the newest whole order, never dropped). A lesson's links (`link_lesson_outcome`) are its
 * Prepares for chips. `rail` (Build's publish checks) sits above What it proves, so the author works down the checks
 * beside the lists they are about; an assessment, which has no outline, is the rail and What it proves alone. A course
 * becomes an assessment only through How it runs (Build's setup).
 *
 * Every row edits in place (`outlineRows`). A name is typed where it shows; a lesson or a competency opens under its row on its chevron (Esc closes it) for
 * the rest; Add puts a blank row in place; Delete is asked in the row. Every edit control here is drawn only while Build is editable (the phase gate) and
 * never greyed; folding a module is reading, not editing. A link or an unlink paints its chip at once, and the coverage with it, until the next read (the
 * kit's usePendingAct): two chips in a row both go; a refusal takes the chip back and is said under the lesson's chips. A refused order is said under its
 * list's head. No toast. The move controls keep a fixed slot (an arrow with nowhere to go leaves its space), so names line up; below md they sit under the
 * name, so the name keeps the row's width.
 */
export default function CourseOutline({ record, staff, editable, reload, rail }: {
    record: WorkspaceRecord; staff: CourseStaff; editable: boolean; reload: () => void; rail?: React.ReactNode;
}) {
    const links = useWorkspaceAct<boolean>(record, reload);
    const readLinks = useMemo(() => linksByLesson(staff.build.links, record.competencies.map((c) => c.id)), [staff.build.links, record.competencies]);
    const byLesson = useMemo(() => paintedLinks(readLinks, links.pending, record.competencies.map((c) => c.id)), [readLinks, links.pending, record.competencies]);
    const covered = useMemo(() => coverage(record, byLesson), [record, byLesson]);
    const assessment = record.delivery === 'assessment';
    return (
        <div className={cx('grid gap-4', !assessment && 'lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start')} data-testid="course-outline">
            {!assessment && <OutlineCard record={record} byLesson={byLesson} links={links} editable={editable} reload={reload} />}
            <div className="flex min-w-0 flex-col gap-4" data-testid="outline-rail">
                {rail}
                <ProvesCard record={record} covered={covered} editable={editable} reload={reload} />
            </div>
        </div>
    );
}

// ── Reordering: one shape for the three lists ─────────────────────────────────────────────────────────────────────

const typesText = (t: EventTarget | null): boolean =>
    t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);

/**
 * A list that reorders by drag and by arrows: `post` sends the whole order, true when it went. The order asked for shows at
 * once and holds while any write of it is saving; a move made meanwhile is queued (the newest whole order) and sent when
 * the write in flight settles, never dropped. After the last write lands, the asked-for order holds until the record is
 * read again; a refusal (its words under the list's head) drops the queue and draws the record's order back. A row whose field has
 * the cursor does not drag, so selecting its text never picks the row up.
 */
function useReorder(ids: readonly number[], post: (orderedIds: number[]) => Promise<boolean>) {
    const key = ids.join(',');
    const keyRef = useRef(key);
    const postRef = useRef(post);
    // Read by the writes as they settle (after this render), so the newest record key and post are the ones they use.
    useLayoutEffect(() => { keyRef.current = key; postRef.current = post; });
    const [local, setLocal] = useState<{ order: number[]; over: string; pending: boolean } | null>(null);
    const order = local && (local.pending || local.over === key) ? local.order : [...ids];
    const flightRef = useRef<{ busy: boolean; queued: number[] | null }>({ busy: false, queued: null });
    const draggingRef = useRef<number | null>(null);
    const [typingIn, setTypingIn] = useState<number | null>(null);
    const send = (next: number[]) => {
        flightRef.current.busy = true;
        void postRef.current(next).then((went) => {
            const queued = flightRef.current.queued;
            flightRef.current.queued = null;
            if (went && queued) { send(queued); return; }
            flightRef.current.busy = false;
            setLocal(went ? { order: next, over: keyRef.current, pending: false } : null);
        });
    };
    const commit = (next: number[] | null) => {
        if (!next) return;
        setLocal({ order: next, over: keyRef.current, pending: true });
        if (flightRef.current.busy) { flightRef.current.queued = next; return; }
        send(next);
    };
    const move = (id: number, by: -1 | 1) => { const i = order.indexOf(id); commit(moveId(order, i, i + by)); };
    const rowProps = (id: number, on: boolean): React.HTMLAttributes<HTMLElement> & { draggable?: boolean } => (on ? {
        onFocus: (e) => { if (typesText(e.target)) setTypingIn(id); },
        onBlur: (e) => { if (typesText(e.target)) setTypingIn((t) => (t === id ? null : t)); },
        ...(typingIn === id ? {} : {
            draggable: true,
            onDragStart: (e: React.DragEvent<HTMLElement>) => { e.stopPropagation(); draggingRef.current = id; try { e.dataTransfer?.setData('text/plain', String(id)); } catch { /* jsdom */ } },
        }),
        onDragOver: (e) => { if (draggingRef.current !== null) { e.preventDefault(); e.stopPropagation(); } },
        onDrop: (e) => {
            if (draggingRef.current === null) return;
            e.preventDefault();
            e.stopPropagation();
            const dragged = draggingRef.current;
            draggingRef.current = null;
            commit(dropOrder(order, dragged, id));
        },
        onDragEnd: () => { draggingRef.current = null; },
    } : {});
    return { order, move, rowProps };
}

// ── One row shape for modules, lessons and competencies ─────────────────────────────────────────────────────────────
// md and up: [move controls] [name …] [side] [chevron] on one line. Below md: [name …] [side], then [arrows] … [chevron]
// under it, so the name keeps the row's width. Without edit controls: [name …] [side]. An opened row spans the width under.

const rowGrid = (editable: boolean, end = true) => (editable
    ? cx('grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-1.5', end ? 'md:grid-cols-[auto_minmax(0,1fr)_auto_auto]' : 'md:grid-cols-[auto_minmax(0,1fr)_auto]')
    : 'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5');
const AT = {
    controls: 'col-start-1 row-start-2 md:row-start-1',
    main: (editable: boolean) => cx('col-start-1 row-start-1 min-w-0', editable && 'md:col-start-2'),
    side: (editable: boolean) => cx('col-start-2 row-start-1', editable && 'md:col-start-3'),
    edit: 'col-start-2 row-start-2 justify-self-end md:col-start-4 md:row-start-1',
    open: 'col-span-full row-start-3 md:row-start-2',
};

/**
 * The handle (drag it, or press the arrow keys on it) and the two arrows, each in a fixed slot: an arrow with nowhere to go
 * is not drawn and leaves its space, so every name starts at the same place. The handle is md and up (a drag and the
 * arrow keys are a pointer's and a keyboard's); below md the arrows alone, at a touch size.
 */
function MoveControls({ name, index, count, onMove, className }: { name: string; index: number; count: number; onMove: (by: -1 | 1) => void; className?: string }) {
    const slot = 'grid size-6 shrink-0 place-items-center rounded-[5px] max-md:size-9';
    const arrow = cx(slot, 'text-faint hover:bg-hover hover:text-ink');
    return (
        <span className={cx('flex shrink-0 items-center gap-0.5', className)} data-testid="move-controls">
            <button type="button" aria-label={`Move ${name}`} title="Drag, or use the arrow keys" data-testid="move-handle"
                className={cx(slot, 'cursor-grab text-faint hover:text-ink max-md:hidden')}
                onKeyDown={(e) => {
                    if (e.key === 'ArrowUp' && index > 0) { e.preventDefault(); onMove(-1); }
                    if (e.key === 'ArrowDown' && index < count - 1) { e.preventDefault(); onMove(1); }
                }}>
                <i className="fa-solid fa-grip-vertical text-[11px]" aria-hidden="true" />
            </button>
            {index > 0
                ? (
                    <button type="button" aria-label={`Move ${name} up`} className={arrow} data-testid="move-up" onClick={() => onMove(-1)}>
                        <i className="fa-solid fa-arrow-up text-[10px]" aria-hidden="true" />
                    </button>
                )
                : <span aria-hidden="true" className={slot} data-testid="move-slot" />}
            {index < count - 1
                ? (
                    <button type="button" aria-label={`Move ${name} down`} className={arrow} data-testid="move-down" onClick={() => onMove(1)}>
                        <i className="fa-solid fa-arrow-down text-[10px]" aria-hidden="true" />
                    </button>
                )
                : <span aria-hidden="true" className={slot} data-testid="move-slot" />}
        </span>
    );
}

/** A lesson's or a competency's chevron: it opens the row under itself, in place. */
function OpenChevron({ name, open, controls, onToggle }: { name: string; open: boolean; controls: string; onToggle: () => void }) {
    return (
        <button type="button" aria-expanded={open} aria-controls={controls} aria-label={`Details of ${name}`} data-testid="row-open"
            className={cx(AT.edit, 'grid size-7 place-items-center rounded-[6px] text-faint hover:bg-hover hover:text-ink max-md:size-11')}
            onClick={onToggle}>
            <i className={cx('fa-solid text-[10px]', open ? 'fa-chevron-up' : 'fa-chevron-down')} aria-hidden="true" />
        </button>
    );
}

const without = <T,>(s: ReadonlySet<T>, v: T): Set<T> => { const n = new Set(s); n.delete(v); return n; };

/** A refused act's words where it was made, in the server's own words. */
function Said({ words, testId, className }: { words: string | undefined; testId: string; className?: string }) {
    if (!words) return null;
    return (
        <p role="alert" className={cx('flex items-start gap-1.5 text-[12px] text-risk', className)} data-testid={testId}>
            <i className="fa-solid fa-circle-exclamation mt-[3px] text-[10px]" aria-hidden="true" />
            <span className="min-w-0 wrap-break-word">{words}</span>
        </p>
    );
}

// ── The outline ───────────────────────────────────────────────────────────────────────────────────────────────────

type OutlineModule = WorkspaceRecord['outline'][number];
type Competency = WorkspaceRecord['competencies'][number];
type RowProps = React.HTMLAttributes<HTMLElement> & { draggable?: boolean };

/** What the outline's rows share: the record, the writes, and which rows are open or being added. */
interface OutlineCtx {
    record: WorkspaceRecord;
    byLesson: ReadonlyMap<number, readonly number[]>;
    editable: boolean;
    reload: () => void;
    /** The outline's order writes (a key per list). */
    orders: WorkspaceAct<true>;
    /** Link or unlink one competency to one lesson, painted at once; the refusal for a lesson's last link that did not go. */
    link: (lessonId: number, outcomeId: number, linked: boolean) => void;
    linkRefusal: (lessonId: number) => string | undefined;
    openLessons: ReadonlySet<number>;
    toggleLesson: (id: number) => void;
    markDirty: (lessonId: number, dirty: boolean) => void;
    draftIn: ReadonlySet<number>;
    addLesson: (moduleId: number) => void;
    dropDraft: (moduleId: number) => void;
}

function OutlineCard({ record, byLesson, links, editable, reload }: {
    record: WorkspaceRecord; byLesson: ReadonlyMap<number, readonly number[]>; links: WorkspaceAct<boolean>; editable: boolean; reload: () => void;
}) {
    const orders = useWorkspaceAct(record, reload);
    const send = useOutlineSend();
    const discardQuestion = useDiscardQuestion();
    const modules = record.outline;
    // 1i: the first module open (as the outline was first drawn) and any with no lessons; the viewer's choice after that.
    const [firstId] = useState<number | null>(() => modules[0]?.id ?? null);
    const [chosen, setChosen] = useState<ReadonlyMap<number, boolean>>(() => new Map());
    const reorder = useReorder(modules.map((m) => m.id), (orderedIds) => orders.run('order-modules', true, 'academy:reorder_modules', { courseId: record.id, orderedIds }).then((r) => r.ok));
    const byId = new Map(modules.map((m) => [m.id, m]));
    const panelBaseId = useId();
    const [draftModule, setDraftModule] = useState(false);
    const [draftIn, setDraftIn] = useState<ReadonlySet<number>>(() => new Set());
    const [openLessons, setOpenLessons] = useState<ReadonlySet<number>>(() => new Set());
    // Lessons whose body was written and not saved: closing one, or folding its module, asks the discard question first, and
    // so does leaving the phase or the page (the workspace's `unsavedWork`).
    const dirtyRef = useRef(new Set<number>());
    const { mark } = useUnsavedWork();
    const markDirty = useCallback((id: number, dirty: boolean) => {
        if (dirty) dirtyRef.current.add(id); else dirtyRef.current.delete(id);
        mark(`lesson-body-${id}`, dirty, 'phase');
    }, [mark]);
    const mayClose = async (ids: readonly number[]): Promise<boolean> => (ids.some((id) => dirtyRef.current.has(id)) ? discardQuestion() : true);
    const toggleLesson = (id: number) => {
        if (!openLessons.has(id)) { setOpenLessons((s) => new Set(s).add(id)); return; }
        void mayClose([id]).then((ok) => { if (ok) setOpenLessons((s) => without(s, id)); });
    };
    const fold = (m: OutlineModule, open: boolean) => {
        if (!open) { setChosen((c) => new Map(c).set(m.id, true)); return; }
        void mayClose(m.lessons.map((l) => l.id)).then((ok) => { if (ok) setChosen((c) => new Map(c).set(m.id, false)); });
    };
    const addLesson = (moduleId: number) => {
        setChosen((c) => new Map(c).set(moduleId, true));
        setDraftIn((s) => new Set(s).add(moduleId));
    };
    const dropDraft = useCallback((moduleId: number) => setDraftIn((s) => without(s, moduleId)), []);
    const dropModuleDraft = useCallback(() => setDraftModule(false), []);
    const link = (lessonId: number, outcomeId: number, linked: boolean) => {
        void links.run(linkKey(lessonId, outcomeId), linked, 'academy:link_lesson_outcome', { lessonId, outcomeId, linked });
    };
    const linkRefusal = (lessonId: number) => [...links.refusals].find(([k]) => k.startsWith(`link-${lessonId}-`))?.[1];
    const ctx: OutlineCtx = { record, byLesson, editable, reload, orders, link, linkRefusal, openLessons, toggleLesson, markDirty, draftIn, addLesson, dropDraft };
    return (
        <AcademyCard title="Outline" icon="fa-list-ol" data-testid="outline-card">
            <div className="flex items-center gap-3 border-b border-line-2 px-4 py-2.5">
                <span className="min-w-0 flex-1 font-mono text-[10.5px] uppercase tracking-[0.12em] tabular-nums text-faint" data-testid="outline-words">{outlineWords(modules)}</span>
                {editable && (
                    <ActionButton variant="primary" size="sm" className="shrink-0 max-md:min-h-11" data-testid="add-module" onClick={() => setDraftModule(true)}>
                        Add module
                    </ActionButton>
                )}
            </div>
            <Said words={orders.refusals.get('order-modules')} testId="order-refusal" className="border-b border-line-2 px-4 py-2" />
            {modules.length === 0 && !draftModule && <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="outline-none">No modules yet.</p>}
            {(modules.length > 0 || draftModule) && (
                <ol className="divide-y divide-line-2" aria-label="Modules">
                    {reorder.order.map((id, i) => {
                        const m = byId.get(id);
                        if (!m) return null;
                        const open = moduleOpen(m.id, m.lessons.length, firstId, chosen);
                        return (
                            <ModuleItem key={m.id} ctx={ctx} module={m} index={i} count={reorder.order.length} open={open} panelId={`${panelBaseId}-m${m.id}`}
                                rowProps={reorder.rowProps(m.id, editable)} onMove={(by) => reorder.move(m.id, by)} onFold={() => fold(m, open)} />
                        );
                    })}
                    {editable && draftModule && (
                        <li className="flex items-start gap-2 px-4 py-2.5 md:pl-[6.5rem]">
                            <span className="mt-px grid size-6 shrink-0 place-items-center rounded-[6px] border border-dashed border-line font-mono text-[11px] tabular-nums text-faint">{modules.length + 1}</span>
                            <DraftRow kind="module" record={record} className="flex-1 [&_input]:text-[13.5px] [&_input]:font-semibold" onDone={dropModuleDraft}
                                create={(title) => send('academy:create_module', { courseId: record.id, title }).then(reload)} />
                        </li>
                    )}
                </ol>
            )}
        </AcademyCard>
    );
}

function ModuleItem({ ctx, module: m, index, count, open, panelId, rowProps, onMove, onFold }: {
    ctx: OutlineCtx; module: OutlineModule; index: number; count: number; open: boolean; panelId: string;
    rowProps: RowProps; onMove: (by: -1 | 1) => void; onFold: () => void;
}) {
    const { record, editable, reload } = ctx;
    const send = useOutlineSend();
    const fieldSend = useFieldSend();
    const del = useRowDelete({
        what: 'module', consequence: m.lessons.length > 0 ? 'Its lessons go too.' : undefined, record, reload,
        remove: () => send('academy:delete_module', { moduleId: m.id }),
    });
    return (
        <li data-testid="outline-module" data-module={m.id} data-open={open ? 'true' : 'false'} hidden={del.gone}>
            <div {...rowProps} className={cx(rowGrid(editable, false), 'px-4 py-2.5')}>
                {editable && <MoveControls name={m.title} index={index} count={count} onMove={onMove} className={AT.controls} />}
                <span className={cx(AT.main(editable), 'flex items-start gap-2')}>
                    <button type="button" aria-expanded={open} aria-controls={panelId} aria-label={`Lessons in ${m.title}`} data-testid="module-fold"
                        className="grid size-6 shrink-0 place-items-center rounded-[5px] text-faint hover:bg-hover hover:text-ink max-md:size-9"
                        onClick={onFold}>
                        <i className={cx('fa-solid text-[10px]', open ? 'fa-chevron-down' : 'fa-chevron-right')} aria-hidden="true" />
                    </button>
                    <span className="mt-px grid size-6 shrink-0 place-items-center rounded-[6px] border border-line font-mono text-[11px] tabular-nums text-mute max-md:mt-1.5">{index + 1}</span>
                    {editable
                        ? (
                            <span className="flex min-w-0 flex-1 max-md:pt-1.5">
                                <InlineName label={`Name of module ${index + 1}`} record={m.id} value={m.title} className="text-[13.5px] font-semibold"
                                    send={(v) => fieldSend('module', m.id, 'title', v).then(reload)} />
                            </span>
                        )
                        : <span className="min-w-0 flex-1 pt-0.5 text-[13.5px] font-semibold text-ink wrap-break-word max-md:pt-2">{m.title}</span>}
                </span>
                <span className={cx(AT.side(editable), 'pt-1 font-mono text-[11px] tabular-nums text-faint max-md:pt-2.5')}>{moduleWords(m.lessons)}</span>
            </div>
            {open && (
                <div id={panelId}>
                    <Lessons ctx={ctx} module={m} moduleIndex={index} del={editable ? del.node : null} />
                </div>
            )}
        </li>
    );
}

function Lessons({ ctx, module: m, moduleIndex, del }: { ctx: OutlineCtx; module: OutlineModule; moduleIndex: number; del: React.ReactNode }) {
    const { record, editable, reload, orders, draftIn, addLesson, dropDraft } = ctx;
    const send = useOutlineSend();
    const orderKey = `order-lessons-${m.id}`;
    const reorder = useReorder(m.lessons.map((l) => l.id), (orderedIds) => orders.run(orderKey, true, 'academy:reorder_lessons', { moduleId: m.id, orderedIds }).then((r) => r.ok));
    const byId = new Map(m.lessons.map((l) => [l.id, l]));
    const drafting = editable && draftIn.has(m.id);
    const onDone = useCallback(() => dropDraft(m.id), [dropDraft, m.id]);
    return (
        <div className="pb-2 pl-4 pr-4 md:pl-12">
            <Said words={orders.refusals.get(orderKey)} testId="order-refusal" className="pb-1.5" />
            {m.lessons.length > 0 && (
                <ul className="flex flex-col gap-1" aria-label={`Lessons in ${m.title}`}>
                    {reorder.order.map((id, i) => {
                        const l = byId.get(id);
                        if (!l) return null;
                        return (
                            <LessonItem key={l.id} ctx={ctx} lesson={l} index={i} count={reorder.order.length} moduleIndex={moduleIndex}
                                rowProps={reorder.rowProps(l.id, editable)} onMove={(by) => reorder.move(l.id, by)} />
                        );
                    })}
                </ul>
            )}
            {m.lessons.length === 0 && !drafting && <p className="py-1 text-[12px] text-mute">No lessons yet.</p>}
            {drafting && (
                <DraftRow kind="lesson" record={record} competencies={record.competencies} onDone={onDone}
                    className={cx('rounded-[8px] border border-dashed border-line bg-well px-2.5 py-2', m.lessons.length > 0 && 'mt-1')}
                    create={(title, outcomeIds) => send('academy:create_lesson', { moduleId: m.id, title, outcomeIds }).then(reload)} />
            )}
            {editable && (
                <div className="mt-1.5 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" aria-label={`Add a lesson to ${m.title}`} onClick={() => addLesson(m.id)}>
                        <i className="fa-solid fa-plus mr-1.5 text-[10px]" aria-hidden="true" />Add a lesson
                    </ActionButton>
                    {del}
                </div>
            )}
        </div>
    );
}

function LessonItem({ ctx, lesson: l, index, count, moduleIndex, rowProps, onMove }: {
    ctx: OutlineCtx; lesson: OutlineModule['lessons'][number]; index: number; count: number; moduleIndex: number;
    rowProps: RowProps; onMove: (by: -1 | 1) => void;
}) {
    const { record, byLesson, editable, reload, link: linkTo, linkRefusal, openLessons, toggleLesson, markDirty } = ctx;
    const send = useOutlineSend();
    const fieldSend = useFieldSend();
    const competencies = record.competencies;
    const names = new Map(competencies.map((c) => [c.id, c.title]));
    const teaches = byLesson.get(l.id) ?? [];
    const free = competencies.filter((c) => !teaches.includes(c.id));
    const open = editable && openLessons.has(l.id);
    const detailsId = `lesson-details-${l.id}`;
    const link = (outcomeId: number, linked: boolean) => linkTo(l.id, outcomeId, linked);
    const del = useRowDelete({ what: 'lesson', record, reload, remove: () => send('academy:delete_lesson', { lessonId: l.id }) });
    return (
        <li {...rowProps} data-testid="outline-lesson" data-lesson={l.id} hidden={del.gone}
            className={cx(rowGrid(editable), 'rounded-[8px] border border-line-2 bg-well px-2.5 py-2')}>
            {editable && <MoveControls name={l.title} index={index} count={count} onMove={onMove} className={AT.controls} />}
            <span className={cx(AT.main(editable), 'flex flex-col gap-1.5 pt-0.5')}>
                {editable
                    ? <InlineName label={`Name of lesson ${index + 1} in module ${moduleIndex + 1}`} record={l.id} value={l.title} className="text-[13px]"
                        send={(v) => fieldSend('lesson', l.id, 'title', v).then(reload)} />
                    : <span className="text-[13px] text-ink wrap-break-word">{l.title}</span>}
                <span className="flex flex-wrap items-center gap-1.5" data-testid="prepares-for">
                    {teaches.length === 0 && <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-warn" data-testid="lesson-unlinked">no competency</span>}
                    {teaches.map((cid) => (
                        <span key={cid} className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/[0.08] py-0.5 pl-2 pr-1 text-[11.5px] text-ink-2" data-testid="prepares-chip">
                            {names.get(cid) ?? 'A competency'}
                            {editable && (
                                <button type="button" aria-label={`Stop ${l.title} preparing for ${names.get(cid) ?? 'this competency'}`}
                                    className="grid size-4 place-items-center rounded-full text-faint hover:text-ink max-md:size-7" data-testid="unlink"
                                    onClick={() => link(cid, false)}>
                                    <i className="fa-solid fa-xmark text-[9px]" aria-hidden="true" />
                                </button>
                            )}
                        </span>
                    ))}
                    {editable && free.length > 0 && (
                        <select aria-label={`Add what ${l.title} prepares for`} value="" data-testid="link-add"
                            className="h-6 max-w-[11rem] rounded-full border border-dashed border-line bg-transparent px-2 text-[11.5px] text-mute max-md:h-9"
                            onChange={(e) => { const v = Number(e.target.value); if (v) link(v, true); }}>
                            <option value="">+ add</option>
                            {free.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                        </select>
                    )}
                </span>
                {editable && <Said words={linkRefusal(l.id)} testId="link-refusal" />}
            </span>
            <span className={cx(AT.side(editable), 'pt-1 font-mono text-[11px] tabular-nums text-faint')}>{l.minutes === null ? 'untimed' : `${l.minutes}m`}</span>
            {editable && <OpenChevron name={l.title} open={open} controls={detailsId} onToggle={() => toggleLesson(l.id)} />}
            {open && (
                <div id={detailsId} className={cx(AT.open, 'border-t border-line-2 pt-2.5')}
                    onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); toggleLesson(l.id); } }}>
                    <LessonDetails courseId={record.id} lesson={l} reload={reload} onDirty={markDirty} del={del.node} />
                </div>
            )}
        </li>
    );
}

// ── What it proves ────────────────────────────────────────────────────────────────────────────────────────────────

function ProvesCard({ record, covered, editable, reload }: {
    record: WorkspaceRecord; covered: ReadonlyMap<number, number>; editable: boolean; reload: () => void;
}) {
    const send = useOutlineSend();
    // Required flips paint at once over the read and go back on a refusal (the kit's usePendingAct); the order goes through it too.
    const pending = usePendingAct<boolean>({ slice: record, send });
    const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
    const [drafting, setDrafting] = useState(false);
    const list = record.competencies;
    const reorder = useReorder(list.map((c) => c.id), (orderedIds) => pending.act({ key: 'order-outcomes', paint: true, action: 'academy:reorder_outcomes', payload: { courseId: record.id, orderedIds }, reconcile: reload }).then((r) => r.ok));
    const byId = new Map(list.map((c) => [c.id, c]));
    const assessment = record.delivery === 'assessment';
    const dropDraft = useCallback(() => setDrafting(false), []);
    const flipRequired = (id: number, next: boolean) => {
        void pending.act({ key: `required-${id}`, paint: next, action: 'academy:update_outcome', payload: { outcomeId: id, required: next }, reconcile: reload });
    };
    return (
        <AcademyCard title="What it proves" icon="fa-award" aside={list.length.toLocaleString('en-GB')} data-testid="proves-card">
            <Said words={pending.refusals.get('order-outcomes')} testId="order-refusal" className="border-b border-line-2 px-4 py-2" />
            {list.length === 0 && !drafting && <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="proves-none">No competencies yet.</p>}
            {list.length > 0 && (
                <ol className="divide-y divide-line-2" aria-label="Competencies">
                    {reorder.order.map((id, i) => {
                        const c = byId.get(id);
                        if (!c) return null;
                        return (
                            <CompetencyItem key={c.id} competency={c} index={i} count={reorder.order.length} record={record} editable={editable} reload={reload}
                                covered={covered.get(c.id) ?? 0} assessment={assessment} open={editable && opened.has(c.id)}
                                onToggle={() => setOpened((s) => (s.has(c.id) ? without(s, c.id) : new Set(s).add(c.id)))}
                                required={pending.shown(`required-${c.id}`, c.required)} onRequired={(next) => flipRequired(c.id, next)}
                                refusal={pending.refusals.get(`required-${c.id}`)}
                                rowProps={reorder.rowProps(c.id, editable)} onMove={(by) => reorder.move(c.id, by)} />
                        );
                    })}
                </ol>
            )}
            {editable && drafting && (
                <div className={cx('px-4 py-3 md:pl-[5.25rem]', list.length > 0 && 'border-t border-line-2')}>
                    <DraftRow kind="competency" record={record} className="[&_input]:font-semibold" onDone={dropDraft}
                        create={(title) => send('academy:create_outcome', { courseId: record.id, title }).then(reload)} />
                </div>
            )}
            {editable && (
                <div className="border-t border-line-2 px-4 py-2.5">
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="add-competency" onClick={() => setDrafting(true)}>
                        <i className="fa-solid fa-plus mr-1.5 text-[10px]" aria-hidden="true" />Add a competency
                    </ActionButton>
                </div>
            )}
        </AcademyCard>
    );
}

function CompetencyItem({ competency: c, index, count, record, editable, reload, covered, assessment, open, onToggle, required, onRequired, refusal, rowProps, onMove }: {
    competency: Competency; index: number; count: number; record: WorkspaceRecord; editable: boolean; reload: () => void; covered: number; assessment: boolean;
    open: boolean; onToggle: () => void; required: boolean; onRequired: (next: boolean) => void; refusal: string | undefined;
    rowProps: RowProps; onMove: (by: -1 | 1) => void;
}) {
    const send = useOutlineSend();
    const fieldSend = useFieldSend();
    const detailsId = `competency-details-${c.id}`;
    const del = useRowDelete({ what: 'competency', consequence: 'Its verdicts go too.', record, reload, remove: () => send('academy:delete_outcome', { outcomeId: c.id }) });
    return (
        <li {...rowProps} className={cx(rowGrid(editable), 'px-4 py-3')} data-testid="competency" data-competency={c.id} hidden={del.gone}>
            {editable && <MoveControls name={c.title} index={index} count={count} onMove={onMove} className={AT.controls} />}
            <span className={cx(AT.main(editable), 'flex flex-col gap-1')}>
                <span className="flex flex-wrap items-start gap-2">
                    {editable
                        ? <InlineName label={`Name of competency ${index + 1}`} record={c.id} value={c.title} className="text-[13px] font-semibold"
                            send={(v) => fieldSend('competency', c.id, 'title', v).then(reload)} />
                        : <span className="text-[13px] font-semibold text-ink wrap-break-word">{c.title}</span>}
                    <span className={cx('mt-1 rounded-[4px] border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em]',
                        required ? 'border-accent/40 text-accent' : 'border-line text-mute')} data-testid="required-tag">{required ? 'Required' : 'Optional'}</span>
                </span>
                {c.description && !open && <span className="text-[12px] leading-relaxed text-mute wrap-break-word">{c.description}</span>}
                {!assessment && (
                    <span className={cx('font-mono text-[10.5px] uppercase tracking-[0.08em]', covered === 0 ? 'text-warn' : 'text-faint')} data-testid="coverage">
                        {coverageWords(covered)}
                    </span>
                )}
            </span>
            {editable && <OpenChevron name={c.title} open={open} controls={detailsId} onToggle={onToggle} />}
            {open && (
                <div id={detailsId} className={cx(AT.open, 'border-t border-line-2 pt-2.5')}
                    onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onToggle(); } }}>
                    <CompetencyDetails competency={c} required={required} onRequired={onRequired} refusal={refusal} reload={reload} del={del.node} />
                </div>
            )}
        </li>
    );
}
