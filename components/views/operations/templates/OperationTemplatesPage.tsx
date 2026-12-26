import React, { useMemo, useRef, useState } from 'react';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useOperationsRead } from '../../../../hooks/useOperationsRead';
import type { OperationTemplate, OperationTemplatePayload } from '../../../../types';
import { ActionButton, Banner, Field, PageBar, Provenance, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { isKnownComplete, listProvenance } from '../../../../lib/listMeta';
import { templateCountOf } from './templateCount';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import PageBody from '../../../shared/ui/surface/PageBody';
import { cx } from '../../../shared/ui/surface/cx';
import { RowRefusal } from '../plan/inPlace';

const STAT = 'rounded-sm border border-line bg-well px-1.5 py-0.5 font-mono text-[10.5px] text-mute';
const ROW_ACTION = 'rounded-md p-2 text-dim transition-colors duration-150 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/**
 * Counts a payload's structure for the row's stats. A template also carries the order's ROE, its comms plan and its
 * elements; the create page pre-fills all of them (template first).
 */
function countTemplate(p: OperationTemplatePayload): { phases: number; tasks: number; milestones: number; seats: number; nets: number; roe: boolean } {
    const phases = p.phases?.length || 0;
    let tasks = 0;
    let milestones = 0;
    for (const ph of p.phases || []) {
        tasks += ph.tasks?.length || 0;
        milestones += ph.milestones?.length || 0;
    }
    // An element with no named seats is one seat (the server's own count).
    const seats = (p.elements ?? []).reduce((n, e) => n + Math.max(1, e.seats?.length ?? 0), 0);
    return { phases, tasks, milestones, seats, nets: p.commsPlan?.length ?? 0, roe: !!p.roe };
}

/**
 * The operation templates as a page of the Operations module. Reusable plans: phases, tasks, milestones, seats, nets and ROE.
 * Anyone who reads operations reads and exports them; who may create operations imports, renames and deletes, each asked or
 * said in its row. None is "No templates yet." only once the list has landed.
 */
export default function OperationTemplatesPage() {
    const { operationTemplates, operationTemplatesRead, operationTemplatesMeta, deleteOperationTemplate, importOperationTemplate, updateOperationTemplate } = useOperations();
    const { hasPermission } = useAuth();
    const { setActiveView } = useNavActions();
    const canManage = hasPermission('operations:create');
    const read = useOperationsRead({ ask: true });
    const listed = operationTemplatesRead === 'ok' || operationTemplates.length > 0;
    const failed = !listed && (operationTemplatesRead === 'failed' || read.state === 'unavailable');
    const [search, setSearch] = useState('');
    const [importOpen, setImportOpen] = useState(false);
    const [importName, setImportName] = useState('');
    const [importDescription, setImportDescription] = useState('');
    const [importJson, setImportJson] = useState('');
    const [importing, setImporting] = useState(false);
    const [importRefusal, setImportRefusal] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const filtered = useMemo(() => {
        const term = search.trim().toLowerCase();
        const sorted = [...operationTemplates].sort((a, b) => a.name.localeCompare(b.name));
        if (!term) return sorted;
        return sorted.filter((t) => t.name.toLowerCase().includes(term) || (t.description || '').toLowerCase().includes(term));
    }, [operationTemplates, search]);
    // The list is read to a cap; past it the count is "N+", the page says so, and a search that found none says among
    // which.
    const complete = isKnownComplete(operationTemplatesMeta);
    const provenance = listProvenance(operationTemplatesMeta, { what: 'templates', remedy: '' });

    const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setImportRefusal(null);
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed: unknown = JSON.parse(String(reader.result || ''));
                const shape = parsed as { phases?: unknown; payload?: unknown; name?: unknown; description?: unknown } | null;
                // Either { name, description, payload } (the export's shape) or a bare payload { phases: [...] }.
                if (shape && typeof shape === 'object' && Array.isArray(shape.phases)) {
                    setImportJson(JSON.stringify(shape, null, 2));
                    if (!importName) setImportName(file.name.replace(/\.json$/i, ''));
                } else if (shape && typeof shape === 'object' && shape.payload) {
                    setImportJson(JSON.stringify(shape.payload, null, 2));
                    if (!importName && typeof shape.name === 'string') setImportName(shape.name);
                    if (!importDescription && typeof shape.description === 'string') setImportDescription(shape.description);
                } else {
                    throw new Error('That file is not a template: it needs a "phases" list or a "payload".');
                }
            } catch (err) {
                setImportRefusal(refusalWords(err, 'Could not read the file as JSON.'));
            }
        };
        reader.readAsText(file);
        e.target.value = '';
    };

    const handleImport = async () => {
        setImportRefusal(null);
        if (!importName.trim()) { setImportRefusal('Give the template a name before importing.'); return; }
        let parsed: { phases?: unknown; payload?: OperationTemplatePayload } & Partial<OperationTemplatePayload>;
        try {
            parsed = JSON.parse(importJson);
        } catch {
            setImportRefusal('The pasted text is not valid JSON.');
            return;
        }
        const payload = (parsed?.phases ? parsed : parsed?.payload) as OperationTemplatePayload | undefined;
        if (!payload || !Array.isArray(payload.phases)) {
            setImportRefusal('The JSON needs a "phases" list (or a "payload" that has one).');
            return;
        }
        setImporting(true);
        try {
            await importOperationTemplate({ name: importName.trim(), description: importDescription.trim() || undefined, payload });
            // The new row in the list is the answer: no toast.
            setImportOpen(false);
            setImportName('');
            setImportDescription('');
            setImportJson('');
        } catch (err) {
            setImportRefusal(refusalWords(err, 'Could not import the template.'));
        } finally {
            setImporting(false);
        }
    };

    return (
        <div className="flex h-full flex-col bg-ground" data-testid="operation-templates">
            <PageBar
                icon="fa-sitemap"
                crumbs={[{ label: 'Operations', onClick: () => setActiveView('operations'), hideNarrow: true }, { label: 'Templates' }]}
                meta={operationTemplates.length > 0 ? `${templateCountOf(operationTemplates.length, operationTemplatesMeta)} template${operationTemplates.length === 1 && complete ? '' : 's'}` : undefined}
                pageGutter
            />
            <div className="min-h-0 flex-1 overflow-y-auto">
                <PageBody className="flex flex-col gap-4 py-5">
                    <div className="flex flex-wrap items-center gap-3">
                        <div className="relative min-w-[200px] flex-1">
                            <i className="fa-solid fa-search pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-dim" aria-hidden="true" />
                            <TextInput type="search" placeholder="Search templates" aria-label="Search templates" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
                        </div>
                        {canManage && (
                            <>
                                <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={handleFilePick} className="hidden" aria-hidden="true" tabIndex={-1} />
                                <ActionButton variant="ghost" size="sm" onClick={() => { fileInputRef.current?.click(); setImportOpen(true); }} icon={<i className="fa-solid fa-file-arrow-up" aria-hidden="true" />}>
                                    Pick JSON
                                </ActionButton>
                                <ActionButton variant={importOpen ? 'ghost' : 'primary'} size="sm" onClick={() => { setImportOpen((o) => !o); setImportRefusal(null); }} aria-expanded={importOpen}
                                    icon={<i className={`fa-solid ${importOpen ? 'fa-xmark' : 'fa-plus'}`} aria-hidden="true" />}>
                                    {importOpen ? 'Cancel import' : 'Import template'}
                                </ActionButton>
                            </>
                        )}
                    </div>

                    {importOpen && canManage && (
                        <section className="flex flex-col gap-3 rounded-[13px] border border-line bg-panel p-4" aria-labelledby="tpl-import-head" data-testid="template-import">
                            <h2 id="tpl-import-head" className="text-[14px] font-semibold text-accent">Import a template</h2>
                            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                <Field label="Template name" required>
                                    <TextInput value={importName} onChange={(e) => setImportName(e.target.value)} placeholder="Standard patrol" autoComplete="off" />
                                </Field>
                                <Field label="Description" hint="Optional">
                                    <TextInput value={importDescription} onChange={(e) => setImportDescription(e.target.value)} placeholder="Short summary" autoComplete="off" />
                                </Field>
                            </div>
                            <Field label="Payload JSON" hint="The server checks the structure and refuses an invalid template in words.">
                                <TextArea value={importJson} onChange={(e) => setImportJson(e.target.value)} rows={8} spellCheck={false}
                                    placeholder='Paste an exported template, or a payload like { "phases": [ ... ] }' className="resize-y font-mono text-[12px]" />
                            </Field>
                            <div className="flex flex-wrap items-center justify-end gap-3">
                                <RowRefusal words={importRefusal} className="mr-auto" />
                                <ActionButton size="sm" onClick={() => { void handleImport(); }} loading={importing} icon={<i className="fa-solid fa-check" aria-hidden="true" />}>
                                    Import
                                </ActionButton>
                            </div>
                        </section>
                    )}

                    {failed ? (
                        <Banner tone="risk" variant="boxed" data-testid="templates-failed"
                            title={<>Couldn&apos;t read the templates.</>}
                            action={<ActionButton variant="ghost" size="sm" loading={read.state === 'loading'} onClick={read.retry}>Try again</ActionButton>} />
                    ) : !listed ? (
                        <div role="status" aria-label="Loading the templates" className="flex flex-col gap-2">
                            {['first', 'second', 'third'].map((key) => <span key={key} aria-hidden="true" className="block h-[62px] animate-pulse rounded-[13px] border border-line bg-well" />)}
                        </div>
                    ) : filtered.length === 0 ? (
                        <div className="flex flex-col items-center justify-center rounded-[13px] border border-dashed border-line-strong py-12 text-center">
                            <i className="fa-solid fa-clipboard-list mb-3 text-3xl text-dim" aria-hidden="true" />
                            <p className="text-[13px] text-mute">{operationTemplates.length === 0 ? 'No templates yet.' : complete ? 'No templates match your search.' : 'None of the templates read matches your search.'}</p>
                            {operationTemplates.length === 0 && canManage && (
                                <p className="mt-2 max-w-md text-[12px] text-dim">Save an operation as a template from its Administer, or import one from JSON.</p>
                            )}
                        </div>
                    ) : (
                        <>
                        {provenance && <Provenance {...provenance} />}
                        <ul className="flex flex-col gap-2" aria-label="Templates">
                            {filtered.map((tpl) => (
                                <TemplateRow key={tpl.id} tpl={tpl} canManage={canManage} onRename={updateOperationTemplate} onDelete={deleteOperationTemplate} />
                            ))}
                        </ul>
                        </>
                    )}
                </PageBody>
            </div>
        </div>
    );
}

