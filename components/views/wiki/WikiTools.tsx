import React, { useRef, useState } from 'react';
import type { WikiExportBundle, WikiImportMode, WikiImportResult } from '../../../types';
import { useData } from '../../../contexts/DataContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, Modal, MonoLabel, refusalWords } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { HomeCardHead } from './WikiHomePage';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import PageBody from '../../shared/ui/surface/PageBody';

/**
 * The Wiki's Tools page: the wiki's copy out and in, moved here whole from the console's Data page (which keeps its count
 * and a link here). The page is a section of the Wiki's ModuleHeader for `wiki:edit_page` alone (lib/moduleNav.ts WIKI_NAV;
 * absent otherwise, never greyed). Export is `wiki:export_pages` (wiki:edit_page): bundle v2, the pages this member may
 * read, each with its template, level and caveats by code. Import is `wiki:import_pages`, drawn only for a holder of both.
 * An import adds and updates pages and never deletes one that is not in the file. The file is checked in the browser before
 * anything is sent; the server is the boundary.
 */
const grouped = (n: number): string => n.toLocaleString('en-GB');
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'org';

const MODES: ReadonlyArray<{ value: WikiImportMode; label: string; desc: string }> = [
    { value: 'skip', label: 'Keep pages that already exist', desc: 'A page with the same address is left alone. New pages are added.' },
    { value: 'overwrite', label: 'Replace pages that already exist', desc: 'A page with the same address is replaced by the one in the file.' },
    { value: 'new', label: 'Add everything as new pages', desc: 'Every page in the file becomes a new page.' },
];

