import React, { useCallback, useRef, useState } from 'react';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useData } from '../../../../contexts/DataContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useWarehouse } from '../../../../contexts/WarehouseContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Modal, SkeletonRows, TabStrip, refusalWords } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';

interface WhCatalogImportExportModalProps {
    isOpen: boolean;
    onClose: () => void;
    /** Optional callback fired after a successful import (e.g. parent re-fetch). */
    onImported?: () => void;
}

interface ExportItem {
    name: string;
    category: string;
    qualityLabel: string | null;
    unit: string;
    description: string | null;
    archived: boolean;
}

interface ExportPage {
    items: ExportItem[];
    total: number;
    nextOffset: number | null;
    filename?: string;
    version?: 1;
    exportedAt?: string;
    organizationId?: string;
}

interface PreviewResult {
    newCount: number;
    updateCount: number;
    skipCount: number;
    conflicts: Array<{
        name: string;
        qualityLabel: string | null;
        changes: Record<string, { from: any; to: any }>;
    }>;
    invalid: Array<{ index: number; name?: string; reason: string }>;
    total: number;
}

interface ImportProgress {
    processed: number;
    total: number;
    inserted: number;
    updated: number;
    errors: Array<{ index: number; name?: string; reason: string }>;
}

interface ExportProgress {
    fetched: number;
    total: number;
}

const EXPORT_PAGE_SIZE = 200;
// Client-side import batch. Server clamps to MAX_WAREHOUSE_IMPORT_BATCH_SIZE (100).
const IMPORT_BATCH_SIZE = 50;