/**
 * One template: export it; rename it in its row (a name and a line, saved together, seeded from the row as it reads when Rename
 * is pressed); delete it, asked in the row.
 */
function TemplateRow({ tpl, canManage, onRename, onDelete }: {
    tpl: OperationTemplate;
    canManage: boolean;
    onRename: (id: number, patch: { name: string; description?: string }) => Promise<unknown>;
    onDelete: (id: number) => Promise<unknown>;
}) {
    const [mode, setMode] = useState<'read' | 'rename' | 'delete'>('read');
    const [name, setName] = useState(tpl.name);
    const [description, setDescription] = useState(tpl.description || '');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const stats = countTemplate(tpl.payload);

    const exportIt = () => {
        // Identifiers and timestamps are left out, so the file is portable across orgs.
        const blob = new Blob([JSON.stringify({ name: tpl.name, description: tpl.description || '', payload: tpl.payload }, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `operation-template-${tpl.name.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };
    const rename = async () => {
        if (!name.trim()) { setRefusal('Give the template a name.'); return; }
        setBusy(true);
        setRefusal(null);
        try {
            await onRename(tpl.id, { name: name.trim(), description: description.trim() || undefined });
            setMode('read');
        } catch (err) {
            setRefusal(refusalWords(err, 'Could not save the template.'));
        } finally {
            setBusy(false);
        }
    };
    const remove = async () => {
        setBusy(true);
        setRefusal(null);
        try {
            await onDelete(tpl.id);
        } catch (err) {
            setRefusal(refusalWords(err, 'Could not delete the template.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <li className="group rounded-[13px] border border-line bg-panel p-4 transition-colors duration-150 hover:border-line-strong" data-testid="template-row">
            {mode === 'rename' ? (
                <div className="flex flex-col gap-3">
                    <Field label="Name" required>
                        <TextInput value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus />
                    </Field>
                    <Field label="Description" hint="Optional">
                        <TextInput value={description} onChange={(e) => setDescription(e.target.value)} autoComplete="off" />
                    </Field>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <RowRefusal words={refusal} className="mr-auto" />
                        <ActionButton variant="ghost" size="sm" disabled={busy} onClick={() => { setMode('read'); setRefusal(null); setName(tpl.name); setDescription(tpl.description || ''); }}>Cancel</ActionButton>
                        <ActionButton size="sm" onClick={() => { void rename(); }} loading={busy}>Save</ActionButton>
                    </div>
                </div>
            ) : (
                <>
                    <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13px] font-semibold text-ink">{tpl.name}</span>
                                <span className={STAT}>{stats.phases}p · {stats.tasks}t · {stats.milestones}m</span>
                                {(stats.seats > 0 || stats.nets > 0 || stats.roe) && (
                                    <span className={STAT}>
                                        {[stats.seats ? `${stats.seats} seat${stats.seats === 1 ? '' : 's'}` : null, stats.nets ? `${stats.nets} net${stats.nets === 1 ? '' : 's'}` : null, stats.roe ? 'ROE' : null].filter(Boolean).join(' · ')}
                                    </span>
                                )}
                            </div>
                            {tpl.description && <p className="mt-1 text-[12.5px] text-ink-2">{tpl.description}</p>}
                            <p className="mt-1.5 text-[11.5px] text-mute">
                                {tpl.createdByName ? `By ${tpl.createdByName}` : 'Unknown author'} · {new Date(tpl.createdAt).toLocaleDateString('en-GB')}
                            </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                            <button type="button" onClick={exportIt} className={ROW_ACTION} title="Export as JSON" aria-label={`Export ${tpl.name} as JSON`}>
                                <i className="fa-solid fa-file-arrow-down text-[12px]" aria-hidden="true" />
                            </button>
                            {canManage && mode === 'read' && (
                                <>
                                    <button type="button" onClick={() => { setName(tpl.name); setDescription(tpl.description || ''); setMode('rename'); setRefusal(null); }} className={ROW_ACTION} title="Rename" aria-label={`Rename ${tpl.name}`}>
                                        <i className="fa-solid fa-pen-to-square text-[12px]" aria-hidden="true" />
                                    </button>
                                    <button type="button" onClick={() => { setMode('delete'); setRefusal(null); }} className={cx(ROW_ACTION, 'hover:text-risk')} title="Delete" aria-label={`Delete ${tpl.name}`}>
                                        <i className="fa-solid fa-trash text-[12px]" aria-hidden="true" />
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                    {mode === 'delete' && (
                        <InlineAsk className="mt-3" question={`Delete ${tpl.name}?`} consequence="Operations made from it are not changed." confirmLabel="Delete"
                            busy={busy} refusal={refusal} onConfirm={() => { void remove(); }} onKeep={() => { setMode('read'); setRefusal(null); }} />
                    )}
                </>
            )}
        </li>
    );
}
