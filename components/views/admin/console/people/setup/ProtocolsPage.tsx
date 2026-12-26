import React, { useCallback, useState } from 'react';
import { useFormatDate } from '../../../../../../contexts/AuthContext';
import { useData } from '../../../../../../contexts/DataContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import { ActionButton, Field, MonoLabel, TextArea, TextInput } from '../../../../../shared/ui';
import { cx } from '../../../../../shared/ui/surface/cx';
import ConsolePage from '../../shell/ConsolePage';
import { useConsoleAddress } from '../../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../../registry/types';
import { STALE_PROTOCOL_WORDS, setupCode, setupWords, type PeopleSetup, type SetupProtocol } from './setupModel';
import { MoveButtons, ReorderHint, SetupBody, SetupFailed, SetupSection } from './SetupParts';
import { ROW_CLASS, usePeopleSetup, useReorder } from './setupHooks';

/**
 * Admin Console › People › Interview protocols (it replaced People Ops' v15 Interview templates tab): the question sets an
 * interview is run from. A protocol opens as the page's `item` (`?view=admin&page=people.protocols&item=4`, `item=new` for a
 * new one), so Back returns to the list.
 *
 * The writers are hr:admin's (`hr:create_template`, `hr:update_template`, `hr:delete_template`, lib/db/hr.ts): a kept
 * question keeps its id (its answers stay with it); removing an answered question and deleting a protocol an interview
 * uses are refused in words; a save or a delete is a compare-and-set on the protocol's `updated_at` (409 STALE_PROTOCOL
 * drops the draft, reads again and says so).
 */
/** lib/db/hr.ts PROTOCOL_*_MAX, restated (the client does not import the server's module). */
const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;
const QUESTION_MAX = 500;
const QUESTIONS_MAX = 50;

export default function ProtocolsPage({ page, item }: ConsolePageRenderProps) {
    const setup = usePeopleSetup();
    const { setItem } = useConsoleAddress();
    return (
        <ConsolePage
            page={page}
            explainer="The questions an interview is run from. Every interviewer answers the same ones."
            barActions={item === null ? (
                <ActionButton size="sm" onClick={() => setItem('new')} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">New protocol</ActionButton>
            ) : undefined}
        >
            <SetupBody setup={setup}>{(data) => <Protocols data={data} item={item} reload={setup.retry} />}</SetupBody>
        </ConsolePage>
    );
}