const WhCatalogImportExportModal: React.FC<WhCatalogImportExportModalProps> = ({ isOpen, onClose, onImported }) => {
    const { rpcAction } = useData();
    const { brandingConfig } = useConfig();
    const { refreshWarehouse } = useWarehouse();
    const { currentUser, hasPermission } = useAuth();
    const { addToast } = useNotification();

    const canImport = hasPermission('warehouse:admin');

    const [tab, setTab] = useState<'export' | 'import'>('export');
    const fileInputRef = useRef<HTMLInputElement>(null);

    // Export state
    const [exporting, setExporting] = useState(false);
    const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
    const exportCancelRef = useRef(false);

    // Import state
    const [items, setItems] = useState<any[] | null>(null);
    const [fileName, setFileName] = useState<string | null>(null);
    const [preview, setPreview] = useState<PreviewResult | null>(null);
    const [loadingPreview, setLoadingPreview] = useState(false);
    const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
    const [importing, setImporting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();
    const importCancelRef = useRef(false);

    // Reset all transient state whenever the modal opens (or canImport flips
    // while open). Done as a React-sanctioned during-render previous-value sync
    // rather than an effect so it stays behavior-equivalent without an extra paint.
    const [prevOpen, setPrevOpen] = useState(isOpen);
    const [prevCanImport, setPrevCanImport] = useState(canImport);
    if (isOpen && (isOpen !== prevOpen || canImport !== prevCanImport)) {
        setPrevOpen(isOpen);
        setPrevCanImport(canImport);
        // If the user can't import, default to the only tab they can use.
        setTab(canImport ? 'export' : 'export');
        setItems(null);
        setPreview(null);
        setImportProgress(null);
        setExportProgress(null);
        setImporting(false);
        setExporting(false);
        setLoadingPreview(false);
        setFileName(null);
        setRefusal(null);
        // The cancel refs are not read during render and are always reset to
        // false at the start of handleStartExport/handleStartImport, so they do
        // not need (and must not have) a during-render reset here.
    } else if (isOpen !== prevOpen || canImport !== prevCanImport) {
        // Keep the trackers in sync even when isOpen is false so the next open
        // is correctly detected as a transition.
        setPrevOpen(isOpen);
        setPrevCanImport(canImport);
    }

    // ---- Export ---------------------------------------------------------------
    const handleStartExport = async () => {
        if (!currentUser?.organizationId) return;
        setExporting(true);
        setRefusal(null);
        exportCancelRef.current = false;
        const collected: ExportItem[] = [];
        let envelopeMeta: { version: 1; exportedAt: string; organizationId: string; filename: string } | null = null;
        let offset = 0;
        try {
            while (true) {
                if (exportCancelRef.current) break;
                const page: ExportPage = await rpcAction('warehouse:export_catalog', { offset, limit: EXPORT_PAGE_SIZE });
                if (!page || !Array.isArray(page.items)) {
                    throw new Error('Server returned an unexpected response.');
                }
                if (offset === 0) {
                    envelopeMeta = {
                        version: page.version ?? 1,
                        exportedAt: page.exportedAt ?? new Date().toISOString(),
                        organizationId: page.organizationId ?? currentUser.organizationId,
                        filename: page.filename ?? `warehouse-catalog-${new Date().toISOString().slice(0, 10)}.json`,
                    };
                }
                collected.push(...page.items);
                setExportProgress({ fetched: collected.length, total: page.total });
                if (page.nextOffset == null) break;
                offset = page.nextOffset;
            }

            if (exportCancelRef.current) {
                addToast('Export cancelled', <i className="fa-solid fa-ban" />,
                    'bg-warn/10 text-warn border-warn/50',
                    { description: `${collected.length} commodit${collected.length === 1 ? 'y' : 'ies'} fetched before cancel.` });
                return;
            }

            if (!envelopeMeta) {
                throw new Error('Export envelope missing.');
            }

            const envelope = {
                version: envelopeMeta.version,
                exportedAt: envelopeMeta.exportedAt,
                organizationId: envelopeMeta.organizationId,
                items: collected,
            };
            const safeOrg = (brandingConfig?.name || 'org').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase();
            const defaultName = envelopeMeta.filename || `${safeOrg}-warehouse-catalog-${new Date().toISOString().slice(0, 10)}.json`;
            const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = defaultName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            addToast('Catalog exported', <i className="fa-solid fa-check" />,
                'bg-ok/10 text-ok border-ok/30',
                { description: `${collected.length} commodit${collected.length === 1 ? 'y' : 'ies'} written to ${defaultName}.` });
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not export the catalogue. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    const handleCancelExport = () => { exportCancelRef.current = true; };

    // ---- Import ---------------------------------------------------------------
    const loadPreview = useCallback(async (parsedItems: any[]) => {
        if (!currentUser?.organizationId) return;
        setLoadingPreview(true);
        try {
            const result: PreviewResult = await rpcAction('warehouse:preview_import_catalog', { items: parsedItems });
            setPreview(result);
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not preview the import.'));
            setPreview(null);
        } finally {
            setLoadingPreview(false);
        }
    }, [rpcAction, currentUser?.organizationId]);

    const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setFileName(file.name);
        setRefusal(null);
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const text = String(reader.result || '');
                const parsed = JSON.parse(text);
                if (!parsed || typeof parsed !== 'object') throw new Error('File is not a JSON object.');
                if (parsed.version !== undefined && parsed.version !== 1) {
                    throw new Error(`Unsupported file version: ${parsed.version}. Expected 1.`);
                }
                if (!Array.isArray(parsed.items)) throw new Error('File is missing an "items" array.');
                setItems(parsed.items);
                setImportProgress(null);
                loadPreview(parsed.items);
            } catch (err: any) {
                // A parse failure is said in our words, never the engine's ("Unexpected token ... is not valid JSON").
                setRefusal(err instanceof SyntaxError ? 'Could not read the file as JSON.' : refusalWords(err, 'Could not read the file as JSON.'));
                setItems(null);
                setPreview(null);
            }
        };
        reader.readAsText(file);
        e.target.value = '';
    };

    const handleStartImport = async () => {
        if (!items || items.length === 0 || !currentUser?.organizationId) return;
        setImporting(true);
        setRefusal(null);
        importCancelRef.current = false;
        let offset = 0;
        let totalInserted = 0;
        let totalUpdated = 0;
        const totalErrors: ImportProgress['errors'] = [];
        try {
            while (true) {
                if (importCancelRef.current) break;
                const r: any = await rpcAction('warehouse:import_catalog', {
                    items,
                    offset,
                    limit: IMPORT_BATCH_SIZE,
                });
                totalInserted += r?.inserted || 0;
                totalUpdated += r?.updated || 0;
                if (Array.isArray(r?.errors)) totalErrors.push(...r.errors);
                const next = r?.nextOffset;
                const processedSoFar = next ?? items.length;
                setImportProgress({
                    processed: processedSoFar,
                    total: items.length,
                    inserted: totalInserted,
                    updated: totalUpdated,
                    errors: totalErrors,
                });
                if (next == null) break;
                offset = next;
            }
            await refreshWarehouse();
            onImported?.();
            addToast(
                importCancelRef.current ? 'Import cancelled' : 'Import complete',
                <i className={`fa-solid ${importCancelRef.current ? 'fa-ban' : 'fa-check'}`} />,
                importCancelRef.current
                    ? 'bg-warn/10 text-warn border-warn/50'
                    : 'bg-ok/10 text-ok border-ok/30',
                { description: `${totalInserted} added, ${totalUpdated} updated${totalErrors.length ? `, ${totalErrors.length} error${totalErrors.length === 1 ? '' : 's'}` : ''}.` },
            );
        } catch (err: any) {
            setRefusal(refusalWords(err, 'The import stopped. Try again.'));
        } finally {
            setImporting(false);
        }
    };

    const handleCancelImport = () => { importCancelRef.current = true; };

    const exportPercent = exportProgress
        ? Math.min(100, Math.round((exportProgress.fetched / Math.max(1, exportProgress.total)) * 100))
        : 0;
    const importPercent = importProgress
        ? Math.min(100, Math.round((importProgress.processed / Math.max(1, importProgress.total)) * 100))
        : 0;

    const tabs = canImport
        ? [{ key: 'export', label: 'Export' }, { key: 'import', label: 'Import' }]
        : [{ key: 'export', label: 'Export' }];

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={exporting || loadingPreview || importing}
            dirty={items !== null && importProgress === null}
            confirmDiscard={discardQuestion}
            refusal={refusal}
            size="wide"
            eyebrow="Warehouse catalogue"
            title="Import and export"
            consequence="Commodities only. Stock and movements are not included."
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Close</ActionButton>
                    {tab === 'export' ? (
                        exporting ? (
                            <ActionButton variant="danger" onClick={handleCancelExport} icon={<i className="fa-solid fa-ban" aria-hidden="true" />}>
                                Stop export
                            </ActionButton>
                        ) : (
                            <ActionButton onClick={() => { void handleStartExport(); }} icon={<i className="fa-solid fa-download" aria-hidden="true" />}>
                                Download JSON
                            </ActionButton>
                        )
                    ) : importing ? (
                        <ActionButton variant="danger" onClick={handleCancelImport} icon={<i className="fa-solid fa-ban" aria-hidden="true" />}>
                            Stop import
                        </ActionButton>
                    ) : (
                        <ActionButton
                            onClick={() => { void handleStartImport(); }}
                            disabled={!items || !preview || importing || (preview.newCount + preview.updateCount === 0)}
                            icon={<i className="fa-solid fa-play" aria-hidden="true" />}
                        >
                            Start import
                        </ActionButton>
                    )}
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                {tabs.length > 1 && (
                    <TabStrip items={tabs} value={tab} onChange={(k) => setTab(k as 'export' | 'import')} idPrefix="wh-catalog-io" />
                )}

                {tab === 'export' && (
                    <div className="flex flex-col gap-4">
                        <p className="text-[13px] leading-[1.55] text-ink-2">
                            Downloads a JSON file with every commodity in this organisation's catalogue.
                            Server-managed fields like IDs and timestamps are stripped so the file imports cleanly into another org.
                        </p>
                        <div className="rounded-lg border border-line bg-well/40 p-4">
                            <p className={HEAD}>File contents</p>
                            <ul className="list-inside list-disc space-y-1 font-mono text-[12px] text-ink-2">
                                <li>name, category, qualityLabel, unit, description, archived</li>
                                <li>version, exportedAt, organizationId</li>
                            </ul>
                        </div>

                        {exportProgress && (
                            <Progress label="Fetching" done={exportProgress.fetched} total={exportProgress.total} percent={exportPercent} />
                        )}
                    </div>
                )}

                {tab === 'import' && canImport && (
                    <div className="flex flex-col gap-4">
                        <p className="text-[13px] leading-[1.55] text-ink-2">
                            Upload a warehouse catalogue JSON file (exported from this or another org). Existing entries are matched by <strong className="text-ink">name and quality label</strong>: category, unit, description and archived state update; missing entries are added. Nothing is deleted.
                        </p>

                        <div className="flex items-center gap-3">
                            <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={handleFilePick} className="hidden" aria-hidden="true" tabIndex={-1} />
                            <ActionButton
                                variant="ghost"
                                size="sm"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={importing}
                                icon={<i className="fa-solid fa-folder-open" aria-hidden="true" />}
                            >
                                Pick JSON file
                            </ActionButton>
                            {fileName && <span className="truncate text-[12px] text-mute">{fileName}</span>}
                        </div>

                        {loadingPreview && (
                            <SkeletonRows rows={2} bar="h-12 rounded-lg" label="Working out the changes" delay={SKELETON_DELAY_MS} />
                        )}

                        {preview && !loadingPreview && (
                            <div className="flex flex-col gap-3 rounded-lg border border-line bg-well/40 p-4">
                                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                                    <Stat label="Total" value={preview.total} color="text-ink" />
                                    <Stat label="New" value={preview.newCount} color="text-ok" />
                                    <Stat label="Update" value={preview.updateCount} color="text-warn" />
                                    <Stat label="Skip" value={preview.skipCount} color="text-mute" />
                                </div>
                                {preview.invalid.length > 0 && (
                                    <details className="text-[12px]">
                                        <summary className="cursor-pointer text-warn">{preview.invalid.length} invalid row{preview.invalid.length === 1 ? '' : 's'} (will be skipped)</summary>
                                        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-ink-2">
                                            {preview.invalid.map(bad => (
                                                <li key={bad.index}>Row {bad.index + 1}{bad.name ? ` · ${bad.name}` : ''}: {bad.reason}</li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                                {preview.conflicts.length > 0 && (
                                    <details className="text-[12px]">
                                        <summary className="cursor-pointer text-warn">{preview.conflicts.length} change{preview.conflicts.length === 1 ? '' : 's'} to existing entries</summary>
                                        <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto">
                                            {preview.conflicts.map(c => (
                                                <li key={`${c.name}|${c.qualityLabel ?? ''}`} className="rounded-md border border-line bg-well p-2">
                                                    <p className="mb-1 font-semibold text-ink">
                                                        {c.name}
                                                        {c.qualityLabel && <span className="ml-2 font-mono text-[11px] text-mute">· {c.qualityLabel}</span>}
                                                    </p>
                                                    {Object.entries(c.changes).map(([field, change]) => (
                                                        <div key={field} className="text-[11.5px] text-ink-2">
                                                            <span className="font-mono text-mute">{field}:</span>{' '}
                                                            <span className="text-risk line-through">{String(change.from ?? '∅').slice(0, 80)}</span>{' '}
                                                            → <span className="text-ok">{String(change.to ?? '∅').slice(0, 80)}</span>
                                                        </div>
                                                    ))}
                                                </li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                            </div>
                        )}

                        {importProgress && (
                            <Progress label="Progress" done={importProgress.processed} total={importProgress.total} percent={importPercent}>
                                <p className="text-[12px] text-ink-2">
                                    {importProgress.inserted} added, {importProgress.updated} updated{importProgress.errors.length ? `, ${importProgress.errors.length} error${importProgress.errors.length === 1 ? '' : 's'}` : ''}.
                                </p>
                                {importProgress.errors.length > 0 && (
                                    <details className="text-[12px]">
                                        <summary className="cursor-pointer text-warn">View errors</summary>
                                        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-ink-2">
                                            {importProgress.errors.map(bad => (
                                                <li key={bad.index}>Row {bad.index + 1}{bad.name ? ` · ${bad.name}` : ''}: {bad.reason}</li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                            </Progress>
                        )}
                    </div>
                )}
            </div>
        </Modal>
    );
};

const HEAD = 'mb-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent';

const Stat: React.FC<{ label: string; value: number; color: string }> = ({ label, value, color }) => (
    <div className="rounded-md border border-line bg-well p-2">
        <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-mute">{label}</p>
        <p className={`font-mono text-[17px] font-semibold tabular-nums ${color}`}>{value}</p>
    </div>
);

const Progress: React.FC<{ label: string; done: number; total: number; percent: number; children?: React.ReactNode }> = ({ label, done, total, percent, children }) => (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-well/40 p-4">
        <div className="flex justify-between font-mono text-[10.5px] font-medium uppercase tracking-[0.14em]">
            <span className="text-accent">{label}</span>
            <span className="tabular-nums text-mute">{done} / {total}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-well" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
            <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${percent}%` }} />
        </div>
        {children}
    </div>
);

export default WhCatalogImportExportModal;