function validateBundle(raw: unknown): WikiExportBundle | string {
    if (!raw || typeof raw !== 'object') return 'That file is not a wiki export.';
    const r = raw as { version?: unknown; pages?: unknown };
    if (r.version !== 1 && r.version !== 2) return 'That export is from a version this wiki does not read.';
    if (!Array.isArray(r.pages)) return 'That file has no pages in it.';
    for (const p of r.pages) {
        if (!p || typeof p !== 'object') return 'A page in that file is not readable.';
        const page = p as { id?: unknown; title?: unknown; slug?: unknown };
        if (typeof page.id !== 'string' || typeof page.title !== 'string' || typeof page.slug !== 'string') return 'A page in that file is missing its title or address.';
    }
    return raw as WikiExportBundle;
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction, refreshWiki } = useData();
    const { addToast, confirm } = useNotification();
    const fileRef = useRef<HTMLInputElement>(null);
    const [bundle, setBundle] = useState<WikiExportBundle | null>(null);
    const [fileName, setFileName] = useState('');
    const [problem, setProblem] = useState<string | null>(null);
    const [mode, setMode] = useState<WikiImportMode>('skip');
    const [withHome, setWithHome] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setProblem(null);
        setBundle(null);
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const out = validateBundle(JSON.parse(String(reader.result ?? '')));
                if (typeof out === 'string') setProblem(out);
                else { setBundle(out); setFileName(file.name); }
            } catch {
                setProblem('That file is not JSON.');
            }
        };
        reader.onerror = () => setProblem('That file could not be read.');
        reader.readAsText(file);
    };

    const run = async () => {
        if (!bundle || busy) return;
        if (mode === 'overwrite') {
            const ok = await confirm({
                title: 'Replace existing pages?',
                message: `Pages in the file replace the pages with the same address. ${grouped(bundle.pages.length)} pages are in the file.`,
                confirmText: 'Replace',
                variant: 'danger',
            });
            if (!ok) return;
        }
        setBusy(true);
        setRefusal(null);
        try {
            const result = await rpcAction('wiki:import_pages', { bundle, mode, importHomeConfig: withHome }) as WikiImportResult;
            await refreshWiki();
            const counts = `${grouped(result.inserted)} added, ${grouped(result.updated)} updated, ${grouped(result.skipped)} left alone.`;
            const meanwhile = result.changedMeanwhile ? ` ${grouped(result.changedMeanwhile)} changed classification while the import ran and were left as they were.` : '';
            const home = result.homeConfigApplied === false ? ' The wiki home layout could not be applied and was left as it was.' : '';
            addToast('Wiki imported', null, '', {
                variant: meanwhile || home ? 'warning' : 'success',
                description: `${counts}${meanwhile}${home}`,
            });
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'The import did not run. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="Import a wiki export"
            consequence="An import adds and updates pages. Pages not in the file are kept."
            busy={busy}
            refusal={refusal}
            dirty={bundle !== null}
            confirmDiscard={discardQuestion}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton variant="primary" onClick={() => { void run(); }} disabled={bundle === null} loading={busy}>Import</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <input ref={fileRef} type="file" accept="application/json,.json" className="sr-only" onChange={pick} aria-label="Wiki export file" />
                <div className="flex flex-wrap items-center gap-3">
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => fileRef.current?.click()} icon={<i className="fa-solid fa-folder-open text-[11px]" aria-hidden="true" />}>
                        {bundle ? 'Choose another file' : 'Choose a file'}
                    </ActionButton>
                    {bundle && <span className="text-[12.5px] text-ink-2 truncate">{fileName}</span>}
                </div>
                {problem !== null && <p role="alert" className="text-[12.5px] text-risk">{problem}</p>}
                {bundle && (
                    <>
                        <p className="text-[12.5px] text-mute">
                            {`${grouped(bundle.pages.length)} pages${bundle.sourceOrg?.name ? ` from ${bundle.sourceOrg.name}` : ''}. Each keeps its level and caveats; who wrote each page is not carried over.`}
                        </p>
                        <fieldset className="flex flex-col gap-2">
                            {/* A group label inside the dialog, not a card header: quiet. */}
                            <legend className="mb-1"><MonoLabel size="xs" tone="faint">When a page already exists</MonoLabel></legend>
                            {MODES.map((m) => (
                                <label key={m.value} className={cx('flex items-start gap-3 rounded-lg border px-3 py-2.5 cursor-pointer', mode === m.value ? 'border-accent-line bg-accent-soft' : 'border-line hover:border-line-strong')}>
                                    <input type="radio" name="wiki-import-mode" value={m.value} checked={mode === m.value} onChange={() => setMode(m.value)} className="mt-1 accent-current" />
                                    <span>
                                        <span className="block text-[13px] font-semibold text-ink">{m.label}</span>
                                        <span className="block text-[12px] text-mute">{m.desc}</span>
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                        {bundle.wikiHomeConfig && (
                            <label className="flex items-start gap-3 cursor-pointer">
                                <input type="checkbox" checked={withHome} onChange={(e) => setWithHome(e.target.checked)} className="mt-1" />
                                <span className="text-[13px] text-ink-2">Also replace the wiki home layout with the one in the file</span>
                            </label>
                        )}
                    </>
                )}
            </div>
        </Modal>
    );
}

export interface WikiToolsProps {
    /** The count of pages this member may read, in words ("64 pages"), or null while the tree is unread. */
    pagesWords: string | null;
    /** wiki:edit_page: the export (the page itself is drawn only for it). */
    canExport: boolean;
    /** wiki:add_page AND wiki:edit_page: the import. */
    canImport: boolean;
}

const CARD = 'min-w-0 overflow-hidden rounded-[11px] border border-line bg-panel';

export default function WikiTools({ pagesWords, canExport, canImport }: WikiToolsProps) {
    const { rpcAction } = useData();
    const { brandingConfig } = useConfig();
    const { addToast } = useNotification();
    const [exporting, setExporting] = useState(false);
    const [importing, setImporting] = useState(false);

    const exportWiki = async () => {
        setExporting(true);
        try {
            const result = await rpcAction('wiki:export_pages', {}) as WikiExportBundle;
            const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `wiki-export-${slugify(brandingConfig?.name || result.sourceOrg?.name || 'wiki')}-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
            addToast('Wiki exported', null, '', { variant: 'success', description: `${grouped(result.pages.length)} pages.` });
        } catch (err) {
            addToast('The export did not run', null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setExporting(false);
        }
    };

    return (
        <PageBody width="read" gutter={false} className="@container flex flex-col gap-3.5" data-testid="wiki-tools">
            <div className="grid gap-3.5 @2xl:grid-cols-2">
                {canExport && (
                    <section aria-label="Export" className={CARD} data-wiki-tool="export">
                        <HomeCardHead icon="fa-file-export" label="Export" />
                        <div className="flex flex-col gap-3 px-3.5 py-3.5">
                            <p className="m-0 text-[13px] leading-[1.55] text-ink-2">
                                {pagesWords ? `The ${pagesWords} you can read, ` : 'The pages you can read, '}
                                as one JSON file: each with its words, place, template, level and caveats, and the wiki home as you see it.
                            </p>
                            <div>
                                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-download" aria-hidden="true" />} onClick={() => { void exportWiki(); }} loading={exporting}>
                                    Export
                                </ActionButton>
                            </div>
                        </div>
                    </section>
                )}
                {canImport && (
                    <section aria-label="Import" className={CARD} data-wiki-tool="import">
                        <HomeCardHead icon="fa-file-import" label="Import" />
                        <div className="flex flex-col gap-3 px-3.5 py-3.5">
                            <p className="m-0 text-[13px] leading-[1.55] text-ink-2">
                                Bring in a wiki export. An import adds and updates pages; pages not in the file are kept. You must hold every caveat the file names. An export from before 16.0 still imports, its pages as plain pages.
                            </p>
                            <div>
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-upload" aria-hidden="true" />} onClick={() => setImporting(true)}>
                                    Import
                                </ActionButton>
                            </div>
                        </div>
                    </section>
                )}
            </div>
            {importing && <ImportDialog onClose={() => setImporting(false)} />}
        </PageBody>
    );
}