function Protocols({ data, item, reload }: { data: PeopleSetup; item: string | null; reload: () => Promise<void> }) {
    const { setItem } = useConsoleAddress();
    const fmt = useFormatDate();
    const editingId = item !== null && /^[1-9][0-9]{0,9}$/.test(item) ? Number(item) : null;
    const editing = editingId === null ? null : data.protocols.find((p) => p.id === editingId) ?? null;
    if (item === 'new') return <ProtocolEditor key="new" protocol={null} reload={reload} onDone={(id) => setItem(id === null ? null : String(id))} />;
    if (editing) return <ProtocolEditor key={`p${editing.id}:${editing.updatedAt}`} protocol={editing} reload={reload} onDone={() => setItem(null)} />;
    return (
        <div className="flex flex-col gap-3" data-testid="console-protocols">
            {editingId !== null && <p role="status" className="text-[13px] text-mute">That protocol isn’t here any more.</p>}
            {data.protocols.length === 0 ? (
                <p className="rounded-[13px] border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-mute">No protocols yet. Make the first with New protocol.</p>
            ) : (
                <ul className="flex flex-col divide-y divide-line-2 rounded-[13px] border border-line bg-panel" aria-label="Interview protocols">
                    {data.protocols.map((p) => (
                        <li key={p.id}>
                            <button
                                type="button"
                                onClick={() => setItem(String(p.id))}
                                className="flex w-full min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                data-protocol={p.id}
                            >
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[14px] font-semibold text-ink">{p.name}</span>
                                    {p.description && <span className="block truncate text-[12.5px] text-mute">{p.description}</span>}
                                </span>
                                <MonoLabel size="xs" tone="faint" className="tabular-nums">{`${p.questions.length} ${p.questions.length === 1 ? 'question' : 'questions'} · changed ${fmt(p.updatedAt)}`}</MonoLabel>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

interface QuestionDraft { key: string; id: number | null; text: string }
let newQuestionSeq = 0;

function ProtocolEditor({ protocol, reload, onDone }: { protocol: SetupProtocol | null; reload: () => Promise<void>; onDone: (createdId: number | null) => void }) {
    const { rpcAction } = useData();
    const { confirm, addToast } = useNotification();
    const [name, setName] = useState(protocol?.name ?? '');
    const [description, setDescription] = useState(protocol?.description ?? '');
    const [questions, setQuestions] = useState<QuestionDraft[]>(() => (protocol?.questions ?? []).map((q) => ({ key: `q${q.id}`, id: q.id, text: q.text })));
    const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
    const [failed, setFailed] = useState<string | null>(null);

    const move = useCallback((key: string, step: -1 | 1) => {
        setQuestions((list) => {
            const at = list.findIndex((q) => q.key === key);
            const to = at + step;
            if (at < 0 || to < 0 || to >= list.length) return list;
            const next = [...list];
            const [q] = next.splice(at, 1);
            next.splice(to, 0, q);
            return next;
        });
    }, []);
    const drop = useCallback((from: string, to: string) => {
        setQuestions((list) => {
            const a = list.findIndex((q) => q.key === from);
            const b = list.findIndex((q) => q.key === to);
            if (a < 0 || b < 0) return list;
            const next = [...list];
            const [q] = next.splice(a, 1);
            next.splice(b, 0, q);
            return next;
        });
    }, []);
    const keyOf = useCallback((q: QuestionDraft) => q.key, []);
    const { rowProps } = useReorder(keyOf, move, drop);

    const problem = name.trim() === '' || name.trim().length > NAME_MAX ? `Give the protocol a name of up to ${NAME_MAX} characters.`
        : questions.some((q) => q.text.trim() === '' || q.text.trim().length > QUESTION_MAX) ? `Write each question in up to ${QUESTION_MAX} characters.`
            : null;

    const refused = async (err: unknown, fallback: string) => {
        if (setupCode(err) === 'STALE_PROTOCOL') {
            await reload();
            setFailed(STALE_PROTOCOL_WORDS);
        } else {
            setFailed(setupWords(err, fallback));
        }
    };
    const save = async () => {
        if (problem) { setFailed(problem); return; }
        setBusy('save');
        setFailed(null);
        const fields = {
            name: name.trim(),
            description: description.trim(),
            questions: questions.map((q) => ({ ...(q.id !== null ? { id: q.id } : {}), text: q.text.trim() })),
        };
        try {
            if (protocol) {
                await rpcAction('hr:update_template', { id: protocol.id, ...fields, baseVersion: protocol.updatedAt });
                addToast(`Saved ${fields.name}`, null, '', { variant: 'success' });
                await reload();
                onDone(null);
            } else {
                const created = await rpcAction('hr:create_template', fields);
                addToast(`Created ${fields.name}`, null, '', { variant: 'success' });
                await reload();
                const id = (created as { id?: unknown } | null)?.id;
                onDone(typeof id === 'number' && Number.isSafeInteger(id) ? id : null);
            }
        } catch (err) {
            await refused(err, 'The protocol was not saved. Try again.');
        } finally {
            setBusy(null);
        }
    };
    const remove = async () => {
        if (!protocol) return;
        const ok = await confirm({ title: `Delete ${protocol.name}?`, message: 'Its questions go with it. A protocol an interview uses stays.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        setBusy('delete');
        setFailed(null);
        try {
            await rpcAction('hr:delete_template', { id: protocol.id, baseVersion: protocol.updatedAt });
            addToast(`Deleted ${protocol.name}`, null, '', { variant: 'success' });
            await reload();
            onDone(null);
        } catch (err) {
            // 409 PROTOCOL_IN_USE: "Interviews use this protocol, so it stays. Make a new one instead."
            await refused(err, 'The protocol was not deleted. Try again.');
        } finally {
            setBusy(null);
        }
    };

    return (
        <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void save(); }} aria-label={protocol ? `Editing ${protocol.name}` : 'New protocol'} data-testid="protocol-editor">
            <SetupSection title={protocol ? protocol.name : 'New protocol'}>
                <Field label="Name" required>
                    <TextInput value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(e) => setName(e.target.value)} />
                </Field>
                <Field label="Description">
                    <TextArea value={description} maxLength={DESCRIPTION_MAX} rows={2} onChange={(e) => setDescription(e.target.value)} />
                </Field>
                <Field label="Questions" control={false} hint="A question with answers can’t be removed; a kept question keeps them.">
                    <ol className="flex flex-col gap-2" aria-label="Questions">
                        {questions.map((q, i) => {
                            const props = rowProps(q, true);
                            return (
                                <li key={q.key} {...props} aria-label={`Question ${i + 1}`} className={ROW_CLASS(!!props['data-dragging'])}>
                                    <span className="flex w-8 items-center gap-1.5 self-start pt-2 font-mono text-[12px] tabular-nums text-faint">
                                        <i className="fa-solid fa-grip-vertical cursor-grab text-[10px]" aria-hidden="true" />
                                        {i + 1}
                                    </span>
                                    <span className="min-w-[12rem] flex-1">
                                        <TextArea aria-label={`Question ${i + 1}`} rows={2} maxLength={QUESTION_MAX} value={q.text} onChange={(e) => setQuestions((list) => list.map((x) => (x.key === q.key ? { ...x, text: e.target.value } : x)))} />
                                    </span>
                                    <span className="ml-auto flex items-center self-start">
                                        <MoveButtons name={`question ${i + 1}`} canUp={i > 0} canDown={i < questions.length - 1} onMove={(step) => move(q.key, step)} />
                                        <button
                                            type="button"
                                            aria-label={`Remove question ${i + 1}`}
                                            onClick={() => setQuestions((list) => list.filter((x) => x.key !== q.key))}
                                            className="inline-flex size-8 max-md:size-11 items-center justify-center rounded-md text-faint hover:bg-ghost hover:text-risk outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                        >
                                            <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                        </button>
                                    </span>
                                </li>
                            );
                        })}
                    </ol>
                </Field>
                <div className="flex flex-wrap items-center gap-3">
                    {questions.length < QUESTIONS_MAX && (
                        <ActionButton
                            variant="ghost"
                            size="sm"
                            icon={<i className="fa-solid fa-plus text-[10px]" />}
                            className="max-md:min-h-11"
                            onClick={() => { newQuestionSeq += 1; setQuestions((list) => [...list, { key: `new-${newQuestionSeq}`, id: null, text: '' }]); }}
                        >
                            Add a question
                        </ActionButton>
                    )}
                    {questions.length > 1 && <ReorderHint what="a question" />}
                </div>
                <SetupFailed words={failed} />
                <div className={cx('flex flex-wrap items-center gap-2 border-t border-line-2 pt-4')}>
                    <ActionButton type="submit" loading={busy === 'save'} disabled={busy !== null} className="max-md:min-h-11">{protocol ? 'Save protocol' : 'Create protocol'}</ActionButton>
                    <ActionButton variant="ghost" onClick={() => onDone(null)} disabled={busy !== null} className="max-md:min-h-11">Cancel</ActionButton>
                    <span className="flex-1" />
                    {protocol && <ActionButton variant="danger" size="sm" loading={busy === 'delete'} disabled={busy !== null} onClick={() => { void remove(); }} className="max-md:min-h-11">Delete protocol</ActionButton>}
                </div>
            </SetupSection>
        </form>
    );
}
